/*
 * `admin/assets/js/street-view-import.js` の parseManifest の検査(2026-12-23、段階 2)。**node で走らせる**。
 *
 *   node src/scripts/js/street-view-import.test.js
 *
 * manifest.json は scripts/street_view_3d.py が作る形(kosenmap-street-view-import 版 1)
 */
'use strict';

const path = require('path');
const { parseManifest } = require(path.join(__dirname, '..', '..', 'admin', 'assets', 'js', 'street-view-import.js'));

let failures = 0;
let count = 0;
function check(label, expected, actual) {
    count++;
    if (JSON.stringify(expected) !== JSON.stringify(actual)) {
        failures++;
        console.log(`  ${label.padEnd(44)} FAIL  (期待 ${JSON.stringify(expected)} / 実際 ${JSON.stringify(actual)})`);
        return;
    }
    console.log(`  ${label.padEnd(44)} PASS`);
}

const manifest = (points, extra) => JSON.stringify(Object.assign({ format: 'kosenmap-street-view-import', version: 1, floor: '3', points: points }, extra || {}));
const ok = { label: '動画 001', x: 100, y: 200, heading: 45.5, photo: 'frame_0001.jpg' };

console.log('\n== street-view-import: 形を確かめる ==');
check('JSON でなければ断る', 1, parseManifest('{', [], '3', 1000, 800).errors.length);
check('形が違えば断る', true, parseManifest(JSON.stringify({ format: 'x' }), [], '3', 1000, 800).errors[0].includes('形が違います'));
check('版が違えば断る', true, parseManifest(manifest([ok], { version: 2 }), ['frame_0001.jpg'], '3', 1000, 800).errors[0].includes('版 2'));
check('階が違えば断る(その階を開くように言う)', true, parseManifest(manifest([ok], { floor: '2' }), ['frame_0001.jpg'], '3', 1000, 800).errors[0].includes('2 の階'));
check('点が無ければ断る', true, parseManifest(manifest([]), [], '3', 1000, 800).errors.length === 1);
check('301 個は断る', true, parseManifest(manifest(new Array(301).fill(ok)), ['frame_0001.jpg'], '3', 1000, 800).errors[0].includes('300'));

console.log('\n== street-view-import: 点 ==');
const good = parseManifest(manifest([ok]), ['frame_0001.jpg'], '3', 1000, 800);
check('よい点はそのまま', [{ index: 0, label: '動画 001', x: 100, y: 200, heading: 45.5, photo: 'frame_0001.jpg' }], good.points);
check('よいときは誤りなし', [], good.errors);
const mixed = parseManifest(manifest([
    ok,
    Object.assign({}, ok, { x: 1200 }),
    Object.assign({}, ok, { heading: 360 }),
    Object.assign({}, ok, { photo: 'nope.jpg' }),
    Object.assign({}, ok, { photo: '' }),
    Object.assign({}, ok, { heading: null, photo: 'FRAME_0002.JPG' }),
    null,
]), ['frame_0001.jpg', 'frame_0002.jpg'], '3', 1000, 800);
check('取り込める点だけ残す', [0, 5], mixed.points.map((p) => p.index));
check('飛ばす理由', ['位置が階の図の外', '向きが 0 以上 360 未満ではない', '写真 nope.jpg が選ばれていない', '写真の名前が無い', '点の形が違う'],
    mixed.skipped.map((s) => s.reason));
check('写真の名前は大文字小文字を見ない(選んだ名前を使う)', 'frame_0002.jpg', mixed.points[1].photo);
check('向きなしは null', null, mixed.points[1].heading);
const label = parseManifest(manifest([Object.assign({}, ok, { label: '  a\nb' + 'x'.repeat(80) })]), ['frame_0001.jpg'], '3', 1000, 800);
check('名前の改行を空白に・60 字まで', 60, label.points[0].label.length);
check('名前の頭の空白を外す', 'a b', label.points[0].label.slice(0, 3));
check('全部飛ばすなら誤り', true, parseManifest(manifest([Object.assign({}, ok, { photo: 'x.jpg' })]), [], '3', 1000, 800).errors.length === 1);
check('座標は 0.01 に丸める', [100.12, 200.99], (() => { const p = parseManifest(manifest([Object.assign({}, ok, { x: 100.123, y: 200.987 })]), ['frame_0001.jpg'], '3', 1000, 800).points[0]; return [p.x, p.y]; })());
check('階は文字と数を同じに見る', 1, parseManifest(manifest([ok], { floor: 3 }), ['frame_0001.jpg'], '3', 1000, 800).points.length);

console.log('');
if (failures === 0) {
    console.log(`すべて通過 (${count} 件)`);
    process.exit(0);
}
console.log(`${failures} 件失敗 / ${count} 件`);
process.exit(1);
