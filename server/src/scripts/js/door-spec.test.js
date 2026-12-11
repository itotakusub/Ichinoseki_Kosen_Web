/*
 * 利用者の指示書「マップ_ドアと経路_指示書.md」の試験 T1〜T9 を、今の通路の網で確かめる(2026-12-05、段 32)。
 *
 * 指示書 §7 の配置(7×10 unit・1 unit = 43px)を合成の線画にし、Main/auto-paths.js で網を作って、
 * Main/auto-route.js と Main/dijkstra.js で経路を引く。経路の扉の並びは、経路の中の扉の点・前室の中の点を
 * いちばん近い d1〜d10 に当てて作る。
 *
 *   node src/scripts/js/door-spec.test.js
 *
 * 段 32-1 は T1・T2・T5(今の作りのまま)。T3・T4・T6 は段 32-4、T7・T8 は段 32-2、T9 はアプリの試験(段 32-6)。
 */
'use strict';

const fs = require('fs');
const path = require('path');
const vm = require('vm');
const auto = require('../../Main/auto-paths.js');
const autoRoute = require('../../Main/auto-route.js');

const sandbox = {};
vm.createContext(sandbox);
const Dijkstra = vm.runInContext(fs.readFileSync(path.join(__dirname, '..', '..', 'Main', 'dijkstra.js'), 'utf8') + '\n;Dijkstra;', sandbox, { filename: 'dijkstra.js' });

let failures = 0;
let count = 0;
function check(name, expected, actual) {
    count++;
    const ok = JSON.stringify(expected) === JSON.stringify(actual);
    if (!ok) failures++;
    console.log(`  ${name.padEnd(48)} ${ok ? 'PASS' : 'FAIL'}`);
    if (!ok) console.log(`      期待: ${JSON.stringify(expected)}\n      実際: ${JSON.stringify(actual)}`);
}

/** 白い画像に 3px の線を描く道具(auto-paths.test.js と同じ) */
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
    return { px, w, h, line, rect };
}

const UNIT = 43;
const ORIGIN = 20;
const W = 800;
const H = 600;
/** unit → 画素 */
const P = (u) => ORIGIN + u * UNIT;

/** 指示書 §7.1 のエリア(x, y, w, h は unit) */
const AREAS = {
    room1: [0, 0, 7, 2], room2: [3, 2, 2, 2], room3: [5, 2, 2, 2], room4: [3, 4, 2, 2], room5: [3, 6, 2, 2],
    room6: [3, 8, 2, 2], room7: [0, 2, 2, 4], room8: [0, 6, 2, 4], road: [2, 2, 1, 8], regionX: [5, 4, 2, 6],
};
/** 指示書 §7.2 のドア: [持ち主の部屋, x, y(unit), 向き(画像の上 = 0°・時計回り。持ち主の部屋から外へ)] */
const DOORS = {
    d1: ['room1', 2.5, 2.0, 180], d2: ['room2', 3.5, 2.0, 0], d3: ['room3', 6.7, 2.0, 0],
    d4: ['room7', 2.0, 2.65, 90], d5: ['room7', 2.0, 5.65, 90], d6: ['room8', 2.0, 6.35, 90], d7: ['room8', 2.0, 9.65, 90],
    d8: ['room4', 3.0, 5.0, 270], d9: ['room5', 3.0, 7.0, 270], d10: ['room6', 3.0, 9.0, 270],
};
const ROOMS = ['room1', 'room2', 'room3', 'room4', 'room5', 'room6', 'room7', 'room8'];
/** 地点の id(toWeb は 32 桁の 16 進だけを残す) */
const idOf = (name) => name.replace(/[^0-9]/g, '').padStart(2, '0').padStart(32, name === 'regionX' ? 'b' : 'a');

/**
 * 場面を作る。opts.regionX: regionX に部屋の地点を置く。opts.extraDoors: { 部屋: [[x, y(unit), 向き?], …] } を足す。
 * opts.passThrough: { 部屋: true|false }(段 32-4 で使う)
 */
function scene(opts = {}) {
    const c = canvas(W, H);
    Object.values(AREAS).forEach(([x, y, w, h]) => c.rect(P(x), P(y), P(x + w), P(y + h)));
    const names = ROOMS.concat(opts.regionX ? ['regionX'] : []);
    const seeds = names.map((name) => {
        const [x, y, w, h] = AREAS[name];
        const doors = Object.keys(DOORS).filter((d) => DOORS[d][0] === name).map((d) => [P(DOORS[d][1]), P(DOORS[d][2]), DOORS[d][3]])
            .concat(((opts.extraDoors || {})[name] || []).map(([dx, dy, hd]) => (hd === undefined ? [P(dx), P(dy)] : [P(dx), P(dy), hd])));
        const seed = { uuid: idOf(name), type: 'room', x: P(x + w / 2), y: P(y + h / 2), name };
        if (doors.length) seed.doors = doors;
        if (opts.passThrough && opts.passThrough[name] !== undefined) seed.passThrough = opts.passThrough[name];
        return seed;
    });
    const result = auto.buildAutoPaths(c.px, W, H, { seeds, walls: [], manualOnly: !!opts.manualOnly });
    const web = auto.toWeb(result, { coordWidth: W, coordHeight: H });
    // Web の座標は y が上向き(toWeb と同じ)
    const nodes = {};
    seeds.forEach((s) => {
        nodes[s.uuid] = { type: 'room', floor: '1', x: s.x, y: H - s.y, name: s.name };
        if (s.passThrough !== undefined) nodes[s.uuid].passThrough = s.passThrough;
    });
    const g = autoRoute.buildRouteGraph(nodes, [], { 1: web });
    const dijkstra = new Dijkstra(g.nodes, g.edges, {});
    return { result, web, g, dijkstra, seeds };
}

/** 経路の扉の並び(扉の点と前室の中の点を、12px 以内のいちばん近い d1〜d10 に当てる。続いた同じ扉は 1 つ) */
function doorSequence(s, from, to) {
    const route = s.dijkstra.findRoute(idOf(from), idOf(to));
    if (!route) return null;
    const out = [];
    route.forEach((id) => {
        const n = s.g.nodes[id];
        if (!n || !(n.door || n.anteroom)) return;
        let best = null;
        let bestD = 12;
        Object.keys(DOORS).forEach((d) => {
            const dd = Math.hypot(P(DOORS[d][1]) - n.x, (H - P(DOORS[d][2])) - n.y);
            if (dd <= bestD) { bestD = dd; best = d; }
        });
        if (best && out[out.length - 1] !== best) out.push(best);
    });
    return out;
}

console.log('\n== 指示書の配置で網を作る ==');
const base = scene();
{
    check('部屋 8 つがすべて網につながる', ROOMS.map(idOf).sort(), Object.keys(base.result.links).sort());
    check('網は 1 塊', 1, base.result.islands.length);
}

console.log('\n== 指示書の試験(段 32-1: 今の作りのまま) ==');
check('T1 room6 → room1 = [d10, d1]', ['d10', 'd1'], doorSequence(base, 'room6', 'room1'));
check('T2 room7 → room1 = [d4, d1](近い方の扉)', ['d4', 'd1'], doorSequence(base, 'room7', 'room1'));
check('T5 room8 → room7 = [d6, d5]', ['d6', 'd5'], doorSequence(base, 'room8', 'room7'));

console.log('\n== 扉の確かめ(段 32-2: V1〜V4・V6) ==');
{
    const checks = base.result.doorChecks;
    const of = (door) => {
        const [room, x, y] = DOORS[door];
        const seed = base.seeds.find((s) => s.name === room);
        const k = seed.doors.findIndex((d) => d[0] === P(x) && d[1] === P(y));
        return checks.find((c) => c[0] === seed.uuid && c[1] === k);
    };
    check('指示書の扉 10 か所はどれも問題なし', [10, 0], [checks.length, checks.filter((c) => c[4].length).length]);
    check('d1(room1)の先は廊下', ['walk', null], of('d1').slice(2, 4));
    check('d2(room2)の先は room1(部屋どうしの扉)', ['room', idOf('room1')], of('d2').slice(2, 4));
    check('d8(room4)の先は廊下', 'walk', of('d8')[2]);
    check('扉を決めていない部屋は無い(regionX を置かないとき)', [], base.result.autoDoorRooms);
    check('保存の形に載る(版 7。段 33-3)', [7, 10, 0],[base.web.algo, base.web.stats.doorChecks.length, base.web.stats.doorIssues]);

    const t7 = scene({ regionX: true });
    check('T7 regionX を部屋として置く → 扉の無い部屋(V6)', [idOf('regionX')], t7.result.autoDoorRooms);

    const t8 = scene({ extraDoors: { room7: [[1.0, 3.0]] } });
    const bad = t8.result.doorChecks.find((c) => c[0] === idOf('room7') && c[1] === 2);
    check('T8 壁の上に無い扉(1.0, 3.0) → not-on-wall(V2)', true, !!bad && bad[4].indexOf('not-on-wall') >= 0);

    const corner = scene({ extraDoors: { room2: [[3.05, 3.0, 270]] } });
    const c2 = corner.result.doorChecks.find((c) => c[0] === idOf('room2') && c[1] === 1);
    check('壁の途中の扉(3.05, 3.0)は角の警告なし', [], c2 ? c2[4] : null);
    const nearCorner = scene({ extraDoors: { room8: [[2.0, 9.9, 90]] } });
    const c3 = nearCorner.result.doorChecks.find((c) => c[0] === idOf('room8') && c[1] === 2);
    check('角(2.0, 9.9)の扉 → near-corner(V3)', true, !!c3 && c3[4].indexOf('near-corner') >= 0);
    const close = scene({ extraDoors: { room7: [[2.0, 2.8, 90]] } });
    const c4 = close.result.doorChecks.filter((c) => c[0] === idOf('room7') && c[4].indexOf('too-close') >= 0).map((c) => c[1]);
    check('d4 と 6px の扉 → 両方 too-close(V4)', [0, 2], c4);
    const outer = scene({ extraDoors: { room8: [[0.0, 8.0, 270]] } });
    const c5 = outer.result.doorChecks.find((c) => c[0] === idOf('room8') && c[1] === 2);
    check('外壁の扉 → 先が無い(V1)', ['none', ['none']], c5 ? [c5[2], c5[4]] : null);
}

console.log('\n== 扉は手で付けたものだけ(段 32-3) ==');
{
    const only = scene({ manualOnly: true, regionX: true });
    check('指示書の部屋 8 つは手の扉だけでつながる', ROOMS.map(idOf).sort(), Object.keys(only.result.links).sort());
    check('扉の無い regionX は no-manual-door', [[idOf('regionX'), 'no-manual-door']], only.result.unlinked);
    check('手の扉だけでも T1・T2・T5 は同じ', [['d10', 'd1'], ['d4', 'd1'], ['d6', 'd5']],
        [doorSequence(only, 'room6', 'room1'), doorSequence(only, 'room7', 'room1'), doorSequence(only, 'room8', 'room7')]);
}

console.log('\n== 部屋ごとの通り抜け(段 32-4: T3・T4・T6) ==');
{
    const open = scene({ passThrough: { room1: true } });
    check('T3 room4 → room2、room1 は通れる = [d8, d1, d2]', ['d8', 'd1', 'd2'], doorSequence(open, 'room4', 'room2'));
    check('T6 room3 → room5、room1 は通れる = [d3, d1, d9]', ['d3', 'd1', 'd9'], doorSequence(open, 'room3', 'room5'));
    check('未設定(自動)でも T3・T6 は同じ', [['d8', 'd1', 'd2'], ['d3', 'd1', 'd9']], [doorSequence(base, 'room4', 'room2'), doorSequence(base, 'room3', 'room5')]);
    // 指示書はドアを手で決めたものだけの前提。今の作りでは room2 は廊下にも面しているので、自動の扉が付かない「手の扉だけ」の階で比べる
    const closed = scene({ manualOnly: true, passThrough: { room1: false } });
    check('T4 room4 → room2、room1 は通れない(手の扉だけの階) = null', null, doorSequence(closed, 'room4', 'room2'));
    check('T4 の room2・room3 は手の扉が使えない(manual-failed)', [[idOf('room2'), 'manual-failed'], [idOf('room3'), 'manual-failed']],
        closed.result.unlinked.slice().sort());
    check('通れない room1 そのものへは着く(目的地) = [d8, d1]', ['d8', 'd1'], doorSequence(closed, 'room4', 'room1'));
    const loose = scene({ passThrough: { room1: false } });
    check('自動の扉のある階では、room2 は廊下側の自動の扉でつながる(room1 は通らない)', true,
        !!doorSequence(loose, 'room4', 'room2') && doorSequence(loose, 'room4', 'room2').indexOf('d1') < 0);
}

console.log(`\n${count} 件中 ${count - failures} 件 PASS${failures ? `(FAIL ${failures} 件)` : ''}`);
process.exit(failures ? 1 : 0);
