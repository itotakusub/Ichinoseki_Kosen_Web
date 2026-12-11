<?php

declare(strict_types=1);

/**
 * おかしい経路の報告を受ける口(2026-12-10、段 36-1)。中身は lib/route-reports.php、読むのは admin/route-reports.php。
 *
 *   POST {"action": "state"}                 書ける管理者か({canReport})。Web の経路のデバッグが出すかどうかを決める
 *   POST {"action": "report", platform, floor, fromId, toId, vias, path, length, flags, note, mapSig}
 *
 * **管理者だけ。** 確かめ方は 2 通り:
 *   - アプリ(管理ビルド): Authorization: Bearer の Logto のトークンに管理者の権限(api/route-weights.php と同じ)
 *   - Web(公開の地図): 本体のサインインのセッションで書ける管理者(lib/admin-session.php)+ CSRF(X-KM-CSRF。index.php の meta km-csrf)
 */

require_once __DIR__ . '/../api_bootstrap.php';
require_once __DIR__ . '/../lib/db.php';
require_once __DIR__ . '/../lib/route-reports.php';

require_method('POST');

// 本文: 点 2000 個 × 80 字 + α。nginx の client_max_body_size(default.conf.template の /api/route-report.php)と同じ
$input = km_api_json_body(256 * 1024);
$action = is_string($input['action'] ?? null) ? $input['action'] : '';

$reporter = null;
if (km_request_authorization() !== '') {
    require_once __DIR__ . '/../logto_config.php';
    require_once __DIR__ . '/../logto_guard.php';
    $principal = logto_require_principal();
    logto_assert_permissions($principal, LOGTO_ADMIN_PERMISSIONS);
    $reporter = ['sub' => (string) ($principal['subject'] ?? ''), 'name' => (string) ($principal['username'] ?? '')];
} else {
    require_once __DIR__ . '/../lib/csrf.php';
    require_once __DIR__ . '/../lib/admin-session.php';
    try {
        require dirname(__DIR__) . '/logto-client.php';
    } catch (Throwable $exception) {
        error_log('api/route-report.php session: ' . $exception->getMessage());
        respond(['success' => false, 'message' => 'いま確かめられません。しばらくしてからお試しください。'], 503);
    }
    if (!km_csrf_verify()) {
        respond(['success' => false, 'message' => 'ページを読み込み直してからやり直してください。'], 403);
    }
    $reporter = km_session_admin_writer($client);
    if (session_status() === PHP_SESSION_ACTIVE) {
        session_write_close();
    }
    if ($reporter === null) {
        if ($action === 'state') {
            respond(['success' => true, 'canReport' => false]);
        }
        respond(['success' => false, 'message' => '経路の報告を送れるのは管理者だけです。'], 403);
    }
}
if ($reporter['sub'] === '') {
    respond(['success' => false, 'message' => '送った人が分かりません。'], 403);
}

if ($action === 'state') {
    respond(['success' => true, 'canReport' => true]);
}
if ($action !== 'report') {
    respond(['success' => false, 'message' => 'action が違います。'], 400);
}

try {
    $report = km_route_report_normalize($input);
} catch (InvalidArgumentException $exception) {
    respond(['success' => false, 'message' => $exception->getMessage()], 400);
}

try {
    $pdo = km_db();
    if (km_route_reports_recent_count($pdo, $reporter['sub']) >= KM_ROUTE_REPORT_PER_MINUTE) {
        respond(['success' => false, 'message' => '続けて送りすぎです。1 分ほど待ってください。'], 429);
    }
    $id = km_route_reports_save($pdo, $reporter['sub'], $report);
} catch (Throwable $exception) {
    error_log('api/route-report.php save failed: ' . $exception->getMessage());
    respond(['success' => false, 'message' => '保存できませんでした。'], 500);
}

// タイムラインの実行者(guard.php の $KM_USER と同じ形)。中身は番号と出発・目的の id だけ(一言は表で読む)
try {
    require_once __DIR__ . '/../lib/admin-log.php';
    $GLOBALS['KM_USER'] = $reporter;
    km_admin_log_record('content', 'route.report', '#' . $id . ' ' . $report['platform'] . ' ' . $report['fromId'] . ' → ' . $report['toId']);
} catch (Throwable $exception) {
    error_log('api/route-report.php log failed: ' . $exception->getMessage());
}

respond(['success' => true, 'id' => $id, 'message' => '経路の報告を受け付けました。']);
