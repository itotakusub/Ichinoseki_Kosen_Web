/*
 * 場所の検索の一致率(Main/search-rank.js。2026-10-23、利用者の指示「一致率順に」)。**node で走らせる**。
 *
 *   node src/scripts/js/search-rank.test.js
 *
 * search-rank.js は DOM を使わない純粋関数なので、そのまま読む(写しを置かない)。
 */
'use strict';

const path = require('path');
const rank = require(path.join(__dirname, '..', '..', 'Main', 'search-rank.js'));

let failures = 0;
let count = 0;
function check(label, expected, actual) {
    count++;
    const ok = JSON.stringify(expected) === JSON.stringify(actual);
    if (!ok) failures++;
    console.log(`  ${label.padEnd(48)} ${ok ? 'PASS' : 'FAIL'}`);
    if (!ok) console.log('    期待: ' + JSON.stringify(expected) + '\n    実際: ' + JSON.stringify(actual));
}
const names = (items) => items.map((item) => item.name);

console.log('== search-rank: 文字のそろえ方 ==');
check('全角・半角・大文字・カタカナ・空白を同じに', ['といれ', 'といれ', '2e', '2e', 'a3'],
    [rank.normalize('トイレ'), rank.normalize('ﾄｲﾚ'), rank.normalize('２Ｅ'), rank.normalize('2 e'), rank.normalize('A-3')]);

console.log('== search-rank: 並び ==');
const items = [
    { name: '第二実習室', extras: ['管-105'], floor: '1' },
    { name: '実習室', floor: '2' },
    { name: '機械実習工場', floor: 'outside' },
    { name: '女子トイレ', extras: ['WC'], floor: '1' },
    { name: 'トイレ', floor: '2' },
    { name: 'たこ焼き屋さん本舗', extras: ['21', '模擬店'], floor: 'outside' },
    { name: '2E の展示', extras: ['2E 管-209', '32'], floor: '2' },
];
check('完全一致 → 前方一致 → 途中(同じ点なら短い方)', [['実習室', '第二実習室'], ['実習室', '第二実習室', '機械実習工場']], [names(rank.rank(items, '実習室')), names(rank.rank(items, '実習'))]);
check('同じ点ならいまの階が先(トイレ: 完全一致が先頭)', ['トイレ', '女子トイレ'], names(rank.rank(items, 'といれ', { floor: '1' })));
check('別名(企画の番号・部屋番号)でも当たる・名前より下', ['たこ焼き屋さん本舗'], names(rank.rank(items, '21')));
check('部屋番号の一部(管-209)で当たる', ['2E の展示'], names(rank.rank(items, '209')));
check('空白で区切った言葉は全部当たるものだけ', ['たこ焼き屋さん本舗'], names(rank.rank(items, 'たこ 模擬店')));
check('当たらなければ空・空の言葉も空', [[], []], [names(rank.rank(items, 'ゴミ箱')), names(rank.rank(items, '  '))]);
check('上限で切る', 1, rank.rank(items, '室', { limit: 1 }).length);
check('点数: 完全 1000 > 前方 800 > 語の頭 600 > 途中 400', [1000, 800, 600, 400],
    [rank.fieldScore('トイレ', 'といれ'), rank.fieldScore('トイレ前', 'といれ'), rank.fieldScore('1F トイレ', 'といれ'), rank.fieldScore('女子トイレ', 'といれ')]);

console.log('== search-rank: 言い換えと階の順(2026-11-22、検証 #5・#16・#36) ==');
const toilets = [
    { name: '男WC 萩友会館', floor: 'bldg_hagitomo_1f' },
    { name: 'トイレ', floor: '1' },
    { name: '女子WC 専攻科・教育棟', floor: '5' },
    { name: '女子WC 専攻科・教育棟', floor: '3' },
    { name: '女子WC 専攻科・教育棟', floor: '4' },
    { name: '多目的室', floor: '2' },
];
check('「トイレ」で WC の名前も当たる・打ったとおりの名前が先', ['トイレ', '男WC 萩友会館', '女子WC 専攻科・教育棟', '女子WC 専攻科・教育棟', '女子WC 専攻科・教育棟'], names(rank.rank(toilets, 'トイレ')));
check('「お手洗い」「restroom」でも当たる', [5, 5], [rank.rank(toilets, 'お手洗い').length, rank.rank(toilets, 'restroom').length]);
check('同じ名前は階の順(3F → 4F → 5F)', ['3', '4', '5'], rank.rank(toilets, '女子WC').map((i) => i.floor));
check('階の並びの数(外・数・建物の階・分からない)', [0, 2, 3, 999], [rank.floorOrder('outside'), rank.floorOrder('2'), rank.floorOrder('bldg_hagitomo_3f'), rank.floorOrder('roof')]);

console.log('== search-rank: 同じ名前はまとめて階の順(2026-11-23、段 8-3。再検証 #16・#36・N5) ==');
const fl = (list) => list.map((i) => i.floor);
// 上の検索欄で「1号棟」が 2F・外・1F・3F の順だった(いまの階 2F だけ先に出ていた)
const bldg1 = [{ name: '1号棟', floor: '2' }, { name: '1号棟', floor: 'outside' }, { name: '1号棟', floor: '1' }, { name: '1号棟', floor: '3' }];
check('同じ名前はいまの階に関わらず 1F → 2F → 3F → 外', ['1', '2', '3', 'outside'], fl(rank.rank(bldg1, '1号棟', { floor: '2' })));
// 経路の欄で「1号棟」を探すと「1号棟 階段 2F」→「1号棟 中央階段 2F」→「1号棟 階段 1F」だった
const stairs1 = [
    { name: '1号棟 階段', floor: '2' }, { name: '1号棟 中央階段', floor: '2' }, { name: '1号棟 階段', floor: '1' }, { name: '1号棟 中央階段', floor: '1' },
];
check('同じ名前の組は離れない(階段 1F・2F → 中央階段 1F・2F)', ['1号棟 階段@1', '1号棟 階段@2', '1号棟 中央階段@1', '1号棟 中央階段@2'],
    rank.rank(stairs1, '1号棟', { floor: '2' }).map((i) => i.name + '@' + i.floor));
// 「男WC 管理・教育棟」が 3F・1F・2F の順だった(いまの階 3F)
const wc = [{ name: '男WC 管理・教育棟', floor: '3' }, { name: '男WC 管理・教育棟', floor: '1' }, { name: '男WC 管理・教育棟', floor: '2' }];
check('いまの階が 3F でも 1F → 2F → 3F', ['1', '2', '3'], fl(rank.rank(wc, '男WC', { floor: '3' })));
// 組どうしでは、いまの階を含む組が先(同じ点のとき)
const groupsHere = [{ name: '女WC 1号棟', floor: '1' }, { name: '女WC 2号棟', floor: '3' }, { name: '女WC 2号棟', floor: '1' }];
// 段 50(2026-12-19): 点が同じ組どうしは近い順
{
    const far = [{ name: '女WC A棟', floor: '5' }, { name: '女WC 管理・教育棟', floor: '2' }, { name: '女WC 体育館', floor: 'outside' }, { name: '女WC 図書館', floor: 'bldg_library_1f' }];
    check('段 50: 開いている階に近い組が先(外と建物の階はどちらも後ろ。その中は名前の順)', ['2', '5', 'bldg_library_1f', 'outside'], fl(rank.rank(far, '女WC', { floor: '1' })));
    const spots = { '男WC 東': { floor: '1', x: 900, y: 0 }, '男WC 西の端': { floor: '1', x: 100, y: 0 }, '男WC 上': { floor: '2', x: 0, y: 0 } };
    const same = Object.keys(spots).map((name) => ({ name: name, floor: spots[name].floor }));
    const pointOf = (item) => spots[item.name];
    check('段 50: 今いる場所があれば、同じ階の中は近い順', ['男WC 西の端', '男WC 東', '男WC 上'], names(rank.rank(same, '男WC', { floor: '1', at: { floor: '1', x: 0, y: 0 }, pointOf: pointOf })));
    check('段 50: 今いる場所が無ければ名前の短い方(今までどおり)', ['男WC 東', '男WC 西の端', '男WC 上'], names(rank.rank(same, '男WC', { floor: '1' })));
    const exact = [{ name: '実習室', floor: '5' }, { name: '実習室 準備', floor: '1' }];
    check('段 50: 遠くても、よく当たる方が先', ['実習室', '実習室 準備'], names(rank.rank(exact, '実習室', { floor: '1' })));
}
check('組どうしは いまの階を含む組が先', ['女WC 2号棟', '女WC 2号棟', '女WC 1号棟'], names(rank.rank(groupsHere, '女WC', { floor: '3' })));
check('検索の階の順は外が後ろ(ジャンルの一覧の floorOrder は外が先頭のまま)', [1, 3, 900, 999], [rank.searchFloorOrder('1'), rank.searchFloorOrder('bldg_x_3f'), rank.searchFloorOrder('outside'), rank.searchFloorOrder('roof')]);

console.log('== search-rank: 番号で探す(2026-10-30) ==');
const numbered = [
    { name: '講義室8', floor: '1' },
    { name: '電算部', extras: ['8', '12'], numbers: ['8', '12'], floor: '2' },
    { name: '写真部', extras: ['80'], numbers: ['80'], floor: '2' },
    { name: 'A棟の展示', extras: ['A-1'], numbers: ['A-1'], floor: '3' },
];
check('番号そっくりが名前の一部より先・頭だけ(80)は後', ['電算部', '写真部', '講義室8'], names(rank.rank(numbered, '8')));
check('全角・ハイフンの揺れでも番号', [['電算部'], ['A棟の展示']], [names(rank.rank(numbered, '１２')), names(rank.rank(numbered, 'a1')).slice(0, 1)]);

console.log('== search-rank: もしかして(2026-10-30) ==');
check('ローマ字にそろえる(拗音・促音・長音)', ['rettsupureidensan', 'chookyori', 'densan'],
    [rank.romaji('レッツプレイでんさん'), rank.romaji('ちょーきょり'), rank.romaji('でんさん')]);
const places = [
    { name: '第一体育館', floor: 'outside' },
    { name: 'Let\'s play Densan!', extras: ['第二実習室', 'でんさん'], floor: '1' },
    { name: '図書館', floor: 'outside' },
    { name: 'たこ焼き屋さん本舗', floor: 'outside' },
];
check('打ち間違い(体育舘)→ 第一体育館', '第一体育館', (rank.suggest(places, '体育舘') || {}).name);
check('ローマ字で打った(densan)→ 読みの欄のでんさん', 'Let\'s play Densan!', (rank.suggest(places, 'densan') || {}).name);
check('ひらがなの打ち間違い(でんさm)', 'Let\'s play Densan!', (rank.suggest(places, 'でんさｍ') || {}).name);
check('遠いもの・短い言葉には出さない', [null, null], [rank.suggest(places, 'めろんぱん'), rank.suggest(places, 'え')]);
console.log('');
if (failures > 0) {
    console.log(`失敗 ${failures} 件(全 ${count} 件)`);
    process.exit(1);
}
console.log(`すべて通過 (${count} 件)`);
