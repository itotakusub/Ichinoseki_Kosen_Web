<?php

declare(strict_types=1);

/**
 * ストリートビューを 1 地点だけ見せるページ(2026-12-24、段 70。lib/street-one.php)。サインインもアクセスコードも要らない。
 *
 *   GET /street.php?t=<トークン>           見る画面(開くとそのまま 360° が出る。Main/street-one.js)
 *   GET /street.php?t=<トークン>&photo=1   その 1 枚の写真
 *
 * **どの写真かは URL で受け取らない**(管理画面で選んだ 1 枚だけ)。地図・ほかの写真への入口も置かない。
 * URL にトークンが載るので、nginx はクエリをログに残さず(km_no_query)、参照元も渡さない(share.php と同じ)。
 */

require_once __DIR__ . '/lib/db.php';
require_once __DIR__ . '/lib/street-one.php';
require_once __DIR__ . '/lib/csp.php';
require_once __DIR__ . '/lib/assets.php';

function km_street_e(string $value): string
{
    return htmlspecialchars($value, ENT_QUOTES | ENT_SUBSTITUTE, 'UTF-8');
}

header('Cache-Control: no-store');
header('Referrer-Policy: no-referrer');
header('X-Robots-Tag: noindex, nofollow');

if (!in_array($_SERVER['REQUEST_METHOD'] ?? '', ['GET', 'HEAD'], true)) {
    http_response_code(405);
    exit;
}

$token = is_string($_GET['t'] ?? null) ? $_GET['t'] : '';
$link = null;
$message = 'このリンクは使えません(期限切れか、取り消し済みです)。';
try {
    $link = km_street_one_open(km_db(), $token);
    if ($link === null) {
        http_response_code(404);
    }
} catch (Throwable $exception) {
    error_log('street.php failed: ' . $exception->getMessage());
    http_response_code(503);
    $message = '現在利用できません。時間をおいてもう一度お試しください。';
}

if (($_GET['photo'] ?? '') === '1') {
    $path = $link === null ? null : km_map_layer_file('still', $link['still']);
    if ($path === null) {
        exit;
    }
    header('Content-Type: image/webp');
    header('X-Content-Type-Options: nosniff');
    header("Content-Security-Policy: default-src 'none'; sandbox");
    header('Content-Length: ' . (string) filesize($path));
    readfile($path);
    exit;
}

km_csp_send('public');
$title = $link === null ? 'ストリートビュー' : $link['floor'] . ' 階のストリートビュー';
?>
<!DOCTYPE html>
<html lang="ja">

<head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0, viewport-fit=cover">
    <meta name="robots" content="noindex, nofollow">
    <title><?= km_street_e($title) ?> | 高専マップ案内</title>
    <link rel="icon" href="/favicon.svg" type="image/svg+xml">
    <link rel="stylesheet" href="<?= km_street_e(km_public_asset('Main/styles.css')) ?>">
    <link rel="stylesheet" href="<?= km_street_e(km_public_asset('Main/document.css')) ?>">
    <link rel="stylesheet" href="<?= km_street_e(km_public_asset('Main/panorama.css')) ?>">
</head>

<body>
    <header class="km-doc-header">
        <h1><?= km_street_e($title) ?></h1>
    </header>

    <main class="km-doc-main">
        <?php if ($link === null): ?>
            <p><?= km_street_e($message) ?></p>
        <?php else: ?>
            <p>360° の写真です。指やマウスで動かすと、まわりを見回せます。</p>
            <button type="button" class="km-doc-button" data-km-street-one data-token="<?= km_street_e($link['token']) ?>" data-title="<?= km_street_e($title) ?>">写真を見る</button>
            <noscript><p>見るには、ブラウザの JavaScript を有効にしてください。</p></noscript>
            <script defer src="<?= km_street_e(km_public_asset('Main/panorama-viewer.js')) ?>"></script>
            <script defer src="<?= km_street_e(km_public_asset('Main/street-one.js')) ?>"></script>
        <?php endif; ?>
    </main>
</body>

</html>
