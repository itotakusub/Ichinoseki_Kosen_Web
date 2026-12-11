<?php

declare(strict_types=1);

/**
 * 区画の色分けを手で決める(2026-10-23、利用者の指示「部屋の色分けは手動でもできるように」)。
 *
 * アプリの地図は下絵の線で閉じた区画を、中の地点の種類で自動で塗る(アプリの AreaSegmentation.kt)。
 * 管理アプリで、地点ごとに「区画の種類」(部屋・廊下・階段・建物・道・塗らない)と「色」を決められる。
 * 地点の無い区画には「区画の印」(種類 area の地点)を置いて決める。
 *
 * - **別の表に持つ**(km_map_node_stairs と同じ理由。ALTER は要らない)。表 km_map_node_area
 * - 区画の印は **km_map_nodes に入れない**(Web の地図・一覧・検索に名前の無い地点が出ないように)。
 *   この表に階と位置ごと持ち、配信でアプリへ戻す
 * - 取り込みでは**この表を丸ごと入れ替える**(区画の色はアプリでしか決めないので、アプリの地図が正本)
 * - 色は `#RRGGBB`。アプリへは不透明の ARGB の数(0xFFRRGGBB)で返す
 * - **区画の矢印**(2026-11-24、段 20。利用者「矢印で示した場所にそのノードの色を塗る」)。管理アプリの道具「区画の矢印」で、
 *   地点から引いた矢印の先(下絵の画素の座標)を point_x / point_y に持つ。アプリの塗り分けは、地点の位置ではなく矢印の先の区画を
 *   その地点の区画にする(AreaRendering.kt の areaInputs)。アプリとは areaPointX / areaPointY で行き来する。区画の印には付けない
 * - **部屋の扉**(2026-11-27、段 26-4。利用者「入口(部屋の扉の位置)を決める設定」)。管理アプリの道具「部屋の扉」で、部屋・施設の
 *   扉の位置(下絵の画素の座標)を KM_MAP_AREA_DOORS_MAX か所まで決める。列 doors に JSON の [[x, y], …] で持ち、アプリとは doors で行き来する。
 *   通路の網(lib/auto-paths.php・Main/auto-paths.js)は、扉の決めてある部屋は自動の扉の代わりにこれを使う。
 *   2026-12-04(段 29-1)から [x, y, 向き] も持つ(向きは 0〜359・画像の上 = 0°・時計回り。網は向きの先の廊下へつなぐ)
 * - **部屋の通り抜け**(2026-12-06、段 32-4。利用者の指示書「ドアと経路」の passable)。管理アプリの部屋の窓の「通り抜け」
 *   (自動 / 通れる / 通れない)。列 pass_through に 1 / 0(自動は NULL)で持ち、アプリ・Web の地点とは passThrough(true / false / 無し)で行き来する。
 *   経路(Main/dijkstra.js の isAvoidedRoom・アプリの RouteSearch.kt)は、通れない部屋を探し直しでも通らず、通れる部屋は最初から通る。
 *   通路の網(Main/auto-paths.js)は、通れない部屋の中を通るつなぎ(部屋どうしの扉・前室)を作らない。部屋(type room)だけが持つ
 */

// 向きをそろえる km_map_heading()(階段の向きと同じ決まり)
require_once __DIR__ . '/map-node-stairs.php';

const KM_MAP_AREA_KINDS = ['room', 'corridor', 'stairs', 'building', 'road', 'none'];
const KM_MAP_AREA_MARKER_TYPE = 'area';
/** 部屋の扉の数の上限と、扉を持てる地点の種類(段 26-4) */
const KM_MAP_AREA_DOORS_MAX = 4;
const KM_MAP_AREA_DOOR_TYPES = ['room', 'facility'];
/** 通り抜けを持てる地点の種類(段 32-4。経路で「部屋」と数えるのは room だけ) */
const KM_MAP_AREA_PASS_TYPES = ['room'];

/** 表を作る。**取引の外で呼ぶ**(CREATE は取引を確定させる) */
function km_map_node_area_ensure_table(PDO $pdo): void
{
    $pdo->exec(<<<'SQL'
        CREATE TABLE IF NOT EXISTS km_map_node_area (
            node_uuid VARCHAR(64) NOT NULL PRIMARY KEY,
            area_kind VARCHAR(16) NULL,
            area_color CHAR(7) NULL,
            marker_floor VARCHAR(40) NULL,
            marker_x DOUBLE NULL,
            marker_y DOUBLE NULL,
            point_x DOUBLE NULL,
            point_y DOUBLE NULL,
            doors TEXT NULL,
            pass_through TINYINT NULL,
            updated_at DATETIME NOT NULL
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
        SQL);
    // 区画の矢印の先(段 20)。前からある表には列を足す
    $pdo->exec('ALTER TABLE km_map_node_area ADD COLUMN IF NOT EXISTS point_x DOUBLE NULL AFTER marker_y, ADD COLUMN IF NOT EXISTS point_y DOUBLE NULL AFTER point_x');
    // 部屋の扉(段 26-4)
    $pdo->exec('ALTER TABLE km_map_node_area ADD COLUMN IF NOT EXISTS doors TEXT NULL AFTER point_y');
    // 部屋の通り抜け(段 32-4)
    $pdo->exec('ALTER TABLE km_map_node_area ADD COLUMN IF NOT EXISTS pass_through TINYINT NULL AFTER doors');
}

/**
 * 部屋の通り抜け(段 32-4)。true / false(表の 1 / 0 も)だけを返し、それ以外(無し・null・読めない値)は null(自動)。**純粋関数**
 */
function km_map_area_pass(mixed $value): ?bool
{
    if (is_bool($value)) {
        return $value;
    }
    if ($value === 1 || $value === '1') {
        return true;
    }
    if ($value === 0 || $value === '0') {
        return false;
    }
    return null;
}

/** 指定に通り抜けを足す(決めてあるときだけ。自動なら形を変えない)。**純粋関数** */
function km_map_area_with_pass(array $override, ?bool $pass): array
{
    if ($pass !== null) {
        $override['passThrough'] = $pass;
    }
    return $override;
}

/**
 * 部屋の扉。[[x, y], …] の読める点だけ(km_map_area_point と同じ範囲・小数 2 桁)、KM_MAP_AREA_DOORS_MAX まで。
 * JSON の文字列も受ける(表の列)。1 つも無ければ null。**純粋関数**
 *
 * 扉の向き(2026-12-04、段 29-1。管理アプリ RoomDoors.kt)。[x, y, 向き] も受ける。向きは km_map_heading() で 0〜359 の整数
 * (画像の上 = 0°・時計回り)。向きが数でなければ [x, y] として残す
 *
 * @return list<array{0:float, 1:float, 2?:int}>|null
 */
function km_map_area_doors(mixed $value): ?array
{
    if (is_string($value)) {
        $value = json_decode($value, true);
    }
    if (!is_array($value) || !array_is_list($value)) {
        return null;
    }
    $doors = [];
    foreach ($value as $item) {
        if ($item instanceof stdClass) {
            $item = (array) $item;
        }
        if (!is_array($item) || !array_is_list($item) || (count($item) !== 2 && count($item) !== 3)) {
            continue;
        }
        $point = km_map_area_point($item[0], $item[1]);
        if ($point !== null && count($doors) < KM_MAP_AREA_DOORS_MAX) {
            $heading = count($item) === 3 ? km_map_heading($item[2]) : null;
            $doors[] = $heading === null ? $point : [$point[0], $point[1], $heading];
        }
    }
    return $doors === [] ? null : $doors;
}

/** 指定に扉を足す(あるときだけ。無ければ形を変えない)。**純粋関数** */
function km_map_area_with_doors(array $override, ?array $doors): array
{
    if ($doors !== null) {
        $override['doors'] = $doors;
    }
    return $override;
}

/**
 * 区画の矢印の先。x・y とも有限の数で 0〜100000 のときだけ [x, y](小数 2 桁)、それ以外は null。**純粋関数**
 *
 * @return array{0:float, 1:float}|null
 */
function km_map_area_point(mixed $x, mixed $y): ?array
{
    if (!is_numeric($x) || !is_numeric($y)) {
        return null;
    }
    $px = (float) $x;
    $py = (float) $y;
    if (!is_finite($px) || !is_finite($py) || $px < 0 || $py < 0 || $px > 100000 || $py > 100000) {
        return null;
    }
    return [round($px, 2), round($py, 2)];
}

/** 指定に矢印の先を足す(あるときだけ。無ければ形を変えない)。**純粋関数** */
function km_map_area_with_point(array $override, ?array $point): array
{
    if ($point !== null) {
        $override['pointX'] = $point[0];
        $override['pointY'] = $point[1];
    }
    return $override;
}

/** 区画の種類。知らない値は null(自動)。**純粋関数** */
function km_map_area_kind(mixed $value): ?string
{
    return is_string($value) && in_array($value, KM_MAP_AREA_KINDS, true) ? $value : null;
}

/** 色を `#RRGGBB` にする。アプリの ARGB の数か `#RRGGBB` を受ける。読めなければ null。**純粋関数** */
function km_map_area_color(mixed $value): ?string
{
    if (is_string($value) && preg_match('/\A#[0-9a-fA-F]{6}\z/', $value) === 1) {
        return strtoupper($value);
    }
    if (is_int($value) || (is_float($value) && is_finite($value)) || (is_string($value) && ctype_digit($value))) {
        $number = (int) $value;
        if ($number < 0 || $number > 0xFFFFFFFF) {
            return null;
        }
        return sprintf('#%06X', $number & 0xFFFFFF);
    }
    return null;
}

/** `#RRGGBB` → アプリの ARGB(不透明)。**純粋関数** */
function km_map_area_color_argb(?string $hex): ?int
{
    return $hex !== null && preg_match('/\A#[0-9A-F]{6}\z/', $hex) === 1 ? (0xFF000000 | hexdec(substr($hex, 1))) : null;
}

/**
 * アプリの地図から、区画の指定を取り出す。**純粋関数**。
 *
 * @return array{overrides: array<string, array{kind:?string, color:?string}>,
 *               markers: list<array{uuid:string, floor:string, x:float, y:float, kind:?string, color:?string}>}
 */
function km_map_area_from_app(stdClass $map): array
{
    $overrides = [];
    $markers = [];
    foreach ((isset($map->nodes) && is_array($map->nodes)) ? $map->nodes : [] as $node) {
        if (!($node instanceof stdClass)) {
            continue;
        }
        $uuid = trim((string) ($node->uuid ?? ''));
        if ($uuid === '' || strlen($uuid) > 64) {
            continue;
        }
        $kind = km_map_area_kind($node->areaKind ?? null);
        $color = km_map_area_color($node->areaColor ?? null);
        if (($node->type1 ?? '') === KM_MAP_AREA_MARKER_TYPE) {
            $floor = trim((string) ($node->floor ?? ''));
            if ($floor === '' || !is_numeric($node->x ?? null) || !is_numeric($node->y ?? null)) {
                continue;
            }
            // 指定の無い印も残す(置いただけで、あとで色を決める)
            $markers[] = ['uuid' => $uuid, 'floor' => $floor, 'x' => round((float) $node->x, 2), 'y' => round((float) $node->y, 2), 'kind' => $kind, 'color' => $color];
            continue;
        }
        $point = km_map_area_point($node->areaPointX ?? null, $node->areaPointY ?? null);
        // 部屋の扉(段 26-4)は部屋・施設だけ
        $doors = in_array((string) ($node->type1 ?? ''), KM_MAP_AREA_DOOR_TYPES, true) ? km_map_area_doors($node->doors ?? null) : null;
        // 部屋の通り抜け(段 32-4)は部屋だけ
        $pass = in_array((string) ($node->type1 ?? ''), KM_MAP_AREA_PASS_TYPES, true) ? km_map_area_pass($node->passThrough ?? null) : null;
        if ($kind !== null || $color !== null || $point !== null || $doors !== null || $pass !== null) {
            $overrides[$uuid] = km_map_area_with_pass(km_map_area_with_doors(km_map_area_with_point(['kind' => $kind, 'color' => $color], $point), $doors), $pass);
        }
    }

    return ['overrides' => $overrides, 'markers' => $markers];
}

/**
 * 表の中身(km_map_area_from_app と同じ形)。表が無ければ空(配信を止めない)。
 *
 * @return array{overrides: array<string, array{kind:?string, color:?string}>, markers: list<array<string,mixed>>}
 */
function km_map_node_area_all(PDO $pdo): array
{
    // 新しい列がまだ無い表(次の取り込みで足す)でも、ある列だけで今までどおり配る。通り抜け(段 32-4)→ 扉(段 26-4)の順に外す
    $rows = null;
    foreach (['doors, pass_through', 'doors', ''] as $extra) {
        try {
            $rows = $pdo->query('SELECT node_uuid, area_kind, area_color, marker_floor, marker_x, marker_y, point_x, point_y' . ($extra !== '' ? ', ' . $extra : '') . ' FROM km_map_node_area ORDER BY node_uuid')->fetchAll(PDO::FETCH_ASSOC);
            break;
        } catch (PDOException $exception) {
            continue;
        }
    }
    if ($rows === null) {
        return ['overrides' => [], 'markers' => []];
    }
    $overrides = [];
    $markers = [];
    foreach ($rows as $row) {
        $kind = km_map_area_kind($row['area_kind']);
        $color = km_map_area_color($row['area_color']);
        if ($row['marker_floor'] !== null) {
            $markers[] = ['uuid' => (string) $row['node_uuid'], 'floor' => (string) $row['marker_floor'], 'x' => (float) $row['marker_x'], 'y' => (float) $row['marker_y'], 'kind' => $kind, 'color' => $color];
        } else {
            $point = km_map_area_point($row['point_x'], $row['point_y']);
            $doors = km_map_area_doors($row['doors'] ?? null);
            $pass = km_map_area_pass(isset($row['pass_through']) ? (int) $row['pass_through'] : null);
            if ($kind !== null || $color !== null || $point !== null || $doors !== null || $pass !== null) {
                $overrides[(string) $row['node_uuid']] = km_map_area_with_pass(km_map_area_with_doors(km_map_area_with_point(['kind' => $kind, 'color' => $color], $point), $doors), $pass);
            }
        }
    }

    return ['overrides' => $overrides, 'markers' => $markers];
}

/**
 * 取り込んだ地図の指定で、表を**丸ごと入れ替える**。表は先に作っておくこと。返すのは入れた数
 *
 * @param array{overrides: array<string, array{kind:?string, color:?string}>, markers: list<array<string,mixed>>} $area
 */
function km_map_node_area_sync(PDO $pdo, array $area, ?int $now = null): int
{
    $pdo->exec('DELETE FROM km_map_node_area');
    $insert = $pdo->prepare('INSERT INTO km_map_node_area (node_uuid, area_kind, area_color, marker_floor, marker_x, marker_y, point_x, point_y, doors, pass_through, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)');
    $at = date('Y-m-d H:i:s', $now ?? time());
    $saved = 0;
    foreach ($area['overrides'] as $uuid => $override) {
        $doors = isset($override['doors']) ? (string) json_encode($override['doors'], JSON_PRESERVE_ZERO_FRACTION) : null;
        $pass = isset($override['passThrough']) ? ($override['passThrough'] ? 1 : 0) : null;
        $insert->execute([(string) $uuid, $override['kind'], $override['color'], null, null, null, $override['pointX'] ?? null, $override['pointY'] ?? null, $doors, $pass, $at]);
        $saved++;
    }
    foreach ($area['markers'] as $marker) {
        $insert->execute([$marker['uuid'], $marker['kind'], $marker['color'], $marker['floor'], $marker['x'], $marker['y'], null, null, null, null, $at]);
        $saved++;
    }

    return $saved;
}

/**
 * 配信する地図に区画の指定を足す(地点に areaKind / areaColor、区画の印を地点として)。**引数を書き換える**。
 * 指定の無い地点には項目を足さない(形を変えない)。
 */
function km_map_area_apply(stdClass $map, array $area): void
{
    if ($area['overrides'] === [] && $area['markers'] === []) {
        return;
    }
    $map->nodes = isset($map->nodes) && is_array($map->nodes) ? $map->nodes : [];
    foreach ($map->nodes as $node) {
        $override = $node instanceof stdClass ? ($area['overrides'][(string) ($node->uuid ?? '')] ?? null) : null;
        if ($override === null) {
            continue;
        }
        if ($override['kind'] !== null) {
            $node->areaKind = $override['kind'];
        }
        if ($override['color'] !== null) {
            $node->areaColor = km_map_area_color_argb($override['color']);
        }
        // 区画の矢印の先(段 20)
        if (isset($override['pointX'], $override['pointY'])) {
            $node->areaPointX = $override['pointX'];
            $node->areaPointY = $override['pointY'];
        }
        // 部屋の扉(段 26-4)
        if (isset($override['doors'])) {
            $node->doors = $override['doors'];
        }
        // 部屋の通り抜け(段 32-4。false も配る)
        if (isset($override['passThrough'])) {
            $node->passThrough = $override['passThrough'];
        }
    }
    foreach ($area['markers'] as $marker) {
        $node = new stdClass();
        $node->uuid = $marker['uuid'];
        $node->x = $marker['x'];
        $node->y = $marker['y'];
        $node->useWifi = false;
        $node->title = '';
        $node->subtitle = '';
        $node->type1 = KM_MAP_AREA_MARKER_TYPE;
        $node->type2 = '';
        $node->note = '';
        $node->floor = $marker['floor'];
        if ($marker['kind'] !== null) {
            $node->areaKind = $marker['kind'];
        }
        if ($marker['color'] !== null) {
            $node->areaColor = km_map_area_color_argb($marker['color']);
        }
        $map->nodes[] = $node;
    }
}
