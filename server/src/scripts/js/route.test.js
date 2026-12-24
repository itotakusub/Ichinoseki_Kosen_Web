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
    // いま出している経路と、その中の経由地の位置(段 66。通路の点の経由地に stop を付ける)
    currentRoutePath: null,
    routeViaIndexes: [],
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

console.log('\n== route: 「経由地を使う」の既定(段 67) ==');
{
    const saved = { value: null };
    const box = { KM_ROUTE_OPTIONS_KEY: 'k', window: { localStorage: { getItem: () => { if (saved.value === 'こわれた') throw new Error('x'); return saved.value; } } } };
    vm.createContext(box);
    vm.runInContext(extract('loadRouteOptions') + '\n;0;', box);
    const viaOf = (value) => { saved.value = value === null || value === 'こわれた' ? value : JSON.stringify(value); return box.loadRouteOptions().via; };
    check('初めて・読めないときは ON', [true, true], [viaOf(null), viaOf('こわれた')]);
    check('ほかの設定と一緒に覚えた OFF は使わない', true, viaOf({ rain: true, via: false }));
    check('自分で切り替えた値は残る', [false, true], [viaOf({ via: false, viaChosen: true }), viaOf({ via: true, viaChosen: true })]);
}

console.log('\n== route: 通路の点を経由地に(段 66。Beta) ==');
check('共有: 通路の点 1 つは via= にそのまま', 'via=r2~937~1044', viaBox.viaShareParam([{ id: 'r2~937~1044', poi: null }]));
check('共有: 2 つ以上なら通路の点には n を付けない', 'vias=nV,r2~937~1044,p7', viaBox.viaShareParam([{ id: 'V', poi: null }, { id: 'r2~937~1044', poi: null }, { id: 'X', poi: 7 }]));

// 経由地にした通路の点の印。いま出している経路のときだけ・通路の点だけ(部屋の経由地には付けない)
const stopPath = ['a', 'r1', 'goal'];
sandbox.currentRoutePath = stopPath;
sandbox.routeViaIndexes = [1];
check('経由地の通路の点に印が付く', [false, true, false], sandbox.routePathPoints(stopPath).map((q) => q.stop === true));
sandbox.routeViaIndexes = [0];
check('部屋の経由地には印を付けない', [false, false, false], sandbox.routePathPoints(stopPath).map((q) => q.stop === true));
sandbox.routeViaIndexes = [1];
check('ほかの経路(デバッグなど)には印を付けない', [false, false, false], sandbox.routePathPoints(stopPath.slice()).map((q) => q.stop === true));
sandbox.currentRoutePath = null;
sandbox.routeViaIndexes = [];

// 長さは案内と同じ順で測る(見取り図の網 → 今の網)。今の網だけで測っていて、道ノードの無い階では並べ直しが効いていなかった
const legBox = { autoDijkstra: { findRoute: (a, b) => (a + b === 'AB' ? ['A', 'n', 'B'] : null), lastPathCost: 30 }, dijkstra: { findRoute: (a, b) => (a + b === 'CD' ? ['C', 'D'] : null), lastPathCost: 7 } };
vm.createContext(legBox);
vm.runInContext(extract('bestLeg') + '\n;0;', legBox, { filename: 'app.js (leg)' });
check('2 点の長さ: 見取り図の網で引ければそれ', { path: ['A', 'n', 'B'], cost: 30 }, legBox.bestLeg('A', 'B'));
check('2 点の長さ: 網に無ければ今の網', { path: ['C', 'D'], cost: 7 }, legBox.bestLeg('C', 'D'));
check('2 点の長さ: どちらにも無ければ null', null, legBox.bestLeg('A', 'D'));
vm.runInContext('autoDijkstra = null;', legBox);
check('2 点の長さ: 網をまだ読んでいなくても止まらない', { path: ['C', 'D'], cost: 7 }, legBox.bestLeg('C', 'D'));

// 呼び名と、共有の形の往復
const netPoint = (floor, x, y) => ({ type: 'road', floor, x, y, name: '', autoPath: true });
const roadBox = {
    window: {}, routeEndPoi: null, nodesByFloor: new Map(),
    plainFloorLabel: (f) => (f === 'outside' ? '外' : f + 'F'), projectDisplayFor: () => null, poiDisplay: (q) => ({ name: q.name }), Dijkstra: sandbox.Dijkstra,
    graphData: { eventPois: [], nodes: {
        room: { type: 'room', floor: '2', x: 940, y: 1080, name: '準備室 3-202' }, far: { type: 'room', floor: '2', x: 700, y: 1044, name: '遠い部屋' },
        secret: { type: 'room', floor: '2', x: 937, y: 1050, name: '出さない部屋', hidden: true }, hall: { type: 'facility', floor: '2', x: 938, y: 1046, name: '3号棟' },
        old: { type: 'road', floor: '2', x: 500, y: 500, name: '' },
        'auto:2:7': netPoint('2', 936.5, 1044), 'auto:2:8': netPoint('2', 845.5, 1044), 'auto:2:9': netPoint('2', 1200, 200), 'auto:3:7': netPoint('3', 936.5, 1044),
    } },
};
const joined = (...list) => list.map((id) => ({ source: id, target: 'room' }));
roadBox.autoRouteGraph = { floors: ['2', '3'], autoNodes: Object.fromEntries(Object.entries(roadBox.graphData.nodes).filter(([id]) => id.startsWith('auto:'))), edges: joined('auto:2:7', 'auto:2:8', 'auto:2:9', 'auto:3:7') };
roadBox.nodesByFloor.set('2', Object.entries(roadBox.graphData.nodes).filter(([, n]) => n.floor === '2'));
vm.createContext(roadBox);
vm.runInContext(['autoPickPoints', 'roadNearbyName', 'roadStartLabel', 'getLabelForNode', 'routeNodeLabel', 'goalLabel', 'shareIdOf', 'roadPointFromShare'].map(extract).join('\n') + '\n;0;', roadBox, { filename: 'app.js (road)' });
const nodeOf = (id) => roadBox.graphData.nodes[id];
check('呼び名に近くの部屋を添える(建物の名前と出さない部屋は使わない)', '通路(2F・準備室 3-202 の近く)', roadBox.roadStartLabel(nodeOf('auto:2:7')));
check('近くに名前のある場所が無ければ階だけ', '通路(2F)', roadBox.roadStartLabel(nodeOf('auto:2:9')));
check('その階の地点がまだ無くても止まらない', '通路(3F)', roadBox.roadStartLabel(nodeOf('auto:3:7')));
check('経路の一行の名前も空にしない(「[2F] から出発」になっていた)', '通路(2F・準備室 3-202 の近く)', roadBox.getLabelForNode('auto:2:7', nodeOf('auto:2:7')));
check('部屋の名前は今までどおり', '[2F] 準備室 3-202', roadBox.getLabelForNode('room', nodeOf('room')));
check('通路の点に着いたときの名前(「この地点」ではない)', '通路(2F・準備室 3-202 の近く)', roadBox.goalLabel(nodeOf('auto:2:7')));
check('共有: 網の通路の点は番号でなく場所で', 'r2~937~1044', roadBox.shareIdOf('auto:2:7'));
check('共有: 部屋と、残っている道ノードは id のまま', ['room', 'old'], [roadBox.shareIdOf('room'), roadBox.shareIdOf('old')]);
check('共有を開く: 同じ場所の点に戻る', 'auto:2:7', roadBox.roadPointFromShare('r2~937~1044'));
check('共有を開く: 階が違えばその階の点', 'auto:3:7', roadBox.roadPointFromShare('r3~937~1044'));
check('共有を開く: 近くに点が無い・階が無い・形が違うなら空', ['', '', '', ''], ['r2~100~100', 'r5~937~1044', 'r2~937', 'nabc'].map((s) => roadBox.roadPointFromShare(s)));
check('共有を開く: 30 離れた点は選び、56 離れた点は選ばない(上限は 50)', ['auto:2:7', ''], ['r2~937~1074', 'r2~937~1100'].map((s) => roadBox.roadPointFromShare(s)));

// 共有を開く側(openSharedFocus の端と経由地)。地点の id は本物と同じ 16 進の字
Object.assign(roadBox.graphData.nodes, { a1: nodeOf('room'), b2: nodeOf('secret'), c3: nodeOf('hall'), d4: nodeOf('old') });
roadBox.graphData.eventPois = [{ id: 7, floor: '2', name: '屋台', anchorNodeId: 'a1' }, { id: 8, floor: '2', name: '片付いた屋台', anchorNodeId: 'gone' }];
vm.runInContext(['isRoutableNode', 'poiSearchLabel', 'sharedPlace', 'sharedStops'].map(extract).join('\n') + '\n;0;', roadBox, { filename: 'app.js (shared)' });
check('共有の端: 地点の id', { id: 'a1', label: '[2F] 準備室 3-202', poi: null }, roadBox.sharedPlace('a1', ''));
check('共有の端: 通路の点は今の網の点に直し、選んだときと同じ呼び名', { id: 'auto:2:7', label: '通路(2F・準備室 3-202 の近く)', poi: null }, roadBox.sharedPlace('r2~937~1044', ''));
check('共有の端: 一時地点の番号はつなぎ先の地点', { id: 'a1', label: '[2F] 屋台', poi: 7 }, roadBox.sharedPlace('', '7'));
check('共有の端: どちらも空なら null・今の地図に無ければ false', [null, false, false, false, false, false],
    [['', ''], ['e5', ''], ['b2', ''], ['r2~100~100', ''], ['', '99'], ['', '8']].map(([shared, poi]) => roadBox.sharedPlace(shared, poi)));
check('共有の経由地: 地点・通路の点・一時地点・地図に残っている道ノードを、送った順に通る', { ids: ['a1', 'auto:2:8', 'a1', 'd4'], pois: [null, null, 7, null], missing: 0 },
    ((r) => ({ ids: r.list.map((s) => s.id), pois: r.list.map((s) => s.poi), missing: r.missing }))(roadBox.sharedStops('na1,r2~846~1044,p7,nd4')));
check('共有の経由地: 今の地図に無い物・出さない地点・行き先にできない地点は外して数える', { ids: ['a1'], missing: 5 },
    ((r) => ({ ids: r.list.map((s) => s.id), missing: r.missing }))(roadBox.sharedStops('ne5,nb2,nc3,na1,r2~100~100,p99')));
// 網を作り直して番号が入れ替わり、点が少し動いても、同じ場所の点を選ぶ
roadBox.autoRouteGraph = { floors: ['2'], autoNodes: { 'auto:2:7': netPoint('2', 845, 1044), 'auto:2:3': netPoint('2', 938, 1043), 'auto:2:4': netPoint('2', 937, 1044) }, edges: joined('auto:2:7', 'auto:2:3') };
check('共有を開く: 網を作り直して番号が変わっても、同じ場所の点(線の無い点は選ばない)', 'auto:2:3', roadBox.roadPointFromShare('r2~937~1044'));

// 通路の点の詳しい情報のボタン。ON にした Beta の分だけを、場所の詳しい情報と同じ並びで
const cardBox = { on: [], viaBox: { checked: false }, savedRouteOptions: { via: false, rain: true }, done: [], escapeHtml: String, roadStartLabel: () => '通路(2F)' };
cardBox.kmBeta = (key) => cardBox.on.includes(key);
cardBox.viaActive = () => cardBox.savedRouteOptions.via === true;
['saveRouteOptions', 'syncViaField', 'updateRouteOptionsState', 'renderGlobalEdges'].forEach((name) => { cardBox[name] = () => cardBox.done.push(name); });
vm.createContext(cardBox);
vm.runInContext(['roadViaOn', 'roadStartHtml', 'turnOnViaWithRoads'].map(extract).join('\n') + '\n;0;', cardBox, { filename: 'app.js (card)' });
const picksOf = (...on) => { cardBox.on = on; return [...cardBox.roadStartHtml('auto:2:7', {}).matchAll(/data-km-pick="(\w+)" data-km-node="auto:2:7"/g)].map((m) => m[1]); };
check('通路の点のボタン: 「経由地を使う」が OFF なら経由地は出さない', [['end', 'start'], []], [picksOf('betaRoadGoal', 'betaRoadStart', 'betaRoadVia'), picksOf('betaRoadVia')]);
cardBox.done = [];
cardBox.turnOnViaWithRoads();
check('Beta「経由地にできるように」を ON にすると「経由地を使う」も ON(ほかの設定は残す)・保存・チェック・点の描き直し',
    [{ via: true, rain: true }, true, ['saveRouteOptions', 'syncViaField', 'updateRouteOptionsState', 'renderGlobalEdges']], [cardBox.savedRouteOptions, cardBox.viaBox.checked, cardBox.done]);
check('通路の点のボタン: 組み合わせごとの並び', [['end', 'start', 'via'], ['via'], ['start', 'via'], ['end']],
    [picksOf('betaRoadGoal', 'betaRoadStart', 'betaRoadVia'), picksOf('betaRoadVia'), picksOf('betaRoadStart', 'betaRoadVia'), picksOf('betaRoadGoal')]);
cardBox.done = [];
cardBox.turnOnViaWithRoads();
cardBox.savedRouteOptions = { via: false };
cardBox.on = [];
cardBox.turnOnViaWithRoads();
check('もう ON のとき・Beta を OFF にしたときは何もしない', [[], { via: false }], [cardBox.done, cardBox.savedRouteOptions]);

// 並べ直しは、行きと帰りを 1 回で済ませる。3 個からは画面が止まるので、先に一言を出す
const orderBox = { routeStartId: 0, routeEndId: 0, routeStartLabel: '', routeEndLabel: '', legs: 0, said: [], window: { setTimeout: (run) => run() } };
Object.assign(orderBox, { resolveNodeByLabel: () => '', moveViaInputToList: () => {}, rerouteAfterViaChange: () => {}, toast: (text) => { orderBox.said.push(text); return { remove: () => orderBox.said.push('消す') }; } });
orderBox.bestLeg = (a, b) => { orderBox.legs++; return { path: [a, b], cost: Math.abs(a - b) }; };
vm.createContext(orderBox);
vm.runInContext('var routeVias = [];\n' + extract('orderViasShortest') + '\n' + extract('optimizeVias') + '\n;0;', orderBox, { filename: 'app.js (order)' });
const reorder = (...xs) => { Object.assign(orderBox, { routeStartId: 1, routeEndId: 100, legs: 0, said: [], routeVias: xs.map((x) => ({ id: x })) }); orderBox.optimizeVias(); return orderBox.routeVias.map((s) => s.id); };
check('並べ直し: 8 個は近い順に・道を引くのは 44 回(行きと帰りを別に引くと 72 回)', [[10, 20, 30, 40, 50, 60, 70, 80], 44], [reorder(80, 20, 60, 40, 10, 70, 30, 50), orderBox.legs]);
check('並べ直し: 3 個から先に一言・2 個までは結果だけ', [['並べ直しています…', '消す', '近い順に並べ直しました'], ['近い順に並べ直しました']],
    [(reorder(30, 20, 10), orderBox.said), (reorder(20, 10), orderBox.said)]);

// 通路の点が入った共有は、アプリが受けない /index.php で渡す(アプリは通路の点を読めず、経由地を黙って外す)
const linkBox = { routeViaIndexes: [], routeViaStops: [], KM_VIA_SHARE_MAX: 20, currentRoutePath: ['a1', 'a2'], routeStartLabel: 'S', routeEndLabel: 'G', graphData: { nodes: {} }, routeNodeLabel: () => '', showRoomNotice: () => {}, links: [] };
linkBox.shareUrl = (link) => linkBox.links.push(link);
linkBox.routeShareQuery = () => linkBox.query;
vm.createContext(linkBox);
vm.runInContext(extract('shareRoute') + '\n;0;', linkBox, { filename: 'app.js (link)' });
['from=a1&to=a2', 'from=a1&to=a2&via=r2~937~1044', 'from=r2~1~1&to=a2'].forEach((query) => { linkBox.query = query; linkBox.shareRoute(); });
check('共有: 通路の点が入るときだけ /index.php', ['/?from=a1&to=a2', '/index.php?from=a1&to=a2&via=r2~937~1044', '/index.php?from=r2~1~1&to=a2'], linkBox.links);

// 網を読めなかった・まだ届いていないときは、「道が無い」と言わない
const lateBox = { autoPathsFailed: false, autoPathsLoad: null, dijkstra: { blockedByEvent: 2 }, graphData: { nodes: {} }, window: {} };
vm.createContext(lateBox);
vm.runInContext(extract('autoPathsProblem') + '\n' + extract('routeFailureMessage') + '\n;0;', lateBox, { filename: 'app.js (late)' });
const whyNot = (failed, load) => { Object.assign(lateBox, { autoPathsFailed: failed, autoPathsLoad: load }); return lateBox.routeFailureMessage('a', 'b').slice(0, 14); };
check('引けないわけ: 読めなかった・読み込み中・網はある', ['通路のデータを読めませんでした', '通路のデータを読み込んでいます', 'イベント中の通行止めにより、'].map((s) => s.slice(0, 14)),
    [whyNot(true, null), whyNot(false, {}), whyNot(false, null)]);

// 共有を開いて場所が見つからないとき。通路の点が入っていて網を読めなかったなら、そう言う(「今は案内していない」とは言わない)
const openBox = { said: [], ran: 0, problem: '', document: { querySelector: (q) => { const v = openBox.meta[q.slice(11, -2)]; return v === undefined ? null : { getAttribute: () => v }; } } };
Object.assign(openBox, { autoPathsProblem: () => openBox.problem, showRoomNotice: (text) => openBox.said.push(text), syncViaField: () => {}, renderViaList: () => {}, kmBeta: () => openBox.multi === true, routeVias: [], runRoute: () => { openBox.ran++; }, graphData: { nodes: {} } });
openBox.sharedPlace = (shared, poi) => (shared ? (shared === 'gone' || (/^r/.test(shared) && openBox.problem) ? false : { id: shared, label: shared, poi: null }) : poi ? false : null);
openBox.sharedStops = (text) => { const list = text.split(',').map((s) => ({ id: s })).filter((s) => !(/^r/.test(s.id) && openBox.problem) && s.id !== 'ngone'); return { list, missing: text.split(',').length - list.length }; };
vm.createContext(openBox);
vm.runInContext(extract('moveViaInputToList') + '\n' + extract('openSharedFocus') + '\n;0;', openBox, { filename: 'app.js (open)' });
const opened = (problem, from, to, via, vias) => {
    Object.assign(openBox, { problem, said: [], ran: 0, routeVias: [], routeViaId: null });
    openBox.meta = Object.fromEntries(Object.entries({ from, to, via, vias }).filter(([, v]) => v).map(([k, v]) => ['km-focus-' + k, v]));
    openBox.openSharedFocus();
    return [openBox.said.map((s) => s.slice(0, 12)).join(), openBox.ran];
};
const lateText = '通路のデータを読めませんでした。ページを読み込み直してください。';
check('共有を開く: 全部見つかれば何も言わずに引く', [['', 1], ['', 1], ['', 1]], [opened('', 'a', 'b'), opened('', 'r1', 'b', 'r2'), opened('', 'a', 'b', '', 'na,r2')]);
check('共有を開く: 無くなった場所は「今は案内していません」', ['共有された経路の場所は', '共有された経由地は、今', '共有された経由地のうち'].map((s) => s.slice(0, 11)),
    [opened(lateText, 'a', 'gone'), opened(lateText, 'a', 'b', 'gone'), opened(lateText, 'a', 'b', '', 'na,ngone')].map((r) => r[0].slice(0, 11)));
check('共有を開く: 通路の点が網を読めないせいで見つからないなら、そう言う(端・経由地・いくつもの経由地)', [[lateText.slice(0, 12), 0], [lateText.slice(0, 12), 1], [lateText.slice(0, 12), 1]],
    [opened(lateText, 'r1', 'b'), opened(lateText, 'a', 'b', 'r2'), opened(lateText, 'a', 'b', '', 'na,r2')]);

// 経由地が 1 つの共有(段 67)。一覧の形(既定)なら一覧へ移す。1 つの形のままだと、経由地を通るのに経路の節に出ず、× で外せない
const viaPlaces = (multi) => { openBox.multi = multi; opened('', 'a', 'b', 'v'); openBox.multi = false; return [openBox.routeVias.map((s) => s.id), openBox.routeViaId]; };
check('共有を開く: 経由地 1 つも、「経由地を無制限に」が ON なら一覧へ・OFF なら 1 つの形のまま', [[['v'], null], [[], 'v']], [viaPlaces(true), viaPlaces(false)]);
// 区間は経路の中の位置を持つ(引き返すと同じ地点が 2 度出るので、id から探さない)
const indexed = sandbox.buildRouteSteps(['a', 'r1', 's1', 's2', 's3', 'r3', 'goal']);
check('区間は経路の中の位置を持つ', [2, 6], indexed.map((s) => s.index));

// 経路の共有は網を待ってから開く。止まったままなら見切り、待つ間に自分で選んだ人の経路は上書きしない
(async () => {
    const openWith = async ({ load, timeUp, chosen }) => {
        const box = { focusShareDone: false, routeStartId: null, routeEndId: null, autoPathsLoad: load, log: [], Promise, document: { querySelector: () => ({}) } };
        box.window = { setTimeout: (run) => { if (timeUp) run(); } };
        box.showRoomNotice = (text) => { box.log.push(text); return { remove: () => box.log.push('消す') }; };
        box.openSharedFocus = () => box.log.push('開く');
        vm.createContext(box);
        vm.runInContext(extract('focusFromUrl') + '\n;0;', box, { filename: 'app.js (focus)' });
        box.focusFromUrl();
        box.focusFromUrl();
        if (chosen) box.routeEndId = 'a1';
        await new Promise((resolve) => setImmediate(resolve));
        return box.log;
    };
    const waiting = '共有された経路を読み込んでいます…';
    const never = new Promise(() => {});
    check('共有を開く: 網が無い・もう読めているなら待たない(2 回呼んでも 1 回)', ['開く'], await openWith({ load: null }));
    check('共有を開く: 網を待ち、届いたら知らせを消して開く', [waiting, '消す', '開く'], await openWith({ load: Promise.resolve() }));
    check('共有を開く: 届かないうちは開かない', [waiting], await openWith({ load: never }));
    check('共有を開く: 止まったままなら見切って開く', [waiting, '消す', '開く'], await openWith({ load: never, timeUp: true }));
    check('共有を開く: 待つ間に自分で場所を選んだら上書きしない', [waiting, '消す'], await openWith({ load: Promise.resolve(), chosen: true }));

    console.log('');
    console.log(failures === 0 ? `すべて通過 (${count} 件)` : `${failures} 件 失敗 (${count} 件中)`);
    process.exit(failures === 0 ? 0 : 1);
})();
