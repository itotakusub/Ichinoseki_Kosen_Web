/*
 * `Main/auto-paths.js` の検査(2026-11-27、段 25-1。見取り図から通路の網を作る)。合成の線画で場面ごとに確かめる。
 *
 *   node src/scripts/js/auto-paths.test.js
 */
'use strict';

const auto = require('../../Main/auto-paths.js');
const area = require('../../Main/area-segmentation.js');

let failures = 0;
let count = 0;
function check(name, expected, actual) {
    count++;
    const ok = JSON.stringify(expected) === JSON.stringify(actual);
    if (!ok) failures++;
    console.log(`  ${name.padEnd(48)} ${ok ? 'PASS' : 'FAIL'}`);
    if (!ok) console.log(`      期待: ${JSON.stringify(expected)}\n      実際: ${JSON.stringify(actual)}`);
}

/** 白い画像に 3px の線を描く道具 */
function canvas(w, h) {
    const px = new Uint8ClampedArray(w * h * 4).fill(255);
    const dot = (x, y) => {
        x = Math.round(x); y = Math.round(y);
        if (x < 0 || y < 0 || x >= w || y >= h) return;
        const i = (y * w + x) * 4; px[i] = 0; px[i + 1] = 0; px[i + 2] = 0; px[i + 3] = 255;
    };
    const line = (x1, y1, x2, y2) => {
        const steps = Math.max(1, Math.ceil(Math.hypot(x2 - x1, y2 - y1)));
        for (let i = 0; i <= steps; i++) {
            const x = x1 + (x2 - x1) * i / steps;
            const y = y1 + (y2 - y1) * i / steps;
            for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) dot(x + dx, y + dy);
        }
    };
    const rect = (x1, y1, x2, y2) => { line(x1, y1, x2, y1); line(x2, y1, x2, y2); line(x2, y2, x1, y2); line(x1, y2, x1, y1); };
    const fill = (x1, y1, x2, y2) => { for (let y = y1; y <= y2; y++) for (let x = x1; x <= x2; x++) dot(x, y); };
    return { px, w, h, line, rect, fill };
}

const run = (c, seeds) => auto.buildAutoPaths(c.px, c.w, c.h, { seeds, walls: [] });
const degrees = (r) => {
    const d = new Array(r.points.length).fill(0);
    r.lines.forEach(([a, b]) => { d[a]++; d[b]++; });
    return d;
};
const usedPoints = (r) => {
    const used = new Set();
    r.lines.forEach(([a, b]) => { used.add(a); used.add(b); });
    return [...used].map((i) => r.points[i]);
};
/** 網の上の最短距離(点 a → 点 b) */
function graphDistance(r, a, b) {
    const adj = r.points.map(() => []);
    r.lines.forEach(([p, q]) => {
        const d = Math.hypot(r.points[p][0] - r.points[q][0], r.points[p][1] - r.points[q][1]);
        adj[p].push([q, d]); adj[q].push([p, d]);
    });
    const dist = r.points.map(() => Infinity);
    dist[a] = 0;
    const open = [[0, a]];
    while (open.length) {
        open.sort((x, y) => x[0] - y[0]);
        const [d, n] = open.shift();
        if (d > dist[n]) continue;
        if (n === b) return d;
        adj[n].forEach(([m, w]) => { if (d + w < dist[m]) { dist[m] = d + w; open.push([d + w, m]); } });
    }
    return Infinity;
}

/** 800×400 の左上: 真ん中に横の廊下(y 100〜130)・上下に部屋が 3 つずつ・外枠(画像が小さいと「漏れ」の 20% を超える) */
function corridorWithRooms() {
    const c = canvas(800, 400);
    c.rect(20, 40, 380, 190);
    c.line(20, 98, 380, 98);
    c.line(20, 132, 380, 132);
    [140, 260].forEach((x) => { c.line(x, 40, x, 98); c.line(x, 132, x, 190); });
    const seeds = [];
    [80, 200, 320].forEach((x, i) => {
        seeds.push({ uuid: 'up' + i, type: 'room', x, y: 70 });
        seeds.push({ uuid: 'dn' + i, type: 'room', x, y: 160 });
    });
    return { c, seeds };
}

console.log('\n== 真っ直ぐの廊下と部屋 6 つ ==');
{
    const { c, seeds } = corridorWithRooms();
    const r = run(c, seeds);
    const pts = usedPoints(r);
    check('網の点はすべて廊下の中', true, pts.every(([, y]) => y > 99 && y < 132));
    check('部屋 6 つが扉でつながる', ['dn0', 'dn1', 'dn2', 'up0', 'up1', 'up2'], Object.keys(r.links).sort());
    check('どの部屋も扉の位置を持つ(壁越し)', true, Object.values(r.links).every((l) => l.via[0][0] !== null));
    check('扉は自分の部屋の正面(x が部屋の幅の中)', true, Object.keys(r.links).every((id) => {
        const room = seeds.find((s) => s.uuid === id);
        return Math.abs(r.links[id].via[0][0] - room.x) < 60;
    }));
    check('網は 1 塊・つなげなかった地点は無い', [1, 0], [r.islands.length, r.unlinked.length]);
    check('分かれ目の無い 1 本(ひげ 0)', true, degrees(r).every((d) => d <= 2));
    const map = r.map;
    const crossesRoom = r.lines.some(([a, b]) => {
        const [x1, y1] = r.points[a]; const [x2, y2] = r.points[b];
        for (let t = 0; t <= 1; t += 0.02) {
            const comp = map.componentAt(x1 + (x2 - x1) * t, y1 + (y2 - y1) * t);
            if (comp && seeds.some((s) => s.type === 'room' && map.componentAt(s.x, s.y) === comp)) return true;
        }
        return false;
    });
    check('どの線も部屋の中を通らない', false, crossesRoom);
}

console.log('\n== 十字と L 字 ==');
{
    const c = canvas(300, 300);
    // 十字の廊下(幅 30)。外は建物の外
    c.line(135, 20, 135, 135); c.line(165, 20, 165, 135);
    c.line(135, 165, 135, 280); c.line(165, 165, 165, 280);
    c.line(20, 135, 135, 135); c.line(165, 135, 280, 135);
    c.line(20, 165, 135, 165); c.line(165, 165, 280, 165);
    c.line(135, 20, 165, 20); c.line(135, 280, 165, 280); c.line(20, 135, 20, 165); c.line(280, 135, 280, 165);
    const r = run(c, [{ uuid: 'e1', type: 'entrance', x: 150, y: 30 }]);
    const deg = degrees(r);
    const hubs = r.points.filter((_, i) => deg[i] >= 3 && r.lines.some(([a, b, s]) => !s && (a === i || b === i)));
    check('十字: 真ん中に分かれ目が 1 つ(3px 以内)', true, hubs.some(([x, y]) => Math.hypot(x - 150, y - 150) <= 3));
}
{
    const c = canvas(300, 300);
    // L 字の廊下(幅 30): 縦 x 40〜70・横 y 230〜260
    c.line(40, 20, 40, 260); c.line(70, 20, 70, 230); c.line(70, 230, 280, 230); c.line(40, 260, 280, 260);
    c.line(40, 20, 70, 20); c.line(280, 230, 280, 260);
    const r = run(c, [{ uuid: 'e1', type: 'entrance', x: 55, y: 30 }]);
    const deg = degrees(r);
    check('L 字: 分かれ目なし(外の角にひげが出ない)', true, deg.every((d) => d <= 2));
    check('L 字: 曲がりの点が角の近くにある', true, usedPoints(r).some(([x, y]) => Math.hypot(x - 55, y - 245) <= 8));
}

console.log('\n== 斜めの廊下・広いホール ==');
{
    const c = canvas(300, 300);
    // 45° の帯(幅およそ 28)
    c.line(30, 60, 240, 270); c.line(60, 30, 270, 240); c.line(30, 60, 60, 30); c.line(240, 270, 270, 240);
    const r = run(c, [{ uuid: 'e1', type: 'entrance', x: 50, y: 50 }]);
    const main = r.lines.filter(([, , s]) => !s).map(([a, b]) => [r.points[a], r.points[b]])
        .sort((p, q) => Math.hypot(q[1][0] - q[0][0], q[1][1] - q[0][1]) - Math.hypot(p[1][0] - p[0][0], p[1][1] - p[0][1]))[0];
    const angle = Math.abs(Math.atan2(main[1][1] - main[0][1], main[1][0] - main[0][0]) * 180 / Math.PI) % 180;
    check('45° の廊下: いちばん長い線は 45±3°', true, Math.abs(angle - 45) <= 3 || Math.abs(angle - 135) <= 3);
}
{
    const c = canvas(800, 600);
    // ホール 200×150(x 100〜300・y 75〜225)に、左上と右上の角から廊下
    // (骨組みはホールの真ん中まで下りて戻るので、近道が無いと直線の 1.3 倍ほど)
    c.rect(100, 75, 300, 225);
    const open = (x1, y1, x2, y2) => { for (let y = y1; y <= y2; y++) for (let x = x1; x <= x2; x++) { const i = (y * 800 + x) * 4; c.px[i] = 255; c.px[i + 1] = 255; c.px[i + 2] = 255; } };
    open(98, 78, 103, 105);
    open(297, 78, 302, 105);
    c.line(20, 77, 100, 77); c.line(20, 106, 100, 106); c.line(20, 77, 20, 106);
    c.line(300, 77, 380, 77); c.line(300, 106, 380, 106); c.line(380, 77, 380, 106);
    const seeds = [{ uuid: 'a', type: 'entrance', x: 30, y: 92 }, { uuid: 'b', type: 'entrance', x: 370, y: 92 }];
    const r = run(c, seeds);
    const pa = r.links.a && r.links.a.via[0][2];
    const pb = r.links.b && r.links.b.via[0][2];
    const along = pa !== undefined && pb !== undefined ? graphDistance(r, pa, pb) : Infinity;
    const straight = pa !== undefined && pb !== undefined ? Math.hypot(r.points[pa][0] - r.points[pb][0], r.points[pa][1] - r.points[pb][1]) : 1;
    check('ホール: 近道の線がある', true, r.stats.shortcuts > 0);
    check('ホール: 網の上の距離は直線の 1.15 倍以下', true, along / straight <= 1.15);
}

console.log('\n== 文字・小部屋・階段室・区画の印 ==');
{
    const { c, seeds } = corridorWithRooms();
    c.fill(198, 112, 204, 118); // 廊下の中の文字(小さな穴)
    const r = run(c, seeds);
    const used = new Set(); r.lines.forEach(([a, b]) => { used.add(a); used.add(b); });
    const main = r.lines.filter(([, , s]) => !s).length;
    check('文字を埋めて輪ができない(木の形)', used.size - 1, main);
}
{
    const { c, seeds } = corridorWithRooms();
    // 種の無い小さな物置(40×20)を下の部屋の中に
    c.rect(150, 150, 190, 170);
    const r = run(c, seeds);
    check('種の無い小部屋の中に網ができない', false, usedPoints(r).some(([x, y]) => x > 150 && x < 190 && y > 150 && y < 170));
}
{
    const { c, seeds } = corridorWithRooms();
    // 上の右の部屋を階段室にする: 踏面の平行線(6px おき)
    for (let y = 46; y <= 92; y += 6) c.line(265, y, 375, y);
    const stairs = seeds.filter((s) => s.uuid !== 'up2').concat([{ uuid: 's1', type: 'stairs', x: 320, y: 55 }]);
    const r = run(c, stairs);
    const link = r.links.s1;
    check('踏面の階段室の階段がつながる(60px 以内)', true, !!link && Math.hypot(link.via[0][0] - 320, link.via[0][1] - 55) <= 60);
}
{
    const { c, seeds } = corridorWithRooms();
    const off = run(c, seeds.concat([{ uuid: 'm1', type: 'area', x: 60, y: 115, kind: 'none' }]));
    check('区画の印「塗らない」の廊下には網ができない', 0, off.lines.length);
    const small = canvas(200, 120);
    small.rect(20, 20, 180, 100);
    small.rect(40, 50, 110, 70); // 70×20(600px 未満)の小さな区画
    const on = run(small, [{ uuid: 'm2', type: 'area', x: 75, y: 60, kind: 'corridor' }, { uuid: 'r1', type: 'room', x: 150, y: 40 }]);
    check('区画の印「廊下」の小さな区画には網ができる', true, usedPoints(on).some(([x, y]) => x > 40 && x < 110 && y > 50 && y < 70));
}
{
    const { c, seeds } = corridorWithRooms();
    // 下の左の部屋の上の壁に 6px の切れ目(廊下とつながる)。廊下には階段も置く
    for (let y = 130; y <= 134; y++) for (let x = 76; x <= 84; x++) { const i = (y * 800 + x) * 4; c.px[i] = 255; c.px[i + 1] = 255; c.px[i + 2] = 255; }
    const r = run(c, seeds.concat([{ uuid: 's1', type: 'stairs', x: 30, y: 115 }]));
    check('切れ目で廊下とつながった部屋は区画の中で直につながる', true, !!r.links.dn0 && r.links.dn0.via[0][0] === null);
}

console.log('\n== 小さなホール・中庭・地点の無い網(11-27 に本番の絵で見つけた) ==');
{
    // 部屋 6 つに囲まれた小さなホール(50×40)。ひげを刈ると網が残らないので、ホールの真ん中の点につなぐ
    const c = canvas(800, 400);
    c.rect(20, 20, 300, 200);
    c.rect(135, 90, 185, 130);
    c.line(135, 20, 135, 90); c.line(185, 20, 185, 90); c.line(135, 130, 135, 200); c.line(185, 130, 185, 200);
    c.line(20, 110, 135, 110); c.line(185, 110, 300, 110);
    const seeds = [
        { uuid: 's1', type: 'stairs', x: 160, y: 110 },
        { uuid: 'r1', type: 'room', x: 70, y: 60 }, { uuid: 'r2', type: 'room', x: 160, y: 50 }, { uuid: 'r3', type: 'room', x: 250, y: 60 },
        { uuid: 'r4', type: 'room', x: 70, y: 160 }, { uuid: 'r5', type: 'room', x: 160, y: 170 }, { uuid: 'r6', type: 'room', x: 250, y: 160 },
    ];
    const r = run(c, seeds);
    check('小さなホール: 部屋 6 つと階段がホールへつながり、塊は 1 つ', [['r1', 'r2', 'r3', 'r4', 'r5', 'r6', 's1'], 0, 1],
        [Object.keys(r.links).sort(), r.unlinked.length, r.islands.length]);
}
{
    // 種の無い太った大きな区画(中庭)と、種の無い細長い廊下(どの地点もつながらない)
    const { c, seeds } = corridorWithRooms();
    c.rect(450, 40, 600, 190);
    c.rect(450, 250, 750, 280);
    const r = run(c, seeds);
    const inside = (x1, y1, x2, y2) => r.points.some(([x, y], i) => x > x1 && x < x2 && y > y1 && y < y2 && r.lines.some(([a, b]) => a === i || b === i));
    check('中庭は歩けない(void)・中に網ができない', [true, false], [r.reasons.includes('void'), inside(450, 40, 600, 190)]);
    check('地点が 1 つもつながらない網の塊は消す', [false, 1], [inside(450, 250, 750, 280), r.islands.length]);
}

console.log('\n== 縦横にそろえる・直角(段 26-3) ==');
const axisLine = (r, [a, b]) => {
    const [x1, y1] = r.points[a]; const [x2, y2] = r.points[b];
    return Math.abs(x1 - x2) < 0.5 || Math.abs(y1 - y2) < 0.5;
};
{
    // 廊下の中に文字が 3 つ(線が少しずつ折れる元)
    const { c, seeds } = corridorWithRooms();
    c.fill(60, 104, 75, 112); c.fill(198, 116, 214, 124); c.fill(300, 105, 310, 111);
    const r = run(c, seeds);
    const main = r.lines.filter(([, , s]) => !s);
    check('文字で折れる廊下: 線はすべて縦か横', true, main.length > 0 && main.every((l) => axisLine(r, l)));
}
{
    // L 字の廊下(十字と L 字の場面と同じ形)
    const c = canvas(300, 300);
    c.line(40, 20, 40, 260); c.line(70, 20, 70, 230); c.line(70, 230, 280, 230); c.line(40, 260, 280, 260);
    c.line(40, 20, 70, 20); c.line(280, 230, 280, 260);
    const r = run(c, [{ uuid: 'e1', type: 'entrance', x: 55, y: 30 }]);
    const main = r.lines.filter(([, , s]) => !s);
    const corner = r.points.findIndex((_, i) => {
        const mine = main.filter(([a, b]) => a === i || b === i);
        if (mine.length !== 2) return false;
        const dir = mine.map(([a, b]) => { const o = a === i ? b : a; return Math.atan2(r.points[o][1] - r.points[i][1], r.points[o][0] - r.points[i][0]); });
        let t = Math.abs(dir[0] - dir[1]) * 180 / Math.PI; if (t > 180) t = 360 - t;
        return Math.abs(t - 90) <= 1;
    });
    check('L 字: 線はすべて縦か横・角は 90±1°', [true, true], [main.every((l) => axisLine(r, l)), corner >= 0]);
}
{
    // T 字: 横の廊下(y 100〜130)から下へ枝(x 185〜215)
    const c = canvas(400, 300);
    c.line(20, 100, 380, 100); c.line(20, 130, 185, 130); c.line(215, 130, 380, 130);
    c.line(185, 130, 185, 280); c.line(215, 130, 215, 280); c.line(185, 280, 215, 280);
    c.line(20, 100, 20, 130); c.line(380, 100, 380, 130);
    const r = run(c, [{ uuid: 'e1', type: 'entrance', x: 30, y: 115 }, { uuid: 'e2', type: 'entrance', x: 370, y: 115 }, { uuid: 'e3', type: 'entrance', x: 200, y: 270 }]);
    const deg = degrees(r);
    const main = r.lines.filter(([, , s]) => !s);
    const hub = r.points.findIndex((_, i) => deg[i] >= 3);
    const hubLines = main.filter(([a, b]) => a === hub || b === hub);
    check('T 字: 分かれ目の線は縦横で、枝の x と横の y にぴったり', [true, true],
        [hub >= 0 && hubLines.length >= 3 && hubLines.every((l) => axisLine(r, l)), hub >= 0 && Math.abs(r.points[hub][0] - 200) <= 3 && Math.abs(r.points[hub][1] - 115) <= 3]);
}
{
    // 段ずれ: 横の廊下の幅が途中で変わる(左 y 100〜130・右 y 100〜144。真ん中が 7px ずれる)
    const c = canvas(400, 200);
    c.line(20, 100, 380, 100); c.line(20, 130, 200, 130); c.line(200, 130, 200, 144); c.line(200, 144, 380, 144);
    c.line(20, 100, 20, 130); c.line(380, 100, 380, 144);
    const r = run(c, [{ uuid: 'e1', type: 'entrance', x: 30, y: 115 }, { uuid: 'e2', type: 'entrance', x: 370, y: 122 }]);
    const main = r.lines.filter(([, , s]) => !s);
    const bends = r.points.map((_, i) => {
        const mine = main.filter(([a, b]) => a === i || b === i);
        if (mine.length !== 2) return null;
        const dir = mine.map(([a, b]) => { const o = a === i ? b : a; return Math.atan2(r.points[o][1] - r.points[i][1], r.points[o][0] - r.points[i][0]); });
        let t = Math.abs(dir[0] - dir[1]) * 180 / Math.PI; if (t > 180) t = 360 - t;
        return 180 - t;
    }).filter((t) => t !== null);
    check('段ずれ: 線はすべて縦か横・30〜60° の曲がりが無い', [true, false], [main.every((l) => axisLine(r, l)), bends.some((t) => t >= 30 && t <= 60)]);
}
{
    // 45° の廊下は斜めのまま(縦横に崩さない)
    const c = canvas(300, 300);
    c.line(30, 60, 240, 270); c.line(60, 30, 270, 240); c.line(30, 60, 60, 30); c.line(240, 270, 270, 240);
    const r = run(c, [{ uuid: 'e1', type: 'entrance', x: 50, y: 50 }]);
    const long = r.lines.filter(([a, b, s]) => !s && !axisLine(r, [a, b]) && Math.hypot(r.points[a][0] - r.points[b][0], r.points[a][1] - r.points[b][1]) > 150);
    check('45° の廊下: 長い斜めの線が残る', true, long.length >= 1);
}
{
    // ホールの近道は縦横か L 字だけ(斜めの近道を引かない)
    const c = canvas(800, 600);
    c.rect(100, 75, 300, 225);
    const open = (x1, y1, x2, y2) => { for (let y = y1; y <= y2; y++) for (let x = x1; x <= x2; x++) { const i = (y * 800 + x) * 4; c.px[i] = 255; c.px[i + 1] = 255; c.px[i + 2] = 255; } };
    open(98, 78, 103, 105);
    open(297, 78, 302, 105);
    c.line(20, 77, 100, 77); c.line(20, 106, 100, 106); c.line(20, 77, 20, 106);
    c.line(300, 77, 380, 77); c.line(300, 106, 380, 106); c.line(380, 77, 380, 106);
    const r = run(c, [{ uuid: 'a', type: 'entrance', x: 30, y: 92 }, { uuid: 'b', type: 'entrance', x: 370, y: 92 }]);
    const cuts = r.lines.filter(([, , s]) => s);
    check('ホール: 近道はすべて縦か横', true, cuts.every((l) => axisLine(r, l)));
}

console.log('\n== 前室の奥の部屋(段 26-3) ==');
/*
 * 上の列: 部屋 A(x 20〜140)・奥の部屋 D(x 140〜170・y 10〜80)・部屋 B(x 170〜380)。D の下は前室(x 140〜170・y 80〜98。
 * 27×15 ほどで 600px 未満 = 種の無い小さな区画)。前室の下の壁が廊下(y 98〜132)。D は廊下と向き合う面が無い
 */
function anteroomScene() {
    const c = canvas(800, 400);
    c.rect(20, 10, 380, 190);
    c.line(20, 98, 380, 98);
    c.line(20, 132, 380, 132);
    c.line(140, 10, 140, 98); c.line(170, 10, 170, 98);
    c.line(140, 80, 170, 80);
    c.line(200, 132, 200, 190);
    const deep = 'dddddddddddddddddddddddddddddd01';
    const seeds = [
        { uuid: 'A', type: 'room', x: 80, y: 50 }, { uuid: 'B', type: 'room', x: 275, y: 50 },
        { uuid: deep, type: 'room', x: 155, y: 25 },
        { uuid: 'C', type: 'room', x: 100, y: 160 }, { uuid: 'E', type: 'room', x: 290, y: 160 },
    ];
    return { c, seeds, deep };
}
{
    const { c, seeds, deep } = anteroomScene();
    const r = run(c, seeds);
    const link = r.links[deep];
    const step = link && link.via[0];
    const chain = step && Array.isArray(step[3]) ? step[3] : null;
    check('奥の部屋は前室を通ってつながる(並びあり・前室 1)', [true, true, 1, [deep]], [!!link, !!chain, r.stats.anterooms, r.throughRooms]);
    check('扉は奥の部屋と前室の間(y 75〜85)', true, !!step && step[0] > 140 && step[0] < 170 && step[1] > 74 && step[1] < 86);
    check('並びの点は前室の中か廊下の際', true, !!chain && chain.every(([x, y]) => x > 138 && x < 172 && y > 78 && y < 104));
    check('前室の中に網の点を作らない', false, usedPoints(r).some(([x, y]) => x > 140 && x < 170 && y > 80 && y < 98));
    check('ほかの部屋はいつもの扉(並びなし)', true, ['A', 'B', 'C', 'E'].every((id) => r.links[id] && r.links[id].via.every((v) => v.length === 3)));
    const web = auto.toWeb(r, { coordWidth: 800, coordHeight: 400 });
    const wstep = web.links[deep] && web.links[deep].via[0];
    check('保存の形 v 2: 版・並び(Web の座標)・前室を通る部屋', [2, auto.ALGO_VERSION, true, [deep]],
        [web.v, web.algo, !!wstep && Array.isArray(wstep[3]) && wstep[3].every(([x, y]) => y > 290 && y < 325), web.stats.through]);
}

console.log('\n== 手で決めた扉(段 26-4) ==');
{
    // 上の左の部屋(x 20〜140)の扉を右の端(x 130)に決める。自動なら真ん中(x 80 あたり)
    const { c, seeds } = corridorWithRooms();
    const s2 = seeds.map((s) => (s.uuid === 'up0' ? Object.assign({}, s, { doors: [[130, 98]] }) : s));
    const r = run(c, s2);
    const v = r.links.up0 && r.links.up0.via;
    check('手の扉: 自動の扉の代わりに決めた所(1 つだけ)を使う', [1, 130, 98], v ? [v.length, v[0][0], v[0][1]] : null);
    check('手の扉: 一覧に [部屋, 決めた数, 使えた数]', [['up0', 1, 1]], r.manualRooms);
    const auto0 = run(c, seeds).links.up0.via[0][0];
    check('手の扉が無ければ今までどおり自動(部屋の真ん中の正面)', true, Math.abs(auto0 - 80) < 30);
}
{
    // 廊下にも前室にも届かない所(部屋の奥)に置いた扉は使わず、自動の扉に戻す
    const { c, seeds } = corridorWithRooms();
    const s2 = seeds.map((s) => (s.uuid === 'up1' ? Object.assign({}, s, { doors: [[200, 50]] }) : s));
    const r = run(c, s2);
    check('届かない手の扉は使わず自動に戻す(一覧は使えた 0)', [true, [['up1', 1, 0]]], [!!r.links.up1 && r.links.up1.via[0][1] > 90, r.manualRooms]);
}
{
    // 前室の奥の部屋に、前室との間の扉を手で決める → 前室の中を通る
    const { c, seeds, deep } = anteroomScene();
    const s2 = seeds.map((s) => (s.uuid === deep ? Object.assign({}, s, { doors: [[150, 80]] }) : s));
    const r = run(c, s2);
    const step = r.links[deep] && r.links[deep].via[0];
    check('手の扉が前室に向くときは前室の中を通る(並びあり)', [150, 80, true, [[deep, 1, 1]], [deep]],
        step ? [step[0], step[1], Array.isArray(step[3]) && step[3].every(([x, y]) => x > 138 && x < 172 && y > 78 && y < 104), r.manualRooms, r.throughRooms] : null);
    const web = auto.toWeb(r, { coordWidth: 800, coordHeight: 400 });
    check('保存の形: stats.manual(32 桁の id だけ)', [[deep, 1, 1]], web.stats.manual);
}

console.log('\n== 扉の向き(段 29-1) ==');
/*
 * 部屋 R(x 100〜200・y 100〜200)の右に縦の廊下(x 200〜240・y 40〜300)、下に横の廊下(x 20〜200・y 200〜240)。
 * 2 つの廊下は x 200 の壁で分かれる。扉を部屋の右下の角(197, 197)に置くと、右の廊下も下の廊下も 5 画素
 */
function twoCorridorScene() {
    const c = canvas(600, 400);
    c.rect(100, 100, 200, 200);
    c.line(200, 40, 200, 300); c.line(240, 40, 240, 300); c.line(200, 40, 240, 40); c.line(200, 300, 240, 300);
    c.line(20, 200, 100, 200); c.line(20, 240, 200, 240); c.line(20, 200, 20, 240);
    return { c, seeds: [{ uuid: 'R', type: 'room', x: 150, y: 150 }] };
}
{
    const { c, seeds } = twoCorridorScene();
    const withDoor = (door) => run(c, seeds.map((s) => Object.assign({}, s, { doors: [door] })));
    const target = (r) => {
        const v = r.links.R && r.links.R.via[0];
        if (!v) return null;
        const [x, y] = r.points[v[2]];
        return x > 200 && y < 300 ? 'right' : (y > 200 && x < 200 ? 'down' : `(${Math.round(x)}, ${Math.round(y)})`);
    };
    const plain = withDoor([197, 197]);
    const right = withDoor([197, 197, 90]);
    const down = withDoor([197, 197, 180]);
    // 下の壁の真ん中の扉を部屋の内側(上)へ向けると、扇の中は自分の部屋だけ
    const inward = withDoor([150, 200, 0]);
    check('向きなしは近い方(右)・90° は右・180° は下', ['right', 'right', 'down'], [target(plain), target(right), target(down)]);
    check('向きの先に廊下が無ければ近い廊下(下)へ・一覧の 4 つめに数える', ['down', [['R', 1, 1, 1]]], [target(inward), inward.manualRooms]);
    check('向きの先に廊下があれば 4 つめは無い(前と同じ形)', [['R', 1, 1]], down.manualRooms);
    check('向きは扉の位置を変えない(扉の点は 197, 197)', [197, 197], down.links.R ? down.links.R.via[0].slice(0, 2) : null);
}

console.log('\n== 扉から直角に・部屋どうしの扉(段 30-6) ==');
/*
 * room1(x 100〜300・y 100〜200)の下が廊下(y 200〜240)。room1 の上に room2(x 100〜200)と room3(x 200〜300)(y 20〜100)。
 * room2・room3 は廊下に面していない。room1 は廊下側の扉(200, 200, 下)と room2 への扉(150, 100, 上)、room3 は room1 への扉(250, 100, 下)
 */
function roomsBehindRoomScene(room1Doors) {
    const c = canvas(800, 400);
    c.rect(100, 20, 300, 200);
    c.line(100, 100, 300, 100);
    c.line(200, 20, 200, 100);
    c.line(20, 200, 100, 200); c.line(300, 200, 500, 200); c.line(20, 240, 500, 240);
    c.line(20, 200, 20, 240); c.line(500, 200, 500, 240);
    const seeds = [
        { uuid: 'room1', type: 'room', x: 200, y: 150, doors: room1Doors },
        { uuid: 'room2', type: 'room', x: 150, y: 60 },
        { uuid: 'room3', type: 'room', x: 250, y: 60, doors: [[250, 100, 180]] },
        { uuid: 'e', type: 'entrance', x: 30, y: 220 },
    ];
    return { c, seeds };
}
{
    const { c, seeds } = roomsBehindRoomScene([[200, 200, 180], [150, 100, 0]]);
    const r = run(c, seeds);
    const v1 = r.links.room1 && r.links.room1.via;
    const p1 = v1 && r.points[v1[0][2]];
    check('room1 は廊下側の扉だけ・扉の真下の線へ(room2 へ寄り道しない)', [1, 3, true],
        v1 ? [v1.length, v1[0].length, Math.abs(p1[0] - 200) <= 2 && Math.abs(p1[1] - 220) <= 3] : null);
    const inRoom1 = (chain) => Array.isArray(chain) && chain.every(([x, y]) => x > 98 && x < 302 && y > 97 && y < 203);
    const behind = (id, door) => {
        const v = r.links[id] && r.links[id].via;
        if (!v) return null;
        const chain = v[0][3];
        return [v.length, v[0][0], v[0][1], inRoom1(chain), Array.isArray(chain) ? chain[chain.length - 1] : null, v[0][2] === v1[0][2], door];
    };
    check('room2 は room1 が付けた扉から room1 の中を通り、room1 の廊下側の扉へ', [1, 150, 100, true, [200, 200], true, 'shared'], behind('room2', 'shared'));
    check('room3 は自分の扉から room1 の中を通り、room1 の廊下側の扉へ', [1, 250, 100, true, [200, 200], true, 'own'], behind('room3', 'own'));
    check('部屋どうしの扉の部屋の一覧と数・前室を通る部屋にも入る', [['room2', 'room3'], 2, true],
        [r.interRooms, r.stats.interRooms, ['room2', 'room3'].every((id) => r.throughRooms.indexOf(id) >= 0)]);
    check('使わなかった部屋どうしの扉も「使える扉」に数える', [['room1', 2, 2], ['room3', 1, 1]], r.manualRooms);
    const web = auto.toWeb(r, { coordWidth: 800, coordHeight: 400 });
    check('保存の形: 版 8(段 51)・部屋どうしの数', [8, 2], [web.algo, web.stats.interRooms]);
}
{
    // 扉から向きの方へまっすぐ: 真下なら x 130 の真下、右下(135°)なら斜めに進んで当たった所(x 150 あたり)
    const at = (door) => {
        const { c, seeds } = roomsBehindRoomScene([door]);
        const r = run(c, seeds);
        const v = r.links.room1 && r.links.room1.via[0];
        return v ? r.points[v[2]].map((n) => Math.round(n)) : null;
    };
    const down = at([130, 200, 180]);
    const slant = at([130, 200, 135]);
    check('直角: 真下の扉は真下の線へ', [true, true], down ? [Math.abs(down[0] - 130) <= 2, Math.abs(down[1] - 220) <= 3] : null);
    check('向きの先の線: 135° は斜めに進んで当たった所', [true, true], slant ? [Math.abs(slant[0] - 150) <= 3, Math.abs(slant[1] - 220) <= 3] : null);
}

console.log('\n== 保存の形 ==');
{
    const { c, seeds } = corridorWithRooms();
    const ids = ['aaaaaaaabbbbccccddddeeeeeeeeeee0', 'aaaaaaaabbbbccccddddeeeeeeeeeee1'];
    const s2 = seeds.map((s, i) => Object.assign({}, s, { uuid: i < 2 ? ids[i] : s.uuid }));
    const r = run(c, s2);
    const web = auto.toWeb(r, { coordWidth: 1600, coordHeight: 800 });
    const p0 = r.points[0];
    check('座標は範囲で直し y は上向き(小数 1 桁)', [Math.round(p0[0] * 2 * 10) / 10, Math.round((800 - p0[1] * 2) * 10) / 10], web.points[0]);
    check('線の距離は 1 以上の整数', true, web.lines.every((l) => Number.isInteger(l[2]) && l[2] >= 1));
    check('地点の id が 32 桁の 16 進のものだけ', ids, Object.keys(web.links).sort());
    const noTime = (v) => JSON.stringify(Object.assign({}, v, { stats: Object.assign({}, v.stats, { ms: 0 }) }));
    check('同じ材料なら同じ JSON(かかった時間を除く)', noTime(web), noTime(auto.toWeb(run(c, s2), { coordWidth: 1600, coordHeight: 800 })));
    check('対象の階は 1〜5F・外全体図・別棟 11 階(段 33-4)', ['1', '2', '3', '4', '5', 'outside', 11],
    [...auto.AUTO_PATH_FLOORS.slice(0, 6), auto.AUTO_PATH_FLOORS.filter((f) => f.startsWith('bldg_')).length]);
}

console.log('\n== 網の線は壁を突き抜けない(段 31) ==');
/*
 * 2026-12-05、利用者「ルートが壁を貫通している」。専攻科棟の広いホールの分かれ目のまわりの折れ点を捨て、
 * ホールから細い通路を通る線が 1 本の直線になって通路の壁を突き抜けていた(実データの 1F・2F で 1 本ずつ)。
 * 間引いた区間が歩ける所を出るなら、骨格の点を戻す(keepInside)
 */
{
    // L 字の骨格: (0, 20) から右へ (20, 20)、そこから上へ (20, 0)。歩ける所は L 字の帯(幅 ±1)だけ
    const raw = [];
    for (let x = 0; x <= 20; x++) raw.push([x, 20]);
    for (let y = 19; y >= 0; y--) raw.push([20, y]);
    const inBand = ([x, y]) => (Math.abs(y - 20) <= 1 && x >= -1 && x <= 21) || (Math.abs(x - 20) <= 1 && y >= -1 && y <= 21);
    const ok = (a, b) => {
        for (let t = 0; t <= 1; t += 0.05) if (!inBand([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t])) return false;
        return true;
    };
    const first = raw[0];
    const last = raw[raw.length - 1];
    check('角を切る直線には角の点を戻す', [[0, 20], [20, 20], [20, 0]], auto.keepInside(raw, [first, last], ok));
    check('収まる線はそのまま', [[0, 20], [20, 0]], auto.keepInside(raw, [first, last], () => true));
    check('raw に無い点が混じれば何もしない', [[0, 20], [5, 5], [20, 0]], auto.keepInside(raw, [first, [5, 5], last], ok));

    // 合成の場面すべてで、網の線が壁(暗い画素)を踏まない
    const wallLines = (c, r) => r.lines.filter(([a, b]) => {
        const p = r.points[a];
        const q = r.points[b];
        const steps = Math.max(1, Math.ceil(Math.hypot(q[0] - p[0], q[1] - p[1])));
        for (let i = 0; i <= steps; i++) {
            const x = Math.floor(p[0] + (q[0] - p[0]) * i / steps);
            const y = Math.floor(p[1] + (q[1] - p[1]) * i / steps);
            if (x >= 0 && y >= 0 && x < c.w && y < c.h && c.px[(y * c.w + x) * 4] < 80) return true;
        }
        return false;
    }).length;
    const hall = (right, pillar) => {
        // 上の廊下・細い通路(x 380〜402)・下の広いホール(通路はホールの右寄り)
        const c = canvas(800, 500);
        c.line(40, 60, 600, 60); c.line(40, 90, 380, 90); c.line(402, 90, 600, 90); c.line(40, 60, 40, 90); c.line(600, 60, 600, 90);
        c.line(380, 90, 380, 250); c.line(402, 90, 402, 250);
        c.line(150, 250, 380, 250); c.line(402, 250, right, 250); c.line(right, 250, right, 460); c.line(150, 460, right, 460); c.line(150, 250, 150, 460);
        const seeds = [{ uuid: 'S1', type: 'stairs', x: 100, y: 75 }, { uuid: 'S2', type: 'stairs', x: 200, y: 420 }];
        if (pillar) { c.rect(300, 300, 360, 400); seeds.push({ uuid: 'R1', type: 'room', x: 330, y: 350 }); }
        return { c, seeds };
    };
    const scenes = [corridorWithRooms(), anteroomScene(), twoCorridorScene(), hall(430, false), hall(470, true)];
    check('合成の場面 5 つで壁を踏む網の線は 0', [0, 0, 0, 0, 0], scenes.map(({ c, seeds }) => wallLines(c, run(c, seeds))));
}

console.log('\n== 扉は手で付けたものだけ(段 32-3) ==');
{
    const { c, seeds } = corridorWithRooms();
    // up0 は廊下側の壁(y 98)の上に手の扉・up1 は部屋の奥(廊下から遠い)に手の扉・ほかは扉なし
    const withDoors = seeds.map((s) => {
        if (s.uuid === 'up0') return Object.assign({}, s, { doors: [[80, 98, 180]] });
        if (s.uuid === 'up1') return Object.assign({}, s, { doors: [[200, 45]] });
        return s;
    });
    const off = auto.buildAutoPaths(c.px, c.w, c.h, { seeds: withDoors, walls: [] });
    const on = auto.buildAutoPaths(c.px, c.w, c.h, { seeds: withDoors, walls: [], manualOnly: true });
    check('OFF: 部屋 6 つが今までどおりつながる(手の扉の無い部屋は自動の扉)', 6, Object.keys(off.links).length);
    check('ON: 手の扉の使える部屋だけつながる', ['up0'], Object.keys(on.links));
    check('ON: 扉の無い部屋は no-manual-door・使えない扉だけの部屋は manual-failed',
        [['dn0', 'no-manual-door'], ['dn1', 'no-manual-door'], ['dn2', 'no-manual-door'], ['up1', 'manual-failed'], ['up2', 'no-manual-door']],
        on.unlinked.slice().sort((a, b) => (a[0] < b[0] ? -1 : 1)));
    check('ON: 網は残る(つながった部屋のある 1 塊)・up0 は手の扉から', [1, 80, 98], [on.islands.length, on.links.up0.via[0][0], on.links.up0.via[0][1]]);
    const id = (n) => n.padStart(32, '0');
    const hex = (r) => Object.assign({}, r, {
        links: Object.fromEntries(Object.entries(r.links).map(([k, v]) => [id(k.replace(/\D/g, '') + (k.startsWith('up') ? '1' : '2')), v])),
        unlinked: r.unlinked.map(([k, why]) => [id(k.replace(/\D/g, '') + (k.startsWith('up') ? '1' : '2')), why]),
    });
    const webOn = auto.toWeb(hex(on), { coordWidth: 800, coordHeight: 400 });
    const webOff = auto.toWeb(hex(off), { coordWidth: 800, coordHeight: 400 });
    check('保存の形: ON の網だけ opts.manualOnly を持つ・つながらない理由も残る', [{ manualOnly: true }, undefined, 'manual-failed'],
        [webOn.opts, webOff.opts, (webOn.stats.unlinked.find(([k]) => k === id('11')) || [])[1]]);
}

console.log('\n== 行き止まりを延ばす・自動の扉も直角に(段 32-5) ==');
/*
 * T 字の廊下(横は y 100〜130・右の奥の壁は x 420。縦は x 180〜210 を下の階段へ)。行き止まりの奥の脇に幅 40 の部屋(校長室の形)。
 * 前は網の線が奥の壁の手前(半幅ほど)で切れ、奥の脇の部屋の扉からは斜めに入っていた
 */
{
    const c = canvas(800, 500);
    c.rect(20, 40, 420, 420);
    c.line(20, 98, 420, 98);
    c.line(20, 132, 180, 132); c.line(210, 132, 420, 132);
    c.line(180, 132, 180, 400); c.line(210, 132, 210, 400); c.line(180, 400, 210, 400);
    [140, 300].forEach((x) => c.line(x, 40, x, 98));
    [300, 380].forEach((x) => c.line(x, 132, x, 200));
    c.line(210, 200, 420, 200);
    const seeds = [
        { uuid: 'kou', type: 'room', x: 400, y: 160 },
        { uuid: 'dn', type: 'room', x: 340, y: 160 },
        { uuid: 'mid', type: 'room', x: 255, y: 160 },
        { uuid: 'up0', type: 'room', x: 80, y: 70 },
        { uuid: 'up1', type: 'room', x: 220, y: 70 },
        { uuid: 'up2', type: 'room', x: 360, y: 70 },
        { uuid: 'st', type: 'stairs', x: 195, y: 380 },
    ];
    const r = run(c, seeds);
    const deg = degrees(r);
    const ends = r.points.filter((_, i) => deg[i] === 1);
    const rightEnd = ends.filter(([, y]) => y > 99 && y < 132).sort((a, b) => b[0] - a[0])[0] || [0, 0];
    check('右の行き止まりは奥の壁(x 420)から半幅(15)より近くまで延びる', true, rightEnd[0] > 405 && rightEnd[0] < 420);
    const viaOf = (id) => (r.links[id] ? r.links[id].via : []);
    const axis = ([x, y, p]) => x === null || Math.min(Math.abs(x - r.points[p][0]), Math.abs(y - r.points[p][1])) <= 1;
    check('奥の脇の部屋(校長室の形)の扉から網へ真下に入る', [true, true], [viaOf('kou').length > 0, viaOf('kou').every(axis)]);
    check('どの部屋の扉からのつなぎも縦か横', true, Object.keys(r.links).every((id) => viaOf(id).every(axis)));
    check('部屋 6 つと階段がつながる・1 塊', [7, 1, 0], [Object.keys(r.links).length, r.islands.length, r.unlinked.length]);
    const stairsEnd = ends.filter(([x]) => x > 180 && x < 210).sort((a, b) => b[1] - a[1])[0] || [0, 0];
    check('階段のそばの端(守りの点)は延ばさない', true, stairsEnd[1] > 370 && stairsEnd[1] < 390);
    const onWall = r.lines.filter(([a, b]) => {
        const p = r.points[a];
        const q = r.points[b];
        const steps = Math.max(1, Math.ceil(Math.hypot(q[0] - p[0], q[1] - p[1])));
        for (let i = 0; i <= steps; i++) {
            const x = Math.floor(p[0] + (q[0] - p[0]) * i / steps);
            const y = Math.floor(p[1] + (q[1] - p[1]) * i / steps);
            if (c.px[(y * c.w + x) * 4] < 80) return true;
        }
        return false;
    }).length;
    check('延ばした線も壁を踏まない', 0, onWall);
}

console.log('\n== 色分けの画像で作る(段 33-3) ==');
{
    // 色の読み: 実際の色・色一覧.md の値・近い色・文字の灰・塗らない・透明
    const colors = [0xFFFE6F, 0xF0F060, 0x74CBFF, 0x4AFFA8, 0xFF0000, 0xFF0505, 0xB3B3B3, 0xB0B0B0, 0xB8B8B8, 0xFF61FB, 0xFFFFFF, 0xF0F0F0, 0xFF8A1F, 0x000000, 0x7A95FF];
    const rgba = new Uint8ClampedArray((colors.length + 1) * 4);
    colors.forEach((c, i) => { rgba[i * 4] = c >> 16; rgba[i * 4 + 1] = (c >> 8) & 255; rgba[i * 4 + 2] = c & 255; rgba[i * 4 + 3] = 255; });
    check('色の読み(道・部屋・階あり・入れない・何もない・エレベーター・白・入口・黒線。文字の灰・塗らない・透明は 0)',
        [1, 1, 2, 3, 4, 4, 5, 5, 0, 6, 7, 7, 8, 9, 0, 0], [...auto.paintKinds(rgba, colors.length + 1, 1)]);
    // 段 35(12-10): 塗りに使う番号(Main/area-segmentation.js の PAINT_TAG)。入口の印と黒線は 0・歩かせない所(64 画素以上)は空白
    check('段 35: paintTagsFromSource(入口の印・黒線は 0)', [1, 1, 2, 3, 4, 4, 5, 5, 0, 6, 7, 7, 0, 0, 0, 0], [...auto.paintTagsFromSource(rgba, colors.length + 1, 1)]);
    const noWalk = new Uint8ClampedArray(10 * 10 * 4);
    for (let p = 0; p < 100; p++) { noWalk[p * 4] = 0x4E; noWalk[p * 4 + 1] = 0x4E; noWalk[p * 4 + 2] = 0x4E; noWalk[p * 4 + 3] = 255; }
    check('段 35: 歩かせない所は空白(EMPTY)', [auto.PAINT.EMPTY, auto.PAINT.EMPTY], [auto.paintTagsFromSource(noWalk, 10, 10)[0], auto.paintTagsFromSource(noWalk, 10, 10)[99]]);    const P = auto.PAINT;
    check('扉の種類(外・前室・建物の入口・門・部屋・部屋どうし)', ['exit', 'exit', 'ante', 'exit', 'inter', 'gate', 'room', 'inter', null], [
        auto.doorKindOf('walk', 'out'), auto.doorKindOf('out', 'room'), auto.doorKindOf('ante', 'room'), auto.doorKindOf('walk', 'bldg'),
        auto.doorKindOf('bldg', 'bldg'), auto.doorKindOf('walk', 'walk'), auto.doorKindOf('noentry', 'walk'), auto.doorKindOf('room', 'noentry'), auto.doorKindOf('out', 'out'),
    ]);
    // 入口の印: 塊ごとに真ん中と通る向き(長い向き)。3 画素より小さい塊はにじみ
    const mk = new Uint8Array(20 * 20);
    for (let y = 2; y <= 10; y++) for (let x = 4; x <= 6; x++) mk[y * 20 + x] = P.DOOR;
    for (let y = 15; y <= 17; y++) for (let x = 8; x <= 16; x++) mk[y * 20 + x] = P.DOOR;
    mk[19 * 20 + 1] = P.DOOR;
    check('入口の印: 縦の印は縦に通る・横の印は横に通る・にじみは捨てる', [
        { cx: 5.5, cy: 6.5, horiz: false, half: 4.5 }, { cx: 12.5, cy: 16.5, horiz: true, half: 4.5 },
    ], auto.findDoorMarks(mk, 20, 20));
    // 壁の上を塗っていない印(1F の前室で見つけた): 黒線の上下の 3×3 の 2 つは 1 つの縦の印
    const split = new Uint8Array(20 * 20);
    for (let y = 2; y <= 10; y++) for (let x = 4; x <= 6; x++) split[y * 20 + x] = y >= 5 && y <= 7 ? P.LINE : P.DOOR;
    for (let x = 0; x < 20; x++) for (const y of [5, 6, 7]) split[y * 20 + x] = P.LINE;
    check('入口の印: 黒線を挟んで割れた印は 1 つにまとめる', [{ cx: 5.5, cy: 6.5, horiz: false, half: 4.5 }], auto.findDoorMarks(split, 20, 20));
    // 細い壁を挟んで並んだ 2 つの扉(外の図で見つけた)は、ふつうの大きさの印なのでまとめない
    const pair = new Uint8Array(20 * 20);
    for (let y = 2; y <= 10; y++) for (let x = 4; x <= 12; x++) pair[y * 20 + x] = x >= 7 && x <= 9 ? P.LINE : P.DOOR;
    check('入口の印: 細い壁を挟んで並んだ 2 つの扉はまとめない', [5.5, 11.5], auto.findDoorMarks(pair, 20, 20).map((m) => m.cx));
}
/**
 * 合成の場面: 外枠の建物(20〜380 × 40〜190)・真ん中に廊下(y 98〜132。x 200 の線で左右 2 つに分かれ、印で門)・
 * 上に部屋 r1・r2・r3(r2 は廊下へ出る扉が無く、r3 との間の扉だけ)・下に r4(赤 = 入れない。印なし)・前室(灰。廊下と r6 に印)・r6(部屋)。
 * 左の外壁に外へ出る印。階段は右の廊下の中
 */
const hex = (n) => n.repeat(32);
function paintedScene() {
    const c = canvas(800, 400);
    c.rect(20, 40, 380, 190);
    c.line(20, 98, 380, 98);
    c.line(20, 132, 380, 132);
    [140, 260].forEach((x) => { c.line(x, 40, x, 98); c.line(x, 132, x, 190); });
    c.line(200, 98, 200, 132);
    const u = new Uint8ClampedArray(c.px);
    const set = (i, color) => { u[i] = color >> 16; u[i + 1] = (color >> 8) & 255; u[i + 2] = color & 255; u[i + 3] = 255; };
    const area = (x1, y1, x2, y2, color) => {
        for (let y = y1; y <= y2; y++) for (let x = x1; x <= x2; x++) { const i = (y * c.w + x) * 4; if (c.px[i] >= 128) set(i, color); }
    };
    const mark = (x1, y1, x2, y2) => { for (let y = y1; y <= y2; y++) for (let x = x1; x <= x2; x++) set((y * c.w + x) * 4, 0xFF8A1F); };
    area(20, 98, 380, 132, 0xFFFE6F);
    [[20, 140], [140, 260], [260, 380]].forEach(([x1, x2]) => area(x1, 40, x2, 98, 0x74CBFF));
    area(20, 132, 140, 190, 0xFF0000);
    area(140, 132, 260, 190, 0xB3B3B3);
    area(260, 132, 380, 190, 0x74CBFF);
    mark(79, 94, 81, 102); // r1 ↔ 廊下
    mark(256, 69, 264, 71); // r2 ↔ r3
    mark(319, 94, 321, 102); // r3 ↔ 廊下
    mark(16, 114, 24, 116); // 廊下 ↔ 外
    mark(196, 114, 204, 116); // 廊下 ↔ 廊下(門)
    mark(169, 128, 171, 136); // 廊下 ↔ 前室
    mark(256, 159, 264, 161); // 前室 ↔ r6
    const seeds = [
        { uuid: hex('1'), type: 'room', x: 80, y: 70 }, { uuid: hex('2'), type: 'room', x: 200, y: 70 }, { uuid: hex('3'), type: 'room', x: 320, y: 70 },
        { uuid: hex('4'), type: 'room', x: 80, y: 160 }, { uuid: hex('6'), type: 'room', x: 320, y: 160 }, { uuid: hex('5'), type: 'stairs', x: 300, y: 115 },
    ];
    return { c, u, seeds };
}
{
    const { c, u, seeds } = paintedScene();
    const paint = auto.paintKinds(u, c.w, c.h);
    check('照合: 同じ床の画像を塗った画像は通る', true, auto.comparePaint(paint, c.px, c.w, c.h).ok);
    const other = canvas(800, 400);
    other.rect(60, 80, 420, 230);
    other.line(60, 138, 420, 138);
    check('照合: 違う床の画像(線がずれている)は通らない', false, auto.comparePaint(paint, other.px, other.w, other.h).ok);
    // 段 33-4: 壁の少ない床(真ん中の壁が無い)を塗った画像は、壁の多い床ともの ratio は 100% になる。cover(床の暗い画素が覆われる割合)で分ける
    const fewer = canvas(800, 400);
    fewer.rect(20, 40, 380, 190);
    const fewerPaint = auto.paintKinds(fewer.px, fewer.w, fewer.h);
    const onMore = auto.comparePaint(fewerPaint, c.px, c.w, c.h);
    const onSame = auto.comparePaint(fewerPaint, fewer.px, fewer.w, fewer.h);
    check('照合: 壁の少ない床の画像は壁の多い床でも ok・cover は自分の床がいちばん高い(1)', [true, true, true, 1],
        [onMore.ok, onSame.ok, onSame.cover > onMore.cover, onSame.cover]);

    const r = auto.buildAutoPaths(c.px, c.w, c.h, { seeds, walls: [[0, 0, 400, 300]], paint });
    const at = (m) => Math.round(m.x) + ',' + Math.round(m.y);
    const kinds = {};
    r.doorMarks.forEach((m) => { kinds[at(m)] = m.kind; });
    check('印 7 つの種類(部屋の扉・部屋どうし・外・門・前室)', {
        '261,71': 'inter', '81,99': 'room', '321,99': 'room', '21,116': 'exit', '201,116': 'gate', '171,133': 'ante', '261,161': 'ante',
    }, kinds);
    const byAt = new Map(r.doorMarks.map((m) => [at(m), m]));
    check('扉の両側の地点(上か左が a)・部屋どうしは両方', [[hex('1'), null], [hex('2'), hex('3')], [null, hex('6')], [null, null]],
        ['81,99', '261,71', '261,161', '21,116'].map((k) => [byAt.get(k).a, byAt.get(k).b]));
    check('部屋・階段・入れない場所がつながる・網は 1 塊(門と前室で左右の廊下がつながる)・壁ノードの線は使わない', [6, 0, 1],
        [Object.keys(r.links).length, r.unlinked.length, r.islands.length]);
    check('r2 は r3 を通って入る・入れない r4 は noEntry で、網の線へまっすぐ', [true, [hex('4')], [[null, null]]],
        [r.interRooms.includes(hex('2')), r.noEntry, r.links[hex('4')].via.map(([x, y]) => [x, y])]);
    const gate = byAt.get('201,116');
    const deg = degrees(r);
    check('門の扉の点は網に入り、左右の廊下へ 2 本の線・外へ出る扉と前室の扉も網の点を持つ', [2, true, true],
        [deg[gate.point], byAt.get('21,116').point !== null, byAt.get('171,133').point !== null]);
    check('部屋の扉の網の点は廊下の線の上(扉の真下)', true, Math.abs(r.points[byAt.get('81,99').point][0] - 80.5) <= 1);

    // 保存の形: uuid を付けた扉だけ・入れない場所・作り方の印
    r.doorMarks.forEach((m, i) => { m.uuid = i === 0 ? null : hex('abcdef0'[i]); });
    const floor = { coordWidth: 800, coordHeight: 400 };
    const web = auto.toWeb(r, floor);
    const r1Door = r.doorMarks.find((m) => at(m) === '81,99');
    check('保存の形: 扉の並び(uuid の無い扉は入れない)・入れない場所・opts に paint・版 8', [6, [hex('4')], { manualOnly: true, paint: true }, 8],
        [web.doors.length, web.noEntry, web.opts, web.algo]);
    check('保存の形: 扉は [uuid, x, y(上向き), 網の点, 側 A, 側 B, 種類]', [r1Door.uuid, 80.5, 301.5, r1Door.point, hex('1'), null, 'room'],
        web.doors.find((d) => d[0] === r1Door.uuid));
    const list = auto.doorList(r, floor);
    check('扉の一覧: 壁に沿った幅 10 の線(縦に通る扉は横の線・横に通る扉は縦の線)', [
        { uuid: r1Door.uuid, x1: 75.5, y1: 301.5, x2: 85.5, y2: 301.5, kind: 'room', name: null, transferGroupId: null },
        { x1: 20.5, y1: 289.5, x2: 20.5, y2: 279.5 },
    ], [list.find((d) => d.uuid === r1Door.uuid), (({ x1, y1, x2, y2 }) => ({ x1, y1, x2, y2 }))(list.find((d) => d.kind === 'exit'))]);
    check('色分けで作らない網は前と同じ形(doors・noEntry・opts.paint なし)', [false, false, undefined], (() => {
        const plain = auto.toWeb(auto.buildAutoPaths(c.px, c.w, c.h, { seeds, walls: [] }), floor);
        return ['doors' in plain, 'noEntry' in plain, plain.opts && plain.opts.paint];
    })());
}
{
    // 決め 5: 外へ出る印の無い棟は、出入口の地点にいちばん近い外壁の上に扉を置く(exitFromEntrances のときだけ)
    const c = canvas(800, 400);
    c.rect(20, 40, 380, 190);
    const u = new Uint8ClampedArray(c.px);
    for (let y = 40; y <= 190; y++) for (let x = 20; x <= 380; x++) {
        const i = (y * c.w + x) * 4;
        if (c.px[i] >= 128) { u[i] = 0xFF; u[i + 1] = 0xFE; u[i + 2] = 0x6F; }
    }
    const seeds = [{ uuid: hex('e'), type: 'entrance', x: 30, y: 120 }, { uuid: hex('5'), type: 'stairs', x: 300, y: 120 }];
    const paint = auto.paintKinds(u, c.w, c.h);
    const off = auto.buildAutoPaths(c.px, c.w, c.h, { seeds, walls: [], paint });
    const on = auto.buildAutoPaths(c.px, c.w, c.h, { seeds, walls: [], paint, exitFromEntrances: true });
    const m = on.doorMarks[0] || {};
    check('出入口の地点から: 指定しなければ置かない・指定すれば左の外壁に外へ出る扉(自動の印)・網の点あり', [0, 1, 'exit', true, true, true],
        [off.doorMarks.length, on.doorMarks.length, m.kind, m.auto, Math.abs(m.x - 20.5) <= 1.5 && Math.abs(m.y - 120.5) <= 1.5, m.point !== null]);
    check('自動の扉は元の出入口の地点(from)を持つ(段 33-4)', hex('e'), m.from);
}

console.log('\n== 扉の id と乗り継ぎの組の案(段 33-4) ==');
{
    // 札の文字を 16 進にして 32 桁の id にする(e1・p1 などが別々の id になる)
    const hex = (tag) => Buffer.from(tag).toString('hex').padStart(32, '0');
    // 画像 100×100・座標も 100×100(Web の y は上向き: 画素の y = 100 - Web の y)
    const floor = { coordWidth: 100, coordHeight: 100 };
    const marks = () => [
        { x: 10, y: 50, vertical: false, kind: 'exit' },
        { x: 50, y: 50, vertical: true, kind: 'room' },
        { x: 90, y: 50, vertical: false, kind: 'exit', auto: true, from: hex('e2') },
        { x: 50, y: 10, vertical: true, kind: 'exit' },
    ];
    const previous = [
        { uuid: hex('p1'), x1: 48, y1: 50, x2: 52, y2: 50, name: '東の扉', transferGroupId: 'G1' },
        { uuid: hex('p2'), x1: 8, y1: 10, x2: 12, y2: 10, name: null, transferGroupId: null },
    ];
    const entrances = [
        { uuid: hex('e1'), x: 14, y: 50, name: '正門', transferGroupId: 'T1' },
        { uuid: hex('e2'), x: 70, y: 50, name: '出入り口', transferGroupId: '' },
        { uuid: hex('e3'), x: 200, y: 200, name: '遠い口', transferGroupId: null },
    ];
    let n = 0;
    const newId = () => hex('f' + (++n));
    const r = { width: 100, height: 100, doorMarks: marks() };
    const out = auto.assignDoorIds(r, floor, previous, entrances, newId);
    const pick = (m) => [m.uuid, m.name, m.transferGroupId, m.origin];
    check('扉の id: 外へ出る扉は近い出入口から移す・前の扉は引き継ぐ・自動の扉は元の出入口から(既定の名前は持たない)・残りは新しい id', [
        [hex('e1'), '正門', 'T1', 'moved'], [hex('p1'), '東の扉', 'G1', 'kept'], [hex('e2'), null, null, 'moved'], [hex('f1'), null, null, 'new'],
    ], r.doorMarks.map(pick));
    check('扉の id の内訳: 引き継ぎ 1・移した地点(自動の扉が先)・新しい 1・移せなかった地点・引き継がれなかった前の扉', [
        1, [[hex('e2'), 2], [hex('e1'), 0]], 1, [hex('e3')], [hex('p2')],
    ], [out.kept, out.moved, out.fresh, out.unmoved, out.lost.map((d) => d.uuid)]);
    // 前に移した地点(前の扉と同じ id)は使い済み・新しい id が重なれば引き直す
    const r2 = { width: 100, height: 100, doorMarks: marks() };
    let k = 0;
    const ids = [hex('p1'), hex('e3'), hex('f9')];
    const out2 = auto.assignDoorIds(r2, floor, [{ uuid: hex('e1'), x1: 8, y1: 50, x2: 12, y2: 50, name: '正門', transferGroupId: 'T1' }], entrances, () => ids[Math.min(k++, 2)]);
    check('前に移した出入口は前の扉として引き継ぎ、移せなかったに数えない・新しい id は地点や前の扉の id と重ならない', [
        [hex('e1'), 'kept'], [hex('p1'), 'new'], [hex('f9'), 'new'], 1, [hex('e3')],
    ], [[r2.doorMarks[0].uuid, r2.doorMarks[0].origin], [r2.doorMarks[1].uuid, r2.doorMarks[1].origin], [r2.doorMarks[3].uuid, r2.doorMarks[3].origin],
        out2.kept, out2.unmoved]);
    check('扉の一覧に名前と接続 ID が載る(無ければ null)', [['東の扉', 'G1'], [null, null]],
        auto.doorList(r, floor).filter((d) => d.uuid === hex('p1') || d.uuid === hex('f1')).map((d) => [d.name, d.transferGroupId]));
    // 12-08(段 34-4。外通路): 外へ出る扉の近くにまだ移していない出入口があれば、名前も接続 ID も無い前の扉より先に移す。
    // 名前か接続 ID のある前の扉(手で直したもの)と、外へ出る扉でない扉は今までどおり引き継ぐ
    const r3 = {
        width: 100, height: 100, doorMarks: [
            { x: 30, y: 30, vertical: false, kind: 'exit' },
            { x: 70, y: 30, vertical: false, kind: 'exit' },
            { x: 30, y: 70, vertical: false, kind: 'room' },
        ],
    };
    const out3 = auto.assignDoorIds(r3, floor, [
        { uuid: hex('p3'), x1: 28, y1: 70, x2: 32, y2: 70, name: null, transferGroupId: null },
        { uuid: hex('p4'), x1: 68, y1: 70, x2: 72, y2: 70, name: '北口', transferGroupId: null },
        { uuid: hex('p5'), x1: 28, y1: 30, x2: 32, y2: 30, name: null, transferGroupId: null },
    ], [
        { uuid: hex('e4'), x: 30, y: 40, name: '出入り口', transferGroupId: 'T4' },
        { uuid: hex('e5'), x: 70, y: 40, name: '出入り口', transferGroupId: 'T5' },
        { uuid: hex('e6'), x: 30, y: 60, name: '出入り口', transferGroupId: 'T6' },
    ], () => hex('f7'));
    check('12-08: 外へ出る扉は名前の無い前の扉より近い出入口を先に移す・名前のある前の扉と部屋の扉は引き継ぐ', [
        [hex('e4'), null, 'T4', 'moved'], [hex('p4'), '北口', null, 'kept'], [hex('p5'), null, null, 'kept'], [hex('e5'), hex('e6')], [hex('p3')],
    ], [...r3.doorMarks.map(pick), out3.unmoved, out3.lost.map((d) => d.uuid)]);
}
{
    const hex = (tag) => Buffer.from(tag).toString('hex').padStart(32, '0');
    const door = (id, x, y, tg) => ({ uuid: hex(id), x1: x - 5, y1: y, x2: x + 5, y2: y, kind: 'exit', transferGroupId: tg || null });
    // 1F → 外は 0.5 倍して (1000, 1000) ずらす
    const doors = {
        1: [door('a1', 0, 0, 'G1'), door('a2', 100, 0, 'G2'), door('a3', 0, 100), door('a4', 500, 500), { ...door('a5', 0, 200), kind: 'room' }],
        outside: [door('o1', 1000, 1000, 'G1'), door('o2', 1050, 1000, 'G2'), door('o3', 1000, 1050), door('o4', 1300, 1300), door('o5', 1100, 1100),
            door('o6', 1400, 1400), door('o7', 1000, 1100)],
        bldg_library_1f: [door('l1', 50, 50)],
        bldg_budokan: [door('b1', 10, 10), door('b2', 90, 10)],
    };
    const buildings = [
        { id: 'bldg_library_1f', keywords: ['図書館', 'メディアセンター'] }, { id: 'bldg_library_2f', keywords: ['図書館', 'メディアセンター'] },
        { id: 'bldg_budokan', keywords: ['武道館'] },
    ];
    const outsideFacing = { [hex('o4')]: ['図書館'], [hex('o6')]: ['武 道館'], [hex('o7')]: ['メディア センター'] };
    const out = auto.suggestTransferPairs(doors, { buildings, outsideFacing });
    check('組の案: 1F と外はすでにある 2 組から写して組む(遠い扉と部屋の扉は組まない)・別棟は外の扉と 1 対 1 のときだけ', {
        pairs: [{ floor: '1', uuid: hex('a3'), outside: hex('o3'), why: 'shape', d: 0 }], matched: 2, tolerance: 12,
    }, out);
    const one = auto.suggestTransferPairs({ ...doors, outside: doors.outside.filter((d) => d.uuid !== hex('o7')) }, { buildings, outsideFacing });
    check('組の案: 図書館に面した外の扉が 1 つなら組む', [{ floor: 'bldg_library_1f', uuid: hex('l1'), outside: hex('o4'), why: 'building', d: 0 }],
        one.pairs.filter((p) => p.why === 'building'));
    const lonely = auto.suggestTransferPairs({ 1: [door('a1', 0, 0, 'G1'), door('a3', 0, 100)], outside: [door('o1', 1000, 1000, 'G1'), door('o3', 1000, 1050)] }, {});
    check('組の案: すでにある組が 1 つでは 1F の案を出さない', { pairs: [], matched: 1, tolerance: null }, lonely);
    // 並んだ 2 枚の扉: 近い順(a3-o3 が 2)だと a6-o8 が 10 で合計 12。入れ替えると 5 + 3 = 8 で、並びの順もそろう
    const twin = auto.suggestTransferPairs({
        1: [door('a1', 0, 0, 'G1'), door('a2', 100, 0, 'G2'), door('a3', 0, 100), door('a6', 0, 110)],
        outside: [door('o1', 1000, 1000, 'G1'), door('o2', 1050, 1000, 'G2'), door('o3', 1000, 1052), door('o8', 1000, 1045)],
    }, {});
    check('組の案(段 33-4): 並んだ扉は、2 組の相手を入れ替えると合計のずれが減るなら入れ替える', [
        { floor: '1', uuid: hex('a3'), outside: hex('o8'), why: 'shape', d: 5 }, { floor: '1', uuid: hex('a6'), outside: hex('o3'), why: 'shape', d: 3 },
    ], twin.pairs);
}

console.log('\n== 線が交わる所で曲がれる(段 51)==');
{
    const one = () => 1;
    const join = (points, lines, labelAt) => ({ lines: auto.joinCrossings(points, lines, labelAt || one), points });
    const plus = join([[0, 50], [100, 50], [50, 0], [50, 100]], [[0, 1, 0], [2, 3, 1]]);
    check('十字: 交わる所に点を 1 つ置き、4 本に分ける', [[50, 50], [[0, 4, 0], [4, 1, 0], [2, 4, 1], [4, 3, 1]]], [plus.points[4], plus.lines]);
    const three = join([[0, 50], [100, 50], [50, 0], [50, 100], [0, 0], [100, 100]], [[0, 1, 0], [2, 3, 0], [4, 5, 0]]);
    check('3 本が 1 か所で交わっても点は 1 つ', [7, 6], [three.points.length, three.lines.length]);
    const tee = join([[0, 50], [100, 50], [40, 51], [40, 100]], [[0, 1, 0], [2, 3, 0]]);
    check('T 字: 線の上(1.5 画素以内)の端の点で分ける。点は足さない', [4, [[0, 2, 0], [2, 1, 0], [2, 3, 0]]], [tee.points.length, tee.lines]);
    const corner = join([[0, 50], [50, 50], [50, 51], [50, 100]], [[0, 1, 0], [2, 3, 0]]);
    check('同じ所にある別々の点は短い線で結ぶ', [[0, 1, 0], [2, 3, 0], [1, 2, 1]], corner.lines);
    const apart = join([[0, 50], [100, 50], [40, 54], [40, 100]], [[0, 1, 0], [2, 3, 0]]);
    check('離れた線(4 画素)はつながない', [[0, 1, 0], [2, 3, 0]], apart.lines);
    const wall = join([[0, 50], [100, 50], [50, 0], [50, 100]], [[0, 1, 0], [2, 3, 0]], (x) => (Math.abs(x - 50) < 3 ? 0 : 1));
    check('交わる所が歩けない(壁・扉の上)ならつながない', [4, 2], [wall.points.length, wall.lines.length]);
    const rooms = join([[0, 50], [48, 50], [49, 50], [100, 50]], [[0, 1, 0], [2, 3, 0]], (x) => (x < 48.5 ? 1 : 2));
    check('別の区画の点どうしは、近くてもつながない', [[0, 1, 0], [2, 3, 0]], rooms.lines);
    // 広間: 網のどの 2 本も、途中どうしでは交わらない(交わる所には点がある)
    const c = canvas(900, 900);
    c.rect(250, 250, 650, 650);
    c.rect(400, 400, 440, 440);
    c.rect(520, 480, 560, 540);
    const hall = run(c, [{ uuid: 'h', type: 'road', x: 300, y: 300, nodeX: 300, nodeY: 300 }, { uuid: 's', type: 'stairs', x: 600, y: 600, nodeX: 600, nodeY: 600 }]);
    const crossing = (p, q) => {
        const [a, b] = [hall.points[p[0]], hall.points[p[1]]];
        const [d, e] = [hall.points[q[0]], hall.points[q[1]]];
        const det = (b[0] - a[0]) * (e[1] - d[1]) - (b[1] - a[1]) * (e[0] - d[0]);
        if (Math.abs(det) < 1) return false;
        const t = ((d[0] - a[0]) * (e[1] - d[1]) - (d[1] - a[1]) * (e[0] - d[0])) / det;
        const k = ((d[0] - a[0]) * (b[1] - a[1]) - (d[1] - a[1]) * (b[0] - a[0])) / det;
        const at = [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
        return t > 0 && t < 1 && k > 0 && k < 1 && [a, b, d, e].every((z) => Math.hypot(z[0] - at[0], z[1] - at[1]) > 2);
    };
    let loose = 0;
    hall.lines.forEach((p, i) => hall.lines.slice(i + 1).forEach((q) => { if (crossing(p, q)) loose++; }));
    check('広間: 近道があり、点の無い交わりは 0', [true, 0], [hall.stats.shortcuts > 0, loose]);
}

console.log(failures === 0 ? `\nすべて通過 (${count} 件)` : `\n${failures} 件の失敗 (${count} 件中)`);
process.exit(failures === 0 ? 0 : 1);
