<?php

declare(strict_types=1);

/**
 * Web 中継(段 17。2026-11-19。docs/22-web-relay.ipynb・lib/relay.php)の許可。
 *
 * - **許可する人**: Logto の利用者から探して足す。「どこからでも」を付けた人は IP を見ない(スマホの携帯回線など)
 * - **使える送り元(IP / CIDR)**: 「どこからでも」が無い人は、ここに登録した IP からだけ入れる。一覧が空なら誰も入れない
 *
 * 外した人は、中継の Cookie が切れる(長くても 30 分)と使えなくなる。変更は POST だけ(guard.php が書き込みの権限も見る)。
 */

define('KM_ADMIN', true);
require __DIR__ . '/_inc/guard.php';
require_once dirname(__DIR__) . '/lib/db.php';
require_once dirname(__DIR__) . '/lib/relay.php';
require_once dirname(__DIR__) . '/lib/admin-log.php';
require_once dirname(__DIR__) . '/lib/logto-management.php';

$KM_PAGE = [
    'nav' => 'relay',
    'titleKey' => 'page.relay.title',
    'title' => 'Web 中継 | KosenMap 管理',
    'h1Key' => 'page.relay.h1',
    'h1' => 'Web 中継',
    'crumbs' => [
        ['key' => 'page.relay.h1', 'text' => 'Web 中継'],
    ],
];

$errors = [];
$enabled = km_relay_enabled();
$actions = ['add_user', 'anywhere_on', 'anywhere_off', 'remove_user', 'add_ip', 'remove_ip'];

if (($_SERVER['REQUEST_METHOD'] ?? '') === 'POST' && !km_csrf_verify()) {
    $errors[] = 'セッションの有効期限が切れています。ページを再読み込みしてからやり直してください。';
} elseif (($_SERVER['REQUEST_METHOD'] ?? '') === 'POST') {
    $action = (string) ($_POST['action'] ?? '');
    $by = (string) ($KM_USER['sub'] ?? '');
    try {
        if (!in_array($action, $actions, true)) {
            throw new InvalidArgumentException('操作の指定が不正です。');
        }
        $pdo = km_db();
        $userId = (string) ($_POST['user_id'] ?? '');
        // 記録の名前は文字列のまま書く(check.php の admin-log が lib/admin-log.php の文言の抜けを探すため)。分類は入れる人の管理なので auth
        switch ($action) {
            case 'add_user':
                km_relay_user_add($pdo, $userId, (string) ($_POST['name'] ?? ''), $by);
                km_admin_log_record('auth', 'relay.user_added', $userId);
                break;
            case 'anywhere_on':
                km_relay_user_set_anywhere($pdo, $userId, true);
                km_admin_log_record('auth', 'relay.anywhere_on', $userId);
                break;
            case 'anywhere_off':
                km_relay_user_set_anywhere($pdo, $userId, false);
                km_admin_log_record('auth', 'relay.anywhere_off', $userId);
                break;
            case 'remove_user':
                km_relay_user_remove($pdo, $userId);
                km_admin_log_record('auth', 'relay.user_removed', $userId);
                break;
            case 'add_ip':
                $cidr = km_relay_ip_add($pdo, (string) ($_POST['cidr'] ?? ''), (string) ($_POST['note'] ?? ''), $by);
                km_admin_log_record('auth', 'relay.ip_added', $cidr);
                break;
            case 'remove_ip':
                $id = (int) ($_POST['id'] ?? 0);
                km_relay_ip_remove($pdo, $id);
                km_admin_log_record('auth', 'relay.ip_removed', '#' . $id);
                break;
        }
        header('Location: ./relay.php?done=' . rawurlencode($action), true, 302);
        exit;
    } catch (Throwable $exception) {
        error_log('admin/relay.php ' . $action . ' failed: ' . $exception->getMessage());
        $errors[] = km_admin_error_message($exception, '処理できませんでした。');
    }
}

$notice = isset($_GET['done']) && in_array($_GET['done'], $actions, true) ? (string) $_GET['done'] : null;

$users = [];
$ips = [];
$dbError = false;
try {
    $pdo = km_db();
    $users = km_relay_users_list($pdo);
    $ips = km_relay_ips_list($pdo);
} catch (Throwable $exception) {
    error_log('admin/relay.php list failed: ' . $exception->getMessage());
    $dbError = true;
}
$allowed = array_column($users, 'userId');

// 許可する人を探す(GET の q。Logto の利用者の一覧から)
$query = trim((string) ($_GET['q'] ?? ''));
$found = [];
$searchError = false;
if ($query !== '' && mb_strlen($query) <= 100) {
    try {
        $found = km_logto_users(20, $query);
    } catch (Throwable $exception) {
        error_log('admin/relay.php search failed: ' . $exception->getMessage());
        $searchError = true;
    }
}

$myIp = km_relay_client_ip();

require __DIR__ . '/_inc/partials/head.php';
require __DIR__ . '/_inc/partials/header.php';
require __DIR__ . '/_inc/partials/sidebar.php';
require __DIR__ . '/_inc/partials/page-header.php';
?>
        <div class="app-content">
          <div class="container-fluid">
            <?php if ($notice !== null): ?>
              <div class="alert alert-success" role="alert" data-i18n="page.relay.done.<?= km_e($notice) ?>">変更しました。</div>
            <?php endif; ?>
            <?php foreach ($errors as $error): ?>
              <div class="alert alert-danger" role="alert"><?= km_e($error) ?></div>
            <?php endforeach; ?>
            <?php if (!$enabled): ?>
              <div class="alert alert-warning" role="alert" data-i18n="page.relay.disabled">
                Web 中継の鍵が設定されていません(.env の KM_RELAY_TICKET_KEY と KM_RELAY_PUBLIC_URL)。中継の入口は「使えません」と出します。
              </div>
            <?php endif; ?>
            <?php if ($dbError): ?>
              <div class="alert alert-warning" role="alert" data-i18n="page.relay.dbError">データベースに接続できないため、一覧を表示できません。</div>
            <?php endif; ?>

            <div class="alert alert-info d-flex align-items-start" role="alert">
              <i class="bi bi-info-circle-fill me-2 mt-1" aria-hidden="true"></i>
              <div data-i18n="page.relay.notice">
                許可した人は、地図のサイトでサインインしたまま /relay.php を開くと中継(acsess)に入れます。
                「どこからでも」が無い人は、下に登録した IP からだけ入れます。外した人は、長くても 30 分で使えなくなります。
                中継の記録に残るのは、利用者とドメインだけです。
              </div>
            </div>

            <div class="card mb-4">
              <div class="card-header">
                <h3 class="card-title mb-0" data-i18n="page.relay.usersTitle">許可した人</h3>
              </div>
              <div class="card-body p-0">
                <div class="table-responsive">
                  <table class="table table-hover align-middle mb-0">
                    <thead>
                      <tr>
                        <th scope="col" data-i18n="page.relay.colWho">利用者</th>
                        <th scope="col" data-i18n="page.relay.colAnywhere">入れる場所</th>
                        <th scope="col" data-i18n="page.relay.colAdded">足した日時</th>
                        <th scope="col" class="text-end" data-i18n="common.actions">操作</th>
                      </tr>
                    </thead>
                    <tbody>
                      <?php if ($users === [] && !$dbError): ?>
                        <tr><td colspan="4" class="text-center text-body-secondary py-4" data-i18n="page.relay.usersEmpty">まだ誰も許可していません。</td></tr>
                      <?php endif; ?>
                      <?php foreach ($users as $user): ?>
                        <tr>
                          <td>
                            <div class="fw-semibold"><?= km_e($user['name']) ?></div>
                            <div class="small text-body-secondary"><code><?= km_e($user['userId']) ?></code></div>
                          </td>
                          <td>
                            <?php if ($user['anywhere']): ?>
                              <span class="badge text-bg-warning" data-i18n="page.relay.anywhereOn">どこからでも</span>
                            <?php else: ?>
                              <span class="badge text-bg-secondary" data-i18n="page.relay.anywhereOff">登録した IP だけ</span>
                            <?php endif; ?>
                          </td>
                          <td class="text-nowrap small"><?= km_e(date('Y-m-d H:i', $user['createdAtEpoch'])) ?></td>
                          <td class="text-end text-nowrap">
                            <form method="post" class="d-inline km-relay-form" data-km-confirm="<?= $user['anywhere'] ? 'page.relay.confirmIpOnly' : 'page.relay.confirmAnywhere' ?>">
                              <?= km_csrf_field() ?>
                              <input type="hidden" name="action" value="<?= $user['anywhere'] ? 'anywhere_off' : 'anywhere_on' ?>">
                              <input type="hidden" name="user_id" value="<?= km_e($user['userId']) ?>">
                              <?php if ($user['anywhere']): ?>
                                <button type="submit" class="btn btn-sm btn-outline-secondary" data-i18n="page.relay.makeIpOnly">IP だけにする</button>
                              <?php else: ?>
                                <button type="submit" class="btn btn-sm btn-outline-warning" data-i18n="page.relay.makeAnywhere">どこからでも可にする</button>
                              <?php endif; ?>
                            </form>
                            <form method="post" class="d-inline km-relay-form" data-km-confirm="page.relay.confirmRemove">
                              <?= km_csrf_field() ?>
                              <input type="hidden" name="action" value="remove_user">
                              <input type="hidden" name="user_id" value="<?= km_e($user['userId']) ?>">
                              <button type="submit" class="btn btn-sm btn-outline-danger" data-i18n="page.relay.remove">外す</button>
                            </form>
                          </td>
                        </tr>
                      <?php endforeach; ?>
                    </tbody>
                  </table>
                </div>
              </div>
              <div class="card-footer">
                <form method="get" class="row g-2 align-items-end">
                  <div class="col-sm-8 col-md-6">
                    <label for="km-relay-q" class="form-label" data-i18n="page.relay.searchLabel">許可する人を探す(名前・メール・ユーザー名)</label>
                    <input type="search" id="km-relay-q" name="q" class="form-control" maxlength="100" value="<?= km_e($query) ?>">
                  </div>
                  <div class="col-auto">
                    <button type="submit" class="btn btn-outline-primary" data-i18n="page.relay.searchButton">探す</button>
                  </div>
                </form>
                <?php if ($searchError): ?>
                  <div class="alert alert-warning mt-3 mb-0" role="alert" data-i18n="page.relay.searchError">Logto に問い合わせられませんでした。</div>
                <?php elseif ($query !== '' && $found === []): ?>
                  <p class="text-body-secondary mt-3 mb-0" data-i18n="page.relay.searchEmpty">見つかりませんでした。</p>
                <?php endif; ?>
                <?php if ($found !== []): ?>
                  <ul class="list-group mt-3">
                    <?php foreach ($found as $person): ?>
                      <li class="list-group-item d-flex justify-content-between align-items-center gap-2">
                        <span>
                          <span class="fw-semibold"><?= km_e((string) $person['name']) ?></span>
                          <span class="small text-body-secondary ms-2"><?= km_e((string) $person['email']) ?></span>
                        </span>
                        <?php if (in_array((string) $person['id'], $allowed, true)): ?>
                          <span class="badge text-bg-success" data-i18n="page.relay.alreadyAllowed">許可済み</span>
                        <?php else: ?>
                          <form method="post" class="d-inline km-relay-form" data-km-confirm="page.relay.confirmAdd">
                            <?= km_csrf_field() ?>
                            <input type="hidden" name="action" value="add_user">
                            <input type="hidden" name="user_id" value="<?= km_e((string) $person['id']) ?>">
                            <input type="hidden" name="name" value="<?= km_e((string) $person['name']) ?>">
                            <button type="submit" class="btn btn-sm btn-primary" data-i18n="page.relay.add">許可する</button>
                          </form>
                        <?php endif; ?>
                      </li>
                    <?php endforeach; ?>
                  </ul>
                <?php endif; ?>
              </div>
            </div>

            <div class="card">
              <div class="card-header">
                <h3 class="card-title mb-0" data-i18n="page.relay.ipsTitle">使える送り元(IP / CIDR)</h3>
              </div>
              <div class="card-body p-0">
                <div class="table-responsive">
                  <table class="table table-hover align-middle mb-0">
                    <thead>
                      <tr>
                        <th scope="col" data-i18n="page.relay.colCidr">IP / CIDR</th>
                        <th scope="col" data-i18n="page.relay.colNote">メモ</th>
                        <th scope="col" data-i18n="page.relay.colAdded">足した日時</th>
                        <th scope="col" class="text-end" data-i18n="common.actions">操作</th>
                      </tr>
                    </thead>
                    <tbody>
                      <?php if ($ips === [] && !$dbError): ?>
                        <tr><td colspan="4" class="text-center text-body-secondary py-4" data-i18n="page.relay.ipsEmpty">まだ登録していません(「どこからでも」の人だけが入れます)。</td></tr>
                      <?php endif; ?>
                      <?php foreach ($ips as $ip): ?>
                        <tr>
                          <td><code><?= km_e($ip['cidr']) ?></code></td>
                          <td><?= km_e($ip['note']) ?></td>
                          <td class="text-nowrap small"><?= km_e(date('Y-m-d H:i', $ip['createdAtEpoch'])) ?></td>
                          <td class="text-end">
                            <form method="post" class="d-inline km-relay-form" data-km-confirm="page.relay.confirmRemoveIp">
                              <?= km_csrf_field() ?>
                              <input type="hidden" name="action" value="remove_ip">
                              <input type="hidden" name="id" value="<?= (int) $ip['id'] ?>">
                              <button type="submit" class="btn btn-sm btn-outline-danger" data-i18n="page.relay.remove">外す</button>
                            </form>
                          </td>
                        </tr>
                      <?php endforeach; ?>
                    </tbody>
                  </table>
                </div>
              </div>
              <div class="card-footer">
                <form method="post" class="row g-2 align-items-end">
                  <?= km_csrf_field() ?>
                  <input type="hidden" name="action" value="add_ip">
                  <div class="col-sm-5 col-md-4">
                    <label for="km-relay-cidr" class="form-label" data-i18n="page.relay.cidrLabel">IP か CIDR</label>
                    <input type="text" id="km-relay-cidr" name="cidr" class="form-control" required maxlength="64" placeholder="203.0.113.10" value="<?= km_e($myIp) ?>">
                  </div>
                  <div class="col-sm-5 col-md-4">
                    <label for="km-relay-note" class="form-label" data-i18n="page.relay.noteLabel">メモ</label>
                    <input type="text" id="km-relay-note" name="note" class="form-control" maxlength="100">
                  </div>
                  <div class="col-auto">
                    <button type="submit" class="btn btn-primary" data-i18n="page.relay.ipAdd">登録する</button>
                  </div>
                </form>
                <p class="small text-body-secondary mt-2 mb-0">
                  <span data-i18n="page.relay.myIp">いまの接続元:</span> <code><?= km_e($myIp) ?></code>
                </p>
              </div>
            </div>
          </div>
        </div>

        <script<?= km_csp_nonce_attr() ?>>
          (() => {
            document.querySelectorAll('.km-relay-form[data-km-confirm]').forEach((form) => {
              form.addEventListener('submit', (event) => {
                const key = form.dataset.kmConfirm || '';
                const text = window.KmI18n ? window.KmI18n.t(key) : '実行しますか?';
                if (!window.confirm(text)) {
                  event.preventDefault();
                }
              });
            });
          })();
        </script>
<?php require __DIR__ . '/_inc/partials/footer.php'; ?>
