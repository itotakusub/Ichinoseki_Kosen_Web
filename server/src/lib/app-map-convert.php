<?php

declare(strict_types=1);

/**
 * 管理アプリの地図(MapDataSnapshot)と、Website の `km_map_nodes` / `km_map_edges` を
 * **両方向に**変換する。
 *
 * ## 向きが変わった(2026-09-03)
 *
 * それまでは**アプリが正本**で、ここは片道(アプリ→Web)だけだった。
 * 理由は「指紋・平面図の配置・Wi-Fi の校正値は Web に置き場が無く、逆向きでは必ず落ちる」。
 *
 * **配信中の JSON を実際に開いて数えたら、それが1件も無かった** ——
 * `fingerprints` 0、`overlays` キーごと無し、`wall`/`wifi_router` 0、`occupantName` 0
 * (`version 5` / 582 ノード)。**落ちて困るものが、まだ作られていない。**
 *
 * そこで利用者の指示で**向きを逆にした**。Website が地図の保管庫になり、
 * 作成・編集・配信を1箇所で行う。器は `scripts/migrate-map-app-schema.sql` で広げてある。
 *
 * ## 両方で編集できる
 *
 * アプリ側の編集も残す(利用者の判断)。**そのため、どちらの向きも
 * 差分を見せてから適用する。** 片方が黙って全部を作り直すと、
 * もう片方で直したものが消える —— それが「地図が2つある」状態の正体だった。
 *
 * ## ここは DB を触らない…が、逆向きだけは読む
 *
 * アプリ→Web は純粋関数。**DB 無しで検査できる**ようにするため
 * (`scripts/check.php` の `app-map-convert`)。
 * Web→アプリ([km_app_map_from_web])は DB から読むので、
 * **組み立てだけを [km_app_map_snapshot_from_rows] に分けて**そちらを検査する。
 */

require_once __DIR__ . '/app-map.php';
require_once __DIR__ . '/map-node-stairs.php';
require_once __DIR__ . '/map-node-area.php';
require_once __DIR__ . '/map-node-projects.php';

/**
 * アプリの基準マップ画像の実寸(`res/drawable/f1_r.png` ほか、全階 1600×1200)。
 *
 * ## 座標を変換しないために、画像の方を揃える
 *
 * Web は同じ図面を 801×801 で持ち、`km_map_floor_bounds` は 1122×1122 だった。
 * **同じ建物の同じ図面だが、切り取り方と解像度が違う。** 実測すると
 * アプリ→Web の当てはめは x 0.697 倍 / y 0.94 倍と**縦横で比が合わず**、
 * 手で置いた位置の差が最大 83px 残った —— 比を推定して当てると、その誤差ごと焼き付く。
 *
 * **Web の見取り図をアプリの画像に差し替え、`km_map_floor_bounds` をこの値にする。**
 * そうすれば倍率は 1 で、変換は Y の反転だけになる(下記)。図面そのものは同じなので、
 * 見た目は余白が広がるだけで内容は変わらない。
 */
const KM_APP_MAP_IMAGE_WIDTH = 1600;
const KM_APP_MAP_IMAGE_HEIGHT = 1200;

/**
 * アプリの Y 座標を Web の Y 座標へ。**反転する。**
 *
 * アプリは画面座標で、Y は**下**へ増える。Web は Leaflet の `L.CRS.Simple` で
 * `bounds = [[0,0],[h,w]]` を使っており、緯度が**上**へ増える
 * (`Main/app.js` の `boundsForFloor` と `L.circleMarker([node.y, node.x])`)。
 *
 * **ここを忘れると地図が上下逆さまになる。** しかも建物の形は対称に近いので、
 * 一見それらしく見えてしまう。
 */
function km_app_map_flip_y(float $appY, int $imageHeight = KM_APP_MAP_IMAGE_HEIGHT): float
{
    return $imageHeight - $appY;
}

/**
 * その階の画像の高さ。**反転はこの値で行う。**
 *
 * 建物の階(lib/building-floors.php。2026-09-24)は平面図 1 枚が 1 つの階で、
 * 画像は 600×600 —— 1200 で反転すると**建物の中の地点が図の外へ飛ぶ**。
 * Web の階 id でもアプリの階の値でも引けるようにしてある(呼ぶ側で持っている方が違う)。
 */
function km_app_map_floor_height(string $floor): int
{
    require_once __DIR__ . '/building-floors.php';
    $webFloor = KM_APP_MAP_FLOOR_MAP[strtoupper(trim($floor))] ?? trim($floor);

    return km_building_floor_is($webFloor) ? KM_BUILDING_FLOOR_SIZE : KM_APP_MAP_IMAGE_HEIGHT;
}

/**
 * 階の表記。アプリは `1F` / `OUTSIDE`、Web は `1` / `outside`。
 *
 * **対応表を持つ。** 「先頭の数字を取る」のような規則で書くと `OUTSIDE` が落ちるし、
 * 将来 `B1F` が来たときに黙って壊れる。**知らない階は変換せず、数えて報告する。**
 */
const KM_APP_MAP_FLOOR_MAP = [
    '1F' => '1',
    '2F' => '2',
    '3F' => '3',
    '4F' => '4',
    '5F' => '5',
    'OUTSIDE' => 'outside',
    /*
     * 建物の階(2026-09-24。lib/building-floors.php とアプリの BuildingFloorCatalog.kt)。
     * **平面図 1 枚が 1 つの階。** 値は Web 側の id を大文字にしたもので、
     * 規則ではなくここに並べてある(知らない階は変換せず数えて報告する、という上の方針のまま)。
     */
    'BLDG_LIBRARY_1F' => 'bldg_library_1f',
    'BLDG_LIBRARY_2F' => 'bldg_library_2f',
    'BLDG_HAGITOMO_1F' => 'bldg_hagitomo_1f',
    'BLDG_HAGITOMO_2F' => 'bldg_hagitomo_2f',
    'BLDG_TECHNO_1F' => 'bldg_techno_1f',
    'BLDG_TECHNO_2F' => 'bldg_techno_2f',
    'BLDG_GYM1' => 'bldg_gym1',
    'BLDG_GYM2' => 'bldg_gym2',
    'BLDG_BUDOKAN' => 'bldg_budokan',
    'BLDG_MACHINE' => 'bldg_machine',
    'BLDG_CHEM_SHOP' => 'bldg_chem_shop',
];

/**
 * ノードの種類。**アプリと Web で同じ語彙を使う。**
 *
 * 以前は対応表で潰していた —— `road` と `entrance` を両方 `point` にし、
 * `wall` と `wifi_router` は捨てていた。写しだったので、それで足りていた。
 *
 * **Web が正本になると、潰した瞬間に情報が消える。**
 * しかも `point` は2つの種類から来るので、**逆写しでは復元できない**
 * (どちらだったか、もうどこにも書いていない)。
 *
 * だから語彙をアプリに合わせ、変換をやめた。
 * 移行 SQL が既存の `point` を `road` へ寄せている(繋ぎ。正しい値は取り込みで入る)。
 *
 * | 種類 | 何か |
 * |---|---|
 * | `room` | 部屋 |
 * | `facility` | 施設 |
 * | `stairs` | 階段(階をまたぐ乗り換え点) |
 * | `road` | 経路の通過点。**これを繋いだものが経路探索のグラフ** |
 * | `entrance` | 出入口 |
 * | `wall` | 壁。**経路探索では通れない**(両端が `wall` の線が壁) |
 * | `wifi_router` | Wi-Fi ルーターの設置位置。測位用 |
 */
const KM_APP_MAP_NODE_TYPES = [
    'room',
    'facility',
    'stairs',
    'road',
    'entrance',
    'wall',
    'wifi_router',
];

/**
 * アプリの UUID を `km_map_nodes.id`(`varchar(32)`)へ収める。
 *
 * **UUID は 36 文字で、そのままでは入らない。** ハイフンを抜くとちょうど 32 文字になる。
 *
 * 列を広げないのは、`ALTER` が**アプリの DB 利用者に与えられていない**ため
 * (権限を広げると、実行時の利用者がスキーマを変えられる)。桁を削らずに収まる形が
 * ちょうどあるので、それを使う。
 *
 * UUID 以外の ID(旧 Web 側の `n_new_10` など)が来たら、32 文字へ切り詰める。
 * **切り詰めが起きたことは呼ぶ側が数えられるよう、長さで判定できるようにしてある。**
 */
function km_app_map_node_id(string $uuid): string
{
    $compact = str_replace('-', '', trim($uuid));

    return mb_strlen($compact) <= 32 ? $compact : mb_substr($compact, 0, 32);
}

/** 階の対応。知らない階なら null。 */
function km_app_map_floor_id(string $appFloor): ?string
{
    return KM_APP_MAP_FLOOR_MAP[strtoupper(trim($appFloor))] ?? null;
}

/**
 * 階の対応の**逆向き**(Web → アプリ)。知らない階なら null。
 *
 * イベントだけは Web が正本になるので、この向きが要る
 * ([km_app_map_events_from_web])。**同じ対応表から引く** ——
 * 2つ持つと、片方に階を足したときにもう片方が黙って落とす。
 */
function km_app_map_app_floor(string $webFloor): ?string
{
    $flipped = array_flip(KM_APP_MAP_FLOOR_MAP);

    return $flipped[strtolower(trim($webFloor))] ?? null;
}

/**
 * Web に出す名前。アプリの `title` と `subtitle` を繋いだもの。
 *
 * 既存の Web データがその形になっている(`トレーナー室 管-104` = `トレーナー室` + `管-104`)。
 * **氏名の引き継ぎもこの形で突き合わせる**ので、作り方を1箇所に持つ。
 */
function km_app_map_node_name(string $title, string $subtitle): string
{
    $title = trim($title);
    $subtitle = trim($subtitle);

    return $subtitle === '' ? $title : $title . ' ' . $subtitle;
}

/**
 * 2点の距離。`km_map_edges.distance` に入れる。
 *
 * Web の経路探索(`Main/dijkstra.js`)が重みに使う。アプリは線に距離を持たず、
 * 端点の座標から計算している —— **同じ計算をここでもする**(持ち回らない)。
 */
function km_app_map_edge_distance(float $x1, float $y1, float $x2, float $y2): int
{
    return (int) round(sqrt(($x2 - $x1) ** 2 + ($y2 - $y1) ** 2));
}

/**
 * 数として読めるものだけ通す。読めなければ null。
 *
 * **0 と「無い」を混ぜない。** `(int) null` は 0 になるので、
 * 校正値が未設定のノードに 0 が入り、**測位が真面目にその 0 を使う。**
 */
function km_app_map_nullable_int(mixed $value): ?int
{
    return is_numeric($value) ? (int) round((float) $value) : null;
}

/** @see km_app_map_nullable_int */
function km_app_map_nullable_float(mixed $value): ?float
{
    return is_numeric($value) ? round((float) $value, 4) : null;
}

/**
 * アプリの地図を Web の形へ直す。**DB は触らない。**
 *
 * @param stdClass $map `km_app_map_decode_snapshot()` が返したもの
 * @return array{
 *     nodes: array<int, array<string, mixed>>,
 *     edges: array<int, array{from:string,to:string,distance:int}>,
 *     skipped: array{unknownFloor:array<int,string>, unknownType:array<string,int>,
 *                    danglingEdge:int}
 * }
 */
function km_app_map_to_web(stdClass $map): array
{
    $nodes = [];
    $byUuid = [];
    $unknownFloor = [];
    $unknownType = [];

    foreach (($map->nodes ?? []) as $node) {
        if (!($node instanceof stdClass)) {
            continue;
        }

        $type1 = (string) ($node->type1 ?? '');
        // 区画の印(2026-10-23。lib/map-node-area.php)は km_map_nodes に入れない。区画の表へ別に入る(戻りの 'area')
        if ($type1 === KM_MAP_AREA_MARKER_TYPE) {
            continue;
        }
        if (!in_array($type1, KM_APP_MAP_NODE_TYPES, true)) {
            // **黙って通さない。** 知らない種類を入れると、描画もカテゴリ検索も外れる
            $unknownType[$type1] = ($unknownType[$type1] ?? 0) + 1;
            continue;
        }

        $appFloor = (string) ($node->floor ?? '');
        $floorId = km_app_map_floor_id($appFloor);
        if ($floorId === null) {
            $unknownFloor[] = $appFloor;
            continue;
        }

        $uuid = trim((string) ($node->uuid ?? ''));
        $id = km_app_map_node_id($uuid);
        if ($id === '') {
            continue;
        }

        $occupant = trim((string) ($node->occupantName ?? ''));
        $note = trim((string) ($node->note ?? ''));
        $bssid = trim((string) ($node->bssid ?? ''));
        $transfer = trim((string) ($node->transferGroupId ?? ''));

        $title = trim((string) ($node->title ?? ''));
        $subtitle = trim((string) ($node->subtitle ?? ''));

        $nodes[] = [
            'id' => $id,
            /*
             * **完全な uuid も持つ。** `id` はハイフンを抜いた 32 字で、
             * UUID 以外の文字列(旧 Web の `n_new_10` など)は元に戻せない。
             * 写しだったときは戻す必要が無かったが、いまは配信で使う。
             */
            'uuid' => $uuid,
            'floor_id' => $floorId,
            /*
             * `name` は**組み立てたもの**、`title` / `subtitle` は**元のまま**。
             *
             * 3つとも入れるのは、name だけを見ている画面(公開ページの検索・
             * カテゴリ絞り込み)を壊さずに、番号で並べ替えられるようにするため。
             */
            'name' => km_app_map_node_name($title, $subtitle),
            'title' => $title,
            'subtitle' => $subtitle,
            'occupant_name' => $occupant === '' ? null : $occupant,
            'note' => $note === '' ? null : $note,
            'type' => $type1,
            'type2' => trim((string) ($node->type2 ?? '')),
            'use_wifi' => ($node->useWifi ?? true) ? 1 : 0,
            'bssid' => $bssid === '' ? null : $bssid,
            'tx_power_at_one_meter' => km_app_map_nullable_int($node->txPowerAtOneMeter ?? null),
            'path_loss_exponent' => km_app_map_nullable_float($node->pathLossExponent ?? null),
            'transfer_group_id' => $transfer === '' ? null : $transfer,
            /*
             * 階段の上り口・下り口の向き(2026-10-22。lib/map-node-stairs.php)。km_map_nodes の列ではなく
             * 別の表へ入れる(取り込みの最後に km_map_node_stairs_sync)。列の並びに無いので km_map_nodes には書かれない
             */
            'stair_up_heading' => km_map_heading($node->stairUpHeading ?? null),
            'stair_down_heading' => km_map_heading($node->stairDownHeading ?? null),
            /*
             * **倍率は掛けない。** 見取り図をアプリの画像へ揃える前提なので、
             * x はそのまま。y だけ Leaflet の向きに合わせて反転する。
             *
             * **丸めない。** 列は decimal(10,2) にしてある ——
             * Web が正本になった以上、丸めは往復のたびに積もる位置ずれになる。
             */
            'x' => round((float) ($node->x ?? 0), 2),
            'y' => round(km_app_map_flip_y((float) ($node->y ?? 0), km_app_map_floor_height($floorId)), 2),
            'z' => km_app_map_nullable_float($node->z ?? null),
        ];
        $byUuid[$uuid] = $id;
    }

    /*
     * 線。**両端が残っているものだけ。**
     *
     * 種類で落とすことはもう無いが、階が不明で落ちたノードや、
     * 書き出しが壊れていて端点が見つからない線はある。外部キー
     * (`fk_km_map_edges_from` / `_to`)があるので、そのまま入れると挿入が失敗する。
     * ここで落とし、件数を報告する。
     */
    $edges = [];
    $dangling = 0;
    $seen = [];

    foreach (($map->lines ?? []) as $line) {
        if (!($line instanceof stdClass)) {
            continue;
        }
        $from = $byUuid[(string) ($line->startNodeUuid ?? '')] ?? null;
        $to = $byUuid[(string) ($line->endNodeUuid ?? '')] ?? null;
        if ($from === null || $to === null || $from === $to) {
            $dangling++;
            continue;
        }

        // 向きの違う同じ線を2本入れない(Web の経路探索は無向グラフとして読む)
        $key = $from < $to ? "$from|$to" : "$to|$from";
        if (isset($seen[$key])) {
            continue;
        }
        $seen[$key] = true;

        $edges[] = [
            'from' => $from,
            'to' => $to,
            /*
             * 距離は反転の影響を受けない(差の絶対値しか使わない)ので、
             * アプリの座標のまま測ってよい。
             */
            'distance' => km_app_map_edge_distance(
                (float) ($line->startX ?? 0),
                (float) ($line->startY ?? 0),
                (float) ($line->endX ?? 0),
                (float) ($line->endY ?? 0)
            ),
        ];
    }

    return [
        'nodes' => $nodes,
        'edges' => $edges,
        // 区画の色の指定と区画の印(2026-10-23。取り込みで km_map_node_area を入れ替える)
        'area' => km_map_area_from_app($map),
        // 企画の番号(2026-10-23。取り込みで km_map_node_projects を入れ替える)
        'projects' => km_map_projects_from_app($map),
        'skipped' => [
            'unknownFloor' => array_values(array_unique($unknownFloor)),
            'unknownType' => $unknownType,
            'danglingEdge' => $dangling,
        ],
    ];
}

/**
 * 配信する地図の `version`。**アプリの `MAP_DATA_VERSION` と揃える。**
 *
 * アプリは `require(stored.version in 1..MAP_DATA_VERSION)` で弾く
 * (`MapDataRepository.kt`)。**ここを大きくしすぎると、古い端末が地図を読めなくなる** ——
 * しかも「読めない」としか出ないので、原因が版だと気づけない。
 *
 * 段 33-5(2026-12-06)でアプリは 11(扉 `doors`)にしたが、**ここは 10 のまま**。
 * アプリは版に関係なく `doors` を読み、10 のアプリは知らないキーとして捨てる。上げると 10 の端末が地図を読めなくなる。
 */
const KM_APP_MAP_DATA_VERSION = 10;

/**
 * Web の行から、アプリの地図(MapDataSnapshot)を組み立てる。**DB は触らない。**
 *
 * [km_app_map_to_web] の逆。**往復して元に戻ることを検査で固定する** ——
 * 戻らないと、配信のたびに少しずつ形が変わっていることに誰も気づけない。
 *
 * `events` はここでは空。Web のイベント重ね合わせは
 * [km_app_map_events_from_web] が作り、[km_app_map_replace_events] が入れる。
 *
 * `evaluations` は**持たない**(端末が出す精度の測定履歴で、地図の内容ではない)。
 * 空配列で出す —— アプリは `stored.evaluations.orEmpty()` で受けるのでキーが無くても
 * 落ちないが、**「無い」と「空」を読む側に判断させない。**
 *
 * @param array<int, array<string, mixed>> $nodeRows km_map_nodes の行
 * @param array<int, array<string, mixed>> $edgeRows km_map_edges の行
 * @param array<int, array<string, mixed>> $fingerprintRows km_map_fingerprints の行
 * @param array<int, array<string, mixed>> $overlayRows km_map_overlays の行
 * @return array{map: stdClass, skipped: array{unknownFloor:array<int,string>,
 *                unknownType:array<string,int>, danglingEdge:int, crossFloorEdge:int}}
 */
function km_app_map_snapshot_from_rows(
    array $nodeRows,
    array $edgeRows,
    array $fingerprintRows = [],
    array $overlayRows = []
): array {
    $nodes = [];
    $byId = [];
    $unknownFloor = [];
    $unknownType = [];

    foreach ($nodeRows as $row) {
        $type = (string) ($row['type'] ?? '');
        if (!in_array($type, KM_APP_MAP_NODE_TYPES, true)) {
            /*
             * **推測で通さない。** 知らない種類のまま配信すると、端末では
             * 色も形も付かないノードになり、原因が種類だと分からない。
             * 移行 SQL を流す前の `point` がここに落ちる。
             */
            $unknownType[$type] = ($unknownType[$type] ?? 0) + 1;
            continue;
        }

        $appFloor = km_app_map_app_floor((string) ($row['floor_id'] ?? ''));
        if ($appFloor === null) {
            $unknownFloor[] = (string) ($row['floor_id'] ?? '');
            continue;
        }

        $uuid = trim((string) ($row['uuid'] ?? ''));
        if ($uuid === '') {
            // 移行 SQL が id を入れているはずの列。空なら**配信に出さない**
            continue;
        }

        $occupant = trim((string) ($row['occupant_name'] ?? ''));
        $note = trim((string) ($row['note'] ?? ''));
        $bssid = trim((string) ($row['bssid'] ?? ''));
        $transfer = trim((string) ($row['transfer_group_id'] ?? ''));

        $node = new stdClass();
        $node->uuid = $uuid;
        $node->x = round((float) ($row['x'] ?? 0), 2);
        // **反転は同じ式で戻る**(高さから引くだけ)。2つ持たない。高さは階ごと(建物の階は 600)
        $node->y = round(km_app_map_flip_y((float) ($row['y'] ?? 0), km_app_map_floor_height($appFloor)), 2);
        $node->z = km_app_map_nullable_float($row['z'] ?? null);
        $node->useWifi = (int) ($row['use_wifi'] ?? 1) === 1;
        $node->title = (string) ($row['title'] ?? '');
        $node->subtitle = (string) ($row['subtitle'] ?? '');
        $node->type1 = $type;
        $node->type2 = (string) ($row['type2'] ?? '');
        $node->note = $note;
        $node->floor = $appFloor;
        $node->bssid = $bssid === '' ? null : $bssid;
        $node->transferGroupId = $transfer === '' ? null : $transfer;
        $node->txPowerAtOneMeter = km_app_map_nullable_int($row['tx_power_at_one_meter'] ?? null);
        $node->pathLossExponent = km_app_map_nullable_float($row['path_loss_exponent'] ?? null);
        $node->occupantName = $occupant === '' ? null : $occupant;
        // 階段の上り口・下り口の向き(2026-10-22。別の表から km_app_map_from_web が足す)。**在るときだけ載せる**(形を変えない)
        $upHeading = km_map_heading($row['stair_up_heading'] ?? null);
        $downHeading = km_map_heading($row['stair_down_heading'] ?? null);
        if ($type === 'stairs' && $upHeading !== null) {
            $node->stairUpHeading = $upHeading;
        }
        if ($type === 'stairs' && $downHeading !== null) {
            $node->stairDownHeading = $downHeading;
        }

        $nodes[] = $node;
        $byId[(string) ($row['id'] ?? '')] = $node;
    }

    /*
     * 線。**座標は持ち回らず、端点から作り直す。**
     *
     * アプリの `AdMapLine` は端点の座標を複製して持っているが、
     * Web は `from_node_id` / `to_node_id` しか持っていない。
     * ここで写しを作る —— **ノードを動かしたのに線が古い位置のまま、を作らない。**
     */
    $lines = [];
    $dangling = 0;
    $crossFloor = 0;

    foreach ($edgeRows as $row) {
        $from = $byId[(string) ($row['from_node_id'] ?? '')] ?? null;
        $to = $byId[(string) ($row['to_node_id'] ?? '')] ?? null;
        if ($from === null || $to === null) {
            $dangling++;
            continue;
        }
        if ($from->floor !== $to->floor) {
            /*
             * アプリの線は**1つの階に属する**(階をまたぐ移動は
             * `transferGroupId` で表す)。またぐ線を出すと、どちらの階で
             * 描くべきか決められない。
             */
            $crossFloor++;
            continue;
        }

        $line = new stdClass();
        $line->startNodeUuid = $from->uuid;
        $line->endNodeUuid = $to->uuid;
        $line->startX = $from->x;
        $line->startY = $from->y;
        $line->endX = $to->x;
        $line->endY = $to->y;
        $line->floor = $from->floor;
        $lines[] = $line;
    }

    $fingerprints = [];
    foreach ($fingerprintRows as $row) {
        $appFloor = km_app_map_app_floor((string) ($row['floor_id'] ?? ''));
        if ($appFloor === null) {
            $unknownFloor[] = (string) ($row['floor_id'] ?? '');
            continue;
        }
        $rssi = json_decode((string) ($row['rssi_json'] ?? '{}'));
        if (!($rssi instanceof stdClass)) {
            // 中身が読めない指紋は**出さない**。空の指紋は測位を狂わせる
            continue;
        }

        $fingerprint = new stdClass();
        $fingerprint->nodeUuid = (string) ($row['node_uuid'] ?? '');
        $fingerprint->x = round((float) ($row['x'] ?? 0), 2);
        $fingerprint->y = round(km_app_map_flip_y((float) ($row['y'] ?? 0), km_app_map_floor_height($appFloor)), 2);
        $fingerprint->floor = $appFloor;
        $fingerprint->rssiByBssid = $rssi;
        $fingerprint->altitudeMeters = km_app_map_nullable_float($row['altitude_meters'] ?? null);
        $fingerprint->sampleCount = (int) ($row['sample_count'] ?? 1);
        $fingerprint->updatedAtMillis = (int) ($row['updated_at_millis'] ?? 0);
        $fingerprints[] = $fingerprint;
    }

    $overlays = [];
    foreach ($overlayRows as $row) {
        $appFloor = km_app_map_app_floor((string) ($row['floor_id'] ?? ''));
        if ($appFloor === null) {
            $unknownFloor[] = (string) ($row['floor_id'] ?? '');
            continue;
        }

        $overlay = new stdClass();
        $overlay->uuid = (string) ($row['uuid'] ?? '');
        $overlay->imageKey = (string) ($row['image_key'] ?? '');
        $overlay->floor = $appFloor;
        $overlay->x = round((float) ($row['x'] ?? 0), 2);
        $overlay->y = round(km_app_map_flip_y((float) ($row['y'] ?? 0)), 2);
        $overlay->scale = round((float) ($row['scale'] ?? 1), 4);
        $overlay->rotationDegrees = round((float) ($row['rotation_degrees'] ?? 0), 4);
        $overlay->opacity = round((float) ($row['opacity'] ?? 1), 4);
        $overlay->visible = (int) ($row['visible'] ?? 1) === 1;
        $overlay->locked = (int) ($row['locked'] ?? 0) === 1;
        $overlays[] = $overlay;
    }

    $map = new stdClass();
    $map->version = KM_APP_MAP_DATA_VERSION;
    $map->nodes = $nodes;
    $map->lines = $lines;
    $map->fingerprints = $fingerprints;
    $map->evaluations = [];
    $map->overlays = $overlays;
    $map->events = [];

    return [
        'map' => $map,
        'skipped' => [
            'unknownFloor' => array_values(array_unique($unknownFloor)),
            'unknownType' => $unknownType,
            'danglingEdge' => $dangling,
            'crossFloorEdge' => $crossFloor,
        ],
    ];
}

/**
 * DB から配信用の地図を組み立てる。[km_app_map_snapshot_from_rows] に読ませるだけ。
 *
 * **読むのはここ、組み立ては向こう。** 組み立てを純粋関数に置いてあるので、
 * DB 無しで往復を検査できる。
 *
 * @return array{map: stdClass, skipped: array<string, mixed>}
 */
function km_app_map_from_web(PDO $pdo): array
{
    $nodes = $pdo->query(
        'SELECT id, uuid, floor_id, title, subtitle, occupant_name, note, use_wifi,
                type, type2, bssid, tx_power_at_one_meter, path_loss_exponent,
                transfer_group_id, x, y, z
           FROM km_map_nodes'
    )->fetchAll(PDO::FETCH_ASSOC);
    // 階段の上り口・下り口の向き(2026-10-22。別の表。無ければ足さない)
    $stairs = km_map_node_stairs_all($pdo);
    if ($stairs !== []) {
        foreach ($nodes as &$row) {
            $heading = $stairs[(string) ($row['uuid'] ?? '')] ?? null;
            if ($heading !== null) {
                $row['stair_up_heading'] = $heading['up'];
                $row['stair_down_heading'] = $heading['down'];
            }
        }
        unset($row);
    }

    $edges = $pdo->query(
        'SELECT from_node_id, to_node_id FROM km_map_edges'
    )->fetchAll(PDO::FETCH_ASSOC);

    /*
     * 指紋と平面図の配置は**表がまだ無い環境がある**(移行 SQL を流す前)。
     * 無いことを失敗にすると、**配信そのものが止まる。**
     */
    $fingerprints = km_app_map_select_optional(
        $pdo,
        'SELECT node_uuid, floor_id, x, y, rssi_json, altitude_meters,
                sample_count, updated_at_millis
           FROM km_map_fingerprints'
    );
    $overlays = km_app_map_select_optional(
        $pdo,
        'SELECT uuid, image_key, floor_id, x, y, scale, rotation_degrees,
                opacity, visible, locked
           FROM km_map_overlays'
    );

    $result = km_app_map_snapshot_from_rows($nodes, $edges, $fingerprints, $overlays);
    // 区画の色の指定と区画の印(2026-10-23。別の表。無ければ足さない)
    km_map_area_apply($result['map'], km_map_node_area_all($pdo));
    // 企画の番号(2026-10-23。別の表。無ければ足さない)
    km_map_projects_apply($result['map'], km_map_node_projects_all($pdo));
    /*
     * 扉の線(2026-12-06、段 33-2。lib/map-doors.php。色分けの画像から作り、Web が正本の別の表。無ければ足さない)。
     * 地点としては合成しない(アプリが自分で合成する。管理アプリが取り込んで地点にすると二重になる)。
     * **表示の設定より先に載せる**(建物の出入口を扉の uuid でも引くため。段 33-7)
     */
    require_once __DIR__ . '/map-doors.php';
    km_map_doors_apply_app($result['map'], km_map_doors_all($pdo));
    // 地点ごとの表示の設定(2026-11-23、段 7-3。lib/map-node-display.php。Web が正本の別の表。無ければ足さない)
    require_once __DIR__ . '/map-node-display.php';
    km_map_node_display_apply_app($result['map'], km_map_node_display_all($pdo));

    return $result;
}

/**
 * 表が無ければ空。**「まだ作っていない」と「読めなかった」を分ける。**
 *
 * @return array<int, array<string, mixed>>
 */
function km_app_map_select_optional(PDO $pdo, string $sql): array
{
    try {
        return $pdo->query($sql)->fetchAll(PDO::FETCH_ASSOC);
    } catch (PDOException $exception) {
        if (str_contains($exception->getMessage(), 'Base table or view not found')
            || str_contains($exception->getMessage(), '1146')) {
            return [];
        }
        throw $exception;
    }
}

/**
 * 突き合わせに使う項目。**取り込みが書き換える列と同じ顔ぶれ。**
 *
 * ここに挙げ忘れた列は「変わっていない」と数えられる ——
 * **画面には出ないが、適用すると変わる**という一番たちの悪い形になる。
 */
const KM_APP_MAP_COMPARED_COLUMNS = [
    'floor_id', 'name', 'title', 'subtitle', 'occupant_name', 'note', 'use_wifi',
    'type', 'type2', 'bssid', 'tx_power_at_one_meter', 'path_loss_exponent',
    'transfer_group_id', 'x', 'y', 'z',
];

/**
 * 2つの値が同じか。**型の違いで「変わった」と言わない。**
 *
 * DB の `decimal` は PDO が**文字列**で返す(`"514.27"`)。取り込み側は float。
 * `!==` で比べると**全件が「置き換わる」**になり、数字が意味を失う。
 */
function km_app_map_same_value(mixed $a, mixed $b): bool
{
    if ($a === null || $b === null || $a === '' || $b === '') {
        // 「無い」と「空」は同じ扱い。DB は null、書き出しは '' で来ることがある
        return ($a === null || $a === '') && ($b === null || $b === '');
    }
    if (is_numeric($a) && is_numeric($b)) {
        // 桁は列に合わせて丸めてから比べる(decimal(10,2))
        return abs((float) $a - (float) $b) < 0.005;
    }

    return (string) $a === (string) $b;
}

/**
 * いまの Web のノードと突き合わせて、**何が起きるか**を数える。
 *
 * **適用の前に必ずこれを見せる。** 地図の入れ替えは取り返しがつかない。
 *
 * @param array $converted km_app_map_to_web() の戻り
 * @param array<string, array<string, mixed>> $existing 現在の DB の中身(id => 行)
 * @return array{added:int, updated:int, unchanged:int, removed:int, occupantKept:int,
 *               occupantLost:array<int,string>, occupantCleared:array<int,string>,
 *               breakdown:list<array{kind:string, floor:string, type:string, count:int}>, removedNonRoad:int}
 */
function km_app_map_diff(array $converted, array $existing): array
{
    $newIds = array_column($converted['nodes'], 'id');
    $newIdSet = array_flip($newIds);

    $added = 0;
    $updated = 0;
    $unchanged = 0;
    /*
     * 内訳(2026-11-28、段 28-3)。足す・変わる・消える地点を**階と種類ごと**に数える。
     * 道ノードを消す取り込みで「消えるのは 1〜5F の road だけか」を、適用の前に確かめられるように
     */
    $breakdown = ['added' => [], 'updated' => [], 'removed' => []];
    $count = static function (string $kind, array $row) use (&$breakdown): void {
        $key = (string) ($row['floor_id'] ?? '') . "\t" . (string) ($row['type'] ?? '');
        $breakdown[$kind][$key] = ($breakdown[$kind][$key] ?? 0) + 1;
    };

    /*
     * **「変わらない」を数える。**
     *
     * 以前は「両方に在る = 置き換わる」としていたので、
     * 何も直していない書き出しを上げても「置き換わる地点 685」と出た。
     * **その数字を見ても、何が起きるのか分からない。**
     */
    foreach ($converted['nodes'] as $node) {
        $before = $existing[$node['id']] ?? null;
        if ($before === null) {
            $added++;
            $count('added', $node);
            continue;
        }

        $same = true;
        foreach (KM_APP_MAP_COMPARED_COLUMNS as $column) {
            // DB にまだ無い列は比べない(移行 SQL を流す前の環境)
            if (!array_key_exists($column, $before)) {
                continue;
            }
            if (!km_app_map_same_value($before[$column], $node[$column] ?? null)) {
                $same = false;
                break;
            }
        }
        if ($same) {
            $unchanged++;
        } else {
            $updated++;
            $count('updated', $node);
        }
    }

    $removed = 0;
    foreach ($existing as $id => $row) {
        if (!isset($newIdSet[$id])) {
            $removed++;
            $count('removed', $row);
        }
    }
    // 表に出す形: [{kind, floor, type, count}]。階・種類の順
    $breakdownRows = [];
    foreach ($breakdown as $kind => $keys) {
        ksort($keys, SORT_NATURAL);
        foreach ($keys as $key => $n) {
            [$floorId, $type] = explode("\t", (string) $key, 2);
            $breakdownRows[] = ['kind' => $kind, 'floor' => $floorId, 'type' => $type, 'count' => $n];
        }
    }
    // 消える地点のうち、道(road)でないもの。道ノードを消すだけのつもりなら 0 のはず(管理画面で赤く出す)
    $removedNonRoad = 0;
    foreach ($breakdown['removed'] as $key => $n) {
        if (explode("\t", (string) $key, 2)[1] !== 'road') {
            $removedNonRoad += $n;
        }
    }

    /** 上げた地図が持っている氏名の件数。 */
    $occupantKept = 0;
    foreach ($converted['nodes'] as $node) {
        if (($node['occupant_name'] ?? null) !== null) {
            $occupantKept++;
        }
    }

    /*
     * **上書きで消える氏名を、消える前に数える。**
     *
     * 取り込みは同じ ID の行を丸ごと置き換える。**氏名も置き換わる。**
     * 上げた地図に氏名が入っていなければ(来場者向けに氏名を抜いた書き出し、
     * 氏名を移す前の古い書き出し)、**その地点の氏名は黙って消える。**
     *
     * 消えるのは「無いものを消す」を選んだときだけではない ——
     * **残す設定でも、上書きされる分は消える。** ここを数えないと、
     * 画面は「置き換わる地点 685」としか言わず、氏名が消えたことは
     * 誰も気づかないまま配信まで進む。
     */
    $byId = [];
    foreach ($converted['nodes'] as $node) {
        $byId[$node['id']] = $node;
    }

    $occupantCleared = [];
    $occupantLost = [];
    foreach ($existing as $id => $row) {
        if (($row['occupant_name'] ?? null) === null) {
            continue;
        }
        if (!isset($newIdSet[$id])) {
            // 上げた地図に無い地点。**「消す」を選んだときだけ失われる**
            $occupantLost[] = (string) $row['name'];
            continue;
        }
        if (($byId[$id]['occupant_name'] ?? null) === null) {
            // 上げた地図にはあるが、氏名が入っていない。**上書きで消える**
            $occupantCleared[] = (string) $row['name'];
        }
    }

    return [
        'added' => $added,
        'updated' => $updated,
        'unchanged' => $unchanged,
        'removed' => $removed,
        'occupantKept' => $occupantKept,
        'occupantLost' => $occupantLost,
        'occupantCleared' => $occupantCleared,
        'breakdown' => $breakdownRows,
        'removedNonRoad' => $removedNonRoad,
    ];
}

// ------------------------------------------------- 取り込みの下見を 1 件ずつ(2026-12-04、段 29-3)
//
// 利用者「ノードの書き出したファイルを上げるときに何が変わるのか具体的に表示されるように」。
// km_app_map_diff() は数だけ。ここは**どの地点の何が、どう変わるか**を 1 行ずつ返す(管理画面「変わるところ(1 件ずつ)」)。
// 取り込みで丸ごと入れ替わる区画・扉(km_map_node_area)・階段の向き(km_map_node_stairs)・企画の番号(km_map_node_projects)も出す
// (それまでは下見に出ず、「変わらない地点」に数えられていた)。**氏名は値を出さない**(「変わる」「消える」とだけ書く)。

/** 下見の項目の名前(km_map_nodes の列) */
const KM_APP_MAP_DETAIL_LABELS = [
    'floor_id' => '階', 'name' => '表示名', 'title' => '名前', 'subtitle' => '副題', 'occupant_name' => '氏名',
    'note' => 'メモ', 'use_wifi' => 'Wi-Fi 測位', 'type' => '種類', 'type2' => '種類 2', 'bssid' => 'BSSID',
    'tx_power_at_one_meter' => '1 m の電波の強さ', 'path_loss_exponent' => '電波の減り方', 'transfer_group_id' => '乗り換えの組',
    'x' => '位置', 'y' => '位置', 'z' => '高さ',
];

/** 下見の行の上限(ブラウザが重くならないように。超えた分は数だけ出す) */
const KM_APP_MAP_DETAILS_LIMIT = 3000;

/** 区画の種類の言葉(km_map_node_area.area_kind) */
const KM_APP_MAP_AREA_KIND_LABELS = ['room' => '部屋', 'corridor' => '廊下', 'stairs' => '階段', 'building' => '建物', 'road' => '外の道', 'none' => '空白(灰・外は緑)'];   // none は段 30-2 から空白の色で塗る(アプリの AreaStyleEditor と同じ札)

/** 下見に出す階の名前(Web の階の id)。**純粋関数** */
function km_app_map_floor_label(string $floorId): string
{
    if ($floorId === 'outside') {
        return '外';
    }
    if (preg_match('/\A\d+\z/', $floorId) === 1) {
        return $floorId . 'F';
    }
    if (defined('KM_BUILDING_FLOORS')) {
        foreach (KM_BUILDING_FLOORS as $floor) {
            if (($floor['id'] ?? null) === $floorId) {
                return (string) $floor['label'];
            }
        }
    }
    return $floorId;
}

/** 下見の数(小数 2 桁まで・余計な 0 を付けない)。**純粋関数** */
function km_app_map_detail_number(mixed $value): string
{
    $text = number_format(round((float) $value, 2), 2, '.', '');
    return rtrim(rtrim($text, '0'), '.');
}

/** 下見の値の文字(km_map_nodes の列)。氏名は呼ぶ側で扱う。**純粋関数** */
function km_app_map_detail_value(string $column, mixed $value): string
{
    if ($value === null || $value === '') {
        return '(なし)';
    }
    switch ($column) {
        case 'floor_id':
            return km_app_map_floor_label((string) $value);
        case 'use_wifi':
            return ((int) $value) === 1 ? '使う' : '使わない';
        case 'bssid':
            return count(array_filter(array_map('trim', preg_split('/[,\s]+/', (string) $value) ?: []), static fn ($b) => $b !== '')) . ' 個';
        case 'tx_power_at_one_meter':
        case 'path_loss_exponent':
        case 'z':
            return km_app_map_detail_number($value);
        case 'note':
            $text = preg_replace('/\s+/u', ' ', trim((string) $value)) ?? '';
            return mb_strlen($text) > 40 ? mb_substr($text, 0, 40) . '…' : $text;
        default:
            return (string) $value;
    }
}

/** 区画の扉の文字(例「2 か所: (120, 40) 90°・(130, 80) 向きなし」)。**純粋関数** */
function km_app_map_detail_doors(?array $doors): string
{
    if ($doors === null || $doors === []) {
        return '(なし = 自動)';
    }
    $parts = array_map(static fn (array $d): string => '(' . km_app_map_detail_number($d[0]) . ', ' . km_app_map_detail_number($d[1]) . ') '
        . (isset($d[2]) ? (int) $d[2] . '°' : '向きなし'), $doors);
    return count($doors) . ' か所: ' . implode('・', $parts);
}

/** 区画の印の文字(位置・種類・色)。**純粋関数** */
function km_app_map_detail_marker(array $marker): string
{
    return '(' . km_app_map_detail_number($marker['x']) . ', ' . km_app_map_detail_number($marker['y']) . ')・'
        . (KM_APP_MAP_AREA_KIND_LABELS[$marker['kind'] ?? ''] ?? '種類は自動') . '・' . ($marker['color'] ?? '種類の色');
}

/**
 * 取り込むと**何が・どう**変わるかを 1 行ずつ。**純粋関数**(DB は呼ぶ側が読む)。
 *
 * @param array $converted km_app_map_to_web() の戻り
 * @param array<string, array<string, mixed>> $existing km_app_map_sync_existing() の戻り(id => 行)
 * @param array{edges?: list<array{0:string,1:string}>, area?: array, stairs?: array<string, array{up:?int, down:?int}>,
 *              projects?: array<string, list<string>>} $before 今の経路(両端の id)・区画(km_map_node_area_all)・階段の向き・企画の番号
 * @return array{rows: list<array{section:string, kind:string, id:string, floor:string, name:string, type:string, what:string, before:string, after:string}>,
 *               counts: list<array{section:string, what:string, count:int}>, truncated:int, extraOnly:int}
 *         kind は added(増える・入る)・updated(変わる)・removed(消える)。経路と地点の removed は「無いものを消す」を選んだときだけ
 */
function km_app_map_diff_details(array $converted, array $existing, array $before): array
{
    $rows = [];
    // id → 階・名前・種類(上げた地図を先に)
    $info = [];
    foreach ($existing as $id => $row) {
        $info[(string) $id] = ['floor' => km_app_map_floor_label((string) ($row['floor_id'] ?? '')), 'name' => (string) ($row['name'] ?? $id), 'type' => (string) ($row['type'] ?? '')];
    }
    $convertedById = [];
    foreach ($converted['nodes'] as $node) {
        $convertedById[$node['id']] = $node;
        $info[$node['id']] = ['floor' => km_app_map_floor_label((string) $node['floor_id']), 'name' => (string) $node['name'], 'type' => (string) $node['type']];
    }
    $infoForUuid = static function (string $uuid) use ($info): array {
        $id = km_app_map_node_id($uuid);
        return ['id' => $id] + ($info[$id] ?? ['floor' => '', 'name' => '(地図に無い地点 ' . substr($uuid, 0, 8) . ')', 'type' => '']);
    };
    $add = static function (string $section, string $kind, array $who, string $what, string $from, string $to) use (&$rows): void {
        $rows[] = ['section' => $section, 'kind' => $kind, 'id' => (string) ($who['id'] ?? ''), 'floor' => (string) ($who['floor'] ?? ''),
            'name' => (string) ($who['name'] ?? ''), 'type' => (string) ($who['type'] ?? ''), 'what' => $what, 'before' => $from, 'after' => $to];
    };
    $fieldKind = static fn (bool $hadBefore, bool $hasAfter): string => !$hadBefore ? 'added' : (!$hasAfter ? 'removed' : 'updated');
    $nodeIds = [];

    // ---- 地点
    foreach ($converted['nodes'] as $node) {
        $id = $node['id'];
        $who = ['id' => $id] + $info[$id];
        $old = $existing[$id] ?? null;
        if ($old === null) {
            $add('node', 'added', $who, '地点', '', $node['type'] . '・(' . km_app_map_detail_number($node['x']) . ', ' . km_app_map_detail_number($node['y']) . ')');
            $nodeIds[$id] = true;
            continue;
        }
        $differs = static fn (string $column): bool => array_key_exists($column, $old) && !km_app_map_same_value($old[$column], $node[$column] ?? null);
        $changed = false;
        if ($differs('x') || $differs('y')) {
            $ox = (float) ($old['x'] ?? 0);
            $oy = (float) ($old['y'] ?? 0);
            $moved = sqrt(($node['x'] - $ox) ** 2 + ($node['y'] - $oy) ** 2);
            $add('node', 'updated', $who, '位置', '(' . km_app_map_detail_number($ox) . ', ' . km_app_map_detail_number($oy) . ')',
                '(' . km_app_map_detail_number($node['x']) . ', ' . km_app_map_detail_number($node['y']) . ')・' . km_app_map_detail_number(round($moved, 1)) . ' 画素動く');
            $changed = true;
        }
        $nameParts = $differs('title') || $differs('subtitle');
        foreach (KM_APP_MAP_COMPARED_COLUMNS as $column) {
            if ($column === 'x' || $column === 'y' || !$differs($column) || ($column === 'name' && $nameParts)) {
                continue;
            }
            $changed = true;
            if ($column === 'occupant_name') {
                // **値は出さない**(公開しない名前。管理画面の下見でも、画面の写しから広がらないように)
                $after = $node['occupant_name'] ?? null;
                $add('node', 'updated', $who, '氏名', ($old['occupant_name'] ?? null) === null ? '(なし)' : '(あり)',
                    $after === null ? '(消える。既定では今の氏名を残す)' : (($old['occupant_name'] ?? null) === null ? '(入る)' : '(変わる)'));
                continue;
            }
            $add('node', 'updated', $who, KM_APP_MAP_DETAIL_LABELS[$column] ?? $column, km_app_map_detail_value($column, $old[$column]), km_app_map_detail_value($column, $node[$column] ?? null));
        }
        if ($changed) {
            $nodeIds[$id] = true;
        }
    }
    foreach ($existing as $id => $row) {
        if (!isset($convertedById[$id])) {
            $add('node', 'removed', ['id' => (string) $id] + $info[(string) $id], '地点', (string) ($row['type'] ?? ''), '(「無いものを消す」を選んだときだけ消える)');
            $nodeIds[(string) $id] = true;
        }
    }

    // ---- 経路(足りない分を足す。消すのは「無いものを消す」のときだけ)
    $edgeKey = static fn (string $a, string $b): string => $a < $b ? $a . '|' . $b : $b . '|' . $a;
    $edgeWho = static function (string $a, string $b) use ($info): array {
        $fa = $info[$a]['floor'] ?? '';
        $fb = $info[$b]['floor'] ?? '';
        return ['id' => $a, 'floor' => $fa === $fb ? $fa : $fa . '・' . $fb, 'name' => ($info[$a]['name'] ?? $a) . ' — ' . ($info[$b]['name'] ?? $b), 'type' => ''];
    };
    $oldEdges = [];
    foreach ($before['edges'] ?? [] as $edge) {
        $oldEdges[$edgeKey((string) $edge[0], (string) $edge[1])] = [(string) $edge[0], (string) $edge[1]];
    }
    $newEdges = [];
    foreach ($converted['edges'] as $edge) {
        $key = $edgeKey($edge['from'], $edge['to']);
        $newEdges[$key] = true;
        if (!isset($oldEdges[$key])) {
            $add('edge', 'added', $edgeWho($edge['from'], $edge['to']), '経路', '', 'つなぐ');
        }
    }
    foreach ($oldEdges as $key => [$a, $b]) {
        if (!isset($newEdges[$key])) {
            $add('edge', 'removed', $edgeWho($a, $b), '経路', 'つながっている', '(「無いものを消す」を選んだときだけ消える)');
        }
    }

    // ---- 区画・扉(表を丸ごと入れ替える。上げた地図に無い地点の指定も消える)
    $extraIds = [];
    $oldArea = $before['area']['overrides'] ?? [];
    $newArea = $converted['area']['overrides'] ?? [];
    $uuids = array_unique(array_merge(array_map('strval', array_keys($oldArea)), array_map('strval', array_keys($newArea))));
    sort($uuids);
    foreach ($uuids as $uuid) {
        $o = $oldArea[$uuid] ?? [];
        $n = $newArea[$uuid] ?? [];
        $who = $infoForUuid($uuid);
        $fields = [
            '区画の種類' => [$o['kind'] ?? null, $n['kind'] ?? null, static fn ($v) => KM_APP_MAP_AREA_KIND_LABELS[$v] ?? (string) $v],
            '区画の色' => [$o['color'] ?? null, $n['color'] ?? null, static fn ($v) => (string) $v],
            '区画の矢印の先' => [isset($o['pointX']) ? [$o['pointX'], $o['pointY']] : null, isset($n['pointX']) ? [$n['pointX'], $n['pointY']] : null,
                static fn ($v) => '(' . km_app_map_detail_number($v[0]) . ', ' . km_app_map_detail_number($v[1]) . ')'],
        ];
        foreach ($fields as $what => [$ov, $nv, $format]) {
            if ($ov == $nv) {
                continue;
            }
            $add('area', $fieldKind($ov !== null, $nv !== null), $who, $what, $ov === null ? '(なし = 自動)' : $format($ov), $nv === null ? '(なし = 自動)' : $format($nv));
            $extraIds[$who['id']] = true;
        }
        $od = $o['doors'] ?? null;
        $nd = $n['doors'] ?? null;
        if (km_app_map_detail_doors($od) !== km_app_map_detail_doors($nd)) {
            $add('area', $fieldKind($od !== null, $nd !== null), $who, '扉', km_app_map_detail_doors($od), km_app_map_detail_doors($nd));
            $extraIds[$who['id']] = true;
        }
        // 部屋の通り抜け(段 32-4)。false と null(自動)を取り違えないよう、上の == ではなく厳密に比べる
        $op = $o['passThrough'] ?? null;
        $np = $n['passThrough'] ?? null;
        if ($op !== $np) {
            $passText = static fn (?bool $v): string => $v === null ? '(なし = 自動)' : ($v ? '通れる' : '通れない');
            $add('area', $fieldKind($op !== null, $np !== null), $who, '通り抜け', $passText($op), $passText($np));
            $extraIds[$who['id']] = true;
        }
    }
    $markersBy = static function (array $markers): array {
        $by = [];
        foreach ($markers as $marker) {
            $by[(string) $marker['uuid']] = $marker;
        }
        return $by;
    };
    $oldMarkers = $markersBy($before['area']['markers'] ?? []);
    $newMarkers = $markersBy($converted['area']['markers'] ?? []);
    $markerWho = static fn (array $m, string $uuid): array => ['id' => '', 'floor' => km_app_map_floor_label(km_app_map_floor_id((string) $m['floor']) ?? (string) $m['floor']),
        'name' => '区画の印 ' . substr($uuid, 0, 8), 'type' => KM_MAP_AREA_MARKER_TYPE];
    $markerUuids = array_unique(array_merge(array_map('strval', array_keys($oldMarkers)), array_map('strval', array_keys($newMarkers))));
    sort($markerUuids);
    foreach ($markerUuids as $uuid) {
        $o = $oldMarkers[$uuid] ?? null;
        $n = $newMarkers[$uuid] ?? null;
        $ot = $o === null ? null : km_app_map_detail_marker($o) . '・' . ($o['floor'] ?? '');
        $nt = $n === null ? null : km_app_map_detail_marker($n) . '・' . ($n['floor'] ?? '');
        if ($ot === $nt) {
            continue;
        }
        $add('area', $fieldKind($o !== null, $n !== null), $markerWho($n ?? $o, $uuid), '区画の印', $o === null ? '' : km_app_map_detail_marker($o), $n === null ? '' : km_app_map_detail_marker($n));
    }

    // ---- 階段の向き(上げた地図の地点ごとに置き換える。階段でなければ消える)
    $heading = static fn (?int $v): string => $v === null ? '(なし)' : $v . '°';
    foreach ($converted['nodes'] as $node) {
        $uuid = (string) ($node['uuid'] ?? '');
        if ($uuid === '') {
            continue;
        }
        $isStairs = ($node['type'] ?? '') === 'stairs';
        $new = ['up' => $isStairs ? km_map_heading($node['stair_up_heading'] ?? null) : null, 'down' => $isStairs ? km_map_heading($node['stair_down_heading'] ?? null) : null];
        $old = $before['stairs'][$uuid] ?? ['up' => null, 'down' => null];
        foreach (['up' => '上り口の向き', 'down' => '下り口の向き'] as $key => $what) {
            if (($old[$key] ?? null) === $new[$key]) {
                continue;
            }
            $who = $infoForUuid($uuid);
            $add('stairs', $fieldKind(($old[$key] ?? null) !== null, $new[$key] !== null), $who, $what, $heading($old[$key] ?? null), $heading($new[$key]));
            $extraIds[$who['id']] = true;
        }
    }

    // ---- 企画の番号(表を丸ごと入れ替える)
    $oldProjects = $before['projects'] ?? [];
    $newProjects = $converted['projects'] ?? [];
    $projectUuids = array_unique(array_merge(array_map('strval', array_keys($oldProjects)), array_map('strval', array_keys($newProjects))));
    sort($projectUuids);
    foreach ($projectUuids as $uuid) {
        $o = array_values($oldProjects[$uuid] ?? []);
        $n = array_values($newProjects[$uuid] ?? []);
        if ($o === $n) {
            continue;
        }
        $who = $infoForUuid($uuid);
        $add('project', $fieldKind($o !== [], $n !== []), $who, '企画の番号', $o === [] ? '(なし)' : implode('・', $o), $n === [] ? '(なし)' : implode('・', $n));
        $extraIds[$who['id']] = true;
    }

    // 区画・扉・階段・企画だけが変わる地点(地点の列は変わらない。km_app_map_diff では「変わらない」に数えられる)
    $extraOnly = 0;
    foreach (array_keys($extraIds) as $id) {
        if (!isset($nodeIds[(string) $id]) && isset($existing[(string) $id], $convertedById[(string) $id])) {
            $extraOnly++;
        }
    }

    $order = ['node' => 0, 'edge' => 1, 'area' => 2, 'stairs' => 3, 'project' => 4];
    usort($rows, static fn (array $a, array $b): int => [$order[$a['section']], $a['floor'], $a['name'], $a['what']] <=> [$order[$b['section']], $b['floor'], $b['name'], $b['what']]);
    $counts = [];
    foreach ($rows as $row) {
        $key = $row['section'] . "\t" . $row['what'];
        $counts[$key] = ($counts[$key] ?? 0) + 1;
    }
    $countRows = [];
    foreach ($counts as $key => $n) {
        [$section, $what] = explode("\t", (string) $key, 2);
        $countRows[] = ['section' => $section, 'what' => $what, 'count' => $n];
    }
    $truncated = max(0, count($rows) - KM_APP_MAP_DETAILS_LIMIT);

    return ['rows' => array_slice($rows, 0, KM_APP_MAP_DETAILS_LIMIT), 'counts' => $countRows, 'truncated' => $truncated, 'extraOnly' => $extraOnly];
}

// ------------------------------------------------- Web のイベント → アプリの地図
//
// 地図(ノード・線)も イベント(会期・通行止め・臨時の地点)も **Website の DB が正本**。
// 2026-09-02 の分担では「地図はアプリが正本・イベントだけ Web」だったが、2026-09-03 から地図も Web の DB に移した
// (lib/app-map-publish.php・admin/map-editor.php。アプリは配信で受け取る)。2026-11-23 に古い注記を直した(地図の検証・段 6)。
// ここは配信の形(アプリの地図)へイベントを差し込む所。
//
// 配信のたびに Web のイベントを地図へ差し込む。**配信時に1回だけ**なので、
// 配信の経路(api/app-map.php)に DB がぶら下がらない ——
// あそこが DB に依存すると、**DB が落ちた日に地図そのものが配れなくなる。**

/** 臨時の地点の種別。Web の値 → アプリで表示する言葉(ノードの種類2)。 */
const KM_APP_MAP_POI_CATEGORY_LABELS = [
    'food' => '模擬店',
    'exhibit' => '展示',
    'experience' => '体験',
    'rest' => '休憩',
    'reception' => '受付',
    'firstaid' => '救護',
    'toilet' => 'トイレ',
    'stage' => 'ステージ',
    'other' => '',
];

/** 差し込んだイベントの UUID。**固定でよい。** 中身が変わっても指し先は同じ。 */
const KM_APP_MAP_WEB_EVENT_UUID = 'web-overlay';

/**
 * `km_map_event_overlay()` の重ね合わせを、アプリの `MapEvent` 1件へ変換する。
 *
 * ## なぜ1件にまとめるのか
 *
 * Website は**同時に複数のイベントを重ねられる**(工事の通行止めの最中に高専祭が来る)。
 * 一方アプリが適用するのは `activeEventUuid` の**1件だけ**。
 * 重ね合わせた結果がまさに「いま効いている規制」なので、それを1件として渡す。
 *
 * ## 会期の終わりは「一番早いもの」に合わせる
 *
 * まとめると、個々のイベントの会期は失われる。**遅い方に合わせない** ——
 * 終わった通行止めが残り続けると、通れる道を「通れません」と言い続けることになる。
 * 早い方で切れば、**その時点でこの重ね合わせは古い**という意味になり、
 * 管理画面の配信欄に「会期は終了しています」と出る(そこで配信し直す)。
 *
 * 終わりが決まっていないイベント(長期の工事)しか無ければ、期限なしにする。
 *
 * ## 対応づけられなかったものは数えて返す
 *
 * **黙って落とさない。** ノードを作り直すと Web 側の通行止めの指定が静かに外れる。
 *
 * ## 会期の始まりは渡された分だけ入れる(2026-10-24)
 *
 * 以前はいつも null(= もう始まっている)にしていた。「Website 側で有効と判定されたものだけが来る」前提だったが、
 * **配信は焼き付けた写し**なので、会期の前に配信すると端末には何も入らなかった(利用者の指摘
 * 「一般向けアプリでイベントが丸ごと効いていない」)。[km_map_event_overlay_for_app] が「次に効く会期」を
 * 選んで始まりを渡してくるので、そのときは入れる —— アプリはその時刻から自分で効かせる([activeMapEvent])。
 *
 * @param array $overlay km_map_event_overlay() の戻り値
 * @param stdClass $map 配信する地図(アプリの MapDataSnapshot)
 * @param ?string $startsAt 会期の始まり(まだ始まっていない会期のときだけ。DB の DATETIME の文字列)
 * @return array{events:array<int,array>, activeEventUuid:?string, skipped:array}
 */
function km_app_map_events_from_web(array $overlay, stdClass $map, ?string $startsAt = null): array
{
    $skipped = [
        'unknownNode' => 0,
        'edgeAcrossFloors' => 0,
        'unknownFloor' => [],
    ];

    $webEvents = is_array($overlay['events'] ?? null) ? $overlay['events'] : [];
    if ($webEvents === []) {
        return ['events' => [], 'activeEventUuid' => null, 'skipped' => $skipped];
    }

    /*
     * 32文字の ID から UUID へ戻す対応表。**地図そのものから作る。**
     * ハイフンの位置で機械的に戻す手もあるが、それでは
     * 「その UUID が本当にこの地図に在るか」が分からない。
     */
    $byShortId = [];
    foreach (($map->nodes ?? []) as $node) {
        if (!($node instanceof stdClass)) {
            continue;
        }
        $uuid = (string) ($node->uuid ?? '');
        if ($uuid === '') {
            continue;
        }
        $byShortId[km_app_map_node_id($uuid)] = [
            'uuid' => $uuid,
            'floor' => (string) ($node->floor ?? ''),
        ];
    }

    // --- 通行止め(ノード) ---
    $closedNodeUuids = [];
    // 理由(2026-11-02。アプリの地点の詳細にも Website と同じ「立入禁止 + 理由」を出す。理由の無いものは入れない)
    $closureReasons = [];
    foreach (($overlay['closedNodes'] ?? []) as $shortId => $reason) {
        $found = $byShortId[(string) $shortId] ?? null;
        if ($found === null) {
            $skipped['unknownNode']++;
            continue;
        }
        $closedNodeUuids[$found['uuid']] = true;
        if (is_string($reason) && trim($reason) !== '') {
            $closureReasons[$found['uuid']] = trim($reason);
        }
    }

    /*
     * --- 通行止め(線) ---
     *
     * overlay は**両方向を持っている**(向きが保証されないため、あちらは
     * わざと2本入れている)。アプリのキーは無向なので畳む。
     *
     * **数える前に畳む。** 畳まずに数えると、対応づけられなかった線が
     * すべて2件に見える —— 「2本落ちた」と報告されて、実際は1本という形になる。
     */
    $edgePairs = [];
    foreach (array_keys($overlay['closedEdges'] ?? []) as $edgeKey) {
        $parts = explode("\t", (string) $edgeKey);
        if (count($parts) !== 2) {
            continue;
        }
        sort($parts);
        $edgePairs[$parts[0] . "\t" . $parts[1]] = $parts;
    }

    $closedLineKeys = [];
    foreach ($edgePairs as $parts) {
        $from = $byShortId[$parts[0]] ?? null;
        $to = $byShortId[$parts[1]] ?? null;
        if ($from === null || $to === null) {
            $skipped['unknownNode']++;
            continue;
        }
        if ($from['floor'] !== $to['floor']) {
            // 階をまたぐ線はアプリのキーに階が1つしか入らない。**作らずに数える**
            $skipped['edgeAcrossFloors']++;
            continue;
        }
        $endpoints = [$from['uuid'], $to['uuid']];
        sort($endpoints);
        $closedLineKeys[$from['floor'] . ':' . $endpoints[0] . ':' . $endpoints[1]] = true;
    }

    // --- 臨時の名前・出さない地点(2026-10-23。アプリの nameOverrides / hiddenNodeUuids) ---
    $nameOverrides = [];
    foreach (($overlay['aliases'] ?? []) as $shortId => $alias) {
        $found = $byShortId[(string) $shortId] ?? null;
        if ($found === null) {
            $skipped['unknownNode']++;
            continue;
        }
        $nameOverrides[$found['uuid']] = (string) $alias;
    }
    $hiddenNodeUuids = [];
    foreach (array_keys($overlay['hiddenNodes'] ?? []) as $shortId) {
        $found = $byShortId[(string) $shortId] ?? null;
        if ($found === null) {
            $skipped['unknownNode']++;
            continue;
        }
        $hiddenNodeUuids[$found['uuid']] = true;
    }

    // --- 臨時の地点 ---
    $places = [];
    $placeLinks = [];
    foreach (($overlay['pois'] ?? []) as $poi) {
        if (!is_array($poi)) {
            continue;
        }
        $appFloor = km_app_map_app_floor((string) ($poi['floor'] ?? ''));
        if ($appFloor === null) {
            $skipped['unknownFloor'][] = (string) ($poi['floor'] ?? '');
            continue;
        }
        $category = (string) ($poi['category'] ?? 'other');
        $placeUuid = 'web-poi-' . (int) ($poi['id'] ?? 0);
        // 案内先(つなぎ先)はアプリの「一時地点を道へつなぐ線」になる(2026-10-23。同じ階のときだけ)
        $anchor = $byShortId[(string) ($poi['anchorNodeId'] ?? '')] ?? null;
        if ($anchor !== null && $anchor['floor'] === $appFloor) {
            $placeLinks[] = ['placeUuid' => $placeUuid, 'nodeUuid' => $anchor['uuid']];
        }
        $places[] = [
            // ノードの UUID とぶつからない形にする。ぶつかると描画も経路も壊れる
            'uuid' => $placeUuid,
            'name' => (string) ($poi['name'] ?? ''),
            'floor' => $appFloor,
            'x' => (float) ($poi['x'] ?? 0),
            // Web → アプリも同じ反転(この関数は自分自身が逆関数)
            'y' => km_app_map_flip_y((float) ($poi['y'] ?? 0), km_app_map_floor_height($appFloor)),
            'category' => KM_APP_MAP_POI_CATEGORY_LABELS[$category] ?? '',
            'note' => (string) ($poi['note'] ?? ''),
            // Website 側に「スタッフ限定」の列が無い。**勝手に隠さない**
            'staffOnly' => false,
        ];
    }

    // --- 会期 ---
    $startAtMillis = null;
    if (is_string($startsAt) && trim($startsAt) !== '') {
        $parsedStart = strtotime($startsAt);
        if ($parsedStart !== false) {
            $startAtMillis = $parsedStart * 1000;
        }
    }
    $endAtMillis = null;
    foreach ($webEvents as $event) {
        $endsAt = $event['endsAt'] ?? null;
        if (!is_string($endsAt) || trim($endsAt) === '') {
            continue;
        }
        $parsed = strtotime($endsAt);
        if ($parsed === false) {
            continue;
        }
        $millis = $parsed * 1000;
        if ($endAtMillis === null || $millis < $endAtMillis) {
            $endAtMillis = $millis;
        }
    }

    $names = [];
    foreach ($webEvents as $event) {
        $name = trim((string) ($event['name'] ?? ''));
        if ($name !== '') {
            $names[] = $name;
        }
    }

    $appEvent = [
        'uuid' => KM_APP_MAP_WEB_EVENT_UUID,
        'name' => $names === [] ? 'イベント' : implode(' / ', $names),
        'note' => '',
        /*
         * 開始。**いま有効な会期なら入れない**(Website 側で判定済み。入れると同じ判定を 2 度することになり、
         * 時計のずれで食い違う)。**まだ始まっていない会期を焼いたときだけ入れる**(2026-10-24) ——
         * 入れないと、配信した瞬間から通行止めと臨時の地点が効いてしまう
         */
        'startAtMillis' => $startAtMillis,
        'endAtMillis' => $endAtMillis,
        'closedLineKeys' => array_keys($closedLineKeys),
        'closedNodeUuids' => array_keys($closedNodeUuids),
        'closureReasons' => (object) $closureReasons,
        // Website 側に「階ごとの立入禁止」が無い。線とノードで表す
        'closedFloors' => [],
        'places' => $places,
        // 2026-10-23: 名前の上書き・出さない地点・イベントの地点だけ・一時地点の接続もアプリへ渡す
        'nameOverrides' => (object) $nameOverrides,
        'hiddenNodeUuids' => array_keys($hiddenNodeUuids),
        'onlyEventNodes' => (bool) ($overlay['onlyEventNodes'] ?? true),
        'placeLinks' => $placeLinks,
    ];

    return [
        'events' => [$appEvent],
        'activeEventUuid' => KM_APP_MAP_WEB_EVENT_UUID,
        'skipped' => $skipped,
    ];
}

/**
 * 企画の番号のポスターの見出しを、アプリのイベントの臨時の名前(nameOverrides)に入れる(2026-11-01、利用者
 * 「アプリ側でも、上書きした部屋の名前(第二実習室 → Let's play Densan!)に」)。**純粋関数**。
 *
 * Website はイベント中、企画の番号がある地点の札に番号のポスターの見出しを出す(Main/app.js の projectDisplayFor。
 * ポスターは臨時の名前より先)。アプリは地点のポスターを開くまで知らないので、配信のときに名前として焼く。
 * イベントが無ければ何もしない(Website も普段は部屋の名前のまま)。
 *
 * @param array<int, array> $events km_app_map_events_from_web() の events
 * @param array<string, list<string>> $titlesByProject 企画の番号 → 出しているポスターの見出し
 * @return array<int, array>
 */
function km_app_map_poster_names(array $events, stdClass $map, array $titlesByProject): array
{
    if ($events === [] || $titlesByProject === []) {
        return $events;
    }
    $names = [];
    foreach (($map->nodes ?? []) as $node) {
        $uuid = $node instanceof stdClass ? (string) ($node->uuid ?? '') : '';
        if ($uuid === '') {
            continue;
        }
        $titles = [];
        foreach (km_map_project_numbers($node->projectNumbers ?? null) as $number) {
            foreach ($titlesByProject[$number] ?? [] as $title) {
                $titles[] = $title;
            }
        }
        if ($titles !== []) {
            $names[$uuid] = implode('・', array_values(array_unique($titles)));
        }
    }
    if ($names === []) {
        return $events;
    }
    foreach ($events as $index => $event) {
        // ポスターの見出しが臨時の名前より先(Website と同じ)
        $events[$index]['nameOverrides'] = (object) array_merge((array) ($event['nameOverrides'] ?? []), $names);
    }
    return $events;
}

/**
 * 変換したイベントを地図へ差し込む。**引数を書き換える。**
 *
 * アプリ側で作ったイベントは**残さない**。混ざると、どちらが効いているのか
 * 分からなくなる —— イベントは Website が正本だと決めたので、そこで揃える。
 * (アプリの編集画面は残してある。会場で1つ足したい場面のため)
 */
function km_app_map_replace_events(stdClass $map, array $events): void
{
    $map->events = $events;
}
