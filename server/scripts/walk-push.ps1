<#
.SYNOPSIS
  学校の中を歩く 3D(Unreal Engine の Wasm 版)を、本番の walk/ に置いて切り替える。

.DESCRIPTION
  2026-12-26 に作った(段 76。利用者「限定リンクで公開します」)。

    1. 手元の書き出しを確かめる(配ってよい形か・写真の入った版でないか)
    2. まとめて送り、ホストで広げて、全部のファイルのハッシュを突き合わせる
    3. walk/current.json を差し替えて切り替える。前の版は 1 つ残す(開いている人が読み終えられるように)

  書き出すのは 3DGS\auto3dgs\unreal\web\package_web.ps1。リンクを作るのは管理画面「ストリートビューの点」。
  サイトの配備(deploy-to-host.ps1)とは別。先に一度、新しい版を配備しておくこと(walk/ と nginx の入口が要る)。

.PARAMETER Source
  書き出した Wasm のフォルダ(index.html のある所)

.PARAMETER Keep
  残す版の数(今回の物も入れて)

.PARAMETER CheckOnly
  手元の確かめだけ(送らない)

.PARAMETER Yes
  聞かずに送る

.EXAMPLE
  pwsh -File .\walk-push.ps1
#>
[CmdletBinding()]
param(
    [string]$Source = 'F:\KosenProject\KosenRoomWeb\Out\Wasm',
    [ValidateRange(1, 5)][int]$Keep = 2,
    [switch]$CheckOnly,
    [switch]$Yes,
    # ホスト側の置き場
    [string]$RemotePath = '/opt/kosenmap',
    # 繋ぐホスト(本番)
    [string]$HostName = 'ito4.jp',
    # 置き場の持ち主で繋ぐ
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
if ($RemotePath -notmatch '^/[A-Za-z0-9._/-]+$') { throw "RemotePath の形が違います: $RemotePath" }

# ---------------------------------------------------------------- 1. 手元の確かめ
if (-not (Test-Path -LiteralPath (Join-Path $Source 'index.html') -PathType Leaf)) { throw "index.html がありません: $Source" }
$root = (Resolve-Path -LiteralPath $Source).Path.TrimEnd('\')
$files = @(Get-ChildItem -LiteralPath $root -Recurse -File -Force)
$bytes = [int64]($files | Measure-Object Length -Sum).Sum
$problems = [System.Collections.Generic.List[string]]::new()
$lines = foreach ($file in $files) {
    $rel = $file.FullName.Substring($root.Length + 1).Replace('\', '/')
    # nginx の walk の server が返す形(default.conf.template の walk_file)と同じ
    if ($rel -notmatch '^[A-Za-z0-9_][A-Za-z0-9._/-]*$') { $problems.Add("名前の形が違うので、nginx が返しません: $rel") }
    # 組み立ての途中の物・デバッグ用の物(手元のパスが入る)は配らない
    if ($rel -match '\.(symbols|pdb|map|log|dwp|dwarf)$') { $problems.Add("配ってはいけない物です: $rel") }
    # 圧縮した写しは、元のファイルの横に在る物だけ(ホストで _br/ へ移し、nginx が元の名前で返す)
    if ($rel -like '*.br' -and -not (Test-Path -LiteralPath $file.FullName.Substring(0, $file.FullName.Length - 3) -PathType Leaf)) { $problems.Add("元のファイルの無い写しです: $rel") }
    if ($rel -like '_br/*') { $problems.Add("使えない置き場の名前です: $rel") }
    "$((Get-FileHash -LiteralPath $file.FullName -Algorithm SHA256).Hash.ToLowerInvariant())  $rel"
}
if (-not ($files | Where-Object Extension -EQ '.wasm')) { $problems.Add('.wasm がありません') }
# 書き出しの台本が、材料の一覧から写真の有無を見て書く印(中身はまとまっていて、ここからは見えない)
$note = Join-Path (Split-Path $root) 'walk-build.json'
$build = if (Test-Path -LiteralPath $note) { Get-Content -LiteralPath $note -Raw -Encoding utf8 | ConvertFrom-Json } else { $null }
if ($null -eq $build) { $problems.Add("書き出しの印がありません: $note(package_web.ps1 で書き出してください)") }
else {
    if ($build.photos -ne $false) { $problems.Add('写真の入った版です。限定リンクには写真の無い版だけを置きます') }
    if ($build.configuration -ne 'Shipping') { $problems.Add("配る用の組み立て(Shipping)ではありません: $($build.configuration)") }
}
Write-Host "手元: $($files.Count) ファイル・$([math]::Round($bytes / 1MB)) MB($root)"
if ($problems.Count) { $problems | Select-Object -First 20 | ForEach-Object { Write-Host "  ★ $_" -ForegroundColor Yellow }; Write-Host '送りません。'; exit 1 }
Write-Host '  配ってよい形です(写真なし・Shipping)' -ForegroundColor Green
if ($CheckOnly) { exit 0 }

# ---------------------------------------------------------------- 2. 送る
. (Join-Path $PSScriptRoot 'km-ssh.ps1')
Initialize-KmSsh -HostName $HostName -User $User -KeyPath $KeyPath -Port $Port -Interactive:$Interactive
Assert-KmSshReady
$when = Get-Date
$release = $when.ToString('yyyyMMdd-HHmm')
<# ホストで動かし、決めた印が出たかで合否を見る #>
function Invoke-Step([string]$Title, [string]$Script, [int]$TimeoutSec = 600) {
    $out = @(Invoke-KmSshStdin -AllowFailure -TimeoutSec $TimeoutSec -Script "set -eu`ncd '$RemotePath/walk'`n$Script`necho '=KM_OK='")
    if ($out -notcontains '=KM_OK=') { $out | Select-Object -Last 15 | ForEach-Object { Write-Host "  $_" }; throw "$Title に失敗しました。載っている版は前のままです。" }
    @($out | Where-Object { $_ -ne '=KM_OK=' })
}
# **@() で受けてから選ぶ。** 関数の戻りが 1 行だけだと配列ではなく文字列になり、[-1] が「最後の 1 文字」になる
# (2026-12-26、本番で「空き 0 GB」と出て止まった。実際は 64 GB)
try {
    $seen = @(Invoke-Step '置き場の確かめ' "test -w .`ndf -Pk . | awk 'NR==2 {print `$4}'`nls -1")
    $rows = @($seen | Where-Object { $_ -match '^\d+$' })
    if ($rows.Count -ne 1) { throw "空きを読み取れませんでした($($rows.Count) 行)。" }
    $free = [int64]$rows[0] * 1024
    # 版の名前は「年月日-時分」。同じ分に 2 回動かすと重なり、全部送ったあとで止まるので、先に次の分へずらす
    while ($seen -contains $release) { $when = $when.AddMinutes(1); $release = $when.ToString('yyyyMMdd-HHmm') }
} catch { throw "$($_.Exception.Message)`n  walk/ が無いか書けません。先に配備してください(deploy-to-host.ps1 -Backup -Yes -Action up)。" }
if ($free -lt $bytes * 3) { throw "ホストの空きが足りません(空き $([math]::Round($free / 1GB, 1)) GB・要るのは $([math]::Round($bytes * 3 / 1GB, 1)) GB)。" }
if (-not $Yes -and (Read-Host "版 $release として本番に置いて切り替えます。よいですか? [y/N]") -notmatch '^[yY]') { Write-Host 'やめました。何も変えていません。'; exit 0 }

$work = Join-Path ([IO.Path]::GetTempPath()) "km-walk-$PID"
New-Item -ItemType Directory -Force $work | Out-Null
try {
    [IO.File]::WriteAllText("$work\sums", (($lines -join "`n") + "`n"), [Text.UTF8Encoding]::new($false))
    # Windows に付いてくる tar を名指しする(Git などの tar が先に見つかると、C:\… を「C という名前のホスト」と読む)
    & "$env:SystemRoot\System32\tar.exe" -cf "$work\walk.tar" -C $root .
    if ($LASTEXITCODE) { throw 'まとめられませんでした(tar)。' }
    Write-Host "送っています($([math]::Round((Get-Item "$work\walk.tar").Length / 1MB)) MB)…"
    $null = Invoke-Step '前の残りの片付け' "if [ -d ./incoming ]; then chmod -R u+rwX ./incoming; fi`nrm -rf ./incoming`nmkdir ./incoming ./incoming/files"
    Copy-KmTo -Path "$work\walk.tar" -Destination "$RemotePath/walk/incoming/walk.tar"
    Copy-KmTo -Path "$work\sums" -Destination "$RemotePath/walk/incoming/sums"
    # PC のフォルダに「読み取り専用」が付いていると、tar の中のフォルダが書けない印になり、展開の途中で落ちる。
    # 印を当てるのを最後に回し、すぐ書けるように戻す(deploy-to-host.ps1 で 2026-09-13 に踏んだのと同じ)
    $null = Invoke-Step '展開と突き合わせ' @"
tar --delay-directory-restore -xf incoming/walk.tar -C incoming/files --no-same-owner --no-same-permissions
chmod -R u+rwX incoming/files
rm -f incoming/walk.tar
( cd incoming/files && sha256sum -c --quiet ../sums )
test "`$(find incoming/files -type f | wc -l)" -eq $($files.Count)
test -z "`$(find incoming/files ! -type f ! -type d)"
( cd incoming/files && find . -name '*.br' -type f ! -path './_br/*' | while IFS= read -r one; do mkdir -p "_br/`$(dirname "`$one")" && mv "`$one" "_br/`${one%.br}" || exit 1; done )
test -z "`$(find incoming/files -name '*.br')"
find incoming/files -type d -exec chmod 755 {} +
find incoming/files -type f -exec chmod 644 {} +
"@
    # ---------------------------------------------------------------- 3. 切り替える
    $json = [ordered]@{ release = $release; bytes = $bytes; files = $files.Count } | ConvertTo-Json -Compress
    try {
        $null = Invoke-Step '切り替え' @"
test ! -e '$release'
test -s incoming/files/index.html
test "`$(find incoming/files -type f | wc -l)" -eq $($files.Count)
mv incoming/files '$release'
printf '%s' '$json' > current.json.new
chmod 644 current.json.new
mv current.json.new current.json
"@
    } catch {
        # 差し替えたあとで回線が切れると、載っているのに「前のまま」と言ってしまう。いま載っている版を読み直して決める
        $now = @(Invoke-KmSshStdin -AllowFailure -TimeoutSec 60 -Script "cat '$RemotePath/walk/current.json'")
        if (-not ($now -match [regex]::Escape("`"release`":`"$release`""))) { throw }
        Write-Host '  返事は途中で切れましたが、新しい版は載っています。' -ForegroundColor Yellow
    }
    # ここから先は片付けだけ。失敗しても、新しい版は載っている。**いま載せた版は、名前の順に関わらず消さない**
    try {
        Invoke-Step '古い版の片付け' @"
rm -rf ./incoming
ls -1 | grep -E '^[0-9]{8}-[0-9]{4}`$' | grep -vx '$release' | sort -r | tail -n +$Keep | while IFS= read -r old; do rm -rf "./`$old"; echo "消した版: `$old"; done
"@ | ForEach-Object { Write-Host "  $_" }
    } catch { Write-Host '  新しい版は載っています。古い版だけ片付けられませんでした(次に動かしたときに片付きます)。' -ForegroundColor Yellow }
} finally { Remove-Item -LiteralPath $work -Recurse -Force -ErrorAction SilentlyContinue }
Write-Host "版 $release に切り替えました。" -ForegroundColor Green
Write-Host '  リンクは管理画面「ストリートビューの点」→「学校の中を歩く 3D のリンク」で作れます。'