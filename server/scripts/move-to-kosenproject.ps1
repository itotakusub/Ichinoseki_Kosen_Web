<#
.SYNOPSIS
  Website・Test・3DGS を F:\KosenProject へ写し、元の場所に入口(ジャンクション)を残す。

.DESCRIPTION
  段は 2 つ。どちらも利用者が流す。

    -Step Copy    写すだけ。元のフォルダには触らない。最後にファイルの数と大きさを比べる(何度流してもよい)
    -Step Switch  元のフォルダの名前を「<名前>_移動前」に変え、同じ場所に入口を置く。
                  入口があるので、週次のバックアップ・デスクトップの近道・署名の設定・台本の中の場所はそのまま動く

  Test の組み立ての途中の物(build・.gradle・.kotlin)は写さない(作り直せる)。
  「_移動前」は消さない。何日か使って困らなければ、利用者が消す。

  入口だけを外すとき: cmd /c rmdir "C:\Users\<名前>\Documents\Website"  (/s を付けない。付けると移した先の中身まで消える)

.EXAMPLE
  pwsh -File move-to-kosenproject.ps1 -Step Copy
.EXAMPLE
  pwsh -File move-to-kosenproject.ps1 -Step Switch
#>
[CmdletBinding(DefaultParameterSetName = 'Run')]
param(
    # Copy = 写すだけ / Switch = 元の名前を変えて入口を置く
    [Parameter(Mandatory, ParameterSetName = 'Run')][ValidateSet('Copy', 'Switch')][string]$Step,
    # 移す前のフォルダがある所
    [string]$From = (Join-Path $HOME 'Documents'),
    # 移す先
    [string]$To = 'F:\KosenProject',
    # 移すフォルダの名前
    [string[]]$Names = @('Website', 'Test', '3DGS'),
    # オプションとその意味を出して終わる
    [Parameter(ParameterSetName = 'Help')][switch]$Help
)

# -Help: オプションとその意味を出して終わる(説明はこのファイルの先頭のコメントから km-help.ps1 が読む)
if ($Help) {
    $kmHelp = Join-Path $PSScriptRoot 'km-help.ps1'
    if (Test-Path $kmHelp) { & $kmHelp -Path $PSCommandPath } else { Get-Help $PSCommandPath -Detailed }
    exit 0
}
$ErrorActionPreference = 'Stop'
$skip = @{ Test = @('build', '.gradle', '.kotlin') }

function Get-Summary([string]$root, [string[]]$without) {
    $count = 0; $bytes = 0L
    $stack = [System.Collections.Generic.Stack[string]]::new(); $stack.Push($root)
    while ($stack.Count) {
        $dir = [IO.DirectoryInfo]::new($stack.Pop())
        foreach ($file in $dir.EnumerateFiles()) { $count++; $bytes += $file.Length }
        foreach ($sub in $dir.EnumerateDirectories()) {
            if ($sub.Name -in $without -or $sub.Attributes.HasFlag([IO.FileAttributes]::ReparsePoint)) { continue }
            $stack.Push($sub.FullName)
        }
    }
    [pscustomobject]@{ Count = $count; Bytes = $bytes }
}
function Test-Same([string]$name) {
    $without = @($skip[$name] | Where-Object { $_ })
    $a = Get-Summary (Join-Path $From $name) $without
    $b = Get-Summary (Join-Path $To $name) $without
    $same = $a.Count -eq $b.Count -and $a.Bytes -eq $b.Bytes
    $mark = if ($same) { 'OK  ' } else { 'NG  ' }
    Write-Host ("  {0} {1}: 元 {2:n0} 個 {3:n2} GB / 先 {4:n0} 個 {5:n2} GB" -f $mark, $name, $a.Count, ($a.Bytes / 1GB), $b.Count, ($b.Bytes / 1GB))
    return $same
}

foreach ($name in $Names) {
    $item = Get-Item -LiteralPath (Join-Path $From $name) -Force
    if ($item.Attributes.HasFlag([IO.FileAttributes]::ReparsePoint)) { throw "$name はもう入口になっています(移し終えています)。" }
}

if ($Step -eq 'Copy') {
    New-Item -ItemType Directory -Force $To | Out-Null
    foreach ($name in $Names) {
        Write-Host "写しています: $name"
        $robo = @((Join-Path $From $name), (Join-Path $To $name), '/E', '/COPY:DAT', '/DCOPY:DAT', '/XJ', '/MT:8', '/R:1', '/W:1', '/NFL', '/NDL', '/NP', '/NJH')
        if ($skip[$name]) { $robo += '/XD'; $robo += $skip[$name] }
        robocopy @robo
        if ($LASTEXITCODE -ge 8) { throw "$name を写せませんでした(robocopy $LASTEXITCODE)。元のフォルダは変わっていません。" }
    }
}
Write-Host '比べています'
$bad = @($Names | Where-Object { -not (Test-Same $_) })
if ($bad.Count) { throw "数か大きさが合いません: $($bad -join '、')。開いているアプリを閉じて、もう一度 -Step Copy を流してください。元のフォルダは変わっていません。" }
if ($Step -eq 'Copy') { Write-Host '写し終えました。次は -Step Switch です。'; exit 0 }

foreach ($name in $Names) {
    $old = Join-Path $From $name
    $kept = "${name}_移動前"
    if (Test-Path -LiteralPath (Join-Path $From $kept)) { throw "$kept がもうあります。" }
    Rename-Item -LiteralPath $old -NewName $kept
    try {
        New-Item -ItemType Junction -Path $old -Target (Join-Path $To $name) | Out-Null
    } catch {
        Rename-Item -LiteralPath (Join-Path $From $kept) -NewName $name
        throw
    }
    Write-Host "  OK   $old → $(Join-Path $To $name)(元は $kept)"
}
Write-Host '切り替えました。'