<?php

declare(strict_types=1);

/**
 * **本体(ito4.jp)のサインインのセッションで、書ける管理者かを確かめる**(段 22-2。2026-11-25)。
 *
 * 管理画面の判定(admin/_inc/guard.php)は管理画面のページの中でしか使えない(読むと管理画面の CSP を送り、
 * だめなら login.php・403.php へ飛ばす)。/code/(本体のオリジン)から Markdown の記事を書く口 api/md-publish.php のために、
 * **同じ判定を同じ順で**、飛ばさずに結果だけ返す形にした。
 *
 * 公開側の Logto のアプリも管理画面と同じもので、admin の scope と API リソースを求めている(logto-client.php)。
 * Logto はその人のロールで許された scope だけをトークンに載せるので、ここで見るのは管理画面と同じもの。
 *
 * 順: サインイン → API リソースのトークンの scope に read と write の両方 → 止められていない → テスト用アカウントでない。
 * **確かめられないときは通さない**(どの段の例外も null)。
 */

require_once __DIR__ . '/admin-scopes.php';

/**
 * 書ける管理者なら sub と表示名、そうでなければ null。
 *
 * **トークンを取り直すことがある**(SDK がセッションに書く)ので、セッションを閉じる前に呼ぶこと。
 *
 * @param object $client logto-client.php の $client(KmLogtoClient)
 * @return array{sub:string, name:string}|null
 */
function km_session_admin_writer(object $client): ?array
{
    try {
        if (!$client->isAuthenticated()) {
            return null;
        }
        $claims = $client->getIdTokenClaims();
    } catch (Throwable $exception) {
        error_log('km_session_admin_writer: session: ' . $exception->getMessage());

        return null;
    }
    $sub = trim((string) ($claims->sub ?? ''));
    if ($sub === '') {
        return null;
    }

    // scope が権限の正本(guard.php と同じ)。ロールの無い人はトークン自体が取れないことがある = 権限なし
    try {
        $access = $client->getAccessTokenClaims(KM_ADMIN_RESOURCE);
        $scopes = preg_split('/\s+/', (string) $access->scope, -1, PREG_SPLIT_NO_EMPTY) ?: [];
    } catch (Throwable $exception) {
        error_log('km_session_admin_writer: no access token for ' . KM_ADMIN_RESOURCE . ': ' . $exception::class . ': ' . $exception->getMessage());

        return null;
    }
    if (!in_array(KM_ADMIN_SCOPE, $scopes, true) || !in_array(KM_ADMIN_WRITE_SCOPE, $scopes, true)) {
        return null;
    }

    // 止められた人(Logto で停止しても、発行済みのトークンは期限まで生きる。guard.php の説明)
    try {
        require_once __DIR__ . '/logto-management.php';
        if (km_logto_user_is_suspended($sub)) {
            return null;
        }
    } catch (Throwable $exception) {
        error_log('km_session_admin_writer: suspended check failed: ' . $exception->getMessage());

        return null;
    }

    // テスト用アカウント(展示の PC)では書かせない
    try {
        require_once __DIR__ . '/db.php';
        require_once __DIR__ . '/test-mode.php';
        if (km_test_account_is_marked(km_db(), $sub)) {
            return null;
        }
    } catch (Throwable $exception) {
        error_log('km_session_admin_writer: test account check failed: ' . $exception->getMessage());

        return null;
    }

    return [
        'sub' => $sub,
        'name' => (string) ($claims->name ?? $claims->username ?? $claims->email ?? $sub),
    ];
}
