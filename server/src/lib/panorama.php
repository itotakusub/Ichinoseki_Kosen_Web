<?php

declare(strict_types=1);

/**
 * ストリートビューの写真(2026-10-06。2026-10-05 の計画 D2、利用者の指示「画像の保存場所は自鯖」)。
 *
 * - 地点(ノードの uuid)ごとに 360° の写真(正距円筒。横:縦 = 2:1 がふつう)を何枚か持つ
 * - 置き場は uploads/panoramas/<sha256>.<jpg|webp>。**名前は中身のハッシュ** —— 同じ写真は 1 つにまとまり、
 *   取りに来る口(api/panorama.php?h=…)は**ハッシュを知っている人だけ**が使える(地図の配信で一覧を受け取った人)
 * - 地図の配信(api/app-map.php)には、配る地図に入っている地点の分だけ一覧を載せる
 *   (閲覧不可の地点を落とした来場者版には、その地点の写真も載らない)。**チェックサムの外**(routeWeights と同じ)
 * - 上げる・消すは管理者だけ(api/panorama.php)
 */

require_once __DIR__ . '/db.php';
require_once __DIR__ . '/uploads.php';

/**
 * 1 枚の上限。nginx の client_max_body_size(6m)と、アプリの PANORAMA_MAX_BYTES と揃える。
 * 2026-11-24 に 10MB → 5MB(利用者「8K では上げません」「上限を 5MB に」)。写真は縮めて(4K の 3840×1920 か
 * FHD 相当の 1920×960。横:縦 = 2:1 のまま)から上げる。来場者の端末へもそのまま届くので、小さいほど軽い
 */
const KM_PANORAMA_MAX_BYTES = 5 * 1024 * 1024;
/** 画面に出す上限の文(「5MB まで」) */
const KM_PANORAMA_MAX_LABEL = '5MB';
/** 1 地点に置ける枚数 */
const KM_PANORAMA_MAX_PER_NODE = 8;
/** 受け付ける形(getimagesize の IMAGETYPE)と拡張子 */
const KM_PANORAMA_TYPES = [IMAGETYPE_JPEG => 'jpg', IMAGETYPE_WEBP => 'webp'];

function km_panorama_dir(): string
{
    return km_upload_dir() . '/panoramas';
}

function km_panorama_ensure_table(PDO $pdo): void
{
    static $ready = false;
    if ($ready) {
        return;
    }
    $pdo->exec(<<<'SQL'
        CREATE TABLE IF NOT EXISTS km_node_panoramas (
            id INT AUTO_INCREMENT PRIMARY KEY,
            node_uuid VARCHAR(64) NOT NULL,
            seq INT NOT NULL DEFAULT 0,
            sha256 CHAR(64) NOT NULL,
            ext VARCHAR(8) NOT NULL,
            width INT UNSIGNED NOT NULL,
            height INT UNSIGNED NOT NULL,
            heading FLOAT NULL,
            bytes INT UNSIGNED NOT NULL,
            created_by VARCHAR(255) NOT NULL DEFAULT '',
            created_at DATETIME NOT NULL,
            INDEX (node_uuid),
            INDEX (sha256)
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
        SQL);
    $ready = true;
}

/** 地点の uuid の形。地図の uuid は英数字とハイフン(アプリが作る UUID・Web の連番の文字列) */
function km_panorama_valid_node_uuid(string $uuid): bool
{
    return preg_match('/\A[A-Za-z0-9_-]{1,64}\z/', $uuid) === 1;
}

/**
 * 写真の中身を確かめる。**拡張子や Content-Type は信じず、中身を見る**(getimagesizefromstring)。
 *
 * @return array{type:int, width:int, height:int, ext:string}
 */
function km_panorama_inspect(string $bytes): array
{
    if ($bytes === '' || strlen($bytes) > KM_PANORAMA_MAX_BYTES) {
        throw new InvalidArgumentException('写真の大きさが範囲外です(' . KM_PANORAMA_MAX_LABEL . ' まで)。');
    }
    $info = @getimagesizefromstring($bytes);
    if (!is_array($info) || !isset(KM_PANORAMA_TYPES[$info[2]])) {
        throw new InvalidArgumentException('JPEG か WebP の写真を選んでください。');
    }
    [$width, $height] = [(int) $info[0], (int) $info[1]];
    if ($width < 256 || $height < 128 || $width > 16384 || $height > 8192) {
        throw new InvalidArgumentException('写真の縦横の大きさが範囲外です(横 256〜16384・縦 128〜8192)。');
    }
    return ['type' => (int) $info[2], 'width' => $width, 'height' => $height, 'ext' => KM_PANORAMA_TYPES[$info[2]]];
}

/**
 * 1 枚足す。同じ写真(同じハッシュ)が同じ地点にあれば、足さずにそれを返す。
 *
 * @return array{id:int, sha256:string, bytes:int, width:int, height:int, heading:?float}
 */
function km_panorama_add(PDO $pdo, string $nodeUuid, string $bytes, ?float $heading, string $createdBy): array
{
    km_panorama_ensure_table($pdo);
    if (!km_panorama_valid_node_uuid($nodeUuid)) {
        throw new InvalidArgumentException('地点の指定が不正です。');
    }
    if ($heading !== null && (!is_finite($heading) || $heading < 0 || $heading >= 360)) {
        throw new InvalidArgumentException('向きは 0 以上 360 未満で指定してください。');
    }
    $info = km_panorama_inspect($bytes);
    $sha = hash('sha256', $bytes);

    $existing = $pdo->prepare('SELECT id, sha256, bytes, width, height, heading FROM km_node_panoramas WHERE node_uuid = ? AND sha256 = ?');
    $existing->execute([$nodeUuid, $sha]);
    $row = $existing->fetch();
    if (is_array($row)) {
        return km_panorama_public_row($row);
    }

    $count = $pdo->prepare('SELECT COUNT(*) FROM km_node_panoramas WHERE node_uuid = ?');
    $count->execute([$nodeUuid]);
    if ((int) $count->fetchColumn() >= KM_PANORAMA_MAX_PER_NODE) {
        throw new InvalidArgumentException('1 つの地点に置ける写真は ' . KM_PANORAMA_MAX_PER_NODE . ' 枚までです。');
    }

    $dir = km_panorama_dir();
    // 0755(2026-10-23)。0750 だとグループが www-data になり、控え(host-backup.sh。kmops)が開けずに落ちた。uploads/ 自体は 750 なので外からは入れない
    if (!is_dir($dir) && !@mkdir($dir, 0755, true) && !is_dir($dir)) {
        throw new RuntimeException('置き場を作れませんでした: ' . $dir);
    }
    $path = $dir . '/' . $sha . '.' . $info['ext'];
    if (!is_file($path) && @file_put_contents($path, $bytes, LOCK_EX) !== strlen($bytes)) {
        @unlink($path);
        throw new RuntimeException('書き込めませんでした。');
    }

    $next = $pdo->prepare('SELECT COALESCE(MAX(seq), 0) + 1 FROM km_node_panoramas WHERE node_uuid = ?');
    $next->execute([$nodeUuid]);
    $pdo->prepare(
        'INSERT INTO km_node_panoramas (node_uuid, seq, sha256, ext, width, height, heading, bytes, created_by, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NOW())'
    )->execute([$nodeUuid, (int) $next->fetchColumn(), $sha, $info['ext'], $info['width'], $info['height'], $heading, strlen($bytes), mb_substr($createdBy, 0, 255)]);

    return [
        'id' => (int) $pdo->lastInsertId(),
        'sha256' => $sha,
        'bytes' => strlen($bytes),
        'width' => $info['width'],
        'height' => $info['height'],
        'heading' => $heading,
    ];
}

/** @return array{id:int, sha256:string, bytes:int, width:int, height:int, heading:?float} */
function km_panorama_public_row(array $row): array
{
    return [
        'id' => (int) $row['id'],
        'sha256' => (string) $row['sha256'],
        'bytes' => (int) $row['bytes'],
        'width' => (int) $row['width'],
        'height' => (int) $row['height'],
        'heading' => $row['heading'] === null ? null : round((float) $row['heading'], 1),
    ];
}

/**
 * 配信に載せる一覧。`{nodeUuid: [{id, sha256, bytes, width, height, heading}, …]}`。
 *
 * @param array<string, true>|null $allowedUuids 配る地図に入っている地点。null なら絞らない(管理者向け)
 * @return array<string, list<array>>
 */
function km_panorama_manifest(PDO $pdo, ?array $allowedUuids): array
{
    km_panorama_ensure_table($pdo);
    $manifest = [];
    foreach ($pdo->query('SELECT id, node_uuid, sha256, bytes, width, height, heading FROM km_node_panoramas ORDER BY node_uuid, seq, id') as $row) {
        $uuid = (string) $row['node_uuid'];
        if ($allowedUuids !== null && !isset($allowedUuids[$uuid])) {
            continue;
        }
        $manifest[$uuid][] = km_panorama_public_row($row);
    }
    return $manifest;
}

/** 写真が 1 枚でもあるか(無ければ配信の側で地図を読み直さずに済む)。 */
function km_panorama_any(PDO $pdo): bool
{
    km_panorama_ensure_table($pdo);
    return (bool) $pdo->query('SELECT 1 FROM km_node_panoramas LIMIT 1')->fetchColumn();
}

/*
 * ---- Website の地図に出す(2026-11-07、段 6。利用者の答え「見せ方は WebGL」「撮りそろうまで管理者だけ」)----
 *
 * 地図のデータ(lib/map-data.php の km_map_data)の地点に `panoramas: [{sha256, heading}]` を付ける。
 * - 地図編集(管理者)には**いつも**付ける
 * - 公開の地図には、管理画面「地図データ公開設定」の「ストリートビューを来場者にも出す」が ON のときだけ(既定は OFF)
 * - 付けるのは**出している地点の分だけ**(教員室・研究室など、出さない地点の写真のハッシュは載せない)
 * - 写真そのものは押してから api/panorama.php?h= で取る(Main/panorama-viewer.js)
 */
const KM_PANORAMA_PUBLIC_SETTING = 'panorama_public';

/** 公開の地図にも出すか(管理画面の設定。既定は出さない) */
function km_panorama_public_enabled(PDO $pdo): bool
{
    require_once __DIR__ . '/settings.php';
    return km_setting_get($pdo, KM_PANORAMA_PUBLIC_SETTING, '0') === '1';
}

/** 地図のデータに付けるか。**純粋関数**(管理者の地図編集はいつも・公開の地図は設定が ON のときだけ) */
function km_panorama_show(bool $forAdmin, bool $publicEnabled): bool
{
    return $forAdmin || $publicEnabled;
}

/**
 * 一覧(km_panorama_manifest)を、地図のデータに付ける形にする。**純粋関数**。
 * 鍵は uuid を小文字にしたもの(地点の表とアプリの uuid は同じ書き方だが、大文字小文字の違いは同じ地点とみなす)。
 *
 * @param array<string, list<array>> $manifest
 * @return array<string, list<array{sha256:string, heading:?float}>>
 */
function km_panorama_for_map(array $manifest): array
{
    $byUuid = [];
    foreach ($manifest as $uuid => $rows) {
        foreach ($rows as $row) {
            $sha = strtolower((string) ($row['sha256'] ?? ''));
            if (preg_match('/\A[0-9a-f]{64}\z/', $sha) !== 1) {
                continue;
            }
            $byUuid[strtolower((string) $uuid)][] = ['sha256' => $sha, 'heading' => $row['heading'] ?? null];
        }
    }
    return $byUuid;
}

/**
 * 地図のデータに付ける一覧を引く。出さないとき・写真が無いとき・表が読めないときは空(地図は止めない)。
 *
 * @return array<string, list<array{sha256:string, heading:?float}>>
 */
function km_panorama_map_index(PDO $pdo, bool $forAdmin, bool $always = false): array
{
    try {
        /*
         * $always(2026-11-24、段 20。Beta「ストリートビューの写真を出す」)は api/map-data.php?panoramas=1 だけが渡す。
         * 公開の設定が OFF でも付ける。**出している地点の分だけ**なのは同じ(km_map_data が地点を絞ったあとに付ける)
         */
        if (!km_panorama_show($forAdmin || $always, $forAdmin || $always ? false : km_panorama_public_enabled($pdo)) || !km_panorama_any($pdo)) {
            return [];
        }
        return km_panorama_for_map(km_panorama_manifest($pdo, null));
    } catch (Throwable $exception) {
        error_log('km_panorama_map_index: ' . $exception->getMessage());
        return [];
    }
}

/** 写真の枚数と地点の数(管理画面に出す) */
function km_panorama_counts(PDO $pdo): array
{
    km_panorama_ensure_table($pdo);
    $row = $pdo->query('SELECT COUNT(*) AS photos, COUNT(DISTINCT node_uuid) AS nodes FROM km_node_panoramas')->fetch();
    return ['photos' => (int) ($row['photos'] ?? 0), 'nodes' => (int) ($row['nodes'] ?? 0)];
}

/** 配る地図(stdClass。nodes の配列)に入っている地点の uuid。 */
function km_panorama_uuids_of_map(stdClass $map): array
{
    $uuids = [];
    foreach ((array) ($map->nodes ?? []) as $node) {
        if (is_object($node) && is_string($node->uuid ?? null)) {
            $uuids[$node->uuid] = true;
        }
    }
    return $uuids;
}

/**
 * ハッシュから写真を探す。**中身のファイルのパスは表からだけ作る**(利用者の入力をパスに使わない)。
 *
 * @return array{path:string, ext:string, bytes:int}|null
 */
function km_panorama_find_file(PDO $pdo, string $sha256): ?array
{
    if (preg_match('/\A[0-9a-f]{64}\z/', $sha256) !== 1) {
        return null;
    }
    km_panorama_ensure_table($pdo);
    $stmt = $pdo->prepare('SELECT sha256, ext, bytes FROM km_node_panoramas WHERE sha256 = ? LIMIT 1');
    $stmt->execute([$sha256]);
    $row = $stmt->fetch();
    if (!is_array($row) || !in_array($row['ext'], KM_PANORAMA_TYPES, true)) {
        return null;
    }
    $path = km_panorama_dir() . '/' . $row['sha256'] . '.' . $row['ext'];
    if (!is_file($path)) {
        return null;
    }
    // Content-Length は**ファイルの実際の大きさ**で返す。台帳の bytes と違うと(ファイルの差し替え・手元のダミー)
    // 本文が宣言より短くなり、ブラウザが HTTP/2 の誤りで切って写真を出せない(2026-11-24、手元の Docker Desktop で踏んだ)
    $size = @filesize($path);
    return ['path' => $path, 'ext' => (string) $row['ext'], 'bytes' => $size !== false ? (int) $size : (int) $row['bytes']];
}

/**
 * 写真の向き(heading)を直す(2026-12-23、段 59 の B。管理画面「ストリートビューの点」の「向きを保存」)。
 * null で向きを外す。範囲は km_panorama_add と同じ(0 以上 360 未満)。写真が無ければ false
 */
function km_panorama_set_heading(PDO $pdo, int $id, ?float $heading): bool
{
    // 範囲は DB に触る前に確かめる(check.php が DB なしで確かめる)
    if ($heading !== null && (!is_finite($heading) || $heading < 0 || $heading >= 360)) {
        throw new InvalidArgumentException('向きは 0 以上 360 未満で指定してください。');
    }
    km_panorama_ensure_table($pdo);
    $found = $pdo->prepare('SELECT COUNT(*) FROM km_node_panoramas WHERE id = ?');
    $found->execute([$id]);
    if ((int) $found->fetchColumn() === 0) {
        return false;
    }
    $pdo->prepare('UPDATE km_node_panoramas SET heading = ? WHERE id = ?')
        ->execute([$heading === null ? null : round($heading, 1), $id]);
    return true;
}

/** 1 枚外す。ほかの地点が同じ写真を使っていなければ、ファイルも消す。 */
function km_panorama_delete(PDO $pdo, int $id): ?array
{
    km_panorama_ensure_table($pdo);
    $stmt = $pdo->prepare('SELECT id, node_uuid, sha256, ext FROM km_node_panoramas WHERE id = ?');
    $stmt->execute([$id]);
    $row = $stmt->fetch();
    if (!is_array($row)) {
        return null;
    }
    $pdo->prepare('DELETE FROM km_node_panoramas WHERE id = ?')->execute([$id]);
    $left = $pdo->prepare('SELECT COUNT(*) FROM km_node_panoramas WHERE sha256 = ?');
    $left->execute([$row['sha256']]);
    if ((int) $left->fetchColumn() === 0 && in_array($row['ext'], KM_PANORAMA_TYPES, true)) {
        @unlink(km_panorama_dir() . '/' . $row['sha256'] . '.' . $row['ext']);
    }
    // どの地点も使わなくなった写真の埋め込み(段 20-C。lib/panorama-embed.php)も消す。消せなくても写真の削除は止めない
    try {
        require_once __DIR__ . '/panorama-embed.php';
        km_panorama_embed_forget_unused($pdo, (string) $row['sha256']);
    } catch (Throwable $exception) {
        error_log('km_panorama_delete embed: ' . $exception->getMessage());
    }
    return ['id' => (int) $row['id'], 'nodeUuid' => (string) $row['node_uuid']];
}
