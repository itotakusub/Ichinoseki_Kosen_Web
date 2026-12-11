<#
.SYNOPSIS
  色分けの画像(地図の正本)から、見せる見取り図(線画)と区画の種類の画像を作り、Website とアプリへ置く(2026-12-07、段 34-1)。

.DESCRIPTION
  利用者の決め(12-07): 原本の見取り図を撤廃し、GIMP で塗った色分けの画像を地図の正本にする。正本はリポジトリの外に置く。
  GIMP で直して書き出したら、これを 1 本流す。

    1. 前の絵を Old へ写す(Website の server\Old\<名前>\ と Test\Old\<名前>\。消さない。-NoBackup で写さない)
    2. node scripts\map-source-build.js で 17 枚を作って置く(決まりは scripts\map-source-lib.js・試験は src\scripts\js\map-source.test.js)
       - Web: src\Main\Picture\*.png・bldg\*.png(線画)と Picture\paint\*.png(種類)
       - アプリ: res\drawable\<名前>.png(線画)と paint_<名前>.png(種類)
    3. php src\scripts\make-floor-webp.php で WebP の写しを作り直す

  そのあとにすること: Website の配備・アプリのリリース版(両フレーバー)・管理画面「通路の網」で網を作り直す(色分けの画像を選ぶ)・
  「地図の色分け」で塗り直す。正本そのものはリポジトリにもサーバーにも入れない。

.PARAMETER Source
  正本のフォルダ(既定は Website\マップ_扉の整理_画像\PNG)。

.PARAMETER App
  アプリのリポジトリ(既定は C:\Users\itota\Documents\Test)。

.PARAMETER BackupName
  前の絵を写すフォルダの名前(既定は floor-<日付>-<時刻>)。

.PARAMETER NoBackup
  前の絵を写さない。

.PARAMETER DryRun
  作って比べるだけ(書かない・写さない・WebP も作らない)。

.PARAMETER Help
  この説明を出して終わる。

.EXAMPLE
  pwsh -File scripts\map-source-build.ps1
.EXAMPLE
  pwsh -File scripts\map-source-build.ps1 -DryRun
#>
[CmdletBinding()]
param(
    [string]$Source = (Join-Path (Split-Path (Split-Path $PSScriptRoot -Parent) -Parent) 'マップ_扉の整理_画像\PNG'),
    [string]$App = 'C:\Users\itota\Documents\Test',
    [string]$BackupName = ('floor-' + (Get-Date -Format 'yyyy-MM-dd-HHmm')),
    [switch]$NoBackup,
    [switch]$DryRun,
    [switch]$Help
)
if ($Help) {
    $kmHelp = Join-Path $PSScriptRoot 'km-help.ps1'
    if (Test-Path $kmHelp) { & $kmHelp -Path $PSCommandPath } else { Get-Help $PSCommandPath -Detailed }
    exit 0
}
$ErrorActionPreference = 'Stop'

$server = Split-Path $PSScriptRoot -Parent
$src = Join-Path $server 'src'
$picture = Join-Path $src 'Main\Picture'
$drawable = Join-Path $App 'app\src\main\res\drawable'

if (-not (Test-Path $Source)) { throw "正本のフォルダがありません: $Source" }
if (-not (Test-Path $drawable)) { throw "アプリの drawable がありません: $drawable" }

if (-not $NoBackup -and -not $DryRun) {
    Write-Host "==== 前の絵を Old へ写す($BackupName)"
    $webOld = Join-Path $server "Old\$BackupName"
    $appOld = Join-Path $App "Old\$BackupName"
    if ((Test-Path $webOld) -or (Test-Path $appOld)) { throw "写す先がもうあります(上書きしない): $webOld / $appOld" }
    New-Item -ItemType Directory -Force (Join-Path $webOld 'bldg') | Out-Null
    Copy-Item (Join-Path $picture '*.png'), (Join-Path $picture '*.webp') $webOld
    Copy-Item (Join-Path $picture 'bldg\*') (Join-Path $webOld 'bldg')
    if (Test-Path (Join-Path $picture 'paint')) {
        New-Item -ItemType Directory -Force (Join-Path $webOld 'paint') | Out-Null
        Copy-Item (Join-Path $picture 'paint\*') (Join-Path $webOld 'paint')
    }
    New-Item -ItemType Directory -Force (Join-Path $appOld 'drawable') | Out-Null
    Get-ChildItem $drawable -File | Where-Object { $_.Name -match '^(f[1-5]_r|outside_r|bldg_[a-z0-9_]+|paint_[a-z0-9_]+)\.png$' } |
        Copy-Item -Destination (Join-Path $appOld 'drawable')
    Write-Host "  OK   $webOld"
    Write-Host "  OK   $appOld"
}

Write-Host '==== 線画と種類の画像を作る'
$nodeArgs = @((Join-Path $PSScriptRoot 'map-source-build.js'), '--source', $Source, '--src', $src, '--drawable', $drawable)
if ($DryRun) { $nodeArgs += '--dry-run' }
& node @nodeArgs
if ($LASTEXITCODE -ne 0) { throw "作れませんでした(終了コード $LASTEXITCODE)" }

if (-not $DryRun) {
    Write-Host '==== WebP の写しを作り直す'
    Push-Location $server
    try {
        & php src\scripts\make-floor-webp.php
        if ($LASTEXITCODE -ne 0) { throw "WebP を作れませんでした(終了コード $LASTEXITCODE)" }
    } finally {
        Pop-Location
    }
    Write-Host ''
    Write-Host '済みました。次は: Website の配備・アプリのリリース版・管理画面「通路の網」で作り直す・「地図の色分け」で塗り直す'
}
