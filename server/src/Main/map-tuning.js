/*
 * 表示調整。アプリの `MapDisplayTuningPanel` に相当する。
 *
 * ## なぜ Website にも要るのか
 *
 * アプリ側は、ノードの大きさ・ラベルの大きさ・種類ごとの形と表示・
 * 出し始める倍率まで、その場で変えられる。Website には**何も無かった**。
 * 同じ地図なのに、片方だけ「見えにくいものを見えるようにできる」状態だった。
 *
 * ## 値は閲覧者の手元に置く
 *
 * `localStorage`。**サーバーへ送らない** —— 見た目の好みであって、
 * 誰かに配るものでも、他の閲覧者に効かせるものでもない。
 * 読めない環境(プライベートウィンドウなど)では既定のまま動く。
 *
 * ## `style="…"` を書かない
 *
 * CSP に `'unsafe-inline'` が無く、style 属性には nonce もハッシュも効かない
 * (`lib/csp.php`)。色は `background-color` を DOM の API で設定する ——
 * これは属性ではなくプロパティなので CSP に掛からない。
 */
(function () {
    'use strict';

    const style = window.KM_MAP_STYLE;
    if (!style) return;

    /** 変更を反映するために呼ぶもの。app.js が入れる。 */
    const listeners = [];

    /**
     * 開くボタン。**開閉を書き換える所すべてから同じ関数を通す。**
     *
     * パネルは「ボタン」「パネルの中の閉じる」「既定に戻す(作り直し)」の
     * 3箇所から開け閉てされる。ボタンの見た目をそれぞれの所で書くと、
     * 閉じたのにボタンだけ塗られたまま、という食い違いが必ず出る。
     */
    let toggleButton = null;
    // いまの面(「既定に戻す」で作り直すので、その都度ここを書き換える)。左の引き出し(Main/km-sheet.js)に入れて出す(2026-10-23)
    let activePanel = null;
    const sheet = window.KmSheet || null;

    function syncToggle(hidden) {
        if (!toggleButton) return;
        toggleButton.classList.toggle('is-active', !hidden);
        toggleButton.setAttribute('aria-expanded', hidden ? 'false' : 'true');
    }

    function notify() {
        listeners.forEach(function (fn) {
            try {
                fn();
            } catch (e) {
                // 1つ失敗しても他は反映する。**地図が中途半端に止まらないように**
                if (window.console) window.console.error(e);
            }
        });
    }

    function applyTheme(tuning) {
        const root = document.documentElement;
        if (tuning.theme === 'light' || tuning.theme === 'dark') {
            root.setAttribute('data-km-theme', tuning.theme);
        } else {
            // system。**属性を消す**ことで端末の設定へ戻す
            root.removeAttribute('data-km-theme');
        }
        // 暗い配色のとき床の画像も沈める(styles.css の data-km-floor-dim。明るい配色では CSS の側で効かない)
        if (tuning.dimFloorImage) root.setAttribute('data-km-floor-dim', '1');
        else root.removeAttribute('data-km-floor-dim');
        // ハイコントラスト(2026-11-24、段 20。Beta。styles.css の data-km-contrast。明るい・暗いの両方に効く)
        if (tuning.betaHighContrast) root.setAttribute('data-km-contrast', 'high');
        else root.removeAttribute('data-km-contrast');
        // 軽い表示(styles.css の data-km-lite。影・ぼかし・動きを止める)。auto は端末の様子で決める(map-style.js の liteActive)
        const nav = window.navigator || {};
        const lite = style.liteActive(tuning, {
            deviceMemory: nav.deviceMemory,
            cores: nav.hardwareConcurrency,
            saveData: !!(nav.connection && nav.connection.saveData),
        });
        if (lite) root.setAttribute('data-km-lite', '1');
        else root.removeAttribute('data-km-lite');
    }

    function build(tuning) {
        const panel = document.createElement('section');
        panel.className = 'km-tuning';
        panel.hidden = true;
        panel.setAttribute('aria-label', '表示調整');
        /*
         * 部品を足す先。ふだんは面そのもの、「くわしい設定」の中を作る間だけその中(2026-11-23、検証 #19)
         */
        let host = panel;

        function heading(text, level) {
            const el = document.createElement(level);
            el.textContent = text;
            host.appendChild(el);
        }

        function slider(labelText, key, min, max) {
            const label = document.createElement('label');
            const span = document.createElement('span');
            span.textContent = labelText + ' ' + tuning[key] + '%';
            const input = document.createElement('input');
            input.type = 'range';
            input.min = String(min);
            input.max = String(max);
            input.step = '5';
            input.value = String(tuning[key]);
            input.addEventListener('input', function () {
                tuning[key] = Number(input.value);
                span.textContent = labelText + ' ' + tuning[key] + '%';
                style.save(tuning);
                notify();
            });
            label.appendChild(span);
            label.appendChild(input);
            host.appendChild(label);
        }

        function toggle(labelText, key) {
            const wrap = document.createElement('div');
            wrap.className = 'km-tuning-check';
            const input = document.createElement('input');
            input.type = 'checkbox';
            input.checked = !!tuning[key];
            input.id = 'km-tuning-' + key;
            input.addEventListener('change', function () {
                tuning[key] = input.checked;
                style.save(tuning);
                if (key === 'dimFloorImage' || key === 'betaHighContrast') applyTheme(tuning);
                notify();
            });
            const label = document.createElement('label');
            label.setAttribute('for', input.id);
            label.textContent = labelText;
            wrap.appendChild(input);
            wrap.appendChild(label);
            host.appendChild(wrap);
        }

        function select(labelText, key, options) {
            const label = document.createElement('label');
            label.textContent = labelText;
            const el = document.createElement('select');
            options.forEach(function (option) {
                const opt = document.createElement('option');
                opt.value = option[0];
                opt.textContent = option[1];
                if (tuning[key] === option[0]) opt.selected = true;
                el.appendChild(opt);
            });
            el.addEventListener('change', function () {
                tuning[key] = el.value;
                style.save(tuning);
                if (key === 'theme' || key === 'liteMode') applyTheme(tuning);
                notify();
            });
            label.appendChild(el);
            host.appendChild(label);
        }

        /*
         * 見出し「表示調整」は、引き出しのときは出さない(2026-11-23、検証 #19。引き出しの題と同じ字が 2 度並んでいた)。
         * 引き出しの無い地図編集の画面だけ、今までどおり出す
         */
        if (!sheet) heading('表示調整', 'h2');

        select('配色', 'theme', [
            ['system', '端末の設定に合わせる'],
            ['light', '明るい'],
            ['dark', '暗い'],
        ]);
        toggle('暗い配色のとき床の画像も暗く', 'dimFloorImage');
        // 管理画面で塗った床(部屋・廊下・階段・建物・道を色で分ける)。塗っていない階は変わらない
        toggle('場所ごとの色分け', 'areaColors');
        // 影・ぼかし・動きを止める(2026-10-30、振り返りのフェーズ 2)。自動は遅そうな端末だけ
        select('軽い表示', 'liteMode', [
            ['auto', '自動(遅い端末だけ)'],
            ['on', 'いつも軽くする'],
            ['off', '軽くしない'],
        ]);

        heading('大きさ', 'h3');
        slider('地点', 'nodeSize', 50, 200);
        // 上は 260%(2026-10-30、振り返りのフェーズ 1「文字を大きく」。アプリの MapDisplayTuningPanel の文字サイズ 80〜260% と同じ上限)
        slider('文字', 'labelSize', 50, 260);
        select('名前の出し方', 'labelMode', [
            ['icon_and_text', '図形と文字'],
            ['icon_only', '図形だけ'],
            ['text_only', '文字だけ'],
        ]);

        heading('出すもの', 'h3');
        toggle('部屋名と建物名', 'roomNames');
        // 屋外で拡大したときの建物名(2026-09-25)。アプリの設定「拡大したときの建物名(外)」と同じ
        select('拡大したときの建物名(外)', 'facilityZoomed', [
            ['faded', '図形を消して名前を薄く出す'],
            ['hidden', '消す'],
            ['shown', 'そのまま出す'],
        ]);
        // 壁は「通れない所」を見せる線。図面が混んで見えるときに消せるようにする
        toggle('壁の線', 'wallLines');
        // 拡大したときに階段へ出る「▲上行き・▼下行き」の札(2026-12-18、利用者「非表示にできない」。app.js の renderStairGuides)
        toggle('階段の上り・下り(拡大したとき)', 'stairGuides');
        toggle('経路の長さ', 'distances');

        /*
         * 「くわしい設定」(2026-11-23、検証 #19。Wi-Fi ルーターの位置・通路の点と線・壁や通路の点の図形など、
         * 地図を作る人向けの項目がふつうの項目と並んでいた)。畳んでおき、開けば今までどおり使える。地図編集の画面は開いておく
         */
        const more = document.createElement('details');
        more.className = 'km-tuning-more';
        more.open = !sheet;
        const moreSummary = document.createElement('summary');
        moreSummary.textContent = 'くわしい設定(通路・Wi-Fi・種類ごとの図形)';
        more.appendChild(moreSummary);
        panel.appendChild(more);
        host = more;
        toggle('Wi-Fi ルーターの位置', 'accessPoints');
        toggle('通路の点と線', 'roadGraph');

        heading('種類ごと', 'h3');
        Object.keys(style.COLORS).forEach(function (type) {
            const row = document.createElement('div');
            row.className = 'km-tuning-type';

            const name = document.createElement('span');
            const swatch = document.createElement('span');
            swatch.className = 'km-tuning-swatch';
            // **プロパティで設定する。** style 属性を書くと CSP に弾かれる
            swatch.style.backgroundColor = style.color(type);
            name.appendChild(swatch);
            name.appendChild(document.createTextNode(style.LABELS[type] || type));
            row.appendChild(name);

            const setting = style.typeSetting(tuning, type);

            const shape = document.createElement('select');
            style.SHAPES.forEach(function (value) {
                const opt = document.createElement('option');
                opt.value = value;
                opt.textContent = style.SHAPE_LABELS[value] || value;
                if (setting.shape === value) opt.selected = true;
                shape.appendChild(opt);
            });
            shape.addEventListener('change', function () {
                tuning.types[type] = Object.assign({}, tuning.types[type], { shape: shape.value });
                style.save(tuning);
                notify();
            });
            row.appendChild(shape);

            const visible = document.createElement('input');
            visible.type = 'checkbox';
            visible.checked = setting.visible;
            visible.title = '出す';
            visible.addEventListener('change', function () {
                tuning.types[type] = Object.assign({}, tuning.types[type], { visible: visible.checked });
                style.save(tuning);
                notify();
            });
            row.appendChild(visible);

            host.appendChild(row);
        });
        host = panel;

        /*
         * 便利な機能(2026-11-24、段 20 で Beta として足し、2026-12-24、段 67 で正式に。アプリの設定の「便利な機能」と同じ)。
         * 公開の地図(引き出しがあるとき)だけに出す。地図編集の画面には要らない
         */
        if (sheet) {
            const beta = document.createElement('section');
            // ストリートビューの 3 つは管理者だけ(2026-12-25、段 72。index.php の meta km-street-view)
            const streetViewAllowed = !!document.querySelector('meta[name="km-street-view"][content="1"]');
            beta.className = 'km-tuning-beta';
            host = beta;
            heading('便利な機能', 'h3');
            toggle('矢印だけで経路を出す(出発・到着の印を出さない)', 'betaArrows');
            toggle('通路の点を出して、出発地にできるようにする', 'betaRoadStart');
            // 2026-11-25、利用者の指示「Beta の項目に、通路の点を出して、目的地にできるようにする、を追加」
            toggle('通路の点を出して、目的地にできるようにする', 'betaRoadGoal');
            // 段 66(2026-12-23、利用者「道ノードも経由地として設定できるように」)。ON にすると、経路の設定の「経由地を使う」も ON になる(app.js)
            toggle('通路の点を出して、経由地にできるようにする(「経由地を使う」も ON になります)', 'betaRoadVia');
            toggle('場所に自分のメモを書く(この端末の中だけ)', 'betaMemo');
            if (streetViewAllowed) {
                toggle('ストリートビューの写真を出す', 'betaStreetView');
                // 段 20-C(2026-11-24)。ON にすると最初の画面に入口が出る(Main/entry.js)。カメラは別のページ /camera.php で使う
                // (WASM を許す CSP はそのページだけ。地図本体の CSP は変えない)
                toggle('カメラの景色で今いる場所を探す', 'betaCamera');
            }
            toggle('ハイコントラスト', 'betaHighContrast');
            // 段 23-2(2026-11-26、利用者「Beta で、経由地を無制限にするを追加」)。経路の設定の「経由地を使う」が ON のときに効く
            toggle('経由地を無制限に(経由地を使うときに、いくつでも足せる)', 'betaMultiVia');
            // 段 24 の「場所の印を部屋の真ん中に」は 2026-11-27 に Release にして外した(段 26-2。利用者「完璧なので Beta から外して Release に」)
            // 段 25-2 の「見取り図から経路を作る」は 2026-11-27 に Release にして外した(段 27-1。利用者「道ノードを全て削除するやつ」→ 網への切り替えも)
            // 段 26-2b(2026-11-27、利用者「拡大縮小の札移動を除き、上下左右に動かした時に札を動かさないようにする、を Beta に」)
            toggle('地図を上下左右に動かしても札を動かさない(拡大・縮小のときだけ並べ直す)', 'betaFixedLabels');
            // 段 36-2(2026-12-10、利用者「Facility は、白箱・ノードを表示せず文字だけ表示する。Beta で」)
            toggle('建物は名前だけ出す(図形と白い札を出さない)', 'betaFacilityText');
            // 段 36-3 の「検索・経路案内の画面をアプリと同じにする」は 2026-12-13 に正式にして外した(段 38-5。利用者「正式にする」)
            // 段 37-4(2026-12-11、利用者の文書「Website UI 改善案」の案 7+1)。地図の札を短く・帯の上に前へ・次へ(Main/app.js)
            toggle('経路を 1 手ずつ(札を短く、前へ・次へで進む)', 'betaRouteSteps');
            panel.appendChild(beta);

            // 段 68(2026-12-24)。撮影した所だけの試し。中身は Main/map-layers.js
            const trial = document.createElement('section');
            trial.className = 'km-tuning-beta';
            host = trial;
            heading('Beta(試し)', 'h3');
            toggle('航空写真・詳細図に切り替える(2 階・3 階の撮影した廊下だけ)', 'betaLayers');
            if (streetViewAllowed) toggle('ストリートビューを試す(2 階・3 階。写真の無い所はダミー)', 'betaStreetTrial');
            panel.appendChild(trial);
            host = panel;
        }

        const reset = document.createElement('button');
        reset.type = 'button';
        reset.className = 'km-tuning-reset';
        reset.textContent = '既定に戻す';
        reset.addEventListener('click', function () {
            /*
             * **画面ごと作り直す。** 値だけ戻すと、開いているつまみが古い値を
             * 表示したままになり、「押したのに戻っていない」ように見える。
             */
            Object.keys(style.DEFAULTS).forEach(function (key) {
                // 種類ごとの既定も、配った既定へ戻す(2026-10-23。map-style.js の defaultTypes)
                tuning[key] = key === 'types' ? (style.defaultTypes ? style.defaultTypes() : {}) : style.DEFAULTS[key];
            });
            style.save(tuning);
            applyTheme(tuning);
            notify();
            const rebuilt = build(tuning);
            rebuilt.hidden = false;
            activePanel = rebuilt;
            if (!sheet || !sheet.replace('tuning', rebuilt)) panel.replaceWith(rebuilt);
        });
        panel.appendChild(reset);

        const close = document.createElement('button');
        close.type = 'button';
        close.className = 'km-tuning-close';
        close.textContent = '閉じる';
        close.addEventListener('click', function () {
            if (sheet && sheet.isOpen('tuning')) { sheet.close('tuning'); return; }
            panel.hidden = true;
            syncToggle(true);
        });
        panel.appendChild(close);

        return panel;
    }

    window.KM_MAP_TUNING = {
        /**
         * パネルと開くボタンを置く。
         *
         * @param {object} tuning app.js が持っている設定(同じ実体を書き換える)
         * @param {Function} onChange 変わったときに呼ぶ
         */
        install: function (tuning, onChange) {
            listeners.push(onChange);
            applyTheme(tuning);

            activePanel = build(tuning);
            // 引き出しが無いページ(地図編集)だけ、今までどおり左下に浮かせる
            if (!sheet) document.body.appendChild(activePanel);

            /*
             * 開くボタンは**左下の操作バーの中**に入れる(2026-09-05)。
             * アプリの `MapScreen.kt` が「表示調整」「検索」を左下に並べているのに合わせる。
             *
             * それまでは右下に浮いた丸のアイコンだけで、
             *   - 検索の開閉はトップバー、表示調整は右下、と操作が画面の両端に散る
             *   - ⚙ の丸が2つ(トップバーの「ダウンロード・設定」と)あって見分けが付かない
             * という状態だった。
             *
             * 操作バーが無いページ(`admin/map-editor.php`)では、
             * 従来どおり浮いた丸として body に置く。**出ない状態にはしない。**
             */
            const bar = document.getElementById('km-action-bar');
            const button = document.createElement('button');
            button.type = 'button';
            button.title = '表示調整';

            if (bar) {
                // km-tuning-open は Beta「アプリと同じ画面」(段 36-3)の並べ替えの目印
                button.className = 'km-action-btn km-tuning-open';
                const icon = document.createElement('span');
                icon.className = 'km-action-icon';
                icon.setAttribute('aria-hidden', 'true');
                // 絵はアプリの「表示調整」と同じ(段 42)
                icon.appendChild(window.kmIcon('tune'));
                const label = document.createElement('span');
                label.className = 'km-action-label';
                label.textContent = '表示調整';
                button.appendChild(icon);
                button.appendChild(label);
            } else {
                button.className = 'km-tuning-btn';
                button.setAttribute('aria-label', '表示調整');
                button.appendChild(window.kmIcon('tune'));
            }

            toggleButton = button;
            syncToggle(true);

            button.addEventListener('click', function () {
                /*
                 * 公開の地図は左の引き出しに出す(2026-10-23、利用者の指示「ダウンロード・設定のように引き出しで」)。
                 * 開いていることはボタンの側にも出す(押した結果がどこに出たか結び付ける)
                 */
                if (sheet) {
                    if (sheet.isOpen('tuning')) { sheet.close('tuning'); return; }
                    activePanel.hidden = false;
                    sheet.open({ key: 'tuning', title: '表示調整', content: activePanel, onClose: function () { syncToggle(true); } });
                    syncToggle(false);
                    return;
                }
                const panel = activePanel;
                if (!panel) return;
                panel.hidden = !panel.hidden;
                syncToggle(panel.hidden);
            });

            (bar || document.body).appendChild(button);
        },
    };
}());
