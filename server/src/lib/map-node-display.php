<?php

declare(strict_types=1);

/**
 * 地点ごとの表示の設定(2026-11-23、地図の検証の続き・段 7。利用者の指示)。
 *
 * - 地図に出さない(非表示)・表示の優先度(高・中・低)・建物を部屋の大きさで描く・通路の点検を外す(と理由)・建物の出入口
 * - **別の表に持ち、Web が正本**(読み・別名・英語の名前と同じ)。アプリの地図の取り込み(lib/app-map-sync.php)では触らない。
 *   取り込みは uuid を変えないので、設定はそのまま残る。入れるのは地図エディタ(admin/api/map-edit.php の node.display)だけ
 * - 鍵は地点の uuid(lib/map-node-stairs.php と同じ)。**既定の値だけの地点は行を持たない**(保存で既定に戻したら消す)
 * - 表が無い・読めないときは「設定なし」として扱う(地図も配信も止めない)
 */

/** 表示の優先度。1 = 高(引いても出す)・2 = 中(今まで通り。既定)・3 = 低(寄ったときだけ) */
const KM_MAP_DISPLAY_PRIORITY_HIGH = 1;
const KM_MAP_DISPLAY_PRIORITY_NORMAL = 2;
const KM_MAP_DISPLAY_PRIORITY_LOW = 3;

/** 点検を外す理由の長さの上限(点検の画面に出すだけ) */
const KM_MAP_DISPLAY_REASON_MAX = 120;

/** 建物に結べる出入口の数の上限 */
const KM_MAP_DISPLAY_ENTRANCES_MAX = 20;

/** 表を作る。**取引の外で呼ぶ**(CREATE は取引を確定させる) */
function km_map_node_display_ensure_table(PDO $pdo): void
{
    $pdo->exec(<<<'SQL'
        CREATE TABLE IF NOT EXISTS km_map_node_display (
            node_uuid VARCHAR(64) NOT NULL PRIMARY KEY,
            hidden TINYINT(1) NOT NULL DEFAULT 0,
            priority TINYINT NOT NULL DEFAULT 2,
            draw_as_room TINYINT(1) NOT NULL DEFAULT 0,
            skip_route_check TINYINT(1) NOT NULL DEFAULT 0,
            skip_reason VARCHAR(255) NOT NULL DEFAULT '',
            entrances TEXT NULL,
            updated_at DATETIME NOT NULL
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
        SQL);
}

/** 設定の既定(行が無い地点の値) */
function km_map_node_display_default(): array
{
    return [
        'hidden' => false,
        'priority' => KM_MAP_DISPLAY_PRIORITY_NORMAL,
        'drawAsRoom' => false,
        'skipRouteCheck' => false,
        'skipReason' => '',
        'entrances' => [],
    ];
}

/**
 * 受け取った値を設定の形にそろえる。**純粋関数**。知らない値は既定へ倒す。
 * entrances は uuid(英数字とハイフン・64 字まで)の重複なしの並び。理由は点検を外すときだけ残す
 *
 * @return array{hidden:bool, priority:int, drawAsRoom:bool, skipRouteCheck:bool, skipReason:string, entrances:list<string>}
 */
function km_map_node_display_normalize(array $in): array
{
    $flag = static fn (mixed $v): bool => $v === true || $v === 1 || $v === '1' || $v === 'true' || $v === 'on';
    $priority = is_numeric($in['priority'] ?? null) ? (int) $in['priority'] : KM_MAP_DISPLAY_PRIORITY_NORMAL;
    if (!in_array($priority, [KM_MAP_DISPLAY_PRIORITY_HIGH, KM_MAP_DISPLAY_PRIORITY_NORMAL, KM_MAP_DISPLAY_PRIORITY_LOW], true)) {
        $priority = KM_MAP_DISPLAY_PRIORITY_NORMAL;
    }
    $skip = $flag($in['skipRouteCheck'] ?? false);
    $reason = $skip ? trim((string) preg_replace('/\s+/u', ' ', (string) ($in['skipReason'] ?? ''))) : '';
    $raw = $in['entrances'] ?? [];
    if (is_string($raw)) {
        $decoded = json_decode($raw, true);
        $raw = is_array($decoded) ? $decoded : preg_split('/[\s,]+/', $raw);
    }
    $entrances = [];
    foreach (is_array($raw) ? $raw : [] as $value) {
        $uuid = trim((string) $value);
        if ($uuid !== '' && preg_match('/^[0-9A-Za-z-]{1,64}$/', $uuid) === 1 && !in_array($uuid, $entrances, true)) {
            $entrances[] = $uuid;
        }
    }

    return [
        'hidden' => $flag($in['hidden'] ?? false),
        'priority' => $priority,
        'drawAsRoom' => $flag($in['drawAsRoom'] ?? false),
        'skipRouteCheck' => $skip,
        'skipReason' => mb_substr($reason, 0, KM_MAP_DISPLAY_REASON_MAX),
        'entrances' => array_slice($entrances, 0, KM_MAP_DISPLAY_ENTRANCES_MAX),
    ];
}

/** 既定の値だけか(行を持たなくてよいか)。**純粋関数** */
function km_map_node_display_is_default(array $display): bool
{
    return km_map_node_display_normalize($display) === km_map_node_display_default();
}

/**
 * 全部の設定(uuid => 設定)。表が無ければ空(地図・配信を止めない)。
 *
 * @return array<string, array{hidden:bool, priority:int, drawAsRoom:bool, skipRouteCheck:bool, skipReason:string, entrances:list<string>}>
 */
function km_map_node_display_all(PDO $pdo): array
{
    try {
        $rows = $pdo->query('SELECT node_uuid, hidden, priority, draw_as_room, skip_route_check, skip_reason, entrances FROM km_map_node_display')->fetchAll(PDO::FETCH_ASSOC);
    } catch (PDOException $exception) {
        return [];
    }
    $all = [];
    foreach ($rows as $row) {
        $all[(string) $row['node_uuid']] = km_map_node_display_normalize([
            'hidden' => (string) $row['hidden'],
            'priority' => $row['priority'],
            'drawAsRoom' => (string) $row['draw_as_room'],
            'skipRouteCheck' => (string) $row['skip_route_check'],
            'skipReason' => (string) $row['skip_reason'],
            'entrances' => (string) ($row['entrances'] ?? ''),
        ]);
    }

    return $all;
}

/** 1 地点の設定(行が無ければ既定) */
function km_map_node_display_get(PDO $pdo, string $uuid): array
{
    return km_map_node_display_all($pdo)[$uuid] ?? km_map_node_display_default();
}

/**
 * 1 地点の設定を書く。既定の値だけなら行を消す。表は無ければ作る。戻りはそろえた設定
 */
function km_map_node_display_save(PDO $pdo, string $uuid, array $input, ?int $now = null): array
{
    if ($uuid === '' || preg_match('/^[0-9A-Za-z-]{1,64}$/', $uuid) !== 1) {
        throw new InvalidArgumentException('地点の uuid が不正です。');
    }
    $display = km_map_node_display_normalize($input);
    km_map_node_display_ensure_table($pdo);
    km_map_node_display_write($pdo, $uuid, $display, $now);

    return $display;
}

/** そろえた設定を書く(表は在るものとする。取引の中で呼べる)。既定の値だけなら行を消す */
function km_map_node_display_write(PDO $pdo, string $uuid, array $display, ?int $now = null): void
{
    if (km_map_node_display_is_default($display)) {
        $pdo->prepare('DELETE FROM km_map_node_display WHERE node_uuid = ?')->execute([$uuid]);

        return;
    }
    $pdo->prepare(
        'INSERT INTO km_map_node_display (node_uuid, hidden, priority, draw_as_room, skip_route_check, skip_reason, entrances, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)
         ON DUPLICATE KEY UPDATE hidden = VALUES(hidden), priority = VALUES(priority), draw_as_room = VALUES(draw_as_room),
             skip_route_check = VALUES(skip_route_check), skip_reason = VALUES(skip_reason), entrances = VALUES(entrances), updated_at = VALUES(updated_at)'
    )->execute([
        $uuid,
        $display['hidden'] ? 1 : 0,
        $display['priority'],
        $display['drawAsRoom'] ? 1 : 0,
        $display['skipRouteCheck'] ? 1 : 0,
        $display['skipReason'],
        $display['entrances'] === [] ? null : json_encode($display['entrances'], JSON_UNESCAPED_SLASHES),
        date('Y-m-d H:i:s', $now ?? time()),
    ]);
}

/** CSV の取り込み(段 7-6)の上限 */
const KM_MAP_DISPLAY_CSV_MAX_BYTES = 2 * 1024 * 1024;
const KM_MAP_DISPLAY_CSV_MAX_ROWS = 5000;
/** CSV の見出し => 設定の項目(server/docs/map-fixes-2026-11-23/04-設定の案.csv と同じ見出し) */
const KM_MAP_DISPLAY_CSV_COLUMNS = [
    '地図に出さない' => 'hidden',
    '優先度' => 'priority',
    '部屋の大きさで描く' => 'drawAsRoom',
    '通路の点検を外す' => 'skipRouteCheck',
    '点検を外す理由' => 'skipReason',
    '出入口の id' => 'entrances',
];

/**
 * 設定の CSV を読んで、変わる地点の一覧を作る(2026-11-23、段 7-6。利用者「CSV の取り込みを作る」)。**純粋関数**(DB に触らない)。
 *
 * - 列は見出しの名前で引く(`id` と、KM_MAP_DISPLAY_CSV_COLUMNS のどれか)。ほかの列(区分・名前・メモなど)は読まない
 * - **空の欄は今のまま**(消すときは 0。出入口は「-」で外す)。設定の欄がみな空の行は飛ばす
 * - はい/いいえ: 1・はい・○・true / 0・いいえ・×・false。優先度: 1・2・3 か 高・中・低
 * - 出入口の id は地図エディタの id(空白かカンマで区切る)。出入口の地点だけ・部屋の大きさと出入口は建物だけ
 *   (段 33-7: 点検の画面は出入口として合成する扉も地点に混ぜて渡す。扉の id は uuid の 32 桁。km_map_check_merge_doors)
 * - Excel が Shift_JIS で保存し直しても読む
 *
 * @param array<string, array{uuid:string, type:string, floor:string, name:string}> $nodes id => 地点
 * @param array<string, array> $displayByUuid いまの設定(km_map_node_display_all)
 * @return array{changes: list<array{line:int, id:string, uuid:string, name:string, floor:string, before:array, after:array, fields:list<string>}>,
 *               errors: list<string>, rows:int, unchanged:int}
 */
function km_map_node_display_csv_plan(string $csv, array $nodes, array $displayByUuid): array
{
    $plan = ['changes' => [], 'errors' => [], 'rows' => 0, 'unchanged' => 0];
    if ($csv === '' || strlen($csv) > KM_MAP_DISPLAY_CSV_MAX_BYTES) {
        $plan['errors'][] = 'CSV が空か、大きすぎます(' . (KM_MAP_DISPLAY_CSV_MAX_BYTES / 1024 / 1024) . 'MB まで)。';
        return $plan;
    }
    if (!mb_check_encoding($csv, 'UTF-8')) {
        $csv = (string) mb_convert_encoding($csv, 'UTF-8', 'SJIS-win');
    }
    $csv = (string) preg_replace('/^\xEF\xBB\xBF/', '', $csv);
    $handle = fopen('php://memory', 'r+b');
    fwrite($handle, $csv);
    rewind($handle);
    $head = fgetcsv($handle, null, ',', '"', '');
    $columns = [];
    foreach (is_array($head) ? $head : [] as $index => $name) {
        $columns[trim((string) $name)] = $index;
    }
    $settingColumns = array_intersect_key(KM_MAP_DISPLAY_CSV_COLUMNS, $columns);
    if (!isset($columns['id']) || $settingColumns === []) {
        fclose($handle);
        $plan['errors'][] = '見出しに「id」と設定の列(' . implode('・', array_keys(KM_MAP_DISPLAY_CSV_COLUMNS)) . ' のどれか)がありません。';
        return $plan;
    }

    $yes = ['1', 'はい', '○', '◯', 'true', 'yes'];
    $no = ['0', 'いいえ', '×', 'false', 'no'];
    $priorities = ['1' => 1, '2' => 2, '3' => 3, '高' => 1, '中' => 2, '低' => 3];
    $line = 1;
    while (($row = fgetcsv($handle, null, ',', '"', '')) !== false) {
        $line++;
        if ($plan['rows'] >= KM_MAP_DISPLAY_CSV_MAX_ROWS) {
            $plan['errors'][] = KM_MAP_DISPLAY_CSV_MAX_ROWS . ' 行より後は読みませんでした。';
            break;
        }
        $cell = static fn (string $name): string => isset($columns[$name]) ? trim((string) ($row[$columns[$name]] ?? '')) : '';
        $values = [];
        foreach ($settingColumns as $name => $key) {
            if ($cell($name) !== '') {
                $values[$key] = $cell($name);
            }
        }
        if ($values === []) {
            continue; // 設定の欄がみな空(確かめだけ・設定は要らない の行)
        }
        $plan['rows']++;
        $id = $cell('id');
        $node = $nodes[$id] ?? null;
        if ($node === null || ($node['uuid'] ?? '') === '') {
            $plan['errors'][] = "{$line} 行目: 地点「{$id}」が地図にありません(消したか作り直した)。飛ばします。";
            continue;
        }
        $label = "{$line} 行目({$node['name']})";
        $before = $displayByUuid[$node['uuid']] ?? km_map_node_display_default();
        $after = $before;
        $bad = [];
        foreach ($values as $key => $value) {
            $lower = mb_strtolower($value);
            if (in_array($key, ['hidden', 'drawAsRoom', 'skipRouteCheck'], true)) {
                if (in_array($lower, $yes, true)) {
                    $after[$key] = true;
                } elseif (in_array($lower, $no, true)) {
                    $after[$key] = false;
                } else {
                    $bad[] = "「{$value}」は はい/いいえ として読めません";
                }
            } elseif ($key === 'priority') {
                if (isset($priorities[$value])) {
                    $after['priority'] = $priorities[$value];
                } else {
                    $bad[] = "優先度「{$value}」は 1〜3(高・中・低)ではありません";
                }
            } elseif ($key === 'entrances') {
                if ($value === '-' || $value === 'なし') {
                    $after['entrances'] = [];
                    continue;
                }
                $uuids = [];
                foreach (preg_split('/[\s,、]+/u', $value, -1, PREG_SPLIT_NO_EMPTY) as $entranceId) {
                    $entrance = $nodes[$entranceId] ?? null;
                    if ($entrance === null || $entrance['type'] !== 'entrance') {
                        $bad[] = "出入口の id「{$entranceId}」は地図の出入口ではありません";
                    } else {
                        $uuids[] = $entrance['uuid'];
                    }
                }
                $after['entrances'] = $uuids;
            }
        }
        if (isset($values['skipReason'])) {
            $after['skipReason'] = $values['skipReason'];
        }
        if ($node['type'] !== 'facility' && ($after['drawAsRoom'] !== $before['drawAsRoom'] || $after['entrances'] !== $before['entrances'])) {
            $bad[] = '部屋の大きさと出入口は建物だけに付けられます';
        }
        if ($bad !== []) {
            $plan['errors'][] = $label . ': ' . implode('・', $bad) . '。この行は飛ばします。';
            continue;
        }
        $after = km_map_node_display_normalize($after);
        $before = km_map_node_display_normalize($before);
        $fields = [];
        foreach (KM_MAP_DISPLAY_CSV_COLUMNS as $name => $key) {
            if ($after[$key] !== $before[$key]) {
                $fields[] = $name;
            }
        }
        if ($fields === []) {
            $plan['unchanged']++;
            continue;
        }
        $plan['changes'][] = ['line' => $line, 'id' => $id, 'uuid' => $node['uuid'], 'name' => $node['name'], 'floor' => $node['floor'],
            'before' => $before, 'after' => $after, 'fields' => $fields];
    }
    fclose($handle);

    // 同じ地点が 2 行あれば、後の行を使う(前の行は捨てる)
    $last = [];
    foreach ($plan['changes'] as $index => $change) {
        if (isset($last[$change['uuid']])) {
            $plan['errors'][] = "{$plan['changes'][$last[$change['uuid']]]['line']} 行目と {$change['line']} 行目が同じ地点です。後の行を使います。";
            unset($plan['changes'][$last[$change['uuid']]]);
        }
        $last[$change['uuid']] = $index;
    }
    $plan['changes'] = array_values($plan['changes']);

    return $plan;
}

/** 下見と適用で同じ中身かを見る印(変える地点と変えたあとの値だけから作る)。**純粋関数** */
function km_map_node_display_plan_digest(array $plan): string
{
    return hash('sha256', (string) json_encode(array_map(
        static fn (array $change): array => [$change['uuid'], $change['before'], $change['after']],
        $plan['changes']
    ), JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES));
}

/** 下見した変更をまとめて書く(1 回の取引。途中で失敗したら全部戻す)。戻りは書いた数 */
function km_map_node_display_apply_plan(PDO $pdo, array $plan, ?int $now = null): int
{
    if ($plan['changes'] === []) {
        return 0;
    }
    km_map_node_display_ensure_table($pdo); // CREATE は取引を確定させるので、取引の前に
    $pdo->beginTransaction();
    try {
        foreach ($plan['changes'] as $change) {
            km_map_node_display_write($pdo, (string) $change['uuid'], km_map_node_display_normalize($change['after']), $now);
        }
        $pdo->commit();
    } catch (Throwable $exception) {
        $pdo->rollBack();
        throw $exception;
    }

    return count($plan['changes']);
}

/**
 * 地図データ(lib/map-data.php の nodesById)に設定を付ける。**引数を書き換える**。
 * $uuidOf は id => uuid(map-data は uuid を外して返すので、先に取っておいたもの)。
 *
 * - 公開の地図: 非表示は hidden(イベント中の非表示と同じ印。描かない・検索に出さない・経路は通れる)と displayHidden
 * - 編集画面: displayHidden だけ(薄く描いて掴めるようにする)と、点検を外す理由(印 skipRouteCheck は公開の地図にも付ける)
 * - 出入口は id に直して entrances に入れる(在る地点だけ)
 *
 * @param array<string, array<string, mixed>> $nodesById
 * @param array<string, string> $uuidOf
 */
function km_map_node_display_apply_web(array &$nodesById, array $uuidOf, array $displayByUuid, bool $forAdmin): void
{
    if ($displayByUuid === []) {
        return;
    }
    $idOfUuid = [];
    foreach ($uuidOf as $id => $uuid) {
        $idOfUuid[strtolower($uuid)] = (string) $id;
    }
    foreach ($nodesById as $id => &$node) {
        $uuid = $uuidOf[(string) $id] ?? '';
        $display = $uuid === '' ? null : ($displayByUuid[$uuid] ?? null);
        if ($display === null) {
            continue;
        }
        if ($display['hidden']) {
            $node['displayHidden'] = true;
            if (!$forAdmin) {
                $node['hidden'] = true;
            }
        }
        if ($display['priority'] !== KM_MAP_DISPLAY_PRIORITY_NORMAL) {
            $node['priority'] = $display['priority'];
        }
        if ($display['drawAsRoom'] && (string) ($node['type'] ?? '') === 'facility') {
            $node['drawAsRoom'] = true;
        }
        $entrances = [];
        foreach ($display['entrances'] as $entranceUuid) {
            $entranceId = $idOfUuid[strtolower($entranceUuid)] ?? null;
            if ($entranceId !== null && isset($nodesById[$entranceId])) {
                $entrances[] = $entranceId;
            }
        }
        if ($entrances !== []) {
            $node['entrances'] = $entrances;
        }
        if ($display['skipRouteCheck']) {
            // 公開の地図でも印は要る(わざと結んでいない建物を、近い出入口へ自動で案内しない。Main/dijkstra.js の facilityEntrances)。理由は編集画面だけ
            $node['skipRouteCheck'] = true;
            if ($forAdmin) {
                $node['skipReason'] = $display['skipReason'];
            }
        }
        if ($forAdmin && $display['entrances'] !== []) {
            // 編集の欄に戻すため(在らなくなった出入口も見えるように uuid のまま)
            $node['entranceUuids'] = $display['entrances'];
        }
    }
    unset($node);
}

/**
 * 配信の地図(km_app_map_from_web の map。nodes は uuid を持つ stdClass)に設定を載せる(段 7-3。アプリも同じ決まりで描く)。**引数を書き換える**。
 * **値のある地点にだけ任意の欄を足す**(地図データの版は上げない。古いアプリは知らない欄を読み飛ばす)。
 * 欄: displayHidden・displayPriority(1 か 3)・drawAsRoom(建物だけ)・skipRouteCheck・entranceUuids(地図に在る出入口だけ)。理由は載せない
 */
function km_map_node_display_apply_app(stdClass $map, array $displayByUuid): void
{
    if ($displayByUuid === [] || !is_array($map->nodes ?? null)) {
        return;
    }
    $known = [];
    foreach ($map->nodes as $node) {
        if (is_object($node) && isset($node->uuid)) {
            $known[strtolower((string) $node->uuid)] = (string) $node->uuid;
        }
    }
    /*
     * 出入口として合成する扉(段 33-7。外へ出る扉と名前のある扉。アプリの MapDoors.kt が地点にする)。
     * 出入口ノードをやめたあとも、建物ごとの出入口が切れないように。扉は先に載せてある(km_app_map_build_release の順)
     */
    foreach (is_array($map->doors ?? null) ? $map->doors : [] as $door) {
        if (is_object($door) && isset($door->uuid) && (($door->kind ?? null) === 'exit' || ($door->name ?? null) !== null)) {
            $known[strtolower((string) $door->uuid)] ??= (string) $door->uuid;
        }
    }
    foreach ($map->nodes as $node) {
        if (!is_object($node) || !isset($node->uuid)) {
            continue;
        }
        $display = $displayByUuid[(string) $node->uuid] ?? null;
        if ($display === null) {
            continue;
        }
        if ($display['hidden']) {
            $node->displayHidden = true;
        }
        if ($display['priority'] !== KM_MAP_DISPLAY_PRIORITY_NORMAL) {
            $node->displayPriority = $display['priority'];
        }
        if ($display['drawAsRoom'] && (string) ($node->type1 ?? '') === 'facility') {
            $node->drawAsRoom = true;
        }
        if ($display['skipRouteCheck']) {
            $node->skipRouteCheck = true;
        }
        $entrances = [];
        foreach ($display['entrances'] as $uuid) {
            $found = $known[strtolower($uuid)] ?? null;
            if ($found !== null) {
                $entrances[] = $found;
            }
        }
        if ($entrances !== []) {
            $node->entranceUuids = $entrances;
        }
    }
}