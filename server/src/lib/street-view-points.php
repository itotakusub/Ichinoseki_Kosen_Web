<?php

declare(strict_types=1);

/**
 * ストリートビューの点(2026-11-28、段 28-1)。
 *
 * 利用者の答え「道ノードは無いが画像はある感じで。ストリートビューの見れる点みたいなのを表示させる」。
 * 道ノードを消すと、そこに付けた 360° 写真が配られなくなる(写真は地点の uuid に付き、配る地図の地点だけを選ぶため)。
 * そこで、**地点とは別の「見られる点」**(階・x・y・名前)を持ち、写真をその点に付ける。
 *
 * - 写真の表(lib/panorama.php の km_node_panoramas)はそのまま使う。`node_uuid` に**点の uuid**(`sv-` + 32 桁)を入れる
 * - 点は経路・測位・区画には使わない。地図に印を出し、押すと 360° を開くだけ
 * - 座標は Web の座標(km_map_nodes と同じ。y は上へ増える)。アプリへは y を反転して配る(km_street_view_for_app)
 * - 写真の無い点は、管理画面にだけ出す(公開の地図・アプリには写真のある点だけ)
 * - 地点を消すとき(取り込みの「無いものを消す」)、写真の付いた地点は同じ位置の点へ写真を移す
 *   (km_street_view_adopt_node_photos。写真を失わない)
 */

require_once __DIR__ . '/panorama.php';

const KM_STREET_VIEW_PREFIX = 'sv-';
/** 名前の長さ */
const KM_STREET_VIEW_LABEL_MAX = 60;
/** 1 つの階に置ける点の数(画面と配信が重くならないように) */
const KM_STREET_VIEW_MAX_PER_FLOOR = 300;

function km_street_view_ensure_table(PDO $pdo): void
{
    static $ready = false;
    if ($ready) {
        return;
    }
    $pdo->exec(<<<'SQL'
        CREATE TABLE IF NOT EXISTS km_street_view_points (
            uuid VARCHAR(64) NOT NULL PRIMARY KEY,
            floor_id VARCHAR(64) NOT NULL,
            x DOUBLE NOT NULL,
            y DOUBLE NOT NULL,
            label VARCHAR(100) NOT NULL DEFAULT '',
            source_node_uuid VARCHAR(64) NULL,
            created_by VARCHAR(255) NOT NULL DEFAULT '',
            created_at DATETIME NOT NULL,
            updated_at DATETIME NOT NULL,
            INDEX (floor_id)
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
        SQL);
    $ready = true;
}

/** 新しい点の uuid(`sv-` + 32 桁の 16 進)。写真の表の node_uuid(英数字とハイフン 64 字まで)に収まる */
function km_street_view_new_uuid(): string
{
    return KM_STREET_VIEW_PREFIX . bin2hex(random_bytes(16));
}

/** 点の uuid の形か。**純粋関数** */
function km_street_view_is_point_uuid(string $uuid): bool
{
    return preg_match('/\Asv-[0-9a-f]{32}\z/', $uuid) === 1;
}

/**
 * 名前を整える。**純粋関数**。前後の空白を外し、改行などの制御文字を空白に、長さを切る。
 */
function km_street_view_clean_label(string $label): string
{
    $label = preg_replace('/[\x00-\x1F\x7F]+/u', ' ', $label) ?? '';
    return mb_substr(trim($label), 0, KM_STREET_VIEW_LABEL_MAX);
}

/**
 * 位置を確かめる。**純粋関数**。範囲は階の座標の範囲(km_map_floor_bounds の幅と高さ)。
 *
 * @param array<string, array{0:int,1:int}> $bounds 階 → [幅, 高さ]
 * @return array{floor:string, x:float, y:float}
 */
function km_street_view_check_position(string $floorId, mixed $x, mixed $y, array $bounds): array
{
    $floorId = trim($floorId);
    if (!isset($bounds[$floorId])) {
        throw new InvalidArgumentException('その階はありません。');
    }
    if (!is_numeric($x) || !is_numeric($y)) {
        throw new InvalidArgumentException('位置は数で指定してください。');
    }
    [$width, $height] = $bounds[$floorId];
    $fx = (float) $x;
    $fy = (float) $y;
    if (!is_finite($fx) || !is_finite($fy) || $fx < 0 || $fy < 0 || $fx > $width || $fy > $height) {
        throw new InvalidArgumentException('位置が階の図の外です(横 0〜' . $width . '・縦 0〜' . $height . ')。');
    }
    return ['floor' => $floorId, 'x' => round($fx, 2), 'y' => round($fy, 2)];
}

/**
 * 階の座標の範囲。範囲の表(km_map_floor_bounds)に無い組み込みの階は、組み込みの大きさで補う。
 *
 * @return array<string, array{0:int,1:int}>
 */
function km_street_view_floor_bounds(PDO $pdo): array
{
    require_once __DIR__ . '/map-floors.php';
    $bounds = [];
    foreach ($pdo->query('SELECT floor_id, coord_width, coord_height FROM km_map_floor_bounds')->fetchAll() as $row) {
        if ((int) $row['coord_width'] > 0 && (int) $row['coord_height'] > 0) {
            $bounds[(string) $row['floor_id']] = [(int) $row['coord_width'], (int) $row['coord_height']];
        }
    }
    $floors = [];
    foreach ($pdo->query('SELECT id FROM km_map_floors')->fetchAll(PDO::FETCH_COLUMN) as $id) {
        $id = (string) $id;
        if (!isset($bounds[$id])) {
            $builtin = km_map_floor_builtin($id);
            if ($builtin === null) {
                continue;
            }
            $bounds[$id] = [(int) $builtin['width'], (int) $builtin['height']];
        }
        $floors[$id] = $bounds[$id];
    }
    return $floors;
}

/**
 * 点の一覧(階・作った順)。
 *
 * @return list<array{uuid:string, floor:string, x:float, y:float, label:string, sourceNodeUuid:?string, createdBy:string, createdAt:string, updatedAt:string}>
 */
function km_street_view_list(PDO $pdo): array
{
    km_street_view_ensure_table($pdo);
    $points = [];
    foreach ($pdo->query('SELECT uuid, floor_id, x, y, label, source_node_uuid, created_by, created_at, updated_at FROM km_street_view_points ORDER BY floor_id, created_at, uuid') as $row) {
        $points[] = [
            'uuid' => (string) $row['uuid'],
            'floor' => (string) $row['floor_id'],
            'x' => (float) $row['x'],
            'y' => (float) $row['y'],
            'label' => (string) $row['label'],
            'sourceNodeUuid' => $row['source_node_uuid'] === null ? null : (string) $row['source_node_uuid'],
            'createdBy' => (string) $row['created_by'],
            'createdAt' => (string) $row['created_at'],
            'updatedAt' => (string) $row['updated_at'],
        ];
    }
    return $points;
}

/** 1 つ引く */
function km_street_view_find(PDO $pdo, string $uuid): ?array
{
    foreach (km_street_view_list($pdo) as $point) {
        if ($point['uuid'] === $uuid) {
            return $point;
        }
    }
    return null;
}

/**
 * 点を足す。戻りは新しい点の uuid。
 */
function km_street_view_create(PDO $pdo, string $floorId, mixed $x, mixed $y, string $label, string $createdBy, ?string $sourceNodeUuid = null): string
{
    km_street_view_ensure_table($pdo);
    $position = km_street_view_check_position($floorId, $x, $y, km_street_view_floor_bounds($pdo));
    $count = $pdo->prepare('SELECT COUNT(*) FROM km_street_view_points WHERE floor_id = ?');
    $count->execute([$position['floor']]);
    if ((int) $count->fetchColumn() >= KM_STREET_VIEW_MAX_PER_FLOOR) {
        throw new InvalidArgumentException('1 つの階に置ける点は ' . KM_STREET_VIEW_MAX_PER_FLOOR . ' 個までです。');
    }
    $uuid = km_street_view_new_uuid();
    $pdo->prepare(
        'INSERT INTO km_street_view_points (uuid, floor_id, x, y, label, source_node_uuid, created_by, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, NOW(), NOW())'
    )->execute([
        $uuid,
        $position['floor'],
        $position['x'],
        $position['y'],
        km_street_view_clean_label($label),
        $sourceNodeUuid,
        mb_substr($createdBy, 0, 255),
    ]);
    return $uuid;
}

/** 位置と名前を直す。無ければ false */
function km_street_view_update(PDO $pdo, string $uuid, string $floorId, mixed $x, mixed $y, string $label): bool
{
    km_street_view_ensure_table($pdo);
    if (!km_street_view_is_point_uuid($uuid) || km_street_view_find($pdo, $uuid) === null) {
        return false;
    }
    $position = km_street_view_check_position($floorId, $x, $y, km_street_view_floor_bounds($pdo));
    $pdo->prepare('UPDATE km_street_view_points SET floor_id = ?, x = ?, y = ?, label = ?, updated_at = NOW() WHERE uuid = ?')
        ->execute([$position['floor'], $position['x'], $position['y'], km_street_view_clean_label($label), $uuid]);
    return true;
}

/**
 * 点を消す。付いていた写真も外す(ほかで使っていない写真のファイルは km_panorama_delete が消す)。
 * 戻りは外した写真の枚数。点が無ければ null。
 */
function km_street_view_delete(PDO $pdo, string $uuid): ?int
{
    km_street_view_ensure_table($pdo);
    if (!km_street_view_is_point_uuid($uuid) || km_street_view_find($pdo, $uuid) === null) {
        return null;
    }
    km_panorama_ensure_table($pdo);
    $ids = $pdo->prepare('SELECT id FROM km_node_panoramas WHERE node_uuid = ?');
    $ids->execute([$uuid]);
    $removed = 0;
    foreach ($ids->fetchAll(PDO::FETCH_COLUMN) as $id) {
        if (km_panorama_delete($pdo, (int) $id) !== null) {
            $removed++;
        }
    }
    $pdo->prepare('DELETE FROM km_street_view_points WHERE uuid = ?')->execute([$uuid]);
    return $removed;
}

/** 写真の付いた点の uuid(配る写真の一覧を絞るときに足す) */
function km_street_view_uuid_set(PDO $pdo): array
{
    km_street_view_ensure_table($pdo);
    $set = [];
    foreach ($pdo->query('SELECT uuid FROM km_street_view_points')->fetchAll(PDO::FETCH_COLUMN) as $uuid) {
        $set[(string) $uuid] = true;
    }
    return $set;
}

/**
 * 地点に付いた写真を、同じ位置に作る点へ移す。戻りは作った点の uuid(写真が無い・地点が無ければ null)。
 *
 * 地点の uuid(km_map_nodes.uuid)で写真を引く。**取り込みの取引の中から呼ばれる**ので、表はその前に作っておくこと
 * (km_street_view_ensure_table と km_panorama_ensure_table。CREATE は取引を勝手に確定させる)。
 */
function km_street_view_adopt_node_photos(PDO $pdo, string $nodeId, string $createdBy): ?string
{
    $node = $pdo->prepare('SELECT uuid, floor_id, x, y, name FROM km_map_nodes WHERE id = ?');
    $node->execute([$nodeId]);
    $row = $node->fetch();
    if (!is_array($row) || !is_string($row['uuid'] ?? null) || $row['uuid'] === '') {
        return null;
    }
    $nodeUuid = (string) $row['uuid'];
    $count = $pdo->prepare('SELECT COUNT(*) FROM km_node_panoramas WHERE node_uuid = ?');
    $count->execute([$nodeUuid]);
    if ((int) $count->fetchColumn() === 0) {
        return null;
    }
    $uuid = km_street_view_new_uuid();
    $pdo->prepare(
        'INSERT INTO km_street_view_points (uuid, floor_id, x, y, label, source_node_uuid, created_by, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, NOW(), NOW())'
    )->execute([
        $uuid,
        (string) $row['floor_id'],
        round((float) $row['x'], 2),
        round((float) $row['y'], 2),
        km_street_view_clean_label((string) ($row['name'] ?? '')),
        $nodeUuid,
        mb_substr($createdBy, 0, 255),
    ]);
    $pdo->prepare('UPDATE km_node_panoramas SET node_uuid = ? WHERE node_uuid = ?')->execute([$uuid, $nodeUuid]);
    return $uuid;
}

/**
 * 道ノードに付いた写真を、まとめて点へ移す(管理画面の口。段 28-4 の前に一度押す)。戻りは作った点の数。
 */
function km_street_view_adopt_road_photos(PDO $pdo, string $createdBy): int
{
    km_street_view_ensure_table($pdo);
    km_panorama_ensure_table($pdo);
    $ids = $pdo->query(
        "SELECT DISTINCT n.id FROM km_map_nodes n JOIN km_node_panoramas p ON p.node_uuid = n.uuid WHERE n.type = 'road'"
    )->fetchAll(PDO::FETCH_COLUMN);
    $made = 0;
    $pdo->beginTransaction();
    try {
        foreach ($ids as $id) {
            if (km_street_view_adopt_node_photos($pdo, (string) $id, $createdBy) !== null) {
                $made++;
            }
        }
        $pdo->commit();
    } catch (Throwable $exception) {
        $pdo->rollBack();
        throw $exception;
    }
    return $made;
}

/** 道ノードに付いている写真の枚数(管理画面で、移す口を出すか決める) */
function km_street_view_road_photo_count(PDO $pdo): int
{
    km_panorama_ensure_table($pdo);
    return (int) $pdo->query(
        "SELECT COUNT(*) FROM km_node_panoramas p JOIN km_map_nodes n ON p.node_uuid = n.uuid WHERE n.type = 'road'"
    )->fetchColumn();
}

/**
 * まとめて取り込むとき(2026-12-23、段階 2)に、同じ階で maxDistance(Web の座標。1 m = 10)以内の一番近い点を返す。
 * **純粋関数**。同じ所を撮り直して取り込み直したとき、点を増やさずにその点へ写真を足すために使う。無ければ null
 *
 * @param list<array{uuid:string, floor:string, x:float, y:float}> $points km_street_view_list
 * @return array{uuid:string, floor:string, x:float, y:float}|null
 */
function km_street_view_nearest(array $points, string $floorId, float $x, float $y, float $maxDistance): ?array
{
    if (!($maxDistance > 0)) {
        return null;
    }
    $best = null;
    $bestDistance = $maxDistance;
    foreach ($points as $point) {
        if ((string) ($point['floor'] ?? '') !== $floorId) {
            continue;
        }
        $distance = hypot((float) $point['x'] - $x, (float) $point['y'] - $y);
        if ($distance <= $bestDistance) {
            $best = $point;
            $bestDistance = $distance;
        }
    }
    return $best;
}

/**
 * まとめて取り込む 1 件(2026-12-23、段階 2。admin/api/street-view-import.php から 1 件ずつ呼ぶ)。
 * 近くに点があればその点へ、無ければ新しい点を置いてから、写真を向き付きで足す。同じ写真が既に付いていれば足さない
 * (km_panorama_add がハッシュで見る)。新しく置いた点に写真を付けられなかったときは、その点を消して戻す(写真の無い点を残さない)
 *
 * @return array{uuid:string, created:bool, photoId:int, duplicate:bool}
 */
function km_street_view_import_one(PDO $pdo, string $floorId, mixed $x, mixed $y, string $label, ?float $heading, string $bytes, float $mergeMeters, string $actor): array
{
    km_street_view_ensure_table($pdo);
    km_panorama_ensure_table($pdo);
    $position = km_street_view_check_position($floorId, $x, $y, km_street_view_floor_bounds($pdo));
    $near = km_street_view_nearest(km_street_view_list($pdo), $position['floor'], $position['x'], $position['y'], max(0.0, min(5.0, $mergeMeters)) * 10.0);
    $created = $near === null;
    $uuid = $created ? km_street_view_create($pdo, $position['floor'], $position['x'], $position['y'], $label, $actor) : (string) $near['uuid'];
    try {
        $before = $pdo->prepare('SELECT COUNT(*) FROM km_node_panoramas WHERE node_uuid = ?');
        $before->execute([$uuid]);
        $countBefore = (int) $before->fetchColumn();
        $photo = km_panorama_add($pdo, $uuid, $bytes, $heading, $actor);
        $before->execute([$uuid]);
        $duplicate = (int) $before->fetchColumn() === $countBefore;
    } catch (Throwable $exception) {
        if ($created) {
            km_street_view_delete($pdo, $uuid);
        }
        throw $exception;
    }
    return ['uuid' => $uuid, 'created' => $created, 'photoId' => (int) $photo['id'], 'duplicate' => $duplicate];
}

/**
 * Web の地図に出す形。**純粋関数**。写真のある点だけ・出している階の点だけ。
 *
 * @param list<array> $points km_street_view_list
 * @param array<string, list<array{sha256:string, heading:?float}>> $panoramaIndex km_panorama_for_map(鍵は小文字の uuid)
 * @param list<string> $floorIds 出している階
 * @return list<array{id:string, floor:string, x:float, y:float, label:string, panoramas:list<array>}>
 */
function km_street_view_for_web(array $points, array $panoramaIndex, array $floorIds): array
{
    $floors = array_flip($floorIds);
    $out = [];
    foreach ($points as $point) {
        $photos = $panoramaIndex[strtolower((string) ($point['uuid'] ?? ''))] ?? [];
        if ($photos === [] || !isset($floors[(string) ($point['floor'] ?? '')])) {
            continue;
        }
        $out[] = [
            'id' => (string) $point['uuid'],
            'floor' => (string) $point['floor'],
            'x' => (float) $point['x'],
            'y' => (float) $point['y'],
            'label' => (string) ($point['label'] ?? ''),
            'panoramas' => $photos,
        ];
    }
    return $out;
}

/**
 * アプリに配る形。**純粋関数**。写真の一覧(km_panorama_manifest)に載った点だけ。
 * 階はアプリの書き方(`3F`)へ、y は階の画像の高さで反転する(km_app_map_flip_y。アプリは下向き)。知らない階は落とす。
 *
 * @param list<array> $points km_street_view_list
 * @param array<string, list<array>> $manifest 配る写真の一覧
 * @return list<array{uuid:string, floor:string, x:float, y:float, label:string}>
 */
function km_street_view_for_app(array $points, array $manifest): array
{
    require_once __DIR__ . '/app-map-convert.php';
    $out = [];
    foreach ($points as $point) {
        $uuid = (string) ($point['uuid'] ?? '');
        if (($manifest[$uuid] ?? []) === []) {
            continue;
        }
        $floor = km_app_map_app_floor((string) ($point['floor'] ?? ''));
        if ($floor === null) {
            continue;
        }
        $out[] = [
            'uuid' => $uuid,
            'floor' => $floor,
            'x' => round((float) $point['x'], 2),
            'y' => round(km_app_map_flip_y((float) $point['y'], km_app_map_floor_height((string) $point['floor'])), 2),
            'label' => (string) ($point['label'] ?? ''),
        ];
    }
    return $out;
}

/** 点の近くとみなす距離(Web の座標。1F の廊下の幅の数倍) */
const KM_STREET_VIEW_NEAR = 120.0;

/**
 * 点のいちばん近くの、案内できる地点の id。**純粋関数**。同じ階・出している(hidden でない)・壁と Wi-Fi の機器でない地点。
 * KM_STREET_VIEW_NEAR より遠ければ null。カメラで点が選ばれたときの「今いる場所」に使う(api/map-data.php?embeddings=1)
 *
 * @param array{floor:string, x:float, y:float} $point
 * @param array<string, array> $nodes km_map_data の nodes(id → 地点)
 */
function km_street_view_nearest_node(array $point, array $nodes, float $max = KM_STREET_VIEW_NEAR): ?string
{
    $best = null;
    $bestDistance = $max;
    foreach ($nodes as $id => $node) {
        if (!is_array($node) || !empty($node['hidden']) || (string) ($node['floor'] ?? '') !== (string) ($point['floor'] ?? '')
            || in_array((string) ($node['type'] ?? ''), ['wall', 'wifi_router'], true)) {
            continue;
        }
        $distance = hypot((float) $node['x'] - (float) $point['x'], (float) $node['y'] - (float) $point['y']);
        if ($distance <= $bestDistance) {
            $bestDistance = $distance;
            $best = (string) ($node['id'] ?? $id);
        }
    }
    return $best;
}

/**
 * 配る写真の一覧を絞る uuid に、点の uuid を足す(api/app-map.php)。
 *
 * @param array<string, true> $uuids 配る地図の地点
 * @return array<string, true>
 */
function km_street_view_with_points(PDO $pdo, array $uuids): array
{
    try {
        return $uuids + km_street_view_uuid_set($pdo);
    } catch (Throwable $exception) {
        error_log('km_street_view_with_points: ' . $exception->getMessage());
        return $uuids;
    }
}
