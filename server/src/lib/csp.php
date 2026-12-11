<?php

declare(strict_types=1);

/**
 * Content-Security-Policy。**`'unsafe-inline'` を一切使わない**構成。
 *
 * 1.0.0 では `frame-ancestors` だけを nginx で付け、`script-src` は
 * 「AdminLTE がインラインの `<script>` を多用していて無編集運用と両立しない」として
 * 見送っていた。VPS でインターネットに晒す前提になったので今回入れる。
 *
 * ## なぜ nginx ではなく PHP が送るのか
 *
 * nonce はリクエストごとに変える必要があり、**HTML を書き出す側が同じ値を知っている**
 * 必要がある。nginx 単体ではその受け渡しができない。静的ファイル(画像・CSS・JS)には
 * nginx 側の控えめな既定が付く。
 *
 * ## インラインをどう扱っているか
 *
 * - インライン `<script>` … すべて `nonce="<?= km_csp_nonce() ?>"` を付けた
 * - `style="…"` 属性 … **全部やめた**(AdminLTE のユーティリティクラスか自前 CSS へ移した)。
 *   nonce は要素にしか効かず、style 属性には効かないため、残すと `'unsafe-inline'` が要る
 * - AdminLTE が実行時に差し込む `<style>` … **内容が固定**なのでハッシュで許可する
 *   (scripts/csp-style-hash.php で求める)
 *
 * ## 段階的に入れるための逃げ道
 *
 * 環境変数 `KM_CSP_REPORT_ONLY=1` のときは Content-Security-Policy-Report-Only で送る。
 * **本番でいきなり強制して画面を壊さない**ため。違反ゼロを確認してから外す。
 */

require_once __DIR__ . '/site.php';

/**
 * AdminLTE が `prefers-reduced-motion: reduce` のときだけ差し込む `<style>` の中身のハッシュ。
 *
 * **AdminLTE を更新したら `scripts/csp-style-hash.php` で取り直すこと。**
 * ずれても普段の画面では何も起きず、その設定を使っている人の環境でだけ弾かれる。
 */
const KM_CSP_ADMINLTE_STYLE_HASH = 'sha256-DfdLro2xePi/wEA0bTkPBdQ4bwjyQ17jKg1GTq5ANcc=';

/**
 * このリクエストの nonce。**1リクエスト内では同じ値**を返す(複数のインライン
 * script に別々の値を振ると、後から出した方が弾かれる)。
 */
function km_csp_nonce(): string
{
    static $nonce = null;
    if ($nonce === null) {
        $nonce = base64_encode(random_bytes(16));
    }

    return $nonce;
}

/**
 * インライン `<script>` に付ける属性。エスケープ済みの ` nonce="…"` を返す。
 *
 * ページごとに `km_e()` / `km_home_e()` などエスケープ関数が違うので、
 * **属性の形にしてここで完結させる**(付け忘れ・書き間違いの余地を減らす)。
 */
function km_csp_nonce_attr(): string
{
    return ' nonce="' . htmlspecialchars(km_csp_nonce(), ENT_QUOTES | ENT_SUBSTITUTE, 'UTF-8') . '"';
}

/**
 * プロファイルごとのディレクティブを組む。
 *
 * @param string $profile 'admin' | 'admin-geo' | 'admin-camera' | 'public' | 'camera' | 'contact' | 'html-host' | 'editor' | 'code' | 'relay-start'
 */
function km_csp_policy(string $profile): string
{
    $nonce = "'nonce-" . km_csp_nonce() . "'";

    $script = ["'self'", $nonce];

    /*
     * **style にも nonce が要る。** 1.0.1 では script-src にしか入れておらず、
     * nonce を付けた `<style>` が弾かれていた(faq.php / contact.php / map-editor.php の
     * 見た目が崩れたまま気付かなかった。コンソールを見るだけでは拾えず、
     * 実際の描画 —— 要素に sheet が付いているか —— を見て初めて分かった)。
     *
     * nonce を足しても **style 属性は許可されない**(属性には nonce もハッシュも効かない)ので、
     * 「style="…" を全廃した」1.0.1 の方針はそのまま維持される。
     */
    $style = ["'self'", $nonce];
    $connect = ["'self'"];
    $frame = ["'none'"];
    $img = ["'self'", 'data:'];

    if ($profile === 'camera' || $profile === 'admin-camera') {
        /*
         * カメラの景色で今いる場所(段 20-C。2026-11-24)。公開の /camera.php と管理画面の admin/panorama-embed.php **だけ**。
         * MediaPipe の Image Embedder は WebAssembly なので 'wasm-unsafe-eval' が要る(WASM のコンパイルだけを許す。
         * JS の eval・new Function は許さない —— 1.2.2 の中身に 0 件と確かめた。vendor-web/mediapipe/NOTICE.md)。
         * **'unsafe-eval' は足さない。** 地図本体(/)は 'public' のまま(WASM を許さない)。
         * connect-src は 'self' のまま: ライブラリが使い方の記録を Google(odml.pa.googleapis.com)へ送ろうとするのを、ブラウザが止める
         */
        $script[] = "'wasm-unsafe-eval'";
    }

    if ($profile === 'admin' || $profile === 'admin-geo' || $profile === 'admin-camera') {
        // AdminLTE が差し込む reduce-motion 用の <style> を通す
        $style[] = "'" . KM_CSP_ADMINLTE_STYLE_HASH . "'";
        // WebSocket の宛先(Soketi の wss)は 2026-11-02 に Soketi ごと外した。管理画面がブラウザから張る WebSocket はもう無い
    }

    if ($profile === 'admin-geo') {
        /*
         * 訪問者の位置(admin/visitors.php だけ。2026-10-06)。**管理者のブラウザが** IP から国・都市を引く
         * (利用者の指示「変換はクライアントで」)。ipwho.is が使えなければ api.country.is で国だけ。
         * どちらも鍵なし・CORS あり。**訪問者の IP がこの 2 か所へ渡る**ので、ほかのページには足さない。
         */
        $connect[] = 'https://ipwho.is';
        $connect[] = 'https://api.country.is';
    }

    if ($profile === 'contact' || $profile === 'html-host') {
        /*
         * reCAPTCHA。**このプロジェクト唯一の意図的な外部依存**で、自前ホストできない。
         * スクリプトは google.com、部品は gstatic.com、チェックボックスの本体は iframe。
         */
        /*
         * **パスまで絞る(`/recaptcha/`)。** 以前は `https://www.google.com` をオリジンごと
         * 許していた(security-review-2026-09-10 の 14)。同じオリジンには JSONP を返す口が
         * 他にもあり、CSP の抜け道として知られている。reCAPTCHA が読むのは
         * `/recaptcha/api.js`・`/recaptcha/enterprise.js` と `www.gstatic.com/recaptcha/releases/…`。
         */
        $script[] = 'https://www.google.com/recaptcha/';
        $script[] = 'https://www.gstatic.com/recaptcha/';
        $frame = ['https://www.google.com/recaptcha/'];
        $style[] = 'https://www.gstatic.com/recaptcha/';
    }

    if ($profile === 'html-host') {
        /*
         * HTML 展開サイトの道具のページ(html.php。2026-11-05)。見せる側(html.<ドメイン>)の bridge.html を
         * 見えない iframe で開き、ブラウザの中(IndexedDB と Service Worker)に置く(lib/html-host.php)。
         * 枠に許すのは reCAPTCHA(使い始める前の確認。上の contact と同じ)と見せる側のオリジンだけ。
         * 上げたものを本体のオリジンで動かすことはない
         */
        $frame[] = km_site_html_origin();
    }

    $font = ["'self'"];
    $worker = null;
    if ($profile === 'editor') {
        /*
         * Web Code Editor(editor/index.php。2026-11-08)。
         *
         * - **style だけ 'unsafe-inline'(nonce を外す)。** Monaco は行・行番号・選択の帯を
         *   `<div style="top:…">` の文字列で組んで innerHTML に入れる(viewLine.js・lineNumbers.js など 19 か所。
         *   0.57.0 で確かめた)。style 属性は nonce では通せないので、属性ごと許すしかない。
         *   **nonce と 'unsafe-inline' は一緒に書くと 'unsafe-inline' が無視される**ので、style-src から nonce を外す。
         *   このページに他人の書いたものは出ない(書いた本人の端末の中だけ)。**台本は nonce のまま**(eval も無し)
         * - worker は同じオリジンのファイル(Vite の ?worker)。blob: は許さない
         * - プレビューは見せる側(html.<ドメイン>/editor-run.html)の枠だけ
         * - フォントは Monaco の codicon(同じオリジン)
         */
        $style = ["'self'", "'unsafe-inline'"];
        $frame = [km_site_html_origin()];
        $font[] = 'data:';
        $worker = ["'self'"];
    }

    if ($profile === 'code') {
        /*
         * VS Code 型のエディタ(code/index.php。段 11。2026-11-08)。11-0 で 'editor' と同じ厳しさを Report-Only で
         * 送って数え、足りなかったものだけを足した(status.md の 11-08「段 11-0」):
         *
         * - **'unsafe-eval' は足さない**(本体のページでは要らなかった)。'wasm-unsafe-eval' は TextMate の色分け(oniguruma の WASM)
         * - worker は VS Code の既定どおり blob の起動の台本から読む(翻訳を渡すため。直にファイルから起こすと、
         *   その worker にサイト既定の CSP が付いて WASM が止まる)→ worker-src に blob:
         * - style は 'editor' と同じ理由で 'unsafe-inline'(VS Code も style="…" を組む)
         * - 枠: 拡張機能ホストと webview は別のオリジン webview.<ドメイン>(11-3。km_site_webview_origin)。
         *   本体のオリジン('self')の枠は許さない。html.<ドメイン> はプレビュー(editor-run.html)
         */
        $script[] = "'wasm-unsafe-eval'";
        $style = ["'self'", "'unsafe-inline'"];
        $frame = [km_site_webview_origin(), km_site_html_origin()];
        $font[] = 'data:';
        $worker = ["'self'", 'blob:'];
    }

    $formAction = ["'self'"];
    if ($profile === 'relay-start') {
        /*
         * Web 中継の入口(relay.php。段 17。2026-11-19)。札を POST のフォームで中継(acsess.<ドメイン>)へ送る。
         * 札を URL に載せないため(指示書「トークンをURLクエリに含めない」)。送り先に足すのは中継のオリジンだけ
         */
        require_once __DIR__ . '/relay.php';
        $relayOrigin = km_relay_config()['publicUrl'];
        if ($relayOrigin !== '') {
            $formAction[] = $relayOrigin;
        }
    }

    $directives = [
        "default-src 'self'",
        'script-src ' . implode(' ', $script),
        'style-src ' . implode(' ', $style),
        'img-src ' . implode(' ', $img),
        'font-src ' . implode(' ', $font),
        'connect-src ' . implode(' ', $connect),
        'frame-src ' . implode(' ', $frame),
        "object-src 'none'",
        "base-uri 'none'",
        'form-action ' . implode(' ', $formAction),
        "frame-ancestors 'self'",
    ];
    if ($worker !== null) {
        $directives[] = 'worker-src ' . implode(' ', $worker);
    }

    return implode('; ', $directives);
}

/** レポートのみで動かすか(env で切り替える。既定は強制)。 */
function km_csp_report_only(): bool
{
    $value = getenv('KM_CSP_REPORT_ONLY');

    return is_string($value) && trim($value) === '1';
}

/**
 * ヘッダーを送る。**出力が始まる前に呼ぶこと**(HTML を書き出したあとでは効かない)。
 */
function km_csp_send(string $profile = 'admin'): void
{
    if (headers_sent()) {
        // ここに来るのは組み込み順の間違い。黙って諦めず気付けるようにする
        error_log('km_csp_send(): 既に出力が始まっているため CSP を送れませんでした。');

        return;
    }

    $header = km_csp_report_only()
        ? 'Content-Security-Policy-Report-Only'
        : 'Content-Security-Policy';

    header($header . ': ' . km_csp_policy($profile));
}
