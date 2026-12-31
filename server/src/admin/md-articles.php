<?php

declare(strict_types=1);

/**
 * Markdown の記事(段 22。2026-11-25)。上げる・差し替える・画像・公開範囲・消す。
 * 見せるのは html.<本体>/md/<slug>/(lib/md-view.php)。仕組みは lib/md-articles.php。
 *
 * 段 22-3(2026-11-25)から、記事は**ワークスペース**(複数の md と画像)。利用者の決め:
 *   - ZIP かフォルダで丸ごと上げる(上げ直すと丸ごと差し替え)。フォルダはブラウザで ZIP(格納だけ)にして 1 つで送る
 *     (PHP の max_file_uploads 20 と memory_limit 128M のため)。nginx はこのページだけ 45m
 *   - 入口(最初に出すページ)は自動(README.md → index.md → 1 つだけ)。選び直せる・自動に戻せる
 *   - 英語版は en/ に同じ形。1 つずつ足す・消すのはファイルの一覧から
 */

define('KM_ADMIN', true);
require __DIR__ . '/_inc/guard.php';
require_once dirname(__DIR__) . '/lib/db.php';
require_once dirname(__DIR__) . '/lib/md-articles.php';
require_once dirname(__DIR__) . '/lib/zip-read.php';
require_once dirname(__DIR__) . '/lib/uploads.php'; // km_upload_format_size
require_once dirname(__DIR__) . '/lib/admin-log.php';

$KM_PAGE = [
    'nav' => 'mdArticles',
    'titleKey' => 'page.mdArticles.title',
    'title' => 'Markdown の記事 | KosenMap 管理',
    'h1Key' => 'page.mdArticles.h1',
    'h1' => 'Markdown の記事',
    'crumbs' => [
        ['key' => 'side.groupPublic', 'text' => '公開ページ'],
        ['key' => 'page.mdArticles.h1', 'text' => 'Markdown の記事'],
    ],
];

$errors = [];
$notices = [];
$by = (string) ($KM_USER['name'] ?? '');

/** 上げたファイル 1 つを読む(大きさを見てから) */
function km_md_admin_read_upload(array $file, int $max, string $what): string
{
    $error = (int) ($file['error'] ?? UPLOAD_ERR_NO_FILE);
    if ($error === UPLOAD_ERR_INI_SIZE || $error === UPLOAD_ERR_FORM_SIZE) {
        throw new InvalidArgumentException($what . 'が大きすぎます。');
    }
    $tmp = (string) ($file['tmp_name'] ?? '');
    if ($error !== UPLOAD_ERR_OK || $tmp === '' || !is_uploaded_file($tmp)) {
        throw new InvalidArgumentException($what . 'を受け取れませんでした。');
    }
    if ((int) filesize($tmp) > $max) {
        throw new InvalidArgumentException($what . 'は ' . intdiv($max, 1024 * 1024) . 'MB までです。');
    }

    return (string) file_get_contents($tmp);
}

/**
 * 上げたワークスペースの中身(ZIP 1 つ = フォルダもブラウザで ZIP にしたもの、か、md と画像をいくつか)。何も無ければ null
 *
 * @return array{files:array<string, string>, skipped:int}|null
 */
function km_md_admin_bundle(): ?array
{
    $zip = $_FILES['bundle'] ?? null;
    if (is_array($zip) && !is_array($zip['name'] ?? null) && (int) ($zip['error'] ?? UPLOAD_ERR_NO_FILE) !== UPLOAD_ERR_NO_FILE) {
        km_md_admin_read_upload($zip, KM_MD_ZIP_MAX_BYTES, 'ZIP ');
        $entries = km_zip_read_all((string) $zip['tmp_name'], 1500, KM_MD_IMAGE_MAX_BYTES, KM_MD_UPLOAD_TOTAL_BYTES, true);
        $bundle = km_md_ws_normalize($entries);
        // フォルダはブラウザで md と画像だけにしてから ZIP にする。そこで除いた数を足して知らせる
        $bundle['skipped'] += max(0, min(100000, (int) ($_POST['client_skipped'] ?? 0)));

        return $bundle;
    }
    $entries = [];
    foreach (km_md_files_list($_FILES['files'] ?? null) as $file) {
        $name = km_md_upload_basename($file['name']);
        $entries[] = ['name' => $name, 'bytes' => km_md_admin_read_upload($file, km_md_is_md_path($name) ? KM_MD_SOURCE_MAX_BYTES : KM_MD_IMAGE_MAX_BYTES, $name . ' ')];
    }

    return $entries === [] ? null : km_md_ws_normalize($entries);
}

$editId = (int) ($_GET['edit'] ?? 0);
$zipLimitMb = intdiv(KM_MD_ZIP_MAX_BYTES, 1024 * 1024);

if (($_SERVER['REQUEST_METHOD'] ?? '') === 'POST' && !km_csrf_verify()) {
    // 副作用を起こす前に弾く(大きすぎて本文ごと落ちたときもここに来る)
    $errors[] = 'セッションの有効期限が切れたか、送ったものが大きすぎます(1 回に ' . $zipLimitMb . 'MB まで)。ページを読み直してからやり直してください。';
} elseif (($_SERVER['REQUEST_METHOD'] ?? '') === 'POST') {
    $action = (string) ($_POST['action'] ?? '');
    try {
        $pdo = km_db();
        if ($action === 'create') {
            $bundle = km_md_admin_bundle();
            if ($bundle === null) {
                throw new InvalidArgumentException('ZIP・フォルダ・Markdown のファイルのどれかを選んでください。');
            }
            $article = km_md_ws_create($pdo, (string) ($_POST['slug'] ?? ''), (string) ($_POST['title'] ?? ''), (string) ($_POST['title_en'] ?? ''),
                (string) ($_POST['visibility'] ?? ''), ($_POST['soft_breaks'] ?? '') === '1', $bundle['files'], $by);
            km_admin_log_record('content', 'md.create', $article['slug'] . '(' . count($bundle['files']) . ' ファイル)');
            $_SESSION['km_md_admin_notes'] = [count($bundle['files']) . ' 個のファイルを置きました' . ($bundle['skipped'] > 0 ? '(Markdown と画像でない ' . $bundle['skipped'] . ' 個は除きました)' : '') . '。'];
            header('Location: ./md-articles.php?edit=' . $article['id'] . '&done=created', true, 302);
            exit;
        }

        $article = km_md_find($pdo, (int) ($_POST['id'] ?? 0));
        if ($article === null) {
            throw new InvalidArgumentException('そのワークスペースは見つかりません(消されたかもしれません)。');
        }
        $article = km_md_ws_ready($pdo, $article);
        $back = './md-articles.php?edit=' . $article['id'];
        if ($action === 'settings') {
            km_md_save_settings($pdo, $article, (string) ($_POST['title'] ?? ''), (string) ($_POST['title_en'] ?? ''),
                (string) ($_POST['visibility'] ?? ''), ($_POST['soft_breaks'] ?? '') === '1', $by);
            km_admin_log_record('content', 'md.settings', $article['slug'] . ' / ' . (string) ($_POST['visibility'] ?? ''));
            header('Location: ' . $back . '&done=settings', true, 302);
            exit;
        }
        if ($action === 'replace') {
            $bundle = km_md_admin_bundle();
            if ($bundle === null) {
                throw new InvalidArgumentException('ZIP かフォルダを選んでください。');
            }
            $counts = km_md_ws_replace($pdo, $article, $bundle['files'], $by);
            km_admin_log_record('content', 'md.upload', $article['slug'] . ': 足した ' . $counts['added'] . '・変えた ' . $counts['updated'] . '・消した ' . $counts['removed']);
            $_SESSION['km_md_admin_notes'] = ['足した ' . $counts['added'] . '・変えた ' . $counts['updated'] . '・消した ' . $counts['removed'] . '・同じ ' . $counts['unchanged']
                . ($bundle['skipped'] > 0 ? '(Markdown と画像でない ' . $bundle['skipped'] . ' 個は除きました)' : '') . '。'];
            header('Location: ' . $back . '&done=replaced', true, 302);
            exit;
        }
        if ($action === 'file_add') {
            // 1 つずつ足す・差し替える(同じパスは差し替え)。dir はフォルダ(空なら根)
            $dir = trim(str_replace('\\', '/', (string) ($_POST['dir'] ?? '')), '/');
            $problems = [];
            $placed = [];
            foreach (km_md_files_list($_FILES['files'] ?? null) as $file) {
                $name = km_md_upload_basename($file['name']);
                $path = ($dir !== '' ? $dir . '/' : '') . $name;
                try {
                    if (km_md_is_md_path($name)) {
                        $isNew = !isset(km_md_ws_rows($pdo, (int) $article['id'])[$path]);
                        km_md_ws_put_md($pdo, $article, $path, km_md_admin_read_upload($file, KM_MD_SOURCE_MAX_BYTES, $name . ' '), $by);
                        km_admin_log_record('content', $isNew ? 'md.file_add' : 'md.replace', $article['slug'] . ': ' . mb_substr($path, 0, 120));
                    } else {
                        km_md_ws_put_image($pdo, $article, $path, km_md_admin_read_upload($file, KM_MD_IMAGE_MAX_BYTES, $name . ' '), $by);
                        km_admin_log_record('content', 'md.image_add', $article['slug'] . ': ' . mb_substr($path, 0, 120));
                    }
                    $placed[] = $path;
                } catch (InvalidArgumentException $exception) {
                    $problems[] = $exception->getMessage();
                }
            }
            $_SESSION['km_md_admin_problems'] = $problems;
            $_SESSION['km_md_admin_notes'] = $placed === [] ? [] : [count($placed) . ' 個のファイルを置きました。'];
            header('Location: ' . $back . '&done=files', true, 302);
            exit;
        }
        if ($action === 'file_delete') {
            $path = (string) ($_POST['path'] ?? '');
            if (km_md_ws_delete($pdo, $article, $path, $by)) {
                $isImage = km_md_is_image_path($path);
                km_admin_log_record('content', $isImage ? 'md.image_delete' : 'md.file_delete', $article['slug'] . ': ' . mb_substr($path, 0, 120));
            }
            header('Location: ' . $back . '&done=fileDeleted', true, 302);
            exit;
        }
        if ($action === 'entry') {
            $entry = (string) ($_POST['entry'] ?? '');
            km_md_ws_set_entry($pdo, $article, $entry, $by);
            km_admin_log_record('content', 'md.entry', $article['slug'] . ': ' . ($entry === '' ? '自動' : mb_substr($entry, 0, 120)));
            header('Location: ' . $back . '&done=entry', true, 302);
            exit;
        }
        if ($action === 'delete') {
            km_md_delete($pdo, $article);
            km_admin_log_record('content', 'md.delete', $article['slug']);
            header('Location: ./md-articles.php?done=deleted', true, 302);
            exit;
        }
        throw new InvalidArgumentException('知らない操作です。');
    } catch (Throwable $exception) {
        error_log('md-articles.php ' . $action . ' failed: ' . $exception->getMessage());
        $errors[] = km_admin_error_message($exception, 'ワークスペースを処理できませんでした。');
    }
}

$doneText = [
    'created' => 'ワークスペースを作りました。',
    'settings' => '設定を保存しました。',
    'replaced' => 'ワークスペースを差し替えました。',
    'files' => 'ファイルを置きました。',
    'fileDeleted' => 'ファイルを消しました。',
    'entry' => '入口を保存しました。',
    'deleted' => 'ワークスペースを消しました。',
];
$done = (string) ($_GET['done'] ?? '');
if (isset($doneText[$done])) {
    $notices[] = $doneText[$done];
}
// 直前の操作の結果(1 回だけ)
foreach ((array) ($_SESSION['km_md_admin_notes'] ?? []) as $note) {
    if (is_string($note)) {
        $notices[] = $note;
    }
}
foreach ((array) ($_SESSION['km_md_admin_problems'] ?? []) as $problem) {
    if (is_string($problem)) {
        $errors[] = $problem;
    }
}
unset($_SESSION['km_md_admin_notes'], $_SESSION['km_md_admin_problems']);

$articles = [];
$editing = null;
$rows = [];
$entry = null;
$dbError = false;
try {
    $pdo = km_db();
    $articles = km_md_list($pdo);
    if ($editId > 0) {
        $editing = km_md_find($pdo, $editId);
        if ($editing !== null) {
            $editing = km_md_ws_ready($pdo, $editing);
            $rows = km_md_ws_rows($pdo, (int) $editing['id']);
            $entry = km_md_ws_entry($editing, $rows);
        }
    }
} catch (Throwable $exception) {
    error_log('md-articles.php list failed: ' . $exception->getMessage());
    $dbError = true;
}
$htmlOrigin = km_site_html_origin();
$visibilityLabel = ['public' => 'URL を知っていれば誰でも', 'signed_in' => 'ログインした人だけ'];
$pageUrl = static fn (string $slug, string $path, ?string $entry): string => rtrim($htmlOrigin, '/') . km_md_ws_url($slug, $path, $entry);
$entryChoices = array_values(array_filter(array_keys($rows), static fn (string $p): bool => km_md_is_md_path($p) && !km_md_is_en_path($p)));
$notesByPage = array_filter(array_map(static fn (array $r): array => $r['kind'] === 'md' ? $r['notes'] : [], $rows));
$totalBytes = (int) array_sum(array_column($rows, 'bytes'));

require __DIR__ . '/_inc/partials/head.php';
require __DIR__ . '/_inc/partials/header.php';
require __DIR__ . '/_inc/partials/sidebar.php';
require __DIR__ . '/_inc/partials/page-header.php';
?>
        <!--begin::App Content-->
        <div class="app-content">
          <div class="container-fluid">
            <?php foreach ($notices as $notice): ?>
              <div class="alert alert-success" role="alert"><?= km_e($notice) ?></div>
            <?php endforeach; ?>
            <?php foreach ($errors as $error): ?>
              <div class="alert alert-danger" role="alert"><?= km_e($error) ?></div>
            <?php endforeach; ?>
            <?php if ($dbError): ?>
              <div class="alert alert-warning" role="alert">データベースに接続できないため、一覧を表示できません。</div>
            <?php endif; ?>
            <?php if (!km_md_render_available()): ?>
              <div class="alert alert-warning" role="alert">
                Markdown を描く部品(composer の league/commonmark)がまだ入っていません。配備で <code>composer install</code> を流すまで、記事を作れません。
              </div>
            <?php endif; ?>

            <div class="alert alert-info d-flex align-items-start" role="alert">
              <i class="bi bi-info-circle-fill me-2 mt-1" aria-hidden="true"></i>
              <div>
                Markdown のフォルダ(ワークスペース)を GitHub と同じ見た目で <code><?= km_e($htmlOrigin) ?>/md/&lt;URL の名前&gt;/</code> に出します。
                最初に出すページは <code>README.md</code> → <code>index.md</code> → Markdown が 1 つだけならそれ、の順で自動で決まります(下で選び直せます)。
                ページの間は、本文の相対リンク(<code>[手順](guide/setup.md)</code>)で移れます。英語版は <code>en/</code> に同じ形で置きます(<code>README.md</code> の英語版は <code>en/README.md</code>)。
                画像は相対パスで書くか、ワークスペースに同じ名前が 1 つだけなら名前だけでも出ます。生の HTML は文字として出し、外の画像は出しません。
                <code>.obsidian/</code> などの隠しフォルダと、Markdown・PNG・JPEG・GIF・WebP 以外は除きます。
              </div>
            </div>

            <?php if ($editing !== null): ?>
              <?php $urlJa = km_md_url($htmlOrigin, $editing['slug']); $hasEnEntry = $entry !== null && isset($rows[KM_MD_EN_DIR . $entry]); ?>
              <div class="card mb-3">
                <div class="card-header d-flex flex-wrap align-items-center gap-2">
                  <h3 class="card-title mb-0"><?= km_e($editing['title']) ?> <span class="text-body-secondary fs-6">/<?= km_e($editing['slug']) ?>/</span></h3>
                  <div class="ms-auto d-flex gap-2">
                    <a class="btn btn-sm btn-outline-primary" href="<?= km_e($urlJa) ?>" target="_blank" rel="noopener"><i class="bi bi-box-arrow-up-right me-1" aria-hidden="true"></i>開く</a>
                    <?php if ($hasEnEntry): ?>
                      <a class="btn btn-sm btn-outline-primary" href="<?= km_e(km_md_url($htmlOrigin, $editing['slug'], 'en')) ?>" target="_blank" rel="noopener" lang="en">English</a>
                    <?php endif; ?>
                    <a class="btn btn-sm btn-outline-secondary" href="./md-articles.php">一覧へ</a>
                  </div>
                </div>
                <div class="card-body">
                  <p class="mb-3">URL: <code><?= km_e($urlJa) ?></code><?= $editing['visibility'] === 'signed_in' ? '(ログインした人だけ。奥のページの URL をそのまま共有してもよい)' : '' ?></p>

                  <h4 class="h6">入口(最初に出すページ)</h4>
                  <?php if ($entry === null): ?>
                    <div class="alert alert-warning py-2" role="alert">
                      入口を決められません(<code>README.md</code>・<code>index.md</code> が無く、Markdown が <?= count($entryChoices) ?> つあります)。いまはページの一覧を出しています。下で選んでください。
                    </div>
                  <?php endif; ?>
                  <form method="post" class="d-flex flex-wrap gap-2 align-items-center mb-4">
                    <?= km_csrf_field() ?>
                    <input type="hidden" name="action" value="entry">
                    <input type="hidden" name="id" value="<?= (int) $editing['id'] ?>">
                    <select class="form-select form-select-sm w-auto" name="entry" aria-label="入口">
                      <?php $auto = km_md_pick_entry(array_keys($rows)); ?>
                      <option value=""<?= $editing['entry'] === '' ? ' selected' : '' ?>>自動で決める<?= $auto !== null ? '(いまは ' . km_e($auto) . ')' : '(決められない)' ?></option>
                      <?php foreach ($entryChoices as $choice): ?>
                        <option value="<?= km_e($choice) ?>"<?= $editing['entry'] === $choice ? ' selected' : '' ?>><?= km_e($choice) ?></option>
                      <?php endforeach; ?>
                    </select>
                    <button type="submit" class="btn btn-sm btn-outline-primary">保存</button>
                    <span class="text-body-secondary fs-7">いまの入口: <?= $entry !== null ? '<code>' . km_e($entry) . '</code>' . ($editing['entry'] === '' ? '(自動)' : '(選んだもの)') : '—' ?></span>
                  </form>

                  <?php if ($notesByPage !== []): ?>
                    <div class="alert alert-warning" role="alert">
                      <div class="fw-semibold mb-1">ページの中で出せなかったもの</div>
                      <ul class="mb-0">
                        <?php foreach (array_slice($notesByPage, 0, 30, true) as $path => $notes): ?>
                          <li><code><?= km_e((string) $path) ?></code>: <?= km_e(implode(' / ', array_slice($notes, 0, 8))) ?><?= count($notes) > 8 ? ' ほか ' . (count($notes) - 8) : '' ?></li>
                        <?php endforeach; ?>
                      </ul>
                    </div>
                  <?php endif; ?>

                  <h4 class="h6 mt-2">設定</h4>
                  <form method="post" class="row g-2 align-items-end mb-4">
                    <?= km_csrf_field() ?>
                    <input type="hidden" name="action" value="settings">
                    <input type="hidden" name="id" value="<?= (int) $editing['id'] ?>">
                    <div class="col-md-4">
                      <label class="form-label" for="km-md-title">題</label>
                      <input class="form-control" id="km-md-title" name="title" maxlength="<?= KM_MD_TITLE_MAX ?>" required value="<?= km_e($editing['title']) ?>">
                    </div>
                    <div class="col-md-3">
                      <label class="form-label" for="km-md-title-en">英語の題</label>
                      <input class="form-control" id="km-md-title-en" name="title_en" maxlength="<?= KM_MD_TITLE_MAX ?>" lang="en" value="<?= km_e($editing['titleEn']) ?>">
                    </div>
                    <div class="col-md-3">
                      <label class="form-label" for="km-md-visibility">公開範囲</label>
                      <select class="form-select" id="km-md-visibility" name="visibility">
                        <?php foreach ($visibilityLabel as $value => $label): ?>
                          <option value="<?= km_e($value) ?>"<?= $editing['visibility'] === $value ? ' selected' : '' ?>><?= km_e($label) ?></option>
                        <?php endforeach; ?>
                      </select>
                    </div>
                    <div class="col-md-2">
                      <div class="form-check mb-2">
                        <input class="form-check-input" type="checkbox" id="km-md-soft" name="soft_breaks" value="1"<?= $editing['softBreaks'] ? ' checked' : '' ?>>
                        <label class="form-check-label" for="km-md-soft">改行をそのまま改行にする</label>
                      </div>
                    </div>
                    <div class="col-12">
                      <button type="submit" class="btn btn-primary btn-sm">保存</button>
                    </div>
                  </form>

                  <h4 class="h6">丸ごと上げ直す</h4>
                  <form method="post" enctype="multipart/form-data" class="border rounded p-2 mb-4" data-km-md-bundle data-km-md-replace data-km-md-current="<?= km_e((string) json_encode(array_keys($rows), JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES)) ?>">
                    <?= km_csrf_field() ?>
                    <input type="hidden" name="action" value="replace">
                    <input type="hidden" name="id" value="<?= (int) $editing['id'] ?>">
                    <div class="row g-2 align-items-end">
                      <div class="col-md-5">
                        <label class="form-label fs-7 mb-1" for="km-md-re-zip">ZIP</label>
                        <input class="form-control form-control-sm" id="km-md-re-zip" type="file" name="bundle" accept=".zip,application/zip">
                      </div>
                      <div class="col-md-5">
                        <label class="form-label fs-7 mb-1" for="km-md-re-dir">またはフォルダ</label>
                        <input class="form-control form-control-sm" id="km-md-re-dir" type="file" webkitdirectory multiple data-km-md-folder>
                      </div>
                      <div class="col-md-2">
                        <button type="submit" class="btn btn-sm btn-primary w-100"><i class="bi bi-upload me-1" aria-hidden="true"></i>差し替える</button>
                      </div>
                    </div>
                    <div class="form-text">中に無いファイルは消えます。1 回 <?= $zipLimitMb ?>MB まで・中身の合計 <?= intdiv(KM_MD_UPLOAD_TOTAL_BYTES, 1024 * 1024) ?>MB まで。</div>
                  </form>

                  <h4 class="h6">ファイル(<?= count($rows) ?> / <?= KM_MD_WS_FILES_MAX ?>・合計 <?= km_e(km_upload_format_size($totalBytes)) ?>)</h4>
                  <form method="post" enctype="multipart/form-data" class="d-flex flex-wrap gap-2 align-items-center mb-2" data-km-md-files>
                    <?= km_csrf_field() ?>
                    <input type="hidden" name="action" value="file_add">
                    <input type="hidden" name="id" value="<?= (int) $editing['id'] ?>">
                    <input class="form-control form-control-sm km-w-16" type="file" name="files[]" multiple accept=".md,.markdown,.png,.jpg,.jpeg,.gif,.webp,text/markdown,image/png,image/jpeg,image/gif,image/webp" aria-label="足すファイル">
                    <input class="form-control form-control-sm w-auto" name="dir" maxlength="200" placeholder="フォルダ(空なら根)" aria-label="置くフォルダ">
                    <button type="submit" class="btn btn-sm btn-outline-primary"><i class="bi bi-plus-lg me-1" aria-hidden="true"></i>足す・差し替える</button>
                    <span class="text-body-secondary fs-7">同じパスは差し替え。1 回 20 個まで。</span>
                  </form>
                  <?php if ($rows !== []): ?>
                    <div class="table-responsive mb-4">
                      <table class="table table-sm align-middle mb-0 km-table-cards">
                        <thead><tr><th scope="col">パス</th><th scope="col">種類</th><th scope="col">大きさ</th><th scope="col">出せないもの</th><th scope="col" class="text-end">操作</th></tr></thead>
                        <tbody>
                          <?php foreach ($rows as $path => $row): ?>
                            <tr>
                              <td class="km-card-wide">
                                <a href="<?= km_e($pageUrl($editing['slug'], (string) $path, $entry)) ?>" target="_blank" rel="noopener"><?= km_e((string) $path) ?></a>
                                <?php if ($entry !== null && ($path === $entry || $path === KM_MD_EN_DIR . $entry)): ?><span class="badge text-bg-primary ms-1">入口</span><?php endif; ?>
                              </td>
                              <td class="fs-7"><?= $row['kind'] === 'md' ? (km_md_is_en_path((string) $path) ? 'ページ(英語)' : 'ページ') : '画像' ?></td>
                              <td class="fs-7 text-body-secondary"><?= km_e(km_upload_format_size($row['bytes'])) ?><?= $row['width'] !== null ? ' · ' . (int) $row['width'] . '×' . (int) $row['height'] : '' ?></td>
                              <td class="fs-7<?= $row['notes'] !== [] ? ' text-danger' : ' text-body-secondary' ?>"><?= $row['notes'] !== [] ? count($row['notes']) . ' 件' : '—' ?></td>
                              <td class="text-end km-card-wide">
                                <form method="post" class="d-inline" data-km-confirm="「<?= km_e((string) $path) ?>」を消します。よろしいですか?">
                                  <?= km_csrf_field() ?>
                                  <input type="hidden" name="action" value="file_delete">
                                  <input type="hidden" name="id" value="<?= (int) $editing['id'] ?>">
                                  <input type="hidden" name="path" value="<?= km_e((string) $path) ?>">
                                  <button type="submit" class="btn btn-sm btn-outline-danger" aria-label="消す"><i class="bi bi-trash" aria-hidden="true"></i></button>
                                </form>
                              </td>
                            </tr>
                          <?php endforeach; ?>
                        </tbody>
                      </table>
                    </div>
                  <?php endif; ?>

                  <form method="post" data-km-confirm="ワークスペース「<?= km_e($editing['title']) ?>」のページと画像をすべて消します。元に戻せません。よろしいですか?">
                    <?= km_csrf_field() ?>
                    <input type="hidden" name="action" value="delete">
                    <input type="hidden" name="id" value="<?= (int) $editing['id'] ?>">
                    <button type="submit" class="btn btn-sm btn-outline-danger"><i class="bi bi-trash me-1" aria-hidden="true"></i>ワークスペースを消す</button>
                  </form>
                </div>
              </div>
            <?php elseif ($editId > 0 && !$dbError): ?>
              <div class="alert alert-warning" role="alert">そのワークスペースは見つかりません。</div>
            <?php endif; ?>

            <div class="card mb-3">
              <div class="card-header"><h3 class="card-title mb-0">ワークスペースの一覧</h3></div>
              <div class="card-body p-0">
                <div class="table-responsive">
                  <table class="table table-hover align-middle mb-0 km-table-cards">
                    <thead>
                      <tr>
                        <th scope="col">題 / URL の名前</th>
                        <th scope="col">公開範囲</th>
                        <th scope="col">ページ</th>
                        <th scope="col">画像</th>
                        <th scope="col">更新</th>
                        <th scope="col" class="text-end">操作</th>
                      </tr>
                    </thead>
                    <tbody>
                      <?php if ($articles === [] && !$dbError): ?>
                        <tr><td colspan="6" class="text-center text-body-secondary py-4">まだワークスペースがありません。</td></tr>
                      <?php endif; ?>
                      <?php foreach ($articles as $item): ?>
                        <tr>
                          <td class="km-card-wide">
                            <div class="fw-semibold"><?= km_e($item['title']) ?></div>
                            <div class="fs-7 text-body-secondary">/md/<?= km_e($item['slug']) ?>/<?= $item['entry'] !== '' ? ' · 入口 ' . km_e($item['entry']) : '' ?></div>
                          </td>
                          <td>
                            <span class="badge <?= $item['visibility'] === 'public' ? 'text-bg-success' : 'text-bg-secondary' ?>"><?= km_e($visibilityLabel[$item['visibility']]) ?></span>
                          </td>
                          <td class="fs-7">
                            <?= (int) $item['pages'] ?><?= $item['hasEn'] ? '(英語あり)' : '' ?>
                            <?php if ($item['pagesWithNotes'] > 0): ?>
                              <div class="text-danger">出せないものがあるページ <?= (int) $item['pagesWithNotes'] ?></div>
                            <?php endif; ?>
                          </td>
                          <td class="fs-7"><?= (int) $item['imageCount'] ?> 枚 · <?= km_e(km_upload_format_size($item['imageBytes'])) ?></td>
                          <td class="fs-7 text-body-secondary"><?= km_e(substr($item['updatedAt'], 0, 16)) ?><?= $item['updatedBy'] !== '' ? ' / ' . km_e($item['updatedBy']) : '' ?></td>
                          <td class="text-end text-nowrap km-card-wide">
                            <a class="btn btn-sm btn-outline-primary" href="<?= km_e(km_md_url($htmlOrigin, $item['slug'])) ?>" target="_blank" rel="noopener">開く</a>
                            <a class="btn btn-sm btn-outline-secondary" href="./md-articles.php?edit=<?= (int) $item['id'] ?>">編集</a>
                          </td>
                        </tr>
                      <?php endforeach; ?>
                    </tbody>
                  </table>
                </div>
              </div>
            </div>

            <?php if ($editing === null): ?>
              <div class="card">
                <div class="card-header"><h3 class="card-title mb-0">新しいワークスペース</h3></div>
                <div class="card-body">
                  <form method="post" enctype="multipart/form-data" class="row g-3" data-km-md-bundle>
                    <?= km_csrf_field() ?>
                    <input type="hidden" name="action" value="create">
                    <div class="col-md-4">
                      <label class="form-label" for="km-md-new-slug">URL の名前(slug)</label>
                      <input class="form-control" id="km-md-new-slug" name="slug" required maxlength="64" pattern="[a-z0-9](?:[a-z0-9\-]{0,62}[a-z0-9])?" placeholder="kosen-3dgs" autocomplete="off">
                      <div class="form-text">英小文字・数字・ハイフン。<code>/md/この名前/</code> になります。</div>
                    </div>
                    <div class="col-md-4">
                      <label class="form-label" for="km-md-new-title">題(空なら入口の最初の見出し)</label>
                      <input class="form-control" id="km-md-new-title" name="title" maxlength="<?= KM_MD_TITLE_MAX ?>">
                    </div>
                    <div class="col-md-4">
                      <label class="form-label" for="km-md-new-title-en">英語の題(任意)</label>
                      <input class="form-control" id="km-md-new-title-en" name="title_en" maxlength="<?= KM_MD_TITLE_MAX ?>" lang="en">
                    </div>
                    <div class="col-md-4">
                      <label class="form-label" for="km-md-new-visibility">公開範囲</label>
                      <select class="form-select" id="km-md-new-visibility" name="visibility">
                        <option value="signed_in" selected><?= km_e($visibilityLabel['signed_in']) ?></option>
                        <option value="public"><?= km_e($visibilityLabel['public']) ?></option>
                      </select>
                    </div>
                    <div class="col-md-8 d-flex align-items-end">
                      <div class="form-check">
                        <input class="form-check-input" type="checkbox" id="km-md-new-soft" name="soft_breaks" value="1" checked>
                        <label class="form-check-label" for="km-md-new-soft">改行をそのまま改行にする(Obsidian と同じ)</label>
                      </div>
                    </div>
                    <div class="col-lg-4">
                      <label class="form-label" for="km-md-new-zip">ZIP</label>
                      <input class="form-control" id="km-md-new-zip" type="file" name="bundle" accept=".zip,application/zip">
                    </div>
                    <div class="col-lg-4">
                      <label class="form-label" for="km-md-new-dir">またはフォルダ</label>
                      <input class="form-control" id="km-md-new-dir" type="file" webkitdirectory multiple data-km-md-folder>
                    </div>
                    <div class="col-lg-4">
                      <label class="form-label" for="km-md-new-files">または Markdown と画像(いくつでも)</label>
                      <input class="form-control" id="km-md-new-files" type="file" name="files[]" multiple accept=".md,.markdown,.png,.jpg,.jpeg,.gif,.webp,text/markdown,image/png,image/jpeg,image/gif,image/webp">
                    </div>
                    <div class="col-12 form-text mt-1">
                      Markdown は 1 つ <?= intdiv(KM_MD_SOURCE_MAX_BYTES, 1024 * 1024) ?>MB・画像は 1 枚 <?= intdiv(KM_MD_IMAGE_MAX_BYTES, 1024 * 1024) ?>MB まで。1 つのワークスペースに <?= KM_MD_WS_FILES_MAX ?> 個・合計 <?= intdiv(KM_MD_WS_TOTAL_BYTES, 1024 * 1024) ?>MB まで。
                      1 回に送るのは <?= $zipLimitMb ?>MB まで(フォルダは送る前にこのブラウザで ZIP にします)。
                    </div>
                    <div class="col-12">
                      <button type="submit" class="btn btn-primary"<?= km_md_render_available() ? '' : ' disabled' ?>>ワークスペースを作る</button>
                    </div>
                  </form>
                </div>
              </div>
            <?php endif; ?>
          </div>
        </div>
        <!--end::App Content-->

        <script<?= km_csp_nonce_attr() ?>>
          (() => {
            const LIMIT = <?= KM_MD_ZIP_MAX_BYTES ?>;
            const MAX_FILES = <?= KM_MD_WS_FILES_MAX ?>;
            const MD_MAX = <?= KM_MD_SOURCE_MAX_BYTES ?>;
            const IMAGE_MAX = <?= KM_MD_IMAGE_MAX_BYTES ?>;
            const mb = (n) => (n / 1024 / 1024).toFixed(1) + 'MB';

            // --- フォルダを ZIP(格納だけ・名前は UTF-8)にする ---
            const CRC = (() => {
              const t = new Uint32Array(256);
              for (let n = 0; n < 256; n++) {
                let c = n;
                for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
                t[n] = c >>> 0;
              }
              return t;
            })();
            const crc32 = (bytes) => {
              let c = 0xffffffff;
              for (let i = 0; i < bytes.length; i++) c = CRC[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
              return (c ^ 0xffffffff) >>> 0;
            };
            async function buildZip(entries) {
              const enc = new TextEncoder();
              const parts = [];
              const central = [];
              let offset = 0;
              for (const { path, file } of entries) {
                const data = new Uint8Array(await file.arrayBuffer());
                const name = enc.encode(path);
                const crc = crc32(data);
                const local = new DataView(new ArrayBuffer(30));
                local.setUint32(0, 0x04034b50, true); local.setUint16(4, 20, true); local.setUint16(6, 0x0800, true);
                local.setUint16(8, 0, true); local.setUint32(14, crc, true); local.setUint32(18, data.length, true);
                local.setUint32(22, data.length, true); local.setUint16(26, name.length, true);
                parts.push(local.buffer, name, data);
                const cd = new DataView(new ArrayBuffer(46));
                cd.setUint32(0, 0x02014b50, true); cd.setUint16(4, 20, true); cd.setUint16(6, 20, true); cd.setUint16(8, 0x0800, true);
                cd.setUint32(16, crc, true); cd.setUint32(20, data.length, true); cd.setUint32(24, data.length, true);
                cd.setUint16(28, name.length, true); cd.setUint32(42, offset, true);
                central.push(cd.buffer, name);
                offset += 30 + name.length + data.length;
              }
              const cdSize = central.reduce((s, p) => s + (p.byteLength ?? p.length), 0);
              const end = new DataView(new ArrayBuffer(22));
              end.setUint32(0, 0x06054b50, true); end.setUint16(8, entries.length, true); end.setUint16(10, entries.length, true);
              end.setUint32(12, cdSize, true); end.setUint32(16, offset, true);
              return new Blob([...parts, ...central, end.buffer], { type: 'application/zip' });
            }

            // サーバーと同じ選び方: 隠し(先頭が . の段)・__MACOSX を除き、md と画像だけ
            const usable = (path) => !path.split('/').some((s) => s === '' || s.startsWith('.') || s === '__MACOSX')
              && /\.(md|markdown|png|jpe?g|gif|webp)$/i.test(path);
            // 全部が 1 つのフォルダの中なら外す(en/ は外さない)。サーバーの km_md_ws_normalize と同じ
            const stripTop = (paths) => {
              for (;;) {
                const tops = new Set(paths.map((p) => (p.includes('/') ? p.slice(0, p.indexOf('/')) : null)));
                if (tops.size !== 1 || tops.has(null) || tops.has('en')) return paths;
                const top = [...tops][0];
                paths = paths.map((p) => p.slice(top.length + 1));
              }
            };
            const currentPaths = (() => {
              try { return JSON.parse(document.querySelector('form[data-km-md-current]')?.dataset.kmMdCurrent || '[]'); } catch { return []; }
            })();

            document.querySelectorAll('form[data-km-md-bundle]').forEach((form) => {
              const folder = form.querySelector('input[data-km-md-folder]');
              const zip = form.querySelector('input[name="bundle"]');
              let ready = false;
              form.addEventListener('submit', async (event) => {
                if (ready) return;
                event.preventDefault();
                const submit = form.querySelector('button[type="submit"]');
                try {
                  let names = null;
                  if (folder && folder.files.length > 0) {
                    const all = Array.from(folder.files).map((file) => ({ path: (file.webkitRelativePath || file.name).replace(/\\/g, '/'), file }));
                    const kept = all.filter((e) => usable(e.path));
                    if (kept.length === 0) { window.alert('そのフォルダに Markdown・画像がありません。'); return; }
                    if (kept.length > MAX_FILES) { window.alert('Markdown と画像は合わせて ' + MAX_FILES + ' 個までです(いま ' + kept.length + ' 個)。'); return; }
                    let total = 0;
                    for (const e of kept) {
                      const max = /\.(md|markdown)$/i.test(e.path) ? MD_MAX : IMAGE_MAX;
                      if (e.file.size > max) { window.alert(e.path + ' が大きすぎます(' + mb(max) + ' まで)。'); return; }
                      total += e.file.size;
                    }
                    if (total > LIMIT) { window.alert('1 回に送れるのは ' + mb(LIMIT) + ' までです(いま ' + mb(total) + ')。'); return; }
                    if (submit) { submit.disabled = true; submit.textContent = 'まとめています…'; }
                    const blob = await buildZip(kept);
                    const dt = new DataTransfer();
                    dt.items.add(new File([blob], 'folder.zip', { type: 'application/zip' }));
                    zip.files = dt.files;
                    folder.disabled = true; // フォルダの中身そのものは送らない
                    // ここで除いたもの(.obsidian/・PDF など)の数を、置いたあとの知らせに入れる
                    let skipped = form.querySelector('input[name="client_skipped"]');
                    if (!skipped) {
                      skipped = Object.assign(document.createElement('input'), { type: 'hidden', name: 'client_skipped' });
                      form.appendChild(skipped);
                    }
                    skipped.value = String(all.length - kept.length);
                    names = stripTop(kept.map((e) => e.path));
                  } else if (zip && zip.files.length > 0 && zip.files[0].size > LIMIT) {
                    window.alert('ZIP は ' + mb(LIMIT) + ' までです(いま ' + mb(zip.files[0].size) + ')。'); return;
                  }
                  if (form.hasAttribute('data-km-md-replace')) {
                    let message = 'ワークスペースを丸ごと差し替えます。中に無いファイルは消えます。よろしいですか?';
                    if (names !== null) {
                      const next = new Set(names);
                      const removed = currentPaths.filter((p) => !next.has(p));
                      message = removed.length > 0
                        ? '差し替えると ' + removed.length + ' 個のファイルが消えます(' + removed.slice(0, 5).join('、') + (removed.length > 5 ? ' ほか' : '') + ')。よろしいですか?'
                        : '差し替えます(消えるファイルはありません)。よろしいですか?';
                    }
                    if (!window.confirm(message)) { if (folder) folder.disabled = false; if (submit) { submit.disabled = false; submit.textContent = '差し替える'; } return; }
                  }
                  ready = true;
                  if (submit) { submit.disabled = true; submit.textContent = '送っています…'; }
                  form.submit();
                } catch (error) {
                  if (folder) folder.disabled = false;
                  if (submit) submit.disabled = false;
                  window.alert('フォルダをまとめられませんでした: ' + (error && error.message ? error.message : error));
                }
              });
            });

            // 1 つずつ足す: 数と合計を先に見る
            document.querySelectorAll('form[data-km-md-files]').forEach((form) => {
              form.addEventListener('submit', (event) => {
                const files = Array.from(form.querySelector('input[type="file"]').files || []);
                const total = files.reduce((s, f) => s + f.size, 0);
                if (files.length > 20 || total > LIMIT) {
                  event.preventDefault();
                  window.alert('1 回に送れるのは 20 個・' + mb(LIMIT) + ' までです(いま ' + files.length + ' 個・' + mb(total) + ')。');
                }
              });
            });
          })();
        </script>
<?php require __DIR__ . '/_inc/partials/footer.php'; ?>
