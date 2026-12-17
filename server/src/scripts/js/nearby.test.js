// 近くの場所(段 43。2026-12-17。Main/nearby.js)。  node src/scripts/js/nearby.test.js
// 同じ見本をアプリの EntryNearbyTest.kt にも置く(決まりをそろえる)
'use strict';
const near = require('../../Main/nearby.js');
let failed = 0;
function check(name, expected, actual) {
    const ok = JSON.stringify(expected) === JSON.stringify(actual);
    if (!ok) failed++;
    console.log((ok ? 'PASS ' : 'FAIL ') + name + (ok ? '' : ' 期待 ' + JSON.stringify(expected) + ' 実際 ' + JSON.stringify(actual)));
}
const order = (floor) => (floor === 'outside' ? 0 : Number(floor) || 100);
const places = [
    { name: '遠い部屋', floor: '1', x: 600, y: 400 },
    { name: 'となり', floor: 1, x: 130, y: 100 },
    { name: '3F の部屋', floor: '3', x: 100, y: 100 },
    { name: 'B', floor: '2', x: 100, y: 100 },
    { name: 'A', floor: '2', x: 900, y: 900 },
    { name: '外', floor: 'outside', x: 100, y: 100 },
    { name: '位置が無い', floor: '1', x: undefined, y: 5 },
];
const found = near.rank(places, { floor: '1', x: 100, y: 100 }, { floorOrder: order });
check('同じ階を近い順(1m = 10 画素)・位置の無いものは出さない', [['となり', 3], ['遠い部屋', Math.round(Math.hypot(500, 300) / 10 * 10) / 10]], found.same.map((r) => [r.place.name, Math.round(r.meters * 10) / 10]));
check('ほかの階は階の近い順 → 下の階から → 名前の順(図の上の位置は比べない)', ['外', 'A', 'B', '3F の部屋'], found.other.map((p) => p.name));
check('数の上限・ほかの階を出さない', [1, 0], (() => { const f = near.rank(places, { floor: '1', x: 100, y: 100 }, { limit: 1, otherLimit: 0 }); return [f.same.length, f.other.length]; })());
check('もとの並びを変えない', '遠い部屋', places[0].name);
check('距離の言葉(10m に丸める・近すぎれば「すぐそば」・読めなければ空)', ['すぐそば', '直線で約 10 m', '直線で約 20 m', '直線で約 130 m', '', ''],
    [4.9, 5, 24, 126, NaN, -1].map(near.distanceText));
process.exit(failed ? 1 : 0);
