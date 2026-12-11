/*
 * `scripts/map-source-lib.js` の検査(2026-12-07、段 34-1)。色分けの画像(地図の正本)から線画と区画の種類の画像を作る決まり。
 *
 *   node src/scripts/js/map-source.test.js
 */
'use strict';

const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const lib = require('../../../scripts/map-source-lib.js');
const auto = require('../../Main/auto-paths.js');

const { PAINT } = lib;

let failures = 0;
let count = 0;
function check(name, expected, actual) {
    count++;
    const ok = JSON.stringify(expected) === JSON.stringify(actual);
    if (!ok) failures++;
    console.log(`  ${name.padEnd(44)} ${ok ? 'PASS' : 'FAIL'}`);
    if (!ok) console.log(`      期待: ${JSON.stringify(expected)}\n      実際: ${JSON.stringify(actual)}`);
}

/** 塗りつぶした画像(RGBA)と、点を打つ・読む道具 */
function canvas(width, height, color) {
    const px = new Uint8Array(width * height * 4);
    for (let p = 0; p < width * height; p++) {
        px[p * 4] = color >> 16;
        px[p * 4 + 1] = (color >> 8) & 0xFF;
        px[p * 4 + 2] = color & 0xFF;
        px[p * 4 + 3] = 255;
    }
    const set = (x, y, c) => { const o = (y * width + x) * 4; px[o] = c >> 16; px[o + 1] = (c >> 8) & 0xFF; px[o + 2] = c & 0xFF; px[o + 3] = 255; };
    const get = (img, x, y) => { const o = (y * width + x) * 4; return img[o + 3] === 0 ? null : (img[o] << 16) | (img[o + 1] << 8) | img[o + 2]; };
    return { px, set, get };
}

console.log('\n== PNG の読み書き ==');
{
    const { px, set } = canvas(7, 5, 0xFFFFFF);
    set(1, 1, 0x000000);
    set(2, 3, 0x74CBFF);
    px[(4 * 7 + 6) * 4 + 3] = 0;   // 右下を透明に
    const png = lib.encodePng(7, 5, px);
    const back = lib.decodePng(png);
    check('パレットで書いて読むと同じ画素', [7, 5, Array.from(px)], [back.width, back.height, Array.from(back.rgba)]);
    check('色が少なければパレット(色の型 3)', 3, png[25]);
    const many = new Uint8Array(300 * 4);
    for (let i = 0; i < 300; i++) { many[i * 4] = i & 0xFF; many[i * 4 + 1] = i >> 8; many[i * 4 + 2] = 7; many[i * 4 + 3] = 255; }
    const rgbaPng = lib.encodePng(300, 1, many);
    check('257 色以上なら RGBA(色の型 6)で同じ画素', [6, true], [rgbaPng[25], Buffer.from(lib.decodePng(rgbaPng).rgba).equals(Buffer.from(many))]);
    // 1 bit のパレットとフィルタ(Sub・Up・Average・Paeth)を手で組んだ PNG も読む
    const chunk = (type, data) => {
        const head = Buffer.alloc(8);
        head.writeUInt32BE(data.length, 0);
        head.write(type, 4, 'latin1');
        const crc = Buffer.alloc(4);
        crc.writeUInt32BE(zlib.crc32(Buffer.concat([head.subarray(4), data])) >>> 0, 0);
        return Buffer.concat([head, data, crc]);
    };
    const ihdr = Buffer.from([0, 0, 0, 8, 0, 0, 0, 2, 1, 3, 0, 0, 0]);
    const raw = Buffer.from([0, 0b10100000, 0, 0b01000001]);
    const onebit = Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('PLTE', Buffer.from([255, 255, 255, 0, 0, 0])),
        chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
    const ob = lib.decodePng(onebit);
    const row = (y) => Array.from({ length: 8 }, (_, x) => ob.rgba[(y * 8 + x) * 4]);
    check('1 bit のパレットを読む', [[0, 255, 0, 255, 255, 255, 255, 255], [255, 0, 255, 255, 255, 255, 255, 0]], [row(0), row(1)]);
    const gray = Buffer.from([0, 0, 0, 3, 0, 0, 0, 2, 8, 0, 0, 0, 0]);
    // 1 行目は Sub(10, +5, +5 = 10, 15, 20)、2 行目は Up(+1)・… Paeth は 1 行目の上が 0 なので Sub と同じ
    const grayRaw = Buffer.from([1, 10, 5, 5, 2, 1, 1, 1]);
    const g = lib.decodePng(Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', gray), chunk('IDAT', zlib.deflateSync(grayRaw)), chunk('IEND', Buffer.alloc(0))]));
    check('灰の 8 bit と Sub・Up のフィルタを読む', [10, 15, 20, 11, 16, 21], Array.from({ length: 6 }, (_, i) => g.rgba[i * 4]));
    let refused = '';
    try { lib.decodePng(Buffer.from('not a png')); } catch (e) { refused = e.message; }
    check('PNG でないものは断る', 'PNG ではありません', refused);
}

console.log('\n== 線画 ==');
{
    // 30×20: 縦の壁(x = 10, 11)の左は部屋・右は道。壁を横切る入口の印(y = 5〜7・x = 7〜14)。右下に灰の描画と色のにじみ
    const W = 30;
    const H = 20;
    const { px, set, get } = canvas(W, H, 0x74CBFF);
    for (let y = 0; y < H; y++) for (let x = 12; x < W; x++) set(x, y, 0xFFFE6F);
    for (let y = 0; y < H; y++) { set(10, y, 0x000000); set(11, y, 0x000000); }
    for (let y = 5; y <= 7; y++) for (let x = 7; x <= 14; x++) set(x, y, 0xFF8A1F);
    set(20, 15, 0x808080);
    set(21, 15, 0xEAEAEA);
    set(22, 15, 0x3366AA);
    const kinds = auto.paintKinds(px, W, H);
    const art = lib.lineArt(px, W, H, kinds);
    check('黒線はそのまま・塗り色は白', [0x000000, 0xFFFFFF, 0xFFFFFF], [get(art, 10, 0), get(art, 3, 3), get(art, 25, 3)]);
    check('入口の印は壁の所だけ黒に戻す(はみ出しは白)', [0xFFFFFF, 0x000000, 0x000000, 0xFFFFFF], [get(art, 8, 6), get(art, 10, 6), get(art, 11, 6), get(art, 13, 6)]);
    check('灰の描画は残す・色のにじみは白', [0x808080, 0xEAEAEA, 0xFFFFFF], [get(art, 20, 15), get(art, 21, 15), get(art, 22, 15)]);
    check('線画は全部不透明', true, Array.from({ length: W * H }, (_, p) => art[p * 4 + 3]).every((a) => a === 255));
}
{
    // 灰で描いた外壁(武道館)を横切る印は灰で戻す。斜めの壁(右下がり)を横切る印も戻す
    const W = 20;
    const H = 20;
    const { px, set, get } = canvas(W, H, 0xFFFE6F);
    for (let x = 0; x < W; x++) set(x, 4, 0x4A4A4A);
    for (let x = 8; x <= 10; x++) for (let y = 2; y <= 6; y++) set(x, y, 0xFF8A1F);
    for (let i = 0; i < 20; i++) set(i, i, 0x000000);
    set(14, 14, 0xFF8A1F);
    const art = lib.lineArt(px, W, H, auto.paintKinds(px, W, H));
    check('灰の外壁を横切る印は灰で戻す', [0x4A4A4A, 0xFFFFFF], [get(art, 9, 4), get(art, 9, 2)]);
    check('斜めの壁の上の印も戻す', 0x000000, get(art, 14, 14));
}
{
    // 透かし「Created By Ito」の範囲(600×600 なら x 6〜276・y 544〜584)の中は黒線のほか白
    const W = 600;
    const H = 600;
    const { px, set, get } = canvas(W, H, 0xFFFFFF);
    set(100, 560, 0xB8B8B8);
    set(101, 560, 0x7A95FF);
    set(102, 560, 0x000000);
    set(300, 560, 0xB8B8B8);
    const art = lib.lineArt(px, W, H, auto.paintKinds(px, W, H));
    check('透かしの範囲の灰と青紫は白・黒線は残す', [0xFFFFFF, 0xFFFFFF, 0x000000], [get(art, 100, 560), get(art, 101, 560), get(art, 102, 560)]);
    check('範囲の外の同じ灰は描画として残す', 0xB8B8B8, get(art, 300, 560));
    check('透かしの範囲は 1600×1200 と 600×600 だけ', [{ x0: 16, y0: 1050, x1: 740, y1: 1170 }, { x0: 6, y0: 544, x1: 276, y1: 584 }, null],
        [lib.watermarkBoxFor(1600, 1200), lib.watermarkBoxFor(600, 600), lib.watermarkBoxFor(100, 100)]);
}

console.log('\n== 種類の画像 ==');
{
    const W = 8;
    const H = 1;
    const { px, set, get } = canvas(W, H, 0xFFFFFF);
    [0xF0F060, 0x70C0F0, 0x40F0A0, 0xF00000, 0xB0B0B0, 0xF060F0, 0x000000, 0xFF8A1F].forEach((c, x) => set(x, 0, c));
    const kinds = auto.paintKinds(px, W, H);
    const img = lib.paintImage(W, H, kinds);
    check('塗り色は基準の色・入れない場所は部屋の色・黒線と印は透明', [0xFFFE6F, 0x74CBFF, 0x4AFFA8, 0x74CBFF, 0xB3B3B3, 0xFF61FB, null, null],
        Array.from({ length: W }, (_, x) => get(img, x, 0)));
    check('読み直すと種類が合う(入れない場所は部屋)', [PAINT.ROAD, PAINT.ROOM, PAINT.FLOORS, PAINT.ROOM, PAINT.EMPTY, PAINT.ELEVATOR, 0, 0],
        Array.from(auto.paintKinds(img, W, H)));
    const white = canvas(1, 1, 0xFFFFFF);
    check('白は白のまま(建物の外)', 0xFFFFFF, white.get(lib.paintImage(1, 1, auto.paintKinds(white.px, 1, 1)), 0, 0));
}

console.log('\n== 歩かせない所(12-08) ==');
{
    // 20×10: 左(x 0〜9)は濃い灰のかたまり(100 画素)・右は道。右の道の中に濃い灰の 1 画素(線のにじみ)と、武道館の灰の外壁(4A4A4A)
    const W = 20;
    const H = 10;
    const { px, set, get } = canvas(W, H, 0xFFFE6F);
    for (let y = 0; y < H; y++) for (let x = 0; x < 10; x++) set(x, y, lib.NO_WALK_COLOR);
    set(15, 5, lib.NO_WALK_COLOR);
    set(17, 5, 0x4A4A4A);
    const kinds = auto.paintKinds(px, W, H);
    const noWalk = lib.noWalkMask(px, W, H);
    check('かたまり(64 画素以上)だけ歩かせない所・にじみの 1 画素と灰の外壁は違う', [1, 1, 0, 0, 0], [noWalk[0], noWalk[5 * W + 9], noWalk[5 * W + 15], noWalk[5 * W + 17], noWalk[5 * W + 12]]);
    check('数は 100 画素・色は 4E4E4E・下限は 64', [100, 0x4E4E4E, 64], [noWalk.reduce((n, v) => n + v, 0), lib.NO_WALK_COLOR, lib.NO_WALK_MIN]);
    const art = lib.lineArt(px, W, H, kinds, noWalk);
    check('線画では白・にじみと灰の外壁は今までどおり残す', [0xFFFFFF, lib.NO_WALK_COLOR, 0x4A4A4A], [get(art, 3, 3), get(art, 15, 5), get(art, 17, 5)]);
    check('noWalk を渡さなくても線画では白(網づくりの読みが「入れない」なので灰の描画にならない)', 0xFFFFFF, get(lib.lineArt(px, W, H, kinds), 3, 3));
    const img = lib.paintImage(W, H, kinds, noWalk);
    check('種類の画像では空白(灰)・道は道', [0xB3B3B3, 0xFFFE6F], [get(img, 3, 3), get(img, 12, 3)]);
    check('網づくりの読みではかたまりは入れない(通れない)・にじみの 1 画素は今までどおり', [PAINT.NO_ENTRY, PAINT.OTHER], [kinds[3 * W + 3], kinds[5 * W + 15]]);
    check('網づくり(auto-paths.js)と同じ色と下限', [lib.NO_WALK_COLOR, lib.NO_WALK_MIN], [auto.NO_WALK_COLOR, auto.NO_WALK_MIN]);
    check('網づくりの読みと noWalkMask が同じ画素', true, Array.from(noWalk).every((v, p) => (v === 1) === (kinds[p] === PAINT.NO_ENTRY)));
}

console.log('\n== 線の比べ ==');
{
    const a = canvas(3, 1, 0xFFFFFF);
    const b = canvas(3, 1, 0xFFFFFF);
    a.set(0, 0, 0); b.set(0, 0, 0);
    a.set(1, 0, 0xB8B8B8);
    b.set(2, 0, 0x404040);
    check('明るさ 200 未満を線として数える', { both: 1, onlyA: 1, onlyB: 1 }, lib.compareLines(a.px, b.px, 3, 1));
}

console.log('\n== 名前の対応 ==');
{
    const sources = lib.MAP_SOURCES;
    check('正本は 17 枚・名前に重なりが無い', [17, 17, 17, 17], [sources.length, new Set(sources.map((e) => e.source)).size,
        new Set(sources.map((e) => e.web)).size, new Set(sources.map((e) => e.app)).size]);
    check('大きさは 1〜5F と外が 1600×1200・別棟が 600×600', true,
        sources.every((e) => (e.web.includes('/bldg/') ? e.width === 600 && e.height === 600 : e.width === 1600 && e.height === 1200)));
    check('種類の画像の置き場', { web: 'Main/Picture/paint/bldg_gym2.png', app: 'paint_bldg_gym2.png' }, lib.paintTargets(sources.find((e) => e.source === 'bldg_gym.png')));
    check('アプリの名前は Android のリソース名に使える字だけ', true, sources.every((e) => /^[a-z0-9_]+\.png$/.test(e.app) && /^[a-z0-9_]+\.png$/.test(lib.paintTargets(e).app)));
    // Website の階の画像(lib/map-floors.php・lib/building-floors.php)と同じ名前
    const php = ['../../lib/map-floors.php', '../../lib/building-floors.php'].map((f) => fs.readFileSync(path.join(__dirname, f), 'utf8')).join('\n');
    const images = Array.from(php.matchAll(/'image' => '(Picture\/[^']+)'/g), (m) => 'Main/' + m[1]).sort();
    check('Website の組み込みの階の画像と同じ 17 枚', images, sources.map((e) => e.web).sort());
    // アプリ(別のリポジトリ)があるときだけ: 下絵の drawable の名前
    const appDir = 'C:/Users/itota/Documents/Test/app/src/main/java/com/ito/kosenmap/';
    if (fs.existsSync(appDir)) {
        const kt = ['MapDrawables.kt', 'BuildingFloorCatalog.kt'].map((f) => fs.readFileSync(appDir + f, 'utf8')).join('\n');
        const drawables = Array.from(new Set(Array.from(kt.matchAll(/R\.drawable\.((?:f[1-5]_r|outside_r|bldg_[a-z0-9_]+))\b/g), (m) => m[1] + '.png'))).sort();
        check('アプリの下絵の drawable と同じ 17 枚', drawables, sources.map((e) => e.app).sort());
    }
}

console.log(failures === 0 ? `\nすべて通過 (${count} 件)` : `\n${failures} 件の失敗 (${count} 件中)`);
process.exit(failures === 0 ? 0 : 1);
