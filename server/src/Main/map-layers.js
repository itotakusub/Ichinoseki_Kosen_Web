/*
 * 地図のレイヤー(航空写真・詳細図・模式図)と、ストリートビューの試し(2026-12-24、段 68。Beta)。
 *
 * 利用者「とりあえず 2F と 3F の分かっているところだけ、航空写真、詳細図、模式図を表示させてください。Beta で」
 *       「ストリートビューもお願いします。画像がない場所はダミーを入れてください」
 *
 * - 表示調整の「Beta(試し)」で ON にした人にだけ出す(betaLayers・betaStreetTrial。地図編集では効かない)
 * - 一覧と絵は api/floor-image.php(地図の錠の内側)から取る。ON にするまで何も取らない
 * - 見取り図は模式図のまま。その上に、撮影した廊下の絵を同じ場所へ重ね、下の図は薄くする。データの無い階では切り替えを出さない
 * - 計算(KmMapLayers)は DOM に触らない純粋な関数。node で試す(scripts/js/map-layers.test.js)
 */
(function (root) {
    'use strict';

    const MODES = ['photo', 'detail', 'plan'];
    const STORAGE_KEY = 'km-map-layer';
    const PIECE = /^[1-5]-[a-z]+[0-9]?$/;
    const ENDPOINT = '/api/floor-image.php';

    const core = {
        /** 覚えていた値。知らない値・初めてなら航空写真(ON にしてすぐ変わったのが分かるように) */
        mode(value) {
            return MODES.indexOf(value) >= 0 ? value : 'photo';
        },
        /** 絵の URL。名前の形が違えば null */
        url(kind, id, ver) {
            if ((kind !== 'photo' && kind !== 'detail') || !PIECE.test(String(id || ''))) return null;
            return ENDPOINT + '?layer=' + kind + '&piece=' + id + '&v=' + encodeURIComponent(String(ver || ''));
        },
        /** その階の廊下のうち、枠の値がそろっている物 */
        pieces(index, floor) {
            const list = index && index.floors ? index.floors[String(floor)] : null;
            return (Array.isArray(list) ? list : []).filter((piece) => piece && PIECE.test(String(piece.id || ''))
                && Array.isArray(piece.box) && piece.box.length === 4 && piece.box.every((v) => Number.isFinite(v))
                && piece.box[0] < piece.box[2] && piece.box[1] < piece.box[3]);
        },
        /** 枠 [x0, y0, x1, y1](y は上が大きい)→ Leaflet の [[y0, x0], [y1, x1]] */
        bounds(piece) {
            return [[piece.box[1], piece.box[0]], [piece.box[3], piece.box[2]]];
        },
        /** その階の天井の高さ(低い方と高い方)。1 つも分からなければ null */
        ceilings(pieces) {
            const known = pieces.map((piece) => piece.ceiling).filter((v) => Number.isFinite(v) && v > 0);
            return known.length === 0 ? null : [Math.min.apply(null, known), Math.max.apply(null, known)];
        },
        /** 一覧の点 → 地図の点(app.js の renderStreetViewPoints と panorama-viewer.js が読む形) */
        points(index, english) {
            const ver = String((index && index.ver) || '');
            return (index && Array.isArray(index.points) ? index.points : []).filter((point) => point && point.id && point.still
                && Number.isFinite(point.x) && Number.isFinite(point.y)).map((point) => {
                const place = english ? 'Hallway, floor ' + point.floor : point.floor + ' 階の廊下';
                return {
                    id: 'trial-' + point.id,
                    floor: String(point.floor),
                    x: point.x,
                    y: point.y,
                    to: (Array.isArray(point.to) ? point.to : []).map((id) => 'trial-' + id),
                    way: Object.fromEntries(Object.entries(point.way || {}).map(([id, turn]) => ['trial-' + id, turn])),
                    dummy: point.dummy === true,
                    label: point.dummy === true ? place + (english ? ' (no photo yet)' : '(まだ写真がありません)') : place,
                    panoramas: [{ still: point.still, ver: ver, heading: point.heading }],
                };
            });
        },
        /**
         * 印が重ならないように間引く。kept(先に出している点)と、写真のある点を優先する。
         * scale は 1 単位が何 px か、gap は印の間の px
         */
        thin(points, scale, gap, kept) {
            const out = [];
            const near = (a, b) => Math.hypot(Number(a.x) - Number(b.x), Number(a.y) - Number(b.y)) * scale < gap;
            points.filter((p) => !p.dummy).concat(points.filter((p) => p.dummy)).forEach((point) => {
                if (out.concat(kept || []).some((other) => near(point, other))) return;
                out.push(point);
            });
            return out;
        },
    };

    root.KmMapLayers = core;
    if (typeof module !== 'undefined' && module.exports) {
        module.exports = core;
        return;
    }
    if (root.isAdmin) return;

    const english = () => !!(root.KmI18n && root.KmI18n.lang === 'en');
    const isOn = (key) => typeof root.kmBeta === 'function' && root.kmBeta(key);
    let index = null;
    let loading = null;
    let shown = null;      // 重ねている絵(L.layerGroup)
    let panel = null;      // 切り替えの部品
    let mode = core.mode(readMode());

    function readMode() {
        try { return root.localStorage.getItem(STORAGE_KEY); } catch (e) { return null; }
    }

    function load() {
        if (index) return Promise.resolve(index);
        if (!loading) {
            loading = root.fetch(ENDPOINT + '?layers=1', { credentials: 'same-origin' })
                .then((response) => { if (!response.ok) throw new Error('HTTP ' + response.status); return response.json(); })
                .then((body) => { index = body; return body; })
                .finally(() => { loading = null; });
        }
        return loading;
    }

    /** 切り替えの部品。1 度だけ作り、要らないときは隠す */
    function buildPanel() {
        const el = document.createElement('div');
        el.className = 'km-layers';
        el.setAttribute('role', 'group');
        el.setAttribute('aria-label', '地図のレイヤー');
        const row = document.createElement('div');
        row.className = 'km-layers-row';
        [['photo', '航空写真'], ['detail', '詳細図'], ['plan', '模式図']].forEach(([value, text]) => {
            const button = document.createElement('button');
            button.type = 'button';
            button.className = 'km-layers-btn';
            button.dataset.kmLayer = value;
            button.textContent = text;
            button.addEventListener('click', () => {
                mode = value;
                try { root.localStorage.setItem(STORAGE_KEY, value); } catch (e) { /* 覚えられなくても切り替える */ }
                render();
            });
            row.appendChild(button);
        });
        const note = document.createElement('p');
        note.className = 'km-layers-note';
        note.setAttribute('role', 'status');
        el.append(row, note);
        document.body.appendChild(el);
        return el;
    }

    function noteText(pieces) {
        const en = english();
        if (mode === 'photo') return en ? 'Only the hallways we have filmed. Zoom in to see them' : '撮影した廊下だけ。拡大すると見えます';
        if (mode !== 'detail') return '';
        const c = core.ceilings(pieces);
        const range = c ? (c[0] === c[1] ? c[0].toFixed(1) : c[0].toFixed(1) + '〜' + c[1].toFixed(1)) : '';
        if (en) return 'In metres, estimated from video (not measured by tape)' + (c ? '. Ceiling about ' + range.replace('〜', '–') + ' m' : '');
        return '数字は m。撮影から出した値で、メジャーではまだ測っていません' + (c ? '。天井 約 ' + range + ' m' : '');
    }

    function render() {
        const map = root.map;
        if (shown && map) map.removeLayer(shown);
        shown = null;
        const pieces = map && index && isOn('betaLayers') ? core.pieces(index, root.currentFloor) : [];
        document.documentElement.toggleAttribute('data-km-layer-on', pieces.length > 0 && mode !== 'plan');
        if (pieces.length === 0) {
            if (panel) panel.hidden = true;
            return;
        }
        if (!panel) panel = buildPanel();
        panel.hidden = false;
        panel.querySelectorAll('.km-layers-btn').forEach((button) => {
            const active = button.dataset.kmLayer === mode;
            button.classList.toggle('is-active', active);
            button.setAttribute('aria-pressed', active ? 'true' : 'false');
        });
        const note = panel.querySelector('.km-layers-note');
        note.textContent = noteText(pieces);
        note.hidden = note.textContent === '';
        if (mode === 'plan') return;
        // zIndex 2: 床の絵(1)の上・通路や経路の線(Leaflet の 200)の下
        shown = root.L.layerGroup(pieces.map((piece) => root.L.imageOverlay(core.url(mode, piece.id, index.ver), core.bounds(piece),
            { className: 'km-layer-img', zIndex: 2, alt: piece.name || '' }))).addTo(map);
    }

    function sync() {
        const wantStreet = isOn('betaStreetTrial');
        if (!isOn('betaLayers') && !wantStreet) {
            render();
            if (root.kmSetTrialStreetPoints) root.kmSetTrialStreetPoints([]);
            return;
        }
        load().then(() => {
            render();
            if (root.kmSetTrialStreetPoints) root.kmSetTrialStreetPoints(isOn('betaStreetTrial') ? core.points(index, english()) : []);
        }).catch((error) => console.warn('地図のレイヤーを読めませんでした:', error));
    }

    root.addEventListener('km:beta-change', (event) => {
        const keys = event.detail && Array.isArray(event.detail.keys) ? event.detail.keys : [];
        if (keys.includes('betaLayers') || keys.includes('betaStreetTrial')) sync();
    });
    root.addEventListener('km:floor', render);
    // 地図と kmBeta は app.js が DOMContentLoaded の後に用意する。できたら合図が来る
    root.addEventListener('km:beta-ready', sync);
}(typeof window !== 'undefined' ? window : globalThis));