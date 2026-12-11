<#
.SYNOPSIS
  検証機(既定 192.168.3.31)で人狼の台本(jinro/bin/simulate.php)を 1 本で流す。DB の通しまで。

.DESCRIPTION
  段 16-17(2026-11-17、利用者「毎回 1 時間やるのは無理なので、テストで簡易的に回せるように」)。
  simulate.php の DB の部は本物の表(game_state など)を使ってゲームを進めるので、CPU の働き手(jinro-cpu)が
  同じゲームに手を出さないよう止めてから流し、終われば(失敗しても)必ず起こし直す。

    1. (-Sync のときだけ)testhost-sync.ps1 -SkipData で手元のコードを配備する
    2. 足りない移行を当てる(bin/migrate.php。検証機の DB だけ)
    3. docker compose stop jinro-cpu
    4. docker compose exec -T -u www-data jinro php bin/simulate.php(-PureOnly なら --pure)
    5. docker compose start jinro-cpu(4 が失敗しても)
    6. 合否と、失敗した行(FAIL)を出す

  ## 決まり(利用者の指示)

  - **本番では流さない。** 本番の名前は断り、LAN の IP だけ・検証機の印(/etc/kosenmap-test-host と KM_ENV=local)を確かめる
  - **検証機では控え(バックアップ)を作らない。GitHub へ送らない。** このスクリプトはどちらもしない
  - 台本はゲームを 1 つ最後まで進めるので、検証機で遊んでいるゲームは終わる

    .\jinro-sim-testhost.ps1              2〜6
    .\jinro-sim-testhost.ps1 -Sync        1〜6(先にコードを配備)
    .\jinro-sim-testhost.ps1 -PureOnly    DB を使わない試験だけ(jinro-cpu は止めない)

  保存は BOM 付き UTF-8・LF。
#>
[CmdletBinding()]
param(
    [string]$HostName = '192.168.3.31',
    [string]$User = 'kmops',
    [string]$KeyPath = "$env:USERPROFILE\.ssh\km_test30_ops",
    [string]$RemotePath = '/opt/kosenmap',
    [switch]$Sync,
    [switch]$PureOnly,
    [switch]$Help
)

if ($Help) {
    $kmHelp = Join-Path $PSScriptRoot 'km-help.ps1'
    if (Test-Path $kmHelp) { & $kmHelp -Path $PSCommandPath } else { Get-Help $PSCommandPath -Detailed }
    exit 0
}

$ErrorActionPreference = 'Stop'
Set-StrictMode -Version 3.0

# 本番の名前・公開のアドレスには流さない(testhost-sync.ps1 と同じ確かめ)
foreach ($p in @('ito4.jp', 'ito8795.com')) {
    if ($HostName -eq $p -or $HostName.EndsWith(".$p")) { throw "本番の名前($HostName)には流しません。" }
}
$addr = $null
if (-not [Net.IPAddress]::TryParse($HostName, [ref]$addr)) { throw "$HostName は IP ではありません(検証機の LAN の IP を渡してください)。" }
$b = $addr.GetAddressBytes()
if (-not (($b[0] -eq 10) -or ($b[0] -eq 192 -and $b[1] -eq 168) -or ($b[0] -eq 172 -and $b[1] -ge 16 -and $b[1] -le 31))) {
    throw "$HostName は LAN のアドレスではありません。"
}
if (-not (Test-Path $KeyPath)) { throw "鍵がありません: $KeyPath" }

$ssh = @('-i', $KeyPath, '-o', 'IdentitiesOnly=yes', '-o', 'BatchMode=yes', '-o', 'ConnectTimeout=10', "$User@$HostName")
& ssh @ssh "test -f /etc/kosenmap-test-host && grep -qx 'KM_ENV=local' $RemotePath/.env"
if ($LASTEXITCODE -ne 0) { throw "$HostName に検証機の印(/etc/kosenmap-test-host と KM_ENV=local)がありません。止めます。" }

$started = Get-Date

if ($Sync) {
    Write-Host ''
    Write-Host "==================== 1. コードを配備(testhost-sync.ps1 -SkipData)→ $HostName" -ForegroundColor Cyan
    & pwsh -NoProfile -File (Join-Path $PSScriptRoot 'testhost-sync.ps1') -HostName $HostName -User $User -KeyPath $KeyPath -RemotePath $RemotePath -SkipData
    if ($LASTEXITCODE -ne 0) { throw "配備が失敗しました(終了コード $LASTEXITCODE)。台本は流していません。" }
}

if ($PureOnly) {
    Write-Host ''
    Write-Host '==================== DB を使わない試験(simulate.php --pure)' -ForegroundColor Cyan
    $out = & ssh @ssh "cd $RemotePath && docker compose exec -T -u www-data jinro php bin/simulate.php --pure </dev/null 2>&1"
    $code = $LASTEXITCODE
} else {
    Write-Host ''
    Write-Host '==================== 2. 足りない移行を当てる(検証機の DB だけ)' -ForegroundColor Cyan
    & ssh @ssh "cd $RemotePath && docker compose exec -T -u www-data jinro php bin/migrate.php </dev/null"
    if ($LASTEXITCODE -ne 0) { throw "移行が失敗しました(終了コード $LASTEXITCODE)。台本は流していません。" }

    Write-Host ''
    Write-Host '==================== 3〜5. jinro-cpu を止めて台本を流し、必ず起こし直す' -ForegroundColor Cyan
    # 1 回の ssh の中で止める → 流す → 起こすを済ませる(途中で ssh が切れても trap で起こし直す)
    $remote = @"
set -u
cd $RemotePath
trap 'docker compose start jinro-cpu >/dev/null 2>&1' EXIT
docker compose stop jinro-cpu >/dev/null 2>&1
docker compose exec -T -u www-data jinro php bin/simulate.php </dev/null 2>&1
rc=`$?
docker compose start jinro-cpu >/dev/null 2>&1 && echo '(jinro-cpu を起こし直しました)'
exit `$rc
# end
"@
    $out = ($remote -replace "`r", '') | & ssh @ssh 'bash -s'
    $code = $LASTEXITCODE
}

$out | ForEach-Object { Write-Host $_ }
$fails = @($out | Where-Object { $_ -match '^\s*FAIL\b' })
Write-Host ''
if ($code -eq 0 -and $fails.Count -eq 0) {
    Write-Host ("台本は全部通りました({0:mm\:ss})。控えは作っていません・GitHub へは送っていません。" -f ((Get-Date) - $started)) -ForegroundColor Green
    exit 0
}
Write-Host "台本が失敗しました(終了コード $code・FAIL $($fails.Count) 行):" -ForegroundColor Red
$fails | ForEach-Object { Write-Host "  $_" -ForegroundColor Red }
exit 1
