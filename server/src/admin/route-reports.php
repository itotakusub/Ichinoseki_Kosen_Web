<?php

declare(strict_types=1);

/**
 * おかしい経路の報告(2026-12-10、段 36-1。利用者の指示「ルートがおかしいところを報告できるようにしてください」)。
 *
 * 送るのは管理者だけ(公開の地図の「🧪 経路のデバッグ」・管理アプリの経路のデバッグ。口は api/route-report.php)。
 * ここで読んで、地図で開いて確かめ、直したら「済み」にする。**消さない**(済みは「済み」の一覧に残る)。
 * 中身は lib/route-reports.php(表 km_route_reports)。変更は POST だけ。
 */

define('KM_ADMIN', true);
require __DIR__ . '/_inc/guard.php';
require_once dirname(__DIR__) . '/lib/db.php';
require_once dirname(__DIR__) . '/lib/route-reports.php';
require_once dirname(__DIR__) . '/lib/admin-log.php';
require_once dirname(__DIR__) . '/lib/site.php';

$KM_PAGE = [
    'nav' => 'routeReports',
    'titleKey' => 'page.routeReports.title',
    'title' => '経路の報告 | KosenMap 管理',
    'h1Key' => 'page.routeReports.h1',
    'h1' => '経路の報告',
    'crumbs' => [
        ['key' => 'page.routeReports.h1', 'text' => '経路の報告'],
    ],
];

$errors = [];
$status = in_array($_GET['status'] ?? '', ['open', 'done', 'all'], true) ? (string) $_GET['status'] : 'open';

if (($_SERVER['REQUEST_METHOD'] ?? '') === 'POST' && !km_csrf_verify()) {
    $errors[] = 'セッションの有効期限が切れています。ページを再読み込みしてからやり直してください。';
} elseif (($_SERVER['REQUEST_METHOD'] ?? '') === 'POST') {
    $action = (string) ($_POST['action'] ?? '');
    $id = (int) ($_POST['id'] ?? 0);
    try {
        if (!in_array($action, ['done', 'reopen'], true) || $id <= 0) {
            throw new InvalidArgumentException('操作の指定が不正です。');
        }
        $changed = km_route_reports_set_status(km_db(), $id, $action === 'done', (string) ($KM_USER['sub'] ?? ''));
        if ($changed) {
            // 記録の名前は文字列のまま書く(check.php の admin-log が「記録していない文言」を探すため)
            match ($action) {
                'done' => km_admin_log_record('content', 'route.report_done', '#' . $id),
                'reopen' => km_admin_log_record('content', 'route.report_reopen', '#' . $id),
            };
        }
        header('Location: ./route-reports.php?status=' . rawurlencode($status), true, 302);
        exit;
    } catch (Throwable $exception) {
        error_log('route-reports.php ' . $action . ' failed: ' . $exception->getMessage());
        $errors[] = km_admin_error_message($exception, '処理できませんでした。');
    }
}

$rows = [];
$counts = ['open' => 0, 'done' => 0];
$names = [];
$dbError = null;
try {
    $pdo = km_db();
    $rows = km_route_reports_list($pdo, $status);
    $counts = km_route_reports_counts($pdo);
    $ids = [];
    foreach ($rows as $row) {
        $ids[] = (string) $row['fromId'];
        $ids[] = (string) $row['toId'];
        foreach ($row['vias'] as $via) {
            $ids[] = (string) $via;
        }
    }
    $names = km_route_reports_node_names($pdo, array_values(array_unique($ids)));
} catch (Throwable $exception) {
    error_log('route-reports.php list failed: ' . $exception->getMessage());
    $dbError = true;
}

// 送った人の表示名(Logto。引けなければ sub の頭だけ)。同じ人は 1 回だけ引く
$reporterNames = [];
foreach ($rows as $row) {
    $sub = (string) $row['reporterSub'];
    if (isset($reporterNames[$sub])) {
        continue;
    }
    $name = null;
    try {
        require_once dirname(__DIR__) . '/lib/logto-management.php';
        $name = km_logto_user_display_name($sub);
    } catch (Throwable $exception) {
        error_log('route-reports.php reporter name: ' . $exception->getMessage());
    }
    $reporterNames[$sub] = $name !== null && $name !== '' ? $name : substr($sub, 0, 8) . '…';
}

$nodeLabel = static function (string $id) use ($names): string {
    if (isset($names[$id])) {
        return '[' . $names[$id]['floor'] . '] ' . $names[$id]['name'];
    }
    return $id;
};
$mapUrl = static function (array $row) use ($names): ?string {
    $from = $names[(string) $row['fromId']]['webId'] ?? null;
    $to = $names[(string) $row['toId']]['webId'] ?? null;
    if ($from === null || $to === null || strlen($from) !== 32 || strlen($to) !== 32) {
        return null;
    }
    return km_site_url(null, '/?from=' . rawurlencode($from) . '&to=' . rawurlencode($to));
};

require __DIR__ . '/_inc/partials/head.php';
require __DIR__ . '/_inc/partials/header.php';
require __DIR__ . '/_inc/partials/sidebar.php';
require __DIR__ . '/_inc/partials/page-header.php';
?>
        <div class="app-content">
          <div class="container-fluid">
            <?php foreach ($errors as $error): ?>
              <div class="alert alert-danger" role="alert"><?= km_e($error) ?></div>
            <?php endforeach; ?>
            <?php if ($dbError !== null): ?>
              <div class="alert alert-warning" role="alert">データベースに接続できないため、一覧を表示できません。</div>
            <?php endif; ?>

            <div class="alert alert-info d-flex align-items-start" role="alert">
              <i class="bi bi-info-circle-fill me-2 mt-1" aria-hidden="true"></i>
              <div>
                公開の地図に管理者でログインすると、左下の「メニュー」に「デバッグ」が出ます(位置ノードを全て繋ぐ・経路の報告)。管理アプリは表示調整の「経路のデバッグ」から送れます。
                直したら「済み」にしてください(消しません)。「地図で開く」は同じ出発地・目的地で今の経路を出します。
              </div>
            </div>

            <ul class="nav nav-pills mb-3">
              <?php foreach (['open' => '未処理', 'done' => '済み', 'all' => 'すべて'] as $key => $label): ?>
                <li class="nav-item">
                  <a class="nav-link<?= $status === $key ? ' active' : '' ?>" href="./route-reports.php?status=<?= km_e($key) ?>"<?= $status === $key ? ' aria-current="page"' : '' ?>>
                    <?= km_e($label) ?>
                    <?php if ($key !== 'all'): ?><span class="badge text-bg-light ms-1"><?= (int) $counts[$key] ?></span><?php endif; ?>
                  </a>
                </li>
              <?php endforeach; ?>
            </ul>

            <div class="card">
              <div class="card-body p-0">
                <div class="table-responsive">
                  <table class="table table-hover align-middle mb-0 km-table-cards">
                    <thead>
                      <tr>
                        <th scope="col">#</th>
                        <th scope="col">日時</th>
                        <th scope="col">出発 → 目的</th>
                        <th scope="col">理由</th>
                        <th scope="col">一言</th>
                        <th scope="col">送った人</th>
                        <th scope="col" class="text-end">操作</th>
                      </tr>
                    </thead>
                    <tbody>
                      <?php if ($rows === [] && $dbError === null): ?>
                        <tr><td colspan="7" class="text-center text-body-secondary py-5">報告はありません。</td></tr>
                      <?php endif; ?>
                      <?php foreach ($rows as $row): ?>
                        <?php $url = $mapUrl($row); ?>
                        <tr>
                          <td class="text-nowrap"><?= (int) $row['id'] ?></td>
                          <td class="text-nowrap small">
                            <?= km_e(date('Y-m-d H:i', (int) $row['createdAtEpoch'])) ?>
                            <div class="text-body-secondary"><?= $row['platform'] === 'app' ? 'アプリ' : 'Web' ?></div>
                          </td>
                          <td class="km-card-wide">
                            <div class="fw-semibold"><?= km_e($nodeLabel((string) $row['fromId'])) ?> → <?= km_e($nodeLabel((string) $row['toId'])) ?></div>
                            <?php if ($row['vias'] !== []): ?>
                              <div class="small text-body-secondary">経由: <?= km_e(implode('・', array_map($nodeLabel, array_map('strval', $row['vias'])))) ?></div>
                            <?php endif; ?>
                            <div class="small text-body-secondary">
                              長さ <?= km_e((string) round((float) $row['length'])) ?> ・ 点 <?= count($row['path']) ?> 個
                              <?php if ((string) $row['mapSig'] !== ''): ?> ・ <code><?= km_e((string) $row['mapSig']) ?></code><?php endif; ?>
                            </div>
                          </td>
                          <td class="small">
                            <?php foreach ($row['flags'] as $flag): ?>
                              <span class="badge text-bg-warning"><?= km_e(KM_ROUTE_REPORT_FLAG_LABELS[$flag] ?? $flag) ?></span>
                            <?php endforeach; ?>
                          </td>
                          <?php // 管理者が書いた自由文なので data-i18n は付けずにそのまま出す ?>
                          <td class="small"><?= nl2br(km_e((string) $row['note'])) ?></td>
                          <td class="small"><?= km_e($reporterNames[(string) $row['reporterSub']] ?? '') ?></td>
                          <td class="text-end text-nowrap km-card-wide">
                            <?php if ($url !== null): ?>
                              <a class="btn btn-sm btn-outline-primary" href="<?= km_e($url) ?>" target="_blank" rel="noopener">地図で開く</a>
                            <?php endif; ?>
                            <form method="post" class="d-inline">
                              <?= km_csrf_field() ?>
                              <input type="hidden" name="id" value="<?= (int) $row['id'] ?>">
                              <?php if ($row['status'] === 'done'): ?>
                                <input type="hidden" name="action" value="reopen">
                                <button type="submit" class="btn btn-sm btn-outline-secondary">未処理に戻す</button>
                              <?php else: ?>
                                <input type="hidden" name="action" value="done">
                                <button type="submit" class="btn btn-sm btn-success">済みにする</button>
                              <?php endif; ?>
                            </form>
                          </td>
                        </tr>
                      <?php endforeach; ?>
                    </tbody>
                  </table>
                </div>
              </div>
            </div>
          </div>
        </div>
<?php require __DIR__ . '/_inc/partials/footer.php'; ?>
