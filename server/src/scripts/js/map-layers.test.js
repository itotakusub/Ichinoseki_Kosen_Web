/*
 * 地図のレイヤー(航空写真・詳細図)とストリートビューの試しの計算(2026-12-24、段 68。Main/map-layers.js の KmMapLayers)。**node で走らせる**。
 * 配る一覧(Main/Picture/layers/*.json)の中身も、ここで見る。
 *
 *   node src/scripts/js/map-layers.test.js
 */
'use strict';

const fs = require('fs');
const path = require('path');
const core = require(path.join(__dirname, '..', '..', 'Main', 'map-layers.js'));
const pano = require(path.join(__dirname, '..', '..', 'Main', 'panorama-viewer.js'));

let failures = 0;
let count = 0;
function check(label, expected, actual) {
    count++;
    const ok = JSON.stringify(expected) === JSON.stringify(actual);
    if (!ok) failures++;
    console.log(`  ${label.padEnd(44)} ${ok ? 'PASS' : `FAIL  (期待 ${JSON.stringify(expected)} / 実際 ${JSON.stringify(actual)})`}`);
}

console.log('\n== map-layers: 切り替えと絵 ==');
check('覚えた値はそのまま・知らない値と初めては航空写真', ['detail', 'plan', 'photo', 'photo'], [core.mode('detail'), core.mode('plan'), core.mode('x'), core.mode(null)]);
check('絵の URL', '/api/floor-image.php?layer=photo&piece=2-hall1&v=ab%26c', core.url('photo', '2-hall1', 'ab&c'));
check('形の違う名前・種類は出さない', [null, null, null], [core.url('photo', '../x', 'v'), core.url('photo', '2-hall1/..', 'v'), core.url('still', '2-hall1', 'v')]);
const index = {
    ver: 'v1',
    floors: { 2: [{ id: '2-hall1', box: [780, 759, 797, 1053], ceiling: 2.5 }, { id: '2-bad', box: [1, 2, 3] }, { id: '../x', box: [0, 0, 1, 1] }, { id: '2-flip', box: [9, 0, 1, 1] }] },
    points: [
        { id: '2-04', floor: '2', x: 100, y: 200, heading: 90, still: '2-04', to: ['2-d01'] },
        { id: '2-d01', floor: '2', x: 150, y: 200, heading: 0, still: 'dummy', dummy: true, to: ['2-04'] },
        { id: '2-05', floor: '2', x: 100, y: 260, heading: 0, still: '2-05', to: [] },
        { id: 'x', floor: '2', x: 'a', y: 0, still: 'dummy' },
    ],
};
check('枠のそろった廊下だけ・無い階は空', [['2-hall1'], []], [core.pieces(index, '2').map((p) => p.id), core.pieces(index, '4')]);
check('一覧が読めないときも空', [], core.pieces(null, '2'));
check('枠 → Leaflet の [[y, x], [y, x]]', [[759, 780], [1053, 797]], core.bounds(index.floors[2][0]));
check('天井は低い方と高い方・分からなければ null', [[2.4, 2.6], null], [core.ceilings([{ ceiling: 2.6 }, { ceiling: null }, { ceiling: 2.4 }]), core.ceilings([{ ceiling: null }])]);

console.log('\n== map-layers: ストリートビューの試し ==');
const points = core.points(index, false);
check('位置の無い点は除く・ID に印を付ける', ['trial-2-04', 'trial-2-d01', 'trial-2-05'], points.map((p) => p.id));
check('ダミーは名前で分かる', ['2 階の廊下', '2 階の廊下(まだ写真がありません)'], points.slice(0, 2).map((p) => p.label));
check('写真は名前で取る・ふつうの写真は今までどおり', ['/api/floor-image.php?layer=still&piece=2-04&v=v1', '/api/floor-image.php?layer=still&piece=dummy&v=v1', '/api/panorama.php?h=' + 'a'.repeat(64)],
    [pano.photoSrc(points[0].panoramas[0]), pano.photoSrc(points[1].panoramas[0]), pano.photoSrc({ sha256: 'a'.repeat(64) })]);
check('1 地点だけ見せるページの写真は、トークンの形が合うときだけ street.php から(段 70)', ['/street.php?t=' + '0a'.repeat(24) + '&photo=1', null],
    [pano.photoSrc({ oneToken: '0a'.repeat(24) }), pano.photoSrc({ oneToken: '../x' })]);
check('形の違う名前の写真は取らない', [null, null, null], [pano.photoSrc({ still: '../2-04' }), pano.photoSrc({ still: '2-4' }), pano.photoSrc(null)]);
const links = pano.walkLinks(points[0], points);
check('矢印は見通せる点へだけ(2-05 は近くても壁の向こう)・模式図の長さは出さない', [['trial-2-d01', 90, null]], links.map((l) => [l.point.id, l.bearing, l.meters]));
const line = [{ id: 'd', x: 0, y: 0, dummy: true }, { id: 'a', x: 10, y: 0 }, { id: 'b', x: 40, y: 0 }, { id: 'c', x: 100, y: 0 }];
check('間引き: 写真のある点が先・重なるダミーは出さない', ['a', 'b', 'c'], core.thin(line, 1, 30, []).map((p) => p.id));
check('間引き: 寄れば全部・先に出ている点とも重ねない', [4, ['c']], [core.thin(line, 10, 30, []).length, core.thin(line, 1, 50, [{ x: 20, y: 0 }]).map((p) => p.id)]);

console.log('\n== map-layers: 配る一覧と絵がそろっているか ==');
const dir = path.join(__dirname, '..', '..', 'Main', 'Picture', 'layers');
if (!fs.existsSync(path.join(dir, 'layers.json'))) {
    console.log('  絵が無い(公開の控えには載せない)ので見ない');
} else {
    const has = (name) => fs.existsSync(path.join(dir, name));
    const layers = JSON.parse(fs.readFileSync(path.join(dir, 'layers.json'), 'utf8'));
    const street = JSON.parse(fs.readFileSync(path.join(dir, 'street.json'), 'utf8'));
    const pieces = Object.keys(layers.floors).flatMap((floor) => core.pieces(layers, floor));
    check('廊下は 2 階と 3 階に 3 本ずつ・写真と詳細図がある', [['2', '3'], 6, []],
        [Object.keys(layers.floors), pieces.length, pieces.filter((p) => !has(p.id + '.photo.webp') || !has(p.id + '.detail.svg')).map((p) => p.id)]);
    check('点の写真(とダミー)がすべてある', [], street.points.filter((p) => !has(p.still + '.pano.webp')).map((p) => p.id));
    const ids = new Set(street.points.map((p) => p.id));
    check('見通せる点は同じ階・互いに・一覧の中', [], street.points.filter((p) => p.to.some((id) => !ids.has(id) || id[0] !== p.floor
        || !street.points.find((q) => q.id === id).to.includes(p.id))).map((p) => p.id));
    const used = new Set(street.points.map((p) => p.still));
    check('使っていない写真を置いていない', [], fs.readdirSync(dir).filter((name) => name.endsWith('.pano.webp') && !used.has(name.replace('.pano.webp', ''))));
    check('詳細図に台本や外への参照が無い', [], fs.readdirSync(dir).filter((name) => name.endsWith('.svg')
        && /<script|on\w+=|href|<image|<foreignObject/i.test(fs.readFileSync(path.join(dir, name), 'utf8'))));
}

console.log('');
console.log(failures === 0 ? `すべて通過 (${count} 件)` : `${failures} 件失敗 (${count} 件中)`);
process.exit(failures === 0 ? 0 : 1);