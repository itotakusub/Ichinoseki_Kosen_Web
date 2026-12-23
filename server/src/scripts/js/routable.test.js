/*
 * 出発地・目的地に選べる地点の判定。**node で走らせる**。
 *
 *   node src/scripts/js/routable.test.js
 *
 * `app.js` は Leaflet と DOM を要求するので丸ごとは読めない。
 * 判定の関数だけを切り出して読み、**同じ本文**を確かめる ——
 * 写しを置くと、片方だけ直したときに気づけない。
 */
'use strict';

const fs = require('fs');
const path = require('path');
const vm = require('vm');

const appJs = fs.readFileSync(
    path.join(__dirname, '..', '..', 'Main', 'app.js'),
    'utf8'
);

/*
 * `function isRoutableNode(node) { … }` をそのまま取り出す。
 * **見つからなければ失敗にする** —— 名前を変えたのに検査だけ通る、を作らない。
 */
const match = appJs.match(/function isRoutableNode\(node\) \{[\s\S]*?\n    \}/);
if (!match) {
    console.log('  isRoutableNode を app.js から取り出せませんでした。');
    process.exit(1);
}

const sandbox = {};
vm.createContext(sandbox);
const isRoutableNode = vm.runInContext(
    match[0] + '\n;isRoutableNode;',
    sandbox,
    { filename: 'app.js (isRoutableNode)' }
);

let failures = 0;
let count = 0;

function check(label, expected, actual) {
    count++;
    if (expected !== actual) {
        failures++;
        console.log(`  ${label.padEnd(44)} FAIL  (期待 ${expected} / 実際 ${actual})`);
        return;
    }
    console.log(`  ${label.padEnd(44)} PASS`);
}

function heading(text) {
    console.log(`\n== ${text} ==`);
}

const node = (over) => Object.assign({ type: 'room', floor: '1', name: '第二実習室' }, over);

heading('routable: 人が行ける場所だけ');
check('部屋は選べる', true, isRoutableNode(node()));
// イベント中に出さない地点(2026-10-14。lib/map-events.php の km_map_event_hidden)
check('イベントで出さない部屋は選べない', false, isRoutableNode(node({ hidden: true })));
check('階段も選べる', true, isRoutableNode(node({ type: 'stairs', name: '中央階段' })));
check('出入口も選べる', true, isRoutableNode(node({ type: 'entrance', name: '正面玄関' })));
check('通路の点は選べない', false, isRoutableNode(node({ type: 'road', name: '' })));
check('壁は選べない', false, isRoutableNode(node({ type: 'wall', name: '壁' })));
check('ルーターは選べない', false, isRoutableNode(node({ type: 'wifi_router', name: 'AP-1' })));
check('名前が無ければ選べない', false, isRoutableNode(node({ name: '  ' })));
check('null は選べない', false, isRoutableNode(null));

heading('routable: 建物名は屋外だけ');
/*
 * **1〜5F の建物名は行き先にできない**(2026-09-03、利用者の指示)。
 * 「その建物のどこか」でしかなく、屋内の階では**どこへ向かえばよいか決められない**。
 * 屋外図では建物そのものが行き先になりうるので、そちらは残す。
 */
check('1F の建物名は選べない', false, isRoutableNode(node({ type: 'facility', floor: '1', name: '管理棟' })));
check('5F の建物名も選べない', false, isRoutableNode(node({ type: 'facility', floor: '5', name: '管理棟' })));
check('屋外の建物名は選べる', true, isRoutableNode(node({ type: 'facility', floor: 'outside', name: '管理棟' })));
// 階は文字列で来る。数値で来ても取り違えない
check('階が数値でも同じに扱う', false, isRoutableNode(node({ type: 'facility', floor: 1, name: '管理棟' })));
check('屋外の部屋は今までどおり', true, isRoutableNode(node({ floor: 'outside' })));

/*
 * 出発地だけは通路の点も(2026-11-24、段 20。Beta「通路の点を出して、出発地にできるようにする」)。
 * isStartableNode も app.js から同じ本文で取り出し、kmBeta を差し替えて試す
 */
const startMatch = appJs.match(/function isStartableNode\(node\) \{[\s\S]*?\n    \}/);
if (!startMatch) {
    console.log('  isStartableNode を app.js から取り出せませんでした。');
    process.exit(1);
}
const startSandbox = { isRoutableNode: isRoutableNode, betaOn: false };
startSandbox.kmBeta = (key) => key === 'betaRoadStart' && startSandbox.betaOn;
vm.createContext(startSandbox);
const isStartableNode = vm.runInContext(startMatch[0] + '\n;isStartableNode;', startSandbox, { filename: 'app.js (isStartableNode)' });
check('通路の点は行き先の一覧(isRoutableNode)には入らない(Beta でも)', false, isRoutableNode(node({ type: 'road', name: '' })));
check('Beta が OFF なら通路の点は出発地にもできない', false, isStartableNode(node({ type: 'road', name: '' })));
startSandbox.betaOn = true;
check('Beta が ON なら通路の点を出発地にできる', true, isStartableNode(node({ type: 'road', name: '' })));
check('隠した通路の点は Beta でも出発地にしない', false, isStartableNode(node({ type: 'road', name: '', hidden: true })));
check('壁は Beta でも出発地にしない', false, isStartableNode(node({ type: 'wall', name: '' })));
check('部屋は今までどおり出発地にできる', true, isStartableNode(node({})));

/*
 * 目的地にも通路の点を(2026-11-25。Beta「通路の点を出して、目的地にできるようにする」)。出発地の Beta とは別の鍵
 */
const goalMatch = appJs.match(/function isGoalableNode\(node\) \{[\s\S]*?\n    \}/);
if (!goalMatch) {
    console.log('  isGoalableNode を app.js から取り出せませんでした。');
    process.exit(1);
}
const goalSandbox = { isRoutableNode: isRoutableNode, on: {} };
goalSandbox.kmBeta = (key) => goalSandbox.on[key] === true;
vm.createContext(goalSandbox);
const isGoalableNode = vm.runInContext(goalMatch[0] + '\n;isGoalableNode;', goalSandbox, { filename: 'app.js (isGoalableNode)' });
check('Beta が OFF なら通路の点は目的地にできない', false, isGoalableNode(node({ type: 'road', name: '' })));
goalSandbox.on = { betaRoadStart: true };
check('出発地の Beta だけでは、通路の点を目的地にしない', false, isGoalableNode(node({ type: 'road', name: '' })));
goalSandbox.on = { betaRoadGoal: true };
check('目的地の Beta が ON なら通路の点を目的地にできる', true, isGoalableNode(node({ type: 'road', name: '' })));
check('隠した通路の点は Beta でも目的地にしない', false, isGoalableNode(node({ type: 'road', name: '', hidden: true })));
check('壁は Beta でも目的地にしない', false, isGoalableNode(node({ type: 'wall', name: '' })));
check('部屋は今までどおり目的地にできる', true, isGoalableNode(node({})));
startSandbox.betaOn = false;
check('目的地の Beta だけでは、通路の点を出発地にしない', false, isStartableNode(node({ type: 'road', name: '' })));

/*
 * 経由地にも通路の点を(2026-12-23、段 66。Beta「通路の点を出して、経由地にできるようにする」)。これも別の鍵
 */
const viaMatch = appJs.match(/function isViaableNode\(node\) \{[\s\S]*?\n    \}/);
if (!viaMatch) {
    console.log('  isViaableNode を app.js から取り出せませんでした。');
    process.exit(1);
}
const viaSandbox = { isRoutableNode: isRoutableNode, on: {} };
viaSandbox.kmBeta = (key) => viaSandbox.on[key] === true;
vm.createContext(viaSandbox);
const isViaableNode = vm.runInContext(viaMatch[0] + '\n;isViaableNode;', viaSandbox, { filename: 'app.js (isViaableNode)' });
check('Beta が OFF なら通路の点は経由地にできない', false, isViaableNode(node({ type: 'road', name: '' })));
viaSandbox.on = { betaRoadStart: true, betaRoadGoal: true };
check('出発地・目的地の Beta だけでは、通路の点を経由地にしない', false, isViaableNode(node({ type: 'road', name: '' })));
viaSandbox.on = { betaRoadVia: true };
check('経由地の Beta が ON なら通路の点を経由地にできる', true, isViaableNode(node({ type: 'road', name: '' })));
check('隠した通路の点は Beta でも経由地にしない', false, isViaableNode(node({ type: 'road', name: '', hidden: true })));
check('壁は Beta でも経由地にしない', false, isViaableNode(node({ type: 'wall', name: '' })));
check('部屋は今までどおり経由地にできる', true, isViaableNode(node({})));
check('中の階の建物名は今までどおり経由地にしない', false, isViaableNode(node({ type: 'facility', floor: '1', name: '管理棟' })));

/*
 * Beta で出す網の点(段 58。2026-12-23)。段 28 で道ノードを消したので、通路の網の本体の点を出す。
 * autoPickPoints も app.js から同じ本文で取り出す
 */
heading('Beta の通路の点: 網の本体の点だけ');
const pickMatch = appJs.match(/function autoPickPoints\(graph, floor\) \{[\s\S]*?\n    \}/);
if (!pickMatch) {
    console.log('  autoPickPoints を app.js から取り出せませんでした。');
    process.exit(1);
}
const pickSandbox = {};
vm.createContext(pickSandbox);
const autoPickPoints = vm.runInContext(pickMatch[0] + '\n;autoPickPoints;', pickSandbox, { filename: 'app.js (autoPickPoints)' });
const autoNode = (floor, over) => Object.assign({ type: 'road', floor, x: 10, y: 20, name: '', autoPath: true }, over);
const graph = {
    floors: ['1', 'outside'],
    fallbackFloors: ['2'],
    autoNodes: {
        'auto:1:0': autoNode('1'),
        'auto:1:1': autoNode('1'),
        'auto:1:f:abc': autoNode('1'),
        'auto:1:d:abc:0': autoNode('1', { door: true }),
        'auto:1:c:abc:0:0': autoNode('1', { anteroom: true }),
        'auto:1:x:door1': autoNode('1', { door: true }),
        'auto:outside:0': autoNode('outside'),
        'auto:2:0': autoNode('2'),
        // どの線にもつながっていない点(網を整えたときに残る。段 66)
        'auto:1:2': autoNode('1'),
    },
    edges: [
        { source: 'auto:1:0', target: 'auto:1:1' }, { source: 'auto:1:1', target: 'auto:1:f:abc' }, { source: 'auto:1:d:abc:0', target: 'auto:1:c:abc:0:0' },
        { source: 'room', target: 'auto:outside:0' }, { source: 'auto:2:0', target: 'auto:1:x:door1' },
    ],
};
const ids = (list) => list.map(([id]) => id).join(',');
check('1F は本体の点だけ(扉・足・前室は出さない)', 'auto:1:0,auto:1:1', ids(autoPickPoints(graph, '1')));
check('線の無い点は出さない(押しても経路が引けない。段 66)', false, autoPickPoints(graph, '1').some(([id]) => id === 'auto:1:2'));
check('線の一覧が無ければ何も出さない(止まらない)', '', ids(autoPickPoints(Object.assign({}, graph, { edges: undefined }), '1')));
check('外も同じ', 'auto:outside:0', ids(autoPickPoints(graph, 'outside')));
check('階が数値でも同じに扱う', 'auto:1:0,auto:1:1', ids(autoPickPoints(graph, 1)));
check('通行止めで網を外した階は出さない', '', ids(autoPickPoints(graph, '2')));
check('網の無い階は出さない', '', ids(autoPickPoints(graph, '3')));
check('網がまだ無ければ出さない', '', ids(autoPickPoints(null, '1')));
check('点は網の点そのもの(種類は通路)', 'road', autoPickPoints(graph, '1')[0][1].type);
startSandbox.betaOn = true;
check('網の点は Beta が ON なら出発地にできる', true, isStartableNode(graph.autoNodes['auto:1:0']));
goalSandbox.on = { betaRoadGoal: true };
check('網の点は Beta が ON なら目的地にできる', true, isGoalableNode(graph.autoNodes['auto:1:0']));
check('網の点は Beta が ON なら経由地にできる(段 66)', true, isViaableNode(graph.autoNodes['auto:1:0']));
check('網の点は行き先の一覧には入らない', false, isRoutableNode(graph.autoNodes['auto:1:0']));

console.log('');
if (failures === 0) {
    console.log(`すべて通過 (${count} 件)`);
    process.exit(0);
}
console.log(`${failures} 件 失敗 (${count} 件中)`);
process.exit(1);
