/*
 * 経路探索の検査。**node で走らせる**。
 *
 *   node src/scripts/js/dijkstra.test.js
 *
 * ここで見るのは**通れないものを通らないこと**。
 * 地図の上では線が引かれているので、目で見ても「通れる線」と区別が付かない ——
 * 案内が壁を抜けても、経路としては一応もっともらしく見えてしまう。
 */
'use strict';

const fs = require('fs');
const path = require('path');
const vm = require('vm');

const sandbox = {};
vm.createContext(sandbox);
/*
 * **末尾に名前を置いて受け取る。** `class` の宣言は字句束縛で、
 * `sandbox` のプロパティにはならない —— そのままだと
 * 「読み込めたのに undefined」になり、原因が分かりにくい。
 */
const Dijkstra = vm.runInContext(
    fs.readFileSync(path.join(__dirname, '..', '..', 'Main', 'dijkstra.js'), 'utf8') + '\n;Dijkstra;',
    sandbox,
    { filename: 'dijkstra.js' }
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

function heading(text) {
    console.log(`\n== ${text} ==`);
}

const nodes = { a: {}, b: {}, c: {} };
/** a→b が近道、a→c→b が回り道。近道に印を付けて試す。 */
function graph(shortcut) {
    return new Dijkstra(nodes, [
        Object.assign({ source: 'a', target: 'b', distance: 1 }, shortcut),
        { source: 'a', target: 'c', distance: 5 },
        { source: 'c', target: 'b', distance: 5 },
    ]);
}

heading('dijkstra: 壁は通れない');
/*
 * 壁のノードを持つようになった(2026-09-03)ので、壁を繋ぐ線もエッジとして届く。
 * **弾かないと案内が壁を通り抜ける。**
 */
check('印が無ければ近道を通る', ['a', 'b'], graph({}).findShortestPath('a', 'b'));
check('壁なら回り込む', ['a', 'c', 'b'], graph({ wall: true }).findShortestPath('a', 'b'));
check(
    '壁しか無ければ経路なし',
    null,
    new Dijkstra(nodes, [{ source: 'a', target: 'b', distance: 1, wall: true }]).findShortestPath('a', 'b')
);

heading('dijkstra: 壁を通行止めと数えない');
/*
 * 数えると「通行止めのせいで経路がありません」と案内してしまう。
 * **壁は会期の都合ではなく地形**で、待っても開かない。
 */
check('壁は通行止めに数えない', 0, graph({ wall: true }).blockedByEvent);
check('通行止めは数える', 1, graph({ closed: true }).blockedByEvent);

heading('dijkstra: イベントの通行止め');
check('閉じた線は避ける', ['a', 'c', 'b'], graph({ closed: true }).findShortestPath('a', 'b'));
// 閉じた地点はそもそも辿らせない
const closedNode = new Dijkstra(
    { a: {}, b: {}, c: { closed: true } },
    [{ source: 'a', target: 'c', distance: 1 }, { source: 'c', target: 'b', distance: 1 }]
);
check('閉じた地点は経由しない', null, closedNode.findShortestPath('a', 'b'));

heading('dijkstra: 建物の階(平面図 1 枚 = 1 つの階)');
/*
 * 2026-09-24。屋外の出入口と、建物の階の中の出入口を**同じ接続ID**で繋ぐ。
 * 繋がらないと、建物の中へ案内できない(中の地図を作った意味が無くなる)。
 */
function buildingMap(idOutside, idInside) {
    return new Dijkstra(
        {
            road: { floor: 'outside', type: 'road' },
            gateOut: { floor: 'outside', type: 'entrance', transferGroupId: idOutside },
            gateIn: { floor: 'bldg_library_1f', type: 'entrance', transferGroupId: idInside },
            counter: { floor: 'bldg_library_1f', type: 'room', name: 'カウンター' },
        },
        [
            { source: 'road', target: 'gateOut', distance: 10 },
            { source: 'gateIn', target: 'counter', distance: 10 },
        ]
    );
}
check('建物の階と分かる', true, Dijkstra.isBuildingFloor('bldg_library_1f'));
check('ふつうの階は建物の階でない', false, Dijkstra.isBuildingFloor('1'));
check('屋外も建物の階でない', false, Dijkstra.isBuildingFloor('outside'));
check(
    '同じ接続IDなら建物の中へ通る',
    ['road', 'gateOut', 'gateIn', 'counter'],
    buildingMap('図書館 出入り口', '図書館 出入り口').findShortestPath('road', 'counter')
);
check(
    '接続IDが違えば通らない',
    null,
    buildingMap('図書館 出入り口', '別の建物 出入り口').findShortestPath('road', 'counter')
);
// 建物の中の階段は、ふつうの階段と同じ扱い(接続IDで繋ぐ)
const buildingStairs = new Dijkstra(
    {
        a: { floor: 'bldg_library_1f', type: 'room' },
        s1: { floor: 'bldg_library_1f', type: 'stairs', transferGroupId: '図書館 階段' },
        s2: { floor: 'bldg_library_2f', type: 'stairs', transferGroupId: '図書館 階段' },
        b: { floor: 'bldg_library_2f', type: 'room' },
    },
    [
        { source: 'a', target: 's1', distance: 10 },
        { source: 's2', target: 'b', distance: 10 },
    ]
);
check('建物の中でも階段で階を移れる', ['a', 's1', 's2', 'b'], buildingStairs.findShortestPath('a', 'b'));

heading('dijkstra: エレベーター優先・階段優先');
/*
 * エレベーターは**種類が階段と同じ `stairs`** で、見分けるものが名前しか無い
 * (本番の実測: 接続IDが「エレベーター 4号棟」・type2 が「エレベーター」)。
 *
 * **好みでない方も残す。** 外すと、片方しか無い建物で経路そのものが消える。
 */
/** 1F→3F。階段は近く(30px)、エレベーターは遠い(90px)ところに置く。 */
function verticalMap(vertical) {
    return new Dijkstra(
        {
            start: { floor: '1', type: 'room' },
            stair1: { floor: '1', type: 'stairs', name: 'A階段', transferGroupId: 'A階段' },
            stair3: { floor: '3', type: 'stairs', name: 'A階段', transferGroupId: 'A階段' },
            ev1: { floor: '1', type: 'stairs', name: 'エレベーター 4号棟', transferGroupId: 'エレベーター 4号棟' },
            ev3: { floor: '3', type: 'stairs', name: 'エレベーター 4号棟', transferGroupId: 'エレベーター 4号棟' },
            goal: { floor: '3', type: 'room' },
        },
        [
            { source: 'start', target: 'stair1', distance: 30 },
            { source: 'start', target: 'ev1', distance: 90 },
            { source: 'stair3', target: 'goal', distance: 30 },
            { source: 'ev3', target: 'goal', distance: 90 },
        ],
        { vertical: vertical }
    );
}
check('見分け: 接続IDで分かる', true, Dijkstra.isElevator({ transferGroupId: 'エレベーター 4号棟' }));
check('見分け: 分類でも分かる', true, Dijkstra.isElevator({ type2: 'エレベーター' }));
check('見分け: 英語表記も拾う', true, Dijkstra.isElevator({ name: 'Elevator' }));
check('見分け: 階段はエレベーターでない', false, Dijkstra.isElevator({ name: 'A階段' }));
check(
    '指定なしなら近い方(階段)を通る',
    ['start', 'stair1', 'stair3', 'goal'],
    verticalMap('any').findShortestPath('start', 'goal')
);
check(
    'エレベーター優先なら遠回りでもエレベーター',
    ['start', 'ev1', 'ev3', 'goal'],
    verticalMap('elevator').findShortestPath('start', 'goal')
);
check(
    '階段優先なら階段',
    ['start', 'stair1', 'stair3', 'goal'],
    verticalMap('stairs').findShortestPath('start', 'goal')
);
// またぐ階の数だけ重くなる(2026-12-26。わざと壊す試験で「何階またいでも 1 階分」に気づかなかった)
function climb(from, to) {
    const d = new Dijkstra(
        { a: { floor: from, type: 'room' }, s: { floor: from, type: 'stairs', transferGroupId: 'A階段' }, t: { floor: to, type: 'stairs', transferGroupId: 'A階段' }, b: { floor: to, type: 'room' } },
        [{ source: 'a', target: 's', distance: 10 }, { source: 't', target: 'b', distance: 10 }]
    );
    return d.findShortestPath('a', 'b') && d.lastPathCost;
}
check('階段の重みは、またぐ階の数だけ(1・2・4 階ぶん。下りも同じ)', [220, 420, 820, 420], [climb('1', '2'), climb('1', '3'), climb('1', '5'), climb('3', '1')]);
check('階の番号が分からない建物の階どうしは 1 階ぶん', 220, climb('bldg_library_1f', 'bldg_library_2f'));
// 階段で 3 階ぶん上るより、外の坂を回る方が短い地図(1 階ぶんの重みしか無いと、階段を選んでしまう)
const tallStairs = new Dijkstra(
    {
        a: { floor: '1', type: 'room' }, far1: { floor: '1', type: 'stairs', transferGroupId: '直通' }, far4: { floor: '4', type: 'stairs', transferGroupId: '直通' }, b: { floor: '4', type: 'room' },
        e1: { floor: '1', type: 'entrance', transferGroupId: '坂' }, eo: { floor: 'outside', type: 'entrance', transferGroupId: '坂' }, go: { floor: 'outside', type: 'road' },
    },
    [{ source: 'a', target: 'far1', distance: 10 }, { source: 'far4', target: 'b', distance: 10 }, { source: 'a', target: 'e1', distance: 10 }, { source: 'eo', target: 'go', distance: 100 }, { source: 'go', target: 'b', distance: 100 }]
);
check('3 階ぶんの階段(620)より、外の坂(10 + 150 + 130 + 100)が短ければそちらを通る', ['a', 'e1', 'eo', 'go', 'b'], tallStairs.findShortestPath('a', 'b'));
// **片方しか無い建物**。好みの方が無くても案内が消えないこと
const stairsOnly = new Dijkstra(
    {
        start: { floor: '1', type: 'room' },
        stair1: { floor: '1', type: 'stairs', transferGroupId: 'B階段' },
        stair2: { floor: '2', type: 'stairs', transferGroupId: 'B階段' },
        goal: { floor: '2', type: 'room' },
    },
    [
        { source: 'start', target: 'stair1', distance: 10 },
        { source: 'stair2', target: 'goal', distance: 10 },
    ],
    { vertical: 'elevator' }
);
check(
    'エレベーターが無ければ階段で案内する',
    ['start', 'stair1', 'stair2', 'goal'],
    stairsOnly.findShortestPath('start', 'goal')
);
check('知らない値は指定なしと同じ', 'any', new Dijkstra({}, [], { vertical: 'ほげ' }).vertical);

heading('dijkstra: 出入口で屋外と中を繋ぐ');
/*
 * **線が引かれていない繋がり。** アプリ(`RouteSearch.kt`)は、同じ接続IDを持つ
 * 1F 側と屋外側の出入口を、探索のたびに自分で繋いでいる。
 * Website はそれを持っておらず、**外から中への案内が必ず失敗していた**
 * (利用者の指摘、2026-09-05)。目で見ると出入口の点は両方出ているので、
 * 地図を眺めても「繋がっていない」ことは分からない。
 */
function entranceMap(idOutside, idInside) {
    return new Dijkstra(
        {
            yard: { floor: 'outside', type: 'room' },
            gateOut: { floor: 'outside', type: 'entrance', transferGroupId: idOutside },
            gateIn: { floor: '1', type: 'entrance', transferGroupId: idInside },
            room101: { floor: '1', type: 'room' },
        },
        [
            { source: 'yard', target: 'gateOut', distance: 10 },
            { source: 'gateIn', target: 'room101', distance: 10 },
        ]
    );
}
check(
    '同じ接続IDなら外から中へ通る',
    ['yard', 'gateOut', 'gateIn', 'room101'],
    entranceMap('gate-a', 'gate-a').findShortestPath('yard', 'room101')
);
check('繋いだ組を数える', 1, entranceMap('gate-a', 'gate-a').entranceTransfers);
// 接続IDが違えば繋がない。**別の建物の中へ出てしまう**ため
check('接続IDが違えば繋がない', null, entranceMap('gate-a', 'gate-b').findShortestPath('yard', 'room101'));
// ID が空のものを寄せると、全部の出入口が1つの組になる
check('接続IDが空なら繋がない', null, entranceMap('', '').findShortestPath('yard', 'room101'));
check('繋げなかったことが分かる', 0, entranceMap('', '').entranceTransfers);
/*
 * **名前では繋がない**(アプリの `routeEntranceTransferKey` と同じ)。
 * 「玄関」は建物ごとに在りうるので、名前で寄せると別の建物へ出る。
 */
const namedEntrances = new Dijkstra(
    {
        yard: { floor: 'outside', type: 'room' },
        gateOut: { floor: 'outside', type: 'entrance', name: '玄関' },
        gateIn: { floor: '1', type: 'entrance', name: '玄関' },
        room101: { floor: '1', type: 'room' },
    },
    [
        { source: 'yard', target: 'gateOut', distance: 10 },
        { source: 'gateIn', target: 'room101', distance: 10 },
    ]
);
check('名前が同じでも繋がない', null, namedEntrances.findShortestPath('yard', 'room101'));

heading('dijkstra: 階段で階をまたぐ');
/** 線を1本も引かずに、同じ名前の階段だけで 1F と 3F を繋ぐ。 */
const stairMap = new Dijkstra(
    {
        r1: { floor: '1', type: 'room' },
        s1: { floor: '1', type: 'stairs', name: '中央階段' },
        s3: { floor: '3', type: 'stairs', name: '中央階段' },
        r3: { floor: '3', type: 'room' },
        far: { floor: '3', type: 'stairs', name: '別の階段' },
    },
    [
        { source: 'r1', target: 's1', distance: 10 },
        { source: 's3', target: 'r3', distance: 10 },
    ]
);
check('同じ名前の階段は繋がる', ['r1', 's1', 's3', 'r3'], stairMap.findShortestPath('r1', 'r3'));
check('繋いだ組を数える', 1, stairMap.stairTransfers);
// 屋外は階段では繋がない(外と中は出入口の役目)
const outsideStairs = new Dijkstra(
    {
        yard: { floor: 'outside', type: 'stairs', name: '階段' },
        s1: { floor: '1', type: 'stairs', name: '階段' },
    },
    []
);
check('屋外は階段で繋がない', 0, outsideStairs.stairTransfers);

heading('dijkstra: 経路の条件(2026-09-25)');
/*
 * A 屋内優先: 1F の廊下(中)を 100 歩くか、外へ出て 60 歩いて入り直すか。
 * 以前(出入り 30px・外 1 倍)は 30+60+30=120 < … ではなく、中が 100 なら中。
 * ここでは中を 170 にして、**以前なら外回りだった形**を作る(30+60+30=120 < 170)。
 * 今は 150+78+150=378 > 170 なので中を通る。
 */
const indoor = {
    a: { floor: '1', type: 'road', name: '' },
    b: { floor: '1', type: 'road', name: '' },
    ea: { floor: '1', type: 'entrance', name: '', transferGroupId: 'east' },
    eb: { floor: '1', type: 'entrance', name: '', transferGroupId: 'west' },
    oa: { floor: 'outside', type: 'entrance', name: '', transferGroupId: 'east' },
    ob: { floor: 'outside', type: 'entrance', name: '', transferGroupId: 'west' },
};
const indoorEdges = [
    { source: 'a', target: 'b', distance: 170 },
    { source: 'a', target: 'ea', distance: 0 },
    { source: 'b', target: 'eb', distance: 0 },
    { source: 'oa', target: 'ob', distance: 60 },
];
check('A: 中に道があれば中を通る', ['a', 'b'], new Dijkstra(indoor, indoorEdges).findShortestPath('a', 'b'));
check('A: 以前の重みなら外回りだった', ['a', 'ea', 'oa', 'ob', 'eb', 'b'],
    new Dijkstra(indoor, indoorEdges, { weights: { entranceTransferPx: 30, outsideMultiplier: 1 } }).findShortestPath('a', 'b'));

// B 部屋を通り抜けない。部屋 r を抜ければ 2、廊下を回れば 10
const rooms = {
    s: { floor: '1', type: 'road', name: '' },
    r: { floor: '1', type: 'room', name: '教室' },
    g: { floor: '1', type: 'road', name: '' },
    c: { floor: '1', type: 'road', name: '' },
};
const roomEdges = [
    { source: 's', target: 'r', distance: 1 },
    { source: 'r', target: 'g', distance: 1 },
    { source: 's', target: 'c', distance: 5 },
    { source: 'c', target: 'g', distance: 5 },
];
const roomGraph = new Dijkstra(rooms, roomEdges);
check('B: 教室の中を突っ切らない', ['s', 'c', 'g'], roomGraph.findShortestPath('s', 'g'));
check('B: 通り抜けは使っていない', false, roomGraph.roomPassThroughUsed);
check('B: 部屋そのものは目的地にできる', ['s', 'r'], roomGraph.findShortestPath('s', 'r'));
const onlyThroughRoom = new Dijkstra(rooms, roomEdges.slice(0, 2));
check('B: 部屋を通るしか無ければ通す(経路を消さない)', ['s', 'r', 'g'], onlyThroughRoom.findShortestPath('s', 'g'));
check('B: 通り抜けを使ったと分かる', true, onlyThroughRoom.roomPassThroughUsed);
check('B: 切れば突っ切る', ['s', 'r', 'g'], new Dijkstra(rooms, roomEdges, { weights: { noRoomPassThrough: false } }).findShortestPath('s', 'g'));
// 部屋ごとの通り抜け(2026-12-06、段 32-4。指示書「ドアと経路」の passable)。未設定は上のとおり
const roomsWith = (pass) => Object.assign({}, rooms, { r: Object.assign({}, rooms.r, { passThrough: pass }) });
const openRoom = new Dijkstra(roomsWith(true), roomEdges);
check('段 32-4: 「通れる」部屋は最初から通る(近い方)', ['s', 'r', 'g'], openRoom.findShortestPath('s', 'g'));
check('段 32-4: 「通れる」部屋は通り抜けを使ったと数えない', false, openRoom.roomPassThroughUsed);
check('段 32-4: 「通れない」部屋は、ほかに道があれば通らない', ['s', 'c', 'g'], new Dijkstra(roomsWith(false), roomEdges).findShortestPath('s', 'g'));
check('段 32-4: 「通れない」部屋しか無ければ、探し直しでも通らない(経路なし)', null, new Dijkstra(roomsWith(false), roomEdges.slice(0, 2)).findShortestPath('s', 'g'));
check('段 32-4: 「通れない」部屋は、通り抜けの決まりを切っても通らない', ['s', 'c', 'g'],
    new Dijkstra(roomsWith(false), roomEdges, { weights: { noRoomPassThrough: false } }).findShortestPath('s', 'g'));
check('段 32-4: 「通れない」部屋そのものは目的地・出発地にできる', [['s', 'r'], ['r', 'g']],
    [new Dijkstra(roomsWith(false), roomEdges).findShortestPath('s', 'r'), new Dijkstra(roomsWith(false), roomEdges).findShortestPath('r', 'g')]);
// 建物の印も途中で通らない(2026-12-10、利用者「ルートが教員室をまたいでいる」。網は総務課の区画の中の「管理・教育棟」を扉でつないでいた)
const facilityMid = Object.assign({}, rooms, { r: { floor: '1', type: 'facility', name: '管理・教育棟' } });
const facilityGraph = new Dijkstra(facilityMid, roomEdges);
check('12-10: 建物の印を経由して部屋を抜けない', ['s', 'c', 'g'], facilityGraph.findShortestPath('s', 'g'));
check('12-10: 建物の印は目的地・出発地にできる', [['s', 'r'], ['r', 'g']],
    [facilityGraph.findShortestPath('s', 'r'), facilityGraph.findShortestPath('r', 'g')]);
const facilityOnly = new Dijkstra(facilityMid, roomEdges.slice(0, 2));
check('12-10: 建物の印を通るしか無ければ通す(経路を消さない)', ['s', 'r', 'g'], facilityOnly.findShortestPath('s', 'g'));
check('12-10: そのときは通り抜けを使ったと分かる', true, facilityOnly.roomPassThroughUsed);
check('12-10: 通り抜けの決まりを切れば建物の印も通る', ['s', 'r', 'g'],
    new Dijkstra(facilityMid, roomEdges, { weights: { noRoomPassThrough: false } }).findShortestPath('s', 'g'));
// 段 51(2026-12-19): 部屋を通るしか無い行き先でも、途中の建物の印は通らない(外の図で線が 1号棟の上を横切っていた)
const shopNodes = Object.assign({}, facilityMid, { w: { floor: '1', type: 'room', name: '工場の手前の部屋' }, z: { floor: '1', type: 'room', name: '工場の奥の部屋' } });
const shopEdges = roomEdges.concat([{ source: 'g', target: 'w', distance: 1 }, { source: 'w', target: 'z', distance: 1 }]);
const shop = new Dijkstra(shopNodes, shopEdges);
check('段 51: 部屋は通り抜けても、建物の印は避けたまま', ['s', 'c', 'g', 'w', 'z'], shop.findShortestPath('s', 'z'));
check('段 51: 通り抜けを使ったと分かる', true, shop.roomPassThroughUsed);
check('段 51: 建物の印を通るしか無ければ、それも許す(経路を消さない)', ['s', 'r', 'g', 'w', 'z'],
    new Dijkstra(shopNodes, shopEdges.filter((e) => e.source !== 'c' && e.target !== 'c')).findShortestPath('s', 'z'));

// C 階の移動を減らす: 階段で 2F を抜ける(1 層 200)か、1F を 300 歩くか
const floors = {
    a: { floor: '1', type: 'road', name: '' },
    s1: { floor: '1', type: 'stairs', name: '階段A' },
    s2: { floor: '2', type: 'stairs', name: '階段A' },
    t2: { floor: '2', type: 'stairs', name: '階段B' },
    t1: { floor: '1', type: 'stairs', name: '階段B' },
    b: { floor: '1', type: 'road', name: '' },
};
const floorEdges = [
    { source: 'a', target: 's1', distance: 0 },
    { source: 's2', target: 't2', distance: 10 },
    { source: 't1', target: 'b', distance: 0 },
    { source: 'a', target: 'b', distance: 500 },
];
check('C: 既定なら 2F を抜ける(400+10 < 500)', ['a', 's1', 's2', 't2', 't1', 'b'], new Dijkstra(floors, floorEdges).findShortestPath('a', 'b'));
check('C: 減らすなら同じ階を歩く(810 > 500)', ['a', 'b'], new Dijkstra(floors, floorEdges, { fewerFloors: true }).findShortestPath('a', 'b'));

// D 雨の日: 外 100(×1.3=130)か、中 250 か。雨なら外は 390
const rainMap = {
    a: { floor: 'outside', type: 'road', name: '' },
    b: { floor: 'outside', type: 'road', name: '' },
    c: { floor: 'outside', type: 'road', name: '' },
};
const rainEdges = [
    { source: 'a', target: 'b', distance: 100 },
    { source: 'a', target: 'c', distance: 1 },
];
const rainGraph = (rain) => new Dijkstra(rainMap, rainEdges, { rain: rain });
check('D: 屋外の道は 1.3 倍', 130, Math.round(rainGraph(false).adjacencyList.a[0].weight));
check('D: 雨の日はさらに 3 倍', 390, Math.round(rainGraph(true).adjacencyList.a[0].weight));

heading('dijkstra: 重みの読み取り');
const weights = sandbox.kmRouteWeights;
check('既定の出入り 1 回', 150, weights(null).entranceTransferPx);
check('壊れた値は既定へ', 1.3, weights({ outsideMultiplier: 'x' }).outsideMultiplier);
// 屋外を軽くすると「屋内優先」が逆に効く
check('倍率は 1 未満にさせない', 1.3, weights({ outsideMultiplier: 0.5 }).outsideMultiplier);
check('上書きは効く', 2, weights({ outsideMultiplier: 2 }).outsideMultiplier);
check('真偽値だけ受ける', true, weights({ noRoomPassThrough: 'false' }).noRoomPassThrough);

heading('dijkstra: 建物は出入口を通して案内する(段 7)');
/*
 * 「出入り口ノードがあるため接続していない」建物(1号棟・第一体育館など)。建物の印は線を持たないので、
 * 今までは行き先にすると経路が出なかった。近い出入口(設定があればそれ)へ案内し、最後に建物を付ける
 */
const campus = {
    S: { type: 'room', floor: 'outside', x: 0, y: 1 },
    r1: { type: 'road', floor: 'outside', x: 0, y: 0 },
    r2: { type: 'road', floor: 'outside', x: 10, y: 0 },
    e1: { type: 'entrance', floor: 'outside', x: 12, y: 0 },
    e2: { type: 'entrance', floor: 'outside', x: 50, y: 0 },
    F: { type: 'facility', floor: 'outside', x: 13, y: 0 },
    G: { type: 'facility', floor: 'outside', x: 10, y: 5 },
};
const campusEdges = [
    { source: 'S', target: 'r1', distance: 1 },
    { source: 'r1', target: 'r2', distance: 10 },
    { source: 'r2', target: 'e1', distance: 2 },
    { source: 'r1', target: 'e2', distance: 40 },
    { source: 'r2', target: 'G', distance: 5 },
];
const plain = { noRoomPassThrough: false, outsideMultiplier: 1 };
check('線の無い建物は近い出入口 3 つまで(近い順)', ['e1', 'e2'], new Dijkstra(campus, campusEdges, plain).facilityEntrances('F'));
check('建物へは近い出入口を通る(到着は建物)', ['S', 'r1', 'r2', 'e1', 'F'], new Dijkstra(campus, campusEdges, plain).findRoute('S', 'F'));
check('建物から出るときも出入口から', ['F', 'e1', 'r2', 'r1', 'S'], new Dijkstra(campus, campusEdges, plain).findRoute('F', 'S'));
const chosen = Object.assign({}, campus, { F: Object.assign({}, campus.F, { entrances: ['e2'] }) });
check('出入口を選んであればそれを使う(遠くても)', ['S', 'r1', 'e2', 'F'], new Dijkstra(chosen, campusEdges, plain).findRoute('S', 'F'));
check('線を持つ建物は今まで通り直接', ['S', 'r1', 'r2', 'G'], new Dijkstra(campus, campusEdges, plain).findRoute('S', 'G'));
check('建物でなければ今まで通り', ['S', 'r1', 'r2', 'e1'], new Dijkstra(campus, campusEdges, plain).findRoute('S', 'e1'));
const skipped = Object.assign({}, campus, { F: Object.assign({}, campus.F, { skipRouteCheck: true }) });
// 段 8-2(再検証 N4・利用者の判断「外の出入口まで案内」): 点検を外した建物も、近い出入口まで案内する(建物の中へは入らない)
check('点検を外した建物も近い出入口まで案内する(N4)', ['S', 'r1', 'r2', 'e1', 'F'], new Dijkstra(skipped, campusEdges, plain).findRoute('S', 'F'));
/*
 * 段 8-2(2号棟の遠回り・7号棟で線が建物の中まで続く): 出入口ごとの長さに「出入口から建物まで」を足して比べる。
 * eA は道のりは短いが建物から遠く、eB は道のりは少し長いが建物のすぐ前 → eB を選ぶ
 */
const legNodes = {
    S: { type: 'road', floor: 'outside', x: 0, y: 0 },
    eA: { type: 'entrance', floor: 'outside', x: 0, y: 10 },
    eB: { type: 'entrance', floor: 'outside', x: 28, y: 0 },
    H: { type: 'facility', floor: 'outside', x: 30, y: 0 },
};
const legEdges = [
    { source: 'S', target: 'eA', distance: 5 },
    { source: 'S', target: 'eB', distance: 8 },
];
check('出入口は「出入口から建物まで」も足して選ぶ', ['S', 'eB', 'H'], new Dijkstra(legNodes, legEdges, plain).findRoute('S', 'H'));
/*
 * 段 8-2 の本番の確かめ(2号棟。利用者の選択「中の出入口で到着にする」): 建物が自分の出入口に選んだ外の出入口と同じ組の、中の出入口でも着いたことにする。
 * 中を通れば 1 階の出入口まで 30、外へ出て回ると 40 + 出入り。中から来た人に外を回らせない。近いものを借りたときは中の側を使わない
 */
const twinNodes = {
    R: { type: 'room', floor: '1', x: 0, y: 0 },
    c1: { type: 'road', floor: '1', x: 10, y: 0 },
    in2: { type: 'entrance', floor: '1', x: 30, y: 0, transferGroupId: '2号棟 出入り口' },
    exit1: { type: 'entrance', floor: '1', x: 0, y: 5, transferGroupId: '管理棟 出入り口' },
    exitO: { type: 'entrance', floor: 'outside', x: 0, y: 50, transferGroupId: '管理棟 出入り口' },
    o1: { type: 'road', floor: 'outside', x: 20, y: 50 },
    out2: { type: 'entrance', floor: 'outside', x: 30, y: 45, transferGroupId: '2号棟 出入り口' },
    B2: { type: 'facility', floor: 'outside', x: 30, y: 40, entrances: ['out2'] },
};
const twinEdges = [
    { source: 'R', target: 'c1', distance: 10 },
    { source: 'c1', target: 'in2', distance: 20 },
    { source: 'R', target: 'exit1', distance: 5 },
    { source: 'exitO', target: 'o1', distance: 20 },
    { source: 'o1', target: 'out2', distance: 15 },
];
check('建物が選んだ出入口なら、中の出入口で着いたことにする(外へ回らない)', ['R', 'c1', 'in2', 'B2'], new Dijkstra(twinNodes, twinEdges, plain).findRoute('R', 'B2'));
check('建物から出るときも中の出入口から', ['B2', 'in2', 'c1', 'R'], new Dijkstra(twinNodes, twinEdges, plain).findRoute('B2', 'R'));
const borrowed = Object.assign({}, twinNodes, { B2: Object.assign({}, twinNodes.B2, { entrances: undefined, skipRouteCheck: true }) });
check('近い出入口を借りたときは中の側を使わない(別の建物の中なので)', 'out2', (() => {
    const p = new Dijkstra(borrowed, twinEdges, plain).findRoute('R', 'B2');
    return p ? p[p.length - 2] : null;
})());
check('同じ組の別の階の出入口(線のあるものだけ)', ['in2'], new Dijkstra(twinNodes, twinEdges, plain).entranceTwins('out2'));
const skippedChosen = Object.assign({}, campus, { F: Object.assign({}, campus.F, { skipRouteCheck: true, entrances: ['e1'] }) });
check('出入口を選んであれば、点検を外していても案内する', ['S', 'r1', 'r2', 'e1', 'F'], new Dijkstra(skippedChosen, campusEdges, plain).findRoute('S', 'F'));
const far = Object.assign({}, campus, { F: Object.assign({}, campus.F, { x: 200, y: 200 }) });
check('自動で選ぶのは距離 100 以内の出入口だけ(寮からほかの建物の出入口へ案内しない)', [], new Dijkstra(far, campusEdges, plain).facilityEntrances('F'));
const lonely = Object.assign({}, campus, { F: Object.assign({}, campus.F, { floor: 'bldg_x' }) });
check('同じ階に出入口が無ければ見つからない(null)', null, new Dijkstra(lonely, campusEdges, plain).findRoute('S', 'F'));

/*
 * 行ける地点の集まり(2026-12-19、段 49。「近くまで案内」の候補)。**findRoute が引けるかと同じ答え**になること
 */
heading('行ける地点の集まり(段 49)');
const reachNodes = {
    s: { type: 'room', floor: '1', x: 0, y: 0 }, r1: { type: 'road', floor: '1', x: 10, y: 0 }, r2: { type: 'road', floor: '1', x: 20, y: 0 },
    hall: { type: 'room', floor: '1', x: 30, y: 0 }, behindHall: { type: 'room', floor: '1', x: 40, y: 0 },
    shut: { type: 'room', floor: '1', x: 20, y: 10, passThrough: false }, behindShut: { type: 'room', floor: '1', x: 20, y: 20 },
    island: { type: 'room', floor: '1', x: 90, y: 90 }, closedRoom: { type: 'room', floor: '1', x: 10, y: 10, closed: true },
    bldg: { type: 'facility', floor: 'outside', x: 0, y: 0, entrances: ['door'] }, door: { type: 'entrance', floor: 'outside', x: 5, y: 0, transferGroupId: 'g' },
    doorIn: { type: 'entrance', floor: '1', x: 0, y: 10, transferGroupId: 'g' }, outRoad: { type: 'road', floor: 'outside', x: 15, y: 0 },
};
const edge = (a, b, extra) => Object.assign({ source: a, target: b, distance: 10 }, extra);
const reachGraph = new Dijkstra(reachNodes, [edge('s', 'r1'), edge('r1', 'r2'), edge('r2', 'hall'), edge('hall', 'behindHall'), edge('r2', 'shut'), edge('shut', 'behindShut'),
    edge('r1', 'closedRoom'), edge('r1', 'island', { closed: true }), edge('r1', 'doorIn'), edge('door', 'outRoad')], plain);
const reachIds = Object.keys(reachNodes);
check('通り抜け禁止の部屋は入れるが先へは行けない・通行止めの先と閉じた部屋は行けない・建物は出入口で着く', ['r1', 'r2', 'hall', 'behindHall', 'shut', 'bldg', 'door', 'doorIn', 'outRoad'],
    reachIds.filter((id) => id !== 's' && reachGraph.canReach(reachGraph.reachableFrom('s'), id)));
check('どの出発地からも findRoute と同じ答え', [], reachIds.flatMap((from) => {
    const seen = reachGraph.reachableFrom(from);
    return reachIds.filter((to) => to !== from && reachGraph.canReach(seen, to) !== (reachGraph.findRoute(from, to) !== null)).map((to) => from + '→' + to);
}));

console.log('');
if (failures === 0) {
    console.log(`すべて通過 (${count} 件)`);
    process.exit(0);
}
console.log(`${failures} 件 失敗 (${count} 件中)`);
process.exit(1);
