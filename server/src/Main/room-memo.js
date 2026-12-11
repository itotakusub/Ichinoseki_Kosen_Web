/*
 * 場所の自分のメモ(2026-11-24、段 20。Beta「場所に自分のメモを書く(この端末の中だけ)」。利用者の答え「端末の中だけ」)。
 *
 * - 置き場所は localStorage の km-room-memos-v1。形は {鍵: {text, at}}(鍵は 'n:地点の id' か 'p:一時地点の番号'、at は書いた時刻のミリ秒)
 * - **サーバーへは送らない**(fetch も sendBeacon も使わない。src/scripts/check.php が確かめる)
 * - 読み書きは try/catch で包む。localStorage が使えない環境では、この画面の間だけ持つ(memoryStore)
 * - Beta を OFF にしても、書いたメモは消さない(出さないだけ。Main/app.js の openPlaceSheet が kmBeta('betaMemo') を見る)
 *
 * 上の parse / setMemo / clip は**純粋関数**で、src/scripts/js/room-memo.test.js が Node で試す。
 * アプリ(Android)の NodeMemos.kt と同じ決め方(500 字まで・空にしたら消す・壊れた行は飛ばす)
 */
(function (root) {
    'use strict';

    const STORAGE_KEY = 'km-room-memos-v1';
    const MAX_LENGTH = 500;
    // 保存の間(打ち終わるのを少し待つ)
    const SAVE_DELAY_MS = 600;

    /** 500 字(コードポイント)までに切る。文字列でなければ空 */
    function clip(text) {
        if (typeof text !== 'string') return '';
        const chars = Array.from(text);
        return chars.length > MAX_LENGTH ? chars.slice(0, MAX_LENGTH).join('') : text;
    }

    /** 保存した文字列を読む。**純粋関数**。壊れていれば空、おかしな行は飛ばす */
    function parse(raw) {
        let data;
        try {
            data = JSON.parse(typeof raw === 'string' ? raw : '');
        } catch (e) {
            return {};
        }
        const out = {};
        if (!data || typeof data !== 'object' || Array.isArray(data)) return out;
        Object.keys(data).forEach(function (key) {
            const row = data[key];
            if (!/^[np]:[0-9A-Za-z_-]{1,64}$/.test(key) || !row || typeof row.text !== 'string' || row.text.trim() === '') return;
            out[key] = { text: clip(row.text), at: Number.isFinite(row.at) ? row.at : 0 };
        });
        return out;
    }

    /** 1 件を書き換えた新しい一覧。**純粋関数**。空(空白だけ)にしたら消す */
    function setMemo(all, key, text, now) {
        const next = Object.assign({}, all || {});
        const clipped = clip(text);
        if (clipped.trim() === '') {
            delete next[key];
        } else {
            next[key] = { text: clipped, at: now };
        }
        return next;
    }

    /** 地点・一時地点の鍵 */
    function keyFor(target) {
        if (target && target.poiId !== undefined && target.poiId !== null && target.poiId !== '') return 'p:' + String(Number(target.poiId));
        return target && target.nodeId ? 'n:' + String(target.nodeId) : '';
    }

    // ---- 端末に読み書きする(ブラウザだけ) ----
    let memoryStore = null;
    function readAll() {
        if (memoryStore) return memoryStore;
        try {
            return parse(root.localStorage.getItem(STORAGE_KEY));
        } catch (e) {
            memoryStore = {};
            return memoryStore;
        }
    }
    function writeAll(all) {
        try {
            root.localStorage.setItem(STORAGE_KEY, JSON.stringify(all));
            memoryStore = null;
            return true;
        } catch (e) {
            // 読めない・書けない環境(プライベートの窓など)では、この画面の間だけ持つ
            memoryStore = all;
            return false;
        }
    }

    /**
     * 詳しい情報(引き出し)の中にメモの欄を足す。container は .km-place。
     * 打つと少し待って保存し、「この端末に保存しました」と出す
     */
    function attach(container, target) {
        const key = keyFor(target);
        if (!container || !key || !root.document) return null;
        const doc = root.document;
        const box = doc.createElement('section');
        box.className = 'km-memo';
        const id = 'km-memo-' + key.replace(/[^0-9A-Za-z_-]/g, '-');
        const label = doc.createElement('label');
        label.className = 'km-memo-label';
        label.setAttribute('for', id);
        label.textContent = '自分のメモ';
        const area = doc.createElement('textarea');
        area.id = id;
        area.className = 'km-memo-input';
        area.rows = 3;
        area.maxLength = MAX_LENGTH;
        // i18n の見張りは textarea を飛ばす(打った字を訳さないため)ので、placeholder はここで訳す(段 20。本番で日本語のままだった)
        const placeholder = 'この場所について自分用に書き残せます';
        const i18n = root.KmI18n;
        area.placeholder = i18n && i18n.lang === 'en' && typeof i18n.translate === 'function' ? i18n.translate(placeholder) : placeholder;
        const saved = readAll()[key];
        area.value = saved ? saved.text : '';
        const note = doc.createElement('p');
        note.className = 'km-memo-note';
        note.setAttribute('aria-live', 'polite');
        note.textContent = 'メモはこの端末の中だけに残ります(送りません)。';
        let timer = null;
        const save = function () {
            timer = null;
            const ok = writeAll(setMemo(readAll(), key, area.value, Date.now()));
            note.textContent = ok ? 'この端末に保存しました。' : 'この画面を閉じるまで覚えています(この端末には保存できませんでした)。';
        };
        area.addEventListener('input', function () {
            if (timer) root.clearTimeout(timer);
            timer = root.setTimeout(save, SAVE_DELAY_MS);
        });
        // 引き出しを閉じる前に打ちかけのものを残す
        area.addEventListener('blur', function () {
            if (timer) {
                root.clearTimeout(timer);
                save();
            }
        });
        box.appendChild(label);
        box.appendChild(area);
        box.appendChild(note);
        container.appendChild(box);
        return box;
    }

    const api = {
        STORAGE_KEY: STORAGE_KEY,
        MAX_LENGTH: MAX_LENGTH,
        clip: clip,
        parse: parse,
        setMemo: setMemo,
        keyFor: keyFor,
        attach: attach,
    };
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
    root.KmRoomMemo = api;
}(typeof window !== 'undefined' ? window : globalThis));
