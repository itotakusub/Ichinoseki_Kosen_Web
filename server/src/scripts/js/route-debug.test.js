/*
 * `Main/route-debug-core.js` の検査(2026-12-10、段 36-1。経路のデバッグ「位置ノードを全て繋ぐ」)。
 * 組の作り方・経路の長さ・怪しさ(部屋を通る・遠回り・経路なし)・報告の本文。
 * アプリの RouteDebug.kt(Test の RouteDebugTest)と同じ場面を使う。
 *
 *   node src/scripts/js/route-debug.test.js
 */
'use strict';

const fs = require('fs');
const path = require('path');
const vm = require('vm');
const core = require('../../Main/route-debug-core.js');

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

console.log('組の作り方');
check('3 つなら 3 組', [['a', 'b'], ['a', 'c'], ['b', 'c']], core.pairsOf(['a', 'b', 'c']));
check('1 つなら 0 組', [], core.pairsOf(['a']));
check('組の数(60 地点)', 1770, core.pairCount(60));
check('組の数(0)', 0, core.pairCount(0));

/*
 * 1F: 廊下 c1(0,0)—c2(100,0)—c3(200,0)。部屋 A(0,20)・B(200,20)・M(100,20)。外 o1(0,0)。
 * 遠回り用: 部屋 F(0,100)・G(60,100)。F—c1、G—c3 だけつながる(直線 60・経路 20+... で長い)
 */
const nodes = {
    c1: { type: 'road', floor: '1', x: 0, y: 0 },
    c2: { type: 'road', floor: '1', x: 100, y: 0 },
    c3: { type: 'road', floor: '1', x: 200, y: 0 },
    A: { type: 'room', floor: '1', x: 0, y: 20 },
    B: { type: 'room', floor: '1', x: 200, y: 20 },
    M: { type: 'room', floor: '1', x: 100, y: 20 },
    H: { type: 'room', floor: '1', x: 100, y: -20, passThrough: true },
    F: { type: 'room', floor: '1', x: 0, y: 100 },
    G: { type: 'room', floor: '1', x: 60, y: 100 },
    S1: { type: 'stairs', floor: '1', x: 200, y: 0 },
    S2: { type: 'stairs', floor: '2', x: 200, y: 0 },
    K: { type: 'room', floor: '2', x: 200, y: 50 },
};

console.log('経路の長さ');
check('同じ階の区間を足す', 200, core.routeLength(['c1', 'c2', 'c3'], nodes));
check('階の乗り継ぎは数えない', 250, core.routeLength(['c1', 'c2', 'c3', 'S1', 'S2', 'K'], nodes));

console.log('怪しさ');
check('ふつうの経路は印なし', [], core.judge({ from: 'A', to: 'B', path: ['A', 'c1', 'c2', 'c3', 'B'] }, nodes).flags);
check('途中の部屋は pass', ['pass'], core.judge({ from: 'A', to: 'B', path: ['A', 'c1', 'M', 'c3', 'B'] }, nodes).flags);
check('途中の部屋の一覧', ['M'], core.judge({ from: 'A', to: 'B', path: ['A', 'c1', 'M', 'c3', 'B'] }, nodes).middle);
check('通れる部屋は pass にしない', [], core.judge({ from: 'A', to: 'B', path: ['A', 'c1', 'H', 'c3', 'B'] }, nodes).flags);
check('探し直して通ったら pass', ['pass'], core.judge({ from: 'A', to: 'B', path: ['A', 'c1', 'c2', 'c3', 'B'], passThrough: true }, nodes).flags);
check('遠回り(直線 60・経路 360)', ['detour'], core.judge({ from: 'F', to: 'G', path: ['F', 'c1', 'c2', 'c3', 'G'] }, nodes).flags);
check('直線が短い組は遠回りにしない', [], core.judge({ from: 'A', to: 'c1', path: ['A', 'c2', 'c1'] }, nodes).flags);
check('別の階どうしは遠回りにしない', [], core.judge({ from: 'A', to: 'K', path: ['A', 'c1', 'c2', 'c3', 'S1', 'S2', 'K'] }, nodes).flags);
check('経路なし', ['none'], core.judge({ from: 'A', to: 'K', path: null }, nodes).flags);
check('部屋を通って遠回り', ['pass', 'detour'], core.judge({ from: 'F', to: 'G', path: ['F', 'c1', 'M', 'c3', 'G'] }, nodes).flags);

console.log('まとめと並び');
const results = [
    { from: 'a', to: 'b', flags: [], ratio: 1 },
    { from: 'a', to: 'c', flags: ['detour'], ratio: 3 },
    { from: 'a', to: 'd', flags: ['detour'], ratio: 5 },
    { from: 'b', to: 'c', flags: ['pass'], ratio: 1 },
    { from: 'b', to: 'd', flags: ['none'], ratio: 0 },
];
check('数', { total: 5, suspicious: 4, pass: 1, detour: 2, none: 1 }, core.summarize(results));
check('並び(なし → 部屋 → 遠回りの大きい順)', ['b-d', 'b-c', 'a-d', 'a-c'], core.sortSuspicious(results).map((r) => r.from + '-' + r.to));

console.log('報告の本文');
const payload = core.reportPayload({ platform: 'web', floor: 1, from: 'A', to: 'B', path: ['A', 'c1', 'M', 'c3', 'B'], length: 123.456, flags: ['pass', 'x'], note: 'あ'.repeat(600), mapSig: 'abc' });
check('platform', 'web', payload.platform);
check('floor は文字', '1', payload.floor);
check('長さは小数 1 桁', 123.5, payload.length);
check('知らない印は落とす', ['pass'], payload.flags);
check('一言は 500 字まで', 500, payload.note.length);
check('app 以外は web', 'web', core.reportPayload({ platform: 'x', from: 'A', to: 'B' }).platform);
check('点は上限まで', core.PATH_MAX, core.reportPayload({ from: 'A', to: 'B', path: Array.from({ length: 2500 }, (_, i) => 'p' + i) }).path.length);

/*
 * 本物の Dijkstra で: 廊下が途切れていて、部屋 M を通らないと B へ行けないとき、探し直して通る → pass
 */
console.log('Dijkstra と合わせる');
const graphNodes = {
    A: { type: 'room', floor: '1', x: 0, y: 20 },
    B: { type: 'room', floor: '1', x: 200, y: 20 },
    M: { type: 'room', floor: '1', x: 100, y: 20 },
    c1: { type: 'road', floor: '1', x: 0, y: 0 },
    c3: { type: 'road', floor: '1', x: 200, y: 0 },
};
const edges = [['A', 'c1'], ['c1', 'M'], ['M', 'c3'], ['c3', 'B']].map(([source, target]) => ({
    source, target, distance: Math.hypot(graphNodes[target].x - graphNodes[source].x, graphNodes[target].y - graphNodes[source].y),
}));
const d = new Dijkstra(graphNodes, edges, {});
const found = d.findRoute('A', 'B');
const judged = core.judge({ from: 'A', to: 'B', path: found, passThrough: d.roomPassThroughUsed }, graphNodes);
check('部屋を通るしか無い経路は pass', ['pass'], judged.flags);

console.log(failures === 0 ? `\nすべて通過 (${count} 件)` : `\n${failures} 件の失敗 (${count} 件中)`);
process.exitCode = failures === 0 ? 0 : 1;
