<#
.SYNOPSIS
  本番の証明書に、足りない名前を足す(引数なしで動かすだけ)。

.DESCRIPTION
  2026-12-26 に作った(利用者「証明書の取得の際のコマンド文が長くなっているので短く簡単に実行できるように」)。

    1. このサイトが使うのに証明書に無い名前を調べる
    2. あれば見せて、足してよいかを聞く
    3. 今ある名前は全部残したまま足し、nginx に読み込ませる(サイトは止まらない)

  足りない名前が無ければ、残り日数を出して終わる。中身はホストの scripts/host-cert.sh(missing・add・status)。
  先に要るもの: DNS にその名前があること・新しい版を配備してあること。

.PARAMETER Name
  足す名前(walk のように前だけでもよい)。省くと、足りない名前を自分で探す

.PARAMETER DryRun
  試験用の発行元で手順だけ通す(本物の証明書は変えない)

.PARAMETER Yes
  聞かずに足す

.EXAMPLE
  pwsh -File .\cert.ps1

.EXAMPLE
  pwsh -File .\cert.ps1 walk
#>
[CmdletBinding()]
param(
    [Parameter(Position = 0, ValueFromRemainingArguments)][string[]]$Name = @(),
    [switch]$DryRun,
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
foreach ($n in $Name) { if ($n -notmatch '^[A-Za-z0-9]([A-Za-z0-9.-]*[A-Za-z0-9])?$') { throw "名前の形が違います: $n" } }

. (Join-Path $PSScriptRoot 'km-ssh.ps1')
Initialize-KmSsh -HostName $HostName -User $User -KeyPath $KeyPath -Port $Port -Interactive:$Interactive
Assert-KmSshReady

<# host-cert.sh を 1 回動かす。戻り 出力の行と終了コード。証明書の発行は 1 分ほどかかることがある #>
function Invoke-HostCert([string]$Arguments) {
    $out = @(Invoke-KmSshStdin -AllowFailure -TimeoutSec 300 -Script "cd '$RemotePath' || exit 1`nsh ./scripts/host-cert.sh $Arguments </dev/null 2>&1`necho `"=KM_EXIT=`$?`"")
    $last = $out | Where-Object { $_ -match '^=KM_EXIT=(\d+)$' } | Select-Object -Last 1
    if (-not $last) { $out | Select-Object -First 20 | ForEach-Object { Write-Host "  $_" }; throw '本番から結果を読み切れませんでした。' }
    [pscustomobject]@{ Lines = @($out | Where-Object { $_ -notmatch '^=KM_EXIT=' }); Code = [int]($last -replace '^=KM_EXIT=', '') }
}

$names = $Name
if ($names.Count -eq 0) {
    $found = Invoke-HostCert 'missing'
    if ($found.Lines -match '^知らない引数|のどれかを指定してください') { throw 'ホストの host-cert.sh が前の版です。先に配備してください(deploy-to-host.ps1 -Backup -Yes)。' }
    if ($found.Code -ne 0) { $found.Lines | ForEach-Object { Write-Host "  $_" }; exit 1 }
    $names = @($found.Lines | Where-Object { $_ -match '^[a-z0-9.-]+$' })
    if ($names.Count -eq 0) {
        Write-Host '足りない名前はありません。' -ForegroundColor Green
        $state = Invoke-HostCert 'status'; $state.Lines | ForEach-Object { Write-Host "  $_" }
        exit $state.Code
    }
}
Write-Host '証明書に足す名前:'; $names | ForEach-Object { Write-Host "  $_" -ForegroundColor Cyan }
if (-not $Yes -and -not $DryRun) {
    if ((Read-Host '足しますか? 今ある名前はそのまま残ります [y/N]') -notmatch '^[yY]') { Write-Host 'やめました。何も変えていません。'; exit 0 }
}
$done = Invoke-HostCert ("add $($names -join ' ')" + $(if ($DryRun) { ' --dry-run' } else { '' }))
$done.Lines | ForEach-Object { Write-Host "  $_" }
if ($done.Code -ne 0) {
    # 発行のあとの確かめ(nginx の設定・新しい証明書が出ているか)で止まることもある。そのときは証明書はもう新しい
    if ($done.Lines -match '^\s*取れました:') { Write-Host '証明書は新しくなりましたが、そのあとの確かめで止まりました。上の ★ の行を見てください。' -ForegroundColor Yellow }
    else { Write-Host '足せませんでした。証明書は前のままです。' -ForegroundColor Yellow }
    exit 1
}
Write-Host $(if ($DryRun) { '試しは通りました。本物は変えていません。' } else { '終わりました。' }) -ForegroundColor Green