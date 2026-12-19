<?php

declare(strict_types=1);

/**
 * ログイン API キー(2026-11-28、段 27-2b。利用者の指示「ログイン API キーを作成して、管理画面で登録したロールで Logto なしでログインできるように。
 * ON-OFF できるかつ、生体認証必須に」)。api/login-key.php・admin/login-keys.php・アプリの LoginKeyAuth.kt。
 *
 * ## 決めたこと(11-28 の質問の答え)
 *
 * - 入れるのは**管理アプリだけ**。キーには**決まった役割**を 1 つ付ける(KM_LOGIN_KEY_ROLES)
 * - 生体認証は**アプリを開くたび**。出す札の期限は 1 時間(KM_LOGIN_TOKEN_TTL)
 * - キーは **1 台だけ**(最初に入れた端末に結び付く。外すのは管理画面)
 * - (11-28 の 2 回目)指紋・顔が使えない端末は、結び付けを**承認待ち**にする。管理画面で承認したあとは、その端末は指紋なしで入れる
 *   (答え「結び付けのときだけ承認」。km_login_key_approve)
 *
 * ## 仕組み(キーの文字列だけでは入れない)
 *
 * 1. 管理画面でキー(`kml_` + 32 字の 16 進)を作り、1 回だけ見せる。表には sha256 と末尾 4 字だけ
 * 2. 端末は Android Keystore に**指紋・顔でしか使えない署名の鍵**(EC P-256)を作る。秘密の鍵は端末から出ない
 * 3. **結び付け**: 端末はキーで問い(nonce)をもらい、生体認証で署名して、キー・公開鍵・署名を送る。
 *    サーバーは署名を確かめ、**まだ結び付いていないとき**だけ公開鍵を置く
 * 4. **ログイン**(アプリを開くたび): キーの番号で問いをもらい、生体認証で署名する。置いた公開鍵で確かめて札(`kmt_` + 64 字)を出す
 *
 * キーの文字列や札が漏れても、その端末の指紋・顔が無ければ新しい札は作れない(結び付いたキーは結び付け直せない)。
 * 署名する文は km_login_key_message()。問いは 2 分で切れ、1 回だけ使える。
 *
 * ## ON / OFF
 *
 * km_settings の `login_keys_enabled`(**既定は OFF**)。OFF の間は問い・結び付け・ログインを断り、**出した札も通さない**。
 * 止めた(revoke)キーと、結び付けを外したキーの札もすぐ通らなくなる(札を引くたびに表を見る)。
 *
 * ## principal
 *
 * logto_guard.php の logto_principal() が、Bearer が `kmt_` で始まるときに km_login_key_token_principal() へ分ける。
 * 返す形は Logto のときと同じ鍵(subject・is_admin・permissions・is_learner・is_teacher …)で、auth_type は 'login_key'・subject は 'loginkey:<番号>'。
 * Logto の管理 API に subject を渡す所(名前を引く)は、'loginkey:' なら引かない(lib/logto-management.php)。
 *
 * 時刻はすべて PHP の time() の秒(列は整数)。DB の NOW() と PHP の時計のずれで期限が狂う、を起こさない(lib/map-rate-limit.php の注記)。
 */

require_once __DIR__ . '/db.php';
require_once __DIR__ . '/settings.php';
require_once __DIR__ . '/staff-org.php';
require_once dirname(__DIR__) . '/logto_guard.php';

const KM_LOGIN_KEY_SETTING_ENABLED = 'login_keys_enabled';
const KM_LOGIN_KEY_PREFIX = 'kml_';
const KM_LOGIN_TOKEN_PREFIX = 'kmt_';
/** 札の期限(秒)。アプリを開くたびに生体認証で取り直す */
const KM_LOGIN_TOKEN_TTL = 3600;
/** 問いの期限(秒)。1 回だけ使える */
const KM_LOGIN_NONCE_TTL = 120;
const KM_LOGIN_KEY_NAME_MAX = 60;
const KM_LOGIN_KEY_DEVICE_MAX = 80;
/** subject の頭。Logto の利用者 ID と取り違えない */
const KM_LOGIN_KEY_SUBJECT_PREFIX = 'loginkey:';
/** キーに付けられる役割(管理画面の選択肢と同じ並び) */
const KM_LOGIN_KEY_ROLES = [
    'admin' => '管理者',
    'staff' => 'イベント運営スタッフ',
    'learner' => 'Wi-Fi 学習の協力者',
    'teacher' => '教職員',
];

/** 画面と口でそのまま出せる失敗。コードは HTTP の状態(401 だけ外れとして数える) */
final class KmLoginKeyError extends RuntimeException
{
}

/** 機能が ON か。**既定は OFF** */
function km_login_keys_enabled(PDO $pdo): bool
{
    return km_setting_get($pdo, KM_LOGIN_KEY_SETTING_ENABLED, '0') === '1';
}

function km_login_keys_set_enabled(PDO $pdo, bool $on): void
{
    km_setting_set($pdo, KM_LOGIN_KEY_SETTING_ENABLED, $on ? '1' : '0');
}

/** 表を作る(無ければ)。check.php の SQLite でも作れる形を持つ */
function km_login_keys_ensure_tables(PDO $pdo): void
{
    static $done = [];
    $id = spl_object_id($pdo);
    if (isset($done[$id])) {
        return;
    }
    if ($pdo->getAttribute(PDO::ATTR_DRIVER_NAME) === 'sqlite') {
        $pdo->exec('CREATE TABLE IF NOT EXISTS km_login_keys (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, role TEXT NOT NULL,
            key_hash TEXT NOT NULL UNIQUE, key_hint TEXT NOT NULL, created_by TEXT NULL, created_at INTEGER NOT NULL, revoked_at INTEGER NULL,
            public_key TEXT NULL, device_name TEXT NULL, bound_at INTEGER NULL, last_used_at INTEGER NULL,
            biometric INTEGER NULL, approved_at INTEGER NULL)');
        $pdo->exec('CREATE TABLE IF NOT EXISTS km_login_key_nonces (nonce_hash TEXT PRIMARY KEY, key_id INTEGER NOT NULL, purpose TEXT NOT NULL, expires_at INTEGER NOT NULL)');
        $pdo->exec('CREATE TABLE IF NOT EXISTS km_login_key_tokens (token_hash TEXT PRIMARY KEY, key_id INTEGER NOT NULL, created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL)');
    } else {
        $pdo->exec(<<<'SQL'
            CREATE TABLE IF NOT EXISTS km_login_keys (
                id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
                name VARCHAR(60) NOT NULL,
                role VARCHAR(16) NOT NULL,
                key_hash CHAR(64) NOT NULL,
                key_hint CHAR(4) NOT NULL,
                created_by VARCHAR(128) NULL,
                created_at BIGINT NOT NULL,
                revoked_at BIGINT NULL,
                public_key TEXT NULL,
                device_name VARCHAR(80) NULL,
                bound_at BIGINT NULL,
                last_used_at BIGINT NULL,
                biometric TINYINT(1) NULL,
                approved_at BIGINT NULL,
                UNIQUE KEY km_login_keys_hash (key_hash)
            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
            SQL);
        // 11-28 の 2 回目: 指紋・顔の無い端末は承認待ち(biometric 0・approved_at NULL)。先に作った表にも列を足す
        $pdo->exec('ALTER TABLE km_login_keys ADD COLUMN IF NOT EXISTS biometric TINYINT(1) NULL AFTER last_used_at,
            ADD COLUMN IF NOT EXISTS approved_at BIGINT NULL AFTER biometric');
        // 列の無い版で結び付いた端末は、生体認証が必須だった。承認済みとして揃える(新しい版は biometric を必ず 0 か 1 で書く)
        $pdo->exec('UPDATE km_login_keys SET biometric = 1, approved_at = bound_at WHERE public_key IS NOT NULL AND biometric IS NULL');
        $pdo->exec(<<<'SQL'
            CREATE TABLE IF NOT EXISTS km_login_key_nonces (
                nonce_hash CHAR(64) NOT NULL PRIMARY KEY,
                key_id INT UNSIGNED NOT NULL,
                purpose VARCHAR(8) NOT NULL,
                expires_at BIGINT NOT NULL,
                KEY km_login_key_nonces_expires (expires_at)
            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
            SQL);
        $pdo->exec(<<<'SQL'
            CREATE TABLE IF NOT EXISTS km_login_key_tokens (
                token_hash CHAR(64) NOT NULL PRIMARY KEY,
                key_id INT UNSIGNED NOT NULL,
                created_at BIGINT NOT NULL,
                expires_at BIGINT NOT NULL,
                KEY km_login_key_tokens_key (key_id)
            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
            SQL);
    }
    $done[$id] = true;
}

// ---------------------------------------------------------------- 純粋関数

/** 新しいキー。返すのは [キー, sha256, 末尾 4 字] */
function km_login_key_new(): array
{
    $key = KM_LOGIN_KEY_PREFIX . bin2hex(random_bytes(16));
    return [$key, hash('sha256', $key), substr($key, -4)];
}

/** キーの形か。**純粋関数** */
function km_login_key_valid(string $key): bool
{
    return preg_match('/\Akml_[0-9a-f]{32}\z/', $key) === 1;
}

/** 札の形か。**純粋関数** */
function km_login_token_valid(string $token): bool
{
    return preg_match('/\Akmt_[0-9a-f]{64}\z/', $token) === 1;
}

/** 問いの形か。**純粋関数** */
function km_login_nonce_valid(string $nonce): bool
{
    return preg_match('/\A[0-9a-f]{64}\z/', $nonce) === 1;
}

/** 署名する文(アプリの LoginKeyAuth.kt の loginKeySignedMessage と同じ)。**純粋関数** */
function km_login_key_message(string $purpose, string $nonce, int $keyId): string
{
    return 'kosenmap-login-key|v1|' . $purpose . '|' . $nonce . '|' . $keyId;
}

/**
 * 端末の公開鍵(SubjectPublicKeyInfo の DER を base64)を PEM にする。**EC P-256 だけ**受ける。違えば null。**純粋関数**
 */
function km_login_key_public_key_pem(string $base64): ?string
{
    $base64 = trim($base64);
    if ($base64 === '' || strlen($base64) > 400 || preg_match('/\A[A-Za-z0-9+\/]+={0,2}\z/', $base64) !== 1) {
        return null;
    }
    $der = base64_decode($base64, true);
    if (!is_string($der) || strlen($der) < 60 || strlen($der) > 200) {
        return null;
    }
    $pem = "-----BEGIN PUBLIC KEY-----\n" . chunk_split(base64_encode($der), 64, "\n") . "-----END PUBLIC KEY-----\n";
    $key = @openssl_pkey_get_public($pem);
    if ($key === false) {
        return null;
    }
    $details = openssl_pkey_get_details($key);
    if (!is_array($details) || ($details['type'] ?? null) !== OPENSSL_KEYTYPE_EC || ($details['ec']['curve_name'] ?? '') !== 'prime256v1') {
        return null;
    }
    return $pem;
}

/** 署名(DER を base64。SHA256withECDSA)を確かめる。**純粋関数** */
function km_login_key_verify(string $pem, string $message, string $signatureBase64): bool
{
    $signatureBase64 = trim($signatureBase64);
    if ($signatureBase64 === '' || strlen($signatureBase64) > 200) {
        return false;
    }
    $signature = base64_decode($signatureBase64, true);
    if (!is_string($signature) || $signature === '') {
        return false;
    }
    $key = @openssl_pkey_get_public($pem);
    if ($key === false) {
        return false;
    }
    return openssl_verify($message, $signature, $key, OPENSSL_ALGO_SHA256) === 1;
}

/**
 * 役割 → principal(logto_guard.php の Logto の形と同じ鍵)。知らない役割は null。**純粋関数**(教職員だけ組織の設定を読む)
 *
 * 教職員は組織の設定(KM_LOGTO_ORG_ID と教職員の権限)があるときだけ教職員になる(無ければ権限なし)
 */
function km_login_key_principal_for(string $role, int $keyId, string $name): ?array
{
    if (!isset(KM_LOGIN_KEY_ROLES[$role])) {
        return null;
    }
    $permissions = [];
    $isAdmin = 0;
    $isLearner = false;
    $isTeacher = false;
    $organizationId = null;
    switch ($role) {
        case 'admin':
            $permissions = LOGTO_ADMIN_PERMISSIONS;
            $isAdmin = 1;
            break;
        case 'staff':
            $permissions = [LOGTO_STAFF_PERMISSION];
            break;
        case 'learner':
            $permissions = [LOGTO_LEARNING_PERMISSION];
            $isLearner = true;
            break;
        case 'teacher':
            $config = km_staff_org_config();
            if ($config['orgId'] !== '' && $config['scope'] !== '') {
                $permissions = [$config['scope']];
                $isTeacher = true;
                $organizationId = $config['orgId'];
            }
            break;
    }
    return [
        'id' => null,
        'subject' => KM_LOGIN_KEY_SUBJECT_PREFIX . $keyId,
        'username' => $name . '(API キー)',
        'email' => null,
        'status' => 'approved',
        'is_admin' => $isAdmin,
        'is_learner' => $isLearner,
        'auth_type' => 'login_key',
        'permissions' => $permissions,
        'is_teacher' => $isTeacher,
        'organization_id' => $organizationId,
        'login_key_id' => $keyId,
        'login_key_role' => $role,
    ];
}

/** 名前を整える(空・長すぎは断る) */
function km_login_key_clean_name(string $name): string
{
    $name = trim((string) preg_replace('/[\x00-\x1F\x7F]/u', '', $name));
    if ($name === '' || mb_strlen($name) > KM_LOGIN_KEY_NAME_MAX) {
        throw new KmLoginKeyError('名前は 1〜' . KM_LOGIN_KEY_NAME_MAX . ' 字で入れてください。', 400);
    }
    return $name;
}

// ---------------------------------------------------------------- 表(管理画面)

/** キーを作る。キーの文字列は**ここで 1 回だけ**返す */
function km_login_key_create(PDO $pdo, string $name, string $role, ?string $createdBy, ?int $now = null): array
{
    $name = km_login_key_clean_name($name);
    if (!isset(KM_LOGIN_KEY_ROLES[$role])) {
        throw new KmLoginKeyError('役割の指定が正しくありません。', 400);
    }
    km_login_keys_ensure_tables($pdo);
    [$key, $hash, $hint] = km_login_key_new();
    $pdo->prepare('INSERT INTO km_login_keys (name, role, key_hash, key_hint, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?)')
        ->execute([$name, $role, $hash, $hint, $createdBy, $now ?? time()]);
    return ['id' => (int) $pdo->lastInsertId(), 'key' => $key, 'name' => $name, 'role' => $role];
}

/** 一覧(新しい順)。公開鍵そのものは返さない(結び付いたかだけ) */
function km_login_key_list(PDO $pdo): array
{
    km_login_keys_ensure_tables($pdo);
    $rows = $pdo->query('SELECT id, name, role, key_hint, created_at, revoked_at, device_name, bound_at, last_used_at, public_key IS NOT NULL AS bound,
        biometric, approved_at FROM km_login_keys ORDER BY id DESC')->fetchAll(PDO::FETCH_ASSOC);
    return array_map(static fn (array $r): array => [
        'id' => (int) $r['id'],
        'name' => (string) $r['name'],
        'role' => (string) $r['role'],
        'hint' => (string) $r['key_hint'],
        'createdAt' => (int) $r['created_at'],
        'revokedAt' => $r['revoked_at'] !== null ? (int) $r['revoked_at'] : null,
        'bound' => (bool) $r['bound'],
        'device' => $r['device_name'] !== null ? (string) $r['device_name'] : null,
        'boundAt' => $r['bound_at'] !== null ? (int) $r['bound_at'] : null,
        'lastUsedAt' => $r['last_used_at'] !== null ? (int) $r['last_used_at'] : null,
        // 指紋・顔の無い端末で結び付けた(承認したあとは、その端末を持つ人は指紋なしで入れる)
        'biometric' => $r['biometric'] === null ? null : (int) $r['biometric'] === 1,
        'approvedAt' => $r['approved_at'] !== null ? (int) $r['approved_at'] : null,
        // 結び付いたが、まだ承認していない
        'pending' => (bool) $r['bound'] && $r['approved_at'] === null && $r['revoked_at'] === null,
    ], $rows);
}

/**
 * 指紋・顔の無い端末の結び付けを承認する(11-28 の 2 回目。利用者「生体認証が使えない時は承認待ちに」・答え「結び付けのときだけ承認」)
 */
function km_login_key_approve(PDO $pdo, int $id, ?int $now = null): bool
{
    km_login_keys_ensure_tables($pdo);
    $stmt = $pdo->prepare('UPDATE km_login_keys SET approved_at = ? WHERE id = ? AND public_key IS NOT NULL AND approved_at IS NULL AND revoked_at IS NULL');
    $stmt->execute([$now ?? time(), $id]);
    return $stmt->rowCount() === 1;
}

/** 止める(戻せない)。出した札もすぐ通らなくなる */
function km_login_key_revoke(PDO $pdo, int $id, ?int $now = null): bool
{
    km_login_keys_ensure_tables($pdo);
    $stmt = $pdo->prepare('UPDATE km_login_keys SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL');
    $stmt->execute([$now ?? time(), $id]);
    $pdo->prepare('DELETE FROM km_login_key_tokens WHERE key_id = ?')->execute([$id]);
    return $stmt->rowCount() === 1;
}

/** 止めてあるキーを一覧から消す(段 53)。**止めていないキーは消さない**。消した名前を返す(消さなければ null) */
function km_login_key_delete(PDO $pdo, int $id): ?string
{
    km_login_keys_ensure_tables($pdo);
    $stmt = $pdo->prepare('SELECT name FROM km_login_keys WHERE id = ? AND revoked_at IS NOT NULL');
    $stmt->execute([$id]);
    $name = $stmt->fetchColumn();
    if ($name === false) {
        return null;
    }
    foreach (['km_login_key_tokens', 'km_login_key_nonces'] as $table) {
        $pdo->prepare("DELETE FROM {$table} WHERE key_id = ?")->execute([$id]);
    }
    $pdo->prepare('DELETE FROM km_login_keys WHERE id = ? AND revoked_at IS NOT NULL')->execute([$id]);
    return (string) $name;
}

/** 結び付けを外す(別の端末で入れ直せる)。出した札もすぐ通らなくなる */
function km_login_key_unbind(PDO $pdo, int $id): bool
{
    km_login_keys_ensure_tables($pdo);
    $stmt = $pdo->prepare('UPDATE km_login_keys SET public_key = NULL, device_name = NULL, bound_at = NULL, biometric = NULL, approved_at = NULL WHERE id = ? AND public_key IS NOT NULL');
    $stmt->execute([$id]);
    $pdo->prepare('DELETE FROM km_login_key_tokens WHERE key_id = ?')->execute([$id]);
    return $stmt->rowCount() === 1;
}

// ---------------------------------------------------------------- 結び付けとログイン(api/login-key.php)

/** 止めていないキーを文字列で引く。形が違えば引かない */
function km_login_key_find_by_secret(PDO $pdo, string $key): ?array
{
    if (!km_login_key_valid($key)) {
        return null;
    }
    km_login_keys_ensure_tables($pdo);
    $stmt = $pdo->prepare('SELECT id, name, role, public_key FROM km_login_keys WHERE key_hash = ? AND revoked_at IS NULL');
    $stmt->execute([hash('sha256', $key)]);
    $row = $stmt->fetch(PDO::FETCH_ASSOC);
    return is_array($row) ? $row : null;
}

/** 止めていない・結び付いたキーを番号で引く */
function km_login_key_find_bound(PDO $pdo, int $id): ?array
{
    km_login_keys_ensure_tables($pdo);
    $stmt = $pdo->prepare('SELECT id, name, role, public_key, approved_at FROM km_login_keys WHERE id = ? AND revoked_at IS NULL AND public_key IS NOT NULL');
    $stmt->execute([$id]);
    $row = $stmt->fetch(PDO::FETCH_ASSOC);
    return is_array($row) ? $row : null;
}

/** 問いを出す(2 分・1 回だけ)。古い問いと札はここで片付ける */
function km_login_key_issue_nonce(PDO $pdo, int $keyId, string $purpose, int $now): array
{
    $pdo->prepare('DELETE FROM km_login_key_nonces WHERE expires_at <= ?')->execute([$now]);
    $pdo->prepare('DELETE FROM km_login_key_tokens WHERE expires_at <= ?')->execute([$now]);
    $nonce = bin2hex(random_bytes(32));
    $pdo->prepare('INSERT INTO km_login_key_nonces (nonce_hash, key_id, purpose, expires_at) VALUES (?, ?, ?, ?)')
        ->execute([hash('sha256', $nonce), $keyId, $purpose, $now + KM_LOGIN_NONCE_TTL]);
    return ['keyId' => $keyId, 'nonce' => $nonce, 'expiresIn' => KM_LOGIN_NONCE_TTL];
}

/** 問いを使う。**消せたときだけ** true(同時に 2 回使っても片方だけ通る) */
function km_login_key_consume_nonce(PDO $pdo, int $keyId, string $purpose, string $nonce, int $now): bool
{
    if (!km_login_nonce_valid($nonce)) {
        return false;
    }
    $stmt = $pdo->prepare('DELETE FROM km_login_key_nonces WHERE nonce_hash = ? AND key_id = ? AND purpose = ? AND expires_at > ?');
    $stmt->execute([hash('sha256', $nonce), $keyId, $purpose, $now]);
    return $stmt->rowCount() === 1;
}

/** 札を出す。文字列は返すだけで、表には sha256 */
function km_login_key_issue_token(PDO $pdo, int $keyId, int $now): array
{
    $token = KM_LOGIN_TOKEN_PREFIX . bin2hex(random_bytes(32));
    $pdo->prepare('INSERT INTO km_login_key_tokens (token_hash, key_id, created_at, expires_at) VALUES (?, ?, ?, ?)')
        ->execute([hash('sha256', $token), $keyId, $now, $now + KM_LOGIN_TOKEN_TTL]);
    $pdo->prepare('UPDATE km_login_keys SET last_used_at = ? WHERE id = ?')->execute([$now, $keyId]);
    return ['token' => $token, 'expiresIn' => KM_LOGIN_TOKEN_TTL];
}

/**
 * 問い。bind はキーの文字列で(まだ結び付いていないキーだけ)、login はキーの番号で(結び付いたキーだけ)
 *
 * @return array{keyId:int, nonce:string, expiresIn:int}
 */
function km_login_key_challenge(PDO $pdo, string $purpose, string $key, int $keyId, ?int $now = null): array
{
    $now ??= time();
    if ($purpose === 'bind') {
        $row = km_login_key_find_by_secret($pdo, $key);
        if ($row === null) {
            throw new KmLoginKeyError('キーが違うか、止められています。', 401);
        }
        if ($row['public_key'] !== null) {
            throw new KmLoginKeyError('このキーはほかの端末に結び付いています。管理画面で結び付けを外してから入れ直してください。', 409);
        }
        return km_login_key_issue_nonce($pdo, (int) $row['id'], 'bind', $now);
    }
    if ($purpose === 'login') {
        $row = $keyId > 0 ? km_login_key_find_bound($pdo, $keyId) : null;
        if ($row === null) {
            throw new KmLoginKeyError('このキーは止められたか、結び付けが外されています。キーを入れ直してください。', 401);
        }
        km_login_key_require_approved($row);
        return km_login_key_issue_nonce($pdo, (int) $row['id'], 'login', $now);
    }
    throw new KmLoginKeyError('問いの種類が正しくありません。', 400);
}

/** 承認待ち(指紋・顔の無い端末で結び付けて、まだ管理画面で承認していない)なら断る。外れではないので 403(数えない) */
function km_login_key_require_approved(array $row): void
{
    if (($row['approved_at'] ?? null) === null) {
        throw new KmLoginKeyError('承認待ちです。管理画面「ログイン API キー」で承認されてから、もう一度ログインしてください。', 403);
    }
}

/**
 * 結び付け。問いを使ってから署名を確かめ、まだ結び付いていないときだけ公開鍵を置く
 *
 * - 指紋・顔の端末([biometric] true)… そのまま札も出す
 * - 指紋・顔の無い端末(false)… **承認待ち**にして札は出さない(`pending: true`)。管理画面で承認されたら login で入れる
 *   (端末の申告を信じる。偽って true と言えるのは、まだ結び付いていないキーの文字列を持つ人だけで、それは指紋・顔ありでも同じ)
 *
 * @return array{keyId:int, role:string, name:string, pending:bool, token?:string, expiresIn?:int}
 */
function km_login_key_bind(PDO $pdo, string $key, string $publicKey, string $device, string $nonce, string $signature, ?int $now = null, bool $biometric = true): array
{
    $now ??= time();
    $row = km_login_key_find_by_secret($pdo, $key);
    if ($row === null) {
        throw new KmLoginKeyError('キーが違うか、止められています。', 401);
    }
    $id = (int) $row['id'];
    if ($row['public_key'] !== null) {
        throw new KmLoginKeyError('このキーはほかの端末に結び付いています。管理画面で結び付けを外してから入れ直してください。', 409);
    }
    $pem = km_login_key_public_key_pem($publicKey);
    if ($pem === null) {
        throw new KmLoginKeyError('端末の鍵の形が違います(EC P-256 だけ)。', 400);
    }
    // 問いは先に使う(署名が外れても同じ問いで試し直させない)
    if (!km_login_key_consume_nonce($pdo, $id, 'bind', $nonce, $now)) {
        throw new KmLoginKeyError('問いの期限が切れたか、使い済みです。もう一度やり直してください。', 401);
    }
    if (!km_login_key_verify($pem, km_login_key_message('bind', $nonce, $id), $signature)) {
        throw new KmLoginKeyError('署名が合いません。', 401);
    }
    $device = mb_substr(trim((string) preg_replace('/[\x00-\x1F\x7F]/u', '', $device)), 0, KM_LOGIN_KEY_DEVICE_MAX);
    $stmt = $pdo->prepare('UPDATE km_login_keys SET public_key = ?, device_name = ?, bound_at = ?, biometric = ?, approved_at = ?
        WHERE id = ? AND public_key IS NULL AND revoked_at IS NULL');
    $stmt->execute([$pem, $device !== '' ? $device : null, $now, $biometric ? 1 : 0, $biometric ? $now : null, $id]);
    if ($stmt->rowCount() !== 1) {
        throw new KmLoginKeyError('このキーはほかの端末に結び付いています。', 409);
    }
    $base = ['keyId' => $id, 'role' => (string) $row['role'], 'name' => (string) $row['name'], 'pending' => !$biometric];
    return $biometric ? $base + km_login_key_issue_token($pdo, $id, $now) : $base;
}

/**
 * ログイン。問いを使ってから、置いた公開鍵で署名を確かめて札を出す
 *
 * @return array{keyId:int, role:string, name:string, token:string, expiresIn:int}
 */
function km_login_key_login(PDO $pdo, int $keyId, string $nonce, string $signature, ?int $now = null): array
{
    $now ??= time();
    $row = $keyId > 0 ? km_login_key_find_bound($pdo, $keyId) : null;
    if ($row === null) {
        throw new KmLoginKeyError('このキーは止められたか、結び付けが外されています。キーを入れ直してください。', 401);
    }
    km_login_key_require_approved($row);
    if (!km_login_key_consume_nonce($pdo, $keyId, 'login', $nonce, $now)) {
        throw new KmLoginKeyError('問いの期限が切れたか、使い済みです。もう一度やり直してください。', 401);
    }
    if (!km_login_key_verify((string) $row['public_key'], km_login_key_message('login', $nonce, $keyId), $signature)) {
        throw new KmLoginKeyError('署名が合いません。', 401);
    }
    return ['keyId' => $keyId, 'role' => (string) $row['role'], 'name' => (string) $row['name']] + km_login_key_issue_token($pdo, $keyId, $now);
}

/**
 * 札 → principal。形が違う・OFF・期限切れ・止めた・結び付けを外したキーは null
 *
 * @param bool|null $enabled 試験用(null は設定を読む)
 */
function km_login_key_token_principal(PDO $pdo, string $token, ?bool $enabled = null, ?int $now = null): ?array
{
    if (!km_login_token_valid($token)) {
        return null;
    }
    $enabled ??= km_login_keys_enabled($pdo);
    if (!$enabled) {
        return null;
    }
    km_login_keys_ensure_tables($pdo);
    $stmt = $pdo->prepare('SELECT k.id, k.name, k.role FROM km_login_key_tokens t JOIN km_login_keys k ON k.id = t.key_id
        WHERE t.token_hash = ? AND t.expires_at > ? AND k.revoked_at IS NULL AND k.public_key IS NOT NULL AND k.approved_at IS NOT NULL');
    $stmt->execute([hash('sha256', $token), $now ?? time()]);
    $row = $stmt->fetch(PDO::FETCH_ASSOC);
    if (!is_array($row)) {
        return null;
    }
    return km_login_key_principal_for((string) $row['role'], (int) $row['id'], (string) $row['name']);
}

/** 札を捨てる(ログアウト) */
function km_login_key_logout(PDO $pdo, string $token): void
{
    if (!km_login_token_valid($token)) {
        return;
    }
    km_login_keys_ensure_tables($pdo);
    $pdo->prepare('DELETE FROM km_login_key_tokens WHERE token_hash = ?')->execute([hash('sha256', $token)]);
}
