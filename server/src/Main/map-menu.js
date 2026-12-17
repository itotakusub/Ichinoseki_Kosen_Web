/*
 * 地図のメニュー(段 43。2026-12-17)。左下の帯は「探す・検索・メニュー」の 3 つだけにし、ほかの操作はここのタイルにまとめる。
 *
 * それまでは 7〜9 個のボタンが横に並び、スマホでは横に送らないと見えず、絵だけの丸で名前も出ていなかった。
 *
 * - 帯のボタンは消さない。**隠して、タイルから押す**(それぞれの部品 —— 表示調整・予定・案内など —— は今までどおり帯に足せばよい)。
 *   この台本が読めなければ隠れないので、前の並びのまま使える(印は帯の km-has-menu)
 * - いつもの 8 つのほかは、帯に在るものだけを後ろに並べる(予定・ポスター・案内チャット・デバッグ・不具合の報告)
 * - 左の引き出し(Main/km-sheet.js)に出す。押したら先に引き出しを閉じてから動かす(閉じる動きと開く動きは同じ描画の中なので、ちらつかない)
 */
(function () {
    'use strict';

    const KEY = 'menu';
    const bar = document.getElementById('km-action-bar');
    const sheet = window.KmSheet;
    if (!bar || !sheet || window.isAdmin) return;

    function el(tag, className, text) {
        const node = document.createElement(tag);
        if (className) node.className = className;
        if (text !== undefined) node.textContent = text;
        return node;
    }

    /** 帯の中のボタンを代わりに押す。無ければ null(そのタイルは出さない) */
    function press(selector) {
        const target = bar.querySelector(selector);
        return target ? function () { target.click(); } : null;
    }

    /** いつもの 8 つ。[絵, 名前, 押したとき]。押したときが null のものは出さない(テスト用アカウントには履歴もアプリと案内も無い) */
    function mainTiles() {
        const history = window.KmUserHistory;
        const openHistory = function (tab) { return history && history.open ? function () { history.open(tab); } : null; };
        const entry = window.kmEntry;
        // お知らせのスイッチが OFF なら index.php がリンクを置かない(最初の画面と同じ見方)
        const notice = document.querySelector('a[href="/notice.php"]');
        return [
            ['explore', '行き先を探す', entry ? function () { entry.open(); } : null],
            ['place', '近く', entry ? function () { entry.open('nearby'); } : null],
            ['directions_walk', '経路の設定', window.KmAppUi && window.KmAppUi.openRouteOptions ? function () { window.KmAppUi.openRouteOptions(); } : null],
            ['bookmark', 'ブックマーク', openHistory('bookmarks')],
            ['history', '履歴', openHistory('places')],
            ['campaign', 'お知らせ', notice ? function () { window.location.href = '/notice.php'; } : null],
            ['info', 'アプリと案内', press('#info-panel-toggle')],
            ['tune', '表示調整', press('.km-tuning-open')],
        ].filter(function (tile) { return tile[2] !== null; });
    }

    /** 帯に在る、ほかのボタン(予定・ポスター・案内・デバッグ・不具合)。不具合は最後 */
    function extraButtons() {
        const shown = '[data-km-entry-open], .km-appui-search, .km-menu-open, #info-panel-toggle, .km-tuning-open, .km-history-btn';
        return Array.from(bar.querySelectorAll(':scope > .km-action-btn'))
            .filter(function (node) { return !node.matches(shown) && !node.hidden; })
            .sort(function (a, b) { return Number(a.matches('.km-bug-btn')) - Number(b.matches('.km-bug-btn')); });
    }

    function fill(tile, icon, label) {
        const box = el('span', 'km-menu-icon');
        box.setAttribute('aria-hidden', 'true');
        if (icon) box.appendChild(icon);
        tile.append(box, el('span', 'km-menu-label', label));
        return tile;
    }

    function tile(icon, label, run) {
        const b = el('button', 'km-menu-tile');
        b.type = 'button';
        b.addEventListener('click', function () {
            sheet.close(KEY);
            // 次に開く物(アプリと案内など)は、閉じたときに今の場所へ戻る。消えたタイルではなくメニューのボタンを今の場所にしておく
            button.focus({ preventScroll: true });
            run();
        });
        return fill(b, icon, label);
    }

    function copyOf(source) {
        const icon = source.querySelector('.km-icon');
        const label = source.querySelector('.km-action-label');
        const name = (label || source).textContent.trim();
        const picture = icon ? icon.cloneNode(true) : null;
        if (source.tagName !== 'A') return tile(picture, name, function () { source.click(); });
        // リンクはリンクのまま(別のタブで開く・長押しで URL を写す、がそのまま効く)
        const a = el('a', 'km-menu-tile');
        a.href = source.href;
        if (source.target) { a.target = source.target; a.rel = source.rel; }
        if (source.getAttribute('aria-label')) a.setAttribute('aria-label', source.getAttribute('aria-label'));
        a.addEventListener('click', function () { sheet.close(KEY); });
        return fill(a, picture, name);
    }

    function openMenu() {
        if (sheet.isOpen(KEY)) { sheet.close(KEY); return; }
        const box = el('div', 'km-menu');
        const grid = el('div', 'km-menu-grid');
        mainTiles().forEach(function (item) { grid.appendChild(tile(window.kmIcon(item[0]), item[1], item[2])); });
        box.appendChild(grid);
        const extras = extraButtons();
        if (extras.length > 0) {
            const more = el('div', 'km-menu-grid km-menu-more');
            extras.forEach(function (source) { more.appendChild(copyOf(source)); });
            box.appendChild(more);
        }
        sheet.open({ key: KEY, icon: 'menu', title: 'メニュー', content: box, onClose: function () { sync(false); } });
        sync(true);
    }

    const button = el('button', 'km-action-btn km-menu-open');
    button.type = 'button';
    button.title = 'メニュー';
    button.appendChild(el('span', 'km-action-icon')).append(window.kmIcon('menu'));
    button.appendChild(el('span', 'km-action-label', 'メニュー'));
    button.addEventListener('click', openMenu);

    function sync(open) {
        button.classList.toggle('is-active', open);
        button.setAttribute('aria-expanded', String(open));
    }
    sync(false);
    bar.appendChild(button);
    bar.classList.add('km-has-menu');
}());
