<?php

declare(strict_types=1);

/**
 * Markdown の記事の入口(本体側。段 22。2026-11-25)。**サインインした人だけの記事**を html.<本体> で見せるための札を作る。
 *
 *   https://<本体>/md.php?d=<slug>[&lang=en][&p=<ページのパス>]
 *   (p は段 22-3 のワークスペースの奥のページ。入口なら付けない)
 *
 * 1. 公開の記事なら、そのまま html.<本体>/md/<slug>/ へ。
 * 2. サインインしていなければサインインへ(戻り先は /md.php。slug はセッションに置く = sign-in.php の return はクエリを受けない)。
 * 3. 止められたアカウント・テスト用アカウント(展示の PC)は断る(確かめられなければ断る)。
 * 4. 札(60 秒・1 回限り・持ち主 = Logto の sub)を作り、**この本体のページから** html.<本体>/auth?t=… へ移る
 *    (meta refresh とリンク。/auth は本体から開いたときだけ受ける = km_html_auth_request_allowed。303 で直に送らない)。
 * 5. 同じ記事の札を 10 秒以内に続けて作ったら、Cookie を受け付けていないかもしれないので自動では移らない(輪を止める)。
 */

require __DIR__ . '/logto-client.php'; // $client。セッションもここで始まる
require_once __DIR__ . '/lib/db.php';
require_once __DIR__ . '/lib/html-host.php';
require_once __DIR__ . '/lib/md-articles.php';
require_once __DIR__ . '/lib/csp.php';

const KM_MD_ENTRY_LOOP_SECONDS = 10;

/** 本体側の小さなページ。$go があれば meta refresh でそこへ移る */
function km_md_entry_page(string $lang, string $title, string $bodyHtml, int $status = 200, ?string $go = null): never
{
    http_response_code($status);
    header('Content-Type: text/html; charset=utf-8');
    header('Cache-Control: no-store');
    // /auth が「本体から開いた」と分かるように、オリジンだけを送る
    header('Referrer-Policy: strict-origin');
    header('X-Robots-Tag: noindex, nofollow');
    $nonce = km_csp_nonce();
    header("Content-Security-Policy: default-src 'none'; style-src 'nonce-{$nonce}'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'");
    $e = static fn (string $s): string => htmlspecialchars($s, ENT_QUOTES | ENT_SUBSTITUTE, 'UTF-8');
    $refresh = $go !== null ? '<meta http-equiv="refresh" content="0;url=' . $e($go) . '">' : '';
    echo '<!DOCTYPE html><html lang="' . ($lang === 'en' ? 'en' : 'ja') . '"><head><meta charset="UTF-8">'
        . '<meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex">' . $refresh
        . '<title>' . $e($title) . '</title>'
        . '<style nonce="' . $e($nonce) . '">body{font-family:system-ui,sans-serif;max-width:40rem;margin:3rem auto;padding:0 1rem;line-height:1.8;color:#1f2937;background:#fff}'
        . 'a{color:#2563eb}@media (prefers-color-scheme:dark){body{color:#e5e7eb;background:#111827}a{color:#93c5fd}}</style>'
        . '</head><body><h1>' . $e($title) . '</h1>' . $bodyHtml . '</body></html>';
    exit;
}

$e = static fn (string $s): string => htmlspecialchars($s, ENT_QUOTES | ENT_SUBSTITUTE, 'UTF-8');

// 行き先(slug と言葉)。サインインを挟むのでセッションに置く
if (isset($_GET['d']) && is_string($_GET['d'])) {
    $_SESSION['km_md_pending'] = ['slug' => $_GET['d'], 'lang' => km_md_lang($_GET), 'path' => is_string($_GET['p'] ?? null) ? $_GET['p'] : ''];
}
$pending = is_array($_SESSION['km_md_pending'] ?? null) ? $_SESSION['km_md_pending'] : [];
$slug = is_string($pending['slug'] ?? null) ? $pending['slug'] : '';
$lang = ($pending['lang'] ?? 'ja') === 'en' ? 'en' : 'ja';
// 奥のページ(段 22-3)。見せる側と同じ確かめに通らなければ入口にする
$pagePath = is_string($pending['path'] ?? null) ? $pending['path'] : '';
$pageRoute = $pagePath === '' ? null : km_md_parse_path('/md/' . $slug . '/' . implode('/', array_map('rawurlencode', explode('/', $pagePath))));
$pagePath = $pageRoute !== null && km_md_is_md_path($pageRoute['path']) ? $pageRoute['path'] : '';
$target = '/md/' . $slug . '/' . ($pagePath !== '' ? implode('/', array_map('rawurlencode', explode('/', $pagePath))) : ($lang === 'en' ? '?lang=en' : ''));
$t = static fn (string $ja, string $en): string => $lang === 'en' ? $en : $ja;
$pageTitle = $t('記事を開く', 'Open the article');

if (!km_md_slug_valid($slug)) {
    km_md_entry_page($lang, $pageTitle, '<p>' . $e($t('記事が見つかりません。', 'The article was not found.')) . '</p>', 404);
}

try {
    $pdo = km_db();
    $article = km_md_find_by_slug($pdo, $slug);
} catch (Throwable $exception) {
    error_log('md.php: ' . $exception->getMessage());
    km_md_entry_page($lang, $pageTitle, '<p>' . $e($t('いま記事を開けません。少し待ってから開き直してください。', 'The article cannot be opened right now. Please try again later.')) . '</p>', 503);
}
if ($article === null) {
    unset($_SESSION['km_md_pending']);
    km_md_entry_page($lang, $pageTitle, '<p>' . $e($t('記事が見つかりません。', 'The article was not found.')) . '</p>', 404);
}
$articleUrl = rtrim(km_site_html_origin(), '/') . $target;
if ($article['visibility'] === 'public') {
    unset($_SESSION['km_md_pending']);
    header('Cache-Control: no-store');
    header('Location: ' . $articleUrl, true, 302);
    exit;
}

$claims = null;
try {
    $claims = $client->isAuthenticated() ? $client->kmFreshIdTokenClaims() : null;
} catch (Throwable $exception) {
    error_log('md.php: sign-in state unreadable: ' . $exception->getMessage());
}
if ($claims === null) {
    header('Cache-Control: no-store');
    header('Location: /sign-in.php?mode=signIn&return=' . rawurlencode('/md.php'), true, 302);
    exit;
}
$sub = (string) ($claims->sub ?? '');

// 止められた人・テスト用アカウント(展示の PC)には出さない
try {
    require_once __DIR__ . '/lib/logto-management.php';
    if ($sub === '' || km_logto_user_is_suspended($sub)) {
        km_md_entry_page($lang, $pageTitle, '<p>' . $e($t('このアカウントは止められています。', 'This account is suspended.')) . '</p>', 403);
    }
} catch (Throwable $exception) {
    error_log('md.php: suspension check failed: ' . $exception->getMessage());
    km_md_entry_page($lang, $pageTitle, '<p>' . $e($t('アカウントの状態を確かめられませんでした。少し待ってから開き直してください。', 'Your account could not be checked. Please try again later.')) . '</p>', 503);
}
require_once __DIR__ . '/lib/test-mode.php';
if (km_test_account_is_marked($pdo, $sub)) {
    km_md_entry_page($lang, $pageTitle, '<p>' . $e($t('テスト用アカウントでは、この記事は見られません。', 'This article is not available to test accounts.')) . '</p>', 403);
}

// 輪を止める: 同じ記事の札を 10 秒以内に続けて作っていたら、自動では移らない
$recent = is_array($_SESSION['km_md_ticket_at'] ?? null) ? $_SESSION['km_md_ticket_at'] : [];
$looping = isset($recent[$slug]) && is_int($recent[$slug]) && time() - $recent[$slug] < KM_MD_ENTRY_LOOP_SECONDS;
$recent[$slug] = time();
$_SESSION['km_md_ticket_at'] = array_slice($recent, -20, null, true);
unset($_SESSION['km_md_pending']);

try {
    $ticket = km_html_ticket_issue($pdo, 'owner', $sub, $target);
} catch (Throwable $exception) {
    error_log('md.php: ticket failed: ' . $exception->getMessage());
    km_md_entry_page($lang, $pageTitle, '<p>' . $e($t('いま記事を開けません。少し待ってから開き直してください。', 'The article cannot be opened right now. Please try again later.')) . '</p>', 503);
}
$go = rtrim(km_site_html_origin(), '/') . '/auth?t=' . $ticket;
$link = '<p><a href="' . $e($go) . '">' . $e($t('記事を開く', 'Open the article')) . '</a></p>';
if ($looping) {
    km_md_entry_page($lang, $pageTitle,
        '<p>' . $e($t('記事を開けませんでした。ブラウザが Cookie を受け付けていないかもしれません。下のリンクから開いてください(1 分以内)。',
            'The article could not be opened. Your browser may be blocking cookies. Please use the link below (within 1 minute).')) . '</p>' . $link);
}
km_md_entry_page($lang, $pageTitle, '<p>' . $e($t('記事へ移ります。自動で移らないときは、下のリンクを押してください。', 'Opening the article. If nothing happens, use the link below.')) . '</p>' . $link, 200, $go);
