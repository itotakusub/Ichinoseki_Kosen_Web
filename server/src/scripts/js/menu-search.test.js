/*
 * `admin/assets/js/menu-search.js` の検査(2026-12-11、段 37-5 の A2)。**node で走らせる**。
 *
 *   node src/scripts/js/menu-search.test.js
 *
 * 項目は sidebar.php の $menuIndex と同じ形(英語名は画面では KM_I18N.en から足す。ここでは手で入れる)。
 */
'use strict';

const path = require('path');
const ms = require(path.join(__dirname, '..', '..', 'admin', 'assets', 'js', 'menu-search.js'));

let failures = 0;
let count = 0;
function check(label, expected, actual) {
    count++;
    const a = JSON.stringify(actual);
    const e = JSON.stringify(expected);
    if (a === e) {
        console.log('  ok   ' + label);
    } else {
        failures++;
        console.log('  FAIL ' + label + '\n       expected ' + e + '\n       actual   ' + a);
    }
}

const items = [
    { id: 'index', label: 'ダッシュボード', en: 'Dashboard', groupLabel: '', aliases: ['ホーム', 'home'] },
    { id: 'mapEditor', label: '地図編集', en: 'Map editor', groupLabel: '地図', groupEn: 'Map', aliases: ['地点', 'ノード', 'node'] },
    { id: 'mapPublish', label: '地図の配信', en: 'Map delivery', groupLabel: 'アプリ', groupEn: 'App', aliases: ['配信', 'アクセスコード'] },
    { id: 'downloads', label: 'アプリの配布', en: 'App distribution', groupLabel: 'アプリ', groupEn: 'App', aliases: ['apk', 'ダウンロード'] },
    { id: 'staffRequests', label: '教職員の申請', en: 'Staff requests', groupLabel: '人', groupEn: 'People', aliases: ['承認'] },
    { id: 'taskmgr', label: 'タスクマネージャー', en: 'Task manager', groupLabel: '運用', groupEn: 'Operations', aliases: ['docker', 'コンテナ'] },
];
const ids = (list) => list.map((item) => item.id);

console.log('normalize');
check('全角の英字は半角・小文字に', 'apk', ms.normalize('ＡＰＫ'));
check('カタカナはひらがなに', 'あぷり', ms.normalize('アプリ'));
check('空白は 1 つに詰めて端を落とす', 'map editor', ms.normalize('  Map　 editor '));
check('null は空', '', ms.normalize(null));

console.log('search');
check('日本語名の頭', ['mapEditor', 'mapPublish'], ids(ms.search(items, '地図')));
check('英語名でも引ける(大文字小文字は問わない)', ['taskmgr'], ids(ms.search(items, 'TASK')));
check('英語名の 2 語目の頭', ['taskmgr'], ids(ms.search(items, 'manager')));
check('別名で引ける(apk → アプリの配布)', ['downloads'], ids(ms.search(items, 'APK')));
check('ひらがなでカタカナの名前を引ける', ['downloads'], ids(ms.search(items, 'あぷりの')));
check('組の名前でも引ける(名前で当たるものが先)', ['downloads', 'mapPublish'], ids(ms.search(items, 'アプリ')));
check('空白で区切ると全部を含むものだけ', ['mapPublish'], ids(ms.search(items, '地図 配信')));
check('当たらなければ空', [], ids(ms.search(items, 'zzz')));
check('空の言葉は何も返さない', [], ids(ms.search(items, '   ')));
check('件数の上限', 1, ms.search(items, 'a', 1).length);
check('名前の頭は別名だけより上', true, ms.score(items[3], 'アプリ') > ms.score(items[2], 'アプリ'));

console.log('pushRecent');
check('先頭に足す', ['b', 'a'], ms.pushRecent(['a'], 'b'));
check('同じものは前へ移す(重ねない)', ['a', 'b', 'c'], ms.pushRecent(['b', 'a', 'c'], 'a'));
check('5 件まで', ['f', 'a', 'b', 'c', 'd'], ms.pushRecent(['a', 'b', 'c', 'd', 'e'], 'f'));
check('壊れた値は捨てる', ['x'], ms.pushRecent('oops', 'x'));
check('文字でないものは捨てる', ['x', 'a'], ms.pushRecent([1, null, 'a'], 'x'));

console.log('');
console.log(failures === 0 ? `すべて通過 ${count} 件` : `失敗 ${failures} 件 / ${count} 件`);
process.exit(failures === 0 ? 0 : 1);
