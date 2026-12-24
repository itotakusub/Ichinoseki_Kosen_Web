/*
 * `map-style.js` の検査。**node で走らせる**(ブラウザを開かずに確かめる)。
 *
 *   node src/scripts/js/map-style.test.js
 *
 * ここで見るのは「どの倍率で何が出るか」。**設定を触っていない人の見た目が
 * 変わっていないこと**が一番大事で、それは目で見ても分からない ——
 * 元の Website は「zoom 1 以上で部屋名、それ未満は建物名」だった。
 */
'use strict';

const fs = require('fs');
const path = require('path');
const vm = require('vm');

/*
 * ブラウザの物を最小限だけ用意して読み込む。
 * `localStorage` は**わざと壊す** —— 読めない環境(プライベートウィンドウ)でも
 * 既定のまま動くことを、こちらで確かめておく。
 */
const sandbox = {
    window: {
        localStorage: {
            getItem() { throw new Error('使えない環境'); },
            setItem() { throw new Error('使えない環境'); },
        },
    },
};
sandbox.window.window = sandbox.window;
vm.createContext(sandbox);
vm.runInContext(
    fs.readFileSync(path.join(__dirname, '..', '..', 'Main', 'map-style.js'), 'utf8'),
    sandbox,
    { filename: 'map-style.js' }
);

const style = sandbox.window.KM_MAP_STYLE;

let failures = 0;
let count = 0;

function check(label, expected, actual) {
    count++;
    const ok = JSON.stringify(expected) === JSON.stringify(actual);
    if (!ok) {
        failures++;
        console.log(`  ${label.padEnd(44)} FAIL  (期待 ${JSON.stringify(expected)} / 実際 ${JSON.stringify(actual)})`);
        return;
    }
    console.log(`  ${label.padEnd(44)} PASS`);
}

function heading(text) {
    console.log(`\n== ${text} ==`);
}

heading('map-style: 壊れた localStorage でも動く');
const tuning = style.load();
check('既定に倒れる', 100, tuning.nodeSize);
check('種類の設定は空', {}, tuning.types);

heading('map-style: 正式にした機能の既定(段 67)');
{
    // 前の版は、表示調整を 1 つ変えただけで全部の値(Beta の OFF も)を覚えていた
    const box = {};
    sandbox.window.localStorage = { getItem: (k) => (k in box ? box[k] : null), setItem: (k, v) => { box[k] = v; } };
    const picks = (t) => [t.betaMemo, t.betaMultiVia, t.betaArrows, t.nodeSize];
    check('初めての人は、メモと経由地を無制限にが ON', [true, true, false, 100], picks(style.load()));
    style.save(style.load());
    const key = Object.keys(box)[0];
    box[key] = JSON.stringify({ betaMemo: false, betaMultiVia: false, betaArrows: true, nodeSize: 120 });
    check('前に覚えた OFF は使わない(ほかの値は残る)', [true, true, true, 120], picks(style.load()));
    style.save(Object.assign(style.load(), { betaMemo: false }));
    check('そのあと自分で OFF にした値は残る', [false, true, true, 120], picks(style.load()));
    sandbox.window.localStorage = { getItem() { throw new Error('使えない環境'); }, setItem() { throw new Error('使えない環境'); } };
}

heading('map-style: 倍率の読み替え');
// アプリの scale と Leaflet の zoom を繋ぐ。ここがずれると全部ずれる
check('zoom 0 は等倍', 1, style.scaleForZoom(0));
check('zoom 1 は 2 倍', 2, style.scaleForZoom(1));
check('zoom -1 は半分', 0.5, style.scaleForZoom(-1));

heading('map-style: 何をどの倍率で出すか');
/*
 * **元の Website と同じ見え方になること。**
 * 引いているとき(zoom 0)は建物名、寄ると(zoom 1)部屋名に入れ替わる。
 */
check('引くと建物名は出る', true, style.isVisible(tuning, 'facility', 0));
check('引くと部屋名は出ない', false, style.isVisible(tuning, 'room', 0));
check('寄ると部屋名が出る', true, style.isVisible(tuning, 'room', 1));
// 段 34(2026-12-07、利用者「Outside のノードの例外を全て撤廃」): 段 33-8 の「外の図の部屋は引いても出る」は外した。部屋はどの階も同じ
check('段 34: 外の部屋名も 1F と同じく引くと出ない・寄ると出る', [[false, false, true], [false, false, true]],
    ['outside', '1'].map((floor) => [-1, 0, 1].map((z) => style.isVisible(tuning, 'room', z, floor))));
check('段 34: defaultShowScale は階を見ない(部屋は寄ってから)', [true, true], [style.defaultShowScale('room') > 0, style.defaultShowScale('facility') === 0]);
check('寄ると建物名は消える', false, style.isVisible(tuning, 'facility', 1));
// 出入口は少し寄ってから(段 50、2026-12-19。それまでは引いても出していた)。始まりは中と高の真ん中の 1.5 倍
check('段 50: 出入口は引くと出ない・1.5 倍から出る・寄っても消えない', [false, false, true, true], [-1, 0, Math.log2(1.5), 3].map((z) => style.isVisible(tuning, 'entrance', z)));
check('段 50: 経路が通る出入口は引いても出せる(eventVisible)。種類を外した人には出さない', [true, false],
    [style.eventVisible(tuning, 'entrance', -2, '1'), style.eventVisible(Object.assign({}, tuning, { types: { entrance: { visible: false } } }), 'entrance', -2, '1')]);
check('段 50: 自分で倍率を決めた人はその倍率のまま', true, style.isVisible(Object.assign({}, tuning, { types: { entrance: { showScale: 0 } } }), 'entrance', -2));
// 通路の点と Wi-Fi ルーターは既定で伏せる(従来の Website も管理者だけだった)
check('通路の点は既定で出さない', false, style.isVisible(tuning, 'road', 3));
check('ルーターは既定で出さない', false, style.isVisible(tuning, 'wifi_router', 3));
check('壁は寄れば出る', true, style.isVisible(tuning, 'wall', 1));

heading('map-style: 層の設定は倍率より強い');
// 「部屋名を消す」を選んだら、どれだけ寄っても出さない
const noRooms = style.load();
noRooms.roomNames = false;
check('部屋名を消したら寄っても出ない', false, style.isVisible(noRooms, 'room', 3));
const withRoads = style.load();
withRoads.roadGraph = true;
check('通路の点は選べば出る', true, style.isVisible(withRoads, 'road', 1));

heading('map-style: 種類ごとの設定');
const hidden = style.load();
hidden.types.stairs = { visible: false };
check('外した種類は出ない', false, style.isVisible(hidden, 'stairs', 3));
const early = style.load();
early.types.room = { showScale: 0 };
check('閾値を下げれば早く出る', true, style.isVisible(early, 'room', -1));

heading('map-style: 既定の形');
check('部屋は円', 'circle', style.typeSetting(tuning, 'room').shape);
check('階段は三角', 'triangle', style.typeSetting(tuning, 'stairs').shape);
// 知らない値が入っていても落ちない(手で書き換えられた localStorage)
const broken = style.load();
broken.types.room = { shape: 'banana' };
check('知らない形は既定へ', 'circle', style.typeSetting(broken, 'room').shape);

heading('map-style: 文字の大きさ');
/*
 * つまみ(50〜200%)を係数にする。**壊れた値でも倒れないこと** ——
 * localStorage は閲覧者の手元にあり、手で書き換えられる。
 * 0 を通すと**地図の字が全部消える**ので、範囲へ丸めてから返す。
 */
check('既定は等倍', 1, style.labelScale(style.load()));
check('150% は 1.5 倍', 1.5, style.labelScale({ labelSize: 150 }));
check('下限より小さくならない', 0.5, style.labelScale({ labelSize: 0 }));
// 上限は 260%(2026-10-30。アプリの文字サイズの上限と同じ)
check('260% まで大きくできる', 2.6, style.labelScale({ labelSize: 260 }));
check('上限より大きくならない', 2.6, style.labelScale({ labelSize: 1000 }));
check('数でなければ等倍', 1, style.labelScale({ labelSize: 'おおきく' }));
check('鍵が無くても等倍', 1, style.labelScale({}));

heading('map-style: 図形');
style.SHAPES.forEach(function (shape) {
    const path = style.shapePath(shape, 7);
    // **空の d を作らない。** 空だと図形が消え、地点が見えなくなる
    check(shape + ' は描ける', true, typeof path === 'string' && path.length > 5 && path[0] === 'M');
});
// 知らない形が来たら円にする(消さない)
check('知らない形は円になる', true, style.shapePath('banana', 7).indexOf('M0,-7') === 0);

heading('map-style: 色');
/*
 * **建物名と部屋名は違う色**(2026-09-03)。
 * 外を引くと建物名、寄ると部屋名へ入れ替わるが、
 * 同じ色の同じ丸だと**入れ替わったことが分からなかった**(利用者の指摘)。
 */
check('部屋と施設は違う色', true, style.color('facility') !== style.color('room'));
check('施設は深い teal', '#0F766E', style.color('facility'));
check('知らない種類にも色はある', '#94A3B8', style.color('teleporter'));

heading('map-style: アプリと同じ既定');
// **2箇所に値がある。**片方だけ直すと、また別物の地図になる
check('施設は六角', 'hexagon', style.typeSetting(tuning, 'facility').shape);
check('施設は大きめ', 130, style.typeSetting(tuning, 'facility').size);
check('部屋は等倍', 100, style.typeSetting(tuning, 'room').size);
check('道の点は小さめ', 70, style.typeSetting(tuning, 'road').size);

heading('map-style: 屋外で拡大したときの建物名(2026-09-25)');
/*
 * 以前は拡大すると屋外でも建物名が消えた。**既定は「薄く残す」**。
 * 屋内はこれまでどおり部屋名へ入れ替わる。アプリの FacilityZoomMode と同じ。
 */
check('既定は faded', 'faded', style.facilityZoomMode(tuning));
check('知らない値は faded', 'faded', style.facilityZoomMode({ facilityZoomed: '??' }));
check('屋外で拡大しても建物名は残る', true, style.isVisible(tuning, 'facility', 1, 'outside'));
check('屋外で拡大したら薄くする', true, style.facilityFaded(tuning, 1, 'outside'));
check('引いているときは薄くしない', false, style.facilityFaded(tuning, 0, 'outside'));
check('屋内は拡大すると消える', false, style.isVisible(tuning, 'facility', 1, '1'));
check('屋内は薄くしない', false, style.facilityFaded(tuning, 1, '1'));
const hideFacility = Object.assign({}, tuning, { facilityZoomed: 'hidden' });
check('「消す」なら屋外でも消える', false, style.isVisible(hideFacility, 'facility', 1, 'outside'));
check('「消す」なら薄くもしない', false, style.facilityFaded(hideFacility, 1, 'outside'));
const showFacility = Object.assign({}, tuning, { facilityZoomed: 'shown' });
check('「そのまま」なら残る', true, style.isVisible(showFacility, 'facility', 1, 'outside'));
check('「そのまま」なら薄くしない', false, style.facilityFaded(showFacility, 1, 'outside'));
const noNames = Object.assign({}, tuning, { roomNames: false });
check('建物名を消していれば出さない', false, style.isVisible(noNames, 'facility', 1, 'outside'));

heading('イベントの地点は引いた倍率でも出す(2026-11-07)');
check('イベントの部屋はいちばん引いても出る', true, style.eventVisible(tuning, 'room', -1, '1'));
check('ふだんの部屋はいちばん引くと出ない(比べ)', false, style.isVisible(tuning, 'room', -1, '1'));
check('部屋名を消していればイベントでも出さない', false, style.eventVisible(noNames, 'room', -1, '1'));
check('外した種類はイベントでも出さない', false, style.eventVisible(hidden, 'stairs', -1, '1'));
check('屋内の建物名は拡大で消える(イベントでも)', false, style.eventVisible(tuning, 'facility', 1, '1'));
check('通路の点はイベントでも出さない', false, style.eventVisible(tuning, 'road', -1, '1'));

heading('軽い表示(2026-10-30、振り返りのフェーズ 2)');
check('既定は自動', 'auto', style.DEFAULTS.liteMode);
check('自動: メモリ 2GB は軽くする', true, style.liteActive({ liteMode: 'auto' }, { deviceMemory: 2, cores: 8 }));
check('自動: 4 コアは軽くする', true, style.liteActive({ liteMode: 'auto' }, { cores: 4 }));
check('自動: データ節約は軽くする', true, style.liteActive({ liteMode: 'auto' }, { saveData: true, cores: 8, deviceMemory: 8 }));
check('自動: 8GB・8 コアは軽くしない', false, style.liteActive({ liteMode: 'auto' }, { deviceMemory: 8, cores: 8 }));
check('自動: 分からなければ軽くしない(Safari は deviceMemory も無い)', false, style.liteActive({ liteMode: 'auto' }, {}));
check('いつも軽く', true, style.liteActive({ liteMode: 'on' }, { deviceMemory: 8, cores: 8 }));
check('軽くしない', false, style.liteActive({ liteMode: 'off' }, { deviceMemory: 1, cores: 2, saveData: true }));

heading('map-style: 地点ごとの表示の優先度(段 7)');
// 中は今まで通り・高はいちばん引いても出す・低は種類の開始より寄ってから
check('中の部屋は今まで通り(引くと出ない)', false, style.priorityVisible(tuning, 'room', 0, '1F', 2));
check('中の部屋は今まで通り(寄ると出る)', true, style.priorityVisible(tuning, 'room', 1, '1F', 2));
check('高の部屋は引いても出る', true, style.priorityVisible(tuning, 'room', -1, '1F', 1));
check('高でも建物名は寄ると消える(外の薄くする設定は別)', false, style.priorityVisible(tuning, 'facility', 1, '1F', 1));
check('低の部屋は 2 倍では出ない', false, style.priorityVisible(tuning, 'room', 1, '1F', 3));
check('低の部屋は 4 倍で出る', true, style.priorityVisible(tuning, 'room', 2, '1F', 3));
check('低の建物は引くと出ない(1 倍から)', false, style.priorityVisible(tuning, 'facility', -1, 'outside', 3));
check('低の建物は 1 倍で出る', true, style.priorityVisible(tuning, 'facility', 0, 'outside', 3));
check('高でも部屋名を消したら出ない', false, style.priorityVisible(noRooms, 'room', 3, '1F', 1));

console.log('');
if (failures === 0) {
    console.log(`すべて通過 (${count} 件)`);
    process.exit(0);
}
console.log(`${failures} 件 失敗 (${count} 件中)`);
process.exit(1);
