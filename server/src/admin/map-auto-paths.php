<?php

declare(strict_types=1);

define('KM_ADMIN', true);
require __DIR__ . '/_inc/guard.php';
require_once dirname(__DIR__) . '/lib/assets.php';

/**
 * 通路の網(2026-11-27、段 25-1。段 27-1 で公開の地図の経路に Release。lib/auto-paths.php・Main/auto-paths.js)。
 *
 * 見取り図の「歩ける区画」(廊下・ホール・階段まわり)を細線化して、通路の点と線を作る。部屋は扉が描かれていないので、
 * 壁越しに廊下と向き合う面を「扉」にしてつなぐ。計算は**このブラウザ**で 1 階ずつ行い、下見を見てから置く。
 * 公開の地図は網のある階でこの網を使う(段 27-1。網の無い階・通行止めのある階・見つからないときは道ノードで探す)。
 *
 * 材料と口は「地図の色分け」と同じ(admin/api/map-areas.php。GET の材料に網の状態が付く・POST の autoPaths / clearAutoPaths)。
 *
 * 2026-12-10(段 35。利用者「通路の網と地図の色分けを合体できませんか」「地図の色分けを色分けの画像を基準に」): 「置く」で網と一緒に、
 * その階の色分け(塗った床の画像)と部屋の真ん中も作って送る。塗りは選んだ色分けの画像(無ければ Main/Picture/paint/ の種類の画像)の色を
 * 画素ごとに写す(Main/area-segmentation.js の paintByTags)。色分けだけの画面(map-areas.php)はここから開く。
 */

$KM_PAGE = [
    'nav' => 'mapAutoPaths',
    'titleKey' => 'page.mapAutoPaths.title',
    'title' => '通路の網と色分け | KosenMap 管理',
    'h1Key' => 'page.mapAutoPaths.h1',
    'h1' => '通路の網と色分け',
    'crumbs' => [
        ['key' => 'side.groupMap', 'text' => '地図'],
        ['key' => 'page.mapAutoPaths.h1', 'text' => '通路の網と色分け'],
    ],
];

require __DIR__ . '/_inc/partials/head.php';
require __DIR__ . '/_inc/partials/header.php';
require __DIR__ . '/_inc/partials/sidebar.php';
require __DIR__ . '/_inc/partials/page-header.php';
?>
        <!--begin::App Content-->
        <div class="app-content">
          <div class="container-fluid" id="km-auto-paths" data-src="./api/map-areas.php" data-editor="./map-editor.php">
            <?php
            /*
             * 説明は 1 文の要約と「詳しく」の畳みに(2026-12-12、段 38-1。利用者の文書 K-7「説明が長い・作業番号が出ている」)。
             * 前は情報・色分け・色分けの画像の 3 つの箱が並び、本文に「段 26-3」などが出ていた
             */
            ?>
            <div class="alert alert-info d-flex align-items-start" role="note">
              <i class="bi bi-info-circle-fill me-2 mt-1" aria-hidden="true"></i>
              <div>
                見取り図から通路の網を作ります。<strong>「作って見る」で下見 → よければ「置く」。</strong>置くと、網と一緒にその階の色分けと部屋の真ん中も作り直し、公開の地図の経路にすぐ使われます。
                <strong>扉のある階を色分けの画像なしで作り直して置くと、その階の扉は消えます。</strong>
                <details class="mt-2">
                  <summary>詳しく(作り方・下見の色・色分けの画像)</summary>
                  <div class="mt-2">
                    <strong>作り方:</strong> 見取り図の廊下・ホール・階段まわりを細くなぞって、通路の点と線(網)を作ります。部屋は枠のうち廊下と向き合う面を「扉」にしてつなぎます。
                    計算はこのブラウザで 1 階ずつ行います(1 階 数秒)。網の無い階は道ノードで探します。<br>
                    <strong>作り直すとき:</strong> 床の画像を差し替えたあと(古い網は出なくなります)、地点・壁の線・区画の印を変えたあと(「作り直してください」と出ます)。<br>
                    <strong>下見の色:</strong> <span class="badge text-bg-warning">歩ける区画</span> <span class="badge text-bg-secondary">歩けない区画</span> <span class="badge text-bg-danger">漏れ</span>
                    網は青・近道は水色の破線・扉は緑の点・前室を通るつなぎは紫・手で決めた扉は茶の四角・つながらない地点は赤の ×・離れた網の塊は橙の枠・今の道の線は灰。<br>
                    <strong>網の形:</strong> 縦横にそろえ、曲がる所はできるだけ直角にします。前室の奥の部屋(廊下と向き合う面が無い部屋)は、前室の中を通って廊下へつなぎます。
                    向きのある扉(色分けの画像の入口の印)は、扉から向きの方へまっすぐ進み、廊下の真ん中の線へ直角に入ります。
                    向きの先が別の部屋の扉は「部屋どうしの扉」です。廊下へ出る扉の無い部屋だけが使い、隣の部屋の中を通って、その部屋の廊下側の扉から網へ出ます。<br>
                    <strong>色分け:</strong> 塗りは色分けの画像の色を<strong>画素ごとにそのまま</strong>写します(部屋・廊下・階段・建物・空白。外の歩かせない所は緑)。地点や区画の印では色を決めません。
                    画像を選んだ階はその画像で、選んでいない階はサーバーの区画の種類の画像(<code>scripts/map-source-build.ps1</code> で正本から作ったもの)で塗ります。
                    色分けだけを作り直す・外すときは <a href="./map-areas.php">色分けだけの画面</a> へ。<br>
                    <strong>色分けの画像で作る:</strong> 「色分けの画像を選ぶ」で、手元の色分けの PNG(GIMP で塗ったもの。何枚でも)を選びます。
                    <strong>画像はこのブラウザで読むだけで、サーバーには送りません。</strong>どの階の画像かは、黒線を床の画像と比べて決めます(98% 以上重なる階)。
                    画像のある階は、区画の種類を色で決め、入口の印(オレンジ)を扉にします。扉の正本は画像の印です。扉を直すときは GIMP で印を直し、選び直して作り直してください。
                    前に置いた扉の近く(6 画素以内)の扉は、id・名前・接続 ID を引き継ぎます。外へ出る扉は、近くの出入口の地点から id・名前・接続 ID を移します(QR・読み・別名・英語の名前が切れません)。
                    別棟で外へ出る印の無い階は、出入口の地点のそばの外壁に扉を自動で置きます。画像を選ばない階は、今の作り方のままです。
                  </div>
                </details>
              </div>
            </div>
            <div class="d-flex flex-wrap align-items-center gap-2 mb-3">
              <button type="button" class="btn btn-primary" id="km-auto-paths-all" disabled>
                <i class="bi bi-bezier2 me-1" aria-hidden="true"></i>すべての階の網を作る
              </button>
              <button type="button" class="btn btn-outline-primary" id="km-auto-paths-put-all" disabled>
                <i class="bi bi-upload me-1" aria-hidden="true"></i>作った網をすべて置く
              </button>
              <label class="btn btn-outline-success mb-0" for="km-auto-paths-paint">
                <i class="bi bi-palette me-1" aria-hidden="true"></i>色分けの画像を選ぶ
              </label>
              <input type="file" class="d-none" id="km-auto-paths-paint" aria-label="色分けの画像" accept="image/png" multiple>
              <button type="button" class="btn btn-outline-secondary" id="km-auto-paths-paint-clear" disabled>画像を外す</button>
              <span class="text-body-secondary fs-7" id="km-auto-paths-status" role="status">読み込み中…</span>
            </div>
            <div class="card mb-4">
              <div class="card-body p-0 table-responsive">
                <table class="table table-sm table-hover align-middle mb-0 km-table-cards" data-km-more="40" data-km-more-mobile="6">
                  <thead>
                    <tr>
                      <th>階</th>
                      <th title="ON の階は、部屋を手で決めた扉(色分けの画像の入口の印・前に管理アプリで引いた扉)だけでつなぐ。扉の無い部屋はつながらない">扉は手で付けたものだけ</th>
                      <th title="選んだ色分けの画像と、黒線が床の画像と重なる割合。画像のある階は、扉を画像の印から作る">色分けの画像</th>
                      <th>置いてある網</th>
                      <th title="置くと一緒に作り直す(公開の地図とアプリの下絵の塗り)">色分け</th>
                      <th>作った網(点・線・近道・扉)</th>
                      <th>つながる地点(部屋・階段と出入口・道)</th>
                      <th>網の塊</th>
                      <th>時間</th>
                      <th></th>
                    </tr>
                  </thead>
                  <tbody id="km-auto-paths-rows"></tbody>
                </table>
              </div>
            </div>
            <div class="card mb-4" id="km-auto-paths-preview-card" hidden>
              <div class="card-header d-flex flex-wrap align-items-center gap-3">
                <strong id="km-auto-paths-preview-title"></strong>
                <div class="form-check form-switch mb-0">
                  <input class="form-check-input" type="checkbox" id="km-auto-paths-roads" checked>
                  <label class="form-check-label fs-7" for="km-auto-paths-roads">今の道の線を重ねる</label>
                </div>
                <div class="form-check form-switch mb-0">
                  <input class="form-check-input" type="checkbox" id="km-auto-paths-areas" checked>
                  <label class="form-check-label fs-7" for="km-auto-paths-areas">区画の色を重ねる</label>
                </div>
              </div>
              <div class="card-body">
                <canvas id="km-auto-paths-canvas" class="border rounded w-100"></canvas>
                <h3 class="fs-6 mt-3">扉(色分けの画像の印)</h3>
                <ul class="fs-7 mb-0" id="km-auto-paths-doors-made"></ul>
                <h3 class="fs-6 mt-3">つながらない地点</h3>
                <ul class="fs-7 mb-0" id="km-auto-paths-unlinked"></ul>
                <h3 class="fs-6 mt-3">前室・隣の部屋を通る部屋</h3>
                <ul class="fs-7 mb-0" id="km-auto-paths-through"></ul>
                <h3 class="fs-6 mt-3">手で決めた扉</h3>
                <ul class="fs-7 mb-0" id="km-auto-paths-manual"></ul>
                <h3 class="fs-6 mt-3">扉を手で決めていない部屋(自動の扉)</h3>
                <ul class="fs-7 mb-0" id="km-auto-paths-auto-doors"></ul>
                <h3 class="fs-6 mt-3">通り抜けを決めた部屋</h3>
                <ul class="fs-7 mb-0" id="km-auto-paths-pass"></ul>
              </div>
            </div>
            <div class="card mb-4" id="km-auto-paths-door-card">
              <div class="card-header d-flex flex-wrap align-items-center gap-2">
                <strong>扉の一覧(置いてある扉)</strong>
                <label class="fs-7 mb-0" for="km-auto-paths-door-floor">階</label>
                <select class="form-select form-select-sm w-auto" id="km-auto-paths-door-floor"></select>
                <button type="button" class="btn btn-sm btn-primary" id="km-auto-paths-door-save" disabled>変えた扉を保存</button>
                <button type="button" class="btn btn-sm btn-outline-primary" id="km-auto-paths-pair">乗り継ぎの組の案を出す</button>
                <span class="fs-7 text-body-secondary" id="km-auto-paths-door-status" role="status"></span>
              </div>
              <div class="card-body">
                <p class="fs-7 text-body-secondary mb-2">
                  扉は網と一緒に置かれます(作っただけの扉は出ません)。名前のある扉と外へ出る扉は、公開の地図で出入口として出ます。
                  接続 ID が同じ外へ出る扉どうしが、経路の乗り継ぎ(1F と外、別棟と外)になります。名前・英語の名前・接続 ID は、作り直しても近い扉に引き継がれます。
                </p>
                <div class="table-responsive">
                  <table class="table table-sm align-middle mb-0 km-table-cards" data-km-more="40" data-km-more-mobile="8">
                    <thead>
                      <tr><th>種類</th><th>位置</th><th>名前</th><th>英語の名前</th><th>接続 ID</th><th>元</th></tr>
                    </thead>
                    <tbody id="km-auto-paths-door-rows"></tbody>
                  </table>
                </div>
                <div id="km-auto-paths-pair-box" hidden>
                  <h3 class="fs-6 mt-3">乗り継ぎの組の案</h3>
                  <p class="fs-7 text-body-secondary mb-2" id="km-auto-paths-pair-note"></p>
                  <div class="table-responsive">
                    <table class="table table-sm align-middle mb-2 km-table-cards">
                      <thead>
                        <tr><th>採る</th><th>階の扉</th><th>外の扉</th><th>決め方</th><th>ずれ</th></tr>
                      </thead>
                      <tbody id="km-auto-paths-pair-rows"></tbody>
                    </table>
                  </div>
                  <button type="button" class="btn btn-sm btn-primary" id="km-auto-paths-pair-save" disabled>選んだ案に接続 ID を付ける</button>
                </div>
              </div>
            </div>
          </div>
        </div>
        <!--end::App Content-->
        <?php // 公開側の部品は / から(相対だと /admin/Main/… を探して 404)。auto-paths.js は area-segmentation.js を使う ?>
        <script src="<?= km_e('/' . km_public_asset('Main/area-segmentation.js')) ?>"></script>
        <script src="<?= km_e('/' . km_public_asset('Main/auto-paths.js')) ?>"></script>
        <script src="<?= km_e(km_asset('./assets/js/map-auto-paths.js')) ?>"></script>
<?php require __DIR__ . '/_inc/partials/footer.php'; ?>
