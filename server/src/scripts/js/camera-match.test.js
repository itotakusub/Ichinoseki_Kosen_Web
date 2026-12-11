/*
 * カメラの景色で今いる場所の計算(Main/camera-match.js。2026-11-24、段 20-C)。**node で走らせる**。
 *
 *   node src/scripts/js/camera-match.test.js
 *
 * camera-match.js は純粋関数だけなので、そのまま読む(写しを置かない)
 */
'use strict';

const path = require('path');
const m = require(path.join(__dirname, '..', '..', 'Main', 'camera-match.js'));

let failures = 0;
let count = 0;
function check(label, expected, actual) {
    count++;
    const ok = JSON.stringify(expected) === JSON.stringify(actual);
    if (!ok) failures++;
    console.log(`  ${label.padEnd(48)} ${ok ? 'PASS' : 'FAIL'}`);
    if (!ok) console.log('    期待: ' + JSON.stringify(expected) + '\n    実際: ' + JSON.stringify(actual));
}
const round = (x, n) => Number(x.toFixed(n || 3));

console.log('== camera-match ==');
check('決まりの値', [8, 70, 224, 'mobilenet_v3_small@1', 3], [m.VIEWS, m.FOV_DEG, m.SAMPLE_SIZE, m.MODEL, m.MAX_CANDIDATES]);
check('正規化は長さ 1', [0.6, 0.8], Array.from(m.normalize([3, 4])).map((x) => round(x)));
check('長さ 0 は 0 のまま(NaN にしない)', [0, 0], Array.from(m.normalize([0, 0])));
check('int8 は正規化して 127 倍', [76, 102], Array.from(m.quantize([3, 4])));
check('int8 は -127〜127', [127, -127], Array.from(m.quantize([1e9, 0])).concat(Array.from(m.quantize([-1e9, 0]))).filter((x) => x !== 0));
const q = m.quantize([1, 2, 3, 4]);
check('同じものの近さはほぼ 1', 1, round(m.similarity(q, 0, q, 0, 4), 2));
check('逆向きはほぼ -1', -1, round(m.similarity(q, 0, m.quantize([-1, -2, -3, -4]), 0, 4), 2));
check('直交は 0', 0, round(m.similarity(m.quantize([1, 0]), 0, m.quantize([0, 1]), 0, 2), 2));

// base64(Buffer と同じ結果・往復)
const sample = new Int8Array([0, 1, -1, 127, -127, 64, -64]);
check('base64 は Buffer と同じ', Buffer.from(sample.buffer).toString('base64'), m.toBase64(sample));
check('base64 の往復(長さ 7・8・9)', [true, true, true], [7, 8, 9].map((n) => {
    const a = new Int8Array(n).map((_, i) => (i * 37) % 255 - 127);
    return JSON.stringify(Array.from(m.fromBase64(m.toBase64(a)))) === JSON.stringify(Array.from(a));
}));
check('崩れた base64 は null', [null, null], [m.fromBase64('abc'), m.fromBase64('ab!d')]);

check('方向は 45° ずつ', [0, 45, 90, 135, 180, 225, 270, 315], m.viewYaws());

// 透視の切り出し: 横 8 色の帯の正距円筒。正面(yaw 0)は真ん中の帯、右へ 90° はその 2 つ右の帯。
// 帯は半分ずらして、45° ごとの向きが帯の真ん中に来るようにする(境界ちょうどだと浮動小数の誤差で隣の帯になる)
const W = 64, H = 32;
const data = new Uint8ClampedArray(W * H * 4);
for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const band = Math.floor((x + 4) / 8) % 8;
    const i = (y * W + x) * 4;
    data[i] = band * 30; data[i + 1] = 0; data[i + 2] = y < H / 2 ? 200 : 50; data[i + 3] = 255;
}
const src = { width: W, height: H, data: data };
const center = (img, size) => { const i = ((size >> 1) * size + (size >> 1)) * 4; return img[i]; };
check('正面の真ん中は写真の真ん中(帯 4)', 4 * 30, center(m.perspectiveSample(src, 0, 0, 70, 9), 9));
check('右へ 90° は帯 6', 6 * 30, center(m.perspectiveSample(src, 90, 0, 70, 9), 9));
check('左へ 90°(270°)は帯 2', 2 * 30, center(m.perspectiveSample(src, 270, 0, 70, 9), 9));
check('真後ろ(180°)は端の帯 0', 0, center(m.perspectiveSample(src, 180, 0, 70, 9), 9));
check('上へ傾けると上の半分(青 200)', 200, m.perspectiveSample(src, 0, 30, 70, 9)[((4 * 9) + 4) * 4 + 2]);
check('下へ傾けると下の半分(青 50)', 50, m.perspectiveSample(src, 0, -30, 70, 9)[((4 * 9) + 4) * 4 + 2]);
check('出す大きさと不透明', [9 * 9 * 4, 255], (() => { const o = m.perspectiveSample(src, 10, 5, 70, 9); return [o.length, o[3]]; })());

// サーバーの一覧の読み取り
const enc = (arr) => m.toBase64(m.quantize(arr));
const body = { embeddings: { model: m.MODEL, dims: 2, items: [
    { node: 'a', sha256: 's1', vec: m.toBase64(new Int8Array([127, 0, 0, 127])) },
    { node: 'b', sha256: 's2', vec: enc([1, 1]) },
    { node: 'c', sha256: 's3', vec: m.toBase64(new Int8Array([1, 2, 3])) },
    { node: '', sha256: 's4', vec: enc([1, 0]) },
    { node: 'd', sha256: 's5', vec: 'bad!' },
] } };
const index = m.decodeIndex(body);
check('一覧: 長さが dims の倍数でない・名前なし・崩れは落とす', ['a', 'b'], index.items.map((i) => i.node));
check('一覧: モデルが違えば空', 0, m.decodeIndex({ embeddings: { model: 'other', dims: 2, items: body.embeddings.items } }).items.length);
check('一覧: dims が変なら空', 0, m.decodeIndex({ model: m.MODEL, dims: 3.5, items: [] }).items.length);

// 並べ方
const ranked = m.rankPlaces(m.quantize([0, 1]), index.items, 2, 3, 0);
check('近い順(a の 2 方向目がぴったり)', ['a', 'b'], ranked.map((r) => r.node));
check('地点ごとに一番近い方向', [1, 1], [ranked[0].view, round(ranked[0].score, 2)]);
check('しきい値より遠いものは出さない', ['a'], m.rankPlaces(m.quantize([0, 1]), index.items, 2, 3, 0.9).map((r) => r.node));
check('件数の上限', 1, m.rankPlaces(m.quantize([0, 1]), index.items, 2, 1, 0).length);
check('問い合わせの長さが違えば空', [], m.rankPlaces(m.quantize([0, 1, 0]), index.items, 2, 3, 0));

console.log(`\n${count} 件中 ${count - failures} 件通過`);
process.exit(failures === 0 ? 0 : 1);
