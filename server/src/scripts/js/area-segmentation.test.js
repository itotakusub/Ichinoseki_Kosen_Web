/*
 * `Main/area-segmentation.js` の検査(2026-10-30)。アプリの AreaSegmentationTest.kt と同じ場面を同じ答えで確かめる
 * (計算の決まりを 2 か所に持つので、片方だけ変わったら気づけるように)。
 *
 *   node src/scripts/js/area-segmentation.test.js
 */
'use strict';

const area = require('../../Main/area-segmentation.js');
const { AreaKind, AreaPalette } = area;

let failures = 0;
let count = 0;
function check(name, expected, actual) {
    count++;
    const ok = JSON.stringify(expected) === JSON.stringify(actual);
    if (!ok) failures++;
    console.log(`  ${name.padEnd(44)} ${ok ? 'PASS' : 'FAIL'}`);
    if (!ok) console.log(`      期待: ${JSON.stringify(expected)}\n      実際: ${JSON.stringify(actual)}`);
}

const W = 100;
const H = 60;
/** 100×60 の画像: 外枠(10..90, 10..50)の中を x=40 と x=60 の縦線で 3 つに分ける(右の線に 3px の切れ目を開けられる) */
function image(gapInRight = false) {
    const px = new Uint8ClampedArray(W * H * 4).fill(255);
    const dot = (x, y) => { const i = (y * W + x) * 4; px[i] = 0; px[i + 1] = 0; px[i + 2] = 0; px[i + 3] = 255; };
    for (let x = 10; x <= 90; x++) { dot(x, 10); dot(x, 50); }
    for (let y = 10; y <= 50; y++) { dot(10, y); dot(90, y); dot(40, y); }
    for (let y = 10; y <= 50; y++) if (!(gapInRight && y >= 28 && y <= 30)) dot(60, y);
    return px;
}
const seeds = [
    { uuid: 'room-a', type: 'room', x: 25, y: 30 },
    { uuid: 'road-1', type: 'road', x: 50, y: 20 },
    { uuid: 'road-2', type: 'road', x: 50, y: 40 },
    { uuid: 'room-b', type: 'room', x: 75, y: 30 },
];
const rgbAt = (px, x, y) => { const i = (y * W + x) * 4; return (px[i] << 16) | (px[i + 1] << 8) | px[i + 2]; };

console.log('\n== 区画に分ける ==');
{
    const map = area.segmentAreas(image(), W, H, seeds, []);
    const a = map.componentAt(25, 30);
    const corridor = map.componentAt(50, 30);
    const b = map.componentAt(75, 30);
    check('部屋 A は部屋・開く地点は room-a', [AreaKind.ROOM, 'room-a'], [a.kind, a.roomUuid]);
    check('真ん中は廊下・開く地点なし', [AreaKind.CORRIDOR, null], [corridor.kind, corridor.roomUuid]);
    check('部屋 B の開く地点', 'room-b', b.roomUuid);
    check('外側は画像の端に届くので建物の外', AreaKind.EXTERIOR, map.componentAt(2, 2).kind);
    check('線の上は区画なし', null, map.componentAt(40, 30));
}
{
    const leaky = area.segmentAreas(image(true), W, H, seeds, []);
    check('3px の切れ目は塞がらない(廊下と部屋 B がつながる)', true, leaky.componentAt(50, 30).id === leaky.componentAt(75, 30).id);
    const fixed = area.segmentAreas(image(true), W, H, seeds, [{ x1: 60, y1: 10, x2: 60, y2: 50 }]);
    check('データの壁の線で塞げば分かれる', true, fixed.componentAt(50, 30).id !== fixed.componentAt(75, 30).id);
    check('塞いだあと部屋 B は room-b', 'room-b', fixed.componentAt(75, 30).roomUuid);
}
{
    const map = area.segmentAreas(image(), W, H, [{ uuid: 'room-a', type: 'room', x: 25, y: 30 }], []);
    check('地点の無い広い区画(12%)は塗らない', AreaKind.NONE, map.componentAt(50, 30).kind);
    const onLine = area.segmentAreas(image(), W, H, [{ uuid: 'room-a', type: 'room', x: 39, y: 30 }], []);
    check('線の上の地点は近くの区画へ', 'room-a', onLine.componentAt(25, 30).roomUuid);
}

console.log('\n== 種類の決め方 ==');
{
    const s = (type, n) => Array.from({ length: n }, (_, i) => ({ uuid: type + i, type, x: 0, y: 0 }));
    check('部屋 1 + 道 2 は部屋', AreaKind.ROOM, area.classifyArea(s('room', 1).concat(s('road', 2)))[0]);
    check('部屋 1 + 道 3 は廊下', AreaKind.CORRIDOR, area.classifyArea(s('room', 1).concat(s('road', 3)))[0]);
    check('階段だけは階段', AreaKind.STAIRS, area.classifyArea(s('stairs', 1))[0]);
    check('部屋 2 つで道なしはあいまい', AreaKind.AMBIGUOUS, area.classifyArea(s('room', 2))[0]);
    check('屋内の施設の札は部屋があれば数えない', [AreaKind.ROOM, 'room0'], area.classifyArea(s('room', 1).concat(s('facility', 1))));
    check('部屋が無ければ施設を部屋として', [AreaKind.ROOM, 'facility0'], area.classifyArea(s('facility', 1)));
    check('地点が無い屋内は名前なし', AreaKind.UNKNOWN, area.classifyArea([])[0]);
    // 段 34(2026-12-07): 外の図の分岐は撤廃した(真偽値を渡しても屋内と同じ決まり)
    check('段 34: 外の分岐は無い(道 + 施設 1 は押せる部屋)', [AreaKind.ROOM, 'facility0'], area.classifyArea(s('road', 1).concat(s('facility', 1)), true));
    check('段 34: 外の分岐は無い(地点が無ければ名前なし)', AreaKind.UNKNOWN, area.classifyArea([], true)[0]);
    // 段 26-2(2026-11-27): 階段(エレベーターを除く)が廊下の区画に重なるときは廊下の色
    const lift = (n) => s('stairs', n).map((seed) => Object.assign({}, seed, { elevator: true }));
    check('段 26-2: 階段 + 道 1 は廊下', AreaKind.CORRIDOR, area.classifyArea(s('stairs', 1).concat(s('road', 1)))[0]);
    check('段 26-2: 階段 + 出入口は廊下', AreaKind.CORRIDOR, area.classifyArea(s('stairs', 1).concat(s('entrance', 1)))[0]);
    check('段 26-2: エレベーター + 道 1 は今までどおり階段', AreaKind.STAIRS, area.classifyArea(lift(1).concat(s('road', 1)))[0]);
    check('段 26-2: エレベーターと階段 + 道 1 は廊下', AreaKind.CORRIDOR, area.classifyArea(lift(1).concat(s('stairs', 1), s('road', 1)))[0]);
    check('段 26-2: 道の無い階段 2 つは階段', AreaKind.STAIRS, area.classifyArea(s('stairs', 2))[0]);
    // 段 33-8(2026-12-07): 通路の網の点を道として数える。部屋・建物・エレベーターの決めには数えない
    const net = (n) => s(area.NET_SEED_TYPE, n);
    check('段 33-8: 階段 + 網の点は廊下', AreaKind.CORRIDOR, area.classifyArea(s('stairs', 1).concat(net(1)))[0]);
    check('段 33-8: 網の点だけは廊下', AreaKind.CORRIDOR, area.classifyArea(net(4))[0]);
    check('段 33-8: 部屋 1 + 網の点 5 は部屋のまま', [AreaKind.ROOM, 'room0'], area.classifyArea(s('room', 1).concat(net(5))));
    check('段 33-8: エレベーター + 網の点 5 は階段のまま', AreaKind.STAIRS, area.classifyArea(lift(1).concat(net(5)))[0]);
    check('段 34: NET_ROAD_MIN は撤廃した', undefined, area.NET_ROAD_MIN);
    const ns = area.netSeeds([[1, 2], null, [3, 'x'], [5, 6]]);
    check('段 33-8: netSeeds は読めない点を飛ばし、番号を uuid に', ['net:00000', 'net:00003'], ns.map((x) => x.uuid));
    check('段 33-8: netSeeds は押しても開かない', [false, 'net', 5, 6], [ns[1].tappable, ns[1].type, ns[1].x, ns[1].y]);
}
{
    // 段 33-8: 網の点を種に入れた区画を塗る(道ノードの無い廊下に階段だけ → 廊下)
    const hall = area.segmentAreas(image(), W, H, [{ uuid: 'st', type: 'stairs', x: 70, y: 30 }].concat(area.netSeeds([[80, 30]])), []);
    const bare = area.segmentAreas(image(), W, H, [{ uuid: 'st', type: 'stairs', x: 70, y: 30 }], []);
    check('段 33-8: 網の点が無ければ階段のまま', AreaKind.STAIRS, bare.componentAt(70, 30).kind);
    check('段 33-8: segmentAreas でも網の点の区画は廊下', AreaKind.CORRIDOR, hall.componentAt(70, 30).kind);
}

console.log('\n== 種類の画像で決める(段 34) ==');
{
    const C = { road: 0xFFFE6F, room: 0x74CBFF, floors: 0x4AFFA8, empty: 0xB3B3B3, elevator: 0xFF61FB, white: 0xFFFFFF };
    /** 種類の画像: 左(x 11〜39)・真ん中(41〜59)・右(61〜89)を色で塗る(y 11〜49)。ほかは透明 */
    const paintImage = (left, middle, right) => {
        const px = new Uint8ClampedArray(W * H * 4);
        const fill = (x0, x1, c) => { for (let y = 11; y <= 49; y++) for (let x = x0; x <= x1; x++) { const i = (y * W + x) * 4; px[i] = (c >> 16) & 255; px[i + 1] = (c >> 8) & 255; px[i + 2] = c & 255; px[i + 3] = 255; } };
        fill(11, 39, left);
        fill(41, 59, middle);
        fill(61, 89, right);
        return area.paintTagsOf(px, W, H);
    };
    const at = (map) => [25, 50, 75].map((x) => [map.componentAt(x, 30).kind, map.componentAt(x, 30).roomUuid]);
    const tags = paintImage(C.room, C.road, C.floors);
    check('段 34: paintTagsOf は色を番号に・透明は 0', [area.PAINT_TAG.ROOM, area.PAINT_TAG.ROAD, area.PAINT_TAG.FLOORS, 0],
        [tags[30 * W + 25], tags[30 * W + 50], tags[30 * W + 75], tags[2 * W + 2]]);
    check('段 34: 地点が無くても色で決まる(部屋・廊下・建物)', [[AreaKind.ROOM, null], [AreaKind.CORRIDOR, null], [AreaKind.BUILDING, null]],
        at(area.segmentAreas(image(), W, H, [], [], tags)));
    check('段 34: 画像の端に届く区画は今までどおり建物の外', AreaKind.EXTERIOR, area.segmentAreas(image(), W, H, [], [], tags).componentAt(2, 2).kind);
    const withSeeds = [{ uuid: 'room-a', type: 'room', x: 25, y: 30 }, { uuid: 'room-x', type: 'room', x: 50, y: 30 }, { uuid: 'fac', type: 'facility', x: 75, y: 30 }];
    check('段 34: 部屋 1 つは押せる・道の区画の部屋の点は廊下(色が勝つ)・建物の点 1 つは押せる',
        [[AreaKind.ROOM, 'room-a'], [AreaKind.CORRIDOR, null], [AreaKind.BUILDING, 'fac']], at(area.segmentAreas(image(), W, H, withSeeds, [], tags)));
    const twoRooms = [{ uuid: 'r1', type: 'room', x: 20, y: 30 }, { uuid: 'r2', type: 'room', x: 30, y: 30 }];
    check('段 34: 部屋の色に部屋の点 2 つは部屋の色で押せない(前はあいまい)', [AreaKind.ROOM, null], at(area.segmentAreas(image(), W, H, twoRooms, [], tags))[0]);
    const stairsOnly = [{ uuid: 'st', type: 'stairs', x: 50, y: 30 }];
    // 12-08: 図書館 1F の廊下(網の点が無く、中に階段 1 つ)が階段の色になった。道の色なら地点によらず廊下
    check('段 34: 道の色の区画に階段だけでも廊下(12-08 図書館 1F)', AreaKind.CORRIDOR, at(area.segmentAreas(image(), W, H, stairsOnly, [], tags))[1][0]);
    check('段 34: 道の色の区画に階段と網の点は廊下', AreaKind.CORRIDOR, at(area.segmentAreas(image(), W, H, stairsOnly.concat(area.netSeeds([[45, 20]])), [], tags))[1][0]);
    const other = paintImage(C.white, C.elevator, C.empty);
    check('段 34: 白と灰は塗らない・エレベーターの色は階段', [AreaKind.NONE, AreaKind.STAIRS, AreaKind.NONE],
        at(area.segmentAreas(image(), W, H, [], [], other)).map((x) => x[0]));
    const green = 0xA8E0C8;
    const marked = area.segmentAreas(image(), W, H, [{ uuid: 'm', type: 'area', x: 25, y: 30, tappable: false, color: green }, { uuid: 'k', type: 'area', x: 75, y: 30, tappable: false, kind: 'corridor' }], [], other);
    // 段 35(12-10): 種類の画像のある階は手の種類と色を使わない(テクノセンターの「塗らない」の印が廊下と部屋を空白にした)
    check('段 35: 種類の画像があれば印の色と種類は使わない', [[AreaKind.NONE, null], [AreaKind.NONE, null]],
        [[marked.componentAt(25, 30).kind, marked.componentAt(25, 30).color], [marked.componentAt(75, 30).kind, marked.componentAt(75, 30).color]]);
    const manualOnly = area.segmentAreas(image(), W, H, [{ uuid: 'm', type: 'area', x: 25, y: 30, tappable: false, color: green }, { uuid: 'k', type: 'area', x: 75, y: 30, tappable: false, kind: 'corridor' }], []);
    check('段 35: 種類の画像の無い階は今までどおり印が勝つ', [green, AreaKind.CORRIDOR], [manualOnly.componentAt(25, 30).color, manualOnly.componentAt(75, 30).kind]);
    // 画素ごとの塗り(段 35)。区画の中で色が分かれていても、画素ごとに種類の画像の色の種類で塗る
    const split = new Uint8ClampedArray(W * H * 4);
    const fillPx = (x0, x1, c) => { for (let y = 11; y <= 49; y++) for (let x = x0; x <= x1; x++) { const i = (y * W + x) * 4; split[i] = (c >> 16) & 255; split[i + 1] = (c >> 8) & 255; split[i + 2] = c & 255; split[i + 3] = 255; } };
    fillPx(11, 30, C.road);
    fillPx(31, 39, C.room);
    fillPx(41, 89, C.elevator);
    const splitTags = area.paintTagsOf(split, W, H);
    splitTags[30 * W + 50] = 0; // 色の無い 1 画素(入口の印の跡)は近くの色
    const splitMap = area.segmentAreas(image(), W, H, [], [], splitTags);
    const byTags = area.paintByTags(image(), splitMap, splitTags, (k) => area.colorOf(k, false, false));
    check('段 35: paintByTags は画素ごとに種類の画像の色(廊下・部屋・階段・色の無い画素は近くの色・線はそのまま)',
        [AreaPalette.CORRIDOR, AreaPalette.ROOM, AreaPalette.STAIRS, AreaPalette.STAIRS, 0x000000],
        [rgbAt(byTags, 20, 30), rgbAt(byTags, 35, 30), rgbAt(byTags, 70, 30), rgbAt(byTags, 50, 30), rgbAt(byTags, 40, 30)]);
    check('段 35: paintByTags は種類の画像の外(番号 0 のまま)を区画の色(建物の外は空白)', AreaPalette.UNKNOWN, rgbAt(byTags, 2, 2));
    check('段 35: paintByTags は番号の無いとき paintAreas と同じ', Array.from(area.paintAreas(image(), splitMap, (k) => area.colorOf(k, false))),
        Array.from(area.paintByTags(image(), splitMap, null, (k) => area.colorOf(k, false))));
    check('段 35: fillPaintTags は 0 を近くの色で埋める', area.PAINT_TAG.ELEVATOR, area.fillPaintTags(splitTags, W, H)[30 * W + 50]);
    // 線の無い大きな区画(画像の 53%。前は「漏れ」)も、色があれば決まる(外の道路)
    const open = new Uint8ClampedArray(W * H * 4).fill(255);
    const dot = (x, y) => { const i = (y * W + x) * 4; open[i] = 0; open[i + 1] = 0; open[i + 2] = 0; };
    for (let x = 10; x <= 90; x++) { dot(x, 10); dot(x, 50); }
    for (let y = 10; y <= 50; y++) { dot(10, y); dot(90, y); }
    check('段 34: 広い区画は色が無ければ漏れ・色があれば廊下', [AreaKind.LEAK, AreaKind.CORRIDOR],
        [area.segmentAreas(open, W, H, [], []).componentAt(50, 30).kind, area.segmentAreas(open, W, H, [], [], paintImage(C.road, C.road, C.road)).componentAt(50, 30).kind]);
    // 線の切れ目(入口の印の無い開口など)があっても、色の境目で区画が分かれる(テクノセンター 1F の廊下が建物の外とつながった)
    const gap = area.segmentAreas(image(true), W, H, [{ uuid: 'room-b', type: 'room', x: 75, y: 30 }], [], paintImage(C.room, C.road, C.room));
    check('段 34: 線に切れ目があっても色の境目で分かれる(廊下と部屋 B)', [true, AreaKind.CORRIDOR, [AreaKind.ROOM, 'room-b']],
        [gap.componentAt(50, 30).id !== gap.componentAt(75, 30).id, gap.componentAt(50, 30).kind, [gap.componentAt(75, 30).kind, gap.componentAt(75, 30).roomUuid]]);
    check('段 34: 色の境目に線は描かない(塗ると境目の画素も隣の色)', [AreaPalette.ROOM, AreaPalette.CORRIDOR],
        (() => { const p = area.paintAreas(image(true), gap, (k) => area.colorOf(k, false)); return [rgbAt(p, 61, 29), rgbAt(p, 59, 29)]; })());
    // 小さな区画(40 画素未満)も色で塗る(前は「塗らない」。外の道の中に緑の点が出た)
    const small = image();
    for (let i = 20; i <= 24; i++) { [[i, 20], [i, 24], [20, i], [24, i]].forEach(([x, y]) => { const o = (y * W + x) * 4; small[o] = 0; small[o + 1] = 0; small[o + 2] = 0; }); }
    check('段 34: 小さな区画も色で塗る(地点で推し量るときは今までどおり塗らない)', [AreaKind.ROOM, AreaKind.NONE],
        [area.segmentAreas(small, W, H, [], [], tags).componentAt(22, 22).kind, area.segmentAreas(small, W, H, [], []).componentAt(22, 22).kind]);
    check('段 34: 長さの違う種類の画像は使わない(地点で推し量る)', [AreaKind.ROOM, 'room-a'],
        at(area.segmentAreas(image(), W, H, seeds, [], new Uint8Array(10)))[0]);
    check('段 34: 真偽値(前の「外の図か」)を渡しても使わない', at(area.segmentAreas(image(), W, H, seeds, [])), at(area.segmentAreas(image(), W, H, seeds, [], true)));
    // 番号と色は網づくり(auto-paths.js の PAINT)・台本(scripts/map-source-lib.js の PAINT_BASE_COLORS)と同じ
    const autoPaths = require('../../Main/auto-paths.js');
    const lib = require('../../../scripts/map-source-lib.js');
    check('段 34: 番号は auto-paths.js の PAINT と同じ', true, ['ROAD', 'ROOM', 'FLOORS', 'NO_ENTRY', 'EMPTY', 'ELEVATOR', 'WHITE'].every((k) => area.PAINT_TAG[k] === autoPaths.PAINT[k]));
    check('段 34: 色は map-source-lib.js の PAINT_BASE_COLORS と同じ(番号で引く)', true,
        area.PAINT_TAG_COLORS.every(([tag, color]) => lib.PAINT_BASE_COLORS[tag] === color));
}

console.log('\n== 塗る ==');
{
    const px = image();
    const map = area.segmentAreas(px, W, H, seeds, []);
    const painted = area.paintAreas(px, map, (kind) => area.colorOf(kind, false));
    check('部屋は空色', AreaPalette.ROOM, rgbAt(painted, 25, 30));
    check('廊下は淡い黄', AreaPalette.CORRIDOR, rgbAt(painted, 50, 30));
    check('線はそのまま', 0x000000, rgbAt(painted, 40, 30));
    // 段 30-2: 建物の外(空白)は屋内の階なら薄い灰色(前は白のまま)
    check('段 30-2: 建物の外は屋内なら薄い灰色', AreaPalette.UNKNOWN, rgbAt(painted, 2, 2));
    check('線の脇の 1px も塗る', AreaPalette.ROOM, rgbAt(painted, 39, 30));
}
{
    // 段 30-2(利用者「完全に空白の場所は外以外全て薄い灰色、外は緑」)。アプリの blankAreasAreGreyIndoorsAndGreenOutdoors と同じ場面
    const px = image();
    const outdoor = area.paintAreas(px, area.segmentAreas(px, W, H, [], []), (kind) => area.colorOf(kind, false, true));
    check('段 30-2: 外の図の建物の外は緑', AreaPalette.OUTDOOR_BLANK, rgbAt(outdoor, 2, 2));
    check('段 30-2: 外の図の地点の無い区画(芝生など)も緑', AreaPalette.OUTDOOR_BLANK, rgbAt(outdoor, 25, 30));
    check('段 30-2: 外の図でも線はそのまま', 0x000000, rgbAt(outdoor, 40, 30));
    const blanks = [AreaKind.EXTERIOR, AreaKind.NONE, AreaKind.LEAK, AreaKind.UNKNOWN];
    check('段 30-2: 空白の種類は屋内なら灰・外なら緑', [blanks.map(() => AreaPalette.UNKNOWN), blanks.map(() => AreaPalette.OUTDOOR_BLANK)],
        [blanks.map((k) => area.colorOf(k, false, false)), blanks.map((k) => area.colorOf(k, false, true))]);
    check('段 30-2: 確かめの色と色のある種類は今のまま', [AreaPalette.DEBUG_LEAK, AreaPalette.DEBUG_UNKNOWN, AreaPalette.BUILDING],
        [area.colorOf(AreaKind.LEAK, true, true), area.colorOf(AreaKind.UNKNOWN, true, true), area.colorOf(AreaKind.BUILDING, false, true)]);
    check('段 30-2: 外の空白の色はアプリの AreaPalette.OUTDOOR_BLANK と同じ', 0xA2D394, AreaPalette.OUTDOOR_BLANK);
}

console.log('\n== イベントで隠した部屋・手で決めた種類と色 ==');
{
    const hidden = seeds.map((s) => (s.uuid === 'room-a' ? Object.assign({}, s, { tappable: false }) : s));
    const map = area.segmentAreas(image(), W, H, hidden, []);
    check('隠した部屋は部屋の色だが開かない', [AreaKind.ROOM, null], [map.componentAt(25, 30).kind, map.componentAt(25, 30).roomUuid]);
    check('ほかの部屋はそのまま開く', 'room-b', map.componentAt(75, 30).roomUuid);
}
{
    const green = 0xA8E0C8;
    const manual = seeds.map((s) => (s.uuid === 'room-a' ? Object.assign({}, s, { kind: 'corridor' }) : s))
        .concat([{ uuid: 'marker', type: 'area', x: 75, y: 35, tappable: false, color: green }]);
    const map = area.segmentAreas(image(), W, H, manual, []);
    check('部屋を廊下にした → 廊下・開かない', [AreaKind.CORRIDOR, null], [map.componentAt(25, 30).kind, map.componentAt(25, 30).roomUuid]);
    check('印で色だけ決めた → 部屋のまま開く', [AreaKind.ROOM, 'room-b'], [map.componentAt(75, 30).kind, map.componentAt(75, 30).roomUuid]);
    const painted = area.paintAreas(image(), map, (kind) => area.colorOf(kind, false));
    check('その色で塗る', green, rgbAt(painted, 75, 30));
    const courtyard = area.segmentAreas(image(), W, H, [{ uuid: 'm', type: 'area', x: 50, y: 30, tappable: false, color: green }], []);
    check('塗らない広い区画も印で色を決めれば塗る', [AreaKind.UNKNOWN, green], [courtyard.componentAt(50, 30).kind, courtyard.componentAt(50, 30).color]);
    check('「塗らない」なら色も付けない', [AreaKind.NONE, null], area.applyManualArea(AreaKind.ROOM, [{ uuid: 'm', type: 'area', kind: 'none', color: green }]));
    check('漏れには当てない', [AreaKind.LEAK, null], area.applyManualArea(AreaKind.LEAK, [{ uuid: 'm', type: 'area', color: green }]));
    check('知らない種類は無視', null, area.manualAreaKind('kitchen'));
}

console.log('\n== 部屋の真ん中(段 24・Beta「場所の印を部屋の真ん中に」) ==');
{
    const map = area.segmentAreas(image(), W, H, seeds, []);
    const centers = area.roomCenters(map, []);
    // 箱は線の脇の 1px を戻す前の大きさ(12〜38)。画素の端で持つので maxX は 39
    check('四角の部屋 A は箱の真ん中', { x: 25.5, y: 30.5, minX: 12, minY: 12, maxX: 39, maxY: 49 }, centers['room-a']);
    check('部屋 B も箱の真ん中', [75.5, 30.5], [centers['room-b'].x, centers['room-b'].y]);
    check('廊下は出さない(部屋の 2 つだけ)', ['room-a', 'room-b'], Object.keys(centers).sort());
    check('区画の矢印の地点は出さない', ['room-b'], Object.keys(area.roomCenters(map, ['room-a'])));
}
{
    const hidden = seeds.map((s) => (s.uuid === 'room-a' ? Object.assign({}, s, { tappable: false }) : s));
    check('押せない(イベントで隠した)部屋は出さない', ['room-b'], Object.keys(area.roomCenters(area.segmentAreas(image(), W, H, hidden, []), [])));
    const two = seeds.concat([{ uuid: 'room-c', type: 'room', x: 30, y: 40 }]);
    check('部屋が 2 つの区画(あいまい)は出さない', ['room-b'], Object.keys(area.roomCenters(area.segmentAreas(image(), W, H, two, []), [])));
}
{
    // L 字: 外枠の中に x=40(y 30..50)と y=30(x 40..90)の線。左の縦長と上の横長がつながり、箱の真ん中(50.5, 30.5)は線の上
    // 画像は 200×120(100×60 だと L 字が画像の 20% を超えて「漏れ」になる)
    const LW = 200;
    const LH = 120;
    const px = new Uint8ClampedArray(LW * LH * 4).fill(255);
    const dot = (x, y) => { const i = (y * LW + x) * 4; px[i] = 0; px[i + 1] = 0; px[i + 2] = 0; px[i + 3] = 255; };
    for (let x = 10; x <= 90; x++) { dot(x, 10); dot(x, 50); }
    for (let y = 10; y <= 50; y++) { dot(10, y); dot(90, y); }
    for (let y = 30; y <= 50; y++) dot(40, y);
    for (let x = 40; x <= 90; x++) dot(x, 30);
    const map = area.segmentAreas(px, LW, LH, [{ uuid: 'room-l', type: 'room', x: 20, y: 40 }], []);
    const c = area.roomCenters(map, [])['room-l'];
    check('L 字は区画の中の点(箱の真ん中ではない)', [true, false], [map.componentAt(c.x, c.y).roomUuid === 'room-l', c.x === 50.5 && c.y === 30.5]);
    check('L 字の点は壁から 10px 以上離れる(左の縦長の中)', true, c.x - 10 >= 10 && 40 - c.x >= 10 && c.y - 10 >= 10 && 50 - c.y >= 10);
}
{
    // 真ん中に柱(黒い点)がある部屋: 箱の真ん中は壁に近いので、柱から離れた点へ移る
    const px = image();
    for (let y = 29; y <= 31; y++) for (let x = 24; x <= 26; x++) { const i = (y * W + x) * 4; px[i] = 0; px[i + 1] = 0; px[i + 2] = 0; }
    const map = area.segmentAreas(px, W, H, seeds, []);
    const c = area.roomCenters(map, [])['room-a'];
    const away = Math.hypot(c.x - 25.5, c.y - 30.5);
    check('柱があれば壁から 3px 以上の所へ移る', [true, true], [away >= area.CENTER_MIN_WALL_PX + 1.5, map.componentAt(c.x, c.y).roomUuid === 'room-a']);
}

console.log('\n== 区画 1 つの真ん中(段 26-5。アプリの AreaSegmentationTest と同じ数) ==');
{
    // 20×12: 区画 1 は L 字(上の横の帯 x 0〜13・y 0〜3 と、左の縦の帯 x 0〜3)、区画 2 は x 15〜19 の縦長の部屋
    const W = 20, H = 12;
    const labels = new Int32Array(W * H);
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
        if ((y <= 3 && x <= 13) || x <= 3) labels[y * W + x] = 1;
        else if (x >= 15) labels[y * W + x] = 2;
    }
    const map = { width: W, height: H, labels, components: [null,
        { id: 1, kind: area.AreaKind.CORRIDOR, roomUuid: null, minX: 0, minY: 0, maxX: 13, maxY: 11 },
        { id: 2, kind: area.AreaKind.ROOM, roomUuid: 'r2', minX: 15, minY: 0, maxX: 19, maxY: 11 }] };
    check('L 字の廊下は壁からいちばん遠い角(2.5, 2.5)・縦長の部屋は箱の真ん中', [[2.5, 2.5], [17.5, 6]],
        [1, 2].map((i) => { const c = area.areaCenter(map, map.components[i]); return [c.x, c.y]; }));
    check('部屋の真ん中(roomCenters)は区画 1 つの真ん中と同じ・部屋だけ', ['r2', 17.5, 6], (() => { const r = area.roomCenters(map); return [Object.keys(r).join(), r.r2.x, r.r2.y]; })());
}
console.log(failures === 0 ? `\nすべて通過 (${count} 件)` : `\n${failures} 件の失敗 (${count} 件中)`);
process.exit(failures === 0 ? 0 : 1);
