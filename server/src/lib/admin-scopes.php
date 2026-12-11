<?php

declare(strict_types=1);

/**
 * 管理者の権限の名前(API リソースと scope)。
 *
 * もとは admin/_inc/bootstrap.php にあった。あちらは読むと管理画面の CSP を送るので、一般の口
 * (段 22-2 の api/md-publish.php。/code/ から Markdown の記事を書く)からは読めない。名前だけここへ移した(2026-11-25)。
 * **値は変えていない。** 管理画面(guard.php・api/gate.php)は bootstrap.php を通してここを読む。
 */

require_once __DIR__ . '/site.php';

/**
 * 管理画面が要求する API リソース。Logto の API resource indicator と一致させる。
 *
 * **Logto Console に登録した文字列とバイト単位で一致していないと通らない。**
 * env で上書きできるようにしてあるのは、ドメイン移行のときに Logto 側の登録を
 * 変えるタイミングと、こちらの APP_URL を変えるタイミングがずれるため
 * (logto-client.php の LOGTO_API_RESOURCE と同じ値を見る)。
 */
if (!defined('KM_ADMIN_RESOURCE')) {
    define('KM_ADMIN_RESOURCE', rtrim((string) (getenv('LOGTO_API_RESOURCE') ?: km_site_url(null, '/api')), '/'));
}

/** この scope を持つユーザーだけが管理画面に入れる。role kosenmap-admin に紐づく。 */
const KM_ADMIN_SCOPE = 'admin:users:read';

/**
 * **状態を変える操作**(管理画面の POST と、Mailpit などの管理系ポートへのゲート)に要る scope。
 *
 * 以前は KM_ADMIN_SCOPE(read)1つで、テーブル削除も地図の配信も DB の直接操作も
 * できていた(診断 server-authz#2)。いまの kosenmap-admin は4スコープを全部持つので
 * 挙動は変わらないが、将来「閲覧だけ」のロールに read だけを渡したとき、
 * 名前どおり**見るだけ**になるようにする。Bearer 側(logto_guard.php の is_admin)は
 * もともと write も要求している。
 */
const KM_ADMIN_WRITE_SCOPE = 'admin:users:write';
