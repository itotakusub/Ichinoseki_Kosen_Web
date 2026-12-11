// app/shim.js の URL を作る関数を node で試す(tests/test_xhr.py が呼ぶ)。DOM は使わない(window が無いので lib だけ返る)。
'use strict';
const fs = require('fs');
const assert = require('assert');

const src = fs.readFileSync(process.argv[2], 'utf8');
const cfg = { t: 'TOKEN.sig', base: 'https://www.dospara.co.jp/gamepc', origin: 'https://acsess.example.jp' };
// eslint-disable-next-line no-eval
const lib = eval(src.replace('__KM_RELAY_CONFIG__', JSON.stringify(cfg)));

const X = 'https://acsess.example.jp/x?t=TOKEN.sig&k=';
const enc = encodeURIComponent;

// データの取得: 相対 → 本当のページで解く
assert.strictEqual(lib.viaX('/s/dospara/api/getCategoryRanking?cid=TC30', 'f'),
  X + 'f&u=' + enc('https://www.dospara.co.jp/s/dospara/api/getCategoryRanking?cid=TC30'));
// location.origin などで作った「中継の上の相対」も本当のサイトへ直す
assert.strictEqual(lib.viaX('https://acsess.example.jp/s/dospara/api/getProducts', 'f'),
  X + 'f&u=' + enc('https://www.dospara.co.jp/s/dospara/api/getProducts'));
// 中継自身の口・書き換え済みの URL は替えない
for (const v of ['/fetch?url=x', '/resource?id=abc', '/x?t=a', 'https://acsess.example.jp/x?t=a', 'https://acsess.example.jp/',
  'data:image/png;base64,AA', 'blob:abc', 'about:blank', 'javascript:void(0)', '#top', 'mailto:a@example.com', '', null, undefined]) {
  assert.strictEqual(lib.viaX(v, 'f'), null, String(v));
}
// http と https のほかは替えない
assert.strictEqual(lib.viaX('ftp://example.com/a', 'e'), null);
// フラグメントは送らない
assert.strictEqual(lib.viaX('/a.png#x', 'e'), X + 'e&u=' + enc('https://www.dospara.co.jp/a.png'));

// リンク: 移動は /fetch?url= へ。フラグメントは外に残す・同じページの # はそのまま
assert.strictEqual(lib.viaPage('/TC30/MC19966-SN5146.html'),
  'https://acsess.example.jp/fetch?url=' + enc('https://www.dospara.co.jp/TC30/MC19966-SN5146.html'));
assert.strictEqual(lib.viaPage('/TC30/a.html#spec'),
  'https://acsess.example.jp/fetch?url=' + enc('https://www.dospara.co.jp/TC30/a.html') + '#spec');
assert.strictEqual(lib.viaPage('https://www.dospara.co.jp/gamepc#ranking'), '#ranking');

// srcset
assert.strictEqual(lib.srcset('/a.png 1x, https://cdn.example.com/b.png 2x'),
  X + 'e&u=' + enc('https://www.dospara.co.jp/a.png') + ' 1x, ' + X + 'e&u=' + enc('https://cdn.example.com/b.png') + ' 2x');
assert.strictEqual(lib.srcset('data:image/png;base64,AA 1x'), null);

// 要素ごとの振り分け
assert.strictEqual(lib.convert('A', 'href', '/TC30/x.html', ''),
  'https://acsess.example.jp/fetch?url=' + enc('https://www.dospara.co.jp/TC30/x.html'));
assert.strictEqual(lib.convert('IMG', 'src', 'https://www.dospara.co.jp/dw/image/a.jpg', ''),
  X + 'e&u=' + enc('https://www.dospara.co.jp/dw/image/a.jpg'));
assert.strictEqual(lib.convert('link', 'href', '/c.css', 'stylesheet'), X + 'e&u=' + enc('https://www.dospara.co.jp/c.css'));
assert.strictEqual(lib.convert('link', 'href', '/feed', 'alternate'), null);  // 取りに行かない link
assert.strictEqual(lib.convert('div', 'src', '/a', ''), null);  // 知らない要素
assert.strictEqual(lib.convert('img', 'alt', '/a', ''), null);  // URL でない属性
assert.strictEqual(lib.convert('form', 'action', '/post', ''), null);  // フォームは替えない(POST は中継しない)

// 段 17-3: 移動の行き先(location への代入の受け口が使う)
assert.strictEqual(lib.navTarget('/search_results/%83Q/'),
  'https://acsess.example.jp/fetch?url=' + enc('https://www.dospara.co.jp/search_results/%83Q/'));
assert.strictEqual(lib.navTarget('#top'), '#top');
assert.strictEqual(lib.navTarget('javascript:void(0)'), 'javascript:void(0)');
assert.strictEqual(lib.navTarget('https://acsess.example.jp/fetch?url=x&sg_ss=1'), 'https://acsess.example.jp/fetch?url=x&sg_ss=1');
assert.strictEqual(lib.withPart('search', '?q=a b'), 'https://www.dospara.co.jp/gamepc?q=a%20b');
assert.strictEqual(lib.withPart('pathname', '/TC30/'), 'https://www.dospara.co.jp/TC30/');

// 元のページが Shift_JIS のとき、あとから足す読み込みにだけ文字コードを付ける
const sjis = eval(src.replace('__KM_RELAY_CONFIG__', JSON.stringify(Object.assign({}, cfg, { cs: 'cp932' }))));
assert.strictEqual(sjis.viaX('/a.js', 'e'), 'https://acsess.example.jp/x?t=TOKEN.sig&k=e&c=cp932&u=' + enc('https://www.dospara.co.jp/a.js'));
assert.strictEqual(sjis.viaX('/api', 'f'), X + 'f&u=' + enc('https://www.dospara.co.jp/api'));

console.log('ok');
