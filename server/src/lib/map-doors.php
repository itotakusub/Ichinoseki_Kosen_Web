<?php

declare(strict_types=1);

/**
 * 扉の一覧(2026-12-06、段 33-2)。
 *
 * - **正本は利用者の色分けの画像の入口の印**(オレンジの短い印)。管理画面「通路の網」で、その画像を選んで網を作るときに読む。
 *   画像はサーバーに置かない(利用者の決め 12-06)。扉を直すときは GIMP で印を直し、網を作り直す
 * - 表 km_map_doors に階ごと。書くのは網を置くとき(lib/auto-paths.php の km_auto_paths_save。その階を丸ごと置き換える)と、
 *   扉の一覧で名前・接続 ID を直すとき(段 33-4)。**管理アプリの地図の取り込みはこの表を触らない**
 * - uuid は 32 桁の 16 進(地点の id と同じ形)。出入口ノードから移した扉は、その地点の id を引き継ぐ
 *   (「ここ」QR・読み・別名・英語の名前・URL・建物ごとに選んだ出入口が切れない)。英語の名前は km_english_names(地点と同じ id)
 * - 座標は Web の地図と同じ(y は上向き)。線は壁の上の線分で、長さが扉の幅
 * - 種類: room(部屋↔歩ける)・inter(部屋↔部屋)・ante(前室)・gate(歩ける↔歩ける。エレベーターの扉も)・
 *   exit(外へ出る扉と、外の図の建物の入口。**乗り継ぎに使う**)
 * - 公開の地図(lib/map-data.php)とアプリへ配る地図は、外へ出る扉と名前のある扉を **type entrance の地点として合成する**。
 *   経路の乗り継ぎ(Main/dijkstra.js の pairUp('entrance')・アプリの routeEntranceTransferKey)が、そのまま接続 ID で組にする
 */

const KM_MAP_DOORS_TABLE = 'km_map_doors';
const KM_MAP_DOORS_KINDS = ['room', 'inter', 'ante', 'gate', 'exit'];
/** 1 つの階の扉の数の上限(本番の色分けの画像で 1F が 113) */
const KM_MAP_DOORS_MAX = 2000;
const KM_MAP_DOOR_NAME_MAX = 255;
/** 接続 ID の長さ(km_map_nodes.transfer_group_id と同じ) */
const KM_MAP_DOOR_TRANSFER_MAX = 64;
const KM_MAP_DOOR_MAX_COORD = 100000.0;
/** 名前の無い外へ出る扉を地点にするときの名前(本番の出入口ノードと同じ) */
const KM_MAP_DOOR_DEFAULT_ENTRANCE_NAME = '出入り口';

/** 表を作る(網を置くとき・扉の一覧を直すときだけ。公開の地図が読むときは作らない) */
function km_map_doors_ensure_table(PDO $pdo): void
{
    $pdo->exec(<<<'SQL'
        CREATE TABLE IF NOT EXISTS km_map_doors (
            uuid CHAR(32) NOT NULL PRIMARY KEY,
            floor_id VARCHAR(64) NOT NULL,
            x1 DOUBLE NOT NULL,
            y1 DOUBLE NOT NULL,
            x2 DOUBLE NOT NULL,
            y2 DOUBLE NOT NULL,
            kind VARCHAR(8) NOT NULL,
            name VARCHAR(255) NULL,
            transfer_group_id VARCHAR(64) NULL,
            updated_at DATETIME NOT NULL
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
        SQL);
}

/** 32 桁の 16 進か(地点の id と同じ形)。**純粋関数** */
function km_map_door_id_valid(mixed $value): bool
{
    return is_string($value) && preg_match('/\A[0-9a-f]{32}\z/', $value) === 1;
}

/** 名前・接続 ID を整える(制御文字を落とし、前後の空白を落とし、長さを切る)。空なら null。**純粋関数** */
function km_map_door_text(mixed $value, int $max): ?string
{
    if ($value === null) {
        return null;
    }
    if (!is_string($value)) {
        throw new InvalidArgumentException('扉の名前か接続 ID の形が違います。');
    }
    $text = trim((string) preg_replace('/[\x00-\x1F\x7F]+/u', ' ', $value));
    $text = (string) preg_replace('/\A[\s　]+|[\s　]+\z/u', '', $text);
    $text = mb_substr($text, 0, $max);
    return $text === '' ? null : $text;
}

/** 座標(有限・範囲の中)。小数 1 桁にそろえる。**純粋関数** */
function km_map_door_coord(mixed $value): float
{
    if (!is_int($value) && !is_float($value)) {
        throw new InvalidArgumentException('扉の座標の形が違います。');
    }
    $value = (float) $value;
    if (!is_finite($value) || abs($value) > KM_MAP_DOOR_MAX_COORD) {
        throw new InvalidArgumentException('扉の座標が範囲の外です。');
    }
    return round($value, 1);
}

/**
 * 管理画面が送る 1 つの階の扉の一覧を検めてそろえる。形が違うものは断る(InvalidArgumentException)。**純粋関数**
 *
 * 1 件の形: {uuid, x1, y1, x2, y2, kind, name?, transferGroupId?}。uuid の重なり・長さ 0 の線は断る
 *
 * @return list<array{uuid:string, floor:string, x1:float, y1:float, x2:float, y2:float, kind:string, name:?string, transferGroupId:?string}>
 */
function km_map_doors_normalize(string $floorId, mixed $list): array
{
    if (!is_array($list) || !array_is_list($list)) {
        throw new InvalidArgumentException('扉の一覧の形が違います。');
    }
    if (count($list) > KM_MAP_DOORS_MAX) {
        throw new InvalidArgumentException('扉が多すぎます(1 つの階に ' . KM_MAP_DOORS_MAX . ' まで)。');
    }
    $rows = [];
    $seen = [];
    foreach ($list as $door) {
        if (!is_array($door) || !km_map_door_id_valid($door['uuid'] ?? null) || !in_array($door['kind'] ?? null, KM_MAP_DOORS_KINDS, true)) {
            throw new InvalidArgumentException('扉の形が違います(uuid か種類)。');
        }
        $uuid = (string) $door['uuid'];
        if (isset($seen[$uuid])) {
            throw new InvalidArgumentException('同じ uuid の扉が 2 つあります。');
        }
        $seen[$uuid] = true;
        $row = [
            'uuid' => $uuid,
            'floor' => $floorId,
            'x1' => km_map_door_coord($door['x1'] ?? null),
            'y1' => km_map_door_coord($door['y1'] ?? null),
            'x2' => km_map_door_coord($door['x2'] ?? null),
            'y2' => km_map_door_coord($door['y2'] ?? null),
            'kind' => (string) $door['kind'],
            'name' => km_map_door_text($door['name'] ?? null, KM_MAP_DOOR_NAME_MAX),
            'transferGroupId' => km_map_door_text($door['transferGroupId'] ?? null, KM_MAP_DOOR_TRANSFER_MAX),
        ];
        if ($row['x1'] === $row['x2'] && $row['y1'] === $row['y2']) {
            throw new InvalidArgumentException('扉の線の長さが 0 です。');
        }
        $rows[] = $row;
    }
    return $rows;
}

/**
 * 全部の扉を階ごとに。表が無い・読めなければ空(地図を止めない)。形の崩れた行は飛ばす
 *
 * @return array<string, list<array{uuid:string, floor:string, x1:float, y1:float, x2:float, y2:float, kind:string, name:?string, transferGroupId:?string}>>
 */
function km_map_doors_all(PDO $pdo): array
{
    try {
        $rows = $pdo->query('SELECT uuid, floor_id, x1, y1, x2, y2, kind, name, transfer_group_id FROM km_map_doors ORDER BY floor_id, uuid')->fetchAll(PDO::FETCH_ASSOC);
    } catch (Throwable) {
        // まだ一度も置いていない(表が無い)
        return [];
    }
    $byFloor = [];
    foreach ($rows as $row) {
        $uuid = (string) $row['uuid'];
        $kind = (string) $row['kind'];
        if (!km_map_door_id_valid($uuid) || !in_array($kind, KM_MAP_DOORS_KINDS, true)) {
            continue;
        }
        $floor = (string) $row['floor_id'];
        $name = $row['name'] === null ? null : (string) $row['name'];
        $transfer = $row['transfer_group_id'] === null ? null : (string) $row['transfer_group_id'];
        $byFloor[$floor][] = [
            'uuid' => $uuid, 'floor' => $floor,
            'x1' => (float) $row['x1'], 'y1' => (float) $row['y1'], 'x2' => (float) $row['x2'], 'y2' => (float) $row['y2'],
            'kind' => $kind, 'name' => $name === '' ? null : $name, 'transferGroupId' => $transfer === '' ? null : $transfer,
        ];
    }
    return $byFloor;
}

/** その階の扉を丸ごと置き換える。表は呼ぶ側が作り、取引も呼ぶ側が持つ(網と一緒に書く) */
function km_map_doors_replace_floor(PDO $pdo, string $floorId, array $rows, string $at): void
{
    $pdo->prepare('DELETE FROM km_map_doors WHERE floor_id = ?')->execute([$floorId]);
    $insert = $pdo->prepare(
        'INSERT INTO km_map_doors (uuid, floor_id, x1, y1, x2, y2, kind, name, transfer_group_id, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
    );
    foreach ($rows as $row) {
        $insert->execute([
            $row['uuid'], $floorId, $row['x1'], $row['y1'], $row['x2'], $row['y2'], $row['kind'], $row['name'], $row['transferGroupId'], $at,
        ]);
    }
}

/**
 * 扉の一覧で直す値を検めてそろえる(段 33-4。管理画面「通路の網」の扉の一覧と乗り継ぎの組の案)。**純粋関数**
 *
 * 1 件の形: {floor, uuid, name?, nameEn?, transferGroupId?}。在るキーだけ直す(無いキーは今のまま)。空の文字は null(消す)。
 * 同じ扉が 2 回・形が違う・多すぎるものは断る
 *
 * @return list<array{floor:string, uuid:string, set:array<string, ?string>, nameEn?:string}>
 */
function km_map_doors_edits_normalize(mixed $edits): array
{
    if (!is_array($edits) || !array_is_list($edits) || $edits === []) {
        throw new InvalidArgumentException('直す扉の形が違います。');
    }
    if (count($edits) > KM_MAP_DOORS_MAX) {
        throw new InvalidArgumentException('直す扉が多すぎます(' . KM_MAP_DOORS_MAX . ' まで)。');
    }
    $out = [];
    $seen = [];
    foreach ($edits as $edit) {
        if (!is_array($edit) || !km_map_door_id_valid($edit['uuid'] ?? null) || !is_string($edit['floor'] ?? null)
            || $edit['floor'] === '' || strlen($edit['floor']) > 64) {
            throw new InvalidArgumentException('直す扉の形が違います(階か uuid)。');
        }
        $key = $edit['floor'] . '/' . $edit['uuid'];
        if (isset($seen[$key])) {
            throw new InvalidArgumentException('同じ扉が 2 回あります。');
        }
        $seen[$key] = true;
        $item = ['floor' => $edit['floor'], 'uuid' => (string) $edit['uuid'], 'set' => []];
        if (array_key_exists('name', $edit)) {
            $item['set']['name'] = km_map_door_text($edit['name'], KM_MAP_DOOR_NAME_MAX);
        }
        if (array_key_exists('transferGroupId', $edit)) {
            $item['set']['transfer_group_id'] = km_map_door_text($edit['transferGroupId'], KM_MAP_DOOR_TRANSFER_MAX);
        }
        if (array_key_exists('nameEn', $edit)) {
            if ($edit['nameEn'] !== null && !is_string($edit['nameEn'])) {
                throw new InvalidArgumentException('扉の英語の名前の形が違います。');
            }
            $item['nameEn'] = (string) $edit['nameEn'];
        }
        if ($item['set'] === [] && !isset($item['nameEn'])) {
            throw new InvalidArgumentException('直す値がありません。');
        }
        $out[] = $item;
    }
    return $out;
}

/**
 * 扉の名前・接続 ID・英語の名前を直す(段 33-4)。**置いてある扉だけ**(無い扉が 1 つでもあれば何も直さずに断る)。
 * 英語の名前は地点と同じ表(km_english_names の node。扉の uuid で引く)。返すのは直した扉の数
 */
function km_map_doors_edit(PDO $pdo, mixed $edits, ?int $now = null): int
{
    require_once __DIR__ . '/english-names.php';
    $items = km_map_doors_edits_normalize($edits);
    $at = date('Y-m-d H:i:s', $now ?? time());
    // 表を作るのは取引の前(MySQL の CREATE TABLE は取引を勝手に閉じる)
    km_map_doors_ensure_table($pdo);
    km_english_names_ensure_table($pdo);
    $exists = $pdo->prepare('SELECT COUNT(*) FROM km_map_doors WHERE uuid = ? AND floor_id = ?');
    $pdo->beginTransaction();
    try {
        foreach ($items as $item) {
            $exists->execute([$item['uuid'], $item['floor']]);
            if ((int) $exists->fetchColumn() !== 1) {
                throw new InvalidArgumentException('その扉は置いてありません。ページを読み込み直してください。');
            }
            if ($item['set'] !== []) {
                // 列の名前は km_map_doors_edits_normalize が決めたもの(name・transfer_group_id)だけ
                $columns = implode(', ', array_map(static fn (string $c): string => $c . ' = ?', array_keys($item['set'])));
                $pdo->prepare('UPDATE km_map_doors SET ' . $columns . ', updated_at = ? WHERE uuid = ? AND floor_id = ?')
                    ->execute(array_merge(array_values($item['set']), [$at, $item['uuid'], $item['floor']]));
            }
            if (isset($item['nameEn'])) {
                km_english_name_save($pdo, 'node', $item['uuid'], $item['nameEn']);
            }
        }
        $pdo->commit();
    } catch (Throwable $exception) {
        $pdo->rollBack();
        throw $exception;
    }
    return count($items);
}

/** 扉の線の真ん中。**純粋関数** @return array{0:float, 1:float} */
function km_map_door_center(array $door): array
{
    return [round(($door['x1'] + $door['x2']) / 2, 1), round(($door['y1'] + $door['y2']) / 2, 1)];
}

/** 32 桁の id を、ハイフン付きの uuid に。**純粋関数** */
function km_map_door_dashed_uuid(string $id): string
{
    return substr($id, 0, 8) . '-' . substr($id, 8, 4) . '-' . substr($id, 12, 4) . '-' . substr($id, 16, 4) . '-' . substr($id, 20);
}

/** 地点として合成する扉か(外へ出る扉と、名前のある扉)。**純粋関数** */
function km_map_door_is_entrance(array $door): bool
{
    return $door['kind'] === 'exit' || $door['name'] !== null;
}

/**
 * 公開の地図の地点の行(km_map_data が km_map_nodes から読んだ形)に、扉から合成した出入口を混ぜる。**純粋関数**
 *
 * - 合成するのは外へ出る扉と名前のある扉。種類は entrance・位置は扉の線の真ん中・名前は扉の名前(無ければ「出入り口」)・接続 ID は扉のもの
 * - **同じ id の地点があれば、その行を扉の値で置き換える**(出入口ノードから移した扉。移しの間の二重を防ぐ。
 *   ほかの列(メモ・副題など)はその行のまま)
 * - 列は読んだ列にそろえる($columns。在る列だけ足す。uuid はハイフン付き)
 *
 * @param list<array<string, mixed>> $rows
 * @param array<string, list<array<string, mixed>>> $doorsByFloor km_map_doors_all の結果
 * @param list<string> $columns 行に在る列の名前(title・subtitle・type2・note・transferGroupId・uuid のうち読んだもの)
 * @return list<array<string, mixed>>
 */
function km_map_doors_merge_node_rows(array $rows, array $doorsByFloor, array $columns): array
{
    $doors = [];
    foreach ($doorsByFloor as $list) {
        foreach ($list as $door) {
            if (km_map_door_is_entrance($door)) {
                $doors[$door['uuid']] = $door;
            }
        }
    }
    if ($doors === []) {
        return $rows;
    }
    $apply = static function (array $row, array $door) use ($columns): array {
        [$x, $y] = km_map_door_center($door);
        $name = $door['name'] ?? null;
        $row['floor'] = $door['floor'];
        $row['type'] = 'entrance';
        $row['x'] = $x;
        $row['y'] = $y;
        if ($name !== null || !isset($row['name']) || (string) $row['name'] === '') {
            $row['name'] = $name ?? KM_MAP_DOOR_DEFAULT_ENTRANCE_NAME;
        }
        if (in_array('title', $columns, true) && ($name !== null || !isset($row['title']) || (string) $row['title'] === '')) {
            $row['title'] = $name ?? KM_MAP_DOOR_DEFAULT_ENTRANCE_NAME;
        }
        if (in_array('transferGroupId', $columns, true)) {
            $row['transferGroupId'] = $door['transferGroupId'];
        }
        if (in_array('uuid', $columns, true)) {
            $row['uuid'] = km_map_door_dashed_uuid($door['uuid']);
        }
        $row['door'] = true;
        return $row;
    };
    $out = [];
    foreach ($rows as $row) {
        $id = (string) ($row['id'] ?? '');
        if (isset($doors[$id])) {
            $out[] = $apply($row, $doors[$id]);
            unset($doors[$id]);
            continue;
        }
        $out[] = $row;
    }
    foreach ($doors as $id => $door) {
        $row = ['id' => $id, 'floor' => $door['floor'], 'name' => '', 'occupantName' => null, 'type' => 'entrance', 'x' => 0.0, 'y' => 0.0];
        foreach (['subtitle', 'type2', 'note'] as $column) {
            if (in_array($column, $columns, true)) {
                $row[$column] = '';
            }
        }
        $out[] = $apply($row, $door);
    }
    return $out;
}

/**
 * 地図編集の「建物の出入口」の候補にする扉(段 33-7)。外へ出る扉と名前のある扉(公開の地図で出入口として合成するもの)。
 * 出入口ノードをやめたあとも、建物ごとの出入口を扉で選べるように。出している階のものだけ。**純粋関数**
 *
 * @param array<string, list<array<string, mixed>>> $doorsByFloor
 * @param array<string, bool> $floorIds
 * @return list<array{id:string, floor:string, x:float, y:float, name:string, transferGroupId:?string}>
 */
function km_map_doors_entrance_choices(array $doorsByFloor, array $floorIds): array
{
    $out = [];
    foreach ($doorsByFloor as $floor => $list) {
        if (!isset($floorIds[(string) $floor])) {
            continue;
        }
        foreach ($list as $door) {
            if (!km_map_door_is_entrance($door)) {
                continue;
            }
            [$x, $y] = km_map_door_center($door);
            $out[] = ['id' => $door['uuid'], 'floor' => (string) $floor, 'x' => $x, 'y' => $y,
                'name' => $door['name'] ?? KM_MAP_DOOR_DEFAULT_ENTRANCE_NAME, 'transferGroupId' => $door['transferGroupId']];
        }
    }
    return $out;
}

/** 出入口として合成する扉を id(32 桁)で探す(段 33-7。地図編集の建物の出入口を保存するとき)。無ければ null。**純粋関数** */
function km_map_doors_find_entrance(array $doorsByFloor, string $id): ?array
{
    $id = strtolower(str_replace('-', '', $id));
    foreach ($doorsByFloor as $list) {
        foreach ($list as $door) {
            if ($door['uuid'] === $id && km_map_door_is_entrance($door)) {
                return $door;
            }
        }
    }
    return null;
}

/**
 * 公開の地図に出す扉の線(来場者の地図に描く。段 33-6)。出している階のものだけ。**純粋関数**
 *
 * @param array<string, list<array<string, mixed>>> $doorsByFloor
 * @param array<string, bool> $floorIds 出している階
 * @return list<array{id:string, floor:string, line:list<float>, kind:string}>
 */
function km_map_doors_public(array $doorsByFloor, array $floorIds): array
{
    $out = [];
    foreach ($doorsByFloor as $floor => $list) {
        if (!isset($floorIds[(string) $floor])) {
            continue;
        }
        foreach ($list as $door) {
            $out[] = ['id' => $door['uuid'], 'floor' => (string) $floor, 'line' => [$door['x1'], $door['y1'], $door['x2'], $door['y2']], 'kind' => $door['kind']];
        }
    }
    return $out;
}

/**
 * アプリへ配る地図(と Website からの書き出し)に扉を載せる(`doors`。アプリの座標: y は下向き・階は 1F など)。
 * アプリは外へ出る扉と名前のある扉を、自分で出入口の地点として合成する(段 33-5)。扉が無ければ項目を足さない。**引数を書き換える**
 *
 * @param array<string, list<array<string, mixed>>> $doorsByFloor
 */
function km_map_doors_apply_app(stdClass $map, array $doorsByFloor): void
{
    require_once __DIR__ . '/app-map-convert.php';
    $doors = [];
    foreach ($doorsByFloor as $floor => $list) {
        $appFloor = km_app_map_app_floor((string) $floor);
        if ($appFloor === null) {
            continue;
        }
        $height = km_app_map_floor_height((string) $floor);
        foreach ($list as $door) {
            $item = new stdClass();
            $item->uuid = km_map_door_dashed_uuid($door['uuid']);
            $item->floor = $appFloor;
            $item->x1 = $door['x1'];
            $item->y1 = round(km_app_map_flip_y($door['y1'], $height), 2);
            $item->x2 = $door['x2'];
            $item->y2 = round(km_app_map_flip_y($door['y2'], $height), 2);
            $item->kind = $door['kind'];
            $item->name = $door['name'];
            $item->transferGroupId = $door['transferGroupId'];
            $doors[] = $item;
        }
    }
    if ($doors !== []) {
        $map->doors = $doors;
    }
}
