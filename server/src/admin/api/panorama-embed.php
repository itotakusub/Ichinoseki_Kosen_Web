<?php

declare(strict_types=1);

define('KM_ADMIN', true);
require dirname(__DIR__) . '/_inc/guard.php';
require_once dirname(__DIR__, 2) . '/lib/panorama-embed.php';
require_once dirname(__DIR__, 2) . '/lib/admin-log.php';

/**
 * ストリートビューの写真の埋め込み(段 20-C。2026-11-24。lib/panorama-embed.php・admin/panorama-embed.php)。
 *
 *   GET  … 写真ごとの状態 {photos: [{sha256, nodes, embedded}], model, dims, views}
 *   POST … 管理者のブラウザが作った 1 枚分を置く {"sha256", "model", "dims", "views", "vec"(base64 の int8)}(CSRF)
 *
 * 書くのは書き込みの権限がある管理者だけ(guard.php が GET 以外をまとめて断る)。
 */

header('Content-Type: application/json; charset=UTF-8');
header('Cache-Control: no-store');
header('X-Content-Type-Options: nosniff');

$method = strtoupper((string) ($_SERVER['REQUEST_METHOD'] ?? 'GET'));

try {
    if ($method === 'GET') {
        echo json_encode([
            'success' => true,
            'photos' => km_panorama_embed_status(km_db()),
            'model' => KM_PANORAMA_EMBED_MODEL,
            'dims' => KM_PANORAMA_EMBED_DIMS,
            'views' => KM_PANORAMA_EMBED_VIEWS,
            'canWrite' => !empty($KM_ADMIN_CAN_WRITE),
        ], JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES | JSON_THROW_ON_ERROR);
        exit;
    }
    if ($method !== 'POST') {
        http_response_code(405);
        header('Allow: GET, POST');
        echo json_encode(['error' => 'GET か POST で送ってください。']);
        exit;
    }
    // 本文を読む前に弾く
    if (!km_csrf_verify()) {
        http_response_code(403);
        echo json_encode(['error' => 'セッションの有効期限が切れています。ページを再読み込みしてください。']);
        exit;
    }
    // 8 方向 × 1024 バイトの base64 は約 11KB。余裕を見て 64KB まで
    $raw = (string) file_get_contents('php://input', false, null, 0, 64 * 1024 + 1);
    if (strlen($raw) > 64 * 1024) {
        throw new InvalidArgumentException('本文が大きすぎます。');
    }
    $input = json_decode($raw, true);
    if (!is_array($input)) {
        throw new InvalidArgumentException('JSON で送ってください。');
    }
    $sha = strtolower((string) ($input['sha256'] ?? ''));
    $bytes = km_panorama_embed_decode(
        (string) ($input['model'] ?? ''),
        is_int($input['dims'] ?? null) ? $input['dims'] : -1,
        is_int($input['views'] ?? null) ? $input['views'] : -1,
        (string) ($input['vec'] ?? '')
    );
    $actor = (string) ($GLOBALS['KM_USER']['name'] ?? '');
    km_panorama_embed_save(km_db(), $sha, $bytes, $actor);
    km_admin_log_record('content', 'map.panorama_embed', substr($sha, 0, 12));
    echo json_encode(['success' => true, 'sha256' => $sha]);
} catch (InvalidArgumentException $exception) {
    http_response_code(400);
    echo json_encode(['error' => $exception->getMessage()]);
} catch (Throwable $exception) {
    error_log('admin/api/panorama-embed.php failed: ' . $exception->getMessage());
    http_response_code(503);
    echo json_encode(['error' => '埋め込みの表を読み書きできませんでした。']);
}
