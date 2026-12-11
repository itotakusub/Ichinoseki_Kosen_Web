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

console.log('');
if (failures === 0) {
    console.log(`すべて通過 (${count} 件)`);
    process.exit(0);
}
console.log(`${failures} 件 失敗 (${count} 件中)`);
process.exit(1);
