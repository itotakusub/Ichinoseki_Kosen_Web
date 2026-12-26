<#
.SYNOPSIS
  この PC の Docker Desktop(Hyper-V)で、本番と同じ一式を「検証するときだけ」起こす・止める(段 21。2026-11-24)。

.DESCRIPTION
  利用者の決め(2026-11-24): 本番と同じ一式を WSL ではなく Hyper-V で・PC は常時起動しない・Docker は検証するときだけ・
  RAM は Docker 全体で 4GB まで(スワップなし)・データは機密を抜いた本番の写し・サービスは毎回すべて・サインインも任せる。

  置き場は C:\KosenMapLocal(**リポジトリの外・git の外**。GitHub に送らない・控えを作らない)。
    app\            作業ツリーの写し(robocopy)+ .env(この PC だけの新しい秘密)+ certs\ + local-state\
    Old\            書き換える前の Docker Desktop の設定など(消さずに置く)
    _opened\        控えを開いた平文の置き場。**seed が終わると(失敗しても)消す**

  compose は本番の 3 枚 + compose.local.yaml(検証機と同じ)+ compose.desktop.yaml(127.0.0.1 だけ・restart "no"・網の別名)。

  コマンド:
    setup   初回。Docker Desktop の設定(VM 3GB・スワップ 0・CPU 4・自動起動しない)・置き場・.env・自作 CA と証明書
    up      Docker を起こす → 作業ツリーを写す → 全サービスを build して起こす → 健康を待つ → web の中で check.php
    seed    最新の控えを開き、使い捨ての MariaDB で抜いてから手元の DB へ入れる・ダミーのファイル・本番の秘密と一致しないか
    logto   Logto を本番の形に組む(Console で作った m2m が .env に要る)。ダミーの利用者は local-state\dummy-accounts.txt
    down    全サービスを止め(データは残す)、Docker Desktop も止める
    status  動いているか・メモリ(VM の上限・コンテナの使用・Windows 側の Docker の部品)
    logs    compose logs(-Service で絞る)
    compose 残りの引数をそのまま docker compose へ(例: desktop-local.ps1 compose ps)

  **どのコマンドも、名前が *.localhost か *.test でなければ止まる**(本番の名前・IP には向かない)。

.EXAMPLE
  pwsh -File scripts\desktop-local.ps1 setup
.EXAMPLE
  pwsh -File scripts\desktop-local.ps1 up
.EXAMPLE
  pwsh -File scripts\desktop-local.ps1 down
#>
[CmdletBinding()]
param(
    [Parameter(Position = 0)]
    [ValidateSet('setup', 'up', 'seed', 'images', 'logto', 'down', 'status', 'logs', 'compose')]
    [string]$Command = 'status',
    # 置き場(リポジトリの外)
    [string]$Root = 'C:\KosenMapLocal',
    # 手元の名前(*.localhost か *.test)
    [string]$Domain = 'kosenmap.localhost',
    # Docker Desktop の VM のメモリ(MiB)。Windows 側の部品(約 0.7GB)と合わせて 4GB 以内に
    [int]$MemoryMiB = 3072,
    [int]$Cpus = 4,
    # up で build を飛ばす
    [switch]$NoBuild,
    # seed で本番の公開の画像(色分けの絵・階の画像)も写す(本番は読むだけ)
    [switch]$CopyPublicImages,
    # logto: ダミーの利用者に足りない人狼のロールを付ける(dummy_admin は jinro-admin、dummy_user1・2 は jinro-player)
    [switch]$GrantJinro,
    [string]$ProdHost = 'ito4.jp',
    [string]$ProdUser = 'kmops',
    [string]$ProdKeyPath = "$env:USERPROFILE\.ssh\km_ops",
    # logs の対象
    [string]$Service = '',
    # compose に渡す残りの引数
    [Parameter(ValueFromRemainingArguments = $true)]
    [string[]]$Rest = @(),
    [switch]$Help
)

if ($Help) {
    $kmHelp = Join-Path $PSScriptRoot 'km-help.ps1'
    if (Test-Path $kmHelp) { & $kmHelp -Path $PSCommandPath } else { Get-Help $PSCommandPath -Detailed }
    exit 0
}

$ErrorActionPreference = 'Stop'

$ServerDir = Split-Path -Parent $PSScriptRoot
$RepoRoot = $ServerDir   # 2026-12-26 から、リポジトリの中身は直下に在る(server\ は無い)
$App = Join-Path $Root 'app'
$EnvFile = Join-Path $App '.env'
$ProdDomains = @('ito4.jp', 'ito8795.com')
$ComposeFiles = 'compose.yaml;compose.vps.yaml;compose.local.yaml;compose.desktop.yaml'
$ProjectName = 'kosenmap-local'
# 道具のコンテナ(sh・docker の CLI・awk)。local-sanitize.sh をこの中で流す
$HelperImage = 'docker:29-cli'

$DockerExe = (Get-Command docker -ErrorAction SilentlyContinue).Source
if (-not $DockerExe) { $DockerExe = 'C:\Program Files\Docker\Docker\resources\bin\docker.exe' }
if (-not (Test-Path $DockerExe)) { throw "docker が見つかりません: $DockerExe" }
# docker-credential-desktop(イメージを取るときに docker が呼ぶ)が同じフォルダにある。PATH に無いと pull が止まる
$dockerBin = Split-Path -Parent $DockerExe
if (($env:PATH -split ';') -notcontains $dockerBin) { $env:PATH = "$dockerBin;$env:PATH" }
$OpensslExe = @('C:\Program Files\OpenSSL-Win64\bin\openssl.exe', 'C:\Program Files\Git\usr\bin\openssl.exe') | Where-Object { Test-Path $_ } | Select-Object -First 1

function Say([string]$t) { Write-Host $t }
function Head([string]$t) { Write-Host ''; Write-Host "== $t" -ForegroundColor Cyan }
function Ok([string]$t) { Write-Host "  OK   $t" -ForegroundColor Green }
function Note([string]$t) { Write-Host "  注意 $t" -ForegroundColor Yellow }

# ---------------------------------------------------------------- 守り
function Assert-KmDesktopTarget {
    $name = $Domain.ToLowerInvariant()
    if ($name -notmatch '^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)*\.(localhost|test)$') {
        throw "名前は *.localhost か *.test にしてください(この PC の中だけの名前): $Domain"
    }
    foreach ($p in $ProdDomains) {
        if ($name -eq $p -or $name.EndsWith(".$p") -or $name.Contains("$p.")) { throw "本番の名前($p)は使えません: $Domain" }
    }
    $full = [IO.Path]::GetFullPath($Root).TrimEnd('\') + '\'
    $repo = [IO.Path]::GetFullPath($RepoRoot).TrimEnd('\') + '\'
    if ($full.StartsWith($repo, [StringComparison]::OrdinalIgnoreCase) -or $repo.StartsWith($full, [StringComparison]::OrdinalIgnoreCase)) {
        throw "置き場はリポジトリ($RepoRoot)の外にしてください(.env と証明書を GitHub や配備に混ぜない): $Root"
    }
    if (Test-Path $EnvFile) {
        if ((Get-EnvValue 'KM_ENV') -ne 'local') { throw "$EnvFile が KM_ENV=local ではありません。止めます。" }
        $envDomain = Get-EnvValue 'KM_DOMAIN'
        if ($envDomain -and $envDomain -ne $name) { throw "$EnvFile の KM_DOMAIN($envDomain)と -Domain($Domain)が違います。" }
    }
}

# ---------------------------------------------------------------- .env(UTF-8・BOM なし・LF)
function Read-EnvLines { if (Test-Path $EnvFile) { return @([IO.File]::ReadAllText($EnvFile) -split "`n" | ForEach-Object { $_.TrimEnd("`r") }) } return @() }
function Get-EnvValue([string]$Key) {
    $line = Read-EnvLines | Where-Object { $_ -match "^$([regex]::Escape($Key))=" } | Select-Object -Last 1
    if ($null -eq $line) { return '' }
    return ($line.Substring($Key.Length + 1)).Trim('"', "'")
}
function Set-EnvValue([string]$Key, [string]$Value) {
    if ($Value -match "[`r`n]") { throw "書けない値です: $Key" }
    $lines = [Collections.Generic.List[string]]::new()
    $lines.AddRange([string[]](Read-EnvLines))
    while ($lines.Count -gt 0 -and $lines[$lines.Count - 1] -eq '') { $lines.RemoveAt($lines.Count - 1) }
    $found = $false
    for ($i = 0; $i -lt $lines.Count; $i++) { if ($lines[$i] -match "^$([regex]::Escape($Key))=") { $lines[$i] = "$Key=$Value"; $found = $true } }
    if (-not $found) { $lines.Add("$Key=$Value") }
    [IO.File]::WriteAllText($EnvFile, (($lines -join "`n") + "`n"), [Text.UTF8Encoding]::new($false))
}
function New-KmSecret { $b = [byte[]]::new(24); [Security.Cryptography.RandomNumberGenerator]::Fill($b); return [Convert]::ToHexString($b).ToLowerInvariant() }

# ---------------------------------------------------------------- Docker Desktop
function Test-KmDocker { & $DockerExe info --format '{{.ServerVersion}}' *> $null; return ($LASTEXITCODE -eq 0) }
function Start-KmDocker {
    if (Test-KmDocker) { Ok 'Docker は動いています'; return }
    Say '  Docker Desktop を起こします(数十秒〜数分)'
    & $DockerExe desktop start --timeout 600 | Out-Null
    for ($i = 0; $i -lt 120 -and -not (Test-KmDocker); $i++) { Start-Sleep -Seconds 5 }
    if (-not (Test-KmDocker)) { throw 'Docker Desktop が起きませんでした(docker desktop status)。' }
    Ok "Docker が起きました(VM のメモリ $([math]::Round([double](& $DockerExe info --format '{{.MemTotal}}') / 1GB, 2)) GB)"
}
function Get-KmDockerProcs { Get-Process -ErrorAction SilentlyContinue | Where-Object { $_.Name -match '^(Docker Desktop|com\.docker\..*|vmmem.*|docker-sandbox)$' } }
function Stop-KmDocker {
    if (-not (Get-KmDockerProcs)) { Ok 'Docker Desktop は止まっています'; return }
    Say '  Docker Desktop を止めます'
    & $DockerExe desktop stop --timeout 300 | Out-Null
    for ($i = 0; $i -lt 60 -and (Get-KmDockerProcs | Where-Object Name -match '^(com\.docker\.backend|vmmem.*)$'); $i++) { Start-Sleep -Seconds 2 }
    $left = Get-KmDockerProcs
    if ($left) { Note "まだ残っている部品: $(($left | ForEach-Object Name | Sort-Object -Unique) -join ', ')" } else { Ok 'Docker Desktop を止めました(メモリは戻りました)' }
}
function Set-KmDockerSettings {
    $path = Join-Path $env:APPDATA 'Docker\settings-store.json'
    if (-not (Test-Path $path)) { throw "Docker Desktop の設定がありません: $path" }
    $json = Get-Content -Raw $path | ConvertFrom-Json -AsHashtable
    if ([string]$json['EngineTypeWindows'] -ne 'hyper-v') { Note "裏方が Hyper-V ではありません($($json['EngineTypeWindows']))。Docker Desktop の設定で Hyper-V にしてください" }
    $want = [ordered]@{ AutoStart = $false; OpenUIOnStartupDisabled = $true; MemoryMiB = $MemoryMiB; SwapMiB = 0; Cpus = $Cpus }
    $diff = @($want.Keys | Where-Object { -not $json.ContainsKey($_) -or "$($json[$_])" -ne "$($want[$_])" })
    if ($diff.Count -eq 0) { Ok "Docker Desktop の設定はそのまま(VM $MemoryMiB MiB・スワップ 0・CPU $Cpus・自動起動しない)"; return }
    Stop-KmDocker
    $old = Join-Path $Root 'Old'
    New-Item -ItemType Directory -Force $old | Out-Null
    Copy-Item $path (Join-Path $old ("settings-store-" + (Get-Date -Format 'yyyyMMdd-HHmmss') + '.json'))
    foreach ($k in $want.Keys) { $json[$k] = $want[$k] }
    [IO.File]::WriteAllText($path, ($json | ConvertTo-Json -Depth 30), [Text.UTF8Encoding]::new($false))
    Ok "Docker Desktop の設定を書きました: $($diff -join '・')(前の設定は $old)"
}

# ---------------------------------------------------------------- compose
function Invoke-Dc {
    # 引数は $args のまま渡す(param を書くと -d・-q を PowerShell の共通の引数として取られる)
    $dcArgs = @($args)
    Push-Location $App
    try {
        # パイプで渡されたもの(SQL・テンプレート)は標準入力としてそのまま渡す
        if ($MyInvocation.ExpectingInput) { $input | & $DockerExe compose --project-directory $App @dcArgs }
        else { & $DockerExe compose --project-directory $App @dcArgs }
    } finally { Pop-Location }
}

# root で MariaDB に SQL を流す(SQL は標準入力。パスワードは引数に載せない。host-jinro-db.sh と同じ)
function Invoke-KmRootSql([string]$Sql) {
    $Sql | Invoke-Dc exec -T mariadb sh -c 'MYSQL_PWD="$MARIADB_ROOT_PASSWORD"; export MYSQL_PWD; exec mariadb -uroot -N -B'
    if ($LASTEXITCODE -ne 0) { throw 'MariaDB に SQL を流せませんでした。' }
}

# 人狼ゲームの DB(scripts/host-jinro-db.sh の 1〜5 と同じ。何度流してもよい)
function Initialize-KmJinroDb {
    $pass = Get-EnvValue 'JINRO_DB_PASS'
    if (-not $pass) { $pass = New-KmSecret; Set-EnvValue 'JINRO_DB_PASS' $pass }
    if ($pass -notmatch '^[A-Za-z0-9]+$') { throw 'JINRO_DB_PASS に英数字以外が入っています(空にして流し直すと作り直します)。' }
    Invoke-KmRootSql ((
        "CREATE DATABASE IF NOT EXISTS ``wolf_game`` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;",
        "CREATE USER IF NOT EXISTS 'jinro_app'@'172.30.7.%' IDENTIFIED BY '$pass' REQUIRE SSL;",
        "ALTER USER 'jinro_app'@'172.30.7.%' IDENTIFIED BY '$pass' REQUIRE SSL;",
        "GRANT SELECT, INSERT, UPDATE, DELETE, CREATE, INDEX, REFERENCES ON ``wolf_game``.* TO 'jinro_app'@'172.30.7.%';",
        'FLUSH PRIVILEGES;') -join "`n")
    # CPU 役は表(game_settings)が無いと止まるので、表を作ってから最後に起こす
    Invoke-Dc stop jinro-cpu 2>&1 | Out-Null
    Invoke-Dc up -d --no-deps --force-recreate jinro 2>&1 | Out-Null
    for ($i = 0; $i -lt 45 -and ((Invoke-Dc ps --format '{{.Health}}' jinro) -ne 'healthy'); $i++) { Start-Sleep -Seconds 2 }
    $hasUsers = ("SELECT COUNT(*) FROM information_schema.tables WHERE table_schema = 'wolf_game' AND table_name = 'users';" | Invoke-Dc exec -T mariadb sh -c 'MYSQL_PWD="$MARIADB_ROOT_PASSWORD"; export MYSQL_PWD; exec mariadb -uroot -N -B') -join ''
    if ($hasUsers.Trim() -eq '0') { Invoke-Dc exec -T -u www-data jinro php bin/install.php | Out-Null } else { Invoke-Dc exec -T -u www-data jinro php bin/migrate.php | Out-Null }
    if ($LASTEXITCODE -ne 0) { throw '人狼ゲームの表を用意できませんでした(logs -Service jinro)。' }
    Invoke-Dc up -d --no-deps jinro-cpu 2>&1 | Out-Null
    Ok '人狼ゲームの DB(wolf_game・jinro_app@172.30.7.%・TLS 必須)'
}
# 本番の公開の画像(平面図 floor_*・色分けの絵 area_*)だけを写す。**本番は読むだけ**(tar cf を ssh で受ける)。
# 360° 写真・アバター・ポスターは写さない(人が写りうる。写真は local-dummy-files.php のダミーのまま)
function Copy-KmPublicImages {
    Head "本番の公開の画像を写す(平面図・色分けの絵だけ。本番 $ProdHost は読むだけ)"
    $web = Get-KmContainer 'web'
    if (-not $web) { throw 'web が動いていません(desktop-local.ps1 up)。' }
    $line = "ssh -i `"$ProdKeyPath`" -o IdentitiesOnly=yes -o BatchMode=yes $ProdUser@$ProdHost `"cd /opt/kosenmap/src/uploads && tar cf - area_*.png floor_*.png 2>/dev/null`" | `"$DockerExe`" exec -i -u www-data $web sh -c `"cd /var/www/html/uploads && tar xf - && echo 平面図 `$(ls floor_*.png 2>/dev/null | wc -l) 枚・色分け `$(ls area_*.png 2>/dev/null | wc -l) 枚`""
    & cmd.exe /d /c $line
    if ($LASTEXITCODE -ne 0) { Note '写せませんでした(本番に入れない・画像が無い)' } else { Ok '写しました' }
}

function Get-KmContainer([string]$Svc) { return ((Invoke-Dc ps -q $Svc) | Select-Object -First 1) }

# 道具のコンテナで sh を流す(docker の CLI・awk・sed)。app を読み取り専用、local-state だけ書ける
function Invoke-KmHelper {
    param([string]$Script, [string[]]$ExtraMounts = @(), [string]$StdinFile = '')
    $args2 = @('run', '--rm', '-i', '-v', '//var/run/docker.sock:/var/run/docker.sock',
        '-v', "${App}:/work:ro", '-v', "$(Join-Path $App 'local-state'):/work/local-state", '-w', '/work') + $ExtraMounts + @($HelperImage, 'sh', '-c',
        # 目印はこの使い捨ての道具の中にだけ置く(この PC の手元の環境で流していることは、この台本の守りで確かめてある)
        "set -e; touch /etc/kosenmap-test-host; $Script")
    & $DockerExe @args2
    if ($LASTEXITCODE -ne 0) { throw "道具のコンテナで失敗しました(終了コード $LASTEXITCODE)。" }
}

# ---------------------------------------------------------------- 作業ツリーを写す
function Copy-KmApp {
    New-Item -ItemType Directory -Force $App | Out-Null
    # 秘密・手元の設定・重いものは写さない。/MIR でも、除いたものは消されない(.env・certs・local-state・*.local.* はこちらの正本)
    $common = @('/MIR', '/NFL', '/NDL', '/NJH', '/NJS', '/NP', '/R:1', '/W:1', '/XF', '.env', '.env.bak*', '*.local.php', '*.local.conf', 'keystore.properties', '/XD', 'Old', 'node_modules', '.git')
    foreach ($dir in 'src', 'docker', 'nginx', 'scripts', 'jinro', 'web-relay', 'guide-llm') {
        $from = Join-Path $ServerDir $dir
        if (-not (Test-Path $from)) { continue }
        # src の直下の 2 つだけを除く。**名前だけを渡すと深いところも除く**(11-24 に vendor\psr\cache が抜け、管理画面が止まった)
        $extra = if ($dir -eq 'src') { @((Join-Path $from 'uploads'), (Join-Path $from 'cache')) } else { @() }
        $null = & robocopy.exe $from (Join-Path $App $dir) @common @extra
        if ($LASTEXITCODE -ge 8) { throw "写せませんでした: $dir(robocopy $LASTEXITCODE)" }
    }
    foreach ($f in 'compose.yaml', 'compose.vps.yaml', 'compose.local.yaml', 'compose.desktop.yaml', '.env.example') {
        Copy-Item (Join-Path $ServerDir $f) (Join-Path $App $f) -Force
    }
    # PHP が書く設定 2 つ(無いと Docker がディレクトリを作る。host-setup.sh と同じ中身)と、bind の置き場
    foreach ($n in 'map-access', 'app-map') {
        $p = Join-Path $App "src\config\$n.local.php"
        if (-not (Test-Path $p)) { [IO.File]::WriteAllText($p, "<?php`n`ndeclare(strict_types=1);`n`nreturn [];`n", [Text.UTF8Encoding]::new($false)) }
    }
    foreach ($d in 'src\uploads', 'src\cache', 'run\hoststats', 'run\visitlog', 'run\apk-inbox', 'walk', 'local-state', 'certs') {
        New-Item -ItemType Directory -Force (Join-Path $App $d) | Out-Null
    }
    Ok "作業ツリーを $App へ写しました(.env・certs・local-state・*.local.* はそのまま)"
}

# ---------------------------------------------------------------- 証明書(自作 CA は名前の制約つき)
function New-KmCerts {
    $certs = Join-Path $App 'certs'
    New-Item -ItemType Directory -Force $certs | Out-Null
    if (-not $OpensslExe) { throw 'openssl が見つかりません(C:\Program Files\OpenSSL-Win64 か Git のもの)。' }
    $ca = Join-Path $certs 'rootCA.pem'
    $caKey = Join-Path $certs 'rootCA-key.pem'
    $tmp = Join-Path ([IO.Path]::GetTempPath()) ('km-cert-' + [Guid]::NewGuid().ToString('N'))
    New-Item -ItemType Directory $tmp | Out-Null
    try {
        if (-not ((Test-Path $ca) -and (Test-Path $caKey))) {
            # この CA は、手元の名前・localhost・mariadb・127.0.0.1 にしか署名できない(PC に信頼させても、ほかのサイトの証明書は作れない)
            & $OpensslExe req -x509 -newkey rsa:2048 -sha256 -days 3650 -nodes -keyout $caKey -out $ca `
                -subj "/CN=KosenMap Desktop Local CA ($env:COMPUTERNAME)" `
                -addext 'basicConstraints=critical,CA:TRUE,pathlen:0' -addext 'keyUsage=critical,keyCertSign,cRLSign' `
                -addext "nameConstraints=critical,permitted;DNS:$Domain,permitted;DNS:localhost,permitted;DNS:mariadb,permitted;IP:127.0.0.1/255.255.255.255" 2>$null
            if ($LASTEXITCODE -ne 0) { throw 'CA を作れませんでした。' }
            Ok 'CA を作りました(10 年・名前の制約つき)'
        } else { Ok 'CA を使い回します' }
        Copy-Item $ca (Join-Path $certs 'kosenmap-local-ca.crt') -Force
        $issue = {
            param([string]$Stem, [string]$Cn, [string]$San)
            $ext = Join-Path $tmp "$Stem.cnf"
            [IO.File]::WriteAllText($ext, "subjectAltName=$San`nextendedKeyUsage=serverAuth`nbasicConstraints=critical,CA:FALSE`nkeyUsage=critical,digitalSignature,keyEncipherment`n")
            & $OpensslExe req -newkey rsa:2048 -sha256 -nodes -keyout (Join-Path $certs "$Stem-key.pem") -out (Join-Path $tmp "$Stem.csr") -subj "/CN=$Cn" 2>$null
            $serial = '0x' + [Convert]::ToHexString([Security.Cryptography.RandomNumberGenerator]::GetBytes(8))
            & $OpensslExe x509 -req -in (Join-Path $tmp "$Stem.csr") -days 825 -sha256 -CA $ca -CAkey $caKey -set_serial $serial -extfile $ext -out (Join-Path $certs "$Stem.pem") 2>$null
            if ($LASTEXITCODE -ne 0) { throw "$Stem の証明書を作れませんでした。" }
        }
        $admin = "admin.$Domain"
        $names = @($Domain, "auth.$Domain", $admin, "html.$Domain", "share.$Domain", "webview.$Domain", "jinro.$Domain", "acsess.$Domain", "tunnel.$Domain", "walk.$Domain", 'localhost')
        & $issue 'local-server' $Domain ((($names | ForEach-Object { "DNS:$_" }) + 'IP:127.0.0.1') -join ',')
        & $issue 'mariadb-server' 'mariadb' 'DNS:mariadb,DNS:localhost,IP:127.0.0.1'
        Ok "nginx と MariaDB の証明書を作りました($($names -join '・'))"
    } finally { Remove-Item -Recurse -Force $tmp -ErrorAction SilentlyContinue }
}

# ---------------------------------------------------------------- .env を作る(本番の秘密は持ち込まない)
function Initialize-KmEnv {
    if (-not (Test-Path $EnvFile)) { [IO.File]::WriteAllText($EnvFile, '', [Text.UTF8Encoding]::new($false)); Ok '.env を作りました' }
    $fixed = [ordered]@{
        KM_ENV = 'local'; KM_DOMAIN = $Domain; KM_ADMIN_DOMAIN = "admin.$Domain"
        COMPOSE_FILE = $ComposeFiles; COMPOSE_PATH_SEPARATOR = ';'; COMPOSE_PROJECT_NAME = $ProjectName
        KM_CERT = '/etc/nginx/certs/local-server.pem'; KM_CERT_KEY = '/etc/nginx/certs/local-server-key.pem'
    }
    foreach ($k in $fixed.Keys) { Set-EnvValue $k $fixed[$k] }
    # host-local.sh の fresh_secrets と同じ。**値が入っているキーには触らない**
    $names = [ordered]@{ MARIADB_DATABASE = 'kosenmap'; MARIADB_USER = 'kosenmap'; POSTGRES_USER = 'logto'; POSTGRES_DB = 'logto'; KM_API_RESOURCE = "https://$Domain/api" }
    foreach ($k in $names.Keys) { if (-not (Get-EnvValue $k)) { Set-EnvValue $k $names[$k] } }
    foreach ($k in 'MARIADB_ROOT_PASSWORD', 'MARIADB_PASSWORD', 'POSTGRES_PASSWORD', 'KM_PROJ_PASSKEY', 'JINRO_DB_PASS') { if (-not (Get-EnvValue $k)) { Set-EnvValue $k (New-KmSecret) } }
    # 外へ出る鍵は空のまま(案内 AI・reCAPTCHA は使わない。local-disable.sh と同じ)。Logto の分は logto が書く
    foreach ($k in 'LOGTO_APP_ID', 'LOGTO_APP_SECRET', 'LOGTO_M2M_APP_ID', 'LOGTO_M2M_APP_SECRET', 'LOGTO_M2M_READONLY_APP_ID', 'LOGTO_M2M_READONLY_APP_SECRET', 'LOGTO_WEBHOOK_SIGNING_KEY', 'KM_ANDROID_APP_ID', 'KM_LOGTO_ORG_ID', 'KM_GUIDE_LLM_URL', 'KM_GUIDE_LLM_KEY', 'RECAPTCHA_SITE_KEY', 'RECAPTCHA_PROJECT_ID', 'RECAPTCHA_API_KEY', 'RECAPTCHA_SECRET_KEY') {
        if (-not ((Read-EnvLines) -match "^$k=")) { Set-EnvValue $k '' }
    }
    foreach ($k in 'KM_GUIDE_LLM_URL', 'KM_GUIDE_LLM_KEY', 'RECAPTCHA_SITE_KEY', 'RECAPTCHA_PROJECT_ID', 'RECAPTCHA_API_KEY', 'RECAPTCHA_SECRET_KEY') { Set-EnvValue $k '' }
    Ok "KM_ENV=local・KM_DOMAIN=$Domain・KM_ADMIN_DOMAIN=admin.$Domain・秘密はこの PC だけの新しい値"
}

# 管理画面の IP の許可(nginx が見る送り元 = Docker Desktop の中継)。手元の置き場にだけ書く
function Set-KmAdminAllow {
    $allow = Join-Path $App 'nginx\km\allow-admin-home.local.conf'
    $gws = @()
    foreach ($net in (& $DockerExe network ls --filter "label=com.docker.compose.project=$ProjectName" --format '{{.Name}}')) {
        $gws += @(& $DockerExe network inspect $net --format '{{range .IPAM.Config}}{{.Gateway}} {{end}}') -split ' ' | Where-Object { $_ -match '^\d+\.\d+\.\d+\.\d+$' }
    }
    $lines = @('# desktop-local.ps1 が書いた(この PC の Docker Desktop の手元の環境だけ。公開は 127.0.0.1 だけ)')
    $lines += ($gws | Sort-Object -Unique | ForEach-Object { "allow $_;" })
    $text = ($lines -join "`n") + "`n"
    # タスクマネージャー(taskmgr・ベンチマーク)も同じ送り元だけ。ファイルが無いと 444 で切られて見られない(11-24)
    $changed = $false
    foreach ($f in $allow, (Join-Path $App 'nginx\km\taskmgr-allow-home.local.conf')) {
        $old = if (Test-Path $f) { [IO.File]::ReadAllText($f) } else { '' }
        if ($old -ne $text) { [IO.File]::WriteAllText($f, $text, [Text.UTF8Encoding]::new($false)); $changed = $true }
    }
    if ($changed) {
        Invoke-Dc exec -T reverse-proxy nginx -s reload | Out-Null
        Ok "管理画面とタスクマネージャーの許可を書きました($(($gws | Sort-Object -Unique) -join '・'))"
    }
}

function Wait-KmHealthy {
    for ($i = 0; $i -lt 120; $i++) {
        $rows = @(Invoke-Dc ps --format '{{.Service}}|{{.State}}|{{.Health}}')
        $bad = @($rows | Where-Object { $_ -notmatch '\|running\|(healthy|)$' })
        if ($rows.Count -gt 0 -and $bad.Count -eq 0) { Ok "全部動いています($($rows.Count) 個)"; Set-KmWebCacheOwner; Reset-KmLoopback; return }
        Start-Sleep -Seconds 5
    }
    Invoke-Dc ps
    throw '健康にならないサービスがあります(上の一覧・desktop-local.ps1 logs -Service <名前>)。'
}

# web の cache(compose.desktop.yaml の名前付きの置き場)を本番と同じ www-data・0700 にする。
# 新しい置き場は root の持ち物で出来るので、PHP が書けずトークンを貯められない(11-24 に 429 を踏んだ)
function Set-KmWebCacheOwner {
    Invoke-Dc exec -T -u root web sh -c 'chown www-data:www-data /var/www/html/cache && chmod 0700 /var/www/html/cache' 2>&1 | Out-Null
    if ($LASTEXITCODE -ne 0) { throw 'web の cache の持ち主を直せませんでした。' }
}

# 127.0.0.1:443 の中継(compose.desktop.yaml の 4)。web・jinro の網の空間を借りるので、相手を作り直したり
# 止めて起こしたりしたあとは古い空間に残る(11-24 に jinro で踏んだ)。毎回付け直し、中から届くかを確かめる
function Reset-KmLoopback {
    Invoke-Dc up -d --no-deps --force-recreate web-loopback-443 jinro-loopback-443 2>&1 | Out-Null
    foreach ($svc in 'web', 'jinro') {
        $code = ''
        for ($i = 0; $i -lt 10 -and $code -ne '200'; $i++) {
            # jinro はシステムの CA に自作 CA を入れず、アプリが JINRO_LOGTO_CA(CURLOPT_CAINFO)で確かめる。確かめも同じ CA で
            $ca = if ($svc -eq 'jinro') { @('--cacert', '/etc/ssl/localca/rootCA.pem') } else { @() }
            $code = ((Invoke-Dc exec -T $svc curl -sS @ca -o /dev/null -w '%{http_code}' --max-time 10 "https://auth.$Domain/oidc/.well-known/openid-configuration" 2>$null) -join '').Trim()
            if ($code -ne '200') { Start-Sleep -Seconds 1 }
        }
        if ($code -ne '200') { throw "$svc の中から https://auth.$Domain/ に届きません(応答 $code)。127.0.0.1:443 の中継を見てください。" }
    }
    Ok "web・jinro の中から auth.$Domain に届きます(127.0.0.1:443 の中継・証明書の確かめあり)"
}

function Show-KmMemory {
    if (Test-KmDocker) {
        $vm = [double](& $DockerExe info --format '{{.MemTotal}}')
        Say ("  VM の上限: {0:N2} GB(スワップ 0)" -f ($vm / 1GB))
        & $DockerExe stats --no-stream --format '  {{.Name}}  {{.MemUsage}}' 2>$null
    }
    $procs = Get-KmDockerProcs
    $ws = ($procs | Measure-Object WorkingSet64 -Sum).Sum
    Say ("  Windows 側の Docker の部品: {0:N2} GB({1} 個)" -f ($ws / 1GB), @($procs).Count)
}

# ---------------------------------------------------------------- 本番の秘密と一致しないか(local-refresh.ps1 の 7. と同じ考え)
function Test-KmNoProdSecrets([string]$Opened) {
    $sha = [Security.Cryptography.SHA256]::Create()
    $hash = { param([string]$v) [BitConverter]::ToString($sha.ComputeHash([Text.Encoding]::UTF8.GetBytes($v))) }
    $prod = @{}
    $addValues = {
        param([string]$Text, [string]$Origin)
        foreach ($ln in ($Text -split "`n")) {
            $m = [regex]::Match($ln, '^\s*([A-Z0-9_]+)\s*=\s*"?([^"\r]*)"?\s*$')
            if ($m.Success -and $m.Groups[2].Value.Length -ge 8) { $prod[(& $hash $m.Groups[2].Value)] = "$Origin $($m.Groups[1].Value)" }
            foreach ($q in [regex]::Matches($ln, "'([^']{12,})'")) { $prod[(& $hash $q.Groups[1].Value)] = "$Origin(config の文字列)" }
        }
    }
    if (Test-Path (Join-Path $Opened 'env.txt')) { & $addValues ([IO.File]::ReadAllText((Join-Path $Opened 'env.txt'))) '本番 .env' }
    $cfgTar = Join-Path $Opened 'km-config.tar.gz'
    if (Test-Path $cfgTar) {
        $tmp = Join-Path ([IO.Path]::GetTempPath()) ('km-cfg-' + [Guid]::NewGuid().ToString('N'))
        New-Item -ItemType Directory $tmp | Out-Null
        try {
            & tar.exe -xzf $cfgTar -C $tmp
            Get-ChildItem $tmp -Recurse -File -Filter '*.local.php' | ForEach-Object { & $addValues ([IO.File]::ReadAllText($_.FullName)) "本番 $($_.Name)" }
        } finally { Remove-Item -Recurse -Force $tmp }
    }
    $docsEnv = Join-Path $ServerDir 'docs\.env'
    if (Test-Path $docsEnv) { & $addValues ([IO.File]::ReadAllText($docsEnv)) 'PC の docs/.env' }
    if ($prod.Count -eq 0) { throw '比べる本番の値がありません(env.txt・km-config.tar.gz・docs/.env)。' }
    $mine = [IO.File]::ReadAllText($EnvFile)
    Get-ChildItem (Join-Path $App 'src\config') -Filter '*.local.php' -ErrorAction SilentlyContinue | ForEach-Object { $mine += "`n" + [IO.File]::ReadAllText($_.FullName) }
    $hits = [Collections.Generic.List[string]]::new()
    foreach ($ln in ($mine -split "`n")) {
        $m = [regex]::Match($ln, '^\s*([A-Z0-9_]+)\s*=\s*"?([^"\r]*)"?\s*$')
        if ($m.Success -and $m.Groups[2].Value.Length -ge 8 -and $prod.ContainsKey((& $hash $m.Groups[2].Value))) { $hits.Add("手元の $($m.Groups[1].Value) = $($prod[(& $hash $m.Groups[2].Value)])") }
        foreach ($q in [regex]::Matches($ln, "'([^']{12,})'")) { if ($prod.ContainsKey((& $hash $q.Groups[1].Value))) { $hits.Add("手元の config = $($prod[(& $hash $q.Groups[1].Value)])") } }
    }
    $secretHits = @($hits | Where-Object { $_ -match 'PASSWORD|SECRET|KEY|TOKEN|PASSKEY|config の文字列' })
    if ($secretHits.Count -gt 0) {
        $secretHits | ForEach-Object { Say "  ★ $_" }
        throw "本番の秘密と一致するものが $($secretHits.Count) 個あります。$EnvFile を作り直す(消さずに Old へ移してから setup)。"
    }
    Ok "本番の秘密と一致するものは 0(比べた本番の値 $($prod.Count) 個・秘密でない一致 $($hits.Count) 個)"
}

# ---------------------------------------------------------------- コマンド
Assert-KmDesktopTarget
switch ($Command) {
    'setup' {
        Head '1. Docker Desktop の設定(止めてから書く)'
        New-Item -ItemType Directory -Force $Root | Out-Null
        Set-KmDockerSettings
        Head '2. 置き場と作業ツリーの写し'
        Copy-KmApp
        Head '3. .env(この PC だけの新しい秘密)'
        Initialize-KmEnv
        Head '4. 自作 CA と証明書'
        New-KmCerts
        Head '次にやること'
        Say "  1. CA をこの PC に信頼させる(利用者。1 回だけ): Import-Certificate -FilePath '$(Join-Path $App 'certs\kosenmap-local-ca.crt')' -CertStoreLocation Cert:\CurrentUser\Root"
        Say '  2. desktop-local.ps1 up'
    }
    'up' {
        Head '1. Docker'
        Start-KmDocker
        Head '2. 作業ツリーを写す'
        Copy-KmApp
        Head '3. 全サービスを起こす'
        Invoke-Dc config -q
        if ($LASTEXITCODE -ne 0) { throw 'compose の設定が読めません(desktop-local.ps1 compose config)。' }
        if ($NoBuild) { Invoke-Dc up -d } else { Invoke-Dc up -d --build }
        if ($LASTEXITCODE -ne 0) { throw 'compose up に失敗しました。' }
        # 人狼の CPU 役は DB の利用者が無いと止まる。先に DB を用意してから全部を待つ
        Initialize-KmJinroDb
        Wait-KmHealthy
        Set-KmAdminAllow
        Head '4. 自己検査(web の中)'
        $out = @(Invoke-Dc exec -T web php /var/www/html/scripts/check.php 2>&1)
        $out | Select-String ' FAIL|すべて通過|件失敗' -CaseSensitive | Select-Object -Last 5 | ForEach-Object { Say "  $($_.Line.Trim())" }
        Head '5. メモリ'
        Show-KmMemory
        Say ''
        Say "開く: https://$Domain/  管理: https://admin.$Domain/admin/  Console: http://127.0.0.1:3002  メール: https://${Domain}:8025"
        Say '止める: desktop-local.ps1 down'
    }
    'seed' {
        if (-not (Test-KmDocker)) { throw 'Docker が動いていません(desktop-local.ps1 up)。' }
        $real = Get-KmContainer 'mariadb'
        if (-not $real) { throw 'mariadb が動いていません(desktop-local.ps1 up)。' }
        $opened = Join-Path $Root ('_opened\seed-' + (Get-Date -Format 'yyyyMMdd-HHmmss'))
        $tmpName = "km-sanitize-$PID"
        $envTmp = ''
        Head '1. 一番新しい控えを開く(終わったら・失敗しても消す)'
        & pwsh -NoProfile -File (Join-Path $PSScriptRoot 'open-backup.ps1') -Keep -Destination $opened
        if ($LASTEXITCODE -ne 0) { throw '控えを開けませんでした。' }
        try {
            $dump = Join-Path $opened 'km-mariadb.sql'
            if (-not (Test-Path $dump)) { throw "$dump がありません。" }
            Head "2. 使い捨ての MariaDB(網なし・tmpfs)に入れる($([math]::Round((Get-Item $dump).Length / 1MB, 1))MB)"
            $image = (Invoke-Dc config --images) | Where-Object { $_ -match '^mariadb:' } | Select-Object -First 1
            if (-not $image) { throw 'compose の mariadb のイメージが分かりません。' }
            $envTmp = Join-Path ([IO.Path]::GetTempPath()) ('km-sanitize-' + [Guid]::NewGuid().ToString('N') + '.env')
            [IO.File]::WriteAllText($envTmp, "MARIADB_ROOT_PASSWORD=$(New-KmSecret)`nMARIADB_DATABASE=kosenmap`n", [Text.UTF8Encoding]::new($false))
            & $DockerExe run -d --name $tmpName --network none --tmpfs '/var/lib/mysql:rw,size=768m,mode=0700' --memory 900m --env-file $envTmp $image --innodb-buffer-pool-size=128M --skip-log-bin | Out-Null
            Remove-Item $envTmp -Force; $envTmp = ''
            for ($i = 0; $i -lt 90; $i++) {
                & $DockerExe exec $tmpName sh -c 'MYSQL_PWD="$MARIADB_ROOT_PASSWORD" mariadb -uroot -e "SELECT 1" "$MARIADB_DATABASE"' *> $null
                if ($LASTEXITCODE -eq 0 -and ((& $DockerExe logs $tmpName 2>&1) -match 'MariaDB init process done')) { break }
                Start-Sleep -Seconds 2
            }
            # ダンプは標準入力で(使い捨ての方の円盤にも置かない)
            Invoke-KmHelper -ExtraMounts @('-v', "${opened}:/in:ro") -Script "docker exec -i $tmpName sh -c 'MYSQL_PWD=`"`$MARIADB_ROOT_PASSWORD`" exec mariadb -uroot --default-character-set=utf8mb4 `"`$MARIADB_DATABASE`"' < /in/km-mariadb.sql"
            Head '3. 抜く(使い捨ての方で。抜き残しがあれば手元の DB には入れない)'
            Invoke-KmHelper -Script "sh scripts/local-sanitize.sh --container $tmpName && sh scripts/local-sanitize.sh --check --container $tmpName"
            Head '4. 抜いたものだけを手元の DB へ(web を止めてから・DB は作り直す)'
            Invoke-Dc stop web jinro jinro-cpu 2>&1 | Out-Null
            # 作り直しは単一引用符で(PowerShell に $MARIADB_DATABASE を展開させない。11-24 に空の名前になった)
            Invoke-Dc exec -T mariadb sh -c 'MYSQL_PWD="$MARIADB_ROOT_PASSWORD"; export MYSQL_PWD; test -n "$MARIADB_DATABASE" && exec mariadb -uroot -e "DROP DATABASE IF EXISTS \`$MARIADB_DATABASE\`; CREATE DATABASE \`$MARIADB_DATABASE\` CHARACTER SET utf8mb4;"'
            if ($LASTEXITCODE -ne 0) { throw '手元の DB を作り直せませんでした。' }
            $load = @(
                "docker exec $tmpName sh -c 'MYSQL_PWD=`"`$MARIADB_ROOT_PASSWORD`" exec mariadb-dump -uroot --single-transaction --routines --events --default-character-set=utf8mb4 `"`$MARIADB_DATABASE`"' | docker exec -i $real sh -c 'MYSQL_PWD=`"`$MARIADB_ROOT_PASSWORD`" exec mariadb -uroot --default-character-set=utf8mb4 `"`$MARIADB_DATABASE`"'",
                "sh scripts/local-sanitize.sh --check --container $real"
            ) -join ' && '
            Invoke-KmHelper -Script $load
            # 人狼ゲームの DB(段 21。11-25)。抜き方は local-sanitize-jinro.sql。控えに無ければ飛ばす
            Head '4-2. 人狼の DB も抜いてから手元へ(話した中身・人の利用者は空に。設定・定型文・CPU は残す)'
            Invoke-KmHelper -ExtraMounts @('-v', "${opened}:/in:ro") -Script "sh scripts/local-import-jinro.sh --from $tmpName --to $real --dump /in/km-jinro.sql"
            Head '5. 本番の秘密と一致しないか(ハッシュどうし。値は出さない)'
            Test-KmNoProdSecrets -Opened $opened
        } finally {
            & $DockerExe rm -f $tmpName *> $null
            if ($envTmp -and (Test-Path $envTmp)) { Remove-Item -Force $envTmp }
            if (Test-Path $opened) { Remove-Item -Recurse -Force $opened; Say "  開いた控え(平文)を消しました: $opened" }
        }
        Head '6. web を起こし、ダミーのファイルを作る'
        Invoke-Dc up -d | Out-Null
        # 人狼の DB を入れ替えたので、利用者と移行を整えてから CPU 役を起こす(何度流してもよい)
        Initialize-KmJinroDb
        Wait-KmHealthy
        Invoke-Dc exec -T -u www-data web php scripts/local-dummy-files.php --apply
        if ($CopyPublicImages) { Copy-KmPublicImages }
        Set-Content -Path (Join-Path $App 'local-state\local-import.log') -Value "$(Get-Date -Format 'yyyy-MM-dd HH:mm:ss') 控えから入れた(抜いてから。desktop-local.ps1 seed)" -Encoding utf8NoBOM -NoNewline:$false
        Say ''
        Say '入れました。Logto がまだなら desktop-local.ps1 logto。'
    }
    'images' {
        if (-not (Test-KmDocker)) { throw 'Docker が動いていません(desktop-local.ps1 up)。' }
        Copy-KmPublicImages
    }
    'logto' {
        if (-not (Test-KmDocker)) { throw 'Docker が動いていません(desktop-local.ps1 up)。' }
        if (-not (Get-EnvValue 'LOGTO_M2M_APP_ID') -or -not (Get-EnvValue 'LOGTO_M2M_APP_SECRET')) {
            throw "LOGTO_M2M_APP_ID・LOGTO_M2M_APP_SECRET が空です。Console(http://127.0.0.1:3002)で m2m のアプリを作り、Management API の権限を付けて $EnvFile に書いてから up -d web(docs/13 の Docker Desktop の節)。"
        }
        Invoke-Dc up -d web | Out-Null
        Wait-KmHealthy
        Head '1. Logto を本番の形に組む(値は出さない)'
        $tpl = Join-Path $ServerDir 'docs\logto-email-templates.json'
        # 標準出力は値(ENV・ACCOUNT)なので画面に出さない。標準エラーは説明だけ(パスワードは出さない作り。check.php の proj の検査)なので出す
        $errFile = Join-Path ([IO.Path]::GetTempPath()) ('km-logto-seed-' + [Guid]::NewGuid().ToString('N') + '.txt')
        $seedArgs = @('-', '--apply') + $(if ($GrantJinro) { @('--grant-jinro') } else { @() })
        $out = @((Get-Content -Raw -Encoding utf8 $tpl) | Invoke-Dc exec -T -u www-data web php scripts/local-logto-seed.php @seedArgs 2>$errFile)
        $seedExit = $LASTEXITCODE
        if (Test-Path $errFile) { Get-Content $errFile | ForEach-Object { Say "  $_" }; Remove-Item -Force $errFile }
        $allowed = 'LOGTO_APP_ID', 'LOGTO_APP_SECRET', 'KM_ANDROID_APP_ID', 'KM_LOGTO_ORG_ID', 'LOGTO_WEBHOOK_SIGNING_KEY', 'JINRO_LOGTO_APP_ID', 'JINRO_LOGTO_APP_SECRET'
        $n = 0
        $accounts = [Collections.Generic.List[string]]::new()
        foreach ($ln in $out) {
            $f = ([string]$ln) -split "`t"
            if ($f[0] -eq 'ENV' -and $f.Count -ge 3) {
                if ($f[1] -in $allowed) { Set-EnvValue $f[1] $f[2]; Say "  書いた $($f[1])"; $n++ } else { Note "知らないキーは書きません: $($f[1])" }
            } elseif ($f[0] -eq 'ACCOUNT' -and $f.Count -ge 2) {
                $accounts.Add(($f[1..($f.Count - 1)] -join "`t"))
            } elseif ($f[0] -notin 'ENV', 'ACCOUNT' -and ([string]$ln).Trim() -ne '') {
                Say "  $ln"
            }
        }
        $acc = Join-Path $App 'local-state\dummy-accounts.txt'
        if (-not (Test-Path $acc)) { [IO.File]::WriteAllText($acc, "# 手元の環境のダミーの利用者(desktop-local.ps1 logto)。利用者名`tメール`tパスワード`t役割`n", [Text.UTF8Encoding]::new($false)) }
        if ($accounts.Count) { [IO.File]::AppendAllText($acc, (($accounts -join "`n") + "`n"), [Text.UTF8Encoding]::new($false)) }
        Say "  ダミーの利用者 $($accounts.Count) 人(パスワードは $acc にだけ)"
        # 失敗しても、受け取った値とパスワードは上で書き留めてから止まる(流し直せば残りを作る)
        if ($seedExit -ne 0) { throw 'local-logto-seed.php が途中で止まりました(上の説明。作れた分は書き留めました。直してから流し直す)。' }
        if ($n -gt 0) { Head '2. .env を読み直させる'; Invoke-Dc up -d web logto jinro | Out-Null; Wait-KmHealthy }
        Say "済みました。サインイン: https://admin.$Domain/admin/(ダミーの利用者で)"
    }
    'down' {
        if (Test-KmDocker) {
            Head '1. 全サービスを止める(データは残す)'
            Invoke-Dc stop | Out-Null
            Ok '止めました'
        }
        Head '2. Docker Desktop を止める'
        Stop-KmDocker
        Show-KmMemory
    }
    'status' {
        Head 'Docker'
        if (Test-KmDocker) { Ok '動いています'; Invoke-Dc ps --format 'table {{.Service}}\t{{.State}}\t{{.Health}}' } else { Say '  止まっています' }
        Head 'メモリ'
        Show-KmMemory
    }
    'logs' {
        if ($Service) { Invoke-Dc logs --tail 200 $Service } else { Invoke-Dc logs --tail 50 }
    }
    'compose' {
        Invoke-Dc @Rest
    }
}

