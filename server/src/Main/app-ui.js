/*
 * 「検索・経路案内の画面をアプリと同じにする」(2026-12-10 に Beta で足した。段 36-3。利用者の指示「検索や、ルート案内など全ての UI を Android 側に統一してください。Beta で」。
 * 決め: Web だけ)。**2026-12-13 の段 38-5 で正式に**(利用者「正式にする」)。<html data-km-app-ui> は index.php の <html> にいつも付き、地図編集では app.js の syncAppUi が外す。
 * 段 38-5 で経路の上の案内のカード(アプリの RouteStepCardBar.kt と同じ)を足した。文は app.js の renderRouteBar が組み立て、kmAppUiApi.cardInfo() で受け取る。
 * 段 41(2026-12-14。正式化の段 2)で、隠していた通常の画面(上の検索の窓・ジャンルのチップ・経路の欄・案内の帯)は index.php・app.js・styles.css から消した。
 *
 * 写す元はアプリの MapScreen.kt・MapChrome.kt・NodeSearchDialog.kt・NodeInfoBottomSheet.kt。見た目は styles.css の [data-km-app-ui] の節。
 *   - 左下は丸いボタンの帯「探す / 検索 / メニュー」(段 43。ほかのボタンは Main/map-menu.js のメニューの中)。検索はここで足す(NodeSearchDialog と同じ窓)
 *   - 右の真ん中に縦の階の列(畳まない)。上の真ん中に「使う階」
 *   - 地点の詳細(左の引き出し)の下に、アプリと同じ「経路を解除」・経路の一行・経由地の一覧・道順。経路を描いたときに詳細が開いていなければ「経路」の引き出しを開く
 *
 * 動きは今の仕組みを使う: 候補と「もしかして」は window.kmEntryApi(app.js)、目的地・出発地・経由地・共有のボタンは今の詳細のまま、
 * 経路の様子・解除・道順の場所へ移る・経由地の入れ替え・外す・並べ直す・経路の共有は window.kmAppUiApi(app.js)
 */
(function () {
    'use strict';

    const root = document.documentElement;
    const on = () => root.hasAttribute('data-km-app-ui');
    const api = () => window.kmAppUiApi || null;

    let searchButton = null;
    let dialog = null;
    let hintText = '';
    let hintError = false;
    let hintNear = null;
    let missing = null;
    let lastRouteKey = '';

    function el(tag, className, text) {
        const node = document.createElement(tag);
        if (className) node.className = className;
        if (text !== undefined && text !== null) node.textContent = String(text);
        return node;
    }

    function button(text, onClick, className) {
        const b = el('button', className || 'km-appui-btn', text);
        b.type = 'button';
        b.addEventListener('click', onClick);
        return b;
    }

    /* ---------- 左下の「検索」(アプリの MapPillButton「検索」) ---------- */

    function ensureSearchButton() {
        const bar = document.getElementById('km-action-bar');
        if (!bar || searchButton) return;
        searchButton = el('button', 'km-action-btn km-appui-search');
        searchButton.type = 'button';
        searchButton.title = '地点を探す';
        searchButton.setAttribute('aria-label', '地点を探す');
        searchButton.setAttribute('aria-haspopup', 'dialog');
        searchButton.appendChild(el('span', 'km-action-icon')).append(window.kmIcon('search'));
        searchButton.appendChild(el('span', 'km-action-label', '検索'));
        searchButton.addEventListener('click', () => openSearch());
        bar.appendChild(searchButton);
    }

    /* ---------- 検索の窓(アプリの NodeSearchDialog) ---------- */

    function closeSearch() {
        if (!dialog) return;
        dialog.remove();
        dialog = null;
        document.removeEventListener('keydown', onDialogKey, true);
        if (searchButton && on()) searchButton.focus();
    }

    function onDialogKey(event) {
        if (!dialog) return;
        if (event.key === 'Escape') {
            event.preventDefault();
            event.stopPropagation();
            closeSearch();
            return;
        }
        if (event.key !== 'Tab') return;
        // 窓の外へフォーカスを出さない
        const focusables = Array.from(dialog.querySelectorAll('input, button')).filter((n) => !n.disabled && n.offsetParent !== null);
        if (focusables.length === 0) return;
        const first = focusables[0];
        const last = focusables[focusables.length - 1];
        if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
        else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
    }

    function resultButton(item, query, entry) {
        const b = el('button', 'km-appui-result');
        b.type = 'button';
        if (typeof entry.icon === 'function') b.appendChild(entry.icon(item));
        const text = el('span', 'km-appui-result-text');
        text.appendChild(el('span', 'km-appui-result-name', item.name));
        if (typeof entry.sub === 'function') text.appendChild(el('span', 'km-appui-result-sub', entry.sub(item)));
        b.appendChild(text);
        b.addEventListener('click', () => {
            closeSearch();
            // 確定した言葉だけを「検索した言葉」に残す(アプリと同じ。打つたびには残さない)
            window.dispatchEvent(new CustomEvent('km:search', { detail: { text: query } }));
            entry.open(item);
        });
        return b;
    }

    /** 何も当たらなかったときの次の手(2026-12-19、段 50。調査の F027)。最初の画面の「ジャンルから探す」を開く */
    function genreButton() {
        return button('ジャンルから探す', () => { closeSearch(); if (window.kmEntry) window.kmEntry.open('genres'); }, 'km-appui-outline km-appui-genre');
    }

    function renderResults(input, body) {
        const entry = window.kmEntryApi;
        body.replaceChildren();
        const query = input.value.trim();
        if (!entry) return;
        if (query === '') {
            const history = window.KmUserHistory && typeof window.KmUserHistory.recentSearches === 'function' ? window.KmUserHistory.recentSearches(8) : [];
            if (history.length > 0) {
                body.appendChild(el('p', 'km-appui-label', '前に探した言葉'));
                history.forEach((word) => {
                    const b = button('', () => { input.value = word; renderResults(input, body); input.focus(); }, 'km-appui-recent');
                    body.appendChild(window.kmIconText(b, 'history', word));
                });
            } else {
                body.appendChild(el('p', 'km-appui-hint', 'ひらがな・カタカナ・英数字のどれでも探せます。'));
            }
            return;
        }
        const results = entry.search(query, { limit: 30 });
        if (results.length === 0) {
            const guess = typeof entry.suggest === 'function' ? entry.suggest(query) : null;
            if (!guess) {
                body.appendChild(el('p', 'km-appui-hint', '見つかりませんでした。'));
                body.appendChild(genreButton());
                return;
            }
            body.appendChild(el('p', 'km-appui-hint', '見つかりませんでした。もしかして、こちらですか？'));
            body.appendChild(resultButton(guess, query, entry));
            body.appendChild(genreButton());
            return;
        }
        const list = el('div', 'km-appui-results');
        list.setAttribute('role', 'list');
        results.forEach((item) => {
            const row = el('div', 'km-appui-result-row');
            row.setAttribute('role', 'listitem');
            row.appendChild(resultButton(item, query, entry));
            list.appendChild(row);
        });
        body.appendChild(list);
    }

    /** 検索の窓を開く。initial があれば言葉を入れた形で(履歴の「検索した言葉」。段 41 までは上の検索の窓に入れていた) */
    function openSearch(initial) {
        if (dialog) return;
        // is-search: 窓の上の端を決めた所に置く(段 50。真ん中に置いていたので、候補が出入りするたびに入力の欄が上下に動いた)
        dialog = el('div', 'km-appui-modal is-search');
        const scrim = el('div', 'km-appui-scrim');
        scrim.addEventListener('click', closeSearch);
        const box = el('div', 'km-appui-dialog');
        box.setAttribute('role', 'dialog');
        box.setAttribute('aria-modal', 'true');
        box.setAttribute('aria-labelledby', 'km-appui-search-title');
        const title = el('h2', 'km-appui-title', '地点を探す');
        title.id = 'km-appui-search-title';
        box.appendChild(title);
        const field = el('label', 'km-appui-field');
        // 企画の番号で探せるのは会期の間だけ(2026-12-19)
        const inEvent = Boolean(window.graphData && window.graphData.event);
        field.appendChild(el('span', 'km-appui-field-label', inEvent ? '教室名・施設名・企画の番号' : '教室名・施設名'));
        const input = el('input', 'km-appui-input');
        input.type = 'search';
        input.autocomplete = 'off';
        input.spellcheck = false;
        if (typeof initial === 'string') input.value = initial;
        field.appendChild(input);
        box.appendChild(field);
        const body = el('div', 'km-appui-body');
        body.setAttribute('aria-live', 'polite');
        box.appendChild(body);
        const actions = el('div', 'km-appui-actions');
        actions.appendChild(button('閉じる', closeSearch, 'km-appui-text-btn'));
        box.appendChild(actions);
        dialog.appendChild(scrim);
        dialog.appendChild(box);
        document.body.appendChild(dialog);
        let timer = 0;
        input.addEventListener('input', () => {
            window.clearTimeout(timer);
            timer = window.setTimeout(() => renderResults(input, body), 80);
        });
        input.addEventListener('keydown', (event) => {
            if (event.key !== 'Enter') return;
            const first = body.querySelector('.km-appui-result');
            if (first) { event.preventDefault(); first.click(); }
        });
        document.addEventListener('keydown', onDialogKey, true);
        renderResults(input, body);
        // 開いたらすぐ打てるように(アプリの FocusRequester と同じ)
        window.setTimeout(() => input.focus(), 0);
    }

    /* ---------- 地点の詳細の下: 経路を解除・経路の一行・経由地・道順(アプリの NodeInfoBottomSheet) ---------- */


    function routeLine(info) {
        const line = el('p', 'km-appui-route-line');
        const pair = (from, to) => {
            line.appendChild(el('b', null, from || '出発地'));
            line.appendChild(el('span', null, ' → '));
            info.vias.forEach((via) => {
                line.appendChild(el('b', null, via.label));
                line.appendChild(el('span', null, ' → '));
            });
            line.appendChild(el('b', null, to || '目的地'));
        };
        if (!info.startName && !info.endName) {
            line.textContent = 'ルート未指定';
        } else if (info.startName && !info.endName) {
            line.appendChild(el('span', null, '出発地: '));
            line.appendChild(el('b', null, info.startName));
        } else if (!info.startName && info.endName) {
            line.appendChild(el('span', null, '目的地: '));
            line.appendChild(el('b', null, info.endName));
        } else if (info.active) {
            pair(info.startName, info.endName);
            const facts = [];
            // 「約 120 m・約 2 分」(段 38-3。N-2。m は整数・80 m = 1 分。route-view.js の distanceTimeText)
            const view = window.KmRouteView;
            const distance = view && view.distanceTimeText ? view.distanceTimeText(info.meters) : '';
            if (distance) facts.push(distance);
            if (info.floorChanges > 0) facts.push('階移動 ' + info.floorChanges + '回');
            if (info.inOut > 0) facts.push('屋内外移動 ' + info.inOut + '回');
            const factBox = el('span', 'km-appui-route-facts');
            facts.forEach((fact) => factBox.appendChild(el('span', 'km-appui-route-fact', fact)));
            line.appendChild(factBox);
        } else {
            pair(info.startName, info.endName);
            line.appendChild(el('span', 'km-appui-route-fact', hintText && hintError ? '' : '接続なし'));
        }
        return line;
    }

    /*
     * 「経路の設定」(階を移るとき・階の移動を減らす・雨の日・経由地を使う)。アプリでは設定の画面にあるもの。
     * index.php は隠した置き場(#km-route-options-home。段 41 で経路の欄から移した)に置き、ここで要素ごと詳細の下の経路の節へ移して出す(動きは app.js のまま)
     */
    // 引き出しの中身ごと外されても見失わないよう、要素そのものを覚えておく
    let optionsEl = null;
    function routeOptionsElement() {
        if (!optionsEl) optionsEl = document.querySelector('details.km-route-options');
        return optionsEl;
    }

    function resetButton(ui) {
        const b = button('経路を解除', () => { missing = null; hintText = ''; ui.resetRoute(); }, 'popup-btn secondary km-appui-reset');
        return b;
    }

    /*
     * Beta「経路を 1 手ずつ」の前へ・次へ(2026-12-12、段 38-3)。経路の節の経路の一行の下に「‹ 前へ」「n/m と今の手の文・残り」「次へ ›」を出す。
     * 押すとカードの ‹ › と同じく、その手の所へ寄せる(段 41 で帯の前へ・次へ #km-route-steps は外した)。
     * 手を移ると app.js が案内の文を組み直し、km:route-render でこの節も書き直る。Beta が OFF なら null
     */
    function stepsNav(ui) {
        const step = ui.stepInfo ? ui.stepInfo() : { active: false };
        if (!step.active) return null;
        const nav = el('nav', 'km-appui-steps-nav');
        nav.setAttribute('aria-label', '経路を 1 手ずつ');
        const prev = button('‹ 前へ', () => ui.stepBy(-1), 'km-appui-outline km-appui-step-btn');
        prev.disabled = step.index <= 0;
        const next = button('次へ ›', () => ui.stepBy(1), 'km-appui-outline km-appui-step-btn');
        next.disabled = step.index >= step.count - 1;
        const now = el('div', 'km-appui-step-now');
        now.setAttribute('aria-live', 'polite');
        now.appendChild(el('span', 'km-appui-step-count', (step.index + 1) + '/' + step.count));
        now.appendChild(el('b', 'km-appui-step-main', step.text));
        const sub = [step.floor, step.remain ? '残り ' + step.remain : ''].filter(Boolean).join(' · ');
        if (sub) now.appendChild(el('span', 'km-appui-step-sub', sub));
        nav.append(prev, now, next);
        return nav;
    }

    /** withReset: 「経路を解除」を節の頭に置く(地点の詳細では、アプリと同じく「共有」と同じ並びに置くので false) */
    function routeSection(withReset) {
        const ui = api();
        if (!ui) return null;
        const info = ui.routeInfo();
        const box = el('section', 'km-appui-route');
        box.setAttribute('aria-label', '経路');
        if (withReset && (info.startId || info.endId || info.active)) {
            const row = el('div', 'km-appui-row');
            row.appendChild(resetButton(ui));
            box.appendChild(row);
        }
        box.appendChild(routeLine(info));
        const steps = stepsNav(ui);
        if (steps) box.appendChild(steps);
        // 片方だけのとき・引けなかったときの一言(経路の欄の一言と同じもの)
        let note = '';
        if (!info.active && hintText) note = hintText;
        else if (!info.active && missing && (info.startId || info.endId)) {
            note = missing === 'start'
                ? '出発地を選んでください(地図の場所を押して「ここから出発」、または「検索」)'
                : '目的地を選んでください(地図の場所を押して「目的地にする」、または「検索」)';
        }
        if (note) {
            const p = el('p', 'km-appui-route-note' + (hintError ? ' is-error' : ''), note);
            p.setAttribute('role', 'status');
            box.appendChild(p);
            const near = note === hintText ? nearButton() : null;
            if (near) box.appendChild(near);
        }
        if (info.active && info.note) box.appendChild(el('p', 'km-appui-route-note', info.note));

        if (info.vias.length > 0) {
            box.appendChild(el('h4', 'km-appui-subhead', '経由地(通る順)'));
            const list = el('ol', 'km-appui-vias');
            info.vias.forEach((via, i) => {
                const li = el('li', 'km-appui-via');
                li.appendChild(el('span', 'km-appui-via-name', (i + 1) + '. ' + via.label));
                if (info.viaMulti) {
                    const up = button('↑', () => ui.moveVia(i, -1), 'km-appui-mini');
                    up.disabled = i === 0;
                    up.setAttribute('aria-label', '前へ');
                    const down = button('↓', () => ui.moveVia(i, 1), 'km-appui-mini');
                    down.disabled = i === info.vias.length - 1;
                    down.setAttribute('aria-label', '後ろへ');
                    const remove = button('×', () => ui.removeVia(i), 'km-appui-mini');
                    remove.setAttribute('aria-label', '外す');
                    li.append(up, down, remove);
                } else {
                    const remove = button('×', () => ui.removeSingleVia(), 'km-appui-mini');
                    remove.setAttribute('aria-label', '外す');
                    li.appendChild(remove);
                }
                list.appendChild(li);
            });
            box.appendChild(list);
            const tools = el('div', 'km-appui-row km-appui-row-between');
            tools.appendChild(el('span', 'km-appui-small', '経由地 ' + info.vias.length + ' か所'));
            if (info.viaMulti && info.vias.length >= 2) tools.appendChild(button('近い順に並べ直す', () => ui.optimizeVias(), 'km-appui-outline'));
            box.appendChild(tools);
        }

        /*
         * 経路の共有(段 41。それまでは案内の帯の ↗ にあった)。/?from=&to= のリンクを作る(app.js の shareRoute)。
         * 経由地が上限を超えたら押せない(段 23-2)
         */
        if (info.active && typeof ui.shareRoute === 'function') {
            const row = el('div', 'km-appui-row');
            const share = button('↗ 経路を共有', () => ui.shareRoute(), 'km-appui-outline km-appui-route-share');
            if (info.shareBlocked) {
                share.disabled = true;
                share.title = info.shareBlocked;
            }
            row.appendChild(share);
            box.appendChild(row);
        }

        if (info.directions.length > 0) {
            box.appendChild(el('h4', 'km-appui-subhead km-appui-divided', '道順'));
            const list = el('ol', 'km-appui-steps');
            info.directions.forEach((step, i) => {
                const li = el('li');
                const b = button('', () => ui.focusPathIndex(step.index), 'km-appui-step');
                b.appendChild(el('span', 'km-appui-step-text', (i + 1) + '. ' + step.text));
                b.appendChild(el('span', 'km-appui-step-floor', step.floor));
                li.appendChild(b);
                list.appendChild(li);
            });
            box.appendChild(list);
        }
        const options = routeOptionsElement();
        if (options) box.appendChild(options);
        return box;
    }

    /** 開いている引き出し(地点の詳細か「経路」)の経路の節を書き直す。無ければ何もしない */
    function refreshOpenSheet() {
        const sheet = window.KmSheet;
        if (!sheet || !sheet.isOpen()) return false;
        const key = sheet.currentKey();
        if (key !== 'place' && key !== 'app-route') return false;
        const host = sheet.element && sheet.element();
        const place = host ? (host.querySelector('.km-place') || host.querySelector('.km-appui-route-host')) : null;
        if (!place) return false;
        const actions = place.querySelector('.km-detail-actions');
        const old = place.querySelector(':scope > .km-appui-route');
        const next = routeSection(!actions);
        if (!next) return false;
        if (old) old.replaceWith(next);
        else place.appendChild(next);
        // 地点の詳細では「経路を解除」を「共有」の隣に(アプリの NodeInfoBottomSheet と同じ並び)
        if (actions) {
            const ui = api();
            const info = ui.routeInfo();
            const current = actions.querySelector('.km-appui-reset');
            if (current) current.remove();
            if (info.startId || info.endId || info.active) actions.appendChild(resetButton(ui));
        }
        return true;
    }

    function openRouteSheet() {
        if (!window.KmSheet) return;
        const host = el('div', 'km-appui-route-host');
        const section = routeSection(true);
        if (!section) return;
        host.appendChild(section);
        window.KmSheet.open({ key: 'app-route', title: '経路', content: host, focus: false });
    }

    /** 「経路の設定」を開いた形で「経路」の引き出しを出す(地図のメニューから。段 43) */
    function openRouteOptions() {
        openRouteSheet();
        const options = routeOptionsElement();
        if (!options) return;
        options.open = true;
        options.scrollIntoView({ block: 'nearest' });
        const first = options.querySelector('select, input');
        if (first) first.focus({ preventScroll: true });
    }

    function onRouteRender(event) {
        if (!on()) return;
        const ui = api();
        if (!ui) return;
        const info = ui.routeInfo();
        if (info.active) {
            missing = null;
            hintText = '';
            hintNear = null;
            hideNotice();
        }
        const key = info.active ? [info.startId, info.endId, info.vias.length, info.directions.length, Math.round(info.meters)].join('|') : '';
        const isNew = info.active && key !== lastRouteKey;
        lastRouteKey = key;
        if (refreshOpenSheet()) return;
        // 経路を描いたのに詳細が開いていない(検索の窓や履歴から引いた)ときは「経路」の引き出しを開く。階を移っただけでは開き直さない
        if (isNew && event && event.detail && event.detail.active) openRouteSheet();
    }

    /*
     * ---------- 経路を出せなかったときの知らせ(2026-12-19、段 49。調査の F001) ----------
     * 理由は経路の節の一言に出すが、詳細が閉じていると(共有のリンクから来たとき・最初の画面から引いたとき)何も出ず、壊れたように見えた。
     * 閉じているときだけ、左下のボタンの上に理由を出す。**自分では消えない**(読む前に消えると同じことになる)。× か、経路が出る・詳細を開くと消える。
     * 行けない目的地の近くに行ける場所があれば「近くまで案内」のボタンも出す(候補は app.js の nearbyReachable)
     */
    let notice = null;

    function nearButton() {
        if (!hintNear || !hintNear.id) return null;
        const target = hintNear;
        const b = button('', () => window.setAsLocation(target.id, 'end'), 'popup-btn km-appui-near');
        b.appendChild(el('span', 'km-appui-near-name', '近くまで案内: ' + target.name));
        b.appendChild(el('span', 'km-appui-near-sub', '目的地から約 ' + target.meters + ' m'));
        return b;
    }

    function hideNotice() {
        if (notice) notice.hidden = true;
    }

    /** 左下のボタンの上に置く。収集の許可の箱や、下から出る引き出しが出ていれば、その上 */
    function placeNotice() {
        if (!notice || notice.hidden) return;
        const sheet = window.KmSheet && window.KmSheet.isOpen() && window.KmSheet.element ? window.KmSheet.element() : null;
        const tops = [document.getElementById('km-action-bar'), document.getElementById('km-collect-bar'), window.innerWidth <= 768 ? sheet : null]
            .filter((n) => n && n.getClientRects().length > 0)
            .map((n) => n.getBoundingClientRect())
            .filter((r) => r.height > 0 && r.top > 0 && r.top < window.innerHeight)
            .map((r) => r.top);
        const top = tops.length > 0 ? Math.min(...tops) : window.innerHeight - 16;
        // 上が足りない所まで押し上げない(知らせの頭が画面の外へ出ない)
        notice.style.bottom = Math.max(8, Math.min(window.innerHeight - top + 8, window.innerHeight - notice.offsetHeight - 8)) + 'px';
    }

    function showNotice() {
        if (!notice) {
            notice = el('div', 'km-route-notice');
            notice.setAttribute('role', 'alert');
            document.body.appendChild(notice);
        }
        const close = button('×', hideNotice, 'km-route-notice-close');
        close.setAttribute('aria-label', '閉じる');
        const near = nearButton();
        const body = el('div', 'km-route-notice-body');
        body.appendChild(el('p', 'km-route-notice-text', hintText));
        if (near) body.appendChild(near);
        notice.replaceChildren(body, close);
        notice.hidden = false;
        placeNotice();
    }

    /*
     * ---------- 経路の上の案内のカード(2026-12-13、段 38-5。アプリの RouteStepCardBar.kt) ----------
     * 経路を描いている間、詳細を閉じていても「使う階」の下に出す。経路を解除したら消す。
     *   - Beta「経路を 1 手ずつ」が ON: 「n/m」・今の手の文(曲がる所・方面看板・到着)・残り。‹ › で手を移る(経路の節の前へ・次へと同じ手の番号)
     *   - OFF: 次の曲がる所(曲がらずに着くなら行き先)と残りだけ。‹ › は出さない
     *   - 着いた手は緑の「🏁 着きました」。カードの真ん中を押すと「経路」の引き出し(道順)を開く
     */
    let card = null;

    /*
     * スマホで引き出しが開いている間の、右の階の列(2026-12-19、段 50。調査の F025)。引き出しの上から、上にある物(右上のアカウント・使う階・
     * 案内のカード)の下までに収める。縦 1 列で入らなければ 2 列にする(4F・5F が送らないと見えず、「外」が案内のカードに重なっていた)。
     * 高さは CSS の --km-rail-room、2 列は .is-two-col
     */
    function placeFloors() {
        const nav = document.getElementById('floor-nav');
        if (!nav) return;
        const sheet = window.KmSheet && window.KmSheet.isOpen() && window.KmSheet.element ? window.KmSheet.element() : null;
        const narrow = !!sheet && window.innerWidth <= 768 && !sheet.classList.contains('is-expanded');
        nav.classList.remove('is-fitted', 'is-three-col');
        nav.style.top = '';
        const tops = [document.querySelector('.km-account-summary'), document.getElementById('km-route-floors'), card, document.querySelector('.km-building-bar')]
            .filter((n) => n && !n.hidden && n.getClientRects().length > 0)
            .map((n) => n.getBoundingClientRect())
            .filter((r) => r.height > 0 && r.right > window.innerWidth - 120 && r.top < window.innerHeight * 0.4)
            .map((r) => r.bottom);
        if (!narrow) {
            nav.classList.remove('is-two-col');
            nav.style.removeProperty('--km-rail-room');
            /*
             * 背の低い画面(段 79)。真ん中に置くと上のアカウント・経路のカードや、右下のズームに重なるなら、その間に収める。
             * 1 列で入らなければ 2 列、それでも入らなければ 3 列(横にしたスマホ)
             */
            if (sheet && window.innerWidth <= 768) return;
            const zoom = document.querySelector('.leaflet-bottom.leaflet-right');
            const from = Math.max(0, ...tops) + 8;
            const to = (zoom ? zoom.getBoundingClientRect().top : window.innerHeight) - 8;
            const now = nav.getBoundingClientRect();
            if (now.top >= from && now.bottom <= to) return;
            nav.classList.add('is-fitted');
            nav.style.top = Math.round(from) + 'px';
            if (from + nav.offsetHeight > to) nav.classList.add('is-two-col');
            if (from + nav.offsetHeight > to) nav.classList.replace('is-two-col', 'is-three-col');
            return;
        }
        // 引き出しの上の端は、動いている途中の位置でなく高さから(高さは CSS で決まっている)
        const room = Math.max(44, window.innerHeight - sheet.offsetHeight - 8 - (tops.length > 0 ? Math.max(...tops) : 0) - 8);
        const count = nav.querySelectorAll('.floor-btn').length;
        // 1 つ 44px と間 6px、上下の余り 16px(styles.css の body.km-sheet-open .floor-nav と同じ数)
        nav.classList.toggle('is-two-col', count * 50 - 6 + 16 > room);
        nav.style.setProperty('--km-rail-room', Math.round(room) + 'px');
    }

    function placeCard() {
        placeCardBox();
        placeBuildingBar();
        placeFloors();
    }

    /*
     * 建物の帯「萩友会館 1F の中」(app.js の renderBuildingBar)を、「使う階」と案内のカードの下へ(段 79)。
     * どれも上の真ん中に置くので、帯がカードに重なって次の曲がり方が読めなかった。経路を出していなければ CSS の位置に戻す
     */
    function placeBuildingBar() {
        const bar = document.querySelector('.km-building-bar');
        if (!bar) return;
        const above = [document.getElementById('km-route-floors'), card]
            .filter((n) => n && !n.hidden && n.getClientRects().length > 0)
            .map((n) => n.getBoundingClientRect())
            .filter((r) => r.height > 0 && r.top < window.innerHeight / 2)
            .map((r) => r.bottom);
        const under = above.length > 0;
        // 横にしたスマホでは、3 段積むと経路の線が隠れる。左上の隅(「使う階」の横)へ
        const corner = under && window.innerHeight <= 480;
        bar.classList.toggle('is-under-card', under);
        bar.classList.toggle('is-corner', corner);
        bar.style.top = under && !corner ? Math.round(Math.max(...above) + 8) + 'px' : '';
        // 横はカードの真ん中にそろえる(左の引き出しが開いている広い画面)
        bar.style.left = under && !corner && card && !card.hidden ? card.style.left : '';
    }

    function placeCardBox() {
        if (!card || card.hidden) return;
        const floors = document.getElementById('km-route-floors');
        // 「使う階」は position: fixed なので offsetParent は使えない(いつも null)。描かれているかは getClientRects と大きさで見る
        const shown = floors && !floors.hidden && floors.getClientRects().length > 0 && floors.getBoundingClientRect().height > 0;
        card.style.top = shown ? Math.round(floors.getBoundingClientRect().bottom + 8) + 'px' : '';
        // 左の引き出し(地点の詳細・経路)が開いている広い画面では、その右の空いた所の真ん中へ寄せる(‹ が引き出しに隠れないように)。
        // 右の 88px は階の列。狭い画面(下から出る引き出し)ではいつもの置き方
        const sheet = window.KmSheet && window.KmSheet.isOpen() && window.KmSheet.element ? window.KmSheet.element() : null;
        const sr = sheet ? sheet.getBoundingClientRect() : null;
        const side = !!sr && window.innerWidth > 560 && sr.left <= 4 && sr.width > 0 && sr.width < window.innerWidth * 0.6 && sr.height > window.innerHeight * 0.5;
        if (side) {
            const free = window.innerWidth - sr.right - 88;
            card.style.left = Math.round(sr.right + free / 2) + 'px';
            card.style.width = Math.max(240, Math.min(520, free - 24)) + 'px';
        } else {
            card.style.left = '';
            card.style.width = '';
        }
    }

    function renderCard() {
        const ui = api();
        const info = on() && ui && typeof ui.cardInfo === 'function' ? ui.cardInfo() : null;
        if (!info) {
            if (card) card.hidden = true;
            placeBuildingBar();
            placeFloors();
            return;
        }
        if (!card) {
            card = el('div', 'km-appui-stepcard');
            card.setAttribute('role', 'region');
            card.setAttribute('aria-label', '次の動き');
            document.body.appendChild(card);
        }
        card.classList.toggle('is-arrived', !!info.arrived);
        const children = [];
        const stepButton = (symbol, label, delta, disabled) => {
            const b = button(symbol, () => ui.stepBy(delta), 'km-appui-stepcard-arrow');
            b.setAttribute('aria-label', label);
            b.title = label;
            b.disabled = disabled;
            return b;
        };
        if (info.stepping) children.push(stepButton('‹', '前の手へ', -1, info.index <= 0));
        const body = button('', () => openRouteSheet(), 'km-appui-stepcard-body');
        body.setAttribute('aria-label', '経路の詳しい情報を開く');
        const live = el('span', 'km-appui-stepcard-live');
        live.setAttribute('aria-live', 'polite');
        if (info.stepping) live.appendChild(el('span', 'km-appui-stepcard-count', (info.index + 1) + '/' + info.count));
        live.appendChild(el('b', 'km-appui-stepcard-main', info.arrived ? '🏁 着きました' : info.text));
        // 着いた手は 2 行目に「○○に到着」(手の文の頭の 🏁 を外す)
        const sub = info.arrived ? String(info.text || '').replace(/^🏁\s*/, '') : info.sub;
        if (sub) live.appendChild(el('span', 'km-appui-stepcard-sub', sub));
        body.appendChild(live);
        children.push(body);
        if (info.stepping) children.push(stepButton('›', '次の手へ', 1, info.index >= info.count - 1));
        card.replaceChildren(...children);
        card.hidden = false;
        placeCard();
    }

    /* ---------- 入口 ---------- */

    // ほかの部品(Main/user-history.js の「検索した言葉」)から検索の窓を開く口
    window.KmAppUi = { openSearch: (text) => openSearch(typeof text === 'string' ? text : ''), openRouteOptions: openRouteOptions };

    function boot() {
        ensureSearchButton();
        window.addEventListener('km:node-opened', () => { if (on() && refreshOpenSheet()) hideNotice(); });
        window.addEventListener('km:route-render', onRouteRender);
        window.addEventListener('km:app-ui-route', (event) => {
            missing = event.detail && event.detail.missing === 'start' ? 'start' : 'end';
            hintText = '';
            hintError = false;
            hintNear = null;
            hideNotice();
            if (!refreshOpenSheet() && on()) openRouteSheet();
        });
        window.addEventListener('km:route-hint', (event) => {
            const d = event.detail || {};
            hintText = String(d.text || '');
            hintError = !!d.error;
            hintNear = d.near || null;
            if (!on()) return;
            const shown = refreshOpenSheet();
            if (hintText && hintError && !shown) showNotice();
            else hideNotice();
        });
        // 段 38-5 で正式にしたので、Beta の切り替え(km:beta-change の betaAppUi)で元に戻す受け手は外した
        // 経路の上の案内のカード(段 38-5)。案内の文を組み直すたびに app.js が km:route-card を出す
        window.addEventListener('km:route-card', renderCard);
        // 階を移ると建物の帯が組み直される(段 79)
        window.addEventListener('km:floor', placeCard);
        // 全画面・横画面では、上のアカウントが隠れたり下りてきたりする(Main/top-bar.js の知らせ)。ズームのボタンがそろうのは読み込みの後
        window.addEventListener('km:top-bar', placeFloors);
        window.addEventListener('load', placeFloors);
        placeCard();
        window.addEventListener('resize', () => { placeCard(); placeNotice(); });
        // 引き出しの開け閉めで置き直す(開く動きが終わってからもう一度)
        window.addEventListener('km:sheet', () => { placeCard(); placeNotice(); window.setTimeout(() => { placeCard(); placeNotice(); }, 320); });
        const sheetEl = window.KmSheet && window.KmSheet.element ? window.KmSheet.element() : null;
        if (sheetEl) sheetEl.addEventListener('transitionend', placeCard);
        renderCard();
        // 経由地の一覧が変わったら(app.js の renderViaList。段 41 から合図で受ける)、詳細の一覧も書き直す
        window.addEventListener('km:via-change', () => { if (on()) refreshOpenSheet(); });
    }

    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
    else boot();
}());
