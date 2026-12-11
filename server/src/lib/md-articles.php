<?php

declare(strict_types=1);

/**
 * Markdown の記事(段 22。2026-11-25)。表・置き場・確かめ・追加と削除。
 *
 *   上げる   管理画面 admin/md-articles.php(管理者だけ)・/code/ から(api/md-publish.php。段 22-2)
 *   見せる   html.<本体>/md/<slug>/(lib/md-view.php)
 *   描く     lib/md-render.php(サーバーで。保存するときに描いて DB に置く)
 *
 * **段 22-3(2026-11-25)から、記事は「ワークスペース」**(複数の md と画像。表 km_md_files に 1 ファイル 1 行)。利用者の決め:
 *   - 入口(最初に出すページ)は自動: README.md → index.md → md が 1 つだけならそれ。管理画面で選び直せる(km_md_pick_entry)
 *   - ページの移り方はリンクだけ(md 同士の相対リンクを、そのページへ書き換える。目次は出さない)
 *   - 英語版は en/ に同じ形で置く(README.md の英語版は en/README.md)
 *   - 上げ方は管理画面の ZIP・フォルダ(丸ごと差し替え)と、/code/ のフォルダの結び付け(書いたファイルだけ送る)
 * 段 22 の 1 ファイルの記事は、見る・書くときに 1 回だけ自動で移す(source → README.md・source_en → en/README.md・
 * 画像 → 根の同じ名前。km_md_ws_ready)。URL(/md/<slug>/・?lang=en・/md/<slug>/1.png)は変わらない。古い列と表は消さずに残す。
 *
 * 公開範囲はワークスペースごと(利用者の決め): public = URL を知っていれば誰でも / signed_in = 本体にサインインした人だけ
 * (本体の md.php が札を作り、html 側の今の印 __Host-KMHV を置く。lib/html-host.php)。
 *
 * 画像の中身は uploads/md/<public_id>/<sha256>(上げた名前はパスに使わない。uploads は nginx で直に配らない)。
 */

require_once __DIR__ . '/db.php';
require_once __DIR__ . '/site.php';
require_once __DIR__ . '/html-host.php'; // km_html_clean_path・km_html_ignored_path(パスの確かめを使い回す)
require_once __DIR__ . '/md-render.php';

/** slug(URL の名前): 英小文字・数字・ハイフン。64 字まで・両端はハイフンでない */
const KM_MD_SLUG_PATTERN = '/^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$/';
const KM_MD_SOURCE_MAX_BYTES = 1024 * 1024;
const KM_MD_TITLE_MAX = 120;
const KM_MD_IMAGE_MAX_BYTES = 10 * 1024 * 1024;
/** 段 22 の画像の数の上限(段 22-3 からはワークスペースのファイルの数 KM_MD_WS_FILES_MAX で見る) */
const KM_MD_IMAGES_MAX = 300;
const KM_MD_IMAGES_TOTAL_BYTES = 100 * 1024 * 1024;
const KM_MD_IMAGE_NAME_MAX = 100;
/** 1 回に送ってよい合計(1 つずつ上げる口。管理の nginx の client_max_body_size 12m より小さく) */
const KM_MD_UPLOAD_PER_POST_BYTES = 11 * 1024 * 1024;
/** 上げてよい画像(SVG は入れない: 中で台本が動く) */
const KM_MD_IMAGE_TYPES = ['png' => 'image/png', 'jpg' => 'image/jpeg', 'jpeg' => 'image/jpeg', 'gif' => 'image/gif', 'webp' => 'image/webp'];
const KM_MD_VISIBILITIES = ['public', 'signed_in'];
/** 見せる側の見た目(版の名前で長くキャッシュ) */
const KM_MD_CSS_PATH = '/_md/github-markdown-5.9.0.css';
const KM_MD_PAGE_CSS_PATH = '/_md/page.css';
/*
 * 記事のページの CSP。段 22-2(2026-11-25)から、自分の台本 1 本(live.js。開いている画面を数秒で描き直す)だけを許す。
 * 本文は今までどおりエスケープしたもので、インラインの台本・外の台本は許さない。問い合わせも自分のオリジンだけ
 */
const KM_MD_PAGE_CSP = "default-src 'none'; script-src 'self'; connect-src 'self'; style-src 'self'; img-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";
/** 開いている記事の画面を描き直す台本(名前に版を入れる。.js は Cloudflare が預かるので、直したら名前を変える) */
const KM_MD_LIVE_JS_PATH = '/_md/live-2.js';
/** 前の名前(段 22-2)。Cloudflare とブラウザに残ったページのために、同じ台本を返す */
const KM_MD_LIVE_JS_OLD_PATHS = ['/_md/live-1.js'];
/** 記事が変わったかの印を返す道(/_md/rev/<slug>[/<パス>]) */
const KM_MD_REV_PREFIX = '/_md/rev/';

/** ワークスペースの形の版(段 22-3 = 1)。古い記事はこれより小さい */
const KM_MD_LAYOUT_VERSION = 1;
/** ワークスペースの上限: ファイルの数・中身の合計(段 22-3。利用者に合わせた広さ) */
const KM_MD_WS_FILES_MAX = 300;
const KM_MD_WS_TOTAL_BYTES = 100 * 1024 * 1024;
/** 管理画面から 1 回に上げる ZIP の大きさと、中身の合計(PHP の memory_limit 128M に収まる量) */
const KM_MD_ZIP_MAX_BYTES = 40 * 1024 * 1024;
const KM_MD_UPLOAD_TOTAL_BYTES = 50 * 1024 * 1024;
/** 英語版を置くフォルダ(利用者の決め) */
const KM_MD_EN_DIR = 'en/';

function km_md_root(): string
{
    return __DIR__ . '/../uploads/md';
}

function km_md_dir(string $publicId): string
{
    if (preg_match('/^[0-9a-f]{24}$/', $publicId) !== 1) {
        throw new InvalidArgumentException('置き場の名前が違います。');
    }

    return km_md_root() . '/' . $publicId;
}

function km_md_ensure_tables(PDO $pdo): void
{
    static $ready = false;
    if ($ready) {
        return;
    }
    if (!km_db_table_exists($pdo, 'km_md_articles')) {
        $pdo->exec(<<<'SQL'
            CREATE TABLE IF NOT EXISTS km_md_articles (
                id INT AUTO_INCREMENT PRIMARY KEY,
                public_id CHAR(24) NOT NULL,
                slug VARCHAR(64) NOT NULL,
                title VARCHAR(200) NOT NULL,
                title_en VARCHAR(200) NULL,
                visibility VARCHAR(16) NOT NULL DEFAULT 'public',
                soft_breaks TINYINT(1) NOT NULL DEFAULT 1,
                source MEDIUMTEXT NOT NULL,
                source_en MEDIUMTEXT NULL,
                html MEDIUMTEXT NOT NULL,
                html_en MEDIUMTEXT NULL,
                render_version INT NOT NULL DEFAULT 0,
                render_notes TEXT NULL,
                entry VARCHAR(255) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NULL,
                layout_version INT NOT NULL DEFAULT 0,
                created_by VARCHAR(255) NULL,
                updated_by VARCHAR(255) NULL,
                created_at DATETIME NOT NULL,
                updated_at DATETIME NOT NULL,
                UNIQUE KEY (slug),
                UNIQUE KEY (public_id)
            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
            SQL);
    } else {
        // 段 22 の表に、段 22-3 の 2 列(選んだ入口・形の版)を足す。あれば何もしない
        $statement = $pdo->query("SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'km_md_articles' AND COLUMN_NAME IN ('entry', 'layout_version')");
        if ((int) $statement->fetchColumn() < 2) {
            $pdo->exec('ALTER TABLE km_md_articles
                ADD COLUMN IF NOT EXISTS entry VARCHAR(255) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NULL AFTER render_notes,
                ADD COLUMN IF NOT EXISTS layout_version INT NOT NULL DEFAULT 0 AFTER entry');
        }
    }
    if (!km_db_table_exists($pdo, 'km_md_images')) {
        // 段 22 の画像の表(段 22-3 では移すときに読むだけ。消さずに残す)
        $pdo->exec(<<<'SQL'
            CREATE TABLE IF NOT EXISTS km_md_images (
                id INT AUTO_INCREMENT PRIMARY KEY,
                article_id INT NOT NULL,
                name VARCHAR(100) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL,
                sha256 CHAR(64) NOT NULL,
                mime VARCHAR(32) NOT NULL,
                bytes INT UNSIGNED NOT NULL,
                width INT NULL,
                height INT NULL,
                created_by VARCHAR(255) NULL,
                created_at DATETIME NOT NULL,
                UNIQUE KEY (article_id, name),
                INDEX (sha256)
            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
            SQL);
    }
    if (!km_db_table_exists($pdo, 'km_md_files')) {
        // ワークスペースのファイル(段 22-3)。パスは大文字小文字を分ける(本文の書き方とそのまま突き合わせる。大文字小文字だけ違う名前は入口で断る)。
        // md の sha256 は本文(LF・BOM なし)のハッシュ = /code/ のぶつかりの印
        $pdo->exec(<<<'SQL'
            CREATE TABLE IF NOT EXISTS km_md_files (
                id INT AUTO_INCREMENT PRIMARY KEY,
                article_id INT NOT NULL,
                path VARCHAR(255) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL,
                kind VARCHAR(8) NOT NULL,
                sha256 CHAR(64) NOT NULL,
                bytes INT UNSIGNED NOT NULL,
                mime VARCHAR(32) NULL,
                width INT NULL,
                height INT NULL,
                source MEDIUMTEXT NULL,
                html MEDIUMTEXT NULL,
                notes TEXT NULL,
                render_version INT NOT NULL DEFAULT 0,
                updated_by VARCHAR(255) NULL,
                updated_at DATETIME NOT NULL,
                UNIQUE KEY (article_id, path),
                INDEX (sha256)
            ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
            SQL);
    }
    $ready = true;
}

// ---------------------------------------------------------------------------
// 確かめ(純粋関数)
// ---------------------------------------------------------------------------

function km_md_slug_valid(string $slug): bool
{
    return preg_match(KM_MD_SLUG_PATTERN, $slug) === 1;
}

/** 題: 1 行・120 字まで。空でよいかは呼ぶ側が決める。**純粋関数** */
function km_md_clean_title(string $title): string
{
    $title = trim($title);
    if (preg_match('//u', $title) !== 1 || preg_match('/[\x00-\x1F\x7F]/u', $title) === 1 || mb_strlen($title) > KM_MD_TITLE_MAX) {
        throw new InvalidArgumentException('題は改行なしの ' . KM_MD_TITLE_MAX . ' 字以内にしてください。');
    }

    return $title;
}

/**
 * md の中身: UTF-8・1MB まで。先頭の BOM を外し、改行を LF にそろえる。**純粋関数**
 * 空は断る(段 22 の 1 ファイルの記事)。ワークスペースの md は空でもよい($allowEmpty。Obsidian の空のノート)
 */
function km_md_clean_source(string $bytes, bool $allowEmpty = false): string
{
    if (strlen($bytes) > KM_MD_SOURCE_MAX_BYTES) {
        throw new InvalidArgumentException('Markdown は ' . intdiv(KM_MD_SOURCE_MAX_BYTES, 1024 * 1024) . 'MB までにしてください。');
    }
    if (str_starts_with($bytes, "\xEF\xBB\xBF")) {
        $bytes = substr($bytes, 3);
    }
    if (preg_match('//u', $bytes) !== 1) {
        throw new InvalidArgumentException('Markdown の文字コードが UTF-8 ではありません。UTF-8 で保存してから上げてください。');
    }
    $bytes = str_replace(["\r\n", "\r"], "\n", $bytes);
    if (!$allowEmpty && trim($bytes) === '') {
        throw new InvalidArgumentException('Markdown が空です。');
    }

    return $bytes;
}

/**
 * 画像の名前。ブラウザが送るファイル名から最後の名前だけを取り、確かめる。だめなら null。**純粋関数**
 * 1〜100 字・制御文字なし・先頭が . でない・/ と \ を含まない・拡張子が KM_MD_IMAGE_TYPES のどれか
 */
function km_md_clean_image_name(string $name): ?string
{
    $name = trim($name);
    if ($name === '' || preg_match('//u', $name) !== 1 || mb_strlen($name) > KM_MD_IMAGE_NAME_MAX) {
        return null;
    }
    if (preg_match('/[\x00-\x1F\x7F\/\\\\]/u', $name) === 1 || str_starts_with($name, '.')) {
        return null;
    }
    $dot = strrpos($name, '.');
    if ($dot === false || !isset(KM_MD_IMAGE_TYPES[strtolower(substr($name, $dot + 1))])) {
        return null;
    }

    return $name;
}

/** ブラウザが送るファイル名の最後の名前(パスを付けてくるブラウザがある)。**純粋関数** */
function km_md_upload_basename(string $name): string
{
    $name = str_replace('\\', '/', $name);
    $slash = strrpos($name, '/');

    return $slash === false ? $name : substr($name, $slash + 1);
}

/** ワークスペースの md のパスか(.md・.markdown)。**純粋関数** */
function km_md_is_md_path(string $path): bool
{
    return preg_match('/\.(md|markdown)$/i', $path) === 1 && !str_starts_with(km_md_upload_basename($path), '.');
}

/** ワークスペースの画像のパスか(最後の名前が km_md_clean_image_name に通る)。**純粋関数** */
function km_md_is_image_path(string $path): bool
{
    return km_md_clean_image_name(km_md_upload_basename($path)) !== null;
}

/** 英語版のページか(en/ の下)。**純粋関数** */
function km_md_is_en_path(string $path): bool
{
    return str_starts_with($path, KM_MD_EN_DIR);
}

/** 日本語 ⇔ 英語の対のパス(README.md ⇔ en/README.md)。**純粋関数** */
function km_md_counterpart(string $path): string
{
    return km_md_is_en_path($path) ? substr($path, strlen(KM_MD_EN_DIR)) : KM_MD_EN_DIR . $path;
}

/**
 * 入口(最初に出すページ)を決める(利用者の決め。HTML 展開の km_html_pick_entry と同じ考え方)。決められなければ null。**純粋関数**
 *   1. 選んだもの(en/ の下でない md で、中にあるもの)
 *   2. 根の README.md・index.md(大文字小文字は問わない)
 *   3. en/ の下でない md が 1 つだけなら、それ
 *
 * @param list<string> $paths ワークスペースのすべてのパス
 */
function km_md_pick_entry(array $paths, string $chosen = ''): ?string
{
    $pages = array_values(array_filter($paths, static fn (string $p): bool => km_md_is_md_path($p) && !km_md_is_en_path($p)));
    if ($chosen !== '' && in_array($chosen, $pages, true)) {
        return $chosen;
    }
    foreach (['readme.md', 'index.md'] as $want) {
        foreach ($pages as $page) {
            if (strtolower($page) === $want) {
                return $page;
            }
        }
    }

    return count($pages) === 1 ? $pages[0] : null;
}

/**
 * 上げたファイルの組(ZIP・フォルダ)を整える(段 22-3)。**純粋関数**(例外は InvalidArgumentException)
 *   - パスを確かめる(km_html_clean_path)・隠しファイルと macOS の付録を除く(km_html_ignored_path)
 *   - md と画像だけ使い、ほか(PDF・.obsidian など)は除いて数える
 *   - 大文字小文字だけ違う同じ名前は断る・md は 1MB・画像は 10MB・数と合計の上限
 *   - 全部が 1 つのフォルダの中なら外す(フォルダごと ZIP にしたもの。何段でも。ただし en/ は外さない)
 *
 * @param list<array{name:string, bytes:string}> $entries
 * @return array{files:array<string, string>, skipped:int} パス → 中身(パスの順)
 */
function km_md_ws_normalize(array $entries): array
{
    $files = [];
    $lower = [];
    $skipped = 0;
    $total = 0;
    foreach ($entries as $entry) {
        $name = str_replace('\\', '/', (string) $entry['name']);
        if (km_html_ignored_path($name)) {
            $skipped++;
            continue;
        }
        $path = km_html_clean_path($name);
        $isMd = km_md_is_md_path($path);
        if (!$isMd && !km_md_is_image_path($path)) {
            $skipped++;
            continue;
        }
        $key = mb_strtolower($path);
        if (isset($lower[$key])) {
            throw new InvalidArgumentException('大文字と小文字だけが違う同じ名前があります(' . mb_substr($path, 0, 80) . ')。');
        }
        $lower[$key] = true;
        $bytes = (string) $entry['bytes'];
        $max = $isMd ? KM_MD_SOURCE_MAX_BYTES : KM_MD_IMAGE_MAX_BYTES;
        if (strlen($bytes) > $max) {
            throw new InvalidArgumentException(($isMd ? 'Markdown は 1 つ ' : '画像は 1 枚 ') . intdiv($max, 1024 * 1024) . 'MB までです(' . mb_substr($path, 0, 80) . ')。');
        }
        $total += strlen($bytes);
        if ($total > KM_MD_UPLOAD_TOTAL_BYTES) {
            throw new InvalidArgumentException('中身の合計が大きすぎます(1 回に ' . intdiv(KM_MD_UPLOAD_TOTAL_BYTES, 1024 * 1024) . 'MB まで)。');
        }
        $files[$path] = $bytes;
        if (count($files) > KM_MD_WS_FILES_MAX) {
            throw new InvalidArgumentException('Markdown と画像は合わせて ' . KM_MD_WS_FILES_MAX . ' 個までにしてください。');
        }
    }
    if ($files === []) {
        throw new InvalidArgumentException('使える Markdown・画像がありませんでした(.md と PNG・JPEG・GIF・WebP を使います)。');
    }
    while (true) {
        $first = null;
        foreach (array_keys($files) as $path) {
            $slash = strpos($path, '/');
            $top = $slash === false ? null : substr($path, 0, $slash);
            if ($top === null || ($first !== null && $first !== $top)) {
                $first = null;
                break;
            }
            $first = $top;
        }
        if ($first === null || $first . '/' === KM_MD_EN_DIR) {
            break;
        }
        $stripped = [];
        foreach ($files as $path => $bytes) {
            $stripped[substr($path, strlen($first) + 1)] = $bytes;
        }
        $files = $stripped;
    }
    ksort($files, SORT_STRING);

    return ['files' => $files, 'skipped' => $skipped];
}

/**
 * 見せる側のパス(/md/<slug>[/<ワークスペースのパス>])を分ける。だめなら null。**純粋関数**
 * 段 22-3 からフォルダつき。各段は %デコードしてから確かめる(%2F・\・..・.・隠し・制御文字は断る)。md と画像だけ
 *
 * @return array{slug:string, path:string, slash:bool}|null path が '' なら入口
 */
function km_md_parse_path(string $path): ?array
{
    if (preg_match('#^/md/([^/]*)(?:(/)(.*))?$#s', $path, $m) !== 1 || !km_md_slug_valid($m[1])) {
        return null;
    }
    $slash = ($m[2] ?? '') === '/';
    $rest = $m[3] ?? '';
    if ($rest === '') {
        return ['slug' => $m[1], 'path' => '', 'slash' => $slash];
    }
    $segments = [];
    foreach (explode('/', $rest) as $raw) {
        $segment = rawurldecode($raw);
        if ($segment === '' || $segment === '..' || str_starts_with($segment, '.') || str_contains($segment, '/') || str_contains($segment, '\\')
            || preg_match('/[\x00-\x1F\x7F]/', $segment) === 1 || preg_match('//u', $segment) !== 1) {
            return null;
        }
        $segments[] = $segment;
    }
    $clean = implode('/', $segments);
    if (count($segments) > KM_HTML_DEPTH_MAX || mb_strlen($clean) > KM_HTML_PATH_MAX || (!km_md_is_md_path($clean) && !km_md_is_image_path($clean))) {
        return null;
    }

    return ['slug' => $m[1], 'path' => $clean, 'slash' => true];
}

/** ?lang= → 'ja' か 'en'(既定は日本語)。**純粋関数** @param array<mixed> $query */
function km_md_lang(array $query): string
{
    return ($query['lang'] ?? null) === 'en' ? 'en' : 'ja';
}

/** 記事の URL(html のオリジン)。**純粋関数** */
function km_md_url(string $htmlOrigin, string $slug, string $lang = 'ja'): string
{
    return rtrim($htmlOrigin, '/') . '/md/' . $slug . '/' . ($lang === 'en' ? '?lang=en' : '');
}

/**
 * ページが変わったかの印(開いている画面の live.js が見比べる)。そのページの HTML・題・言葉・公開範囲・切り替えの先・
 * 更新時刻・描き方の版から作る。**純粋関数**
 *
 * @param array<string, mixed> $page km_md_view_page に渡すもの(段 22 の記事の行でもよい)
 */
function km_md_rev(array $page): string
{
    return substr(hash('sha256', (string) json_encode([
        (string) ($page['title'] ?? ''), (string) ($page['titleEn'] ?? ''), (string) ($page['visibility'] ?? ''),
        (string) ($page['html'] ?? ''), $page['htmlEn'] ?? null, (string) ($page['updatedAt'] ?? ''), (int) ($page['renderVersion'] ?? 0),
        $page['switch'] ?? null, (string) ($page['lang'] ?? ''), (bool) ($page['fallback'] ?? false),
    ], JSON_UNESCAPED_UNICODE)), 0, 16);
}

/** 自分のホスト(本体と html)。画像の絶対 URL をこの記事の画像に読み替える・外のリンクの判定に使う @return list<string> */
function km_md_self_hosts(): array
{
    $hosts = [];
    foreach ([km_site_origin(), km_site_html_origin()] as $origin) {
        $host = parse_url($origin, PHP_URL_HOST);
        if (is_string($host) && $host !== '') {
            $hosts[] = strtolower($host);
        }
    }

    return array_values(array_unique($hosts));
}

/**
 * $_FILES の複数の形(name[]…)を 1 つずつの形に並べ直す。何も選んでいないものは除く。**純粋関数**
 *
 * @return list<array{name:string, tmp_name:string, error:int, size:int}>
 */
function km_md_files_list(mixed $files): array
{
    if (!is_array($files) || !isset($files['name'])) {
        return [];
    }
    $list = [];
    $names = is_array($files['name']) ? $files['name'] : [$files['name']];
    foreach (array_keys($names) as $key) {
        $pick = static fn (string $field): mixed => is_array($files[$field] ?? null) ? ($files[$field][$key] ?? null) : ($files[$field] ?? null);
        $error = (int) $pick('error');
        if ($error === UPLOAD_ERR_NO_FILE) {
            continue;
        }
        $list[] = ['name' => (string) $pick('name'), 'tmp_name' => (string) $pick('tmp_name'), 'error' => $error, 'size' => (int) $pick('size')];
    }

    return $list;
}

// ---------------------------------------------------------------------------
// 読む
// ---------------------------------------------------------------------------

/** @return array<string, mixed> */
function km_md_row_out(array $row): array
{
    $notes = json_decode((string) ($row['render_notes'] ?? ''), true);

    return [
        'id' => (int) $row['id'],
        'publicId' => (string) $row['public_id'],
        'slug' => (string) $row['slug'],
        'title' => (string) $row['title'],
        'titleEn' => ($row['title_en'] ?? null) === null ? '' : (string) $row['title_en'],
        'visibility' => in_array($row['visibility'], KM_MD_VISIBILITIES, true) ? (string) $row['visibility'] : 'signed_in',
        'softBreaks' => (int) $row['soft_breaks'] === 1,
        'source' => (string) ($row['source'] ?? ''),
        'sourceEn' => isset($row['source_en']) ? (string) $row['source_en'] : null,
        'html' => (string) ($row['html'] ?? ''),
        'htmlEn' => isset($row['html_en']) ? (string) $row['html_en'] : null,
        'renderVersion' => (int) ($row['render_version'] ?? 0),
        'renderNotes' => is_array($notes) ? array_values(array_filter($notes, 'is_string')) : [],
        'entry' => (string) ($row['entry'] ?? ''),
        'layoutVersion' => (int) ($row['layout_version'] ?? 0),
        'createdBy' => (string) ($row['created_by'] ?? ''),
        'updatedBy' => (string) ($row['updated_by'] ?? ''),
        'createdAt' => (string) $row['created_at'],
        'updatedAt' => (string) $row['updated_at'],
    ];
}

function km_md_find_by_slug(PDO $pdo, string $slug): ?array
{
    if (!km_md_slug_valid($slug)) {
        return null;
    }
    km_md_ensure_tables($pdo);
    $statement = $pdo->prepare('SELECT * FROM km_md_articles WHERE slug = ?');
    $statement->execute([$slug]);
    $row = $statement->fetch(PDO::FETCH_ASSOC);

    return is_array($row) ? km_md_row_out($row) : null;
}

function km_md_find(PDO $pdo, int $id): ?array
{
    km_md_ensure_tables($pdo);
    $statement = $pdo->prepare('SELECT * FROM km_md_articles WHERE id = ?');
    $statement->execute([$id]);
    $row = $statement->fetch(PDO::FETCH_ASSOC);

    return is_array($row) ? km_md_row_out($row) : null;
}

/** 一覧(本文は読まない)。まだ移していない記事は、ここで移す。ページ・画像の数と大きさ・メモのあるページの数つき @return list<array<string, mixed>> */
function km_md_list(PDO $pdo): array
{
    km_md_ensure_tables($pdo);
    $old = $pdo->prepare('SELECT id FROM km_md_articles WHERE layout_version < ?');
    $old->execute([KM_MD_LAYOUT_VERSION]);
    foreach ($old->fetchAll(PDO::FETCH_COLUMN) as $id) {
        $article = km_md_find($pdo, (int) $id);
        if ($article !== null) {
            km_md_ws_ready($pdo, $article);
        }
    }
    $rows = $pdo->query(
        "SELECT a.id, a.public_id, a.slug, a.title, a.title_en, a.visibility, a.soft_breaks, a.render_version, a.render_notes, a.entry, a.layout_version,
                a.created_by, a.updated_by, a.created_at, a.updated_at,
                COALESCE(SUM(f.kind = 'md'), 0) AS pages,
                COALESCE(SUM(f.kind = 'md' AND f.path LIKE 'en/%'), 0) AS en_pages,
                COALESCE(SUM(f.kind = 'image'), 0) AS image_count,
                COALESCE(SUM(CASE WHEN f.kind = 'image' THEN f.bytes ELSE 0 END), 0) AS image_bytes,
                COALESCE(SUM(f.bytes), 0) AS total_bytes,
                COALESCE(SUM(f.kind = 'md' AND f.notes IS NOT NULL AND f.notes <> '[]'), 0) AS pages_with_notes
           FROM km_md_articles a LEFT JOIN km_md_files f ON f.article_id = a.id
          GROUP BY a.id ORDER BY a.updated_at DESC, a.id DESC"
    )->fetchAll(PDO::FETCH_ASSOC);
    $out = [];
    foreach ($rows as $row) {
        $item = km_md_row_out($row + ['source' => '', 'html' => '']);
        $item['pages'] = (int) $row['pages'];
        $item['hasEn'] = (int) $row['en_pages'] > 0;
        $item['imageCount'] = (int) $row['image_count'];
        $item['imageBytes'] = (int) $row['image_bytes'];
        $item['totalBytes'] = (int) $row['total_bytes'];
        $item['pagesWithNotes'] = (int) $row['pages_with_notes'];
        $out[] = $item;
    }

    return $out;
}

/** ワークスペースの 1 行を外へ出す形に */
function km_md_ws_row_out(array $r): array
{
    $notes = json_decode((string) ($r['notes'] ?? ''), true);
    $out = [
        'path' => (string) $r['path'],
        'kind' => (string) $r['kind'] === 'image' ? 'image' : 'md',
        'sha256' => (string) $r['sha256'],
        'bytes' => (int) $r['bytes'],
        'mime' => $r['mime'] === null ? null : (string) $r['mime'],
        'width' => $r['width'] === null ? null : (int) $r['width'],
        'height' => $r['height'] === null ? null : (int) $r['height'],
        'notes' => is_array($notes) ? array_values(array_filter($notes, 'is_string')) : [],
        'renderVersion' => (int) $r['render_version'],
        'updatedBy' => (string) ($r['updated_by'] ?? ''),
        'updatedAt' => (string) $r['updated_at'],
    ];
    if (array_key_exists('source', $r)) {
        $out['source'] = $r['source'] === null ? '' : (string) $r['source'];
        $out['html'] = $r['html'] === null ? '' : (string) $r['html'];
    }

    return $out;
}

/**
 * ワークスペースのファイルの一覧(パスの順)。本文と HTML は読まない(大きいので km_md_ws_row で 1 つずつ)
 *
 * @return array<string, array<string, mixed>> パス → 行
 */
function km_md_ws_rows(PDO $pdo, int $articleId): array
{
    km_md_ensure_tables($pdo);
    $statement = $pdo->prepare('SELECT path, kind, sha256, bytes, mime, width, height, notes, render_version, updated_by, updated_at FROM km_md_files WHERE article_id = ? ORDER BY path');
    $statement->execute([$articleId]);
    $out = [];
    foreach ($statement->fetchAll(PDO::FETCH_ASSOC) as $r) {
        $out[(string) $r['path']] = km_md_ws_row_out($r);
    }

    return $out;
}

/** 1 つのファイル(本文と HTML つき) */
function km_md_ws_row(PDO $pdo, int $articleId, string $path): ?array
{
    km_md_ensure_tables($pdo);
    $statement = $pdo->prepare('SELECT * FROM km_md_files WHERE article_id = ? AND path = ?');
    $statement->execute([$articleId, $path]);
    $r = $statement->fetch(PDO::FETCH_ASSOC);

    return is_array($r) ? km_md_ws_row_out($r) : null;
}

/** 入口のパス(決められなければ null) */
function km_md_ws_entry(array $article, array $rows): ?string
{
    return km_md_pick_entry(array_keys($rows), (string) ($article['entry'] ?? ''));
}

/** 描くときに渡すファイルの表(パス → 種類・大きさ・中身の印) @return array<string, array{kind:string, w:?int, h:?int, v:string}> */
function km_md_ws_files_ctx(array $rows): array
{
    $files = [];
    foreach ($rows as $path => $row) {
        $files[$path] = ['kind' => $row['kind'], 'w' => $row['width'], 'h' => $row['height'], 'v' => substr((string) $row['sha256'], 0, 12)];
    }

    return $files;
}

/** 段 22 の画像の一覧の形(名前 = パス)。/code/ の段 22-2 の口と管理画面が使う */
function km_md_images(PDO $pdo, int $articleId): array
{
    $out = [];
    foreach (km_md_ws_rows($pdo, $articleId) as $row) {
        if ($row['kind'] === 'image') {
            $out[] = ['name' => $row['path'], 'sha256' => $row['sha256'], 'mime' => (string) $row['mime'], 'bytes' => $row['bytes'],
                'width' => $row['width'], 'height' => $row['height'], 'createdAt' => $row['updatedAt']];
        }
    }

    return $out;
}

function km_md_image_find(PDO $pdo, int $articleId, string $name): ?array
{
    foreach (km_md_images($pdo, $articleId) as $image) {
        if ($image['name'] === $name) {
            return $image;
        }
    }

    return null;
}

/** 画像のファイル(置き場の中・sha256 の名前だけ) */
function km_md_image_file(array $article, string $sha256): string
{
    if (preg_match('/^[0-9a-f]{64}$/', $sha256) !== 1) {
        throw new InvalidArgumentException('画像の名前が違います。');
    }

    return km_md_dir((string) $article['publicId']) . '/' . $sha256;
}

// ---------------------------------------------------------------------------
// ワークスペースへ移す・描く(段 22-3)
// ---------------------------------------------------------------------------

/**
 * 段 22 の 1 ファイルの記事を、ワークスペースへ移す(1 回だけ。2 人が同時に開いても、行を押さえるので 1 回)。
 * source → README.md・source_en → en/README.md・km_md_images → 根の同じ名前。古い列と表は残す(戻せるように)。移したら描き直す
 */
function km_md_ws_ready(PDO $pdo, array $article): array
{
    if ((int) ($article['layoutVersion'] ?? 0) >= KM_MD_LAYOUT_VERSION) {
        return $article;
    }
    km_md_ensure_tables($pdo);
    $id = (int) $article['id'];
    $pdo->beginTransaction();
    try {
        $statement = $pdo->prepare('SELECT layout_version, source, source_en, updated_by FROM km_md_articles WHERE id = ? FOR UPDATE');
        $statement->execute([$id]);
        $row = $statement->fetch(PDO::FETCH_ASSOC);
        if (is_array($row) && (int) $row['layout_version'] < KM_MD_LAYOUT_VERSION) {
            $insert = $pdo->prepare(
                'INSERT IGNORE INTO km_md_files (article_id, path, kind, sha256, bytes, mime, width, height, source, html, notes, render_version, updated_by, updated_at)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, 0, ?, NOW())'
            );
            $by = $row['updated_by'] === null ? null : (string) $row['updated_by'];
            foreach (['README.md' => $row['source'], 'en/README.md' => $row['source_en']] as $path => $source) {
                if ($source !== null && ($path === 'README.md' || trim((string) $source) !== '')) {
                    $source = (string) $source;
                    $insert->execute([$id, $path, 'md', hash('sha256', $source), strlen($source), null, null, null, $source, $by]);
                }
            }
            $images = $pdo->prepare('SELECT name, sha256, mime, bytes, width, height FROM km_md_images WHERE article_id = ?');
            $images->execute([$id]);
            foreach ($images->fetchAll(PDO::FETCH_ASSOC) as $image) {
                $insert->execute([$id, (string) $image['name'], 'image', (string) $image['sha256'], (int) $image['bytes'], (string) $image['mime'],
                    $image['width'] === null ? null : (int) $image['width'], $image['height'] === null ? null : (int) $image['height'], null, $by]);
            }
            $pdo->prepare('UPDATE km_md_articles SET layout_version = ? WHERE id = ?')->execute([KM_MD_LAYOUT_VERSION, $id]);
        }
        $pdo->commit();
    } catch (Throwable $exception) {
        if ($pdo->inTransaction()) {
            $pdo->rollBack();
        }
        throw $exception;
    }
    $article = km_md_find($pdo, $id) ?? $article;
    if (km_md_render_available()) {
        km_md_ws_render($pdo, $article);
    }

    return $article;
}

/**
 * ワークスペースの md を描いて DB に置く。$only を渡せばそのパスだけ(本文だけ変えたとき)、null なら全部
 * (ファイルを足した・消した・名前を変えた・画像を変えた・入口や設定を変えた = リンク先の有り無しや URL が変わる)
 *
 * @param list<string>|null $only
 */
function km_md_ws_render(PDO $pdo, array $article, ?array $only = null): void
{
    if (!km_md_render_available()) {
        throw new RuntimeException('Markdown を描く部品(composer の league/commonmark)が入っていません。配備で composer install を流してください。');
    }
    $rows = km_md_ws_rows($pdo, (int) $article['id']);
    $ctx = [
        'slug' => (string) $article['slug'],
        'path' => '',
        'entry' => km_md_ws_entry($article, $rows),
        'files' => km_md_ws_files_ctx($rows),
    ];
    $hosts = km_md_self_hosts();
    $update = $pdo->prepare('UPDATE km_md_files SET html = ?, notes = ?, render_version = ? WHERE article_id = ? AND path = ?');
    foreach ($rows as $path => $row) {
        if ($row['kind'] !== 'md' || ($only !== null && !in_array($path, $only, true))) {
            continue;
        }
        // 本文は 1 つずつ読む(300 ページ × 1MB を一度に持たない)
        $full = km_md_ws_row($pdo, (int) $article['id'], $path);
        if ($full === null) {
            continue;
        }
        $result = km_md_render((string) $full['source'], km_md_is_en_path($path) ? 'en' : 'ja', [], (bool) $article['softBreaks'], $hosts, ['path' => $path] + $ctx);
        $update->execute([$result['html'], json_encode(array_slice($result['notes'], 0, 50), JSON_UNESCAPED_UNICODE), KM_MD_RENDER_VERSION, (int) $article['id'], $path]);
    }
}

/** 記事の更新の時刻と人を進める(開いている画面と一覧の並びに効く) */
function km_md_ws_touch(PDO $pdo, array $article, ?string $by): void
{
    $pdo->prepare('UPDATE km_md_articles SET updated_by = ?, updated_at = NOW() WHERE id = ?')->execute([$by, (int) $article['id']]);
}

/**
 * 新しく置くパスを確かめる: パスの決まり(km_html_clean_path)・種類・ほかのファイルと大文字小文字だけ違わないか
 *
 * @param array<string, mixed> $rows いまのファイル
 */
function km_md_ws_clean_new_path(string $path, string $kind, array $rows): string
{
    $path = km_html_clean_path(str_replace('\\', '/', trim($path)));
    if (km_html_ignored_path($path)) {
        throw new InvalidArgumentException('隠しファイル(先頭が . の名前)は置けません(' . mb_substr($path, 0, 80) . ')。');
    }
    if ($kind === 'md' ? !km_md_is_md_path($path) : !km_md_is_image_path($path)) {
        throw new InvalidArgumentException($kind === 'md'
            ? 'Markdown の名前は .md か .markdown で終えてください(' . mb_substr($path, 0, 80) . ')。'
            : '画像の名前は、png・jpg・jpeg・gif・webp の拡張子で、最後の名前は ' . KM_MD_IMAGE_NAME_MAX . ' 字以内にしてください(' . mb_substr($path, 0, 80) . ')。');
    }
    foreach (array_keys($rows) as $other) {
        if ($other !== $path && mb_strtolower($other) === mb_strtolower($path)) {
            throw new InvalidArgumentException('大文字と小文字だけが違う同じ名前があります(' . mb_substr($other, 0, 80) . ')。');
        }
    }

    return $path;
}

/** 数と合計の上限(置いたあとの形で見る) */
function km_md_ws_check_limits(array $rows, string $path, int $bytes): void
{
    $count = count($rows) + (isset($rows[$path]) ? 0 : 1);
    $total = $bytes;
    foreach ($rows as $p => $row) {
        if ($p !== $path) {
            $total += (int) $row['bytes'];
        }
    }
    if ($count > KM_MD_WS_FILES_MAX) {
        throw new InvalidArgumentException('1 つのワークスペースに置けるのは ' . KM_MD_WS_FILES_MAX . ' ファイルまでです。');
    }
    if ($total > KM_MD_WS_TOTAL_BYTES) {
        throw new InvalidArgumentException('1 つのワークスペースは合計 ' . intdiv(KM_MD_WS_TOTAL_BYTES, 1024 * 1024) . 'MB までです。');
    }
}

/**
 * 画像の中身を確かめる(拡張子だけを信じない)。@return array{mime:string, width:?int, height:?int}
 */
function km_md_ws_image_info(string $path, string $bytes): array
{
    if ($bytes === '' || strlen($bytes) > KM_MD_IMAGE_MAX_BYTES) {
        throw new InvalidArgumentException('画像は 1 枚 ' . intdiv(KM_MD_IMAGE_MAX_BYTES, 1024 * 1024) . 'MB までです(' . mb_substr($path, 0, 80) . ')。');
    }
    $info = @getimagesizefromstring($bytes);
    $detected = is_array($info) ? (string) ($info['mime'] ?? '') : '';
    $expected = KM_MD_IMAGE_TYPES[strtolower(substr($path, (int) strrpos($path, '.') + 1))] ?? '';
    if ($detected === '' || $detected !== $expected) {
        throw new InvalidArgumentException('画像の中身が拡張子と合いません(PNG・JPEG・GIF・WebP だけ): ' . mb_substr($path, 0, 80));
    }

    return ['mime' => $detected, 'width' => (int) ($info[0] ?? 0) ?: null, 'height' => (int) ($info[1] ?? 0) ?: null];
}

/** 画像の中身を置き場に書く(同じ中身があれば書かない。書きかけを見せないよう、別名で書いてから名前を変える) */
function km_md_ws_write_blob(array $article, string $sha256, string $bytes): void
{
    $dir = km_md_dir((string) $article['publicId']);
    if (!is_dir($dir) && !@mkdir($dir, 0755, true) && !is_dir($dir)) {
        throw new RuntimeException('置き場を作れませんでした。');
    }
    $target = km_md_image_file($article, $sha256);
    if (is_file($target)) {
        return;
    }
    $temp = $target . '.' . bin2hex(random_bytes(4)) . '.tmp';
    if (@file_put_contents($temp, $bytes) !== strlen($bytes) || !@rename($temp, $target)) {
        @unlink($temp);
        throw new RuntimeException('画像を置けませんでした(空きが足りないかもしれません)。');
    }
}

/**
 * md を 1 つ置く(新しく・差し替え)。同じ中身なら書かない。新しいファイルなら全ページ、差し替えならそのページだけ描き直す
 * ($render = false なら描かない = /code/ がまとめて送るとき。描き方の版 0 のまま残るので、見るときに描かれる)
 *
 * @return array{row:array<string, mixed>, changed:bool}
 */
function km_md_ws_put_md(PDO $pdo, array $article, string $path, string $source, ?string $by, bool $render = true): array
{
    $article = km_md_ws_ready($pdo, $article);
    $rows = km_md_ws_rows($pdo, (int) $article['id']);
    $path = km_md_ws_clean_new_path($path, 'md', $rows);
    $source = km_md_clean_source($source, true);
    $existing = $rows[$path] ?? null;
    if ($existing !== null && $existing['kind'] !== 'md') {
        throw new InvalidArgumentException('同じ名前の画像があります(' . mb_substr($path, 0, 80) . ')。');
    }
    $sha = hash('sha256', $source);
    if ($existing !== null && $existing['sha256'] === $sha) {
        return ['row' => km_md_ws_row($pdo, (int) $article['id'], $path) ?? $existing, 'changed' => false];
    }
    km_md_ws_check_limits($rows, $path, strlen($source));
    $pdo->prepare(
        "INSERT INTO km_md_files (article_id, path, kind, sha256, bytes, mime, width, height, source, html, notes, render_version, updated_by, updated_at)
         VALUES (?, ?, 'md', ?, ?, NULL, NULL, NULL, ?, NULL, NULL, 0, ?, NOW())
         ON DUPLICATE KEY UPDATE sha256 = VALUES(sha256), bytes = VALUES(bytes), source = VALUES(source), updated_by = VALUES(updated_by), updated_at = VALUES(updated_at)"
    )->execute([(int) $article['id'], $path, $sha, strlen($source), $source, $by]);
    km_md_ws_touch($pdo, $article, $by);
    if ($render) {
        km_md_ws_render($pdo, $article, $existing === null ? null : [$path]);
    } else {
        km_md_ws_mark_stale($pdo, $article);
    }

    return ['row' => km_md_ws_row($pdo, (int) $article['id'], $path) ?? [], 'changed' => true];
}

/**
 * 画像を 1 つ置く(新しく・差し替え)。同じ中身なら書かない。置いたら全ページを描き直す(?v= とリンク先が変わる)
 *
 * @return array{row:array<string, mixed>, changed:bool}
 */
function km_md_ws_put_image(PDO $pdo, array $article, string $path, string $bytes, ?string $by, bool $render = true): array
{
    $article = km_md_ws_ready($pdo, $article);
    $rows = km_md_ws_rows($pdo, (int) $article['id']);
    $path = km_md_ws_clean_new_path($path, 'image', $rows);
    $existing = $rows[$path] ?? null;
    if ($existing !== null && $existing['kind'] !== 'image') {
        throw new InvalidArgumentException('同じ名前の Markdown があります(' . mb_substr($path, 0, 80) . ')。');
    }
    $info = km_md_ws_image_info($path, $bytes);
    $sha = hash('sha256', $bytes);
    if ($existing !== null && $existing['sha256'] === $sha) {
        return ['row' => $existing, 'changed' => false];
    }
    km_md_ws_check_limits($rows, $path, strlen($bytes));
    km_md_ws_write_blob($article, $sha, $bytes);
    $pdo->prepare(
        "INSERT INTO km_md_files (article_id, path, kind, sha256, bytes, mime, width, height, source, html, notes, render_version, updated_by, updated_at)
         VALUES (?, ?, 'image', ?, ?, ?, ?, ?, NULL, NULL, NULL, 0, ?, NOW())
         ON DUPLICATE KEY UPDATE sha256 = VALUES(sha256), bytes = VALUES(bytes), mime = VALUES(mime), width = VALUES(width), height = VALUES(height),
                                 updated_by = VALUES(updated_by), updated_at = VALUES(updated_at)"
    )->execute([(int) $article['id'], $path, $sha, strlen($bytes), $info['mime'], $info['width'], $info['height'], $by]);
    if ($existing !== null) {
        km_md_prune_blob($pdo, $article, (string) $existing['sha256']);
    }
    km_md_ws_touch($pdo, $article, $by);
    $render ? km_md_ws_render($pdo, $article) : km_md_ws_mark_stale($pdo, $article);

    return ['row' => km_md_ws_row($pdo, (int) $article['id'], $path) ?? [], 'changed' => true];
}

/** 描き直しを後回しにした印(全ページの描き方の版を 0 に。見るとき・まとめて描くときに描かれる) */
function km_md_ws_mark_stale(PDO $pdo, array $article): void
{
    $pdo->prepare("UPDATE km_md_files SET render_version = 0 WHERE article_id = ? AND kind = 'md'")->execute([(int) $article['id']]);
}

/** ファイルを 1 つ消す。消したら全ページを描き直す(リンク先が無くなる)。無ければ false */
function km_md_ws_delete(PDO $pdo, array $article, string $path, ?string $by, bool $render = true): bool
{
    $article = km_md_ws_ready($pdo, $article);
    $row = km_md_ws_rows($pdo, (int) $article['id'])[$path] ?? null;
    if ($row === null) {
        return false;
    }
    $pdo->prepare('DELETE FROM km_md_files WHERE article_id = ? AND path = ?')->execute([(int) $article['id'], $path]);
    if ($row['kind'] === 'image') {
        km_md_prune_blob($pdo, $article, (string) $row['sha256']);
    }
    if ($article['entry'] === $path) {
        $pdo->prepare('UPDATE km_md_articles SET entry = NULL WHERE id = ?')->execute([(int) $article['id']]);
    }
    km_md_ws_touch($pdo, $article, $by);
    $article = km_md_find($pdo, (int) $article['id']) ?? $article;
    if (!$render) {
        km_md_ws_mark_stale($pdo, $article);
    } elseif (km_md_render_available()) {
        km_md_ws_render($pdo, $article);
    }

    return true;
}

/** ファイルの名前を変える(種類は変えない)。選んだ入口なら入口も追う。全ページを描き直す */
function km_md_ws_rename(PDO $pdo, array $article, string $from, string $to, ?string $by): string
{
    $article = km_md_ws_ready($pdo, $article);
    $rows = km_md_ws_rows($pdo, (int) $article['id']);
    $row = $rows[$from] ?? null;
    if ($row === null) {
        throw new InvalidArgumentException('そのファイルは見つかりません(' . mb_substr($from, 0, 80) . ')。');
    }
    unset($rows[$from]);
    $to = km_md_ws_clean_new_path($to, $row['kind'], $rows);
    if (isset($rows[$to])) {
        throw new InvalidArgumentException('その名前のファイルはもうあります(' . mb_substr($to, 0, 80) . ')。');
    }
    $pdo->prepare('UPDATE km_md_files SET path = ?, updated_by = ?, updated_at = NOW() WHERE article_id = ? AND path = ?')->execute([$to, $by, (int) $article['id'], $from]);
    if ($article['entry'] === $from) {
        $pdo->prepare('UPDATE km_md_articles SET entry = ? WHERE id = ?')->execute([$to, (int) $article['id']]);
    }
    km_md_ws_touch($pdo, $article, $by);
    km_md_ws_render($pdo, km_md_find($pdo, (int) $article['id']) ?? $article);

    return $to;
}

/** 入口を選ぶ('' なら自動に戻す)。en/ の下でない md だけ。全ページを描き直す(入口への URL が変わる) */
function km_md_ws_set_entry(PDO $pdo, array $article, string $entry, ?string $by): void
{
    $article = km_md_ws_ready($pdo, $article);
    $rows = km_md_ws_rows($pdo, (int) $article['id']);
    if ($entry !== '' && km_md_pick_entry(array_keys($rows), $entry) !== $entry) {
        throw new InvalidArgumentException('入口にできるのは、en/ の下でない Markdown だけです。');
    }
    $pdo->prepare('UPDATE km_md_articles SET entry = ? WHERE id = ?')->execute([$entry === '' ? null : $entry, (int) $article['id']]);
    km_md_ws_touch($pdo, $article, $by);
    km_md_ws_render($pdo, km_md_find($pdo, (int) $article['id']) ?? $article);
}

/**
 * ワークスペースを丸ごと差し替える(管理画面の ZIP・フォルダ)。先に全部を確かめてから書く(途中で断ると何も変わらない)。
 * 無くなったファイルは消す。選んだ入口が無くなれば自動に戻す。全ページを描き直す
 *
 * @param array<string, string> $files km_md_ws_normalize の files
 * @return array{added:int, updated:int, removed:int, unchanged:int}
 */
function km_md_ws_replace(PDO $pdo, array $article, array $files, ?string $by): array
{
    $article = km_md_ws_ready($pdo, $article);
    $rows = km_md_ws_rows($pdo, (int) $article['id']);
    $total = 0;
    $prepared = [];
    foreach ($files as $path => $bytes) {
        if (km_md_is_md_path($path)) {
            $source = km_md_clean_source($bytes, true);
            $prepared[$path] = ['kind' => 'md', 'source' => $source, 'sha' => hash('sha256', $source), 'bytes' => strlen($source)];
        } else {
            $info = km_md_ws_image_info($path, $bytes);
            $prepared[$path] = ['kind' => 'image', 'info' => $info, 'sha' => hash('sha256', $bytes), 'bytes' => strlen($bytes)];
        }
        $total += $prepared[$path]['bytes'];
    }
    if (count($prepared) > KM_MD_WS_FILES_MAX || $total > KM_MD_WS_TOTAL_BYTES) {
        throw new InvalidArgumentException('1 つのワークスペースは ' . KM_MD_WS_FILES_MAX . ' ファイル・合計 ' . intdiv(KM_MD_WS_TOTAL_BYTES, 1024 * 1024) . 'MB までです。');
    }
    foreach ($prepared as $path => $item) {
        if ($item['kind'] === 'image' && ($rows[$path]['sha256'] ?? '') !== $item['sha']) {
            km_md_ws_write_blob($article, $item['sha'], $files[$path]);
        }
    }

    $counts = ['added' => 0, 'updated' => 0, 'removed' => 0, 'unchanged' => 0];
    $pruned = [];
    $pdo->beginTransaction();
    try {
        $delete = $pdo->prepare('DELETE FROM km_md_files WHERE article_id = ? AND path = ?');
        foreach ($rows as $path => $row) {
            if (!isset($prepared[$path]) || $prepared[$path]['kind'] !== $row['kind']) {
                $delete->execute([(int) $article['id'], $path]);
                if ($row['kind'] === 'image') {
                    $pruned[] = (string) $row['sha256'];
                }
                if (!isset($prepared[$path])) {
                    $counts['removed']++;
                }
                unset($rows[$path]);
            }
        }
        $upsert = $pdo->prepare(
            'INSERT INTO km_md_files (article_id, path, kind, sha256, bytes, mime, width, height, source, html, notes, render_version, updated_by, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, 0, ?, NOW())
             ON DUPLICATE KEY UPDATE kind = VALUES(kind), sha256 = VALUES(sha256), bytes = VALUES(bytes), mime = VALUES(mime), width = VALUES(width),
                                     height = VALUES(height), source = VALUES(source), updated_by = VALUES(updated_by), updated_at = VALUES(updated_at)'
        );
        foreach ($prepared as $path => $item) {
            $old = $rows[$path] ?? null;
            if ($old !== null && $old['sha256'] === $item['sha']) {
                $counts['unchanged']++;
                continue;
            }
            $counts[$old === null ? 'added' : 'updated']++;
            if ($old !== null && $old['kind'] === 'image') {
                $pruned[] = (string) $old['sha256'];
            }
            $upsert->execute($item['kind'] === 'md'
                ? [(int) $article['id'], $path, 'md', $item['sha'], $item['bytes'], null, null, null, $item['source'], $by]
                : [(int) $article['id'], $path, 'image', $item['sha'], $item['bytes'], $item['info']['mime'], $item['info']['width'], $item['info']['height'], null, $by]);
        }
        if ($article['entry'] !== '' && !isset($prepared[$article['entry']])) {
            $pdo->prepare('UPDATE km_md_articles SET entry = NULL WHERE id = ?')->execute([(int) $article['id']]);
        }
        $pdo->prepare('UPDATE km_md_articles SET updated_by = ?, updated_at = NOW() WHERE id = ?')->execute([$by, (int) $article['id']]);
        $pdo->commit();
    } catch (Throwable $exception) {
        if ($pdo->inTransaction()) {
            $pdo->rollBack();
        }
        throw $exception;
    }
    foreach (array_unique($pruned) as $sha) {
        km_md_prune_blob($pdo, $article, $sha);
    }
    km_md_ws_render($pdo, km_md_find($pdo, (int) $article['id']) ?? $article);

    return $counts;
}

/**
 * ワークスペースを作る(段 22-3。管理画面の ZIP・フォルダ、/code/ の結び付け)。題が空なら入口の最初の見出し、無ければ slug
 *
 * @param array<string, string> $files km_md_ws_normalize の files(空でもよい = /code/ があとから置く)
 */
function km_md_ws_create(PDO $pdo, string $slug, string $title, string $titleEn, string $visibility, bool $softBreaks, array $files, ?string $by): array
{
    km_md_ensure_tables($pdo);
    $slug = strtolower(trim($slug));
    if (!km_md_slug_valid($slug)) {
        throw new InvalidArgumentException('URL の名前(slug)は、英小文字・数字・ハイフンで 64 字まで(両端はハイフン以外)にしてください。');
    }
    if (km_md_find_by_slug($pdo, $slug) !== null) {
        throw new InvalidArgumentException('その URL の名前(slug)はもう使われています。');
    }
    if (!in_array($visibility, KM_MD_VISIBILITIES, true)) {
        throw new InvalidArgumentException('公開範囲が違います。');
    }
    $title = km_md_clean_title($title);
    $titleEn = km_md_clean_title($titleEn);
    $publicId = bin2hex(random_bytes(12));
    $pdo->prepare(
        "INSERT INTO km_md_articles (public_id, slug, title, title_en, visibility, soft_breaks, source, source_en, html, html_en, render_version, render_notes, entry, layout_version,
                                     created_by, updated_by, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, '', NULL, '', NULL, 0, NULL, NULL, ?, ?, ?, NOW(), NOW())"
    )->execute([$publicId, $slug, $title !== '' ? $title : $slug, $titleEn !== '' ? $titleEn : null, $visibility, $softBreaks ? 1 : 0, KM_MD_LAYOUT_VERSION, $by, $by]);
    $article = km_md_find($pdo, (int) $pdo->lastInsertId());
    if ($article === null) {
        throw new RuntimeException('ワークスペースを作れませんでした。');
    }
    try {
        if ($files !== []) {
            km_md_ws_replace($pdo, $article, $files, $by);
        }
    } catch (Throwable $exception) {
        // 中身で断ったら、作りかけの行を残さない
        km_md_delete($pdo, $article);
        throw $exception;
    }
    if ($title === '' || $titleEn === '') {
        km_md_ws_default_titles($pdo, km_md_find($pdo, (int) $article['id']) ?? $article, $title === '', $titleEn === '');
    }

    return km_md_find($pdo, (int) $article['id']) ?? $article;
}

/** 題が空のとき、入口(と英語の入口)の最初の見出しにする */
function km_md_ws_default_titles(PDO $pdo, array $article, bool $ja, bool $en): void
{
    $rows = km_md_ws_rows($pdo, (int) $article['id']);
    $entry = km_md_ws_entry($article, $rows);
    if ($entry === null) {
        return;
    }
    foreach (['title' => [$ja, $entry], 'title_en' => [$en, KM_MD_EN_DIR . $entry]] as $column => [$wanted, $path]) {
        $row = $wanted ? km_md_ws_row($pdo, (int) $article['id'], $path) : null;
        $heading = $row !== null ? mb_substr(km_md_first_heading((string) $row['source']), 0, KM_MD_TITLE_MAX) : '';
        if ($heading !== '') {
            $pdo->prepare("UPDATE km_md_articles SET {$column} = ? WHERE id = ?")->execute([$heading, (int) $article['id']]);
        }
    }
}

// ---------------------------------------------------------------------------
// 段 22 の口(名前を残し、中身はワークスペースへ)
// ---------------------------------------------------------------------------

/** 記事を描き直す(段 22 の呼び方)。移していなければ移す */
function km_md_render_article(PDO $pdo, array $article): array
{
    $article = km_md_ws_ready($pdo, $article);
    km_md_ws_render($pdo, $article);

    return km_md_find($pdo, (int) $article['id']) ?? $article;
}

/**
 * 記事を作る(段 22 の呼び方: 日本語の本文 1 つ+英語の本文)。中身は README.md と en/README.md のワークスペースになる
 *
 * @param array{slug:string, title:string, titleEn:string, visibility:string, softBreaks:bool, source:string, sourceEn:?string} $input
 */
function km_md_create(PDO $pdo, array $input, ?string $by): array
{
    $files = ['README.md' => km_md_clean_source($input['source'])];
    if ($input['sourceEn'] !== null) {
        $files['en/README.md'] = km_md_clean_source($input['sourceEn']);
    }

    return km_md_ws_create($pdo, (string) $input['slug'], (string) $input['title'], (string) $input['titleEn'], (string) $input['visibility'], (bool) $input['softBreaks'], $files, $by);
}

/** 段 22 の「日本語・英語の本文」のパス(入口と en/入口。入口が無ければ README.md) */
function km_md_ws_lang_path(PDO $pdo, array $article, string $lang): string
{
    $entry = km_md_ws_entry($article, km_md_ws_rows($pdo, (int) $article['id'])) ?? 'README.md';

    return $lang === 'en' ? KM_MD_EN_DIR . $entry : $entry;
}

/** 本文の差し替え(段 22 の呼び方)。英語は null で外す */
function km_md_save_source(PDO $pdo, array $article, string $lang, ?string $source, ?string $by): array
{
    $article = km_md_ws_ready($pdo, $article);
    $path = km_md_ws_lang_path($pdo, $article, $lang);
    if ($source === null) {
        if ($lang !== 'en') {
            throw new InvalidArgumentException('日本語の Markdown は外せません(記事ごと消してください)。');
        }
        km_md_ws_delete($pdo, $article, $path, $by);
    } else {
        km_md_ws_put_md($pdo, $article, $path, km_md_clean_source($source), $by);
        if ($lang === 'en' && (string) $article['titleEn'] === '') {
            km_md_ws_default_titles($pdo, $article, false, true);
        }
    }

    return km_md_find($pdo, (int) $article['id']) ?? $article;
}

/** 題・公開範囲・改行の扱い */
function km_md_save_settings(PDO $pdo, array $article, string $title, string $titleEn, string $visibility, bool $softBreaks, ?string $by): array
{
    if (!in_array($visibility, KM_MD_VISIBILITIES, true)) {
        throw new InvalidArgumentException('公開範囲が違います。');
    }
    $title = km_md_clean_title($title);
    if ($title === '') {
        throw new InvalidArgumentException('題を入れてください。');
    }
    $titleEn = km_md_clean_title($titleEn);
    $pdo->prepare('UPDATE km_md_articles SET title = ?, title_en = ?, visibility = ?, soft_breaks = ?, updated_by = ?, updated_at = NOW() WHERE id = ?')
        ->execute([$title, $titleEn !== '' ? $titleEn : null, $visibility, $softBreaks ? 1 : 0, $by, (int) $article['id']]);

    return km_md_render_article($pdo, km_md_find($pdo, (int) $article['id']) ?? $article);
}

/** 1 枚の画像を根に置く(段 22 の呼び方。同じ名前は差し替え)。置いた名前を返す */
function km_md_image_store(PDO $pdo, array $article, array $file, ?string $by): string
{
    $error = (int) ($file['error'] ?? UPLOAD_ERR_NO_FILE);
    if ($error === UPLOAD_ERR_INI_SIZE || $error === UPLOAD_ERR_FORM_SIZE) {
        throw new InvalidArgumentException('画像が大きすぎます(1 枚 ' . intdiv(KM_MD_IMAGE_MAX_BYTES, 1024 * 1024) . 'MB まで)。');
    }
    if ($error !== UPLOAD_ERR_OK) {
        throw new InvalidArgumentException('画像を受け取れませんでした(コード ' . $error . ')。');
    }
    $tmp = (string) ($file['tmp_name'] ?? '');
    if ($tmp === '' || !is_uploaded_file($tmp)) {
        throw new RuntimeException('上げたファイルを確かめられませんでした。');
    }
    $name = km_md_clean_image_name(km_md_upload_basename((string) ($file['name'] ?? '')));
    if ($name === null) {
        throw new InvalidArgumentException('画像の名前は、png・jpg・jpeg・gif・webp の拡張子で、' . KM_MD_IMAGE_NAME_MAX . ' 字以内(先頭の . と / \\ は不可)にしてください: ' . mb_substr((string) ($file['name'] ?? ''), 0, 60));
    }
    if ((int) filesize($tmp) > KM_MD_IMAGE_MAX_BYTES) {
        throw new InvalidArgumentException('画像は 1 枚 ' . intdiv(KM_MD_IMAGE_MAX_BYTES, 1024 * 1024) . 'MB までです: ' . $name);
    }
    km_md_ws_put_image($pdo, $article, $name, (string) file_get_contents($tmp), $by);

    return $name;
}

/** 画像を消す(段 22 の呼び方) */
function km_md_image_delete(PDO $pdo, array $article, string $name, ?string $by): bool
{
    return km_md_ws_delete($pdo, $article, $name, $by);
}

/** どのファイルからも使われなくなった中身を消す(段 22 の画像の表が持っているものは残す = 戻せるように) */
function km_md_prune_blob(PDO $pdo, array $article, string $sha256): void
{
    $files = $pdo->prepare("SELECT COUNT(*) FROM km_md_files WHERE article_id = ? AND sha256 = ? AND kind = 'image'");
    $files->execute([(int) $article['id'], $sha256]);
    $legacy = $pdo->prepare('SELECT COUNT(*) FROM km_md_images WHERE article_id = ? AND sha256 = ?');
    $legacy->execute([(int) $article['id'], $sha256]);
    if ((int) $files->fetchColumn() === 0 && (int) $legacy->fetchColumn() === 0) {
        @unlink(km_md_image_file($article, $sha256));
    }
}

/** 記事を消す(ファイルの行・段 22 の画像の行・置き場も) */
function km_md_delete(PDO $pdo, array $article): void
{
    $pdo->prepare('DELETE FROM km_md_files WHERE article_id = ?')->execute([(int) $article['id']]);
    $pdo->prepare('DELETE FROM km_md_images WHERE article_id = ?')->execute([(int) $article['id']]);
    $pdo->prepare('DELETE FROM km_md_articles WHERE id = ?')->execute([(int) $article['id']]);
    $dir = km_md_dir((string) $article['publicId']);
    foreach (glob($dir . '/*') ?: [] as $file) {
        if (is_file($file) && !is_link($file)) {
            @unlink($file);
        }
    }
    @rmdir($dir);
}
