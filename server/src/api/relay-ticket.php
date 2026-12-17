<?php

declare(strict_types=1);

/**
 * アプリから Web 中継へ入る札(段 39。2026-12-14。docs/22-web-relay.ipynb「アプリから入る」・lib/relay.php)。
 *
 *   アプリ ──(この口・Logto のアクセストークン)──▶ 札(60 秒・1 回・IP)──▶ アプリの中の WebView が acsess…/auth へ POST
 *
 * Web の入口 src/relay.php は Web のサインインのセッションで人を確かめる。アプリにはそれが無いので、
 * **同じ判定(lib/relay.php の部品)を Bearer の sub で**行う。中継(web-relay)は札を見るだけなので変えない。
 *
 *   GET            使えるか だけ(札は作らない)。{success, available, reason, message}。アプリがメニューを出すかに使う
 *   POST {return}  札。{success, ticket, authUrl, returnPath, cookieTtl}。断るときは reason と message(と ip)
 *   POST {kind: "tunnel"}  通り道の札(段 40。アプリ「高専マップ 中継 VPN」)。{success, ticket, authUrl, tunnelUrl}。
 *                  **tunnel.<ドメイン>(灰)を通して呼ぶ**(札を取る IP と通り道につなぐ IP をそろえる)。ito4.jp で呼ぶと 400
 *
 * **札の値は記録に残さない**(error_log にも出さない)。API キーの札(sub が loginkey:)は断る。
 */

require_once __DIR__ . '/../api_bootstrap.php';
require_once __DIR__ . '/../logto_config.php';
require_once __DIR__ . '/../logto_guard.php';
require_once __DIR__ . '/../lib/relay.php';

$method = $_SERVER['REQUEST_METHOD'] ?? '';
if (!in_array($method, ['GET', 'POST'], true)) {
    header('Allow: GET, POST');
    respond(['success' => false, 'message' => 'GET か POST で呼んでください。'], 405);
}
header('Referrer-Policy: no-referrer');

// アプリだけ(Web は src/relay.php)。トークンが正しくなければ logto_require_principal が 401 で止める
if (km_request_authorization() === '') {
    respond(['success' => false, 'reason' => 'not_signed_in', 'message' => 'ログインしてから開いてください。'], 401);
}
$principal = logto_require_principal();
$sub = trim((string) ($principal['subject'] ?? ''));

$enabled = km_relay_enabled();
$clientIp = km_relay_client_ip();

// 止められているか(API キー・形の違う sub・使えないときは聞かない。判定の表が先に断る)
$suspended = false;
$access = null;
if ($enabled && $sub !== '' && preg_match('/^[A-Za-z0-9_-]{6,64}$/', $sub) === 1) {
    try {
        require_once __DIR__ . '/../lib/logto-management.php';
        $suspended = km_logto_user_is_suspended($sub);
    } catch (Throwable $exception) {
        error_log('api/relay-ticket.php: suspension check failed: ' . $exception->getMessage());
        $suspended = null;
    }
    if ($suspended === false) {
        try {
            require_once __DIR__ . '/../lib/db.php';
            $access = km_relay_access(km_db(), $sub, $clientIp);
        } catch (Throwable $exception) {
            // 表がまだ無い(管理画面で誰も許可していない)ときもここ。閉じる側に倒す(relay.php と同じ)
            error_log('api/relay-ticket.php: access table unreadable: ' . $exception->getMessage());
            $access = null;
        }
    }
}

$decision = km_relay_app_decision($enabled, $sub, $suspended, $access, $clientIp);

if ($method === 'GET') {
    // メニューを出すか。IP が未登録でも許可のある人には出す(開いたときに理由を見せる)
    $available = $decision['ok'] || in_array($decision['reason'], ['ip_not_registered', 'ip_unknown'], true);
    respond(['success' => true, 'available' => $available, 'reason' => $decision['reason'], 'message' => $decision['message'], 'tunnel' => km_relay_tunnel_domain() !== '']);
}

if (!$decision['ok']) {
    $body = ['success' => false, 'reason' => $decision['reason'], 'message' => $decision['message']];
    if ($decision['ip'] !== '') {
        $body['ip'] = $decision['ip'];
    }
    respond($body, $decision['status']);
}

if (!km_relay_app_rate_ok($sub, time())) {
    respond(['success' => false, 'reason' => 'rate', 'message' => '続けて開きすぎです。1 分ほど待ってください。'], 429);
}

$input = km_api_json_body(4096);
$config = km_relay_config();

if (($input['kind'] ?? 'relay') === 'tunnel') {
    // 通り道(段 40)。判定は中継と同じ(許可・IP・止められているか)。IP は tunnel の名前で見た送り元
    $tunnelDomain = km_relay_tunnel_domain();
    if ($tunnelDomain === '') {
        respond(['success' => false, 'reason' => 'tunnel_disabled', 'message' => '通り道は今は使えません(準備中)。'], 503);
    }
    if (!km_relay_via_tunnel_host((string) ($_SERVER['HTTP_HOST'] ?? ''), $tunnelDomain)) {
        respond(['success' => false, 'reason' => 'use_tunnel_host', 'message' => "通り道の札は {$tunnelDomain} から取ってください。"], 400);
    }
    // 通すポートと上限(段 46-2)。「ポートを広げる」の印がある人だけ。読めなければ広げない(TCP 80・443 だけ)
    $tunnelSetting = null;
    try {
        $tunnelSetting = km_relay_tunnel_for(km_db(), $sub);
    } catch (Throwable $exception) {
        error_log('api/relay-ticket.php: tunnel settings unreadable: ' . $exception->getMessage());
    }
    respond([
        'success' => true,
        'ticket' => km_relay_ticket($config['ticketKey'], $sub, $decision['ip'], time(), null, KM_RELAY_TUNNEL_TICKET_PURPOSE, $tunnelSetting),
        'authUrl' => 'https://' . $tunnelDomain . '/tunnel/auth',
        'tunnelUrl' => 'wss://' . $tunnelDomain . '/tunnel',
    ]);
}

$return = km_relay_safe_return(is_string($input['return'] ?? null) ? $input['return'] : '/');

$ticket = km_relay_ticket($config['ticketKey'], $sub, $decision['ip'], time());

respond([
    'success' => true,
    'ticket' => $ticket,
    'authUrl' => $config['publicUrl'] . '/auth',
    'returnPath' => $return,
    'cookieTtl' => km_relay_cookie_ttl(),
]);
