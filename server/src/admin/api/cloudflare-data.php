<?php

declare(strict_types=1);

define('KM_ADMIN', true);
require dirname(__DIR__) . '/_inc/guard.php';
require_once dirname(__DIR__, 2) . '/lib/cloudflare-analytics.php';

/**
 * Cloudflare の分析(2026-11-08。lib/cloudflare-analytics.php)を訪問者の画面へ渡す。読むだけ。
 *
 *   ?days=1〜366(既定 7)… WAF で止めた記録(新しい順・5000 件まで。全部の数は wafTotal)と、時間ごとの通信量。
 *                           日別・国別・IP の数(wafHours・wafCountries・wafIps)は上限に関係なく全部を数える
 *   ?waf_page=1&since=<秒>[&cursor=<時刻:Ray ID>] … CSV の書き出し用。WAF の記録を 5000 件ずつ(next が続きの印、
 *                           無くなれば null)。since は最初の ?days= の答えのものを使い続ける(2026-11-30。全件を書き出す)
 *                           &attack=1 で、UA かパスに攻撃文の候補がある行だけ(2026-12-05。lib の km_cf_attack_where)
 *
 * 取り込みはホストの cron(scripts/host-cloudflare-import.sh)。まだ一度も動いていなければ configured: false。
 * 突き合わせ(同じ IP の訪問・危険の点)と表示はブラウザ(assets/js/visitors-cloudflare.js)。
 */

header('Content-Type: application/json; charset=UTF-8');
header('Cache-Control: no-store');
header('X-Content-Type-Options: nosniff');

$days = (int) ($_GET['days'] ?? 7);

try {
    if (isset($_GET['waf_page'])) {
        $cursorText = (string) ($_GET['cursor'] ?? '');
        $after = $cursorText === '' ? null : km_cf_waf_cursor_parse($cursorText);
        if ($cursorText !== '' && $after === null) {
            http_response_code(400);
            echo json_encode(['success' => false, 'error' => '続きの印の形が違います。']);
            exit;
        }
        $pdo = km_db();
        km_cf_ensure_tables($pdo);
        $since = km_cf_waf_since((int) ($_GET['since'] ?? 0), time());
        // &attack=1 … 攻撃文の候補がある行だけ(2026-12-05。訪問者の画面の「攻撃文の入った要求」)
        $attackOnly = ($_GET['attack'] ?? '') === '1';
        echo json_encode(['success' => true] + km_cf_waf_page($pdo, $since, $after, KM_CF_WAF_PAGE_MAX, $attackOnly),JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES | JSON_THROW_ON_ERROR);
        exit;
    }
    echo json_encode(km_cf_data(km_db(), $days), JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES | JSON_THROW_ON_ERROR);
} catch (Throwable $exception) {
    error_log('cloudflare-data.php failed: ' . $exception->getMessage());
    http_response_code(503);
    echo json_encode(['success' => false, 'error' => 'Cloudflare の表を読めませんでした。']);
}
