<?php

declare(strict_types=1);

/**
 * おかしい経路の報告(2026-12-10、段 36-1。利用者の指示「ルートがおかしいところを報告できるようにしてください」・
 * 決め「新しい表と管理画面」)。
 *
 * 送るのは管理者だけ: Web の経路のデバッグ(Main/route-debug.js)と、管理アプリの経路のデバッグ(Test の RouteDebug.kt)。
 * 口は api/route-report.php、読むのは管理画面 admin/route-reports.php。
 *
 * - **氏名は持たない**(送った人は Logto の sub だけ。画面では表示名を引いて出す)
 * - 消さない。片付けたものは「済み」にする(status = done)
 * - lib/forms.php と同じ「初めて使うときに CREATE TABLE IF NOT EXISTS」
 */

require_once __DIR__ . '/db.php';

const KM_ROUTE_REPORT_PATH_MAX = 2000;
const KM_ROUTE_REPORT_VIAS_MAX = 50;
const KM_ROUTE_REPORT_NOTE_MAX = 500;
const KM_ROUTE_REPORT_FLAGS = ['pass', 'detour', 'none'];
const KM_ROUTE_REPORT_FLAG_LABELS = [
    'pass' => '途中で部屋や建物を通る',
    'detour' => '遠回り',
    'none' => '経路なし',
];
const KM_ROUTE_REPORT_PLATFORMS = ['web', 'app'];
/** 地点・自動の点・扉の id の形(アプリの uuid・Web の 32 桁・auto:<階>:…・pt-…) */
const KM_ROUTE_REPORT_ID_PATTERN = '/^[0-9A-Za-z:_.-]{1,80}$/';
/** 同じ人の連投を抑える(1 分にこの件数まで。デバッグの一覧から続けて送ることはある) */
const KM_ROUTE_REPORT_PER_MINUTE = 20;

function km_route_reports_ensure_table(PDO $pdo): void
{
    $pdo->exec(<<<'SQL'
        CREATE TABLE IF NOT EXISTS km_route_reports (
            id INT AUTO_INCREMENT PRIMARY KEY,
            created_at DATETIME NOT NULL,
            reporter_sub VARCHAR(128) NOT NULL,
            platform VARCHAR(8) NOT NULL,
            floor VARCHAR(64) NOT NULL DEFAULT '',
            from_id VARCHAR(80) NOT NULL,
            to_id VARCHAR(80) NOT NULL,
            vias TEXT NULL,
            path MEDIUMTEXT NULL,
            length DOUBLE NOT NULL DEFAULT 0,
            flags VARCHAR(64) NOT NULL DEFAULT '',
            note VARCHAR(2000) NOT NULL DEFAULT '',
            map_sig VARCHAR(64) NOT NULL DEFAULT '',
            status VARCHAR(8) NOT NULL DEFAULT 'open',
            done_at DATETIME NULL,
            done_by VARCHAR(128) NULL,
            INDEX (created_at),
            INDEX (status)
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
        SQL);
}

/** id の並びを検める(形の違うものが 1 つでもあれば InvalidArgumentException) */
function km_route_report_ids(mixed $value, int $max, string $what): array
{
    if ($value === null) {
        return [];
    }
    if (!is_array($value) || !array_is_list($value)) {
        throw new InvalidArgumentException($what . ' は配列で送ってください。');
    }
    if (count($value) > $max) {
        throw new InvalidArgumentException($what . ' は ' . $max . ' 個までです。');
    }
    $out = [];
    foreach ($value as $id) {
        if (!is_string($id) || preg_match(KM_ROUTE_REPORT_ID_PATTERN, $id) !== 1) {
            throw new InvalidArgumentException($what . ' の形が違います。');
        }
        $out[] = $id;
    }
    return $out;
}

/**
 * 送られた本文を検めて、表に書く形にする。**純粋関数**(check.php で試す)。
 *
 * @param array<string, mixed> $input
 * @return array{platform:string, floor:string, fromId:string, toId:string, vias:list<string>, path:list<string>,
 *               length:float, flags:list<string>, note:string, mapSig:string}
 */
function km_route_report_normalize(array $input): array
{
    $platform = (string) ($input['platform'] ?? '');
    if (!in_array($platform, KM_ROUTE_REPORT_PLATFORMS, true)) {
        throw new InvalidArgumentException('platform が違います。');
    }
    $fromId = $input['fromId'] ?? null;
    $toId = $input['toId'] ?? null;
    if (!is_string($fromId) || preg_match(KM_ROUTE_REPORT_ID_PATTERN, $fromId) !== 1
        || !is_string($toId) || preg_match(KM_ROUTE_REPORT_ID_PATTERN, $toId) !== 1) {
        throw new InvalidArgumentException('出発地と目的地を送ってください。');
    }
    $floor = $input['floor'] ?? '';
    if (!is_string($floor) && !is_int($floor)) {
        throw new InvalidArgumentException('floor の形が違います。');
    }
    $floor = (string) $floor;
    if ($floor !== '' && preg_match('/^[0-9A-Za-z_-]{1,64}$/', $floor) !== 1) {
        throw new InvalidArgumentException('floor の形が違います。');
    }
    $flags = $input['flags'] ?? [];
    if (!is_array($flags)) {
        throw new InvalidArgumentException('flags の形が違います。');
    }
    $flags = array_values(array_unique(array_filter($flags, static fn (mixed $f): bool => is_string($f) && in_array($f, KM_ROUTE_REPORT_FLAGS, true))));
    $length = $input['length'] ?? 0;
    if (!is_int($length) && !is_float($length)) {
        throw new InvalidArgumentException('length の形が違います。');
    }
    $length = (float) $length;
    if (!is_finite($length) || $length < 0 || $length > 1.0e7) {
        throw new InvalidArgumentException('length が範囲の外です。');
    }
    $note = $input['note'] ?? '';
    if (!is_string($note)) {
        throw new InvalidArgumentException('note の形が違います。');
    }
    // 制御文字は落とす(改行とタブは残す)
    $note = trim((string) preg_replace('/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/u', '', $note));
    if (mb_strlen($note) > KM_ROUTE_REPORT_NOTE_MAX) {
        throw new InvalidArgumentException('一言は ' . KM_ROUTE_REPORT_NOTE_MAX . ' 字までです。');
    }
    $mapSig = $input['mapSig'] ?? '';
    if (!is_string($mapSig) || preg_match('/^[0-9A-Za-z_.:-]{0,64}$/', $mapSig) !== 1) {
        throw new InvalidArgumentException('mapSig の形が違います。');
    }

    return [
        'platform' => $platform,
        'floor' => $floor,
        'fromId' => $fromId,
        'toId' => $toId,
        'vias' => km_route_report_ids($input['vias'] ?? [], KM_ROUTE_REPORT_VIAS_MAX, '経由地'),
        'path' => km_route_report_ids($input['path'] ?? [], KM_ROUTE_REPORT_PATH_MAX, '経路の点'),
        'length' => round($length, 1),
        'flags' => $flags,
        'note' => $note,
        'mapSig' => $mapSig,
    ];
}

/** この人がこの 1 分に送った件数(連投を抑える) */
function km_route_reports_recent_count(PDO $pdo, string $sub): int
{
    km_route_reports_ensure_table($pdo);
    $stmt = $pdo->prepare('SELECT COUNT(*) FROM km_route_reports WHERE reporter_sub = ? AND created_at >= DATE_SUB(NOW(), INTERVAL 60 SECOND)');
    $stmt->execute([$sub]);
    return (int) $stmt->fetchColumn();
}

/** @param array<string, mixed> $report km_route_report_normalize の結果 */
function km_route_reports_save(PDO $pdo, string $sub, array $report): int
{
    km_route_reports_ensure_table($pdo);
    $stmt = $pdo->prepare(
        'INSERT INTO km_route_reports (created_at, reporter_sub, platform, floor, from_id, to_id, vias, path, length, flags, note, map_sig)
         VALUES (NOW(), ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
    );
    $stmt->execute([
        $sub,
        $report['platform'],
        $report['floor'],
        $report['fromId'],
        $report['toId'],
        json_encode($report['vias'], JSON_UNESCAPED_UNICODE),
        json_encode($report['path'], JSON_UNESCAPED_UNICODE),
        $report['length'],
        implode(',', $report['flags']),
        $report['note'],
        $report['mapSig'],
    ]);
    return (int) $pdo->lastInsertId();
}

/**
 * 一覧(新しい順)。時刻は UNIX_TIMESTAMP の epoch で返す(lib/forms.php と同じ)。
 *
 * @param 'open'|'done'|'all' $status
 * @return list<array<string, mixed>>
 */
function km_route_reports_list(PDO $pdo, string $status = 'open', int $limit = 200): array
{
    km_route_reports_ensure_table($pdo);
    $where = $status === 'all' ? '' : 'WHERE status = ' . ($status === 'done' ? "'done'" : "'open'");
    $stmt = $pdo->prepare(
        "SELECT id, UNIX_TIMESTAMP(created_at) AS createdAtEpoch, reporter_sub AS reporterSub, platform, floor,
                from_id AS fromId, to_id AS toId, vias, path, length, flags, note, map_sig AS mapSig, status,
                UNIX_TIMESTAMP(done_at) AS doneAtEpoch
         FROM km_route_reports {$where} ORDER BY id DESC LIMIT ?"
    );
    $stmt->bindValue(1, max(1, min(1000, $limit)), PDO::PARAM_INT);
    $stmt->execute();
    $rows = [];
    foreach ($stmt->fetchAll() as $row) {
        $row['vias'] = json_decode((string) ($row['vias'] ?? '[]'), true) ?: [];
        $row['path'] = json_decode((string) ($row['path'] ?? '[]'), true) ?: [];
        $row['flags'] = $row['flags'] === '' ? [] : explode(',', (string) $row['flags']);
        $rows[] = $row;
    }
    return $rows;
}

/** 件数(未処理・済み) @return array{open:int, done:int} */
function km_route_reports_counts(PDO $pdo): array
{
    km_route_reports_ensure_table($pdo);
    $out = ['open' => 0, 'done' => 0];
    foreach ($pdo->query('SELECT status, COUNT(*) AS n FROM km_route_reports GROUP BY status')->fetchAll() as $row) {
        $key = $row['status'] === 'done' ? 'done' : 'open';
        $out[$key] += (int) $row['n'];
    }
    return $out;
}

/**
 * 地点の id → 名前と階(管理画面の一覧に出す)。アプリの uuid(ハイフンあり)と Web の 32 桁のどちらでも引ける。
 * 自動の点(auto:…)・扉は表に無いので引けない(呼ぶ側は id のまま出す)
 *
 * @param list<string> $ids
 * @return array<string, array{name:string, floor:string, webId:string}>
 */
function km_route_reports_node_names(PDO $pdo, array $ids): array
{
    $want = [];
    foreach ($ids as $id) {
        $want[strtolower(str_replace('-', '', $id))] = $id;
    }
    if ($want === []) {
        return [];
    }
    // Web の id は列 id、アプリの uuid は列 uuid(在るときだけ。lib/map-data.php と同じ読み方)
    require_once __DIR__ . '/app-map-sync.php';
    $hasUuid = in_array('uuid', km_map_nodes_columns($pdo), true);
    $out = [];
    foreach ($pdo->query('SELECT id, floor_id AS floor, name' . ($hasUuid ? ', uuid' : '') . ' FROM km_map_nodes') as $row) {
        $webId = strtolower(str_replace('-', '', (string) $row['id']));
        $keys = [$webId];
        if ($hasUuid && (string) ($row['uuid'] ?? '') !== '') {
            $keys[] = strtolower(str_replace('-', '', (string) $row['uuid']));
        }
        foreach ($keys as $key) {
            if (isset($want[$key])) {
                $out[$want[$key]] = ['name' => (string) $row['name'], 'floor' => (string) $row['floor'], 'webId' => $webId];
            }
        }
    }
    return $out;
}

/** 済みにする・戻す。変わったら true */
function km_route_reports_set_status(PDO $pdo, int $id, bool $done, string $by): bool
{
    km_route_reports_ensure_table($pdo);
    $stmt = $done
        ? $pdo->prepare("UPDATE km_route_reports SET status = 'done', done_at = NOW(), done_by = ? WHERE id = ? AND status <> 'done'")
        : $pdo->prepare("UPDATE km_route_reports SET status = 'open', done_at = NULL, done_by = NULL WHERE id = ? AND status = 'done'");
    $stmt->execute($done ? [$by, $id] : [$id]);
    return $stmt->rowCount() > 0;
}
