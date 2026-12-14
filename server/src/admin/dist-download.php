<?php

declare(strict_types=1);

/**
 * 管理画面からだけ配る APK のダウンロード(2026-12-14、段 40。今は中継 VPN だけ)。
 *
 * 利用者の指示「管理画面でダウンロードできるように・普通にダウンロードできないように」。
 * `adminPageOnly` の種類は公開の口(api/download.php・api/app-update.php)が何も出さないので、取れるのはここだけ。
 *
 *   - guard.php を通る(Logto のログイン・管理の scope。読むだけなので書き込みの scope は要らない)
 *   - 受けるのは `adminPageOnly` の種類だけ(ほかの種類は公開の口があるので、ここでは出さない)
 *   - 送り出しは km_dist_send()(保存名の形の確かめ・決め打ちの名前・添付で返す)
 *   - 誰が取ったかを監査ログに残す
 *
 * 管理用のホストは /admin/ の下を返す決まり(nginx の km_leave_admin_host)なので、nginx は変えない。
 */

define('KM_ADMIN', true);
require __DIR__ . '/_inc/guard.php';
require_once dirname(__DIR__) . '/lib/db.php';
require_once dirname(__DIR__) . '/lib/distributables.php';
require_once dirname(__DIR__) . '/lib/admin-log.php';

$slugParam = $_GET['slug'] ?? '';
$slug = is_string($slugParam) ? $slugParam : '';
if (!isset(KM_DISTRIBUTABLES[$slug]) || !km_dist_admin_page_only($slug)) {
    http_response_code(404);
    exit('not found');
}

try {
    $row = km_dist_find(km_db(), $slug);
} catch (Throwable $exception) {
    error_log('admin/dist-download.php lookup failed: ' . $exception->getMessage());
    http_response_code(503);
    exit('unavailable');
}
if ($row === null) {
    http_response_code(404);
    exit('not found');
}

km_admin_log_record('content', 'dist.download', $slug);
// 大きなファイルを流す間、セッションの錠を持ったままにしない(ほかのタブの管理画面が待たされる)
if (session_status() === PHP_SESSION_ACTIVE) {
    session_write_close();
}
while (ob_get_level() > 0) {
    ob_end_clean();
}
km_dist_send($slug, $row, 'admin/dist-download.php');
