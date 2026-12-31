<?php

declare(strict_types=1);

/**
 * ログイン API キー(2026-11-28、段 27-2b。lib/login-keys.php・api/login-key.php・アプリの LoginKeyAuth.kt)。
 *
 * 管理アプリに **Logto なしで**入るためのキー。キーには決まった役割を 1 つ付ける。アプリはキーを入れると端末の生体認証の鍵に結び付け、
 * そのあとはアプリを開くたびに指紋・顔で 1 時間の札を取る。キーは 1 台だけ(結び付けを外せば別の端末で入れ直せる)。
 *
 * - ON / OFF … OFF の間は結び付け・ログインを断り、出した札も通さない(既定は OFF)
 * - 作る      … 名前と役割。**キーはこの画面で 1 回だけ**見せる(表には sha256 と末尾 4 字)
 * - 止める    … 戻せない。出した札もすぐ通らなくなる
 * - 結び付けを外す … 端末を替えるとき。出した札もすぐ通らなくなる
 *
 * 変更は POST だけ。書き込みの権限が無い人の POST は guard.php が断る。
 */

define('KM_ADMIN', true);
require __DIR__ . '/_inc/guard.php';
require_once dirname(__DIR__) . '/lib/db.php';
require_once dirname(__DIR__) . '/lib/login-keys.php';
require_once dirname(__DIR__) . '/lib/admin-log.php';

$KM_PAGE = [
    'nav' => 'loginKeys',
    'titleKey' => 'page.loginKeys.title',
    'title' => 'ログイン API キー | KosenMap 管理',
    'h1Key' => 'page.loginKeys.h1',
    'h1' => 'ログイン API キー',
    'crumbs' => [
        ['key' => 'page.loginKeys.h1', 'text' => 'ログイン API キー'],
    ],
];

$errors = [];
$notice = null;
/** 作ったばかりのキー(この応答だけで見せる) */
$created = null;

if (($_SERVER['REQUEST_METHOD'] ?? '') === 'POST' && !km_csrf_verify()) {
    $errors[] = 'セッションの有効期限が切れています。ページを再読み込みしてからやり直してください。';
} elseif (($_SERVER['REQUEST_METHOD'] ?? '') === 'POST') {
    $action = (string) ($_POST['action'] ?? '');
    $id = (int) ($_POST['id'] ?? 0);
    try {
        $pdo = km_db();
        switch ($action) {
            case 'enable':
                km_login_keys_set_enabled($pdo, true);
                km_admin_log_record('settings', 'login_key.enable');
                header('Location: ./login-keys.php?done=enable', true, 302);
                exit;
            case 'disable':
                km_login_keys_set_enabled($pdo, false);
                km_admin_log_record('settings', 'login_key.disable');
                header('Location: ./login-keys.php?done=disable', true, 302);
                exit;
            case 'create':
                $created = km_login_key_create($pdo, (string) ($_POST['name'] ?? ''), (string) ($_POST['role'] ?? ''), (string) ($KM_USER['sub'] ?? '') ?: null);
                km_admin_log_record('auth', 'login_key.create', '#' . $created['id'] . ' ' . $created['name'] . '(' . KM_LOGIN_KEY_ROLES[$created['role']] . ')');
                // キーを URL に載せないため、転送せずにこの応答で見せる
                break;
            case 'revoke':
                km_login_key_revoke($pdo, $id);
                km_admin_log_record('auth', 'login_key.revoke', '#' . $id);
                header('Location: ./login-keys.php?done=revoke', true, 302);
                exit;
            case 'delete':
                // 止めてあるキーだけ(段 53)
                $deletedName = km_login_key_delete($pdo, $id);
                if ($deletedName === null) {
                    throw new KmLoginKeyError('消せるのは、止めたキーだけです。', 409);
                }
                km_admin_log_record('auth', 'login_key.delete', '#' . $id . ' ' . $deletedName);
                header('Location: ./login-keys.php?done=delete', true, 302);
                exit;
            case 'approve':
                // 指紋・顔の無い端末の結び付けを承認する(11-28 の 2 回目)
                if (!km_login_key_approve($pdo, $id)) {
                    throw new KmLoginKeyError('承認待ちの結び付けが見つかりません(止めたか、外したか、承認済みです)。', 409);
                }
                km_admin_log_record('auth', 'login_key.approve', '#' . $id);
                header('Location: ./login-keys.php?done=approve', true, 302);
                exit;
            case 'unbind':
                km_login_key_unbind($pdo, $id);
                km_admin_log_record('auth', 'login_key.unbind', '#' . $id);
                header('Location: ./login-keys.php?done=unbind', true, 302);
                exit;
            default:
                throw new InvalidArgumentException('操作の指定が不正です。');
        }
    } catch (KmLoginKeyError $exception) {
        $errors[] = $exception->getMessage();
    } catch (Throwable $exception) {
        error_log('login-keys.php ' . $action . ' failed: ' . $exception->getMessage());
        $errors[] = km_admin_error_message($exception, '処理できませんでした。');
    }
}

$doneText = [
    'enable' => 'API キーでのログインを ON にしました。',
    'disable' => 'API キーでのログインを OFF にしました。出した札も通らなくなります。',
    'revoke' => 'キーを止めました。出した札もすぐ通らなくなります。',
    'delete' => '一覧から消しました。',
    'unbind' => '結び付けを外しました。別の端末で同じキーを入れ直せます。',
    'approve' => '承認しました。その端末で「API キーでログイン」を押すと入れます(そのあとは指紋・顔なしで入れます)。',
];
if (isset($_GET['done'], $doneText[$_GET['done']])) {
    $notice = $doneText[$_GET['done']];
}

$enabled = false;
$rows = [];
$dbError = null;
try {
    $pdo = km_db();
    $enabled = km_login_keys_enabled($pdo);
    $rows = km_login_key_list($pdo);
} catch (Throwable $exception) {
    error_log('login-keys.php list failed: ' . $exception->getMessage());
    $dbError = true;
}
$orgReady = km_staff_org_config()['orgId'] !== '';

require __DIR__ . '/_inc/partials/head.php';
require __DIR__ . '/_inc/partials/header.php';
require __DIR__ . '/_inc/partials/sidebar.php';
require __DIR__ . '/_inc/partials/page-header.php';
?>
        <div class="app-content">
          <div class="container-fluid">
            <?php if ($notice !== null): ?>
              <div class="alert alert-success" role="alert"><?= km_e($notice) ?></div>
            <?php endif; ?>
            <?php foreach ($errors as $error): ?>
              <div class="alert alert-danger" role="alert"><?= km_e($error) ?></div>
            <?php endforeach; ?>
            <?php if ($dbError !== null): ?>
              <div class="alert alert-warning" role="alert">データベースに接続できないため、一覧を表示できません。</div>
            <?php endif; ?>

            <?php if ($created !== null): ?>
              <div class="alert alert-warning" role="alert">
                <div class="fw-semibold mb-2">キーを作りました。<strong>この画面を閉じると二度と見られません。</strong>管理アプリの「API キーでログイン」に入れてください。</div>
                <div class="mb-1"><?= km_e($created['name']) ?>(<?= km_e(KM_LOGIN_KEY_ROLES[$created['role']]) ?>)</div>
                <pre class="km-api-example mb-0"><code class="user-select-all" id="km-login-key-created"><?= km_e($created['key']) ?></code></pre>
              </div>
            <?php endif; ?>

            <div class="alert alert-info d-flex align-items-start" role="alert">
              <i class="bi bi-info-circle-fill me-2 mt-1" aria-hidden="true"></i>
              <div>
                管理アプリに Logto なしで入るためのキーです。キーを入れた端末の指紋・顔の鍵に結び付き、そのあとはアプリを開くたびに生体認証で 1 時間の札を取ります。
                キーは 1 台だけで使えます(端末を替えるときは「結び付けを外す」)。キーの文字列が漏れても、結び付いた端末の指紋・顔が無ければ入れません。
                <strong>指紋・顔が使えない端末は「承認待ち」になります。</strong>端末の名前を確かめてから「承認」を押してください。承認したあとは、その端末を持つ人は指紋なしで入れます。
              </div>
            </div>

            <div class="row">
              <div class="col-12 col-xl-5">
                <div class="card mb-4">
                  <div class="card-header"><h3 class="card-title mb-0">ON / OFF</h3></div>
                  <div class="card-body">
                    <p class="mb-3">いまは <span class="badge <?= $enabled ? 'text-bg-success' : 'text-bg-secondary' ?>" id="km-login-keys-state"><?= $enabled ? 'ON' : 'OFF' ?></span>
                      <?= $enabled ? '(キーで入れます)' : '(キーでは入れません。出した札も通りません)' ?></p>
                    <form method="post" class="km-login-key-form" data-km-confirm="<?= $enabled ? 'OFF にすると、キーで入っている人の札もすぐ通らなくなります。OFF にしますか?' : 'ON にしますか?' ?>">
                      <?= km_csrf_field() ?>
                      <input type="hidden" name="action" value="<?= $enabled ? 'disable' : 'enable' ?>">
                      <button type="submit" class="btn <?= $enabled ? 'btn-outline-danger' : 'btn-success' ?>"><?= $enabled ? 'OFF にする' : 'ON にする' ?></button>
                    </form>
                  </div>
                </div>

                <div class="card mb-4">
                  <div class="card-header"><h3 class="card-title mb-0">キーを作る</h3></div>
                  <div class="card-body">
                    <form method="post" class="km-login-key-form" data-km-confirm="この役割でキーを作りますか?(キーは 1 回だけ表示します)">
                      <?= km_csrf_field() ?>
                      <input type="hidden" name="action" value="create">
                      <div class="mb-3">
                        <label for="km-login-key-name" class="form-label">名前(誰の・どの端末か)</label>
                        <input type="text" class="form-control" id="km-login-key-name" name="name" maxlength="<?= KM_LOGIN_KEY_NAME_MAX ?>" required>
                      </div>
                      <div class="mb-3">
                        <label for="km-login-key-role" class="form-label">役割</label>
                        <select class="form-select" id="km-login-key-role" name="role" required>
                          <?php foreach (KM_LOGIN_KEY_ROLES as $role => $label): ?>
                            <option value="<?= km_e($role) ?>"><?= km_e($label) ?></option>
                          <?php endforeach; ?>
                        </select>
                        <div class="form-text">
                          管理者は管理アプリのすべての操作(地図を送る・学習・重み)ができます。教職員は組織の設定(KM_LOGTO_ORG_ID)があるときだけ教職員になります<?= $orgReady ? '' : '(いまは設定が無いので、教職員のキーは権限を持ちません)' ?>。
                        </div>
                      </div>
                      <button type="submit" class="btn btn-primary">作る</button>
                    </form>
                  </div>
                </div>
              </div>

              <div class="col-12 col-xl-7">
                <div class="card mb-4">
                  <div class="card-header"><h3 class="card-title mb-0">キーの一覧</h3></div>
                  <div class="card-body p-0">
                    <div class="table-responsive">
                      <table class="table table-hover align-middle mb-0 km-table-cards" id="km-login-keys-table">
                        <thead>
                          <tr>
                            <th scope="col">名前</th>
                            <th scope="col">役割</th>
                            <th scope="col">端末</th>
                            <th scope="col">最後に使った時</th>
                            <th scope="col" class="text-end">操作</th>
                          </tr>
                        </thead>
                        <tbody>
                          <?php if ($rows === [] && $dbError === null): ?>
                            <tr><td colspan="5" class="text-center text-body-secondary py-5">キーはまだありません。</td></tr>
                          <?php endif; ?>
                          <?php foreach ($rows as $row): ?>
                            <tr class="<?= $row['revokedAt'] !== null ? 'text-body-secondary' : '' ?>">
                              <td class="km-card-wide">
                                <div class="fw-semibold"><?= km_e($row['name']) ?></div>
                                <div class="small text-body-secondary">#<?= (int) $row['id'] ?> ・ …<?= km_e($row['hint']) ?> ・ <?= km_e(date('Y-m-d H:i', $row['createdAt'])) ?> に作成</div>
                              </td>
                              <td><?= km_e(KM_LOGIN_KEY_ROLES[$row['role']] ?? $row['role']) ?></td>
                              <td class="small">
                                <?php if ($row['revokedAt'] !== null): ?>
                                  <span class="badge text-bg-dark">止めた(<?= km_e(date('Y-m-d H:i', $row['revokedAt'])) ?>)</span>
                                <?php elseif ($row['bound']): ?>
                                  <?= km_e($row['device'] ?? '(名前なし)') ?>
                                  <?php if ($row['pending']): ?>
                                    <span class="badge text-bg-warning">承認待ち(指紋・顔なし)</span>
                                  <?php elseif ($row['biometric'] === false): ?>
                                    <span class="badge text-bg-secondary">指紋・顔なし(承認済み)</span>
                                  <?php endif; ?>
                                  <br><span class="text-body-secondary"><?= km_e(date('Y-m-d H:i', (int) $row['boundAt'])) ?> に結び付け</span>
                                <?php else: ?>
                                  <span class="badge text-bg-secondary">まだ結び付いていない</span>
                                <?php endif; ?>
                              </td>
                              <td class="small text-nowrap"><?= $row['lastUsedAt'] !== null ? km_e(date('Y-m-d H:i', $row['lastUsedAt'])) : '—' ?></td>
                              <td class="text-end text-nowrap km-card-wide">
                                <?php if ($row['revokedAt'] === null): ?>
                                  <?php if ($row['pending']): ?>
                                    <form method="post" class="d-inline km-login-key-form" data-km-confirm="「<?= km_e($row['device'] ?? '(名前なし)') ?>」を承認しますか?(指紋・顔の無い端末です。承認すると、この端末を持つ人は指紋なしで入れます)">
                                      <?= km_csrf_field() ?>
                                      <input type="hidden" name="action" value="approve">
                                      <input type="hidden" name="id" value="<?= (int) $row['id'] ?>">
                                      <button type="submit" class="btn btn-sm btn-warning">承認</button>
                                    </form>
                                  <?php endif; ?>
                                  <?php if ($row['bound']): ?>
                                    <form method="post" class="d-inline km-login-key-form" data-km-confirm="結び付けを外しますか?(この端末の札もすぐ通らなくなります)">
                                      <?= km_csrf_field() ?>
                                      <input type="hidden" name="action" value="unbind">
                                      <input type="hidden" name="id" value="<?= (int) $row['id'] ?>">
                                      <button type="submit" class="btn btn-sm btn-outline-secondary">結び付けを外す</button>
                                    </form>
                                  <?php endif; ?>
                                  <form method="post" class="d-inline km-login-key-form" data-km-confirm="このキーを止めますか?(戻せません)">
                                    <?= km_csrf_field() ?>
                                    <input type="hidden" name="action" value="revoke">
                                    <input type="hidden" name="id" value="<?= (int) $row['id'] ?>">
                                    <button type="submit" class="btn btn-sm btn-outline-danger">止める</button>
                                  </form>
                                <?php else: ?>
                                  <form method="post" class="d-inline km-login-key-form" data-km-confirm="止めたキー「<?= km_e($row['name']) ?>」を一覧から消しますか?(戻せません)">
                                    <?= km_csrf_field() ?>
                                    <input type="hidden" name="action" value="delete">
                                    <input type="hidden" name="id" value="<?= (int) $row['id'] ?>">
                                    <button type="submit" class="btn btn-sm btn-outline-danger">消す</button>
                                  </form>
                                <?php endif; ?>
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
          </div>
        </div>

        <?php /* 確かめの窓は共通の _inc/partials/scripts.php が data-km-confirm を見て出す(ここで出すと 2 回聞かれる。11-28) */ ?>
<?php require __DIR__ . '/_inc/partials/footer.php'; ?>
