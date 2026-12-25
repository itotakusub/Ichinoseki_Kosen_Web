<?php

declare(strict_types=1);

/**
 * **ストリートビューを見てよい人か**(2026-12-25、段 72。利用者「ストリートビューは共有しない限り管理者限定公開で」)。
 *
 * それまでは、表示調整の「Beta」や「便利な機能」を ON にすれば、地図を見られる人は誰でも見られた。
 * 判定はここ 1 つにまとめ、写真とその一覧を出す口はすべてこれを見る:
 *
 *   api/map-data.php      ?panoramas=1 / ?embeddings=1(写真の一覧・カメラで探すときの特徴)
 *   api/floor-image.php   ?layers=1 の点 / ?layer=still(撮影した廊下の 360°)
 *   api/panorama.php      ?h=<ハッシュ>(写真そのもの。アプリは Bearer で確かめる)
 *   api/app-map.php       アプリへ配る写真の一覧
 *
 * 見てよいのは次のどれか:
 *   - 管理者(管理画面を通っている・公開の地図で書ける管理者としてサインインしている)
 *   - 管理画面「地図データ公開設定」の「ストリートビューを来場者にも出す」が ON(既定は OFF)
 *
 * **1 地点だけ見せるリンク(street.php)はここを通らない。** あちらはトークンで、選んだ 1 枚だけを出す。
 * 確かめられないときは見せない(閉じる側に倒す)。
 */

require_once __DIR__ . '/map-access.php';

/** 公開の地図で管理者と確かめた印。値は「いつまで有効か」の時刻(教職員の印と同じ形。index.php が立てる) */
const KM_STREET_VIEW_SESSION_KEY = 'km_street_view_admin_until';

/** このセッションが管理者か。印を読むだけなので、セッションを閉じたあとに呼んでもよい */
function km_street_view_admin_session(): bool
{
    $until = $_SESSION[KM_STREET_VIEW_SESSION_KEY] ?? 0;

    return km_map_admin_session() || (is_int($until) && $until > time());
}

/** 見せてよいか。管理者でなければ公開の設定を DB で確かめる(読めなければ見せない) */
function km_street_view_allowed(): bool
{
    if (km_street_view_admin_session()) {
        return true;
    }
    try {
        require_once __DIR__ . '/db.php';
        require_once __DIR__ . '/panorama.php';

        return km_panorama_public_enabled(km_db());
    } catch (Throwable $exception) {
        error_log('km_street_view_allowed: ' . $exception->getMessage());

        return false;
    }
}
