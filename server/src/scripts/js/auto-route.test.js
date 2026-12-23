/*
 * `Main/auto-route.js` の検査(2026-11-27、段 25-2。Beta「見取り図から経路を作る」)。
 * 見取り図から作った網(?autoPaths=1 の形)と今の地点・線を合わせ、Dijkstra(Main/dijkstra.js)で探す。
 *
 *   node src/scripts/js/auto-route.test.js
 */
'use strict';

const fs = require('fs');
const path = require('path');
const vm = require('vm');
const autoRoute = require('../../Main/auto-route.js');
const view = require('../../Main/route-view.js');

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

/*
 * 1F: 道 r1(0,0)—r2(100,0)—r4(200,0)。部屋 A(50,30)・B(150,30)・通り抜けたくない部屋 X(100,10)。階段 S1(200,-30)。
 *     今の線は A-r1・r1-r2・r2-r4・B-r4・S1-r4・X-r2。
 * 2F: 階段 S2(200,-30)・道 r3(150,-30)・部屋 C(100,-30)。線は S2-r3・C-r3。S1 と S2 は同じ接続 ID
 * 1F の網: 点 [0,0],[50,0],[100,0],[150,0],[200,0]・線 0-1-2-3-4。A は扉(50,10)から点 1、B は点 3 に直に。S1 と X はつなぎ無し
 */
function world() {
    const nodes = {
        r1: { type: 'road', floor: '1', x: 0, y: 0 },
        r2: { type: 'road', floor: '1', x: 100, y: 0 },
        r4: { type: 'road', floor: '1', x: 200, y: 0 },
        A: { type: 'room', floor: '1', x: 50, y: 30, name: 'A' },
        B: { type: 'room', floor: '1', x: 150, y: 30, name: 'B' },
        X: { type: 'room', floor: '1', x: 100, y: 10, name: 'X' },
        S1: { type: 'stairs', floor: '1', x: 200, y: -30, transferGroupId: 'st' },
        S2: { type: 'stairs', floor: '2', x: 200, y: -30, transferGroupId: 'st' },
        r3: { type: 'road', floor: '2', x: 150, y: -30 },
        C: { type: 'room', floor: '2', x: 100, y: -30, name: 'C' },
    };
    const e = (s, t) => ({ source: s, target: t, distance: Math.hypot(nodes[s].x - nodes[t].x, nodes[s].y - nodes[t].y) });
    const edges = [e('A', 'r1'), e('r1', 'r2'), e('r2', 'r4'), e('B', 'r4'), e('S1', 'r4'), e('X', 'r2'), e('S2', 'r3'), e('C', 'r3')];
    const auto = {
        1: {
            v: 1,
            points: [[0, 0], [50, 0], [100, 0], [150, 0], [200, 0]],
            lines: [[0, 1, 50], [1, 2, 50], [2, 3, 50], [3, 4, 50]],
            links: { A: { at: [50, 30], via: [[50, 10, 1]] }, B: { at: [150, 30], via: [[null, null, 3]] } },
        },
    };
    return { nodes, edges, auto };
}

console.log('\n== 線の外し方とつなぎ ==');
{
    const { nodes, edges, auto } = world();
    const g = autoRoute.buildRouteGraph(nodes, edges, auto);
    const kept = g.edges.filter((x) => !x.autoPath).map((x) => x.source + '-' + x.target);
    check('網のある階の、道ノードに付いた線だけを外す(2F はそのまま)', ['S2-r3', 'C-r3'], kept);
    check('使う階・戻す階', [['1'], []], [g.floors, g.fallbackFloors]);
    check('扉の点を通って A がつながる', true, g.edges.some((x) => x.source === 'A' && x.target === 'auto:1:d:A:0') && g.edges.some((x) => x.source === 'auto:1:d:A:0' && x.target === 'auto:1:1'));
    check('B は網の点に直に', true, g.edges.some((x) => x.source === 'B' && x.target === 'auto:1:3'));
    // 足を下ろすのは、つなぎの無い S1・X と、線を外した道ノード r1・r2・r4
    check('つなぎの無い地点は足を下ろす(道ノードも)', [5, 0], [g.footDrops, g.staleLinks]);
    check('道ノードは消さない(元の地点はそのまま)', true, ['r1', 'r2', 'r4'].every((id) => g.nodes[id] === nodes[id]));
    check('自動の点は道の種類で autoPath', true, Object.keys(g.autoNodes).every((id) => g.autoNodes[id].type === 'road' && g.autoNodes[id].autoPath === true && autoRoute.isAutoId(id)));
    check('元の地点・線は書き換えない', [10, 8], [Object.keys(nodes).length, edges.length]);
}

console.log('\n== 経路 ==');
{
    const { nodes, edges, auto } = world();
    const g = autoRoute.buildRouteGraph(nodes, edges, auto);
    const d = new Dijkstra(g.nodes, g.edges, {});
    const ab = d.findRoute('A', 'B');
    check('A → B は自動の点を通る', true, autoRoute.usesAutoPath(ab));
    check('A → B はほかの部屋(X)を通り抜けない', false, ab.includes('X'));
    check('A → B は扉から入って網を通る', ['A', 'auto:1:d:A:0', 'auto:1:1'], ab.slice(0, 3));
    const ac = d.findRoute('A', 'C');
    check('A → C は階段で 2F へ', true, !!ac && ac.includes('S1') && ac.includes('S2') && ac[ac.length - 1] === 'C');
    const pts = ab.map((id) => Object.assign({ id }, g.nodes[id]));
    const drawn = view.routeLinePoints(pts);
    check('routeLinePoints に NaN が無い', true, drawn.every((list) => list.every((q) => Number.isFinite(q.x) && Number.isFinite(q.y))));
    // 道ノードからも出発できる(Beta「通路の点を出発地に」)
    const fromRoad = d.findRoute('r2', 'B');
    check('道ノード(足を下ろした)から B へ', true, !!fromRoad && fromRoad[0] === 'r2' && fromRoad[fromRoad.length - 1] === 'B');
}

console.log('\n== 自動の点の間引き ==');
{
    // 部屋 P → 自動の点(少しずつ折れる)→ 部屋 Q。折れは 3 以内なので全部消え、部屋と端の点だけ残る
    const nodes = {
        P: { type: 'room', floor: '1', x: 0, y: 20 },
        'auto:1:0': { type: 'road', floor: '1', x: 0, y: 0 },
        'auto:1:1': { type: 'road', floor: '1', x: 50, y: 3 },
        'auto:1:2': { type: 'road', floor: '1', x: 100, y: -2 },
        'auto:1:3': { type: 'road', floor: '1', x: 150, y: 0 },
        'auto:1:4': { type: 'road', floor: '1', x: 150, y: 100 }, // ここは本当に曲がる
        Q: { type: 'room', floor: '1', x: 170, y: 100 },
    };
    const path = ['P', 'auto:1:0', 'auto:1:1', 'auto:1:2', 'auto:1:3', 'auto:1:4', 'Q'];
    const slim = autoRoute.simplifyAutoPath(path, nodes);
    check('小さな折れは消し、本当の曲がり角と地点は残す', ['P', 'auto:1:0', 'auto:1:3', 'auto:1:4', 'Q'], slim.path);
    check('残した番号(経由地の付け直しに使う)', [0, 1, 4, 5, 6], slim.keep);
    const turns = view.routeTurns(slim.path.map((id) => Object.assign({ id }, nodes[id])));
    check('間引いたあとの曲がる所は 3 か所(部屋を出る・角・部屋に入る)', 3, turns.length);
}

console.log('\n== 前室の中の並び(v 2・段 26-3) ==');
{
    // 奥の部屋 D(100,60) は扉(100,40)→ 前室の中 (100,25)・(100,12) → 網の点 2(100,0)。前室の中に部屋 X(100,30) を置いても通り抜けない
    const { nodes, edges, auto } = world();
    nodes.D = { type: 'room', floor: '1', x: 100, y: 60, name: 'D' };
    nodes.G = { type: 'room', floor: '1', x: 130, y: 60, name: 'G' };
    const a2 = Object.assign({}, auto[1], { v: 2, links: Object.assign({}, auto[1].links, {
        D: { at: [100, 60], via: [[100, 40, 2, [[100, 25], [100, 12]]]] },
        G: { at: [130, 60], via: [[130, 40, 3, [[130, 20]]]] },
    }) });
    const g = autoRoute.buildRouteGraph(nodes, edges, { 1: a2 });
    const d = new Dijkstra(g.nodes, g.edges, {});
    const ad = d.findRoute('A', 'D');
    check('v 2: 部屋 → 扉 → 並び → 網の点で 1 本につながる', ['auto:1:2', 'auto:1:c:D:0:1', 'auto:1:c:D:0:0', 'auto:1:d:D:0', 'D'], ad ? ad.slice(-5) : null);
    const ag = d.findRoute('A', 'G');
    check('前室の点はほかの部屋の経路に使われない(D の並びを通らない)', [true, false], [!!ag, !!ag && ag.some((id) => id.indexOf(':c:D:') >= 0)]);
    const chainEdges = g.edges.filter((e) => e.source.indexOf(':c:D:') >= 0 || e.target.indexOf(':c:D:') >= 0).length;
    check('並びの点の線は前後の 2 本ずつだけ(行き止まりの 1 本)', 3, chainEdges);
    const v1 = autoRoute.buildRouteGraph(nodes, edges, { 1: Object.assign({}, a2, { v: 1 }) });
    check('v 1 の網では並びを読まない(扉から網の点へ直に)', [false, true], [Object.keys(v1.autoNodes).some((id) => id.indexOf(':c:') >= 0), v1.edges.some((e) => e.source === 'auto:1:d:D:0' && e.target === 'auto:1:2')]);
}
{
    // 直角の角を残す(段 26-3 で DP をやめた): 部屋 P → (0,0) → (0,100)・(3,100) の小さな段差 → (100,100) → 部屋 Q
    const nodes = {
        P: { type: 'room', floor: '1', x: -20, y: 0 },
        'auto:1:0': { type: 'road', floor: '1', x: 0, y: 0 },
        'auto:1:1': { type: 'road', floor: '1', x: 0, y: 50 },
        'auto:1:2': { type: 'road', floor: '1', x: 0, y: 100 },
        'auto:1:3': { type: 'road', floor: '1', x: 30, y: 100 },
        'auto:1:4': { type: 'road', floor: '1', x: 31, y: 101 },
        'auto:1:5': { type: 'road', floor: '1', x: 100, y: 101 },
        Q: { type: 'room', floor: '1', x: 100, y: 120 },
    };
    const path = ['P', 'auto:1:0', 'auto:1:1', 'auto:1:2', 'auto:1:3', 'auto:1:4', 'auto:1:5', 'Q'];
    const slim = autoRoute.simplifyAutoPath(path, nodes);
    check('間引いても直角の角は残し、真っ直ぐの間と小さな段差は消す', ['P', 'auto:1:0', 'auto:1:2', 'auto:1:5', 'Q'], slim.path);
}

{
    // 扉で行き過ぎて戻る: 部屋 P(0,50) → 扉 (0,-5) → 網の点 (0,0) → (100,0) → 部屋 Q。扉の点は消す
    const nodes = {
        P: { type: 'room', floor: '1', x: 0, y: 50 },
        'auto:1:d:P:0': { type: 'road', floor: '1', x: 0, y: -5 },
        'auto:1:0': { type: 'road', floor: '1', x: 0, y: 0 },
        'auto:1:1': { type: 'road', floor: '1', x: 100, y: 0 },
        Q: { type: 'room', floor: '1', x: 100, y: 30 },
    };
    const slim = autoRoute.simplifyAutoPath(['P', 'auto:1:d:P:0', 'auto:1:0', 'auto:1:1', 'Q'], nodes);
    check('扉で行き過ぎて戻る点は消す(線の上を戻るだけ)', ['P', 'auto:1:0', 'auto:1:1', 'Q'], slim.path);
}

console.log('\n== 通路の点を経由地に(段 66) ==');
{
    /*
     * world() の 1F: 廊下 (0,0)—(50,0)—(100,0)—(150,0)—(200,0)。部屋 A(50,30) から、廊下の点(経由地)を通って部屋 B(150,30) へ。
     * app.js の routeThrough と同じく区間ごとに引いてつなぎ、経由地の位置を渡して間引く
     */
    const { nodes, edges, auto } = world();
    const g = autoRoute.buildRouteGraph(nodes, edges, auto);
    const d = new Dijkstra(g.nodes, g.edges, {});
    const through = (from, via, to) => {
        const first = d.findRoute(from, via);
        return { path: first.concat(d.findRoute(via, to).slice(1)), at: first.length - 1 };
    };
    const straight = through('A', 'auto:1:2', 'B');
    const kept = autoRoute.simplifyAutoPath(straight.path, g.nodes, [straight.at]);
    check('真っ直ぐな廊下の途中の経由地も残る', ['auto:1:2', true], [kept.path[kept.keep.indexOf(straight.at)], kept.keep.includes(straight.at)]);
    const lost = autoRoute.simplifyAutoPath(straight.path, g.nodes);
    check('位置を渡さなければ今までどおり間引く(曲がらない点は消える)', false, lost.path.includes('auto:1:2'));

    // 廊下の先まで行って折り返す: A → (200,0) → B
    const back = through('A', 'auto:1:4', 'B');
    const slim = autoRoute.simplifyAutoPath(back.path, g.nodes, [back.at]);
    check('折り返す所の経由地も残り、行きと帰りの真っ直ぐな点は消える', ['A', 'auto:1:1', 'auto:1:4', 'auto:1:3', 'B'], slim.path);
    const at = slim.keep.indexOf(back.at);
    const points = slim.path.map((id, i) => Object.assign({ id }, g.nodes[id], i === at ? { stop: true } : {}));
    const expanded = [];
    view.routeLinePoints(points).forEach((list, i) => list.forEach((q) => expanded.push({ id: points[i].id, x: q.x, y: q.y, floor: points[i].floor, stop: points[i].stop === true })));
    check('折り返す所で「引き返す」と言う', ['auto:1:4'], view.routeTurns(expanded).filter((turn) => turn.turn === 'back').map((turn) => turn.id));
    check('線は経由地の点を通る', true, expanded.some((q) => q.x === 200 && q.y === 0));
    // 経由地の先の曲がりは、経由地から測る。手前の部屋から測ると 2.6° に見えて消え、線が 4.5 ずれる
    const after = { A: { floor: '1', x: 0, y: 0 }, 'auto:1:0': { floor: '1', x: 100, y: 0 }, 'auto:1:1': { floor: '1', x: 110, y: 5 }, 'auto:1:2': { floor: '1', x: 200, y: 5 }, B: { floor: '1', x: 210, y: 5 } };
    check('経由地のすぐ先の曲がりは消さない', [0, 1, 2, 4], autoRoute.simplifyAutoPath(Object.keys(after), after, [1]).keep);
    check('壊れた位置を渡しても止まらない', slim.path.filter((id) => id !== 'auto:1:4'), autoRoute.simplifyAutoPath(back.path, g.nodes, [-1, 999]).path.filter((id) => id !== 'auto:1:4'));
}

console.log('\n== 古いつなぎ・通行止め・壊れた網 ==');
{
    const { nodes, edges, auto } = world();
    nodes.A = Object.assign({}, nodes.A, { x: 50, y: 60 }); // 作ったときから 30 動いた
    const g = autoRoute.buildRouteGraph(nodes, edges, auto);
    check('20 より動いた地点はつなぎを使わず足を下ろす', [1, false, true], [g.staleLinks, !!g.autoNodes['auto:1:d:A:0'], g.edges.some((x) => x.source === 'A' && x.target === 'auto:1:1')]);
}
{
    const { nodes, edges, auto } = world();
    edges[1] = Object.assign({}, edges[1], { closed: true }); // r1-r2 が通行止め
    const g = autoRoute.buildRouteGraph(nodes, edges, auto);
    check('道の線に通行止めのある階は網を使わない(今の線のまま)', [[], ['1'], 8, 0], [g.floors, g.fallbackFloors, g.edges.length, Object.keys(g.autoNodes).length]);
}
{
    const { nodes, edges } = world();
    const g = autoRoute.buildRouteGraph(nodes, edges, { 1: { v: 2, points: [], lines: [] }, 3: null });
    check('形の違う網は使わない', [[], 8], [g.floors, g.edges.length]);
}

console.log('\n== 扉・合成した出入口・入れない場所(段 33-5) ==');
{
    /*
     * 外: 網の点 0(0,0)—1(100,0)。部屋 P(0,20) は点 0 へ。入れない場所 N(100,40) は点 1 へ(noEntry)。
     *     外へ出る扉 Eo(100,10。接続 ID g1)と Eo2(0,-10。g2)は、公開の地図が合成した出入口(nodes に在る)。
     * 1F: 網の点 0(0,0)—1(100,0)—2(200,0)。扉 E1(0,-10。g1)は合成した出入口。部屋 R(200,30) は扉(200,10)から点 2 へ。
     *     名前の無い部屋の扉 Q1 は合成していない(links が持つので辺を足さない)
     * 別棟 bldg_m(廊下の無い棟。網の点 0): 外へ出る扉 Em(50,0。g2)→ 部屋 M1(50,30)→ 部屋どうしの扉 I1 → 部屋 M2(100,80)。
     *     接続 ID の無い外へ出る扉 Z9 は M2 だけにつながる
     */
    const nodes = {
        P: { type: 'room', floor: 'outside', x: 0, y: 20, name: 'P' },
        N: { type: 'room', floor: 'outside', x: 100, y: 40, name: 'N' },
        Eo: { type: 'entrance', floor: 'outside', x: 100, y: 10, transferGroupId: 'g1', door: true },
        Eo2: { type: 'entrance', floor: 'outside', x: 0, y: -10, transferGroupId: 'g2', door: true },
        E1: { type: 'entrance', floor: '1', x: 0, y: -10, transferGroupId: 'g1', door: true },
        R: { type: 'room', floor: '1', x: 200, y: 30, name: 'R' },
        Em: { type: 'entrance', floor: 'bldg_m', x: 50, y: 0, transferGroupId: 'g2', door: true },
        M1: { type: 'room', floor: 'bldg_m', x: 50, y: 30, name: 'M1' },
        M2: { type: 'room', floor: 'bldg_m', x: 100, y: 80, name: 'M2' },
    };
    const auto = {
        outside: {
            v: 2, points: [[0, 0], [100, 0]], lines: [[0, 1, 100]],
            links: { P: { at: [0, 20], via: [[null, null, 0]] }, N: { at: [100, 40], via: [[null, null, 1]] } },
            doors: [['Eo', 100, 10, 1, null, null, 'exit'], ['Eo2', 0, -10, 0, null, null, 'exit']],
            noEntry: ['N'],
        },
        1: {
            v: 2, points: [[0, 0], [100, 0], [200, 0]], lines: [[0, 1, 100], [1, 2, 100]],
            links: { R: { at: [200, 30], via: [[200, 10, 2]] }, E1: { at: [0, -40], via: [[null, null, 0]] } },
            doors: [['E1', 0, -10, 0, null, null, 'exit'], ['Q1', 200, 10, 2, 'R', null, 'room']],
        },
        bldg_m: {
            v: 2, points: [], lines: [], links: {},
            doors: [['Em', 50, 0, null, 'M1', null, 'exit'], ['I1', 100, 50, null, 'M1', 'M2', 'inter'], ['Z9', 150, 100, null, 'M2', null, 'exit']],
        },
    };
    const g = autoRoute.buildRouteGraph(nodes, [], auto);
    const d = new Dijkstra(g.nodes, g.edges, {});
    const pr = d.findRoute('P', 'R');
    check('外の部屋 → 1F の部屋は、合成した出入口どうし(同じ接続 ID)で乗り継ぐ', [true, 'P', 'R'],
        [!!pr && pr.indexOf('Eo') >= 0 && pr.indexOf('E1') === pr.indexOf('Eo') + 1, pr && pr[0], pr && pr[pr.length - 1]]);
    const pm = d.findRoute('P', 'M2');
    check('外 → 廊下の無い棟の奥の部屋は、外へ出る扉と部屋どうしの扉で着く(手前の部屋は通り抜けを許して)',
        [['Eo2', 'Em', 'M1', 'auto:bldg_m:x:I1', 'M2'], true], [pm ? pm.slice(-5) : null, d.roomPassThroughUsed]);
    check('廊下の無い棟(網の点 0)の網も使う', ['1', 'bldg_m', 'outside'], g.floors);
    check('合成した出入口は links も足を下ろす方も使わない(扉の点として網の点へだけ)', [false, false, 0],
        [Object.keys(g.autoNodes).some((id) => id.indexOf(':f:E1') >= 0), g.edges.some((e) => e.source === 'E1' && e.target === 'auto:1:0' && !e.autoPath), g.staleLinks]);
    check('合成していない部屋の扉は自動の点にしない・外へ出る扉と部屋どうしの扉はする', [false, true, true],
        [!!g.autoNodes['auto:1:x:Q1'], !!g.autoNodes['auto:bldg_m:x:I1'], !!g.autoNodes['auto:bldg_m:x:Z9']]);
    check('扉の辺の数(Eo・Eo2・E1 の網の点・Em と I1 と Z9 の両側)', 7, g.doorEdges);
    check('入れない場所を返す', ['N'], g.noEntry);
    const pn = d.findRoute('P', 'N');
    const pts = pn.map((id) => Object.assign({ id }, g.nodes[id], id === 'N' ? { noEntry: true } : {}));
    const drawn = view.routeLinePoints(pts);
    check('入れない場所の端は描かない(線は近い道で止める)・ほかの端は描く', [0, true], [drawn[drawn.length - 1].length, drawn[0].length > 0]);
    const noFlag = view.routeLinePoints(pn.map((id) => Object.assign({ id }, g.nodes[id])));
    check('印が無ければ今まで通り端まで描く', true, noFlag[noFlag.length - 1].length > 0);
}

console.log('== 線の長さ(2026-12-19): 1 未満の線も座標のまま数える(アプリの AutoRoute.kt と同じ) ==');
{
    const nodes = { P: { x: 0, y: 0, floor: '1', type: 'room', name: 'P' }, Q: { x: 30, y: 0, floor: '1', type: 'room', name: 'Q' } };
    /*
     * 上の道: 短い線(0.2)を 5 本はさむ。長さは 10 + 1 + 19 = 30。下の道: 途中で 1 だけ下がる 2 本の線(合わせて 31 くらい)。
     * 1 未満を 1 と数えると上の道が 34 になり、下の道を選んでしまう
     */
    const points = [[0, 0], [10, 0], [10.2, 0], [10.4, 0], [10.6, 0], [10.8, 0], [11, 0], [30, 0], [15, 4]];
    const lines = [[0, 1], [1, 2], [2, 3], [3, 4], [4, 5], [5, 6], [6, 7], [0, 8], [8, 7]].map((l) => l.concat([1]));
    const links = { P: { at: [0, 0], via: [[null, null, 0]] }, Q: { at: [30, 0], via: [[null, null, 7]] } };
    const g = autoRoute.buildRouteGraph(nodes, [], { 1: { v: 2, points, lines, links } });
    const off = g.edges.filter((x) => Math.abs(x.distance - Math.hypot(g.nodes[x.source].x - g.nodes[x.target].x, g.nodes[x.source].y - g.nodes[x.target].y)) > 1e-9);
    check('網の線の長さは、どれも座標どおり', [0, true], [off.length, g.edges.some((x) => x.distance > 0 && x.distance < 1)]);
    const path = new Dijkstra(g.nodes, g.edges, {}).findRoute('P', 'Q');
    check('短い線の多い道でも、本当に短い方を選ぶ', [true, false], [path.includes('auto:1:3'), path.includes('auto:1:8')]);
}

console.log(failures === 0 ? `\nすべて通過 (${count} 件)` : `\n${failures} 件の失敗 (${count} 件中)`);
process.exitCode = failures === 0 ? 0 : 1;
