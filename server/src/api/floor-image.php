<?php

declare(strict_types=1);

/**
 * 見取り図(階の平面図)を配る。
 *
 * ## なぜ PHP を通すのか
 *
 * `Main/Picture/*` は静的ファイルで、nginx がそのまま配っていた。
 * **パスさえ分かればパスワード無しで図面が取れた**ので、ノードを隠しても
 * 隠したことにならなかった。ここを通せば `km_map_view_unlocked()` を見られる。
 *
 * 直リンクの方は nginx が 404 にする
 * (`nginx/default.conf.template` の `location ~ ^/Main/Picture/`)。
 * **片方だけ塞いでも意味が無い**ので、両方を必ず一緒に配ること。
 *
 * ## 受け取るのは階の ID だけ
 *
 * ファイル名を受け取ると、`../` で抜け出す経路を自前で塞ぐことになる。
 * **ID を DB に問い合わせ、そこに登録されているパスだけを開く。**
 * 総当たりされても、`km_map_floors` に無い ID は 404 で返るだけ。
 *
 * ## 種別は拡張子から決める。列名を信じない
 *
 * 列は `svg_path` という名前だが、**入っているのは PNG**
 * (`Old/migrate-map-floor-bounds.php` で圧縮 PNG へ切り替えたとき、
 * lib/map-data.php との食い違いを避けるため列名だけ据え置いた)。
 *
 * ここを `image/svg+xml` 決め打ちにしていたせいで、下の `nosniff` と噛み合って
 * **ブラウザが画像を捨て、全階が「読み込めませんでした」になっていた**。
 * 判定は lib/map-data.php の km_map_floor_image_content_type() に置いてある
 * (検査から呼べるようにするため。このファイルは読むと即座に応答してしまう)。
 */

require_once __DIR__ . '/../api_bootstrap.php';
require_once __DIR__ . '/../lib/db.php';
require_once __DIR__ . '/../lib/map-access.php';
require_once __DIR__ . '/../lib/map-data.php';   // km_map_floor_image_content_type()

// **Cookie 属性は lib/session.php に一本化する。** 素の session_start() で開くと、
// この口が最初に開いた利用者にだけ secure / httponly / SameSite の付かない
// Cookie を出し直すことになる。
require_once __DIR__ . '/../lib/session.php';
km_session_start();

if (($_SERVER['REQUEST_METHOD'] ?? '') !== 'GET') {
    http_response_code(405);
    exit;
}

/*
 * **管理者の抜け道はここだけ。**
 *
 * admin/map-editor.php は同じ見取り図をこの口から読む。管理者に見せない理由が無いので
 * 錠を素通りさせるが、印は利用者の解除とは別のもの([km_map_admin_session])。
 *
 * 公開ページの方は素通りしない —— 錠が掛かっていれば km_map_data() が階を1件も返さず、
 * そもそも画像を取りに来ない。管理者が URL を手で組めば取れるが、
 * **それは管理者が自分の設定を迂回できるというだけ**で、守るべき相手はそこではない。
 */
$config = km_map_access_config();
/*
 * **お試しの閲覧リンクの仮アカウントは、表から確かめ直してから錠を見る**(2026-10-06、診断 W-54)。
 * 以前はセッションの印だけを見ていたので、管理者が仮アカウント(またはリンク)を取り消しても、
 * 同じセッションのままこの口を叩けば、リンクの期限まで錠の内側の見取り図を取れた
 * (公開ページと api/map-data.php は毎回 km_map_guest_verify() で見直していた)。
 * 印の無い人は DB を引かない。取り消されていれば、ここで印が外れる(セッションを閉じる前に呼ぶこと)。
 */
require_once __DIR__ . '/../lib/map-guest.php';
km_map_guest_verify();
$viewUnlocked = km_map_view_unlocked($config) || km_map_admin_session();
/*
 * **地図の埋め込みの抜け道**(2026-11-14、利用者「錠はそのまま、埋め込みだけ出す」「チェックマークで調整」)。
 * 管理画面「地図の埋め込み」で「錠の間も出す」に印を付けた札だけ、`embed=札` で錠の内側の見取り図を出す
 * (埋め込みの画面 /embed/ がその札を付けた URL を出す。lib/map-embed.php の km_embed_with_image_key)。
 * 札は秘密ではないが、印の付いた札なら /embed/ で同じ地図がもう見えるので、画像だけ止めても守りにならない。
 * 止めた札・印を外した札・知らない札は今までどおり 403
 */
if (!$viewUnlocked && is_string($_GET['embed'] ?? null)) {
    require_once __DIR__ . '/../lib/map-embed.php';
    if (km_embed_valid_key($_GET['embed'])) {
        try {
            $viewUnlocked = km_embed_floor_image_allowed(km_embed_site_by_key(km_db(), $_GET['embed']));
        } catch (Throwable $exception) {
            error_log('api/floor-image.php: embed: ' . $exception->getMessage());
        }
    }
}
/*
 * 錠を見たら**すぐ閉じる**。
 *
 * PHP はスクリプトが終わるまでセッションファイルをロックし続ける。ここは
 * **1ページで6階ぶんが並行に飛んでくる**口なので、開いたままにすると
 * 2枚目以降が1枚目の readfile() の後ろで順番待ちになり、見取り図が出そろうまでが
 * 階数ぶん延びる。セッションから読むのは上の1行だけなので、ここで手放してよい。
 */
session_write_close();

if (!$viewUnlocked) {
    /*
     * **403 で返す。** 404 にすると「地図が壊れている」と読まれる。
     * 本文は付けない —— 画面側は km_map_data() の `mapLocked` を見て
     * パスワードを聞くので、ここでの文言は誰も読まない。
     *
     */
    http_response_code(403);
    exit;
}

/*
 * 地図のレイヤー(航空写真・詳細図)とストリートビューの試し(2026-12-24、段 68。lib/map-layers.php)。同じ錠の内側から配る。
 *   ?layers=1 … 一覧(JSON)/ ?layer=photo|detail|still&piece=<名前> … 絵
 * **ストリートビュー(点の一覧と still)は管理者だけ**(2026-12-25、段 72。lib/street-view-access.php)。航空写真・詳細図は今までどおり。
 * 上でセッションは閉じてあるが、読むだけなので印は見える
 */
require_once __DIR__ . '/../lib/street-view-access.php';
if (($_GET['layers'] ?? '') === '1') {
    require_once __DIR__ . '/../lib/map-layers.php';
    $layersIndex = km_map_layers_index();
    if (!km_street_view_allowed()) {
        $layersIndex['points'] = [];
    }
    header('Content-Type: application/json; charset=utf-8');
    header('Cache-Control: private, no-cache');
    header('X-Content-Type-Options: nosniff');
    echo json_encode($layersIndex, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
    exit;
}
$layerKind = is_string($_GET['layer'] ?? null) ? $_GET['layer'] : '';
$layerFile = null;

/*
 * 建物平面図(屋外図の上に重ねる小さな見取り図)もここから配る。
 *
 * **`Main/Picture/*` は nginx が塞いである**(この口を通させるため)ので、
 * 別の場所に置くと錠の外から取れてしまう。同じ錠の内側に置く。
 *
 * DB は引かない —— 画像はアプリの APK 由来で、こちらは**同じ絵の写し**
 * (`lib/map-data.php` の `km_map_building_overlays` を参照)。
 * 名前は `[a-z0-9_]` だけに絞り、置き場も1つに固定する。
 */
$buildingKey = (string) ($_GET['building'] ?? '');
if ($layerKind !== '') {
    if ($layerKind === 'still' && !km_street_view_allowed()) {
        http_response_code(403);
        exit;
    }
    require_once __DIR__ . '/../lib/map-layers.php';
    $layerFile = km_map_layer_file($layerKind, is_string($_GET['piece'] ?? null) ? $_GET['piece'] : '');
    if ($layerFile === null) {
        http_response_code(404);
        exit;
    }
    $svgPath = 'layer:' . basename($layerFile);
} elseif ($buildingKey !== '') {
    if (!preg_match('/^[a-z0-9_]+$/', $buildingKey)) {
        http_response_code(400);
        exit;
    }
    $svgPath = 'Picture/bldg/' . $buildingKey . '.png';
} else {
    $floorId = (string) ($_GET['floor'] ?? '');
    if ($floorId === '') {
        http_response_code(400);
        exit;
    }

    try {
        $statement = km_db()->prepare('SELECT svg_path FROM km_map_floors WHERE id = ?');
        $statement->execute([$floorId]);
        $svgPath = $statement->fetchColumn();
    } catch (Throwable $exception) {
        error_log('api/floor-image.php db failed: ' . $exception->getMessage());
        http_response_code(503);
        exit;
    }

    if ($svgPath === false || !is_string($svgPath) || $svgPath === '') {
        http_response_code(404);
        exit;
    }

    /*
     * 場所ごとに色分けした床(2026-10-30、?area=1。lib/area-paint.php)。同じ錠の内側から配る。
     * 塗ったあとで床の画像を差し替えていれば 404(古い床の塗りを出さない。公開の地図はそもそも URL を出さない)
     */
    if (($_GET['area'] ?? '') === '1') {
        require_once __DIR__ . '/../lib/area-paint.php';
        $pdo = km_db();
        $record = km_area_paint_records($pdo)[$floorId] ?? null;
        $areaFile = $record !== null && km_area_paint_url($floorId, km_map_floor_image_endpoint($floorId, $svgPath), $record) !== null
            ? km_area_paint_file($record['file']) : null;
        if ($areaFile === null) {
            http_response_code(404);
            exit;
        }
        $svgPath = 'area:' . $record['file'];
    } elseif (($_GET['paint'] ?? '') === '1') {
        /*
         * 区画の種類の画像(段 34、2026-12-07、?paint=1。lib/area-paint.php の km_area_paint_kind_file)。
         * **管理者だけ**(管理画面「地図の色分け」が塗るときに読む。公開の地図・埋め込み・閲覧リンクは使わない)。
         * 組み込みの床だけ(差し替えた床には無いので 404)
         */
        if (!km_map_admin_session()) {
            http_response_code(403);
            exit;
        }
        require_once __DIR__ . '/../lib/area-paint.php';
        $paintFile = km_area_paint_kind_file((string) $svgPath);
        if ($paintFile === null) {
            http_response_code(404);
            exit;
        }
        $svgPath = 'paint:' . basename($paintFile);
    }
}

/*
 * DB の値でも念のため確かめる。**管理画面から入る値なので、
 * ここが唯一の防波堤ではない**が、`..` を含むパスが混ざったときに
 * ファイルシステムを歩き回らせない。
 *
 * 管理画面で差し替えた画像(2026-10-21)は `upload:floor_<32 桁>.<拡張子>` で uploads/ に在る。
 * 組み込みは `Main/` の下。どちらも外へ出るものは null(lib/map-floors.php の km_map_floor_image_file)。
 */
require_once __DIR__ . '/../lib/map-floors.php';
$path = $layerFile !== null ? $layerFile : (str_starts_with((string) $svgPath, 'area:') ? ($areaFile ?? null)
    : (str_starts_with((string) $svgPath, 'paint:') ? ($paintFile ?? null) : km_map_floor_image_file((string) $svgPath)));
if ($path === null) {
    error_log("api/floor-image.php: 画像が見つからないか、不正なパスが登録されています: {$svgPath}");
    http_response_code(404);
    exit;
}

$contentType = km_map_floor_image_content_type($path);
if ($contentType === null) {
    // 登録されているのは管理側の値なので、これは利用者の誤りではなく設定の誤り。
    // 黙って 404 にすると「見取り図が無い」と読まれて原因から遠ざかる。
    error_log("api/floor-image.php: 配れない種別です: {$svgPath}");
    http_response_code(500);
    exit;
}

/*
 * 読める端末には可逆の WebP の写しを配る(2026-10-30、振り返りのフェーズ 2。lib/floor-webp.php。3〜8 分の 1)。
 * 組み込みの床は横に置いた写し(本番の PHP に GD が無いため手元で作る)、差し替えた床は GD があれば作る。無ければ PNG のまま。同じ URL で中身が変わるので Vary: Accept を付け、ETag も分ける
 */
require_once __DIR__ . '/../lib/floor-webp.php';
$variant = '';
if ($contentType === 'image/png' && km_floor_webp_accepted((string) ($_SERVER['HTTP_ACCEPT'] ?? ''))) {
    $webp = km_floor_webp_for($path);
    if ($webp !== null) {
        $path = $webp;
        $contentType = 'image/webp';
        $variant = '|webp';
    }
}
header('Vary: Accept');

$modified = filemtime($path);
$etag = '"' . substr(hash('sha256', $path . '|' . (string) $modified . $variant), 0, 32) . '"';

/*
 * **private を付ける。** 錠が掛かっている構成では、共有プロキシに
 * 図面を溜めさせない。ブラウザ自身のキャッシュは効かせたいので no-store にはしない。
 */
header('Content-Type: ' . $contentType);
/*
 * **画像として配るだけにする。** SVG は中に <script> を書けるので、この URL を直接開くと
 * このサイトのオリジンでスクリプトが動きうる。これまで止めていたのは nginx の予備の CSP
 * 1行だけだった(security-review-2026-09-10 の 17)。ここで sandbox 付きの CSP を自分で送る
 * (<img> や地図の重ね合わせで使う分には影響しない)。
 */
header("Content-Security-Policy: default-src 'none'; img-src data:; style-src 'unsafe-inline'; sandbox");
header('Cache-Control: private, max-age=2592000');
header('ETag: ' . $etag);
header('X-Content-Type-Options: nosniff');

if (trim((string) ($_SERVER['HTTP_IF_NONE_MATCH'] ?? '')) === $etag) {
    http_response_code(304);
    exit;
}

header('Content-Length: ' . (string) filesize($path));
readfile($path);
