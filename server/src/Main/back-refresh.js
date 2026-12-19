/*
 * 戻るボタンで戻った地図のサインインの状態を確かめる(2026-10-25、利用者の報告「posters.php からブラウザの戻るボタンで
 * 地図へ戻ると、ログインが切れている(ログインボタンを押すとすぐ入れる)」)。
 *
 * 戻るボタンでは、ブラウザが前の画面をメモリから戻すことがある(bfcache。Safari や最近の Chrome は no-store の画面でも戻す)。
 * その画面がサインインする前に描いたものだと、セッションは生きているのに右上に「ログイン」が出る。
 *
 * **メモリから戻ったときだけ**(pageshow の persisted)api/session-state.php に聞き、描いたときの状態
 * (index.php の <meta name="km-logged-in">)と違えば読み直す。同じなら何もしない(地図の位置・開いている欄はそのまま)。
 * 普通に開いたときは聞かない(来場者の多い日に要求を増やさない)。聞けなければ何もしない。
 *
 * サインインした人だけの画面(meta に data-km-private。管理画面・アカウント設定など。lib/device-mark.php)では、
 * さらに次のことをする(2026-12-19、段 48。調査の F032・F040「ログアウトしたあと『戻る』で前の画面が見える」):
 *   - 離れるときに画面を隠しておき、戻ったら、まだ入っていると分かってから見せる。出ていたら読み直す(ログインの画面になる)
 *   - **いつも読み直すことはしない** —— 入ったままなら、書きかけの入力を残す
 *   - 開いたままのタブに戻ったときも聞く(別のタブの地図からログアウトしたとき)。10 秒に 1 回まで
 */
(function () {
    'use strict';

    const WATCH_MIN_MS = 10 * 1000;

    function pageMeta() { return document.querySelector('meta[name="km-logged-in"]'); }
    function isPrivate(meta) { return !!meta && meta.hasAttribute('data-km-private'); }
    function hide(hidden) { document.documentElement.style.visibility = hidden ? 'hidden' : ''; }

    /** いまサインインしているか。true / false / null(聞けなかった) */
    function ask() {
        return fetch('/api/session-state.php', { credentials: 'same-origin', cache: 'no-store' })
            .then(function (response) { return response.ok ? response.json() : null; })
            .then(function (data) { return data && typeof data.loggedIn === 'boolean' ? data.loggedIn : null; })
            .catch(function () { return null; });
    }

    window.addEventListener('pagehide', function (event) {
        if (event.persisted && isPrivate(pageMeta())) hide(true);
    });

    window.addEventListener('pageshow', function (event) {
        if (!event.persisted) return;
        const meta = pageMeta();
        if (!meta) return;
        const shown = meta.getAttribute('content') === '1';
        const guarded = isPrivate(meta);
        if (guarded) hide(true);
        ask().then(function (loggedIn) {
            if (loggedIn === null) {
                // 地図は今の画面のまま。サインインした人だけの画面は、確かめられないまま見せない
                if (guarded) window.location.reload();
                return;
            }
            if (loggedIn !== shown) {
                window.location.reload();
                return;
            }
            if (guarded) hide(false);
        });
    });

    let lastAsked = 0;
    document.addEventListener('visibilitychange', function () {
        if (document.visibilityState !== 'visible' || !isPrivate(pageMeta())) return;
        const now = Date.now();
        if (now - lastAsked < WATCH_MIN_MS) return;
        lastAsked = now;
        // 聞けなかったとき(null)は何もしない。通信が一度切れただけで、書きかけの入力を消さない
        ask().then(function (loggedIn) { if (loggedIn === false) window.location.reload(); });
    });
}());
