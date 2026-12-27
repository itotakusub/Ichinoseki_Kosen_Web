<?php

declare(strict_types=1);

define('KM_ADMIN', true);
require __DIR__ . '/_inc/guard.php';
require_once dirname(__DIR__) . '/lib/assets.php';

/**
 * 地図の色分け(2026-10-30、高専祭の振り返りのフェーズ 1 の 3。lib/area-paint.php)。
 *
 * 床の線画を、閉じた枠ごとの区画に分け、中の地点の種類で塗る(部屋・廊下・階段・建物・道)。決まりはアプリの AreaSegmentation.kt と同じで、
 * 計算は**このブラウザ**で行う(Main/area-segmentation.js)。塗った画像をサーバーに置き、公開の地図はそれを出すだけ。
 *
 * 作り直すとき: 地点・壁の線・手で決めた区画の色(管理アプリ)を変えたあと、床の画像を差し替えたあと(差し替えると古い塗りは出なくなる)。
 */

$KM_PAGE = [
    // 段 35(12-10): サイドバーでは「通路の網と色分け」の中(合体した画面から開く)
    'nav' => 'mapAutoPaths',
    'titleKey' => 'page.mapAreas.title',
    'title' => '地図の色分け | KosenMap 管理',
    'h1Key' => 'page.mapAreas.h1',
    'h1' => '地図の色分け',
    'crumbs' => [
        ['key' => 'side.groupMap', 'text' => '地図'],
        ['key' => 'page.mapAreas.h1', 'text' => '地図の色分け'],
    ],
];

require __DIR__ . '/_inc/partials/head.php';
require __DIR__ . '/_inc/partials/header.php';
require __DIR__ . '/_inc/partials/sidebar.php';
require __DIR__ . '/_inc/partials/page-header.php';
?>
        <!--begin::App Content-->
        <div class="app-content">
          <div class="container-fluid" id="km-map-areas" data-src="./api/map-areas.php">
            <div class="alert alert-info d-flex align-items-start" role="alert">
              <i class="bi bi-info-circle-fill me-2 mt-1" aria-hidden="true"></i>
              <div>
                床の線で閉じた区画を、色分けの画像(地図の正本。<code>scripts/map-source-build.ps1</code> で作った区画の種類の画像)の色で塗ります
                (部屋・廊下・階段・建物。色はアプリと同じで、色覚の違いでも見分けられる色)。種類の画像の無い階(この画面で差し替えた床)は、中の地点の種類で推し量ります。
                計算はこのブラウザで行い、塗った画像を公開の地図に出します。<br>
                <strong>作り直すとき:</strong> 地点や壁の線、管理アプリで決めた区画の色を変えたあと。床の画像を差し替えると、その階の古い塗りは出なくなります。<br>
                塗りが廊下などへ漏れているときは、管理アプリで壁の線を足してから作り直してください(「漏れ」の数が 0 になれば直っています)。<br>
                <strong>管理アプリの絵をそのまま使う</strong>(2026-11-07): アプリの「設定 → 地図の色分けを Website へ送る」で、アプリが塗った各階の絵が届きます(「アプリの絵」と出ます)。
                床の画像をこの Website で差し替えた階は、アプリの下絵と違うので届きません(この画面で作ってください)。<br>
                <strong>部屋の真ん中</strong>(2026-11-26。11-27 から Beta ではなく誰にでも): 公開の地図が場所の印と名前を出す位置です(地図エディタは本当の位置のまま)。「部屋の真ん中だけ作る」は塗りを触らずに真ん中だけを計算します(アプリの絵の階もそのまま)。地点を動かしたり足したりしたら作り直してください。
              </div>
            </div>
            <div class="d-flex flex-wrap align-items-center gap-2 mb-3">
              <button type="button" class="btn btn-primary" id="km-map-areas-all" disabled>
                <i class="bi bi-palette me-1" aria-hidden="true"></i>すべての階を作り直す
              </button>
              <button type="button" class="btn btn-outline-primary" id="km-map-areas-centers" disabled>
                <i class="bi bi-bullseye me-1" aria-hidden="true"></i>部屋の真ん中だけ作る
              </button>
              <span class="text-body-secondary fs-7" id="km-map-areas-status" role="status">読み込み中…</span>
            </div>
            <div class="card mb-4">
              <div class="card-body p-0 table-responsive">
                <table class="table table-sm table-hover align-middle mb-0 km-table-cards">
                  <thead>
                    <tr>
                      <th>階</th>
                      <th>いまの塗り</th>
                      <th>部屋の真ん中</th>
                      <th>区画(部屋・廊下・階段・建物・道)</th>
                      <th>確かめ(漏れ・名前なし・あいまい)</th>
                      <th>見本</th>
                      <th></th>
                    </tr>
                  </thead>
                  <tbody id="km-map-areas-rows"></tbody>
                </table>
              </div>
            </div>
          </div>
        </div>
        <!--end::App Content-->
        <?php // 公開側の部品は / から(相対だと /admin/Main/… を探して 404。11-07 に本番で踏んだ。管理のオリジンも /Main/ を返す) ?>
        <script src="<?= km_e('/' . km_public_asset('Main/area-segmentation.js')) ?>"></script>
        <script src="<?= km_e(km_asset('./assets/js/map-areas.js')) ?>"></script>
<?php require __DIR__ . '/_inc/partials/footer.php'; ?>
