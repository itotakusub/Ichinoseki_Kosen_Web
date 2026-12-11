/*
 * 場所の自分のメモ(Main/room-memo.js。2026-11-24、段 20。Beta「場所に自分のメモを書く(この端末の中だけ)」)。**node で走らせる**。
 *
 *   node src/scripts/js/room-memo.test.js
 *
 * room-memo.js の parse / setMemo / clip / keyFor は純粋関数なので、そのまま読む(写しを置かない)。
 * アプリの NodeMemosTest と同じ決め方を確かめる
 */
'use strict';

const path = require('path');
const memo = require(path.join(__dirname, '..', '..', 'Main', 'room-memo.js'));

let failures = 0;
let count = 0;
function check(label, expected, actual) {
    count++;
    const ok = JSON.stringify(expected) === JSON.stringify(actual);
    if (!ok) failures++;
    console.log(`  ${label.padEnd(44)} ${ok ? 'PASS' : 'FAIL'}`);
    if (!ok) console.log('    期待: ' + JSON.stringify(expected) + '\n    実際: ' + JSON.stringify(actual));
}

console.log('== room-memo ==');
check('置き場所の名前', 'km-room-memos-v1', memo.STORAGE_KEY);
check('書いたら残る', { 'n:abc': { text: 'メモ', at: 5 } }, memo.setMemo({}, 'n:abc', 'メモ', 5));
check('空にしたら消す', {}, memo.setMemo({ 'n:abc': { text: 'メモ', at: 5 } }, 'n:abc', '  ', 9));
check('ほかの場所のメモは残す', { 'p:3': { text: 'x', at: 1 } }, memo.setMemo({ 'p:3': { text: 'x', at: 1 }, 'n:a': { text: 'y', at: 2 } }, 'n:a', '', 3));
check('元の一覧は書き換えない', { 'n:a': { text: 'y', at: 2 } }, (() => { const all = { 'n:a': { text: 'y', at: 2 } }; memo.setMemo(all, 'n:a', 'z', 3); return all; })());
check('500 字までに切る', 500, Array.from(memo.setMemo({}, 'n:a', 'あ'.repeat(600), 1)['n:a'].text).length);
check('絵文字も 1 字に数える', 500, Array.from(memo.clip('😀'.repeat(501))).length);
check('壊れた JSON は空', {}, memo.parse('{'));
check('null は空', {}, memo.parse(null));
check('配列は空', {}, memo.parse('[1,2]'));
check('おかしな行と鍵は飛ばす', { 'n:ok': { text: 'a', at: 0 } }, memo.parse(JSON.stringify({ 'n:ok': { text: 'a' }, 'x:bad': { text: 'b' }, 'n:empty': { text: ' ' }, 'n:num': { text: 3 } })));
check('地点の鍵', 'n:dfaebd86ee3442e2b71b528a5c4d89ba', memo.keyFor({ nodeId: 'dfaebd86ee3442e2b71b528a5c4d89ba' }));
check('一時地点の鍵(番号)', 'p:12', memo.keyFor({ nodeId: 'x', poiId: '12' }));
check('何も無ければ鍵なし', '', memo.keyFor({}));

console.log(`\n${count - failures} / ${count} 件通過`);
if (failures > 0) process.exit(1);
