<?php

declare(strict_types=1);

define('KM_ADMIN', true);
require dirname(__DIR__) . '/_inc/guard.php';
require_once dirname(__DIR__, 2) . '/lib/db.php';
require_once dirname(__DIR__, 2) . '/lib/street-view-points.php';
require_once dirname(__DIR__, 2) . '/lib/admin-log.php';

/**
 * ストリートビューの点をまとめて取り込む(2026-12-23、段階 2。利用者「無編集ですぐ取り込めるように」)。
 *
 *   POST multipart(X-KM-CSRF): floor, x, y, label?, heading?, merge?(m。既定 1), photo(JPEG / WebP・5MB まで)
 *     → {"ok": true, "uuid", "created": 新しく置いたか, "photoId", "duplicate": 同じ写真が既にあったか}
 *
 * - 送るのは管理画面「ストリートビューの点」の「まとめて取り込む」(admin/assets/js/street-view-import.js)。
 *   **1 回に 1 点・写真 1 枚**(/admin/ の本文の上限 12MB の中に収める。nginx は変えない)
 * - 点の一覧(manifest.json)と写真は、この PC の scripts/street_view_3d.py が 3D から作る
 * - 近く(merge m 以内。0〜5)に点があれば、その点へ写真を足す(撮り直して取り込み直しても点が増えない)
 * - 中身は lib/street-view-points.php の km_street_view_import_one。記録は 1 件ごとに map.street_view_import
 */

header('Content-Type: application/json; charset=UTF-8');
header('Cache-Control: no-store');

function km_sv_import_respond(array $body, int $status = 200): never
{
    http_response_code($status);
    echo json_encode($body, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
    exit;
}

if (($_SERVER['REQUEST_METHOD'] ?? '') !== 'POST') {
    km_sv_import_respond(['error' => 'POST で送ってください。'], 405);
}
if (!km_csrf_verify()) {
    km_sv_import_respond(['error' => 'セッションの有効期限が切れています。ページを再読み込みしてください。'], 403);
}
session_write_close();

$upload = $_FILES['photo'] ?? null;
if (!is_array($upload) || ($upload['error'] ?? UPLOAD_ERR_NO_FILE) !== UPLOAD_ERR_OK || !is_uploaded_file((string) $upload['tmp_name'])) {
    $code = is_array($upload) ? (int) ($upload['error'] ?? 0) : UPLOAD_ERR_NO_FILE;
    km_sv_import_respond(['error' => in_array($code, [UPLOAD_ERR_INI_SIZE, UPLOAD_ERR_FORM_SIZE], true)
        ? '写真が大きすぎます(' . KM_PANORAMA_MAX_LABEL . ' まで)。' : '写真を受け取れませんでした。'], 400);
}
if ((int) $upload['size'] > KM_PANORAMA_MAX_BYTES) {
    km_sv_import_respond(['error' => '写真が大きすぎます(' . KM_PANORAMA_MAX_LABEL . ' まで)。'], 400);
}
$headingRaw = trim((string) ($_POST['heading'] ?? ''));
$heading = $headingRaw === '' ? null : (is_numeric($headingRaw) ? (float) $headingRaw : NAN);
$mergeRaw = trim((string) ($_POST['merge'] ?? '1'));
$merge = is_numeric($mergeRaw) ? (float) $mergeRaw : 1.0;
$actorName = (string) ($GLOBALS['KM_USER']['name'] ?? '');

try {
    $pdo = km_db();
    $done = km_street_view_import_one(
        $pdo,
        (string) ($_POST['floor'] ?? ''),
        $_POST['x'] ?? '',
        $_POST['y'] ?? '',
        (string) ($_POST['label'] ?? ''),
        $heading,
        (string) file_get_contents((string) $upload['tmp_name']),
        $merge,
        $actorName
    );
    km_admin_log_record('content', 'map.street_view_import', $done['uuid'] . ' / #' . $done['photoId']
        . ($done['created'] ? '(新しい点)' : '(近くの点へ)') . ($done['duplicate'] ? '・同じ写真あり' : ''));
    km_sv_import_respond(['ok' => true] + $done);
} catch (InvalidArgumentException $exception) {
    km_sv_import_respond(['error' => $exception->getMessage()], 400);
} catch (Throwable $exception) {
    error_log('admin/api/street-view-import.php: ' . $exception::class . ': ' . $exception->getMessage());
    km_sv_import_respond(['error' => '取り込めませんでした(サーバーのログを見てください)。'], 500);
}
