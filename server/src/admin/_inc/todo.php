<?php
declare(strict_types=1);

if (!defined('KM_ADMIN')) {
    http_response_code(404);
    exit;
}

/**
 * ダッシュボードの「今やること」(2026-12-11、段 37-5 の A1。受け取った UI 改善案の「管理 A1」)。
 *
 * ダッシュボードを開いたら、**手を動かす用事だけ**を一番上に並べる。数字の箱(利用者数・24 時間の操作など)は
 * 見るだけの数なので下に残す。決まり:
 *   - **0 件のものは出さない**(並ぶのは本当に用事があるときだけ。何も無ければ「いま急ぎの用はありません」)
 *   - **書き込みの権限($KM_ADMIN_CAN_WRITE)がある人にだけ出す**。管理画面はどのページも管理の scope で開けるが、
 *     承認・公開・配信は書き込みの scope が要る(guard.php)。押せない人に「やること」を並べても片付けられない
 *   - 数え方は**各画面と同じ関数**を使う(ここで新しく数えない。ずれると「ダッシュボードでは 3 件・画面では 0 件」になる)
 *   - 1 つ読めなくても、ほかは出す(DB と配信の設定は別々に try する)
 *
 * 純粋関数(km_admin_todo_items・km_admin_todo_pick_event)は scripts/check.php が見本の事実で試す。
 */

/**
 * 「配信のあとに地図を変えた」と数える監査ログの操作(lib/admin-log.php の action)。
 *
 * 配る地図の中身(lib/app-map-convert.php の km_app_map_from_web と lib/app-map-publish.php の km_app_map_build_release)
 * に入るものを変える操作だけ。地点・線・扉・表示の設定・読み・別名・取り込み・控えからの戻し・イベント。
 * 色分けの塗り・通路の網・平面図の画像はアプリが別の口から取るので入れない。配信・コード・控えのダウンロードなど
 * 中身を変えない操作も入れない。**目安**(アプリの API からの変更などは数えない)なので、画面の文も「配り直すと入ります」に留める。
 */
const KM_ADMIN_TODO_MAP_ACTIONS = [
    'map.node_create', 'map.node_update', 'map.node_occupant', 'map.node_display', 'map.node_display_import',
    'map.node_move', 'map.node_delete', 'map.node_link', 'map.edge_create', 'map.edge_delete', 'map.nodes_align',
    'map.doors_edit', 'map.outdoor_rooms', 'map.sync', 'map.backup_restore',
    'map.event_closure', 'map.event_poi', 'map.event_hidden', 'map.event_create', 'map.event_update',
    'map.event_toggle', 'map.event_delete', 'map.event_import', 'map.event_cleanup_auto',
];

/**
 * 「今やること」に出すイベント。いま開催中のもの → まだ終わっていないもののうち始まりが早いもの。
 * 終わったイベントは出さない(セットアップの ! が残っていても、もう片付ける用事ではない)。
 *
 * @param list<array<string, mixed>> $events km_map_events_all の行
 * @param string $now DB の時刻(Y-m-d H:i:s)
 * @return array<string, mixed>|null
 */
function km_admin_todo_pick_event(array $events, string $now): ?array
{
    $open = array_values(array_filter($events, static function (array $e) use ($now): bool {
        $ends = $e['endsAt'] ?? null;
        return !empty($e['isActive']) || $ends === null || (string) $ends > $now;
    }));
    if ($open === []) {
        return null;
    }
    // 開催中が先。次は始まりの早い順(始まりの無い下書きは後ろ)
    usort($open, static function (array $a, array $b): int {
        $key = static fn (array $e): array => [
            !empty($e['isActive']) ? 0 : 1,
            ($e['startsAt'] ?? null) === null ? 1 : 0,
            (string) ($e['startsAt'] ?? ''),
            (int) ($e['id'] ?? 0),
        ];
        return $key($a) <=> $key($b);
    });

    return $open[0];
}

/**
 * 並べる用事。**純粋関数**。値が null(読めなかった)か 0 のものは出さない。
 *
 * @param array{
 *   staffWaiting?: ?int,
 *   apkWaiting?: ?int,
 *   routeOpen?: ?int,
 *   staffNodeEdits?: ?int,
 *   mapCheck?: ?array{count:int, atText:string, changedSince:?int},
 *   event?: ?array{id:int, name:string, warnSteps:list<int>},
 *   mainRelease?: ?array{paused:bool, expired:bool, unknown:bool, warn:bool, daysLeft:?int, changesSince:?int}
 * } $f
 * @return list<array{key:string, icon:string, tone:string, labelKey:string, label:string, count:?int, detail:string, steps:list<int>, daysLeft:?int, href:string}>
 */
function km_admin_todo_items(array $f): array
{
    $items = [];
    $add = static function (string $key, string $icon, string $tone, string $label, ?int $count, string $href, string $detail = '', array $steps = [], ?int $daysLeft = null) use (&$items): void {
        $items[] = [
            'key' => $key,
            'icon' => $icon,
            'tone' => $tone,
            'labelKey' => 'page.index.todo' . ucfirst($key),
            'label' => $label,
            'count' => $count,
            'detail' => $detail,
            'steps' => $steps,
            'daysLeft' => $daysLeft,
            'href' => $href,
        ];
    };

    $staff = (int) ($f['staffWaiting'] ?? 0);
    if ($staff > 0) {
        $add('staff', 'bi-person-badge', 'warning', '教職員の申請を承認する', $staff, './staff-requests.php');
    }
    $apk = (int) ($f['apkWaiting'] ?? 0);
    if ($apk > 0) {
        $add('apk', 'bi-inbox', 'warning', '受け箱のアプリを公開する', $apk, './apk-inbox.php');
    }
    // 教職員が直した地点の確認待ち(2026-12-12、段 38-1。利用者の文書 K-2。lib/staff-nodes.php と同じ数え方)
    $staffNodes = (int) ($f['staffNodeEdits'] ?? 0);
    if ($staffNodes > 0) {
        $add('staffNodes', 'bi-geo-alt', 'warning', '教職員の地点の変更を確かめる', $staffNodes, './staff-nodes.php');
    }
    $routes = (int) ($f['routeOpen'] ?? 0);
    if ($routes > 0) {
        $add('routes', 'bi-sign-turn-right', 'info', '経路の報告を見る(未処理)', $routes, './route-reports.php');
    }

    /*
     * 地図の点検(段 38-1)。点検は網と全地点で届くかを計算して重いので、**点検の画面を開いたときの件数**を出す
     * (map-check.php が km_settings に残す。KM_MAP_CHECK_LAST_SETTING)。そのあと地図を変えていれば、そう添える
     */
    $check = $f['mapCheck'] ?? null;
    if (is_array($check) && (int) ($check['count'] ?? 0) > 0) {
        $detail = (string) ($check['atText'] ?? '') . ' に点検' . ((int) ($check['changedSince'] ?? 0) > 0 ? '(そのあと地図を変えました。開くと数え直します)' : '');
        $add('mapCheck', 'bi-clipboard-check', 'info', '地図の点検で見つかったものを直す', (int) $check['count'], './map-check.php', $detail);
    }

    $event = $f['event'] ?? null;
    if (is_array($event) && ($event['warnSteps'] ?? []) !== []) {
        $steps = array_values(array_map('intval', $event['warnSteps']));
        $add('event', 'bi-list-check', 'warning', 'イベントのセットアップの ! を片付ける', count($steps),
            './event-setup.php?' . http_build_query(['event' => (int) $event['id']]), (string) ($event['name'] ?? ''), $steps);
    }

    // Website の正本の配信(kosen-main)。止めているなら、わざと止めているので用事にしない
    $main = $f['mainRelease'] ?? null;
    if (is_array($main) && empty($main['paused'])) {
        if (!empty($main['expired']) || !empty($main['unknown'])) {
            $add('mapExpired', 'bi-broadcast', 'danger', 'アプリへの地図の配信の期限が切れています', null, './map-publish.php');
        } elseif (!empty($main['warn'])) {
            $add('mapSoon', 'bi-broadcast', 'warning', 'アプリへの地図の配信の期限が近づいています', null, './map-publish.php', '', [], isset($main['daysLeft']) ? (int) $main['daysLeft'] : null);
        }
        $changes = (int) ($main['changesSince'] ?? 0);
        if ($changes > 0 && empty($main['expired']) && empty($main['unknown'])) {
            $add('mapChanged', 'bi-arrow-repeat', 'info', '配信のあとに地図を変えました(配り直すとアプリに入ります)', $changes, './map-publish.php');
        }
    }

    return $items;
}

/**
 * 事実を集める(DB と配信の設定)。**読めなかったものは null**(km_admin_todo_items が出さない)。
 * 失敗の数を `errors` に入れる(画面に「一部の数を読めませんでした」と出す)。
 *
 * @param array<string, mixed>|null $mapConfig km_app_map_config()。読めなかったら null
 * @return array<string, mixed>
 */
function km_admin_todo_collect(?PDO $pdo, ?array $mapConfig): array
{
    $lib = dirname(__DIR__, 2) . '/lib';
    $f = ['staffWaiting' => null, 'apkWaiting' => null, 'routeOpen' => null, 'staffNodeEdits' => null, 'mapCheck' => null, 'event' => null, 'mainRelease' => null, 'errors' => 0];
    $try = static function (string $what, callable $fn) use (&$f): void {
        try {
            $fn();
        } catch (Throwable $exception) {
            $f['errors']++;
            error_log('admin todo (' . $what . ') failed: ' . $exception->getMessage());
        }
    };

    if ($pdo !== null) {
        $try('staff', static function () use ($pdo, $lib, &$f): void {
            require_once $lib . '/staff-org.php';
            $f['staffWaiting'] = km_staff_requests_pending_count($pdo);
        });
        $try('apk', static function () use ($pdo, $lib, &$f): void {
            require_once $lib . '/apk-inbox.php';
            $f['apkWaiting'] = km_apk_inbox_waiting_count($pdo);
        });
        $try('routes', static function () use ($pdo, $lib, &$f): void {
            require_once $lib . '/route-reports.php';
            $f['routeOpen'] = km_route_reports_counts($pdo)['open'];
        });
        $try('staffNodes', static function () use ($pdo, $lib, &$f): void {
            require_once $lib . '/staff-nodes.php';
            $f['staffNodeEdits'] = km_staff_node_edits_pending_count($pdo);
        });
        $try('mapCheck', static function () use ($pdo, $lib, &$f): void {
            require_once $lib . '/map-check.php';
            $last = km_map_check_last_read($pdo);
            if ($last !== null) {
                $f['mapCheck'] = [
                    'count' => $last['count'],
                    'atText' => date('m-d H:i', $last['at']),
                    'changedSince' => km_admin_todo_map_changes_since($pdo, $last['at']),
                ];
            }
        });
        $try('event', static function () use ($pdo, $lib, &$f): void {
            require_once $lib . '/map-events.php';
            require_once __DIR__ . '/event-setup-status.php';
            km_map_events_ensure_tables($pdo);
            $now = (string) $pdo->query('SELECT NOW()')->fetchColumn();
            $event = km_admin_todo_pick_event(km_map_events_all($pdo), $now);
            if ($event !== null) {
                $steps = km_event_setup_collect($pdo, $event, $now)['steps'];
                $f['event'] = ['id' => (int) $event['id'], 'name' => (string) $event['name'], 'warnSteps' => km_event_setup_warn_steps($steps)];
            }
        });
    } else {
        $f['errors']++;
    }

    if ($mapConfig !== null && isset($mapConfig['maps']['kosen-main']) && is_array($mapConfig['maps']['kosen-main'])) {
        $try('release', static function () use ($pdo, $mapConfig, $lib, &$f): void {
            require_once $lib . '/app-map.php';
            $status = null;
            foreach (km_app_map_release_status($mapConfig) as $row) {
                if ($row['slug'] === 'kosen-main') {
                    $status = $row;
                }
            }
            if ($status === null) {
                return;
            }
            $map = $mapConfig['maps']['kosen-main'];
            // 配った時刻 = 配信ファイルを書いた時刻(km_app_map_publish はファイルを書いてから版を進める)
            $file = km_app_map_release_file_info($mapConfig, $map);
            $publishedAt = $file['modifiedAt'] === null ? false : strtotime($file['modifiedAt']);
            $changes = null;
            if ($pdo !== null && $publishedAt !== false) {
                $changes = km_admin_todo_map_changes_since($pdo, $publishedAt);
            }
            $f['mainRelease'] = [
                'paused' => km_app_map_is_paused($map),
                'expired' => $status['expired'],
                'unknown' => $status['unknown'],
                'warn' => $status['warn'],
                'daysLeft' => $status['daysLeft'],
                'changesSince' => $changes,
            ];
        });
    }

    return $f;
}

/**
 * 配った時刻より後に、配る地図の中身を変えた操作の数(KM_ADMIN_TODO_MAP_ACTIONS)。
 * 時刻は DB の中で比べる(FROM_UNIXTIME も created_at も DB のタイムゾーン。PHP の時刻と混ぜない)。
 */
function km_admin_todo_map_changes_since(PDO $pdo, int $publishedEpoch): int
{
    require_once dirname(__DIR__, 2) . '/lib/admin-log.php';
    km_admin_log_ensure_table($pdo);
    $marks = implode(',', array_fill(0, count(KM_ADMIN_TODO_MAP_ACTIONS), '?'));
    $stmt = $pdo->prepare("SELECT COUNT(*) FROM km_admin_log WHERE action IN ({$marks}) AND created_at > FROM_UNIXTIME(?)");
    $stmt->execute([...KM_ADMIN_TODO_MAP_ACTIONS, $publishedEpoch]);

    return (int) $stmt->fetchColumn();
}
