/*
 * `admin/assets/js/map-file-unlock.js` の検査(2026-11-23、段 7-4)。**node で走らせる**。
 *
 *   node src/scripts/js/map-file-unlock.test.js
 *
 * 包みは node の crypto で、アプリの BackupCrypto.kt(Test)と同じ作り方で作る:
 * PBKDF2-HMAC-SHA256(パスワードの UTF-8・salt 16 バイト・回数)で 256 ビットの鍵 → gzip した中身を AES-GCM(iv 12 バイト・
 * タグ 128 ビット・追加データ "kosenmap-encrypted:1:<inner>")で閉じ、暗号文 + タグを base64 にする(Java の doFinal と同じ並び)。
 * 開く側はブラウザと同じ Web Crypto(globalThis.crypto.subtle)と DecompressionStream を使う
 */
'use strict';

const path = require('path');
const nodeCrypto = require('crypto');
const zlib = require('zlib');
const unlock = require(path.join(__dirname, '..', '..', 'admin', 'assets', 'js', 'map-file-unlock.js'));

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

/** アプリの encryptBackup と同じ形の包み。項目の並びも同じ(format → formatVersion が頭) */
function seal(plainText, password, options) {
    const o = options || {};
    const inner = o.inner || 'kosenmap-map';
    const iterations = o.iterations || 210000;
    const salt = o.salt || nodeCrypto.randomBytes(16);
    const iv = o.iv || nodeCrypto.randomBytes(12);
    const key = nodeCrypto.pbkdf2Sync(Buffer.from(password, 'utf8'), salt, iterations, 32, 'sha256');
    const cipher = nodeCrypto.createCipheriv('aes-256-gcm', key, iv, { authTagLength: 16 });
    cipher.setAAD(Buffer.from('kosenmap-encrypted:1:' + inner, 'utf8'));
    const body = Buffer.concat([cipher.update(zlib.gzipSync(Buffer.from(plainText, 'utf8'))), cipher.final(), cipher.getAuthTag()]);
    return JSON.stringify({
        format: 'kosenmap-encrypted',
        formatVersion: 1,
        inner: o.innerInFile || inner,
        kdf: o.kdf || 'PBKDF2WithHmacSHA256',
        iterations: o.iterationsInFile || iterations,
        salt: salt.toString('base64'),
        iv: iv.toString('base64'),
        compression: o.compression || 'gzip',
        data: body.toString('base64'),
    });
}

async function codeOf(promise) {
    try {
        await promise;
        return 'opened';
    } catch (error) {
        return error && error.code ? error.code : String(error);
    }
}

(async () => {
    const plain = JSON.stringify({ format: 'kosenmap-map', formatVersion: 2, map: { version: 10, nodes: [{ uuid: 'a', title: '第二体育館' }], lines: [] } });
    const password = 'ぱすわーど-Pass1';
    const sealed = seal(plain, password);

    console.log('見分け');
    check('包みは鍵付き', true, unlock.isLocked(sealed));
    check('頭に空白があっても鍵付き', true, unlock.isLocked('  \n' + sealed));
    check('ふつうの書き出しは違う', false, unlock.isLocked(plain));
    check('format の並びが違えば違う(アプリ・サーバーと同じ見分け)', false, unlock.isLocked('{"formatVersion":1,"format":"kosenmap-encrypted"}'));
    check('版 2 は知らない', false, unlock.isLocked('{"format":"kosenmap-encrypted","formatVersion":2}'));

    console.log('開く');
    const opened = await unlock.decrypt(sealed, password);
    check('アプリと同じ作り方の包みが開ける(日本語のパスワード・中身)', plain, new TextDecoder().decode(opened));
    check('回数が 10,000 でも開ける(受ける幅の下端)', plain,
        new TextDecoder().decode(await unlock.decrypt(seal(plain, 'abcdef', { iterations: 10000 }), 'abcdef')));
    check('違うパスワードは wrong-password', 'wrong-password', await codeOf(unlock.decrypt(sealed, password + 'x')));
    check('頭の inner を書き換えると開けない(追加データ)', 'wrong-password',
        await codeOf(unlock.decrypt(seal(plain, password, { innerInFile: 'kosenmap-backup' }), password)));
    check('回数が幅の外(9,999)は形が違う', 'shape', await codeOf(unlock.decrypt(seal(plain, 'abcdef', { iterations: 9999 }), 'abcdef')));
    check('回数が幅の外(2,000,001)は鍵を作る前に断る', 'shape',
        await codeOf(unlock.decrypt(seal(plain, 'abcdef', { iterations: 10000, iterationsInFile: 2000001 }), 'abcdef')));
    check('知らない鍵の作り方', 'kdf', await codeOf(unlock.decrypt(seal(plain, password, { kdf: 'scrypt' }), password)));
    check('知らない縮め方', 'compression', await codeOf(unlock.decrypt(seal(plain, password, { compression: 'zstd' }), password)));
    const brokenSalt = JSON.parse(sealed);
    brokenSalt.salt = Buffer.alloc(8).toString('base64');
    check('salt が 16 バイトでなければ形が違う', 'shape', await codeOf(unlock.decrypt(JSON.stringify(brokenSalt), password)));
    const brokenData = JSON.parse(sealed);
    brokenData.data = '***';
    check('base64 でなければ形が違う', 'shape', await codeOf(unlock.decrypt(JSON.stringify(brokenData), password)));
    check('包みでなければ断る', 'shape', await codeOf(unlock.decrypt(plain, password)));
    const big = 'x'.repeat(5000);
    check('開いた中身が上限を超えたら止める', 'too-large', await codeOf(unlock.decrypt(seal(big, password, { iterations: 10000 }), password, { maxBytes: 1000 })));
    check('上限ちょうどなら開ける', 5000, (await unlock.decrypt(seal(big, password, { iterations: 10000 }), password, { maxBytes: 5000 })).length);

    console.log('包む(段 7-7。Website からの書き出し)');
    const lockedByJs = await unlock.encrypt(new TextEncoder().encode(plain), password, { iterations: 10000 });
    check('包みの項目の並びはアプリの encryptBackup と同じ', ['format', 'formatVersion', 'inner', 'kdf', 'iterations', 'salt', 'iv', 'compression', 'data'], Object.keys(JSON.parse(lockedByJs)));
    check('包みは鍵付きに見える・inner は kosenmap-map', [true, 'kosenmap-map'], [unlock.isLocked(lockedByJs), JSON.parse(lockedByJs).inner]);
    check('包んだものを開ける(往復)', plain, new TextDecoder().decode(await unlock.decrypt(lockedByJs, password)));
    check('違うパスワードでは開かない', 'wrong-password', await codeOf(unlock.decrypt(lockedByJs, 'abcdefg')));
    {
        // アプリと同じ作り方(node の crypto = Java の javax.crypto と同じ規格)で開ける
        const doc = JSON.parse(lockedByJs);
        const key = nodeCrypto.pbkdf2Sync(Buffer.from(password, 'utf8'), Buffer.from(doc.salt, 'base64'), doc.iterations, 32, 'sha256');
        const body = Buffer.from(doc.data, 'base64');
        const decipher = nodeCrypto.createDecipheriv('aes-256-gcm', key, Buffer.from(doc.iv, 'base64'), { authTagLength: 16 });
        decipher.setAAD(Buffer.from('kosenmap-encrypted:1:kosenmap-map', 'utf8'));
        decipher.setAuthTag(body.subarray(body.length - 16));
        const opened = zlib.gunzipSync(Buffer.concat([decipher.update(body.subarray(0, body.length - 16)), decipher.final()])).toString('utf8');
        check('JS で包んだものを node の crypto(アプリと同じ規格)で開ける', plain, opened);
    }
    check('既定の回数はアプリと同じ 210,000', 210000, JSON.parse(await unlock.encrypt('x', 'abcdef')).iterations);
    check('6 文字より短いパスワードは断る', 'short', await codeOf(unlock.encrypt('x', 'abcde')));
    check('salt と iv は毎回変わる', true, JSON.parse(lockedByJs).salt !== JSON.parse(await unlock.encrypt('x', password, { iterations: 10000 })).salt);

    console.log('パスワードを送らない');
    const source = require('fs').readFileSync(path.join(__dirname, '..', '..', 'admin', 'assets', 'js', 'map-file-unlock.js'), 'utf8');
    check('XMLHttpRequest を使わない・fetch は書き出しを受け取る 1 か所だけ', [false, 1], [/XMLHttpRequest/.test(source), (source.match(/\bfetch\s*\(/g) || []).length]);
    check('fetch の URL はフォームの名前の付いた欄だけから作る(パスワードの欄には name が無い)', true,
        source.includes('url.search = new URLSearchParams(new FormData(form)).toString();') && !/password\.name\s*=/.test(source) && !/setAttribute\(\s*'name'/.test(source));
    const syncPage = require('fs').readFileSync(path.join(__dirname, '..', '..', 'admin', 'map-sync.php'), 'utf8');
    check('書き出しの画面のパスワードの欄に name が無い', [false, false],
        [/<input[^>]*data-km-export-password[^>]*\sname=/.test(syncPage) || /<input[^>]*\sname=[^>]*data-km-export-password/.test(syncPage),
         /<input[^>]*data-km-export-confirm[^>]*\sname=/.test(syncPage) || /<input[^>]*\sname=[^>]*data-km-export-confirm/.test(syncPage)]);

    console.log('');
    console.log(failures === 0 ? `すべて通りました(${count} 件)` : `${failures} 件失敗(全 ${count} 件)`);
    process.exit(failures === 0 ? 0 : 1);
})().catch((error) => {
    console.error(error);
    process.exit(1);
});
