<?php

declare(strict_types=1);

/**
 * 認証とリンクの守りが、**本当に断るか**を試す(2026-12-26。scripts/kowasu_shiken.py の「わざと壊す試験」で見逃した所)。
 *
 *   php src/scripts/guards.test.php
 *
 * check.php の「入口で確かめる関数を呼んでいるか」は文字の検査で、関数の中身が何でも通すようになっても気づけなかった。
 * check.php の組「guards」が別のプロセスで流し、1 行ずつ数える(ここで作る試し用の DB や設定を、ほかの検査に混ぜないため)。DB・Logto・外への問い合わせは使わない。
 *
 *   API の入口(logto_guard.php) … その場で作った鍵で署名したトークンを渡し、返る番号と文を見る。鍵束は一時フォルダのキャッシュに置く。
 *                                  Logto の停止の確かめ(管理 API へ問い合わせる)より手前で終わる形だけを使う
 *   CSRF・1 地点のリンク・お試しの仮アカウント … 本物の関数に、合う印と合わない印を渡す。SQL は SQLite で本物の文をそのまま流す
 */

if (PHP_SAPI !== 'cli') {
    http_response_code(404);
    exit;
}

/*
 * 本物の respond() は exit で終わる。ここでは「二度と再開しない Fiber の中断」で代える。
 * 例外で代えると、logto_principal() の catch (Throwable) に捕まって別の返事になってしまう。
 */
function respond(array $body, int $status = 200): never
{
    Fiber::suspend([$status, (string) ($body['message'] ?? '')]);
    throw new LogicException('再開しない');
}

require __DIR__ . '/../logto_guard.php';
require __DIR__ . '/../vendor/autoload.php';
require __DIR__ . '/../lib/csrf.php';
require __DIR__ . '/../lib/street-one.php';
require __DIR__ . '/../lib/walk-link.php';
require __DIR__ . '/../lib/map-guest.php';

$failures = 0;
$count = 0;
$check = static function (string $label, mixed $expected, mixed $actual) use (&$failures, &$count): void {
    $count++;
    $ok = $expected === $actual;
    $failures += $ok ? 0 : 1;
    echo '  ', $label, '    ', $ok ? 'PASS' : 'FAIL  (期待 ' . json_encode($expected, JSON_UNESCAPED_UNICODE) . ' / 実際 ' . json_encode($actual, JSON_UNESCAPED_UNICODE) . ')', "\n";
};
/** 呼んで、断られたら [番号, 文]、通れば ['通った', 戻り値] */
$call = static function (callable $body): array {
    $fiber = new Fiber(static fn (): array => ['通った', $body()]);
    $stopped = $fiber->start();
    return $fiber->isTerminated() ? $fiber->getReturn() : $stopped;
};

echo "\n== logto-guard: 権限 ==\n";
$check('足りなければ、足りない物を返す', ['admin:users:write'], logto_missing_permissions(['admin:users:read'], ['admin:users:read', 'admin:users:write']));
$check('そろっていれば空', [], logto_missing_permissions(LOGTO_ADMIN_PERMISSIONS, LOGTO_ADMIN_PERMISSIONS));
$check('似た名前・数・真偽では通さない', ['admin:users:read'], logto_missing_permissions(['admin:users', 'ADMIN:USERS:READ', 0, true], ['admin:users:read']));
$denied = [403, 'この操作に必要なLogto権限がありません。'];
$check('権限の無い人は 403', $denied, $call(static fn () => logto_assert_permissions(['permissions' => []], LOGTO_ADMIN_PERMISSIONS)));
$check('1 つ足りないだけでも 403', $denied, $call(static fn () => logto_assert_permissions(['permissions' => array_slice(LOGTO_ADMIN_PERMISSIONS, 1)], LOGTO_ADMIN_PERMISSIONS)));
$check('教職員・協力者の権限では 403', $denied, $call(static fn () => logto_assert_permissions(['permissions' => [LOGTO_STAFF_PERMISSION, LOGTO_LEARNING_PERMISSION]], LOGTO_ADMIN_PERMISSIONS)));
$check('権限の欄が無ければ 403', $denied, $call(static fn () => logto_assert_permissions([], LOGTO_ADMIN_PERMISSIONS)));
$check('全部あれば通る', ['通った', null], $call(static fn () => logto_assert_permissions(['permissions' => LOGTO_ADMIN_PERMISSIONS], LOGTO_ADMIN_PERMISSIONS)));

echo "\n== logto-guard: トークン ==\n";
$folder = sys_get_temp_dir() . '/km-guards-test-' . bin2hex(random_bytes(6));
mkdir($folder, 0700);
// Windows の PHP は openssl.cnf が無いと鍵を作れないので、最小の物を渡す
file_put_contents($folder . '/openssl.cnf', "[req]\ndistinguished_name = dn\n[dn]\n");
$kosenmapLogtoConfig = [
    'logtoEndpoint' => 'https://auth.test.invalid', 'logtoIssuer' => 'https://auth.test.invalid/oidc', 'logtoAudience' => 'https://map.test.invalid/api',
    'logtoAppId' => 'app-test', 'logtoJwksCacheDir' => $folder,
];
$newKey = static fn (): OpenSSLAsymmetricKey => openssl_pkey_new(['config' => $folder . '/openssl.cnf', 'private_key_bits' => 2048, 'private_key_type' => OPENSSL_KEYTYPE_RSA])
    ?: throw new RuntimeException('試験用の鍵を作れません: ' . openssl_error_string());
$key = $newKey();
$text = static fn (string $raw): string => rtrim(strtr(base64_encode($raw), '+/', '-_'), '=');
$rsa = openssl_pkey_get_details($key)['rsa'];
$cache = (string) logto_jwks_cache_path($kosenmapLogtoConfig['logtoEndpoint'] . '/oidc/jwks');
file_put_contents($cache, json_encode(['keys' => [['kty' => 'RSA', 'kid' => 'k1', 'use' => 'sig', 'alg' => 'RS256', 'n' => $text($rsa['n']), 'e' => $text($rsa['e'])]]]));
chmod($cache, 0400);

/** トークンを付けて入口を呼ぶ。client_id は合わない物にしておき、aud まで通れば「アプリID」で止まる */
$enter = static function (array $claims, ?OpenSSLAsymmetricKey $with = null, bool $required = true) use ($key, $call, $kosenmapLogtoConfig): array {
    $claims += ['iss' => $kosenmapLogtoConfig['logtoIssuer'], 'aud' => $kosenmapLogtoConfig['logtoAudience'], 'client_id' => 'ほかのアプリ', 'sub' => 'user-1', 'iat' => time(), 'exp' => time() + 600];
    $_SERVER['HTTP_AUTHORIZATION'] = 'Bearer ' . Firebase\JWT\JWT::encode($claims, $with ?? $key, 'RS256', 'k1');
    return $call(static fn () => logto_principal($required));
};
try {
    $check('キャッシュの鍵束を信用する形で置けた', true, logto_jwks_cache_is_trusted($cache));
    $wrongApi = [401, 'Logtoトークンの対象APIが一致しません。'];
    $wrongApp = [401, 'LogtoアプリIDが一致しません。'];
    $check('別の API 向けのトークンは断る', $wrongApi, $enter(['aud' => 'https://other.test.invalid/api']));
    $check('別の API ばかりの一覧も断る', $wrongApi, $enter(['aud' => ['https://other.test.invalid/api', 'https://map.test.invalid']]));
    $check('宛先の無いトークンも断る', $wrongApi, $enter(['aud' => null]));
    $check('こちらの API 向けなら、次の確かめ(アプリID)へ進む', $wrongApp, $enter([]));
    $check('一覧の中にこちらがあっても進む', $wrongApp, $enter(['aud' => ['https://other.test.invalid/api', 'https://map.test.invalid/api']]));
    $check('発行元が違えば断る', [401, 'Logtoトークンの発行元が一致しません。'], $enter(['iss' => 'https://evil.test.invalid/oidc']));
    $check('利用者の分からないトークンは断る', [401, 'Logtoユーザーを特定できません。'], $enter(['client_id' => 'app-test', 'sub' => ' ']));
    $broken = [401, 'Logtoセッションを確認できません。'];
    $previous = ini_set('error_log', $folder . '/log'); // 断った記録を画面に混ぜない
    $check('ほかの鍵で署名した物は断る', $broken, $enter([], $newKey()));
    $check('期限の切れた物は断る', $broken, $enter(['iat' => time() - 7200, 'exp' => time() - 3600]));
    ini_set('error_log', (string) $previous);
    $check('サインインが任意の口では、断らずに「サインインしていない」にする', ['通った', null], $enter(['aud' => 'https://other.test.invalid/api'], null, false));
    unset($_SERVER['HTTP_AUTHORIZATION']);
    $check('トークンが無ければ 401', [401, 'Logtoでログインしてください。'], $call(static fn () => logto_require_principal()));

    echo "\n== CSRF の印 ==\n";
    $csrf = static function (array $session, array $post, ?string $header = null): bool {
        [$_SESSION, $_POST] = [$session, $post];
        unset($_SERVER['HTTP_X_KM_CSRF']);
        if ($header !== null) {
            $_SERVER['HTTP_X_KM_CSRF'] = $header;
        }
        return km_csrf_verify();
    };
    $good = str_repeat('ab', 32);
    $check('合う印なら通る(フォーム・ヘッダー)', [true, true], [$csrf(['km_csrf' => $good], ['km_csrf' => $good]), $csrf(['km_csrf' => $good], [], $good)]);
    $check('違う印は断る(フォーム・ヘッダー)', [false, false], [$csrf(['km_csrf' => $good], ['km_csrf' => str_repeat('cd', 32)]), $csrf(['km_csrf' => $good], [], 'x')]);
    $check('印の無い送信・途中まで合う印は断る', [false, false, false], [$csrf(['km_csrf' => $good], []), $csrf(['km_csrf' => $good], ['km_csrf' => '']), $csrf(['km_csrf' => $good], ['km_csrf' => substr($good, 0, 63)])]);
    $check('セッションに印が無ければ、何を送っても断る', [false, false, false], [$csrf([], ['km_csrf' => $good]), $csrf(['km_csrf' => ''], ['km_csrf' => '']), $csrf(['km_csrf' => null], ['km_csrf' => $good])]);
    [$_SESSION, $_POST] = [[], []];

    /*
     * MySQL の代わりの SQLite。表は先に作っておき、MySQL の形の CREATE TABLE・ALTER TABLE は聞き流す。
     * SELECT・UPDATE・INSERT は本物の文がそのまま流れる(NOW などの関数だけ足す)
     */
    $db = new class('sqlite::memory:', null, null, [PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION, PDO::ATTR_DEFAULT_FETCH_MODE => PDO::FETCH_ASSOC]) extends PDO {
        public function exec(string $statement): int|false
        {
            return preg_match('/^\s*(CREATE|ALTER) TABLE/', $statement) === 1 ? 0 : parent::exec($statement);
        }

        public function query(string $query, ?int $fetchMode = null, mixed ...$fetchModeArgs): PDOStatement|false
        {
            return parent::query(str_contains($query, 'information_schema') ? 'SELECT 1' : $query);
        }
    };
    $db->sqliteCreateFunction('NOW', static fn (): string => date('Y-m-d H:i:s'), 0);
    $db->sqliteCreateFunction('UNIX_TIMESTAMP', static fn (?string $at): ?int => $at === null ? null : (int) strtotime($at), 1);
    $db->sqliteCreateFunction('GREATEST', static fn (int $a, int $b): int => max($a, $b), 2);
    foreach ([
        'km_settings (name TEXT PRIMARY KEY, value TEXT, updated_at TEXT)',
        'km_map_guest_links (id INTEGER PRIMARY KEY, token_hash TEXT, label TEXT, created_at TEXT, expires_at TEXT, max_uses INT, uses INT DEFAULT 0, revoked_at TEXT)',
        'km_map_guest_accounts (id INTEGER PRIMARY KEY, link_id INT, display_name TEXT, affiliation TEXT, code_hash TEXT, names_allowed INT DEFAULT 0, created_at TEXT, last_seen_at TEXT, revoked_at TEXT)',
    ] as $table) {
        $db->prepare('CREATE TABLE ' . $table)->execute();
    }

    echo "\n== 1 地点だけ見せるリンク ==\n";
    file_put_contents($folder . '/street.json', '{"points":[{"id":"3-12","floor":"3","still":"3-12"}]}');
    file_put_contents($folder . '/3-12.pano.webp', 'x');
    $token = str_repeat('0a', 24);
    $put = static function (?array $link) use ($db): void {
        $db->prepare('REPLACE INTO km_settings (name, value) VALUES (?, ?)')->execute([KM_STREET_ONE_SETTING, $link === null ? '' : json_encode($link)]);
    };
    $open = static fn (string $with): ?string => km_street_one_open($db, $with, $folder)['still'] ?? null;
    $put(['t' => $token, 'p' => '3-12', 'e' => time() + 60]);
    $check('合うトークンなら、選んだ 1 枚だけ開く', '3-12', $open($token));
    $check('違うトークン・1 字違い・途中まで・空は開かない', [null, null, null, null], [$open(str_repeat('0b', 24)), $open(substr($token, 0, 47) . 'b'), $open(substr($token, 0, 46)), $open('')]);
    $put(['t' => $token, 'p' => '3-12', 'e' => time() - 1]);
    $check('期限が切れたら、合うトークンでも開かない', null, $open($token));
    $put(null);
    $check('止めたら、合うトークンでも・空でも開かない', [null, null], [$open($token), $open('')]);

    echo "\n== 学校の中を歩く 3D の限定リンク ==\n";
    $putWalk = static function (?array $link) use ($db): void {
        $db->prepare('REPLACE INTO km_settings (name, value) VALUES (?, ?)')->execute([KM_WALK_SETTING, $link === null ? '' : json_encode($link)]);
    };
    $allows = static fn (string $with): bool => km_walk_allows($db, $with);
    $putWalk(['t' => $token, 'e' => time() + 60]);
    $check('歩く: 合うトークンだけ通す(違う・1 字違い・途中まで・空は断る)', [true, false, false, false, false], [$allows($token), $allows(str_repeat('0b', 24)), $allows(substr($token, 0, 47) . 'b'), $allows(substr($token, 0, 46)), $allows('')]);
    $putWalk(['t' => $token, 'e' => time() - 1]);
    $check('歩く: 期限が切れたら、合うトークンでも断る', false, $allows($token));
    $putWalk(['t' => $token, 'e' => 0]);
    $check('歩く: 「止めるまで」は期限なしで通す', true, $allows($token));
    foreach ([['t' => 'x', 'e' => 0], ['t' => $token, 'e' => '0'], ['t' => $token], ['t' => $token, 'e' => -1], ['t' => $token . "\n", 'e' => 0]] as $broken) {
        $putWalk($broken);
        $check('歩く: 形の違う値は使わない(' . json_encode($broken['e'] ?? null) . ')', [false, false], [$allows($token), $allows((string) $broken['t'])]);
    }
    $putWalk(null);
    $check('歩く: 止めたら、合うトークンでも・空でも断る', [false, false], [$allows($token), $allows('')]);
    $check('歩く: 載っている版の名前は、年月日-時分の形で、中身のある物だけ', [null, null, null, '20261227-0130'], (static function () use ($folder): array {
        mkdir($folder . '/20261227-0130');
        file_put_contents($folder . '/20261227-0130/index.html', 'x');
        $seen = [];
        foreach (['../20261227-0130', '20261227-0131', "20261227-0130\n", '20261227-0130'] as $name) {
            file_put_contents($folder . '/current.json', json_encode(['release' => $name, 'bytes' => 1, 'files' => 1]));
            $seen[] = km_walk_release($folder)['release'] ?? null;
        }
        unlink($folder . '/20261227-0130/index.html');
        rmdir($folder . '/20261227-0130');
        return $seen;
    })());
    echo "\n== お試しの仮アカウント ==\n";
    $link = static function (int $id, int $seconds, bool $revoked = false, int $max = 5, int $uses = 0) use ($db): string {
        $token = str_repeat(sprintf('%02x', $id), 24);
        $db->prepare('INSERT INTO km_map_guest_links (id, token_hash, label, created_at, expires_at, max_uses, uses, revoked_at) VALUES (?, ?, ?, NOW(), ?, ?, ?, ?)')
            ->execute([$id, km_map_guest_token_hash($token), '試し', date('Y-m-d H:i:s', time() + $seconds), $max, $uses, $revoked ? date('Y-m-d H:i:s') : null]);
        return $token;
    };
    $make = static fn (string $token): ?array => km_map_guest_create_account($db, $token, '試し 花子', '');
    $live = $link(1, 600);
    $guest = $make($live);
    $check('生きているリンクなら作れて、再入場もできる', [1, 4, 1], [$guest['linkId'] ?? null, km_map_guest_peek($db, $live)['usesLeft'] ?? null, km_map_guest_reenter($db, $live, (string) ($guest['code'] ?? ''))['linkId'] ?? null]);
    $check('違う再入場コードでは入れない', null, km_map_guest_reenter($db, $live, 'AAAA-AAAA'));
    $gone = $link(2, 600, true);
    $check('取り消したリンクは、確かめるのも作るのも断る', [null, null], [km_map_guest_peek($db, $gone), $make($gone)]);
    $late = $link(3, -5);
    $check('期限の切れたリンクは、確かめるのも作るのも断る', [null, null], [km_map_guest_peek($db, $late), $make($late)]);
    $full = $link(4, 600, false, 2, 2);
    $check('台数を使い切ったリンクでは作れない(台数も増えない)', [null, 2], [$make($full), (int) $db->query('SELECT uses FROM km_map_guest_links WHERE id = 4')->fetchColumn()]);
    $check('知らないトークンでは作れない', null, $make(str_repeat('ff', 24)));
    // 開いたままのブラウザ。最後に見た時刻を書く文は MySQL だけの形なので、読み取り専用にして流す
    $db->prepare('REPLACE INTO km_settings (name, value) VALUES (?, ?)')->execute([KM_MAP_GUEST_SETTING_READONLY, '1']);
    $verify = static function () use ($db, $guest): array {
        $_SESSION = [KM_MAP_GUEST_SESSION_KEY => ['id' => 1, 'account' => (int) $guest['accountId'], 'until' => time() + 600, 'name' => '試し 花子', 'names' => false]];
        return [km_map_guest_verify($db), isset($_SESSION[KM_MAP_GUEST_SESSION_KEY])];
    };
    $check('入ったあとの確かめ: 生きていれば通る', [true, true], $verify());
    $db->prepare('UPDATE km_map_guest_accounts SET revoked_at = NOW()')->execute();
    $check('入ったあとに仮アカウントを止めたら、断って印も外す', [false, false], $verify());
    $check('止めた仮アカウントは再入場もできない', null, km_map_guest_reenter($db, $live, (string) $guest['code']));
    $db->prepare('UPDATE km_map_guest_accounts SET revoked_at = NULL')->execute();
    $db->prepare('UPDATE km_map_guest_links SET revoked_at = NOW() WHERE id = 1')->execute();
    $check('入ったあとにリンクを取り消したら、断って印も外す', [false, false], $verify());
    $check('取り消したリンクでは、合う再入場コードでも入れない', null, km_map_guest_reenter($db, $live, (string) $guest['code']));
} finally {
    chmod($cache, 0600);
    array_map('unlink', glob($folder . '/*') ?: []);
    rmdir($folder);
}

echo "\n", $failures === 0 ? "すべて通過 ({$count} 件)" : "{$failures} 件失敗 ({$count} 件中)", "\n";
exit($failures === 0 ? 0 : 1);