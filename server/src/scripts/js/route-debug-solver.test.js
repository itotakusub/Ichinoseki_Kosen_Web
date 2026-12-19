/*
 * 経路のデバッグを速くした計算(Main/route-debug-solver.js・Main/route-debug-worker.js)の試験。**node で走らせる**。
 *
 *   node src/scripts/js/route-debug-solver.test.js
 *
 * 見るのは「**組ごとに findRoute を呼んだときと同じ答え**」になること(経路の点の並び・通り抜けたか・見取り図の網で引けたか)。
 * 作った地図をいくつも用意し(同じ長さの道がたくさんある・部屋どうしがつながる・通り抜けの設定・建物の出入口と中の出入口・
 * 線の無い建物・閉じた地点・壁・階段・網で見つからず今の網へ戻る組)、すべての組を突き合わせる。
 * Worker の台本も node の中で起こし(importScripts を読み込みに差し替える)、材料を写して渡しても同じ答えになるかを見る。
 * 本番の写しでの突き合わせ(1F・2F・外の全部の組)は status.md の 12-10 の記録。
 */
'use strict';

const fs = require('fs');
const path = require('path');
const vm = require('vm');

const MAIN = path.join(__dirname, '..', '..', 'Main');
const sandbox = {};
vm.createContext(sandbox);
const Dijkstra = vm.runInContext(fs.readFileSync(path.join(MAIN, 'dijkstra.js'), 'utf8') + '\n;Dijkstra;', sandbox, { filename: 'dijkstra.js' });
const solver = require(path.join(MAIN, 'route-debug-solver.js'));
const core = require(path.join(MAIN, 'route-debug-core.js'));

let failures = 0;
let count = 0;

function check(label, expected, actual) {
    count++;
    if (JSON.stringify(expected) !== JSON.stringify(actual)) {
        failures++;
        console.log(`  ${label.padEnd(50)} FAIL  (期待 ${JSON.stringify(expected)} / 実際 ${JSON.stringify(actual)})`);
        return;
    }
    console.log(`  ${label.padEnd(50)} PASS`);
}

function heading(text) {
    console.log(`\n== ${text} ==`);
}

function random(seed) {
    let s = seed;
    return () => {
        s = (s * 1103515245 + 12345) % 2147483648;
        return s / 2147483648;
    };
}

/**
 * 作った地図。階は 1・2・outside。各階に道の格子(長さは 1〜3 の整数 = 同じ長さの経路がたくさんある)と部屋。
 * 部屋は道に 1〜2 本・ときどき部屋どうしにも線。通り抜けの設定(true/false/未設定)・閉じた地点・壁の線も混ぜる。
 * 外に建物 3 つ(出入口を選んだもの・線が無く近い出入口を借りるもの・線を持つもの)。1F と外は出入口の接続 ID で、1F と 2F は階段で乗り継ぐ
 */
function makeMap(seed) {
    const rnd = random(seed);
    const pick = (list) => list[Math.floor(rnd() * list.length)];
    const nodes = {};
    const edges = [];
    const link = (a, b, extra) => edges.push(Object.assign({ source: a, target: b, distance: 1 + Math.floor(rnd() * 3) }, extra || {}));
    ['1', '2', 'outside'].forEach((f) => {
        const roads = [];
        for (let i = 0; i < 4; i++) {
            for (let j = 0; j < 4; j++) {
                const id = `r${f}_${i}${j}`;
                nodes[id] = { type: 'road', floor: f, x: i * 30, y: j * 30 };
                roads.push(id);
                if (i > 0 && rnd() < 0.9) link(`r${f}_${i - 1}${j}`, id);
                if (j > 0 && rnd() < 0.9) link(`r${f}_${i}${j - 1}`, id);
            }
        }
        const rooms = [];
        for (let k = 0; k < 7; k++) {
            const id = `m${f}_${k}`;
            const at = nodes[pick(roads)];
            const node = { type: 'room', floor: f, x: at.x + 5, y: at.y + 5, name: id };
            const roll = rnd();
            if (roll < 0.15) node.passThrough = true;
            else if (roll < 0.25) node.passThrough = false;
            if (rnd() < 0.05) node.closed = true;
            nodes[id] = node;
            rooms.push(id);
            link(id, pick(roads));
            if (rnd() < 0.5) link(id, pick(roads));
        }
        for (let k = 0; k < 5; k++) link(pick(rooms), pick(rooms));
        // 部屋の中にだけ通じる道(探し直しで通り抜けるしか無い所)
        const inner = `r${f}_in`;
        nodes[inner] = { type: 'road', floor: f, x: 200, y: 200 };
        link(inner, rooms[0]);
        nodes[`m${f}_deep`] = { type: 'room', floor: f, x: 210, y: 210, name: 'deep' };
        link(`m${f}_deep`, inner);
        if (rnd() < 0.7) link(pick(roads), pick(roads), { wall: true });
        if (rnd() < 0.5) link(pick(roads), pick(roads), { closed: true });
    });
    // 階段(1F と 2F。片方はエレベーター)
    nodes.st1 = { type: 'stairs', floor: '1', x: 0, y: 0, transferGroupId: '東階段' };
    nodes.st2 = { type: 'stairs', floor: '2', x: 0, y: 0, transferGroupId: '東階段' };
    nodes.ev1 = { type: 'stairs', floor: '1', x: 90, y: 90, transferGroupId: 'エレベーター 1' };
    nodes.ev2 = { type: 'stairs', floor: '2', x: 90, y: 90, transferGroupId: 'エレベーター 1' };
    link('st1', 'r1_00'); link('st2', 'r2_00'); link('ev1', 'r1_33'); link('ev2', 'r2_33');
    // 出入口(外と 1F。接続 ID で乗り継ぐ)
    nodes.eo1 = { type: 'entrance', floor: 'outside', x: 30, y: 0, transferGroupId: 'g1' };
    nodes.ei1 = { type: 'entrance', floor: '1', x: 30, y: 0, transferGroupId: 'g1' };
    nodes.eo2 = { type: 'entrance', floor: 'outside', x: 60, y: 90, transferGroupId: 'g2' };
    nodes.ei2 = { type: 'entrance', floor: '1', x: 60, y: 90, transferGroupId: 'g2' };
    link('eo1', 'r' + 'outside_10'); link('ei1', 'r1_10'); link('eo2', 'routside_23'); link('ei2', 'r1_23');
    // 建物: 出入口を選んだもの・線が無く近い出入口を借りるもの・線を持つもの
    nodes.fa = { type: 'facility', floor: 'outside', x: 45, y: 40, name: 'A棟', entrances: ['eo1', 'eo2'] };
    nodes.fb = { type: 'facility', floor: 'outside', x: 40, y: 10, name: 'B棟' };
    nodes.fc = { type: 'facility', floor: 'outside', x: 80, y: 80, name: 'C棟' };
    link('fc', 'routside_22');
    // 通り抜けられる建物(段 51: 部屋だけ許す探し直しでは通らない)
    link('fc', 'routside_11');
    return { nodes, edges };
}

/** kmRouteDebugApi.route と同じ順(見取り図の網 → 今の網)で、組ごとに引く */
function pairwise(ctx, a, b) {
    const finder = ctx.auto || ctx.base;
    let p = finder.findRoute(a, b);
    let pass = !!finder.roomPassThroughUsed;
    let auto = !!ctx.auto && !!p;
    if (!p && ctx.auto) {
        p = ctx.base.findRoute(a, b);
        pass = !!ctx.base.roomPassThroughUsed;
        auto = false;
    }
    return { from: a, to: b, path: p, passThrough: pass, auto: auto };
}

function destinations(nodes) {
    return Object.keys(nodes).filter((id) => ['room', 'facility', 'stairs', 'entrance'].includes(nodes[id].type));
}

function compareAll(label, ctx, ids) {
    const fast = [];
    solver.jobsOf(ids).forEach((j) => solver.routesFrom(ctx, j.from, j.targets).forEach((r) => fast.push(r)));
    const slow = core.pairsOf(ids).map(([a, b]) => pairwise(ctx, a, b));
    let diff = 0;
    let first = null;
    slow.forEach((s, i) => {
        if (JSON.stringify(s) !== JSON.stringify(fast[i])) {
            diff++;
            if (!first) first = { slow: s, fast: fast[i] };
        }
    });
    const passes = slow.filter((s) => s.passThrough).length;
    const none = slow.filter((s) => !s.path).length;
    const back = slow.filter((s) => s.path && !s.auto).length;
    check(`${label}(${slow.length} 組・通り抜け ${passes}・なし ${none}・今の網 ${back})`, { diff: 0, first: null }, { diff, first });
    return { slow, passes, none, back };
}

heading('出発点ごとの答え = 組ごとの findRoute');
let totals = { passes: 0, none: 0, back: 0 };
for (let seed = 1; seed <= 12; seed++) {
    const map = makeMap(seed * 7919);
    const noPass = seed % 4 === 0;
    const options = noPass ? { weights: { noRoomPassThrough: false } } : { vertical: seed % 3 === 0 ? 'elevator' : 'any', rain: seed % 2 === 0 };
    const base = new Dijkstra(map.nodes, map.edges, options);
    // 見取り図の網の代わり: 線をいくつか抜いた別のグラフ(見つからない組は今の網へ戻る)
    const rnd = random(seed);
    const autoEdges = map.edges.filter(() => rnd() > 0.2);
    const auto = seed % 3 === 1 ? null : new Dijkstra(map.nodes, autoEdges, options);
    const r = compareAll(`地図 ${seed}${noPass ? '(通り抜けの禁止なし)' : ''}${auto ? '' : '(網なし)'}`, { auto, base }, destinations(map.nodes));
    totals = { passes: totals.passes + r.passes, none: totals.none + r.none, back: totals.back + r.back };
}
check('場面が混ざっている(通り抜け・経路なし・今の網へ戻る組がどれもある)', true, totals.passes > 0 && totals.none > 0 && totals.back > 0);

heading('細かい決まり');
check('組の並び = pairsOf の並び', core.pairsOf(['a', 'b', 'c', 'd']), solver.jobsOf(['a', 'b', 'c', 'd']).flatMap((j) => j.targets.map((t) => [j.from, t])));
check('地点が 1 つなら出発点は無い', [], solver.jobsOf(['a']));
const tiny = new Dijkstra({ a: {}, b: {}, x: { closed: true } }, [{ source: 'a', target: 'b', distance: 1 }]);
check('閉じた地点からは引かない(null)', null, solver.searchFrom(tiny, 'x', true));
check('閉じた地点へは経路なし', [{ from: 'a', to: 'x', path: null, passThrough: false, auto: false }], solver.routesFrom({ auto: null, base: tiny }, 'a', ['x']));
// 部屋 R を挟んだ a - R - b。部屋の手前までは行けるが、部屋の先へは避けて探し直す
const roomMap = { a: {}, R: { type: 'room' }, b: {} };
const roomD = new Dijkstra(roomMap, [{ source: 'a', target: 'R', distance: 1 }, { source: 'R', target: 'b', distance: 1 }]);
check('部屋を目的地にすると入れる(通り抜けではない)', { path: ['a', 'R'], passThrough: false }, (({ path: p, passThrough }) => ({ path: p, passThrough }))(solver.routesFrom({ auto: null, base: roomD }, 'a', ['R'])[0]));
check('部屋の先へは探し直して通り抜ける(passThrough)', { path: ['a', 'R', 'b'], passThrough: true }, (({ path: p, passThrough }) => ({ path: p, passThrough }))(solver.routesFrom({ auto: null, base: roomD }, 'a', ['b'])[0]));
check('部屋が出発点なら先へ進める(通り抜けではない)', { path: ['R', 'b'], passThrough: false }, (({ path: p, passThrough }) => ({ path: p, passThrough }))(solver.routesFrom({ auto: null, base: roomD }, 'R', ['b'])[0]));

heading('Worker の台本(node の中で起こす)');
{
    const map = makeMap(424242);
    const options = { rain: true };
    const base = new Dijkstra(map.nodes, map.edges, options);
    const ids = destinations(map.nodes);
    const expected = core.pairsOf(ids).map(([a, b]) => Object.assign(pairwise({ auto: null, base }, a, b)));
    // Worker の世界: self・importScripts(同じオリジンの /Main/ の URL を読み込みに差し替える)・postMessage
    const posted = [];
    const world = { URL, console };
    world.self = world;
    world.location = { href: 'https://example.test/Main/route-debug-worker.js', origin: 'https://example.test' };
    world.postMessage = (m) => posted.push(m);
    world.importScripts = (...urls) => urls.forEach((u) => {
        const name = new URL(u).pathname.replace(/^\/Main\//, '').replace(/\?.*$/, '');
        vm.runInContext(fs.readFileSync(path.join(MAIN, name), 'utf8'), world, { filename: name });
    });
    vm.createContext(world);
    vm.runInContext(fs.readFileSync(path.join(MAIN, 'route-debug-worker.js'), 'utf8'), world, { filename: 'route-debug-worker.js' });
    const deps = ['dijkstra.js', 'auto-route.js', 'route-debug-core.js', 'route-debug-solver.js'].map((n) => 'https://example.test/Main/' + n + '?v=1');
    // 画面から渡すのと同じく、材料は写し(structuredClone)
    world.onmessage({ data: structuredClone({ type: 'init', deps, nodes: map.nodes, edges: map.edges, autoPaths: null, options: { vertical: base.vertical, fewerFloors: base.fewerFloors, rain: base.rain, weights: base.weights } }) });
    check('準備ができた', 'ready', posted[0] && posted[0].type);
    const got = [];
    solver.jobsOf(ids).forEach((j, i) => {
        world.onmessage({ data: { type: 'job', id: i, from: j.from, targets: j.targets } });
        const m = posted[posted.length - 1];
        (m.results || []).forEach((r) => got.push({ from: r.from, to: r.to, path: r.path, passThrough: r.passThrough, auto: r.auto }));
    });
    check(`Worker の答え = 組ごとの findRoute(${expected.length} 組)`, expected, got);
    const judged = posted[posted.length - 1].results[0];
    check('Worker は怪しさも付けて返す(flags・length)', true, Array.isArray(judged.flags) && typeof judged.length === 'number');
    posted.length = 0;
    world.onmessage({ data: { type: 'init', deps: ['https://evil.test/Main/x.js'] } });
    check('別のオリジンの台本は読まない', 'error', posted[0] && posted[0].type);
    posted.length = 0;
    world.onmessage({ data: { type: 'init', deps: ['https://example.test/api/x.js'] } });
    check('/Main/ の外の台本は読まない', 'error', posted[0] && posted[0].type);
}

console.log('');
if (failures === 0) {
    console.log(`すべて通過 (${count} 件)`);
    process.exit(0);
}
console.log(`${failures} 件 失敗 (${count} 件中)`);
process.exit(1);
