<?php

declare(strict_types=1);

/**
 * Web 中継の入口(段 17。2026-11-19。docs/22-web-relay.ipynb・lib/relay.php)。
 *
 * 一般ログインのセッションで「許可された人・止められていない・IP が登録済み(またはどこからでも)」を確かめ、
 * 60 秒の 1 回限りの札を作って、**POST のフォームで** acsess.<ドメイン>/auth へ送る(札を URL に載せない)。
 * 送るのは外の台本(Main/relay-start.js)で、台本が動かなければボタンを押してもらう。
 *
 * 中継(web-relay)の Cookie が切れたときは、中継がここへ ?return=/fetch?url=… で戻す。
 */

require __DIR__ . '/logto-client.php'; // $client。セッションもここで始まる
require_once __DIR__ . '/lib/relay.php';
require_once __DIR__ . '/lib/csp.php';

function km_relay_page(string $title, string $bodyHtml, int $status = 200): never
{
    http_response_code($status);
    header('Cache-Control: no-store');
    header('Referrer-Policy: no-referrer');
    km_csp_send('relay-start');
    $titleHtml = htmlspecialchars($title, ENT_QUOTES | ENT_SUBSTITUTE, 'UTF-8');
    echo <<<HTML
        <!doctype html>
        <html lang="ja">
        <head>
        <meta charset="utf-8">
        <meta name="viewport" content="width=device-width, initial-scale=1">
        <meta name="robots" content="noindex">
        <title>{$titleHtml} | KosenMap</title>
        <link rel="stylesheet" href="/Main/relay-start.css">
        </head>
        <body>
        <main class="km-relay">
        <h1>{$titleHtml}</h1>
        {$bodyHtml}
        <p class="km-relay-back"><a href="/">地図へ戻る</a></p>
        </main>
        <script src="/Main/relay-start.js" defer></script>
        </body>
        </html>
        HTML;
    exit;
}

$e = static fn (string $s): string => htmlspecialchars($s, ENT_QUOTES | ENT_SUBSTITUTE, 'UTF-8');

if (!km_relay_enabled()) {
    km_relay_page('Web 中継', '<p>Web 中継は今は使えません。</p>', 503);
}

// 戻り先(中継の中のパスだけ)。サインインを挟むので、セッションに置いておく(sign-in.php の return はクエリを受けない)
if (isset($_GET['return']) && is_string($_GET['return'])) {
    $_SESSION['km_relay_return'] = km_relay_safe_return($_GET['return']);
}
$return = km_relay_safe_return((string) ($_SESSION['km_relay_return'] ?? '/'));

$claims = null;
try {
    $claims = $client->isAuthenticated() ? $client->kmFreshIdTokenClaims() : null;
} catch (Throwable $exception) {
    error_log('relay.php: sign-in state unreadable: ' . $exception->getMessage());
}
if ($claims === null) {
    header('Location: /sign-in.php?mode=signIn&return=' . rawurlencode('/relay.php'), true, 302);
    exit;
}
$sub = (string) ($claims->sub ?? '');

// 止められた人には出さない(確かめられなければ出さない)
try {
    require_once __DIR__ . '/lib/logto-management.php';
    if (km_logto_user_is_suspended($sub)) {
        km_relay_page('Web 中継', '<p>このアカウントは止められています。</p>', 403);
    }
} catch (Throwable $exception) {
    error_log('relay.php: suspension check failed: ' . $exception->getMessage());
    km_relay_page('Web 中継', '<p>アカウントの状態を確かめられませんでした。少し待ってから開き直してください。</p>', 503);
}

$clientIp = km_relay_client_ip();
try {
    require_once __DIR__ . '/lib/db.php';
    $decision = km_relay_access(km_db(), $sub, $clientIp);
} catch (Throwable $exception) {
    // 表がまだ無い(管理画面で誰も許可していない)ときもここ。閉じる側に倒す
    error_log('relay.php: access table unreadable: ' . $exception->getMessage());
    $decision = ['ok' => false, 'ip' => '', 'reason' => 'not_allowed'];
}

if (!$decision['ok']) {
    $message = match ($decision['reason']) {
        'ip_not_registered' => '<p>この接続元からは Web 中継を使えません。</p><p>管理者に、次の IP の登録を頼んでください: <code>' . $e($clientIp) . '</code></p>',
        'ip_unknown' => '<p>接続元を確かめられませんでした。</p>',
        default => '<p>このアカウントには Web 中継の許可がありません。管理者に頼んでください。</p>',
    };
    km_relay_page('Web 中継', $message, 403);
}

$config = km_relay_config();
$ticket = km_relay_ticket($config['ticketKey'], $sub, $decision['ip'], time());
unset($_SESSION['km_relay_return']);

$action = $e($config['publicUrl'] . '/auth');
km_relay_page(
    'Web 中継',
    <<<HTML
        <p>中継へ移ります。自動で移らないときは、下のボタンを押してください。</p>
        <form method="post" action="{$action}" id="km-relay-go" class="km-relay-form">
        <input type="hidden" name="t" value="{$e($ticket)}">
        <input type="hidden" name="r" value="{$e($return)}">
        <button type="submit">中継を開く</button>
        </form>
        HTML
);
