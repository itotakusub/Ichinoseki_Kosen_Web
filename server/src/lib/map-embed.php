<?php

declare(strict_types=1);

/**
 * 地図を別のサイトに埋め込む(段 15。2026-11-14)。
 *
 * 利用者「マップの API を作成してください。別のサイトで表示されるような埋め込み方を想定してください」。決めたこと(11-14):
 *   - 埋め込めるのは**管理画面で登録したサイトだけ**(admin/embed-sites.php)
 *   - v1 は「見る・階の切り替え・地点を指す・押すと名前」。検索と道案内は次の版
 *   - 地図のデータを JSON で配る口も作る(api/embed-places.php。登録したサイトのオリジンにだけ CORS)
 *
 * 入口:
 *   /embed/?site=<札>&floor=<階>&focus=<地点>&lang=ja|en   枠に入れる地図(embed/index.php)
 *   /embed/v1.js                                          埋め込む側のページが読む小さな JS(KosenMap.embed)
 *   /api/embed-places.php?site=<札>                         地点・階の JSON
 *
 * ## 守り
 *
 * - **出すのはサインインしていない来場者と同じもの。** セッションを開かずに km_map_data を呼ぶ
 *   (先生の印・お試しの閲覧・地図のパスワードはどれもセッションにしか無い)。そのうえで要る項目だけに絞る
 *   (km_embed_public_data。教職員の氏名・メモ・リンク・経路の重み・イベントで隠した地点は出さない)
 * - 枠に入れてよい親は、札に登録したオリジンだけ(CSP の frame-ancestors。ブラウザが止める)。
 *   **札は秘密ではない**(埋め込む側のページに載る)。止めるのは frame-ancestors と、札を「止める」こと
 * - 地図を「パスワードが必要」にしているときは、埋め込みにも JSON にも何も出さない(錠を迂回しない)。
 *   札ごとに「錠の間も出す」を付けたときだけ出す(2026-11-14)。「イベント中はパスワード無しで出す」の設定なら、イベントの間は出る
 * - **イベントモードの間は、公開ページと同じ重ね合わせを出す**(2026-11-14、利用者「イベントモードなどのときにも対応」):
 *   臨時の名前・出さない地点(イベントの地点だけ)・一時地点(ポスターがあればその見出し)・立入禁止の地点・通行止めの線。
 *   氏名は今までどおり出さない。案内の帯は公開ページでも出していない(index.php)ので出さない
 * - 表は新しく作るだけ(ALTER しない)
 */

require_once __DIR__ . '/db.php';

/** 1 つのサイトに登録できるオリジンの数 */
const KM_EMBED_MAX_ORIGINS = 5;
const KM_EMBED_MAX_LABEL = 100;
/** 埋め込みに出す地点の種類(名前のある所。道の点・壁・ルーターは出さない) */
const KM_EMBED_NODE_TYPES = ['room', 'facility', 'stairs', 'entrance'];
/** 一時地点の分類(lib/map-events.php の KM_MAP_EVENT_POI_CATEGORIES と同じ。知らない値は other) */
const KM_EMBED_POI_CATEGORIES = ['food', 'exhibit', 'experience', 'rest', 'reception', 'firstaid', 'toilet', 'stage', 'other'];
/** 立入禁止・通行止めの理由の長さ(字) */
const KM_EMBED_REASON_MAX = 200;

function km_embed_ensure_tables(PDO $pdo): void
{
    static $done = false;
    if ($done) {
        return;
    }
    $pdo->exec(<<<'SQL'
        CREATE TABLE IF NOT EXISTS km_embed_sites (
            id INT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
            site_key CHAR(16) NOT NULL,
            label VARCHAR(100) NOT NULL DEFAULT '',
            origins TEXT NOT NULL,
            enabled TINYINT(1) NOT NULL DEFAULT 1,
            created_by VARCHAR(191) NOT NULL DEFAULT '',
            created_at DATETIME NOT NULL,
            updated_at DATETIME NOT NULL,
            UNIQUE KEY site_key (site_key)
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
        SQL);
    $pdo->exec(<<<'SQL'
        CREATE TABLE IF NOT EXISTS km_embed_views_daily (
            site_id INT UNSIGNED NOT NULL,
            day DATE NOT NULL,
            views INT UNSIGNED NOT NULL DEFAULT 0,
            places INT UNSIGNED NOT NULL DEFAULT 0,
            PRIMARY KEY (site_id, day)
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
        SQL);
    // 札ごとの設定(2026-11-14。km_embed_sites は本番にあるので列を足さず、新しい表に置く)。
    // show_when_locked = 1: 地図に錠(パスワード)が掛かっていても、この埋め込みには出す
    $pdo->exec(<<<'SQL'
        CREATE TABLE IF NOT EXISTS km_embed_site_options (
            site_id INT UNSIGNED NOT NULL PRIMARY KEY,
            show_when_locked TINYINT(1) NOT NULL DEFAULT 0,
            updated_at DATETIME NOT NULL
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
        SQL);
    $done = true;
}

// ---------------------------------------------------------------------------
// 純粋関数(scripts/check.php が試す)
// ---------------------------------------------------------------------------

/**
 * オリジンを 1 つ確かめて正しい形にする。**https だけ・パスなし・ワイルドカードなし。** 違えば null。
 *
 *   "https://Example.ac.jp/"     → "https://example.ac.jp"
 *   "https://example.ac.jp:8443" → "https://example.ac.jp:8443"
 *   "https://example.ac.jp:443"  → "https://example.ac.jp"
 *   "http://…"・"https://*.x"・"https://x/page"・"https://user@x" → null
 */
function km_embed_normalize_origin(string $value): ?string
{
    $value = trim($value);
    if ($value === '' || strlen($value) > 255 || preg_match('/[\s*\\\\]/', $value) === 1) {
        return null;
    }
    $parts = parse_url($value);
    if (!is_array($parts) || strtolower((string) ($parts['scheme'] ?? '')) !== 'https' || !isset($parts['host'])
        || isset($parts['user']) || isset($parts['pass']) || isset($parts['query']) || isset($parts['fragment'])
        || !in_array($parts['path'] ?? '', ['', '/'], true)) {
        return null;
    }
    $host = strtolower($parts['host']);
    // 名前は英数字・ハイフン・点だけ(日本語のドメインは xn-- の形で書く)。点で始まる・終わる・続くものは断る
    if (preg_match('/^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)*$/', $host) !== 1) {
        return null;
    }
    $port = isset($parts['port']) ? (int) $parts['port'] : null;
    if ($port !== null && ($port < 1 || $port > 65535)) {
        return null;
    }

    return 'https://' . $host . ($port !== null && $port !== 443 ? ':' . $port : '');
}

/**
 * 入力(改行・カンマ区切り)からオリジンの並びを作る。**純粋関数**。
 *
 * @return array{ok: bool, origins: list<string>, error: string}
 */
function km_embed_parse_origins(string $text): array
{
    $out = [];
    foreach (preg_split('/[\s,]+/', $text) ?: [] as $item) {
        if ($item === '') {
            continue;
        }
        $origin = km_embed_normalize_origin($item);
        if ($origin === null) {
            return ['ok' => false, 'origins' => [], 'error' => '「' . mb_substr($item, 0, 80) . '」はオリジンの形ではありません(https://名前 だけ。パス・* は書けません)。'];
        }
        $out[$origin] = true;
    }
    $origins = array_keys($out);
    if ($origins === []) {
        return ['ok' => false, 'origins' => [], 'error' => '埋め込むサイトのオリジン(例: https://www.example.ac.jp)を 1 つ以上書いてください。'];
    }
    if (count($origins) > KM_EMBED_MAX_ORIGINS) {
        return ['ok' => false, 'origins' => [], 'error' => 'オリジンは 1 つのサイトに ' . KM_EMBED_MAX_ORIGINS . ' 個までです。'];
    }

    return ['ok' => true, 'origins' => $origins, 'error' => ''];
}

/** 札の形(16 桁の 16 進) */
function km_embed_valid_key(string $key): bool
{
    return preg_match('/^[0-9a-f]{16}$/', $key) === 1;
}

/**
 * CSP の frame-ancestors の値。**純粋関数**。サイトが無い・止めているなら 'none'。
 * 本体('self')はいつも入れる(本体のページの中で開いたとき。上の枠のどれか 1 つでも外れると止まるため)
 *
 * @param array{enabled: bool, origins: list<string>}|null $site
 */
function km_embed_frame_ancestors(?array $site): string
{
    if ($site === null || !$site['enabled'] || $site['origins'] === []) {
        return "'none'";
    }

    return "'self' " . implode(' ', $site['origins']);
}

/**
 * Origin の頭書きが、そのサイトに登録したオリジンか(JSON の口の CORS)。**純粋関数**
 *
 * @param array{enabled: bool, origins: list<string>}|null $site
 */
function km_embed_origin_allowed(?array $site, string $origin): bool
{
    if ($site === null || !$site['enabled'] || $origin === '') {
        return false;
    }
    $normalized = km_embed_normalize_origin($origin);

    return $normalized !== null && in_array($normalized, $site['origins'], true);
}

/** 階の名前の英語(「1F」「1階」→「1F」・「外」を含む →「Outdoors」・ほかはそのまま)。**純粋関数** */
function km_embed_floor_label_en(string $label): string
{
    if (preg_match('/^\s*(\d+)\s*(F|階)\s*$/u', $label, $m) === 1) {
        return $m[1] . 'F';
    }
    if (preg_match('/^\s*B\s*(\d+)\s*(F|階)?\s*$/iu', $label, $m) === 1 || preg_match('/^\s*地下\s*(\d+)\s*階?\s*$/u', $label, $m) === 1) {
        return 'B' . $m[1] . 'F';
    }
    if (str_contains($label, '外') || str_contains($label, '屋外')) {
        return 'Outdoors';
    }

    return $label;
}

/**
 * 地図のデータ(km_map_data の答え)から、埋め込み・JSON の口に出してよいものだけを取り出す。**純粋関数**。
 *
 * 出すもの: 階(番号・名前・画像の URL・座標の大きさ・種類)と、名前のある地点(番号・階・名前・英語の名前・種類・座標)。
 * **出さないもの**: 教職員の氏名・メモ・リンク・ポスター・スケジュール・経路の線と重み・イベントで隠した地点・
 * 道の点・壁・ルーター。地図に錠が掛かっていれば locked: true で中身は空
 *
 * イベントモードの間(km_map_data の event がある。2026-11-14)は、公開ページ(Main/app.js)と同じ見分けを足す:
 *   - event: { names }                … いま有効なイベントの名前。イベント中でなければ null
 *   - 地点の event: true             … イベントの地点(臨時の名前・企画の番号・ポスターのどれかがある。app.js の eventNodeRole)
 *   - 地点の closed: true・closureReason … 立入禁止(理由は空なら付けない)
 *   - 一時地点も地点として出す        … id は「poi:<番号>」、種類は room(公開ページと同じ)、category は分類。
 *                                       名前は、その番号のポスターがあれば見出し(app.js の poiDisplay)。メモは出さない
 *   - closures                         … 同じ階の通行止めの線(両端の座標と理由)。階をまたぐ線は出さない
 * 臨時の名前は alias(上で名前に使う)、出さない地点は hidden(上で外す)として、もう km_map_data が付けている
 *
 * @param array<string, mixed> $map km_map_data の答え(セッションなしで呼んだもの)
 * @return array{locked: bool, event: ?array{names: list<string>}, floors: list<array<string, mixed>>, places: list<array<string, mixed>>, closures: list<array<string, mixed>>}
 */
function km_embed_public_data(array $map): array
{
    if (($map['mapLocked'] ?? false) === true) {
        return ['locked' => true, 'event' => null, 'floors' => [], 'places' => [], 'closures' => []];
    }
    $reasonOf = static fn (mixed $value): string => mb_substr(trim((string) $value), 0, KM_EMBED_REASON_MAX);
    $eventActive = is_array($map['event'] ?? null);
    // ポスター: 一時地点の番号 → 先頭のポスター、ポスターを置いた地点(イベントの地点の見分けに使う)
    $posterByPoi = [];
    $posterNodes = [];
    foreach ($eventActive && is_array($map['posters'] ?? null) ? $map['posters'] : [] as $poster) {
        if (!is_array($poster)) {
            continue;
        }
        foreach ((array) ($poster['poiIds'] ?? []) as $poiId) {
            $posterByPoi[(int) $poiId] ??= $poster;
        }
        $posterNodeIds = is_array($poster['nodeIds'] ?? null) && $poster['nodeIds'] !== [] ? $poster['nodeIds'] : (isset($poster['nodeId']) ? [$poster['nodeId']] : []);
        foreach ($posterNodeIds as $nodeId) {
            $posterNodes[(string) $nodeId] = true;
        }
    }
    $floors = [];
    $floorIds = [];
    foreach (($map['floors'] ?? []) as $floor) {
        if (!is_array($floor) || !isset($floor['id'])) {
            continue;
        }
        $id = (string) $floor['id'];
        $floorIds[$id] = true;
        $label = (string) ($floor['label'] ?? $id);
        $floors[] = [
            'id' => $id,
            'label' => $label,
            'labelEn' => km_embed_floor_label_en($label),
            'kind' => (string) ($floor['kind'] ?? 'campus'),
            'image' => (string) (($floor['areaPath'] ?? '') !== '' ? $floor['areaPath'] : ($floor['svgPath'] ?? '')),
            'width' => isset($floor['coordWidth']) && is_numeric($floor['coordWidth']) ? (float) $floor['coordWidth'] : null,
            'height' => isset($floor['coordHeight']) && is_numeric($floor['coordHeight']) ? (float) $floor['coordHeight'] : null,
        ];
    }
    $places = [];
    foreach (($map['nodes'] ?? []) as $id => $node) {
        if (!is_array($node)) {
            continue;
        }
        $type = (string) ($node['type'] ?? '');
        $name = trim((string) ($node['alias'] ?? '') !== '' ? (string) $node['alias'] : (string) ($node['title'] ?? $node['name'] ?? ''));
        if (!in_array($type, KM_EMBED_NODE_TYPES, true) || $name === '' || !empty($node['hidden'])
            || !isset($floorIds[(string) ($node['floor'] ?? '')])) {
            continue;
        }
        $place = [
            'id' => (string) ($node['id'] ?? $id),
            'floor' => (string) $node['floor'],
            'name' => $name,
            'type' => $type,
            'x' => (float) ($node['x'] ?? 0),
            'y' => (float) ($node['y'] ?? 0),
        ];
        $nameEn = trim((string) ($node['nameEn'] ?? ''));
        if ($nameEn !== '') {
            $place['nameEn'] = $nameEn;
        }
        if ($eventActive && (trim((string) ($node['alias'] ?? '')) !== '' || !empty($node['projects']) || isset($posterNodes[$place['id']]))) {
            $place['event'] = true;
        }
        if (!empty($node['closed'])) {
            $place['closed'] = true;
            $reason = $reasonOf($node['closureReason'] ?? '');
            if ($reason !== '') {
                $place['closureReason'] = $reason;
            }
        }
        $places[] = $place;
    }

    // 一時地点(イベント中だけ km_map_data が入れる)
    foreach ($eventActive && is_array($map['eventPois'] ?? null) ? $map['eventPois'] : [] as $poi) {
        $poiId = is_array($poi) ? (int) ($poi['id'] ?? 0) : 0;
        $floor = is_array($poi) ? (string) ($poi['floor'] ?? '') : '';
        if ($poiId <= 0 || !isset($floorIds[$floor])) {
            continue;
        }
        $poster = $posterByPoi[$poiId] ?? null;
        $name = $poster !== null ? trim((string) ($poster['title'] ?? '')) : '';
        $name = $name !== '' ? $name : trim((string) ($poi['name'] ?? ''));
        if ($name === '') {
            continue;
        }
        $place = [
            'id' => 'poi:' . $poiId,
            'floor' => $floor,
            'name' => $name,
            'type' => 'room',
            'x' => (float) ($poi['x'] ?? 0),
            'y' => (float) ($poi['y'] ?? 0),
        ];
        $nameEn = trim((string) ($poster !== null ? ($poster['titleEn'] ?? '') : ($poi['nameEn'] ?? '')));
        if ($nameEn !== '') {
            $place['nameEn'] = $nameEn;
        }
        $place['event'] = true;
        $category = (string) ($poi['category'] ?? '');
        $place['category'] = in_array($category, KM_EMBED_POI_CATEGORIES, true) ? $category : 'other';
        $places[] = $place;
    }

    // 通行止めの線(同じ階で、両端が地図に在るものだけ)
    $closures = [];
    $nodes = is_array($map['nodes'] ?? null) ? $map['nodes'] : [];
    foreach (is_array($map['edges'] ?? null) ? $map['edges'] : [] as $edge) {
        if (!is_array($edge) || empty($edge['closed'])) {
            continue;
        }
        $from = $nodes[(string) ($edge['source'] ?? '')] ?? null;
        $to = $nodes[(string) ($edge['target'] ?? '')] ?? null;
        if (!is_array($from) || !is_array($to)) {
            continue;
        }
        $floor = (string) ($from['floor'] ?? '');
        if ($floor !== (string) ($to['floor'] ?? '') || !isset($floorIds[$floor])) {
            continue;
        }
        $closure = [
            'floor' => $floor,
            'from' => [(float) ($from['x'] ?? 0), (float) ($from['y'] ?? 0)],
            'to' => [(float) ($to['x'] ?? 0), (float) ($to['y'] ?? 0)],
        ];
        $reason = $reasonOf($edge['closureReason'] ?? '');
        if ($reason !== '') {
            $closure['reason'] = $reason;
        }
        $closures[] = $closure;
    }

    $event = null;
    if ($eventActive) {
        $names = array_map(static fn (mixed $name): string => trim((string) $name), (array) ($map['event']['names'] ?? []));
        $event = ['names' => array_values(array_filter($names, static fn (string $name): bool => $name !== ''))];
    }

    return ['locked' => false, 'event' => $event, 'floors' => $floors, 'places' => $places, 'closures' => $closures];
}

/**
 * 錠を外して出す札なら、見取り図の URL に札を付ける(api/floor-image.php が `embed=札` を見て錠を通す)。**純粋関数**。
 * 錠が掛かっていない・札に印が無いなら何もしない(ふだんの URL のまま。使い回しも今までどおり)
 *
 * @param array{locked: bool, event: ?array, floors: list<array<string, mixed>>, places: list<array<string, mixed>>, closures: list<array<string, mixed>>} $data km_embed_public_data の答え
 */
function km_embed_with_image_key(array $data, string $key, bool $viewLocked): array
{
    if (!$viewLocked || !km_embed_valid_key($key)) {
        return $data;
    }
    foreach ($data['floors'] as &$floor) {
        $image = (string) ($floor['image'] ?? '');
        if ($image !== '') {
            $floor['image'] = $image . (str_contains($image, '?') ? '&' : '?') . 'embed=' . $key;
        }
    }
    unset($floor);

    return $data;
}

/**
 * 見取り図の口で、錠の内側の画像をこの札に出してよいか。**純粋関数**(使える札で、錠の間も出す印があるときだけ)
 *
 * @param array{enabled: bool, showWhenLocked: bool}|null $site
 */
function km_embed_floor_image_allowed(?array $site): bool
{
    return $site !== null && $site['enabled'] && $site['showWhenLocked'];
}

/**
 * 埋め込みの URL の引数を確かめる。**純粋関数**。おかしな値は捨てる(既定に戻す)
 *
 * @param array<string, mixed> $query $_GET
 * @return array{site: string, floor: ?string, focus: ?string, lang: string}
 */
function km_embed_parse_query(array $query): array
{
    $text = static fn (string $key, int $max): ?string => is_string($query[$key] ?? null) && preg_match('/^[A-Za-z0-9_.:-]{1,' . $max . '}$/', $query[$key]) === 1 ? $query[$key] : null;

    return [
        'site' => is_string($query['site'] ?? null) && km_embed_valid_key($query['site']) ? $query['site'] : '',
        'floor' => $text('floor', 64),
        'focus' => $text('focus', 64),
        'lang' => ($query['lang'] ?? '') === 'en' ? 'en' : 'ja',
    ];
}

// ---------------------------------------------------------------------------
// DB
// ---------------------------------------------------------------------------

/** @return array{id: int, key: string, label: string, origins: list<string>, enabled: bool, createdBy: string, createdAt: string, updatedAt: string} */
function km_embed_row(array $row): array
{
    $origins = json_decode((string) $row['origins'], true);

    return [
        'id' => (int) $row['id'],
        'key' => (string) $row['site_key'],
        'label' => (string) $row['label'],
        // 読むときにも確かめる(表を直に触られても、形の違うオリジンを CSP に出さない)
        'origins' => is_array($origins) ? array_values(array_filter(array_map(static fn ($o): ?string => is_string($o) ? km_embed_normalize_origin($o) : null, $origins))) : [],
        'enabled' => (int) $row['enabled'] === 1,
        // 錠の間も出すか(km_embed_site_options。行が無ければ出さない)
        'showWhenLocked' => (int) ($row['show_when_locked'] ?? 0) === 1,
        'createdBy' => (string) $row['created_by'],
        'createdAt' => (string) $row['created_at'],
        'updatedAt' => (string) $row['updated_at'],
    ];
}

/** 札からサイトを引く(止めていても返す。使えるかは enabled で見る)。無ければ null */
function km_embed_site_by_key(PDO $pdo, string $key): ?array
{
    if (!km_embed_valid_key($key)) {
        return null;
    }
    km_embed_ensure_tables($pdo);
    $stmt = $pdo->prepare('SELECT s.*, o.show_when_locked FROM km_embed_sites s LEFT JOIN km_embed_site_options o ON o.site_id = s.id WHERE s.site_key = ?');
    $stmt->execute([$key]);
    $row = $stmt->fetch();

    return is_array($row) ? km_embed_row($row) : null;
}

/** @return list<array> 新しい順 */
function km_embed_sites(PDO $pdo): array
{
    km_embed_ensure_tables($pdo);

    return array_map('km_embed_row', $pdo->query('SELECT s.*, o.show_when_locked FROM km_embed_sites s LEFT JOIN km_embed_site_options o ON o.site_id = s.id ORDER BY s.id DESC')->fetchAll());
}

/** @param list<string> $origins km_embed_parse_origins を通したもの */
function km_embed_site_create(PDO $pdo, string $label, array $origins, string $by): array
{
    km_embed_ensure_tables($pdo);
    $key = bin2hex(random_bytes(8));
    $pdo->prepare('INSERT INTO km_embed_sites (site_key, label, origins, enabled, created_by, created_at, updated_at) VALUES (?, ?, ?, 1, ?, NOW(), NOW())')
        ->execute([$key, mb_substr($label, 0, KM_EMBED_MAX_LABEL), json_encode(array_values($origins), JSON_UNESCAPED_SLASHES | JSON_THROW_ON_ERROR), mb_substr($by, 0, 191)]);

    return km_embed_site_by_key($pdo, $key) ?? throw new RuntimeException('embed site was not created');
}

/** @param list<string> $origins */
function km_embed_site_update(PDO $pdo, int $id, string $label, array $origins): void
{
    km_embed_ensure_tables($pdo);
    $pdo->prepare('UPDATE km_embed_sites SET label = ?, origins = ?, updated_at = NOW() WHERE id = ?')
        ->execute([mb_substr($label, 0, KM_EMBED_MAX_LABEL), json_encode(array_values($origins), JSON_UNESCAPED_SLASHES | JSON_THROW_ON_ERROR), $id]);
}

function km_embed_site_set_enabled(PDO $pdo, int $id, bool $enabled): void
{
    km_embed_ensure_tables($pdo);
    $pdo->prepare('UPDATE km_embed_sites SET enabled = ?, updated_at = NOW() WHERE id = ?')->execute([$enabled ? 1 : 0, $id]);
}

/** 止めてある札を消す(戻せない)。**使える札は消さない**。消した名前を返す(消さなければ null) */
function km_embed_site_delete(PDO $pdo, int $id): ?string
{
    km_embed_ensure_tables($pdo);
    $pdo->beginTransaction();
    try {
        $statement = $pdo->prepare('SELECT label FROM km_embed_sites WHERE id = ? AND enabled = 0 FOR UPDATE');
        $statement->execute([$id]);
        $label = $statement->fetchColumn();
        if ($label !== false) {
            // 日ごとの回数と「錠の間も出す」も一緒に(持ち主の無い行を残さない)
            foreach (['km_embed_views_daily', 'km_embed_site_options'] as $table) {
                $pdo->prepare("DELETE FROM {$table} WHERE site_id = ?")->execute([$id]);
            }
            $pdo->prepare('DELETE FROM km_embed_sites WHERE id = ?')->execute([$id]);
        }
        $pdo->commit();
    } catch (Throwable $exception) {
        $pdo->rollBack();
        throw $exception;
    }

    return $label === false ? null : (string) $label;
}

/** 地図に錠が掛かっていても、この札の埋め込みには出すか(管理画面のチェック) */
function km_embed_site_set_show_when_locked(PDO $pdo, int $id, bool $show): void
{
    km_embed_ensure_tables($pdo);
    $pdo->prepare('INSERT INTO km_embed_site_options (site_id, show_when_locked, updated_at) VALUES (?, ?, NOW()) ON DUPLICATE KEY UPDATE show_when_locked = VALUES(show_when_locked), updated_at = NOW()')
        ->execute([$id, $show ? 1 : 0]);
}

/** 表示の回数を数える(枠の地図 = views・JSON の口 = places)。失敗しても地図は止めない */
function km_embed_count(PDO $pdo, int $siteId, string $what = 'views'): void
{
    $column = $what === 'places' ? 'places' : 'views';
    try {
        km_embed_ensure_tables($pdo);
        $pdo->prepare("INSERT INTO km_embed_views_daily (site_id, day, {$column}) VALUES (?, CURDATE(), 1) ON DUPLICATE KEY UPDATE {$column} = {$column} + 1")
            ->execute([$siteId]);
    } catch (Throwable $exception) {
        error_log('km_embed_count: ' . $exception->getMessage());
    }
}

/**
 * サイトごとの、この 30 日の回数。
 *
 * @return array<int, array{views: int, places: int}>
 */
function km_embed_counts_30d(PDO $pdo): array
{
    km_embed_ensure_tables($pdo);
    $out = [];
    foreach ($pdo->query('SELECT site_id, SUM(views) v, SUM(places) p FROM km_embed_views_daily WHERE day >= CURDATE() - INTERVAL 29 DAY GROUP BY site_id') as $row) {
        $out[(int) $row['site_id']] = ['views' => (int) $row['v'], 'places' => (int) $row['p']];
    }

    return $out;
}

/**
 * 地図のデータ(サインインしていない来場者と同じもの)を、セッションなしで組み立てて絞る。
 * **セッションを開かない**ことが守りの要(開くと、管理者や先生のブラウザで埋め込みを見たときに氏名が乗る)
 *
 * 札に「錠の間も出す」印があれば(2026-11-14)、地図を見る錠(パスワード)だけを外して読む(km_map_data の $embedViewBypass)。
 * 氏名・隠した地点は外さない。そのときは見取り図の URL に札を付ける(画像の口も錠を見るため)
 *
 * @param array{key: string, enabled: bool, showWhenLocked: bool}|null $site
 */
function km_embed_load_public(PDO $pdo, ?array $site = null): array
{
    if (session_status() === PHP_SESSION_ACTIVE) {
        throw new LogicException('km_embed_load_public must be called without a session');
    }
    // 先生の印・お試しの閲覧・地図のパスワードはどれも $_SESSION にしか無い。空にしてから読む
    $_SESSION = [];
    require_once __DIR__ . '/map-data.php';
    require_once __DIR__ . '/map-access.php';

    // 来場者(セッションなし)に錠が掛かっているか
    $viewLocked = !km_map_view_unlocked(km_map_access_config());
    $bypass = $viewLocked && km_embed_floor_image_allowed($site);
    $data = km_embed_public_data(km_map_data($pdo, null, false, $bypass));

    return $bypass ? km_embed_with_image_key($data, (string) $site['key'], true) : $data;
}
