<?php

declare(strict_types=1);

/**
 * 配布物(Android アプリ)の差し替え。
 *
 * APK には置き場所すら無く、画面には「まだ配布用の APK はありません」と出るだけだった。
 * 管理画面から置き換えられるようにしたのがこの仕組み。
 *
 * **役割の決まった1枚だけを持つ。** ファイル管理(km_files)のような自由な置き場とは違い、
 * ここは「アプリの最新版」という決まった役割なので、slug を主キーにして常に上書きする。
 * 履歴は持たない(古い版を配る理由が無い)。
 *
 * **配信は誰でもできる**必要がある。APK は来場者が取りに来るもので、ログインの内側に
 * 置くと取りに来られない。そのため公開の api/download.php から出す。代わりに:
 *   - 出せるのはここに定義した slug だけ(任意のファイルは出せない)
 *   - 拡張子も種類ごとの許可リストで縛る
 *   - 必ず添付として返す(ブラウザ内で開かせない)
 *
 * ## 'rootca' を外した(1.0.5)
 *
 * mkcert のルート CA も同じ仕組みで配っていたが、本番は Let's Encrypt の証明書で出ている
 * ので要らない。**知らない CA を端末へ入れさせる導線が公開ページに残っている方が危ない。**
 *
 * 古い 'rootca' の行が km_distributables に残っていても害は無い ——
 * 下の一覧に無い slug は km_dist_find() が弾くので、配信も差し替えもできない。
 */

require_once __DIR__ . '/db.php';
require_once __DIR__ . '/uploads.php';   // km_upload_dir() / km_upload_format_size() を借りる
require_once __DIR__ . '/user-error.php';

/*
 * ## 断り文の投げ方(2026-09-14)
 *
 * admin/downloads.php は例外の文を km_admin_error_message() で出す。
 * そこで画面に出るのは **InvalidArgumentException と KmUserError の文だけ**で、
 * RuntimeException は「保存できませんでした」+ 照合用 ID になる。
 *
 *   - 選び直せば済むもの(拡張子・大きさ・途切れたアップロードなど) … InvalidArgumentException
 *   - 管理者がホストで打つ手があるもの(置き場の権限) … KmUserError(パスは error_log にだけ出す)
 *   - PHP やサーバーの設定の失敗(一時フォルダが無い など) … RuntimeException のまま(ID で照合)
 */

/**
 * 配布する種類。
 *
 * `fallback` は、まだ一度も差し替えていないときに出す静的ファイル。
 */
const KM_DISTRIBUTABLES = [
    'apk' => [
        'extensions' => ['apk'],
        'downloadName' => 'KosenMap.apk',
        'maxBytes' => 200 * 1024 * 1024,
        'fallback' => null,
        // 版番号(アプリの versionCode)を必須にする。アプリの自動更新が比べる(2026-10-05)
        'needsVersionCode' => true,
        'requiresAdmin' => false,
        // 手の差し替えでも、パッケージ名が違えば断る(受け箱の KM_APK_INBOX_PACKAGES と同じ値。2026-12-14)
        'package' => 'com.ito.kosenmap',
    ],
    /*
     * 管理用アプリ(2026-10-05、利用者の指示「自動アップデート」)。**ダウンロードには管理者のトークンが要る**
     * (管理アプリが自分の更新を取りに来るときだけ使う。公開ページには出さない)。
     */
    'apk_admin' => [
        'extensions' => ['apk'],
        'downloadName' => 'KosenMap-admin.apk',
        'maxBytes' => 200 * 1024 * 1024,
        'fallback' => null,
        'needsVersionCode' => true,
        'requiresAdmin' => true,
        'package' => 'com.ito.kosenmap.admin',
    ],
    /*
     * 中継 VPN(2026-12-14、段 40。利用者の指示「管理画面でダウンロードできるように・普通にダウンロードできないように」)。
     * **`adminPageOnly` の種類は公開の口(api/download.php・api/app-update.php)が何も出さない**(管理者のトークンがあっても)。
     * 取れるのは管理画面のログインの中の admin/dist-download.php だけ。受け箱(GitHub)は通らず、管理画面で手で上げる。
     * 署名は高専マップ(apk)の今の実体と同じ鍵であることを確かめる(`sameSignerAs`)。
     */
    'apk_relayvpn' => [
        'extensions' => ['apk'],
        'downloadName' => 'KosenMap-RelayVPN.apk',
        'maxBytes' => 50 * 1024 * 1024,
        'fallback' => null,
        'needsVersionCode' => true,
        'requiresAdmin' => true,
        'adminPageOnly' => true,
        'package' => 'com.ito.kosenmap.relayvpn',
        'sameSignerAs' => 'apk',
    ],
];

/** 公開の口(api/download.php・api/app-update.php)から出さない種類か(2026-12-14)。 */
function km_dist_admin_page_only(string $slug): bool
{
    return (KM_DISTRIBUTABLES[$slug]['adminPageOnly'] ?? false) === true;
}

/**
 * APK のパッケージ名と署名の鍵が、種類の決まりに合うか(2026-12-14)。合えば null、合わなければ画面に出す理由。
 * DB もファイルも触らない(読んだ値を渡す)ので、check.php から試せる。
 *
 * @param array $spec KM_DISTRIBUTABLES の 1 つ
 * @param string|null $expectedSigner `sameSignerAs` の種類の今の実体の署名(無い・読めないなら null)
 */
function km_dist_apk_identity_problem(array $spec, ?string $package, ?string $signer, ?string $expectedSigner): ?string
{
    if (isset($spec['package']) && $package !== $spec['package']) {
        return 'パッケージ名が違います(' . ($package ?? '読めない') . '。この枠は ' . $spec['package'] . ')。';
    }
    if (isset($spec['sameSignerAs'])) {
        if ($expectedSigner === null) {
            return '比べる相手(' . $spec['sameSignerAs'] . ')の APK が登録されていないか読めないので、署名の鍵を確かめられません。先にそちらを置いてください。';
        }
        if ($signer === null) {
            return 'APK の署名を読めませんでした(リリース版を選んでください)。';
        }
        if (!hash_equals($expectedSigner, $signer)) {
            return '署名の鍵が、' . $spec['sameSignerAs'] . ' の APK と違います(デバッグ版や別の鍵の APK は置けません)。';
        }
    }
    return null;
}

/**
 * 登録された実体を添付として送る(2026-12-14 に api/download.php から出した。admin/dist-download.php も使う)。
 *
 *   - 保存名が「こちらが採番した形」であることを、パスを組み立てる直前に確かめる
 *   - 必ず添付として返す(octet-stream + attachment + nosniff)。ブラウザ内で開かせない
 *   - ダウンロードの名前は種類ごとに決め打ち(上げたときの名前はヘッダーへ出さない)
 *
 * 送れないときは 404 を返して false。
 */
function km_dist_send(string $slug, array $row, string $logTag): bool
{
    $spec = KM_DISTRIBUTABLES[$slug] ?? null;
    $storedName = (string) ($row['storedName'] ?? '');
    $allowed = $spec === null ? '' : implode('|', $spec['extensions']);
    if ($spec === null || preg_match('/^dist_[0-9a-f]{32}\.(' . $allowed . ')$/', $storedName) !== 1) {
        error_log($logTag . ': 保存名の形式が不正です: ' . $storedName);
        http_response_code(404);
        echo 'not found';
        return false;
    }

    $path = km_upload_dir() . '/' . $storedName;
    if (!is_file($path)) {
        error_log($logTag . ': 実体が見つかりません: ' . $path);
        http_response_code(404);
        echo 'not found';
        return false;
    }

    header('Content-Type: application/octet-stream');
    header('Content-Length: ' . filesize($path));
    header('Content-Disposition: attachment; filename="' . $spec['downloadName'] . '"');
    header('X-Content-Type-Options: nosniff');
    header('Cache-Control: no-store');
    readfile($path);
    return true;
}

/** 版番号の上限(Android の versionCode は 2100000000 まで)。 */
const KM_DIST_MAX_VERSION_CODE = 2100000000;

function km_dist_ensure_table(PDO $pdo): void
{
    $pdo->exec(<<<'SQL'
        CREATE TABLE IF NOT EXISTS km_distributables (
            slug VARCHAR(32) NOT NULL PRIMARY KEY,
            original_name VARCHAR(255) NOT NULL,
            stored_name VARCHAR(64) NOT NULL,
            size_bytes BIGINT UNSIGNED NOT NULL,
            version_label VARCHAR(64) NULL,
            updated_by VARCHAR(255) NULL,
            updated_at DATETIME NOT NULL
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
        SQL);

    // 2026-10-05 に足した列(版番号・SHA-256)。**既にある表には無いときだけ足す**(1 回の要求で 1 回だけ見る)
    static $columnsChecked = false;
    if (!$columnsChecked) {
        $columns = $pdo->query(
            "SELECT COLUMN_NAME FROM information_schema.COLUMNS
             WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'km_distributables'"
        )->fetchAll(PDO::FETCH_COLUMN);
        if (!in_array('version_code', $columns, true)) {
            $pdo->exec('ALTER TABLE km_distributables ADD COLUMN IF NOT EXISTS version_code INT NULL AFTER version_label');
        }
        if (!in_array('sha256', $columns, true)) {
            $pdo->exec('ALTER TABLE km_distributables ADD COLUMN IF NOT EXISTS sha256 CHAR(64) NULL AFTER version_code');
        }
        $columnsChecked = true;
    }
}

/** @return array{slug:string, originalName:string, storedName:string, sizeBytes:int, versionLabel:?string, versionCode:?int, sha256:?string, updatedBy:?string, updatedAtEpoch:int}|null */
function km_dist_find(PDO $pdo, string $slug): ?array
{
    if (!isset(KM_DISTRIBUTABLES[$slug])) {
        return null;
    }
    km_dist_ensure_table($pdo);

    $stmt = $pdo->prepare(
        'SELECT slug, original_name AS originalName, stored_name AS storedName, size_bytes AS sizeBytes,
                version_label AS versionLabel, version_code AS versionCode, sha256, updated_by AS updatedBy,
                UNIX_TIMESTAMP(updated_at) AS updatedAtEpoch
         FROM km_distributables WHERE slug = ?'
    );
    $stmt->execute([$slug]);
    $row = $stmt->fetch();

    return $row === false ? null : $row;
}

/** @return array<string, array> slug => 行(未登録の slug は含まない) */
function km_dist_all(PDO $pdo): array
{
    km_dist_ensure_table($pdo);

    $rows = [];
    foreach ($pdo->query(
        'SELECT slug, original_name AS originalName, stored_name AS storedName, size_bytes AS sizeBytes,
                version_label AS versionLabel, version_code AS versionCode, sha256, updated_by AS updatedBy,
                UNIX_TIMESTAMP(updated_at) AS updatedAtEpoch
         FROM km_distributables'
    ) as $row) {
        $rows[(string) $row['slug']] = $row;
    }

    return $rows;
}

/**
 * 差し替える。古い実体は消す(常に最新の1枚だけを持つ)。
 *
 * @param array $file $_FILES['...'] の形
 */
function km_dist_store(PDO $pdo, string $slug, array $file, ?string $versionLabel, ?string $updatedBy, ?int $versionCode = null): void
{
    if (!isset(KM_DISTRIBUTABLES[$slug])) {
        throw new InvalidArgumentException('配布物の種類が不正です。');
    }

    $error = (int) ($file['error'] ?? UPLOAD_ERR_NO_FILE);
    if ($error === UPLOAD_ERR_NO_FILE) {
        throw new InvalidArgumentException('ファイルが選択されていません。');
    }
    if ($error === UPLOAD_ERR_INI_SIZE || $error === UPLOAD_ERR_FORM_SIZE) {
        // php.ini の upload_max_filesize / post_max_size より大きいとここに来る。
        // APK は数十 MB になりうるので、この区別が分かるようにしておく。
        throw new InvalidArgumentException(
            'ファイルがサーバーの受け入れ上限を超えています(php.ini の upload_max_filesize / post_max_size)。'
        );
    }
    if ($error === UPLOAD_ERR_PARTIAL) {
        // 回線が途中で切れたとき。選び直せば通るので、理由を見せる
        throw new InvalidArgumentException('アップロードが途中で途切れました。もう一度ファイルを選んで送ってください。');
    }
    if ($error !== UPLOAD_ERR_OK) {
        // 一時フォルダが無い・書けない・拡張モジュールが止めた、はサーバー側の設定。ID で照合する
        throw new RuntimeException('アップロードに失敗しました(コード ' . $error . ')。');
    }

    $tmp = (string) ($file['tmp_name'] ?? '');
    if ($tmp === '' || !is_uploaded_file($tmp)) {
        throw new InvalidArgumentException('アップロードされたファイルを確認できませんでした。もう一度ファイルを選んで送ってください。');
    }

    km_dist_store_file($pdo, $slug, $tmp, (string) ($file['name'] ?? ''), (int) ($file['size'] ?? 0), $versionLabel, $updatedBy, $versionCode, true, false);
}

/**
 * 配布物を置く本体(2026-10-09 に km_dist_store から分けた。受け箱 lib/apk-inbox.php からも使う)。
 *
 * [$fromUpload] が true なら PHP が受け取った一時ファイルを動かす(move_uploaded_file)。
 * false なら写す(受け箱のファイルは受け箱の側で消す)。
 * [$keepPrevious] が true なら前の実体を消さずに残し、その行を返す(受け箱からの公開は、7 日間「前の版に戻す」ため)。
 *
 * @return array|null 置き換える前の行(無ければ null)
 */
function km_dist_store_file(PDO $pdo, string $slug, string $tmp, string $originalName, int $size, ?string $versionLabel, ?string $updatedBy, ?int $versionCode, bool $fromUpload, bool $keepPrevious): ?array
{
    if (!isset(KM_DISTRIBUTABLES[$slug])) {
        throw new InvalidArgumentException('配布物の種類が不正です。');
    }
    $spec = KM_DISTRIBUTABLES[$slug];
    km_dist_ensure_table($pdo);
    if (!is_file($tmp)) {
        throw new InvalidArgumentException('置くファイルが見つかりません。');
    }

    if ($size <= 0) {
        throw new InvalidArgumentException('空のファイルは保存できません。');
    }
    if ($size > $spec['maxBytes']) {
        throw new InvalidArgumentException(
            'ファイルは ' . km_upload_format_size($spec['maxBytes']) . ' 以内にしてください。'
        );
    }

    $extension = strtolower((string) pathinfo($originalName, PATHINFO_EXTENSION));
    if (!in_array($extension, $spec['extensions'], true)) {
        throw new InvalidArgumentException(
            'この種類には ' . implode(' / ', $spec['extensions']) . ' のファイルを選んでください。'
        );
    }

    if ($versionLabel !== null && mb_strlen($versionLabel) > 64) {
        throw new InvalidArgumentException('バージョンは64文字以内にしてください。');
    }
    if (($spec['needsVersionCode'] ?? false) === true) {
        /*
         * **APK の中の版番号を読み、入力と照らす**(2026-10-06、診断の「情報」。lib/apk-version.php)。
         * 実際より大きく入れると、端末は毎日「更新あり」と出すが入れられない(端末は APK の中で確かめて断る)。
         * 読めたら: 入力が空ならそれを使い、違えば断る。読めなければ今までどおり入力に頼る。
         */
        if ($extension === 'apk') {
            require_once __DIR__ . '/apk-version.php';
            $apkVersionCode = km_apk_version_code($tmp);
            if ($apkVersionCode !== null) {
                if ($versionCode !== null && $versionCode !== $apkVersionCode) {
                    throw new InvalidArgumentException(
                        '入れた版番号(' . $versionCode . ')と、APK の中の版番号(' . $apkVersionCode . ')が違います。'
                        . '版番号の欄を空にすると、APK の中の値を使います。'
                    );
                }
                $versionCode = $apkVersionCode;
            } else {
                error_log('km_dist_store: APK から版番号を読めませんでした(手入力に頼ります): ' . $slug);
            }
        }
        // アプリの自動更新は版番号で新しいかを決める。無いと、置いても誰の端末にも届かない
        if ($versionCode === null || $versionCode < 1 || $versionCode > KM_DIST_MAX_VERSION_CODE) {
            throw new InvalidArgumentException('版番号(アプリの設定「バージョン」の括弧内の数)を入れてください。');
        }
    } else {
        $versionCode = null;
    }
    if ($extension === 'apk' && (isset($spec['package']) || isset($spec['sameSignerAs']))) {
        // パッケージ名と署名の鍵を照らす(2026-12-14。取り違え・別の鍵の APK を置かせない)
        require_once __DIR__ . '/apk-version.php';
        $expectedSigner = null;
        if (isset($spec['sameSignerAs'])) {
            $partner = km_dist_find($pdo, (string) $spec['sameSignerAs']);
            $partnerName = (string) ($partner['storedName'] ?? '');
            if (preg_match('/^dist_[0-9a-f]{32}\.apk$/', $partnerName) === 1 && is_file(km_upload_dir() . DIRECTORY_SEPARATOR . $partnerName)) {
                $expectedSigner = km_apk_signer_sha256(km_upload_dir() . DIRECTORY_SEPARATOR . $partnerName);
            }
        }
        $problem = km_dist_apk_identity_problem($spec, km_apk_package_name($tmp), isset($spec['sameSignerAs']) ? km_apk_signer_sha256($tmp) : null, $expectedSigner);
        if ($problem !== null) {
            throw new InvalidArgumentException($problem);
        }
    }
    // 改ざん・途切れを端末が確かめるための SHA-256(置く前の一時ファイルで取る)
    $sha256 = hash_file('sha256', $tmp);
    if (!is_string($sha256) || strlen($sha256) !== 64) {
        throw new RuntimeException('ファイルの要約を取れませんでした。');
    }

    $dir = km_upload_dir();
    if (!is_dir($dir) && !@mkdir($dir, 0775, true) && !is_dir($dir)) {
        // 画面には打つ手だけ。置き場の絶対パスはログへ(lib/app-map.php と同じ作法)
        error_log('km_dist_store: 保存先ディレクトリを作成できませんでした: ' . $dir);
        throw new KmUserError(
            '保存先ディレクトリを作成できませんでした。ホストで次を実行してください: '
            . 'docker compose exec -u root web install -d -o www-data -g www-data -m 775 uploads'
        );
    }
    if (!is_writable($dir)) {
        error_log('km_dist_store: 保存先ディレクトリに書き込めません: ' . $dir);
        throw new KmUserError(
            '保存先ディレクトリに書き込めません。ホストで次を実行してください: '
            . 'docker compose exec -u root web chown www-data uploads'
        );
    }

    // 元の名前はパスに使わない(uploads.php / profile.php と同じ方針)
    $storedName = 'dist_' . bin2hex(random_bytes(16)) . '.' . $extension;

    $placed = $fromUpload
        ? move_uploaded_file($tmp, $dir . DIRECTORY_SEPARATOR . $storedName)
        : copy($tmp, $dir . DIRECTORY_SEPARATOR . $storedName);
    if (!$placed) {
        throw new RuntimeException('ファイルを保存できませんでした。');
    }

    $previousRow = km_dist_find($pdo, $slug);
    $previous = $previousRow['storedName'] ?? null;

    try {
        $pdo->prepare(
            'INSERT INTO km_distributables (slug, original_name, stored_name, size_bytes, version_label, version_code, sha256, updated_by, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, NOW())
             ON DUPLICATE KEY UPDATE original_name = VALUES(original_name),
                                     stored_name = VALUES(stored_name),
                                     size_bytes = VALUES(size_bytes),
                                     version_label = VALUES(version_label),
                                     version_code = VALUES(version_code),
                                     sha256 = VALUES(sha256),
                                     updated_by = VALUES(updated_by),
                                     updated_at = NOW()'
        )->execute([
            $slug,
            mb_substr($originalName, 0, 255),
            $storedName,
            $size,
            ($versionLabel === null || trim($versionLabel) === '') ? null : trim($versionLabel),
            $versionCode,
            $sha256,
            $updatedBy,
        ]);
    } catch (Throwable $exception) {
        // DB に登録できなかったら実体も残さない(参照できない孤児を作らない)
        @unlink($dir . DIRECTORY_SEPARATOR . $storedName);
        throw $exception;
    }

    if (!$keepPrevious) {
        km_dist_remove_file($previous);
    }
    return $previousRow;
}

/**
 * 前に置いていた行に戻す(受け箱の「前の版に戻す」。2026-10-09)。前の実体が残っていること。
 * 今の実体は消す。戻した行の更新者・時刻は今にする。
 */
function km_dist_restore(PDO $pdo, string $slug, array $previous, ?string $updatedBy): void
{
    if (!isset(KM_DISTRIBUTABLES[$slug])) {
        throw new InvalidArgumentException('配布物の種類が不正です。');
    }
    $storedName = (string) ($previous['storedName'] ?? '');
    if (preg_match('/^dist_[0-9a-f]{32}\.[a-z0-9]+$/', $storedName) !== 1 || !is_file(km_upload_dir() . DIRECTORY_SEPARATOR . $storedName)) {
        throw new InvalidArgumentException('前の版のファイルが残っていません(戻せる期間を過ぎました)。');
    }
    km_dist_ensure_table($pdo);
    $current = km_dist_find($pdo, $slug)['storedName'] ?? null;
    $pdo->prepare(
        'REPLACE INTO km_distributables (slug, original_name, stored_name, size_bytes, version_label, version_code, sha256, updated_by, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, NOW())'
    )->execute([
        $slug,
        mb_substr((string) ($previous['originalName'] ?? ''), 0, 255),
        $storedName,
        (int) ($previous['sizeBytes'] ?? 0),
        $previous['versionLabel'] ?? null,
        isset($previous['versionCode']) ? (int) $previous['versionCode'] : null,
        $previous['sha256'] ?? null,
        $updatedBy,
    ]);
    if ($current !== null && $current !== $storedName) {
        km_dist_remove_file($current);
    }
}

/** 登録を消して、静的ファイルの既定(あれば)へ戻す。 */
function km_dist_delete(PDO $pdo, string $slug): void
{
    if (!isset(KM_DISTRIBUTABLES[$slug])) {
        throw new InvalidArgumentException('配布物の種類が不正です。');
    }
    km_dist_ensure_table($pdo);

    $previous = km_dist_find($pdo, $slug)['storedName'] ?? null;
    $pdo->prepare('DELETE FROM km_distributables WHERE slug = ?')->execute([$slug]);
    km_dist_remove_file($previous);
}

/**
 * 保存名で実体を消す。消せなかったことは黙って捨てない
 * (フェーズ11で file-manager に入れたのと同じ理由。孤児に気づけなくなる)。
 */
function km_dist_remove_file(?string $storedName): void
{
    if ($storedName === null || $storedName === '') {
        return;
    }
    $path = km_upload_dir() . DIRECTORY_SEPARATOR . $storedName;
    if (!is_file($path)) {
        return;
    }
    if (!@unlink($path) && is_file($path)) {
        error_log('km_dist_remove_file(): 古い配布物を削除できませんでした: ' . $path);
    }
}
