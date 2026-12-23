/*
 * ストリートビュー(360°)の見る画面の計算(2026-11-07、段 6。Main/panorama-viewer.js の KmPanoramaMath)。**node で走らせる**。
 *
 *   node src/scripts/js/panorama.test.js
 */
'use strict';

const path = require('path');
const math = require(path.join(__dirname, '..', '..', 'Main', 'panorama-viewer.js'));

let failures = 0;
let count = 0;

function check(label, expected, actual) {
    count++;
    if (JSON.stringify(expected) !== JSON.stringify(actual)) {
        failures++;
        console.log(`  ${label.padEnd(44)} FAIL  (期待 ${JSON.stringify(expected)} / 実際 ${JSON.stringify(actual)})`);
        return;
    }
    console.log(`  ${label.padEnd(44)} PASS`);
}

const round = (value) => Math.round(value * 1000) / 1000;

console.log('\n== panorama: 向き・視野 ==');
check('見上げ・見下ろしは ±85° まで', [85, -85, 10], [math.clampPitch(120), math.clampPitch(-90), math.clampPitch(10)]);
check('視野は 30〜100°・数でなければ 75°', [30, 100, 60, 75], [math.clampFov(5), math.clampFov(500), math.clampFov(60), math.clampFov('x')]);
check('向きは 0 以上 360 未満', [350, 10, 0, 0], [math.wrapYaw(-10), math.wrapYaw(370), math.wrapYaw(360), math.wrapYaw(undefined)]);

console.log('\n== panorama: 指の動き ==');
// 写真を掴んで動かす: 右へ動かすと左を向く(yaw が減る)・下へ動かすと上を向く
const drag = math.dragDelta(100, 50, 60, 600);
check('右へ 100px(視野 60°・高さ 600px)→ 左へ 10°', -10, round(drag.yaw));
check('下へ 50px → 上へ 5°', 5, round(drag.pitch));
check('高さ 0 でも割り算で壊れない', true, Number.isFinite(math.dragDelta(10, 10, 60, 0).yaw));
check('2 本の指を広げると拡大(視野が狭く)', 40, math.pinchFov(80, 100, 200));
check('狭めると広く(上限 100°)', 100, math.pinchFov(80, 200, 100));
check('間隔が 0 なら変えない', 80, math.pinchFov(80, 0, 100));
check('ホイールを手前(負)で拡大・奥で縮小', [true, true], [math.wheelFov(75, -100) < 75, math.wheelFov(75, 100) > 75]);

console.log('\n== panorama: 地図の上の針 ==');
// heading = 写真の真ん中が地図のどの向きか(地図の上 = 0°・時計回り)
check('向きが無ければ針は出さない', [null, null], [math.facing(null, 30), math.needleRotation(undefined, 30)]);
check('写真の真ん中が地図の右(90°)を向き、右へ 30° 見回す → 120°', 120, math.facing(90, 30));
check('針はその逆(地図の上を指す)', 240, math.needleRotation(90, 30));
check('真ん中が地図の上で正面を見ていれば針は真上', 0, math.needleRotation(0, 0));

console.log('\n== panorama: 写真 ==');
check('上限より小さければそのまま', { width: 4096, height: 2048, scaled: false }, math.textureSize(4096, 2048, 8192));
check('端末の上限 4096 なら 2:1 のまま縮める', { width: 4096, height: 2048, scaled: true }, math.textureSize(8000, 4000, 4096));
check('端末が大きくても 8192 まで', { width: 8192, height: 4096, scaled: true }, math.textureSize(16384, 8192, 16384));
const hash = 'a'.repeat(64);
check('取り先はハッシュから作る', '/api/panorama.php?h=' + hash, math.photoUrl(hash));
check('ハッシュの形でなければ作らない(大文字・短い・パス)', [null, null, null], [math.photoUrl('A'.repeat(64)), math.photoUrl('abc'), math.photoUrl('../x')]);

/*
 * 歩く矢印(2026-12-23、段 59 の A)。座標は Web の形(y は上へ増える)・1m = 10 単位
 */
console.log('\n== panorama: 歩く矢印(段 59 の A) ==');
const o = { x: 100, y: 100 };
check('方角: 上・右・下・左', [0, 90, 180, 270],
    [math.bearing(o, { x: 100, y: 200 }), math.bearing(o, { x: 200, y: 100 }), math.bearing(o, { x: 100, y: 0 }), math.bearing(o, { x: 0, y: 100 })]);
check('方角: 右上は 45°・同じ位置は null', [45, null], [round(math.bearing(o, { x: 150, y: 150 })), math.bearing(o, { x: 100, y: 100 })]);
check('方角の差: 350° と 10° は 20°・90° と 270° は 180°', [20, 180], [math.angleGap(350, 10), math.angleGap(90, 270)]);
const photo = [{ sha256: 'c'.repeat(64), heading: 0 }];
const sv = (id, x, y, over) => Object.assign({ id: id, floor: '3', x: x, y: y, label: id, panoramas: photo }, over);
const here = sv('here', 100, 100);
const points = [
    here,
    sv('north', 100, 200),             // 上 10m
    sv('north-far', 105, 300),         // 上 20m(上と 25° 以内で重なる → 近い方だけ)
    sv('east', 350, 100),              // 右 25m
    sv('too-far', 100, -250),          // 下 35m(30m を超える)
    sv('other-floor', 50, 100, { floor: '4' }),
    sv('no-photo', 100, 50, { panoramas: [] }),
    sv('bad-photo', 60, 60, { panoramas: [{ sha256: '../x' }] }),
];
const walked = math.walkLinks(here, points);
check('30m 以内・同じ階・写真あり・自分以外。重なる方角は近い方', ['north', 'east'], walked.map((l) => l.point.id));
check('方角と m(1m = 10 単位)', [[0, 10], [90, 25]], walked.map((l) => [l.bearing, l.meters]));
check('30m ちょうどは出す', ['edge'], math.walkLinks(here, [sv('edge', 100, 400)]).map((l) => l.point.id));
const ring = Array.from({ length: 10 }, (_, i) => sv('p' + i, 100 + Math.sin(i * 36 * Math.PI / 180) * (50 + i), 100 + Math.cos(i * 36 * Math.PI / 180) * (50 + i)));
check('6 本まで(近い順)', ['p0', 'p1', 'p2', 'p3', 'p4', 'p5'], math.walkLinks(here, ring).map((l) => l.point.id));
check('ここや一覧が無ければ空', [[], []], [math.walkLinks(null, points), math.walkLinks(here, null)]);
check('矢印: 向いている方角から見た角度(東を向いて北の点 → 270°)', 270, math.linkRotation(0, 90));
check('矢印: 向きが分からなければ回さない', null, math.linkRotation(90, null));
check('進んだ先: 向いている方角を保つ(東を向き、先の写真が北向き → yaw 90°)', 90, math.carryYaw(90, 0));
check('進んだ先: どちらかに向きが無ければ真ん中(0)', [0, 0], [math.carryYaw(null, 0), math.carryYaw(90, null)]);

/*
 * 向きを決める道具(段 59 の B)。目印を真ん中の線に合わせたとき、向き = 目印の方角 − 回した角度
 */
console.log('\n== panorama: 向きを決める(段 59 の B) ==');
check('目印が東(90°)で、右へ 30° 回して合わせた → 60°', 60, math.headingFor(90, 30));
check('正面を地図の上にする(左へ 20° 回した = yaw 340°)→ 20°', 20, math.headingFor(0, 340));
check('0 未満・360 以上にならない(0 − 0 は 0・0 − 0.1 は 359.9)',[0, 359.9], [math.headingFor(0, 0), math.headingFor(0, 0.1)]);
check('小数 1 桁に丸める・360 に丸まったら 0', [12.3, 0], [math.headingFor(12.34, 0), math.headingFor(359.97, 0)]);
check('決めた向きで見ると、目印の方角を向く(facing と往復)', 90, math.facing(math.headingFor(90, 30), 30));

console.log('');
if (failures === 0) {
    console.log(`すべて通過 (${count} 件)`);
    process.exit(0);
}
console.log(`${failures} 件失敗 (${count} 件中)`);
process.exit(1);
