<?php

declare(strict_types=1);

/**
 * ストリートビューの写真の埋め込み(段 20-C。2026-11-24。Beta「カメラの景色で今いる場所」)。
 *
 * - 埋め込みは**管理者のブラウザ**が作る(admin/panorama-embed.php。写真を 8 方向に切り、MediaPipe の Image Embedder に通す)。
 *   サーバーは計算しない。受け取った int8 の並び(8 方向 × 1024)を写真のハッシュごとに 1 行で持つ
 * - 公開の /camera.php は `api/map-data.php?embeddings=1` で読む。**この人に出している地点の写真の分だけ**
 *   (km_map_data の絞り込みのあと。教員室・研究室などの写真の特徴は載せない)
 * - カメラの映像はサーバーへ来ない(比べるのは端末の中。Main/camera-match.js)
 * - 写真を外して、どの地点も使わなくなったら埋め込みも消す(lib/panorama.php の km_panorama_delete)
 */

require_once __DIR__ . '/db.php';
require_once __DIR__ . '/panorama.php';

/** 埋め込みの元。Main/camera-match.js の MODEL と同じ値(変えたら全部作り直し) */
const KM_PANORAMA_EMBED_MODEL = 'mobilenet_v3_small@1';
/** 1 方向の次元(MobileNet V3 small の埋め込み) */
const KM_PANORAMA_EMBED_DIMS = 1024;
/** 1 枚から切り出す方向の数(Main/camera-match.js の VIEWS) */
const KM_PANORAMA_EMBED_VIEWS = 8;

function km_panorama_embed_ensure_table(PDO $pdo): void
{
    static $ready = false;
    if ($ready) {
        return;
    }
    $pdo->exec(<<<'SQL'
        CREATE TABLE IF NOT EXISTS km_panorama_embeddings (
            sha256 CHAR(64) NOT NULL PRIMARY KEY,
            model VARCHAR(64) NOT NULL,
            dims SMALLINT UNSIGNED NOT NULL,
            views TINYINT UNSIGNED NOT NULL,
            vec MEDIUMBLOB NOT NULL,
            created_by VARCHAR(255) NOT NULL DEFAULT '',
            created_at DATETIME NOT NULL
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
        SQL);
    $ready = true;
}

/**
 * 送られた埋め込みを確かめて、生のバイト列にする。**純粋関数**。形が違えば InvalidArgumentException。
 */
function km_panorama_embed_decode(string $model, int $dims, int $views, string $base64): string
{
    if ($model !== KM_PANORAMA_EMBED_MODEL) {
        throw new InvalidArgumentException('埋め込みのモデルが違います。ページを再読み込みしてください。');
    }
    if ($dims !== KM_PANORAMA_EMBED_DIMS || $views !== KM_PANORAMA_EMBED_VIEWS) {
        throw new InvalidArgumentException('埋め込みの大きさが違います。');
    }
    $bytes = base64_decode($base64, true);
    if (!is_string($bytes) || strlen($bytes) !== $dims * $views) {
        throw new InvalidArgumentException('埋め込みを読めませんでした。');
    }
    return $bytes;
}

/** 写真のハッシュの形(64 字の 16 進・小文字) */
function km_panorama_embed_valid_sha(string $sha256): bool
{
    return preg_match('/\A[0-9a-f]{64}\z/', $sha256) === 1;
}

/** 1 枚分を置く(同じ写真なら置き換える)。表に無い写真の分は受けない */
function km_panorama_embed_save(PDO $pdo, string $sha256, string $bytes, string $createdBy): void
{
    km_panorama_embed_ensure_table($pdo);
    km_panorama_ensure_table($pdo);
    if (!km_panorama_embed_valid_sha($sha256)) {
        throw new InvalidArgumentException('写真の指定が不正です。');
    }
    $known = $pdo->prepare('SELECT 1 FROM km_node_panoramas WHERE sha256 = ? LIMIT 1');
    $known->execute([$sha256]);
    if (!$known->fetchColumn()) {
        throw new InvalidArgumentException('その写真はもうありません。');
    }
    $pdo->prepare(
        'INSERT INTO km_panorama_embeddings (sha256, model, dims, views, vec, created_by, created_at)
         VALUES (?, ?, ?, ?, ?, ?, NOW())
         ON DUPLICATE KEY UPDATE model = VALUES(model), dims = VALUES(dims), views = VALUES(views), vec = VALUES(vec),
                                 created_by = VALUES(created_by), created_at = VALUES(created_at)'
    )->execute([$sha256, KM_PANORAMA_EMBED_MODEL, KM_PANORAMA_EMBED_DIMS, KM_PANORAMA_EMBED_VIEWS, $bytes, mb_substr($createdBy, 0, 255)]);
}

/**
 * 管理画面の一覧: 写真ごとに、どの地点か・今のモデルの埋め込みがあるか。
 *
 * @return list<array{sha256:string, nodes:list<string>, embedded:bool}>
 */
function km_panorama_embed_status(PDO $pdo): array
{
    km_panorama_embed_ensure_table($pdo);
    km_panorama_ensure_table($pdo);
    $done = [];
    $stmt = $pdo->prepare('SELECT sha256 FROM km_panorama_embeddings WHERE model = ? AND dims = ? AND views = ?');
    $stmt->execute([KM_PANORAMA_EMBED_MODEL, KM_PANORAMA_EMBED_DIMS, KM_PANORAMA_EMBED_VIEWS]);
    foreach ($stmt->fetchAll(PDO::FETCH_COLUMN) as $sha) {
        $done[(string) $sha] = true;
    }
    $bySha = [];
    foreach ($pdo->query('SELECT sha256, node_uuid FROM km_node_panoramas ORDER BY node_uuid, seq, id') as $row) {
        $sha = (string) $row['sha256'];
        $bySha[$sha]['nodes'][] = (string) $row['node_uuid'];
    }
    $out = [];
    foreach ($bySha as $sha => $entry) {
        $out[] = ['sha256' => (string) $sha, 'nodes' => array_values(array_unique($entry['nodes'])), 'embedded' => isset($done[$sha])];
    }
    return $out;
}

/**
 * 地点ごとの写真のハッシュ(地図のデータの panoramas から)と、ハッシュごとの埋め込みから、配る一覧を作る。**純粋関数**。
 * 埋め込みの無い写真・形の崩れたハッシュは入れない。
 *
 * @param array<string, list<string>> $shaByNode 地点の id → 写真のハッシュ
 * @param array<string, string> $vecBySha ハッシュ → 生のバイト列
 * @return array{model:string, dims:int, views:int, items:list<array{node:string, sha256:string, vec:string}>}
 */
function km_panorama_embed_items(array $shaByNode, array $vecBySha): array
{
    $items = [];
    foreach ($shaByNode as $node => $shas) {
        foreach (array_unique($shas) as $sha) {
            $sha = strtolower((string) $sha);
            if (!km_panorama_embed_valid_sha($sha) || !isset($vecBySha[$sha])) {
                continue;
            }
            $items[] = ['node' => (string) $node, 'sha256' => $sha, 'vec' => base64_encode($vecBySha[$sha])];
        }
    }
    return ['model' => KM_PANORAMA_EMBED_MODEL, 'dims' => KM_PANORAMA_EMBED_DIMS, 'views' => KM_PANORAMA_EMBED_VIEWS, 'items' => $items];
}

/**
 * 公開の /camera.php に配る一覧。$shaByNode は km_map_data(…, true) が絞ったあとの地点の分だけ。
 * 読めないときは空(カメラの画面が「写真がまだありません」を出す)
 */
function km_panorama_embed_index(PDO $pdo, array $shaByNode): array
{
    $vecBySha = [];
    try {
        $wanted = [];
        foreach ($shaByNode as $shas) {
            foreach ($shas as $sha) {
                $sha = strtolower((string) $sha);
                if (km_panorama_embed_valid_sha($sha)) {
                    $wanted[$sha] = true;
                }
            }
        }
        if ($wanted !== []) {
            km_panorama_embed_ensure_table($pdo);
            $marks = implode(',', array_fill(0, count($wanted), '?'));
            $stmt = $pdo->prepare("SELECT sha256, vec FROM km_panorama_embeddings WHERE model = ? AND dims = ? AND views = ? AND sha256 IN ($marks)");
            $stmt->execute(array_merge([KM_PANORAMA_EMBED_MODEL, KM_PANORAMA_EMBED_DIMS, KM_PANORAMA_EMBED_VIEWS], array_keys($wanted)));
            foreach ($stmt->fetchAll() as $row) {
                $vec = (string) $row['vec'];
                if (strlen($vec) === KM_PANORAMA_EMBED_DIMS * KM_PANORAMA_EMBED_VIEWS) {
                    $vecBySha[(string) $row['sha256']] = $vec;
                }
            }
        }
    } catch (Throwable $exception) {
        error_log('km_panorama_embed_index: ' . $exception->getMessage());
        $vecBySha = [];
    }
    return km_panorama_embed_items($shaByNode, $vecBySha);
}

/**
 * 候補に出す地点の名前と階。**純粋関数**。$data は km_map_data の結果(階の名前を引く)、$nodesById は地点の id → 地点。
 * 名前はイベント中の臨時名(alias)を先に。英語の名前(nameEn)があれば添える(Main/camera-locate.js が英語の画面で使う)。
 *
 * @param list<string> $ids
 * @return array<string, array{name:string, nameEn:?string, floor:string, floorLabel:string}>
 */
function km_panorama_embed_places(array $data, array $nodesById, array $ids): array
{
    $labels = [];
    foreach (['floors', 'buildingFloors'] as $key) {
        foreach ((array) ($data[$key] ?? []) as $floor) {
            if (is_array($floor) && isset($floor['id'], $floor['label'])) {
                $labels[(string) $floor['id']] = (string) $floor['label'];
            }
        }
    }
    $places = [];
    foreach (array_unique($ids) as $id) {
        $node = $nodesById[$id] ?? null;
        if (!is_array($node)) {
            continue;
        }
        $floor = (string) ($node['floor'] ?? '');
        $floorLabel = $floor === 'outside' ? '外' : (preg_match('/\A\d+\z/', $floor) === 1 ? $floor . 'F' : ($labels[$floor] ?? $floor));
        $alias = trim((string) ($node['alias'] ?? ''));
        $nameEn = trim((string) ($node['nameEn'] ?? ''));
        $places[(string) $id] = [
            'name' => $alias !== '' ? $alias : (string) ($node['name'] ?? ''),
            'nameEn' => $alias === '' && $nameEn !== '' ? $nameEn : null,
            'floor' => $floor,
            'floorLabel' => $floorLabel,
        ];
    }
    return $places;
}

/** どの地点も使わなくなった写真の埋め込みを消す(km_panorama_delete が呼ぶ) */
function km_panorama_embed_forget_unused(PDO $pdo, string $sha256): void
{
    km_panorama_embed_ensure_table($pdo);
    $left = $pdo->prepare('SELECT COUNT(*) FROM km_node_panoramas WHERE sha256 = ?');
    $left->execute([$sha256]);
    if ((int) $left->fetchColumn() === 0) {
        $pdo->prepare('DELETE FROM km_panorama_embeddings WHERE sha256 = ?')->execute([$sha256]);
    }
}
