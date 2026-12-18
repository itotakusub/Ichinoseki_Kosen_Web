<?php

declare(strict_types=1);

/**
 * 地図編集の「元に戻す / やり直す」(2026-12-18、段 44)。
 *
 * ## 何を戻せるか
 * 恒久データ(km_map_nodes・km_map_edges)の 7 つの操作だけ:
 * 地点の追加・名前と種類の変更・移動・削除、経路をつなぐ・外す、整列。
 * 教職員の氏名(node.occupant)・地図での見せ方(node.display)・イベントの重ね合わせは戻さない。
 *
 * ## 持ち方
 * 表 km_map_edit_history に、**管理者ごと**(監査ログと同じ Logto の sub)に**直前 20 手・7 日**まで残す。
 * 1 手 = 触った地点の行と経路の「前」と「後」。戻すときは **今の DB が「後」と同じときだけ** 「前」を書く
 * (やり直しはその逆)。ほかの管理者やアプリの取り込みが同じ地点を変えていたら戻さず、その手より古い履歴を外す
 * —— 食い違ったまま書くと、他人の変更を黙って消すため。
 *
 * ## 教職員の氏名
 * 地点の行から occupant_name を**外して**持つ(画面にも記録にも出さない)。
 * 削除を取り消すと氏名は空で戻る(画面で知らせる)。
 *
 * DB の方言に寄らない SQL だけを使う(check.php が SQLite で試す)。
 */

/** 1 人が持てる手の数 */
const KM_MAP_HISTORY_LIMIT = 20;
/** 残す日数 */
const KM_MAP_HISTORY_DAYS = 7;
/** 戻せる操作(map-edit.php の action) */
const KM_MAP_HISTORY_ACTIONS = ['node.create', 'node.update', 'node.move', 'node.delete', 'edge.create', 'edge.delete', 'nodes.align'];

/** ほかの変更と食い違って戻せなかった(API は 409 で返す) */
final class KmMapHistoryConflict extends RuntimeException
{
}

function km_map_history_ensure_table(PDO $pdo): void
{
    static $ready = [];
    $key = spl_object_id($pdo);
    if (isset($ready[$key])) {
        return;
    }
    if ($pdo->getAttribute(PDO::ATTR_DRIVER_NAME) === 'sqlite') {
        $pdo->exec('CREATE TABLE IF NOT EXISTS km_map_edit_history (
            id INTEGER PRIMARY KEY AUTOINCREMENT, actor TEXT NOT NULL, action TEXT NOT NULL, subject TEXT NOT NULL,
            spec_json TEXT NOT NULL, before_json TEXT NOT NULL, after_json TEXT NOT NULL,
            undone INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL)');
    } else {
        $pdo->exec(<<<'SQL'
            CREATE TABLE IF NOT EXISTS km_map_edit_history (
                id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
                actor VARCHAR(191) NOT NULL COMMENT '管理者(Logto の sub。監査ログの actor_id と同じ)',
                action VARCHAR(32) NOT NULL,
                subject VARCHAR(255) NOT NULL DEFAULT '' COMMENT '地点の名前など。教職員の氏名は入れない',
                spec_json TEXT NOT NULL COMMENT '触った地点と経路',
                before_json MEDIUMTEXT NOT NULL,
                after_json MEDIUMTEXT NOT NULL,
                undone TINYINT(1) NOT NULL DEFAULT 0,
                created_at DATETIME NOT NULL,
                KEY km_map_edit_history_actor (actor, id)
            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
            SQL);
    }
    $ready[$key] = true;
}

/** いまの管理者(guard.php が入れた Logto の sub)。分からなければ null(記録しない) */
function km_map_history_actor(): ?string
{
    $user = $GLOBALS['KM_USER'] ?? null;
    $sub = is_array($user) && isset($user['sub']) ? trim((string) $user['sub']) : '';
    return $sub === '' ? null : mb_substr($sub, 0, 191);
}

/**
 * 触る範囲。nodes = 地点の id、pairs = 経路の両端、edges = 地点につながる経路も全部見るか
 * (追加・削除は true。移動・名前・整列は行だけ —— ほかの人が線を足していても戻せるように)。
 *
 * @param list<string> $nodes
 * @param list<array{0:string,1:string}> $pairs
 * @return array{nodes:list<string>, pairs:list<array{0:string,1:string}>, edges:bool}
 */
function km_map_history_spec(array $nodes, array $pairs = [], bool $edges = false): array
{
    $ids = array_values(array_unique(array_filter(array_map('strval', $nodes), static fn (string $id): bool => $id !== '')));
    $cleanPairs = [];
    foreach ($pairs as $pair) {
        if (is_array($pair) && count($pair) === 2 && (string) $pair[0] !== '' && (string) $pair[1] !== '') {
            $cleanPairs[] = [(string) $pair[0], (string) $pair[1]];
        }
    }
    return ['nodes' => $ids, 'pairs' => $cleanPairs, 'edges' => $edges];
}

/** 地点の行を持ち方に直す: 氏名を外し、値は文字列か null */
function km_map_history_row(array $row): array
{
    $clean = [];
    foreach ($row as $column => $value) {
        $column = (string) $column;
        if ($column === 'occupant_name' || is_int($column) || preg_match('/^[a-z_][a-z0-9_]*$/', $column) !== 1) {
            continue;
        }
        $clean[$column] = $value === null ? null : (string) $value;
    }
    ksort($clean);
    return $clean;
}

/** 経路の向きを問わない鍵 */
function km_map_history_edge_key(string $a, string $b): string
{
    return strcmp($a, $b) <= 0 ? $a . '|' . $b : $b . '|' . $a;
}

/**
 * いまの DB から、範囲の地点と経路を読む。
 *
 * @return array{nodes:array<string,?array>, edges:list<array{0:string,1:string,2:string}>}
 */
function km_map_history_capture(PDO $pdo, array $spec): array
{
    $ids = array_values(array_map('strval', $spec['nodes'] ?? []));
    $nodes = array_fill_keys($ids, null);
    $edges = [];
    $add = static function (array $row) use (&$edges): void {
        $from = (string) $row['from_node_id'];
        $to = (string) $row['to_node_id'];
        $edges[km_map_history_edge_key($from, $to)] = [$from, $to, (string) $row['distance']];
    };

    if ($ids !== []) {
        $in = implode(', ', array_fill(0, count($ids), '?'));
        $statement = $pdo->prepare("SELECT * FROM km_map_nodes WHERE id IN ({$in})");
        $statement->execute($ids);
        foreach ($statement->fetchAll(PDO::FETCH_ASSOC) as $row) {
            $nodes[(string) $row['id']] = km_map_history_row($row);
        }
        if (!empty($spec['edges'])) {
            $statement = $pdo->prepare("SELECT from_node_id, to_node_id, distance FROM km_map_edges WHERE from_node_id IN ({$in}) OR to_node_id IN ({$in})");
            $statement->execute(array_merge($ids, $ids));
            foreach ($statement->fetchAll(PDO::FETCH_ASSOC) as $row) {
                $add($row);
            }
        }
    }
    if (($spec['pairs'] ?? []) !== []) {
        $statement = $pdo->prepare('SELECT from_node_id, to_node_id, distance FROM km_map_edges
            WHERE (from_node_id = ? AND to_node_id = ?) OR (from_node_id = ? AND to_node_id = ?)');
        foreach ($spec['pairs'] as [$a, $b]) {
            $statement->execute([$a, $b, $b, $a]);
            foreach ($statement->fetchAll(PDO::FETCH_ASSOC) as $row) {
                $add($row);
            }
        }
    }
    ksort($edges);
    ksort($nodes);
    return ['nodes' => $nodes, 'edges' => array_values($edges)];
}

/** 何もない状態(追加する前) */
function km_map_history_blank(array $spec): array
{
    $nodes = array_fill_keys(array_values(array_map('strval', $spec['nodes'] ?? [])), null);
    ksort($nodes);
    return ['nodes' => $nodes, 'edges' => []];
}

/** 2 つの状態が同じか(経路は向きを問わない) */
function km_map_history_same(array $a, array $b): bool
{
    $normal = static function (array $state): string {
        $nodes = [];
        foreach ($state['nodes'] ?? [] as $id => $row) {
            if (is_array($row)) {
                ksort($row);
            }
            $nodes[(string) $id] = $row;
        }
        ksort($nodes);
        $edges = [];
        foreach ($state['edges'] ?? [] as $edge) {
            $edges[km_map_history_edge_key((string) $edge[0], (string) $edge[1])] = (string) $edge[2];
        }
        ksort($edges);
        return json_encode([$nodes, $edges], JSON_UNESCAPED_UNICODE | JSON_THROW_ON_ERROR);
    };
    return $normal($a) === $normal($b);
}

/**
 * いまの状態 $current から $target へ書く(取引の中で呼ぶ)。
 * 順番は 経路を外す → 地点 → 経路を足す(経路は地点を外部キーで指す)。
 *
 * @return array{edgesAdded:list<array{0:string,1:string,2:int}>, edgesRemoved:list<array{0:string,1:string}>}
 */
function km_map_history_apply(PDO $pdo, array $current, array $target): array
{
    $keyed = static function (array $edges): array {
        $out = [];
        foreach ($edges as $edge) {
            $out[km_map_history_edge_key((string) $edge[0], (string) $edge[1])] = $edge;
        }
        return $out;
    };
    $currentEdges = $keyed($current['edges'] ?? []);
    $targetEdges = $keyed($target['edges'] ?? []);
    $removed = [];
    $added = [];

    $deleteEdge = $pdo->prepare('DELETE FROM km_map_edges WHERE (from_node_id = ? AND to_node_id = ?) OR (from_node_id = ? AND to_node_id = ?)');
    foreach ($currentEdges as $key => [$from, $to]) {
        if (!isset($targetEdges[$key]) || $targetEdges[$key][2] !== $currentEdges[$key][2]) {
            $deleteEdge->execute([$from, $to, $to, $from]);
            $removed[] = [(string) $from, (string) $to];
        }
    }

    $column = static function (string $name): string {
        if (preg_match('/^[a-z_][a-z0-9_]*$/', $name) !== 1 || $name === 'occupant_name') {
            throw new RuntimeException('地図の列の名前が正しくありません: ' . $name);
        }
        return $name;
    };
    foreach ($target['nodes'] ?? [] as $id => $row) {
        $id = (string) $id;
        $exists = is_array($current['nodes'][$id] ?? null);
        if ($row === null) {
            if ($exists) {
                $pdo->prepare('DELETE FROM km_map_nodes WHERE id = ?')->execute([$id]);
            }
            continue;
        }
        $row = km_map_history_row($row);
        $row['id'] = $id;
        if ($exists) {
            $sets = [];
            $values = [];
            foreach ($row as $name => $value) {
                if ($name === 'id') {
                    continue;
                }
                $sets[] = $column($name) . ' = ?';
                $values[] = $value;
            }
            if ($sets !== []) {
                $values[] = $id;
                $pdo->prepare('UPDATE km_map_nodes SET ' . implode(', ', $sets) . ' WHERE id = ?')->execute($values);
            }
            continue;
        }
        $names = array_map($column, array_keys($row));
        $pdo->prepare('INSERT INTO km_map_nodes (' . implode(', ', $names) . ') VALUES (' . implode(', ', array_fill(0, count($names), '?')) . ')')
            ->execute(array_values($row));
    }

    $insertEdge = $pdo->prepare('INSERT INTO km_map_edges (from_node_id, to_node_id, distance) VALUES (?, ?, ?)');
    foreach ($targetEdges as $key => [$from, $to, $distance]) {
        if (!isset($currentEdges[$key]) || $currentEdges[$key][2] !== $distance) {
            $insertEdge->execute([$from, $to, (int) $distance]);
            $added[] = [(string) $from, (string) $to, (int) $distance];
        }
    }

    return ['edgesAdded' => $added, 'edgesRemoved' => $removed];
}

/** 7 日より前と、20 手を超えた古い手を外す */
function km_map_history_prune(PDO $pdo, ?string $actor = null): void
{
    $pdo->prepare('DELETE FROM km_map_edit_history WHERE created_at < ?')
        ->execute([date('Y-m-d H:i:s', time() - KM_MAP_HISTORY_DAYS * 86400)]);
    if ($actor === null) {
        return;
    }
    $statement = $pdo->prepare('SELECT id FROM km_map_edit_history WHERE actor = ? ORDER BY id DESC LIMIT 1 OFFSET ' . (KM_MAP_HISTORY_LIMIT - 1));
    $statement->execute([$actor]);
    $oldestKept = $statement->fetchColumn();
    if ($oldestKept !== false) {
        $pdo->prepare('DELETE FROM km_map_edit_history WHERE actor = ? AND id < ?')->execute([$actor, (int) $oldestKept]);
    }
}

/**
 * 1 手を記録する。編集のあとに呼ぶ($before は編集の前に km_map_history_capture で取ったもの)。
 * **記録に失敗しても編集は失敗にしない**(戻せないだけ)。変わっていなければ記録しない。
 * 新しい手を記録したら、やり直しの手は捨てる。
 */
function km_map_history_record(PDO $pdo, string $action, string $subject, array $spec, array $before, ?string $actor = null): void
{
    try {
        $actor ??= km_map_history_actor();
        if ($actor === null || !in_array($action, KM_MAP_HISTORY_ACTIONS, true)) {
            return;
        }
        km_map_history_ensure_table($pdo);
        $after = km_map_history_capture($pdo, $spec);
        if (km_map_history_same($before, $after)) {
            return;
        }
        $json = static fn (array $value): string => json_encode($value, JSON_UNESCAPED_UNICODE | JSON_THROW_ON_ERROR);
        $pdo->prepare('DELETE FROM km_map_edit_history WHERE actor = ? AND undone = 1')->execute([$actor]);
        $pdo->prepare('INSERT INTO km_map_edit_history (actor, action, subject, spec_json, before_json, after_json, undone, created_at)
            VALUES (?, ?, ?, ?, ?, ?, 0, ?)')
            ->execute([$actor, $action, mb_substr(trim($subject), 0, 120), $json($spec), $json($before), $json($after), date('Y-m-d H:i:s')]);
        km_map_history_prune($pdo, $actor);
    } catch (Throwable $exception) {
        error_log('km_map_history_record failed: ' . $exception::class . ': ' . $exception->getMessage());
    }
}

/**
 * ボタンに出す状態。表が作れない・管理者が分からないときは available = false(ボタンを押せなくする)。
 *
 * @return array{available:bool, undo:?array{count:int, action:string, subject:string}, redo:?array{count:int, action:string, subject:string}}
 */
function km_map_history_state(PDO $pdo, ?string $actor = null): array
{
    $none = ['available' => false, 'undo' => null, 'redo' => null];
    try {
        $actor ??= km_map_history_actor();
        if ($actor === null) {
            return $none;
        }
        km_map_history_ensure_table($pdo);
        km_map_history_prune($pdo, null);
        $pick = static function (int $undone, string $order) use ($pdo, $actor): ?array {
            $statement = $pdo->prepare("SELECT action, subject FROM km_map_edit_history WHERE actor = ? AND undone = ? ORDER BY id {$order} LIMIT 1");
            $statement->execute([$actor, $undone]);
            $row = $statement->fetch(PDO::FETCH_ASSOC);
            if ($row === false) {
                return null;
            }
            $count = $pdo->prepare('SELECT COUNT(*) FROM km_map_edit_history WHERE actor = ? AND undone = ?');
            $count->execute([$actor, $undone]);
            return ['count' => (int) $count->fetchColumn(), 'action' => (string) $row['action'], 'subject' => (string) $row['subject']];
        };
        return ['available' => true, 'undo' => $pick(0, 'DESC'), 'redo' => $pick(1, 'ASC')];
    } catch (Throwable $exception) {
        error_log('km_map_history_state failed: ' . $exception->getMessage());
        return $none;
    }
}

/**
 * 1 手戻す(undo)か、やり直す(redo)。
 *
 * @return array{action:string, subject:string, nodeIds:list<string>, edgesAdded:list<array>, edgesRemoved:list<array>, restoredWithoutOccupant:bool}
 */
function km_map_history_step(PDO $pdo, string $direction, ?string $actor = null): array
{
    if (!in_array($direction, ['undo', 'redo'], true)) {
        throw new InvalidArgumentException('戻す向きの指定が正しくありません。');
    }
    $actor ??= km_map_history_actor();
    if ($actor === null) {
        throw new InvalidArgumentException('管理者が分からないため、戻せません。ページを読み込み直してください。');
    }
    km_map_history_ensure_table($pdo);
    km_map_history_prune($pdo, null);

    $undo = $direction === 'undo';
    $statement = $pdo->prepare($undo
        ? 'SELECT * FROM km_map_edit_history WHERE actor = ? AND undone = 0 ORDER BY id DESC LIMIT 1'
        : 'SELECT * FROM km_map_edit_history WHERE actor = ? AND undone = 1 ORDER BY id ASC LIMIT 1');
    $statement->execute([$actor]);
    $row = $statement->fetch(PDO::FETCH_ASSOC);
    if ($row === false) {
        throw new InvalidArgumentException($undo ? '戻せる操作がありません。' : 'やり直せる操作がありません。');
    }

    $decode = static fn (string $json): array => json_decode($json, true, 64, JSON_THROW_ON_ERROR);
    $spec = $decode((string) $row['spec_json']);
    $before = $decode((string) $row['before_json']);
    $after = $decode((string) $row['after_json']);
    $expected = $undo ? $after : $before;
    $target = $undo ? $before : $after;
    $id = (int) $row['id'];

    $pdo->beginTransaction();
    try {
        $current = km_map_history_capture($pdo, $spec);
        if (!km_map_history_same($current, $expected)) {
            // 食い違った手から先は戻せない。戻すときはそれより古い手を、やり直すときはやり直しの手を外す
            if ($undo) {
                $pdo->prepare('DELETE FROM km_map_edit_history WHERE actor = ? AND undone = 0 AND id <= ?')->execute([$actor, $id]);
            } else {
                $pdo->prepare('DELETE FROM km_map_edit_history WHERE actor = ? AND undone = 1')->execute([$actor]);
            }
            $pdo->commit();
            throw new KmMapHistoryConflict('ほかの変更(別の管理者・アプリの取り込みなど)で地図が変わっているため、戻せません。この手より前の履歴は外しました。');
        }
        $applied = km_map_history_apply($pdo, $current, $target);
        $mark = $pdo->prepare('UPDATE km_map_edit_history SET undone = ? WHERE id = ? AND undone = ?');
        $mark->execute([$undo ? 1 : 0, $id, $undo ? 0 : 1]);
        if ($mark->rowCount() !== 1) {
            throw new KmMapHistoryConflict('同じ操作が続けて送られました。ページを読み込み直してください。');
        }
        $pdo->commit();
    } catch (Throwable $exception) {
        if ($pdo->inTransaction()) {
            $pdo->rollBack();
        }
        throw $exception;
    }

    // 削除を取り消して地点が戻ったとき、氏名は戻らない(持っていない)
    $restoredWithoutOccupant = false;
    if ($undo && (string) $row['action'] === 'node.delete') {
        foreach ($target['nodes'] ?? [] as $nodeId => $nodeRow) {
            if (is_array($nodeRow) && !is_array($current['nodes'][$nodeId] ?? null)) {
                $restoredWithoutOccupant = true;
            }
        }
    }

    return [
        'action' => (string) $row['action'],
        'subject' => (string) $row['subject'],
        'nodeIds' => array_values(array_map('strval', array_keys($target['nodes'] ?? []))),
        'edgesAdded' => $applied['edgesAdded'],
        'edgesRemoved' => $applied['edgesRemoved'],
        'restoredWithoutOccupant' => $restoredWithoutOccupant,
    ];
}
