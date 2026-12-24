<#
.SYNOPSIS
  Website・Test・3DGS を F:\KosenProject へ写し、元の場所に入口(ジャンクション)を残す。最後に元のフォルダを消す。

.DESCRIPTION
  段は 3 つ。どれも利用者が流す。

    -Step Copy    写すだけ。元のフォルダには触らない。最後にファイルの数と大きさを比べる(何度流してもよい)
    -Step Switch  元のフォルダの名前を「<名前>_移動前」に変え、同じ場所に入口を置く。
                  入口があるので、週次のバックアップ・デスクトップの近道・署名の設定・台本の中の場所はそのまま動く
    -Step Delete  「<名前>_移動前」を消す。**ごみ箱には入らず、元に戻せない。** 消す前に次を確かめ、1 つでも外れたら何も消さない
                    - 元の場所が、移した先を指す入口になっている
                    - 移動前にあったファイルが、移した先に全部ある(移動前の方が新しいファイルも無い)
                  そのうえで、消す物と大きさを出し、「消す」と打ったときだけ消す(-WhatIfOnly なら確かめるだけ)

  Test の組み立ての途中の物(build・.gradle・.kotlin)は写さない(作り直せる)。
  Delete は、何日か使って困らないのを見てから流す。移したあとで先のファイルを消した・名前を変えたときも「先に無い」と出て止まる。
  一覧を見て、消してよい物だけなら -AllowMissing を付ける。

  入口だけを外すとき: cmd /c rmdir "C:\Users\<名前>\Documents\Website"  (/s を付けない。付けると移した先の中身まで消える)

.EXAMPLE
  pwsh -File move-to-kosenproject.ps1 -Step Copy
.EXAMPLE
  pwsh -File move-to-kosenproject.ps1 -Step Switch
.EXAMPLE
  pwsh -File move-to-kosenproject.ps1 -Step Delete -WhatIfOnly
.EXAMPLE
  pwsh -File move-to-kosenproject.ps1 -Step Delete
#>
[CmdletBinding(DefaultParameterSetName = 'Run')]
param(
    # Copy = 写すだけ / Switch = 元の名前を変えて入口を置く / Delete = 元のフォルダ(_移動前)を消す
    [Parameter(Mandatory, ParameterSetName = 'Run')][ValidateSet('Copy', 'Switch', 'Delete')][string]$Step,
    # 移す前のフォルダがある所
    [string]$From = (Join-Path $HOME 'Documents'),
    # 移す先
    [string]$To = 'F:\KosenProject',
    # 移すフォルダの名前
    [string[]]$Names = @('Website', 'Test', '3DGS'),
    # Delete: 確かめるだけ(消さない)
    [switch]$WhatIfOnly,
    # Delete: 移動前にしか無い・移動前の方が新しいファイルがあっても消す(一覧を見てから付ける)
    [switch]$AllowMissing,
    # Delete: 「消す」と打つのを省く
    [switch]$Yes,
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

# 移動前のフォルダを見て回る。先に無い・移動前の方が新しいファイルと、途中にある入口を集める
function Compare-Kept([string]$kept, [string]$dest, [string[]]$without) {
    $lost = [System.Collections.Generic.List[string]]::new(); $links = [System.Collections.Generic.List[string]]::new()
    $count = 0; $bytes = 0L; $skipped = 0L
    $stack = [System.Collections.Generic.Stack[object]]::new(); $stack.Push([pscustomobject]@{ Path = $kept; Skip = $false })
    while ($stack.Count) {
        $here = $stack.Pop(); $dir = [IO.DirectoryInfo]::new($here.Path)
        foreach ($file in $dir.EnumerateFiles()) {
            $count++; $bytes += $file.Length
            if ($here.Skip) { $skipped += $file.Length; continue }
            $relative = $file.FullName.Substring($kept.Length + 1)
            $other = [IO.FileInfo]::new((Join-Path $dest $relative))
            if (-not $other.Exists) { $lost.Add("先に無い: $relative") }
            elseif ($file.LastWriteTimeUtc -gt $other.LastWriteTimeUtc.AddSeconds(2)) { $lost.Add("移動前の方が新しい: $relative") }
            elseif ($file.Length -ne $other.Length -and $other.LastWriteTimeUtc -le $file.LastWriteTimeUtc.AddSeconds(2)) { $lost.Add("大きさが違う: $relative") }
        }
        foreach ($sub in $dir.EnumerateDirectories()) {
            if ($sub.Attributes.HasFlag([IO.FileAttributes]::ReparsePoint)) { $links.Add($sub.FullName); continue }
            $stack.Push([pscustomobject]@{ Path = $sub.FullName; Skip = $here.Skip -or $sub.Name -in $without })
        }
    }
    [pscustomobject]@{ Lost = $lost; Links = $links; Count = $count; Bytes = $bytes; Skipped = $skipped }
}

if ($Step -eq 'Delete') {
    $targets = [System.Collections.Generic.List[string]]::new(); $stop = $false; $total = 0L
    foreach ($name in $Names) {
        $kept = Join-Path $From "${name}_移動前"; $dest = Join-Path $To $name
        if (-not (Test-Path -LiteralPath $kept)) { Write-Host "  --   ${name}: 移動前のフォルダはもうありません"; continue }
        $door = Get-Item -LiteralPath (Join-Path $From $name) -Force -ErrorAction SilentlyContinue
        $aim = if ($door -and $door.LinkType -eq 'Junction') { [string]@($door.Target)[0] } else { '' }
        if ($aim.TrimEnd('\') -ne $dest.TrimEnd('\') -or -not (Test-Path -LiteralPath $dest)) {
            Write-Host "  NG   ${name}: 元の場所が $dest を指す入口になっていません(-Step Switch が済んでいない)"; $stop = $true; continue
        }
        if ((Get-Item -LiteralPath $kept -Force).Attributes.HasFlag([IO.FileAttributes]::ReparsePoint)) { Write-Host "  NG   ${name}: 移動前のフォルダが入口です"; $stop = $true; continue }
        $look = Compare-Kept $kept $dest @($skip[$name] | Where-Object { $_ })
        $total += $look.Bytes
        Write-Host ("  {0}   {1}: {2:n0} 個 {3:n2} GB{4}" -f $(if ($look.Lost.Count -or $look.Links.Count) { '??' } else { 'OK' }), $kept, $look.Count, ($look.Bytes / 1GB),
            $(if ($look.Skipped) { "(うち写していない組み立ての途中の物 {0:n2} GB。作り直せる)" -f ($look.Skipped / 1GB) } else { '' }))
        $look.Lost | Select-Object -First 30 | ForEach-Object { Write-Host "         $_" }
        if ($look.Lost.Count -gt 30) { Write-Host "         … ほか $($look.Lost.Count - 30) 個" }
        if ($look.Lost.Count -and -not $AllowMissing) { $stop = $true }
        if ($look.Links.Count) { $look.Links | ForEach-Object { Write-Host "         中に入口がある: $_" }; $stop = $true }
        $targets.Add($kept)
    }
    if ($stop) { throw '確かめに通らなかったので、何も消していません。上の一覧を見てください。' }
    if (-not $targets.Count) { Write-Host '消す物はありません。'; exit 0 }
    if ($WhatIfOnly) { Write-Host ("確かめただけです。消すと {0:n2} GB 空きます。" -f ($total / 1GB)); exit 0 }
    if (-not $Yes) {
        Write-Host ''
        Write-Host ("上の {0} つを消します({1:n2} GB)。ごみ箱には入らず、元に戻せません。{2} は消しません。" -f $targets.Count, ($total / 1GB), $To)
        if ((Read-Host '消すなら「消す」と打ってください') -ne '消す') { Write-Host 'やめました。何も消していません。'; exit 0 }
    }
    foreach ($kept in $targets) {
        Remove-Item -LiteralPath $kept -Recurse -Force
        Write-Host "  OK   消しました: $kept"
    }
    exit 0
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