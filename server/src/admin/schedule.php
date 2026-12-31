<?php

declare(strict_types=1);

define('KM_ADMIN', true);
require __DIR__ . '/_inc/guard.php';
require_once dirname(__DIR__) . '/lib/db.php';
require_once dirname(__DIR__) . '/lib/event-schedule.php';
require_once dirname(__DIR__) . '/lib/posters.php';
require_once dirname(__DIR__) . '/lib/admin-log.php';
require_once dirname(__DIR__) . '/lib/edit-guard.php';

/**
 * スケジュール(2026-10-23、利用者の指示「Website 側でスケジュール表を作成。それを元に、どのノードで何が開催されているか表記。
 * 一般向けに表示するかはチェックマークで」。中身は lib/event-schedule.php)。
 *
 * - 1 行 = 1 つの催し。場所は**企画の番号**で決める(番号は管理アプリで地点に振る。lib/map-node-projects.php)
 * - 「一般に出す」に印の行だけが公開の地図(地点の詳細と「スケジュール」の一覧)に出る
 * - 下に「企画の番号と地点」の一覧を出す(番号を振った地点と、スケジュール・ポスターの付き方)
 * - 会場(地点)と見せる相手(一般 / スタッフだけ / 出さない)・CSV の書き出しと取り込み(2026-10-30、振り返りのフェーズ 5 の 1)
 */

$errors = [];
$dbError = null;
$rows = [];
$projectNodes = [];
$projectPois = [];
$nodeNames = [];
$editing = null;
$form = null;
// ほかの人が先に直していたとき(段 53)。書きかけは $form に残る
$kmEditConflict = null;
$kmEditConflictLabels = [
    'title' => ['page.schedule.title_', '催しの名前'],
    'projectNo' => ['page.schedule.projectNo', '企画の番号(場所)'],
    'organizer' => ['page.schedule.organizer', '団体(任意)'],
    'startsAt' => ['page.schedule.start', '始まり'],
    'endsAt' => ['page.schedule.end', '終わり(任意)'],
    'description' => ['page.posters.description', '説明(任意)'],
    'venueName' => ['page.schedule.venue', '会場(任意)'],
    'audienceName' => ['page.schedule.audience', '見せる相手'],
];
$kmEditConflictForm = 'schedule-form';

$editId = isset($_GET['edit']) && is_string($_GET['edit']) && ctype_digit($_GET['edit']) ? (int) $_GET['edit'] : null;
/** 取り込みの確かめ(km_event_schedule_csv_parse の結果)。確かめの画面に出し、セッションに置いて「取り込む」で入れる */
$importPreview = null;
const KM_SCHEDULE_IMPORT_SESSION = 'km_schedule_import';
const KM_SCHEDULE_CSV_MAX_BYTES = 512 * 1024;

try {
    $pdo = km_db();
    km_event_schedule_ensure_table($pdo);
    // 会場に選べる地点(名前のある部屋・建物・出入口・階段。ポスターの置き場と同じ一覧)
    $venueNames = [];
    foreach (km_poster_node_options($pdo) as $option) {
        $venueNames[$option['id']] = $option['name'];
    }

    // CSV の書き出し(Excel で開ける UTF-8 BOM 付き)
    if (($_GET['export'] ?? '') === 'csv') {
        $exportRows = km_event_schedule_all($pdo);
        $csv = km_event_schedule_csv_export($exportRows, $venueNames);
        km_admin_log_record('content', 'schedule.export', count($exportRows) . ' 行');
        header('Content-Type: text/csv; charset=UTF-8');
        header('Content-Disposition: attachment; filename="schedule-' . date('Ymd') . '.csv"');
        header('Cache-Control: no-store');
        echo $csv;
        exit;
    }

    if (($_SERVER['REQUEST_METHOD'] ?? '') === 'POST' && !km_csrf_verify()) {
        $errors[] = 'セッションの有効期限が切れています。ページを再読み込みしてからやり直してください。';
    } elseif (($_SERVER['REQUEST_METHOD'] ?? '') === 'POST') {
        $formAction = (string) ($_POST['form_action'] ?? '');
        $targetId = ctype_digit((string) ($_POST['id'] ?? '')) ? (int) $_POST['id'] : null;
        if ($formAction === 'delete' && $targetId !== null) {
            $title = km_event_schedule_delete($pdo, $targetId);
            if ($title !== null) {
                km_admin_log_record('content', 'schedule.delete', $title);
            }
            header('Location: ./schedule.php?saved=deleted', true, 303);
            exit;
        }
        if ($formAction === 'public' && $targetId !== null) {
            $public = ($_POST['public'] ?? '') === '1';
            km_event_schedule_set_public($pdo, $targetId, $public);
            km_admin_log_record('content', 'schedule.public', '#' . $targetId . ($public ? ' 一般に出す' : ' 出さない'));
            header('Location: ./schedule.php?saved=public#schedule-list', true, 303);
            exit;
        }
        // CSV の取り込み 1 段目: 読んで確かめるだけ(書き込まない)
        if ($formAction === 'import_preview') {
            $file = $_FILES['csv'] ?? null;
            if (!is_array($file) || ($file['error'] ?? UPLOAD_ERR_NO_FILE) !== UPLOAD_ERR_OK || !is_uploaded_file((string) $file['tmp_name'])) {
                $errors[] = 'CSV のファイルを選んでください。';
            } elseif ((int) $file['size'] > KM_SCHEDULE_CSV_MAX_BYTES) {
                $errors[] = 'CSV が大きすぎます(512KB まで)。';
            } else {
                $existing = array_fill_keys(array_column(km_event_schedule_all($pdo), 'id'), true);
                $importPreview = km_event_schedule_csv_parse((string) file_get_contents((string) $file['tmp_name']), $venueNames, $existing);
                $importPreview['token'] = bin2hex(random_bytes(16));
                // 誤りが無いときだけ、入れる中身をセッションに置く(2 段目はファイルを送り直さない)
                $_SESSION[KM_SCHEDULE_IMPORT_SESSION] = $importPreview['errors'] === []
                    ? ['token' => $importPreview['token'], 'rows' => $importPreview['rows'], 'at' => time()]
                    : null;
            }
        }
        // 2 段目: 確かめた中身を入れる(合言葉が合い、10 分以内のときだけ)
        if ($formAction === 'import_commit') {
            $pending = $_SESSION[KM_SCHEDULE_IMPORT_SESSION] ?? null;
            unset($_SESSION[KM_SCHEDULE_IMPORT_SESSION]);
            if (!is_array($pending) || !hash_equals((string) $pending['token'], (string) ($_POST['token'] ?? '')) || time() - (int) $pending['at'] > 600) {
                $errors[] = '取り込みの確かめが古くなりました。もう一度 CSV を選んでください。';
            } else {
                [$added, $updated] = km_event_schedule_csv_commit($pdo, $pending['rows']);
                km_admin_log_record('content', 'schedule.import', "足す {$added} / 直す {$updated}");
                header('Location: ./schedule.php?saved=imported&added=' . $added . '&updated=' . $updated . '#schedule-list', true, 303);
                exit;
            }
        }
        if ($formAction === 'save') {
            $form = [
                'id' => $targetId,
                'projectNo' => (string) ($_POST['project_no'] ?? ''),
                'title' => (string) ($_POST['title'] ?? ''),
                'organizer' => (string) ($_POST['organizer'] ?? ''),
                'description' => (string) ($_POST['description'] ?? ''),
                'startsAt' => (string) ($_POST['starts_at'] ?? ''),
                'endsAt' => (string) ($_POST['ends_at'] ?? ''),
                'audience' => (string) ($_POST['audience'] ?? 'public'),
                'venueNodeId' => (string) ($_POST['venue_node_id'] ?? ''),
            ];
            if ($form['venueNodeId'] !== '' && !isset($venueNames[$form['venueNodeId']])) {
                $form['venueNodeId'] = '';
                $errors[] = '会場の地点が地図にありません。選び直してください。';
            }
            try {
                if ($errors !== []) {
                    throw new InvalidArgumentException(array_pop($errors));
                }
                $fields = km_event_schedule_validate($form);
                $savedId = $targetId === null
                    ? km_event_schedule_save($pdo, null, $fields)
                    : km_edit_save(
                        $pdo,
                        "schedule_{$targetId}",
                        static fn (): ?array => km_event_schedule_find($pdo, $targetId),
                        KM_SCHEDULE_EDIT_KEYS,
                        (string) ($_POST['base_hash'] ?? ''),
                        static fn (): int => km_event_schedule_save($pdo, $targetId, $fields)
                    );
                km_admin_log_record('content', $targetId === null ? 'schedule.create' : 'schedule.update', trim($form['title']));
                header('Location: ./schedule.php?saved=' . ($targetId === null ? 'created' : 'updated') . '#schedule-' . $savedId, true, 303);
                exit;
            } catch (KmEditConflict $conflict) {
                // 会場と見せる相手は、人が読む名前にして出す。消されていたときは $editing が null になり「足す」に変わる
                $kmEditConflict = new KmEditConflict($conflict->current === null ? null : $conflict->current + [
                    'venueName' => $venueNames[(string) ($conflict->current['venueNodeId'] ?? '')] ?? '',
                    'audienceName' => KM_SCHEDULE_AUDIENCES[$conflict->current['audience']] ?? '',
                ]);
                $editId = $targetId;
                km_admin_log_record('content', 'schedule.edit_conflict', "#{$targetId}");
            } catch (InvalidArgumentException $exception) {
                $errors[] = $exception->getMessage();
                $editId = $targetId;
            }
        }
    }

    $rows = km_event_schedule_all($pdo);
    // イベント中の名前が番号の地点も入れる(2026-10-23。公開の地図と同じ)
    $projectNodes = km_map_project_nodes(km_map_projects_for_admin($pdo));
    // 名前が番号の一時地点(臨時の地点。2026-10-23)。全部のイベントの分
    $projectPois = km_map_project_pois_all($pdo);
    foreach (km_poster_node_options($pdo) as $option) {
        $nodeNames[$option['id']] = $option['name'] . '(' . km_poster_floor_label($option['floor']) . ')';
    }
    if ($editId !== null) {
        $editing = km_event_schedule_find($pdo, $editId);
    }
} catch (Throwable $exception) {
    error_log('admin/schedule.php: ' . $exception->getMessage());
    $dbError = km_admin_error_message($exception, '詳しくはサーバーのログを照合してください。');
}

$notice = match ((string) ($_GET['saved'] ?? '')) {
    'created' => 'スケジュールに足しました。',
    'updated' => 'スケジュールを直しました。',
    'deleted' => 'スケジュールから消しました。',
    'public' => '一般に出すかを切り替えました。',
    'imported' => 'CSV を取り込みました(足した ' . (int) ($_GET['added'] ?? 0) . ' 行・直した ' . (int) ($_GET['updated'] ?? 0) . ' 行)。',
    default => null,
};

// 入れ直すときは、入れた値を優先する
$value = static function (string $key, string $default = '') use ($form, $editing): mixed {
    if ($form !== null) {
        return $form[$key] ?? $default;
    }
    return $editing[$key] ?? $default;
};
$datetimeValue = static fn (?string $value): string => $value === null || $value === '' ? '' : substr(str_replace(' ', 'T', $value), 0, 16);
$poiFloor = static fn (string $floor): string => $floor === 'outside' ? '外' : (preg_match('/^\d+$/', $floor) === 1 ? $floor . 'F' : $floor);
$placeLabel = static function (?string $projectNo) use ($projectNodes, $projectPois, $nodeNames, $poiFloor): string {
    if ($projectNo === null || $projectNo === '') {
        return '';
    }
    $ids = $projectNodes[$projectNo] ?? [];
    $labels = array_map(static fn (string $id): string => $nodeNames[$id] ?? $id, $ids);
    foreach ($projectPois[$projectNo] ?? [] as $poi) {
        $labels[] = '一時地点(' . $poiFloor($poi['floor']) . '・' . $poi['event'] . ')';
    }
    return implode('、', $labels);
};
// 番号の一覧は、地点と一時地点の両方から
$allNumbers = array_unique(array_merge(array_keys($projectNodes), array_keys($projectPois)));
sort($allNumbers, SORT_NATURAL);
$formatTime = static fn (string $start, ?string $end): string => substr($start, 0, 16) . ($end !== null ? ' 〜 ' . (substr($end, 0, 10) === substr($start, 0, 10) ? substr($end, 11, 5) : substr($end, 0, 16)) : '');
$audienceValue = (string) ($form !== null ? ($form['audience'] ?? 'public') : ($editing['audience'] ?? 'public'));
$venueValue = (string) ($form !== null ? ($form['venueNodeId'] ?? '') : ($editing['venueNodeId'] ?? ''));

// 番号ごとの行の数(企画の番号の一覧で使う)
$scheduleCount = [];
foreach ($rows as $row) {
    if ($row['projectNo'] !== null) {
        $scheduleCount[$row['projectNo']] = ($scheduleCount[$row['projectNo']] ?? 0) + 1;
    }
}

$KM_PAGE = [
    'nav' => 'schedule',
    'titleKey' => 'page.schedule.title',
    'title' => 'スケジュール | KosenMap 管理',
    'h1Key' => 'page.schedule.h1',
    'h1' => 'スケジュール',
    'crumbs' => [
        ['key' => 'page.schedule.h1', 'text' => 'スケジュール'],
    ],
];

require __DIR__ . '/_inc/partials/head.php';
require __DIR__ . '/_inc/partials/header.php';
require __DIR__ . '/_inc/partials/sidebar.php';
require __DIR__ . '/_inc/partials/page-header.php';
?>
        <!--begin::App Content-->
        <div class="app-content">
          <div class="container-fluid">

            <?php if ($notice !== null): ?>
              <?php // 知らせは辞書のキーでも出す(段 38-2。行の数の入る imported は日本語のまま) ?>
              <div class="alert alert-success" role="alert"<?= ($_GET['saved'] ?? '') !== 'imported' ? ' data-i18n="page.schedule.saved.' . km_e((string) $_GET['saved']) . '"' : '' ?>><?= km_e($notice) ?></div>
            <?php endif; ?>
            <?php foreach ($errors as $error): ?>
              <div class="alert alert-danger" role="alert"><?= km_e($error) ?></div>
            <?php endforeach; ?>
            <?php if ($dbError !== null): ?>
              <div class="alert alert-danger" role="alert"><?= km_e($dbError) ?></div>
            <?php endif; ?>

            <?php require __DIR__ . '/_inc/partials/edit-conflict.php'; ?>

            <div class="row g-4">
              <div class="col-xl-8">
                <div class="card mb-4" id="schedule-list">
                  <div class="card-header">
                    <h3 class="card-title"><span data-i18n="page.schedule.listTitle">スケジュール</span>(<?= count($rows) ?> <span data-i18n="page.schedule.items">件</span>)</h3>
                  </div>
                  <div class="card-body">
                    <p class="text-body-secondary fs-7 mb-2" data-i18n-html="page.schedule.intro">
                      場所は<strong>企画の番号</strong>で決まります(番号は管理アプリで地点に振ります)。
                      「一般に出す」の行だけが、公開の地図の地点の詳細と「スケジュール」の一覧に出ます。今日より前に終わった行は公開の地図には出ません。
                    </p>
                    <?php if ($rows === []): ?>
                      <p class="mb-0" data-i18n="page.schedule.empty">まだありません。右の欄から足してください。</p>
                    <?php else: ?>
                      <?php
                      /*
                       * 直すべき行を先に出す(段 77-3)。番号の地点が地図に無い催しは、公開の地図に場所が出ない。
                       * もう終わった日のものは数えない(会期のあとも黄色が残り続けないように)
                       */
                      $missingRows = array_values(array_filter($rows, static fn (array $row): bool => $row['projectNo'] !== null && $placeLabel($row['projectNo']) === ''
                          && substr((string) ($row['endsAt'] ?? $row['startsAt'] ?? '9999'), 0, 10) >= date('Y-m-d')));
                      ?>
                      <?php if ($missingRows !== []): ?>
                        <p class="d-flex flex-wrap align-items-center gap-1 mb-2" id="schedule-missing">
                          <span class="me-1"><span data-i18n="page.schedule.missingHead">まだ終わっていない催しで、番号の地点が地図に無いもの</span> <?= count($missingRows) ?> <span data-i18n="page.schedule.items">件</span></span>
                          <?php foreach ($missingRows as $row): ?>
                            <a class="badge text-bg-warning text-decoration-none" href="#schedule-<?= (int) $row['id'] ?>" title="<?= km_e($row['title']) ?>"><?= km_e($row['projectNo']) ?></a>
                          <?php endforeach; ?>
                        </p>
                      <?php endif; ?>
                      <div class="d-flex flex-wrap align-items-center gap-2 mb-2">
                        <input type="search" class="form-control form-control-sm w-auto" data-km-filter="#schedule-table" placeholder="催し・番号・場所で絞る" aria-label="催し・番号・場所で絞る" data-i18n-attr="placeholder:page.schedule.filter;aria-label:page.schedule.filter">
                      </div>
                      <div id="schedule-table">
                      <div class="table-responsive">
                        <table class="table table-sm align-middle mb-0 km-table-cards" data-km-more="20" data-km-more-mobile="10">
                          <thead><tr><th data-i18n="page.schedule.colTime">日時</th><th data-i18n="page.schedule.colProject">企画</th><th data-i18n="page.schedule.colTitle">催し</th><th data-i18n="page.schedule.colPlace">場所</th><th data-i18n="page.schedule.colPublic">一般</th><th></th></tr></thead>
                          <?php /* 場所: 会場(選んだ地点)を先に、企画の番号の地点を後に。「一般」はスタッフだけのとき札を添える */ ?>
                          <tbody>
                            <?php foreach ($rows as $row): ?>
                              <?php $place = $placeLabel($row['projectNo']); ?>
                              <tr id="schedule-<?= (int) $row['id'] ?>"<?= $editing !== null && $editing['id'] === $row['id'] ? ' class="table-active"' : '' ?>>
                                <td class="fs-7 text-nowrap"><?= km_e($formatTime($row['startsAt'], $row['endsAt'])) ?></td>
                                <td><?= $row['projectNo'] !== null ? '<span class="badge text-bg-info">' . km_e($row['projectNo']) . '</span>' : '—' ?></td>
                                <td class="km-card-wide">
                                  <div class="fw-semibold"><?= km_e($row['title']) ?></div>
                                  <?php if ($row['organizer'] !== ''): ?><div class="fs-7 text-body-secondary"><?= km_e($row['organizer']) ?></div><?php endif; ?>
                                </td>
                                <td class="fs-7 km-card-wide">
                                  <?php if ($row['venueNodeId'] !== null): ?>
                                    <div><span class="badge text-bg-secondary" data-i18n="page.schedule.venueBadge">会場</span> <?= km_e($nodeNames[$row['venueNodeId']] ?? 'この地点は地図にありません') ?></div>
                                  <?php endif; ?>
                                  <?php if ($row['projectNo'] === null): ?>
                                    <?php if ($row['venueNodeId'] === null): ?><span class="text-body-secondary" data-i18n="page.schedule.noPlace">場所なし</span><?php endif; ?>
                                  <?php elseif ($place === ''): ?>
                                    <span class="text-danger" data-i18n="page.schedule.projectMissing">この番号の地点が地図にありません</span>
                                  <?php else: ?>
                                    <?= km_e($place) ?>
                                  <?php endif; ?>
                                </td>
                                <td>
                                  <form method="post" class="m-0">
                                    <?= km_csrf_field() ?>
                                    <input type="hidden" name="form_action" value="public">
                                    <input type="hidden" name="id" value="<?= (int) $row['id'] ?>">
                                    <input type="hidden" name="public" value="<?= $row['isPublic'] ? '0' : '1' ?>">
                                    <div class="form-check form-switch m-0">
                                      <input class="form-check-input" type="checkbox" role="switch" aria-label="一般に出す" data-i18n-attr="aria-label:page.schedule.publicSwitch" data-km-autosubmit <?= $row['isPublic'] ? 'checked' : '' ?> <?= $KM_ADMIN_CAN_WRITE ? '' : 'disabled' ?>>
                                    </div>
                                  </form>
                                  <?php if ($row['audience'] === 'staff'): ?><span class="badge text-bg-warning" data-i18n="page.schedule.audience.staff">スタッフだけ</span><?php endif; ?>
                                </td>
                                <td class="text-nowrap">
                                  <a class="btn btn-outline-secondary btn-sm" href="./schedule.php?edit=<?= (int) $row['id'] ?>#schedule-form" data-i18n="page.schedule.edit">直す</a>
                                  <?php if ($KM_ADMIN_CAN_WRITE): ?>
                                    <form method="post" class="d-inline" data-km-confirm="「<?= km_e($row['title']) ?>」をスケジュールから消しますか？" data-km-confirm-i18n="page.schedule.confirmDelete" data-km-confirm-name="<?= km_e($row['title']) ?>">
                                      <?= km_csrf_field() ?>
                                      <input type="hidden" name="form_action" value="delete">
                                      <input type="hidden" name="id" value="<?= (int) $row['id'] ?>">
                                      <button type="submit" class="btn btn-outline-danger btn-sm" data-i18n="page.schedule.delete">消す</button>
                                    </form>
                                  <?php endif; ?>
                                </td>
                              </tr>
                            <?php endforeach; ?>
                          </tbody>
                        </table>
                      </div>
                      </div>
                    <?php endif; ?>
                  </div>
                </div>

                <div class="card mb-4" id="project-numbers">
                  <div class="card-header">
                    <h3 class="card-title"><span data-i18n="page.schedule.numbersTitle">企画の番号と地点</span>(<?= count($allNumbers) ?> <span data-i18n="page.schedule.items">件</span>)</h3>
                  </div>
                  <div class="card-body">
                    <p class="text-body-secondary fs-7 mb-2" data-i18n="page.schedule.numbersIntro">
                      管理アプリで地点に振った番号と、名前が番号の一時地点(イベントの臨時の地点)です(地図・イベントを取り込むと入れ替わります)。1 つの地点に番号がいくつも、1 つの番号に地点がいくつも付けられます。
                      ポスターは「ポスター・広告」で番号を選ぶと、その番号の地点に出ます。
                    </p>
                    <?php if ($allNumbers === []): ?>
                      <p class="mb-0" data-i18n="page.schedule.numbersEmpty">まだありません。管理アプリの地点の編集で「企画の番号」を入れ、地図を取り込んでください。</p>
                    <?php else: ?>
                      <div class="table-responsive">
                        <table class="table table-sm align-middle mb-0 km-table-cards" data-km-more="15" data-km-more-mobile="8">
                          <thead><tr><th data-i18n="page.schedule.colNumber">番号</th><th data-i18n="page.schedule.colNode">地点</th><th data-i18n="page.schedule.listTitle">スケジュール</th></tr></thead>
                          <tbody>
                            <?php foreach ($allNumbers as $number): ?>
                              <tr>
                                <td><span class="badge text-bg-info"><?= km_e((string) $number) ?></span></td>
                                <td class="fs-7 km-card-wide"><?= km_e($placeLabel((string) $number)) ?></td>
                                <td><?= (int) ($scheduleCount[(string) $number] ?? 0) ?> <span data-i18n="page.schedule.items">件</span></td>
                              </tr>
                            <?php endforeach; ?>
                          </tbody>
                        </table>
                      </div>
                    <?php endif; ?>
                  </div>
                </div>
              </div>

              <div class="col-xl-4">
                <div class="card mb-4" id="schedule-form">
                  <div class="card-header">
                    <h3 class="card-title" data-i18n="page.schedule.<?= $editing !== null ? 'formEdit' : 'formAdd' ?>"><?= $editing !== null ? '直す' : '足す' ?></h3>
                  </div>
                  <div class="card-body">
                    <?php if (!$KM_ADMIN_CAN_WRITE): ?>
                      <p class="mb-0 text-body-secondary" data-i18n="page.schedule.readOnly">読み取り専用のアカウントです。</p>
                    <?php else: ?>
                      <form method="post">
                        <?= km_csrf_field() ?>
                        <input type="hidden" name="form_action" value="save">
                        <?php if ($editing !== null): ?>
                          <input type="hidden" name="id" value="<?= (int) $editing['id'] ?>">
                          <?php /* 開いたときの中身の印(段 53)。入力の誤りで断ったあとは、初めに開いたときの印のまま */ ?>
                          <input type="hidden" name="base_hash" value="<?= km_e($form !== null && $kmEditConflict === null ? (string) ($_POST['base_hash'] ?? '') : km_edit_hash($editing, KM_SCHEDULE_EDIT_KEYS)) ?>">
                        <?php endif; ?>
                        <div class="mb-3">
                          <label class="form-label" for="km-schedule-title" data-i18n="page.schedule.title_">催しの名前</label>
                          <input class="form-control" type="text" id="km-schedule-title" name="title" maxlength="<?= KM_SCHEDULE_TITLE_MAX ?>" required value="<?= km_e((string) $value('title')) ?>">
                        </div>
                        <div class="mb-3">
                          <label class="form-label" for="km-schedule-project" data-i18n="page.schedule.projectNo">企画の番号(場所)</label>
                          <input class="form-control" type="text" id="km-schedule-project" name="project_no" maxlength="<?= KM_MAP_PROJECT_NUMBER_MAX_LENGTH ?>" placeholder="例: A-1" data-i18n-attr="placeholder:page.posters.projectPlaceholder" list="km-schedule-numbers" value="<?= km_e((string) $value('projectNo')) ?>">
                          <datalist id="km-schedule-numbers"><?php foreach ($allNumbers as $number): ?><option value="<?= km_e((string) $number) ?>"><?= km_e($placeLabel((string) $number)) ?></option><?php endforeach; ?></datalist>
                          <div class="form-text" data-i18n="page.schedule.projectHint">空なら場所なし(一覧にだけ出ます)。番号の地点がいくつあれば、全部に出ます。</div>
                        </div>
                        <div class="mb-3">
                          <label class="form-label" for="km-schedule-organizer" data-i18n="page.schedule.organizer">団体(任意)</label>
                          <input class="form-control" type="text" id="km-schedule-organizer" name="organizer" maxlength="<?= KM_SCHEDULE_ORGANIZER_MAX ?>" value="<?= km_e((string) $value('organizer')) ?>">
                        </div>
                        <div class="row g-2 mb-3">
                          <div class="col-12">
                            <label class="form-label" for="km-schedule-start" data-i18n="page.schedule.start">始まり</label>
                            <input class="form-control" type="datetime-local" id="km-schedule-start" name="starts_at" required value="<?= km_e($datetimeValue((string) $value('startsAt'))) ?>">
                          </div>
                          <div class="col-12">
                            <label class="form-label" for="km-schedule-end" data-i18n="page.schedule.end">終わり(任意)</label>
                            <input class="form-control" type="datetime-local" id="km-schedule-end" name="ends_at" value="<?= km_e($datetimeValue((string) $value('endsAt'))) ?>">
                          </div>
                        </div>
                        <div class="mb-3">
                          <label class="form-label" for="km-schedule-description" data-i18n="page.posters.description">説明(任意)</label>
                          <textarea class="form-control" id="km-schedule-description" name="description" rows="3" maxlength="<?= KM_SCHEDULE_DESCRIPTION_MAX ?>"><?= km_e((string) $value('description')) ?></textarea>
                        </div>
                        <div class="mb-3">
                          <label class="form-label" for="km-schedule-venue" data-i18n="page.schedule.venue">会場(任意)</label>
                          <select class="form-select" id="km-schedule-venue" name="venue_node_id">
                            <option value="" data-i18n="page.stalls.nodeNone">— 企画の番号の場所だけ —</option>
                            <?php foreach ($nodeNames as $nodeId => $nodeLabel): ?>
                              <option value="<?= km_e((string) $nodeId) ?>"<?= (string) $nodeId === $venueValue ? ' selected' : '' ?>><?= km_e($nodeLabel) ?></option>
                            <?php endforeach; ?>
                          </select>
                          <div class="form-text" data-i18n="page.schedule.venueHint">ステージの演目など、企画の番号の無い催しの場所。公開の地図の「会場 × 時間」の表の列になります。</div>
                        </div>
                        <fieldset class="mb-3">
                          <legend class="form-label fs-6" data-i18n="page.schedule.audience">見せる相手</legend>
                          <?php foreach (KM_SCHEDULE_AUDIENCES as $audienceKey => $audienceLabel): ?>
                            <div class="form-check">
                              <input class="form-check-input" type="radio" name="audience" id="km-schedule-audience-<?= km_e($audienceKey) ?>" value="<?= km_e($audienceKey) ?>"<?= $audienceKey === $audienceValue ? ' checked' : '' ?>>
                              <label class="form-check-label" for="km-schedule-audience-<?= km_e($audienceKey) ?>" data-i18n="page.schedule.audience.<?= km_e($audienceKey) ?>"><?= km_e($audienceLabel) ?></label>
                            </div>
                          <?php endforeach; ?>
                          <div class="form-text" data-i18n="page.schedule.audienceHint">スタッフだけ: 教職員の組織のアカウントでログインした人の地図にだけ出ます(係の集合・搬入など)。出さない: 管理画面にだけ残ります。</div>
                        </fieldset>
                        <button type="submit" class="btn btn-primary" data-i18n="page.schedule.<?= $editing !== null ? 'submitEdit' : 'submitAdd' ?>"><?= $editing !== null ? '直す' : '足す' ?></button>
                        <?php if ($editing !== null): ?>
                          <a class="btn btn-outline-secondary" href="./schedule.php" data-i18n="page.posters.cancel">やめる</a>
                        <?php endif; ?>
                      </form>
                    <?php endif; ?>
                  </div>
                </div>

                <div class="card mb-4" id="schedule-csv">
                  <div class="card-header"><h3 class="card-title">CSV(Excel)</h3></div>
                  <div class="card-body">
                    <p class="text-body-secondary fs-7" data-i18n="page.schedule.csvIntro">書き出した CSV を Excel で直して取り込めます。id のある行は直し、id が空の行は足します(消すのはこの画面で)。
                      会場は「会場の地点id」か、地図の名前とそっくり同じ「会場」。見せる相手は「一般」「スタッフだけ」「出さない」。</p>
                    <a class="btn btn-outline-secondary btn-sm mb-3" href="./schedule.php?export=csv"><i class="bi bi-download me-1" aria-hidden="true"></i><span data-i18n="page.schedule.csvExport">CSV を書き出す</span></a>
                    <?php if ($KM_ADMIN_CAN_WRITE): ?>
                      <form method="post" enctype="multipart/form-data" class="mb-0">
                        <?= km_csrf_field() ?>
                        <input type="hidden" name="form_action" value="import_preview">
                        <input class="form-control form-control-sm mb-2" type="file" name="csv" accept=".csv,text/csv" aria-label="取り込む CSV" data-i18n-attr="aria-label:page.schedule.csvFile">
                        <button type="submit" class="btn btn-outline-primary btn-sm" data-i18n="page.schedule.csvPreview">読んで確かめる(まだ入れません)</button>
                      </form>
                    <?php endif; ?>
                  </div>
                </div>
              </div>
            </div>

            <?php if ($importPreview !== null): ?>
              <div class="card mb-4" id="schedule-import">
                <div class="card-header"><h3 class="card-title"><span data-i18n="page.schedule.importTitle">取り込みの確かめ</span>(<?= count($importPreview['rows']) ?>)</h3></div>
                <div class="card-body">
                  <?php if ($importPreview['errors'] !== []): ?>
                    <div class="alert alert-danger" role="alert">
                      <span data-i18n="page.schedule.importErrors">直してからもう一度選んでください。誤りがあるうちは 1 行も入れません。</span>
                      <ul class="mb-0"><?php foreach ($importPreview['errors'] as $importError): ?><li><?= km_e($importError) ?></li><?php endforeach; ?></ul>
                    </div>
                  <?php endif; ?>
                  <div class="table-responsive">
                    <table class="table table-sm align-middle">
                      <thead><tr><th data-i18n="page.schedule.colLine">行</th><th data-i18n="page.schedule.colAction">する</th><th data-i18n="page.schedule.colTime">日時</th><th data-i18n="page.schedule.colProject">企画</th><th data-i18n="page.schedule.colTitle">催し</th><th data-i18n="page.schedule.colVenue">会場</th><th data-i18n="page.schedule.audience">見せる相手</th></tr></thead>
                      <tbody>
                        <?php foreach ($importPreview['rows'] as $importRow): ?>
                          <?php $f = $importRow['fields']; ?>
                          <tr>
                            <td><?= (int) $importRow['line'] ?></td>
                            <td><?= $importRow['id'] === null ? '<span class="badge text-bg-success" data-i18n="page.schedule.actionAdd">足す</span>' : '<span class="badge text-bg-info"><span data-i18n="page.schedule.actionEdit">直す</span> #' . (int) $importRow['id'] . '</span>' ?></td>
                            <td class="fs-7 text-nowrap"><?= km_e($formatTime($f['startsAt'], $f['endsAt'])) ?></td>
                            <td><?= km_e((string) ($f['projectNo'] ?? '')) ?></td>
                            <td><?= km_e($f['title']) ?></td>
                            <td class="fs-7"><?= km_e($f['venueNodeId'] !== null ? ($nodeNames[$f['venueNodeId']] ?? '') : '') ?></td>
                            <td data-i18n="page.schedule.audience.<?= km_e((string) $f['audience']) ?>"><?= km_e(KM_SCHEDULE_AUDIENCES[$f['audience']]) ?></td>
                          </tr>
                        <?php endforeach; ?>
                      </tbody>
                    </table>
                  </div>
                  <?php if ($importPreview['errors'] === [] && $importPreview['rows'] !== []): ?>
                    <form method="post" class="mb-0">
                      <?= km_csrf_field() ?>
                      <input type="hidden" name="form_action" value="import_commit">
                      <input type="hidden" name="token" value="<?= km_e($importPreview['token']) ?>">
                      <button type="submit" class="btn btn-primary"><span data-i18n="page.schedule.importCommit">取り込む</span>(<?= count($importPreview['rows']) ?>)</button>
                      <a class="btn btn-outline-secondary" href="./schedule.php" data-i18n="page.posters.cancel">やめる</a>
                    </form>
                  <?php endif; ?>
                </div>
              </div>
            <?php endif; ?>

          </div>
        </div>
        <!--end::App Content-->
<?php require __DIR__ . '/_inc/partials/footer.php'; ?>
