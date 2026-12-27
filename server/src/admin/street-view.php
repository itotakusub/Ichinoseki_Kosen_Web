<?php

declare(strict_types=1);

define('KM_ADMIN', true);
require __DIR__ . '/_inc/guard.php';
require_once dirname(__DIR__) . '/lib/db.php';
require_once dirname(__DIR__) . '/lib/map-floors.php';
require_once dirname(__DIR__) . '/lib/street-view-points.php';
require_once dirname(__DIR__) . '/lib/street-one.php';
require_once dirname(__DIR__) . '/lib/walk-link.php';
require_once dirname(__DIR__) . '/lib/admin-log.php';
require_once dirname(__DIR__) . '/lib/assets.php';

/**
 * ストリートビューの点(2026-11-28、段 28-1。lib/street-view-points.php)。
 *
 * 利用者の答え「道ノードは無いが画像はある感じで。ストリートビューの見れる点みたいなのを表示させる」。
 * - 階を選び、見取り図を押して点を置く(名前は任意)
 * - 点ごとに 360° 写真を上げる・外す(地点の写真と同じ表・同じ上限。lib/panorama.php)
 * - 点を動かす・名前を直す・消す(消すと写真も外す)
 * - 道ノードに付いた写真をまとめて点へ移す(段 28-4 で道ノードを消す前に)
 * - 写真の向きを決める(2026-12-23、段 59 の B)。「向きを決める」で 360° を開き、目印を真ん中の線に合わせて
 *   見取り図で目印を選ぶか、正面を地図の上にする → 入力欄に入る。「向きを保存」を押すまで保存しない(assets/js/street-view.js)
 * - まとめて取り込む(2026-12-23、段 61・計画書の段階 2): この PC の scripts/street_view_3d.py が 3D から作った manifest.json と写真を選び、
 *   下見してから 1 点ずつ admin/api/street-view-import.php へ送る(assets/js/street-view-import.js)
 * - 学校の中を歩く 3D の限定リンク(2026-12-26、段 76。lib/walk-link.php): walk.<本体> のリンクを作る・止める
 * - 1 地点だけ見せるリンク(2026-12-24、段 70。lib/street-one.php): パスワードなしで開ける /street.php のリンクを作る・止める
 *
 * 公開の地図とアプリには、写真のある点だけが出る(管理画面「地図の公開設定」の「ストリートビューを来場者にも出す」に従う)。
 */

$errors = [];
$notice = null;
$dbError = null;
$floors = [];
$points = [];
$photosByPoint = [];
$roadPhotos = 0;
$oneChoices = [];
$oneLink = null;
$floorId = isset($_GET['floor']) && is_string($_GET['floor']) && km_map_floor_id_valid($_GET['floor']) ? $_GET['floor'] : '1';
$actorName = (string) ($GLOBALS['KM_USER']['name'] ?? '');

try {
    $pdo = km_db();
    km_map_floors_ensure_tables($pdo);
    km_street_view_ensure_table($pdo);
    km_panorama_ensure_table($pdo);

    if (($_SERVER['REQUEST_METHOD'] ?? '') === 'POST' && !km_csrf_verify()) {
        $errors[] = 'セッションの有効期限が切れています。ページを再読み込みしてからやり直してください。';
    } elseif (($_SERVER['REQUEST_METHOD'] ?? '') === 'POST') {
        $formAction = (string) ($_POST['form_action'] ?? '');
        $uuid = (string) ($_POST['uuid'] ?? '');
        $postFloor = (string) ($_POST['floor_id'] ?? $floorId);
        $back = './street-view.php?floor=' . rawurlencode(km_map_floor_id_valid($postFloor) ? $postFloor : $floorId);
        try {
            if ($formAction === 'create') {
                $made = km_street_view_create($pdo, $postFloor, $_POST['x'] ?? '', $_POST['y'] ?? '', (string) ($_POST['label'] ?? ''), $actorName);
                km_admin_log_record('content', 'map.street_view_add', $made . '(' . $postFloor . ')');
                header('Location: ' . $back . '&saved=created#sv-' . rawurlencode($made), true, 303);
                exit;
            }
            if ($formAction === 'update') {
                if (!km_street_view_update($pdo, $uuid, $postFloor, $_POST['x'] ?? '', $_POST['y'] ?? '', (string) ($_POST['label'] ?? ''))) {
                    throw new InvalidArgumentException('その点はありません。');
                }
                km_admin_log_record('content', 'map.street_view_update', $uuid . '(' . $postFloor . ')');
                header('Location: ' . $back . '&saved=updated#sv-' . rawurlencode($uuid), true, 303);
                exit;
            }
            if ($formAction === 'delete') {
                $removed = km_street_view_delete($pdo, $uuid);
                if ($removed === null) {
                    throw new InvalidArgumentException('その点はありません。');
                }
                km_admin_log_record('content', 'map.street_view_delete', $uuid . '(写真 ' . $removed . ' 枚)');
                header('Location: ' . $back . '&saved=deleted', true, 303);
                exit;
            }
            if ($formAction === 'photo_add') {
                if (!km_street_view_is_point_uuid($uuid) || km_street_view_find($pdo, $uuid) === null) {
                    throw new InvalidArgumentException('その点はありません。');
                }
                $upload = $_FILES['photo'] ?? null;
                if (!is_array($upload) || ($upload['error'] ?? UPLOAD_ERR_NO_FILE) !== UPLOAD_ERR_OK || !is_uploaded_file((string) $upload['tmp_name'])) {
                    $code = is_array($upload) ? (int) ($upload['error'] ?? 0) : UPLOAD_ERR_NO_FILE;
                    throw new InvalidArgumentException(in_array($code, [UPLOAD_ERR_INI_SIZE, UPLOAD_ERR_FORM_SIZE], true)
                        ? '写真が大きすぎます(' . KM_PANORAMA_MAX_LABEL . ' まで)。' : '写真を受け取れませんでした。');
                }
                if ((int) $upload['size'] > KM_PANORAMA_MAX_BYTES) {
                    throw new InvalidArgumentException('写真が大きすぎます(' . KM_PANORAMA_MAX_LABEL . ' まで)。');
                }
                $headingRaw = trim((string) ($_POST['heading'] ?? ''));
                $heading = $headingRaw === '' ? null : (is_numeric($headingRaw) ? (float) $headingRaw : NAN);
                $added = km_panorama_add($pdo, $uuid, (string) file_get_contents((string) $upload['tmp_name']), $heading, $actorName);
                km_admin_log_record('content', 'map.panorama_add', '#' . $added['id'] . ' / ' . $uuid);
                header('Location: ' . $back . '&saved=photo_added#sv-' . rawurlencode($uuid), true, 303);
                exit;
            }
            if ($formAction === 'photo_delete') {
                $photoId = (int) ($_POST['photo_id'] ?? 0);
                $owner = $pdo->prepare('SELECT node_uuid FROM km_node_panoramas WHERE id = ?');
                $owner->execute([$photoId]);
                // この画面から外せるのは点の写真だけ(地点の写真は管理アプリから)
                if (!km_street_view_is_point_uuid((string) $owner->fetchColumn()) || km_panorama_delete($pdo, $photoId) === null) {
                    throw new InvalidArgumentException('その写真はありません。');
                }
                km_admin_log_record('content', 'map.panorama_delete', '#' . $photoId . ' / ' . $uuid);
                header('Location: ' . $back . '&saved=photo_deleted#sv-' . rawurlencode($uuid), true, 303);
                exit;
            }
            if ($formAction === 'photo_heading') {
                // 写真の向き(段 59 の B)。この画面で直せるのは点の写真だけ(地点の写真は管理アプリから)。空なら向きを外す
                $photoId = (int) ($_POST['photo_id'] ?? 0);
                $owner = $pdo->prepare('SELECT node_uuid FROM km_node_panoramas WHERE id = ?');
                $owner->execute([$photoId]);
                if (!km_street_view_is_point_uuid((string) $owner->fetchColumn())) {
                    throw new InvalidArgumentException('その写真はありません。');
                }
                $headingRaw = trim((string) ($_POST['heading'] ?? ''));
                $heading = $headingRaw === '' ? null : (is_numeric($headingRaw) ? (float) $headingRaw : NAN);
                if (!km_panorama_set_heading($pdo, $photoId, $heading)) {
                    throw new InvalidArgumentException('その写真はありません。');
                }
                km_admin_log_record('content', 'map.panorama_heading', '#' . $photoId . ' / ' . $uuid . '(' . ($heading === null ? 'なし' : round($heading, 1) . '°') . ')');
                header('Location: ' . $back . '&saved=photo_heading#sv-' . rawurlencode($uuid), true, 303);
                exit;
            }
            if ($formAction === 'one_make') {
                $still = is_string($_POST['one_point'] ?? null) ? $_POST['one_point'] : '';
                $days = (int) ($_POST['one_days'] ?? 0);
                km_street_one_make($pdo, $still, $days);
                // リンクの中身(トークン)は記録に書かない
                km_admin_log_record('content', 'map.street_one_make', $still . '(' . $days . ' 日)');
                header('Location: ' . $back . '&saved=one_made#km-street-one', true, 303);
                exit;
            }
            if ($formAction === 'one_clear') {
                km_street_one_clear($pdo);
                km_admin_log_record('content', 'map.street_one_clear', '');
                header('Location: ' . $back . '&saved=one_cleared#km-street-one', true, 303);
                exit;
            }
            if ($formAction === 'walk_make') {
                $days = (int) ($_POST['walk_days'] ?? -1);
                km_walk_make($pdo, $days);
                // リンクの中身(トークン)は記録に書かない
                km_admin_log_record('content', 'map.walk_make', $days === 0 ? '止めるまで' : $days . ' 日');
                header('Location: ' . $back . '&saved=walk_made#km-walk', true, 303);
                exit;
            }
            if ($formAction === 'walk_clear') {
                km_walk_clear($pdo);
                km_admin_log_record('content', 'map.walk_clear', '');
                header('Location: ' . $back . '&saved=walk_cleared#km-walk', true, 303);
                exit;
            }
            if ($formAction === 'adopt_roads') {                $made = km_street_view_adopt_road_photos($pdo, $actorName);
                km_admin_log_record('content', 'map.street_view_adopt', '道ノードの写真を点へ: ' . $made . ' か所');
                header('Location: ' . $back . '&saved=adopted&count=' . $made, true, 303);
                exit;
            }
        } catch (InvalidArgumentException $exception) {
            $errors[] = $exception->getMessage();
        }
    }

    $saved = (string) ($_GET['saved'] ?? '');
    $notice = [
        'created' => '点を置きました。下の一覧から 360° 写真を上げてください(写真の無い点は地図に出ません)。',
        'updated' => '点を直しました。',
        'deleted' => '点を消しました(付いていた写真も外しました)。',
        'photo_added' => '写真を足しました。アプリには次に地図を取得・更新したときに届きます。',
        'photo_deleted' => '写真を外しました。',
        'photo_heading' => '写真の向きを保存しました。',
        'one_made' => '1 地点だけ見せるリンクを作りました。下の欄からコピーして渡してください。',
        'one_cleared' => '1 地点だけ見せるリンクを止めました。',
        'walk_made' => '学校の中を歩く 3D のリンクを作りました。下の欄からコピーして渡してください。',
        'walk_cleared' => '学校の中を歩く 3D のリンクを止めました(長くて 1 分で開けなくなります)。',
        'adopted' => '道ノードの写真を ' . (int) ($_GET['count'] ?? 0) . ' か所の点へ移しました。',
    ][$saved] ?? null;

    $floors = array_values(array_filter(km_map_floors_admin($pdo), static fn (array $f): bool => $f['coordWidth'] > 0 && $f['coordHeight'] > 0));
    $points = km_street_view_list($pdo);
    foreach (km_panorama_manifest($pdo, km_street_view_uuid_set($pdo)) as $uuid => $rows) {
        $photosByPoint[$uuid] = $rows;
    }
    $roadPhotos = km_street_view_road_photo_count($pdo);
    $oneChoices = km_street_one_choices();
    $oneLink = km_street_one_current($pdo);
    $walkRelease = km_walk_release();
    $walkLink = km_walk_current($pdo);
} catch (Throwable $exception) {
    error_log('street-view.php: ' . $exception->getMessage());
    $dbError = km_admin_error_message($exception, '詳しくはサーバーのログを照合してください。');
}

$current = null;
foreach ($floors as $floor) {
    if ($floor['id'] === $floorId) {
        $current = $floor;
    }
}
if ($current === null && $floors !== []) {
    $current = $floors[0];
    $floorId = $current['id'];
}
$floorPoints = array_values(array_filter($points, static fn (array $p): bool => $p['floor'] === $floorId));
$countsByFloor = [];
foreach ($points as $point) {
    $countsByFloor[$point['floor']] = ($countsByFloor[$point['floor']] ?? 0) + 1;
}
$imageUrl = static fn (array $floor): string => '/api/floor-image.php?floor=' . rawurlencode($floor['id']) . '&v=' . $floor['imageVersion'];
$fmt = static fn (float $v): string => rtrim(rtrim(number_format($v, 2, '.', ''), '0'), '.');

$KM_PAGE = [
    'nav' => 'streetView',
    'titleKey' => 'page.streetView.title',
    'title' => 'ストリートビューの点 | KosenMap 管理',
    'h1Key' => 'page.streetView.h1',
    'h1' => 'ストリートビューの点',
    'crumbs' => [
        ['key' => 'page.streetView.h1', 'text' => 'ストリートビューの点'],
    ],
    // 向きを決める道具の 360° の画面(段 59 の B。Main/panorama-viewer.js の見た目)
    'css' => ['/' . km_public_asset('Main/panorama.css')],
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
              <div class="alert alert-success" role="alert"><?= km_e($notice) ?></div>
            <?php endif; ?>
            <?php foreach ($errors as $error): ?>
              <div class="alert alert-danger" role="alert"><?= km_e($error) ?></div>
            <?php endforeach; ?>
            <?php if ($dbError !== null): ?>
              <div class="alert alert-warning" role="alert"><?= km_e($dbError) ?></div>
            <?php endif; ?>

            <div class="alert alert-info fs-7" role="note">
              地点(部屋・道)とは別の「360° 写真を見られる点」です。経路や現在地の測位には使いません。
              ふだんは<strong>管理者だけ</strong>が見られます。写真のある点を来場者にも出すかは <a href="./map-settings.php">地図の公開設定</a> の「ストリートビューを来場者にも出す」で決めます。
              写真を足したら <a href="./panorama-embed.php">ストリートビューの特徴</a> で「まだの分を作る」を押すと、カメラの位置当てにも使えます。
            </div>

            <?php if ($roadPhotos > 0): ?>
              <div class="alert alert-warning d-flex flex-wrap align-items-center gap-2" role="alert">
                <span>道ノードに 360° 写真が <strong><?= (int) $roadPhotos ?></strong> 枚付いています。道ノードを消すと配られなくなるので、先に同じ位置の点へ移してください。</span>
                <form method="post" class="m-0" data-km-confirm="道ノードに付いた写真を、同じ位置に作る点へ移します。よろしいですか?">
                  <?= km_csrf_field() ?>
                  <input type="hidden" name="form_action" value="adopt_roads">
                  <input type="hidden" name="floor_id" value="<?= km_e($floorId) ?>">
                  <button type="submit" class="btn btn-sm btn-warning">道ノードの写真を点へ移す</button>
                </form>
              </div>
            <?php endif; ?>

            <?php // 1 地点だけ見せるリンク(段 70)。写真の置き場が無い環境では出さない ?>
            <?php if ($oneChoices !== []): ?>
              <div class="card mb-4" id="km-street-one" data-km-street-one data-ver="<?= km_e(km_map_layers_index()['ver']) ?>">
                <div class="card-header"><h3 class="card-title">1 地点だけ見せるリンク(パスワードなし)</h3></div>
                <div class="card-body">
                  <p class="fs-7 text-body-secondary">
                    リンクを知っている人は、ログインもアクセスコードも無しで、選んだ 1 枚だけを見られます。地図やほかの写真は見られません。
                    リンクは 1 本だけで、作り直すと前のリンクは使えなくなります。
                  </p>
                  <?php if ($oneLink !== null): ?>
                    <label class="form-label" for="km-street-one-url">いまのリンク(<?= km_e($oneLink['floor']) ?> 階・<?= km_e($oneLink['still']) ?>・<?= km_e(date('Y/m/d H:i', $oneLink['expiresAt'])) ?> まで)</label>
                    <div class="input-group mb-2">
                      <input class="form-control" id="km-street-one-url" type="text" readonly value="<?= km_e(km_site_url(null, '/street.php?t=' . $oneLink['token'])) ?>">
                      <button type="button" class="btn btn-outline-secondary" data-km-copy="km-street-one-url">コピー</button>
                    </div>
                    <form method="post" class="mb-4" data-km-confirm="このリンクを止めます。渡した相手は見られなくなります。よろしいですか?">
                      <?= km_csrf_field() ?>
                      <input type="hidden" name="form_action" value="one_clear">
                      <input type="hidden" name="floor_id" value="<?= km_e($floorId) ?>">
                      <button type="submit" class="btn btn-sm btn-outline-danger">リンクを止める</button>
                    </form>
                  <?php endif; ?>
                  <div class="row g-3">
                    <div class="col-12 col-lg-5">
                      <form method="post"<?= $oneLink !== null ? ' data-km-confirm="前のリンクは使えなくなります。作り直しますか?"' : '' ?>>
                        <?= km_csrf_field() ?>
                        <input type="hidden" name="form_action" value="one_make">
                        <input type="hidden" name="floor_id" value="<?= km_e($floorId) ?>">
                        <label class="form-label" for="km-street-one-point">見せる地点</label>
                        <?php $onePicked = $oneLink['still'] ?? (isset($oneChoices[KM_STREET_ONE_DEFAULT]) ? KM_STREET_ONE_DEFAULT : array_key_first($oneChoices)); ?>
                        <select class="form-select mb-2" id="km-street-one-point" name="one_point" data-km-street-one-point>
                          <?php foreach (array_unique($oneChoices) as $oneGroup): // 点が 144 か所に増えたので、階ごとにまとめる(段 73) ?>
                            <optgroup label="<?= km_e($oneGroup) ?> 階">
                              <?php foreach (array_keys($oneChoices, $oneGroup, true) as $still): ?>
                                <option value="<?= km_e($still) ?>" <?= $still === $onePicked ? 'selected' : '' ?>><?= km_e($oneGroup) ?> 階・<?= km_e($still) ?></option>
                              <?php endforeach; ?>
                            </optgroup>
                          <?php endforeach; ?>
                        </select>
                        <label class="form-label" for="km-street-one-days">期限</label>
                        <select class="form-select mb-3" id="km-street-one-days" name="one_days">
                          <?php foreach (KM_STREET_ONE_DAYS as $days): ?>
                            <option value="<?= $days ?>" <?= $days === 7 ? 'selected' : '' ?>><?= $days ?> 日</option>
                          <?php endforeach; ?>
                        </select>
                        <button type="submit" class="btn btn-primary btn-sm"><?= $oneLink === null ? 'リンクを作る' : 'リンクを作り直す' ?></button>
                        <button type="button" class="btn btn-outline-secondary btn-sm" data-km-street-one-look>360° で確かめる</button>
                      </form>
                    </div>
                    <div class="col-12 col-lg-7">
                      <img class="img-fluid rounded" alt="選んだ地点の写真" data-km-street-one-preview>
                    </div>
                  </div>
                </div>
              </div>
            <?php endif; ?>

            <?php // 学校の中を歩く 3D の限定リンク(段 76)。中身は PC の scripts/walk-push.ps1 が置く ?>
            <?php if ($dbError === null): ?>
              <div class="card mb-4" id="km-walk">
                <div class="card-header"><h3 class="card-title">学校の中を歩く 3D のリンク(パスワードなし)</h3></div>
                <div class="card-body">
                  <p class="fs-7 text-body-secondary">
                    リンクを知っている人は、ログインもアクセスコードも無しで、1〜5 階をブラウザで歩けます。貼ってある写真はありません。
                    リンクは 1 本だけで、作り直すと前のリンクは使えなくなります。パソコンの Chrome か Edge 向けです。
                    日本の中からだけ開けます(海外や、海外を経由する VPN からは開けません)。
                  </p>
                  <?php if ($walkRelease === null): ?>
                    <p class="mb-3">まだ 3D のデータを置いていません。PC で scripts/walk-push.ps1 を動かすと、ここに版が出ます。</p>
                  <?php else: ?>
                    <p class="mb-3">載っている版: <?= km_e($walkRelease['release']) ?>(<?= km_e(number_format($walkRelease['bytes'] / 1048576)) ?> MB・<?= (int) $walkRelease['files'] ?> ファイル)</p>
                  <?php endif; ?>
                  <?php if ($walkLink !== null): ?>
                    <label class="form-label" for="km-walk-url">いまのリンク(<?= $walkLink['expiresAt'] === 0 ? '止めるまで' : km_e(date('Y/m/d H:i', $walkLink['expiresAt'])) . ' まで' ?>)</label>
                    <div class="input-group mb-2">
                      <input class="form-control" id="km-walk-url" type="text" readonly value="<?= km_e(km_site_walk_origin() . '/' . $walkLink['token'] . '/') ?>">
                      <button type="button" class="btn btn-outline-secondary" data-km-copy="km-walk-url">コピー</button>
                    </div>
                    <form method="post" class="mb-4" data-km-confirm="このリンクを止めます。渡した相手は見られなくなります。よろしいですか?">
                      <?= km_csrf_field() ?>
                      <input type="hidden" name="form_action" value="walk_clear">
                      <input type="hidden" name="floor_id" value="<?= km_e($floorId) ?>">
                      <button type="submit" class="btn btn-sm btn-outline-danger">リンクを止める</button>
                    </form>
                  <?php endif; ?>
                  <form method="post" class="d-flex flex-wrap align-items-end gap-2"<?= $walkLink !== null ? ' data-km-confirm="前のリンクは使えなくなります。作り直しますか?"' : '' ?>>
                    <?= km_csrf_field() ?>
                    <input type="hidden" name="form_action" value="walk_make">
                    <input type="hidden" name="floor_id" value="<?= km_e($floorId) ?>">
                    <div>
                      <label class="form-label" for="km-walk-days">期限</label>
                      <select class="form-select" id="km-walk-days" name="walk_days">
                        <?php foreach (KM_WALK_DAYS as $days): ?>
                          <option value="<?= $days ?>" <?= $days === 30 ? 'selected' : '' ?>><?= $days === 0 ? '止めるまで' : $days . ' 日' ?></option>
                        <?php endforeach; ?>
                      </select>
                    </div>
                    <button type="submit" class="btn btn-primary"<?= $walkRelease === null ? ' disabled' : '' ?>><?= $walkLink === null ? 'リンクを作る' : 'リンクを作り直す' ?></button>
                  </form>
                </div>
              </div>
            <?php endif; ?>

            <ul class="nav nav-pills mb-3 flex-wrap" id="km-sv-floors">              <?php foreach ($floors as $floor): ?>
                <li class="nav-item">
                  <a class="nav-link <?= $floor['id'] === $floorId ? 'active' : '' ?>" href="./street-view.php?floor=<?= km_e(rawurlencode($floor['id'])) ?>#km-sv-floors">
                    <?= km_e($floor['label']) ?><?php if (($countsByFloor[$floor['id']] ?? 0) > 0): ?> <span class="badge text-bg-secondary"><?= (int) $countsByFloor[$floor['id']] ?></span><?php endif; ?>
                  </a>
                </li>
              <?php endforeach; ?>
            </ul>

            <?php if ($current !== null): ?>
              <div class="row">
                <div class="col-12 col-xxl-7">
                  <div class="card mb-4">
                    <div class="card-header"><h3 class="card-title"><?= km_e($current['label']) ?> の見取り図(押すと、その位置に点を置く用意をします)</h3></div>
                    <div class="card-body">
                      <div class="km-sv-map" data-km-sv-map data-floor-id="<?= km_e($floorId) ?>"
                           data-coord-width="<?= (int) $current['coordWidth'] ?>" data-coord-height="<?= (int) $current['coordHeight'] ?>">
                        <?php if (!$current['imageMissing']): ?>
                          <img class="km-sv-map-img" src="<?= km_e($imageUrl($current)) ?>" alt="<?= km_e($current['label']) ?> の見取り図" draggable="false">
                        <?php endif; ?>
                        <?php foreach ($floorPoints as $point): ?>
                          <a class="km-sv-dot <?= ($photosByPoint[$point['uuid']] ?? []) === [] ? 'km-sv-dot-empty' : '' ?>" href="#sv-<?= km_e($point['uuid']) ?>"
                             data-x="<?= km_e($fmt($point['x'])) ?>" data-y="<?= km_e($fmt($point['y'])) ?>"
                             title="<?= km_e($point['label'] !== '' ? $point['label'] : '名前なし') ?>(写真 <?= count($photosByPoint[$point['uuid']] ?? []) ?> 枚)"></a>
                        <?php endforeach; ?>
                        <span class="km-sv-dot km-sv-dot-new" data-km-sv-new hidden></span>
                        <?php // 向きを決める道具で目印を選ぶ間だけ(段 59 の B): 撮った位置の紫の点と一言 ?>
                        <span class="km-sv-dot km-sv-dot-shot" data-km-sv-shot hidden></span>
                        <p class="km-sv-pick-note" data-km-sv-pick-note role="status" hidden></p>
                      </div>
                      <div class="form-text">青い点 = 写真あり・灰色の点 = 写真なし(地図に出ません)・赤い点 = これから置く位置・紫の点 = 向きを決めている写真を撮った位置。</div>
                    </div>
                  </div>
                </div>

                <div class="col-12 col-xxl-5">
                  <div class="card mb-4 card-primary card-outline">
                    <div class="card-header"><h3 class="card-title">点を置く</h3></div>
                    <div class="card-body">
                      <form method="post" data-km-sv-create>
                        <?= km_csrf_field() ?>
                        <input type="hidden" name="form_action" value="create">
                        <input type="hidden" name="floor_id" value="<?= km_e($floorId) ?>">
                        <div class="row g-2 mb-2">
                          <div class="col-6">
                            <label class="form-label" for="km-sv-x">横(x)</label>
                            <input class="form-control" id="km-sv-x" name="x" type="number" step="0.01" min="0" max="<?= (int) $current['coordWidth'] ?>" required data-km-sv-x>
                          </div>
                          <div class="col-6">
                            <label class="form-label" for="km-sv-y">縦(y・下が 0)</label>
                            <input class="form-control" id="km-sv-y" name="y" type="number" step="0.01" min="0" max="<?= (int) $current['coordHeight'] ?>" required data-km-sv-y>
                          </div>
                        </div>
                        <label class="form-label" for="km-sv-label">名前(任意。例: 2F 東の廊下)</label>
                        <input class="form-control mb-2" id="km-sv-label" name="label" maxlength="<?= KM_STREET_VIEW_LABEL_MAX ?>">
                        <button type="submit" class="btn btn-primary btn-sm">この位置に置く</button>
                      </form>
                    </div>
                  </div>

                  <?php // まとめて取り込む(2026-12-23、段 61・計画書の段階 2)。下見までは何も送らない。送るのは「取り込む」を押してから 1 点ずつ ?>
                  <div class="card mb-4">
                    <div class="card-header"><h3 class="card-title">まとめて取り込む(360° 動画の 3D から作った点)</h3></div>
                    <div class="card-body" data-km-sv-import>
                      <p class="fs-7 text-body-secondary mb-2">
                        この PC で <code>scripts/street_view_3d.py</code> が作った <code>manifest.json</code> と、<code>photos</code> の写真をまとめて選びます。
                        <?= km_e($current['label']) ?> の分だけ取り込めます。
                      </p>
                      <label class="form-label fs-7 mb-0" for="km-sv-import-manifest">manifest.json</label>
                      <input class="form-control form-control-sm mb-2" id="km-sv-import-manifest" type="file" accept=".json,application/json" data-km-sv-import-manifest>
                      <label class="form-label fs-7 mb-0" for="km-sv-import-photos">写真(photos の中を全部。JPEG / WebP・1 枚 <?= KM_PANORAMA_MAX_LABEL ?> まで)</label>
                      <input class="form-control form-control-sm mb-2" id="km-sv-import-photos" type="file" accept="image/jpeg,image/webp" multiple data-km-sv-import-photos>
                      <div class="form-check mb-2">
                        <input class="form-check-input" type="checkbox" id="km-sv-import-merge" checked data-km-sv-import-merge>
                        <label class="form-check-label fs-7" for="km-sv-import-merge">1 m 以内に点があれば、新しく置かずにその点へ写真を足す(撮り直して取り込み直しても点が増えない)</label>
                      </div>
                      <p class="fs-7 mb-2" role="status" data-km-sv-import-summary>manifest.json と写真を選ぶと、ここに下見が出ます。</p>
                      <ul class="fs-7 text-danger mb-2" data-km-sv-import-skipped hidden></ul>
                      <div class="d-flex flex-wrap align-items-center gap-2">
                        <button type="button" class="btn btn-sm btn-primary" data-km-sv-import-start disabled>取り込む</button>
                        <button type="button" class="btn btn-sm btn-outline-secondary" data-km-sv-import-reload hidden>ページを読み直す</button>
                        <span class="fs-7" role="status" data-km-sv-import-progress></span>
                      </div>
                    </div>
                  </div>
                </div>
              </div>

              <div class="card mb-4">
                <div class="card-header"><h3 class="card-title"><?= km_e($current['label']) ?> の点(<?= count($floorPoints) ?>)</h3></div>
                <div class="card-body p-0">
                  <?php if ($floorPoints === []): ?>
                    <p class="p-3 mb-0 text-body-secondary">この階にはまだ点がありません。見取り図を押して置いてください。</p>
                  <?php endif; ?>
                  <?php foreach ($floorPoints as $point): $photos = $photosByPoint[$point['uuid']] ?? []; ?>
                    <div class="border-bottom p-3" id="sv-<?= km_e($point['uuid']) ?>">
                      <div class="d-flex flex-wrap gap-2 align-items-baseline mb-2">
                        <strong><?= km_e($point['label'] !== '' ? $point['label'] : '名前なし') ?></strong>
                        <span class="fs-7 text-body-secondary">写真 <?= count($photos) ?> / <?= KM_PANORAMA_MAX_PER_NODE ?> 枚・作った人 <?= km_e($point['createdBy']) ?>・<?= km_e($point['createdAt']) ?></span>
                        <?php if ($point['sourceNodeUuid'] !== null): ?><span class="badge text-bg-light">元の地点から移した写真</span><?php endif; ?>
                      </div>
                      <form method="post" class="row g-2 align-items-end mb-2">
                        <?= km_csrf_field() ?>
                        <input type="hidden" name="form_action" value="update">
                        <input type="hidden" name="uuid" value="<?= km_e($point['uuid']) ?>">
                        <div class="col-6 col-md-2">
                          <label class="form-label fs-7">階</label>
                          <select class="form-select form-select-sm" name="floor_id">
                            <?php foreach ($floors as $floor): ?>
                              <option value="<?= km_e($floor['id']) ?>" <?= $floor['id'] === $point['floor'] ? 'selected' : '' ?>><?= km_e($floor['label']) ?></option>
                            <?php endforeach; ?>
                          </select>
                        </div>
                        <div class="col-3 col-md-2">
                          <label class="form-label fs-7">x</label>
                          <input class="form-control form-control-sm" name="x" type="number" step="0.01" min="0" value="<?= km_e($fmt($point['x'])) ?>" required>
                        </div>
                        <div class="col-3 col-md-2">
                          <label class="form-label fs-7">y</label>
                          <input class="form-control form-control-sm" name="y" type="number" step="0.01" min="0" value="<?= km_e($fmt($point['y'])) ?>" required>
                        </div>
                        <div class="col-12 col-md-4">
                          <label class="form-label fs-7">名前</label>
                          <input class="form-control form-control-sm" name="label" maxlength="<?= KM_STREET_VIEW_LABEL_MAX ?>" value="<?= km_e($point['label']) ?>">
                        </div>
                        <div class="col-12 col-md-2">
                          <button type="submit" class="btn btn-sm btn-outline-primary w-100">直す</button>
                        </div>
                      </form>
                      <?php if ($photos !== []): ?>
                        <ul class="list-unstyled fs-7 mb-2">
                          <?php foreach ($photos as $photo): ?>
                            <li class="d-flex flex-wrap align-items-center gap-2 mb-1">
                              <span>#<?= (int) $photo['id'] ?>・<?= (int) $photo['width'] ?>×<?= (int) $photo['height'] ?>・<?= km_e(km_upload_format_size((int) $photo['bytes'])) ?><?= $photo['heading'] !== null ? '・向き ' . km_e((string) $photo['heading']) . '°' : '' ?></span>
                              <a href="/api/panorama.php?h=<?= km_e($photo['sha256']) ?>" target="_blank" rel="noopener">写真を開く</a>
                              <?php // 向きを決める(段 59 の B)。押しても保存しない。入力欄に入るので「向きを保存」で保存する ?>
                              <button type="button" class="btn btn-sm btn-outline-secondary py-0" data-km-sv-heading-tool
                                      data-sha256="<?= km_e($photo['sha256']) ?>" data-target="km-sv-heading-<?= (int) $photo['id'] ?>"
                                      data-x="<?= km_e($fmt($point['x'])) ?>" data-y="<?= km_e($fmt($point['y'])) ?>"
                                      data-label="<?= km_e($point['label'] !== '' ? $point['label'] : '名前なし') ?>">向きを決める</button>
                              <form method="post" class="m-0 d-flex align-items-center gap-1">
                                <?= km_csrf_field() ?>
                                <input type="hidden" name="form_action" value="photo_heading">
                                <input type="hidden" name="uuid" value="<?= km_e($point['uuid']) ?>">
                                <input type="hidden" name="floor_id" value="<?= km_e($point['floor']) ?>">
                                <input type="hidden" name="photo_id" value="<?= (int) $photo['id'] ?>">
                                <label class="visually-hidden" for="km-sv-heading-<?= (int) $photo['id'] ?>">写真 #<?= (int) $photo['id'] ?> の向き(度)</label>
                                <input class="form-control form-control-sm km-sv-heading-input" id="km-sv-heading-<?= (int) $photo['id'] ?>" type="number" name="heading"
                                       min="0" max="359.9" step="0.1" placeholder="向き(度)" value="<?= $photo['heading'] !== null ? km_e((string) $photo['heading']) : '' ?>">
                                <button type="submit" class="btn btn-sm btn-outline-primary py-0">向きを保存</button>
                              </form>
                              <form method="post" class="m-0" data-km-confirm="この写真を外します。よろしいですか?">
                                <?= km_csrf_field() ?>
                                <input type="hidden" name="form_action" value="photo_delete">
                                <input type="hidden" name="uuid" value="<?= km_e($point['uuid']) ?>">
                                <input type="hidden" name="floor_id" value="<?= km_e($point['floor']) ?>">
                                <input type="hidden" name="photo_id" value="<?= (int) $photo['id'] ?>">
                                <button type="submit" class="btn btn-sm btn-outline-danger py-0">外す</button>
                              </form>
                            </li>
                          <?php endforeach; ?>
                        </ul>
                      <?php endif; ?>
                      <div class="d-flex flex-wrap gap-2 align-items-end">
                        <?php if (count($photos) < KM_PANORAMA_MAX_PER_NODE): ?>
                          <form method="post" enctype="multipart/form-data" class="d-flex flex-wrap gap-2 align-items-end m-0">
                            <?= km_csrf_field() ?>
                            <input type="hidden" name="form_action" value="photo_add">
                            <input type="hidden" name="uuid" value="<?= km_e($point['uuid']) ?>">
                            <input type="hidden" name="floor_id" value="<?= km_e($point['floor']) ?>">
                            <div>
                              <label class="form-label fs-7 mb-0">360° 写真(JPEG / WebP・<?= KM_PANORAMA_MAX_LABEL ?> まで・横:縦 = 2:1)</label>
                              <input class="form-control form-control-sm" type="file" name="photo" accept="image/jpeg,image/webp" required aria-label="360° の写真">
                            </div>
                            <div>
                              <label class="form-label fs-7 mb-0">向き(度・任意)</label>
                              <input class="form-control form-control-sm" type="number" name="heading" min="0" max="359.9" step="0.1">
                            </div>
                            <button type="submit" class="btn btn-sm btn-primary">写真を足す</button>
                          </form>
                        <?php endif; ?>
                        <form method="post" class="m-0 ms-auto" data-km-confirm="この点を消します。付いている写真も外します。よろしいですか?">
                          <?= km_csrf_field() ?>
                          <input type="hidden" name="form_action" value="delete">
                          <input type="hidden" name="uuid" value="<?= km_e($point['uuid']) ?>">
                          <input type="hidden" name="floor_id" value="<?= km_e($point['floor']) ?>">
                          <button type="submit" class="btn btn-sm btn-outline-danger">点を消す</button>
                        </form>
                      </div>
                    </div>
                  <?php endforeach; ?>
                </div>
              </div>
            <?php endif; ?>

          </div>
        </div>
        <!--end::App Content-->
        <?php // 360° の見る画面(段 59 の B。公開の地図と同じ Main/panorama-viewer.js。管理用のホストも /Main/ を通す) ?>
        <script src="<?= km_e('/' . km_public_asset('Main/panorama-viewer.js')) ?>"></script>
        <script src="<?= km_e(km_asset('./assets/js/street-view.js')) ?>"></script>
        <script src="<?= km_e(km_asset('./assets/js/street-one.js')) ?>"></script>
        <?php // まとめて取り込む(段 61) ?>
        <script src="<?= km_e(km_asset('./assets/js/street-view-import.js')) ?>"></script>
<?php require __DIR__ . '/_inc/partials/footer.php'; ?>
