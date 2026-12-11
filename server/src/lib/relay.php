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
 * 表は 2 つ(**新しい表だけ**。ALTER しない):
 *   km_relay_users … 許可した人(user_id・名前・どこからでも・誰が・いつ)
 *   km_relay_ips   … 中継を使える送り元(IP か CIDR・メモ・誰が・いつ)
 * **表を作るのは管理画面だけ**(km_relay_ensure_tables)。公開の経路(relay.php)は読むだけで、無ければ「許可なし」。
 */

/** 鍵の最短の長さ(web-relay の app/config.py の KEY_MIN と同じ) */
const KM_RELAY_KEY_MIN = 32;
/** 札の寿命(秒) */
const KM_RELAY_TICKET_TTL = 60;
/** 札の用途(HMAC に混ぜる。Cookie の 'relay-cookie' と取り違えない) */
const KM_RELAY_TICKET_PURPOSE = 'relay-ticket';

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
 * @param string|null $nonce 試験のときだけ渡す(ふつうは 16 バイトの乱数)
 */
function km_relay_ticket(string $key, string $sub, string $ip, int $now, ?string $nonce = null): string
{
    if (preg_match('/^[A-Za-z0-9_-]{6,64}$/', $sub) !== 1) {
        throw new InvalidArgumentException('利用者 ID の形が不正です。');
    }

    return km_relay_sign($key, KM_RELAY_TICKET_PURPOSE, [
        'v' => 1,
        'sub' => $sub,
        'ip' => $ip,
        'exp' => $now + KM_RELAY_TICKET_TTL,
        'n' => $nonce ?? bin2hex(random_bytes(16)),
    ]);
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
    $ready = true;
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
