<?php

declare(strict_types=1);

define('KM_ADMIN', true);
require __DIR__ . '/_inc/guard.php';
require_once dirname(__DIR__) . '/lib/db.php';
require_once dirname(__DIR__) . '/lib/admin-log.php';
require_once dirname(__DIR__) . '/lib/logto-management.php';
require_once dirname(__DIR__) . '/lib/staff-org.php';
require_once dirname(__DIR__) . '/lib/app-map.php';

/*
 * タイルの数値。取得できないものは「—」のままにして画面自体は必ず出す
 * (admin/map-settings.php の $dbError と同じ扱い)。
 * 監視対象サービス数は services.js が data-km-services-count へ書き込むのでここでは扱わない。
 */
// 「テーブル数」のタイルは 2026-11-02 に「教職員の申請(未処理)」へ替えた(運用で見て手が動く数にする)
$staffWaiting = null;
$eventCount = null;
$pdo = null;
try {
    $pdo = km_db();
    $staffWaiting = km_staff_requests_pending_count($pdo);
    $eventCount = km_admin_log_count_since($pdo, 1);
} catch (Throwable $exception) {
    error_log('admin/index.php tiles failed: ' . $exception->getMessage());
}

// Logto は DB とは別系統なので、片方が落ちてももう片方のタイルは出るように try を分ける。
$userCount = null;
try {
    $userCount = count(km_logto_users(100));
} catch (Throwable $exception) {
    error_log('admin/index.php user tile failed: ' . $exception->getMessage());
}

/*
 * アプリへ配っている地図の期限(2026-11-02)。以前ここにあった「次フェーズの作業」(km_tasks)は
 * プロジェクト状況・かんばんと同じものだったので外し、会期の前に見落とすと困る「配信の期限」を出す。
 * 期限が切れると来場者アプリは地図を消す(lib/app-map.php の km_app_map_release_status の注記)。
 */
$mapReleases = null;
$mapConfig = null;
try {
    $mapConfig = km_app_map_config();
    $mapReleases = km_app_map_release_status($mapConfig);
    foreach ($mapReleases as $i => $row) {
        $map = (array) ($mapConfig['maps'][$row['slug']] ?? []);
        $paused = km_app_map_is_paused($map);
        // 配った日 = 配信ファイルを書いた日(_inc/todo.php と同じ見方)。読めなければ線は出さず、字だけにする
        $publishedAt = km_app_map_release_file_info($mapConfig, $map)['modifiedAt'];
        $mapReleases[$i]['paused'] = $paused;
        $mapReleases[$i]['publishedAt'] = $publishedAt;
        $mapReleases[$i]['elapsed'] = km_app_map_release_elapsed_percent($publishedAt, $row['expiresAt']);
        $mapReleases[$i]['tone'] = $paused ? 'off' : ($row['unknown'] || $row['expired'] ? 'danger' : ($row['warn'] ? 'warn' : 'ok'));
    }
} catch (Throwable $exception) {
    $mapReleases = null;
    error_log('admin/index.php map releases failed: ' . $exception->getMessage());
}

/*
 * 地図のカードに出す 1 階の見取り図(2026-12-27)。学校の地図(kosen-main)を配っているときだけ。
 * 公開の地図と同じ、色分けした床を出す(URL の作り方は lib/map-data.php と同じ関数。色分けが無ければ線だけの床)。
 * 読めなくても期限の線は出す
 */
$mapPlanUrl = null;
if ($pdo !== null && in_array('kosen-main', array_column($mapReleases ?? [], 'slug'), true)) {
    try {
        require_once dirname(__DIR__) . '/lib/map-data.php';
        require_once dirname(__DIR__) . '/lib/map-floors.php';
        require_once dirname(__DIR__) . '/lib/area-paint.php';
        $planStatement = $pdo->prepare('SELECT svg_path FROM km_map_floors WHERE id = ?');
        $planStatement->execute([KM_MAP_FLOOR_INITIAL]);
        $planPath = $planStatement->fetchColumn();
        if (is_string($planPath) && $planPath !== '') {
            $planPlainUrl = km_map_floor_image_endpoint(KM_MAP_FLOOR_INITIAL, $planPath);
            $mapPlanUrl = km_area_paint_url(KM_MAP_FLOOR_INITIAL, $planPlainUrl, km_area_paint_records($pdo)[KM_MAP_FLOOR_INITIAL] ?? null) ?? $planPlainUrl;
        }
    } catch (Throwable $exception) {
        error_log('admin/index.php floor plan failed: ' . $exception->getMessage());
    }
}

/*
 * 「今やること」(2026-12-11、段 37-5 の A1。_inc/todo.php)。手を動かす用事だけを一番上に出す。
 * **書き込みの権限がある人にだけ**(承認・公開・配信は書き込みの scope が要る。押せない人に用事を並べない)。
 * 0 件のものは出さない。数え方は各画面と同じ関数
 */
require_once __DIR__ . '/_inc/todo.php';
$todo = null;
if (!empty($KM_ADMIN_CAN_WRITE)) {
    $todoFacts = km_admin_todo_collect($pdo, $mapConfig);
    $todo = ['items' => km_admin_todo_items($todoFacts), 'errors' => (int) $todoFacts['errors']];
}
$KM_PAGE = [
    'nav' => 'index',
    'titleKey' => 'page.index.title',
    'title' => 'ダッシュボード | KosenMap 管理',
    'h1Key' => 'page.index.h1',
    'h1' => 'ダッシュボード',
    'crumbs' => [
        ['key' => 'page.index.h1', 'text' => 'ダッシュボード'],
    ],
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
            <?php if ($todo !== null): ?>
            <!--begin::Todo(今やること。0 件のものは出さない・数字の箱はこの下)-->
            <div class="card mb-4 km-todo" data-km-todo-card>
              <div class="card-header">
                <h3 class="card-title">
                  <i class="bi bi-check2-square me-1" aria-hidden="true"></i>
                  <span data-i18n="page.index.todoTitle">今やること</span>
                </h3>
              </div>
              <?php if ($todo['items'] === []): ?>
              <div class="card-body py-2">
                <p class="text-body-secondary mb-0" data-i18n="page.index.todoNone">いま急ぎの用はありません。</p>
              </div>
              <?php else: ?>
              <div class="list-group list-group-flush">
                <?php foreach ($todo['items'] as $item): ?>
                <a href="<?= km_e($item['href']) ?>" class="list-group-item list-group-item-action d-flex align-items-center gap-2 flex-wrap" data-km-todo="<?= km_e($item['key']) ?>">
                  <i class="bi <?= km_e($item['icon']) ?> text-<?= km_e($item['tone']) ?>" aria-hidden="true"></i>
                  <span data-i18n="<?= km_e($item['labelKey']) ?>"><?= km_e($item['label']) ?></span>
                  <?php if ($item['detail'] !== ''): ?>
                  <span class="text-body-secondary fs-7"><?= km_e($item['detail']) ?></span>
                  <?php endif; ?>
                  <?php if ($item['steps'] !== []): ?>
                  <span class="text-body-secondary fs-7"><span data-i18n="page.index.todoSteps">手順</span> <?= km_e(implode('・', $item['steps'])) ?></span>
                  <?php endif; ?>
                  <?php if ($item['daysLeft'] !== null): ?>
                  <span class="text-body-secondary fs-7"><span data-i18n="page.index.mapLeft">あと</span> <?= (int) $item['daysLeft'] ?> <span data-i18n="page.index.mapDays">日</span></span>
                  <?php endif; ?>
                  <span class="flex-grow-1"></span>
                  <?php if ($item['count'] !== null): ?>
                  <span class="badge rounded-pill text-bg-<?= km_e($item['tone']) ?>"><?= (int) $item['count'] ?></span>
                  <?php endif; ?>
                  <i class="bi bi-chevron-right text-body-secondary" aria-hidden="true"></i>
                </a>
                <?php endforeach; ?>
              </div>
              <?php endif; ?>
              <?php if ($todo['errors'] > 0): ?>
              <div class="card-footer py-1 fs-7 text-body-secondary" data-i18n="page.index.todoError">一部の数を読めませんでした。</div>
              <?php endif; ?>
            </div>
            <!--end::Todo-->
            <?php endif; ?>

            <!--begin::Placeholder Notice-->
            <div class="alert alert-info d-flex align-items-start" role="alert">
              <i class="bi bi-info-circle-fill me-2 mt-1" aria-hidden="true"></i>
              <div>
                <strong data-i18n="common.noticeTitle">お知らせ</strong>
                <div data-i18n="common.placeholderNotice">
                  タイルの数値はすべて実データです(サービス数は死活監視、ユーザー数は Logto、
                  他は MariaDB から取得しています)。
                </div>
              </div>
            </div>
            <!--end::Placeholder Notice-->

            <?php /* 見るだけの数は色を付けない(km-tile)。色が付くのは手を動かす用事があるとき = 申請が 1 件以上のときだけ(2026-12-27) */ ?>
            <!--begin::Row-->
            <div class="row">
              <!--begin::Col-->
              <div class="col-lg-3 col-6">
                <!--begin::Small Box Widget 1-->
                <div class="small-box km-tile">
                  <div class="inner">
                    <!-- services.js が読み込み時に実際の件数を入れる。それまでは「まだ分からない」の線(違う数を一瞬見せない) -->
                    <h3 data-km-services-count>&mdash;</h3>
                    <p data-i18n="page.index.tileServices">監視対象サービス</p>
                  </div>
                  <i class="bi bi-hdd-network small-box-icon" aria-hidden="true"></i>
                  <a
                    href="./taskmgr.php?tab=services"
                    class="small-box-footer link-body-emphasis link-underline-opacity-0 link-underline-opacity-50-hover"
                  >
                    <span data-i18n="common.details">詳細</span>
                    <i class="bi bi-link-45deg"></i>
                  </a>
                </div>
                <!--end::Small Box Widget 1-->
              </div>
              <!--end::Col-->
              <!--begin::Col-->
              <div class="col-lg-3 col-6">
                <!--begin::Small Box Widget 2-->
                <div class="small-box km-tile">
                  <div class="inner">
                    <h3><?= $userCount === null ? '&mdash;' : (int) $userCount ?></h3>
                    <p data-i18n="page.index.tileUsers">登録ユーザー</p>
                  </div>
                  <i class="bi bi-people small-box-icon" aria-hidden="true"></i>
                  <a
                    href="./users.php"
                    class="small-box-footer link-body-emphasis link-underline-opacity-0 link-underline-opacity-50-hover"
                  >
                    <span data-i18n="common.details">詳細</span>
                    <i class="bi bi-link-45deg"></i>
                  </a>
                </div>
                <!--end::Small Box Widget 2-->
              </div>
              <!--end::Col-->
              <!--begin::Col-->
              <div class="col-lg-3 col-6">
                <!--begin::Small Box Widget 3-->
                <div class="small-box <?= (int) $staffWaiting > 0 ? 'text-bg-warning' : 'km-tile' ?>">
                  <div class="inner">
                    <h3><?= $staffWaiting === null ? '&mdash;' : (int) $staffWaiting ?></h3>
                    <p data-i18n="page.index.tileStaff">教職員の申請(未処理)</p>
                  </div>
                  <i class="bi bi-person-badge small-box-icon" aria-hidden="true"></i>
                  <a
                    href="./staff-requests.php"
                    class="small-box-footer <?= (int) $staffWaiting > 0 ? 'link-dark' : 'link-body-emphasis' ?> link-underline-opacity-0 link-underline-opacity-50-hover"
                  >
                    <span data-i18n="common.details">詳細</span>
                    <i class="bi bi-link-45deg"></i>
                  </a>
                </div>
                <!--end::Small Box Widget 3-->
              </div>
              <!--end::Col-->
              <!--begin::Col-->
              <div class="col-lg-3 col-6">
                <!--begin::Small Box Widget 4-->
                <div class="small-box km-tile">
                  <div class="inner">
                    <h3><?= $eventCount === null ? '&mdash;' : (int) $eventCount ?></h3>
                    <p data-i18n="page.index.tileEvents">24時間の操作</p>
                  </div>
                  <i class="bi bi-clock-history small-box-icon" aria-hidden="true"></i>
                  <a
                    href="./timeline.php"
                    class="small-box-footer link-body-emphasis link-underline-opacity-0 link-underline-opacity-50-hover"
                  >
                    <span data-i18n="common.details">詳細</span>
                    <i class="bi bi-link-45deg"></i>
                  </a>
                </div>
                <!--end::Small Box Widget 4-->
              </div>
              <!--end::Col-->
            </div>
            <!--end::Row-->

            <!--begin::Row-->
            <div class="row">
              <div class="col-12">
                <!--begin::Card-->
                <div class="card mb-4">
                  <div class="card-header">
                    <h3 class="card-title" data-i18n="page.index.servicesTitle">サービス一覧</h3>
                    <div class="card-tools">
                      <button
                        type="button"
                        class="btn btn-tool"
                        data-lte-toggle="card-collapse"
                        aria-label="カードを折りたたむ"
                        data-i18n-attr="aria-label:a11y.collapseCard"
                      >
                        <i data-lte-icon="expand" class="bi bi-plus-lg"></i>
                        <i data-lte-icon="collapse" class="bi bi-dash-lg"></i>
                      </button>
                    </div>
                  </div>
                  <!-- /.card-header -->
                  <div class="card-body">
                    <!-- services.js が生成する。言語切り替え時は作り直される -->
                    <div class="row" data-km-services="compact"></div>
                  </div>
                  <!-- /.card-body -->
                </div>
                <!--end::Card-->
              </div>
            </div>
            <!--end::Row-->

            <!--begin::Row-->
            <div class="row">
              <div class="col-12">
                <!--begin::Card-->
                <div class="card">
                  <div class="card-header d-flex align-items-center">
                    <h3 class="card-title" data-i18n="page.index.mapTitle">アプリへ配っている地図</h3>
                    <div class="ms-auto">
                      <a href="./map-publish.php" class="btn btn-sm btn-outline-secondary" data-i18n="side.mapPublish">地図の配信</a>
                    </div>
                  </div>
                  <!-- /.card-header -->
                  <div class="card-body p-0">
                    <?php if ($mapReleases === null): ?>
                      <p class="text-body-secondary m-3" data-i18n="page.index.mapError">配信の設定を読み込めませんでした。</p>
                    <?php elseif ($mapReleases === []): ?>
                      <p class="text-body-secondary m-3" data-i18n="page.index.mapEmpty">いま配っている地図はありません。</p>
                    <?php else: ?>
                    <?php
                    /*
                     * 配った日から期限までの 1 本の線(2026-12-27)。色の付いた所が残りの日数、丸が今日。
                     * 位置は SVG の属性(x1 / cx)で書く(CSP で style 属性が使えないため)。
                     * 日付と「あと何日」は字でも出すので、線は読み上げない(aria-hidden)
                     */
                    ?>
                    <div class="km-map-card<?= $mapPlanUrl !== null ? ' km-map-card-plan' : '' ?>">
                      <ul class="km-map-releases">
                        <?php foreach ($mapReleases as $row): ?>
                        <li data-km-map-release="<?= km_e($row['tone']) ?>">
                          <div class="d-flex align-items-center gap-2 flex-wrap">
                            <code><?= km_e($row['slug']) ?></code>
                            <span class="text-body-secondary fs-7"><span data-i18n="page.index.mapRevision">版</span> <?= (int) $row['revision'] ?></span>
                            <span class="flex-grow-1"></span>
                            <?php if ($row['paused']): ?>
                              <span class="badge text-bg-secondary" data-i18n="page.index.mapPaused">停止中</span>
                            <?php elseif ($row['unknown']): ?>
                              <span class="badge text-bg-danger" data-i18n="page.index.mapUnknown">期限が読めません</span>
                            <?php elseif ($row['expired']): ?>
                              <span class="badge text-bg-danger" data-i18n="page.index.mapExpired">期限切れ</span>
                            <?php else: ?>
                              <span class="<?= $row['warn'] ? 'badge text-bg-warning' : 'km-map-left' ?>"><span data-i18n="page.index.mapLeft">あと</span> <?= (int) $row['daysLeft'] ?> <span data-i18n="page.index.mapDays">日</span></span>
                            <?php endif; ?>
                          </div>
                          <?php if ($row['elapsed'] !== null): ?>
                          <svg class="km-map-line km-map-line-<?= km_e($row['tone']) ?>" height="36" aria-hidden="true" focusable="false">
                            <line class="km-map-line-track" x1="0" x2="100%" y1="26" y2="26" />
                            <circle class="km-map-line-start" cx="0" cy="26" r="4" />
                            <?php if (!$row['expired']): ?>
                            <line class="km-map-line-rest" x1="<?= $row['elapsed'] ?>%" x2="100%" y1="26" y2="26" />
                            <?php endif; ?>
                            <circle class="km-map-line-end" cx="100%" cy="26" r="6" />
                            <?php if (!$row['expired']): ?>
                            <circle class="km-map-line-now" cx="<?= $row['elapsed'] ?>%" cy="26" r="8" />
                            <text class="km-map-line-text" x="<?= $row['elapsed'] ?>%" y="12" text-anchor="<?= $row['elapsed'] < 8 ? 'start' : ($row['elapsed'] > 92 ? 'end' : 'middle') ?>" data-i18n="page.index.mapToday">今日</text>
                            <?php endif; ?>
                          </svg>
                          <?php endif; ?>
                          <div class="d-flex justify-content-between gap-3 flex-wrap text-body-secondary fs-7">
                            <?php if ($row['publishedAt'] !== null): ?>
                            <span><span data-i18n="page.index.mapPublished">配った日</span> <?= km_e((new DateTimeImmutable($row['publishedAt']))->format('Y-m-d')) ?></span>
                            <?php endif; ?>
                            <?php if ($row['expiresAt'] !== null): ?>
                            <span class="ms-auto"><span data-i18n="page.index.mapExpires">期限</span> <?= km_e((new DateTimeImmutable($row['expiresAt']))->format('Y-m-d H:i')) ?></span>
                            <?php endif; ?>
                          </div>
                        </li>
                        <?php endforeach; ?>
                      </ul>
                      <?php /* 狭い画面では期限を先に読めるよう、見取り図は後ろ。広い画面では CSS で左に並べる */ ?>
                      <?php if ($mapPlanUrl !== null): ?>
                      <img class="km-map-plan" src="<?= km_e($mapPlanUrl) ?>" width="1600" height="1200" loading="lazy" alt="1 階の見取り図" data-i18n-attr="alt:page.index.mapPlanAlt" />
                      <?php endif; ?>
                    </div>
                    <?php endif; ?>
                  </div>                  <!-- /.card-body -->
                </div>
                <!--end::Card-->
              </div>
            </div>
            <!--end::Row-->
          </div>
          <!--end::Container-->
        </div>
        <!--end::App Content-->

<?php require __DIR__ . '/_inc/partials/footer.php'; ?>