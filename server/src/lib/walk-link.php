<?php

declare(strict_types=1);

/**
 * 学校の中をブラウザで歩く 3D(Unreal Engine の Wasm 版)を、限定リンクで見せる(2026-12-26、段 76。
 * 利用者「限定リンクで公開します」「写真なしだけで、walk.ito4.jp でお願いします」)。
 *
 * - 見る側は https://walk.<本体>/<トークン>/ 。トークンを知っている人だけが開ける。地図の錠(lib/map-access.php)は触らない
 * - リンクは同時に 1 本。作り直すと前のリンクは使えなくなる。期限つき(「止めるまで」も選べる)・管理画面からいつでも止められる
 * - ファイル(数百 MB)は nginx が直に返し、そのたびに walk.php へ「このトークンはまだ使えるか」を聞く(答えは 60 秒覚える)
 * - トークンは random_bytes(24)。km_settings に平文で置く(管理画面でもう一度コピーできるように)。**管理の記録にも nginx の記録にも残さない**
 * - 中身はリポジトリにも配備にも入れない(大きいので)。scripts/walk-push.ps1 が walk/<版>/ に置き、walk/current.json で切り替える
 *
 * 見る側は walk.php と nginx の walk の server。作る・止めるは admin/street-view.php
 */

require_once __DIR__ . '/settings.php';

const KM_WALK_SETTING = 'walk_link';
/** 選べる期限(日)。0 は「止めるまで」 */
const KM_WALK_DAYS = [7, 30, 90, 0];
/** 版の置き場(web からは読むだけ。compose の ./walk) */
const KM_WALK_DIR = '/var/www/walk';

/**
 * 置いてある値を読む(純粋関数)。形が違う・期限切れなら null。
 *
 * @return array{token: string, expiresAt: int}|null expiresAt が 0 なら「止めるまで」
 */
function km_walk_parse(string $stored, int $now): ?array
{
    $row = json_decode($stored, true);
    if (!is_array($row) || !is_string($row['t'] ?? null) || !is_int($row['e'] ?? null)) {
        return null;
    }
    if (preg_match('/^[0-9a-f]{48}$/D', $row['t']) !== 1 || $row['e'] < 0 || ($row['e'] !== 0 && $row['e'] <= $now)) {
        return null;
    }
    return ['token' => $row['t'], 'expiresAt' => $row['e']];
}

/** いま使えるリンク(管理画面用)。無ければ null */
function km_walk_current(PDO $pdo): ?array
{
    $stored = km_setting_get($pdo, KM_WALK_SETTING);
    return $stored === '' ? null : km_walk_parse($stored, time());
}

/** 渡されたトークンが、いま使えるリンクの物か */
function km_walk_allows(PDO $pdo, string $token): bool
{
    $link = km_walk_current($pdo);
    return $link !== null && hash_equals($link['token'], $token);
}

/** リンクを作る(前のリンクは使えなくなる) */
function km_walk_make(PDO $pdo, int $days): void
{
    if (!in_array($days, KM_WALK_DAYS, true)) {
        throw new InvalidArgumentException('期限を選んでください。');
    }
    km_setting_set($pdo, KM_WALK_SETTING, (string) json_encode(['t' => bin2hex(random_bytes(24)), 'e' => $days === 0 ? 0 : time() + $days * 86400]));
}

/** リンクを止める */
function km_walk_clear(PDO $pdo): void
{
    km_setting_set($pdo, KM_WALK_SETTING, '');
}

/**
 * いま載っている版。まだ置いていない・形が違うなら null。
 *
 * @return array{release: string, bytes: int, files: int}|null
 */
function km_walk_release(string $dir = KM_WALK_DIR): ?array
{
    $file = $dir . '/current.json';
    $row = is_file($file) ? json_decode((string) file_get_contents($file), true) : null;
    // 版の名前はそのままパスになるので、形を絞る(年月日-時分)
    if (!is_array($row) || !is_string($row['release'] ?? null) || preg_match('/^\d{8}-\d{4}$/D', $row['release']) !== 1) {
        return null;
    }
    if (!is_file($dir . '/' . $row['release'] . '/index.html')) {
        return null;
    }
    return ['release' => $row['release'], 'bytes' => (int) ($row['bytes'] ?? 0), 'files' => (int) ($row['files'] ?? 0)];
}