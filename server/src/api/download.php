<?php

declare(strict_types=1);

/**
 * 配布物(Android アプリ)のダウンロード。**誰でも使える**。
 *
 * APK は来場者が取りに来るものなので、ログインの内側に置くと取りに来られない。
 * よってここは公開のまま置く。代わりに次の3点で縛ってある:
 *
 *   1. 出せるのは lib/distributables.php に定義した slug だけ。
 *      利用者が指定できるのは種類であってパスではない
 *   2. 保存名が「こちらが採番した形」であることを、パスを組み立てる直前に確認する
 *   3. 必ず添付として返す(octet-stream + attachment + nosniff)。
 *      ブラウザ内で開かせない
 *
 * 実体は src/uploads/ にあり、そこは nginx の
 * `location ~ ^/(lib|config|scripts|uploads)/ { return 404; }` で直接配信を塞いである。
 *
 * 公開ページなので **fail open ではなく素直に 404**。地図と違って「出せないなら無い」で
 * 困らないため。
 */

require_once __DIR__ . '/../lib/db.php';
require_once __DIR__ . '/../lib/distributables.php';

/*
 * ?slug[]=x のように配列で渡されると (string) キャストが警告になる。
 * 警告が出力へ混ざるとヘッダーを送れなくなり、この下の 404 が効かなくなる
 * (1.0.0 の確認で実際に 200 が返っていた)。型を先に確かめる。
 */
$slugParam = $_GET['slug'] ?? '';
$slug = is_string($slugParam) ? $slugParam : '';
if (!isset(KM_DISTRIBUTABLES[$slug])) {
    http_response_code(404);
    exit('not found');
}
$spec = KM_DISTRIBUTABLES[$slug];

/*
 * 管理画面からだけ配る種類(中継 VPN。2026-12-14)は、ここからは**何も出さない**。
 * トークンの確かめより前に断る(管理者のトークンがあっても出さない・「在るか」も見せない)。
 */
if (km_dist_admin_page_only($slug)) {
    http_response_code(404);
    exit('not found');
}

/*
 * 管理用アプリ(apk_admin。2026-10-05)は**管理者のトークンが要る**。
 * 管理アプリが自分の更新を取りに来るときだけ使う。断るときは JSON で返す(api_bootstrap の respond)。
 */
if (($spec['requiresAdmin'] ?? false) === true) {
    require_once __DIR__ . '/../api_bootstrap.php';
    require_once __DIR__ . '/../logto_config.php';
    require_once __DIR__ . '/../logto_guard.php';
    $principal = logto_require_principal();
    logto_assert_permissions($principal, LOGTO_ADMIN_PERMISSIONS);
}

$row = null;
try {
    $row = km_dist_find(km_db(), $slug);
} catch (Throwable $exception) {
    // DB が落ちていても、静的な既定ファイルがあるならそれで用は足りる
    error_log('api/download.php lookup failed: ' . $exception->getMessage());
}

/*
 * まだ一度も差し替えていない(または DB が読めない)場合は、従来の静的ファイルへ振る。
 * これで「差し替え機能を入れる前と同じものが取れる」状態が保たれる。
 */
if ($row === null) {
    if ($spec['fallback'] === null) {
        http_response_code(404);
        exit('not found');
    }
    header('Location: ' . $spec['fallback'], true, 302);
    exit;
}

/*
 * 保存名の形の確かめ・決め打ちのファイル名・添付で返すのは km_dist_send()(lib/distributables.php)。
 * 利用者がアップロードしたときの名前はヘッダーへ出さない(管理画面の表示にだけ使う)。
 */
km_dist_send($slug, $row, 'api/download.php');
