/*
 * ルート案内の帯(2026-09-25)。**経路を「目指す所」の列にする**処理を確かめる。
 *
 *   node src/scripts/js/route.test.js
 *
 * building.test.js と同じやり方で、`app.js` から**関数の本文だけを取り出して**走らせる。
 */
'use strict';

const fs = require('fs');
const path = require('path');
const vm = require('vm');

const appJs = fs.readFileSync(path.join(__dirname, '..', '..', 'Main', 'app.js'), 'utf8');

function extract(name) {
    const match = appJs.match(new RegExp('function ' + name + '\\([\\s\\S]*?\\n    \\}'));
    if (!match) {
        console.log(`  ${name} を app.js から取り出せませんでした。`);
        process.exit(1);
    }
    return match[0];
}

const sandbox = {
    graphData: { nodes: {} },
    // 入れない場所(段 33-5。app.js の rebuildAutoDijkstra が網の noEntry から作る)。ここでは空
    autoNoEntry: new Set(),
    // 本物(dijkstra.js)と同じ決め方。ここでは名前だけ見れば足りる
    Dijkstra: { isElevator: (node) => /エレベーター|elevator/i.test(String(node.name || '')) },
    // 描く階(段 8-2。建物の中の出入口で着いたとき)は route-view.js の routeNodeFloors
    window: { KmRouteView: require(path.join(__dirname, '..', '..', 'Main', 'route-view.js')) },
};
vm.createContext(sandbox);
vm.runInContext(
    extract('routePathPoints') + '\n' + extract('routeFloorsOf') + '\n' + extract('buildRouteSteps') + '\n' + extract('routeNodeLabel') + '\n;0;',
    sandbox,
    { filename: 'app.js (route)' }
);

let failures = 0;
let count = 0;

function check(label, expected, actual) {
    count++;
    if (JSON.stringify(expected) !== JSON.stringify(actual)) {
        failures++;
        console.log(`  ${label.padEnd(40)} FAIL  (期待 ${JSON.stringify(expected)} / 実際 ${JSON.stringify(actual)})`);
        return;
    }
    console.log(`  ${label.padEnd(40)} PASS`);
}

console.log('\n== route: 目指す所の列 ==');

sandbox.graphData = {
    nodes: {
        a: { floor: '1', type: 'room', name: 'サーバー室' },
        r1: { floor: '1', type: 'road', name: '' },
        s1: { floor: '1', type: 'stairs', name: 'A階段 1F' },
        s2: { floor: '2', type: 'stairs', name: 'A階段 2F' },
        s3: { floor: '3', type: 'stairs', name: 'A階段 3F' },
        r3: { floor: '3', type: 'road', name: '' },
        goal: { floor: '3', type: 'room', name: '専-301' },
        e1: { floor: '1', type: 'entrance', name: '' },
        eo: { floor: 'outside', type: 'entrance', name: '' },
        lib: { floor: 'outside', type: 'facility', name: '図書館' },
        ev: { floor: '1', type: 'stairs', name: 'エレベーター' },
        st: { floor: '1', type: 'stairs', name: '' },
    },
};

const up = sandbox.buildRouteSteps(['a', 'r1', 's1', 's2', 's3', 'r3', 'goal']);
check('続けて上る階段は 1 つにまとめる', 2, up.length);
check('最初は 1F の階段', ['s1', 'transfer', '1', '3'], [up[0].nodeId, up[0].kind, up[0].floor, up[0].nextFloor]);
check('最後は目的地', ['goal', 'goal', '3'], [up[1].nodeId, up[1].kind, up[1].floor]);

const same = sandbox.buildRouteSteps(['a', 'r1', 's1']);
check('同じ階なら目的地だけ', [['s1', 'goal']], same.map(s => [s.nodeId, s.kind]));

const out = sandbox.buildRouteSteps(['a', 'e1', 'eo', 'lib']);
check('出入口で外へ', [['e1', 'transfer', 'outside'], ['lib', 'goal', undefined]],
    out.map(s => [s.nodeId, s.kind, s.nextFloor]));

// 2F で降りて廊下を歩いてから、別の階段で 3F へ —— **まとめてはいけない**(2F で一度着く)
sandbox.graphData.nodes.r2 = { floor: '2', type: 'road', name: '' };
sandbox.graphData.nodes.b2 = { floor: '2', type: 'stairs', name: 'B階段 2F' };
sandbox.graphData.nodes.b3 = { floor: '3', type: 'stairs', name: 'B階段 3F' };
const walk = sandbox.buildRouteSteps(['s1', 's2', 'r2', 'b2', 'b3', 'goal']);
check('途中で歩くなら階ごとに分ける', [['s1', '2'], ['b2', '3'], ['goal', undefined]],
    walk.map(s => [s.nodeId, s.nextFloor]));

check('空の経路は空', [], sandbox.buildRouteSteps([]));

// 段 8-2(2号棟): 建物の中の出入口で着いたら、外へ出る区間を作らない(到着は建物の名前・中の出入口の階)
sandbox.graphData.nodes.b2in = { floor: '1', type: 'entrance', name: '' };
sandbox.graphData.nodes.bldg2 = { floor: 'outside', type: 'facility', name: '2号棟' };
check('中の出入口で着いたら外へ出る区間を作らない', [['bldg2', 'goal', '1']], sandbox.buildRouteSteps(['a', 'r1', 'b2in', 'bldg2']).map(s => [s.nodeId, s.kind, s.floor]));

console.log('\n== route: 呼び名 ==');
check('名前があればそのまま', 'サーバー室', sandbox.routeNodeLabel(sandbox.graphData.nodes.a));
check('名前の無い出入口', '出入口', sandbox.routeNodeLabel(sandbox.graphData.nodes.e1));
check('名前の無い階段', '階段', sandbox.routeNodeLabel(sandbox.graphData.nodes.st));
check('エレベーターはエレベーター', 'エレベーター', sandbox.routeNodeLabel(sandbox.graphData.nodes.ev));
check('分からないもの', 'この地点', sandbox.routeNodeLabel({ type: 'road', name: '' }));

console.log('\n== route: 区間は見ている階で進む(段 9-1。「位置の更新」の代わり) ==');
// 外 → 1F → 2F → 外 の経路(同じ階が 2 度出る)。区間 = 外(1F の出入口へ)・1F(階段へ)・2F(渡り廊下へ)・外(目的地へ)
const legs = { window: { currentFloor: 'outside' } };
vm.createContext(legs);
vm.runInContext('var currentRoutePath = ["p"]; var routeStepIndex = 0; var routeSteps = [{floor:"outside"},{floor:"1"},{floor:"2"},{floor:"outside"}];\n'
    + extract('syncRouteStepToFloor') + '\n;0;', legs, { filename: 'app.js (sync)' });
const moveTo = (floor) => { legs.window.currentFloor = floor; const changed = legs.syncRouteStepToFloor(); return [changed, vm.runInContext('routeStepIndex', legs)]; };
check('同じ階のままなら変えない', [false, 0], moveTo('outside'));
check('1F を開くと 1F の区間へ', [true, 1], moveTo('1'));
check('2F を開くと 2F の区間へ', [true, 2], moveTo('2'));
check('外へ戻ると、いまより後の外の区間へ', [true, 3], moveTo('outside'));
check('前の階へ戻ると、その階の最初の区間へ', [true, 1], moveTo('1'));
check('経路に無い階では変えない', [false, 1], moveTo('5'));
vm.runInContext('currentRoutePath = null;', legs);
check('経路が無ければ何もしない', [false, 1], moveTo('2'));

console.log('\n== route: 経由地(段 9-3。Beta) ==');
// findRoute は本物の代わりに決まった道を返す(つなぎ方だけを見る)
const roads = {
    'S>V': ['S', 'a', 'V'],
    'V>G': ['V', 'b', 'c', 'G'],
    'S>G': ['S', 'x', 'G'],
    'V>S': ['V', 'a', 'S'],
};
roads['V>W'] = ['V', 'd', 'W'];
roads['W>G'] = ['W', 'e', 'G'];
roads['W>X'] = ['W', 'X'];
roads['X>G'] = ['X', 'f', 'G'];
const viaBox = { dijkstra: { findRoute: (from, to) => roads[from + '>' + to] || null } };
vm.createContext(viaBox);
vm.runInContext(extract('routeThrough') + '\n' + extract('viaShareParam') + '\n' + extract('orderViasShortest') + '\n;0;', viaBox, { filename: 'app.js (via)' });
check('経由地なしは findRoute のまま', { path: ['S', 'x', 'G'], viaIndexes: [] }, viaBox.routeThrough('S', [], 'G'));
check('経由地ありは 2 本をつなぐ(経由地は 1 つ)', { path: ['S', 'a', 'V', 'b', 'c', 'G'], viaIndexes: [2] }, viaBox.routeThrough('S', ['V'], 'G'));
check('片方が引けなければ null', null, viaBox.routeThrough('S', ['V'], 'Z'));
check('引き返す経路もそのままつなぐ', { path: ['S', 'a', 'V', 'a', 'S'], viaIndexes: [2] }, viaBox.routeThrough('S', ['V'], 'S'));

console.log('\n== route: 経由地を無制限に(段 23-2。Beta) ==');
check('経由地 3 つを区間ごとにつなぐ(つなぎ目は 1 つ)', { path: ['S', 'a', 'V', 'd', 'W', 'X', 'f', 'G'], viaIndexes: [2, 4, 5] }, viaBox.routeThrough('S', ['V', 'W', 'X'], 'G'));
check('途中の 1 区間でも切れていれば null', null, viaBox.routeThrough('S', ['V', 'X'], 'G'));
check('共有: 経由地 1 つは今までの via=', 'via=V', viaBox.viaShareParam([{ id: 'V', poi: null }]));
check('共有: 一時地点 1 つは今までの viaPoi=', 'viaPoi=7', viaBox.viaShareParam([{ id: 'V', poi: 7 }]));
check('共有: 2 つ以上は vias= に通る順(地点は n・一時地点は p)', 'vias=nV,p7,nW', viaBox.viaShareParam([{ id: 'V', poi: null }, { id: 'X', poi: 7 }, { id: 'W', poi: null }]));
check('共有: 経由地なしは空', '', viaBox.viaShareParam([]));
// 並べ直し: 点の番号 0 = 出発地、1〜n = 経由地、n + 1 = 目的地。一直線(座標)の上の長さで、答えが 1 つに決まる形
const lineCost = (xs) => (a, b) => Math.abs(xs[a] - xs[b]);
check('並べ直し: 今の順が最短ならそのまま', [0, 1, 2], viaBox.orderViasShortest(3, lineCost([0, 1, 2, 3, 4])));
check('並べ直し: 全部の順を試して最短(出発地と目的地は動かさない)', [2, 0, 1], viaBox.orderViasShortest(3, lineCost([0, 2, 3, 1, 4])));
check('並べ直し: 経由地 1 つ・0 は何もしない', [[0], []], [viaBox.orderViasShortest(1, lineCost([0, 1, 2])), viaBox.orderViasShortest(0, lineCost([0, 1]))]);
check('並べ直し: 道が無い区間は使わない', [1, 0], viaBox.orderViasShortest(2, (a, b) => ((a === 0 && b === 1) ? Infinity : Math.abs([0, 1, 2, 3][a] - [0, 1, 2, 3][b]))));
// 9 個から(近い順 + 2-opt): 逆順に並べた 12 個を一直線の上で正しい順へ
const many = [0].concat(Array.from({ length: 12 }, (_, i) => 12 - i), [13]);
check('並べ直し: 12 個(近い順 + 2-opt)も一直線なら正しい順', Array.from({ length: 12 }, (_, i) => 11 - i), viaBox.orderViasShortest(12, lineCost(many)));
// ばらばらに並べた 10 個(近い順 + 2-opt)。一直線の上なので、最短は出発地 0 から目的地 11 までの 11
const scattered = [0, 7, 2, 9, 4, 1, 8, 3, 6, 5, 10, 11];
const scatteredCost = lineCost(scattered);
const lengthOf = (order) => { let sum = 0; let prev = 0; order.forEach((v) => { sum += scatteredCost(prev, v + 1); prev = v + 1; }); return sum + scatteredCost(prev, 11); };
const scatteredOrder = viaBox.orderViasShortest(10, scatteredCost);
check('並べ直し: 10 個でも全部の経由地を 1 回ずつ通る', Array.from({ length: 10 }, (_, i) => i), scatteredOrder.slice().sort((a, b) => a - b));
check('並べ直し: 10 個は今の順より短い(一直線なら最短の 11)', true, lengthOf(scatteredOrder) <= lengthOf(Array.from({ length: 10 }, (_, i) => i)) && lengthOf(scatteredOrder) === 11);

// 区間は経路の中の位置を持つ(引き返すと同じ地点が 2 度出るので、id から探さない)
const indexed = sandbox.buildRouteSteps(['a', 'r1', 's1', 's2', 's3', 'r3', 'goal']);
check('区間は経路の中の位置を持つ', [2, 6], indexed.map((s) => s.index));

console.log('');
if (failures === 0) {
    console.log(`すべて通過 (${count} 件)`);
    process.exit(0);
}
console.log(`${failures} 件 失敗 (${count} 件中)`);
process.exit(1);
