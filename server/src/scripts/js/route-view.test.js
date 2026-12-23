/*
 * 経路の見せ方(Main/route-view.js。2026-10-24、利用者の指示「ルートの線が被っていたら透明度を上げる」
 * 「使用する階を常時表示」)。**node で走らせる**。
 *
 *   node src/scripts/js/route-view.test.js
 *
 * route-view.js は DOM を使わない純粋関数なので、そのまま読む(写しを置かない)。
 */
'use strict';

const path = require('path');
const view = require(path.join(__dirname, '..', '..', 'Main', 'route-view.js'));

let failures = 0;
let count = 0;
function check(label, expected, actual) {
    count++;
    const ok = JSON.stringify(expected) === JSON.stringify(actual);
    if (!ok) failures++;
    console.log(`  ${label.padEnd(48)} ${ok ? 'PASS' : 'FAIL'}`);
    if (!ok) console.log('    期待: ' + JSON.stringify(expected) + '\n    実際: ' + JSON.stringify(actual));
}
const pt = (x, y) => ({ x, y });
const box = (left, top, right, bottom) => ({ left, top, right, bottom });
// 区間を「重なるか + 両端の x」の形にして比べやすくする
const shape = (runs) => runs.map((run) => [run.overlap, run.points.map((p) => Math.round(p.x * 100) / 100)]);

console.log('== route-view: 線分と箱 ==');
check('真ん中を横切る', [0.4, 0.6], view.clipSegment(pt(0, 5), pt(10, 5), box(4, 0, 6, 10)));
check('かからない', null, view.clipSegment(pt(0, 5), pt(10, 5), box(4, 6, 6, 10)));
check('縦の線(dx = 0)でも見る', [0.2, 0.3], view.clipSegment(pt(5, 0), pt(5, 10), box(0, 2, 10, 3)));
check('箱の外で平行ならかからない', null, view.clipSegment(pt(0, 20), pt(10, 20), box(0, 0, 10, 10)));

console.log('== route-view: 重なる区間に分ける ==');
check('箱が無ければ 1 本(重ならない)', [[false, [0, 10]]],
    shape(view.splitRouteByObstacles([pt(0, 5), pt(10, 5)], [], 0)));
check('真ん中だけ重なる → 3 つ', [[false, [0, 4]], [true, [4, 6]], [false, [6, 10]]],
    shape(view.splitRouteByObstacles([pt(0, 5), pt(10, 5)], [box(4, 0, 6, 10)], 0)));
check('pad で箱を広げる', [[false, [0, 3]], [true, [3, 7]], [false, [7, 10]]],
    shape(view.splitRouteByObstacles([pt(0, 5), pt(10, 5)], [box(4, 0, 6, 10)], 1)));
check('始まりから重なる', [[true, [0, 2]], [false, [2, 10]]],
    shape(view.splitRouteByObstacles([pt(0, 5), pt(10, 5)], [box(-1, 0, 2, 10)], 0)));
check('重なる箱が 2 つ重なっていたら 1 つに畳む', [[false, [0, 2]], [true, [2, 6]], [false, [6, 10]]],
    shape(view.splitRouteByObstacles([pt(0, 5), pt(10, 5)], [box(2, 0, 5, 10), box(4, 0, 6, 10)], 0)));
// 曲がり角をまたいで重なりが続くときは 1 本の区間のまま(角で切れない)
const corner = view.splitRouteByObstacles([pt(0, 0), pt(10, 0), pt(10, 10)], [box(8, -1, 11, 2)], 0);
check('角をまたぐ重なりは 1 本', [false, true, false], corner.map((run) => run.overlap));
check('角の点を重なりの区間に入れる', [8, 10, 10], corner[1].points.map((p) => p.x));
// 区間の境目は途切れない(前の終わり = 次の始まり)
const runs = view.splitRouteByObstacles([pt(0, 5), pt(10, 5)], [box(4, 0, 6, 10)], 0);
check('境目は途切れない', true, runs.every((run, i) => i === 0
    || (run.points[0].x === runs[i - 1].points[runs[i - 1].points.length - 1].x)));
check('大きさの無い箱は数えない', [[false, [0, 10]]],
    shape(view.splitRouteByObstacles([pt(0, 5), pt(10, 5)], [box(4, 0, 4, 10)], 0)));
check('点が 1 つなら 1 つ・無ければ空', [1, 0],
    [view.splitRouteByObstacles([pt(1, 1)], [], 0).length, view.splitRouteByObstacles([], [], 0).length]);

console.log('== route-view: 経路が使う階 ==');
check('続けて同じ階は畳む・戻る階はもう一度', ['1', '3', '1'], view.routeFloorSequence(['1', '1', '3', '3', '1']));
check('空・null は飛ばす', ['1', 'outside'], view.routeFloorSequence(['1', null, '', 'outside']));
check('数でも文字にそろえる', ['1', '2'], view.routeFloorSequence([1, 1, 2]));
check('配列でなければ空', [], view.routeFloorSequence(null));

console.log('== route-view: 曲がる所(2026-10-30。アプリの RouteInstructions.kt と同じ角度) ==');
const p = (id, x, y, floor) => ({ id, x, y, floor: floor || '1' });
// 上が +y(Web の地図)。東へ進んでから北(上)へ = 左へ曲がる
check('東 → 北は左(上が +y)', [{ index: 1, id: 'b', turn: 'left', degrees: 90 }], view.routeTurns([p('a', 0, 0), p('b', 10, 0), p('c', 10, 10)]));
check('東 → 南は右', 'right', view.routeTurns([p('a', 0, 0), p('b', 10, 0), p('c', 10, -10)])[0].turn);
check('アプリの向き(下が +y)なら同じ動きは左右が逆', 'right', view.routeTurns([p('a', 0, 0), p('b', 10, 0), p('c', 10, 10)], { yDown: true })[0].turn);
check('19° は直進(手順にしない)', [], view.routeTurns([p('a', 0, 0), p('b', 10, 0), p('c', 20, 3.4)]));
check('45° は斜め', 'slight-left', view.routeTurns([p('a', 0, 0), p('b', 10, 0), p('c', 20, 10)])[0].turn);
check('150° は引き返す', 'back', view.routeTurns([p('a', 0, 0), p('b', 100, 0), p('c', 13, 50)])[0].turn);
// 2026-11-22、検証 #33: 枝の先へ入ってすぐ戻る(曲がる前と後の点がほぼ同じ)ときは「引き返す」と言わない
check('行き止まりの往復は引き返すと言わない', [], view.routeTurns([p('a', 0, 0), p('tip', 40, 0), p('a2', 2, 3)]));
// 戻ったあとは西向き。そこから +y(上)へ行くのは右
check('行き止まりの往復のあとの曲がり角は数える', ['right'], view.routeTurns([p('a', 0, 0), p('tip', 40, 0), p('a2', 0, 0), p('d', 0, 50)]).map((t) => t.turn));
// 段 66: 経由地にした通路の点(stop)での往復は、人がそこまで行って戻るので「引き返す」と言う
check('経由地にした通路の点での往復は「引き返す」', [['tip', 'back']],
    view.routeTurns([p('a', 0, 0), Object.assign(p('tip', 40, 0), { stop: true }), p('a2', 2, 3)]).map((t) => [t.id, t.turn]));
// 経由地のすぐ隣(3 未満)に点があると、その短い線は向きに使わない。戻る向きは次の線で決まるが、引き返すのは経由地
const nearTip = (stop) => [p('a', 0, 0), p('n', 40, 0), Object.assign(p('tip', 42.7, 0), stop ? { stop: true } : {}), p('n', 40, 0), p('a2', 2, 3)];
check('経由地の隣の点が近すぎても「引き返す」と言い、札は経由地に', [[2, 'tip', 'back']], view.routeTurns(nearTip(true)).map((t) => [t.index, t.id, t.turn]));
check('同じ形でも、経由地でなければ言わない', [], view.routeTurns(nearTip(false)));
check('覚えた経由地は次の線までで、その先の行き止まりには持ち越さない', ['tip'],
    view.routeTurns(nearTip(true).concat([p('c', 2, 90), p('end', 42, 90), p('c2', 4, 92)])).filter((t) => t.turn === 'back').map((t) => t.id));
check('真っ直ぐ通り過ぎる経由地では何も言わない', [], view.routeTurns([p('a', 0, 0), Object.assign(p('mid', 40, 0), { stop: true }), p('b', 80, 0)]));
check('階が変わる所で向きを数え直す', [], view.routeTurns([p('a', 0, 0), p('b', 10, 0), p('s2', 10, 0, '2'), p('c', 10, 10, '2')]));
check('短すぎる区間は向きに使わない(点のずれで曲がらない)', [], view.routeTurns([p('a', 0, 0), p('b', 10, 0), p('b2', 10, 1), p('c', 20, 1)]));

const marks = [
    { id: 'b', name: '', x: 10, y: 0, floor: '1' },
    { id: 'r1', name: '講義室1', x: 14, y: 3, floor: '1' },
    { id: 'r2', name: '遠い部屋', x: 200, y: 0, floor: '1' },
    { id: 'r3', name: '上の階', x: 10, y: 1, floor: '2' },
];
check('目印: 近くの名前のある地点', 'r1', (view.turnLandmark(p('b', 10, 0), marks, 40) || {}).id);
check('目印: 曲がる地点に名前があればそれ', 's', (view.turnLandmark(p('s', 10, 0), marks.concat([{ id: 's', name: 'A階段', x: 10, y: 0, floor: '1' }]), 40) || {}).id);
check('目印: 遠い・別の階は使わない', null, view.turnLandmark(p('b', 100, 100), marks, 40));
check('言い方: 目印あり', '講義室1を目印に右へ', view.turnPhrase('right', '講義室1'));
check('言い方: 目印なし', '左へ曲がる', view.turnPhrase('left', ''));
check('言い方: 引き返す', 'A階段で引き返す', view.turnPhrase('back', 'A階段'));

console.log('== route-view: 階段の上り・下り(アプリの StairGuide.kt と同じ) ==');
const key = (n) => n.group;
const isEv = (n) => /エレベーター/.test(n.name || '');
const s = (id, floor, group, name) => ({ id, type: 'stairs', floor, group, name: name || '' });
const stairs = [s('a1', '1', 'A'), s('a2', '2', 'A'), s('a3', '3', 'A'), s('a5', '5', 'A'), s('e1', '1', 'E', 'エレベーター'), s('e3', '3', 'E', 'エレベーター')];
check('行ける階: 上は近い順・下も近い順', { up: [3, 5], down: [1], elevator: false }, view.stairReach(stairs[1], stairs, key, isEv));
check('階の並び: 続いていれば〜', '2〜5F', view.floorRangeLabel([5, 3, 2, 4]));
check('階の並び: 飛んでいれば・', '3・5F', view.floorRangeLabel([5, 3]));
check('札: 上行き・下行き', ['▲上行き 3・5F', '▼下行き 1F'], view.stairReachLines(view.stairReach(stairs[1], stairs, key, isEv), 2).map((l) => l.text));
check('札: エレベーターは ⇅ 1 行(今の階も)', ['⇅ 1・3F'], view.stairReachLines(view.stairReach(stairs[4], stairs, key, isEv), 1).map((l) => l.text));
check('組の無い階段は null', null, view.stairReach(s('z', '1', 'Z'), stairs, key, isEv));
const label = (f) => (f === 'outside' ? '外' : f + 'F');
const routeNodes = [{ id: 'r', type: 'room', floor: '1' }, stairs[0], stairs[1], { id: 'x', type: 'room', floor: '2' }];
check('経路の札: 出発の階は「▲ 2F へ上る」', [{ id: 'a1', text: '▲ 2F へ上る', goingUp: true, arriving: false }], view.routeStairMarks(routeNodes, '1', label, isEv));
check('経路の札: 着いた階は「1F から到着」', [{ id: 'a2', text: '1F から到着', goingUp: true, arriving: true }], view.routeStairMarks(routeNodes, '2', label, isEv));
check('経路の札: 下りる', '▼ 1F へ下りる', view.routeStairMarks(routeNodes.slice().reverse(), '2', label, isEv)[0].text);
check('経路の札: エレベーター', 'エレベーターで 3F へ', view.routeStairMarks([stairs[4], stairs[5]], '1', label, isEv)[0].text);

// 向きは 1 階だけ入れればよい(2026-11-07、利用者)。上り口は下の階と同じ・下り口は下の階の上り口の逆。手で入れた向きが優先
const flights = [
    { id: 's1', type: 'stairs', floor: '1', group: 'S', stairUpHeading: 90 },
    { id: 's2', type: 'stairs', floor: '2', group: 'S' },
    { id: 's3', type: 'stairs', floor: '3', group: 'S', stairUpHeading: 0 },
    { id: 's4', type: 'stairs', floor: '4', group: 'S', stairDownHeading: 45 },
    { id: 's5', type: 'stairs', floor: '5', group: 'S' },
    { id: 'e1', type: 'stairs', floor: '1', group: 'E', name: 'エレベーター', stairUpHeading: 10 },
    { id: 'e2', type: 'stairs', floor: '2', group: 'E', name: 'エレベーター' },
    { id: 't2', type: 'stairs', floor: '2', group: 'T' },
    { id: 't3', type: 'stairs', floor: '3', group: 'T' },
    { id: 'o', type: 'stairs', floor: 'outside', group: 'S' },
];
const filled = view.filledStairHeadings(flights, key, isEv);
check('向き: 1F は入れたまま', { up: 90, down: null }, filled.get('s1'));
check('向き: 2F は上りが 1F と同じ・下りが 1F の上りの逆', { up: 90, down: 270 }, filled.get('s2'));
check('向き: 3F は上りを手で入れた・下りは 2F の上りの逆', { up: 0, down: 270 }, filled.get('s3'));
check('向き: 4F は上りが 3F と同じ・下りは手で入れたまま', { up: 0, down: 45 }, filled.get('s4'));
check('向き: 5F は 4F の上りから', { up: 0, down: 180 }, filled.get('s5'));
check('向き: エレベーターは埋めない', [{ up: 10, down: null }, { up: null, down: null }], [filled.get('e1'), filled.get('e2')]);
check('向き: どこにも無い階段・外の階は埋めない', [{ up: null, down: null }, { up: null, down: null }, { up: null, down: null }], [filled.get('t2'), filled.get('t3'), filled.get('o')]);
check('向き: 元の地点は書き換えない', undefined, flights[1].stairUpHeading);

// 線の引き方(段 8-2。再検証 #33・#34・段 7 の 7号棟)。描く線と曲がる所を同じ点で決める
const lp = (id, type, x, y, floor) => ({ id, type, x, y, floor: floor || '1' });
check('端の部屋から通路の線へ足を下ろす', [[{ x: 5, y: 5 }], [{ x: 5, y: 0 }], [{ x: 10, y: 0 }], [{ x: 10, y: 5 }]],
    view.routeLinePoints([lp('P', 'room', 5, 5), lp('A', 'road', 0, 0), lp('B', 'road', 10, 0), lp('Q', 'room', 10, 5)]));
check('通路の端より斜め後ろなら L 字に曲げる', [{ x: -5, y: 0 }, { x: 0, y: 0 }],
    view.routeLinePoints([lp('P', 'room', -5, 5), lp('A', 'road', 0, 0), lp('B', 'road', 10, 0), lp('Q', 'room', 10, 5)])[1]);
check('もう横に真っ直ぐ引けるなら L 字にしない(#34 のジグザグ)', [{ x: 0, y: 0 }],
    view.routeLinePoints([lp('P', 'room', -5, 0.5), lp('A', 'road', 0, 0), lp('B', 'road', 10, 0), lp('Q', 'room', 10, 5)])[1]);
check('経由地にした通路の点は足に置き換えない(線が印を通る。段 66)', [{ x: 0, y: 0 }],
    view.routeLinePoints([lp('P', 'room', 5, 5), Object.assign(lp('A', 'road', 0, 0), { stop: true }), lp('B', 'road', 10, 0), lp('Q', 'room', 10, 5)])[1]);
check('建物へ出入口まで案内するとき、建物の点は描かない', [1, 1, 1, 1, 0],
    view.routeLinePoints([lp('S', 'room', 0, 5, 'outside'), lp('A', 'road', 0, 0, 'outside'), lp('B', 'road', 10, 0, 'outside'),
        lp('E', 'entrance', 12, 0, 'outside'), lp('F', 'facility', 13, 0, 'outside')]).map((pts) => pts.length));
check('配列でなければ空', [], view.routeLinePoints(null));
// 建物の中の出入口で着いたとき(段 8-2。2号棟): 建物の点は描かず、階は中の出入口の階に数える(外の図へ移らない)
const insideArrival = [lp('S', 'room', 0, 5, '1'), lp('A', 'road', 0, 0, '1'), lp('B', 'road', 10, 0, '1'), lp('in', 'entrance', 20, 0, '1'), lp('F', 'facility', 300, 400, 'outside')];
check('中の出入口で着いたら建物の点は描かない', 0, view.routeLinePoints(insideArrival)[4].length);
check('建物の点は中の出入口の階に数える', ['1', '1', '1', '1', '1'], view.routeNodeFloors(insideArrival));
check('出発が建物のときも同じ', ['1', '1', '1'], view.routeNodeFloors([lp('F', 'facility', 300, 400, 'outside'), lp('in', 'entrance', 20, 0, '1'), lp('A', 'road', 0, 0, '1')]));
check('外の出入口で着いたときは外のまま', ['1', 'outside', 'outside'], view.routeNodeFloors([lp('S', 'room', 0, 5, '1'), lp('e', 'entrance', 1, 1, 'outside'), lp('F', 'facility', 2, 2, 'outside')]));
const lmMarks = [{ id: 'c1', name: '近い階段', x: 10, y: 0, floor: '1' }, { id: 'c2', name: '少し遠い部屋', x: 20, y: 0, floor: '1' }];
check('目印はいちばん近いもの', 'c1', view.turnLandmark({ id: 't', x: 0, y: 0, floor: '1' }, lmMarks, 60).id);
check('通り過ぎた地点・直前の目印は使わない(#34)', 'c2', view.turnLandmark({ id: 't', x: 0, y: 0, floor: '1' }, lmMarks, 60, new Set(['c1'])).id);
check('全部外れたら目印なし', null, view.turnLandmark({ id: 't', x: 0, y: 0, floor: '1' }, lmMarks, 60, new Set(['c1', 'c2'])));

console.log('== route-view: 矢印だけの経路の矢じり(段 20) ==');
const arrowShape = (marks) => marks.map((m) => [Math.round(m.x), Math.round(m.y), Math.round(m.angle), m.end]);
check('80px ごとと終点', [[80, 0, 0, false], [160, 0, 0, false], [250, 0, 0, true]], arrowShape(view.routeArrowMarks([pt(0, 0), pt(250, 0)], 80)));
check('終点のすぐ手前(間隔の半分より近い)は省く', [[80, 0, 0, false], [200, 0, 0, true]], arrowShape(view.routeArrowMarks([pt(0, 0), pt(200, 0)], 80)));
check('曲がったあとは下向き(90 度)', [[60, 0, 0, false], [100, 20, 90, false], [100, 100, 90, true]], arrowShape(view.routeArrowMarks([pt(0, 0), pt(100, 0), pt(100, 100)], 60)));
check('左向きは 180 度', [[0, 0, 180, true]], arrowShape(view.routeArrowMarks([pt(30, 0), pt(0, 0)], 80)));
check('長さ 0 の線分は飛ばす', [[10, 0, 0, true]], arrowShape(view.routeArrowMarks([pt(0, 0), pt(0, 0), pt(10, 0)], 80)));
check('点が 1 つなら無し', [], view.routeArrowMarks([pt(0, 0)], 80));
check('間隔が 0 なら無し', [], view.routeArrowMarks([pt(0, 0), pt(10, 0)], 0));

console.log('== route-view: 経路を 1 手ずつ(段 37-4。Beta) ==');
check('札の短い文: 右', '↱ 右へ', view.turnShortText('right'));
check('札の短い文: 左斜め前', '↖ 左斜め前へ', view.turnShortText('slight-left'));
check('札の短い文: 引き返す', '↩ 引き返す', view.turnShortText('back'));
check('札の短い文: 知らない向きは空', '', view.turnShortText('up'));
check('帯の文(turnPhrase)は今のまま', '講義室1を目印に右へ', view.turnPhrase('right', '講義室1'));
check('目印: 10 字まではそのまま', 'あいうえおかきくけこ', view.clipLandmarkName('あいうえおかきくけこ'));
check('目印: 11 字なら 9 字と「…」', 'あいうえおかきくけ…', view.clipLandmarkName('あいうえおかきくけこさ'));
check('目印: 前後の空白は外す', '講義室1', view.clipLandmarkName('  講義室1  '));
check('目印: 無ければ空', '', view.clipLandmarkName(null));
check('目印: 絵文字を割らない', '😀😀😀😀…', view.clipLandmarkName('😀😀😀😀😀😀', 5));
const moveInput = [{ index: 5, kind: 'goal' }, { index: 2, kind: 'turn' }, { index: 5, kind: 'transfer' }, { index: 5, kind: 'turn' }, { index: 'x', kind: 'turn' }];
check('手の並び: 地点の順・同じ地点は 曲がる所 → 乗り継ぎ → 到着', [[2, 'turn'], [5, 'turn'], [5, 'transfer'], [5, 'goal']], view.orderRouteMoves(moveInput).map((m) => [m.index, m.kind]));
check('手の並び: 元の配列は変えない', 'goal', moveInput[0].kind);
check('手の並び: 配列でなければ空', [], view.orderRouteMoves(null));
check('前へ: 最初で止まる', 0, view.stepMoveIndex(0, -1, 5));
check('次へ: 最後で止まる', 4, view.stepMoveIndex(4, 1, 5));
check('次へ: 1 つ進む', 3, view.stepMoveIndex(2, 1, 5));
check('手が無ければ 0', 0, view.stepMoveIndex(3, 1, 0));
check('今の番号が数でなければ 0 から', 1, view.stepMoveIndex(NaN, 1, 3));

console.log('== route-view: 残りの距離と時間・方面看板・着いたら・今いる建物(段 38-3) ==');
const walk = [{ x: 0, y: 0, floor: '1' }, { x: 300, y: 400, floor: '1' }, { x: 300, y: 400, floor: '2' }, { x: 300, y: 1000, floor: '2' }];
check('長さ: 同じ階の間だけ足す(階を移る所は数えない)', 1100, view.routeLengthFrom(walk, 0));
check('長さ: 起点より前は数えない', 600, view.routeLengthFrom(walk, 1));
check('長さ: 最後の地点からは 0', 0, view.routeLengthFrom(walk, 3));
check('長さ: 起点が数でなければ頭から', 1100, view.routeLengthFrom(walk, 'x'));
check('長さ: 配列でなければ 0', 0, view.routeLengthFrom(null, 0));
check('距離と時間: 80 m までは 1 分以内', '約 80 m・1 分以内', view.distanceTimeText(80));
check('距離と時間: 81 m は切り上げて 2 分', '約 81 m・約 2 分', view.distanceTimeText(81));
check('距離と時間: m は整数に丸める', '約 123 m・約 2 分', view.distanceTimeText(122.6));
check('距離と時間: 1 m 未満は空(着いている)', '', view.distanceTimeText(0.4));
check('距離と時間: 数でなければ空', '', view.distanceTimeText('abc'));
check('方面看板: 上る', '▲ 階段 Aから 3F へ(講義室1 方面)', view.transferSignText('1', '3', '階段 A', '3F', '講義室1'));
check('方面看板: 下りる・方面なし', '▼ 階段 Aから 1F へ', view.transferSignText('2', '1', '階段 A', '1F', ''));
check('方面看板: 外へ出るのは →', '→ 出入口から 外 へ(体育館 方面)', view.transferSignText('1', 'outside', '出入口', '外', '体育館'));
check('方面看板: 乗り継ぐ所が無ければ行き先だけ', '▲ 2F へ', view.transferSignText('1', '2', '', '2F', ''));
check('着いたら: 旗と到着', '🏁 講義室1に到着', view.arrivalText('講義室1'));
check('着いたら: 名前が無ければ目的地', '🏁 目的地に到着', view.arrivalText(''));
// 段 49(2026-12-19): 道順の経由地の行(F019)と、行けない目的地の近くの場所
check('経由地に着く手: 2 か所以上は番号・1 か所は番号なし・名前が無ければ「経由地」', ['経由地 2: 図書館に到着', '経由地: 図書館に到着', '経由地: 経由地に到着'],
    [view.viaArrivalText(2, 3, '図書館'), view.viaArrivalText(1, 1, ' 図書館 '), view.viaArrivalText(1, 1, '')]);
check('手の並び: 経由地に着いてから曲がる・乗り継ぐ', ['via', 'turn', 'transfer', 'goal'],
    view.orderRouteMoves([{ index: 4, kind: 'goal' }, { index: 4, kind: 'transfer' }, { index: 4, kind: 'turn' }, { index: 4, kind: 'via' }]).map((m) => m.kind));
const nearList = [{ id: 'a', x: 50, y: 0 }, { id: 'b', x: 0, y: 30 }, { id: 'c', x: 30, y: 0 }, { id: 'bad', x: 'x', y: 0 }];
check('近い場所: いちばん近いもの(同じ長さなら先)', ['b', 30], (() => { const r = view.nearestCandidate({ x: 0, y: 0 }, nearList, 100); return [r.item.id, r.distance]; })());
check('近い場所: 上限より遠い・候補なし・目的地なしは null', [null, null, null], [view.nearestCandidate({ x: 0, y: 0 }, nearList, 29), view.nearestCandidate({ x: 0, y: 0 }, null, 100), view.nearestCandidate(null, nearList, 100)]);
const inside = [{ name: '廊下' }, { name: '女子更衣室', subtitle: '専攻科・教育棟' }];
check('今いる建物: 副題が建物名', true, view.landmarkIsCurrentBuilding('専攻科・教育棟', inside));
check('今いる建物: 名前の後ろに建物名(エレベーター …)', true, view.landmarkIsCurrentBuilding('専攻科・教育棟', [{ name: 'エレベーター 専攻科・教育棟' }]));
check('今いる建物: 名前の頭に建物名(… 出入口)', true, view.landmarkIsCurrentBuilding('1号棟', [{ name: '1号棟 出入口' }]));
check('今いる建物: 英語の画面でも日本語の名前で見る', true, view.landmarkIsCurrentBuilding('1号棟', [{ name: 'Building 1 entrance', nameJa: '1号棟 出入口' }]));
check('今いる建物: 別の建物の地点だけなら false', false, view.landmarkIsCurrentBuilding('2号棟', inside));
check('今いる建物: 名前の一部が重なるだけなら false', false, view.landmarkIsCurrentBuilding('1号棟', [{ name: '11号棟 出入口' }]));
check('今いる建物: 建物名そのものの地点だけなら false', false, view.landmarkIsCurrentBuilding('1号棟', [{ name: '1号棟' }]));
check('今いる建物: 名前が空なら false', false, view.landmarkIsCurrentBuilding('', inside));

console.log(`\n${count - failures} / ${count} 件通過`);
if (failures > 0) process.exit(1);
