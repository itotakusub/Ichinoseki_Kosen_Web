<?php

declare(strict_types=1);

/**
 * アプリまわりの管理画面の「流れ」の 1 行(2026-12-18、段 45)。
 *
 *   地図: 地図編集 → 地図の配信(配信中 rev 12・残り 30 日)
 *   アプリ: PC で組み立て → 受け箱(待ち 0・自動で公開) → 配布中(一般 版 127・管理 版 127)
 *
 * 「アプリの配布」(admin/downloads.php)と「アプリの受け箱」(admin/apk-inbox.php)の頭に、
 * 2 つのタブと一緒に出す(admin/_inc/partials/app-tabs.php)。
 *
 * - km_app_flow_summary() は DB もファイルも読まない純粋関数(check.php が試す)。
 * - km_app_flow_load() は、どれかが読めなくてもほかを出す(読めないものは「読めません」)。
 * - 地図のアクセスコード・APK の中身・管理者の名前は持たない(版と数と状態だけ)。
 */

/** 画面の版(「127」)。内部の版番号は 1000000 + 版(アプリの決まり。lib/apk-inbox.php と同じ)。 */
function km_app_flow_version(?array $row): ?string
{
    if ($row === null) {
        return null;
    }
    $label = $row['versionLabel'] ?? null;
    if (is_string($label) && preg_match('/^\s*([0-9]{1,6})\b/', $label, $m) === 1) {
        return $m[1];
    }
    $code = $row['versionCode'] ?? null;
    if (is_int($code) || (is_string($code) && ctype_digit($code))) {
        $code = (int) $code;
        return (string) ($code > 1000000 ? $code - 1000000 : $code);
    }
    return '?';
}

/**
 * 流れの 1 行の中身を組み立てる。**純粋関数。**
 *
 * @param list<array<string, mixed>>|null $mapRows km_app_map_release_status() の行。null = 読めなかった
 * @param list<string>                    $pausedSlugs 止めている配信
 * @param int|null                        $waiting 受け箱で公開を待っている数。null = 読めなかった
 * @param bool|null                       $autoPublish 検めに通った届けを自動で公開するか。null = 読めなかった
 * @param array<string, array|null>|null  $dist km_dist_all() の行。null = 読めなかった
 * @return array{
 *   map: array{state:string, revision:?int, daysLeft:?int},
 *   inbox: array{known:bool, waiting:int, auto:bool},
 *   apps: array{known:bool, apk:?string, apk_admin:?string}
 * }
 *
 * map.state: unread(読めない)・none(配信なし)・paused・expired・unknown(期限が読めない)・soon(残りわずか)・ok
 */
function km_app_flow_summary(?array $mapRows, array $pausedSlugs, ?int $waiting, ?bool $autoPublish, ?array $dist, string $mainSlug = 'kosen-main'): array
{
    $map = ['state' => 'unread', 'revision' => null, 'daysLeft' => null];
    if ($mapRows !== null) {
        $row = null;
        foreach ($mapRows as $candidate) {
            if (is_array($candidate) && ($candidate['slug'] ?? null) === $mainSlug) {
                $row = $candidate;
                break;
            }
        }
        if ($row === null) {
            $map['state'] = 'none';
        } else {
            $map['revision'] = (int) ($row['revision'] ?? 0);
            $map['daysLeft'] = isset($row['daysLeft']) ? (int) $row['daysLeft'] : null;
            $map['state'] = match (true) {
                in_array($mainSlug, $pausedSlugs, true) => 'paused',
                ($row['unknown'] ?? false) === true => 'unknown',
                ($row['expired'] ?? false) === true => 'expired',
                ($row['warn'] ?? false) === true => 'soon',
                default => 'ok',
            };
        }
    }

    return [
        'map' => $map,
        'inbox' => [
            'known' => $waiting !== null && $autoPublish !== null,
            'waiting' => max(0, (int) $waiting),
            'auto' => $autoPublish === true,
        ],
        'apps' => [
            'known' => $dist !== null,
            'apk' => $dist === null ? null : km_app_flow_version($dist['apk'] ?? null),
            'apk_admin' => $dist === null ? null : km_app_flow_version($dist['apk_admin'] ?? null),
        ],
    ];
}

/** 画面のために読む。どれかが読めなくてもほかを出す。 */
function km_app_flow_load(): array
{
    $mapRows = null;
    $paused = [];
    $mainSlug = 'kosen-main';
    try {
        require_once __DIR__ . '/app-map.php';
        $mainSlug = KM_APP_MAP_MAIN_SLUG;
        $config = km_app_map_config();
        $mapRows = km_app_map_release_status($config);
        foreach (($config['maps'] ?? []) as $slug => $map) {
            if (is_array($map) && km_app_map_is_paused($map)) {
                $paused[] = (string) $slug;
            }
        }
    } catch (Throwable $exception) {
        error_log('km_app_flow_load map failed: ' . $exception->getMessage());
    }

    $waiting = null;
    $autoPublish = null;
    try {
        require_once __DIR__ . '/db.php';
        require_once __DIR__ . '/apk-inbox.php';
        $pdo = km_db();
        $waiting = km_apk_inbox_waiting_count($pdo);
        $autoPublish = km_apk_inbox_auto_publish_enabled($pdo);
    } catch (Throwable $exception) {
        error_log('km_app_flow_load inbox failed: ' . $exception->getMessage());
    }

    $dist = null;
    try {
        require_once __DIR__ . '/db.php';
        require_once __DIR__ . '/distributables.php';
        $dist = km_dist_all(km_db());
    } catch (Throwable $exception) {
        error_log('km_app_flow_load dist failed: ' . $exception->getMessage());
    }

    return km_app_flow_summary($mapRows, $paused, $waiting, $autoPublish, $dist, $mainSlug);
}
