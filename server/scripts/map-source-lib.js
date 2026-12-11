/*
 * 色分けの画像(地図の正本)から、見せる見取り図(線画)と区画の種類の画像を作る純粋関数(2026-12-07、段 34-1)。
 *
 * 利用者の決め(12-07): 原本の見取り図を撤廃し、利用者が GIMP で塗った色分けの画像を地図の正本にする。
 * 正本はリポジトリの外(既定は `Website\マップ_扉の整理_画像\PNG\`)に置き、ここで作った線画と種類の画像だけを
 * Website(`src/Main/Picture/`)とアプリ(`res/drawable/`)へ置く。台本は `map-source-build.js`(`map-source-build.ps1` から呼ぶ)。
 * 試験は `src/scripts/js/map-source.test.js`。
 *
 * 色の読みは `src/Main/auto-paths.js` の `paintKinds`(網を作るときと同じ読み)をそのまま使う。
 */
'use strict';

const zlib = require('zlib');
const auto = require('../src/Main/auto-paths.js');

const { PAINT } = auto;

/**
 * 正本のファイル名 → 置き場の対応(1 か所)。web は `src/` から見た線画の場所、app はアプリの drawable の名前。
 * 種類の画像は web が `Main/Picture/paint/<web の名前>`、app が `paint_<app の名前>`。
 * GIMP の `bldg_gym.png` は第二体育館(置き場の名前は `bldg_gym2.png`。2026-12-03 に確かめた)
 */
const MAP_SOURCES = [
    { source: '1F.png', web: 'Main/Picture/１階.png', app: 'f1_r.png', width: 1600, height: 1200 },
    { source: '2F.png', web: 'Main/Picture/２階.png', app: 'f2_r.png', width: 1600, height: 1200 },
    { source: '3F.png', web: 'Main/Picture/３階.png', app: 'f3_r.png', width: 1600, height: 1200 },
    { source: '4F.png', web: 'Main/Picture/４階.png', app: 'f4_r.png', width: 1600, height: 1200 },
    { source: '5F.png', web: 'Main/Picture/５階.png', app: 'f5_r.png', width: 1600, height: 1200 },
    { source: 'outside_r.png', web: 'Main/Picture/外全体図.png', app: 'outside_r.png', width: 1600, height: 1200 },
    { source: 'bldg_library_1f.png', web: 'Main/Picture/bldg/bldg_library_1f.png', app: 'bldg_library_1f.png', width: 600, height: 600 },
    { source: 'bldg_library_2f.png', web: 'Main/Picture/bldg/bldg_library_2f.png', app: 'bldg_library_2f.png', width: 600, height: 600 },
    { source: 'bldg_hagitomo_1f.png', web: 'Main/Picture/bldg/bldg_hagitomo_1f.png', app: 'bldg_hagitomo_1f.png', width: 600, height: 600 },
    { source: 'bldg_hagitomo_2f.png', web: 'Main/Picture/bldg/bldg_hagitomo_2f.png', app: 'bldg_hagitomo_2f.png', width: 600, height: 600 },
    { source: 'bldg_techno_center_1f.png', web: 'Main/Picture/bldg/bldg_techno_center_1f.png', app: 'bldg_techno_center_1f.png', width: 600, height: 600 },
    { source: 'bldg_techno_center_2f.png', web: 'Main/Picture/bldg/bldg_techno_center_2f.png', app: 'bldg_techno_center_2f.png', width: 600, height: 600 },
    { source: 'bldg_gym1.png', web: 'Main/Picture/bldg/bldg_gym1.png', app: 'bldg_gym1.png', width: 600, height: 600 },
    { source: 'bldg_gym.png', web: 'Main/Picture/bldg/bldg_gym2.png', app: 'bldg_gym2.png', width: 600, height: 600 },
    { source: 'bldg_budokan.png', web: 'Main/Picture/bldg/bldg_budokan.png', app: 'bldg_budokan.png', width: 600, height: 600 },
    { source: 'bldg_machine_shop.png', web: 'Main/Picture/bldg/bldg_machine_shop.png', app: 'bldg_machine_shop.png', width: 600, height: 600 },
    { source: 'bldg_chem_shop.png', web: 'Main/Picture/bldg/bldg_chem_shop.png', app: 'bldg_chem_shop.png', width: 600, height: 600 },
];

/** 種類の画像の置き場(web は `src/` から見た場所・app は drawable の名前) */
function paintTargets(entry) {
    const name = entry.web.split('/').pop();
    return { web: 'Main/Picture/paint/' + name, app: 'paint_' + entry.app };
}

// ---- PNG ----

const PNG_SIGNATURE = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

function paeth(a, b, c) {
    const p = a + b - c;
    const pa = Math.abs(p - a);
    const pb = Math.abs(p - b);
    const pc = Math.abs(p - c);
    if (pa <= pb && pa <= pc) return a;
    return pb <= pc ? b : c;
}

/**
 * PNG を読む。返すのは { width, height, rgba }(rgba は Uint8Array・1 画素 4 バイト)。
 * 8 bit の灰・RGB・パレット(1/2/4/8 bit)・灰+α・RGBA を読む。16 bit とインターレースは断る(GIMP の書き出しと前の原本は当たらない)
 */
function decodePng(buf) {
    if (buf.length < 8 || !buf.subarray(0, 8).equals(PNG_SIGNATURE)) throw new Error('PNG ではありません');
    let pos = 8;
    let width = 0;
    let height = 0;
    let depth = 0;
    let ctype = 0;
    let interlace = 0;
    let palette = null;
    let trns = null;
    const idat = [];
    while (pos + 8 <= buf.length) {
        const len = buf.readUInt32BE(pos);
        const type = buf.toString('latin1', pos + 4, pos + 8);
        const data = buf.subarray(pos + 8, pos + 8 + len);
        pos += 12 + len;
        if (type === 'IHDR') {
            width = data.readUInt32BE(0);
            height = data.readUInt32BE(4);
            depth = data[8];
            ctype = data[9];
            interlace = data[12];
        } else if (type === 'PLTE') palette = data;
        else if (type === 'tRNS') trns = data;
        else if (type === 'IDAT') idat.push(data);
        else if (type === 'IEND') break;
    }
    const channels = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 }[ctype];
    if (!channels || width <= 0 || height <= 0) throw new Error('PNG の頭が読めません');
    if (interlace !== 0) throw new Error('インターレースの PNG は読めません');
    if (depth === 16 || (depth !== 8 && !(ctype === 3 || ctype === 0))) throw new Error('この深さの PNG は読めません: ' + depth);
    if (ctype === 3 && !palette) throw new Error('パレットがありません');
    const bitsPerPixel = channels * depth;
    const bpp = Math.max(1, bitsPerPixel >> 3);
    const stride = Math.ceil(width * bitsPerPixel / 8);
    const raw = zlib.inflateSync(Buffer.concat(idat));
    if (raw.length < (stride + 1) * height) throw new Error('PNG の中身が短すぎます');
    const data = Buffer.alloc(stride * height);
    let prev = Buffer.alloc(stride);
    for (let y = 0; y < height; y++) {
        const filter = raw[y * (stride + 1)];
        const line = raw.subarray(y * (stride + 1) + 1, y * (stride + 1) + 1 + stride);
        const cur = data.subarray(y * stride, (y + 1) * stride);
        for (let i = 0; i < stride; i++) {
            const a = i >= bpp ? cur[i - bpp] : 0;
            const b = prev[i];
            const c = i >= bpp ? prev[i - bpp] : 0;
            let v = line[i];
            if (filter === 1) v += a;
            else if (filter === 2) v += b;
            else if (filter === 3) v += (a + b) >> 1;
            else if (filter === 4) v += paeth(a, b, c);
            else if (filter !== 0) throw new Error('知らないフィルタ: ' + filter);
            cur[i] = v & 0xFF;
        }
        prev = cur;
    }
    const rgba = new Uint8Array(width * height * 4);
    const sample = (row, x) => {
        if (depth === 8) return row[x];
        const per = 8 / depth;
        const byte = row[Math.floor(x / per)];
        const shift = 8 - depth * (x % per + 1);
        return (byte >> shift) & ((1 << depth) - 1);
    };
    for (let y = 0; y < height; y++) {
        const row = data.subarray(y * stride, (y + 1) * stride);
        for (let x = 0; x < width; x++) {
            const o = (y * width + x) * 4;
            if (ctype === 3) {
                const i = sample(row, x);
                rgba[o] = palette[i * 3];
                rgba[o + 1] = palette[i * 3 + 1];
                rgba[o + 2] = palette[i * 3 + 2];
                rgba[o + 3] = trns && i < trns.length ? trns[i] : 255;
            } else if (ctype === 0) {
                const v = depth === 8 ? row[x] : Math.round(sample(row, x) * 255 / ((1 << depth) - 1));
                rgba[o] = rgba[o + 1] = rgba[o + 2] = v;
                rgba[o + 3] = 255;
            } else if (ctype === 4) {
                rgba[o] = rgba[o + 1] = rgba[o + 2] = row[x * 2];
                rgba[o + 3] = row[x * 2 + 1];
            } else if (ctype === 2) {
                rgba[o] = row[x * 3];
                rgba[o + 1] = row[x * 3 + 1];
                rgba[o + 2] = row[x * 3 + 2];
                rgba[o + 3] = 255;
            } else {
                rgba[o] = row[x * 4];
                rgba[o + 1] = row[x * 4 + 1];
                rgba[o + 2] = row[x * 4 + 2];
                rgba[o + 3] = row[x * 4 + 3];
            }
        }
    }
    return { width, height, rgba };
}

function chunk(type, data) {
    const head = Buffer.alloc(8);
    head.writeUInt32BE(data.length, 0);
    head.write(type, 4, 'latin1');
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(zlib.crc32(Buffer.concat([head.subarray(4), data])) >>> 0, 0);
    return Buffer.concat([head, data, crc]);
}

/**
 * PNG に書く。色が 256 までならパレット(8 bit・透明はパレットの tRNS)、超えたら RGBA。フィルタは無し・deflate は最大。
 * パレットの並びは最初に出た順(同じ画素なら毎回同じバイトになる)
 */
function encodePng(width, height, rgba) {
    const total = width * height;
    const index = new Map();
    const colors = [];
    const indices = new Uint8Array(total);
    let paletted = true;
    for (let p = 0; p < total; p++) {
        const key = ((rgba[p * 4] << 24) | (rgba[p * 4 + 1] << 16) | (rgba[p * 4 + 2] << 8) | rgba[p * 4 + 3]) >>> 0;
        let i = index.get(key);
        if (i === undefined) {
            if (colors.length >= 256) { paletted = false; break; }
            i = colors.length;
            index.set(key, i);
            colors.push(key);
        }
        indices[p] = i;
    }
    const ihdr = Buffer.alloc(13);
    ihdr.writeUInt32BE(width, 0);
    ihdr.writeUInt32BE(height, 4);
    ihdr[8] = 8;
    ihdr[9] = paletted ? 3 : 6;
    const parts = [PNG_SIGNATURE, chunk('IHDR', ihdr)];
    let raw;
    if (paletted) {
        const plte = Buffer.alloc(colors.length * 3);
        let lastAlpha = -1;
        colors.forEach((c, i) => {
            plte[i * 3] = c >>> 24;
            plte[i * 3 + 1] = (c >>> 16) & 0xFF;
            plte[i * 3 + 2] = (c >>> 8) & 0xFF;
            if ((c & 0xFF) !== 255) lastAlpha = i;
        });
        parts.push(chunk('PLTE', plte));
        if (lastAlpha >= 0) parts.push(chunk('tRNS', Buffer.from(colors.slice(0, lastAlpha + 1).map((c) => c & 0xFF))));
        raw = Buffer.alloc((width + 1) * height);
        for (let y = 0; y < height; y++) raw.set(indices.subarray(y * width, (y + 1) * width), y * (width + 1) + 1);
    } else {
        raw = Buffer.alloc((width * 4 + 1) * height);
        for (let y = 0; y < height; y++) raw.set(rgba.subarray(y * width * 4, (y + 1) * width * 4), y * (width * 4 + 1) + 1);
    }
    parts.push(chunk('IDAT', zlib.deflateSync(raw, { level: 9 })), chunk('IEND', Buffer.alloc(0)));
    return Buffer.concat(parts);
}

// ---- 線画と種類の画像 ----

/**
 * 透かし「Created By Ito」の範囲(画素。両端を含む)。利用者の決め(12-07)で透かしはやめる。
 * どの色分けの画像にも左下の同じ所に #B8B8B8 の文字と縁の灰があり、文字の穴は青紫(塗らない)で塗ってある
 * (1〜5F は x 23〜718・y 1061〜1148、外は 8 画素右下、別棟は x 10〜270・y 549〜579。2026-12-07 に 17 枚を数えた)。
 * 範囲の中は黒線だけを残す
 */
function watermarkBoxFor(width, height) {
    if (width === 1600 && height === 1200) return { x0: 16, y0: 1050, x1: 740, y1: 1170 };
    if (width === 600 && height === 600) return { x0: 6, y0: 544, x1: 276, y1: 584 };
    return null;
}

/** 種類ごとの基準の色(種類の画像に書く色。`paintKinds` がそのまま読める)。入れない場所は部屋に畳む(来場者向けの生成物に残さない) */
const PAINT_BASE_COLORS = {
    [PAINT.ROAD]: 0xFFFE6F,
    [PAINT.ROOM]: 0x74CBFF,
    [PAINT.FLOORS]: 0x4AFFA8,
    [PAINT.NO_ENTRY]: 0x74CBFF,
    [PAINT.EMPTY]: 0xB3B3B3,
    [PAINT.ELEVATOR]: 0xFF61FB,
    [PAINT.WHITE]: 0xFFFFFF,
};

/**
 * 歩かせない所の色(2026-12-08、利用者「号棟の間の中庭は整備されていない道なので、できれば歩いてほしくない」。外全体図の灰を塗り替えた)。
 * 網づくり(auto-paths.js の paintKinds・同じ名前の定数)は「入れない」と読む(通れない)。来場者の地図では外の空白と同じ緑で見せる
 * (利用者の答え「緑(空白)で見せる」): 線画では白・種類の画像では空白(灰)。線のにじみの 1 画素に同じ色があるので、
 * ひとかたまりで NO_WALK_MIN 画素以上の所だけを歩かせない所とする
 */
const NO_WALK_COLOR = 0x4E4E4E;
const NO_WALK_MIN = 64;

/** 歩かせない所の画素(1 = 歩かせない)。NO_WALK_COLOR ちょうどの画素の、4 近傍のかたまりで NO_WALK_MIN 以上のもの。**純粋関数** */
function noWalkMask(rgba, width, height) {
    const total = width * height;
    const isColor = (p) => rgba[p * 4 + 3] >= 128 && ((rgba[p * 4] << 16) | (rgba[p * 4 + 1] << 8) | rgba[p * 4 + 2]) === NO_WALK_COLOR;
    const out = new Uint8Array(total);
    const seen = new Uint8Array(total);
    const queue = new Int32Array(total);
    for (let start = 0; start < total; start++) {
        if (seen[start] || !isColor(start)) continue;
        let head = 0;
        let tail = 0;
        queue[tail++] = start;
        seen[start] = 1;
        while (head < tail) {
            const p = queue[head++];
            const x = p % width;
            const next = [x > 0 ? p - 1 : -1, x < width - 1 ? p + 1 : -1, p >= width ? p - width : -1, p + width < total ? p + width : -1];
            next.forEach((q) => {
                if (q >= 0 && !seen[q] && isColor(q)) {
                    seen[q] = 1;
                    queue[tail++] = q;
                }
            });
        }
        if (tail >= NO_WALK_MIN) for (let i = 0; i < tail; i++) out[queue[i]] = 1;
    }
    return out;
}

/** 入口の印の画素を壁に戻すとき、印の外を探す長さ(画素。印の太さは 3 前後) */
const DOOR_WALL_REACH = 8;

function inBox(box, x, y) {
    return box !== null && x >= box.x0 && x <= box.x1 && y >= box.y0 && y <= box.y1;
}

/**
 * 画素 p が壁の線か。黒線のほか、透かしの範囲の外の暗い灰(明るさ 200 未満の無彩色。武道館・機械実習工場の外壁は灰で描いてある)。**純粋関数**
 */
function isWallPixel(rgba, kinds, width, height, p) {
    if (kinds[p] === PAINT.LINE) return true;
    if (kinds[p] !== PAINT.OTHER) return false;
    const o = p * 4;
    const x = p % width;
    const y = (p - x) / width;
    return rgba[o + 3] >= 128 && rgba[o] === rgba[o + 1] && rgba[o + 1] === rgba[o + 2] && rgba[o] < 200
        && !inBox(watermarkBoxFor(width, height), x, y);
}

/** 印の中を通って壁を戻すときに見る向き(壁に沿う向きの候補: 横・縦・斜め 2 つ) */
const DOOR_WALL_DIRECTIONS = [[1, 0], [0, 1], [1, 1], [1, -1]];

/**
 * 入口の印の画素 (x, y) を壁に戻すなら、その色 [r, g, b](両外の線のうち暗い方)。戻さないなら null。**純粋関数**
 * 印は壁を横切って描くので、壁に沿う向きに印の外へ出た最初の画素は両側とも壁の線。通る向きの両外は区画の色なので戻さない
 */
function doorWallColor(rgba, kinds, width, height, x, y) {
    const firstOutside = (dx, dy) => {
        for (let d = 1; d <= DOOR_WALL_REACH; d++) {
            const xx = x + dx * d;
            const yy = y + dy * d;
            if (xx < 0 || yy < 0 || xx >= width || yy >= height) return -1;
            const p = yy * width + xx;
            if (kinds[p] !== PAINT.DOOR) return p;
        }
        return -1;
    };
    for (const [dx, dy] of DOOR_WALL_DIRECTIONS) {
        const a = firstOutside(-dx, -dy);
        const b = firstOutside(dx, dy);
        if (a < 0 || b < 0 || !isWallPixel(rgba, kinds, width, height, a) || !isWallPixel(rgba, kinds, width, height, b)) continue;
        const pick = rgba[a * 4] <= rgba[b * 4] ? a : b;
        return [rgba[pick * 4], rgba[pick * 4 + 1], rgba[pick * 4 + 2]];
    }
    return null;
}

/**
 * 見せる見取り図(線画)。黒線はそのまま・入口の印は壁の所だけ黒・塗り色は白。透かしの範囲の中は黒線のほかは白。
 * 範囲の外の灰(無彩色。武道館・機械実習工場の外壁や柱の描画)はそのまま残し、色のついたにじみは白。**純粋関数**
 * kinds は `paintKinds` の結果。noWalk(`noWalkMask`。省略可)の画素は白(歩かせない所は来場者の地図で空白の緑。12-08)
 */
function lineArt(rgba, width, height, kinds, noWalk) {
    const box = watermarkBoxFor(width, height);
    const out = new Uint8Array(width * height * 4);
    for (let p = 0; p < width * height; p++) {
        const x = p % width;
        const y = (p - x) / width;
        const o = p * 4;
        const k = kinds[p];
        const r = rgba[o];
        const g = rgba[o + 1];
        const b = rgba[o + 2];
        let keep = false;
        let wall = null;
        if (rgba[o + 3] < 128 || (noWalk && noWalk[p])) keep = false;
        else if (k === PAINT.LINE) keep = true;
        else if (k === PAINT.DOOR) wall = doorWallColor(rgba, kinds, width, height, x, y);
        else if (k === PAINT.OTHER) keep = !inBox(box, x, y) && r === g && g === b;
        if (wall !== null) {
            out[o] = wall[0];
            out[o + 1] = wall[1];
            out[o + 2] = wall[2];
        } else if (keep) {
            out[o] = r;
            out[o + 1] = g;
            out[o + 2] = b;
        } else {
            out[o] = out[o + 1] = out[o + 2] = 255;
        }
        out[o + 3] = 255;
    }
    return out;
}

/**
 * 区画の種類の画像。塗り色は基準の色(入れない場所は部屋)・それ以外(黒線・印・透かし・灰の描画・にじみ)は透明。**純粋関数**
 * 地図の塗り(Web の area-segmentation.js・アプリの AreaSegmentation.kt)が、区画ごとの多数決で種類を決める。
 * noWalk(`noWalkMask`。省略可)の画素は空白(灰。地図では塗らない = 外は緑。12-08)
 */
function paintImage(width, height, kinds, noWalk) {
    const out = new Uint8Array(width * height * 4);
    for (let p = 0; p < width * height; p++) {
        const color = noWalk && noWalk[p] ? PAINT_BASE_COLORS[PAINT.EMPTY] : PAINT_BASE_COLORS[kinds[p]];
        if (color === undefined) continue;
        const o = p * 4;
        out[o] = color >> 16;
        out[o + 1] = (color >> 8) & 0xFF;
        out[o + 2] = color & 0xFF;
        out[o + 3] = 255;
    }
    return out;
}

/**
 * 2 枚の線画の黒線(明るさ 200 未満。区画の線とみなす境目)の違いを数える。返すのは { both, onlyA, onlyB }。**純粋関数**
 * 台本が旧原本と新しい線画を比べるのに使う
 */
function compareLines(a, b, width, height) {
    const dark = (px, p) => px[p * 4 + 3] >= 128 && (px[p * 4] * 299 + px[p * 4 + 1] * 587 + px[p * 4 + 2] * 114) / 1000 < 200;
    let both = 0;
    let onlyA = 0;
    let onlyB = 0;
    for (let p = 0; p < width * height; p++) {
        const da = dark(a, p);
        const db = dark(b, p);
        if (da && db) both++;
        else if (da) onlyA++;
        else if (db) onlyB++;
    }
    return { both, onlyA, onlyB };
}

module.exports = {
    MAP_SOURCES, PAINT, PAINT_BASE_COLORS, paintTargets, decodePng, encodePng,
    watermarkBoxFor, isWallPixel, doorWallColor, lineArt, paintImage, compareLines,
    NO_WALK_COLOR, NO_WALK_MIN, noWalkMask,
};
