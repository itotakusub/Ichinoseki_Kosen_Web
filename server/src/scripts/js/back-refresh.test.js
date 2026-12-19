/*
 * `Main/back-refresh.js` の検査(2026-12-19、段 48。ログアウトしたあと「戻る」で前の画面を見せない)。
 * ブラウザがメモリから戻す動き(bfcache)は試験用のブラウザでは起きないことがあるので、出来事をまねて全部の場面を見る。
 *
 *   node src/scripts/js/back-refresh.test.js
 */
'use strict';

const fs = require('fs');
const path = require('path');
const vm = require('vm');

const source = fs.readFileSync(path.join(__dirname, '../../Main/back-refresh.js'), 'utf8');

let failures = 0;
let count = 0;
function check(name, expected, actual) {
    count++;
    const ok = JSON.stringify(expected) === JSON.stringify(actual);
    if (!ok) failures++;
    console.log(`  ${name.padEnd(56)} ${ok ? 'PASS' : 'FAIL'}`);
    if (!ok) console.log(`      期待: ${JSON.stringify(expected)}\n      実際: ${JSON.stringify(actual)}`);
}

/** answer: true / false / null(聞けない) / 'bad'(500) */
function page({ shown, guarded, answer }) {
    const on = {};
    const state = { reloads: 0, asked: 0, now: 100000 };
    const root = { style: { visibility: '' } };
    const meta = shown === null ? null : {
        getAttribute: () => (shown ? '1' : '0'),
        hasAttribute: (name) => name === 'data-km-private' && guarded,
    };
    const listen = (type, fn) => { (on[type] = on[type] || []).push(fn); };
    const document = { documentElement: root, visibilityState: 'visible', querySelector: () => meta, addEventListener: listen };
    const window = { addEventListener: listen, location: { reload: () => { state.reloads++; } } };
    const fetch = () => {
        state.asked++;
        if (answer === null) return Promise.reject(new Error('offline'));
        if (answer === 'bad') return Promise.resolve({ ok: false });
        return Promise.resolve({ ok: true, json: () => Promise.resolve({ loggedIn: answer }) });
    };
    vm.runInNewContext(source, { window, document, fetch, Date: { now: () => state.now } });
    const fire = async (type, event) => {
        (on[type] || []).forEach((fn) => fn(event || {}));
        const during = root.style.visibility;
        await new Promise((resolve) => setImmediate(resolve));
        return during;
    };
    return { state, root, document, fire };
}

(async () => {
    const back = async (options) => {
        const p = page(options);
        await p.fire('pagehide', { persisted: true });
        const left = p.root.style.visibility;
        const during = await p.fire('pageshow', { persisted: true });
        return [left, during, p.root.style.visibility, p.state.reloads];
    };
    check('私的な画面・入ったまま: 確かめるまで隠し、読み直さずに見せる', ['hidden', 'hidden', '', 0], await back({ shown: true, guarded: true, answer: true }));
    check('私的な画面・出ている: 隠したまま読み直す', ['hidden', 'hidden', 'hidden', 1], await back({ shown: true, guarded: true, answer: false }));
    check('私的な画面・聞けない: 隠したまま読み直す', ['hidden', 'hidden', 'hidden', 1], await back({ shown: true, guarded: true, answer: null }));
    check('私的な画面・口が 500: 隠したまま読み直す', ['hidden', 'hidden', 'hidden', 1], await back({ shown: true, guarded: true, answer: 'bad' }));
    check('地図・同じ状態: 隠さず何もしない', ['', '', '', 0], await back({ shown: true, guarded: false, answer: true }));
    check('地図・状態が違う: 読み直す', ['', '', '', 1], await back({ shown: false, guarded: false, answer: true }));
    check('地図・聞けない: 今の画面のまま', ['', '', '', 0], await back({ shown: true, guarded: false, answer: null }));
    check('印の無いページ: 何もしない', ['', '', '', 0], await back({ shown: null, guarded: false, answer: false }));

    const plain = page({ shown: true, guarded: true, answer: false });
    await plain.fire('pagehide', { persisted: false });
    await plain.fire('pageshow', { persisted: false });
    check('普通に開いた・離れたとき: 聞かない・隠さない', [0, '', 0], [plain.state.asked, plain.root.style.visibility, plain.state.reloads]);

    const tab = async (options) => { const p = page(options); await p.fire('visibilitychange'); return [p.state.asked, p.state.reloads]; };
    check('開いたままのタブに戻る: 出ていたら読み直す', [1, 1], await tab({ shown: true, guarded: true, answer: false }));
    check('開いたままのタブに戻る: 入ったまま・聞けないときは残す', [[1, 0], [1, 0]], [await tab({ shown: true, guarded: true, answer: true }), await tab({ shown: true, guarded: true, answer: null })]);
    check('開いたままの地図: 聞かない', [0, 0], await tab({ shown: true, guarded: false, answer: false }));

    const often = page({ shown: true, guarded: true, answer: true });
    await often.fire('visibilitychange');
    often.state.now += 9999;
    await often.fire('visibilitychange');
    const within = often.state.asked;
    often.state.now += 1;
    await often.fire('visibilitychange');
    check('タブの行き来では 10 秒に 1 回まで', [1, 2], [within, often.state.asked]);

    console.log(failures === 0 ? `\nすべて通過 (${count} 件)` : `\n${failures} 件失敗 (${count} 件中)`);
    process.exit(failures === 0 ? 0 : 1);
})();
