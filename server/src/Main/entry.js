// entry.js
//
// 最初の画面(2026-10-30、高専祭の振り返りのフェーズ 3 の 1。利用者の答え「最初の画面で選ばせる」)。
//
// 振り返り: 「地図を開いても、どこを押せばよいか分からない」「高齢の方には難しい」。地図を開くと、大きなボタンで探し方を聞く。
// 段 43(2026-12-17、利用者の承認した形)から: 一番上に検索の窓、その下に 2 列のタイル
//   部屋の名前 / ジャンル / 近く / 企画の番号(会期中は先頭) / 履歴 / ブックマーク / QR で今いる場所 と「すぐ地図へ」
// 窓に打つとタイルの代わりに候補が並ぶ(それまでの「キーワードから」。1 画面進まなくてよくなった)。
// 選ぶと 1 画面ずつ進む: 探す → 行き先を選ぶ → 「地図で見る」か「道順(出発地を選ぶ)」→ 経路。どの画面からでも地図へ出られる。
//
// - 探すのは地図の検索と同じ一致率・同じアイコン(app.js の window.kmEntryApi)。ジャンルは kmEntryApi.genres() の並び
//   (中身は app.js の KM_GENRES。フェーズ 3 の 2)。押すと kmEntryApi.showGenre で左の引き出しに一覧を出す
//   (段 41 までは上のチップ #km-category-chips を読んでいた。チップは隠したままだったので外した)
// - 「次から最初の画面を出さない」を端末に覚える(localStorage。サーバーへ送らない)。展示の PC(テスト用アカウント)では出さない
// - 共有のリンク(部屋の QR・場所・経路)から来た人には出さない(開いた場所が隠れる)。地図が開けないとき(錠)も出さない
// - チュートリアルは自動では始めない(tutorial.js が window.kmEntry を見る)。この画面の「使い方を見る」から呼ぶ
// - 下の操作の帯の「探す」からいつでも開き直せる(data-km-entry-open)。地図のメニュー(Main/map-menu.js)の「近く」は open('nearby')
// - 「すぐ地図へ」で閉じたときだけ、広告を出す(Main/tutorial-end.js の kmShowAd。セッションで 1 回)。行き先を選んだ人には出さない

(function () {
    'use strict';

    const SKIP_KEY = 'km-entry-skip';
    const testMode = document.querySelector('meta[name="km-test-mode"]') !== null;
    const fromShare = document.querySelector('meta[name="km-from-share"]') !== null;

    // チュートリアルに「この画面がある」ことを知らせる(読み込みの順: entry.js → tutorial.js)
    window.kmEntry = { open: function (step) { open(step); } };

    let layer = null;
    let panel = null;
    let lastFocus = null;
    let chosen = null;
    // 行き先を選ぶ前の画面(「もどる」の先)と、「近く」のもとにした場所(出発地の候補に出す)
    let chosenBack = null;
    let nearBase = null;

    function skipped() {
        if (testMode) return false;
        try {
            return window.localStorage.getItem(SKIP_KEY) === '1';
        } catch (e) {
            return false;
        }
    }

    function setSkipped(value) {
        try {
            if (value) window.localStorage.setItem(SKIP_KEY, '1');
            else window.localStorage.removeItem(SKIP_KEY);
        } catch (e) {
            // 覚えられなくても動く(次に開いたときにまた出るだけ)
        }
    }

    function el(tag, className, text) {
        const node = document.createElement(tag);
        if (className) node.className = className;
        if (text !== undefined) node.textContent = text;
        return node;
    }

    /** 頭の絵。英小文字の名前は Main/icons.svg の絵、ほか(← ✕)は文字の記号のまま(段 42) */
    function iconSpan(icon) {
        const span = el('span', 'km-entry-icon');
        span.setAttribute('aria-hidden', 'true');
        span.append(/^[a-z0-9_]+$/.test(icon) ? window.kmIcon(icon) : icon);
        return span;
    }

    function button(className, icon, label, onClick) {
        const b = el('button', className);
        b.type = 'button';
        if (icon) b.appendChild(iconSpan(icon));
        b.appendChild(el('span', 'km-entry-label', label));
        // 読み上げの名前を明示する(2026-11-22、検証 #22。スクリーンリーダーで名前の無いボタンになっていた)
        if (label) b.setAttribute('aria-label', label);
        b.addEventListener('click', onClick);
        return b;
    }

    function build() {
        layer = el('div', 'km-entry');
        layer.id = 'km-entry';
        panel = el('div', 'km-entry-panel');
        panel.setAttribute('role', 'dialog');
        panel.setAttribute('aria-modal', 'true');
        panel.setAttribute('aria-labelledby', 'km-entry-title');
        layer.appendChild(panel);
        layer.addEventListener('keydown', onKey);
        document.body.appendChild(layer);
    }

    /** 画面を入れ替える。見出し・戻る・閉じるはどの画面にも付ける */
    function show(title, body, backTo, firstSelector) {
        // 画面を替えたらカメラは止める(下の startQrCamera。検証 #46)
        stopQrCamera();
        panel.replaceChildren();
        const head = el('div', 'km-entry-head');
        if (backTo) {
            head.appendChild(button('km-entry-back', '←', 'もどる', backTo));
        }
        const h = el('h2', 'km-entry-title', title);
        h.id = 'km-entry-title';
        head.appendChild(h);
        const close = button('km-entry-close', '✕', '地図へ', function () { closeToMap(true); });
        close.setAttribute('aria-label', '閉じて地図を見る');
        head.appendChild(close);
        panel.appendChild(head);
        panel.appendChild(body);
        // 最初の画面は窓ではなくタイルに(firstSelector)。窓に入れると、スマホでは開いたとたんにキーボードがタイルを隠す
        const first = panel.querySelector(firstSelector || 'input, .km-entry-choice, .km-entry-result, .km-entry-action');
        if (first) first.focus();
    }

    function home() {
        chosen = null;
        nearBase = null;
        const body = el('div', 'km-entry-body');
        // 現在地の QR から来た人には、どこにいることになっているかを見せる(道順の出発地になる)
        const here = typeof window.kmHere === 'function' ? window.kmHere() : null;
        if (here) body.appendChild(window.kmIconText(el('p', 'km-entry-here'), 'place', '今いる場所: ' + here.name));
        /*
         * Beta「カメラの景色で今いる場所を探す」(段 20-C。2026-11-24)。カメラと WASM は別のページ /camera.php で使う
         * (地図本体の CSP は変えない)。選んだ場所で /?here= に戻ると、上の「今いる場所」が出る
         */
        if (typeof window.kmBeta === 'function' && window.kmBeta('betaCamera')) {
            const camera = el('div', 'km-entry-actions');
            camera.appendChild(button('km-entry-action', 'landscape', '景色で今いる場所を探す(Beta)', function () {
                window.location.href = '/camera.php';
            }));
            body.appendChild(camera);
        }
        const browse = el('div', 'km-entry-browse');
        const search = searchBox(MODES.keyword, '行き先の名前を入れて探す', null, function (item) {
            // 打った言葉は「検索した言葉」に残す(左下の「検索」の窓と同じ。候補を選んだときだけ)
            window.dispatchEvent(new CustomEvent('km:search', { detail: { text: search.input.value.trim() } }));
            picked(item, home);
        }, function (empty) { browse.hidden = !empty; });
        body.append(search.input, search.list, browse);
        const grid = el('div', 'km-entry-choices km-entry-tiles');
        /*
         * 会期の外は「企画の番号」を後ろに回す(2026-11-22、検証 #21。使えない番号のボタンが一番目にあり、選ばれた状態で開いていた)
         */
        const numberChoice = button('km-entry-choice', 'pin', '企画の番号', function () { finder('number'); });
        if (inEvent()) grid.appendChild(numberChoice);
        grid.appendChild(button('km-entry-choice', 'meeting_room', '部屋の名前', function () { finder('room'); }));
        grid.appendChild(button('km-entry-choice', 'category', 'ジャンル', genres));
        grid.appendChild(button('km-entry-choice', 'place', '近く', function () { nearby(null); }));
        if (!inEvent()) grid.appendChild(numberChoice);
        // 履歴とブックマーク(Main/user-history.js)は、展示の PC(テスト用アカウント)には無い
        if (window.KmUserHistory && window.KmUserHistory.placeIds) {
            grid.appendChild(button('km-entry-choice', 'history', '履歴', function () { saved('places'); }));
            grid.appendChild(button('km-entry-choice', 'bookmark', 'ブックマーク', function () { saved('bookmarks'); }));
        }
        grid.appendChild(button('km-entry-choice km-entry-choice-wide', 'photo_camera', 'QR で今いる場所を決める', function () { qrHelp(null); }));
        grid.appendChild(button('km-entry-choice km-entry-choice-map', 'map', 'すぐ地図へ', function () { closeToMap(true); }));
        browse.appendChild(grid);

        const foot = el('div', 'km-entry-foot');
        // チュートリアルのスイッチが OFF なら、index.php が案内のボタンを置かない(ここにも出さない)
        const tutorialButton = document.querySelector('[data-km-tutorial-open]');
        if (tutorialButton) {
            foot.appendChild(button('km-entry-link', 'help_outline', '使い方を見る', function () {
                closeToMap(false);
                tutorialButton.click();
            }));
        }
        /*
         * お知らせは下の 1 行(プランの「お知らせは最初の画面の下の 1 行」)。一覧のページへ。
         * スイッチが OFF なら index.php が設定の中にリンクを置かないので、ここにも出さない(新しいお知らせは「はじめに」が先に出している)
         */
        const noticeLink = document.querySelector('a[href="/notice.php"]');
        if (noticeLink) {
            const a = el('a', 'km-entry-link');
            a.href = '/notice.php';
            a.append(iconSpan('campaign'), el('span', 'km-entry-label', 'お知らせ'));
            foot.appendChild(a);
        }
        // 言語の切り替え(2026-10-30。Main/i18n.js が押したときを拾い、英語のときは「日本語」に書き換える)
        const langSwitch = window.kmIconText(el('button', 'km-entry-link km-lang-switch'), 'language', 'English');
        langSwitch.type = 'button';
        langSwitch.setAttribute('data-km-lang-switch', '');
        langSwitch.setAttribute('translate', 'no');
        foot.appendChild(langSwitch);
        if (!testMode) {
            const label = el('label', 'km-entry-skip');
            const box = el('input');
            box.type = 'checkbox';
            box.checked = skipped();
            box.addEventListener('change', function () { setSkipped(box.checked); });
            label.append(box, document.createTextNode('次からこの画面を出さない(下の「探す」で開けます)'));
            foot.appendChild(label);
        }
        body.appendChild(foot);
        show('どこへ行きますか?', body, null, '.km-entry-choice');
    }

    /** 文字で探したときに並べる上限(検証 #5) */
    const KM_ENTRY_RESULT_LIMIT = 80;

    /** いまイベントの会期か(地図データの event。app.js が window.graphData に置く) */
    function inEvent() {
        return Boolean(window.graphData && window.graphData.event);
    }

    const MODES = {
        number: { title: 'ポスター・企画の番号', placeholder: '例: 12', inputmode: 'numeric', types: null },
        // 例の言葉は会期の外でも当たるものにする(2026-11-22、検証 #4。「受付」は会期の外は 0 件だった)。会期中だけ企画の言葉
        keyword: { title: 'キーワード', placeholder: '例: トイレ、食堂、図書館', eventPlaceholder: '例: 電算部、たこ焼き、受付', inputmode: 'text', types: null },
        room: { title: '部屋の名前', placeholder: '例: 2-1、物理実験室', inputmode: 'text', types: ['room'] },
    };

    /** 候補の一覧(押すと onPick)。extra(item) があれば、名前の下の行に足す言葉(「近く」の距離) */
    function resultList(list, items, onPick, extra) {
        const api = window.kmEntryApi;
        items.forEach(function (item) {
            const li = el('li');
            const b = el('button', 'km-entry-result');
            b.type = 'button';
            b.appendChild(api.icon(item));
            const text = el('span', 'km-entry-result-text');
            text.append(el('b', '', item.name), el('small', '', api.sub(item)));
            const more = extra ? extra(item) : '';
            if (more) text.appendChild(el('small', 'km-entry-result-more', more));
            b.appendChild(text);
            b.addEventListener('click', function () { onPick(item); });
            li.appendChild(b);
            list.appendChild(li);
        });
    }

    /** 文字で探す窓と、その候補。onChange(empty) は打つたび(空かどうか) */
    function searchBox(conf, label, opts, onPick, onChange) {
        const api = window.kmEntryApi;
        const input = el('input', 'km-entry-input');
        input.type = 'search';
        input.placeholder = conf.eventPlaceholder && inEvent() ? conf.eventPlaceholder : conf.placeholder;
        input.setAttribute('inputmode', conf.inputmode);
        input.setAttribute('aria-label', label);
        input.autocomplete = 'off';
        input.spellcheck = false;
        const list = el('ul', 'km-entry-results');
        list.setAttribute('aria-live', 'polite');
        const onlyRoutable = !!(opts && opts.onlyRoutable);
        input.addEventListener('input', function () {
            list.replaceChildren();
            const query = input.value.trim();
            if (onChange) onChange(query === '');
            if (query === '' || !api) return;
            // 上限は広く取る(2026-11-22、検証 #5。12 件で切ると、1F と外のトイレだけで埋まり 2F より上が出なかった。一覧は送れる)
            let items = api.search(query, { types: conf.types, onlyRoutable: onlyRoutable, limit: KM_ENTRY_RESULT_LIMIT });
            if (items.length === 0) {
                // もしかして(2026-10-30、振り返りのフェーズ 4 の 2)。近いものが 1 件あれば、それを候補に出す
                const guess = typeof api.suggest === 'function' ? api.suggest(query, { types: conf.types, onlyRoutable: onlyRoutable }) : null;
                list.appendChild(el('li', 'km-entry-empty', guess
                    ? '見つかりませんでした。もしかして、こちらですか？'
                    : '見つかりませんでした。ほかの言葉か、もどって別の探し方を試してください。'));
                if (!guess) return;
                items = [guess];
            }
            resultList(list, items, onPick);
        });
        return { input: input, list: list };
    }

    /** 文字で探す画面(番号・部屋・出発地・近くのもとにする場所) */
    function finder(mode, onPick, opts) {
        const conf = MODES[mode] || MODES.keyword;
        const body = el('div', 'km-entry-body');
        const again = function () { finder(mode, onPick, opts); };
        const search = searchBox(conf, conf.title, opts, onPick || function (item) { picked(item, again); });
        body.append(search.input, search.list);
        show(opts && opts.title ? opts.title : conf.title + 'で探す', body, opts && opts.back ? opts.back : home);
    }

    /** 履歴(開いた場所)・ブックマークから行き先を選ぶ(段 43)。which は places か bookmarks */
    function saved(which) {
        const history = window.KmUserHistory;
        const api = window.kmEntryApi;
        const body = el('div', 'km-entry-body');
        // 地図に無い地点(消えた・見てよくない地点)は出さない
        const items = history.placeIds(which).map(function (id) { return api.item(id); }).filter(Boolean);
        if (items.length === 0) {
            body.appendChild(el('p', 'km-entry-empty', which === 'bookmarks' ? '地点の詳細の ☆ でブックマークできます。' : 'まだありません。'));
        } else {
            const list = el('ul', 'km-entry-results');
            resultList(list, items, function (item) { picked(item, function () { saved(which); }); });
            body.appendChild(list);
        }
        // 経路や検索した言葉・消すのは、いつもの一覧で
        body.appendChild(button('km-entry-link', 'history', '履歴とブックマークをすべて見る', function () {
            closeToMap(false);
            history.open(which);
        }));
        show(which === 'bookmarks' ? 'ブックマーク' : '開いた場所', body, home);
    }

    /**
     * 近く(段 43): もとにする場所から、同じ階の場所を近い順に。今いる場所(現在地の QR)が分かっていればそこから、無ければ場所を聞く。
     * ジャンルで絞ると、同じ階に無いときのために、ほかの階も後ろに出す(app.js の kmEntryApi.nearby)
     */
    function nearby(base, genreKey) {
        const api = window.kmEntryApi;
        const from = base || (typeof window.kmHere === 'function' ? window.kmHere() : null);
        if (!from) { nearbyBase(); return; }
        nearBase = from;
        const body = el('div', 'km-entry-body');
        body.appendChild(window.kmIconText(el('p', 'km-entry-here'), 'place', 'ここの近く: ' + from.name));
        body.appendChild(button('km-entry-link', 'explore', '別の場所の近くを見る', nearbyBase));
        const chips = el('div', 'km-entry-chips');
        chips.setAttribute('role', 'group');
        chips.setAttribute('aria-label', 'ジャンルで絞る');
        [{ key: '', label: 'すべて' }].concat(api.genres()).forEach(function (genre) {
            const on = (genreKey || '') === genre.key;
            const chip = el('button', 'km-entry-chip' + (on ? ' is-on' : ''));
            chip.type = 'button';
            chip.setAttribute('aria-pressed', String(on));
            if (genre.icon) window.kmIconText(chip, genre.icon, genre.label); else chip.textContent = genre.label;
            chip.addEventListener('click', function () { nearby(from, genre.key); });
            chips.appendChild(chip);
        });
        body.appendChild(chips);
        const found = api.nearby(from, genreKey || '');
        const pick = function (item) { picked(item, function () { nearby(from, genreKey); }); };
        const list = el('ul', 'km-entry-results');
        const meters = new Map(found.same.map(function (row) { return [row.item, row.meters]; }));
        resultList(list, found.same.map(function (row) { return row.item; }), pick, function (item) { return window.KmNearby.distanceText(meters.get(item)); });
        if (found.same.length === 0) list.appendChild(el('li', 'km-entry-empty', 'この階にはありません。'));
        if (found.other.length > 0) {
            list.appendChild(el('li', 'km-entry-group', 'ほかの階'));
            resultList(list, found.other, pick);
        }
        body.appendChild(list);
        show('近くを探す', body, home, '.km-entry-chip.is-on');
    }

    /** 近くのもとにする場所を決める(QR か名前) */
    function nearbyBase() {
        finder('keyword', function (item) { nearby(item); }, { title: 'どこの近くを探しますか?' });
        const body = panel.querySelector('.km-entry-body');
        const quick = el('div', 'km-entry-actions km-entry-start-quick');
        const here = typeof window.kmHere === 'function' ? window.kmHere() : null;
        if (here) quick.appendChild(button('km-entry-action km-entry-action-route', 'place', '今いる場所(' + here.name + ')の近く', function () { nearby(here); }));
        quick.appendChild(button('km-entry-action', 'photo_camera', '校内の QR を読む', function () { qrHelp(null, function () { nearby(null); }); }));
        body.insertBefore(quick, body.firstChild);
        body.insertBefore(el('p', 'km-entry-lead', 'または、近くにある場所の名前で探す:'), quick.nextSibling);
    }

    /** ジャンル: app.js の並び(当てはまる所の無いジャンルは来ない)。押すと地図の側で一覧を出す */
    function genres() {
        const body = el('div', 'km-entry-body');
        const grid = el('div', 'km-entry-choices km-entry-genres');
        const api = window.kmEntryApi;
        const list = api && typeof api.genres === 'function' ? api.genres() : [];
        list.forEach(function (genre) {
            grid.appendChild(button('km-entry-choice', genre.icon, genre.label, function () {
                closeToMap(false);
                api.showGenre(genre.key);
            }));
        });
        body.appendChild(grid);
        show('ジャンルから探す', body, home);
    }

    /** 行き先を選んだ: 地図で見るか、道順か。backTo は「もどる」の先(選んだ一覧) */
    function picked(item, backTo) {
        chosen = item;
        if (backTo) chosenBack = backTo;
        const api = window.kmEntryApi;
        const body = el('div', 'km-entry-body');
        const card = el('div', 'km-entry-chosen');
        card.appendChild(api.icon(item));
        const text = el('span', 'km-entry-result-text');
        text.append(el('b', '', item.name), el('small', '', api.sub(item)));
        card.appendChild(text);
        body.appendChild(card);
        const actions = el('div', 'km-entry-actions');
        actions.appendChild(button('km-entry-action', 'place', '地図で場所を見る', function () {
            closeToMap(false);
            api.open(item);
        }));
        if (item.routable) {
            actions.appendChild(button('km-entry-action km-entry-action-route', 'directions_walk', 'ここへの道順(出発地を選ぶ)', startPicker));
        } else {
            actions.appendChild(el('p', 'km-entry-note', 'この場所へは道順を出せません(地図で場所を見てください)。'));
        }
        body.appendChild(actions);
        show('ここへ行きますか?', body, chosenBack || home);
    }

    /**
     * 出発地を選ぶ。今いる場所(現在地の QR で決めた所)・QR を読む・文字で探す・経路の欄で選ぶ。
     * 今いる場所が分かっていれば一番上に出す(2026-10-30、振り返りのフェーズ 3 の 6)
     */
    function startPicker() {
        const target = chosen;
        if (!target) return home();
        finder('keyword', function (from) {
            closeToMap(false);
            window.kmEntryApi.route(target, from);
        }, {
            title: 'どこから行きますか?',
            onlyRoutable: true,
            back: function () { picked(target); },
        });
        const body = panel.querySelector('.km-entry-body');
        const here = typeof window.kmHere === 'function' ? window.kmHere() : null;
        const quick = el('div', 'km-entry-actions km-entry-start-quick');
        if (here && here.id !== target.id) {
            quick.appendChild(button('km-entry-action km-entry-action-route', 'place', '今いる場所(' + here.name + ')から', function () {
                closeToMap(false);
                window.kmEntryApi.route(target, here);
            }));
        }
        // 「近く」で探したときは、そのもとにした場所も出発地の候補に
        if (nearBase && nearBase.routable && nearBase.id !== target.id && !(here && here.id === nearBase.id)) {
            const base = nearBase;
            quick.appendChild(button('km-entry-action', 'explore', 'ここ(' + base.name + ')から', function () {
                closeToMap(false);
                window.kmEntryApi.route(target, base);
            }));
        }
        quick.appendChild(button('km-entry-action', 'photo_camera', '校内の QR を読む', function () { qrHelp(target); }));
        body.insertBefore(quick, body.firstChild);
        body.insertBefore(el('p', 'km-entry-lead', 'または、出発する場所の名前で探す:'), quick.nextSibling);
        // 文字で探す代わりに、経路の欄(出発地の候補・テスト用の出発地)で選ぶ
        body.appendChild(button('km-entry-link', 'explore', '出発地は経路の欄で選ぶ', function () {
            closeToMap(false);
            window.kmEntryApi.route(target, null);
        }));
    }

    /*
     * 画面の中で QR を読む(2026-11-23、検証 #46。PC やタブレットで地図を開いている人は、この画面から QR を読めなかった)。
     *   - カメラは地図のページ(/)だけ許してある(nginx の Permissions-Policy camera=(self)。ほかのページは camera=())
     *   - 読むのはブラウザの BarcodeDetector。無いブラウザ(iPhone の Safari など)は、今までどおりスマホのカメラで読む手順だけ
     *   - カメラは「カメラで読む」を押したときだけ起こし、画面を替える・閉じる・タブを隠すと必ず止める(stopQrCamera)
     *   - 読めた QR は同じサイトの `?here=<地点の id>` だけ受ける。地点を今いる場所にして(app.js の kmUseHere)、選んだ行き先への経路を出す
     */
    // var にする(show・closeToMap がこの行より前の位置にあり、起動の順によっては宣言前に呼ばれうる)
    var qrStream = null;
    var qrTimer = null;
    function stopQrCamera() {
        if (qrTimer) window.clearTimeout(qrTimer);
        qrTimer = null;
        if (qrStream) qrStream.getTracks().forEach(function (track) { track.stop(); });
        qrStream = null;
    }
    document.addEventListener('visibilitychange', function () { if (document.hidden) stopQrCamera(); });

    /** QR の中身から地点の id(32 字の 16 進)。このサイトの `?here=` でなければ null(index.php の $kmNodeIdParam と同じ形) */
    function hereIdFromQr(text) {
        let url;
        try {
            url = new URL(String(text || ''), window.location.href);
        } catch (e) {
            return null;
        }
        if (url.origin !== window.location.origin) return null;
        const raw = url.searchParams.get('here') || '';
        if (!/^[0-9A-Fa-f-]{32,36}$/.test(raw)) return null;
        const id = raw.replace(/-/g, '').toLowerCase();
        return id.length === 32 ? id : null;
    }

    function canScanQr() {
        return typeof window.BarcodeDetector === 'function' && !!navigator.mediaDevices && typeof navigator.mediaDevices.getUserMedia === 'function';
    }

    /** target は行き先(読めたらそこへの経路を出す)。null なら今いる場所を決めるだけで、決まったら onHere */
    function startQrCamera(target, box, onHere) {
        stopQrCamera();
        box.replaceChildren();
        const video = el('video', 'km-qr-video');
        video.setAttribute('playsinline', '');
        video.muted = true;
        const status = el('p', 'km-entry-note km-qr-status', 'カメラを起こしています…');
        status.setAttribute('role', 'status');
        const retry = function () {
            box.appendChild(button('km-entry-action', 'photo_camera', 'もう一度カメラで読む', function () { startQrCamera(target, box, onHere); }));
        };
        const stop = button('km-entry-link', 'stop', 'カメラを止める', function () {
            stopQrCamera();
            video.remove();
            status.textContent = 'カメラを止めました。';
            stop.remove();
            retry();
        });
        box.append(video, status, stop);
        const fail = function (text) {
            stopQrCamera();
            video.remove();
            stop.remove();
            status.textContent = text;
            retry();
        };
        (async function () {
            try {
                if (typeof window.BarcodeDetector.getSupportedFormats === 'function') {
                    const formats = await window.BarcodeDetector.getSupportedFormats();
                    if (formats.indexOf('qr_code') < 0) return fail('このブラウザは QR を読めません。スマホのカメラで読んでください。');
                }
                const detector = new window.BarcodeDetector({ formats: ['qr_code'] });
                const stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: 'environment' } }, audio: false });
                // 起こしている間に画面を替えた・閉じた
                if (!box.isConnected || !layer || layer.hidden) {
                    stream.getTracks().forEach(function (track) { track.stop(); });
                    return;
                }
                qrStream = stream;
                video.srcObject = stream;
                await video.play();
                status.textContent = '「現在地の QR」をカメラに映してください。';
                const tick = async function () {
                    if (!qrStream) return;
                    try {
                        const codes = await detector.detect(video);
                        for (let i = 0; i < codes.length; i++) {
                            const id = hereIdFromQr(codes[i].rawValue);
                            if (!id) {
                                status.textContent = 'この QR は校内の「現在地の QR」ではありません。';
                                continue;
                            }
                            const here = typeof window.kmUseHere === 'function' ? window.kmUseHere(id) : null;
                            if (!here) {
                                status.textContent = 'この QR の場所は今は案内していません。名前で探してください。';
                                continue;
                            }
                            stopQrCamera();
                            if (!target) {
                                onHere();
                                return;
                            }
                            if (here.id === target.id) {
                                fail('ここが行き先です(' + here.name + ')。');
                                return;
                            }
                            closeToMap(false);
                            window.kmEntryApi.route(target, here);
                            return;
                        }
                    } catch (e) {
                        // 映像がまだ来ていないコマなど。次のコマで読み直す
                    }
                    if (qrStream) qrTimer = window.setTimeout(tick, 300);
                };
                tick();
            } catch (err) {
                fail(err && err.name === 'NotAllowedError'
                    ? 'カメラを使えませんでした(許可されていません)。スマホのカメラで読んでください。'
                    : 'カメラを使えませんでした。スマホのカメラで読んでください。');
            }
        }());
    }

    /*
     * QR の読み方。スマホのカメラで校内の「現在地の QR」を読むと、その場所を今いる場所にした地図が開く(index.php の ?here=)。
     * 読めるブラウザなら、この画面のカメラでも読める(上の startQrCamera)
     */
    function qrHelp(target, onHere) {
        // 行き先を決めずに開いたとき(最初の画面・近く)は、今いる場所が決まったら元の画面へ
        const done = onHere || home;
        const body = el('div', 'km-entry-body');
        if (canScanQr()) {
            const scan = el('div', 'km-qr-scan');
            scan.appendChild(button('km-entry-action km-entry-action-route', 'photo_camera', 'この画面のカメラで読む', function () { startQrCamera(target, scan, done); }));
            body.appendChild(scan);
            body.appendChild(el('p', 'km-entry-lead', 'スマホのカメラで読むときは:'));
        }
        body.appendChild(el('p', 'km-entry-lead', '近くの壁や柱に貼ってある「現在地の QR」を、スマホのカメラで読んでください。'));
        const steps = el('ol', 'km-entry-steps');
        ['スマホのカメラ(または QR を読むアプリ)を開く', 'QR に向けて、出てきたリンクを開く', target ? '開いた地図で、もう一度行き先を選ぶ(出発地は「今いる場所」になります)' : '開いた地図で、行き先を選ぶ(出発地は「今いる場所」になります)'].forEach(function (text) {
            steps.appendChild(el('li', '', text));
        });
        body.appendChild(steps);
        if (target) body.appendChild(el('p', 'km-entry-note', 'QR が見つからないときは、もどって出発する場所の名前で探してください。'));
        show('校内の QR を読む', body, function () {
            if (!target) {
                // カメラで読まずに戻る: 近くから来たなら、もとにする場所を選ぶ画面へ
                if (onHere) nearbyBase(); else home();
                return;
            }
            chosen = target;
            startPicker();
        });
    }

    /** step が 'nearby' なら「近く」から(地図のメニュー)・'genres' なら「ジャンルから探す」から(検索の 0 件。段 50)。ほかは最初の画面 */
    function open(step) {
        if (!window.kmEntryApi || document.body.classList.contains('km-map-unavailable')) return;
        if (!layer) build();
        lastFocus = document.activeElement;
        layer.hidden = false;
        document.body.classList.add('km-entry-open');
        if (step === 'nearby') nearby(null); else if (step === 'genres') genres(); else home();
    }

    /** 閉じる。toMap は「すぐ地図へ」「✕」(行き先を選ばずに閉じた)。そのときだけ広告を出す */
    function closeToMap(toMap) {
        stopQrCamera();
        if (!layer || layer.hidden) return;
        layer.hidden = true;
        document.body.classList.remove('km-entry-open');
        if (toMap && lastFocus && typeof lastFocus.focus === 'function') lastFocus.focus();
        if (toMap && typeof window.kmShowAd === 'function') window.setTimeout(window.kmShowAd, 300);
    }

    function onKey(event) {
        if (event.key === 'Escape') {
            event.preventDefault();
            closeToMap(true);
            return;
        }
        // タブで外へ抜けさせない(後ろの地図の上をフォーカスが歩き回る)
        if (event.key === 'Tab') {
            const items = Array.from(panel.querySelectorAll('button, input, a[href]')).filter(function (n) { return !n.disabled; });
            if (items.length === 0) return;
            const first = items[0];
            const last = items[items.length - 1];
            if (event.shiftKey && document.activeElement === first) {
                event.preventDefault();
                last.focus();
            } else if (!event.shiftKey && document.activeElement === last) {
                event.preventDefault();
                first.focus();
            }
        }
    }

    function startWhenReady() {
        document.querySelectorAll('[data-km-entry-open]').forEach(function (b) {
            b.addEventListener('click', function () {
                if (typeof window.kmCloseInfoPanel === 'function') window.kmCloseInfoPanel();
                open();
            });
        });
        if (window.isAdmin || fromShare || skipped()) return;
        const welcome = document.getElementById('km-welcome');
        const begin = function () {
            // 「はじめに」(利用規約など)が出ていれば、閉じてから
            if (welcome && !welcome.hidden) {
                document.addEventListener('km-welcome-closed', function once() {
                    document.removeEventListener('km-welcome-closed', once);
                    window.setTimeout(open, 200);
                });
                return;
            }
            // 読み込み画面が消えきってから(styles.css の .km-loading は 0.35 秒で消える)
            window.setTimeout(open, 500);
        };
        if (window.kmMapReady) {
            begin();
        } else {
            document.addEventListener('km-map-ready', function once() {
                document.removeEventListener('km-map-ready', once);
                begin();
            });
        }
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', startWhenReady);
    } else {
        startWhenReady();
    }
}());
