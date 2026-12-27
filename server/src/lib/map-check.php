<?php

declare(strict_types=1);

/**
 * 地図データの点検(2026-11-23、地図の検証 52 件の直し・段 6)。**読むだけ・純粋関数だけ**(DB は呼ぶ側 admin/map-check.php が読む)。
 *
 * 見るもの:
 *   - 届かない地点(検証 #28「女WC 4号棟」へどこからも経路が出なかった)。つながり方は公開の地図の経路(Main/dijkstra.js)と同じ:
 *     保存された線 + 階段を接続 ID(無ければ名前)で階どうし結ぶ + 出入口を接続 ID で 1F と外(建物の階は外か 1F)と結ぶ
 *   - 名前と階が同じ地点の重なり(#26「女WC 第二体育館」が 2 行)
 *   - 表記の揺れ(#15。WC・男子WC・男女トイレ…/ 管理棟と管理・教育棟 / 名前に階が入る)
 *   - 建物名の無い階段(#40「A階段」)
 *   - 英語の名前の空き・小文字で始まる名前(#25「idemitsu Miraichi」)
 * 直すのは利用者(管理画面の地図エディタ・読み・別名の CSV)。直す案は手元で本番を読むだけで作って渡す(docs/status.md)。
 */

/** 人が行く所(点検の数に入れる種類)。道・壁・Wi-Fi ルーターは入れない */
const KM_MAP_CHECK_PLACE_TYPES = ['room', 'facility', 'entrance', 'stairs'];
/** 建物名とみなす字(Main/app.js の labelNameFor・詳細の「建物」と同じ) */
const KM_MAP_CHECK_BUILDING_PATTERN = '/棟|館|センター|工場|施設/u';
/** 建物の出入口を自動で選ぶ距離の上限(Main/dijkstra.js の KM_FACILITY_ENTRANCE_MAX_PX と同じ。段 7) */
const KM_MAP_CHECK_FACILITY_ENTRANCE_MAX = 100;

/** @param array<string, mixed> $node */
function km_map_check_is_place(array $node): bool
{
    return in_array((string) ($node['type'] ?? ''), KM_MAP_CHECK_PLACE_TYPES, true) && trim((string) ($node['name'] ?? '')) !== '';
}

/**
 * 経路の行き先に選べるか(Main/app.js の isRoutableNode と同じ。屋内の階の建物の地点は「その建物のどこか」なので選べない)。
 * 届かない地点はこれで数える
 */
function km_map_check_is_routable(array $node): bool
{
    return km_map_check_is_place($node) && !(($node['type'] ?? '') === 'facility' && (string) ($node['floor'] ?? '') !== 'outside');
}

/** 部屋そのものの名前(題。無ければ名前から副題を除いたもの) */
function km_map_check_own_name(array $node): string
{
    $title = trim((string) ($node['title'] ?? ''));
    if ($title !== '') {
        return $title;
    }
    $name = trim((string) ($node['name'] ?? ''));
    $subtitle = trim((string) ($node['subtitle'] ?? ''));
    if ($subtitle !== '' && str_ends_with($name, ' ' . $subtitle)) {
        return trim(substr($name, 0, -strlen(' ' . $subtitle)));
    }
    return $name;
}

/** 階段をまとめる鍵(Main/dijkstra.js の stairKey と同じ: 接続 ID、無ければ題か名前、無ければ副題。小文字) */
function km_map_check_stair_key(array $node): string
{
    $id = mb_strtolower(trim((string) ($node['transfer'] ?? '')));
    if ($id !== '') {
        return $id;
    }
    $title = trim((string) (($node['title'] ?? '') !== '' ? $node['title'] : ($node['name'] ?? '')));
    return mb_strtolower($title !== '' ? $title : trim((string) ($node['subtitle'] ?? '')));
}

/**
 * 点検に使う通路の網(2026-12-04、段 30-1。道ノードは非推奨)。置いた網(lib/auto-paths.php の km_auto_paths_records)のうち、
 * **作ったときの床の画像と今の床の画像が同じ階だけ**(公開の地図の km_auto_paths_for と同じ決まり)。**純粋関数**
 *
 * @param array<string, string> $floorImages 階 => 今の床の画像の URL(km_map_floor_image_endpoint の値)
 * @param array<string, array{source:string, paths:array}> $records
 * @return array<string, array{points:list, lines:list, links:array}>
 */
function km_map_check_auto_paths(array $floorImages, array $records): array
{
    $out = [];
    foreach ($records as $floor => $record) {
        $floor = (string) $floor;
        $paths = $record['paths'] ?? null;
        // 段 33-7: 点が無くても扉があれば数える(廊下の無い棟。公開の網と同じ)
        if (!isset($floorImages[$floor]) || (string) ($record['source'] ?? '') !== $floorImages[$floor] || !is_array($paths)
            || (($paths['points'] ?? []) === [] && ($paths['doors'] ?? []) === [])) {
            continue;
        }
        $out[$floor] = ['points' => (array) ($paths['points'] ?? []), 'lines' => (array) ($paths['lines'] ?? []), 'links' => (array) ($paths['links'] ?? [])];
        if (($paths['doors'] ?? []) !== []) {
            $out[$floor]['doors'] = (array) $paths['doors'];
        }
    }
    return $out;
}

/**
 * 出入口として合成する扉(外へ出る扉と名前のある扉。公開の地図の km_map_doors_merge_node_rows と同じ)を、点検の地点に足す(段 33-7)。
 * 出入口ノードをやめたあとも、階のつながり(接続 ID)と建物の出入口を点検できるように。**純粋関数**
 *
 * - 同じ id の地点(扉へ移した出入口ノード)は、扉の階・位置・接続 ID で置き換える(名前と uuid はその地点のまま。無ければ扉の値)
 * - 地点の形は admin/map-check.php が km_map_nodes から作る形(floor・type・name・title・subtitle・type2・transfer・x・y・uuid)
 *
 * @param array<string, array<string, mixed>> $nodes
 * @param array<string, list<array<string, mixed>>> $doorsByFloor km_map_doors_all の結果
 * @return array<string, array<string, mixed>>
 */
function km_map_check_merge_doors(array $nodes, array $doorsByFloor): array
{
    require_once __DIR__ . '/map-doors.php';
    foreach ($doorsByFloor as $floor => $list) {
        foreach ($list as $door) {
            if (!km_map_door_is_entrance($door)) {
                continue;
            }
            [$x, $y] = km_map_door_center($door);
            $old = $nodes[$door['uuid']] ?? [];
            $name = $door['name'] ?? (trim((string) ($old['name'] ?? '')) !== '' ? (string) $old['name'] : KM_MAP_DOOR_DEFAULT_ENTRANCE_NAME);
            $nodes[$door['uuid']] = [
                'floor' => (string) $floor, 'type' => 'entrance', 'name' => $name,
                'title' => $door['name'] ?? (string) ($old['title'] ?? ''), 'subtitle' => (string) ($old['subtitle'] ?? ''), 'type2' => (string) ($old['type2'] ?? ''),
                'transfer' => (string) ($door['transferGroupId'] ?? ''), 'x' => $x, 'y' => $y,
                'uuid' => (string) ($old['uuid'] ?? '') !== '' ? (string) $old['uuid'] : km_map_door_dashed_uuid($door['uuid']),
                'door' => true,
            ];
        }
    }
    return $nodes;
}

/**
 * 見取り図に重ねる通路の線(2026-12-27、段 77-2。点検の「届かない地点」の図)。網を置いた階は網、無い階は通路の線。**純粋関数**
 *
 * @param array<string, array<string, mixed>> $nodes
 * @param list<array{0:string, 1:string}> $edges
 * @param array<string, array{points:list, lines:list, links:array}> $autoPaths
 * @return list<array{0:float, 1:float, 2:float, 3:float}> x1, y1, x2, y2
 */
function km_map_check_plan_segments(array $nodes, array $edges, array $autoPaths, string $floor): array
{
    $out = [];
    if (isset($autoPaths[$floor])) {
        $points = $autoPaths[$floor]['points'];
        foreach ($autoPaths[$floor]['lines'] as $line) {
            $from = $points[$line[0] ?? -1] ?? null;
            $to = $points[$line[1] ?? -1] ?? null;
            if (is_array($from) && is_array($to)) {
                $out[] = [(float) $from[0], (float) $from[1], (float) $to[0], (float) $to[1]];
            }
        }
        return $out;
    }
    foreach ($edges as [$fromId, $toId]) {
        $from = $nodes[$fromId] ?? null;
        $to = $nodes[$toId] ?? null;
        // 壁の線(両端が壁の点)は通路ではない(届くかの計算でも外している)
        if (($from['type'] ?? '') === 'wall' && ($to['type'] ?? '') === 'wall') {
            continue;
        }
        if ($from !== null && $to !== null && (string) $from['floor'] === $floor && (string) $to['floor'] === $floor) {
            $out[] = [(float) $from['x'], (float) $from['y'], (float) $to['x'], (float) $to['y']];
        }
    }
    return $out;
}

/**
 * 網でつながる地点(段 30-1)。links にあって、その階の地点で、経由の網の点が在るもの。id => true
 *
 * @param array<string, array<string, mixed>> $nodes
 * @param array<string, array{points:list, lines:list, links:array}> $autoPaths
 * @return array<string, true>
 */
function km_map_check_auto_linked(array $nodes, array $autoPaths): array
{
    $out = [];
    foreach ($autoPaths as $floor => $paths) {
        $count = count($paths['points']);
        foreach ($paths['links'] as $id => $link) {
            $id = (string) $id;
            if (!isset($nodes[$id]) || (string) ($nodes[$id]['floor'] ?? '') !== (string) $floor) {
                continue;
            }
            foreach ((array) ($link['via'] ?? []) as $step) {
                $point = $step[2] ?? null;
                if (is_int($point) && $point >= 0 && $point < $count) {
                    $out[$id] = true;
                    break;
                }
            }
        }
        // 段 33-7: 網の点に着く扉(出入口として合成した扉の地点。km_map_check_merge_doors)
        foreach ((array) ($paths['doors'] ?? []) as $door) {
            $id = (string) ($door[0] ?? '');
            $point = $door[3] ?? null;
            if (isset($nodes[$id]) && (string) ($nodes[$id]['floor'] ?? '') === (string) $floor && is_int($point) && $point >= 0 && $point < $count) {
                $out[$id] = true;
            }
        }
    }
    return $out;
}

/**
 * 届かない地点。いちばん多くの行き先がつながっている塊を「本体」とし、そこから外れた行き先(km_map_check_is_routable)を返す。
 *
 * 段 30-1(2026-12-04): 網を置いた階は、網の線で網の点を組にし、網につながる地点(links)をその点の組に入れる。
 * 道の線(edges)も今までどおり数える(網の無い階はこれだけ)。
 *
 * @param array<string, array<string, mixed>> $nodes id => {floor, type, name, title, subtitle, transfer}
 * @param list<array{0:string, 1:string}> $edges
 * @param array<string, array{points:list, lines:list, links:array}> $autoPaths km_map_check_auto_paths の結果
 * @return array{unreachable: list<string>, groups: int}
 */
function km_map_check_unreachable(array $nodes, array $edges, array $autoPaths = []): array
{
    $parent = [];
    foreach (array_keys($nodes) as $id) {
        $parent[(string) $id] = (string) $id;
    }
    $find = static function (string $x) use (&$parent): string {
        while ($parent[$x] !== $x) {
            $parent[$x] = $parent[$parent[$x]];
            $x = $parent[$x];
        }
        return $x;
    };
    $union = static function (string $a, string $b) use (&$parent, $find): void {
        $ra = $find($a);
        $rb = $find($b);
        if ($ra !== $rb) {
            $parent[$ra] = $rb;
        }
    };
    foreach ($edges as [$from, $to]) {
        $from = (string) $from;
        $to = (string) $to;
        if (!isset($parent[$from], $parent[$to])) {
            continue;
        }
        // 両端が壁の線は通れない(サーバーが wall を付ける線。Main/dijkstra.js も外す)
        if (($nodes[$from]['type'] ?? '') === 'wall' && ($nodes[$to]['type'] ?? '') === 'wall') {
            continue;
        }
        $union($from, $to);
    }
    // 通路の網(段 30-1)。網の点は地点と重ならない名前("\0" で始まる)で入れる
    foreach ($autoPaths as $floor => $paths) {
        $count = count($paths['points']);
        $point = static fn (int $i): string => "\0ap\0" . $floor . "\0" . $i;
        for ($i = 0; $i < $count; $i++) {
            $parent[$point($i)] = $point($i);
        }
        foreach ($paths['lines'] as $line) {
            $a = $line[0] ?? null;
            $b = $line[1] ?? null;
            if (is_int($a) && is_int($b) && $a >= 0 && $b >= 0 && $a < $count && $b < $count) {
                $union($point($a), $point($b));
            }
        }
        foreach ($paths['links'] as $id => $link) {
            $id = (string) $id;
            if (!isset($nodes[$id]) || (string) ($nodes[$id]['floor'] ?? '') !== (string) $floor) {
                continue;
            }
            foreach ((array) ($link['via'] ?? []) as $step) {
                $p = $step[2] ?? null;
                if (is_int($p) && $p >= 0 && $p < $count) {
                    $union($id, $point($p));
                }
            }
        }
        /*
         * 段 33-7: 扉(色分けの画像の網。[uuid, x, y, 網の点, 側 A, 側 B, 種類])は、網の点と両側の地点をつなぐ。
         * 扉は扉の名前で入れる(出入口として合成した扉は地点の id = uuid なので、その地点ともつながる)
         */
        foreach ((array) ($paths['doors'] ?? []) as $door) {
            $doorId = (string) ($door[0] ?? '');
            if ($doorId === '') {
                continue;
            }
            $key = isset($nodes[$doorId]) ? $doorId : "\0door\0" . $doorId;
            $parent[$key] ??= $key;
            $p = $door[3] ?? null;
            if (is_int($p) && $p >= 0 && $p < $count) {
                $union($key, $point($p));
            }
            foreach ([$door[4] ?? null, $door[5] ?? null] as $side) {
                if (is_string($side) && isset($nodes[$side]) && (string) ($nodes[$side]['floor'] ?? '') === (string) $floor) {
                    $union($key, $side);
                }
            }
        }
    }

    // 階段: 同じ鍵・違う階・どちらも外でない
    $stairs = [];
    foreach ($nodes as $id => $node) {
        if (($node['type'] ?? '') !== 'stairs') {
            continue;
        }
        $key = km_map_check_stair_key($node);
        if ($key !== '') {
            $stairs[$key][] = (string) $id;
        }
    }
    foreach ($stairs as $group) {
        foreach ($group as $i => $a) {
            foreach (array_slice($group, $i + 1) as $b) {
                $fa = (string) $nodes[$a]['floor'];
                $fb = (string) $nodes[$b]['floor'];
                if ($fa !== $fb && $fa !== 'outside' && $fb !== 'outside') {
                    $union($a, $b);
                }
            }
        }
    }
    // 出入口: 同じ接続 ID・違う階・建物の階なら外か 1F と、そうでなければ外と 1F の組だけ
    $entrances = [];
    foreach ($nodes as $id => $node) {
        $key = mb_strtolower(trim((string) ($node['transfer'] ?? '')));
        if (($node['type'] ?? '') === 'entrance' && $key !== '') {
            $entrances[$key][] = (string) $id;
        }
    }
    foreach ($entrances as $group) {
        foreach ($group as $i => $a) {
            foreach (array_slice($group, $i + 1) as $b) {
                $floors = [(string) $nodes[$a]['floor'], (string) $nodes[$b]['floor']];
                if ($floors[0] === $floors[1]) {
                    continue;
                }
                $building = str_starts_with($floors[0], 'bldg_') || str_starts_with($floors[1], 'bldg_');
                if ($building || (in_array('outside', $floors, true) && in_array('1', $floors, true))) {
                    $union($a, $b);
                }
            }
        }
    }

    $sizes = [];
    foreach ($nodes as $id => $node) {
        if (km_map_check_is_routable($node)) {
            $root = $find((string) $id);
            $sizes[$root] = ($sizes[$root] ?? 0) + 1;
        }
    }
    if ($sizes === []) {
        return ['unreachable' => [], 'groups' => 0];
    }
    arsort($sizes);
    $main = (string) array_key_first($sizes);
    $out = [];
    foreach ($nodes as $id => $node) {
        if (km_map_check_is_routable($node) && $find((string) $id) !== $main) {
            $out[] = (string) $id;
        }
    }
    return ['unreachable' => $out, 'groups' => count($sizes)];
}

/**
 * 届かない地点を「直すもの」と「点検を外したもの」に分ける(2026-11-23、段 7。lib/map-node-display.php の設定を受ける)。
 * 地点には km_map_check_unreachable と同じ値に加えて、設定の skipRouteCheck・skipReason・entrances(id)・displayHidden と x・y を入れておく。
 *
 * 外すもの(理由つき):
 *   - 「通路の点検を外す」にした地点(地図エディタ。理由はそのまま)
 *   - 地図に出さない地点(行き先に選べない)
 *   - 建物で、案内に使う出入口が届く所にあるもの(公開の地図の経路は出入口へ案内する。Main/dijkstra.js の facilityEntrances と同じ選び方:
 *     選んだ出入口、無ければ同じ階の距離 100 以内のいちばん近い出入口 3 つ)
 *
 * 段 30-1: $autoPaths(km_map_check_auto_paths)を渡すと網でも数える。網につながる出入口は「線のある出入口」と同じに扱う。
 *
 * @return array{unreachable: list<string>, skipped: array<string, string>, groups: int}
 */
function km_map_check_route_split(array $nodes, array $edges, array $autoPaths = []): array
{
    $result = km_map_check_unreachable($nodes, $edges, $autoPaths);
    $unreachable = array_flip($result['unreachable']);
    $degree = [];
    foreach ($edges as [$from, $to]) {
        $degree[(string) $from] = ($degree[(string) $from] ?? 0) + 1;
        $degree[(string) $to] = ($degree[(string) $to] ?? 0) + 1;
    }
    foreach (km_map_check_auto_linked($nodes, $autoPaths) as $id => $_) {
        $degree[$id] = ($degree[$id] ?? 0) + 1;
    }
    $out = [];
    $skipped = [];
    foreach ($result['unreachable'] as $id) {
        $node = $nodes[$id];
        if (!empty($node['skipRouteCheck'])) {
            $skipped[$id] = trim((string) ($node['skipReason'] ?? '')) !== '' ? (string) $node['skipReason'] : '通路の点検を外す設定';
            continue;
        }
        if (!empty($node['displayHidden'])) {
            $skipped[$id] = '地図に出さない地点';
            continue;
        }
        if (($node['type'] ?? '') === 'facility') {
            $listed = array_values(array_filter(array_map('strval', (array) ($node['entrances'] ?? [])), static fn (string $e): bool => isset($nodes[$e])));
            $candidates = $listed;
            if ($candidates === [] && ($degree[$id] ?? 0) === 0) {
                $near = [];
                foreach ($nodes as $eid => $other) {
                    if (($other['type'] ?? '') === 'entrance' && (string) $other['floor'] === (string) $node['floor'] && ($degree[(string) $eid] ?? 0) > 0) {
                        $near[(string) $eid] = hypot((float) ($other['x'] ?? 0) - (float) ($node['x'] ?? 0), (float) ($other['y'] ?? 0) - (float) ($node['y'] ?? 0));
                    }
                }
                $near = array_filter($near, static fn (float $dist): bool => $dist <= KM_MAP_CHECK_FACILITY_ENTRANCE_MAX);
                asort($near);
                $candidates = array_slice(array_keys($near), 0, 3);
            }
            $reachable = array_values(array_filter($candidates, static fn (string $e): bool => !isset($unreachable[$e])));
            if ($reachable !== []) {
                $first = $nodes[$reachable[0]];
                $skipped[$id] = ($listed !== [] ? '選んだ出入口から案内' : 'いちばん近い出入口から案内') . '(' . trim((string) preg_replace('/\s+/u', ' ', (string) ($first['name'] ?? ''))) . ')';
                continue;
            }
        }
        $out[] = $id;
    }

    return ['unreachable' => $out, 'skipped' => $skipped, 'groups' => $result['groups']];
}
/**
 * 名前と階が同じ人の行く所の組(#26)。
 *
 * @return list<list<string>> 2 つ以上の組だけ
 */
function km_map_check_duplicates(array $nodes): array
{
    $groups = [];
    foreach ($nodes as $id => $node) {
        // 出入口(検索に出さない)と地図に出さない地点は数えない(段 7。利用者の決定)
        if (km_map_check_is_place($node) && ($node['type'] ?? '') !== 'entrance' && empty($node['displayHidden'])) {
            $groups[(string) $node['floor'] . "\0" . trim((string) $node['name'])][] = (string) $id;
        }
    }
    return array_values(array_filter($groups, static fn (array $ids): bool => count($ids) > 1));
}

/**
 * トイレの書き方(#15)。題の頭の「男子WC」「女WC」「男女トイレ」などの形 => その地点。
 *
 * @return array<string, list<string>> 形 => id(多い順)
 */
function km_map_check_toilet_forms(array $nodes): array
{
    $forms = [];
    foreach ($nodes as $id => $node) {
        if (!km_map_check_is_place($node)) {
            continue;
        }
        if (preg_match('/^(男子|女子|男女|男・女|男|女|多目的|みんなの)?\s*(WC|ＷＣ|トイレ|便所|お手洗い)/u', km_map_check_own_name($node), $m) === 1) {
            $forms[$m[0]][] = (string) $id;
        }
    }
    uasort($forms, static fn (array $a, array $b): int => count($b) <=> count($a));
    return $forms;
}

/**
 * 建物名の揺れ(#15「管理棟」と「管理・教育棟」)。副題のうち建物名のものを、頭の 2 字と終わりの 1 字で寄せ、書き方が 2 つ以上の組。
 *
 * @return array<string, array<string, int>> 鍵 => [書き方 => 地点の数]
 */
function km_map_check_building_variants(array $nodes): array
{
    $groups = [];
    foreach ($nodes as $node) {
        if (!km_map_check_is_place($node)) {
            continue;
        }
        $subtitle = trim((string) ($node['subtitle'] ?? ''));
        if ($subtitle === '' || preg_match(KM_MAP_CHECK_BUILDING_PATTERN, $subtitle) !== 1) {
            continue;
        }
        $core = trim((string) preg_replace('/[（(].*$/u', '', $subtitle));
        if (mb_strlen($core) < 3) {
            continue;
        }
        $key = mb_substr($core, 0, 2) . '…' . mb_substr($core, -1);
        $groups[$key][$subtitle] = ($groups[$key][$subtitle] ?? 0) + 1;
    }
    return array_filter($groups, static fn (array $forms): bool => count($forms) > 1);
}

/** 名前に階が入っている地点(#15「男WC 4号棟 1F」)。階は地点の階で分かるので名前に要らない */
function km_map_check_floor_in_name(array $nodes): array
{
    $out = [];
    foreach ($nodes as $id => $node) {
        if (km_map_check_is_place($node) && ($node['type'] ?? '') !== 'stairs'
            && preg_match('/(^|[\s　])[1-9][FＦ]($|[\s　])|[1-9１-９]階(?!段)/u', trim((string) $node['name'])) === 1) {
            $out[] = (string) $id;
        }
    }
    return $out;
}

/** 名前に改行が入っている地点(本番で見つけた「化学工学実習工場⏎idemitsu ミライチ」。札・検索・CSV で崩れる) */
function km_map_check_newline_names(array $nodes): array
{
    $out = [];
    foreach ($nodes as $id => $node) {
        if (km_map_check_is_place($node) && preg_match('/[\r\n]/', (string) $node['name']) === 1) {
            $out[] = (string) $id;
        }
    }
    return $out;
}

/**
 * 建物名の無い階段(#40「A階段」)。名前にも副題にも建物の字・「号」が無く、**同じ階に同じ名前の階段がほかにもあるもの**だけ
 * (2026-11-23、段 7。利用者の決定「判別方法が無いので階で判別する」: 同じ階に 1 つしか無ければ、階で見分けられる)
 */
function km_map_check_stairs_without_building(array $nodes): array
{
    $byFloorName = [];
    foreach ($nodes as $id => $node) {
        if (($node['type'] ?? '') === 'stairs' && trim((string) ($node['name'] ?? '')) !== '') {
            $byFloorName[(string) $node['floor'] . "\0" . trim((string) $node['name'])][] = (string) $id;
        }
    }
    $out = [];
    foreach ($nodes as $id => $node) {
        if (($node['type'] ?? '') !== 'stairs' || trim((string) ($node['name'] ?? '')) === '') {
            continue;
        }
        $text = trim((string) $node['name']) . ' ' . trim((string) ($node['subtitle'] ?? ''));
        $same = $byFloorName[(string) $node['floor'] . "\0" . trim((string) $node['name'])] ?? [];
        if (preg_match(KM_MAP_CHECK_BUILDING_PATTERN, $text) !== 1 && !str_contains($text, '号') && count($same) > 1) {
            $out[] = (string) $id;
        }
    }
    return $out;
}

/**
 * 英語の名前(#25)。空き(人の行く所で英語の名前が無い)と、小文字で始まるもの。
 *
 * 2026-11-23(段 8-6。再検証 #24・#25)から、次の 2 つも見る:
 *   - duplicates: 同じ階で英語の名前が同じ地点(#24「女WC1」「女WC2 第二体育館」が英語では同じ名前で、一覧で 1 行にまとまった)。
 *     日本語の名前が同じ組(km_map_check_duplicates)は数えない(そちらで出す)。出入口・地図に出さない地点も数えない
 *   - floorInName: 英語の名前に階が入っている(#25「Men's Restroom, Bldg. 4 1F」。階は地点の階で分かる)
 *
 * @param array<string, string> $english id => 英語の名前
 * @return array{missing: list<string>, lowercase: list<string>, duplicates: list<list<string>>, floorInName: list<string>}
 */
function km_map_check_english(array $nodes, array $english): array
{
    $missing = [];
    $lower = [];
    $floorInName = [];
    $groups = [];
    foreach ($nodes as $id => $node) {
        if (!km_map_check_is_place($node)) {
            continue;
        }
        $name = trim((string) ($english[(string) $id] ?? ''));
        if ($name === '') {
            $missing[] = (string) $id;
            continue;
        }
        if (preg_match('/^[a-z]/', $name) === 1) {
            $lower[] = (string) $id;
        }
        if (($node['type'] ?? '') !== 'stairs' && preg_match('/(^|[\s,])[1-9]F($|[\s,])|\b(floor|Floor) [1-9]\b|\b[1-9](st|nd|rd|th) (floor|Floor)\b/', $name) === 1) {
            $floorInName[] = (string) $id;
        }
        if (($node['type'] ?? '') !== 'entrance' && empty($node['displayHidden'])) {
            $groups[(string) $node['floor'] . "\0" . mb_strtolower($name)][] = (string) $id;
        }
    }
    $duplicates = [];
    foreach ($groups as $ids) {
        if (count($ids) < 2) {
            continue;
        }
        // 日本語の名前もすべて同じなら、名前と階の重なり(#26)として出すのでここでは数えない
        $japanese = array_unique(array_map(static fn (string $id): string => trim((string) ($nodes[$id]['name'] ?? '')), $ids));
        if (count($japanese) > 1) {
            $duplicates[] = $ids;
        }
    }
    return ['missing' => $missing, 'lowercase' => $lower, 'duplicates' => $duplicates, 'floorInName' => $floorInName];
}

/** 小文字で始まる英語の名前の直し案(頭の字だけ大文字。それ以外は変えない) */
function km_map_check_english_fix(string $name): string
{
    return preg_match('/^[a-z]/', $name) === 1 ? strtoupper($name[0]) . substr($name, 1) : $name;
}

/** 建物名の比べ方(Main/app.js の normalizeBuildingText と同じ: 空白(全角も)を除いて小文字) */
function km_map_check_building_text(mixed $value): string
{
    return mb_strtolower((string) preg_replace('/[\s　]+/u', '', (string) $value));
}

/**
 * 外の図の建物のうち、中の階が無いもの(2026-12-07、段 33-8。利用者「外で階(内部)がないものは自動的に Room にしてください」→
 * 答え「地点の表ごと書き換える」)。部屋にする候補と、部屋にしない建物(理由つき)を返す。**純粋関数**
 *
 * 中の階の決め方は公開の地図の「中へ」(Main/app.js の facilityFloorLinks。アプリの buildingFloorLinks)と同じ:
 *   - 1〜5F などの地点(外と建物の階を除く)の接続 ID に建物名(空白を除いて小文字)が入っている
 *   - 建物の平面図(lib/building-floors.php)の手がかりの言葉が建物名に入っていて、その階の床の画像がある
 *   - 建物名が 1 字なら中の階は無い(ほかと当たりすぎる。app.js と同じ)
 *
 * 部屋にしないもの: 外の通路の網につながっていない建物(網のつなぎも扉も無い)。部屋は網でしか案内できないので、
 * 部屋にすると行き先にできなくなる(建物なら今は近くの出入口まで案内している。Main/dijkstra.js の facilityEntrances)
 *
 * @param array<string, array<string, mixed>> $nodes admin/map-check.php の地点の形(floor・type・name・transfer・entrances)
 * @param array<string, array<string, mixed>> $autoPaths km_map_check_auto_paths の結果
 * @param list<array{id:string, keywords:list<string>}> $buildingFloors 建物の平面図のうち床の画像がある階
 * @param list<string> $allBuildingFloorIds 建物の平面図の階 id(床の画像の有無によらず。接続 ID の当てでは外す)
 * @return array{targets: list<array{id:string, entrances:int}>, skipped: list<array{id:string, reason:string}>}
 */
function km_map_check_outdoor_rooms(array $nodes, array $autoPaths, array $buildingFloors, array $allBuildingFloorIds): array
{
    $skipFloors = array_fill_keys(array_merge(['outside'], array_map('strval', $allBuildingFloorIds)), true);
    $linked = km_map_check_auto_linked($nodes, $autoPaths);
    // 扉の両側の地点(外の図の建物の入口。網の点に着く扉だけ)
    $outside = $autoPaths['outside'] ?? null;
    if (is_array($outside)) {
        $count = count((array) ($outside['points'] ?? []));
        foreach ((array) ($outside['doors'] ?? []) as $door) {
            $point = $door[3] ?? null;
            if (!is_int($point) || $point < 0 || $point >= $count) {
                continue;
            }
            foreach ([$door[4] ?? null, $door[5] ?? null] as $side) {
                if (is_string($side) && $side !== '') {
                    $linked[$side] = true;
                }
            }
        }
    }
    $targets = [];
    $skipped = [];
    foreach ($nodes as $id => $node) {
        $id = (string) $id;
        if ((string) ($node['floor'] ?? '') !== 'outside' || (string) ($node['type'] ?? '') !== 'facility' || !empty($node['door'])) {
            continue;
        }
        $key = km_map_check_building_text($node['name'] ?? '');
        $hasFloors = false;
        if (mb_strlen($key) >= 2) {
            foreach ($nodes as $other) {
                if (!isset($skipFloors[(string) ($other['floor'] ?? '')]) && str_contains(km_map_check_building_text($other['transfer'] ?? ''), $key)) {
                    $hasFloors = true;
                    break;
                }
            }
            foreach ($hasFloors ? [] : $buildingFloors as $floor) {
                foreach ((array) ($floor['keywords'] ?? []) as $word) {
                    $w = km_map_check_building_text($word);
                    if ($w !== '' && str_contains($key, $w)) {
                        $hasFloors = true;
                        break 2;
                    }
                }
            }
        }
        if ($hasFloors) {
            continue;
        }
        if (!isset($linked[$id])) {
            $skipped[] = ['id' => $id, 'reason' => $outside === null
                ? '外の通路の網が置かれていません(部屋は網でしか案内できません)'
                : '外の通路の網につながっていません(部屋にすると行き先にできなくなります。今は近くの出入口まで案内しています)'];
            continue;
        }
        $targets[] = ['id' => $id, 'entrances' => count((array) ($node['entrances'] ?? []))];
    }
    return ['targets' => $targets, 'skipped' => $skipped];
}

/** 部屋にする候補の印(下見と書き込みの間に地図が変わっていないかを見る。id を並べた sha256) */
function km_map_check_outdoor_rooms_digest(array $plan): string
{
    $ids = array_map(static fn (array $t): string => $t['id'], $plan['targets']);
    sort($ids, SORT_STRING);
    return hash('sha256', implode(',', $ids));
}

/*
 * ======== 最後の点検の件数 ========(2026-12-12、段 38-1。利用者の文書 K-2「地図の点検の件数を今やることに」)
 *
 * 点検は網と全地点で届くかを計算して重い。ダッシュボードを開くたびには回さず、**点検の画面を開いたときの件数と時刻**を
 * km_settings に残し、ダッシュボード(admin/_inc/todo.php)はそれを読む。値は {"n":件数,"at":UNIX 時刻}(255 字に収まる)
 */
const KM_MAP_CHECK_LAST_SETTING = 'map_check_last';

/**
 * 点検の画面の件数。**純粋関数**。並べる節(届かない地点・名前・英語…)の地点の数と、名前と階が同じ組の数を足す。
 * 表記の揺れ(トイレの書き方・建物名の揺れ)は「見て決める」もので直す件数ではないので入れない。
 *
 * @param list<array{0:string, 1:string, 2:list<string>}> $sections admin/map-check.php の $sections
 * @param list<mixed> $duplicates km_map_check_duplicates の結果
 */
function km_map_check_issue_total(array $sections, array $duplicates): int
{
    $total = count($duplicates);
    foreach ($sections as $section) {
        $total += count((array) ($section[2] ?? []));
    }
    return $total;
}

/** 点検の件数を残す(点検の画面を GET で開いたとき)。書けなくても画面は出す(呼ぶ側で握る) */
function km_map_check_last_write(PDO $pdo, int $count, int $at): void
{
    require_once __DIR__ . '/settings.php';
    km_setting_set($pdo, KM_MAP_CHECK_LAST_SETTING, (string) json_encode(['n' => max(0, $count), 'at' => $at]));
}

/** @return array{count:int, at:int}|null まだ点検していない・読めない形なら null */
function km_map_check_last_read(PDO $pdo): ?array
{
    require_once __DIR__ . '/settings.php';
    return km_map_check_last_parse(km_setting_get($pdo, KM_MAP_CHECK_LAST_SETTING, ''));
}

/** km_settings の値を読む。**純粋関数**(check.php が試す) */
function km_map_check_last_parse(string $value): ?array
{
    $data = json_decode($value, true);
    if (!is_array($data) || !is_int($data['n'] ?? null) || !is_int($data['at'] ?? null) || $data['at'] <= 0) {
        return null;
    }
    return ['count' => max(0, $data['n']), 'at' => $data['at']];
}
