<#
.SYNOPSIS
GitHub の控え 3 つ(Android・Website・非公開の完全コピー)へ、手元の原本を写してから検査して push する。

.DESCRIPTION
2026-09-25、利用者の指示。**1回で両方を出す。** 中でやることは控えごとに同じ:

  1. 写す  … Android: scripts\sync-from-app.ps1 / Website: tools\sync-from-website.ps1 / 完全コピー: tools\sync-full-mirror.ps1
  2. 出す  … それぞれの push-github.ps1(秘密の検査 → commit → push)。
             **プルリクエストの説明は既定では作らない**(2026-10-05)。作るときは -PullRequest

**どれかが止まっても、ほかは出す。** 最後にまとめて結果を言い、どちらかが止まっていれば 1 で終わる。
秘密の検査に当たって止まった控えは、中身を確かめてからその控えの push-github.ps1 を -Force で走らせる
(**ここからは -Force を渡さない** —— 両方まとめて検査を外す道を作らない)。

deploy-to-host.ps1 が、配備が済んだあとにこれを呼ぶ(-GitHub で選ぶ。既定は両方)。

## 認証

SSH(~/.ssh/config の github-kosen / github-kosen-web)。対話の画面を開かずに通る。

  pwsh -File scripts\push-github-all.ps1 -Message "…"
  pwsh -File scripts\push-github-all.ps1 -Target web -NoOpen
  pwsh -File scripts\push-github-all.ps1 -CheckOnly        # 写して検査するだけ(出さない)

.PARAMETER Target
all(既定)/ android / web / full(2026-12-11。非公開の Ichinoseki_Kosen_Full。機密を除く Website と Android の完全コピー)

**どの控えも main へ直接 push する**(2026-12-11、利用者の指示「プルリクエストせず直接マージ」)。
控えが main 以外の枝にいれば、出す前に止める。

.PARAMETER Message
コミットの一言。両方の控えに同じ一言を使う。省略するとそれぞれの既定文。

.PARAMETER NoOpen
push のあとにプルリクエストの説明を開かない(-PullRequest のときだけ意味がある)。

.PARAMETER PullRequest
プルリクエストの説明(docs/pull-requests/)を作る・足す・開く。**既定は作らない。**

.PARAMETER NoSync
写さずに、控えにある変更だけを出す。

.PARAMETER CheckOnly
写して検査するだけ。commit も push もしない。
#>
[CmdletBinding()]
param(
    [ValidateSet('all', 'android', 'web', 'full')]
    [string]$Target = 'all',
    [string]$Message = '',
    [switch]$NoOpen,
    [switch]$NoSync,
    [switch]$CheckOnly,
    [switch]$PullRequest,
    # Android の控え(GitHub のリポジトリを置いたフォルダ)
    [string]$AndroidMirror = 'F:\Pull\Ichinoseki_Kosen',
    # Website の控え(GitHub のリポジトリを置いたフォルダ)
    [string]$WebMirror = 'F:\Pull\Ichinoseki_Kosen_Web',
    # 非公開の完全コピー(GitHub のリポジトリを置いたフォルダ。2026-12-11)
    [string]$FullMirror = 'F:\Pull\Ichinoseki_Kosen_Full',
    # オプションとその意味を出して終わる
    [switch]$Help
)

# -Help: オプションとその意味を出して終わる(2026-10-16。説明はこのファイルの先頭のコメントから km-help.ps1 が読む)
if ($Help) {
    $kmHelp = Join-Path $PSScriptRoot 'km-help.ps1'
    if (Test-Path $kmHelp) { & $kmHelp -Path $PSCommandPath } else { Get-Help $PSCommandPath -Detailed }
    exit 0
}

$ErrorActionPreference = 'Stop'

$mirrors = @(
    [pscustomobject]@{
        Key = 'android'; Name = 'Android'; Root = $AndroidMirror
        Sync = 'scripts\sync-from-app.ps1'; Push = 'scripts\push-github.ps1'
    },
    [pscustomobject]@{
        Key = 'web'; Name = 'Website'; Root = $WebMirror
        Sync = 'tools\sync-from-website.ps1'; Push = 'tools\push-github.ps1'
    },
    [pscustomobject]@{
        Key = 'full'; Name = 'Full'; Root = $FullMirror
        Sync = 'tools\sync-full-mirror.ps1'; Push = 'tools\push-github.ps1'
    }
) | Where-Object { $Target -eq 'all' -or $_.Key -eq $Target }

<#
  **3 つの push-github.ps1 は同じ中身のはず。** ずれていたら知らせる(止めはしない)。
  片方だけ直すと、同じ種類の秘密が片方の控えでだけ素通りする。
#>
$pushScripts = @(
    (Join-Path $AndroidMirror 'scripts\push-github.ps1'),
    (Join-Path $WebMirror 'tools\push-github.ps1'),
    (Join-Path $FullMirror 'tools\push-github.ps1')
) | Where-Object { Test-Path $_ }
if ($pushScripts.Count -ge 2) {
    $hashes = $pushScripts | ForEach-Object { (Get-FileHash $_).Hash } | Sort-Object -Unique
    if (@($hashes).Count -ne 1) {
        Write-Host '★ push-github.ps1 の中身が控えごとに違います。直したものをほかの控えへ写してください:' -ForegroundColor Yellow
        $pushScripts | ForEach-Object { Write-Host "    $_" -ForegroundColor Yellow }
        Write-Host ''
    }
}

$results = @()
foreach ($m in $mirrors) {
    Write-Host ''
    Write-Host "==================== $($m.Name) ($($m.Root))" -ForegroundColor Cyan
    if (-not (Test-Path (Join-Path $m.Root '.git'))) {
        Write-Host "控えがありません。飛ばします: $($m.Root)" -ForegroundColor Yellow
        $results += [pscustomobject]@{ Name = $m.Name; Result = '飛ばした(控えが無い)'; Ok = $true }
        continue
    }

    try {
        # main へ直接出す(2026-12-11)。ほかの枝にいたら、思わぬ枝へ出さないよう止める
        $branch = (git -C $m.Root rev-parse --abbrev-ref HEAD).Trim()
        if ($branch -ne 'main') { throw "控えが main ではなく '$branch' の枝にいます。git -C $($m.Root) switch main で戻してから出してください。" }

        if (-not $NoSync) {
            & pwsh -NoProfile -File (Join-Path $m.Root $m.Sync)
            if ($LASTEXITCODE -ne 0) { throw '写す段で止まりました。' }
        }

        $pushArgs = @('-NoProfile', '-File', (Join-Path $m.Root $m.Push))
        if ($Message -ne '') { $pushArgs += @('-Message', $Message) }
        if ($NoOpen) { $pushArgs += '-NoOpen' }
        if ($CheckOnly) { $pushArgs += '-CheckOnly' }
        if ($PullRequest) { $pushArgs += '-PullRequest' }
        & pwsh @pushArgs
        if ($LASTEXITCODE -ne 0) { throw '検査か push で止まりました(上の出力を確認してください)。' }

        $results += [pscustomobject]@{ Name = $m.Name; Result = $(if ($CheckOnly) { '検査だけ: 当たりなし' } else { '出しました' }); Ok = $true }
    } catch {
        Write-Host $_.Exception.Message -ForegroundColor Red
        $results += [pscustomobject]@{ Name = $m.Name; Result = "止まった: $($_.Exception.Message)"; Ok = $false }
    }
}

Write-Host ''
Write-Host '==================== まとめ' -ForegroundColor Cyan
foreach ($r in $results) {
    $color = if ($r.Ok) { 'Green' } else { 'Red' }
    Write-Host ("  {0,-8} {1}" -f $r.Name, $r.Result) -ForegroundColor $color
}

if ($results | Where-Object { -not $_.Ok }) {
    Write-Host ''
    Write-Host '止まった控えは、中身を確かめてから、その控えの push-github.ps1 を直接走らせてください。' -ForegroundColor Yellow
    exit 1
}
exit 0
