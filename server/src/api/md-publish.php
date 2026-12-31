<?php

declare(strict_types=1);

/**
 * /code/(Website 版 VS Code)から Markdown の記事を書く口(段 22-2。2026-11-25。記事は lib/md-articles.php、見せる側は lib/md-view.php)。
 *
 * 利用者の決め: **書けるのは管理者だけ**(管理画面と同じ read と write の scope)・書くと数秒で記事に入る・
 * 本文で使う画像が /code/ のプロジェクトにあれば一緒に上げる(変わったものだけ)。
 * 画面は code-src/src/mdPublish.js。どれも POST・CSRF(X-KM-CSRF。/code/ の殻の meta km-csrf)が先。
 *
 * 段 22-3(2026-11-25)から、記事はワークスペース(複数の md と画像)。/code/ のフォルダを 1 つのワークスペースに結び付ける:
 *   action=state        書けるか(管理者でなければ canPublish:false だけ)・ワークスペースの一覧・html のオリジン・上限
 *   action=manifest     slug → 入口(決まったもの・選んだもの)と、ファイルの一覧(パス → 種類・sha256・大きさ)
 *   action=file         slug・path → md なら本文とハッシュ、画像なら中身(base64)
 *   action=create       slug・title・visibility(・source)→ ワークスペースを作る(source があれば README.md。無ければ空)
 *   action=put_md       slug・path・source・baseHash → 今の中身のハッシュと違えば 409(新しいファイルは baseHash '')。同じ中身なら書かない
 *   action=put_image    slug・path・image(multipart。1 枚)→ 置いて描き直す
 *   action=delete_file  slug・path
 *   action=rename_file  slug・from・to
 *   action=set_entry    slug・entry('' で自動に戻す)
 *   action=render       slug → 全ページを描き直す(put_md・put_image・delete_file に defer=1 を付けて、まとめて送ったあと)
 * 段 22-2 の口(古い /code/ の画面のため。入口と en/<入口> に当てる):
 *   action=get・save(slug・lang・source・baseHash)・images・image
 *
 * 監査ログ: md.create・md.image_add・md.file_add・md.file_delete・md.file_rename・md.entry は毎回。
 * md.replace は同じワークスペースとパスで 10 分に 1 回(数秒ごとの保存で記録を埋めない)。
 * nginx は km_md(POST だけ・1 分 120)と 11MB まで。
 */

require_once __DIR__ . '/../api_bootstrap.php';
require_once __DIR__ . '/../lib/db.php';
require_once __DIR__ . '/../lib/csrf.php';
require_once __DIR__ . '/../lib/md-articles.php';
require_once __DIR__ . '/../lib/admin-session.php';

/** md.replace の記録の間(秒)。同じ記事とパスは、この間に 1 回だけ残す */
const KM_MD_PUBLISH_LOG_SECONDS = 600;

require_method('POST');

try {
    require dirname(__DIR__) . '/logto-client.php';
} catch (Throwable $exception) {
    error_log('api/md-publish.php session: ' . $exception->getMessage());
    respond(['success' => false, 'message' => 'いま確かめられません。しばらくしてからお試しください。'], 503);
}
if (!km_csrf_verify()) {
    respond(['success' => false, 'message' => 'ページを読み込み直してからやり直してください。'], 403);
}

$action = is_string($_POST['action'] ?? null) ? $_POST['action'] : '';
$writer = km_session_admin_writer($client);
if ($writer === null) {
    if (session_status() === PHP_SESSION_ACTIVE) {
        session_write_close();
    }
    if ($action === 'state') {
        respond(['success' => true, 'canPublish' => false]);
    }
    respond(['success' => false, 'message' => 'Markdown の記事を書けるのは管理者だけです。'], 403);
}
// 監査ログの実行者(guard.php の $KM_USER と同じ形)
$GLOBALS['KM_USER'] = ['sub' => $writer['sub'], 'name' => $writer['name']];

/** 文字の欄(配列などは '') */
function km_md_publish_str(string $key, int $max = 200): string
{
    $value = $_POST[$key] ?? '';

    return is_string($value) ? mb_substr($value, 0, $max) : '';
}

/** 本文のハッシュ(無いものは '')。ぶつかりの見分けに使う */
function km_md_publish_hash(?string $source): string
{
    return $source === null ? '' : hash('sha256', $source);
}

/** 一覧の 1 行(本文は返さない) */
function km_md_publish_item(array $article): array
{
    return [
        'slug' => (string) $article['slug'],
        'title' => (string) $article['title'],
        'titleEn' => (string) $article['titleEn'],
        'visibility' => (string) $article['visibility'],
        'hasEn' => (bool) ($article['hasEn'] ?? false),
        'pages' => (int) ($article['pages'] ?? 0),
        'updatedAt' => (string) $article['updatedAt'],
    ];
}

/** md.replace を 10 分に 1 回だけ残す(印はセッション。この口はセッションを最後まで開けておく) */
function km_md_publish_log_replace(array $article, string $path): void
{
    $key = $article['slug'] . '/' . $path;
    $logged = is_array($_SESSION['km_md_publish_logged'] ?? null) ? $_SESSION['km_md_publish_logged'] : [];
    if ((int) ($logged[$key] ?? 0) > time() - KM_MD_PUBLISH_LOG_SECONDS) {
        return;
    }
    $logged[$key] = time();
    $_SESSION['km_md_publish_logged'] = array_slice($logged, -50, null, true);
    km_admin_log_record('content', 'md.replace', $article['slug'] . ' / ' . mb_substr($path, 0, 120) . '(/code/ から)');
}

/** ワークスペースの一覧の形(manifest) */
function km_md_publish_manifest(PDO $pdo, array $article): array
{
    $rows = km_md_ws_rows($pdo, (int) $article['id']);
    $files = [];
    foreach ($rows as $path => $row) {
        $files[$path] = ['kind' => $row['kind'], 'sha256' => $row['sha256'], 'bytes' => $row['bytes'], 'notes' => $row['kind'] === 'md' ? $row['notes'] : []];
    }

    return [
        'success' => true,
        'article' => km_md_publish_item($article),
        'entry' => km_md_ws_entry($article, $rows),
        'chosenEntry' => (string) $article['entry'],
        'files' => (object) $files,
    ];
}

/**
 * md を 1 つ書く(ぶつかりを見て)。記事の行を押さえてから今のハッシュを読む(管理画面やほかの窓と同時に書かない)
 *
 * @return array<string, mixed> 返すもの
 */
function km_md_publish_put_md(PDO $pdo, array $article, string $path, string $source, string $baseHash, string $by, bool $render = true): array
{
    $source = km_md_clean_source($source, true);
    $pdo->beginTransaction();
    try {
        $lock = $pdo->prepare('SELECT id FROM km_md_articles WHERE id = ? FOR UPDATE');
        $lock->execute([(int) $article['id']]);
        if ($lock->fetchColumn() === false) {
            $pdo->rollBack();
            respond(['success' => false, 'message' => 'そのワークスペースは見つかりません(消されたかもしれません)。'], 404);
        }
        $current = km_md_ws_rows($pdo, (int) $article['id'])[$path] ?? null;
        if ($current !== null && $current['kind'] !== 'md') {
            $pdo->rollBack();
            respond(['success' => false, 'message' => '同じ名前の画像があります。'], 400);
        }
        $currentHash = $current === null ? '' : (string) $current['sha256'];
        if ($currentHash !== '' && $currentHash === hash('sha256', $source)) {
            // 同じ中身: 書かない(更新の時刻も動かさない)
            $pdo->commit();

            return ['success' => true, 'path' => $path, 'hash' => $currentHash, 'notes' => $current['notes'], 'unchanged' => true];
        }
        if (!hash_equals($currentHash, $baseHash)) {
            $pdo->rollBack();
            respond(['success' => false, 'conflict' => true, 'hash' => $currentHash, 'message' => 'ほかの所(管理画面やほかの窓)で中身が変わっています。'], 409);
        }
        $result = km_md_ws_put_md($pdo, $article, $path, $source, $by, $render);
        $pdo->commit();
    } catch (Throwable $exception) {
        if ($pdo->inTransaction()) {
            $pdo->rollBack();
        }
        throw $exception;
    }
    $row = $result['row'];
    if ($current === null) {
        km_admin_log_record('content', 'md.file_add', $article['slug'] . ': ' . mb_substr((string) $row['path'], 0, 120) . '(/code/ から)');
    } else {
        km_md_publish_log_replace($article, (string) $row['path']);
    }

    return ['success' => true, 'path' => (string) $row['path'], 'hash' => (string) $row['sha256'], 'notes' => $row['notes'] ?? [], 'updatedAt' => (string) ($row['updatedAt'] ?? '')];
}

try {
    $pdo = km_db();
    km_md_ensure_tables($pdo);
    require_once dirname(__DIR__) . '/lib/admin-log.php';
} catch (Throwable $exception) {
    error_log('api/md-publish.php db failed: ' . $exception->getMessage());
    respond(['success' => false, 'message' => 'いま記事に書けません(この端末には残っています)。'], 503);
}

try {
    if ($action === 'state') {
        respond([
            'success' => true,
            'canPublish' => true,
            'htmlOrigin' => km_site_html_origin(),
            'articles' => array_map('km_md_publish_item', km_md_list($pdo)),
            'limits' => ['sourceBytes' => KM_MD_SOURCE_MAX_BYTES, 'imageBytes' => KM_MD_IMAGE_MAX_BYTES, 'images' => KM_MD_IMAGES_MAX,
                'files' => KM_MD_WS_FILES_MAX, 'totalBytes' => KM_MD_WS_TOTAL_BYTES],
        ]);
    }

    if ($action === 'create') {
        $source = is_string($_POST['source'] ?? null) ? $_POST['source'] : '';
        $article = km_md_ws_create(
            $pdo,
            km_md_publish_str('slug', 80),
            km_md_publish_str('title', KM_MD_TITLE_MAX + 1),
            '',
            km_md_publish_str('visibility', 20) === 'public' ? 'public' : 'signed_in',
            km_md_publish_str('softBreaks', 1) === '1',
            trim($source) !== '' ? ['README.md' => km_md_clean_source($source)] : [],
            $writer['sub']
        );
        km_admin_log_record('content', 'md.create', $article['slug'] . '(/code/ から)');
        $readme = km_md_ws_row($pdo, (int) $article['id'], 'README.md');
        respond(km_md_publish_manifest($pdo, $article) + [
            // 段 22-2 の画面が読むもの
            'hash' => $readme === null ? '' : (string) $readme['sha256'],
            'notes' => $readme === null ? [] : $readme['notes'],
            'updatedAt' => (string) $article['updatedAt'],
        ]);
    }

    $article = km_md_find_by_slug($pdo, km_md_publish_str('slug', 80));
    if ($article === null) {
        respond(['success' => false, 'message' => 'そのワークスペースは見つかりません(消されたかもしれません)。'], 404);
    }
    $article = km_md_ws_ready($pdo, $article);

    if ($action === 'manifest') {
        respond(km_md_publish_manifest($pdo, $article));
    }

    if ($action === 'file') {
        $row = km_md_ws_row($pdo, (int) $article['id'], km_md_publish_str('path', 300));
        if ($row === null) {
            respond(['success' => false, 'message' => 'そのファイルは見つかりません。'], 404);
        }
        if ($row['kind'] === 'md') {
            respond(['success' => true, 'path' => $row['path'], 'kind' => 'md', 'source' => $row['source'], 'hash' => $row['sha256'], 'notes' => $row['notes']]);
        }
        $file = km_md_image_file($article, (string) $row['sha256']);
        $bytes = is_file($file) ? file_get_contents($file) : false;
        if ($bytes === false) {
            respond(['success' => false, 'message' => '画像の中身が見つかりません。'], 404);
        }
        respond(['success' => true, 'path' => $row['path'], 'kind' => 'image', 'sha256' => $row['sha256'], 'base64' => base64_encode($bytes)]);
    }

    if ($action === 'put_md') {
        $raw = $_POST['source'] ?? null;
        if (!is_string($raw)) {
            respond(['success' => false, 'message' => '本文がありません。'], 400);
        }
        $path = km_md_ws_clean_new_path(km_md_publish_str('path', 300), 'md', []);
        respond(km_md_publish_put_md($pdo, $article, $path, $raw, km_md_publish_str('baseHash', 64), $writer['sub'], km_md_publish_str('defer', 1) !== '1'));
    }

    if ($action === 'put_image' || $action === 'image') {
        $file = $_FILES['image'] ?? null;
        if (!is_array($file) || is_array($file['name'] ?? null)) {
            respond(['success' => false, 'message' => '画像を 1 枚選んでください。'], 400);
        }
        if ($action === 'image') {
            // 段 22-2: 根に、上げた名前で
            $path = km_md_image_store($pdo, $article, $file, $writer['sub']);
        } else {
            $error = (int) ($file['error'] ?? UPLOAD_ERR_NO_FILE);
            $tmp = (string) ($file['tmp_name'] ?? '');
            if ($error !== UPLOAD_ERR_OK || $tmp === '' || !is_uploaded_file($tmp)) {
                respond(['success' => false, 'message' => $error === UPLOAD_ERR_INI_SIZE || $error === UPLOAD_ERR_FORM_SIZE ? '画像が大きすぎます(1 枚 ' . intdiv(KM_MD_IMAGE_MAX_BYTES, 1024 * 1024) . 'MB まで)。' : '画像を受け取れませんでした。'], 400);
            }
            if ((int) filesize($tmp) > KM_MD_IMAGE_MAX_BYTES) {
                respond(['success' => false, 'message' => '画像は 1 枚 ' . intdiv(KM_MD_IMAGE_MAX_BYTES, 1024 * 1024) . 'MB までです。'], 400);
            }
            $result = km_md_ws_put_image($pdo, $article, km_md_publish_str('path', 300), (string) file_get_contents($tmp), $writer['sub'], km_md_publish_str('defer', 1) !== '1');
            $path = (string) $result['row']['path'];
        }
        $row = km_md_ws_rows($pdo, (int) $article['id'])[$path] ?? null;
        km_admin_log_record('content', 'md.image_add', $article['slug'] . ': ' . mb_substr($path, 0, 120) . '(/code/ から)');
        $entry = km_md_ws_row($pdo, (int) $article['id'], km_md_ws_lang_path($pdo, $article, 'ja'));
        respond(['success' => true, 'name' => $path, 'path' => $path, 'sha256' => $row['sha256'] ?? '', 'notes' => $entry === null ? [] : $entry['notes']]);
    }

    if ($action === 'delete_file') {
        $path = km_md_publish_str('path', 300);
        if (!km_md_ws_delete($pdo, $article, $path, $writer['sub'], km_md_publish_str('defer', 1) !== '1')) {
            respond(['success' => true, 'missing' => true]);
        }
        $isImage = km_md_is_image_path($path);
        km_admin_log_record('content', $isImage ? 'md.image_delete' : 'md.file_delete', $article['slug'] . ': ' . mb_substr($path, 0, 120) . '(/code/ から)');
        respond(['success' => true]);
    }

    if ($action === 'rename_file') {
        $from = km_md_publish_str('from', 300);
        $to = km_md_ws_rename($pdo, $article, $from, km_md_publish_str('to', 300), $writer['sub']);
        km_admin_log_record('content', 'md.file_rename', $article['slug'] . ': ' . mb_substr($from, 0, 100) . ' → ' . mb_substr($to, 0, 100) . '(/code/ から)');
        respond(['success' => true, 'path' => $to]);
    }

    if ($action === 'set_entry') {
        $entry = km_md_publish_str('entry', 300);
        km_md_ws_set_entry($pdo, $article, $entry, $writer['sub']);
        km_admin_log_record('content', 'md.entry', $article['slug'] . ': ' . ($entry === '' ? '自動' : mb_substr($entry, 0, 120)) . '(/code/ から)');
        respond(km_md_publish_manifest($pdo, km_md_find($pdo, (int) $article['id']) ?? $article));
    }

    if ($action === 'render') {
        km_md_ws_render($pdo, $article);
        respond(km_md_publish_manifest($pdo, km_md_find($pdo, (int) $article['id']) ?? $article));
    }

    // --- 段 22-2 の口(入口と en/<入口>) ---
    if ($action === 'get') {
        $ja = km_md_ws_row($pdo, (int) $article['id'], km_md_ws_lang_path($pdo, $article, 'ja'));
        $en = km_md_ws_row($pdo, (int) $article['id'], km_md_ws_lang_path($pdo, $article, 'en'));
        respond([
            'success' => true,
            'article' => km_md_publish_item($article),
            'ja' => ['source' => $ja === null ? '' : $ja['source'], 'hash' => $ja === null ? '' : $ja['sha256']],
            'en' => ['source' => $en === null ? null : $en['source'], 'hash' => $en === null ? '' : $en['sha256']],
        ]);
    }

    if ($action === 'images') {
        respond([
            'success' => true,
            'images' => array_map(static fn (array $i): array => ['name' => $i['name'], 'sha256' => $i['sha256'], 'bytes' => $i['bytes']], km_md_images($pdo, (int) $article['id'])),
        ]);
    }

    if ($action === 'save') {
        $lang = km_md_publish_str('lang', 2) === 'en' ? 'en' : 'ja';
        $raw = $_POST['source'] ?? null;
        if (!is_string($raw)) {
            respond(['success' => false, 'message' => '本文がありません。'], 400);
        }
        km_md_clean_source($raw);
        $result = km_md_publish_put_md($pdo, $article, km_md_ws_lang_path($pdo, $article, $lang), $raw, km_md_publish_str('baseHash', 64), $writer['sub']);
        respond($result + ['article' => km_md_publish_item(km_md_find($pdo, (int) $article['id']) ?? $article)]);
    }
} catch (InvalidArgumentException $exception) {
    respond(['success' => false, 'message' => $exception->getMessage()], 400);
} catch (Throwable $exception) {
    error_log('api/md-publish.php ' . $action . ' failed: ' . $exception->getMessage());
    respond(['success' => false, 'message' => 'いま記事に書けません(この端末には残っています)。'], 503);
}

respond(['success' => false, 'message' => 'action が違います。'], 400);
