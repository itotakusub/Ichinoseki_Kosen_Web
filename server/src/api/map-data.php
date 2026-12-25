<?php

declare(strict_types=1);

/**
 * 地図データ(階・ノード・経路)を JSON で返す。ログイン不要(誰でも呼べる)。
 * occupant_name は km_map_names_unlocked() が true のときだけ含める。
 *
 * 公開ページ(index.php)は**このエンドポイントを呼ばない**。HTML へ同梱してある
 * (lib/map-data.php の冒頭を参照)。ここが要るのは admin/map-editor.php と、
 * 同梱に失敗したときのフォールバック。
 */

// **Cookie 属性は lib/session.php に一本化する。** ここに同じ内容を書き写していると、
// 片方だけ直したときに「リクエストごとに別の属性で Cookie を出し直す」状態になる
require_once __DIR__ . '/../lib/session.php';
km_session_start();

/*
 * セッションからはこの先「氏名を解除済みか」しか読まない。PHP は**スクリプトが
 * 終わるまでセッションファイルをロックし続ける**ので、開いたままにしておくと
 * 同じ利用者の他のリクエストがこの DB アクセスの後ろで待たされる。
 * 読み終えた時点で閉じる(閉じたあとは $_SESSION の書き込みが効かないが、
 * ここは読むだけなので問題ない)。
 */
// お試しの閲覧リンクは、閉じる前に表と突き合わせる(取り消し・期限切れなら外す。lib/map-guest.php)
require_once __DIR__ . '/../lib/map-guest.php';
km_map_guest_verify();
session_write_close();

require_once __DIR__ . '/../lib/db.php';
require_once __DIR__ . '/../lib/map-data.php';
require_once __DIR__ . '/../lib/street-view-access.php';

header('Content-Type: application/json; charset=utf-8');
header('Cache-Control: no-store');

try {
    /*
     * ?autoPaths=1(2026-11-27、段 25。段 27-1 で公開の地図の経路に Release。lib/auto-paths.php)。
     * 見取り図から作った通路の網を階ごとに返す: {autoPaths: {階: {v, points, lines, links}}}。
     * 来場者として km_map_data を通す(錠の掛かった地図は階が空になり何も返さない)。地点のつなぎは**この人に出している地点の分だけ**。
     * 今の床の画像で作った 1〜5F だけ。作った数などの stats は出さない
     */
    if (($_GET['autoPaths'] ?? '') === '1') {
        require_once __DIR__ . '/../lib/auto-paths.php';
        $pdo = km_db();
        echo json_encode(['autoPaths' => (object) km_auto_paths_public(km_map_data($pdo), km_auto_paths_records($pdo))], JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
        exit;
    }
    /*
     * ?panoramas=1(2026-11-24、段 20。Beta「ストリートビューの写真を出す」。Main/app.js の kmLoadBetaPanoramas)。
     * 地点ごとの写真の一覧だけを返す: {panoramas: {地点の id: [{sha256, heading}]}}。
     * **管理者だけ**(2026-12-25、段 72。lib/street-view-access.php)。公開の設定が ON なら誰にでも。ほかの人には空で返す。**この人に出している地点の分だけ**
     * (教員室・研究室など出さない地点・錠の掛かった地図は入らない。km_map_data の絞り込みのあと)
     */
    if (($_GET['panoramas'] ?? '') === '1') {
        $panoramas = [];
        $panoramaData = km_map_data(km_db(), null, false, false, km_street_view_allowed());
        foreach ((array) ($panoramaData['nodes'] ?? []) as $node) {
            if (is_array($node) && isset($node['id'], $node['panoramas']) && is_array($node['panoramas'])) {
                $panoramas[(string) $node['id']] = $node['panoramas'];
            }
        }
        // ストリートビューの点(2026-11-28、段 28-1)。地点とは別の見られる点。写真のある点・出している階だけ(km_map_data が絞る)
        echo json_encode(['panoramas' => (object) $panoramas, 'points' => array_values((array) ($panoramaData['streetViewPoints'] ?? []))], JSON_UNESCAPED_UNICODE);
        exit;
    }
    /*
     * ?embeddings=1(2026-11-24、段 20-C。公開の /camera.php が読む。Main/camera-locate.js)。
     * 写真の埋め込み(管理者のブラウザが作ったもの。lib/panorama-embed.php)を、上の ?panoramas=1 と同じ絞り込みで返す:
     * {embeddings: {model, dims, views, items: [{node, sha256, vec}]}}。カメラの映像はここへ来ない(比べるのは端末の中)
     */
    if (($_GET['embeddings'] ?? '') === '1') {
        require_once __DIR__ . '/../lib/panorama-embed.php';
        $pdo = km_db();
        $data = km_map_data($pdo, null, false, false, km_street_view_allowed());
        $shaByNode = [];
        $nodesById = [];
        foreach ((array) ($data['nodes'] ?? []) as $node) {
            if (!is_array($node) || !isset($node['id'], $node['panoramas']) || !is_array($node['panoramas'])) {
                continue;
            }
            $nodesById[(string) $node['id']] = $node;
            foreach ($node['panoramas'] as $photo) {
                if (is_array($photo) && isset($photo['sha256'])) {
                    $shaByNode[(string) $node['id']][] = (string) $photo['sha256'];
                }
            }
        }
        // ストリートビューの点(2026-11-28、段 28-1)も候補に入れる。名前は点の名前(空なら「ストリートビュー」)
        foreach ((array) ($data['streetViewPoints'] ?? []) as $point) {
            if (!is_array($point) || !isset($point['id']) || !is_array($point['panoramas'] ?? null)) {
                continue;
            }
            $nodesById[(string) $point['id']] = [
                'id' => (string) $point['id'],
                'floor' => (string) $point['floor'],
                'name' => (string) ($point['label'] ?? '') !== '' ? (string) $point['label'] : 'ストリートビュー',
                'nameEn' => (string) ($point['label'] ?? '') !== '' ? '' : 'Street view',
            ];
            foreach ($point['panoramas'] as $photo) {
                if (is_array($photo) && isset($photo['sha256'])) {
                    $shaByNode[(string) $point['id']][] = (string) $photo['sha256'];
                }
            }
        }
        $index = km_panorama_embed_index($pdo, $shaByNode);
        // 候補に出す名前と階(地図の全部を読まずに済むように。埋め込みのある地点の分だけ)
        $places = km_panorama_embed_places($data, $nodesById, array_column($index['items'], 'node'));
        /*
         * 点は経路の端にならないので、選ばれたら近くの案内できる地点を「今いる場所」にする(here。Main/camera-locate.js)。
         * 近くに無ければ付けない(遠い部屋を今いる場所にしない)
         */
        require_once __DIR__ . '/../lib/street-view-points.php';
        foreach ((array) ($data['streetViewPoints'] ?? []) as $point) {
            $pointId = (string) ($point['id'] ?? '');
            if (isset($places[$pointId])) {
                $here = km_street_view_nearest_node($point, (array) ($data['nodes'] ?? []));
                if ($here !== null) {
                    $places[$pointId]['here'] = $here;
                }
            }
        }
        $index['places'] = (object) $places;
        echo json_encode(['embeddings' => $index], JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
        exit;
    }
    echo json_encode(km_map_data(km_db()), JSON_UNESCAPED_UNICODE);
} catch (Throwable $exception) {
    error_log('map-data.php failed: ' . $exception::class . ': ' . $exception->getMessage());
    http_response_code(503);
    echo json_encode(['error' => 'map data unavailable']);
}
