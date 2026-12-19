<?php

declare(strict_types=1);

define('KM_ADMIN', true);
require dirname(__DIR__) . '/_inc/guard.php';
require_once dirname(__DIR__, 2) . '/lib/db.php';
require_once dirname(__DIR__, 2) . '/lib/map-edit.php';
require_once dirname(__DIR__, 2) . '/lib/map-events.php';
require_once dirname(__DIR__, 2) . '/lib/admin-log.php';
// 元に戻す / やり直す(段 44)。恒久データの 7 つの操作だけを記録する
require_once dirname(__DIR__, 2) . '/lib/map-edit-history.php';
// 2 人が同じ地点を同時に直したとき、先の人の直しを黙って消さない(段 53)
require_once dirname(__DIR__, 2) . '/lib/edit-guard.php';

/**
 * 地図編集(admin/map-editor.php)の保存先。
 *
 * 操作は action で振り分ける(admin/tables.php と同じ形)。ファイルを操作ごとに割らないのは、
 * **認可と CSRF の判定を1箇所に集約しておきたい**ため。どれか1つの経路だけガードが
 * 抜ける、という事故を作らない。
 *
 * 認可は guard.php(fail closed)がやる。ブラウザ側の window.isAdmin は表示の出し分けに
 * しか使っておらず、**サーバーはそれを一切信用しない**。
 *
 * 旧 save_graph.php は認可がセッションの真偽値だけ・CSRF なし・メソッドチェックなし・
 * 中身の検証ゼロ・失敗時も HTTP 200 だった。ここではすべて作り直している。
 */

header('Content-Type: application/json; charset=UTF-8');
header('Cache-Control: no-store');

function km_map_edit_respond(array $body, int $status = 200): never
{
    http_response_code($status);
    echo json_encode($body, JSON_UNESCAPED_UNICODE);
    exit;
}

/**
 * 地点の値を、画面が開いたときの値(base)と比べられる形にそろえる。**純粋関数**。
 * 名前は画面と同じく title が無ければ name。座標は列と同じ小数 2 桁
 */
function km_map_edit_comparable(array $node): array
{
    return [
        'title' => $node['title'] ?? $node['name'] ?? '',
        'subtitle' => $node['subtitle'] ?? '',
        'type' => $node['type'] ?? '',
        'occupantName' => $node['occupantName'] ?? '',
        'x' => is_numeric($node['x'] ?? null) ? sprintf('%.2f', (float) $node['x']) : '',
        'y' => is_numeric($node['y'] ?? null) ? sprintf('%.2f', (float) $node['y']) : '',
    ];
}

/** 見せ方の設定を比べられる形にそろえる。**純粋関数**。部屋の大きさと出入口は建物だけ・出入口は順番と uuid の書き方を見ない */
function km_map_edit_comparable_display(array $display, string $type): array
{
    $display = km_map_node_display_normalize($display);
    $entrances = [];
    if ($type === 'facility') {
        foreach ($display['entrances'] as $uuid) {
            $entrances[] = strtolower(str_replace('-', '', $uuid));
        }
        sort($entrances);
    }
    $display['drawAsRoom'] = $type === 'facility' && $display['drawAsRoom'];
    $display['entrances'] = implode(',', $entrances);

    return $display;
}

if (($_SERVER['REQUEST_METHOD'] ?? '') !== 'POST') {
    km_map_edit_respond(['error' => 'POST で送信してください。'], 405);
}

// 本文を読む前に弾く(副作用の手前で止める)
if (!km_csrf_verify()) {
    km_map_edit_respond(['error' => 'セッションの有効期限が切れています。ページを再読み込みしてください。'], 403);
}

$input = json_decode((string) file_get_contents('php://input'), true);
if (!is_array($input)) {
    km_map_edit_respond(['error' => 'リクエストの形式が不正です。'], 400);
}

$action = (string) ($input['action'] ?? '');
$str = static fn (string $key): string => (string) ($input[$key] ?? '');
// 数値以外を弾いてから変換する("abc" が 0 になるのを防ぐ)
$int = static function (string $key) use ($input): int {
    $value = $input[$key] ?? null;
    if (!is_numeric($value)) {
        km_map_edit_respond(['error' => "{$key} は数値で指定してください。"], 400);
    }
    return (int) $value;
};
/*
 * 座標は**丸めない。** 列は `decimal(10,2)`(2026-09-03 に int から変えた)。
 * Website が地図の正本になったので、丸めは往復のたびに積もる位置ずれになる。
 */
$coord = static function (string $key) use ($input): float {
    $value = $input[$key] ?? null;
    if (!is_numeric($value)) {
        km_map_edit_respond(['error' => "{$key} は数値で指定してください。"], 400);
    }
    return round((float) $value, 2);
};

try {
    $pdo = km_db();
    /*
     * 戻せる操作の応答には、ボタンの状態(history)を添える。
     * 記録は編集のあと(km_map_history_record)。前の状態は編集の前に取る
     */
    $withHistory = static fn (array $body): array => $body + ['history' => km_map_history_state($pdo)];
    $nodeLabel = static function (string $id) use ($pdo): string {
        $node = km_map_node_find($pdo, $id);
        return $node === null ? $id : (string) (($node['title'] ?? '') !== '' ? $node['title'] : $node['name']);
    };

    /*
     * 画面が開いたときの値(base)と今の値が同じときだけ保存する(段 53。lib/edit-guard.php)。違えば KmEditConflict → 409。
     * base の無い要求(配備の前から開いていた画面)は今までどおり通す
     */
    $guarded = static function (string $id, array $keys, callable $save) use ($pdo, $input): mixed {
        $base = $input['base'] ?? null;
        if (!is_array($base)) {
            return $save();
        }
        $current = static function () use ($pdo, $id): ?array {
            $node = km_map_node_find($pdo, $id);
            return $node === null ? null : km_map_edit_comparable($node);
        };

        return km_edit_save($pdo, 'node_' . $id, $current, $keys, km_edit_hash(km_map_edit_comparable($base), $keys), $save);
    };

    switch ($action) {
        case 'history.undo':
        case 'history.redo': {
            $direction = $action === 'history.undo' ? 'undo' : 'redo';
            try {
                $step = km_map_history_step($pdo, $direction);
            } catch (KmMapHistoryConflict $conflict) {
                km_admin_log_record('content', 'map.history_conflict', $direction);
                km_map_edit_respond(['error' => $conflict->getMessage(), 'history' => km_map_history_state($pdo)], 409);
            }
            km_admin_log_record('content', $direction === 'undo' ? 'map.history_undo' : 'map.history_redo', $step['action'] . ' ' . $step['subject']);
            $nodes = [];
            foreach ($step['nodeIds'] as $stepNodeId) {
                $nodes[$stepNodeId] = km_map_node_find($pdo, $stepNodeId);
            }
            km_map_edit_respond($withHistory([
                'success' => true,
                'direction' => $direction,
                'action' => $step['action'],
                'subject' => $step['subject'],
                'nodes' => $nodes,
                'edgesAdded' => $step['edgesAdded'],
                'edgesRemoved' => $step['edgesRemoved'],
                'restoredWithoutOccupant' => $step['restoredWithoutOccupant'],
            ]));
        }

        case 'history.state':
            km_map_edit_respond(['success' => true, 'history' => km_map_history_state($pdo)]);

        case 'node.create':
            $id = km_map_node_create(
                $pdo,
                $str('floor'),
                $str('title'),
                $str('subtitle'),
                $str('type'),
                $coord('x'),
                $coord('y')
            );
            km_admin_log_record('content', 'map.node_create', $str('title') . ' (' . $str('floor') . ')');
            $createSpec = km_map_history_spec([$id], [], true);
            km_map_history_record($pdo, 'node.create', $str('title'), $createSpec, km_map_history_blank($createSpec));
            km_map_edit_respond($withHistory(['success' => true, 'node' => km_map_node_find($pdo, $id)]));

            // km_map_edit_respond() は exit するので、ここから下へは落ちない
        case 'node.update':
            /*
             * **氏名は受け取らない。** ここが受け取った値をそのまま入れていたせいで、
             * 画面が読み込んだ null をそのまま送り返して氏名を空にした事故がある。
             * Website が正本へ戻った(2026-09-03)いまも、書くのは `node.occupant` だけ。
             */
            $updateSpec = km_map_history_spec([$str('id')]);
            $updateBefore = $guarded($str('id'), ['title', 'subtitle', 'type'], static function () use ($pdo, $updateSpec, $str): array {
                $before = km_map_history_capture($pdo, $updateSpec);
                km_map_node_update($pdo, $str('id'), $str('title'), $str('subtitle'), $str('type'));
                return $before;
            });
            km_admin_log_record('content', 'map.node_update', $str('title'));
            km_map_history_record($pdo, 'node.update', $str('title'), $updateSpec, $updateBefore);
            km_map_edit_respond($withHistory(['success' => true, 'node' => km_map_node_find($pdo, $str('id'))]));

        case 'node.occupant':
            /*
             * 教職員氏名。**専用の操作にしてある** ——
             * 名前や種類と一緒に送れる形にすると、うっかり空で上書きできてしまう。
             */
            $guarded(
                $str('id'),
                ['occupantName'],
                static fn () => km_map_node_set_occupant($pdo, $str('id'), $input['occupantName'] ?? null)
            );
            // **氏名そのものは記録に残さない。**誰の名前を入れたかは監査の目的ではない
            km_admin_log_record('content', 'map.node_occupant', $str('id'));
            km_map_edit_respond(['success' => true, 'node' => km_map_node_find($pdo, $str('id'))]);

        case 'node.display': {
            /*
             * 地点ごとの表示の設定(2026-11-23、段 7。lib/map-node-display.php)。名前・種類とは別の操作にする
             * (node.update と同じく「触る値だけを書く」)。鍵は uuid。出入口は id で受けて uuid に直す(在る出入口だけ)
             */
            require_once dirname(__DIR__, 2) . '/lib/map-node-display.php';
            $displayNode = km_map_node_require($pdo, $str('id'));
            $displayUuid = (string) ($displayNode['uuid'] ?? '');
            if ($displayUuid === '') {
                km_map_edit_respond(['error' => 'この地点には uuid がありません(移行前の地図)。'], 400);
            }
            $entranceUuids = [];
            // 出入口ノードが無ければ、出入口として合成する扉(段 33-7。出入口ノードをやめたあと。uuid はハイフン付き = 合成した地点と同じ)
            require_once dirname(__DIR__, 2) . '/lib/map-doors.php';
            $entranceDoorsByFloor = null;
            foreach (is_array($input['entrances'] ?? null) ? $input['entrances'] : [] as $entranceId) {
                $entrance = km_map_node_find($pdo, (string) $entranceId);
                if ($entrance !== null && (string) $entrance['type'] === 'entrance' && (string) ($entrance['uuid'] ?? '') !== '') {
                    $entranceUuids[] = (string) $entrance['uuid'];
                    continue;
                }
                $entranceDoorsByFloor ??= km_map_doors_all($pdo);
                $door = km_map_doors_find_entrance($entranceDoorsByFloor, (string) $entranceId);
                if ($door !== null) {
                    $entranceUuids[] = km_map_door_dashed_uuid($door['uuid']);
                }
            }
            $displayType = (string) $displayNode['type'];
            $displaySave = static fn (): array => km_map_node_display_save($pdo, $displayUuid, [
                'hidden' => $input['hidden'] ?? false,
                'priority' => $input['priority'] ?? KM_MAP_DISPLAY_PRIORITY_NORMAL,
                // 部屋の大きさで描くのは建物だけ
                'drawAsRoom' => $displayType === 'facility' && ($input['drawAsRoom'] ?? false),
                'skipRouteCheck' => $input['skipRouteCheck'] ?? false,
                'skipReason' => $str('skipReason'),
                'entrances' => $displayType === 'facility' ? $entranceUuids : [],
            ]);
            $displayBase = $input['base'] ?? null;
            $displayKeys = array_keys(km_map_node_display_default());
            $display = !is_array($displayBase) ? $displaySave() : km_edit_save(
                $pdo,
                'node_' . $str('id'),
                static fn (): array => km_map_edit_comparable_display(km_map_node_display_get($pdo, $displayUuid), $displayType),
                $displayKeys,
                km_edit_hash(km_map_edit_comparable_display($displayBase, $displayType), $displayKeys),
                $displaySave
            );
            km_admin_log_record('content', 'map.node_display', $str('id'));
            km_map_edit_respond(['success' => true, 'display' => $display]);
        }

        case 'node.move':
            $moveId = $str('id');
            $moveX = $coord('x');
            $moveY = $coord('y');
            $moveSpec = km_map_history_spec([$moveId]);
            $moveBefore = $guarded($moveId, ['x', 'y'], static function () use ($pdo, $moveSpec, $moveId, $moveX, $moveY): array {
                $before = km_map_history_capture($pdo, $moveSpec);
                km_map_node_move($pdo, $moveId, $moveX, $moveY);
                return $before;
            });
            km_admin_log_record('content', 'map.node_move', "{$moveId} ({$moveX}, {$moveY})");
            km_map_history_record($pdo, 'node.move', $nodeLabel($moveId), $moveSpec, $moveBefore);
            km_map_edit_respond($withHistory(['success' => true, 'node' => km_map_node_find($pdo, $moveId)]));

        case 'node.delete':
            // 地点につながる経路も一緒に持つ(取り消すと線も戻る)。教職員の氏名は持たない
            $deleteSpec = km_map_history_spec([$str('id')], [], true);
            $deleteBefore = km_map_history_capture($pdo, $deleteSpec);
            $deleteLabel = $nodeLabel($str('id'));
            $removedEdges = km_map_node_delete($pdo, $str('id'));
            // 消したあとは番号から名前を引けないので、名前で残す(段 53)
            km_admin_log_record('content', 'map.node_delete', $deleteLabel);
            km_map_history_record($pdo, 'node.delete', $deleteLabel, $deleteSpec, $deleteBefore);
            km_map_edit_respond($withHistory(['success' => true, 'removedEdges' => $removedEdges]));

        case 'edge.create':
            $edgeSpec = km_map_history_spec([], [[$str('from'), $str('to')]]);
            $edgeBefore = km_map_history_capture($pdo, $edgeSpec);
            $distance = km_map_edge_create($pdo, $str('from'), $str('to'));
            km_admin_log_record('content', 'map.edge_create', $str('from') . ' ↔ ' . $str('to'));
            km_map_history_record($pdo, 'edge.create', $nodeLabel($str('from')) . ' ↔ ' . $nodeLabel($str('to')), $edgeSpec, $edgeBefore);
            km_map_edit_respond($withHistory(['success' => true, 'distance' => $distance]));

        case 'edge.delete':
            $edgeSpec = km_map_history_spec([], [[$str('from'), $str('to')]]);
            $edgeBefore = km_map_history_capture($pdo, $edgeSpec);
            km_map_edge_delete($pdo, $str('from'), $str('to'));
            km_admin_log_record('content', 'map.edge_delete', $str('from') . ' ↔ ' . $str('to'));
            km_map_history_record($pdo, 'edge.delete', $nodeLabel($str('from')) . ' ↔ ' . $nodeLabel($str('to')), $edgeSpec, $edgeBefore);
            km_map_edit_respond($withHistory(['success' => true]));

        case 'nodes.align':
            $ids = is_array($input['ids'] ?? null) ? $input['ids'] : [];
            $axis = $str('axis');
            $alignValue = $coord('value');
            $alignSpec = km_map_history_spec($ids);
            $alignBefore = km_map_history_capture($pdo, $alignSpec);
            $count = km_map_nodes_align($pdo, $ids, $axis, $alignValue);
            km_admin_log_record('content', 'map.nodes_align', "{$axis} = {$alignValue} ({$count}件)");
            km_map_history_record($pdo, 'nodes.align', strtoupper($axis) . " = {$alignValue}・{$count}", $alignSpec, $alignBefore);
            km_map_edit_respond($withHistory(['success' => true, 'count' => $count]));

        /*
         * ---- ここからイベントモードの重ね合わせ ----
         *
         * **恒久データ(km_map_nodes / km_map_edges)には一切触れない。**
         * すべて km_map_event_* テーブルへの読み書きで、イベントを消せば元に戻る。
         *
         * どの操作も event_id を要求する。**どのイベントに対する変更なのかが
         * 曖昧なまま保存されると、あとから外せなくなる**ため。
         *
         * 管理アプリから取り込んだイベントも直せる(2026-10-23)。直した時刻を残し、取り込み直す前に知らせる(km_map_event_touch_web_edit)
         */
        case 'event.closure.toggle': {
            $eventId = $int('eventId');
            km_map_event_touch_web_edit($pdo, $eventId);
            $reason = $str('reason');
            if ($str('target') === 'node') {
                $nodeId = $str('node');
                $added = km_map_event_closure_toggle_node($pdo, $eventId, $nodeId, $reason);
                km_admin_log_record('content', 'map.event_closure', ($added ? '閉鎖 ' : '解除 ') . "地点 {$nodeId}");
                km_map_edit_respond(['success' => true, 'closed' => $added]);
            }
            $from = $str('from');
            $to = $str('to');
            $added = km_map_event_closure_toggle_edge($pdo, $eventId, $from, $to, $reason);
            km_admin_log_record('content', 'map.event_closure', ($added ? '閉鎖 ' : '解除 ') . "経路 {$from} ↔ {$to}");
            km_map_edit_respond(['success' => true, 'closed' => $added]);
        }

        case 'event.poi.create':
        case 'event.poi.update': {
            $eventId = $int('eventId');
            km_map_event_touch_web_edit($pdo, $eventId);
            $poiId = $action === 'event.poi.update' ? $int('poiId') : null;
            $saved = km_map_event_poi_save($pdo, $eventId, $poiId, [
                'floor' => $str('floor'),
                'name' => $str('name'),
                'category' => $str('category'),
                'x' => $int('x'),
                'y' => $int('y'),
                'anchorNodeId' => $str('anchorNodeId'),
                'note' => $str('note'),
            ]);
            km_admin_log_record('content', 'map.event_poi', ($poiId === null ? '追加 ' : '更新 ') . $str('name'));
            km_map_edit_respond(['success' => true, 'id' => $saved]);
        }

        case 'event.poi.delete': {
            $eventId = $int('eventId');
            km_map_event_touch_web_edit($pdo, $eventId);
            $poiId = $int('poiId');
            km_map_event_poi_delete($pdo, $eventId, $poiId);
            km_admin_log_record('content', 'map.event_poi', "削除 #{$poiId}");
            km_map_edit_respond(['success' => true]);
        }

        case 'event.alias.set': {
            $eventId = $int('eventId');
            km_map_event_touch_web_edit($pdo, $eventId);
            $nodeId = $str('node');
            $alias = $str('alias');
            km_map_event_alias_set($pdo, $eventId, $nodeId, $alias);
            km_admin_log_record(
                'content',
                'map.event_alias',
                $alias === '' ? "解除 {$nodeId}" : "{$nodeId} → {$alias}"
            );
            km_map_edit_respond(['success' => true, 'alias' => $alias]);
        }

        /*
         * イベント中に出さない地点(2026-10-23、利用者の指示。今まではアプリでだけ付けられた)。
         * 出さないだけで経路は通れる(通さないのは通行止め)
         */
        case 'event.hidden.toggle': {
            $eventId = $int('eventId');
            km_map_event_touch_web_edit($pdo, $eventId);
            $nodeId = $str('node');
            $hidden = km_map_event_hidden_toggle($pdo, $eventId, $nodeId);
            km_admin_log_record('content', 'map.event_hidden', ($hidden ? '出さない ' : '出す ') . $nodeId);
            km_map_edit_respond(['success' => true, 'hidden' => $hidden]);
        }

        default:
            km_map_edit_respond(['error' => '操作の指定が不正です。'], 400);
    }
} catch (KmEditConflict $conflict) {
    /*
     * 開いたあとに、ほかの人(か別のタブ)が同じ地点を直していた(段 53)。**何も書いていない。**
     * 今の中身を返し、画面はそれを見せたうえで、もう一度保存するかを人に決めさせる
     */
    km_admin_log_record('content', 'map.edit_conflict', $nodeLabel($str('id')));
    $conflictNode = $conflict->current === null ? null : km_map_node_find($pdo, $str('id'));
    km_map_edit_respond([
        'error' => $conflictNode === null
            ? '開いたあとに、ほかの人がこの地点を消していました。ページを再読み込みしてください。'
            : '開いたあとに、ほかの人がこの地点を直していました。まだ保存していません。',
        'conflict' => true,
        'node' => $conflictNode,
        'display' => $conflictNode !== null && $action === 'node.display'
            ? km_map_node_display_get($pdo, (string) ($conflictNode['uuid'] ?? ''))
            : null,
    ], 409);
} catch (InvalidArgumentException $exception) {
    // 入力が悪いだけ。利用者に見せてよい内容なのでそのまま返す
    km_map_edit_respond(['error' => $exception->getMessage()], 400);
} catch (Throwable $exception) {
    error_log('map-edit.php ' . $action . ' failed: ' . $exception::class . ': ' . $exception->getMessage());
    km_map_edit_respond(['error' => '保存に失敗しました。'], 503);
}
