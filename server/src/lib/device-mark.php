<?php

declare(strict_types=1);

/**
 * 端末(ブラウザ)の印。**地図と管理画面の、どちらで出ても両方から出す**(2026-12-19、段 48。調査の F033)。
 *
 * ## なぜ要るのか
 *
 * 地図と管理画面は別のホスト(lib/site.php の ADMIN_URL)で、セッションの Cookie は `__Host-` なのでホストごとに別になる。
 * そのため片方で出ても、もう片方のセッションは生きたままだった —— 共用の PC で地図からログアウトしても、
 * 次の人が管理画面のユーザー管理を開けた。
 *
 * ## 仕組み
 *
 * 1. サインインしているセッションには、このブラウザの印を結び付ける。印は乱数で、2 つのホストが共に読める Cookie に置く。
 *    セッションには印の sha256 だけを覚える
 * 2. サインアウトすると、その sha256 の名前の空のファイルを**セッションの置き場**に置く(sign-out.php)
 * 3. どのページもセッションを開くときに、自分の印のファイルが在るかを見る。在ればセッションを空にする(lib/session.php)
 *
 * **判定に使うのはセッションに覚えた値で、送られてきた Cookie ではない。** Cookie を消したり書き換えたりしても、
 * 出たことは取り消せない。ほかの端末は印が違うので、入ったまま残る。
 *
 * ## DB の表にしない
 *
 * DB が落ちているときに「確かめられないから通さない」とすると、直すための管理画面まで開けなくなる。
 * 印の置き場はセッションそのものと同じなので、セッションが読めるなら印も必ず読める。
 */

require_once __DIR__ . '/site.php';

const KM_DEVICE_COOKIE = '__Secure-KMDEV';

/** セッションに印の sha256 を覚える鍵 */
const KM_DEVICE_SESSION_KEY = 'km_device';

/** サインインしている印(Logto SDK の StorageKey::idToken と同じ値。ここは SDK を読まないページでも動く。check.php が突き合わせる) */
const KM_DEVICE_ID_TOKEN_KEY = 'logto::id_token';

/** 出た印のファイルの頭。PHP の掃除が消すのは `sess_` だけなので、こちらは km_device_sweep が消す */
const KM_DEVICE_FILE_PREFIX = 'kmout_';

/**
 * 出た印を残す長さ(秒)。セッションの寿命(12 時間)より十分に長くする —— PHP の掃除は確率で走るので、
 * 寿命を過ぎたセッションがしばらく残ることがある。空のファイルなので場所は取らない
 */
const KM_DEVICE_KEEP_SECONDS = 2592000;

function km_device_token_valid(mixed $token): bool
{
    return is_string($token) && preg_match('/\A[0-9a-f]{64}\z/', $token) === 1;
}

/** 印の置き場(セッションの置き場と同じ。lib/session.php が開始の前に決める) */
function km_device_dir(): string
{
    $path = (string) session_save_path();

    return $path === '' ? sys_get_temp_dir() : $path;
}

/**
 * Cookie の Domain。管理用のホストが本体の下(admin.<本体>)のときだけ本体の名前を返す。
 * 同じホストなら '' (Domain を付けない)。別の名前どうしでは Cookie を共有できないので、これも ''
 */
function km_device_cookie_domain(string $appHost, string $adminHost): string
{
    $appHost = strtolower($appHost);
    $adminHost = strtolower($adminHost);

    return $adminHost !== $appHost && str_ends_with($adminHost, '.' . $appHost) ? $appHost : '';
}

function km_device_signed_out(string $dir, string $hash): bool
{
    return km_device_token_valid($hash) && is_file($dir . '/' . KM_DEVICE_FILE_PREFIX . $hash);
}

/**
 * 開いたセッションを印と突き合わせる。Cookie は出さない(出すのは呼ぶ側)。
 *
 * @param array<string, mixed> $session
 * @return 'cleared'|'none'|'kept'|'joined'|'issue'
 *   cleared … 出た印だったので空にした / none … サインインしていない / kept … 結び付き済み /
 *   joined … 送られてきた印に結び付けた / issue … 新しい印が要る
 */
function km_device_reconcile(array &$session, mixed $cookieToken, string $dir): string
{
    $hash = (string) ($session[KM_DEVICE_SESSION_KEY] ?? '');
    if (km_device_signed_out($dir, $hash)) {
        $session = [];

        return 'cleared';
    }
    if (!is_string($session[KM_DEVICE_ID_TOKEN_KEY] ?? null) || $session[KM_DEVICE_ID_TOKEN_KEY] === '') {
        return 'none';
    }
    if (km_device_token_valid($hash)) {
        return 'kept';
    }
    if (km_device_token_valid($cookieToken)) {
        $fromCookie = hash('sha256', (string) $cookieToken);
        // 出たあとの印が残っていたら使わない(使うと、入り直したのにすぐ出されてしまう)
        if (!km_device_signed_out($dir, $fromCookie)) {
            $session[KM_DEVICE_SESSION_KEY] = $fromCookie;

            return 'joined';
        }
    }

    return 'issue';
}

/** 印の Cookie を出す($token が '' なら消す) */
function km_device_send_cookie(string $token): bool
{
    return setcookie(KM_DEVICE_COOKIE, $token, [
        // 0 = ブラウザを閉じるまで(セッションの Cookie と同じ)
        'expires' => $token === '' ? 1 : 0,
        'path' => '/',
        'domain' => km_device_cookie_domain(km_site_parts()['host'], km_site_admin_parts()['host']),
        'secure' => true,
        'httponly' => true,
        'samesite' => 'Lax',
    ]);
}

/**
 * セッションを開いた直後に呼ぶ(lib/session.php)。
 *
 * @param bool $mayIssue 新しい印を出してよいか。応答をキャッシュさせる口(admin/api/gate.php)では出さない
 */
function km_device_on_session_start(bool $mayIssue): void
{
    $result = km_device_reconcile($_SESSION, $_COOKIE[KM_DEVICE_COOKIE] ?? null, km_device_dir());
    if ($result !== 'issue' || !$mayIssue || headers_sent()) {
        return;
    }
    $token = bin2hex(random_bytes(32));
    if (km_device_send_cookie($token)) {
        $_SESSION[KM_DEVICE_SESSION_KEY] = hash('sha256', $token);
    }
}

/** 古い「出た印」を消す。サインアウトのついでに走る */
function km_device_sweep(string $dir, int $now): int
{
    $removed = 0;
    foreach (glob($dir . '/' . KM_DEVICE_FILE_PREFIX . '*') ?: [] as $file) {
        $time = @filemtime($file);
        if ($time !== false && $time < $now - KM_DEVICE_KEEP_SECONDS && @unlink($file)) {
            $removed++;
        }
    }

    return $removed;
}

/** 「この印は出た」を置く。置けなければ false */
function km_device_record_sign_out(string $dir, string $hash, int $now): bool
{
    if (!km_device_token_valid($hash)) {
        return false;
    }
    km_device_sweep($dir, $now);

    return @file_put_contents($dir . '/' . KM_DEVICE_FILE_PREFIX . $hash, '') !== false;
}

/**
 * このブラウザの、地図と管理画面の両方を出す。**サインインしている人の操作でだけ呼ぶこと**
 * (だれでも呼べると、空のファイルをいくらでも作れる)。
 * 置けなくても、呼んだ側のサインアウトは止めない。
 */
function km_device_sign_out(): bool
{
    $hash = (string) ($_SESSION[KM_DEVICE_SESSION_KEY] ?? '');
    unset($_SESSION[KM_DEVICE_SESSION_KEY]);
    if (!headers_sent()) {
        km_device_send_cookie('');
    }
    $recorded = km_device_record_sign_out(km_device_dir(), $hash, time());
    if (!$recorded) {
        error_log('km_device_sign_out(): 出た印を置けませんでした。もう片方(地図か管理画面)は入ったままかもしれません。');
    }

    return $recorded;
}

/**
 * サインインした人だけの中身を出すページの <head> に入れる 2 つ: 「中身を見せている」印と見張りのスクリプト
 * (2026-12-19、段 48。調査の F032・F040)。ログアウトしたあと「戻る」を押しても、前の画面を見せない。
 * 地図(index.php)は自分で meta を書いていて、こちらは使わない(出たあとも地図そのものは見せてよい)
 */
function km_device_private_page_tags(): string
{
    require_once __DIR__ . '/assets.php';
    $src = htmlspecialchars('/' . km_public_asset('Main/back-refresh.js'), ENT_QUOTES | ENT_SUBSTITUTE, 'UTF-8');

    return '<meta name="km-logged-in" content="1" data-km-private>' . "\n    " . '<script defer src="' . $src . '"></script>';
}
