<?php

declare(strict_types=1);

/**
 * アプリへ通路の網を配る(2026-11-28、段 27-2a。lib/app-auto-paths.php・アプリの AutoPathsClient.kt)。
 *
 * POST {"code": アクセスコード, "haveSig": 端末が持っている網の印}
 *   → {success, sig, floors: {"1F": {v, points, lines, links}}}(印が同じなら floors の代わりに upToDate: true)
 *
 * - **守りは api/app-map.php と同じ。** アクセスコードを鍵つきの印(lookup)で引き、外れたら錠 'app' で 1 回数えてから bcrypt。
 *   止めた・期限の切れた配信は 410。成功しても 'app' の回数は消さない(app-map.php の android-data#1 と同じ)
 * - つなぎ(links)は**その人に配る地図にある地点の分だけ**(中身の段は app-map.php と同じ決め方・同じ作り置き)。
 *   来場者に出さない教員室・研究室の位置を、つなぎの at で漏らさない
 * - 管理者のトークンだけ(コードなし)でも読める(管理アプリは手元の地図が原本で、コードを持たないことがある)。そのときは絞らない
 * - 網は公開の地図と同じもの(今の床の画像で作った 1〜5F・外・別棟。KM_AUTO_PATHS_FLOORS と km_auto_paths_floor_allowed。km_auto_paths_public と同じ決まり)。座標はアプリの形に直す
 */

require_once __DIR__ . '/../api_bootstrap.php';
require_once __DIR__ . '/../logto_config.php';
require_once __DIR__ . '/../logto_guard.php';
require_once __DIR__ . '/../lib/db.php';
require_once __DIR__ . '/../lib/map-rate-limit.php';
require_once __DIR__ . '/../lib/app-secret.php';
require_once __DIR__ . '/../lib/app-map.php';
require_once __DIR__ . '/../lib/app-map-cache.php';
require_once __DIR__ . '/../lib/map-data.php';
require_once __DIR__ . '/../lib/app-auto-paths.php';

require_method('POST');

// 本文は小さい(コードと印だけ)。未認証の口なので、大きいものは読まずに断る(app-map.php と同じ)
const KM_APP_AUTO_PATHS_REQUEST_MAX_BYTES = 64 * 1024;
$rawBody = (string) file_get_contents('php://input', false, null, 0, KM_APP_AUTO_PATHS_REQUEST_MAX_BYTES + 1);
if (strlen($rawBody) > KM_APP_AUTO_PATHS_REQUEST_MAX_BYTES) {
    respond(['success' => false, 'message' => 'リクエストが大きすぎます。'], 413);
}
$input = json_decode($rawBody, true);
if (!is_array($input)) {
    respond(['success' => false, 'message' => 'リクエストを読み取れません。'], 400);
}
$code = km_app_map_normalize_code((string) ($input['code'] ?? ''));
$haveSig = is_string($input['haveSig'] ?? null) && preg_match('/\A[0-9a-f]{32}\z/', $input['haveSig']) === 1 ? $input['haveSig'] : null;

try {
    $pdo = km_db();
} catch (Throwable $exception) {
    error_log('api/app-auto-paths.php db failed: ' . $exception->getMessage());
    respond(['success' => false, 'message' => '現在利用できません。'], 503);
}

$principal = logto_optional_principal();
$permissions = is_array($principal) ? ($principal['permissions'] ?? []) : [];
$isAdmin = is_array($principal) && ($principal['is_admin'] ?? 0) === 1;

$appUuids = null;
if ($code === '') {
    // コードなしは管理者だけ(管理アプリ)。絞らない
    if (!$isAdmin) {
        respond(['success' => false, 'message' => 'アクセスコードを入力してください。'], 400);
    }
} else {
    $config = km_app_map_config();
    // 照合は app-map.php と同じ 2 段(lookup で引く → 外れたら先に数えてから bcrypt)。lookup の書き足しは app-map.php に任せる
    $lookup = null;
    try {
        $lookup = km_app_map_code_lookup(km_app_secret($pdo, KM_APP_MAP_CODE_SECRET), $code);
    } catch (Throwable $exception) {
        error_log('api/app-auto-paths.php: コードの鍵を読めません(bcrypt だけで照合します): ' . $exception->getMessage());
    }
    $found = $lookup !== null ? km_app_map_find_code_by_lookup($config, $lookup) : null;
    if ($found === null) {
        if (!km_map_unlock_attempt($pdo, 'app')) {
            respond(['success' => false, 'message' => '試行回数が多すぎます。しばらく待ってからやり直してください。'], 429);
        }
        $found = km_app_map_find_code_by_hash($code, $config, $lookup['keyId'] ?? null, KM_APP_MAP_LEGACY_VERIFY_LIMIT);
        if ($found === null) {
            respond(['success' => false, 'message' => 'アクセスコードが違います。'], 401);
        }
    }
    $slug = $found['slug'];
    $meta = $config['maps'][$slug] ?? null;
    if (!is_array($meta)) {
        respond(['success' => false, 'message' => 'このマップは配信設定が未完了です。'], 500);
    }
    if (km_app_map_is_paused($meta)) {
        respond(['success' => false, 'message' => 'このマップの配信は停止しています。'], 410);
    }
    $expiresAt = km_app_map_parse_iso((string) ($meta['expiresAt'] ?? ''));
    if ($expiresAt === null || $expiresAt->getTimestamp() < time()) {
        respond(['success' => false, 'message' => 'このマップの配信は終了しています。'], 410);
    }

    // 中身の段は app-map.php と同じ決め方(同じ作り置きを使う)
    $isTeacher = is_array($principal) && ($principal['is_teacher'] ?? false) === true;
    $isEventStaff = is_array($principal) && in_array(LOGTO_STAFF_PERMISSION, $permissions, true);
    $namesAllowed = ($isAdmin || $isTeacher) && km_app_map_may_send_occupant_names(true, $isTeacher);
    $consentedUuids = [];
    if ($isTeacher && !$isAdmin && $namesAllowed) {
        require_once __DIR__ . '/../lib/node-visibility.php';
        $consentedUuids = km_staff_node_consented_uuids($pdo);
    }
    $isLearner = is_array($principal) && ($principal['is_learner'] ?? false) === true;
    $contentLevel = km_app_map_content_level($isAdmin, $isTeacher || $isLearner, $isEventStaff, $namesAllowed, $consentedUuids);

    $path = km_app_map_storage_path($config, (string) ($meta['file'] ?? ''));
    if ($path === null) {
        respond(['success' => false, 'message' => 'このマップはまだ配置されていません。'], 500);
    }
    $cached = km_app_map_cache_get($slug, $path, $contentLevel, null, $consentedUuids);
    if ($cached !== null) {
        $appUuids = $cached['uuids'];
    } else {
        $map = km_app_map_decode_snapshot((string) file_get_contents($path));
        if ($map === null) {
            respond(['success' => false, 'message' => 'マップを準備できませんでした。'], 500);
        }
        $appUuids = [];
        foreach ((array) (km_app_map_for_level($map, $contentLevel, $consentedUuids)->nodes ?? []) as $node) {
            if (is_object($node) && is_string($node->uuid ?? null)) {
                $appUuids[$node->uuid] = true;
            }
        }
    }
}

try {
    // 床の画像の URL は公開の地図と同じ作り方(網の記録の source と比べる。床を差し替えたら配らない)
    $floors = [];
    foreach ($pdo->query('SELECT id, svg_path FROM km_map_floors ORDER BY sort_order')->fetchAll(PDO::FETCH_ASSOC) as $row) {
        $id = (string) $row['id'];
        if (km_auto_paths_floor_allowed($id)) {
            $floors[] = ['id' => $id, 'svgPath' => km_map_floor_image_endpoint($id, (string) $row['svg_path'])];
        }
    }
    $out = km_app_auto_paths_build($floors, km_auto_paths_records($pdo), $appUuids);
} catch (Throwable $exception) {
    error_log('api/app-auto-paths.php failed: ' . $exception::class . ': ' . $exception->getMessage());
    respond(['success' => false, 'message' => '現在利用できません。'], 503);
}

$sig = km_app_auto_paths_sig($out);
if ($haveSig !== null && hash_equals($sig, $haveSig)) {
    respond(['success' => true, 'upToDate' => true, 'sig' => $sig]);
}
header('Content-Type: application/json; charset=utf-8');
http_response_code(200);
echo json_encode(['success' => true, 'sig' => $sig, 'floors' => (object) $out], JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES | JSON_PRESERVE_ZERO_FRACTION);
exit;
