<?php

declare(strict_types=1);

/**
 * Web 中継(段 17。2026-11-19。docs/22-web-relay.ipynb)の PHP 側。
 *
 * 中継の本体は web-relay(FastAPI・acsess.<ドメイン>)。ここは**入る人を決めて札を出す**だけ:
 *
 *   1. 一般ログインのセッション(ito4.jp)で、許可された人か・止められていないかを見る
 *   2. IP が登録済みか(その人に「どこからでも」が付いていれば見ない)
 *   3. 60 秒で切れる 1 回限りの札を作る(HMAC。web-relay の app/security.py の verify と同じ形)
 *
 * 表は 4 つ(**新しい表だけ**。ALTER しない):
 *   km_relay_users … 許可した人(user_id・名前・どこからでも・誰が・いつ)
 *   km_relay_ips   … 中継を使える送り元(IP か CIDR・メモ・誰が・いつ)
 *   km_relay_settings … 通り道の設定(通すポート・同時の数など。1 行だけ。段 46-2)
 *   km_relay_port_users … 「ポートを広げる」の印を付けた人(段 46-2。印の無い人は TCP 80・443 だけ)
 * **表を作るのは管理画面だけ**(km_relay_ensure_tables)。公開の経路(relay.php)は読むだけで、無ければ「許可なし」。
 */

/** 鍵の最短の長さ(web-relay の app/config.py の KEY_MIN と同じ) */
const KM_RELAY_KEY_MIN = 32;
/** 札の寿命(秒) */
const KM_RELAY_TICKET_TTL = 60;
/** 札の用途(HMAC に混ぜる。Cookie の 'relay-cookie' と取り違えない) */
const KM_RELAY_TICKET_PURPOSE = 'relay-ticket';
/** 通り道の札の用途(段 40。web-relay の app/tunnel.py の TICKET_PURPOSE と同じ。中継の札とは取り違えない) */
const KM_RELAY_TUNNEL_TICKET_PURPOSE = 'tunnel-ticket';

/** @return array{ticketKey:string, publicUrl:string} 使えないときは空文字 */
function km_relay_config(): array
{
    $key = (string) getenv('KM_RELAY_TICKET_KEY');
    $url = rtrim(trim((string) getenv('KM_RELAY_PUBLIC_URL')), '/');

    return [
        'ticketKey' => strlen($key) >= KM_RELAY_KEY_MIN ? $key : '',
        'publicUrl' => preg_match('#^https://[a-z0-9.-]+(:\d+)?$#', $url) === 1 ? $url : '',
    ];
}

function km_relay_enabled(): bool
{
    $config = km_relay_config();

    return $config['ticketKey'] !== '' && $config['publicUrl'] !== '';
}

function km_relay_b64(string $data): string
{
    return rtrim(strtr(base64_encode($data), '+/', '-_'), '=');
}

/**
 * `本文.署名`。web-relay の app/security.py の sign と同じ形
 * (本文 = JSON の base64url、署名 = HMAC-SHA256(key, purpose . "." . 本文) の base64url)。
 *
 * @param array<string, mixed> $payload
 */
function km_relay_sign(string $key, string $purpose, array $payload): string
{
    $body = km_relay_b64((string) json_encode($payload, JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE));

    return $body . '.' . km_relay_b64(hash_hmac('sha256', $purpose . '.' . $body, $key, true));
}

/**
 * 札を作る。$ip は送り元の IP か `*`(どこからでも)。
 *
 * @param string|null               $nonce  試験のときだけ渡す(ふつうは 16 バイトの乱数)
 * @param array<string, mixed>|null $tunnel 通り道の設定(km_relay_tunnel_claim)。広げていない人は null = 今までと同じ形の札
 */
function km_relay_ticket(string $key, string $sub, string $ip, int $now, ?string $nonce = null, string $purpose = KM_RELAY_TICKET_PURPOSE, ?array $tunnel = null): string
{
    if (preg_match('/^[A-Za-z0-9_-]{6,64}$/', $sub) !== 1) {
        throw new InvalidArgumentException('利用者 ID の形が不正です。');
    }
    if (!in_array($purpose, [KM_RELAY_TICKET_PURPOSE, KM_RELAY_TUNNEL_TICKET_PURPOSE], true)) {
        throw new InvalidArgumentException('札の用途が不正です。');
    }

    $payload = [
        'v' => 1,
        'sub' => $sub,
        'ip' => $ip,
        'exp' => $now + KM_RELAY_TICKET_TTL,
        'n' => $nonce ?? bin2hex(random_bytes(16)),
    ];
    if ($tunnel !== null && $purpose === KM_RELAY_TUNNEL_TICKET_PURPOSE) {
        $payload['t'] = $tunnel;
    }

    return km_relay_sign($key, $purpose, $payload);
}

// ---------------------------------------------------------------- 通り道の設定(段 46-2。2026-12-16)

/** 通り道の設定の既定。**保存するまで、印を付けるまで、何も広がらない** */
const KM_RELAY_TUNNEL_DEFAULTS = ['tcp' => '', 'udp' => '', 'quic' => false, 'perUser' => 32, 'udpPerUser' => 4, 'idleSeconds' => 120, 'udpKbps' => 256];
/** 数の設定の範囲(web-relay の app/ports.py でも同じ範囲に収める) */
const KM_RELAY_TUNNEL_RANGES = ['perUser' => [4, 64], 'udpPerUser' => [1, 8], 'idleSeconds' => [60, 300], 'udpKbps' => [64, 1024]];
/** ポートの書き方の上限(文字・組の数。app/ports.py の MAX_SPEC・MAX_RANGES より小さく) */
const KM_RELAY_PORTS_MAX_LENGTH = 200;
const KM_RELAY_PORTS_MAX_RANGES = 40;

/**
 * 通すポートの書き方を揃える。`5222, 5228-5230` → `5222,5228-5230`(並べ直し・重なりと隣り合いは 1 つに)。だめなら null。
 * 空は空、`*`(すべて)は `*` のまま。**純粋関数**(web-relay の app/ports.py・アプリの PortSet.kt と同じ決まり)。
 */
function km_relay_ports_normalize(string $value): ?string
{
    // 全角の数字・記号と、読点・空白・改行の区切りも受ける
    $value = strtr(mb_convert_kana($value, 'as', 'UTF-8'), ['、' => ',', '〜' => '-', '～' => '-', '~' => '-', '−' => '-', '–' => '-']);
    $value = trim((string) preg_replace(['/\s*-\s*/', '/[\s,]+/'], ['-', ','], trim($value)), ',');
    if ($value === '' || $value === '*') {
        return $value;
    }
    $items = explode(',', $value);
    if (count($items) > KM_RELAY_PORTS_MAX_RANGES) {
        return null;
    }
    $ranges = [];
    foreach ($items as $item) {
        if (preg_match('/^([0-9]{1,5})(?:-([0-9]{1,5}))?$/D', $item, $m) !== 1) {
            return null;
        }
        $low = (int) $m[1];
        $high = isset($m[2]) ? (int) $m[2] : $low;
        if ($low < 1 || $high > 65535 || $low > $high) {
            return null;
        }
        $ranges[] = [$low, $high];
    }
    sort($ranges);
    $merged = [];
    foreach ($ranges as [$low, $high]) {
        $last = count($merged) - 1;
        if ($last >= 0 && $low <= $merged[$last][1] + 1) {
            $merged[$last][1] = max($merged[$last][1], $high);
        } else {
            $merged[] = [$low, $high];
        }
    }
    $text = implode(',', array_map(static fn (array $r): string => $r[0] === $r[1] ? (string) $r[0] : $r[0] . '-' . $r[1], $merged));

    return strlen($text) <= KM_RELAY_PORTS_MAX_LENGTH ? $text : null;
}

/**
 * 画面で選んだ形(mode = none / list / all と欄の文字)から、保存するポートへ。
 * 「指定」で欄が空・書き方が違うときは例外(黙って「通さない」にしない)。
 */
function km_relay_ports_from_form(string $mode, string $text, string $label): string
{
    if ($mode === 'none') {
        return '';
    }
    if ($mode === 'all') {
        return '*';
    }
    $ports = $mode === 'list' ? km_relay_ports_normalize($text) : null;
    if ($ports === null || $ports === '' || $ports === '*') {
        throw new InvalidArgumentException($label . ' のポートの書き方が正しくありません(1〜65535。例: 5222, 5228-5230。40 組まで)。');
    }

    return $ports;
}

/**
 * 数の設定を範囲に収める。**純粋関数**。
 *
 * @param array<string, mixed> $values
 * @return array{tcp:string, udp:string, quic:bool, perUser:int, udpPerUser:int, idleSeconds:int, udpKbps:int}
 */
function km_relay_tunnel_settings_clean(array $values): array
{
    $clean = KM_RELAY_TUNNEL_DEFAULTS;
    foreach (['tcp', 'udp'] as $name) {
        $clean[$name] = km_relay_ports_normalize((string) ($values[$name] ?? '')) ?? '';
    }
    $clean['quic'] = (bool) ($values['quic'] ?? false);
    foreach (KM_RELAY_TUNNEL_RANGES as $name => [$low, $high]) {
        $clean[$name] = max($low, min($high, (int) ($values[$name] ?? KM_RELAY_TUNNEL_DEFAULTS[$name])));
    }

    return $clean;
}

/**
 * 札の `t`(web-relay の app/ports.py の policy_from_ticket が読む)。いつも断るポートを引くのは web-relay。
 *
 * @param array{tcp:string, udp:string, quic:bool, perUser:int, udpPerUser:int, idleSeconds:int, udpKbps:int} $settings
 * @return array<string, int|string>
 */
function km_relay_tunnel_claim(array $settings): array
{
    return [
        'tcp' => $settings['tcp'], 'udp' => $settings['udp'], 'q' => $settings['quic'] ? 1 : 0,
        'c' => $settings['perUser'], 'uc' => $settings['udpPerUser'], 'idle' => $settings['idleSeconds'], 'ukb' => $settings['udpKbps'],
    ];
}

/**
 * VPS 自身の番地(公開の IP)が KM_RELAY_BLOCKED_IPS にあるか。無ければポートを広げない(web-relay も同じことを見る)。
 * 広げると、VPS の中から自分の SSH や管理用のポートに届き、nginx の送り元の制限をすり抜けるおそれがある。
 */
function km_relay_server_ip_listed(): bool
{
    foreach (explode(',', (string) getenv('KM_RELAY_BLOCKED_IPS')) as $item) {
        $address = explode('/', trim($item), 2)[0];
        if (filter_var($address, FILTER_VALIDATE_IP, FILTER_FLAG_NO_PRIV_RANGE | FILTER_FLAG_NO_RES_RANGE) !== false) {
            return true;
        }
    }

    return false;
}

/**
 * この人の札に入れる通り道の設定。印が無い・設定が無いなら null(TCP 80・443 だけ)。
 * 公開の経路で読む(**表を作らない**)。表が無い・読めないときは例外 → 呼ぶ側が null に倒す。
 *
 * @return array<string, int|string>|null
 */
function km_relay_tunnel_for(PDO $pdo, string $sub): ?array
{
    $stmt = $pdo->prepare('SELECT 1 FROM km_relay_port_users WHERE user_id = ?');
    $stmt->execute([$sub]);
    if ($stmt->fetchColumn() === false) {
        return null;
    }
    $row = $pdo->query('SELECT tcp_ports AS tcp, udp_ports AS udp, quic, per_user AS perUser, udp_per_user AS udpPerUser,
        idle_seconds AS idleSeconds, udp_kbps AS udpKbps FROM km_relay_settings WHERE id = 1')->fetch(PDO::FETCH_ASSOC);

    return is_array($row) ? km_relay_tunnel_claim(km_relay_tunnel_settings_clean($row)) : null;
}

/**
 * IP か CIDR を揃える。だめなら null。裸の IP は /32・/128 にする。ホスト部が立っていれば落とす(198.51.100.7/24 → 198.51.100.0/24)。
 */
function km_relay_normalize_cidr(string $value): ?string
{
    $value = trim($value);
    if ($value === '' || strlen($value) > 64) {
        return null;
    }
    [$address, $bits] = array_pad(explode('/', $value, 2), 2, null);
    $packed = @inet_pton((string) $address);
    if ($packed === false) {
        return null;
    }
    $max = strlen($packed) * 8;
    if ($bits === null) {
        $prefix = $max;
    } elseif (ctype_digit($bits) && (int) $bits <= $max) {
        $prefix = (int) $bits;
    } else {
        return null;
    }
    // 広すぎる範囲は受けない(IPv4 は /8・IPv6 は /32 まで)。誤って「全部」を許さないため
    if (($max === 32 && $prefix < 8) || ($max === 128 && $prefix < 32)) {
        return null;
    }
    $network = km_relay_mask($packed, $prefix);

    return inet_ntop($network) . '/' . $prefix;
}

function km_relay_mask(string $packed, int $prefix): string
{
    $out = '';
    $len = strlen($packed);
    for ($i = 0; $i < $len; $i++) {
        $bits = max(0, min(8, $prefix - $i * 8));
        $mask = $bits === 0 ? 0 : (0xFF << (8 - $bits)) & 0xFF;
        $out .= chr(ord($packed[$i]) & $mask);
    }

    return $out;
}

/** IP が CIDR に入っているか。**DB を使わない**(check.php が試す)。IPv4 と IPv6 は混ぜない。 */
function km_relay_ip_in_cidr(string $ip, string $cidr): bool
{
    $packed = @inet_pton(trim($ip));
    $normalized = km_relay_normalize_cidr($cidr);
    if ($packed === false || $normalized === null) {
        return false;
    }
    [$network, $prefix] = explode('/', $normalized, 2);
    $networkPacked = inet_pton($network);
    if ($networkPacked === false || strlen($networkPacked) !== strlen($packed)) {
        return false;
    }

    return km_relay_mask($packed, (int) $prefix) === $networkPacked;
}

/**
 * 入ってよいか。**DB を使わない**判定の表(check.php が試す)。
 *
 * @param int|null     $anywhere 許可の行の anywhere(行が無ければ null)
 * @param list<string> $cidrs    登録した送り元
 * @return array{ok:bool, ip:string, reason:string} ok なら ip は札に入れる値(IP か `*`)
 */
function km_relay_decide(?int $anywhere, array $cidrs, string $clientIp): array
{
    if ($anywhere === null) {
        return ['ok' => false, 'ip' => '', 'reason' => 'not_allowed'];
    }
    if ($anywhere === 1) {
        return ['ok' => true, 'ip' => '*', 'reason' => 'anywhere'];
    }
    if (@inet_pton($clientIp) === false) {
        return ['ok' => false, 'ip' => '', 'reason' => 'ip_unknown'];
    }
    foreach ($cidrs as $cidr) {
        if (km_relay_ip_in_cidr($clientIp, $cidr)) {
            return ['ok' => true, 'ip' => $clientIp, 'reason' => 'ip'];
        }
    }

    return ['ok' => false, 'ip' => '', 'reason' => 'ip_not_registered'];
}

/**
 * 公開の経路で読む(**表を作らない**)。表が無い・読めないときは例外 → 呼ぶ側が「許可なし」に倒す。
 *
 * @return array{ok:bool, ip:string, reason:string}
 */
function km_relay_access(PDO $pdo, string $sub, string $clientIp): array
{
    $stmt = $pdo->prepare('SELECT anywhere FROM km_relay_users WHERE user_id = ?');
    $stmt->execute([$sub]);
    $value = $stmt->fetchColumn();
    $anywhere = $value === false ? null : ((int) $value === 1 ? 1 : 0);
    $cidrs = [];
    if ($anywhere === 0) {
        $cidrs = array_map('strval', $pdo->query('SELECT cidr FROM km_relay_ips')->fetchAll(PDO::FETCH_COLUMN));
    }

    return km_relay_decide($anywhere, $cidrs, $clientIp);
}

// ---------------------------------------------------------------- アプリから入る(段 39。api/relay-ticket.php)

/** アプリが中継の Cookie の寿命を知るため(web-relay の app/config.py の cookie_ttl の既定と同じ) */
const KM_RELAY_COOKIE_TTL_DEFAULT = 1800;
/** アプリの札の口を 1 人が 1 分に呼べる回数 */
const KM_RELAY_APP_PER_MINUTE = 10;

function km_relay_cookie_ttl(): int
{
    $value = (int) getenv('KM_RELAY_COOKIE_TTL');

    return $value >= 60 && $value <= 86400 ? $value : KM_RELAY_COOKIE_TTL_DEFAULT;
}

/**
 * アプリの札の口で入ってよいか。**DB を使わない**判定の表(check.php が試す)。順は relay.php と同じ
 * (使えるか → サインイン → API キーではないか → 止められていないか → 許可と IP)。
 *
 * @param bool|null                                   $suspended 止められているか(確かめられなければ null)
 * @param array{ok:bool, ip:string, reason:string}|null $access   km_relay_access の答え(表が読めなければ null)
 * @return array{ok:bool, status:int, reason:string, ip:string, message:string}
 */
function km_relay_app_decision(bool $enabled, string $sub, ?bool $suspended, ?array $access, string $clientIp): array
{
    $no = static fn (int $status, string $reason, string $message, string $ip = ''): array =>
        ['ok' => false, 'status' => $status, 'reason' => $reason, 'ip' => $ip, 'message' => $message];
    if (!$enabled) {
        return $no(503, 'disabled', 'Web 中継は今は使えません。');
    }
    if ($sub === '') {
        return $no(401, 'not_signed_in', 'ログインしてから開いてください。');
    }
    if (str_starts_with($sub, 'loginkey:')) {
        // API キーの札は人ではない(中継の許可は人に付ける)
        return $no(403, 'api_key', 'API キーのログインでは Web 中継を使えません。Logto でログインしてください。');
    }
    if (preg_match('/^[A-Za-z0-9_-]{6,64}$/', $sub) !== 1) {
        // 札に入れられない形(km_relay_ticket が断る)。許可の表にも入らない
        return $no(403, 'not_allowed', 'このアカウントには Web 中継の許可がありません。管理者に頼んでください。');
    }
    if ($suspended === null) {
        return $no(503, 'state_unknown', 'アカウントの状態を確かめられませんでした。少し待ってから開き直してください。');
    }
    if ($suspended) {
        return $no(403, 'suspended', 'このアカウントは止められています。');
    }
    $access ??= ['ok' => false, 'ip' => '', 'reason' => 'not_allowed'];
    if ($access['ok']) {
        return ['ok' => true, 'status' => 200, 'reason' => $access['reason'], 'ip' => $access['ip'], 'message' => ''];
    }

    return match ($access['reason']) {
        'ip_not_registered' => $no(403, 'ip_not_registered', 'この接続元からは Web 中継を使えません。管理者に IP の登録を頼んでください。', $clientIp),
        'ip_unknown' => $no(403, 'ip_unknown', '接続元を確かめられませんでした。'),
        default => $no(403, 'not_allowed', 'このアカウントには Web 中継の許可がありません。管理者に頼んでください。'),
    };
}

/**
 * 1 回数えた後の状態と、通してよいか。**純粋関数**。窓は暦の 1 分(分が変われば数え直し)。
 *
 * @param array{minute?:int, count?:int} $state
 * @return array{0: array{minute:int, count:int}, 1: bool}
 */
function km_relay_app_rate_next(array $state, int $now, int $limit): array
{
    $minute = intdiv($now, 60);
    $count = ((int) ($state['minute'] ?? -1)) === $minute ? (int) ($state['count'] ?? 0) : 0;
    $count++;

    return [['minute' => $minute, 'count' => $count], $count <= $limit];
}

/** 利用者ごとに 1 回数える。**利用者 ID はファイル名に出さない**(ハッシュ)。数えられなければ通さない */
function km_relay_app_rate_ok(string $sub, int $now, int $limit = KM_RELAY_APP_PER_MINUTE): bool
{
    $directory = (string) (getenv('KM_RELAY_RATE_DIR') ?: __DIR__ . '/../cache/relay-app');
    if (!is_dir($directory) && !@mkdir($directory, 0700, true) && !is_dir($directory)) {
        error_log('km_relay_app_rate_ok: 置き場を作れません');
        return false;
    }
    $path = $directory . DIRECTORY_SEPARATOR . hash('sha256', 'relay-app.' . $sub) . '.json';
    $handle = @fopen($path, 'c+');
    if ($handle === false) {
        return false;
    }
    try {
        @chmod($path, 0600);
        if (!flock($handle, LOCK_EX)) {
            return false;
        }
        $state = json_decode((string) stream_get_contents($handle), true);
        [$next, $ok] = km_relay_app_rate_next(is_array($state) ? $state : [], $now, $limit);
        ftruncate($handle, 0);
        rewind($handle);
        fwrite($handle, (string) json_encode($next));
        fflush($handle);
        flock($handle, LOCK_UN);

        return $ok;
    } finally {
        fclose($handle);
    }
}

// ---------------------------------------------------------------- 管理画面(admin/relay.php)だけが使う

function km_relay_ensure_tables(PDO $pdo): void
{
    static $ready = false;
    if ($ready) {
        return;
    }
    $pdo->exec(<<<'SQL'
        CREATE TABLE IF NOT EXISTS km_relay_users (
            user_id VARCHAR(64) NOT NULL PRIMARY KEY,
            name VARCHAR(255) NULL,
            anywhere TINYINT(1) NOT NULL DEFAULT 0,
            added_by VARCHAR(64) NOT NULL,
            created_at DATETIME NOT NULL
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
        SQL);
    $pdo->exec(<<<'SQL'
        CREATE TABLE IF NOT EXISTS km_relay_ips (
            id INT AUTO_INCREMENT PRIMARY KEY,
            cidr VARCHAR(64) NOT NULL,
            note VARCHAR(100) NOT NULL DEFAULT '',
            added_by VARCHAR(64) NOT NULL,
            created_at DATETIME NOT NULL,
            UNIQUE KEY km_relay_ips_cidr (cidr)
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
        SQL);
    // 通り道の設定(段 46-2)。行は id = 1 の 1 つだけ。tcp_ports は 80・443 のほかに通す分、`*` はすべて
    $pdo->exec(<<<'SQL'
        CREATE TABLE IF NOT EXISTS km_relay_settings (
            id TINYINT UNSIGNED NOT NULL PRIMARY KEY,
            tcp_ports VARCHAR(255) NOT NULL DEFAULT '',
            udp_ports VARCHAR(255) NOT NULL DEFAULT '',
            quic TINYINT(1) NOT NULL DEFAULT 0,
            per_user SMALLINT UNSIGNED NOT NULL DEFAULT 32,
            udp_per_user SMALLINT UNSIGNED NOT NULL DEFAULT 4,
            idle_seconds SMALLINT UNSIGNED NOT NULL DEFAULT 120,
            udp_kbps SMALLINT UNSIGNED NOT NULL DEFAULT 256,
            updated_by VARCHAR(64) NOT NULL,
            updated_at DATETIME NOT NULL
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
        SQL);
    $pdo->exec(<<<'SQL'
        CREATE TABLE IF NOT EXISTS km_relay_port_users (
            user_id VARCHAR(64) NOT NULL PRIMARY KEY,
            added_by VARCHAR(64) NOT NULL,
            created_at DATETIME NOT NULL
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
        SQL);
    $ready = true;
}

/** @return array{tcp:string, udp:string, quic:bool, perUser:int, udpPerUser:int, idleSeconds:int, udpKbps:int, saved:bool} */
function km_relay_tunnel_settings(PDO $pdo): array
{
    km_relay_ensure_tables($pdo);
    $row = $pdo->query('SELECT tcp_ports AS tcp, udp_ports AS udp, quic, per_user AS perUser, udp_per_user AS udpPerUser,
        idle_seconds AS idleSeconds, udp_kbps AS udpKbps FROM km_relay_settings WHERE id = 1')->fetch(PDO::FETCH_ASSOC);

    return km_relay_tunnel_settings_clean(is_array($row) ? $row : []) + ['saved' => is_array($row)];
}

/** @param array<string, mixed> $values */
function km_relay_tunnel_settings_save(PDO $pdo, array $values, string $by): array
{
    km_relay_ensure_tables($pdo);
    $s = km_relay_tunnel_settings_clean($values);
    $stmt = $pdo->prepare('INSERT INTO km_relay_settings (id, tcp_ports, udp_ports, quic, per_user, udp_per_user, idle_seconds, udp_kbps, updated_by, updated_at)
        VALUES (1, ?, ?, ?, ?, ?, ?, ?, ?, NOW())
        ON DUPLICATE KEY UPDATE tcp_ports = VALUES(tcp_ports), udp_ports = VALUES(udp_ports), quic = VALUES(quic), per_user = VALUES(per_user),
            udp_per_user = VALUES(udp_per_user), idle_seconds = VALUES(idle_seconds), udp_kbps = VALUES(udp_kbps), updated_by = VALUES(updated_by), updated_at = VALUES(updated_at)');
    $stmt->execute([$s['tcp'], $s['udp'], $s['quic'] ? 1 : 0, $s['perUser'], $s['udpPerUser'], $s['idleSeconds'], $s['udpKbps'], mb_substr($by, 0, 64)]);

    return $s;
}

/** 「ポートを広げる」の印を付ける・外す。付けられるのは、許可した人だけ */
function km_relay_user_set_ports(PDO $pdo, string $userId, bool $wide, string $by): void
{
    km_relay_ensure_tables($pdo);
    if (!$wide) {
        $pdo->prepare('DELETE FROM km_relay_port_users WHERE user_id = ?')->execute([$userId]);
        return;
    }
    $stmt = $pdo->prepare('INSERT IGNORE INTO km_relay_port_users (user_id, added_by, created_at) SELECT user_id, ?, NOW() FROM km_relay_users WHERE user_id = ?');
    $stmt->execute([mb_substr($by, 0, 64), $userId]);
}

/** @return list<string> 印を付けた人の利用者 ID */
function km_relay_port_users(PDO $pdo): array
{
    km_relay_ensure_tables($pdo);

    return array_map('strval', $pdo->query('SELECT user_id FROM km_relay_port_users')->fetchAll(PDO::FETCH_COLUMN));
}

/** @return list<array{userId:string, name:string, anywhere:bool, addedBy:string, createdAtEpoch:int}> */
function km_relay_users_list(PDO $pdo): array
{
    km_relay_ensure_tables($pdo);
    $rows = $pdo->query('SELECT user_id, name, anywhere, added_by, UNIX_TIMESTAMP(created_at) AS c FROM km_relay_users ORDER BY created_at DESC')->fetchAll();

    return array_map(static fn (array $r): array => [
        'userId' => (string) $r['user_id'],
        'name' => (string) ($r['name'] ?? ''),
        'anywhere' => (int) $r['anywhere'] === 1,
        'addedBy' => (string) $r['added_by'],
        'createdAtEpoch' => (int) $r['c'],
    ], $rows);
}

function km_relay_user_add(PDO $pdo, string $userId, string $name, string $by): void
{
    km_relay_ensure_tables($pdo);
    if (preg_match('/^[A-Za-z0-9_-]{6,64}$/', $userId) !== 1) {
        throw new InvalidArgumentException('利用者 ID の形が不正です。');
    }
    $stmt = $pdo->prepare('INSERT INTO km_relay_users (user_id, name, anywhere, added_by, created_at) VALUES (?, ?, 0, ?, NOW())
        ON DUPLICATE KEY UPDATE name = VALUES(name)');
    $stmt->execute([$userId, mb_substr($name, 0, 255), mb_substr($by, 0, 64)]);
}

function km_relay_user_set_anywhere(PDO $pdo, string $userId, bool $anywhere): bool
{
    km_relay_ensure_tables($pdo);
    $stmt = $pdo->prepare('UPDATE km_relay_users SET anywhere = ? WHERE user_id = ?');
    $stmt->execute([$anywhere ? 1 : 0, $userId]);

    return $stmt->rowCount() > 0;
}

function km_relay_user_remove(PDO $pdo, string $userId): bool
{
    km_relay_ensure_tables($pdo);
    $stmt = $pdo->prepare('DELETE FROM km_relay_users WHERE user_id = ?');
    $stmt->execute([$userId]);
    $pdo->prepare('DELETE FROM km_relay_port_users WHERE user_id = ?')->execute([$userId]);

    return $stmt->rowCount() > 0;
}

/** @return list<array{id:int, cidr:string, note:string, addedBy:string, createdAtEpoch:int}> */
function km_relay_ips_list(PDO $pdo): array
{
    km_relay_ensure_tables($pdo);
    $rows = $pdo->query('SELECT id, cidr, note, added_by, UNIX_TIMESTAMP(created_at) AS c FROM km_relay_ips ORDER BY id')->fetchAll();

    return array_map(static fn (array $r): array => [
        'id' => (int) $r['id'],
        'cidr' => (string) $r['cidr'],
        'note' => (string) $r['note'],
        'addedBy' => (string) $r['added_by'],
        'createdAtEpoch' => (int) $r['c'],
    ], $rows);
}

/** @return string 揃えた CIDR */
function km_relay_ip_add(PDO $pdo, string $cidr, string $note, string $by): string
{
    km_relay_ensure_tables($pdo);
    $normalized = km_relay_normalize_cidr($cidr);
    if ($normalized === null) {
        throw new InvalidArgumentException('IP か CIDR の形が正しくありません(IPv4 は /8・IPv6 は /32 より狭く)。');
    }
    $stmt = $pdo->prepare('INSERT INTO km_relay_ips (cidr, note, added_by, created_at) VALUES (?, ?, ?, NOW())
        ON DUPLICATE KEY UPDATE note = VALUES(note)');
    $stmt->execute([$normalized, mb_substr(trim($note), 0, 100), mb_substr($by, 0, 64)]);

    return $normalized;
}

function km_relay_ip_remove(PDO $pdo, int $id): bool
{
    km_relay_ensure_tables($pdo);
    $stmt = $pdo->prepare('DELETE FROM km_relay_ips WHERE id = ?');
    $stmt->execute([$id]);

    return $stmt->rowCount() > 0;
}

/**
 * 通り道の名前(段 40。2026-12-14。tunnel.<ドメイン>。Cloudflare を通さない灰)。使えないときは空文字。
 * 札はこの名前を通して取る(札を取る IP と、通り道につなぐ IP をそろえるため。nginx の tunnel の server が
 * /api/relay-ticket.php だけ web へ渡す)。
 */
function km_relay_tunnel_domain(): string
{
    $domain = strtolower(trim((string) getenv('KM_TUNNEL_DOMAIN')));

    return preg_match('/^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/', $domain) === 1 ? $domain : '';
}

/** 要求が通り道の名前で来たか(Host の見出し。ポートは外して比べる) */
function km_relay_via_tunnel_host(string $host, string $tunnelDomain): bool
{
    if ($tunnelDomain === '') {
        return false;
    }
    $name = strtolower(preg_replace('/:\d+$/', '', trim($host)) ?? '');

    return $name === $tunnelDomain;
}

/** 送り元の IP(nginx が realip で直したもの。lib/map-rate-limit.php と同じ読み方) */
function km_relay_client_ip(): string
{
    $ip = trim((string) ($_SERVER['HTTP_X_REAL_IP'] ?? $_SERVER['REMOTE_ADDR'] ?? ''));

    return @inet_pton($ip) !== false ? $ip : '';
}

/**
 * 中継の中の戻り先として受けてよいか(`/` か `/fetch?…`)。オープンリダイレクトを避ける。
 */
function km_relay_safe_return(string $value): string
{
    if ($value === '/' || (str_starts_with($value, '/fetch?') && strlen($value) <= 3000 && !str_contains($value, '\\') && preg_match('/[\x00-\x1F]/', $value) !== 1)) {
        return $value;
    }

    return '/';
}
