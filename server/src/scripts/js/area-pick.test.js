/*
 * `Main/area-pick.js` の検査(2026-12-10、段 36-2。塗った区画を押して地点を選ぶ)。
 * 箱の並べ方・座標の直し方・塗りの色で確かめる(廊下・L 字の箱の重なり)。
 *
 *   node src/scripts/js/area-pick.test.js
 */
'use strict';

const pick = require('../../Main/area-pick.js');

let failures = 0;
let count = 0;
function check(name, expected, actual) {
    count++;
    const ok = JSON.stringify(expected) === JSON.stringify(actual);
    if (!ok) failures++;
    console.log(`  ${name.padEnd(48)} ${ok ? 'PASS' : 'FAIL'}`);
    if (!ok) console.log(`      期待: ${JSON.stringify(expected)}\n      実際: ${JSON.stringify(actual)}`);
}

/*
 * 100×60 の画像(Web の座標も 100×60。y は下から上)。
 *   部屋 A: 画素 x 10〜39・y 10〜49(青)。部屋 B: 画素 x 60〜89・y 10〜29(青)。間は廊下(黄)。外枠と仕切りは黒。
 *   L 字の部屋 L: 画素 x 60〜89・y 30〜49 の下の帯と、x 40〜59・y 40〜49(部屋 B の箱の外。L の箱は B の箱と重なる)
 */
const W = 100;
const H = 60;
const BLUE = [205, 231, 247];
const YELLOW = [251, 243, 196];
const BLACK = [0, 0, 0];
function makeImage() {
    const data = new Uint8ClampedArray(W * H * 4);
    const put = (x, y, c) => { const i = (y * W + x) * 4; data[i] = c[0]; data[i + 1] = c[1]; data[i + 2] = c[2]; data[i + 3] = 255; };
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) put(x, y, YELLOW);
    for (let y = 10; y <= 49; y++) for (let x = 10; x <= 39; x++) put(x, y, BLUE);
    for (let y = 10; y <= 29; y++) for (let x = 60; x <= 89; x++) put(x, y, BLUE);
    for (let y = 31; y <= 49; y++) for (let x = 60; x <= 89; x++) put(x, y, BLUE);
    for (let y = 40; y <= 49; y++) for (let x = 41; x <= 59; x++) put(x, y, BLUE);
    // B と L の間の仕切り(画素の y 30)・A と L の下の帯の間の仕切り(x 40)
    for (let x = 60; x <= 89; x++) put(x, 30, BLACK);
    for (let y = 40; y <= 49; y++) put(40, y, BLACK);
    return { data: data, width: W, height: H };
}
const coord = { w: W, h: H };
// 箱は Web の座標(y は H - 画素の y)。[x, y, 左, 下, 右, 上]
// B の箱はわざと下へ広げ(Web の y 20〜50)、L の下の帯と重ねる。面積は B 900 < L 931 なので B を先に見る
const centers = {
    a: [25, 30, 10, 11, 40, 50],
    b: [75, 40, 60, 20, 90, 50],
    l: [75, 15, 41, 11, 90, 30],
};

console.log('\n== 箱の並べ方 ==');
check('点を含む箱は小さい順(重なりは B・L)', ['b', 'l'], pick.candidates(centers, 70, 25).map((h) => h.id));
check('廊下(箱の外)は無し', [], pick.candidates(centers, 50, 55).map((h) => h.id));
check('使えない地点は外す', ['l'], pick.candidates(centers, 70, 25, (id) => id !== 'b').map((h) => h.id));
check('形の違う値は読まない', [], pick.candidates({ x: [1, 2, 3], y: 'no' }, 2, 2).map((h) => h.id));
check('箱の縁の 1 つ外も中', ['a'], pick.candidates(centers, 9.5, 30).map((h) => h.id));

console.log('\n== 座標の直し方 ==');
check('Web の座標 → 画素(y を反す)', { px: 25, py: 30 }, pick.toPixel(25, 30, coord, { w: W, h: H }));
check('画像が 2 倍なら画素も 2 倍', { px: 50, py: 20 }, pick.toPixel(25, 50, coord, { w: 200, h: 120 }));

console.log('\n== 塗りの色で確かめる ==');
const image = makeImage();
check('部屋 A の中を押すと A', 'a', pick.pick(centers, 20, 20, coord, image));
check('部屋 B の中を押すと B', 'b', pick.pick(centers, 80, 45, coord, image));
// 画素 (65, 35) は L の下の帯(Web の y = 25)。小さい B の箱にも入るが、仕切りで B の真ん中へ届かないので L
check('箱が重なっても塗りの続く方(L の下の帯 → L)', 'l', pick.pick(centers, 65, 25, coord, image));
// 画素 (50, 45) は L の横の帯(Web の y = 15)。この点は L の箱だけ
check('L の横の帯を押すと L', 'l', pick.pick(centers, 50, 15, coord, image));
// 画素 (50, 15) は廊下(Web の y = 45)。L の箱に入るが色が違う
check('廊下を押すと選ばない(箱に入っていても)', null, pick.pick(centers, 50, 45, coord, image));
// 画素 (70, 30) は B と L の間の仕切り(黒。Web の y = 30)
check('仕切りの線を押すと選ばない', null, pick.pick(centers, 70, 30, coord, image));
check('画像が無ければ箱だけ(いちばん小さい箱)', 'b', pick.pick(centers, 70, 40, coord, null));
check('箱の外は画像が無くても選ばない', null, pick.pick(centers, 50, 55, coord, null));

console.log(failures === 0 ? `\nすべて通過 (${count} 件)` : `\n${failures} 件の失敗 (${count} 件中)`);
process.exit(failures === 0 ? 0 : 1);
