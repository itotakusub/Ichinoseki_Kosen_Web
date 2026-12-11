<?php

declare(strict_types=1);

/**
 * Markdown の記事の**見せる側**(段 22。2026-11-25)。html.<本体> の html-view.php が /md/ と /_md/ をここへ渡す。
 *
 * 段 22-3(2026-11-25)から、記事はワークスペース(複数の md と画像。lib/md-articles.php)。URL はファイルの本当のパス:
 *   /md/<slug>                    → /md/<slug>/ へ 308
 *   /md/<slug>/[?lang=en]         入口のページ(英語は en/<入口>。無ければ日本語にして一言)。入口が決まらなければページの一覧
 *   /md/<slug>/<パス>.md          そのページ(入口と en/<入口> は上の URL へ 308。?lang=en で英語版があれば en/ へ 302)
 *   /md/<slug>/<パス>.png など    画像(段 22 の /md/<slug>/1.png は根の画像としてそのまま)
 *   /_md/github-markdown-5.9.0.css・/_md/page.css  見た目
 *   /_md/live-2.js(と前の名前 live-1.js)  開いている画面を描き直す台本(段 22-2。/code/ で書くと数秒で変わる)
 *   /_md/rev/<slug>[/<パス>][?lang=en]     ページが変わったかの印 {"rev": "…"}(no-store。見てよいかは記事と同じ)
 *
 * **本体のサインイン・セッションは読まない**(html-view.php と同じ)。サインインした人だけの記事は、本体の md.php が作った
 * 札で置いた印(__Host-KMHV。持ち主 = Logto の sub)を見る。印が無ければ本体の md.php へ送る(奥のページならそのパスも)。
 * 止められた人は、記事と画像を返すたびに断る(km_logto_user_is_suspended。60 秒覚える)。
 */

require_once __DIR__ . '/html-host.php';
require_once __DIR__ . '/md-articles.php';

/** 見た目の CSS(と live.js)を返す */
function km_md_view_send_css(string $file, bool $immutable, string $type = 'text/css'): never
{
    if (!is_file($file)) {
        km_html_view_not_found();
    }
    header('Content-Type: ' . $type . '; charset=utf-8');
    header('X-Content-Type-Options: nosniff');
    header("Content-Security-Policy: default-src 'none'");
    header('Cache-Control: ' . ($immutable ? 'public, max-age=31536000, immutable' : 'public, max-age=3600'));
    header('X-Robots-Tag: noindex, nofollow');
    if (($_SERVER['REQUEST_METHOD'] ?? 'GET') !== 'HEAD') {
        readfile($file);
    }
    exit;
}

/** 頭書き(記事と画像に共通) */
function km_md_view_common_headers(bool $public): void
{
    header('X-Content-Type-Options: nosniff');
    header('Referrer-Policy: no-referrer');
    header('X-Robots-Tag: noindex, nofollow');
    // サインインだけのものは共有のキャッシュ(Cloudflare)に置かせない
    header('Vary: Cookie');
    if (!$public) {
        header('Cache-Control: private, no-cache');
    }
}

/** ETag が合えば 304 で終わる */
function km_md_view_etag(string $etag): void
{
    header('ETag: ' . $etag);
    if (trim((string) ($_SERVER['HTTP_IF_NONE_MATCH'] ?? '')) === $etag) {
        http_response_code(304);
        exit;
    }
}

/** 断る画面(サインインの印はあるが止められている など) */
function km_md_view_refuse(int $status, string $message): never
{
    http_response_code($status);
    header('Content-Type: text/html; charset=utf-8');
    header('Cache-Control: no-store');
    header("Content-Security-Policy: default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'");
    header('X-Robots-Tag: noindex, nofollow');
    echo '<!DOCTYPE html><html lang="ja"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>見られません</title>'
        . '<style>body{font-family:system-ui,sans-serif;max-width:40rem;margin:3rem auto;padding:0 1rem;line-height:1.8;color:#1f2937}</style></head><body>'
        . '<h1>見られません</h1><p>' . htmlspecialchars($message, ENT_QUOTES | ENT_SUBSTITUTE, 'UTF-8') . '</p></body></html>';
    exit;
}

/**
 * この記事を見てよいか。誰でもの記事は 'ok'。サインインだけの記事は、印 → 止められていないか、の順で
 * 'ok'・'sign-in'(印が無い)・'suspended'・'unknown'(確かめられない)。記事・画像・変化の印(rev)で同じものを使う
 */
function km_md_view_access(PDO $pdo, array $article): string
{
    if ($article['visibility'] === 'public') {
        return 'ok';
    }
    $viewer = km_html_viewer_find($pdo, (string) ($_COOKIE[KM_HTML_VIEWER_COOKIE] ?? ''));
    if ($viewer === null || $viewer['owner'] === null) {
        return 'sign-in';
    }
    try {
        require_once __DIR__ . '/logto-management.php';
        $suspended = km_logto_user_is_suspended($viewer['owner']);
    } catch (Throwable $exception) {
        error_log('md-view.php suspended check failed: ' . $exception->getMessage());

        return 'unknown';
    }

    return $suspended ? 'suspended' : 'ok';
}

/** ワークスペースのパス → URL の段(%エンコード)。**純粋関数** */
function km_md_view_encode_path(string $path): string
{
    return implode('/', array_map('rawurlencode', explode('/', $path)));
}

/** そのページの変化の印の道(live.js が聞く)。**純粋関数** */
function km_md_view_rev_url(string $slug, string $path, string $lang): string
{
    return KM_MD_REV_PREFIX . $slug . '/' . ($path === '' ? ($lang === 'en' ? '?lang=en' : '') : km_md_view_encode_path($path));
}

/**
 * 入口が決まらないとき(README.md・index.md が無く、md が 2 つ以上)に出すページの一覧の HTML。**純粋関数**
 *
 * @param list<string> $paths en/ の下でない md のパス
 */
function km_md_view_index_html(string $slug, array $paths): string
{
    $e = static fn (string $s): string => htmlspecialchars($s, ENT_QUOTES | ENT_SUBSTITUTE, 'UTF-8');
    if ($paths === []) {
        return '<p>まだページがありません。</p>';
    }
    $items = '';
    foreach ($paths as $path) {
        $items .= '<li><a href="' . $e(km_md_ws_url($slug, $path)) . '">' . $e($path) . '</a></li>';
    }

    return '<ul>' . $items . '</ul>';
}

/**
 * 1 つの要求で何を見せるかを決める(段 22-3)。記事は移したあとのもの(km_md_ws_ready)。
 *   ['kind' => 'page', 'page' => km_md_view_page に渡すもの]・['kind' => 'image', 'row' => 行]・['kind' => 'redirect', 'to' => 道, 'status' => 308|302]・['kind' => 'none']
 *
 * @return array<string, mixed>
 */
function km_md_view_resolve(PDO $pdo, array $article, string $path, string $lang): array
{
    $id = (int) $article['id'];
    $slug = (string) $article['slug'];
    $rows = km_md_ws_rows($pdo, $id);
    $entry = km_md_ws_entry($article, $rows);
    $fallback = false;

    if ($path !== '') {
        $row = $rows[$path] ?? null;
        if ($row === null) {
            return ['kind' => 'none'];
        }
        if ($row['kind'] === 'image') {
            return ['kind' => 'image', 'row' => $row];
        }
        if ($entry !== null && ($path === $entry || $path === KM_MD_EN_DIR . $entry)) {
            // 入口は段 22 と同じ短い URL にそろえる
            return ['kind' => 'redirect', 'to' => km_md_ws_url($slug, $path, $entry), 'status' => 308];
        }
        if ($lang === 'en' && !km_md_is_en_path($path) && isset($rows[KM_MD_EN_DIR . $path])) {
            return ['kind' => 'redirect', 'to' => km_md_ws_url($slug, KM_MD_EN_DIR . $path, $entry), 'status' => 302];
        }
        $show = $path;
    } elseif ($entry === null) {
        $pages = array_values(array_filter(array_keys($rows), static fn (string $p): bool => km_md_is_md_path($p) && !km_md_is_en_path($p)));

        return ['kind' => 'page', 'page' => [
            'slug' => $slug, 'lang' => 'ja', 'title' => (string) $article['title'], 'titleEn' => '', 'visibility' => (string) $article['visibility'],
            'html' => km_md_view_index_html($slug, $pages), 'updatedAt' => (string) $article['updatedAt'], 'renderVersion' => KM_MD_RENDER_VERSION,
            'switch' => null, 'fallback' => false, 'revUrl' => km_md_view_rev_url($slug, '', $lang),
        ]];
    } elseif ($lang === 'en' && isset($rows[KM_MD_EN_DIR . $entry]) && $rows[KM_MD_EN_DIR . $entry]['kind'] === 'md') {
        $show = KM_MD_EN_DIR . $entry;
    } else {
        $show = $entry;
        $fallback = $lang === 'en';
    }

    if ((int) $rows[$show]['renderVersion'] < KM_MD_RENDER_VERSION && km_md_render_available()) {
        km_md_ws_render($pdo, $article);
    }
    $row = km_md_ws_row($pdo, $id, $show);
    if ($row === null) {
        return ['kind' => 'none'];
    }
    $pageLang = km_md_is_en_path($show) ? 'en' : 'ja';
    if ($show === $entry) {
        $title = (string) $article['title'];
    } elseif ($entry !== null && $show === KM_MD_EN_DIR . $entry) {
        $title = (string) $article['titleEn'] !== '' ? (string) $article['titleEn'] : (string) $article['title'];
    } else {
        // 奥のページ: そのページの最初の見出し(無ければファイルの名前)・ワークスペースの題
        $heading = km_md_first_heading((string) $row['source']);
        if ($heading === '') {
            $heading = (string) preg_replace('/\.(md|markdown)$/i', '', km_md_upload_basename($show));
        }
        $base = $pageLang === 'en' && (string) $article['titleEn'] !== '' ? (string) $article['titleEn'] : (string) $article['title'];
        $title = mb_substr($heading, 0, KM_MD_TITLE_MAX) . ' · ' . $base;
    }
    $other = km_md_counterpart($show);
    $switch = null;
    if (($rows[$other]['kind'] ?? '') === 'md') {
        $ja = $pageLang === 'ja' ? $show : $other;
        $switch = ['ja' => km_md_ws_url($slug, $ja, $entry), 'en' => km_md_ws_url($slug, KM_MD_EN_DIR . $ja, $entry)];
    }

    return ['kind' => 'page', 'page' => [
        'slug' => $slug, 'lang' => $pageLang, 'title' => $title, 'titleEn' => '', 'visibility' => (string) $article['visibility'],
        'html' => (string) $row['html'], 'updatedAt' => (string) $row['updatedAt'], 'renderVersion' => (int) $row['renderVersion'],
        'switch' => $switch, 'fallback' => $fallback, 'revUrl' => km_md_view_rev_url($slug, $path, $lang),
    ]];
}

/**
 * 変化の印 /_md/rev/<slug>[/<パス>](live.js が数秒〜1 分ごとに聞く)。**本文は返さない。** 見てよくなければ本文なしの 403・404。
 * nginx は html の帯(km_api)と別の km_md_rev で数える(学校の網で、開いている画面の問い合わせがページの読み込みを押し出さないように)
 *
 * @param array<mixed> $query
 */
function km_md_view_rev(string $rest, array $query): never
{
    header('Cache-Control: no-store');
    header('X-Content-Type-Options: nosniff');
    header('X-Robots-Tag: noindex, nofollow');
    header("Content-Security-Policy: default-src 'none'");
    header('Referrer-Policy: no-referrer');
    // 段 22-2 の live-1.js は /_md/rev/<slug>(斜線なし)を聞く = 入口
    $route = km_md_parse_path('/md/' . $rest);
    if ($route === null) {
        km_html_view_not_found();
    }
    try {
        $pdo = km_db();
        $article = km_md_find_by_slug($pdo, $route['slug']);
        if ($article === null) {
            km_html_view_not_found();
        }
        $access = km_md_view_access($pdo, $article);
        if ($access !== 'ok') {
            http_response_code($access === 'unknown' ? 503 : 403);
            exit;
        }
        $resolved = km_md_view_resolve($pdo, km_md_ws_ready($pdo, $article), $route['path'], km_md_lang($query));
    } catch (Throwable $exception) {
        error_log('md-view.php rev: ' . $exception->getMessage());
        http_response_code(503);
        exit;
    }
    if ($resolved['kind'] !== 'page') {
        // 消された・入口が変わった など。開き直せば分かる
        km_html_view_not_found();
    }
    header('Content-Type: application/json; charset=utf-8');
    echo json_encode(['rev' => km_md_rev($resolved['page'])]);
    exit;
}

/**
 * 見せる側の入口。$uriPath は /md/… か /_md/…
 *
 * @param array<mixed> $query
 */
function km_md_view_main(string $uriPath, array $query, string $appOrigin): never
{
    if ($uriPath === KM_MD_CSS_PATH) {
        km_md_view_send_css(__DIR__ . '/../vendor-web/github-markdown-css-5.9.0/github-markdown.css', true);
    }
    if ($uriPath === KM_MD_PAGE_CSS_PATH) {
        km_md_view_send_css(__DIR__ . '/../html-host/md-page.css', false);
    }
    if ($uriPath === KM_MD_LIVE_JS_PATH || in_array($uriPath, KM_MD_LIVE_JS_OLD_PATHS, true)) {
        km_md_view_send_css(__DIR__ . '/../html-host/md-live.js', false, 'text/javascript');
    }
    if (str_starts_with($uriPath, KM_MD_REV_PREFIX)) {
        km_md_view_rev(substr($uriPath, strlen(KM_MD_REV_PREFIX)), $query);
    }
    $route = km_md_parse_path($uriPath);
    if ($route === null) {
        km_html_view_not_found();
    }
    $lang = km_md_lang($query);
    if (!$route['slash']) {
        header('Cache-Control: no-store');
        header('Location: /md/' . $route['slug'] . '/' . ($lang === 'en' ? '?lang=en' : ''), true, 308);
        exit;
    }
    $path = $route['path'];

    try {
        $pdo = km_db();
        $article = km_md_find_by_slug($pdo, $route['slug']);
        if ($article === null) {
            km_html_view_not_found();
        }
        $public = $article['visibility'] === 'public';
        $access = km_md_view_access($pdo, $article);
        if ($access === 'sign-in') {
            if ($path !== '' && !km_md_is_md_path($path)) {
                km_html_view_not_found();
            }
            header('Cache-Control: no-store');
            header('Referrer-Policy: no-referrer');
            header('Location: ' . $appOrigin . '/md.php?d=' . rawurlencode($route['slug']) . ($lang === 'en' ? '&lang=en' : '')
                . ($path !== '' ? '&p=' . rawurlencode($path) : ''), true, 302);
            exit;
        }
        if ($access === 'unknown') {
            km_md_view_refuse(503, 'いまアカウントを確かめられません。しばらくしてから開き直してください。');
        }
        if ($access === 'suspended') {
            km_md_view_refuse(403, 'このアカウントは止められています。');
        }
        $resolved = km_md_view_resolve($pdo, km_md_ws_ready($pdo, $article), $path, $lang);
    } catch (Throwable $exception) {
        error_log('md-view.php: ' . $exception->getMessage());
        http_response_code(503);
        header('Cache-Control: no-store');
        exit;
    }

    if ($resolved['kind'] === 'none') {
        km_html_view_not_found();
    }
    if ($resolved['kind'] === 'redirect') {
        header('Cache-Control: no-store');
        header('Location: ' . $resolved['to'], true, (int) $resolved['status']);
        exit;
    }
    if ($resolved['kind'] === 'image') {
        $image = $resolved['row'];
        $file = km_md_image_file($article, (string) $image['sha256']);
        if (!is_file($file)) {
            km_html_view_not_found();
        }
        km_md_view_common_headers($public);
        header('Content-Type: ' . (string) $image['mime']);
        header("Content-Security-Policy: default-src 'none'");
        if ($public) {
            header('Cache-Control: public, max-age=300');
        }
        km_md_view_etag('"' . $image['sha256'] . '"');
        header('Content-Length: ' . (string) filesize($file));
        if (($_SERVER['REQUEST_METHOD'] ?? 'GET') !== 'HEAD') {
            readfile($file);
        }
        exit;
    }

    $page = km_md_view_page($resolved['page']);
    km_md_view_common_headers($public);
    header('Content-Type: text/html; charset=utf-8');
    header('Content-Security-Policy: ' . KM_MD_PAGE_CSP);
    if ($public) {
        header('Cache-Control: public, max-age=60');
    }
    km_md_view_etag('"' . hash('sha256', $page) . '"');
    if (($_SERVER['REQUEST_METHOD'] ?? 'GET') !== 'HEAD') {
        echo $page;
    }
    exit;
}

/**
 * 記事のページ。**純粋関数**(km_md_view_resolve が決めたものだけで決まる)。
 * 台本は自分の live.js 1 本だけ(段 22-2)。変化の印は meta km-md-rev に置き、live.js が data-rev-url と見比べる
 *
 * @param array{slug:string, lang:string, title:string, html:string, updatedAt:string, switch:?array{ja:string, en:string}, fallback:bool, revUrl:string} $page
 */
function km_md_view_page(array $page): string
{
    $e = static fn (string $s): string => htmlspecialchars($s, ENT_QUOTES | ENT_SUBSTITUTE, 'UTF-8');
    $pageLang = $page['lang'] === 'en' ? 'en' : 'ja';

    $switch = '';
    if (is_array($page['switch'] ?? null)) {
        $switch = '<nav class="km-md-lang" aria-label="Language">'
            . ($pageLang === 'en' ? '<a href="' . $e($page['switch']['ja']) . '" lang="ja" hreflang="ja">日本語</a>' : '<span aria-current="true" lang="ja">日本語</span>')
            . '<span aria-hidden="true">/</span>'
            . ($pageLang === 'en' ? '<span aria-current="true" lang="en">English</span>' : '<a href="' . $e($page['switch']['en']) . '" lang="en" hreflang="en">English</a>')
            . '</nav>';
    }
    $fallback = !empty($page['fallback'])
        ? '<p class="km-md-fallback" lang="en">This article is available in Japanese only.</p>'
        : '';
    $updatedLabel = $pageLang === 'en' ? 'Updated' : '更新';
    $updated = substr((string) $page['updatedAt'], 0, 10);

    return '<!DOCTYPE html>' . "\n"
        . '<html lang="' . $pageLang . '"><head><meta charset="UTF-8">'
        . '<meta name="viewport" content="width=device-width, initial-scale=1">'
        . '<meta name="robots" content="noindex, nofollow"><meta name="referrer" content="no-referrer">'
        . '<meta name="color-scheme" content="light dark">'
        . '<title>' . $e((string) $page['title']) . '</title>'
        . '<meta name="km-md-rev" content="' . $e(km_md_rev($page)) . '" data-slug="' . $e((string) $page['slug']) . '" data-rev-url="' . $e((string) $page['revUrl']) . '">'
        . '<link rel="stylesheet" href="' . KM_MD_CSS_PATH . '"><link rel="stylesheet" href="' . KM_MD_PAGE_CSS_PATH . '">'
        . '<script src="' . KM_MD_LIVE_JS_PATH . '" defer></script>'
        . '</head><body><div class="km-md-page">'
        . $switch . $fallback
        . '<article class="markdown-body">' . "\n" . (string) $page['html'] . "\n" . '</article>'
        . '<footer class="km-md-foot">' . $updatedLabel . ' ' . $e($updated) . '</footer>'
        . '</div></body></html>' . "\n";
}
