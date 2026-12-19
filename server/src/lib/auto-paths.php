<?php

declare(strict_types=1);

/**
 * 見取り図から作った「通路の網」(2026-11-27、段 25-1。道ノードを使わない経路の試し・Beta)。
 *
 * - **作るのは管理画面**(admin/map-auto-paths.php が Main/auto-paths.js で 1 階ずつ作り、admin/api/map-areas.php へ送る)。
 *   来場者の端末では作らない(1600×1200 で 1 階 1〜3 秒)
 * - 記録は表 km_map_auto_paths に階ごと 1 行(source・inputs_sig・paths・updated_at)。km_map_area_centers と同じく、**表を作るのは置く・外すときだけ**
 * - **source は作ったときの床の画像の URL**(版の印 ?v= 付き)。床を差し替えたら公開の地図には出さない(km_auto_paths_for)
 * - **inputs_sig は材料(地点・区画の印・壁の線)の印**。変わったら管理画面に「作り直してください」と出す(公開の地図はそのまま使う。
 *   地点が動いたときの扱いは公開の地図の側。段 25-2)
 * - paths の形: {v:1|2, algo?, points:[[x,y]], lines:[[a,b,距離(,1=近道)]], links:{地点の id:{at:[x,y], via:[[扉x|null, 扉y|null, 網の点(, 前室の中の点の並び)]]}}, stats}。
 *   座標は Web の地図と同じ(y は上向き・小数 1 桁)。stats は管理画面だけ(公開の地図には出さない)
 * - v 2(段 26-3): via の 4 つ目に前室の中の点の並び [[x,y], …](8 点まで・扉の座標が要る)。algo は作り方の版(古いと管理画面に「作り直して」)
 * - 対象は 1〜5F・外全体図・別棟(段 33-2。KM_AUTO_PATHS_FLOORS と lib/building-floors.php の階。管理画面で作れる階は Main/auto-paths.js の AUTO_PATH_FLOORS)
 * - 段 33-2: 色分けの画像から作った網は、扉の並び doors([扉 uuid, x, y, 網の点|null, 側 A の地点|null, 側 B の地点|null, 種類])と、
 *   入れない場所の地点 noEntry を持つ(在るときだけ。v は 2 のまま = 古いアプリが網を捨てない)。扉の線と名前・接続 ID は表 km_map_doors(lib/map-doors.php)。
 *   網を置くとき、その階の扉の表を一緒に置き換える
 */

require_once __DIR__ . '/db.php';
require_once __DIR__ . '/map-doors.php';

const KM_AUTO_PATHS_TABLE = 'km_map_auto_paths';
/** 網を作る階(別棟は lib/building-floors.php の階も。km_auto_paths_floor_allowed) */
const KM_AUTO_PATHS_FLOORS = ['1', '2', '3', '4', '5', 'outside'];
/** 網の扉の並びの上限(扉の一覧と同じ) */
const KM_AUTO_PATHS_MAX_DOORS = KM_MAP_DOORS_MAX;
const KM_AUTO_PATHS_MAX_POINTS = 8000;
const KM_AUTO_PATHS_MAX_LINES = 16000;
const KM_AUTO_PATHS_MAX_LINKS = 3000;
/** つなぎ 1 つの経由(扉)の上限。段 33-4 で 3 → 32(色分けの画像では大きな部屋に扉が 9 つあった。Main/auto-paths.js の LINK_VIA_MAX と同じ) */
const KM_AUTO_PATHS_MAX_VIA = 32;
const KM_AUTO_PATHS_MAX_COORD = 100000.0;
const KM_AUTO_PATHS_MAX_CHAIN = 8;
/** 今の作り方の版(Main/auto-paths.js の ALGO_VERSION と同じ。段 30-6 で 3・段 31 で 4・段 32-2 で 5・段 32-5 で 6・段 33-3 で 7・段 51 で 8)。これより古い網は管理画面に「作り直して」と出す */
const KM_AUTO_PATHS_ALGO = 8;
/** 扉の確かめ(段 32-2)の先の種類と問題の語(Main/auto-paths.js の checkRoomDoors・DOOR_ISSUES と同じ) */
const KM_AUTO_PATHS_DOOR_KINDS = ['walk', 'room', 'ante', 'none', 'same'];
const KM_AUTO_PATHS_DOOR_ISSUES = ['none', 'same-area', 'not-on-wall', 'near-corner', 'too-close'];
const KM_AUTO_PATHS_MAX_LIST = 500;

/** 網を作る階か(1〜5F・外全体図・別棟)。**純粋関数** */
function km_auto_paths_floor_allowed(string $floorId): bool
{
    require_once __DIR__ . '/building-floors.php';
    return in_array($floorId, KM_AUTO_PATHS_FLOORS, true) || km_building_floor_is($floorId);
}

/** 数か(int / float で有限・範囲の中)。小数 1 桁にそろえる。**純粋関数** */
function km_auto_paths_coord(mixed $value): float
{
    if (!is_int($value) && !is_float($value)) {
        throw new InvalidArgumentException('通路の網の形が違います(座標)。');
    }
    $value = (float) $value;
    if (!is_finite($value) || $value < -KM_AUTO_PATHS_MAX_COORD || $value > KM_AUTO_PATHS_MAX_COORD) {
        throw new InvalidArgumentException('通路の網の座標が範囲の外です。');
    }
    return round($value, 1);
}

/**
 * 送られた網を検めてそろえる。形が違うものは断る(InvalidArgumentException)。**純粋関数**
 *
 * - 点は 8000・線は 16000・地点のつなぎは 3000・つなぎ 1 つの経由は 3 まで
 * - 線の両端は在る点で、同じ点どうしは断る。距離は 1 以上の整数
 * - 地点の id は 32 桁の 16 進(区画の印などは入れない)
 * - stats は数と短い一覧だけ残す(管理画面の表のため)
 *
 * @return array{v:int, points:list<list<float>>, lines:list<list<int>>, links:array<string, array{at:list<float>, via:list<list<float|int|null>>}>, stats:array<string, mixed>}
 */
function km_auto_paths_normalize(mixed $paths): array
{
    $version = is_array($paths) ? ($paths['v'] ?? null) : null;
    if (!is_array($paths) || ($version !== 1 && $version !== 2) || !is_array($paths['points'] ?? null) || !is_array($paths['lines'] ?? null)) {
        throw new InvalidArgumentException('通路の網の形が違います。');
    }
    $rawPoints = $paths['points'];
    $rawLines = $paths['lines'];
    $rawLinks = $paths['links'] ?? [];
    if (!array_is_list($rawPoints) || !array_is_list($rawLines) || !is_array($rawLinks)) {
        throw new InvalidArgumentException('通路の網の形が違います。');
    }
    if (count($rawPoints) > KM_AUTO_PATHS_MAX_POINTS || count($rawLines) > KM_AUTO_PATHS_MAX_LINES || count($rawLinks) > KM_AUTO_PATHS_MAX_LINKS) {
        throw new InvalidArgumentException('通路の網が大きすぎます(点 ' . KM_AUTO_PATHS_MAX_POINTS . '・線 ' . KM_AUTO_PATHS_MAX_LINES . '・地点 ' . KM_AUTO_PATHS_MAX_LINKS . ' まで)。');
    }
    $points = [];
    foreach ($rawPoints as $point) {
        if (!is_array($point) || !array_is_list($point) || count($point) !== 2) {
            throw new InvalidArgumentException('通路の網の形が違います(点)。');
        }
        $points[] = [km_auto_paths_coord($point[0]), km_auto_paths_coord($point[1])];
    }
    $pointCount = count($points);
    $isIndex = static fn (mixed $v): bool => is_int($v) && $v >= 0 && $v < $pointCount;
    $lines = [];
    foreach ($rawLines as $line) {
        if (!is_array($line) || !array_is_list($line) || (count($line) !== 3 && count($line) !== 4)) {
            throw new InvalidArgumentException('通路の網の形が違います(線)。');
        }
        [$a, $b, $d] = $line;
        if (!$isIndex($a) || !$isIndex($b) || $a === $b || !is_int($d) || $d < 1 || $d > (int) KM_AUTO_PATHS_MAX_COORD * 2) {
            throw new InvalidArgumentException('通路の網の形が違います(線の端か距離)。');
        }
        if (count($line) === 4 && $line[3] !== 1) {
            throw new InvalidArgumentException('通路の網の形が違います(近道の印)。');
        }
        $lines[] = count($line) === 4 ? [$a, $b, $d, 1] : [$a, $b, $d];
    }
    $links = [];
    foreach ($rawLinks as $id => $link) {
        $id = (string) $id;
        if (preg_match('/\A[0-9a-f]{32}\z/', $id) !== 1 || !is_array($link) || !is_array($link['at'] ?? null) || !is_array($link['via'] ?? null)) {
            throw new InvalidArgumentException('通路の網の形が違います(地点のつなぎ)。');
        }
        $at = $link['at'];
        $via = $link['via'];
        if (!array_is_list($at) || count($at) !== 2 || !array_is_list($via) || $via === [] || count($via) > KM_AUTO_PATHS_MAX_VIA) {
            throw new InvalidArgumentException('通路の網の形が違います(地点のつなぎ)。');
        }
        $outVia = [];
        foreach ($via as $step) {
            // 4 つ目(前室の中の点の並び)は v 2 だけ
            $size = is_array($step) && array_is_list($step) ? count($step) : 0;
            if (($size !== 3 && !($size === 4 && $version === 2)) || !$isIndex($step[2])) {
                throw new InvalidArgumentException('通路の網の形が違います(つなぎの経由)。');
            }
            if ($size === 4 && ($step[0] === null || !is_array($step[3]) || !array_is_list($step[3]) || $step[3] === [] || count($step[3]) > KM_AUTO_PATHS_MAX_CHAIN)) {
                throw new InvalidArgumentException('通路の網の形が違います(前室の中の道)。');
            }
            if ($step[0] === null && $step[1] === null) {
                $outVia[] = [null, null, $step[2]];
            } elseif ($step[0] !== null && $step[1] !== null) {
                $out = [km_auto_paths_coord($step[0]), km_auto_paths_coord($step[1]), $step[2]];
                if ($size === 4) {
                    $chain = [];
                    foreach ($step[3] as $c) {
                        if (!is_array($c) || !array_is_list($c) || count($c) !== 2) {
                            throw new InvalidArgumentException('通路の網の形が違います(前室の中の道)。');
                        }
                        $chain[] = [km_auto_paths_coord($c[0]), km_auto_paths_coord($c[1])];
                    }
                    $out[] = $chain;
                }
                $outVia[] = $out;
            } else {
                throw new InvalidArgumentException('通路の網の形が違います(扉の座標)。');
            }
        }
        $links[$id] = ['at' => [km_auto_paths_coord($at[0]), km_auto_paths_coord($at[1])], 'via' => $outVia];
    }
    ksort($links);

    $algo = $paths['algo'] ?? 1;
    if (!is_int($algo) || $algo < 1 || $algo > 1000) {
        throw new InvalidArgumentException('通路の網の形が違います(作り方の版)。');
    }

    $out = ['v' => $version, 'algo' => $algo, 'points' => $points, 'lines' => $lines, 'links' => $links, 'stats' => km_auto_paths_stats($paths['stats'] ?? [])];
    // 作ったときの設定(段 32-3)。「扉は手で付けたものだけ」は true のときだけ残す(OFF の網は前と同じ形)
    if (is_array($paths['opts'] ?? null) && ($paths['opts']['manualOnly'] ?? null) === true) {
        // 色分けの画像で作った網(段 33-3)は paint も残す(管理画面が「画像で作った」と出す)
        $out['opts'] = ['manualOnly' => true] + (($paths['opts']['paint'] ?? null) === true ? ['paint' => true] : []);
    }
    // 段 33-2: 扉の並びと入れない場所(色分けの画像から作った網)。在るときだけ(無い網は前と同じ形)
    $doors = km_auto_paths_normalize_doors($paths['doors'] ?? [], $isIndex);
    if ($doors !== []) {
        $out['doors'] = $doors;
    }
    $noEntry = km_auto_paths_normalize_ids($paths['noEntry'] ?? [], '入れない場所');
    if ($noEntry !== []) {
        $out['noEntry'] = $noEntry;
    }
    return $out;
}

/**
 * 網の扉の並び(段 33-2)を検める。1 件は [扉 uuid, x, y, 網の点|null, 側 A の地点|null, 側 B の地点|null, 種類]。**純粋関数**
 *
 * @param callable(mixed): bool $isIndex 網の点の番号か
 * @return list<list<mixed>>
 */
function km_auto_paths_normalize_doors(mixed $raw, callable $isIndex): array
{
    if (!is_array($raw) || !array_is_list($raw)) {
        throw new InvalidArgumentException('通路の網の形が違います(扉の並び)。');
    }
    if (count($raw) > KM_AUTO_PATHS_MAX_DOORS) {
        throw new InvalidArgumentException('通路の網の扉が多すぎます(' . KM_AUTO_PATHS_MAX_DOORS . ' まで)。');
    }
    $isId = static fn (mixed $v): bool => is_string($v) && preg_match('/\A[0-9a-f]{32}\z/', $v) === 1;
    $doors = [];
    $seen = [];
    foreach ($raw as $door) {
        if (!is_array($door) || !array_is_list($door) || count($door) !== 7 || !$isId($door[0]) || isset($seen[$door[0]])
            || ($door[3] !== null && !$isIndex($door[3])) || ($door[4] !== null && !$isId($door[4])) || ($door[5] !== null && !$isId($door[5]))
            || !in_array($door[6], KM_MAP_DOORS_KINDS, true)) {
            throw new InvalidArgumentException('通路の網の形が違います(扉)。');
        }
        $seen[$door[0]] = true;
        $doors[] = [$door[0], km_auto_paths_coord($door[1]), km_auto_paths_coord($door[2]), $door[3], $door[4], $door[5], $door[6]];
    }
    return $doors;
}

/** 地点の id の並び(重なりは断る・500 まで)。**純粋関数** @return list<string> */
function km_auto_paths_normalize_ids(mixed $raw, string $label): array
{
    if (!is_array($raw) || !array_is_list($raw) || count($raw) > KM_AUTO_PATHS_MAX_LIST) {
        throw new InvalidArgumentException("通路の網の形が違います({$label})。");
    }
    $ids = [];
    foreach ($raw as $id) {
        if (!is_string($id) || preg_match('/\A[0-9a-f]{32}\z/', $id) !== 1 || in_array($id, $ids, true)) {
            throw new InvalidArgumentException("通路の網の形が違います({$label})。");
        }
        $ids[] = $id;
    }
    return $ids;
}

/** 管理画面の表に出す数と短い一覧だけを残す。**純粋関数** @return array<string, mixed> */
function km_auto_paths_stats(mixed $stats): array
{
    if (!is_array($stats)) {
        return [];
    }
    $out = [];
    // interRooms(段 30-6): 部屋どうしの扉で隣の部屋を通してつないだ部屋の数
    // doorIssues(段 32-2): 問題のある手の扉の数
    foreach (['walkable', 'points', 'lines', 'shortcuts', 'doors', 'anterooms', 'interRooms', 'doorIssues', 'ms'] as $key) {
        if (is_int($stats[$key] ?? null) && $stats[$key] >= 0) {
            $out[$key] = $stats[$key];
        }
    }
    // つながらない地点: [id, 理由]
    $unlinked = [];
    foreach (array_slice(is_array($stats['unlinked'] ?? null) ? array_values($stats['unlinked']) : [], 0, KM_AUTO_PATHS_MAX_LIST) as $item) {
        if (is_array($item) && is_string($item[0] ?? null) && preg_match('/\A[0-9a-f]{32}\z/', $item[0]) === 1 && is_string($item[1] ?? null) && preg_match('/\A[a-z-]{1,20}\z/', $item[1]) === 1) {
            $unlinked[] = [$item[0], $item[1]];
        }
    }
    $out['unlinked'] = $unlinked;
    // 前室を通した部屋(段 26-3): id だけ
    $through = [];
    foreach (array_slice(is_array($stats['through'] ?? null) ? array_values($stats['through']) : [], 0, KM_AUTO_PATHS_MAX_LIST) as $item) {
        if (is_string($item) && preg_match('/\A[0-9a-f]{32}\z/', $item) === 1) {
            $through[] = $item;
        }
    }
    $out['through'] = $through;
    // 手で決めた扉の部屋(段 26-4): [id, 決めた数, 使えた数]。段 29-1 から 4 つめに「向きの先に廊下が無かった数」(在るときだけ)
    $manual = [];
    foreach (array_slice(is_array($stats['manual'] ?? null) ? array_values($stats['manual']) : [], 0, KM_AUTO_PATHS_MAX_LIST) as $item) {
        if (is_array($item) && is_string($item[0] ?? null) && preg_match('/\A[0-9a-f]{32}\z/', $item[0]) === 1
            && is_int($item[1] ?? null) && is_int($item[2] ?? null) && $item[1] >= 1 && $item[1] <= 8 && $item[2] >= 0 && $item[2] <= $item[1]) {
            $missed = $item[3] ?? null;
            $manual[] = is_int($missed) && $missed > 0 && $missed <= $item[2] ? [$item[0], $item[1], $item[2], $missed] : [$item[0], $item[1], $item[2]];
        }
    }
    $out['manual'] = $manual;
    // 扉の確かめ(段 32-2): [地点 id, 扉の番号, 先の種類, 先の部屋の id|null, [問題]]。知らない語は落とす
    $isId = static fn (mixed $v): bool => is_string($v) && preg_match('/\A[0-9a-f]{32}\z/', $v) === 1;
    $doorChecks = [];
    foreach (array_slice(is_array($stats['doorChecks'] ?? null) ? array_values($stats['doorChecks']) : [], 0, KM_AUTO_PATHS_MAX_LIST) as $item) {
        if (!is_array($item) || !$isId($item[0] ?? null) || !is_int($item[1] ?? null) || $item[1] < 0 || $item[1] > 7
            || !in_array($item[2] ?? null, KM_AUTO_PATHS_DOOR_KINDS, true) || !is_array($item[4] ?? null)) {
            continue;
        }
        $issues = array_values(array_unique(array_filter($item[4], static fn (mixed $c): bool => in_array($c, KM_AUTO_PATHS_DOOR_ISSUES, true))));
        $doorChecks[] = [$item[0], $item[1], $item[2], $isId($item[3] ?? null) ? $item[3] : null, $issues];
    }
    $out['doorChecks'] = $doorChecks;
    // 扉を手で決めていない部屋(段 32-2。指示書の V6): id だけ
    $out['autoDoorRooms'] = array_values(array_filter(
        array_slice(is_array($stats['autoDoorRooms'] ?? null) ? array_values($stats['autoDoorRooms']) : [], 0, KM_AUTO_PATHS_MAX_LIST),
        $isId
    ));
    // 網の塊: 点の数・部屋の数・階段と出入口の数・箱
    $islands = [];
    foreach (array_slice(is_array($stats['islands'] ?? null) ? array_values($stats['islands']) : [], 0, KM_AUTO_PATHS_MAX_LIST) as $item) {
        if (!is_array($item) || !is_array($item['box'] ?? null) || count($item['box']) !== 4) {
            continue;
        }
        try {
            $box = array_map('km_auto_paths_coord', array_values($item['box']));
        } catch (InvalidArgumentException) {
            continue;
        }
        $islands[] = [
            'points' => max(0, (int) ($item['points'] ?? 0)), 'rooms' => max(0, (int) ($item['rooms'] ?? 0)),
            'transfers' => max(0, (int) ($item['transfers'] ?? 0)), 'box' => $box,
        ];
    }
    $out['islands'] = $islands;
    return $out;
}

/** 表を作る(置くとき・外すときだけ。公開の地図が読むときは作らない) */
function km_auto_paths_ensure_table(PDO $pdo): void
{
    $pdo->exec(<<<'SQL'
        CREATE TABLE IF NOT EXISTS km_map_auto_paths (
            floor_id VARCHAR(64) NOT NULL PRIMARY KEY,
            source VARCHAR(255) NOT NULL,
            inputs_sig VARCHAR(64) NOT NULL,
            paths MEDIUMTEXT NOT NULL,
            updated_at DATETIME NOT NULL
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
        SQL);
}

/**
 * 階ごとの網の記録。表が無い・読めなければ空(公開の地図を止めない)。形の崩れた行は飛ばす
 *
 * @return array<string, array{source:string, sig:string, at:string, paths:array}>
 */
function km_auto_paths_records(PDO $pdo): array
{
    try {
        $rows = $pdo->query('SELECT floor_id, source, inputs_sig, paths, updated_at FROM km_map_auto_paths')->fetchAll(PDO::FETCH_ASSOC);
    } catch (Throwable) {
        // まだ一度も作っていない(表が無い)
        return [];
    }
    $records = [];
    foreach ($rows as $row) {
        $floorId = (string) $row['floor_id'];
        if (!km_auto_paths_floor_allowed($floorId)) {
            continue;
        }
        try {
            $paths = km_auto_paths_normalize(json_decode((string) $row['paths'], true));
        } catch (Throwable) {
            continue;
        }
        $records[$floorId] = ['source' => (string) $row['source'], 'sig' => (string) $row['inputs_sig'], 'at' => (string) $row['updated_at'], 'paths' => $paths];
    }
    return $records;
}

/**
 * 公開の地図に渡す網。**作ったときの床の画像と今の床の画像が同じときだけ**(床を差し替えたら null)。
 * 地点のつなぎは**この人に出している地点の分だけ**($visibleNodes のキー)。stats は外す。**純粋関数**
 *
 * @param array{source:string, sig:string, at:string, paths:array}|null $record
 * @param array<string, mixed> $visibleNodes km_map_data の nodes(id がキー)
 * @return array{v:int, points:list, lines:list, links:array}|null
 */
function km_auto_paths_for(string $floorImageUrl, ?array $record, array $visibleNodes): ?array
{
    // 段 33-2: 廊下の無い棟(機械工場など)は網の点が無く、扉だけを持つ
    if ($record === null || $record['source'] !== $floorImageUrl || ($record['paths']['points'] === [] && ($record['paths']['doors'] ?? []) === [])) {
        return null;
    }
    $paths = $record['paths'];
    $out = [
        'v' => $paths['v'],
        'points' => $paths['points'],
        'lines' => $paths['lines'],
        'links' => (object) array_intersect_key($paths['links'], $visibleNodes),
    ];
    // 段 33-2: 扉の並び(両側の地点は出している地点だけ。出していなければ null)と入れない場所(出している地点だけ)
    if (($paths['doors'] ?? []) !== []) {
        $out['doors'] = array_map(static function (array $door) use ($visibleNodes): array {
            foreach ([4, 5] as $k) {
                if ($door[$k] !== null && !array_key_exists($door[$k], $visibleNodes)) {
                    $door[$k] = null;
                }
            }
            return $door;
        }, $paths['doors']);
    }
    $noEntry = array_values(array_filter($paths['noEntry'] ?? [], static fn (string $id): bool => array_key_exists($id, $visibleNodes)));
    if ($noEntry !== []) {
        $out['noEntry'] = $noEntry;
    }
    return $out;
}

/**
 * 公開の地図に渡す、階ごとの網(api/map-data.php?autoPaths=1)。対象の階(1〜5F)で、今の床の画像で作ったものだけ。**純粋関数**
 *
 * @param array{floors:array, nodes:array} $data km_map_data の結果(来場者として読んだもの)
 * @param array<string, array{source:string, sig:string, at:string, paths:array}> $records
 * @return array<string, array>
 */
function km_auto_paths_public(array $data, array $records): array
{
    $out = [];
    foreach ((array) ($data['floors'] ?? []) as $floor) {
        $id = (string) ($floor['id'] ?? '');
        if (!km_auto_paths_floor_allowed($id)) {
            continue;
        }
        $paths = km_auto_paths_for((string) ($floor['svgPath'] ?? ''), $records[$id] ?? null, (array) ($data['nodes'] ?? []));
        if ($paths !== null) {
            $out[$id] = $paths;
        }
    }
    return $out;
}

/**
 * 材料の印(地点・区画の印・壁の線・床の画像)。km_area_paint_inputs の 1 階分から作る。**純粋関数**。
 * 名前は入れない(名前を直しても網は変わらない)。座標は小数 1 桁にそろえる(読み直しの誤差で変わらないように)
 *
 * @param array<string, mixed> $floorInput
 */
function km_auto_paths_inputs_sig(array $floorInput): string
{
    $r = static fn (mixed $v): float => round((float) $v, 1);
    $seeds = [];
    foreach ((array) ($floorInput['seeds'] ?? []) as $seed) {
        $item = [
            (string) ($seed['uuid'] ?? ''), (string) ($seed['type'] ?? ''), $r($seed['x'] ?? 0), $r($seed['y'] ?? 0),
            $r($seed['nodeX'] ?? $seed['x'] ?? 0), $r($seed['nodeY'] ?? $seed['y'] ?? 0),
            $seed['kind'] ?? null, !empty($seed['tappable']),
        ];
        // 部屋の扉(段 26-4)。在るときだけ足す(扉の無い地点の印は前と同じ = 置いてある網が「古い」にならない)
        if (!empty($seed['doors']) && is_array($seed['doors'])) {
            // 向き(段 29-1)は在る扉だけ足す(向きの無い扉の印は前と同じ = 置いてある網が「古い」にならない)
            $item[] = array_map(static function (mixed $d) use ($r): array {
                $d = (array) $d;
                $point = [$r($d[0] ?? 0), $r($d[1] ?? 0)];
                return isset($d[2]) && is_numeric($d[2]) ? array_merge($point, [(int) $d[2]]) : $point;
            }, array_values($seed['doors']));
        }
        // 部屋の通り抜け(段 32-4)。決めてあるときだけ足す(自動の部屋の印は前と同じ = 置いてある網が「古い」にならない)
        if (isset($seed['passThrough']) && is_bool($seed['passThrough'])) {
            $item[] = ['pass' => $seed['passThrough']];
        }
        $seeds[] = $item;
    }
    usort($seeds, static fn (array $p, array $q): int => strcmp($p[0], $q[0]));
    $walls = [];
    foreach ((array) ($floorInput['walls'] ?? []) as $wall) {
        $walls[] = array_map($r, array_values((array) $wall));
    }
    sort($walls);
    $material = [
        (string) ($floorInput['imageUrl'] ?? ''), $floorInput['coordWidth'] ?? null, $floorInput['coordHeight'] ?? null, $seeds, $walls,
    ];
    return substr(hash('sha256', (string) json_encode($material, JSON_UNESCAPED_SLASHES | JSON_PRESERVE_ZERO_FRACTION)), 0, 32);
}

/**
 * 管理画面の材料(km_area_paint_inputs の結果)に、網の状態と材料の印を足す。**純粋関数**
 *
 * - autoPaths: 対象の階でなければ付けない。作っていなければ null
 * - current: 今の床の画像で作ったか・fresh: 材料が作ったときと同じか
 *
 * @param list<array<string, mixed>> $inputs
 * @param array<string, array{source:string, sig:string, at:string, paths:array}> $records
 * @return list<array<string, mixed>>
 */
function km_auto_paths_attach(array $inputs, array $records): array
{
    foreach ($inputs as &$floor) {
        $id = (string) ($floor['floor'] ?? '');
        if (!km_auto_paths_floor_allowed($id)) {
            continue;
        }
        $sig = km_auto_paths_inputs_sig($floor);
        $floor['inputsSig'] = $sig;
        $record = $records[$id] ?? null;
        $floor['autoPaths'] = $record === null ? null : [
            'at' => $record['at'],
            'current' => $record['source'] === (string) ($floor['imageUrl'] ?? ''),
            'fresh' => $record['sig'] === $sig,
            'algo' => $record['paths']['algo'] ?? 1,
            'algoNow' => KM_AUTO_PATHS_ALGO,
            // 「扉は手で付けたものだけ」で作ったか(段 32-3。管理画面のチェックの初めの値)
            'manualOnly' => ($record['paths']['opts']['manualOnly'] ?? false) === true,
            // 色分けの画像で作ったか(段 33-4。管理画面が「画像で作った」と出す)
            'paint' => ($record['paths']['opts']['paint'] ?? false) === true,
            'stats' => $record['paths']['stats'],
            'points' => count($record['paths']['points']),
            'lines' => count($record['paths']['lines']),
            'links' => count($record['paths']['links']),
            // 扉の両側の地点(段 33-4。[uuid, 側 A, 側 B]。管理画面の乗り継ぎの組の案が、外の扉の面している建物を知るのに使う)。扉の無い網は空
            'doorSides' => array_map(static fn (array $d): array => [$d[0], $d[4], $d[5]], $record['paths']['doors'] ?? []),
        ];
        /*
         * 網の点(段 33-8。Web の座標)。「地図の色分け」が道として数える(Main/area-segmentation.js の netSeeds)。
         * 道ノードをやめた廊下が階段の色にならないように。床の画像が替わった網の点は使わない(位置が合わない)。
         * 材料の印(inputsSig)には入れない(網を作り直すたびに網が「古い」にならないように)
         */
        $floor['netPoints'] = $record !== null && $record['source'] === (string) ($floor['imageUrl'] ?? '')
            ? array_values(array_filter($record['paths']['points'], 'is_array'))
            : [];
    }
    unset($floor);
    return $inputs;
}

/**
 * 網を置く。床の画像か材料がその間に変わっていたら断る(古い材料で作ったものを置かない)。返すのは記録
 *
 * 段 33-2: **その階の扉の表(km_map_doors)を網と一緒に置き換える**。網の扉の並び(doors)と扉の一覧($doorList)の uuid は
 * 同じ顔ぶれでなければ断る。扉の無い網(色分けの画像を選ばずに作った網)を置くと、その階の扉は消える(管理画面が先に確かめる。段 33-4)
 *
 * @param string $expectedSig 管理画面が作るときに受け取った材料の印
 * @param string $currentSig 今の材料の印(呼ぶ側が km_area_paint_inputs から作る)
 * @param mixed $doorList 扉の一覧(km_map_doors_normalize の形)。扉の無い網なら null か空
 * @return array{source:string, at:string, points:int, lines:int, links:int, doors:int}
 */
function km_auto_paths_save(PDO $pdo, string $floorId, string $source, string $expectedSig, string $currentSig, mixed $paths, ?int $now = null, mixed $doorList = null): array
{
    require_once __DIR__ . '/map-data.php';
    if (!km_auto_paths_floor_allowed($floorId)) {
        throw new InvalidArgumentException('その階には通路の網を作れません。');
    }
    $statement = $pdo->prepare('SELECT svg_path FROM km_map_floors WHERE id = ?');
    $statement->execute([$floorId]);
    $svgPath = $statement->fetchColumn();
    if (!is_string($svgPath) || $svgPath === '') {
        throw new InvalidArgumentException('その階はありません。');
    }
    if ($source !== km_map_floor_image_endpoint($floorId, $svgPath)) {
        throw new InvalidArgumentException('作っている間に床の画像が変わりました。ページを読み込み直して、もう一度作ってください。');
    }
    if ($expectedSig === '' || !hash_equals($currentSig, $expectedSig)) {
        throw new InvalidArgumentException('作っている間に地点か壁の線が変わりました。ページを読み込み直して、もう一度作ってください。');
    }
    $normalized = km_auto_paths_normalize($paths);
    $doorRows = km_auto_paths_door_rows($floorId, $normalized, $doorList);
    $at = date('Y-m-d H:i:s', $now ?? time());
    // 表を作るのは取引の前(MySQL の CREATE TABLE は取引を勝手に閉じる)
    km_auto_paths_ensure_table($pdo);
    km_map_doors_ensure_table($pdo);
    $pdo->beginTransaction();
    try {
        $pdo->prepare(
            'INSERT INTO km_map_auto_paths (floor_id, source, inputs_sig, paths, updated_at) VALUES (?, ?, ?, ?, ?)
             ON DUPLICATE KEY UPDATE source = VALUES(source), inputs_sig = VALUES(inputs_sig), paths = VALUES(paths), updated_at = VALUES(updated_at)'
        )->execute([$floorId, $source, $currentSig, (string) json_encode(['links' => (object) $normalized['links'], 'stats' => (object) $normalized['stats']] + $normalized, JSON_UNESCAPED_SLASHES | JSON_PRESERVE_ZERO_FRACTION), $at]);
        km_map_doors_replace_floor($pdo, $floorId, $doorRows, $at);
        $pdo->commit();
    } catch (Throwable $exception) {
        $pdo->rollBack();
        throw $exception;
    }

    return ['source' => $source, 'at' => $at, 'points' => count($normalized['points']), 'lines' => count($normalized['lines']), 'links' => count($normalized['links']), 'doors' => count($doorRows)];
}

/**
 * 網と一緒に置く扉の一覧を検める(段 33-2)。網の扉の並びと uuid の顔ぶれが同じでなければ断る。**純粋関数**
 *
 * @param array<string, mixed> $normalized km_auto_paths_normalize の結果
 * @return list<array<string, mixed>>
 */
function km_auto_paths_door_rows(string $floorId, array $normalized, mixed $doorList): array
{
    $rows = $doorList === null ? [] : km_map_doors_normalize($floorId, $doorList);
    $inNet = array_column($normalized['doors'] ?? [], 0);
    $inList = array_column($rows, 'uuid');
    sort($inNet);
    sort($inList);
    if ($inNet !== $inList) {
        throw new InvalidArgumentException('通路の網の扉と扉の一覧が合いません。ページを読み込み直して、もう一度作ってください。');
    }
    return $rows;
}

/** 網を外す(公開の地図はその階を今の道で探す)。段 33-2: その階の扉も消す(扉は網と一緒に置く) */
function km_auto_paths_clear(PDO $pdo, string $floorId): void
{
    km_auto_paths_ensure_table($pdo);
    $pdo->prepare('DELETE FROM km_map_auto_paths WHERE floor_id = ?')->execute([$floorId]);
    km_map_doors_ensure_table($pdo);
    $pdo->prepare('DELETE FROM km_map_doors WHERE floor_id = ?')->execute([$floorId]);
}
