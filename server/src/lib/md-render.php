<?php

declare(strict_types=1);

/**
 * Markdown の記事を HTML にする(段 22。2026-11-25。見せるのは html.<本体>/md/<slug>/ = lib/md-view.php)。
 *
 * **サーバーで描く**(league/commonmark。見せる側のページは台本なしの CSP にできる)。
 *   - 生の HTML はエスケープ(html_input: escape)・危ないリンクは落とす(allow_unsafe_links: false)。
 *     さらにリンクは http・https・mailto・相対・# だけを残す(ほかは文字だけにする)
 *   - GFM(表・タスク・自動リンク・取り消し線)・脚注・外のリンクは rel="noopener noreferrer nofollow"・見出しに id
 *   - コールアウト(`> [!NOTE]` など。GitHub の alerts・Obsidian の書き方)は自前の小さな仕組みで
 *     `.markdown-alert`(github-markdown-css の見た目)にする。題は記事の言葉(日本語・英語)で出す
 *   - タスクリストに github-markdown-css のクラスを付ける
 *   - 画像は**記事に上げた画像だけ**を出す(相対の名前に書き換える)。外の画像・見つからない画像は出さず、
 *     メモに残して管理画面に見せる
 *
 * **版は利用者の決め**(2026-11-25): 公開から 2 週間たった 2.10.7。2.10.8(DoS の直し)は 2026-12-08 以降に上げる。
 * それまでの守り: 上げるのは管理者だけ・md は 1MB まで・入れ子と区切りの上限。
 */

use League\CommonMark\Environment\Environment;
use League\CommonMark\Event\DocumentParsedEvent;
use League\CommonMark\Extension\CommonMark\CommonMarkCoreExtension;
use League\CommonMark\Extension\CommonMark\Node\Block\BlockQuote;
use League\CommonMark\Extension\CommonMark\Node\Inline\Image;
use League\CommonMark\Extension\CommonMark\Node\Inline\Link;
use League\CommonMark\Extension\CommonMark\Renderer\Block\BlockQuoteRenderer;
use League\CommonMark\Extension\ExternalLink\ExternalLinkExtension;
use League\CommonMark\Extension\Footnote\FootnoteExtension;
use League\CommonMark\Extension\GithubFlavoredMarkdownExtension;
use League\CommonMark\Extension\HeadingPermalink\HeadingPermalinkExtension;
use League\CommonMark\Extension\TaskList\TaskListItemMarker;
use League\CommonMark\MarkdownConverter;
use League\CommonMark\Node\Block\Paragraph;
use League\CommonMark\Node\Inline\Newline;
use League\CommonMark\Node\Inline\Text;
use League\CommonMark\Node\Node;

/** 描き方を変えたら上げる(古い版で描いた記事は、見るときに描き直す) */
const KM_MD_RENDER_VERSION = 3; // 2: 画像の src に ?v=(中身の印。段 22-2)・3: ワークスペースの中のリンクと画像を解く(段 22-3。どちらも 2026-11-25)

/** コールアウトの種類(GitHub の 5 つ) */
const KM_MD_ALERT_TYPES = ['note', 'tip', 'important', 'warning', 'caution'];

/** Obsidian の別名 → GitHub の 5 つ */
const KM_MD_ALERT_ALIASES = [
    'info' => 'note', 'todo' => 'note', 'abstract' => 'note', 'summary' => 'note', 'tldr' => 'note',
    'example' => 'note', 'quote' => 'note', 'cite' => 'note',
    'hint' => 'tip', 'success' => 'tip', 'check' => 'tip', 'done' => 'tip',
    'question' => 'important', 'help' => 'important', 'faq' => 'important',
    'attention' => 'warning',
    'failure' => 'caution', 'fail' => 'caution', 'missing' => 'caution', 'danger' => 'caution', 'error' => 'caution', 'bug' => 'caution',
];

/** コールアウトの題(題を書かなかったとき)。利用者の指示「日本語・英語両方対応」 */
const KM_MD_ALERT_TITLES = [
    'ja' => ['note' => 'メモ', 'tip' => 'ヒント', 'important' => '重要', 'warning' => '注意', 'caution' => '警告'],
    'en' => ['note' => 'Note', 'tip' => 'Tip', 'important' => 'Important', 'warning' => 'Warning', 'caution' => 'Caution'],
];

/** コールアウトのアイコン(@primer/octicons 19.42.0・MIT。vendor-web/github-markdown-css-5.9.0/NOTICE.md) */
const KM_MD_ALERT_ICONS = [
    'note' => 'M0 8a8 8 0 1 1 16 0A8 8 0 0 1 0 8Zm8-6.5a6.5 6.5 0 1 0 0 13 6.5 6.5 0 0 0 0-13ZM6.5 7.75A.75.75 0 0 1 7.25 7h1a.75.75 0 0 1 .75.75v2.75h.25a.75.75 0 0 1 0 1.5h-2a.75.75 0 0 1 0-1.5h.25v-2h-.25a.75.75 0 0 1-.75-.75ZM8 6a1 1 0 1 1 0-2 1 1 0 0 1 0 2Z',
    'tip' => 'M8 1.5c-2.363 0-4 1.69-4 3.75 0 .984.424 1.625.984 2.304l.214.253c.223.264.47.556.673.848.284.411.537.896.621 1.49a.75.75 0 0 1-1.484.211c-.04-.282-.163-.547-.37-.847a8.456 8.456 0 0 0-.542-.68c-.084-.1-.173-.205-.268-.32C3.201 7.75 2.5 6.766 2.5 5.25 2.5 2.31 4.863 0 8 0s5.5 2.31 5.5 5.25c0 1.516-.701 2.5-1.328 3.259-.095.115-.184.22-.268.319-.207.245-.383.453-.541.681-.208.3-.33.565-.37.847a.751.751 0 0 1-1.485-.212c.084-.593.337-1.078.621-1.489.203-.292.45-.584.673-.848.075-.088.147-.173.213-.253.561-.679.985-1.32.985-2.304 0-2.06-1.637-3.75-4-3.75ZM5.75 12h4.5a.75.75 0 0 1 0 1.5h-4.5a.75.75 0 0 1 0-1.5ZM6 15.25a.75.75 0 0 1 .75-.75h2.5a.75.75 0 0 1 0 1.5h-2.5a.75.75 0 0 1-.75-.75Z',
    'important' => 'M0 1.75C0 .784.784 0 1.75 0h12.5C15.216 0 16 .784 16 1.75v9.5A1.75 1.75 0 0 1 14.25 13H8.06l-2.573 2.573A1.458 1.458 0 0 1 3 14.543V13H1.75A1.75 1.75 0 0 1 0 11.25Zm1.75-.25a.25.25 0 0 0-.25.25v9.5c0 .138.112.25.25.25h2a.75.75 0 0 1 .75.75v2.19l2.72-2.72a.749.749 0 0 1 .53-.22h6.5a.25.25 0 0 0 .25-.25v-9.5a.25.25 0 0 0-.25-.25Zm7 2.25v2.5a.75.75 0 0 1-1.5 0v-2.5a.75.75 0 0 1 1.5 0ZM9 9a1 1 0 1 1-2 0 1 1 0 0 1 2 0Z',
    'warning' => 'M6.457 1.047c.659-1.234 2.427-1.234 3.086 0l6.082 11.378A1.75 1.75 0 0 1 14.082 15H1.918a1.75 1.75 0 0 1-1.543-2.575Zm1.763.707a.25.25 0 0 0-.44 0L1.698 13.132a.25.25 0 0 0 .22.368h12.164a.25.25 0 0 0 .22-.368Zm.53 3.996v2.5a.75.75 0 0 1-1.5 0v-2.5a.75.75 0 0 1 1.5 0ZM9 11a1 1 0 1 1-2 0 1 1 0 0 1 2 0Z',
    'caution' => 'M4.47.22A.749.749 0 0 1 5 0h6c.199 0 .389.079.53.22l4.25 4.25c.141.14.22.331.22.53v6a.749.749 0 0 1-.22.53l-4.25 4.25A.749.749 0 0 1 11 16H5a.749.749 0 0 1-.53-.22L.22 11.53A.749.749 0 0 1 0 11V5c0-.199.079-.389.22-.53Zm.84 1.28L1.5 5.31v5.38l3.81 3.81h5.38l3.81-3.81V5.31L10.69 1.5ZM8 4a.75.75 0 0 1 .75.75v3.5a.75.75 0 0 1-1.5 0v-3.5A.75.75 0 0 1 8 4Zm0 8a1 1 0 1 1 0-2 1 1 0 0 1 0 2Z',
];

/** commonmark が入っているか(配備先で composer をまだ流していないときは描かない) */
function km_md_render_available(): bool
{
    return is_file(__DIR__ . '/../vendor/league/commonmark/src/MarkdownConverter.php');
}

/** コールアウトの種類の名前 → GitHub の 5 つ(知らないものは null)。**純粋関数** */
function km_md_alert_type(string $name): ?string
{
    $name = strtolower($name);
    if (in_array($name, KM_MD_ALERT_TYPES, true)) {
        return $name;
    }

    return KM_MD_ALERT_ALIASES[$name] ?? null;
}

/**
 * 画像の URL → 記事の中の名前か、外のものか。**純粋関数**
 *   - 相対(`1.png`・`./1.png`・`attachments/1.png`)→ 最後の名前
 *   - 本体か html のホストの絶対 URL(`https://ito4.jp/P/1.png`)→ 最後の名前(同じ名前の画像があれば、それを出す)
 *   - ほか(外のホスト・data: など)→ external
 *
 * @param list<string> $selfHosts 小文字のホスト名(ポートなし)
 * @return array{kind:'local'|'external', name:string}
 */
function km_md_image_ref(string $url, array $selfHosts): array
{
    $url = trim($url);
    if (str_starts_with($url, '//')) {
        $url = 'https:' . $url;
    }
    $parts = parse_url($url);
    if ($parts === false) {
        return ['kind' => 'external', 'name' => ''];
    }
    if (isset($parts['scheme']) || isset($parts['host'])) {
        $scheme = strtolower((string) ($parts['scheme'] ?? ''));
        $host = strtolower((string) ($parts['host'] ?? ''));
        if (!in_array($scheme, ['http', 'https'], true) || !in_array($host, $selfHosts, true)) {
            return ['kind' => 'external', 'name' => ''];
        }
    }
    $path = str_replace('\\', '/', rawurldecode((string) ($parts['path'] ?? '')));
    $slash = strrpos($path, '/');

    return ['kind' => 'local', 'name' => $slash === false ? $path : substr($path, $slash + 1)];
}

/** リンクに残してよい URL か(http・https・mailto・相対・#)。**純粋関数** */
function km_md_link_allowed(string $url): bool
{
    $url = trim($url);
    if ($url === '' || str_starts_with($url, '#') || str_starts_with($url, '/') || str_starts_with($url, '?')) {
        return true;
    }
    if (preg_match('/^([A-Za-z][A-Za-z0-9+.-]*):/', $url, $m) !== 1) {
        return true; // 相対(./a.md など)
    }

    return in_array(strtolower($m[1]), ['http', 'https', 'mailto'], true);
}

/**
 * ワークスペースの中の相対の URL を、md のあるフォルダから解く(段 22-3)。外の URL・`/` で始まるもの・# だけ・
 * 根より上へ出るもの・使えない文字は null。**純粋関数**
 *
 * @return array{path:string, fragment:string}|null fragment は # を含む('' なら無し)
 */
function km_md_ws_resolve(string $fromPath, string $url): ?array
{
    $url = trim($url);
    if ($url === '' || str_starts_with($url, '#') || str_starts_with($url, '/') || str_starts_with($url, '?') || str_starts_with($url, '\\')
        || preg_match('/^[A-Za-z][A-Za-z0-9+.-]*:/', $url) === 1) {
        return null;
    }
    $fragment = '';
    $hash = strpos($url, '#');
    if ($hash !== false) {
        $fragment = substr($url, $hash);
        $url = substr($url, 0, $hash);
    }
    $query = strpos($url, '?');
    if ($query !== false) {
        $url = substr($url, 0, $query);
    }
    $url = str_replace('\\', '/', rawurldecode($url));
    if ($url === '' || preg_match('/[\x00-\x1F\x7F]/', $url) === 1 || preg_match('//u', $url) !== 1) {
        return null;
    }
    $parts = explode('/', $fromPath);
    array_pop($parts);
    foreach (explode('/', $url) as $segment) {
        if ($segment === '' || $segment === '.') {
            continue;
        }
        if ($segment === '..') {
            if ($parts === []) {
                return null;
            }
            array_pop($parts);
            continue;
        }
        $parts[] = $segment;
    }
    if ($parts === []) {
        return null;
    }

    return ['path' => implode('/', $parts), 'fragment' => $fragment];
}

/**
 * ワークスペースのページ・画像の URL(html のホストの中の絶対パス)。入口は /md/<slug>/、英語の入口は /md/<slug>/?lang=en
 * (段 22 の URL をそのまま使う)。**純粋関数**
 */
function km_md_ws_url(string $slug, string $path, ?string $entry = null): string
{
    if ($entry !== null && $entry !== '') {
        if ($path === $entry) {
            return '/md/' . $slug . '/';
        }
        if ($path === 'en/' . $entry) {
            return '/md/' . $slug . '/?lang=en';
        }
    }

    return '/md/' . $slug . '/' . implode('/', array_map('rawurlencode', explode('/', $path)));
}

/**
 * 画像の書き方 → ワークスペースの画像のパス。見つからなければ null。**純粋関数**
 *   1. 相対なら md のフォルダから解いたパス
 *   2. 無ければ、同じ名前の画像がワークスペースに 1 つだけあればそれ(Obsidian の「いちばん短いパス」・段 22 の平らな画像・本体の絶対 URL)
 *
 * @param array<string, array{kind:string}> $files パス → 種類
 */
function km_md_ws_find_image(string $fromPath, string $url, array $selfHosts, array $files): ?string
{
    $resolved = km_md_ws_resolve($fromPath, $url);
    if ($resolved !== null && ($files[$resolved['path']]['kind'] ?? '') === 'image') {
        return $resolved['path'];
    }
    $ref = km_md_image_ref($url, $selfHosts);
    if ($ref['kind'] !== 'local' || $ref['name'] === '') {
        return null;
    }
    $found = [];
    foreach ($files as $path => $file) {
        if (($file['kind'] ?? '') === 'image' && ($path === $ref['name'] || str_ends_with($path, '/' . $ref['name']))) {
            $found[] = $path;
        }
    }

    return count($found) === 1 ? $found[0] : null;
}

/** md の先頭の見出し(# …)。題を空にしたときの既定。無ければ ''。**純粋関数** */
function km_md_first_heading(string $source): string
{
    if (preg_match('/^#[ \t]+(.+?)[ \t#]*$/m', $source, $m) !== 1) {
        return '';
    }

    return trim(strip_tags($m[1]));
}

/**
 * Markdown → HTML。
 *
 * @param 'ja'|'en' $lang コールアウトの題の言葉
 * @param array<string, array{w:?int, h:?int, v?:string}> $images 記事に上げた画像(名前 → 大きさ・中身の印 v は src の ?v=)
 * @param list<string> $selfHosts 本体と html のホスト(小文字)
 * @param array{slug:string, path:string, entry:?string, files:array<string, array{kind:string, w?:?int, h?:?int, v?:string}>}|null $ws
 *        ワークスペースの中で描くとき(段 22-3)。リンクと画像をこのページの md のフォルダから解き、URL を /md/<slug>/… にする。
 *        渡すと $images は使わない
 * @return array{html:string, notes:list<string>} notes は管理画面に見せるメモ(見つからない画像・ページ・外の画像)
 */
function km_md_render(string $source, string $lang, array $images, bool $softBreaks, array $selfHosts, ?array $ws = null): array
{
    require_once __DIR__ . '/../vendor/autoload.php';
    // 描き分けのクラスは commonmark のインタフェースを使うので、部品を読んだあとに読む
    require_once __DIR__ . '/md-render-alert.php';
    $lang =$lang === 'en' ? 'en' : 'ja';

    $environment = new Environment([
        'html_input' => 'escape',
        'allow_unsafe_links' => false,
        'max_nesting_level' => 64,
        'max_delimiters_per_line' => 1000,
        'renderer' => ['soft_break' => $softBreaks ? "<br />\n" : "\n"],
        'external_link' => [
            'internal_hosts' => $selfHosts,
            'open_in_new_window' => true,
            'nofollow' => 'external',
            'noopener' => 'external',
            'noreferrer' => 'external',
        ],
        'heading_permalink' => [
            'insert' => 'none',
            'apply_id_to_heading' => true,
            'heading_class' => '',
            'id_prefix' => '',
            'fragment_prefix' => '',
            'min_heading_level' => 1,
            'max_heading_level' => 6,
        ],
    ]);
    $environment->addExtension(new CommonMarkCoreExtension());
    $environment->addExtension(new GithubFlavoredMarkdownExtension());
    $environment->addExtension(new FootnoteExtension());
    $environment->addExtension(new ExternalLinkExtension());
    $environment->addExtension(new HeadingPermalinkExtension());

    $notes = [];
    // 外のリンクの印付け(ExternalLink は優先度 -50)より先に、リンク・画像・コールアウト・タスクを整える
    $environment->addEventListener(DocumentParsedEvent::class, static function (DocumentParsedEvent $event) use ($images, $selfHosts, $ws, &$notes): void {
        km_md_transform($event->getDocument(), $images, $selfHosts, $notes, $ws);
    }, 100);
    $environment->addRenderer(BlockQuote::class, new KmMdAlertRenderer(new BlockQuoteRenderer(), $lang), 10);

    $html = (string) (new MarkdownConverter($environment))->convert($source);

    return ['html' => $html, 'notes' => array_values(array_unique($notes))];
}

/**
 * 木を整える(km_md_render の中だけで使う)。先に全部集めてから直す(たどりながら木を変えない)
 *
 * @param array<string, array{w:?int, h:?int}> $images
 * @param list<string> $selfHosts
 * @param list<string> $notes
 * @param array<string, mixed>|null $ws km_md_render の $ws
 */
function km_md_transform(Node $document, array $images, array $selfHosts, array &$notes, ?array $ws = null): void
{
    $quotes = [];
    $links = [];
    $pictures = [];
    $markers = [];
    foreach ($document->iterator() as $node) {
        if ($node instanceof BlockQuote) {
            $quotes[] = $node;
        } elseif ($node instanceof Image) {
            $pictures[] = $node;
        } elseif ($node instanceof Link) {
            $links[] = $node;
        } elseif ($node instanceof TaskListItemMarker) {
            $markers[] = $node;
        }
    }

    // コールアウト: 引用の最初の段落の先頭が [!TYPE](題)
    foreach ($quotes as $quote) {
        $paragraph = $quote->firstChild();
        if (!$paragraph instanceof Paragraph) {
            continue;
        }
        $texts = [];
        $head = '';
        for ($child = $paragraph->firstChild(); $child instanceof Text; $child = $child->next()) {
            $texts[] = $child;
            $head .= $child->getLiteral();
        }
        if (preg_match('/^\s*\[!([A-Za-z]+)\][+-]?[ \t]*(.*)$/', $head, $m) !== 1 || ($type = km_md_alert_type($m[1])) === null) {
            continue;
        }
        foreach ($texts as $text) {
            $text->detach();
        }
        if ($paragraph->firstChild() instanceof Newline) {
            $paragraph->firstChild()->detach();
        }
        if ($paragraph->firstChild() === null) {
            $paragraph->detach();
        }
        $quote->data->set('km_alert', ['type' => $type, 'title' => trim($m[2])]);
    }

    // リンク: http・https・mailto・相対・# だけ。ほかは中の文字だけ残す
    foreach ($links as $link) {
        if (!km_md_link_allowed($link->getUrl())) {
            km_md_unwrap($link);
            continue;
        }
        if ($ws === null) {
            continue;
        }
        // ワークスペースの中の相対リンク(段 22-3): md と画像はそのページへ。無ければ文字だけにしてメモに残す
        $target = km_md_ws_resolve((string) $ws['path'], $link->getUrl());
        if ($target === null) {
            continue;
        }
        $kind = (string) ($ws['files'][$target['path']]['kind'] ?? '');
        if ($kind !== '') {
            $link->setUrl(km_md_ws_url((string) $ws['slug'], $target['path'], $ws['entry'] ?? null) . ($kind === 'md' ? $target['fragment'] : ''));
            continue;
        }
        $notes[] = (preg_match('/\.(md|markdown)$/i', $target['path']) === 1 ? '見つからないページ: ' : '見つからないリンク: ') . mb_substr($target['path'], 0, 200);
        km_md_unwrap($link);
    }

    // 画像: 記事に上げたものだけ
    foreach ($pictures as $picture) {
        $url = $picture->getUrl();
        if ($ws !== null) {
            // ワークスペース(段 22-3): このページのフォルダから解く・無ければ同じ名前が 1 つだけのもの
            $found = km_md_ws_find_image((string) $ws['path'], $url, $selfHosts, $ws['files']);
            if ($found !== null) {
                $file = $ws['files'][$found];
                $version = (string) ($file['v'] ?? '');
                $picture->setUrl(km_md_ws_url((string) $ws['slug'], $found) . (preg_match('/^[0-9a-f]{1,64}$/', $version) === 1 ? '?v=' . $version : ''));
                $picture->data->set('attributes/loading', 'lazy');
                $picture->data->set('attributes/decoding', 'async');
                if (($file['w'] ?? null) !== null && ($file['h'] ?? null) !== null) {
                    $picture->data->set('attributes/width', (string) $file['w']);
                    $picture->data->set('attributes/height', (string) $file['h']);
                }
                continue;
            }
            $images = [];
        }
        $ref = km_md_image_ref($url, $selfHosts);
        if ($ref['kind'] === 'local' && $ref['name'] !== '' && isset($images[$ref['name']])) {
            // ?v= は中身の印(段 22-2)。差し替えた画像を、開いている画面(live.js が描き直す)とブラウザのキャッシュが古いまま出さないように
            $version = (string) ($images[$ref['name']]['v'] ?? '');
            $picture->setUrl(rawurlencode($ref['name']) . (preg_match('/^[0-9a-f]{1,64}$/', $version) === 1 ? '?v=' . $version : ''));
            $picture->data->set('attributes/loading', 'lazy');
            $picture->data->set('attributes/decoding', 'async');
            $size = $images[$ref['name']];
            if (($size['w'] ?? null) !== null && ($size['h'] ?? null) !== null) {
                $picture->data->set('attributes/width', (string) $size['w']);
                $picture->data->set('attributes/height', (string) $size['h']);
            }
            continue;
        }
        if ($ref['kind'] === 'local') {
            $notes[] = '見つからない画像: ' . ($ref['name'] !== '' ? $ref['name'] : $url);
            // 本体の URL(https://ito4.jp/P/1.png など)で書いたものは、元の画像へのリンクにする(記事の CSP では本体の画像は出せない)
            if (preg_match('#^https?://#i', trim($url)) === 1) {
                km_md_replace_with_link($picture, trim($url));
            } else {
                km_md_unwrap($picture);
            }
            continue;
        }
        if (km_md_link_allowed($url) && preg_match('#^https?://#i', trim($url)) === 1) {
            $notes[] = '外の画像は出しません(リンクにしました): ' . mb_substr($url, 0, 200);
            km_md_replace_with_link($picture, trim($url));
        } else {
            $notes[] = '外の画像は出しません: ' . mb_substr($url, 0, 60);
            km_md_unwrap($picture);
        }
    }

    // タスクリスト: github-markdown-css のクラス
    foreach ($markers as $marker) {
        $marker->data->append('attributes/class', 'task-list-item-checkbox');
        $item = $marker->parent();
        if ($item instanceof Paragraph) {
            $item = $item->parent();
        }
        if ($item === null) {
            continue;
        }
        $item->data->append('attributes/class', 'task-list-item');
        $list = $item->parent();
        if ($list !== null && !$list->data->has('km_task_list')) {
            $list->data->set('km_task_list', true);
            $list->data->append('attributes/class', 'contains-task-list');
        }
    }
}

/** 画像を、同じ説明の文字のリンクに置き換える(説明が無ければ URL を文字に) */
function km_md_replace_with_link(Node $picture, string $url): void
{
    $replacement = new Link($url);
    foreach ($picture->children() as $child) {
        $replacement->appendChild($child);
    }
    if ($replacement->firstChild() === null) {
        $replacement->appendChild(new Text($url));
    }
    $picture->replaceWith($replacement);
}

/** 節点を外し、中身(子)だけをその場に残す */
function km_md_unwrap(Node $node): void
{
    foreach ($node->children() as $child) {
        $node->insertBefore($child);
    }
    $node->detach();
}
