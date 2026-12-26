<?php

declare(strict_types=1);

/**
 * 学校の中をブラウザで歩く 3D の、限定リンクの入口(2026-12-26、段 76。lib/walk-link.php)。サインインもアクセスコードも要らない。
 *
 * **walk.<本体> の nginx だけがここへ渡す**(本体の名前で直に開いても 404)。トークンは nginx が URL から取り出して見出しで渡す:
 *
 *   X-KM-Walk: check   ファイルを返してよいか(nginx の auth_request)。204 = よい・403 = だめ・503 = 調べられない(通さない)
 *   X-KM-Walk: open    https://walk.<本体>/<トークン>/ を開いた。いま載っている版の index.html へ移す
 *
 * 版ごとに別の道にするのは、開いている人が前の版のファイルを読み続けられるように(新しい版に差し替えても壊れない)。
 */

require_once __DIR__ . '/lib/db.php';
require_once __DIR__ . '/lib/site.php';
require_once __DIR__ . '/lib/walk-link.php';

header('Cache-Control: no-store');
header('Referrer-Policy: no-referrer');
header('X-Robots-Tag: noindex, nofollow');

$mode = (string) ($_SERVER['HTTP_X_KM_WALK'] ?? '');
$token = (string) ($_SERVER['HTTP_X_KM_WALK_TOKEN'] ?? '');
$host = strtolower((string) ($_SERVER['HTTP_HOST'] ?? ''));
if (!in_array($_SERVER['REQUEST_METHOD'] ?? '', ['GET', 'HEAD'], true) || !in_array($mode, ['check', 'open'], true) || 'https://' . $host !== km_site_walk_origin()) {
    http_response_code(404);
    exit;
}

$allowed = false;
$message = 'このリンクは使えません(期限切れか、取り消し済みです)。';
$status = 404;
try {
    $allowed = km_walk_allows(km_db(), $token);
} catch (Throwable $exception) {
    error_log('walk.php failed: ' . $exception->getMessage());
    $message = '現在利用できません。時間をおいてもう一度お試しください。';
    $status = 503;
}

if ($mode === 'check') {
    // auth_request は 2xx・401・403 だけを答えとして読み、ほかは 500 にする(= 通さない)。
    // **調べられなかったときは 503。** 403 だと nginx が「使えないリンク」として 10 秒覚え、直前の「使える」も使えなくなる(2026-12-27)
    http_response_code($allowed ? 204 : ($status === 503 ? 503 : 403));
    exit;
}

if ($allowed) {
    $release = km_walk_release();
    if ($release !== null) {
        header('Location: /' . $token . '/' . $release['release'] . '/index.html', true, 302);
        exit;
    }
    $message = 'まだ準備ができていません。時間をおいてもう一度お試しください。';
    $status = 503;
}

http_response_code($status);
header("Content-Security-Policy: default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'");
header('X-Content-Type-Options: nosniff');
header('Content-Type: text/html; charset=UTF-8');
?>
<!DOCTYPE html>
<html lang="ja">

<head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <meta name="robots" content="noindex, nofollow">
    <title>学校の中を歩く | 高専マップ案内</title>
    <style>
        body { font-family: system-ui, sans-serif; line-height: 1.8; max-width: 34rem; margin: 20vh auto 0; padding: 0 1.5rem; color: #1f2937; background: #f8fafc; }
        h1 { font-size: 1.25rem; }
    </style>
</head>

<body>
    <h1>学校の中を歩く</h1>
    <p><?= htmlspecialchars($message, ENT_QUOTES | ENT_SUBSTITUTE, 'UTF-8') ?></p>
</body>

</html>