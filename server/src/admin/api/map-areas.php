<?php

declare(strict_types=1);

define('KM_ADMIN', true);
require dirname(__DIR__) . '/_inc/guard.php';
require_once dirname(__DIR__, 2) . '/lib/db.php';
require_once dirname(__DIR__, 2) . '/lib/map-data.php';
require_once dirname(__DIR__, 2) . '/lib/map-node-area.php';
require_once dirname(__DIR__, 2) . '/lib/area-paint.php';
require_once dirname(__DIR__, 2) . '/lib/auto-paths.php';
require_once dirname(__DIR__, 2) . '/lib/admin-log.php';
require_once dirname(__DIR__, 2) . '/lib/map-doors.php';
require_once dirname(__DIR__, 2) . '/lib/english-names.php';
require_once dirname(__DIR__, 2) . '/lib/building-floors.php';

/**
 * 地図の色分け(admin/map-areas.php。2026-10-30、lib/area-paint.php)。
 *
 *   GET                                           → {"floors": [塗る材料(階ごと)]}
 *   POST {"floor", "source", "png": base64}(X-KM-CSRF) → 塗った画像を置く {"ok": true, "at"}
 *   POST {"floor", "clear": true}(X-KM-CSRF)          → 塗りを外す(部屋の真ん中も)
 *   POST {"floor", "source", "centers": {id: [x, y, 左, 下, 右, 上]}}(X-KM-CSRF) → 部屋の真ん中を置く(段 24。png も付ければ塗りも)
 *   POST {"floor", "source", "inputsSig", "autoPaths": {…}}(X-KM-CSRF) → 通路の網を置く(段 25-1。admin/map-auto-paths.php・lib/auto-paths.php)
 *   POST {"floor", "clearAutoPaths": true}(X-KM-CSRF)  → 通路の網を外す(塗りと真ん中は触らない)
 *   POST {"doorEdits": [{floor, uuid, name?, nameEn?, transferGroupId?}]}(X-KM-CSRF) → 扉の名前・英語の名前・接続 ID を直す(段 33-4。lib/map-doors.php)
 *
 * 塗るのはブラウザ(Main/area-segmentation.js)。**1 回に 1 つの階だけ**送る(1 枚は 1600×1200 の PNG で数百 KB)。
 */

header('Content-Type: application/json; charset=UTF-8');
header('Cache-Control: no-store');

function km_map_areas_respond(array $body, int $status = 200): never
{
    http_response_code($status);
    echo json_encode($body, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
    exit;
}

$method = $_SERVER['REQUEST_METHOD'] ?? '';
if ($method === 'GET') {
    session_write_close();
    try {
        $pdo = km_db();
        $doors = km_map_doors_all($pdo);
        $doorIds = [];
        foreach ($doors as $list) {
            foreach ($list as $door) {
                $doorIds[$door['uuid']] = true;
            }
        }
        $mapData = km_map_data($pdo, null, true);
        // 種類の画像は床の画像の生のパスで引く(km_map_data の svgPath は口の URL に置き換わっている)
        $svgPaths = [];
        foreach ($pdo->query('SELECT id, svg_path FROM km_map_floors')->fetchAll(PDO::FETCH_ASSOC) as $floorRow) {
            $svgPaths[(string) $floorRow['id']] = (string) $floorRow['svg_path'];
        }
        // 1〜5F には通路の網の状態と材料の印も付ける(段 25-1)。区画の種類の画像の URL も付ける(段 34。無い階は null で、地点で推し量る)
        $floorInputs = array_map(
            static fn (array $floor): array => $floor + ['paintUrl' => km_area_paint_kind_url((string) $floor['floor'], $svgPaths[(string) $floor['floor']] ?? '')],
            km_auto_paths_attach(
                km_area_paint_inputs($mapData, km_map_node_area_all($pdo), km_area_paint_records($pdo), km_area_centers_records($pdo)),
                km_auto_paths_records($pdo)
            )
        );
        km_map_areas_respond(['floors' => $floorInputs,
            // 今の扉の一覧(段 33-2。階ごと)。色分けの画像で作り直すとき、近い扉の uuid・名前・接続 ID を引き継ぐ(段 33-4)
            'doors' => (object) $doors,
            // 扉の英語の名前(段 33-4。地点と同じ表を扉の uuid で引く)と、別棟の手がかり(乗り継ぎの組の案。lib/building-floors.php)
            'doorNamesEn' => (object) array_intersect_key(km_english_names_all($pdo)['node'], $doorIds),
            'buildings' => array_map(static fn (array $b): array => ['id' => $b['id'], 'keywords' => $b['keywords']], KM_BUILDING_FLOORS),
        ]);
    } catch (Throwable $exception) {
        error_log('admin/api/map-areas.php GET failed: ' . $exception::class . ': ' . $exception->getMessage());
        km_map_areas_respond(['error' => '地図を読めませんでした(サーバーのログを見てください)。'], 500);
    }
}
if ($method !== 'POST') {
    km_map_areas_respond(['error' => 'GET か POST で送ってください。'], 405);
}
if (!km_csrf_verify()) {
    km_map_areas_respond(['error' => 'セッションの有効期限が切れています。ページを再読み込みしてください。'], 403);
}

// PNG を base64 にした分(8MB の 4/3 と少し)まで読む
$input = json_decode((string) file_get_contents('php://input', false, null, 0, 12 * 1024 * 1024), true);
// 扉の一覧で名前・英語の名前・接続 ID を直す(段 33-4。乗り継ぎの組の案は 2 つの階にまたがるので、階は 1 件ずつ持つ)
if (is_array($input) && array_key_exists('doorEdits', $input)) {
    session_write_close();
    try {
        $count = km_map_doors_edit(km_db(), $input['doorEdits']);
        km_admin_log_record('content', 'map.doors_edit', (string) $count);
        km_map_areas_respond(['ok' => true, 'count' => $count]);
    } catch (InvalidArgumentException $exception) {
        km_map_areas_respond(['error' => $exception->getMessage()], 400);
    } catch (Throwable $exception) {
        error_log('admin/api/map-areas.php doorEdits failed: ' . $exception::class . ': ' . $exception->getMessage());
        km_map_areas_respond(['error' => '保存できませんでした(サーバーのログを見てください)。'], 500);
    }
}
$floor = is_array($input) && is_string($input['floor'] ?? null) ? $input['floor'] : '';
if ($floor === '' || strlen($floor) > 40) {
    km_map_areas_respond(['error' => '階を選んでください。'], 400);
}
session_write_close();

try {
    $pdo = km_db();
    if (($input['clear'] ?? false) === true) {
        km_area_paint_clear($pdo, $floor);
        km_admin_log_record('content', 'map.area_clear', $floor);
        km_map_areas_respond(['ok' => true]);
    }
    // 通路の網(段 25-1)。塗りと真ん中とは別に置く・外す
    if (($input['clearAutoPaths'] ?? false) === true) {
        km_auto_paths_clear($pdo, $floor);
        km_admin_log_record('content', 'map.auto_paths_clear', $floor);
        km_map_areas_respond(['ok' => true]);
    }
    if (array_key_exists('autoPaths', $input)) {
        // 今の材料の印。管理画面が作るときに受け取った印と違えば断る(作っている間に地点か壁が動いた)
        $currentSig = '';
        foreach (km_area_paint_inputs(km_map_data($pdo, null, true), km_map_node_area_all($pdo), [], []) as $candidate) {
            if ((string) $candidate['floor'] === $floor) {
                $currentSig = km_auto_paths_inputs_sig($candidate);
            }
        }
        $saved = km_auto_paths_save(
            $pdo, $floor, is_string($input['source'] ?? null) ? $input['source'] : '',
            is_string($input['inputsSig'] ?? null) ? $input['inputsSig'] : '', $currentSig, $input['autoPaths'],
            // 扉の一覧(段 33-2。色分けの画像から作った網だけが持つ)
            null, $input['doors'] ?? null
        );
        km_admin_log_record('content', 'map.auto_paths', $floor);
        km_map_areas_respond(['ok' => true] + $saved);
    }
    $source =is_string($input['source'] ?? null) ? $input['source'] : '';
    $hasPng = array_key_exists('png', $input);
    $hasCenters = array_key_exists('centers', $input);
    if (!$hasPng && !$hasCenters) {
        km_map_areas_respond(['error' => '画像がありません。'], 400);
    }
    // 部屋の真ん中(段 24)は塗りより先に検めて置く(形が違えば塗りも置かない)
    $centers = null;
    if ($hasCenters) {
        $centers = km_area_centers_save($pdo, $floor, $source, $input['centers']);
        km_admin_log_record('content', 'map.area_centers', $floor);
    }
    $at = $centers['at'] ?? null;
    if ($hasPng) {
        $png = base64_decode(is_string($input['png']) ? $input['png'] : '', true);
        if ($png === false || $png === '') {
            km_map_areas_respond(['error' => '画像がありません。'], 400);
        }
        $record = km_area_paint_save($pdo, $floor, $source, $png);
        km_admin_log_record('content', 'map.area_paint', $floor);
        $at = $record['at'];
    }
    km_map_areas_respond(['ok' => true, 'at' => $at] + ($centers !== null ? ['centers' => ['at' => $centers['at'], 'count' => $centers['count']]] : []));
} catch (InvalidArgumentException $exception) {
    km_map_areas_respond(['error' => $exception->getMessage()], 400);
} catch (Throwable $exception) {
    error_log('admin/api/map-areas.php POST failed: ' . $exception::class . ': ' . $exception->getMessage());
    km_map_areas_respond(['error' => '保存できませんでした(サーバーのログを見てください)。'], 500);
}
