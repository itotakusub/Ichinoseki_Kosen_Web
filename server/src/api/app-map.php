<?php

declare(strict_types=1);

/**
 * Android アプリ(来場者版)への地図配信。**来場者アプリが地図を手に入れる唯一の経路。**
 *
 * 認可はアクセスコードのみで、Logto のログインは**要求しない**(来場者は未ログインで使う)。
 * ただしトークンが付いていて、それが運営スタッフの権限を持つなら、スタッフ限定の
 * 一時地点を含む版を返す。
 *
 * api/map-data.php とは別物。あちらは Web 版地図(km_map_nodes)を返す。
 * ここが返すのは管理アプリが書き出した MapDataSnapshot をそのまま包んだもの。
 *
 * セッションは使わない。端末は Cookie を持たないし、PHP のセッションロックで
 * 大きな JSON の配信が他のリクエストを待たせるのも避けたい。
 *
 * ## 配信 ID は2つ(2026-09-14)
 *
 * kosen-main(Website の正本)と kosen-event(イベント用の正本)。**どちらを返すかはコードで決まる。**
 * 版の比較は配信 ID ごと(km_app_map_is_up_to_date())。
 */

// respond() / require_method() と、JSON 用のセキュリティヘッダー。
// logto_guard.php が respond() を呼ぶので、これより先に読み込む必要がある。
require_once __DIR__ . '/../api_bootstrap.php';
require_once __DIR__ . '/../logto_config.php';
require_once __DIR__ . '/../logto_guard.php';
require_once __DIR__ . '/../lib/db.php';
require_once __DIR__ . '/../lib/map-rate-limit.php';
require_once __DIR__ . '/../lib/app-secret.php';
require_once __DIR__ . '/../lib/app-map.php';
require_once __DIR__ . '/../lib/route-weights.php';
require_once __DIR__ . '/../lib/map-calibration.php';
require_once __DIR__ . '/../lib/panorama.php';
require_once __DIR__ . '/../lib/app-map-cache.php';

require_method('POST');

/*
 * 本文は小さい(コード・版・配信 ID だけ)。**64KB を超えるものは読まずに断る** ——
 * 未認証の口なので、巨大な本文で json_decode にメモリを使わせない。
 */
const KM_APP_MAP_REQUEST_MAX_BYTES = 64 * 1024;
$rawBody = (string) file_get_contents('php://input', false, null, 0, KM_APP_MAP_REQUEST_MAX_BYTES + 1);
if (strlen($rawBody) > KM_APP_MAP_REQUEST_MAX_BYTES) {
    respond(['success' => false, 'message' => 'リクエストが大きすぎます。'], 413);
}

$input = json_decode($rawBody, true);
if (!is_array($input)) {
    respond(['success' => false, 'message' => 'リクエストを読み取れません。'], 400);
}

$code = km_app_map_normalize_code((string) ($input['code'] ?? ''));
if ($code === '') {
    respond(['success' => false, 'message' => 'アクセスコードを入力してください。'], 400);
}
$haveRevision = isset($input['haveRevision']) && is_int($input['haveRevision'])
    ? $input['haveRevision']
    : null;
// 端末が持っている地図の配信 ID。**無い(古いアプリ)と空は同じ扱い。** 形の違うものは無視する
$haveMapId = is_string($input['haveMapId'] ?? null) && preg_match('/^[A-Za-z0-9._-]{1,32}$/', $input['haveMapId']) === 1
    ? $input['haveMapId']
    : null;
// 端末が持っている地図の中身の段(visitor / staff / names。2026-09-25、W-52)。無ければ古いアプリとして扱う
$haveLevel = km_app_map_parse_have_level($input['haveLevel'] ?? null);

$serverTime = (new DateTimeImmutable('now'))->format(DateTimeInterface::ATOM);

try {
    $pdo = km_db();
} catch (Throwable $exception) {
    error_log('api/app-map.php db failed: ' . $exception->getMessage());
    respond(['success' => false, 'message' => '現在利用できません。'], 503);
}

$config = km_app_map_config();

/*
 * ## 照合は2段(2026-09-14)
 *
 * 1. **鍵つきの印(lookup)で引く。** HMAC 1回なので安い。当たればロックに関係なく通す ——
 *    学校や会場の共有回線で誰かが打ち間違え続けても、**正しいコードを持つ来場者は止めない**
 *    (android-data#0)。当たりは回数にも数えない。
 * 2. 外れたときだけ、**先に1回数えてから**(km_map_unlock_attempt)、lookup の無い古いコードを
 *    件数の上限付きで bcrypt にかける。通ったら lookup を書き足す(次からは 1 で引ける)。
 *
 * 鍵が読めない(DB の不調)ときは 1 を飛ばして 2 だけにする。**通すべきコードを落とさない**ため、
 * そのときは lookup を持つコードも bcrypt の対象に戻る(km_app_map_code_has_lookup が keyId=null を拒む)。
 *
 * レート制限は lib/map-rate-limit.php をそのまま使う。**独自に書かないこと。**
 * あちらは nginx リバースプロキシ越しの X-Real-IP を見る(REMOTE_ADDR は常に
 * プロキシの内部 IP になるため、素直に書くと全訪問者が同じバケツに入る)うえ、
 * ロック判定を DB 側の NOW() で完結させている(PHP と DB のタイムゾーンがずれると
 * ロックが無言で効かなくなる)。どちらも実際に踏んだ不具合の対策。
 *
 * **錠は 'app'。Web 版地図のパスワード('web')とは別に数える。**
 * 以前は同じ表を共有していたが、アクセスコードは配布物で誰でも持っているので、
 * ここで1回成功するたびに Web 地図の失敗回数まで消え、あちらのパスワードを
 * 無限に試せた(security-review-2026-09-10 の 3)。
 *
 * **成功しても 'app' の回数は消さない。** 以前は km_map_clear_unlock_failures($pdo, 'app') で
 * 消していたので、配布済みのコードを混ぜれば外れを無制限に試せた(android-data#1)。
 */
$lookup = null;
try {
    $lookup = km_app_map_code_lookup(km_app_secret($pdo, KM_APP_MAP_CODE_SECRET), $code);
} catch (Throwable $exception) {
    error_log('api/app-map.php: コードの鍵を読めません(bcrypt だけで照合します): ' . $exception->getMessage());
}

$found = $lookup !== null ? km_app_map_find_code_by_lookup($config, $lookup) : null;

if ($found === null) {
    if (!km_map_unlock_attempt($pdo, 'app')) {
        respond([
            'success' => false,
            'message' => '試行回数が多すぎます。しばらく待ってからやり直してください。',
        ], 429);
    }

    $legacy = km_app_map_find_code_by_hash($code, $config, $lookup['keyId'] ?? null, KM_APP_MAP_LEGACY_VERIFY_LIMIT);
    if ($legacy === null) {
        respond(['success' => false, 'message' => 'アクセスコードが違います。'], 401);
    }
    $found = $legacy;

    if ($lookup !== null) {
        /*
         * lookup を書き足す。**書く直前に読み直す**(照合の間に管理画面で変えられた分を消さない)。
         * 書けなくても地図は返す —— 次も bcrypt に回るだけで、壊れはしない。
         *
         * **変わらないなら書かない。** 本番の config/ は www-data が新しいファイルを作れず、
         * 書き込みは既存ファイルへの上書きになる(rename で差し替えられない)。同じコードの端末が
         * 同時に来るたびに書き直すと、別の要求が書きかけの設定を require して落ちうる。
         */
        try {
            $fresh = km_app_map_config();
            $remembered = km_app_map_remember_lookup($fresh, $legacy['hash'], $lookup);
            if ($remembered !== $fresh) {
                km_app_map_write_config($remembered);
            }
        } catch (Throwable $exception) {
            error_log('api/app-map.php: lookup を書き足せませんでした: ' . $exception->getMessage());
        }
    }
}
$slug = $found['slug'];

$meta = $config['maps'][$slug] ?? null;
if (!is_array($meta)) {
    /*
     * **行き先の無いコード**(本番の TEST1 がこの形だった)。コードは正しいので 401 ではない。
     * 管理画面の「配信先の無いアクセスコード」で付け替えるか止める。
     */
    error_log("api/app-map.php: 配信設定がありません: {$slug}(管理画面で付け替えてください)");
    respond(['success' => false, 'message' => 'このマップは配信設定が未完了です。'], 500);
}

/*
 * 管理画面から止められているか。**期限より先に見る。**
 *
 * 止めても**既に受け取った端末の地図は消えない** —— あちらは自分が持っている
 * 期限で判断しており、410 は「取得に失敗した」としか扱わない。
 * ここで止まるのは「これから取りに来る端末」だけ。
 */
if (km_app_map_is_paused($meta)) {
    respond(['success' => false, 'message' => 'このマップの配信は停止しています。'], 410);
}

$expiresAt = km_app_map_parse_iso((string) ($meta['expiresAt'] ?? ''));
if ($expiresAt === null) {
    error_log("api/app-map.php: 有効期限が不正です: {$slug}");
    respond(['success' => false, 'message' => 'このマップは配信設定が未完了です。'], 500);
}
// 期限切れのものは配らない。端末側でも判定するが、入口でも止める。
if ($expiresAt->getTimestamp() < time()) {
    respond(['success' => false, 'message' => 'このマップの配信は終了しています。'], 410);
}

$revision = isset($meta['revision']) && is_int($meta['revision']) ? $meta['revision'] : 0;

/*
 * 経路の重み(2026-09-25)。管理アプリから配ったときだけ載せる(lib/route-weights.php)。
 * **地図が最新のときの応答にも載せる** —— 重みだけ変えたときに、版を上げなくても「更新」で届くように。
 * 単位はアプリと同じ(メートルと倍率)。無ければアプリは自分の既定(RouteWeights())で動く。
 */
$routeWeights = km_route_weights_stored($pdo);
// 北と距離の補正(2026-10-05。lib/map-calibration.php)。重みと同じく、最新のときの応答にも載せる
$calibration = km_map_calibration_stored($pdo);

/*
 * スタッフ限定の一時地点は、権限を確認できたときだけ含める。
 * 検証に失敗しても 401 にはせず来場者版を返す(ログインが切れただけで
 * 地図そのものを取得できなくなる方が困る)。
 *
 * **イベント用の正本も同じ扱い。** 添付した JSON に氏名や staffOnly の地点が入っていても、
 * ここで落とす(添付する人が消し忘れても配らない)。
 *
 * **「最新です」の判定より前に決める**(2026-09-25、W-52)。どの段の中身を配るかで、
 * 端末の持っている地図を置き換えるかが変わる。
 */
$principal = logto_optional_principal();
$permissions = is_array($principal) ? ($principal['permissions'] ?? []) : [];
// 訪問者の記録に、閲覧者の種別を渡す(lib/visit-log.php。nginx がログに書き、端末には返さない)
require_once dirname(__DIR__) . '/lib/visit-log.php';
km_visit_mark_viewer(is_array($principal) ? 'app' : 'anon', is_array($principal) ? (string) ($principal['subject'] ?? '') : null);
/*
 * 教職員(docs/15 段 D。2026-09-18)。組織トークンで、こちらの組織の教職員の権限を持つ人
 * (logto_guard.php が組織 ID を照合したうえで is_teacher を立てる)。
 * **イベント運営とは別の権限**だが、閲覧不可の地点(staffOnly)は教職員にも見せる。
 */
$isTeacher = is_array($principal) && ($principal['is_teacher'] ?? false) === true;
$isAdmin = is_array($principal) && ($principal['is_admin'] ?? 0) === 1;
$isEventStaff = is_array($principal) && in_array(LOGTO_STAFF_PERMISSION, $permissions, true);
/*
 * **教員室・研究室と先生の名前は Web と同じ決まり**(2026-10-22、利用者の指示「Android 側にも厳格化」。lib/node-visibility.php)。
 * 組織メンバー(教職員)でなければ地点ごと落とす。イベント運営・テスト用のアカウントも例外にしない。
 * 名前は組織メンバーにだけ、先生が申請して管理者が承認した地点の分だけ。
 * 全部が届くのは管理者だけ —— アプリで地図を直して上げる人で、Web の地図編集と同じ扱い(落とした地図を直して上げると、
 * 「上げた地図に無い地点を消す」を選んだときに本物が消える)。
 */
$namesAllowed = ($isAdmin || $isTeacher) && km_app_map_may_send_occupant_names(true, $isTeacher);
$consentedUuids = [];
if ($isTeacher && !$isAdmin && $namesAllowed) {
    require_once __DIR__ . '/../lib/node-visibility.php';
    $consentedUuids = km_staff_node_consented_uuids($pdo);
}
/*
 * Wi-Fi 学習の協力者(2026-10-23。logto_guard.php の LOGTO_LEARNING_PERMISSION)は、部屋で学習を取るので教員室・研究室の地点も配る(member の段)。
 * **名前は配らない**($namesAllowed は管理者と教職員だけ。協力者が教職員でもあれば、その人の分の許可で名前が付く)
 */
$isLearner = is_array($principal) && ($principal['is_learner'] ?? false) === true;
$contentLevel = km_app_map_content_level($isAdmin, $isTeacher || $isLearner, $isEventStaff, $namesAllowed, $consentedUuids);

/*
 * ストリートビューの写真の一覧(2026-10-06。lib/panorama.php)。**配る地図に入っている地点の分だけ**載せる ——
 * 来場者版では閲覧不可の地点を落とすので、その地点の写真のハッシュも渡さない。
 * 重みと同じく地図の外に置き、地図が最新のときの応答にも載せる(写真だけ足したときに版を上げずに届く)。
 * 写真が 1 枚も無ければ地図を読まない(今までと同じ重さ)。
 */
$panoramasEnabled = false;
// 来場者にも出すか(管理画面の設定。2026-11-24、段 20)。写真の一覧と一緒に載せ、アプリが入口を出すかを決める
$panoramaPublic = false;
try {
    // **管理者だけに載せる**(2026-12-25、段 72。公開の設定が ON なら全員に)。載らない端末は、覚えた写真も自分で片付ける(Panorama.kt の prune)
    $panoramaPublic = km_panorama_public_enabled($pdo);
    $panoramasEnabled = ($isAdmin || $panoramaPublic) && km_panorama_any($pdo);
} catch (Throwable $exception) {
    error_log('api/app-map.php panoramas: ' . $exception->getMessage());
}

$path = km_app_map_storage_path($config, (string) ($meta['file'] ?? ''));
$loadDeliveredMap = static function () use ($path, $slug, $meta, $contentLevel, $consentedUuids): ?stdClass {
    if ($path === null) {
        error_log("api/app-map.php: 実体が見つかりません: {$slug} (" . ($meta['file'] ?? '') . ')');
        return null;
    }
    $map = km_app_map_decode_snapshot((string) file_get_contents($path));
    if ($map === null) {
        error_log("api/app-map.php: 地図 JSON として読めません: {$slug}");
        return null;
    }
    /*
     * 何を落とすかは上で決めた段($contentLevel)だけで決める(作り置きと同じ km_app_map_for_level)。
     * 「地図データ公開設定」が `hidden` なら、教職員にも管理者にも氏名を配らない(錠は 1 つ。段に入っている)。
     */
    return km_app_map_for_level($map, $contentLevel, $consentedUuids);
};
/*
 * ストリートビューの点(2026-11-28、段 28-1。lib/street-view-points.php)。地点とは別の「360° を見られる点」。
 * 写真の一覧は「配る地図の地点 + 点」で絞り、点の位置(アプリの座標)は写真の一覧の横に streetViewPoints で載せる
 */
require_once __DIR__ . '/../lib/street-view-points.php';
$panoramasForUuids = static function (array $uuids) use ($pdo, $panoramasEnabled): ?array {
    if (!$panoramasEnabled) {
        return null;
    }
    try {
        return km_panorama_manifest($pdo, km_street_view_with_points($pdo, $uuids));
    } catch (Throwable $exception) {
        error_log('api/app-map.php panoramas: ' . $exception->getMessage());
        return null;
    }
};
$panoramasFor = static function (?stdClass $map) use ($pdo, $panoramasEnabled, $panoramasForUuids): ?array {
    if (!$panoramasEnabled || $map === null) {
        return null;
    }
    return $panoramasForUuids(km_panorama_uuids_of_map($map));
};
/** 写真の一覧に載った点の位置(アプリの座標)。点が無ければ null(以前と同じ形) */
$streetViewPointsFor = static function (?array $panoramas) use ($pdo): ?array {
    if ($panoramas === null || $panoramas === []) {
        return null;
    }
    try {
        $points = km_street_view_for_app(km_street_view_list($pdo), $panoramas);
        return $points === [] ? null : $points;
    } catch (Throwable $exception) {
        error_log('api/app-map.php streetViewPoints: ' . $exception->getMessage());
        return null;
    }
};

if (km_app_map_is_up_to_date($slug, $haveMapId, $haveRevision, $revision, $haveLevel, $contentLevel)) {
    // 本体を返さない場合でも serverTime は必ず返す。端末はこれで時計を合わせ、
    // 有効期限の判定に端末の時計を使わずに済む。
    $upToDate = [
        'upToDate' => true,
        'mapId' => $slug,
        'revision' => $revision,
        'expiresAt' => $expiresAt->format(DateTimeInterface::ATOM),
        'serverTime' => $serverTime,
        'routeWeights' => $routeWeights,
        'calibration' => $calibration,
        'contentLevel' => $contentLevel,
    ];
    // 地点の uuid は作り置きから取る(地図を読み解かない)。作り置きが無ければ今までどおり読む
    $panoramas = null;
    if ($panoramasEnabled) {
        $cachedForUuids = $path !== null ? km_app_map_cache_get($slug, $path, $contentLevel, null, $consentedUuids) : null;
        $panoramas = $cachedForUuids !== null ? $panoramasForUuids($cachedForUuids['uuids']) : $panoramasFor($loadDeliveredMap());
    }
    if ($panoramas !== null && $panoramas !== []) {
        $upToDate['panoramas'] = (object) $panoramas;
        $upToDate['panoramaPublic'] = $panoramaPublic;
        $points = $streetViewPointsFor($panoramas);
        if ($points !== null) {
            $upToDate['streetViewPoints'] = $points;
        }
    }
    respond($upToDate);
}

/*
 * **作り置きを流す**(2026-10-06。lib/app-map-cache.php。計画 E2)。段ごとに作っておいた地図の JSON を
 * readfile で流し、前後の短い部分だけをここで組み立てる(実測: 毎回組み立てると約 16ms・+5.5MB、流すだけなら約 1ms・+0.5MB)。
 * 作り置きを使えないとき(置き場に書けない等)は、下で今までどおりその場で組み立てる。
 */
$activeEventUuid = is_string($meta['activeEventUuid'] ?? null) ? $meta['activeEventUuid'] : null;
$cached = $path !== null ? km_app_map_cache_get($slug, $path, $contentLevel, null, $consentedUuids) : null;
if ($cached !== null) {
    $cachedPanoramas = $panoramasForUuids($cached['uuids']);
    $parts = km_app_map_package_envelope(
        ($meta['checksum'] ?? true) !== false ? $cached['sha256'] : null,
        $slug,
        $revision,
        $serverTime,
        $expiresAt->format(DateTimeInterface::ATOM),
        $activeEventUuid,
        $routeWeights,
        $contentLevel,
        $calibration,
        $cachedPanoramas,
        $panoramaPublic,
        $streetViewPointsFor($cachedPanoramas)
    );
    if ($parts !== null) {
        http_response_code(200);
        echo $parts[0];
        readfile($cached['body']);
        echo $parts[1];
        exit;
    }
}

$map = $loadDeliveredMap();
if ($map === null) {
    respond(['success' => false, 'message' => $path === null ? 'このマップはまだ配置されていません。' : 'マップを準備できませんでした。'], 500);
}

$mapPanoramas = $panoramasFor($map);
$body = km_app_map_build_package(
    $map,
    $slug,
    $revision,
    $serverTime,
    $expiresAt->format(DateTimeInterface::ATOM),
    $activeEventUuid,
    ($meta['checksum'] ?? true) !== false,
    $routeWeights,
    $contentLevel,
    $calibration,
    $mapPanoramas,
    $panoramaPublic,
    $streetViewPointsFor($mapPanoramas)
);
if ($body === null) {
    error_log("api/app-map.php: パッケージを組み立てられません: {$slug}");
    respond(['success' => false, 'message' => 'マップを準備できませんでした。'], 500);
}

http_response_code(200);
echo $body;
exit;
