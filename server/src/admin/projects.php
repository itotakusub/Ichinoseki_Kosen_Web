<?php

declare(strict_types=1);

define('KM_ADMIN', true);
require __DIR__ . '/_inc/guard.php';
require_once dirname(__DIR__) . '/lib/db.php';
require_once dirname(__DIR__) . '/lib/tasks.php';
require_once dirname(__DIR__) . '/lib/admin-log.php';

$KM_PAGE = [
    'nav' => 'projects',
    'titleKey' => 'page.projects.title',
    'title' => 'プロジェクト状況 | KosenMap 管理',
    'h1Key' => 'page.projects.h1',
    'h1' => 'プロジェクト状況',
    'crumbs' => [
        ['key' => 'side.groupTeam', 'text' => 'チーム'],
        ['key' => 'page.projects.h1', 'text' => 'プロジェクト状況'],
    ],
];

$errors = [];
$notice = null;

if (($_SERVER['REQUEST_METHOD'] ?? '') === 'POST' && !km_csrf_verify()) {
    // 副作用を起こす前に弾く
    $errors[] = 'セッションの有効期限が切れています。ページを再読み込みしてからやり直してください。';
} elseif (($_SERVER['REQUEST_METHOD'] ?? '') === 'POST') {
    $action = (string) ($_POST['action'] ?? '');
    $title = (string) ($_POST['title'] ?? '');
    $status = (string) ($_POST['status'] ?? '');
    $progress = (int) ($_POST['progress'] ?? 0);
    $topic = (string) ($_POST['topic'] ?? '');
    $planRef = (string) ($_POST['plan_ref'] ?? '');
    $note = (string) ($_POST['note'] ?? '');
    $tab = (string) ($_POST['tab'] ?? '');
    $id = (int) ($_POST['id'] ?? 0);
    // 保存・削除のあとも、選んでいた分類・並び・タブのまま戻す(2026-11-07。タブは 2026-11-24)
    $backTab = (string) ($_POST['back_tab'] ?? '');
    $backTabOk = $backTab === KM_TASK_TAB_NONE || (static function (string $t): bool {
        try {
            km_task_tab_validate($t);
            return true;
        } catch (InvalidArgumentException) {
            return false;
        }
    })($backTab);
    $back = http_build_query(array_filter([
        'topic' => array_key_exists((string) ($_POST['back_topic'] ?? ''), KM_TASK_TOPICS) ? (string) $_POST['back_topic'] : '',
        'sort' => array_key_exists((string) ($_POST['back_sort'] ?? ''), KM_TASK_SORTS) ? (string) $_POST['back_sort'] : '',
        'tab' => $backTabOk ? $backTab : '',
    ], static fn (string $v): bool => $v !== ''));
    $backSuffix = $back === '' ? '' : '&' . $back;

    try {
        $pdo = km_db();

        if ($action === 'create') {
            // 補足(段の番号・メモ)を先に確かめる(タスクだけ入って補足が断られる、を起こさない)
            km_task_details_validate(trim($planRef), trim($note));
            km_task_tab_validate(trim($tab));
            $newId = km_tasks_create($pdo, $title, $status, $progress, $topic);
            km_task_details_set($pdo, $newId, $planRef, $note);
            km_task_tab_set($pdo, $newId, $tab);
            km_admin_log_record('content', 'task.create', $title);
            header('Location: ./projects.php?created=1' . $backSuffix, true, 302);
            exit;
        }
        if ($action === 'update') {
            km_task_details_validate(trim($planRef), trim($note));
            km_task_tab_validate(trim($tab));
            // 番号(#)の付け替え(2026-11-08)。空なら変えない。ほかの項目を書く前に確かめる(半分だけ直る、を起こさない)
            $newIdRaw = trim((string) ($_POST['new_id'] ?? ''));
            $newId = $id;
            if ($newIdRaw !== '') {
                if (preg_match('/^\d{1,7}$/', $newIdRaw) !== 1) {
                    throw new InvalidArgumentException('番号は 1〜' . KM_TASK_ID_MAX . ' の整数にしてください。');
                }
                $newId = (int) $newIdRaw;
                km_tasks_validate_new_id($newId);
                if ($newId !== $id && km_tasks_find($pdo, $newId) !== null) {
                    throw new InvalidArgumentException("番号 {$newId} はほかのタスクが使っています。");
                }
            }
            km_tasks_update($pdo, $id, $title, $status, $progress, $topic);
            km_task_details_set($pdo, $id, $planRef, $note);
            km_task_tab_set($pdo, $id, $tab);
            km_tasks_renumber($pdo, $id, $newId);
            km_admin_log_record('content', 'task.update', $newId !== $id ? "#{$id} → #{$newId} {$title}" : $title);
            header('Location: ./projects.php?updated=1' . $backSuffix, true, 302);
            exit;
        }
        if ($action === 'delete') {
            km_tasks_delete($pdo, $id);
            km_admin_log_record('content', 'task.delete', "#{$id}");
            header('Location: ./projects.php?deleted=1' . $backSuffix, true, 302);
            exit;
        }
    } catch (Throwable $exception) {
        error_log('projects.php ' . $action . ' failed: ' . $exception->getMessage());
        // 例外の文面をそのまま出さない(lib/user-error.php)。入力の検証だけはそのまま出る
        $errors[] = km_admin_error_message($exception, '保存できませんでした。');
    }
}

foreach (['created' => 'createdNotice', 'updated' => 'updatedNotice', 'deleted' => 'deletedNotice'] as $param => $key) {
    if (isset($_GET[$param])) {
        $notice = $key;
    }
}

// 分類で絞る(?topic=monitor。サービス監視の「今後の拡張」から来るときに使う)。知らない値は絞らない
$topicFilter = (string) ($_GET['topic'] ?? '');
if ($topicFilter !== '' && !array_key_exists($topicFilter, KM_TASK_TOPICS)) {
    $topicFilter = '';
}

// 並び(2026-11-07、利用者「番号順にソートできるように」。lib/tasks.php の km_tasks_sort)。知らない値は並べた順
$sort = (string) ($_GET['sort'] ?? '');
if (!array_key_exists($sort, KM_TASK_SORTS)) {
    $sort = '';
}

// タブ(2026-11-24、利用者「タブでまとめられるように」)。'' = すべて・'-' = タブなし・ほかはタブの名前。無いタブはすべてに戻す
$tabFilter = (string) ($_GET['tab'] ?? '');

$rows = [];
$tabList = [];
$untabbedCount = 0;
$allCount = 0;
$dbError = null;
try {
    $rows = km_tasks_all(km_db());
    if ($topicFilter !== '') {
        $rows = array_values(array_filter($rows, static fn (array $row): bool => (string) $row['topic'] === $topicFilter));
    }
    // タブの件数は分類で絞ったあとの数(画面に並ぶ数と合わせる)
    $tabList = km_tasks_tab_list($rows);
    $untabbedCount = count(km_tasks_filter_tab($rows, KM_TASK_TAB_NONE));
    $allCount = count($rows);
    if ($tabFilter !== '' && $tabFilter !== KM_TASK_TAB_NONE && !in_array($tabFilter, array_column($tabList, 'name'), true)) {
        $tabFilter = '';
    }
    $rows = km_tasks_sort(km_tasks_filter_tab($rows, $tabFilter), $sort);
} catch (Throwable $exception) {
    error_log('projects.php list failed: ' . $exception->getMessage());
    $dbError = $exception->getMessage();
}
// タブの行き先(分類と並びはそのまま)
$tabHref = static function (string $tab) use ($topicFilter, $sort): string {
    $query = http_build_query(array_filter(['topic' => $topicFilter, 'sort' => $sort, 'tab' => $tab], static fn (string $v): bool => $v !== ''));
    return './projects.php' . ($query === '' ? '' : '?' . $query);
};

// 状態の表示。日本語を原文として PHP 側に置き、辞書は対訳を持つだけ(他ページと同じ原則)。
$statusLabel = [
    'done' => '完了',
    'progress' => '進行中',
    'decision' => '要判断',
    'todo' => '未着手',
];

$statusBadge = [
    'done' => 'text-bg-success',
    'progress' => 'text-bg-info',
    'decision' => 'text-bg-warning',
    'todo' => 'text-bg-secondary',
];

require __DIR__ . '/_inc/partials/head.php';
require __DIR__ . '/_inc/partials/header.php';
require __DIR__ . '/_inc/partials/sidebar.php';
require __DIR__ . '/_inc/partials/page-header.php';
?>
        <!--begin::App Content-->
        <div class="app-content">
          <!--begin::Container-->
          <div class="container-fluid">
            <?php if ($notice !== null): ?>
              <div class="alert alert-success" role="alert" data-i18n="page.projects.<?= km_e($notice) ?>"></div>
            <?php endif; ?>
            <?php foreach ($errors as $error): ?>
              <div class="alert alert-danger" role="alert"><?= km_e($error) ?></div>
            <?php endforeach; ?>
            <?php if ($dbError !== null): ?>
              <div class="alert alert-warning" role="alert" data-i18n="page.projects.dbError">
                データベースに接続できないため、一覧を表示できません。
              </div>
            <?php endif; ?>

            <div class="alert alert-info d-flex align-items-start" role="alert">
              <i class="bi bi-info-circle-fill me-2 mt-1" aria-hidden="true"></i>
              <div data-i18n="page.projects.notice">
                KosenMap 全体の進捗です。カンバン画面と同じデータで、手元の道具(proj-tasks.ps1)からも読み書きできます。
              </div>
            </div>

            <!--begin::Card-->
            <div class="card">
              <div class="card-header d-flex flex-wrap align-items-center gap-2">
                <h3 class="card-title mb-0" data-i18n="page.projects.cardTitle">タスク一覧</h3>
                <form method="get" class="d-flex flex-wrap align-items-center gap-1 ms-sm-2">
                  <label class="fs-7 text-body-secondary" for="km-task-topic-filter" data-i18n="page.projects.fieldTopic">分類</label>
                  <select class="form-select form-select-sm w-auto" id="km-task-topic-filter" name="topic">
                    <option value="" data-i18n="page.projects.topicAll">すべて</option>
                    <?php foreach (KM_TASK_TOPICS as $value => $label): ?>
                      <?php if ($value === '') { continue; } ?>
                      <option value="<?= km_e($value) ?>"<?= $topicFilter === $value ? ' selected' : '' ?> data-i18n="page.projects.topic.<?= km_e($value) ?>"><?= km_e($label) ?></option>
                    <?php endforeach; ?>
                  </select>
                  <label class="fs-7 text-body-secondary ms-2" for="km-task-sort">並び</label>
                  <select class="form-select form-select-sm w-auto" id="km-task-sort" name="sort">
                    <?php foreach (KM_TASK_SORTS as $value => $label): ?>
                      <option value="<?= km_e($value) ?>"<?= $sort === $value ? ' selected' : '' ?>><?= km_e($label) ?></option>
                    <?php endforeach; ?>
                  </select>
                  <?php if ($tabFilter !== ''): ?>
                    <input type="hidden" name="tab" value="<?= km_e($tabFilter) ?>" />
                  <?php endif; ?>
                  <button type="submit" class="btn btn-sm btn-outline-secondary text-nowrap" data-i18n="page.projects.filter">絞り込む</button>
                </form>
                <div class="card-tools ms-auto">
                  <button type="button" class="btn btn-sm btn-primary" data-bs-toggle="modal" data-bs-target="#km-task-create">
                    <i class="bi bi-plus-lg me-1" aria-hidden="true"></i>
                    <span data-i18n="page.projects.add">タスクを追加</span>
                  </button>
                </div>
              </div>
              <!-- /.card-header -->
              <div class="card-body p-0">
                <?php // タブ(2026-11-24)。タブが 1 つも無ければ出さない(今までと同じ見た目) ?>
                <?php if ($tabList !== []): ?>
                  <ul class="nav nav-tabs px-3 pt-2 km-task-tabs" role="tablist">
                    <li class="nav-item">
                      <a class="nav-link<?= $tabFilter === '' ? ' active' : '' ?>" href="<?= km_e($tabHref('')) ?>"<?= $tabFilter === '' ? ' aria-current="page"' : '' ?>>
                        <span data-i18n="page.projects.tabAll">すべて</span>
                        <span class="badge text-bg-light border ms-1"><?= (int) $allCount ?></span>
                      </a>
                    </li>
                    <?php foreach ($tabList as $tabItem): ?>
                      <?php $isActive = $tabFilter === $tabItem['name']; ?>
                      <li class="nav-item">
                        <?php // タブの名前は利用者が入れた自由文なので data-i18n は付けない ?>
                        <a class="nav-link<?= $isActive ? ' active' : '' ?>" href="<?= km_e($tabHref($tabItem['name'])) ?>"<?= $isActive ? ' aria-current="page"' : '' ?>>
                          <i class="bi bi-folder2 me-1" aria-hidden="true"></i><?= km_e($tabItem['name']) ?>
                          <span class="badge text-bg-light border ms-1"><?= (int) $tabItem['count'] ?></span>
                        </a>
                      </li>
                    <?php endforeach; ?>
                    <?php if ($untabbedCount > 0 || $tabFilter === KM_TASK_TAB_NONE): ?>
                      <li class="nav-item">
                        <a class="nav-link<?= $tabFilter === KM_TASK_TAB_NONE ? ' active' : '' ?>" href="<?= km_e($tabHref(KM_TASK_TAB_NONE)) ?>"<?= $tabFilter === KM_TASK_TAB_NONE ? ' aria-current="page"' : '' ?>>
                          <span data-i18n="page.projects.tabNone">タブなし</span>
                          <span class="badge text-bg-light border ms-1"><?= (int) $untabbedCount ?></span>
                        </a>
                      </li>
                    <?php endif; ?>
                  </ul>
                <?php endif; ?>
                <div class="table-responsive">
                  <table class="table table-hover align-middle mb-0 km-table-cards">
                    <thead>
                      <tr>
                        <th scope="col" class="text-end">#</th>
                        <th scope="col" data-i18n="page.projects.colTask">タスク</th>
                        <th scope="col" data-i18n="page.projects.colStatus">状態</th>
                        <th scope="col" data-i18n="page.projects.fieldTopic">分類</th>
                        <th scope="col" class="km-col-progress" data-i18n="page.projects.colProgress">進捗</th>
                        <th scope="col" class="text-end" data-i18n="common.actions">操作</th>
                      </tr>
                    </thead>
                    <tbody>
                      <?php if ($rows === [] && $dbError === null): ?>
                        <tr>
                          <td colspan="6" class="text-center text-body-secondary py-5" data-i18n="page.projects.empty">
                            タスクがありません。「タスクを追加」から登録してください。
                          </td>
                        </tr>
                      <?php endif; ?>
                      <?php foreach ($rows as $row): ?>
                        <tr>
                          <?php // 利用者が入れた自由文なので data-i18n は付けず、そのまま出す
                                // (翻訳するのは状態ラベルだけ。timeline.php と同じ方針) ?>
                          <td class="text-end font-monospace text-body-secondary"><?= (int) $row['id'] ?></td>
                          <td class="km-card-wide">
                            <?php if ((string) $row['planRef'] !== ''): ?>
                              <span class="badge text-bg-light border font-monospace me-1"><?= km_e((string) $row['planRef']) ?></span>
                            <?php endif; ?>
                            <?= km_e((string) $row['title']) ?>
                            <?php // 「すべて」で見ているときは、どのタブのタスクかを添える ?>
                            <?php if ($tabFilter === '' && (string) ($row['tab'] ?? '') !== ''): ?>
                              <span class="badge text-bg-light border ms-1 fw-normal"><i class="bi bi-folder2 me-1" aria-hidden="true"></i><?= km_e((string) $row['tab']) ?></span>
                            <?php endif; ?>
                            <?php if ((string) $row['note'] !== ''): ?>
                              <div class="fs-7 text-body-secondary km-task-note"><?= nl2br(km_e((string) $row['note'])) ?></div>
                            <?php endif; ?>
                          </td>
                          <td>
                            <span
                              class="badge <?= km_e($statusBadge[$row['status']] ?? 'text-bg-secondary') ?>"
                              data-i18n="page.projects.status.<?= km_e((string) $row['status']) ?>"
                              ><?= km_e($statusLabel[$row['status']] ?? (string) $row['status']) ?></span
                            >
                          </td>
                          <td>
                            <?php if ((string) $row['topic'] !== ''): ?>
                              <span class="badge text-bg-light border" data-i18n="page.projects.topic.<?= km_e((string) $row['topic']) ?>"><?= km_e(KM_TASK_TOPICS[(string) $row['topic']] ?? (string) $row['topic']) ?></span>
                            <?php endif; ?>
                          </td>
                          <td>
                            <div class="d-flex align-items-center gap-2">
                              <span class="fs-7 text-body-secondary text-end km-task-percent"><?= (int) $row['progress'] ?>%</span>
                              <div class="progress km-progress-sm flex-grow-1" role="progressbar" aria-valuenow="<?= (int) $row['progress'] ?>" aria-valuemin="0" aria-valuemax="100">
                                <?php // 幅は動く値なので data 属性で渡し、下のスクリプトが style へ入れる ?>
                                <div class="progress-bar" data-km-progress="<?= (int) $row['progress'] ?>"></div>
                              </div>
                            </div>
                          </td>
                          <td class="text-end text-nowrap">
                            <button
                              type="button"
                              class="btn btn-sm btn-outline-secondary km-task-edit"
                              aria-label="「<?= km_e((string) $row['title']) ?>」を編集"
                              data-bs-toggle="modal"
                              data-bs-target="#km-task-edit"
                              data-km-task="<?= km_e((string) json_encode($row, JSON_UNESCAPED_UNICODE | JSON_THROW_ON_ERROR)) ?>"
                            >
                              <i class="bi bi-pencil" aria-hidden="true"></i>
                            </button>
                            <form method="post" class="d-inline km-task-delete-form">
                              <?= km_csrf_field() ?>
                              <input type="hidden" name="action" value="delete" />
                              <input type="hidden" name="back_topic" value="<?= km_e($topicFilter) ?>" />
                              <input type="hidden" name="back_sort" value="<?= km_e($sort) ?>" />
                              <input type="hidden" name="back_tab" value="<?= km_e($tabFilter) ?>" />
                              <input type="hidden" name="id" value="<?= (int) $row['id'] ?>" />
                              <button type="submit" class="btn btn-sm btn-outline-danger" aria-label="「<?= km_e((string) $row['title']) ?>」を削除">
                                <i class="bi bi-trash" aria-hidden="true"></i>
                              </button>
                            </form>
                          </td>
                        </tr>
                      <?php endforeach; ?>
                    </tbody>
                  </table>
                </div>
              </div>
              <!-- /.card-body -->
            </div>
            <!--end::Card-->
          </div>
          <!--end::Container-->
        </div>
        <!--end::App Content-->

        <?php
          // 追加と編集でほぼ同じフォームなので、1つの無名関数から2回出す。
          // 分類で絞っているときは、追加の既定もその分類にする
          $defaultTopic = $topicFilter;
          // タブで見ているときは、追加の既定もそのタブにする(「タブなし」で見ているときは空)
          $defaultTab = $tabFilter === KM_TASK_TAB_NONE ? '' : $tabFilter;
          $tabNames = array_column($tabList, 'name');
          $taskForm = static function (string $id, string $action, string $titleKey, string $titleText) use ($statusLabel, $defaultTopic, $topicFilter, $sort, $tabFilter, $defaultTab, $tabNames) {
              ?>
              <div class="modal fade" id="<?= km_e($id) ?>" tabindex="-1" aria-hidden="true">
                <div class="modal-dialog modal-dialog-centered">
                  <div class="modal-content">
                    <form method="post">
                      <?= km_csrf_field() ?>
                      <input type="hidden" name="action" value="<?= km_e($action) ?>" />
                      <input type="hidden" name="back_topic" value="<?= km_e($topicFilter) ?>" />
                      <input type="hidden" name="back_sort" value="<?= km_e($sort) ?>" />
                      <input type="hidden" name="back_tab" value="<?= km_e($tabFilter) ?>" />
                      <?php if ($action === 'update'): ?>
                        <input type="hidden" name="id" id="km-task-edit-id" value="" />
                      <?php endif; ?>
                      <div class="modal-header">
                        <h5 class="modal-title" data-i18n="<?= km_e($titleKey) ?>"><?= km_e($titleText) ?></h5>
                        <button type="button" class="btn-close" data-bs-dismiss="modal" aria-label="閉じる" data-i18n-attr="aria-label:common.close"></button>
                      </div>
                      <div class="modal-body">
                        <?php if ($action === 'update'): ?>
                          <?php // 番号(#)の付け替え(2026-11-08)。ほかのタスクが使っている番号は断る(lib/tasks.php の km_tasks_renumber) ?>
                          <div class="mb-3">
                            <label class="form-label" for="km-task-edit-new-id" data-i18n="page.projects.fieldNumber">番号(#)</label>
                            <input type="number" class="form-control font-monospace" id="km-task-edit-new-id" name="new_id" min="1" max="<?= KM_TASK_ID_MAX ?>" step="1" required />
                            <div class="form-text" data-i18n="page.projects.fieldNumberHelp">ほかのタスクが使っていない番号にできます。手元の道具(proj-tasks.ps1)の -Id もこの番号です。</div>
                          </div>
                        <?php endif; ?>
                        <div class="mb-3">
                          <label class="form-label" for="<?= km_e($id) ?>-title" data-i18n="page.projects.fieldTitle">タスク名</label>
                          <input type="text" class="form-control" id="<?= km_e($id) ?>-title" name="title" maxlength="255" required />
                        </div>
                        <div class="mb-3">
                          <label class="form-label" for="<?= km_e($id) ?>-status" data-i18n="page.projects.fieldStatus">状態</label>
                          <select class="form-select" id="<?= km_e($id) ?>-status" name="status">
                            <?php foreach ($statusLabel as $value => $label): ?>
                              <?php /* 足すときの初めは「未着手」(並びの先頭の「完了」にしない。段 53) */ ?>
                              <option value="<?= km_e($value) ?>"<?= $action === 'create' && $value === 'todo' ? ' selected' : '' ?> data-i18n="page.projects.status.<?= km_e($value) ?>"><?= km_e($label) ?></option>
                            <?php endforeach; ?>
                          </select>
                        </div>
                        <div class="mb-3">
                          <label class="form-label" for="<?= km_e($id) ?>-topic" data-i18n="page.projects.fieldTopic">分類</label>
                          <select class="form-select" id="<?= km_e($id) ?>-topic" name="topic">
                            <?php foreach (KM_TASK_TOPICS as $value => $label): ?>
                              <option value="<?= km_e($value) ?>"<?= $value === $defaultTopic ? ' selected' : '' ?> data-i18n="page.projects.topic.<?= km_e($value === '' ? 'none' : $value) ?>"><?= km_e($label) ?></option>
                            <?php endforeach; ?>
                          </select>
                        </div>
                        <div class="mb-3">
                          <?php // タブ(2026-11-24)。今あるタブの名前から選べ、新しい名前を打てば新しいタブになる ?>
                          <label class="form-label" for="<?= km_e($id) ?>-tab" data-i18n="page.projects.fieldTab">タブ(まとめる名前)</label>
                          <input type="text" class="form-control" id="<?= km_e($id) ?>-tab" name="tab" maxlength="<?= KM_TASK_TAB_MAX ?>" list="<?= km_e($id) ?>-tab-names" value="<?= km_e($action === 'create' ? $defaultTab : '') ?>" />
                          <datalist id="<?= km_e($id) ?>-tab-names">
                            <?php foreach ($tabNames as $tabName): ?>
                              <option value="<?= km_e($tabName) ?>"></option>
                            <?php endforeach; ?>
                          </datalist>
                          <div class="form-text" data-i18n="page.projects.fieldTabHelp">同じ名前のタスクが 1 つのタブにまとまります。空ならタブなし。</div>
                        </div>
                        <div class="mb-3">
                          <label class="form-label" for="<?= km_e($id) ?>-progress" data-i18n="page.projects.fieldProgress">進捗 (0〜100)</label>
                          <input type="number" class="form-control" id="<?= km_e($id) ?>-progress" name="progress" min="0" max="100" value="0" />
                        </div>
                        <div class="mb-3">
                          <label class="form-label" for="<?= km_e($id) ?>-plan-ref" data-i18n="page.projects.fieldPlanRef">段の番号(例: 段7-1)</label>
                          <input type="text" class="form-control" id="<?= km_e($id) ?>-plan-ref" name="plan_ref" maxlength="<?= KM_TASK_PLAN_REF_MAX ?>" />
                        </div>
                        <div class="mb-0">
                          <label class="form-label" for="<?= km_e($id) ?>-note" data-i18n="page.projects.fieldNote">メモ(どうするか・誰が)</label>
                          <textarea class="form-control" id="<?= km_e($id) ?>-note" name="note" rows="3" maxlength="<?= KM_TASK_NOTE_MAX ?>"></textarea>
                        </div>
                      </div>
                      <div class="modal-footer">
                        <button type="button" class="btn btn-outline-secondary" data-bs-dismiss="modal" data-i18n="common.cancel">キャンセル</button>
                        <button type="submit" class="btn btn-primary" data-i18n="common.save">保存</button>
                      </div>
                    </form>
                  </div>
                </div>
              </div>
              <?php
          };

          $taskForm('km-task-create', 'create', 'page.projects.add', 'タスクを追加');
          $taskForm('km-task-edit', 'update', 'page.projects.edit', 'タスクを編集');
        ?>

        <script<?= km_csp_nonce_attr() ?>>
          (() => {
            // 進捗バーの幅。style="…" は CSP で使えないので、JS から要素の style へ入れる
            document.querySelectorAll('[data-km-progress]').forEach((bar) => {
              bar.style.width = bar.dataset.kmProgress + '%';
            });

            document.querySelectorAll('.km-task-delete-form').forEach((form) => {
              form.addEventListener('submit', (event) => {
                if (!window.confirm(window.KmI18n ? window.KmI18n.t('page.projects.confirmDelete') : 'delete?')) {
                  event.preventDefault();
                }
              });
            });

            // 並びも分類も、選んだらすぐ読み直す(「絞り込む」を押しても同じ)
            ['km-task-sort', 'km-task-topic-filter'].forEach((id) => {
              document.getElementById(id)?.addEventListener('change', (event) => event.target.form.submit());
            });

            const editModal = document.getElementById('km-task-edit');
            editModal?.addEventListener('show.bs.modal', (event) => {
              let task = {};
              try {
                task = JSON.parse(event.relatedTarget?.getAttribute('data-km-task') ?? '{}');
              } catch {
                task = {};
              }
              document.getElementById('km-task-edit-id').value = task.id ?? '';
              document.getElementById('km-task-edit-new-id').value = task.id ?? '';
              document.getElementById('km-task-edit-title').value = task.title ?? '';
              document.getElementById('km-task-edit-status').value = task.status ?? 'todo';
              document.getElementById('km-task-edit-progress').value = task.progress ?? 0;
              document.getElementById('km-task-edit-topic').value = task.topic ?? '';
              document.getElementById('km-task-edit-plan-ref').value = task.planRef ?? '';
              document.getElementById('km-task-edit-note').value = task.note ?? '';
              document.getElementById('km-task-edit-tab').value = task.tab ?? '';
            });
          })();
        </script>
<?php require __DIR__ . '/_inc/partials/footer.php'; ?>
