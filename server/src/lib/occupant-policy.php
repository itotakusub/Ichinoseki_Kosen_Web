<?php

declare(strict_types=1);

/**
 * **教職員の氏名は、サーバーに置かない**(2026-12-25、段 72。利用者「サイバー攻撃されたときにどうしようもないので」)。
 *
 * 本番の 67 件は 2026-12-25 に消した。ここは**もう一度入ってこないようにする**ための部品。氏名が入りうる入口は 5 つ:
 *
 *   1. アプリの地図の取り込み … lib/app-map-sync.php(置く前と読むときに抜き、DB へ書く直前にも null にする)
 *   2. イベント用の地図の添付 … lib/app-map-publish.php の km_app_map_publish_event(元のファイルも抜いてから残す)
 *   3. 地図のバックアップ     … lib/map-backup.php(パスワード付きの包みは中を読めない。鍵はサーバーに無い)
 *   4. 地図編集               … lib/map-edit.php の km_map_node_set_occupant(空にするだけ通す)
 *   5. 教職員の提案           … lib/staff-nodes.php(項目から外した)
 *
 * 列(km_map_nodes.occupant_name)とアプリの形(occupantName)は残す。無くすと、古いアプリと地図が読めなくなる。
 */

/**
 * サーバーに氏名が 1 件でも在るか(2026-12-27、段 77-3)。管理画面は、0 件の間は氏名の欄を出さない(選んでも何も変わらないため)。
 * **読めないときは「在る」とみなす**(隠して見落とすより、出しておく)
 */
function km_occupant_names_exist(PDO $pdo): bool
{
    try {
        return $pdo->query('SELECT 1 FROM km_map_nodes WHERE occupant_name IS NOT NULL LIMIT 1')->fetchColumn() !== false;
    } catch (Throwable $exception) {
        error_log('km_occupant_names_exist: ' . $exception->getMessage());
        return true;
    }
}

/** 画面に出す断りの文 */
const KM_OCCUPANT_REFUSED = '教職員の氏名は、サーバーに置かないことにしました(空にすることはできます)。';

/**
 * アプリの書き出し(JSON の文字列)から、氏名の値だけを null にする。**純粋関数。** ほかの値と形は 1 文字も変えない。
 *
 * 読み解かずに文字のまま直す: 学習を含む書き出しは 16MB あり、読み解くとメモリを使い切る。
 * 文字列の値の中に同じ並びがあっても、そちらの引用符は \" と書かれているので当たらない。
 */
function km_occupant_strip_json(string $json): string
{
    $stripped = preg_replace('/("occupantName"\s*:\s*)"(?:[^"\\\\]++|\\\\.)*+"/s', '$1null', $json);
    if ($stripped === null) {
        // 抜けたと言えないものは預からない
        throw new RuntimeException('氏名を抜けませんでした: ' . preg_last_error_msg());
    }

    return $stripped;
}
