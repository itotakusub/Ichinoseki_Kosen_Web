<?php
declare(strict_types=1);

if (!defined('KM_ADMIN')) {
    http_response_code(404);
    exit;
}

/**
 * 地図の配信の「配った日から期限まで」の 1 本の線(2026-12-27。ダッシュボードで作り、段 77-3 で部品にした)。
 *
 * 使う所: ダッシュボード(index.php)・地図の配信(map-publish.php の「いま配っているもの」)。
 *
 * - 色の付いた所が残りの日数、丸が今日。位置は lib/app-map.php の km_app_map_release_elapsed_percent
 * - 位置は SVG の属性(x1 / cx)で書く(CSP で style 属性が使えないため)
 * - 日付と「あと何日」は、使う側が字でも出す。線は読み上げない(aria-hidden)
 *
 * 見た目は assets/css/km-admin.css の .km-map-line
 */

/**
 * 線の色の名前。**純粋関数**。off = 止めている(灰)・danger = 切れた・読めない(赤)・warn = 近い(黄)・ok(青)
 *
 * @param array{expired:bool, unknown:bool, warn:bool} $status km_app_map_release_status の 1 行
 */
function km_admin_release_tone(bool $paused, array $status): string
{
    if ($paused) {
        return 'off';
    }
    if ($status['unknown'] || $status['expired']) {
        return 'danger';
    }

    return $status['warn'] ? 'warn' : 'ok';
}

/** 線の SVG。**純粋関数**。期限が切れていれば、残りの線と今日の丸は出さない */
function km_admin_release_line(float $elapsed, string $tone, bool $expired): string
{
    $at = (string) $elapsed . '%';
    $html = '<svg class="km-map-line km-map-line-' . preg_replace('/[^a-z]/', '', $tone) . '" height="36" aria-hidden="true" focusable="false">'
        . '<line class="km-map-line-track" x1="0" x2="100%" y1="26" y2="26" /><circle class="km-map-line-start" cx="0" cy="26" r="4" />';
    if (!$expired) {
        $html .= '<line class="km-map-line-rest" x1="' . $at . '" x2="100%" y1="26" y2="26" />';
    }
    $html .= '<circle class="km-map-line-end" cx="100%" cy="26" r="6" />';
    if (!$expired) {
        // 端に近いときは、「今日」の字が枠の外へ出ないように寄せる
        $anchor = $elapsed < 8 ? 'start' : ($elapsed > 92 ? 'end' : 'middle');
        $html .= '<circle class="km-map-line-now" cx="' . $at . '" cy="26" r="8" />'
            . '<text class="km-map-line-text" x="' . $at . '" y="12" text-anchor="' . $anchor . '" data-i18n="page.index.mapToday">今日</text>';
    }

    return $html . '</svg>';
}
