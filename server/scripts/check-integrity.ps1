<#
.SYNOPSIS
  本番のファイルのハッシュを、PC に残した配備の控えと突き合わせる(改ざんの見張り。読むだけ)。

.DESCRIPTION
  2026-11-20 に作った。毎日の見張りは本番の中(host-integrity.sh)で、本番に置いた控え
  run/integrity/deployed.sha256 と比べる。その控えは配備の利用者(kmops)が書けるので、
  kmops ごと乗っ取られれば「ファイルと控えの両方」を書き換えられる。

  ここでは **PC に残した控え**(deploy-to-host.ps1 が控えの置き場の integrity\<ホスト>\ に置く
  deployed-latest.sha256)を正にして、次を確かめる:

    1. 本番の控えが PC の控えと同じか(違えば、配備していないのに控えが替わった疑い)
    2. 本番のファイルが PC の控えのとおりか(違う・消えた)
    3. 本番の見張り(host-integrity.sh --check)の結果(知らないファイル・書ける場所の PHP・vendor)

  本番は読むだけ。何も書かない。違いがあれば終了コード 1。

  -AgainstWorkingTree を付けると、PC の控えではなく **いまの作業ツリー** と比べる
  (配備の前に「本番は手元と同じか」を見る用。手元で直しただけのファイルも違いに出る)。

.PARAMETER AgainstWorkingTree
  PC の控えの代わりに、手元の作業ツリーのファイルのハッシュと比べる。

.EXAMPLE
  # いつもの確かめ(PC の控えと本番)
  pwsh -File .\check-integrity.ps1

.EXAMPLE
  # 配備の前に、本番が手元と同じかを見る
  pwsh -File .\check-integrity.ps1 -AgainstWorkingTree
#>
[CmdletBinding()]
param(
    [switch]$AgainstWorkingTree,
    # ホスト側の置き場
    [string]$RemotePath = '/opt/kosenmap',
    # 繋ぐホスト(本番)
    [string]$HostName = 'ito4.jp',
    # 置き場の持ち主で繋ぐ(読むだけ)
    [string]$User = 'kmops',
    # SSH の秘密鍵
    [string]$KeyPath = "$env:USERPROFILE\.ssh\km_ops",
    # SSH のポート
    [int]$Port = 22,
    # 鍵にパスフレーズがあるとき(聞かれたら打つ)
    [switch]$Interactive,
    # オプションとその意味を出して終わる
    [switch]$Help
)

if ($Help) {
    $kmHelp = Join-Path $PSScriptRoot 'km-help.ps1'
    if (Test-Path $kmHelp) { & $kmHelp -Path $PSCommandPath } else { Get-Help $PSCommandPath -Detailed }
    exit 0
}

$ErrorActionPreference = 'Stop'

# ---------------------------------------------------------------- 正(PC の控え)
. (Join-Path $PSScriptRoot 'backup-lib.ps1')
$pcManifestPath = Join-Path (Join-Path (Join-Path (Get-KmBackupRoot) 'integrity') $HostName) 'deployed-latest.sha256'
if (-not (Test-Path -LiteralPath $pcManifestPath)) {
    throw "PC に配備の控えがありません: $pcManifestPath`n  deploy-to-host.ps1 で一度配備すると作られます(2026-11-20 から)。"
}
$pcManifestText = [IO.File]::ReadAllText($pcManifestPath, [Text.UTF8Encoding]::new($false))
$pcManifest = [ordered]@{}
foreach ($line in ($pcManifestText -split "`n")) {
    if ($line -match '^([0-9a-f]{64})  (.+)$') { $pcManifest[$Matches[2]] = $Matches[1] }
}
if ($pcManifest.Count -eq 0) { throw "PC の控えが空か、形が違います: $pcManifestPath" }
$pcTime = (Get-Item -LiteralPath $pcManifestPath).LastWriteTime.ToString('yyyy-MM-dd HH:mm')
Write-Host "PC の控え: $($pcManifest.Count) ファイル($pcTime・$pcManifestPath)"

# 比べる相手(既定は PC の控え。-AgainstWorkingTree なら手元のファイル)
$expected = [ordered]@{}
$localMissing = [System.Collections.Generic.List[string]]::new()
if ($AgainstWorkingTree) {
    $root = Split-Path -Parent $PSScriptRoot
    foreach ($rel in $pcManifest.Keys) {
        $local = Join-Path $root $rel
        if (Test-Path -LiteralPath $local -PathType Leaf) {
            $expected[$rel] = (Get-FileHash -LiteralPath $local -Algorithm SHA256).Hash.ToLowerInvariant()
        } else {
            $localMissing.Add($rel)
        }
    }
    Write-Host "比べる相手: 手元の作業ツリー($root)"
} else {
    foreach ($rel in $pcManifest.Keys) { $expected[$rel] = $pcManifest[$rel] }
    Write-Host '比べる相手: PC の控え'
}

# ---------------------------------------------------------------- 本番を読む
. (Join-Path $PSScriptRoot 'km-ssh.ps1')
Initialize-KmSsh -HostName $HostName -User $User -KeyPath $KeyPath -Port $Port -Interactive:$Interactive
Assert-KmSshReady

<#
  パスの一覧は標準入力の中の here-document で渡す(引数にすると長さの上限に当たる)。
  区切りの語と同じ名前のファイルは無い前提(在れば一覧がそこで切れ、残りが「消えた」に出る)。
#>
if ($RemotePath -notmatch '^/[A-Za-z0-9._/-]+$') { throw "RemotePath の形が違います: $RemotePath" }
$pathList = ($pcManifest.Keys -join "`n")
$remoteScript = @"
set -u
cd '$RemotePath' || exit 1
echo '=KM_HOST_MANIFEST='
cat run/integrity/deployed.sha256 2>/dev/null || true
echo '=KM_HOST_FILES='
xargs -d '\n' -r sha256sum -- 2>/dev/null <<'KM_PATHS_EOF' || true
$pathList
KM_PATHS_EOF
echo '=KM_HOST_CHECK='
sh scripts/host-integrity.sh --path '$RemotePath' --check --tsv 2>&1 || true
echo '=KM_END='
"@
$out = @(Invoke-KmSshStdin -Script $remoteScript -AllowFailure -TimeoutSec 300)
if (-not ($out -contains '=KM_END=')) {
    $out | Select-Object -First 20 | ForEach-Object { Write-Host "  $_" }
    throw '本番から結果を読み切れませんでした(上の出力を確認してください)。'
}

$section = ''
$hostManifest = [ordered]@{}
$hostFiles = @{}
$hostCheck = [System.Collections.Generic.List[string]]::new()
foreach ($line in $out) {
    if ($line -match '^=KM_[A-Z_]+=$') { $section = $line; continue }
    switch ($section) {
        '=KM_HOST_MANIFEST=' { if ($line -match '^([0-9a-f]{64})  (.+)$') { $hostManifest[$Matches[2]] = $Matches[1] } }
        '=KM_HOST_FILES=' { if ($line -match '^([0-9a-f]{64})  (.+)$') { $hostFiles[$Matches[2]] = $Matches[1] } }
        '=KM_HOST_CHECK=' { if ($line.Trim() -ne '') { $hostCheck.Add($line) } }
    }
}

# ---------------------------------------------------------------- 突き合わせ
$problems = 0

Write-Host ''
Write-Host '== 1. 本番の控えと PC の控え ==' -ForegroundColor Cyan
if ($hostManifest.Count -eq 0) {
    Write-Host '  ★ 本番に配備の控えがありません(run/integrity/deployed.sha256)' -ForegroundColor Yellow
    $problems++
} else {
    $manifestDiff = @(
        foreach ($k in $pcManifest.Keys) { if (-not $hostManifest.Contains($k)) { "本番の控えに無い: $k" } elseif ($hostManifest[$k] -ne $pcManifest[$k]) { "ハッシュが違う: $k" } }
        foreach ($k in $hostManifest.Keys) { if (-not $pcManifest.Contains($k)) { "PC の控えに無い: $k" } }
    )
    if ($manifestDiff.Count -eq 0) {
        Write-Host "  同じです($($hostManifest.Count) ファイル)"
    } else {
        Write-Host "  ★ $($manifestDiff.Count) 件違います。最後の配備がこの PC からでなければ、その PC で配備したあとの控えと比べてください。" -ForegroundColor Yellow
        Write-Host '    配備していないのに違うなら、本番の控えが書き換えられた疑い(docs/06-emergency)。' -ForegroundColor Yellow
        $manifestDiff | Select-Object -First 30 | ForEach-Object { Write-Host "    $_" }
        if ($manifestDiff.Count -gt 30) { Write-Host "    …ほか $($manifestDiff.Count - 30) 件" }
        $problems++
    }
}

Write-Host ''
Write-Host "== 2. 本番のファイルと$(if ($AgainstWorkingTree) { '手元の作業ツリー' } else { 'PC の控え' }) ==" -ForegroundColor Cyan
$changed = [System.Collections.Generic.List[string]]::new()
$missing = [System.Collections.Generic.List[string]]::new()
foreach ($k in $expected.Keys) {
    if (-not $hostFiles.ContainsKey($k)) { $missing.Add($k) }
    elseif ($hostFiles[$k] -ne $expected[$k]) { $changed.Add($k) }
}
if ($changed.Count -eq 0 -and $missing.Count -eq 0) {
    Write-Host "  一致しました($($expected.Count) ファイル)"
} else {
    if ($changed.Count -gt 0) {
        Write-Host "  ★ 中身が違う: $($changed.Count) 件" -ForegroundColor Yellow
        $changed | Select-Object -First 30 | ForEach-Object { Write-Host "    $_" }
        if ($changed.Count -gt 30) { Write-Host "    …ほか $($changed.Count - 30) 件" }
    }
    if ($missing.Count -gt 0) {
        Write-Host "  ★ 本番に無い(または読めない): $($missing.Count) 件" -ForegroundColor Yellow
        $missing | Select-Object -First 30 | ForEach-Object { Write-Host "    $_" }
        if ($missing.Count -gt 30) { Write-Host "    …ほか $($missing.Count - 30) 件" }
    }
    $problems++
}
if ($localMissing.Count -gt 0) {
    Write-Host "  (手元に無いので比べなかった: $($localMissing.Count) 件。手元で消したか移したファイル)" -ForegroundColor DarkGray
}

Write-Host ''
Write-Host '== 3. 本番の見張り(host-integrity.sh --check。配備の利用者で読むだけ) ==' -ForegroundColor Cyan
if ($hostCheck.Count -eq 0) {
    Write-Host '  違いはありません(知らないファイル・書ける場所の PHP・vendor も含めて)'
} else {
    foreach ($line in $hostCheck) {
        $f = $line -split "`t"
        if ($f.Count -ge 5) {
            $path = if ($f[2] -eq '-') { '' } else { $f[2] }
            Write-Host "  $($f[0]) [$($f[1])] $path  $($f[4])"
        } else {
            Write-Host "  $line"
        }
    }
    $problems++
}

Write-Host ''
if ($problems -eq 0) {
    Write-Host '大丈夫です。本番のファイルは配備したときのままです。' -ForegroundColor Green
    exit 0
}
Write-Host '違いがあります。上の ★ を確かめてください。' -ForegroundColor Yellow
Write-Host '  配備のファイルは手元から配備し直すと戻ります(deploy-to-host.ps1 -Backup -Yes)。'
Write-Host '  ホストだけの設定を手で直したのなら、km で入って sudo sh /opt/kosenmap/scripts/host-integrity.sh --accept <パス>'
exit 1
