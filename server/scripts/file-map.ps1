<#
.SYNOPSIS
  ファイルの一覧(FILE-INDEX.md)を作る。ファイルごとに「パス ・ 先頭の注記の 1 文目」を 1 行で並べる(読むだけ・書くのは一覧だけ)。

.DESCRIPTION
  2026-11-22 に作った(利用者「1 から調べるのは面倒なので、ファイル構造とその内容を書いたファイルを作って」)。
  手で書く案内は server/FILE-MAP.md。こちらはその下の全部のファイルの一覧で、直したら流し直すだけで最新になる。

  注記の読み方(先頭の数十行だけを見る):
    PHP・JS・CSS・Kotlin・Java …… 最初の /* … */ か // の行
    sh・Python・PowerShell・YAML・conf …… 最初の # の行(#! と set などは飛ばす。ps1 は .SYNOPSIS の次の行)
    Python の """…"""・SQL の -- ・HTML の <!-- --> と <title>・Markdown の見出し・ipynb の最初の見出し

  **秘密の入りうるファイルは開かない**(.env・*.local.*・鍵・logto_config.php など。名前だけ並べる)。
  除く場所: vendor・node_modules・uploads・cache・__pycache__・組み立てた assets・控え・Old など。

.PARAMETER Repo
  Website(既定。server の下)か Test(Android のリポジトリ)。

.PARAMETER Out
  書き出す先。既定は Website なら Website/FILE-INDEX.md、Test なら Test/FILE-INDEX.md。

.EXAMPLE
  pwsh -File .\file-map.ps1

.EXAMPLE
  pwsh -File .\file-map.ps1 -Repo Test
#>
[CmdletBinding()]
param(
    [ValidateSet('Website', 'Test')]
    [string]$Repo = 'Website',
    [string]$Out = '',
    # オプションとその意味を出して終わる
    [switch]$Help
)

if ($Help) {
    $kmHelp = Join-Path $PSScriptRoot 'km-help.ps1'
    if (Test-Path $kmHelp) { & $kmHelp -Path $PSCommandPath } else { Get-Help $PSCommandPath -Detailed }
    exit 0
}

$ErrorActionPreference = 'Stop'

if ($Repo -eq 'Website') {
    $root = Split-Path $PSScriptRoot -Parent
    $title = 'Website'
} else {
    $root = Join-Path (Split-Path (Split-Path $PSScriptRoot -Parent) -Parent) 'Test'
    $title = 'Android(Test)'
}
if (-not (Test-Path $root)) { throw "見つかりません: $root" }
if ($Out -eq '') { $Out = Join-Path $root 'FILE-INDEX.md' }

# ---------------------------------------------------------------- 除くもの
$skipDirs = @('.git', '.gradle', '.idea', '.kotlin', 'build', 'node_modules', 'vendor', 'vendor-web', 'uploads', 'cache', '__pycache__',
    '.pytest_cache', 'backups', 'out', 'Old', 'Downloaded', 'map-backups', 'captures', 'release', 'debug', 'intermediates', 'generated', 'tmp',
    '.vite', '.serena', '.vscode', 'Downloads', 'OldMD', 'php_backup', '.claude', 'マップ_扉の整理_画像')
# 組み立てた物(手で書いていない)
$skipPaths = @('src/code/assets', 'src/editor/assets', 'src/html-host/assets', 'src/code/extensions', 'code-src/dist', 'editor-src/dist')
$binaryExt = @('.png', '.jpg', '.jpeg', '.gif', '.webp', '.ico', '.woff', '.woff2', '.ttf', '.otf', '.eot', '.apk', '.aab', '.jar', '.zip', '.gz',
    '.pdf', '.mp3', '.mp4', '.wasm', '.keystore', '.jks', '.so', '.bin', '.dat', '.db', '.sqlite', '.class', '.dex', '.onnx', '.gguf', '.pem', '.p12', '.lock')
# 秘密の入りうるもの(名前だけ。中は読まない)
function Test-Secret([string]$name) {
    if ($name -like '*.example') { return $false }
    if ($name -eq '.env' -or $name -like '.env.*' -or $name -like '*.env' -or $name -like '*.local.*') { return $true }
    if ($name -in @('logto_config.php', 'local.properties', 'keystore.properties', 'google-services.json')) { return $true }
    return ($name -like 'id_*' -or $name -like '*.key')
}

$rootFull = (Resolve-Path $root).Path.TrimEnd('\')
function Get-Rel([string]$full) { return $full.Substring($rootFull.Length + 1).Replace('\', '/') }

$files = [Collections.Generic.List[IO.FileInfo]]::new()
function Add-Dir([IO.DirectoryInfo]$dir) {
    foreach ($item in $dir.EnumerateFileSystemInfos()) {
        if ($item -is [IO.DirectoryInfo]) {
            if ($skipDirs -contains $item.Name) { continue }
            $rel = Get-Rel $item.FullName
            if ($skipPaths | Where-Object { $rel -eq $_ -or $rel.StartsWith($_ + '/') }) { continue }
            if (($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0) { continue }
            Add-Dir $item
        } else {
            if ($binaryExt -contains $item.Extension.ToLowerInvariant()) { continue }
            if ($item.Name -in @('FILE-INDEX.md')) { continue }
            # 直下に置いてある、利用者の文書(サイトの部品ではない。2026-12-26 に server\ の中身を直下へ上げてから隣り合う)
            if ($item.Directory.FullName -eq $rootFull -and $item.Extension -eq '.md' -and $item.Name -notin @('FILE-MAP.md')) { continue }
            $files.Add($item)
        }
    }
}
Add-Dir (Get-Item $rootFull)

# ---------------------------------------------------------------- 1 文目を取る
function Get-FirstSentence([string]$text) {
    $t = ($text -replace '\s+', ' ').Trim()
    $t = $t -replace '^[\*/#\-<!>=\s]+', ''
    # 括弧の外の最初の「。」で切る(括弧の中の「。」では切らない)
    $depth = 0
    for ($i = 0; $i -lt $t.Length; $i++) {
        $ch = $t[$i]
        if ($ch -eq '(' -or $ch -eq '(' -or $ch -eq '「') { $depth++ }
        elseif (($ch -eq ')' -or $ch -eq ')' -or $ch -eq '」') -and $depth -gt 0) { $depth-- }
        elseif ($ch -eq '。' -and $depth -eq 0) { $t = $t.Substring(0, $i + 1); break }
    }
    if ($t.Length -gt 140) { $t = $t.Substring(0, 139) + '…' }
    # 公開の控えに載る一覧なので、IP アドレスは伏せる(push-github-all.ps1 の検査に掛けない)
    $t = $t -replace '\b\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}\b', '<IP>'
    # 表の区切りを壊さない
    return $t.Replace('|', '\|')
}

function Get-Summary([IO.FileInfo]$f) {
    if (Test-Secret $f.Name) { return '(秘密の入りうるファイル。中は読まない)' }
    if ($f.Length -gt 5MB) { return '(大きいファイル)' }
    $ext = $f.Extension.ToLowerInvariant()
    try {
        $lines = Get-Content -LiteralPath $f.FullName -TotalCount 80 -Encoding UTF8 -ErrorAction Stop
    } catch { return '' }
    if ($null -eq $lines) { return '' }
    $lines = @($lines)
    $text = $lines -join "`n"

    if ($ext -eq '.ipynb') {
        # 取扱説明書は先頭の見出しがどれも「… —— 目次」なので、それを飛ばした最初の見出し
        foreach ($m in [regex]::Matches($text, '"#+\s*([^"\\]+)')) {
            $h = $m.Groups[1].Value
            if ($h -match '目次|取扱説明書 ——|最初に1回だけ実行する') { continue }
            return Get-FirstSentence $h
        }
        return ''
    }
    if ($ext -eq '.md') {
        $h = $lines | Where-Object { $_ -match '^#+\s' } | Select-Object -First 1
        if ($h) { return Get-FirstSentence ($h -replace '^#+\s*', '') }
        return ''
    }
    if ($ext -in @('.html', '.htm', '.xml', '.svg')) {
        $m = [regex]::Match($text, '(?s)<!--(.*?)-->')
        if ($m.Success -and $m.Groups[1].Value.Trim() -notmatch '^\[if') { return Get-FirstSentence $m.Groups[1].Value }
        $m = [regex]::Match($text, '(?s)<title>(.*?)</title>')
        if ($m.Success) { return Get-FirstSentence $m.Groups[1].Value }
        return ''
    }
    if ($ext -eq '.ps1' -or $ext -eq '.psm1') {
        $m = [regex]::Match($text, '(?s)\.SYNOPSIS\s*\n\s*(.+?)\n\s*\n')
        if ($m.Success) { return Get-FirstSentence $m.Groups[1].Value }
    }
    if ($ext -eq '.py') {
        $m = [regex]::Match($text, '(?s)^\s*(?:#[^\n]*\n\s*)*(?:"""|'''''')(.+?)(?:"""|''''''|\n\s*\n)')
        if ($m.Success) { return Get-FirstSentence $m.Groups[1].Value }
    }
    if ($ext -in @('.php', '.js', '.mjs', '.cjs', '.ts', '.css', '.kt', '.kts', '.java', '.gradle', '.c', '.h', '.cpp')) {
        # PHP の開き・declare・package・import・'use strict' を飛ばして、最初の注記
        $body = $text -replace '^\s*<\?php', '' -replace '(?m)^\s*(declare\s*\(.*?\);|namespace\s+[^;]+;|package\s+\S+|import\s+\S+.*|''use strict'';|"use strict";)\s*$', ''
        $m = [regex]::Match($body, '(?s)^\s*/\*+(.*?)\*/')
        if ($m.Success) {
            $inner = ($m.Groups[1].Value -split "`n" | ForEach-Object { $_ -replace '^\s*\*\s?', '' } | Where-Object { $_.Trim() -ne '' -and $_ -notmatch '^\s*@' }) -join ' '
            return Get-FirstSentence $inner
        }
        $m = [regex]::Match($body, '(?s)^\s*((?://[^\n]*\n\s*)+)')
        if ($m.Success) { return Get-FirstSentence (($m.Groups[1].Value -split "`n" | ForEach-Object { $_ -replace '^\s*//\s?', '' }) -join ' ') }
        # 先頭に無ければ、最初の /** */(クラスや関数の説明)
        $m = [regex]::Match($body, '(?s)/\*\*(.*?)\*/')
        if ($m.Success) {
            $inner = ($m.Groups[1].Value -split "`n" | ForEach-Object { $_ -replace '^\s*\*\s?', '' } | Where-Object { $_.Trim() -ne '' -and $_ -notmatch '^\s*@' }) -join ' '
            return Get-FirstSentence $inner
        }
        return ''
    }
    if ($ext -eq '.sql') {
        $c = $lines | Where-Object { $_ -match '^\s*--' } | Select-Object -First 3
        if ($c) { return Get-FirstSentence (($c | ForEach-Object { $_ -replace '^\s*--\s?', '' }) -join ' ') }
        return ''
    }
    # sh・yaml・conf・template・tables・txt など: 最初のまとまった # の行
    $comment = [Collections.Generic.List[string]]::new()
    foreach ($line in $lines) {
        if ($line -match '^#!') { continue }
        if ($line -match '^\s*#') {
            $s = ($line -replace '^\s*#+\s?', '').Trim()
            if ($s -match '^[-=\s]*$' -and $comment.Count -eq 0) { continue }
            if ($s -eq '') { if ($comment.Count -gt 0) { break } else { continue } }
            $comment.Add($s)
            if ($comment.Count -ge 3) { break }
            continue
        }
        if ($line.Trim() -eq '' -or $line -match '^\s*(set|shopt|umask)\s') { if ($comment.Count -gt 0) { break } else { continue } }
        break
    }
    if ($comment.Count -gt 0) { return Get-FirstSentence ($comment -join ' ') }
    return ''
}

# ---------------------------------------------------------------- 書き出す
$byDir = $files | Group-Object { $d = Split-Path (Get-Rel $_.FullName) -Parent; if ($d -eq '') { '.' } else { $d.Replace('\', '/') } } | Sort-Object Name
$sb = [Text.StringBuilder]::new()
[void]$sb.AppendLine("# ファイルの一覧 — $title")
[void]$sb.AppendLine('')
[void]$sb.AppendLine("台本 ``scripts/file-map.ps1`` が作る($(Get-Date -Format 'yyyy-MM-dd HH:mm'))。**手で直さない**(直すのは各ファイルの先頭の注記)。")
[void]$sb.AppendLine('手で書いた案内(全体の流れ・何を直すときにどこを見るか)は FILE-MAP.md。')
[void]$sb.AppendLine("ファイルの数: $($files.Count)(除いた場所: vendor・node_modules・uploads・cache・組み立てた assets・控え・Old ほか)")
[void]$sb.AppendLine('')
foreach ($group in $byDir) {
    [void]$sb.AppendLine("## $($group.Name)/")
    [void]$sb.AppendLine('')
    foreach ($f in ($group.Group | Sort-Object Name)) {
        $summary = Get-Summary $f
        # 注記がファイル名で始まるもの(「app.js app.js …」)は、名前を外す
        if ($summary.StartsWith($f.Name)) { $summary = $summary.Substring($f.Name.Length).Trim() }
        if ($summary -eq '') { [void]$sb.AppendLine("- ``$($f.Name)``") }
        else { [void]$sb.AppendLine("- ``$($f.Name)`` — $summary") }
    }
    [void]$sb.AppendLine('')
}
$text = $sb.ToString().Replace("`r`n", "`n")
[IO.File]::WriteAllText($Out, $text, [Text.UTF8Encoding]::new($false))
Write-Host "書きました: $Out($($files.Count) ファイル・$($byDir.Count) か所)"
