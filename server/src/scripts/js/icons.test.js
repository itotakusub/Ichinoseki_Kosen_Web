/*
 * アイコン(Main/icons.js・Main/icons.svg。段 42、2026-12-17)。**node で走らせる**。
 *
 *   node src/scripts/js/icons.test.js
 */
'use strict';

const fs = require('fs');
const path = require('path');
const main = path.join(__dirname, '..', '..', 'Main');
const icons = require(path.join(main, 'icons.js'));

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

check('置き場を渡さなければ /Main/icons.svg', '/Main/icons.svg#i-place', icons.href('place'));
check('版つきの置き場', '/Main/icons.svg?v=1#i-ac_unit', icons.href('ac_unit', '/Main/icons.svg?v=1'));
check('名前に使えない字は落とす', '/Main/icons.svg#i-placeonload', icons.href('place" onload='));
check('HTML は飾り(読み上げない)', '<svg class="km-icon" aria-hidden="true" focusable="false"><use href="/Main/icons.svg#i-360"></use></svg>', icons.html('360'));
check('置き場の記号は逃がす', true, icons.html('x', '/a.svg?a=1&b="<').includes('/a.svg?a=1&amp;b=&quot;&lt;#i-x'));

const svg = fs.readFileSync(path.join(main, 'icons.svg'), 'utf8');
check('icons.svg は形だけ(動くもの・外への参照・色の指定が無い)', null, svg.replace(/<!--[\s\S]*?-->/, '').match(/<(script|style|image|use|a|foreignObject)\b|\son\w+=|href=|fill=|url\(/));

console.log(failures === 0 ? '\nすべて通過 (' + count + ' 件)' : '\n' + failures + ' 件失敗 / ' + count + ' 件');
process.exit(failures === 0 ? 0 : 1);
