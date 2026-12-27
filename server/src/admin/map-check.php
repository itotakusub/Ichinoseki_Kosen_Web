<?php

declare(strict_types=1);

define('KM_ADMIN', true);
require __DIR__ . '/_inc/guard.php';
require_once dirname(__DIR__) . '/lib/db.php';
require_once dirname(__DIR__) . '/lib/english-names.php';
require_once dirname(__DIR__) . '/lib/map-check.php';
require_once dirname(__DIR__) . '/lib/map-node-display.php';
require_once dirname(__DIR__) . '/lib/map-data.php';   // km_map_floor_image_endpoint(網の床の画像を見比べる)
require_once dirname(__DIR__) . '/lib/auto-paths.php';

/**
 * 地図データの点検(2026-11-23、地図の検証 52 件の直し・段 6。中身は lib/map-check.php)。
 *
 * 点検は**読むだけ**。直すのは地図エディタ(各行の「地図で開く」= map-editor.php?node=)と、
 * 英語の名前は「地点の読み・別名・URL」の CSV。直したら配信(アプリへ)も忘れずに。
 * 例外は「地図での見せ方の CSV を取り込む」(段 7-6)と「外の建物で中の階が無いものを部屋にする」(段 33-8。km_map_nodes の種類)だけで、
 * どちらも CSRF と操作の記録を通して書く。
 */

$KM_PAGE = [
    'nav' => 'mapCheck',
    'titleKey' => 'page.mapCheck.title',
    'title' => '地図データの点検 | KosenMap 管理',
    'h1Key' => 'page.mapCheck.h1',
    'h1' => '地図データの点検',
    'crumbs' => [
        ['key' => 'side.groupMap', 'text' => '地図'],
        ['key' => 'page.mapCheck.h1', 'text' => '地図データの点検'],
    ],
];

$dbError = null;
$nodes = [];
$floorLabels = [];
$english = [];
$sections = [];
$displayByUuid = [];
$uuidToId = [];
$autoPaths = [];
$floorImages = [];
try {
    $pdo = km_db();
    foreach ($pdo->query('SELECT id, label, svg_path FROM km_map_floors ORDER BY sort_order, id')->fetchAll() as $row) {
        $floorLabels[(string) $row['id']] = (string) $row['label'];
        $floorImages[(string) $row['id']] = km_map_floor_image_endpoint((string) $row['id'], (string) $row['svg_path']);
    }
    // 置いた通路の網(段 30-1。道ノードは非推奨)。今の床の画像で作った階だけ。表が無ければ空
    $autoPaths = km_map_check_auto_paths($floorImages, km_auto_paths_records($pdo));
    // 表示の設定(段 7。lib/map-node-display.php)を uuid で引く。表が無ければ空
    $displayByUuid = km_map_node_display_all($pdo);
    $uuidToId = [];
    foreach ($pdo->query('SELECT id, uuid, floor_id, type, name, title, subtitle, type2, transfer_group_id, x, y FROM km_map_nodes')->fetchAll() as $row) {
        $nodes[(string) $row['id']] = [
            'floor' => (string) $row['floor_id'], 'type' => (string) $row['type'], 'name' => (string) $row['name'],
            'title' => (string) ($row['title'] ?? ''), 'subtitle' => (string) ($row['subtitle'] ?? ''),
            'type2' => (string) $row['type2'], 'transfer' => (string) ($row['transfer_group_id'] ?? ''),
            'x' => (float) $row['x'], 'y' => (float) $row['y'], 'uuid' => (string) ($row['uuid'] ?? ''),
        ];
        $uuidToId[strtolower((string) ($row['uuid'] ?? ''))] = (string) $row['id'];
    }
    /*
     * 段 33-7: 出入口として合成する扉(外へ出る扉と名前のある扉)も出入口の地点として数える。出入口ノードをやめたあとも、
     * 階のつながりと建物の出入口(表示の設定の entrances。扉はハイフン付きの uuid)を点検できるように。表が無ければ何もしない
     */
    require_once dirname(__DIR__) . '/lib/map-doors.php';
    $nodes = km_map_check_merge_doors($nodes, km_map_doors_all($pdo));
    foreach ($nodes as $nid => $checkNode) {
        if (!empty($checkNode['door'])) {
            $uuidToId[strtolower((string) $checkNode['uuid'])] = (string) $nid;
            $uuidToId[strtolower(km_map_door_dashed_uuid((string) $nid))] = (string) $nid;
        }
    }
    foreach ($nodes as $nid => &$checkNode) {
        $d = $displayByUuid[$checkNode['uuid']] ?? null;
        if ($d === null) {
            continue;
        }
        $checkNode['displayHidden'] = $d['hidden'];
        $checkNode['skipRouteCheck'] = $d['skipRouteCheck'];
        $checkNode['skipReason'] = $d['skipReason'];
        $checkNode['entrances'] = array_values(array_filter(array_map(static fn (string $u): ?string => $uuidToId[strtolower($u)] ?? null, $d['entrances'])));
    }
    unset($checkNode);
    $edges = array_map(
        static fn (array $row): array => [(string) $row['f'], (string) $row['t']],
        $pdo->query('SELECT from_node_id AS f, to_node_id AS t FROM km_map_edges')->fetchAll()
    );
    $english = km_english_names_all($pdo)['node'];
} catch (Throwable $exception) {
    error_log('admin/map-check.php: ' . $exception->getMessage());
    $dbError = km_admin_error_message($exception, '詳しくはサーバーのログを照合してください。');
    $edges = [];
}

/*
 * 設定の CSV の取り込み(2026-11-23、段 7-6。利用者「CSV の取り込みを作る」)。この画面で**書くのはここだけ**(CSRF・操作の記録つき)。
 * 上げる → 下見(何がどう変わるか) → 適用。適用では上げた CSV を読み直し、**下見と同じ中身のときだけ**書く(間に誰かが設定を変えたら止める)。
 * 中身の決まりは lib/map-node-display.php の km_map_node_display_csv_plan(空の欄は今のまま)
 */
$displayPlan = null;
$displayCsvB64 = '';
$displayErrors = [];
$displayApplied = isset($_GET['display_applied']) ? max(0, (int) $_GET['display_applied']) : null;
/*
 * 外の図の建物で中の階が無いものを部屋にする(2026-12-07、段 33-8。利用者「外で階(内部)がないものは自動的に Room にしてください」→
 * 答え「地点の表ごと書き換える」)。候補は lib/map-check.php の km_map_check_outdoor_rooms。押すと km_map_nodes の種類を書く(CSRF・操作の記録つき)。
 * 下見のときの候補の印と同じときだけ書く(間に地図が変わったら止める)
 */
require_once dirname(__DIR__) . '/lib/building-floors.php';
$outdoorRoomsPlan = km_map_check_outdoor_rooms(
    $nodes, $autoPaths,
    array_values(array_filter(KM_BUILDING_FLOORS, static fn (array $b): bool => isset($floorImages[$b['id']]))),
    array_map(static fn (array $b): string => $b['id'], KM_BUILDING_FLOORS)
);
$outdoorRoomsErrors = [];
$outdoorRoomsApplied = isset($_GET['outdoor_rooms_applied']) ? max(0, (int) $_GET['outdoor_rooms_applied']) : null;
if (($_SERVER['REQUEST_METHOD'] ?? '') === 'POST') {
    $formAction = (string) ($_POST['form_action'] ?? '');
    $planNodes = array_map(static fn (array $n): array => ['uuid' => $n['uuid'], 'type' => $n['type'], 'floor' => $n['floor'], 'name' => $n['name']], $nodes);
    // 外の建物を部屋にする(段 33-8)の失敗はその欄に出す
    $isOutdoorRooms = $formAction === 'outdoor_rooms_apply';
    if (!km_csrf_verify()) {
        $message = 'セッションの有効期限が切れています。ページを再読み込みしてからやり直してください。';
        if ($isOutdoorRooms) { $outdoorRoomsErrors[] = $message; } else { $displayErrors[] = $message; }
    } elseif ($dbError !== null || !isset($pdo)) {
        $message = 'データベースに接続できないため書けません。';
        if ($isOutdoorRooms) { $outdoorRoomsErrors[] = $message; } else { $displayErrors[] = $message; }
    } elseif ($isOutdoorRooms) {
        if ($outdoorRoomsPlan['targets'] === [] || !hash_equals(km_map_check_outdoor_rooms_digest($outdoorRoomsPlan), (string) ($_POST['outdoor_rooms_digest'] ?? ''))) {
            $outdoorRoomsErrors[] = 'ページを開いたあとに地図が変わったため、書きませんでした。下の一覧を見直してからもう一度押してください。';
        } else {
            try {
                require_once dirname(__DIR__) . '/lib/map-edit.php';
                $written = km_map_nodes_outdoor_to_room($pdo, array_map(static fn (array $t): string => $t['id'], $outdoorRoomsPlan['targets']));
                km_admin_log_record('content', 'map.outdoor_rooms', $written . ' 地点');
                header('Location: ./map-check.php?outdoor_rooms_applied=' . $written . '#km-outdoor-rooms', true, 303);
                exit;
            } catch (Throwable $exception) {
                error_log('admin/map-check.php outdoor rooms: ' . $exception->getMessage());
                $outdoorRoomsErrors[] = km_admin_error_message($exception, '書き込めませんでした(全部戻しました)。詳しくはサーバーのログを照合してください。');
            }
        }
    } elseif ($formAction === 'display_preview') {
        $file = $_FILES['display_csv'] ?? null;
        if (!is_array($file) || (int) ($file['error'] ?? UPLOAD_ERR_NO_FILE) !== UPLOAD_ERR_OK || !is_uploaded_file((string) $file['tmp_name'])) {
            $displayErrors[] = 'ファイルを受け取れませんでした。';
        } elseif ((int) ($file['size'] ?? 0) > KM_MAP_DISPLAY_CSV_MAX_BYTES) {
            $displayErrors[] = 'ファイルが大きすぎます(' . (KM_MAP_DISPLAY_CSV_MAX_BYTES / 1024 / 1024) . 'MB まで)。';
        } else {
            $csv = (string) file_get_contents((string) $file['tmp_name']);
            $displayPlan = km_map_node_display_csv_plan($csv, $planNodes, $displayByUuid);
            $displayCsvB64 = base64_encode($csv);
        }
    } elseif ($formAction === 'display_apply') {
        $csv = base64_decode((string) ($_POST['display_csv_b64'] ?? ''), true);
        $plan = is_string($csv) ? km_map_node_display_csv_plan($csv, $planNodes, $displayByUuid) : null;
        if ($plan === null || !hash_equals(km_map_node_display_plan_digest($plan), (string) ($_POST['display_digest'] ?? ''))) {
            $displayErrors[] = '下見のあとに地図か設定が変わったため、適用しませんでした。もう一度ファイルを上げて下見してください。';
            if ($plan !== null) {
                $displayPlan = $plan;
                $displayCsvB64 = base64_encode((string) $csv);
            }
        } else {
            try {
                $written = km_map_node_display_apply_plan($pdo, $plan);
                km_admin_log_record('content', 'map.node_display_import', $written . ' 地点');
                header('Location: ./map-check.php?display_applied=' . $written, true, 303);
                exit;
            } catch (Throwable $exception) {
                error_log('admin/map-check.php display import: ' . $exception->getMessage());
                $displayErrors[] = km_admin_error_message($exception, '書き込めませんでした(全部戻しました)。詳しくはサーバーのログを照合してください。');
            }
        }
    }
}
/** 設定の値を画面の文字に */
$displayValueText = static function (string $key, mixed $value) use ($nodes, $uuidToId): string {
    return match ($key) {
        'hidden', 'drawAsRoom', 'skipRouteCheck' => $value ? 'はい' : 'いいえ',
        'priority' => [1 => '高', 2 => '中', 3 => '低'][(int) $value] ?? '中',
        'skipReason' => $value === '' ? '(なし)' : (string) $value,
        'entrances' => $value === [] ? '(なし)' : implode('・', array_map(static function (string $uuid) use ($nodes, $uuidToId): string {
            $node = $nodes[$uuidToId[strtolower($uuid)] ?? ''] ?? null;
            return $node === null ? $uuid : ($node['transfer'] !== '' ? $node['transfer'] : $node['name']);
        }, (array) $value)),
        default => (string) json_encode($value, JSON_UNESCAPED_UNICODE),
    };
};

$typeLabels = ['room' => '部屋', 'facility' => '建物', 'entrance' => '出入口', 'stairs' => '階段'];
// 届かない地点は、点検を外す設定・地図に出さない・出入口から案内できる建物を別に分ける(段 7)
// 段 30-1: 網を置いた階は網でも届くかを数える(道ノードは非推奨)
$reach = km_map_check_route_split($nodes, $edges, $autoPaths);
$englishCheck = km_map_check_english($nodes, $english);
$toiletForms = km_map_check_toilet_forms($nodes);
$buildingVariants = km_map_check_building_variants($nodes);
$sortByFloorName = static function (array $ids) use ($nodes, $floorLabels): array {
    $order = array_flip(array_keys($floorLabels));
    usort($ids, static fn (string $a, string $b): int => [($order[$nodes[$a]['floor']] ?? 999), $nodes[$a]['name']] <=> [($order[$nodes[$b]['floor']] ?? 999), $nodes[$b]['name']]);
    return $ids;
};
$sections = [
    ['届かない地点', 'どこからも経路が出ない行き先です。'
        . ($autoPaths !== []
            ? '通路の網を置いた階(' . implode('・', array_map(static fn (string $f): string => $floorLabels[$f] ?? $f, array_keys($autoPaths))) . ')は網で数えます。網につながらない地点は「通路の網」で作り直すか、色分けの画像の入口の印・区画の色を見直してください。網の無い階は通路の線で数えます。'
            : '通路の網を置いていないので、通路の線で数えます(道ノードは非推奨です。「通路の網」で網を作って置くと網で数えます)。')
        . '階段・出入口の接続 ID のずれでも出ます。屋外の建物は、近くの出入口を選ぶと行き先にできます', $sortByFloorName($reach['unreachable'])],
    ['名前に改行が入っている', '札・検索・CSV で崩れます。1 行にしてください', $sortByFloorName(km_map_check_newline_names($nodes))],
    ['名前に階が入っている', '階は地点の階で分かるので、名前からは外してください', $sortByFloorName(km_map_check_floor_in_name($nodes))],
    ['建物名の無い階段', '同じ階に同じ名前の階段がほかにもあり、「A階段」だけだとどれか分かりません(同じ階に 1 つだけなら階で見分けられるので出しません)。名前に建物名を入れてください(接続 ID は変えると階どうしがつながらなくなるので、同じ階段の全部の階で同じにする)', $sortByFloorName(km_map_check_stairs_without_building($nodes))],
    ['英語の名前が小文字で始まる', '地図の英語の表示に出ます。「地点の読み・別名・URL」で直してください', $sortByFloorName($englishCheck['lowercase'])],
    ['英語の名前に階が入っている', '階は地点の階で分かるので、英語の名前からも外してください(例「Men\'s Restroom, Bldg. 4 1F」)。「地点の読み・別名・URL」で直してください', $sortByFloorName($englishCheck['floorInName'])],
    ['同じ階で英語の名前が同じ', '日本語では別の名前なのに、英語では同じ名前で、英語の一覧で 1 行にまとまります(例「女WC1」「女WC2 第二体育館」)。英語の名前に 1・2 などを足してください', $sortByFloorName(array_merge([], ...$englishCheck['duplicates']))],
];
$duplicates = km_map_check_duplicates($nodes);
// ダッシュボードの「今やること」に出す件数を残す(段 38-1。lib/map-check.php の KM_MAP_CHECK_LAST_SETTING)。開いて見たときだけ
if ($dbError === null && isset($pdo) && ($_SERVER['REQUEST_METHOD'] ?? 'GET') === 'GET') {
    try {
        km_map_check_last_write($pdo, km_map_check_issue_total($sections, $duplicates), time());
    } catch (Throwable $exception) {
        error_log('admin/map-check.php last count: ' . $exception->getMessage());
    }
}
$editorLink = static fn (string $id): string => './map-editor.php?' . http_build_query(['node' => $id]);
// 直す所へのリンク。扉(出入口として合成したもの)は地図編集に無いので、「通路の網と色分け」の扉の一覧へ(段 77-2)
$fixLink = static fn (string $id): string => empty($nodes[$id]['door']) ? $editorLink($id) : './map-auto-paths.php#km-auto-paths-door-card';

/*
 * 届かない地点を見取り図の上に出す(2026-12-27、段 77-2)。名前だけでは「どの廊下が切れているか」が分からないため。
 * 多い階から 3 つまで。図が作れなくても、下の表は今までどおり出る
 */
$unreachablePlans = [];
if ($dbError === null && isset($pdo) && $reach['unreachable'] !== []) {
    try {
        require_once __DIR__ . '/_inc/floor-plan.php';
        $unreachableByFloor = [];
        foreach ($sections[0][2] as $id) {
            $unreachableByFloor[$nodes[$id]['floor']][] = $id;
        }
        uasort($unreachableByFloor, static fn (array $a, array $b): int => count($b) <=> count($a));
        foreach ($unreachableByFloor as $floor => $ids) {
            // 図の作れない階(消えた階の地点など)は数えずに、作れた図が 3 つになるまで
            if (count($unreachablePlans) >= 3) {
                break;
            }
            $plan = km_admin_floor_plan($pdo, (string) $floor);
            if ($plan === null || $plan['width'] <= 0 || $plan['height'] <= 0) {
                continue;
            }
            $unreachablePlans[] = $plan + ['count' => count($ids), 'auto' => isset($autoPaths[$floor]), 'svg' => km_admin_floor_plan_svg(
                $plan['width'], $plan['height'],
                km_map_check_plan_segments($nodes, $edges, $autoPaths, (string) $floor),
                array_map(static fn (string $id): array => ['x' => $nodes[$id]['x'], 'y' => $nodes[$id]['y'], 'title' => $nodes[$id]['name'], 'href' => $fixLink($id)], $ids),
                $plan['label'] . ' の見取り図。届かない地点 ' . count($ids) . ' 件'
            )];
        }
    } catch (Throwable $exception) {
        error_log('admin/map-check.php floor plan: ' . $exception->getMessage());
        $unreachablePlans = [];
    }
}

require __DIR__ . '/_inc/partials/head.php';
require __DIR__ . '/_inc/partials/header.php';
require __DIR__ . '/_inc/partials/sidebar.php';
require __DIR__ . '/_inc/partials/page-header.php';
?>
        <!--begin::App Content-->
        <div class="app-content">
          <div class="container-fluid">
            <?php if ($dbError !== null): ?>
              <div class="alert alert-warning" role="alert">データベースに接続できません。<?= km_e($dbError) ?></div>
            <?php endif; ?>
            <div class="alert alert-info d-flex align-items-start" role="alert">
              <i class="bi bi-clipboard-check me-2 mt-1" aria-hidden="true"></i>
              <div>
                地図データ(地点 <?= count($nodes) ?>・線 <?= count($edges) ?>)を点検します。<strong>点検は読むだけ</strong>で、書き換えるのは下の「外の建物で中の階が無いものを部屋にする」と「地図での見せ方の CSV を取り込む」だけです。
                直すのは各行の「地図で開く」(地図エディタ)と、英語の名前は「地点の読み・別名・URL」の CSV です。直したら「アプリへの配信」も忘れずに。
                つながりの見方は公開の地図の経路と同じです(通路の線 + 階段は接続 ID か名前・出入口は接続 ID で階どうしを結ぶ)。
              </div>
            </div>

            <?php // 外の図の建物で中の階が無いものを部屋にする(段 33-8) ?>
            <?php /* 書き換えの道具 2 つは畳んでおく(段 77-2。点検の結果が下に埋もれていた)。書いた後・断ったとき・下見のときは開いて見せる */ ?>
            <details class="card mb-3 km-fold" id="km-outdoor-rooms"<?= $outdoorRoomsApplied !== null || $outdoorRoomsErrors !== [] ? ' open' : '' ?>>
              <summary class="card-header"><h3 class="card-title mb-0">外の建物で中の階が無いものを部屋にする</h3> <span class="badge text-bg-secondary"><?= count($outdoorRoomsPlan['targets']) ?></span></summary>
              <div class="card-body">
                <?php if ($outdoorRoomsApplied !== null): ?>
                  <div class="alert alert-success" role="status"><?= (int) $outdoorRoomsApplied ?> 地点を部屋にしました。「通路の網」で外を作り直して置き、「地図の色分け」で外を塗り直してください。アプリへは、管理アプリへ取り込み直して配信し直します。</div>
                <?php endif; ?>
                <?php foreach ($outdoorRoomsErrors as $message): ?>
                  <div class="alert alert-danger" role="alert"><?= km_e($message) ?></div>
                <?php endforeach; ?>
                <p class="text-body-secondary fs-7 mb-2">
                  外の図の建物(種類が「建物」)のうち、中の階(1〜5F の接続 ID に建物名が入っている地点・建物の平面図)が無いものの種類を<strong>部屋</strong>に書き換えます。
                  札は部屋の見た目になります(外の図では縮小しても出ます)。入口画面の「建物」には今までどおり出ます。
                  外の通路の網につながっていない建物は部屋にすると行き先にできなくなるので、書き換えません(下の「部屋にしない建物」)。
                </p>
                <?php if ($outdoorRoomsPlan['targets'] === []): ?>
                  <p class="mb-2">部屋にする建物はありません。</p>
                <?php else: ?>
                  <p class="mb-2"><strong>部屋にする建物 <?= count($outdoorRoomsPlan['targets']) ?></strong></p>
                  <div class="table-responsive">
                    <table class="table table-sm table-striped align-middle mb-2" data-km-more="10" data-km-more-mobile="5">
                      <thead><tr><th>地点</th><th>注記</th></tr></thead>
                      <tbody>
                        <?php foreach ($outdoorRoomsPlan['targets'] as $target): ?>
                          <tr>
                            <td><a href="<?= km_e($editorLink($target['id'])) ?>"><?= km_e($nodes[$target['id']]['name'] ?? $target['id']) ?></a></td>
                            <td class="fs-7"><?= $target['entrances'] > 0 ? km_e('建物に選んだ出入口 ' . $target['entrances'] . ' 個は使わなくなります(網から直に案内します)') : '' ?></td>
                          </tr>
                        <?php endforeach; ?>
                      </tbody>
                    </table>
                  </div>
                  <form method="post" action="./map-check.php#km-outdoor-rooms" class="mb-2"
                        data-km-confirm="<?= km_e(count($outdoorRoomsPlan['targets']) . ' 地点の種類を「部屋」に書き換えます。よろしいですか?') ?>">
                    <?= km_csrf_field() ?>
                    <input type="hidden" name="form_action" value="outdoor_rooms_apply">
                    <input type="hidden" name="outdoor_rooms_digest" value="<?= km_e(km_map_check_outdoor_rooms_digest($outdoorRoomsPlan)) ?>">
                    <button type="submit" class="btn btn-primary">この <?= count($outdoorRoomsPlan['targets']) ?> 地点を部屋にする</button>
                  </form>
                <?php endif; ?>
                <?php if ($outdoorRoomsPlan['skipped'] !== []): ?>
                  <details class="mt-2">
                    <summary>部屋にしない建物 <?= count($outdoorRoomsPlan['skipped']) ?></summary>
                    <ul class="fs-7 mb-0 mt-2">
                      <?php foreach ($outdoorRoomsPlan['skipped'] as $skip): ?>
                        <li><a href="<?= km_e($editorLink($skip['id'])) ?>"><?= km_e($nodes[$skip['id']]['name'] ?? $skip['id']) ?></a> — <?= km_e($skip['reason']) ?></li>
                      <?php endforeach; ?>
                    </ul>
                  </details>
                <?php endif; ?>
              </div>
            </details>

            <?php // 地図での見せ方の CSV を取り込む(段 7-6) ?>
            <details class="card mb-3 km-fold" id="km-display-import"<?= $displayApplied !== null || $displayErrors !== [] || $displayPlan !== null ? ' open' : '' ?>>
              <summary class="card-header"><h3 class="card-title mb-0">地図での見せ方の CSV を取り込む</h3></summary>
              <div class="card-body">
                <?php if ($displayApplied !== null): ?>
                  <div class="alert alert-success" role="status"><?= (int) $displayApplied ?> 地点の見せ方を書きました。アプリへ届けるには「地図の配信」で配信し直してください。</div>
                <?php endif; ?>
                <?php foreach ($displayErrors as $message): ?>
                  <div class="alert alert-danger" role="alert"><?= km_e($message) ?></div>
                <?php endforeach; ?>
                <p class="text-body-secondary fs-7 mb-2">
                  地点ごとの「地図に出さない・優先度・部屋の大きさで描く・通路の点検を外す(理由)・出入口の id」を CSV でまとめて入れます(形は <code>docs/map-fixes-2026-11-23/04-設定の案.csv</code> と同じ。読むのは見出しが <code>id</code> と設定の列だけ)。
                  <strong>空の欄は今のまま</strong>(消すときは 0、出入口は「-」)。上げただけでは書きません。下見で確かめてから適用します。
                </p>
                <form method="post" enctype="multipart/form-data" class="row g-2 align-items-end" action="./map-check.php#km-display-import">
                  <?= km_csrf_field() ?>
                  <input type="hidden" name="form_action" value="display_preview">
                  <div class="col-12 col-md">
                    <input class="form-control" type="file" name="display_csv" accept=".csv,text/csv" required aria-label="設定の CSV">
                  </div>
                  <div class="col-12 col-md-auto">
                    <button type="submit" class="btn btn-outline-primary">上げて下見する</button>
                  </div>
                </form>

                <?php if ($displayPlan !== null): ?>
                  <hr>
                  <?php foreach ($displayPlan['errors'] as $message): ?>
                    <div class="alert alert-warning py-2 mb-2" role="alert"><?= km_e($message) ?></div>
                  <?php endforeach; ?>
                  <p class="mb-2">
                    設定の欄のある行 <?= (int) $displayPlan['rows'] ?>・<strong>変わる地点 <?= count($displayPlan['changes']) ?></strong>・今と同じ <?= (int) $displayPlan['unchanged'] ?>
                  </p>
                  <?php if ($displayPlan['changes'] !== []): ?>
                    <div class="table-responsive">
                      <table class="table table-sm table-striped align-middle mb-3">
                        <thead><tr><th>行</th><th>階</th><th>地点</th><th>変わること(今 → 後)</th></tr></thead>
                        <tbody>
                          <?php foreach ($displayPlan['changes'] as $change): ?>
                            <tr>
                              <td><?= (int) $change['line'] ?></td>
                              <td class="text-nowrap"><?= km_e($floorLabels[$change['floor']] ?? $change['floor']) ?></td>
                              <td><a href="<?= km_e($editorLink($change['id'])) ?>"><?= km_e($change['name']) ?></a></td>
                              <td>
                                <?php foreach ($change['fields'] as $field): $key = KM_MAP_DISPLAY_CSV_COLUMNS[$field]; ?>
                                  <div><span class="text-body-secondary"><?= km_e($field) ?>:</span>
                                    <?= km_e($displayValueText($key, $change['before'][$key])) ?> → <strong><?= km_e($displayValueText($key, $change['after'][$key])) ?></strong></div>
                                <?php endforeach; ?>
                              </td>
                            </tr>
                          <?php endforeach; ?>
                        </tbody>
                      </table>
                    </div>
                    <form method="post" action="./map-check.php#km-display-import"
                          data-km-confirm="<?= km_e(count($displayPlan['changes']) . ' 地点の見せ方を書きます。よろしいですか?') ?>">
                      <?= km_csrf_field() ?>
                      <input type="hidden" name="form_action" value="display_apply">
                      <input type="hidden" name="display_csv_b64" value="<?= km_e($displayCsvB64) ?>">
                      <input type="hidden" name="display_digest" value="<?= km_e(km_map_node_display_plan_digest($displayPlan)) ?>">
                      <button type="submit" class="btn btn-primary"><?= count($displayPlan['changes']) ?> 地点に適用する</button>
                      <a class="btn btn-link" href="./map-check.php">やめる</a>
                    </form>
                  <?php endif; ?>
                <?php endif; ?>
              </div>
            </details>

            <div class="row">
              <div class="col-12 col-xl-6">
                <div class="card mb-3">
                  <div class="card-header"><h3 class="card-title mb-0">まとめ</h3></div>
                  <div class="card-body">
                    <ul class="mb-0">
                      <li>届かない地点: <strong><?= count($reach['unreachable']) ?></strong> 件(つながりの塊 <?= (int) $reach['groups'] ?> 個)・点検を外した地点 <?= count($reach['skipped']) ?> 件</li>
                      <li>名前と階が同じ地点の組: <strong><?= count($duplicates) ?></strong> 組</li>
                      <li><a href="#km-check-no-english">英語の名前が無い行き先</a>: <strong><?= count($englishCheck['missing']) ?></strong> 件・小文字で始まる: <strong><?= count($englishCheck['lowercase']) ?></strong> 件・階が入る: <strong><?= count($englishCheck['floorInName']) ?></strong> 件・同じ階で同じ名前: <strong><?= count($englishCheck['duplicates']) ?></strong> 組</li>
                    </ul>
                  </div>
                </div>
              </div>
              <div class="col-12 col-xl-6">
                <div class="card mb-3">
                  <div class="card-header"><h3 class="card-title mb-0">トイレの書き方</h3></div>
                  <div class="card-body">
                    <p class="text-body-secondary fs-7">部屋の名前の頭の書き方と数。どれか 1 つにそろえると、地図と検索で見分けやすくなります。</p>
                    <ul class="mb-2">
                      <?php foreach ($toiletForms as $form => $ids): ?>
                        <li><?= km_e($form) ?>: <?= count($ids) ?></li>
                      <?php endforeach; ?>
                    </ul>
                    <?php if ($buildingVariants !== []): ?>
                      <p class="mb-1 fw-semibold">建物名の揺れ</p>
                      <ul class="mb-0">
                        <?php foreach ($buildingVariants as $forms): ?>
                          <li><?= km_e(implode(' / ', array_map(static fn (string $f, int $n): string => $f . '(' . $n . ')', array_keys($forms), array_values($forms)))) ?></li>
                        <?php endforeach; ?>
                      </ul>
                    <?php endif; ?>
                  </div>
                </div>
              </div>
            </div>

            <?php /* 種類ごとに折りたたみ、名前で絞れる(段 53)。見つかった数は閉じたままでも見出しで分かる */ ?>
            <div class="d-flex flex-wrap align-items-center gap-2 mb-3">
              <input type="search" class="form-control w-auto" data-km-filter="#km-map-check-lists" placeholder="名前・階・接続 ID で絞る" aria-label="名前・階・接続 ID で絞る">
            </div>
            <div id="km-map-check-lists">
            <?php foreach ($sections as $sectionIndex => [$title, $hint, $ids]): ?>
              <details class="card mb-3 km-fold">
                <summary class="card-header"><h3 class="card-title mb-0"><?= km_e($title) ?></h3> <span class="badge <?= $ids === [] ? 'text-bg-success' : 'text-bg-warning' ?>"><?= count($ids) ?></span></summary>
                <div class="card-body">
                  <p class="text-body-secondary fs-7"><?= km_e($hint) ?></p>
                  <?php if ($ids === []): ?>
                    <p class="mb-0 text-success"><i class="bi bi-check-circle me-1" aria-hidden="true"></i>ありません</p>
                  <?php else: ?>
                    <?php if ($sectionIndex === 0 && $unreachablePlans !== []): ?>
                      <div class="km-plan-list mb-3">
                        <?php foreach ($unreachablePlans as $plan): ?>
                          <figure class="km-plan">
                            <div class="km-plan-box">
                              <img class="km-plan-img" src="<?= km_e($plan['url']) ?>" width="<?= (int) $plan['width'] ?>" height="<?= (int) $plan['height'] ?>" loading="lazy" alt="">
                              <?= $plan['svg'] ?>
                            </div>
                            <figcaption class="fs-7 text-body-secondary mt-1"><strong><?= km_e($plan['label']) ?></strong> 届かない地点 <?= (int) $plan['count'] ?>(赤い点。押すと直す画面へ)。青い線は<?= $plan['auto'] ? '通路の網' : '通路の線' ?>です。</figcaption>
                          </figure>
                        <?php endforeach; ?>
                      </div>
                    <?php endif; ?>
                    <div class="table-responsive">
                      <table class="table table-sm align-middle mb-0 km-table-cards">
                        <thead><tr><th>階</th><th>種類</th><th>名前</th><th>接続 ID</th><th>英語</th><th></th></tr></thead>
                        <tbody>
                          <?php foreach ($ids as $id): $node = $nodes[$id]; ?>
                            <tr>
                              <td><?= km_e($floorLabels[$node['floor']] ?? $node['floor']) ?></td>
                              <td><?= km_e($typeLabels[$node['type']] ?? $node['type']) ?></td>
                              <td><?= km_e(str_replace(["\r\n", "\n", "\r"], ' ⏎ ', $node['name'])) ?></td>
                              <td class="fs-7"><?= km_e($node['transfer']) ?></td>
                              <td class="fs-7"><?= km_e($english[$id] ?? '') ?></td>
                              <td class="text-end"><a class="btn btn-sm btn-outline-primary" href="<?= km_e($editorLink($id)) ?>"><i class="bi bi-pin-map me-1" aria-hidden="true"></i>地図で開く</a></td>
                            </tr>
                          <?php endforeach; ?>
                        </tbody>
                      </table>
                    </div>
                  <?php endif; ?>
                </div>
              </details>
            <?php endforeach; ?>

            <?php // 英語の名前が無い行き先(段 77-2)。まとめの数がどれのことか。$sections には足さない(「今やること」の件数が増えるため) ?>
            <details class="card mb-3 km-fold" id="km-check-no-english">
              <summary class="card-header"><h3 class="card-title mb-0">英語の名前が無い行き先</h3> <span class="badge text-bg-secondary"><?= count($englishCheck['missing']) ?></span></summary>
              <div class="card-body">
                <p class="text-body-secondary fs-7">地図を英語で見たときに、日本語の名前のまま出ます。地点は「<a href="./search-aliases.php">地点の読み・別名・URL</a>」で、扉は「<a href="./map-auto-paths.php#km-auto-paths-door-card">通路の網と色分け</a>」の扉の一覧の「英語の名前」で入れます(扉は地点の一覧に並びません)。</p>
                <?php if ($englishCheck['missing'] === []): ?>
                  <p class="mb-0 text-body-secondary">ありません</p>
                <?php else: ?>
                  <div class="table-responsive">
                    <table class="table table-sm align-middle mb-0 km-table-cards" data-km-more="30" data-km-more-mobile="10">
                      <thead><tr><th>階</th><th>種類</th><th>名前</th><th>接続 ID</th><th></th></tr></thead>
                      <tbody>
                        <?php foreach ($sortByFloorName($englishCheck['missing']) as $id): $node = $nodes[$id]; ?>
                          <tr>
                            <td><?= km_e($floorLabels[$node['floor']] ?? $node['floor']) ?></td>
                            <td><?= empty($node['door']) ? km_e($typeLabels[$node['type']] ?? $node['type']) : '扉' ?></td>
                            <td><?= km_e(str_replace(["\r\n", "\n", "\r"], ' ⏎ ', $node['name'])) ?></td>
                            <td class="fs-7"><?= km_e($node['transfer']) ?></td>
                            <td class="text-end"><a class="btn btn-sm btn-outline-secondary" href="<?= km_e(empty($node['door']) ? './search-aliases.php?' . http_build_query(['q' => $node['name']]) : $fixLink($id)) ?>"><?= empty($node['door']) ? '読みの画面で開く' : '扉の一覧で開く' ?></a></td>
                          </tr>
                        <?php endforeach; ?>
                      </tbody>
                    </table>
                  </div>
                <?php endif; ?>
              </div>
            </details>

            <?php // 点検を外した地点(段 7)。地図エディタの「通路の点検を外す」・地図に出さない・出入口から案内できる建物 ?>
            <details class="card mb-3 km-fold">
              <summary class="card-header"><h3 class="card-title mb-0">点検を外した地点</h3> <span class="badge text-bg-secondary"><?= count($reach['skipped']) ?></span></summary>
              <div class="card-body">
                <p class="text-body-secondary fs-7">通路とつながっていないが、わざと(地図エディタの「通路の点検を外す」)・地図に出さない・建物で出入口から案内できる、のどれかで届かない地点の数から外したもの。</p>
                <?php if ($reach['skipped'] === []): ?>
                  <p class="mb-0 text-body-secondary">ありません</p>
                <?php else: ?>
                  <div class="table-responsive">
                    <table class="table table-sm align-middle mb-0 km-table-cards">
                      <thead><tr><th>階</th><th>種類</th><th>名前</th><th>外したわけ</th><th></th></tr></thead>
                      <tbody>
                        <?php foreach ($sortByFloorName(array_keys($reach['skipped'])) as $id): $node = $nodes[$id]; ?>
                          <tr>
                            <td><?= km_e($floorLabels[$node['floor']] ?? $node['floor']) ?></td>
                            <td><?= km_e($typeLabels[$node['type']] ?? $node['type']) ?></td>
                            <td><?= km_e(str_replace(["\r\n", "\n", "\r"], ' ⏎ ', $node['name'])) ?></td>
                            <td class="fs-7"><?= km_e($reach['skipped'][$id]) ?></td>
                            <td class="text-end"><a class="btn btn-sm btn-outline-secondary" href="<?= km_e($editorLink($id)) ?>"><i class="bi bi-pin-map me-1" aria-hidden="true"></i>地図で開く</a></td>
                          </tr>
                        <?php endforeach; ?>
                      </tbody>
                    </table>
                  </div>
                <?php endif; ?>
              </div>
            </details>

            <details class="card mb-3 km-fold">
              <summary class="card-header"><h3 class="card-title mb-0">名前と階が同じ地点</h3> <span class="badge <?= $duplicates === [] ? 'text-bg-success' : 'text-bg-warning' ?>"><?= count($duplicates) ?> 組</span></summary>
              <div class="card-body">
                <p class="text-body-secondary fs-7">同じ階に同じ名前の地点が 2 つ以上あります(例「女WC 第二体育館」が 2 行)。本当に別の場所なら、名前に建物名や向きを足して見分けられるようにしてください(「出入り口」は建物名を入れる)。</p>
                <?php if ($duplicates === []): ?>
                  <p class="mb-0 text-success"><i class="bi bi-check-circle me-1" aria-hidden="true"></i>ありません</p>
                <?php endif; ?>
                <?php foreach ($duplicates as $group): ?>
                  <?php $first = $nodes[$group[0]]; ?>
                  <div data-km-filter-item>
                  <p class="mb-1 fw-semibold"><?= km_e(($floorLabels[$first['floor']] ?? $first['floor']) . ' ・ ' . $first['name'] . '(' . count($group) . ')') ?></p>
                  <p class="mb-3">
                    <?php foreach ($group as $index => $id): ?>
                      <a class="btn btn-sm btn-outline-secondary me-1 mb-1" href="<?= km_e($editorLink($id)) ?>"><?= km_e((string) ($index + 1)) ?> を地図で開く</a>
                    <?php endforeach; ?>
                  </p>
                  </div>
                <?php endforeach; ?>
              </div>
            </details>
            </div>
          </div>
        </div>
        <!--end::App Content-->
<?php require __DIR__ . '/_inc/partials/footer.php'; ?>
