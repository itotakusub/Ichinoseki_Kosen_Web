<?php

declare(strict_types=1);

define('KM_ADMIN', true);
require __DIR__ . '/_inc/guard.php';
require_once dirname(__DIR__) . '/lib/apk-inbox.php';
require_once dirname(__DIR__) . '/lib/admin-log.php';
require_once dirname(__DIR__) . '/lib/user-error.php';

/**
 * アプリの受け箱(2026-10-09。lib/apk-inbox.php)。メールの URL(?t=印)から開き、「公開する」を押す。
 *
 * **開いただけでは公開しない**(Gmail などがリンクを先に読みに行くので。利用者の決定)。
 * 公開・取り消し・前の版に戻すは、管理者のサインインと CSRF つきの POST だけ。
 * 印は URL に載るので、nginx はこのページのクエリをログに残さない(km_no_query)。
 *
 * 2026-12-18(段 45): 「アプリの配布」(downloads.php)と同じタブ・流れの 1 行を頭に出し、英語の辞書を付けた
 * (page.apkInbox.*)。ページの URL と POST は変えていない(メールの URL がそのまま使える)。
 */

$KM_PAGE = [
    'nav' => 'downloads',
    'titleKey' => 'page.apkInbox.title',
    'title' => 'アプリの受け箱 | KosenMap 管理',
    'h1Key' => 'page.apkInbox.h1',
    'h1' => 'アプリの受け箱',
    'crumbs' => [
        ['key' => 'page.downloads.h1', 'text' => 'アプリの配布'],
        ['key' => 'page.apkInbox.h1', 'text' => 'アプリの受け箱'],
    ],
];

$errors = [];
$notice = null;
$selected = null;
$recent = [];
$pdo = null;
$by = $KM_USER['name'] ?? null;

try {
    $pdo = km_db();
    if (($_SERVER['REQUEST_METHOD'] ?? '') === 'POST') {
        $id = (int) ($_POST['id'] ?? 0);
        $action = (string) ($_POST['action'] ?? '');
        if (!km_csrf_verify()) {
            $errors[] = 'セッションの有効期限が切れています。ページを再読み込みしてからやり直してください。';
        } elseif ($action === 'auto_publish') {
            // 自動で公開するかの切り替え(2026-11-02)。届けには触らない
            $enabled = ($_POST['enabled'] ?? '') === '1';
            km_apk_inbox_set_auto_publish($pdo, $enabled);
            km_admin_log_record('content', 'apk.auto_publish', $enabled ? 'on' : 'off');
            header('Location: ./apk-inbox.php?done=' . ($enabled ? 'auto_on' : 'auto_off'), true, 302);
            exit;
        } else {
            try {
                if ($action === 'publish') {
                    km_apk_inbox_publish($pdo, $id, $by);
                    km_admin_log_record('content', 'apk.publish', '#' . $id);
                } elseif ($action === 'cancel') {
                    km_apk_inbox_cancel($pdo, $id, $by);
                    km_admin_log_record('content', 'apk.cancel', '#' . $id);
                } elseif ($action === 'rollback') {
                    km_apk_inbox_rollback($pdo, $id, $by);
                    km_admin_log_record('content', 'apk.rollback', '#' . $id);
                } else {
                    throw new InvalidArgumentException('知らない操作です。');
                }
                header('Location: ./apk-inbox.php?id=' . $id . '&done=' . rawurlencode($action), true, 302);
                exit;
            } catch (Throwable $exception) {
                error_log('apk-inbox.php ' . $action . ' failed: ' . $exception->getMessage());
                $errors[] = km_admin_error_message($exception, '操作できませんでした。');
            }
        }
        $selected = km_apk_inbox_find($pdo, $id);
    } elseif (isset($_GET['t'])) {
        $selected = km_apk_inbox_find_by_token($pdo, (string) $_GET['t']);
        if ($selected === null) {
            $errors[] = 'この URL の届けが見つかりません(古い URL か、打ち間違い)。下の一覧から選んでください。';
        }
    } elseif (isset($_GET['id'])) {
        $selected = km_apk_inbox_find($pdo, (int) $_GET['id']);
    }
    $recent = km_apk_inbox_recent($pdo, 10);
    if ($selected === null && $recent !== []) {
        $selected = $recent[0];
    }
} catch (Throwable $exception) {
    error_log('apk-inbox.php failed: ' . $exception->getMessage());
    $errors[] = 'データベースに接続できないため、受け箱を読み込めません。';
}

$done = (string) ($_GET['done'] ?? '');
// 知らせの文(鍵は page.apkInbox.notice.<done>。知らない done は出さない)
$notices = [
    'publish' => '公開しました。アプリの自動更新が次に確かめたときから届きます。',
    'cancel' => '取り消しました(受け箱から消しました)。',
    'rollback' => '前の版に戻しました。',
    'auto_on' => '検めに通った届けを、届いたときに自動で公開します。',
    'auto_off' => '自動で公開しません。届いたらメールの URL から「公開する」を押してください。',
];
$notice = $notices[$done] ?? null;
$autoPublish = $pdo !== null && km_apk_inbox_auto_publish_enabled($pdo);

/** @return array{0:string, 1:string, 2:string} 文・色・辞書の鍵 */
$statusLabel = static fn (string $s): array => [
    'waiting' => ['公開を待っています', 'text-bg-warning', 'page.apkInbox.status.waiting'],
    'published' => ['公開しました', 'text-bg-success', 'page.apkInbox.status.published'],
    'cancelled' => ['取り消しました', 'text-bg-secondary', 'page.apkInbox.status.cancelled'],
    'expired' => ['期限切れ', 'text-bg-secondary', 'page.apkInbox.status.expired'],
    'rolledback' => ['前の版に戻しました', 'text-bg-info', 'page.apkInbox.status.rolledback'],
    'rejected' => ['検めに通りません(公開できません)', 'text-bg-danger', 'page.apkInbox.status.rejected'],
][$s] ?? [$s, 'text-bg-secondary', ''];
/** @return array{0:string, 1:string} 文・辞書の鍵 */
$slugLabel = static fn (string $slug): array => $slug === 'apk' ? ['一般用', 'page.apkInbox.slugVisitor'] : ['管理用', 'page.apkInbox.slugAdmin'];
/** 状態のバッジ(知らない状態は鍵を付けない) */
$statusBadge = static function (string $status) use ($statusLabel): string {
    [$text, $badge, $key] = $statusLabel($status);
    $i18n = $key === '' ? '' : ' data-i18n="' . km_e($key) . '"';
    return '<span class="badge ' . km_e($badge) . '"' . $i18n . '>' . km_e($text) . '</span>';
};

require __DIR__ . '/_inc/partials/head.php';
require __DIR__ . '/_inc/partials/header.php';
require __DIR__ . '/_inc/partials/sidebar.php';
require __DIR__ . '/_inc/partials/page-header.php';
?>
        <!--begin::App Content-->
        <div class="app-content">
          <div class="container-fluid">
            <?php
              // タブ(配布中のアプリ / 受け箱)と、地図とアプリの流れの 1 行(2026-12-18、段 45)
              $kmAppTab = 'inbox';
              require __DIR__ . '/_inc/partials/app-tabs.php';
            ?>
            <?php foreach ($errors as $message): ?>
              <div class="alert alert-danger" role="alert"><?= km_e($message) ?></div>
            <?php endforeach; ?>
            <?php if ($notice !== null): ?>
              <div class="alert alert-success" role="alert" data-i18n="page.apkInbox.notice.<?= km_e($done) ?>"><?= km_e($notice) ?></div>
            <?php endif; ?>

            <div class="alert alert-info d-flex align-items-start fs-7" role="alert">
              <i class="bi bi-info-circle-fill me-2 mt-1" aria-hidden="true"></i>
              <div>
                <span data-i18n="page.apkInbox.howItWorks">PC が GitHub の非公開リポジトリに置いた APK を、サーバーが 5 分ごとに取りに行き、ここへ入れます(サーバーに外から APK を受け取る口はありません)。</span>
                <?php if ($autoPublish): ?>
                  <strong data-i18n="page.apkInbox.autoOnStrong">検め(署名が今と同じ鍵・版が上がる・パッケージ名)にすべて通った届けは、届いたときに自動で公開します。</strong>
                  <span data-i18n="page.apkInbox.rollbackDaysBefore">問題のある版は、公開から</span> <?= (int) KM_APK_INBOX_KEEP_DAYS ?> <span data-i18n="page.apkInbox.rollbackDaysAfter">日まで「前の版に戻す」で戻せます。</span>
                <?php else: ?>
                  <strong data-i18n="page.apkInbox.autoOffStrong">開いただけでは公開しません。</strong>
                  <span data-i18n="page.apkInbox.autoOffHint">版・署名の検めを見て「公開する」を押してください。覚えのない届けは「取り消す」。</span>
                <?php endif; ?>
              </div>
            </div>

            <?php if ($pdo !== null): ?>
              <?php // 自動で公開するかの切り替え(2026-11-02、利用者「版の更新が面倒くさいので、簡単に」) ?>
              <form method="post" class="card mb-4">
                <div class="card-body d-flex flex-wrap align-items-center gap-2">
                  <?= km_csrf_field() ?>
                  <input type="hidden" name="action" value="auto_publish" />
                  <span>
                    <span data-i18n="page.apkInbox.autoLabel">自動で公開:</span>
                    <?php if ($autoPublish): ?>
                      <span class="badge text-bg-success" data-i18n="page.apkInbox.autoYes">する</span>
                    <?php else: ?>
                      <span class="badge text-bg-secondary" data-i18n="page.apkInbox.autoNo">しない(押して公開)</span>
                    <?php endif; ?>
                  </span>
                  <button type="submit" name="enabled" value="<?= $autoPublish ? '0' : '1' ?>" class="btn btn-sm btn-outline-secondary ms-auto" data-km-confirm="<?= $autoPublish ? '自動で公開をやめますか?(届いた版は、この画面で「公開する」を押すまで配られません)' : '自動で公開しますか?(検めに通った版は、届いたらすぐ全員に配られます)' ?>" data-km-confirm-i18n="<?= $autoPublish ? 'page.apkInbox.confirmAutoOff' : 'page.apkInbox.confirmAutoOn' ?>" data-i18n="<?= $autoPublish ? 'page.apkInbox.autoTurnOff' : 'page.apkInbox.autoTurnOn' ?>">
                    <?= $autoPublish ? '自動で公開しない(押して公開する)' : '自動で公開する' ?>
                  </button>
                </div>
              </form>
            <?php endif; ?>

            <?php if ($selected !== null): ?>
              <div class="card mb-4">
                <div class="card-header d-flex flex-wrap align-items-center gap-2">
                  <h3 class="card-title mb-0">
                    <span data-i18n="page.apkInbox.item">届け</span> #<?= (int) $selected['id'] ?>(<span data-i18n="page.appFlow.ver">版</span> <?= km_e((string) ($selected['version_label'] ?? '?')) ?>)
                  </h3>
                  <?= $statusBadge((string) $selected['status']) ?>
                  <span class="text-body-secondary fs-7 ms-auto">
                    <span data-i18n="page.apkInbox.arrived">届いた</span> <?= km_e(date('Y-m-d H:i', (int) strtotime((string) $selected['created_at']))) ?>
                    <?php if ($selected['status'] === 'waiting'): ?>
                      ・<?= km_e(date('Y-m-d H:i', (int) strtotime((string) $selected['expires_at']))) ?> <span data-i18n="page.apkInbox.until">まで</span>
                    <?php endif; ?>
                    <?php if ($selected['decided_by'] !== null): ?>
                      ・<?= km_e((string) $selected['decided_by']) ?>(<?= km_e(date('Y-m-d H:i', (int) strtotime((string) $selected['decided_at']))) ?>)
                    <?php endif; ?>
                  </span>
                </div>
                <div class="card-body p-0 table-responsive">
                  <table class="table table-sm mb-0 text-nowrap km-table-cards">
                    <thead>
                      <tr>
                        <th data-i18n="page.apkInbox.colSlot">枠</th>
                        <th data-i18n="page.apkInbox.colVersion">版番号(今 → 届いた)</th>
                        <th data-i18n="page.apkInbox.colSize">大きさ</th>
                        <th>SHA-256</th>
                        <th data-i18n="page.apkInbox.colPackage">パッケージ</th>
                        <th data-i18n="page.apkInbox.colSigner">署名</th>
                        <th data-i18n="page.apkInbox.colCheck">検め</th>
                      </tr>
                    </thead>
                    <tbody>
                      <?php foreach ($selected['files'] as $f): ?>
                        <?php [$slotText, $slotKey] = $slugLabel((string) $f['slug']); ?>
                        <tr>
                          <td data-i18n="<?= km_e($slotKey) ?>"><?= km_e($slotText) ?></td>
                          <td>
                            <?php if (($f['currentVersionCode'] ?? null) === null): ?>
                              <span data-i18n="page.apkInbox.none">なし</span>
                            <?php else: ?>
                              <?= km_e((string) $f['currentVersionCode']) ?>
                            <?php endif; ?>
                            → <strong><?= km_e((string) ($f['versionCode'] ?? '?')) ?></strong>
                          </td>
                          <td><?= km_e(km_upload_format_size((int) $f['size'])) ?></td>
                          <td><code><?= km_e(substr((string) $f['sha256'], 0, 16)) ?>…</code></td>
                          <td>
                            <?php if (($f['package'] ?? null) === null): ?>
                              <span data-i18n="page.apkInbox.unreadable">読めない</span>
                            <?php else: ?>
                              <code><?= km_e((string) $f['package']) ?></code>
                            <?php endif; ?>
                          </td>
                          <td>
                            <?php if ($f['signer'] === null): ?>
                              <span class="text-danger" data-i18n="page.apkInbox.unreadable">読めない</span>
                            <?php elseif ($f['currentSigner'] === null): ?>
                              <code><?= km_e(substr((string) $f['signer'], 0, 12)) ?>…</code><span data-i18n="page.apkInbox.noCompare">(比べる相手なし)</span>
                            <?php elseif ($f['signer'] === $f['currentSigner']): ?>
                              <span class="text-success"><i class="bi bi-check-circle-fill" aria-hidden="true"></i> <span data-i18n="page.apkInbox.sameKey">今と同じ鍵</span></span>
                            <?php else: ?>
                              <span class="text-danger"><i class="bi bi-x-octagon-fill" aria-hidden="true"></i> <span data-i18n="page.apkInbox.otherKey">今と違う鍵</span></span>
                            <?php endif; ?>
                          </td>
                          <td class="text-wrap km-card-wide">
                            <?php if ($f['problems'] === []): ?>
                              <span class="text-success" data-i18n="page.apkInbox.passed">通過</span>
                            <?php else: ?>
                              <?php // 検めの理由はサーバーの日本語の文(届けごとに違うので辞書に載せない) ?>
                              <?php foreach ($f['problems'] as $p): ?>
                                <div class="text-danger fs-7">✕ <?= km_e((string) $p) ?></div>
                              <?php endforeach; ?>
                            <?php endif; ?>
                          </td>
                        </tr>
                      <?php endforeach; ?>
                    </tbody>
                  </table>
                </div>
                <div class="card-footer">
                  <?php foreach ($selected['problems'] as $p): ?>
                    <div class="text-danger fs-7 mb-2">✕ <?= km_e((string) $p) ?></div>
                  <?php endforeach; ?>
                  <div class="d-flex flex-wrap gap-2">
                    <?php if ($selected['status'] === 'waiting'): ?>
                      <form method="post" class="d-inline">
                        <?= km_csrf_field() ?>
                        <input type="hidden" name="id" value="<?= (int) $selected['id'] ?>" />
                        <button type="submit" name="action" value="publish" class="btn btn-primary" data-km-confirm="この版を公開しますか?(これからアプリを入れる人・更新する人に配られます)" data-km-confirm-i18n="page.apkInbox.confirmPublish">
                          <i class="bi bi-cloud-upload me-1" aria-hidden="true"></i><span data-i18n="page.apkInbox.publish">公開する</span>
                        </button>
                      </form>
                      <form method="post" class="d-inline ms-auto">
                        <?= km_csrf_field() ?>
                        <input type="hidden" name="id" value="<?= (int) $selected['id'] ?>" />
                        <button type="submit" name="action" value="cancel" class="btn btn-outline-secondary" data-km-confirm="この届けを取り消しますか?(公開せずに捨てます。元に戻せません)" data-km-confirm-i18n="page.apkInbox.confirmCancel" data-i18n="page.apkInbox.cancel">取り消す</button>
                      </form>
                    <?php elseif ($pdo !== null && km_apk_inbox_can_rollback($pdo, $selected)): ?>
                      <form method="post" class="d-inline">
                        <?= km_csrf_field() ?>
                        <input type="hidden" name="id" value="<?= (int) $selected['id'] ?>" />
                        <button type="submit" name="action" value="rollback" class="btn btn-outline-warning" data-km-confirm="前の版に戻しますか?(これから入れる人に前の版を配ります。新しい版を入れた端末は下がりません)" data-km-confirm-i18n="page.apkInbox.confirmRollback">
                          <i class="bi bi-arrow-counterclockwise me-1" aria-hidden="true"></i><span data-i18n="page.apkInbox.rollback">前の版に戻す</span>
                        </button>
                      </form>
                      <span class="text-body-secondary fs-7 align-self-center">
                        <span data-i18n="page.apkInbox.rollbackDaysBefore">問題のある版は、公開から</span> <?= (int) KM_APK_INBOX_KEEP_DAYS ?> <span data-i18n="page.apkInbox.rollbackHintDays">日まで。</span>
                        <span data-i18n="page.apkInbox.rollbackHint">新しい版を入れた端末は下がりません(Android は版を下げて上書きしない)。これから入れる人に前の版を配ります。</span>
                      </span>
                    <?php endif; ?>
                  </div>
                </div>
              </div>
            <?php endif; ?>

            <div class="card mb-4">
              <div class="card-header"><h3 class="card-title" data-i18n="page.apkInbox.recent">最近の届け</h3></div>
              <div class="card-body p-0 table-responsive">
                <table class="table table-sm table-hover mb-0 text-nowrap km-table-cards">
                  <thead>
                    <tr>
                      <th>#</th>
                      <th data-i18n="page.apkInbox.colVer">版</th>
                      <th data-i18n="page.apkInbox.colStatus">状態</th>
                      <th data-i18n="page.apkInbox.colArrived">届いた</th>
                      <th data-i18n="page.apkInbox.colDecidedBy">決めた人</th>
                    </tr>
                  </thead>
                  <tbody>
                    <?php if ($recent === []): ?>
                      <tr><td colspan="5" class="text-center text-body-secondary" data-i18n="page.apkInbox.empty">まだ届けはありません</td></tr>
                    <?php endif; ?>
                    <?php foreach ($recent as $r): ?>
                      <tr>
                        <td><a href="./apk-inbox.php?id=<?= (int) $r['id'] ?>">#<?= (int) $r['id'] ?></a></td>
                        <td><?= km_e((string) ($r['version_label'] ?? '?')) ?>(<?= km_e((string) ($r['version_code'] ?? '?')) ?>)</td>
                        <td><?= $statusBadge((string) $r['status']) ?></td>
                        <td><?= km_e(date('Y-m-d H:i', (int) strtotime((string) $r['created_at']))) ?></td>
                        <td><?= km_e((string) ($r['decided_by'] ?? '')) ?></td>
                      </tr>
                    <?php endforeach; ?>
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        </div>
        <!--end::App Content-->
<?php require __DIR__ . '/_inc/partials/footer.php'; ?>
