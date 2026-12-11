<?php

declare(strict_types=1);

/**
 * 場所ごとの色分けした床の画像(2026-10-30、高専祭の振り返りのフェーズ 1 の 3)。
 *
 * アプリは床の線画を区画に分けて、中の地点の種類で塗る(AreaSegmentation.kt)。Website にも同じ色分けを出す。
 *
 * - **塗るのは管理画面**(admin/map-areas.php が Main/area-segmentation.js で各階を塗り、admin/api/map-areas.php へ送る)。
 *   来場者の端末では計算しない(1600×1200 で数百 ms。遅い端末のズームを邪魔しない)
 * - 置き場は uploads/(配備に消されない。nginx が直の配信を塞いである)。配るのは api/floor-image.php?floor=…&area=1(地図の錠の内側)
 * - 記録は km_settings に階ごと(`map_area:<階>` = {"file","source","at"})。**source は塗ったときの床の画像の URL**(版の印 ?v= 付き)。
 *   床の画像を差し替えたら URL が変わるので、古い塗りは使わない(公開の地図は塗っていない床に戻る)
 * - 材料(地点・壁の線・手で決めた種類と色)はアプリと同じもの(km_map_data の管理者向け・km_map_node_area)
 */

require_once __DIR__ . '/db.php';
require_once __DIR__ . '/uploads.php';
require_once __DIR__ . '/raster-image.php';
require_once __DIR__ . '/settings.php';

const KM_AREA_PAINT_SETTING_PREFIX = 'map_area:';
const KM_AREA_PAINT_MAX_BYTES = 8 * 1024 * 1024;
const KM_AREA_PAINT_MAX_DIMENSION = 4096;
/** 区画を決めるのに使う地点の種類(Main/area-segmentation.js の AREA_SEED_TYPES。区画の印 area は表から足す) */
const KM_AREA_PAINT_SEED_TYPES = ['room', 'facility', 'road', 'stairs', 'entrance'];

/** 塗った画像のファイル名か。**純粋関数** */
function km_area_paint_name_valid(string $name): bool
{
    return preg_match('/\Aarea_[0-9a-f]{12}_[0-9a-f]{16}\.png\z/', $name) === 1;
}

/** 階ごとの記録。読めなければ空(公開の地図を止めない) @return array<string, array{file:string, source:string, at:string}> */
function km_area_paint_records(PDO $pdo): array
{
    try {
        km_settings_ensure_table($pdo);
        $statement = $pdo->prepare('SELECT name, value FROM km_settings WHERE name LIKE ?');
        $statement->execute([KM_AREA_PAINT_SETTING_PREFIX . '%']);
        $records = [];
        foreach ($statement->fetchAll(PDO::FETCH_ASSOC) as $row) {
            $value = json_decode((string) $row['value'], true);
            if (!is_array($value) || !is_string($value['file'] ?? null) || !is_string($value['source'] ?? null) || !km_area_paint_name_valid($value['file'])) {
                continue;
            }
            $records[substr((string) $row['name'], strlen(KM_AREA_PAINT_SETTING_PREFIX))] = [
                'file' => $value['file'], 'source' => $value['source'], 'at' => (string) ($value['at'] ?? ''),
                // どこで塗ったか(2026-11-07)。web = この管理画面・app = 管理アプリが塗った絵を送った(api/area-paint.php)
                'origin' => ($value['origin'] ?? '') === 'app' ? 'app' : 'web',
            ];
        }
        return $records;
    } catch (Throwable $exception) {
        error_log('km_area_paint_records: ' . $exception->getMessage());
        return [];
    }
}

/**
 * 公開の地図に出す塗った画像の URL。**塗ったときの床の画像と今の床の画像が同じときだけ**(床を差し替えたら null)。**純粋関数**
 *
 * @param array{file:string, source:string, at:string}|null $record
 */
function km_area_paint_url(string $floorId, string $floorImageUrl, ?array $record): ?string
{
    if ($record === null || $record['source'] !== $floorImageUrl || !km_area_paint_name_valid($record['file'])) {
        return null;
    }
    // 版はファイル名の後ろ(塗りの中身の SHA-256 の頭)。作り直せば URL が変わり、ブラウザの写しを使わない
    return '/api/floor-image.php?floor=' . rawurlencode($floorId) . '&area=1&v=' . substr($record['file'], -20, 16);
}

/**
 * 組み込みの床の区画の種類の画像(段 34、2026-12-07。利用者「区画の種類は色分けの画像で決める」)。
 * 色分けの画像(地図の正本・リポジトリの外)から scripts/map-source-build.ps1 が `Main/Picture/paint/<床の画像の名前>` に作る。
 * 差し替えた床(upload:)・名前が合わない・無いときは null(その階は地点で推し量る)。直リンクは nginx の `^/Main/Picture/` で塞がる
 */
function km_area_paint_kind_file(string $svgPath): ?string
{
    if (str_starts_with($svgPath, 'upload:')) {
        return null;
    }
    $name = basename(str_replace('\\', '/', $svgPath));
    if ($name === '' || str_starts_with($name, '.') || !str_ends_with(strtolower($name), '.png')) {
        return null;
    }
    $path = __DIR__ . '/../Main/Picture/paint/' . $name;
    return is_file($path) ? $path : null;
}

/**
 * 種類の画像の URL(管理画面「地図の色分け」が塗るときに読む。api/floor-image.php の ?paint=1 は管理者だけ)。
 * 版は種類の画像の更新時刻。無ければ null
 */
function km_area_paint_kind_url(string $floorId, string $svgPath): ?string
{
    $file = km_area_paint_kind_file($svgPath);
    if ($file === null) {
        return null;
    }
    return '/api/floor-image.php?floor=' . rawurlencode($floorId) . '&paint=1&v=' . (string) (int) @filemtime($file);
}

/** 塗った画像のファイル。名前が合わない・無ければ null */
function km_area_paint_file(string $name): ?string
{
    if (!km_area_paint_name_valid($name)) {
        return null;
    }
    $path = km_upload_dir() . DIRECTORY_SEPARATOR . $name;
    return is_file($path) ? $path : null;
}

/**
 * 塗った画像を置く。床の画像がその間に差し替わっていたら断る(古い床で塗ったものを出さない)。
 * 置いたら前のファイルは消す。返すのは記録
 *
 * @return array{file:string, source:string, at:string}
 */
function km_area_paint_save(PDO $pdo, string $floorId, string $source, string $png, ?int $now = null, string $origin = 'web'): array
{
    require_once __DIR__ . '/map-data.php';
    $statement = $pdo->prepare('SELECT svg_path FROM km_map_floors WHERE id = ?');
    $statement->execute([$floorId]);
    $svgPath = $statement->fetchColumn();
    if (!is_string($svgPath) || $svgPath === '') {
        throw new InvalidArgumentException('その階はありません。');
    }
    if ($source !== km_map_floor_image_endpoint($floorId, $svgPath)) {
        throw new InvalidArgumentException('塗っている間に床の画像が変わりました。ページを読み込み直して、もう一度作ってください。');
    }
    $checked = km_raster_image_check($png, KM_AREA_PAINT_MAX_BYTES, KM_AREA_PAINT_MAX_DIMENSION);
    if ($checked['ext'] !== 'png') {
        throw new InvalidArgumentException('PNG ではありません。');
    }
    $dir = km_upload_dir();
    if (!is_dir($dir) && !mkdir($dir, 0775, true) && !is_dir($dir)) {
        throw new RuntimeException('保存先ディレクトリを作成できませんでした。');
    }
    $name = 'area_' . substr(hash('sha256', $floorId), 0, 12) . '_' . substr(hash('sha256', $png), 0, 16) . '.png';
    if (file_put_contents($dir . DIRECTORY_SEPARATOR . $name, $png, LOCK_EX) !== strlen($png)) {
        throw new RuntimeException('保存できませんでした。');
    }
    $previous = km_area_paint_records($pdo)[$floorId] ?? null;
    $record = ['file' => $name, 'source' => $source, 'at' => date('Y-m-d H:i:s', $now ?? time()), 'origin' => $origin === 'app' ? 'app' : 'web'];
    km_setting_set($pdo, KM_AREA_PAINT_SETTING_PREFIX . $floorId, (string) json_encode($record, JSON_UNESCAPED_SLASHES));
    if ($previous !== null && $previous['file'] !== $name && ($old = km_area_paint_file($previous['file'])) !== null) {
        @unlink($old);
    }
    return $record;
}

/**
 * 管理アプリが塗った絵を受け取る(2026-11-07、利用者の指示「場所の色分けの絵は Android アプリのものを持ってくる」。口は api/area-paint.php)。
 *
 * アプリは自分の下絵(res/drawable)を AreaSegmentation.kt で塗る。Website の組み込みの床の画像(Main/Picture)は**アプリの下絵と同じファイル**
 * (check.php が突き合わせる)なので、塗った絵をそのまま重ねられる。受け取るのは次のときだけ:
 *
 * - 階がアプリの階の表記(1F・OUTSIDE・BLDG_…)で、Website に在る
 * - その階の床の画像が**組み込みのまま**(管理画面で差し替えた階 = upload: は、アプリの下絵と違うので断る)
 * - PNG の幅と高さが、Website の床の画像と同じ
 *
 * @return array{floor:string, file:string, source:string, at:string, origin:string}
 */
function km_area_paint_save_from_app(PDO $pdo, string $appFloor, string $png, ?int $now = null): array
{
    require_once __DIR__ . '/app-map-convert.php';
    require_once __DIR__ . '/map-floors.php';
    require_once __DIR__ . '/map-data.php';
    $floorId = KM_APP_MAP_FLOOR_MAP[strtoupper(trim($appFloor))] ?? null;
    if ($floorId === null) {
        throw new InvalidArgumentException('知らない階です(' . mb_substr($appFloor, 0, 20) . ')。');
    }
    $statement = $pdo->prepare('SELECT svg_path FROM km_map_floors WHERE id = ?');
    $statement->execute([$floorId]);
    $svgPath = $statement->fetchColumn();
    if (!is_string($svgPath) || $svgPath === '') {
        throw new InvalidArgumentException('その階は Website にありません。');
    }
    if (km_map_floor_is_upload($svgPath)) {
        throw new InvalidArgumentException('この階(' . $floorId . ')は Website で床の画像を差し替えてあり、アプリの下絵と違うので受け取りません。Website の「地図の色分け」で作ってください。');
    }
    $file = km_map_floor_image_file($svgPath);
    $size = $file !== null ? @getimagesize($file) : false;
    if ($size === false) {
        throw new RuntimeException('Website の床の画像を読めませんでした。');
    }
    $checked = km_raster_image_check($png, KM_AREA_PAINT_MAX_BYTES, KM_AREA_PAINT_MAX_DIMENSION);
    if ($checked['ext'] !== 'png') {
        throw new InvalidArgumentException('PNG ではありません。');
    }
    if ((int) $checked['width'] !== (int) $size[0] || (int) $checked['height'] !== (int) $size[1]) {
        throw new InvalidArgumentException("絵の大きさ({$checked['width']}×{$checked['height']})が Website の床の画像({$size[0]}×{$size[1]})と違います。アプリの版が古い可能性があります。");
    }
    $record = km_area_paint_save($pdo, $floorId, km_map_floor_image_endpoint($floorId, $svgPath), $png, $now, 'app');

    return ['floor' => $floorId] + $record;
}

/*
 * 部屋の真ん中(2026-11-26、段 24。Beta「場所の印を部屋の真ん中に」)。
 *
 * 管理画面「地図の色分け」が Main/area-segmentation.js の roomCenters で階ごとに計算して送る。**塗りとは別に持つ**
 * (本番の塗りはほとんど管理アプリから送った絵で、区画の情報が無い。真ん中だけ作り直しても塗りは触らない)。
 * 記録は表 km_map_area_centers に階ごと 1 行(source・centers = {"<地点の id>":[x, y, 左, 下, 右, 上]} の JSON・updated_at)。
 * km_settings は値が 255 字までで、部屋が 3 つの階でも入らなかった(11-26 に手元で試して分かった)。
 * 座標は Web の地図と同じ(y は上向き)。source が今の床の画像と同じときだけ公開の地図に渡す(km_area_centers_for)
 */
const KM_AREA_CENTERS_TABLE = 'km_map_area_centers';
const KM_AREA_CENTERS_MAX = 2000;
const KM_AREA_CENTERS_MAX_COORD = 100000.0;

/**
 * 送られた真ん中を検めてそろえる。形が違うものは断る(InvalidArgumentException)。**純粋関数**
 *
 * @return array<string, list<float>>
 */
function km_area_centers_normalize(mixed $centers): array
{
    if (!is_array($centers)) {
        throw new InvalidArgumentException('部屋の真ん中の形が違います。');
    }
    if (count($centers) > KM_AREA_CENTERS_MAX) {
        throw new InvalidArgumentException('部屋の真ん中が多すぎます(1 つの階に ' . KM_AREA_CENTERS_MAX . ' まで)。');
    }
    $out = [];
    foreach ($centers as $id => $values) {
        $id = (string) $id;
        if (preg_match('/\A[0-9a-f]{32}\z/', $id) !== 1 || !is_array($values) || !array_is_list($values) || count($values) !== 6) {
            throw new InvalidArgumentException('部屋の真ん中の形が違います。');
        }
        $numbers = [];
        foreach ($values as $value) {
            if (!is_int($value) && !is_float($value)) {
                throw new InvalidArgumentException('部屋の真ん中の形が違います。');
            }
            $value = (float) $value;
            if (!is_finite($value) || $value < -KM_AREA_CENTERS_MAX_COORD || $value > KM_AREA_CENTERS_MAX_COORD) {
                throw new InvalidArgumentException('部屋の真ん中の座標が範囲の外です。');
            }
            $numbers[] = round($value, 2);
        }
        [$x, $y, $left, $bottom, $right, $top] = $numbers;
        if ($left > $right || $bottom > $top || $x < $left || $x > $right || $y < $bottom || $y > $top) {
            throw new InvalidArgumentException('部屋の真ん中が箱の外です。');
        }
        $out[$id] = $numbers;
    }
    ksort($out);
    return $out;
}

/** 表を作る(置くとき・外すときだけ。公開の地図が読むときは作らない) */
function km_area_centers_ensure_table(PDO $pdo): void
{
    $pdo->exec(<<<'SQL'
        CREATE TABLE IF NOT EXISTS km_map_area_centers (
            floor_id VARCHAR(64) NOT NULL PRIMARY KEY,
            source VARCHAR(255) NOT NULL,
            centers MEDIUMTEXT NOT NULL,
            updated_at DATETIME NOT NULL
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
        SQL);
}

/** 階ごとの真ん中の記録。表が無い・読めなければ空(公開の地図を止めない) @return array<string, array{source:string, at:string, centers:array<string, list<float>>}> */
function km_area_centers_records(PDO $pdo): array
{
    try {
        $rows = $pdo->query('SELECT floor_id, source, centers, updated_at FROM km_map_area_centers')->fetchAll(PDO::FETCH_ASSOC);
    } catch (Throwable) {
        // まだ一度も作っていない(表が無い)
        return [];
    }
    try {
        $records = [];
        foreach ($rows as $row) {
            try {
                $centers = km_area_centers_normalize(json_decode((string) $row['centers'], true));
            } catch (InvalidArgumentException) {
                continue;
            }
            $records[(string) $row['floor_id']] = ['source' => (string) $row['source'], 'at' => (string) $row['updated_at'], 'centers' => $centers];
        }
        return $records;
    } catch (Throwable $exception) {
        error_log('km_area_centers_records: ' . $exception->getMessage());
        return [];
    }
}

/**
 * 公開の地図に渡す真ん中。**作ったときの床の画像と今の床の画像が同じときだけ**(床を差し替えたら null)。**純粋関数**
 *
 * @param array{source:string, at:string, centers:array<string, list<float>>}|null $record
 * @return array<string, list<float>>|null
 */
function km_area_centers_for(string $floorImageUrl, ?array $record): ?array
{
    if ($record === null || $record['source'] !== $floorImageUrl || $record['centers'] === []) {
        return null;
    }
    return $record['centers'];
}

/**
 * 真ん中を置く。床の画像がその間に差し替わっていたら断る(塗りと同じ)。返すのは記録
 *
 * @return array{source:string, at:string, count:int}
 */
function km_area_centers_save(PDO $pdo, string $floorId, string $source, mixed $centers, ?int $now = null): array
{
    require_once __DIR__ . '/map-data.php';
    $statement = $pdo->prepare('SELECT svg_path FROM km_map_floors WHERE id = ?');
    $statement->execute([$floorId]);
    $svgPath = $statement->fetchColumn();
    if (!is_string($svgPath) || $svgPath === '') {
        throw new InvalidArgumentException('その階はありません。');
    }
    if ($source !== km_map_floor_image_endpoint($floorId, $svgPath)) {
        throw new InvalidArgumentException('計算している間に床の画像が変わりました。ページを読み込み直して、もう一度作ってください。');
    }
    $normalized = km_area_centers_normalize($centers);
    $at = date('Y-m-d H:i:s', $now ?? time());
    km_area_centers_ensure_table($pdo);
    $pdo->prepare(
        'INSERT INTO km_map_area_centers (floor_id, source, centers, updated_at) VALUES (?, ?, ?, ?)
         ON DUPLICATE KEY UPDATE source = VALUES(source), centers = VALUES(centers), updated_at = VALUES(updated_at)'
    )->execute([$floorId, $source, (string) json_encode((object) $normalized, JSON_UNESCAPED_SLASHES | JSON_PRESERVE_ZERO_FRACTION), $at]);
    return ['source' => $source, 'at' => $at, 'count' => count($normalized)];
}

/** 真ん中を外す */
function km_area_centers_clear(PDO $pdo, string $floorId): void
{
    km_area_centers_ensure_table($pdo);
    $pdo->prepare('DELETE FROM km_map_area_centers WHERE floor_id = ?')->execute([$floorId]);
}

/** 塗りを外す(公開の地図はその階を塗らない床に戻す)。部屋の真ん中も一緒に外す(段 24) */
function km_area_paint_clear(PDO $pdo, string $floorId): void
{
    $previous = km_area_paint_records($pdo)[$floorId] ?? null;
    km_settings_ensure_table($pdo);
    $pdo->prepare('DELETE FROM km_settings WHERE name = ?')->execute([KM_AREA_PAINT_SETTING_PREFIX . $floorId]);
    km_area_centers_clear($pdo, $floorId);
    if ($previous !== null && ($old = km_area_paint_file($previous['file'])) !== null) {
        @unlink($old);
    }
}

/**
 * エレベーターか(2026-11-27、段 26-2。階段が廊下の区画に重なるときの色分けでエレベーターを外す)。
 * 決め方は Main/dijkstra.js の Dijkstra.isElevator と同じ(接続 ID・見出し・名前・副題・種類 2 に「エレベーター」か「elevator」)。**純粋関数**
 */
function km_area_paint_is_elevator(array $node): bool
{
    $text = '';
    foreach (['transferGroupId', 'title', 'name', 'subtitle', 'type2'] as $key) {
        $value = $node[$key] ?? '';
        $text .= ' ' . mb_strtolower(is_scalar($value) ? (string) $value : '', 'UTF-8');
    }
    return str_contains($text, 'エレベーター') || str_contains($text, 'elevator');
}

/** uuid をそろえる(Web の地点の id はハイフン無しの小文字、アプリはハイフン付き)。**純粋関数** */
function km_area_paint_uuid(string $uuid): string
{
    return strtolower(str_replace('-', '', trim($uuid)));
}

/**
 * 塗る材料を階ごとに組み立てる。**純粋関数**(km_map_data の結果と km_map_node_area_all の結果を受ける)。
 * 座標は Web の地図と同じ(y は上向き。画素へは画面の JS が、範囲 coordWidth・coordHeight か画像の大きさで直す)。
 *
 * @param array{floors:array, nodes:array, edges:array} $data km_map_data($pdo, null, true)
 * @param array{overrides: array<string, array{kind:?string, color:?string}>, markers: list<array<string,mixed>>} $area
 * @param array<string, array{file:string, source:string, at:string}> $records
 * @param array<string, array{source:string, at:string, centers:array}> $centerRecords 部屋の真ん中の記録(段 24。km_area_centers_records)
 * @return list<array<string, mixed>>
 */
function km_area_paint_inputs(array $data, array $area, array $records, array $centerRecords = []): array
{
    require_once __DIR__ . '/app-map-convert.php';
    require_once __DIR__ . '/map-node-area.php';
    $overrides = [];
    foreach ($area['overrides'] as $uuid => $override) {
        $overrides[km_area_paint_uuid((string) $uuid)] = $override;
    }
    $color = static fn (?string $hex): ?int => $hex !== null && preg_match('/\A#[0-9A-Fa-f]{6}\z/', $hex) === 1 ? (int) hexdec(substr($hex, 1)) : null;

    $byFloor = [];
    foreach ($data['floors'] as $floor) {
        $id = (string) $floor['id'];
        $byFloor[$id] = [
            'floor' => $id,
            'label' => (string) ($floor['label'] ?? $id),
            'imageUrl' => (string) $floor['svgPath'],
            'coordWidth' => $floor['coordWidth'] ?? null,
            'coordHeight' => $floor['coordHeight'] ?? null,
            'outdoor' => $id === 'outside',
            'seeds' => [],
            'walls' => [],
            'roads' => [],
            'painted' => isset($records[$id]) ? ['at' => $records[$id]['at'], 'current' => $records[$id]['source'] === (string) $floor['svgPath'], 'origin' => $records[$id]['origin'] ?? 'web'] : null,
            // 部屋の真ん中(段 24)。作った日時・部屋の数・今の床の画像で作ったものか
            'centers' => isset($centerRecords[$id]) ? ['at' => $centerRecords[$id]['at'], 'count' => count($centerRecords[$id]['centers']), 'current' => $centerRecords[$id]['source'] === (string) $floor['svgPath']] : null,
        ];
    }
    foreach ($data['nodes'] as $id => $node) {
        $floorId = (string) ($node['floor'] ?? '');
        $type = (string) ($node['type'] ?? '');
        if (!isset($byFloor[$floorId]) || !in_array($type, KM_AREA_PAINT_SEED_TYPES, true)) {
            continue;
        }
        $override = $overrides[km_area_paint_uuid((string) $id)] ?? null;
        /*
         * 区画の矢印(2026-11-24、段 20。lib/map-node-area.php)があれば、地点の位置ではなく矢印の先の区画を塗る(アプリの areaInputs と同じ)。
         * 矢印の先はアプリの座標(y は下向き)で持っているので、区画の印と同じく Web の座標へ直す
         */
        $seedX = (float) $node['x'];
        $seedY = (float) $node['y'];
        $appFloor = array_search($floorId, KM_APP_MAP_FLOOR_MAP, true);
        $arrow = false;
        if (isset($override['pointX'], $override['pointY']) && is_string($appFloor)) {
            $arrow = true;
            $seedX = (float) $override['pointX'];
            $seedY = km_app_map_flip_y((float) $override['pointY'], km_app_map_floor_height($appFloor));
        }
        $byFloor[$floorId]['seeds'][] = [
            'uuid' => (string) $id, 'type' => $type, 'x' => $seedX, 'y' => $seedY,
            // イベントで隠した地点は、色は決めても押して開かない(アプリと同じ)
            'tappable' => empty($node['hidden']),
            'kind' => $override['kind'] ?? null, 'color' => $color($override['color'] ?? null),
            // 区画の矢印を付けた地点(わざと区画の外に置いてある)は、部屋の真ん中に動かさない(段 24)
            'arrow' => $arrow,
            // 通路の網(段 25-1。lib/auto-paths.php)の一覧と下見に出す名前と、地点の本当の位置(矢印のときは x・y が矢印の先)
            'name' => (string) ($node['name'] ?? ''),
            'nodeX' => (float) $node['x'], 'nodeY' => (float) $node['y'],
            // 階段がエレベーターか(段 26-2。廊下の区画に重なる階段は廊下の色にするが、エレベーターは除く)
            'elevator' => $type === 'stairs' && km_area_paint_is_elevator($node),
        ];
        // 出入口の接続 ID(段 33-4。通路の網を色分けの画像で作るとき、出入口の地点を扉へ移して接続 ID も引き継ぐ)。材料の印には入れない
        if ($type === 'entrance') {
            $transfer = $node['transferGroupId'] ?? null;
            $byFloor[$floorId]['seeds'][array_key_last($byFloor[$floorId]['seeds'])]['transferGroupId'] = is_string($transfer) && $transfer !== '' ? $transfer : null;
        }
        // 部屋の扉(段 26-4。lib/map-node-area.php)。アプリの座標(y は下向き)から Web の座標へ直す。在るときだけ載せる(形を変えない)
        if (isset($override['doors']) && is_string($appFloor) && in_array($type, KM_MAP_AREA_DOOR_TYPES, true)) {
            $height = km_app_map_floor_height($appFloor);
            $last = array_key_last($byFloor[$floorId]['seeds']);
            // 向き(段 29-1。3 つめ)は画素の向きのまま残す(網を作るときに画素へ戻すので、y の反転では変えない)
            $byFloor[$floorId]['seeds'][$last]['doors'] = array_map(
                static fn (array $d): array => isset($d[2])
                    ? [(float) $d[0], km_app_map_flip_y((float) $d[1], $height), (int) $d[2]]
                    : [(float) $d[0], km_app_map_flip_y((float) $d[1], $height)],
                $override['doors']
            );
        }
        // 部屋の通り抜け(段 32-4)。決めてある部屋だけ載せる(網は「通れない」部屋の中を通るつなぎを作らない)
        if (isset($override['passThrough']) && in_array($type, KM_MAP_AREA_PASS_TYPES, true)) {
            $byFloor[$floorId]['seeds'][array_key_last($byFloor[$floorId]['seeds'])]['passThrough'] = (bool) $override['passThrough'];
        }
    }
    // 区画の印はアプリの座標(y は下向き・階は 1F など)で持っている。Web の階と座標へ直す
    foreach ($area['markers'] as $marker) {
        $floorId = KM_APP_MAP_FLOOR_MAP[strtoupper((string) $marker['floor'])] ?? null;
        if ($floorId === null || !isset($byFloor[$floorId])) {
            continue;
        }
        $byFloor[$floorId]['seeds'][] = [
            'uuid' => (string) $marker['uuid'], 'type' => KM_MAP_AREA_MARKER_TYPE,
            'x' => (float) $marker['x'], 'y' => km_app_map_flip_y((float) $marker['y'], km_app_map_floor_height((string) $marker['floor'])),
            'tappable' => false, 'kind' => $marker['kind'], 'color' => $color($marker['color']),
        ];
    }
    foreach ($data['edges'] as $edge) {
        $a = $data['nodes'][(string) $edge['source']] ?? null;
        $b = $data['nodes'][(string) $edge['target']] ?? null;
        if ($a === null || $b === null || (string) $a['floor'] !== (string) $b['floor'] || !isset($byFloor[(string) $a['floor']])) {
            continue;
        }
        $segment = [(float) $a['x'], (float) $a['y'], (float) $b['x'], (float) $b['y']];
        if (!empty($edge['wall'])) {
            $byFloor[(string) $a['floor']]['walls'][] = $segment;
        } elseif (($a['type'] ?? '') === 'road' || ($b['type'] ?? '') === 'road') {
            // 今の道の線(段 25-1)。通路の網の下見で重ねて比べるだけ(網の材料には使わない)
            $byFloor[(string) $a['floor']]['roads'][] = $segment;
        }
    }
    foreach ($byFloor as &$floor) {
        // 並びを決めておく(同じ材料なら同じ塗り。アプリも uuid の順)
        usort($floor['seeds'], static fn (array $p, array $q): int => strcmp($p['uuid'], $q['uuid']));
    }
    unset($floor);

    return array_values($byFloor);
}
