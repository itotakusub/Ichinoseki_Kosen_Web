<?php

declare(strict_types=1);

define('KM_ADMIN', true);
require __DIR__ . '/_inc/guard.php';
require_once dirname(__DIR__) . '/lib/logto-management.php';
require_once dirname(__DIR__) . '/lib/db.php';
require_once dirname(__DIR__) . '/lib/profile.php';
require_once dirname(__DIR__) . '/lib/admin-log.php';

/*
 * 利用者の停止と再開(2026-12-19、段 53)。書くのは Logto(正本)で、こちらの DB には何も持たない。
 * CSRF はここで、書き込みの権限は guard.php がまとめて見る。自分と最後の管理者は止められない
 */
$suspendErrors = [];
if (($_SERVER['REQUEST_METHOD'] ?? '') === 'POST') {
    $suspendTarget = trim((string) ($_POST['user_id'] ?? ''));
    $suspendTo = ($_POST['form_action'] ?? '') === 'suspend';
    if (!km_csrf_verify()) {
        $suspendErrors[] = 'セッションの有効期限が切れています。ページを再読み込みしてからやり直してください。';
    } elseif (!in_array($_POST['form_action'] ?? '', ['suspend', 'resume'], true)) {
        $suspendErrors[] = '操作の指定が不正です。';
    } else {
        try {
            $refusal = $suspendTo
                ? km_logto_suspend_refusal($suspendTarget, (string) ($KM_USER['sub'] ?? ''), km_logto_active_admin_ids())
                : null;
            if ($refusal !== null) {
                $suspendErrors[] = $refusal;
            } else {
                km_logto_user_set_suspended($suspendTarget, $suspendTo);
                // 名前は Logto から(画面から送られた値は、記録には使わない)。画面を開き直す URL には載せない
                km_admin_log_record('auth', $suspendTo ? 'user.suspend' : 'user.resume', (km_logto_user_display_name($suspendTarget) ?? '名前なし') . ' (' . $suspendTarget . ')');
                header('Location: ./users.php?' . ($suspendTo ? 'suspended=1' : 'resumed=1'), true, 303);
                exit;
            }
        } catch (Throwable $exception) {
            error_log('users.php suspend: ' . $exception->getMessage());
            $suspendErrors[] = km_admin_error_message($exception, $suspendTo ? '停止できませんでした。' : '停止を解けませんでした。');
        }
    }
}

$search = trim((string) ($_GET['q'] ?? ''));

$testNotice = isset($_GET['marked']) ? 'テスト用の印を付けました。そのアカウントで公開ページを開き直すと「テスト中」になります。'
    : (isset($_GET['unmarked']) ? 'テスト用の印を外しました。' : null);
$suspendNotice = isset($_GET['suspended']) ? ['page.users.suspendedNotice', '停止しました。その人は新しくログインできず、管理画面やアカウントの画面も次の操作から使えなくなります(公開の地図は、ログインしていない人と同じ見え方になります)。']
    : (isset($_GET['resumed']) ? ['page.users.resumedNotice', '停止を解きました。また今までどおりログインできます。'] : null);

/*
 * ユーザーの正本は Logto なので、ここは Logto から読んだ一覧にする。ローカル DB に
 * ユーザー表を持つと正本が二重化して必ず食い違うため、意図的に作らない。
 * 停止と再開だけはここからでき(段 53。上)、追加・ロールの変更は Logto Console で行う。
 */
$users = [];
$logtoError = null;
try {
    $users = km_logto_users(50, $search);
} catch (Throwable $exception) {
    error_log('users.php: ' . $exception->getMessage());
    // 下でそのまま表示するので、Logto や設定の文面は入れない(lib/user-error.php)
    $logtoError = km_admin_error_message($exception, '詳しくはサーバーのログを照合してください。');
}

/*
 * この管理画面で設定したプロフィール画像。Logto の avatar より優先する
 * (利用者が「この画面で」設定したものが、この画面に出ないのは分かりにくいため)。
 * 人数ぶん問い合わせを飛ばさないよう、一覧に出る id をまとめて1回で引く。
 * Logto と DB は別系統なので、DB が落ちていても一覧自体は出す(fail soft)。
 */
$avatarMap = [];
try {
    $avatarMap = km_profile_avatar_map(km_db(), array_column($users, 'id'));
} catch (Throwable $exception) {
    error_log('users.php avatar lookup failed (fall back to Logto): ' . $exception->getMessage());
}

// テスト用の印(展示の PC。lib/test-mode.php)。DB が読めなくても一覧は出す
require_once dirname(__DIR__) . '/lib/test-mode.php';
$testSubs = [];
try {
    $testSubs = array_column(km_test_accounts_all(km_db()), 'sub');
} catch (Throwable $exception) {
    error_log('users.php test accounts lookup failed: ' . $exception->getMessage());
}

/** 表示に使う画像を1人ぶん決める。優先順は「この画面で設定 → Logto → 既定」。 */
$avatarFor = static function (array $user) use ($avatarMap): string {
    $id = (string) ($user['id'] ?? '');
    if (isset($avatarMap[$id])) {
        return './api/avatar.php?user=' . rawurlencode($id) . '&v=' . $avatarMap[$id];
    }

    return (string) ($user['avatar'] ?? '') !== '' ? (string) $user['avatar'] : KM_AVATAR_FALLBACK;
};

$KM_PAGE = [
    'nav' => 'users',
    'titleKey' => 'page.users.title',
    'title' => 'ユーザー管理 | KosenMap 管理',
    'h1Key' => 'page.users.h1',
    'h1' => 'ユーザー管理',
    'crumbs' => [
        ['key' => 'page.users.h1', 'text' => 'ユーザー管理'],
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
            <?php if ($testNotice !== null): ?>
              <div class="alert alert-success" role="alert"><?= km_e($testNotice) ?> <a href="./test-mode.php">テスト用アカウントの画面へ</a></div>
            <?php endif; ?>
            <?php if ($suspendNotice !== null): ?>
              <div class="alert alert-success" role="alert" data-i18n="<?= km_e($suspendNotice[0]) ?>"><?= km_e($suspendNotice[1]) ?></div>
            <?php endif; ?>
            <?php foreach ($suspendErrors as $suspendError): ?>
              <div class="alert alert-danger" role="alert"><?= km_e($suspendError) ?></div>
            <?php endforeach; ?>
            <!--begin::Notice-->
            <div class="alert alert-info d-flex align-items-start" role="alert">
              <i class="bi bi-info-circle-fill me-2 mt-1" aria-hidden="true"></i>
              <div>
                <strong data-i18n="page.users.sourceTitle">ユーザーの正本は Logto です</strong>
                <div data-i18n="page.users.sourceText">
                  この一覧は Logto から取得した実データです。停止と再開はここでできます(アカウントは消えません)。
                  追加・ロールの変更は Logto Console で行ってください。
                </div>
              </div>
            </div>
            <!--end::Notice-->

            <?php if ($logtoError !== null): ?>
              <div class="alert alert-warning" role="alert">
                <div data-i18n="page.users.apiError">Logto からユーザー一覧を取得できませんでした。</div>
                <hr />
                <div class="fs-7 mb-0"><?= km_e($logtoError) ?></div>
              </div>
            <?php endif; ?>

            <!--begin::Row-->
            <div class="row">
              <div class="col-12">
                <!--begin::Card-->
                <div class="card">
                  <div class="card-header d-flex flex-wrap align-items-center gap-2">
                    <h3 class="card-title mb-0" data-i18n="page.users.cardTitle">ユーザー一覧</h3>
                    <div class="card-tools ms-auto d-flex flex-wrap gap-2">
                      <form method="get" class="input-group input-group-sm km-w-14">
                        <span class="input-group-text bg-body">
                          <i class="bi bi-search" aria-hidden="true"></i>
                        </span>
                        <input
                          type="search"
                          name="q"
                          class="form-control"
                          value="<?= km_e($search) ?>"
                          placeholder="ユーザーを検索..."
                          aria-label="ユーザーを検索"
                          data-i18n-attr="placeholder:page.users.searchPlaceholder;aria-label:page.users.searchPlaceholder"
                        />
                      </form>
                      <a
                        href="<?= km_e(km_site_url('logto-admin', '/')) ?>"
                        class="btn btn-sm btn-outline-primary"
                        target="_blank"
                        rel="noopener noreferrer"
                      >
                        <i class="bi bi-box-arrow-up-right me-1" aria-hidden="true"></i>
                        <span data-i18n="page.users.openLogto">Logto Console で管理</span>
                      </a>
                    </div>
                  </div>
                  <!-- /.card-header -->
                  <div class="card-body p-0">
                    <div class="table-responsive">
                      <table class="table table-hover align-middle mb-0 km-table-cards">
                        <thead>
                          <tr>
                            <th scope="col" data-i18n="page.users.colUser">ユーザー</th>
                            <th scope="col" data-i18n="page.users.colEmail">メールアドレス</th>
                            <th scope="col" data-i18n="page.users.colRole">ロール</th>
                            <th scope="col" data-i18n="page.users.colLastSignIn">最終ログイン</th>
                            <th scope="col" data-i18n="page.users.colStatus">状態</th>
                            <th scope="col" class="text-end" data-i18n="common.actions">操作</th>
                          </tr>
                        </thead>
                        <tbody>
                          <?php if ($users === []): ?>
                            <tr>
                              <td colspan="6" class="text-center text-body-secondary py-5">
                                <i class="bi bi-people fs-2 d-block mb-2" aria-hidden="true"></i>
                                <?php if ($logtoError !== null): ?>
                                  <span data-i18n="page.users.unavailable">一覧を表示できません。</span>
                                <?php elseif ($search !== ''): ?>
                                  <span data-i18n="page.users.noMatch">条件に一致するユーザーがいません。</span>
                                <?php else: ?>
                                  <span data-i18n="page.users.empty">ユーザーがまだ登録されていません。</span>
                                <?php endif; ?>
                              </td>
                            </tr>
                          <?php endif; ?>
                          <?php foreach ($users as $user): ?>
                            <tr>
                              <td>
                                <img
                                  src="<?= km_e($avatarFor($user)) ?>"
                                  class="rounded-circle me-2 km-avatar-img"
                                  width="32"
                                  height="32"
                                  alt=""
                                />
                                <?= km_e($user['name']) ?>
                              </td>
                              <td><?= $user['email'] !== '' ? km_e($user['email']) : '—' ?></td>
                              <td>
                                <?php if (!$user['rolesOk']): // 取れなかったのを「無い」と言わない(段 77-4) ?>
                                  <span class="badge text-bg-warning" data-i18n="page.users.rolesFailed">取得できません</span>
                                <?php elseif ($user['roles'] === []): ?>
                                  <span class="text-body-secondary" data-i18n="page.users.noRole">ロールなし</span>
                                <?php else: ?>
                                  <?php foreach ($user['roles'] as $role): ?>
                                    <span class="badge <?= $role === 'kosenmap-admin' ? 'text-bg-danger' : 'text-bg-primary' ?>">
                                      <?= km_e($role) ?>
                                    </span>
                                  <?php endforeach; ?>
                                <?php endif; ?>
                              </td>
                              <td>
                                <?php // Logto に「オンライン」の概念は無いので、最終ログイン時刻を出す。
                                      // 時刻は epoch で受け取っているので、DB/PHP のタイムゾーン差の影響を受けない。 ?>
                                <?= $user['lastSignInAtEpoch'] !== null
                                    ? km_e(date('Y-m-d H:i', $user['lastSignInAtEpoch']))
                                    : '—' ?>
                              </td>
                              <td>
                                <?php if ($user['isSuspended']): ?>
                                  <span class="badge text-bg-warning" data-i18n="page.users.statusSuspended">停止中</span>
                                <?php elseif ($user['id'] === ($KM_USER['sub'] ?? null)): ?>
                                  <span class="badge text-bg-info" data-i18n="page.users.statusYou">本人</span>
                                <?php else: ?>
                                  <span class="badge text-bg-success" data-i18n="page.users.statusActive">有効</span>
                                <?php endif; ?>
                              </td>
                              <td class="text-end text-nowrap km-card-wide">
                                <?php // 展示の PC 用の印(2026-10-15。admin/test-mode.php が受けて、ここへ戻す) ?>
                                <?php $isTest = in_array($user['id'], $testSubs, true); ?>
                                <form method="post" action="./test-mode.php" class="d-inline">
                                  <?= km_csrf_field() ?>
                                  <input type="hidden" name="form_action" value="<?= $isTest ? 'unmark' : 'mark' ?>">
                                  <input type="hidden" name="sub" value="<?= km_e($user['id']) ?>">
                                  <input type="hidden" name="label" value="<?= km_e($user['name']) ?>">
                                  <input type="hidden" name="return" value="users">
                                  <button type="submit" class="btn btn-sm <?= $isTest ? 'btn-warning' : 'btn-outline-secondary' ?>"
                                          title="<?= $isTest ? 'テスト用の印を外す' : 'テスト用にする(展示の PC。操作を記録する)' ?>">
                                    <?= $isTest ? 'テスト用 ✓' : 'テスト用にする' ?>
                                  </button>
                                </form>
                                <?php if ($KM_ADMIN_CAN_WRITE && $user['id'] !== ($KM_USER['sub'] ?? null)): ?>
                                  <form method="post" action="./users.php" class="d-inline"
                                        <?php if (!$user['isSuspended']): ?>data-km-confirm="「<?= km_e($user['name']) ?>」を停止しますか？ ログインできなくなり、管理画面やアカウントの画面も使えなくなります(アカウントは消えず、いつでも再開できます)。" data-km-confirm-i18n="page.users.confirmSuspend" data-km-confirm-name="<?= km_e($user['name']) ?>"<?php endif; ?>>
                                    <?= km_csrf_field() ?>
                                    <input type="hidden" name="form_action" value="<?= $user['isSuspended'] ? 'resume' : 'suspend' ?>">
                                    <input type="hidden" name="user_id" value="<?= km_e($user['id']) ?>">
                                    <button type="submit" class="btn btn-sm <?= $user['isSuspended'] ? 'btn-success' : 'btn-outline-danger' ?>"
                                            data-i18n="page.users.<?= $user['isSuspended'] ? 'resume' : 'suspend' ?>"><?= $user['isSuspended'] ? '再開する' : '停止する' ?></button>
                                  </form>
                                <?php endif; ?>
                                <a
                                  href="<?= km_e(km_site_url('logto-admin', '/console/users/' . rawurlencode($user['id']))) ?>"
                                  class="btn btn-sm btn-outline-secondary"
                                  target="_blank"
                                  rel="noopener noreferrer"
                                >
                                  <i class="bi bi-box-arrow-up-right me-1" aria-hidden="true"></i>
                                  <span data-i18n="common.edit">編集</span>
                                </a>
                              </td>
                            </tr>
                          <?php endforeach; ?>
                        </tbody>
                      </table>
                    </div>
                  </div>
                  <!-- /.card-body -->
                  <div class="card-footer">
                    <span class="text-body-secondary fs-7" data-i18n="page.users.footer">
                      50 人まで出します。見つからないときは、上の欄で名前・メールから探してください。
                    </span>
                  </div>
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
