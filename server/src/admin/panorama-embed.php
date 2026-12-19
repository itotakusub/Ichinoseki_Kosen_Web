<?php

declare(strict_types=1);

define('KM_ADMIN', true);
require __DIR__ . '/_inc/guard.php';
require_once dirname(__DIR__) . '/lib/assets.php';

/**
 * ストリートビューの写真の特徴(段 20-C。2026-11-24。Beta「カメラの景色で今いる場所」)。
 *
 * - 写真ごとに、8 方向に切った画像の特徴(埋め込み)を**このページを開いたブラウザ**が作り、admin/api/panorama-embed.php へ置く。
 *   サーバーは計算しない。作り方は公開の /camera.php と同じ(Main/camera-match.js・MediaPipe。vendor-web/mediapipe-1.2.2)
 * - 写真を足したら、ここで「まだの分を作る」を押す(アプリから上げた写真も同じ)
 * - **CSP はこのページだけ 'admin-camera'**('wasm-unsafe-eval' を足す。送り先は 'self' だけ)。
 *   bootstrap.php が送った 'admin' のヘッダを、同じ名前で上書きする
 */
km_csp_send('admin-camera');

$KM_PAGE = [
    'nav' => 'mapSettings',
    'titleKey' => 'page.panoramaEmbed.title',
    'title' => 'ストリートビューの特徴 | KosenMap 管理',
    'h1Key' => 'page.panoramaEmbed.h1',
    'h1' => 'ストリートビューの特徴',
    'crumbs' => [
        ['key' => 'side.groupMap', 'text' => '地図'],
        ['key' => 'page.mapSettings.h1', 'text' => '地図の公開設定'],
        ['key' => 'page.panoramaEmbed.h1', 'text' => 'ストリートビューの特徴'],
    ],
];

require __DIR__ . '/_inc/partials/head.php';
require __DIR__ . '/_inc/partials/header.php';
require __DIR__ . '/_inc/partials/sidebar.php';
require __DIR__ . '/_inc/partials/page-header.php';
?>
        <!--begin::App Content-->
        <div class="app-content">
          <div class="container-fluid">
            <div class="row">
              <div class="col-12 col-xl-8">
                <div class="card mb-4" id="km-pe">
                  <div class="card-header">
                    <h3 class="card-title" data-i18n="page.panoramaEmbed.card">カメラの景色で今いる場所(Beta)に使う特徴</h3>
                  </div>
                  <div class="card-body">
                    <p class="mb-2" data-i18n-html="page.panoramaEmbed.lead">
                      来場者の Beta「カメラの景色で今いる場所を探す」は、カメラの 1 コマと、ストリートビューの写真を 8 方向に切った画像の
                      <strong>特徴</strong>を比べます。特徴はこのページを開いたブラウザが作ります(写真 1 枚に数秒。初めてのときは約 19MB を読みます)。
                    </p>
                    <p class="mb-3 text-body-secondary fs-7" data-i18n="page.panoramaEmbed.hint">
                      写真を足したら「まだの分を作る」を押してください。来場者に出すのは、地図に出している地点の写真の分だけです。
                      カメラの映像はサーバーへ送りません(比べるのは来場者の端末の中)。
                    </p>
                    <div class="d-flex flex-wrap gap-2 mb-3">
                      <button type="button" class="btn btn-primary" id="km-pe-missing" data-i18n="page.panoramaEmbed.missing" disabled>まだの分を作る</button>
                      <button type="button" class="btn btn-outline-secondary" id="km-pe-all" data-i18n="page.panoramaEmbed.all" disabled>全部作り直す</button>
                    </div>
                    <p class="mb-3 fw-semibold" id="km-pe-status" role="status" aria-live="polite">読み込んでいます…</p>
                    <div class="table-responsive">
                      <table class="table table-sm align-middle mb-0">
                        <thead>
                          <tr>
                            <th scope="col" data-i18n="page.panoramaEmbed.colPhoto">写真</th>
                            <th scope="col" data-i18n="page.panoramaEmbed.colNode">地点</th>
                            <th scope="col" data-i18n="page.panoramaEmbed.colState">特徴</th>
                          </tr>
                        </thead>
                        <tbody id="km-pe-rows"></tbody>
                      </table>
                    </div>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>
        <!--end::App Content-->
        <script src="<?= km_e('/' . km_public_asset('Main/camera-match.js')) ?>"></script>
        <script type="module" src="<?= km_e(km_asset('./assets/js/panorama-embed.js')) ?>"></script>
<?php require __DIR__ . '/_inc/partials/footer.php'; ?>
