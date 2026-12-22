<?php

declare(strict_types=1);

/**
 * アプリへ配る通路の網(2026-11-28、段 27-2a。api/app-auto-paths.php・アプリの AutoPathsClient.kt / AutoRoute.kt)。
 *
 * 網そのものは公開の地図と同じ(lib/auto-paths.php の km_auto_paths_public。今の床の画像で作った 1〜5F・外・別棟。KM_AUTO_PATHS_FLOORS)。
 * ここではそれを**アプリの座標**に直す:
 *
 * - 階は Web の '1' → アプリの '1F'・'outside' → 'OUTSIDE'(KM_APP_MAP_FLOOR_MAP)
 * - x はそのまま・**y は反転**(km_app_map_flip_y。アプリは下向き)。点・つなぎの at・扉・前室の中の点を全部直す
 * - 線(点の番号と距離)は反転しても同じなのでそのまま
 * - つなぎ(links)のキーは Web の地点 id のまま(アプリの uuid からハイフンを抜いた 32 字。km_app_map_node_id)。
 *   **配る地図にある地点の分だけ**に絞る(来場者に出さない地点の位置を、つなぎの at で漏らさない)
 *
 * 地図の包み(api/app-map.php)には混ぜない。包みは作り置きを流す形で、網は床の画像と網の記録で変わる(地図の版とは別に変わる)。
 */

require_once __DIR__ . '/auto-paths.php';
require_once __DIR__ . '/app-map-convert.php';

/**
 * 網 1 階分をアプリの座標へ。y だけ反転する(小数 2 桁にそろえる)。**純粋関数**
 *
 * @param array{v:int, points:list, lines:list, links:array|object} $paths km_auto_paths_for の結果
 * @param array<string, mixed>|null $allowedIds 残す地点の id(キー)。null は全部(管理者)
 * @return array{v:int, points:list<list<float>>, lines:list<list<int>>, links:object}
 */
function km_app_auto_paths_floor(array $paths, int $height, ?array $allowedIds): array
{
    $flip = static fn (mixed $y): float => round(km_app_map_flip_y((float) $y, $height), 2);
    $points = [];
    foreach ($paths['points'] as $point) {
        $points[] = [(float) $point[0], $flip($point[1])];
    }
    $links = [];
    foreach ((array) $paths['links'] as $id => $link) {
        $id = (string) $id;
        if ($allowedIds !== null && !array_key_exists($id, $allowedIds)) {
            continue;
        }
        $link = (array) $link;
        $via = [];
        foreach ((array) $link['via'] as $step) {
            if ($step[0] === null || $step[1] === null) {
                $via[] = [null, null, $step[2]];
                continue;
            }
            $out = [(float) $step[0], $flip($step[1]), $step[2]];
            if (isset($step[3]) && is_array($step[3])) {
                $out[] = array_map(static fn (array $c): array => [(float) $c[0], $flip($c[1])], $step[3]);
            }
            $via[] = $out;
        }
        $links[$id] = ['at' => [(float) $link['at'][0], $flip($link['at'][1])], 'via' => $via];
    }
    ksort($links, SORT_STRING);
    $out = ['v' => (int) $paths['v'], 'points' => $points, 'lines' => $paths['lines'], 'links' => (object) $links];
    /*
     * 扉の確かめ(段 32-2。管理アプリの診断と扉の窓が使う)。座標は無いので直さない。配る地図にある地点の分だけ(先の部屋の id も同じ)。
     * 無ければ項目を足さない(確かめの無い網の印は前と同じ)
     */
    $visible = static fn (mixed $id): bool => is_string($id) && ($allowedIds === null || array_key_exists($id, $allowedIds));
    $checks = [];
    foreach ((array) ($paths['checks'] ?? []) as $check) {
        if ($visible($check[0] ?? null)) {
            $checks[] = [$check[0], $check[1], $check[2], $visible($check[3] ?? null) ? $check[3] : null, $check[4]];
        }
    }
    if ($checks !== []) {
        $out['checks'] = $checks;
    }
    $autoDoorRooms = array_values(array_filter((array) ($paths['autoDoorRooms'] ?? []), $visible));
    if ($autoDoorRooms !== []) {
        $out['autoDoorRooms'] = $autoDoorRooms;
    }
    /*
     * 扉(段 33-5。色分けの画像で作った網だけ): [扉の id(Web の 32 字), x, y(反転), 網の点|null, 側 A|null, 側 B|null, 種類]。
     * 両側の地点は配る地図にあるものだけ(無ければ null)。入れない場所も配る地図にある地点だけ。無ければ項目を足さない(今の網の印は前と同じ)
     */
    $doors = [];
    foreach ((array) ($paths['doors'] ?? []) as $door) {
        $doors[] = [$door[0], (float) $door[1], $flip($door[2]), $door[3], $visible($door[4]) ? $door[4] : null, $visible($door[5]) ? $door[5] : null, $door[6]];
    }
    if ($doors !== []) {
        $out['doors'] = $doors;
    }
    $noEntry = array_values(array_filter((array) ($paths['noEntry'] ?? []), $visible));
    if ($noEntry !== []) {
        $out['noEntry'] = $noEntry;
    }
    return $out;
}

/**
 * アプリへ配る網(階 → 1 階分)。**純粋関数**
 *
 * @param list<array{id:string, svgPath:string}> $floors 階と、公開の地図と同じ床の画像の URL(km_map_floor_image_endpoint)
 * @param array<string, array{source:string, sig:string, at:string, paths:array}> $records km_auto_paths_records の結果
 * @param array<string, mixed>|null $appUuids 配る地図にある地点の uuid(キー)。null は絞らない(管理者)
 * @return array<string, array> アプリの階('1F' …)がキー
 */
function km_app_auto_paths_build(array $floors, array $records, ?array $appUuids): array
{
    $allowedIds = null;
    if ($appUuids !== null) {
        $allowedIds = [];
        foreach (array_keys($appUuids) as $uuid) {
            $allowedIds[km_app_map_node_id((string) $uuid)] = true;
        }
    }
    $out = [];
    foreach ($floors as $floor) {
        $webFloor = (string) ($floor['id'] ?? '');
        if (!km_auto_paths_floor_allowed($webFloor)) {
            continue;
        }
        $appFloor = km_app_map_app_floor($webFloor);
        $paths = km_auto_paths_for((string) ($floor['svgPath'] ?? ''), $records[$webFloor] ?? null, []);
        if ($appFloor === null || $paths === null) {
            continue;
        }
        // km_auto_paths_for の links は見せる地点で絞ったもの。ここでは絞る前の記録から、アプリの地点で絞り直す
        $paths['links'] = $records[$webFloor]['paths']['links'];
        // 扉の確かめ(段 32-2)。記録の stats から(公開の Web の地図には出さない)
        $paths['checks'] = $records[$webFloor]['paths']['stats']['doorChecks'] ?? [];
        $paths['autoDoorRooms'] = $records[$webFloor]['paths']['stats']['autoDoorRooms'] ?? [];
        // 扉と入れない場所(段 33-5)。km_auto_paths_for は見せる地点で絞るので、絞る前の記録から(アプリの地点で絞り直す)
        $paths['doors'] = $records[$webFloor]['paths']['doors'] ?? [];
        $paths['noEntry'] = $records[$webFloor]['paths']['noEntry'] ?? [];
        $out[$appFloor] = km_app_auto_paths_floor($paths, km_app_map_floor_height($webFloor), $allowedIds);
    }
    ksort($out, SORT_STRING);
    return $out;
}

/** 配る網の印(端末の haveSig と比べる)。**純粋関数** */
function km_app_auto_paths_sig(array $floors): string
{
    return substr(hash('sha256', (string) json_encode((object) $floors, JSON_UNESCAPED_SLASHES | JSON_PRESERVE_ZERO_FRACTION)), 0, 32);
}
