<?php

declare(strict_types=1);

define('KM_ADMIN', true);
require __DIR__ . '/_inc/guard.php';
require_once dirname(__DIR__) . '/lib/db.php';
require_once dirname(__DIR__) . '/lib/app-map-sync.php';
require_once dirname(__DIR__) . '/lib/admin-log.php';

/**
 * 管理アプリの書き出しを、この Website の地点と経路へ取り込む。
 *
 * ## 向きが変わった(2026-09-03)
 *
 * 以前は「アプリが正本」で、この画面は**配信中のファイルを読んで作り直す**だけだった。
 * 作り直しとは文字どおり `DELETE` してから入れ直すことで、
 * **Website で足したものは毎回消えていた。**
 *
 * いまは Website が地図の保管庫で、作成・編集・配信もここで行う。
 * アプリでも編集できる(利用者の判断)ので、**この画面はアプリ側の変更を戻す口**になる。
 *
 * ## 作り直さない
 *
 * 上げた地図に無いものは**既定で残す。** 消すのは明示的に選んだときだけ。
 * 両方で編集する以上、片方が黙って全部を作り直すと、
 * もう片方で直したものが消える —— それが「地図が2つある」状態の正体だった。
 *
 * ## 適用の前に必ず数を見せる
 *
 * 何件増えて何件置き換わり、消すと**どの氏名が失われる**のかを出してから押させる。
 *
 * ## 管理アプリのイベントもここから(2026-11-02)
 *
 * 以前はイベントモードの画面にあった。管理アプリから入れる口を 1 つにまとめた(_inc/event-import.php)。
 */

$slug = 'kosen-main';
$errors = [];
$notice = null;

$existing = [];
$converted = null;
$diff = null;
$dbError = null;

try {
    $pdo = km_db();
    $existing = km_app_map_sync_existing($pdo);
} catch (Throwable $exception) {
    error_log('map-sync.php db failed: ' . $exception->getMessage());
    $dbError = $exception->getMessage();
}

/*
 * Website の地図を書き出す(2026-11-23、段 7-7)。中身は配信と同じ組み立て(lib/app-map-publish.php の km_app_map_export)で、
 * 形は管理アプリの書き出しと同じ kosenmap-map。読むだけの GET(ほかのダウンロードと同じ。admin/backups.php)。
 * **パスワードはここへ来ない**(付けるときはブラウザが受け取ってから包む。admin/assets/js/map-file-unlock.js)
 */
if (($_SERVER['REQUEST_METHOD'] ?? '') === 'GET' && ($_GET['export'] ?? '') === '1') {
    require_once dirname(__DIR__) . '/lib/app-map-publish.php';
    $withLearning = ($_GET['learning'] ?? '0') === '1';
    $withEvents = ($_GET['events'] ?? '0') === '1';
    try {
        if ($dbError !== null || !isset($pdo)) {
            throw new KmUserError('データベースに接続できないため書き出せません。');
        }
        $export = km_app_map_export($pdo, $withLearning, $withEvents);
        km_admin_log_record('content', 'map.export', sprintf(
            '地点 %d・線 %d・学習 %s・イベント %s',
            $export['nodes'], $export['lines'], $withLearning ? $export['fingerprints'] . ' 件' : 'なし', $withEvents ? $export['events'] . ' 件' : 'なし'
        ));
        header('Content-Type: application/json; charset=utf-8');
        header('Content-Disposition: attachment; filename="' . $export['fileName'] . '"');
        header('Cache-Control: no-store');
        header('X-Content-Type-Options: nosniff');
        echo $export['json'];
        exit;
    } catch (Throwable $exception) {
        error_log('map-sync.php export failed: ' . $exception->getMessage());
        $errors[] = $exception instanceof KmUserError ? $exception->getMessage() : '書き出せませんでした。詳しくはサーバーのログを照合してください。';
    }
}

if (($_SERVER['REQUEST_METHOD'] ?? '') === 'POST' && !km_csrf_verify()) {
    // 副作用を起こす前に弾く
    $errors[] = 'セッションの有効期限が切れています。ページを再読み込みしてからやり直してください。';
} elseif (($_SERVER['REQUEST_METHOD'] ?? '') === 'POST' && str_starts_with((string) ($_POST['form_action'] ?? ''), 'import_')) {
    // 管理アプリのイベント(下の _inc/event-import.php が受ける)
    $kmEventImportVerified = true;
} elseif (($_SERVER['REQUEST_METHOD'] ?? '') === 'POST') {
    $action = (string) ($_POST['do_sync'] ?? '');

    if ($action === 'upload') {
        $file = $_FILES['map_json'] ?? null;
        if (!is_array($file) || (int) ($file['error'] ?? UPLOAD_ERR_NO_FILE) !== UPLOAD_ERR_OK) {
            $errors[] = 'ファイルを受け取れませんでした。';
        } elseif (!is_uploaded_file((string) $file['tmp_name'])) {
            // **上げられたファイル以外を読ませない**
            $errors[] = 'ファイルを受け取れませんでした。';
        } else {
            $reason = km_app_map_import_store(
                (string) $file['tmp_name'],
                (int) ($file['size'] ?? 0)
            );
            if ($reason !== null) {
                $errors[] = $reason;
            } else {
                km_admin_log_record('content', 'map.import_upload', (string) ($file['name'] ?? ''));
                header('Location: ./map-sync.php?uploaded=1', true, 302);
                exit;
            }
        }
    } elseif ($action === 'discard') {
        km_app_map_import_discard();
        header('Location: ./map-sync.php?discarded=1', true, 302);
        exit;
    } elseif ($action === 'apply') {
        $staged = km_app_map_import_load();
        if ($staged['map'] === null) {
            $errors[] = '取り込み待ちの地図がありません。先にファイルを上げてください。';
        } else {
            /*
             * **取り込みだけは時間の上限を広げる。** 地点が数百あると1件ずつの UPDATE が並び、
             * 既定の max_execution_time(30秒、docker/php/99-limits.ini)を超えうる。
             * 途中で切られると半分だけ入った地図になるので、この処理に限って明示する。
             * SQL の1文ごとの上限(lib/db.php の 15 秒)はそのまま効く。
             */
            set_time_limit(120);
            try {
                $removeMissing = ($_POST['remove_missing'] ?? '') === '1';
                /*
                 * **既定で守る側に倒す。** チェックを外したときだけ上書きさせる ——
                 * 氏名が消えるのは、画面のどこにも出ない失敗になる。
                 */
                $keepOccupantNames = ($_POST['overwrite_occupant'] ?? '') !== '1';
                $result = km_app_map_sync_apply(
                    km_db(),
                    km_app_map_to_web($staged['map']),
                    $removeMissing,
                    $keepOccupantNames
                );
                km_admin_log_record(
                    'content',
                    'map.sync',
                    "追加{$result['added']} / 更新{$result['updated']} / 削除{$result['removed']}"
                    . " / 経路+{$result['edgesAdded']}-{$result['edgesRemoved']}"
                    . ($result['photosMoved'] > 0 ? " / 写真を点へ移した地点{$result['photosMoved']}" : '')
                );
                /*
                 * **取り込んだら置き場を空にする。**
                 * 残すと、次に開いた人が「まだ取り込んでいない」と読む。
                 */
                km_app_map_import_discard();
                // 消した地点の 360° 写真を点へ移したら、その数を知らせる(段 28-1。lib/street-view-points.php)
                header('Location: ./map-sync.php?synced=1' . ($result['photosMoved'] > 0 ? '&photos=' . (int) $result['photosMoved'] : ''), true, 302);
                exit;
            } catch (Throwable $exception) {
                error_log('map-sync.php apply failed: ' . $exception->getMessage());
                // DB の文面は出さない(lib/user-error.php)。入力の検証で断った文だけそのまま出る
                $errors[] = km_admin_error_message($exception, '取り込めませんでした。');
            }
        }
    }
}

$staged = km_app_map_import_load();
if ($staged['error'] !== null) {
    $errors[] = $staged['error'];
}
$map = $staged['map'];

$details = null;
if ($map !== null) {
    $converted = km_app_map_to_web($map);
    $diff = km_app_map_diff($converted, $existing);
    /*
     * 変わるところを 1 件ずつ(2026-12-04、段 29-3。lib/app-map-convert.php の km_app_map_diff_details)。
     * 今の経路・区画と扉・階段の向き・企画の番号を**読むだけ**。読めなければ空として比べる(表がまだ無い環境)
     */
    $detailsBefore = ['edges' => [], 'area' => ['overrides' => [], 'markers' => []], 'stairs' => [], 'projects' => []];
    if ($dbError === null && isset($pdo)) {
        try {
            $detailsBefore['edges'] = array_map(
                static fn (array $r): array => [(string) $r['from_node_id'], (string) $r['to_node_id']],
                $pdo->query('SELECT from_node_id, to_node_id FROM km_map_edges')->fetchAll(PDO::FETCH_ASSOC)
            );
            $detailsBefore['area'] = km_map_node_area_all($pdo);
            $detailsBefore['stairs'] = km_map_node_stairs_all($pdo);
            $detailsBefore['projects'] = km_map_node_projects_all($pdo);
        } catch (Throwable $exception) {
            error_log('map-sync.php details failed: ' . $exception->getMessage());
        }
    }
    $details = km_app_map_diff_details($converted, $existing, $detailsBefore);
}

/** DB にある氏名の件数。取り込みで消える恐れがあるので出す。 */
$occupantsInDb = count(array_filter($existing, static fn ($r) => $r['occupant_name'] !== null));
$occupantsInApp = $diff['occupantKept'] ?? 0;

if (isset($_GET['uploaded'])) {
    $notice = 'ファイルを受け取りました。下の差分を確かめてから取り込んでください。';
} elseif (isset($_GET['discarded'])) {
    $notice = '取り込み待ちのファイルを捨てました。';
} elseif (isset($_GET['synced'])) {
    $notice = 'アプリの地図を取り込みました。'
        . ((int) ($_GET['photos'] ?? 0) > 0 ? '消した地点のうち ' . (int) $_GET['photos'] . ' か所の 360° 写真は、同じ位置の「ストリートビューの点」へ移しました。' : '');
}

// 管理アプリのイベントの取り込み(2026-11-02 にイベントモードの画面から移した)。POST は CSRF を通ったときだけ受ける
$kmEventImportVerified ??= false;
require __DIR__ . '/_inc/event-import.php';

$KM_PAGE = [
    'nav' => 'mapSync',
    'titleKey' => 'page.mapSync.title',
    'title' => 'アプリの地図を取り込む | KosenMap 管理',
    'h1Key' => 'page.mapSync.h1',
    'h1' => 'アプリの地図を取り込む',
    'crumbs' => [
        ['key' => 'side.groupApp', 'text' => 'アプリ'],
        ['key' => 'page.mapSync.h1', 'text' => 'アプリの地図を取り込む'],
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
            <?php if ($notice !== null): ?>
              <div class="alert alert-success" role="alert"><?= km_e($notice) ?></div>
            <?php endif; ?>
            <?php foreach ($errors as $error): ?>
              <div class="alert alert-danger" role="alert"><?= km_e($error) ?></div>
            <?php endforeach; ?>
            <?php if ($dbError !== null): ?>
              <div class="alert alert-warning" role="alert" data-i18n="page.mapSync.dbError">
                データベースに接続できません。
              </div>
            <?php endif; ?>

            <div class="card mb-4">
              <div class="card-body">
                <p class="mb-0" data-i18n-html="page.mapSync.lead">
                  管理アプリで書き出した地図を読み込み、この Website の地点と経路へ反映します。
                  <strong>上げた地図に無いものは、既定では消しません。</strong>
                  Website 側で足した地点が、取り込みのたびに消えないようにするためです。
                </p>
              </div>
            </div>

            <?php // Website の地図を書き出す(2026-11-23、段 7-7。パスワードは JS がブラウザの中で付ける・欄に name を付けない) ?>
            <div class="card mb-4" id="km-map-export">
              <div class="card-header">
                <h3 class="card-title" data-i18n="page.mapSync.exportTitle">Website の地図を書き出す</h3>
              </div>
              <div class="card-body">
                <p class="text-body-secondary fs-7" data-i18n="page.mapSync.exportLead">
                  配信と同じ中身を、管理アプリの書き出しと同じ形(kosenmap-map)の JSON で落とします。管理アプリの取り込みと、この画面の「書き出したファイルを上げる」の両方で読めます。教職員の氏名は入りません。
                </p>
                <form method="get" action="./map-sync.php" data-km-map-export class="row g-2 align-items-end">
                  <input type="hidden" name="export" value="1">
                  <div class="col-12">
                    <div class="form-check form-check-inline">
                      <input class="form-check-input" type="checkbox" name="learning" value="1" id="km-export-learning" checked>
                      <label class="form-check-label" for="km-export-learning" data-i18n="page.mapSync.exportLearning">Wi-Fi 学習を含める</label>
                    </div>
                    <div class="form-check form-check-inline">
                      <input class="form-check-input" type="checkbox" name="events" value="1" id="km-export-events" checked>
                      <label class="form-check-label" for="km-export-events" data-i18n="page.mapSync.exportEvents">イベントを含める(次に効く会期)</label>
                    </div>
                  </div>
                  <div class="col-12 col-md-4">
                    <label class="form-label" for="km-export-password" data-i18n="page.mapSync.exportPassword">パスワード(付けないなら空)</label>
                    <input class="form-control" type="password" id="km-export-password" autocomplete="new-password" data-km-export-password>
                  </div>
                  <div class="col-12 col-md-4">
                    <label class="form-label" for="km-export-password2" data-i18n="page.mapSync.exportPasswordConfirm">パスワードの確認</label>
                    <input class="form-control" type="password" id="km-export-password2" autocomplete="new-password" data-km-export-confirm>
                  </div>
                  <div class="col-12 col-md-4">
                    <button type="submit" class="btn btn-outline-primary w-100">
                      <i class="bi bi-download me-1" aria-hidden="true"></i><span data-i18n="page.mapSync.exportButton">書き出す</span>
                    </button>
                  </div>
                  <div class="col-12">
                    <div class="form-text" data-i18n="page.mapSync.exportPasswordHint">
                      パスワードは 6 文字以上。付けるとアプリと同じ形で包みます(包むのはこのブラウザの中で、パスワードはサーバーへ送りません)。忘れると開けません。
                    </div>
                    <div class="small mt-1" role="status" data-km-export-status></div>
                  </div>
                </form>
              </div>
            </div>

            <div class="card mb-4">
              <div class="card-header">
                <h3 class="card-title" data-i18n="page.mapSync.uploadTitle">書き出したファイルを上げる</h3>
              </div>
              <div class="card-body">
                <form method="post" enctype="multipart/form-data" class="row g-2 align-items-end">
                  <?= km_csrf_field() ?>
                  <input type="hidden" name="do_sync" value="upload">
                  <div class="col-12 col-md-8">
                    <label class="form-label" for="map_json" data-i18n="page.mapSync.uploadLabel">
                      管理アプリの「エクスポート」で作った JSON
                    </label>
                    <input class="form-control" type="file" id="map_json" name="map_json"
                           accept="application/json,.json" required data-km-unlock>
                  </div>
                  <div class="col-12 col-md-4">
                    <button type="submit" class="btn btn-primary w-100">
                      <i class="bi bi-upload me-1" aria-hidden="true"></i>
                      <span data-i18n="page.mapSync.uploadButton">読み込む</span>
                    </button>
                  </div>
                </form>
                <p class="form-text mb-0 mt-2" data-i18n="page.mapSync.uploadHint">
                  読み込んだだけでは何も変わりません。差分を見てから取り込みます。
                </p>
              </div>
            </div>

            <?php if ($converted === null): ?>
              <div class="alert alert-secondary" role="alert" data-i18n="page.mapSync.noStaged">
                取り込み待ちのファイルはありません。
              </div>
            <?php else: ?>
              <!--begin::Row-->
              <div class="row">
                <div class="col-12 col-xl-6">
                  <div class="card mb-4">
                    <div class="card-header">
                      <h3 class="card-title" data-i18n="page.mapSync.previewTitle">取り込むと何が起きるか</h3>
                    </div>
                    <div class="card-body">
                      <dl class="row mb-0">
                        <dt class="col-7" data-i18n="page.mapSync.added">増える地点</dt>
                        <dd class="col-5 text-end"><?= (int) $diff['added'] ?></dd>
                        <dt class="col-7" data-i18n="page.mapSync.updated">中身が変わる地点</dt>
                        <dd class="col-5 text-end"><?= (int) $diff['updated'] ?></dd>
                        <?php
                        /*
                         * **「変わらない」を出す。**
                         * これが無いと、何も直していない書き出しでも
                         * 「置き換わる地点 685」と出て、数字が意味を失う。
                         */
                        ?>
                        <dt class="col-7" data-i18n="page.mapSync.unchanged">変わらない地点</dt>
                        <dd class="col-5 text-end text-body-secondary"><?= (int) $diff['unchanged'] ?></dd>
                        <?php // 地点の列は変わらないが、区画・扉・階段の向き・企画の番号が変わる地点(段 29-3。上の「変わらない」に含まれる) ?>
                        <dt class="col-7 fw-normal ps-4 fs-7">うち区画・扉・階段・企画だけが変わる</dt>
                        <dd class="col-5 text-end fs-7"><?= (int) ($details['extraOnly'] ?? 0) ?></dd>
                        <dt class="col-7" data-i18n="page.mapSync.removed">上げた地図に無い地点</dt>
                        <dd class="col-5 text-end"><?= (int) $diff['removed'] ?></dd>
                        <dt class="col-7" data-i18n="page.mapSync.edges">経路</dt>
                        <dd class="col-5 text-end"><?= count($converted['edges']) ?></dd>
                      </dl>
                      <?php
                      /*
                       * 内訳(2026-11-28、段 28-3。km_app_map_diff の breakdown)。足す・変わる・消える地点を階と種類ごとに。
                       * 道ノードを消す取り込みでは「消える」が 1〜5F の road だけになっているかを、ここで確かめる
                       */
                      $kindLabels = ['added' => '増える', 'updated' => '変わる', 'removed' => '上げた地図に無い'];
                      $floorLabel = static fn (string $f): string => $f === 'outside' ? '外' : (preg_match('/\A\d+\z/', $f) === 1 ? $f . 'F' : $f);
                      ?>
                      <?php if (($diff['breakdown'] ?? []) !== []): ?>
                        <details class="mt-3" <?= (int) $diff['removed'] > 0 ? 'open' : '' ?>>
                          <summary class="fs-7">階と種類ごとの内訳</summary>
                          <div class="table-responsive mt-2">
                            <table class="table table-sm fs-7 mb-0">
                              <thead><tr><th>どうなる</th><th>階</th><th>種類</th><th class="text-end">数</th></tr></thead>
                              <tbody>
                                <?php foreach ($diff['breakdown'] as $row): ?>
                                  <tr class="<?= $row['kind'] === 'removed' && $row['type'] !== 'road' ? 'table-danger' : '' ?>">
                                    <td><?= km_e($kindLabels[$row['kind']] ?? $row['kind']) ?></td>
                                    <td><?= km_e($floorLabel((string) $row['floor'])) ?></td>
                                    <td><code><?= km_e((string) $row['type']) ?></code></td>
                                    <td class="text-end"><?= (int) $row['count'] ?></td>
                                  </tr>
                                <?php endforeach; ?>
                              </tbody>
                            </table>
                          </div>
                        </details>
                      <?php endif; ?>
                    </div>
                  </div>
                </div>

                <div class="col-12 col-xl-6">
                  <div class="card mb-4">
                    <div class="card-header">
                      <h3 class="card-title" data-i18n="page.mapSync.skippedTitle">取り込めないもの</h3>
                    </div>
                    <div class="card-body">
                      <?php
                      /*
                       * **黙って落とさない。**
                       * 種類で落とすことはもう無い(壁も Wi-Fi ルーターも持つ)ので、
                       * ここに出るのは**知らない種類**と**知らない階**だけ。
                       * 出たら、それはアプリ側に新しい概念が増えたということ。
                       */
                      ?>
                      <dl class="row mb-0">
                        <?php foreach (($converted['skipped']['unknownType'] ?? []) as $type => $count): ?>
                          <dt class="col-7 text-danger">
                            <code><?= km_e((string) $type) ?></code>
                            <span data-i18n="page.mapSync.unknownType">(知らない種類)</span>
                          </dt>
                          <dd class="col-5 text-end text-danger"><?= (int) $count ?> 件</dd>
                        <?php endforeach; ?>
                        <?php if (($converted['skipped']['unknownFloor'] ?? []) !== []): ?>
                          <dt class="col-7 text-danger" data-i18n="page.mapSync.unknownFloor">知らない階</dt>
                          <dd class="col-5 text-end text-danger">
                            <?= km_e(implode(' / ', $converted['skipped']['unknownFloor'])) ?>
                          </dd>
                        <?php endif; ?>
                        <dt class="col-7" data-i18n="page.mapSync.dangling">端点を失った経路</dt>
                        <dd class="col-5 text-end"><?= (int) ($converted['skipped']['danglingEdge'] ?? 0) ?></dd>
                      </dl>
                    </div>
                  </div>
                </div>
              </div>
              <!--end::Row-->

              <?php
              /*
               * 変わるところ(1 件ずつ)(2026-12-04、段 29-3。利用者「何が変わるのか具体的に表示されるように」)。
               * 節ごとの表。階と文字で絞るのは assets/js/map-sync-details.js(CSP のため inline にしない)。氏名は値を出さない
               */
              $detailSections = ['node' => '地点', 'edge' => '経路', 'area' => '区画・扉', 'stairs' => '階段の向き', 'project' => '企画の番号'];
              $detailKinds = ['added' => '増える', 'updated' => '変わる', 'removed' => '消える'];
              $detailRowsBySection = [];
              $detailFloors = [];
              foreach ($details['rows'] as $row) {
                  $detailRowsBySection[$row['section']][] = $row;
                  if ($row['floor'] !== '') {
                      $detailFloors[$row['floor']] = true;
                  }
              }
              $detailFloors = array_keys($detailFloors);
              sort($detailFloors, SORT_NATURAL);
              $detailCounts = [];
              foreach ($details['counts'] as $c) {
                  $detailCounts[$c['section']][] = $c['what'] . ' ' . $c['count'];
              }
              $editorLink = static fn (string $id): string => './map-editor.php?' . http_build_query(['node' => $id]);
              ?>
              <div class="card mb-4" id="km-map-sync-details" data-km-sync-details>
                <div class="card-header">
                  <h3 class="card-title">変わるところ(1 件ずつ)</h3>
                </div>
                <div class="card-body">
                  <?php if ($details['rows'] === []): ?>
                    <p class="mb-0 text-body-secondary">取り込んでも変わるところはありません(地点・経路・区画と扉・階段の向き・企画の番号)。</p>
                  <?php else: ?>
                    <ul class="fs-7 mb-3">
                      <?php foreach ($detailSections as $section => $label): ?>
                        <?php if (isset($detailCounts[$section])): ?>
                          <li><strong><?= km_e($label) ?></strong>: <?= km_e(implode('・', $detailCounts[$section])) ?></li>
                        <?php endif; ?>
                      <?php endforeach; ?>
                    </ul>
                    <p class="fs-7 text-body-secondary">
                      位置は Website の地図の座標(画素)、区画・扉・区画の印はアプリの見取り図の画素です。経路と地点の「上げた地図に無い」は、下の「上げた地図に無い地点と経路を消す」を選んだときだけ消えます。
                      区画・扉と企画の番号は取り込みで表ごと入れ替わるので、上げた地図に無い地点の指定も消えます。教職員の氏名は値を出しません。
                    </p>
                    <?php if ((int) $details['truncated'] > 0): ?>
                      <div class="alert alert-warning fs-7" role="alert">多いので最初の <?= count($details['rows']) ?> 件だけ出しています(ほか <?= (int) $details['truncated'] ?> 件。上の数はすべてを数えています)。</div>
                    <?php endif; ?>
                    <div class="row g-2 align-items-end mb-2">
                      <div class="col-6 col-md-3">
                        <label class="form-label fs-7" for="km-details-floor">階</label>
                        <select class="form-select form-select-sm" id="km-details-floor" data-km-details-floor>
                          <option value="">すべての階</option>
                          <?php foreach ($detailFloors as $floor): ?>
                            <option value="<?= km_e((string) $floor) ?>"><?= km_e((string) $floor) ?></option>
                          <?php endforeach; ?>
                        </select>
                      </div>
                      <div class="col-6 col-md-5">
                        <label class="form-label fs-7" for="km-details-text">文字で絞る(名前・項目・値)</label>
                        <input class="form-control form-control-sm" type="search" id="km-details-text" data-km-details-text autocomplete="off">
                      </div>
                      <div class="col-12 col-md-4 fs-7 text-body-secondary" role="status" data-km-details-status></div>
                    </div>
                    <?php foreach ($detailSections as $section => $label): ?>
                      <?php if (!isset($detailRowsBySection[$section])) { continue; } ?>
                      <h4 class="fs-6 mt-3" data-km-details-heading="<?= km_e($section) ?>"><?= km_e($label) ?>(<?= count($detailRowsBySection[$section]) ?>)</h4>
                      <div class="table-responsive km-sync-details-scroll border rounded" data-km-details-section="<?= km_e($section) ?>">
                        <table class="table table-sm fs-7 mb-0">
                          <thead><tr><th>どうなる</th><th>階</th><th>名前</th><th>種類</th><th>何が</th><th>前</th><th>後</th></tr></thead>
                          <tbody>
                            <?php foreach ($detailRowsBySection[$section] as $row): ?>
                              <tr data-km-details-row data-floor="<?= km_e($row['floor']) ?>" class="<?= $row['kind'] === 'removed' ? 'table-danger' : ($row['kind'] === 'added' ? 'table-success' : '') ?>">
                                <td class="text-nowrap"><?= km_e($row['kind'] === 'removed' && in_array($section, ['node', 'edge'], true) ? '上げた地図に無い' : ($detailKinds[$row['kind']] ?? $row['kind'])) ?></td>
                                <td class="text-nowrap"><?= km_e($row['floor']) ?></td>
                                <td>
                                  <?php if ($row['id'] !== '' && $section !== 'edge' && isset($existing[$row['id']])): ?>
                                    <a href="<?= km_e($editorLink($row['id'])) ?>"><?= km_e($row['name']) ?></a>
                                  <?php else: ?>
                                    <?= km_e($row['name']) ?>
                                  <?php endif; ?>
                                </td>
                                <td><code><?= km_e($row['type']) ?></code></td>
                                <td class="text-nowrap"><?= km_e($row['what']) ?></td>
                                <td><?= km_e($row['before']) ?></td>
                                <td><?= km_e($row['after']) ?></td>
                              </tr>
                            <?php endforeach; ?>
                          </tbody>
                        </table>
                      </div>
                    <?php endforeach; ?>
                  <?php endif; ?>
                </div>
              </div>

              <?php // 氏名はサーバーに置かない(上げた地図の氏名は置く前に抜く)。この Website に 1 件も無い間は、氏名のカードと「上書きする」を出さない(段 77-3) ?>
              <?php if ($occupantsInDb > 0): ?>
              <div class="card mb-4">
                <div class="card-header">
                  <h3 class="card-title" data-i18n="page.mapSync.occupantTitle">教職員氏名</h3>
                </div>
                <div class="card-body">
                  <dl class="row mb-0">
                    <dt class="col-8" data-i18n="page.mapSync.occupantDb">この Website が持っている件数</dt>
                    <dd class="col-4 text-end"><?= (int) $occupantsInDb ?></dd>
                    <dt class="col-8" data-i18n="page.mapSync.occupantApp">上げた地図が持っている件数</dt>
                    <dd class="col-4 text-end"><?= (int) $occupantsInApp ?></dd>
                  </dl>

                  <?php if (($diff['occupantCleared'] ?? []) !== []): ?>
                    <?php
                    /*
                     * **これが一番危ない。** 上げた地図にその地点は在るのに
                     * 氏名だけ入っていない —— 来場者向けに氏名を抜いた書き出しや、
                     * 氏名を移す前の古い書き出しを取り込むとこうなる。
                     * 既定では守るので、ここは「守った件数」として出る。
                     */
                    ?>
                    <div class="alert alert-warning mt-3 mb-0" role="alert">
                      <strong data-i18n="page.mapSync.clearedTitle">
                        上げた地図に氏名が入っていない地点があります。
                      </strong>
                      <span><?= count($diff['occupantCleared']) ?> 件</span>
                      <div class="fs-7 mt-1" data-i18n="page.mapSync.clearedHint">
                        既定ではいまの氏名を残します。下で「氏名も上書きする」を選ぶと消えます。
                      </div>
                      <details class="mt-2">
                        <summary class="fs-7" data-i18n="page.mapSync.clearedList">対象の地点</summary>
                        <ul class="mt-2 fs-7">
                          <?php foreach ($diff['occupantCleared'] as $name): ?>
                            <li><?= km_e((string) $name) ?></li>
                          <?php endforeach; ?>
                        </ul>
                      </details>
                    </div>
                  <?php endif; ?>

                  <?php if (($diff['occupantLost'] ?? []) !== []): ?>
                    <?php
                    /*
                     * **消すときだけ失われる。** 残す設定(既定)なら、
                     * 上げた地図に無い地点はそのまま残るので氏名も消えない。
                     */
                    ?>
                    <details class="mt-3">
                      <summary class="text-danger" data-i18n="page.mapSync.lostList">
                        「無いものを消す」を選ぶと失われる氏名の地点
                      </summary>
                      <ul class="mt-2 fs-7">
                        <?php foreach ($diff['occupantLost'] as $name): ?>
                          <li><?= km_e((string) $name) ?></li>
                        <?php endforeach; ?>
                      </ul>
                    </details>
                  <?php endif; ?>
                </div>
              </div>
              <?php endif; ?>

              <div class="card mb-4">
                <div class="card-body">
                  <?php // 確認は partials/scripts.php が data-km-confirm を見て出す(onsubmit= は CSP で動かない) ?>
                  <form method="post"
                        data-km-confirm="上げた地図をこの Website へ取り込みます。よろしいですか?">
                    <?= km_csrf_field() ?>
                    <input type="hidden" name="do_sync" value="apply">

                    <div class="form-check mb-3">
                      <input class="form-check-input" type="checkbox" value="1"
                             id="remove_missing" name="remove_missing">
                      <label class="form-check-label" for="remove_missing"
                             data-i18n="page.mapSync.removeMissing">
                        上げた地図に無い地点と経路を消す
                      </label>
                      <div class="form-text" data-i18n="page.mapSync.removeMissingHint">
                        既定では消しません。Website 側だけで作った地点があると、
                        これを選んだ時点で一緒に消えます。
                      </div>
                      <?php
                      /*
                       * 消えるものの注意(2026-11-28、段 28-3)。道(road)でない地点が消える・数が多いときは、選ぶ前に赤で知らせる。
                       * 消える地点の 360° 写真は、同じ位置の「ストリートビューの点」へ移す(lib/app-map-sync.php)
                       */
                      ?>
                      <?php if ((int) ($diff['removedNonRoad'] ?? 0) > 0 || (int) $diff['removed'] > 30): ?>
                        <div class="alert alert-danger fs-7 mt-2 mb-0" role="alert">
                          これを選ぶと <strong><?= (int) $diff['removed'] ?></strong> 個の地点が消えます
                          <?php if ((int) ($diff['removedNonRoad'] ?? 0) > 0): ?>(そのうち道でない地点 <strong><?= (int) $diff['removedNonRoad'] ?></strong> 個)<?php endif; ?>。
                          上の「階と種類ごとの内訳」で、消えてよいものだけかを確かめてください。消える地点の 360° 写真は、同じ位置の「ストリートビューの点」へ移します。
                        </div>
                      <?php endif; ?>
                    </div>

                    <?php if ($occupantsInDb > 0): ?>
                    <div class="form-check mb-3">
                      <input class="form-check-input" type="checkbox" value="1"
                             id="overwrite_occupant" name="overwrite_occupant">
                      <label class="form-check-label" for="overwrite_occupant"
                             data-i18n="page.mapSync.overwriteOccupant">
                        教職員氏名も上書きする
                      </label>
                      <div class="form-text" data-i18n="page.mapSync.overwriteOccupantHint">
                        既定では、上げた地図に氏名が無い地点はいまの氏名を残します。
                        アプリ側で氏名を消したことを反映したいときだけ選んでください。
                      </div>
                    </div>
                    <?php endif; ?>

                    <button type="submit" class="btn btn-danger">
                      <span data-i18n="page.mapSync.applyButton">取り込む</span>
                    </button>
                    <span class="form-text ms-2" data-i18n="page.mapSync.applyHint">
                      元には戻せません。先に差分の数を確かめてください。
                    </span>
                  </form>
                </div>
              </div>

              <form method="post" class="mb-4">
                <?= km_csrf_field() ?>
                <input type="hidden" name="do_sync" value="discard">
                <button type="submit" class="btn btn-outline-secondary btn-sm">
                  <span data-i18n="page.mapSync.discardButton">取り込まずに捨てる</span>
                </button>
              </form>
            <?php endif; ?>

            <?php // 管理アプリのイベント(2026-11-02 にイベントモードの画面から移した) ?>
            <?php require __DIR__ . '/_inc/partials/event-import.php'; ?>
          </div>
          <!--end::Container-->
        </div>
        <!--end::App Content-->
<?php // パスワード付きのファイルをブラウザの中で開いてから上げる(2026-11-23、段 7-4。data-km-unlock の欄。パスワードはサーバーへ送らない) ?>
<script src="<?= km_e(km_asset('./assets/js/map-file-unlock.js')) ?>"></script>
<?php // 変わるところ(1 件ずつ)を階と文字で絞る(2026-12-04、段 29-3) ?>
<script src="<?= km_e(km_asset('./assets/js/map-sync-details.js')) ?>"></script>
<?php require __DIR__ . '/_inc/partials/footer.php'; ?>
