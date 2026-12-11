/*
 * 施設から中の階へ入る道と、ラベルの重なりほどき。**node で走らせる**。
 *
 *   node src/scripts/js/building.test.js
 *
 * `app.js` は Leaflet と DOM を要求するので丸ごとは読めない。
 * routable.test.js と同じやり方で、**関数の本文だけを取り出して**確かめる ——
 * 写しを置くと、片方だけ直したときに気づけない。
 */
'use strict';

const fs = require('fs');
const path = require('path');
const vm = require('vm');

const appJs = fs.readFileSync(path.join(__dirname, '..', '..', 'Main', 'app.js'), 'utf8');

/** `function 名前(…) { … }` を本文ごと取り出す。見つからなければ失敗にする。 */
function extract(name) {
    const match = appJs.match(new RegExp('function ' + name + '\\([\\s\\S]*?\\n    \\}'));
    if (!match) {
        console.log(`  ${name} を app.js から取り出せませんでした。`);
        process.exit(1);
    }
    return match[0];
}

// floorImages は app.js の中の変数(階 → 画像の URL)。**在る階だけ「中へ」を出す**
// window.KmI18n は英語の画面の目印(段 8-6 の englishBuildingFloorLabel)。ふだんは日本語
const sandbox = { graphData: { nodes: {} }, floorImages: {}, window: {} };
vm.createContext(sandbox);
vm.runInContext(
    extract('normalizeBuildingText') + '\n' + extract('plainFloorLabel') + '\n' + extract('englishBuildingFloorLabel') + '\n' + extract('buildingFloorLinksFor')
        + '\n' + extract('facilityFloorLinks') + '\n;0;',
    sandbox,
    { filename: 'app.js (building)' }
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

heading('building: 施設から中の階へ');
/*
 * 本番の実測に合わせた並び。建物の階は**接続ID**から分かる ——
 * 「4号棟 出入り口」「4号棟 階段」「エレベーター 4号棟」。
 */
sandbox.graphData = {
    nodes: {
        b4: { floor: 'outside', type: 'facility', name: '4号棟' },
        hall: { floor: 'outside', type: 'facility', name: '萩友会館（食堂・保健室）' },
        gateOut: { floor: 'outside', type: 'entrance', transferGroupId: '4号棟 出入り口' },
        gate1: { floor: '1', type: 'entrance', transferGroupId: '4号棟 出入り口' },
        stair1: { floor: '1', type: 'stairs', transferGroupId: '4号棟 階段' },
        stair2: { floor: '2', type: 'stairs', transferGroupId: '4号棟 階段' },
        ev3: { floor: '3', type: 'stairs', transferGroupId: 'エレベーター 4号棟' },
        room2: { floor: '2', type: 'room', name: '第二実習室' },
        other: { floor: '4', type: 'stairs', transferGroupId: 'A階段' },
        hallOut: { floor: 'outside', type: 'entrance', transferGroupId: '萩友会館（食堂・保健室） 出入り口' },
    },
};
sandbox.floorImages = { '1': 'a.png', '2': 'b.png', '3': 'c.png', '4': 'd.png', 'outside': 'e.png' };
const links = sandbox.facilityFloorLinks(sandbox.graphData.nodes.b4);
check('その建物の階だけを、下から順に出す', ['1', '2', '3'], links.map((l) => l.floor));
// 同じ階に候補が複数あるときは**出入口**を選ぶ(入口として分かりやすい)
check('1F は出入口を入口にする', 'gate1', links[0].nodeId);
check('屋外は出さない(いま居る所)', 0, links.filter((l) => l.floor === 'outside').length);
check('別の建物の階段は混ざらない', 0, links.filter((l) => l.nodeId === 'other').length);
// 中の地図がまだ無い建物では**何も出さない**(押せる先の無いボタンを並べない)
check('中の地点が無ければ空', [], sandbox.facilityFloorLinks(sandbox.graphData.nodes.hall));
check('名前が無ければ空', [], sandbox.facilityFloorLinks({ name: '' }));
check('1文字の名前では当てに行かない', [], sandbox.facilityFloorLinks({ name: '池' }));
check('前後の空白は落とす', '4号棟', sandbox.normalizeBuildingText(' 4号棟 '));
check('全角の空白も落とし、大文字は小文字にする', 'a棟', sandbox.normalizeBuildingText('　A　棟　'));

heading('building: 建物の階(平面図 1 枚 = 1 つの階)');
/*
 * 2026-09-24。**中にまだ地点が無くても「中へ」を出す** —— 中をこれから作る建物でも、
 * 平面図を開けるようにするため。手がかり(keywords)はサーバーから届く
 * (`lib/building-floors.php` が正本)。
 */
sandbox.graphData.buildingFloors = [
    { id: 'bldg_library_1f', label: '図書館 1F', keywords: ['図書館', 'メディアセンター'] },
    { id: 'bldg_library_2f', label: '図書館 2F', keywords: ['図書館', 'メディアセンター'] },
    { id: 'bldg_gym1', label: '第一体育館', keywords: ['第一体育館'] },
];
sandbox.floorImages = {
    '1': 'a.png', '2': 'b.png', '3': 'c.png', 'outside': 'e.png',
    'bldg_library_1f': 'l1.png', 'bldg_library_2f': 'l2.png', 'bldg_gym1': 'g.png',
};
sandbox.graphData.nodes.library = { floor: 'outside', type: 'facility', name: 'メディアセンター（図書館）' };
sandbox.graphData.nodes.gym = { floor: 'outside', type: 'facility', name: '第一体育館' };
sandbox.graphData.nodes.libraryCounter = { floor: 'bldg_library_2f', type: 'room', name: 'カウンター' };

const libraryLinks = sandbox.facilityFloorLinks(sandbox.graphData.nodes.library);
check('別名でも結び付く(メディアセンター=図書館)', ['bldg_library_1f', 'bldg_library_2f'], libraryLinks.map((l) => l.floor));
check('押す文字は階の名前', ['図書館 1F', '図書館 2F'], libraryLinks.map((l) => l.label));
check('地点が無い階は寄せ先なしで開く', '', libraryLinks[0].nodeId);
check('地点があればそこへ寄せる', 'libraryCounter', libraryLinks[1].nodeId);
check('関わりの無い建物は混ざらない', ['bldg_gym1'], sandbox.facilityFloorLinks(sandbox.graphData.nodes.gym).map((l) => l.floor));
// 画像が配備されていない階は出さない(押しても真っ白になる)
sandbox.floorImages = { 'outside': 'e.png' };
check('画像が無ければ出さない', [], sandbox.facilityFloorLinks(sandbox.graphData.nodes.library));

/*
 * 2026-11-07、利用者「萩友会館の中の階層を見ようとすると、2 つのはずが 4 つ」。中の階段・出入口の接続 ID にも
 * 建物名が入っていて、建物の階がキャンパスの階としても数えられていた(「bldg_hagitomo_1fF」)
 */
sandbox.graphData.buildingFloors.push(
    { id: 'bldg_hagitomo_1f', label: '萩友会館 1F', keywords: ['萩友会館'] },
    { id: 'bldg_hagitomo_2f', label: '萩友会館 2F', keywords: ['萩友会館'] },
);
sandbox.floorImages = { 'outside': 'e.png', 'bldg_hagitomo_1f': 'h1.png', 'bldg_hagitomo_2f': 'h2.png' };
sandbox.graphData.nodes.hallGate1 = { floor: 'bldg_hagitomo_1f', type: 'entrance', transferGroupId: '萩友会館（食堂・保健室） 出入り口' };
sandbox.graphData.nodes.hallStair1 = { floor: 'bldg_hagitomo_1f', type: 'stairs', transferGroupId: '萩友会館（食堂・保健室） 階段' };
sandbox.graphData.nodes.hallStair2 = { floor: 'bldg_hagitomo_2f', type: 'stairs', transferGroupId: '萩友会館（食堂・保健室） 階段' };
const hallLinks = sandbox.facilityFloorLinks(sandbox.graphData.nodes.hall);
check('建物の階は 1 度だけ(萩友会館は 2 つ)', ['bldg_hagitomo_1f', 'bldg_hagitomo_2f'], hallLinks.map((l) => l.floor));
check('建物の階の押す文字は名前', ['萩友会館 1F', '萩友会館 2F'], hallLinks.map((l) => l.label));
// 2026-11-07、利用者「寮食堂は別の建物」。手がかりの「食堂」を外した
sandbox.graphData.nodes.dormHall = { floor: 'outside', type: 'facility', name: '寮食堂' };
check('寮食堂に萩友会館の階は出さない', [], sandbox.facilityFloorLinks(sandbox.graphData.nodes.dormHall));
check('階の呼び名: 外・数字・建物の階', ['外', '3F', '萩友会館 2F'], ['outside', '3', 'bldg_hagitomo_2f'].map(sandbox.plainFloorLabel));
// 段 8-6(再検証 #25): 英語の画面では建物の地点の英語の名前 + 階。当たる建物が無ければ元の名前
sandbox.window.KmI18n = { lang: 'en' };
sandbox.graphData.nodes.hallEn = { floor: 'outside', type: 'facility', name: 'Shuyu Hall', nameJa: '萩友会館（食堂・保健室）' };
check('英語の画面の建物の階の呼び名', ['Shuyu Hall 2F', '3F'], ['bldg_hagitomo_2f', '3'].map(sandbox.plainFloorLabel));
// 本番で確かめて足した: 名前の頭(「化学工学実習工場 idemitsu ミライチ」)・括弧の中(「メディアセンター（図書館）」)でも当てる
sandbox.graphData.buildingFloors.push({ id: 'bldg_chem_shop', label: '化学工学実習工場' }, { id: 'bldg_library_1f', label: '図書館 1F' });
sandbox.graphData.nodes.chemEn = { floor: 'outside', type: 'facility', name: 'Chemical Engineering Practice Factory', nameJa: '化学工学実習工場 idemitsu ミライチ' };
sandbox.graphData.nodes.libEn = { floor: 'outside', type: 'facility', name: 'Media Center (Library)', nameJa: 'メディアセンター（図書館）' };
check('英語の画面の建物の階の呼び名(名前の頭・括弧の中)', ['Chemical Engineering Practice Factory', 'Media Center (Library) 1F'], ['bldg_chem_shop', 'bldg_library_1f'].map(sandbox.plainFloorLabel));
// 本番で確かめて直した: 英語の画面(name が英語・nameJa が日本語)でも建物の階に結ぶ。押す文字も英語
const hallEnLinks = sandbox.facilityFloorLinks(Object.assign({}, sandbox.graphData.nodes.hall, { name: 'Shuyu Hall', nameJa: sandbox.graphData.nodes.hall.name }));
check('英語の画面でも建物の階に結ぶ(日本語の名前で当てる)', ['bldg_hagitomo_1f', 'bldg_hagitomo_2f'], hallEnLinks.map((l) => l.floor));
check('英語の画面の押す文字は英語の建物名 + 階', ['Shuyu Hall 1F', 'Shuyu Hall 2F'], hallEnLinks.map((l) => l.label));
sandbox.window.KmI18n = { lang: 'ja' };
heading('building: ラベルの重なり');
/*
 * ずらす・隠すの判定。**2px の余白**を持たせてある —— ちょうど接している程度は
 * 読めるので隠さない(隠しすぎると、地図から名前が消えたように見える)。
 * 判定は 2026-10-14 に `Main/label-layout.js` へ移した(引き出し線)。
 */
const labelLayout = require(path.join(__dirname, '..', '..', 'Main', 'label-layout.js'));
const box = (top, left) => ({ top: top, bottom: top + 20, left: left, right: left + 100 });
check('重なっていれば true', true, labelLayout.overlaps(box(0, 0), box(10, 10), 2));
check('離れていれば false', false, labelLayout.overlaps(box(0, 0), box(40, 0), 2));
check('接しているだけなら重なりと見ない', false, labelLayout.overlaps(box(0, 0), box(20, 0), 2));
check('横にずれていれば重ならない', false, labelLayout.overlaps(box(0, 0), box(0, 120), 2));

console.log('');
if (failures === 0) {
    console.log(`すべて通過 (${count} 件)`);
    process.exit(0);
}
console.log(`${failures} 件失敗 (${count} 件中)`);
process.exit(1);
