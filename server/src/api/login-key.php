<?php

declare(strict_types=1);

/**
 * ログイン API キーの口(2026-11-28、段 27-2b。lib/login-keys.php・アプリの LoginKeyAuth.kt)。
 *
 * POST JSON の action で分ける:
 *   - challenge {purpose: "bind", key}         → {keyId, nonce, expiresIn}(まだ結び付いていないキーだけ)
 *   - challenge {purpose: "login", keyId}      → {keyId, nonce, expiresIn}(結び付いたキーだけ)
 *   - bind {key, publicKey, device, nonce, signature, biometric} → {keyId, role, name, pending, token, expiresIn}
 *     (biometric が true でなければ承認待ち: pending true・札なし。管理画面で承認されたら login で入れる)
 *   - login {keyId, nonce, signature}          → {keyId, role, name, token, expiresIn}
 *   - logout(Authorization: Bearer kmt_…)       → {success}
 *
 * - **OFF の間は全部断る**(403。管理画面「ログイン API キー」で切り替える)
 * - キーを URL に載せたら断る(nginx のログ・履歴に残る)
 * - **外れ(401)だけ数える**(錠 'login-key'。15 分 8 回で 15 分止める)。当たりはロック中でも通す(キーは 32 字の乱数・署名は端末の生体認証)
 * - 結び付けは管理の記録に残す(ログインは毎時なので残さない。最後に使った時は表に残る)
 */

require_once __DIR__ . '/../api_bootstrap.php';
require_once __DIR__ . '/../logto_config.php';
require_once __DIR__ . '/../logto_guard.php';
require_once __DIR__ . '/../lib/db.php';
require_once __DIR__ . '/../lib/map-rate-limit.php';
require_once __DIR__ . '/../lib/login-keys.php';
require_once __DIR__ . '/../lib/admin-log.php';

require_method('POST');

foreach (array_keys($_GET) as $name) {
    if (in_array(strtolower((string) $name), ['key', 'token', 'nonce', 'signature'], true)) {
        respond(['success' => false, 'message' => 'キーを URL に載せないでください。載せたキーは管理画面で止めて作り直してください。'], 400);
    }
}

const KM_LOGIN_KEY_REQUEST_MAX_BYTES = 16 * 1024;
$rawBody = (string) file_get_contents('php://input', false, null, 0, KM_LOGIN_KEY_REQUEST_MAX_BYTES + 1);
if (strlen($rawBody) > KM_LOGIN_KEY_REQUEST_MAX_BYTES) {
    respond(['success' => false, 'message' => 'リクエストが大きすぎます。'], 413);
}
$input = json_decode($rawBody, true);
if (!is_array($input)) {
    respond(['success' => false, 'message' => 'リクエストを読み取れません。'], 400);
}
$action = (string) ($input['action'] ?? '');
$str = static fn (string $name): string => is_string($input[$name] ?? null) ? trim($input[$name]) : '';
$keyId = is_int($input['keyId'] ?? null) ? $input['keyId'] : 0;

try {
    $pdo = km_db();
} catch (Throwable $exception) {
    error_log('api/login-key.php db failed: ' . $exception->getMessage());
    respond(['success' => false, 'message' => '現在利用できません。'], 503);
}

if (!km_login_keys_enabled($pdo)) {
    respond(['success' => false, 'message' => 'API キーでのログインは止まっています。'], 403);
}

/** 外れ(401)を数えてから断る。上限を超えていれば 429 */
$refuse = static function (KmLoginKeyError $error) use ($pdo): never {
    $status = $error->getCode() >= 400 && $error->getCode() < 500 ? $error->getCode() : 400;
    if ($status === 401) {
        $allowed = true;
        try {
            $allowed = km_map_unlock_attempt($pdo, 'login-key');
        } catch (Throwable $exception) {
            error_log('api/login-key.php: 回数を数えられません: ' . $exception->getMessage());
        }
        usleep(random_int(200_000, 400_000));
        if (!$allowed) {
            header('Retry-After: ' . KM_MAP_UNLOCK_LOCK_SECONDS);
            respond(['success' => false, 'message' => '外れが多すぎます。15 分あけてください。'], 429);
        }
    }
    respond(['success' => false, 'message' => $error->getMessage()], $status);
};

try {
    switch ($action) {
        case 'challenge':
            $purpose = $str('purpose');
            respond(['success' => true] + km_login_key_challenge($pdo, $purpose, $str('key'), $keyId));
            // respond() で終わる
        case 'bind':
            // 指紋・顔の鍵で作ったか(アプリの申告)。**true と送ったときだけ**そのまま入れ、ほか(送らない古い版も)は承認待ち
            $biometric = ($input['biometric'] ?? null) === true;
            $result = km_login_key_bind($pdo, $str('key'), $str('publicKey'), $str('device'), $str('nonce'), $str('signature'), null, $biometric);
            $GLOBALS['KM_USER'] = ['sub' => KM_LOGIN_KEY_SUBJECT_PREFIX . $result['keyId'], 'name' => $result['name'] . '(API キー)'];
            km_admin_log_record('auth', 'login_key.bind', '#' . $result['keyId'] . ' ' . mb_substr($str('device'), 0, KM_LOGIN_KEY_DEVICE_MAX)
                . ($biometric ? '' : '(指紋・顔なし・承認待ち)'));
            respond(['success' => true] + $result);
        case 'login':
            respond(['success' => true] + km_login_key_login($pdo, $keyId, $str('nonce'), $str('signature')));
        case 'logout':
            $token = logto_bearer_token_or_null();
            if ($token !== null) {
                km_login_key_logout($pdo, $token);
            }
            respond(['success' => true]);
        default:
            respond(['success' => false, 'message' => '操作の指定が正しくありません。'], 400);
    }
} catch (KmLoginKeyError $error) {
    $refuse($error);
} catch (Throwable $exception) {
    error_log('api/login-key.php ' . $action . ' failed: ' . $exception::class . ': ' . $exception->getMessage());
    respond(['success' => false, 'message' => '現在利用できません。'], 503);
}
