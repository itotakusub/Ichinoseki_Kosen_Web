<?php

declare(strict_types=1);

/**
 * ストリートビューを 1 地点だけ、パスワードなしで見せるリンク(2026-12-24、段 70。
 * 利用者「見せたい人がいるので、パスワードなしでアクセスできるように。1 地点だけ見せます」)。
 *
 * - 見せるのは**選んだ 1 枚だけ**。地図の錠(lib/map-access.php)は触らない。ほかの写真・見取り図・地点の一覧へは進めない
 * - リンクは同時に 1 本。作り直すと前のリンクは使えなくなる。期限つき・管理画面からいつでも止められる
 * - トークンは random_bytes(24)。km_settings に平文で置く(管理画面でもう一度コピーできるように。開いても見えるのは写真 1 枚だけで、
 *   この表を読める人は写真も読める)。**管理の記録には書かない**
 * - 写真は段 68 の `Main/Picture/layers/`(lib/map-layers.php)。写真の無い点(dummy)は選べない
 *
 * 見る側は /street.php?t=<トークン>(写真は &photo=1)。作る・止めるは admin/street-view.php
 */

require_once __DIR__ . '/settings.php';
require_once __DIR__ . '/map-layers.php';

const KM_STREET_ONE_SETTING = 'street_one_link';
/** 選べる期限(日) */
const KM_STREET_ONE_DAYS = [1, 7, 30];
/** 最初に選んでおく点(3 階の階段の前。人も貼り紙も写っていない) */
const KM_STREET_ONE_DEFAULT = '3-12';

/**
 * 見せられる点(写真のある点だけ)。
 *
 * @return array<string, string> 写真の名前 => 階
 */
function km_street_one_choices(string $dir = KM_MAP_LAYER_DIR): array
{
    $choices = [];
    foreach (km_map_layers_index($dir)['points'] as $point) {
        $still = is_array($point) ? (string) ($point['still'] ?? '') : '';
        if ($still !== '' && $still !== 'dummy' && empty($point['dummy']) && km_map_layer_file('still', $still, $dir) !== null) {
            $choices[$still] = (string) ($point['floor'] ?? '');
        }
    }
    ksort($choices);
    return $choices;
}

/**
 * 置いてある値を読む(純粋関数)。形が違う・期限切れ・写真が無くなっていれば null。
 *
 * @param array<string, string> $choices
 * @return array{token: string, still: string, floor: string, expiresAt: int}|null
 */
function km_street_one_parse(string $stored, int $now, array $choices): ?array
{
    $row = json_decode($stored, true);
    if (!is_array($row) || !is_string($row['t'] ?? null) || !is_string($row['p'] ?? null) || !is_int($row['e'] ?? null)) {
        return null;
    }
    if (preg_match('/^[0-9a-f]{48}$/D', $row['t']) !== 1 || $row['e'] <= $now || !isset($choices[$row['p']])) {
        return null;
    }
    return ['token' => $row['t'], 'still' => $row['p'], 'floor' => $choices[$row['p']], 'expiresAt' => $row['e']];
}

/** いま使えるリンク(管理画面用)。無ければ null */
function km_street_one_current(PDO $pdo, string $dir = KM_MAP_LAYER_DIR): ?array
{
    $stored = km_setting_get($pdo, KM_STREET_ONE_SETTING);
    return $stored === '' ? null : km_street_one_parse($stored, time(), km_street_one_choices($dir));
}

/** 渡されたトークンの点。合わなければ null */
function km_street_one_open(PDO $pdo, string $token, string $dir = KM_MAP_LAYER_DIR): ?array
{
    $link = km_street_one_current($pdo, $dir);
    return $link !== null && hash_equals($link['token'], $token) ? $link : null;
}

/** リンクを作る(前のリンクは使えなくなる) */
function km_street_one_make(PDO $pdo, string $still, int $days): void
{
    if (!isset(km_street_one_choices()[$still])) {
        throw new InvalidArgumentException('見せる地点を選んでください。');
    }
    if (!in_array($days, KM_STREET_ONE_DAYS, true)) {
        throw new InvalidArgumentException('期限を選んでください。');
    }
    km_setting_set($pdo, KM_STREET_ONE_SETTING, (string) json_encode(['t' => bin2hex(random_bytes(24)), 'p' => $still, 'e' => time() + $days * 86400]));
}

/** リンクを止める */
function km_street_one_clear(PDO $pdo): void
{
    km_setting_set($pdo, KM_STREET_ONE_SETTING, '');
}
