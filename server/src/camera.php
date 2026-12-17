<?php

declare(strict_types=1);

/**
 * カメラの景色で今いる場所(段 20-C。2026-11-24。Beta「カメラの景色で今いる場所」。誰でも開ける公開ページ)。
 *
 * - まわりの景色を 1 枚撮り、ストリートビューの写真(8 方向に切った特徴)と比べて、近い地点を 3 つまで出す。
 *   選ぶと `/?here=<地点の id>`(校内の「現在地の QR」と同じ口)で、そこを今いる場所にした地図を開く
 * - **映像はこの端末の中だけで比べる**(送らない・残さない)。比べる計算は Main/camera-match.js、
 *   特徴を作るのは MediaPipe の Image Embedder(vendor-web/mediapipe-1.2.2。中身と確かめは NOTICE.md)
 * - **CSP はこのページだけ 'camera'**('wasm-unsafe-eval' を足す。'unsafe-eval' は足さない。送り先は 'self' だけ)。
 *   地図本体(/)は 'public' のまま。カメラは nginx の Permissions-Policy で / と /index.php とこのページだけ
 * - 地図の入口は Beta(地図の表示調整・アプリの設定)を ON にした人だけに出す。このページ自体は誰でも開ける(試験中と書く)
 * - `?app=1` はアプリ(WebView)から開いたとき。「地図へ戻る」を出さない。選んだときの `/?here=` はアプリが受け取る
 * - 一覧は api/map-data.php?embeddings=1(この人に出している地点の写真の分だけ)
 */

require_once __DIR__ . '/lib/assets.php';
require_once __DIR__ . '/lib/release.php';   // km_release_tags(): 配備のあとに更新を促す
require_once __DIR__ . '/lib/csp.php';

// 出力より前に送る
km_csp_send('camera');

$inApp = ($_GET['app'] ?? '') === '1';

function km_camera_e(?string $value): string
{
    return htmlspecialchars((string) $value, ENT_QUOTES | ENT_SUBSTITUTE, 'UTF-8');
}
?>
<!DOCTYPE html>
<html lang="ja">

<head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <meta name="robots" content="noindex">
    <meta name="km-camera-app" content="<?= $inApp ? '1' : '0' ?>">
    <title>カメラで今いる場所 | 高専マップ案内</title>
    <link rel="icon" href="/favicon.svg" type="image/svg+xml">
    <link rel="stylesheet" href="<?= km_camera_e(km_public_asset('/Main/styles.css')) ?>">
    <link rel="stylesheet" href="<?= km_camera_e(km_public_asset('/Main/document.css')) ?>">
    <link rel="stylesheet" href="<?= km_camera_e(km_public_asset('/Main/camera.css')) ?>">
    <?= km_release_tags() ?>
</head>

<body class="km-camera-page<?= $inApp ? ' km-camera-in-app' : '' ?>">
    <header class="km-doc-header">
        <h1>カメラで今いる場所</h1>
        <?php if (!$inApp): ?>
            <nav class="km-doc-nav">
                <a href="/" class="km-doc-link">地図へ戻る</a>
            </nav>
        <?php endif; ?>
    </header>

    <main class="km-doc-main km-camera">
        <p class="km-camera-badge">Beta(試験中の機能)</p>
        <p class="km-camera-lead">まわりの景色をカメラに映して「この景色で探す」を押すと、ストリートビューの写真と比べて、近い場所を 3 つまで出します。選ぶと、そこを今いる場所にした地図を開きます。</p>
        <p class="km-camera-note">映像はこの端末の中だけで比べます。どこにも送らず、残しません。</p>

        <div class="km-camera-stage" hidden>
            <video class="km-camera-video" playsinline muted></video>
        </div>
        <p class="km-camera-status" role="status" aria-live="polite">準備しています…</p>
        <div class="km-camera-actions">
            <button type="button" class="km-camera-btn km-camera-primary" id="km-camera-start" disabled><?= km_icon('photo_camera') ?> カメラを起こす</button>
            <button type="button" class="km-camera-btn km-camera-primary" id="km-camera-shot" hidden><?= km_icon('search') ?> この景色で探す</button>
            <button type="button" class="km-camera-btn" id="km-camera-stop" hidden><?= km_icon('stop') ?> カメラを止める</button>
        </div>
        <ol class="km-camera-results" id="km-camera-results"></ol>
        <noscript><p class="km-camera-status">このページは JavaScript を使います。</p></noscript>
    </main>

    <script src="<?= km_camera_e(km_public_asset('/Main/icons.js')) ?>" data-km-sprite="<?= km_camera_e(km_icon_sprite()) ?>"></script>
    <script src="<?= km_camera_e(km_public_asset('/Main/i18n.js')) ?>"></script>
    <script src="<?= km_camera_e(km_public_asset('/Main/camera-match.js')) ?>"></script>
    <script type="module" src="<?= km_camera_e(km_public_asset('/Main/camera-locate.js')) ?>"></script>
</body>

</html>
