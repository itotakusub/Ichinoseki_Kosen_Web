/*
 * /code/ から Markdown の記事を書く(段 22-2。2026-11-25)の純粋な部分。**node で走らせる**。
 *
 *   node src/scripts/js/md-publish.test.js
 *
 * code-src/src/mdPublishCore.js(フォルダの結び付け・送るものの選び方・名前の変更・送る間。段 22-3)と、記事の画面の src/html-host/md-live.js(聞く間隔)。写しを置かない。
 */
'use strict';

const path = require('path');
const { pathToFileURL } = require('url');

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

(async () => {
    const core = await import(pathToFileURL(path.join(__dirname, '..', '..', '..', 'code-src', 'src', 'mdPublishCore.js')).href);

    console.log('[code/mdPublishCore]');
    check('使うファイル: md・画像だけ・隠しの段(.obsidian/)・__MACOSX・..・制御文字・SVG・PDF は除く', ['md', 'md', 'image', 'image', null, null, null, null, null, null, null], [
        core.wsKind('README.md'), core.wsKind('guide/Setup.markdown'), core.wsKind('img/a.PNG'), core.wsKind('en/b.webp'),
        core.wsKind('.obsidian/app.md'), core.wsKind('a/.hidden.png'), core.wsKind('__MACOSX/a.md'), core.wsKind('../a.md'), core.wsKind('a\u0000.md'),
        core.wsKind('a.svg'), core.wsKind('doc.pdf'),
    ]);
    check('使うファイル: 16 段・255 字まで', ['md', null, null], [
        core.wsKind(`${'d/'.repeat(15)}a.md`), core.wsKind(`${'d/'.repeat(16)}a.md`), core.wsKind(`${'a'.repeat(253)}.md`),
    ]);
    check('画像の名前はサーバーと同じ決まり(最後の名前・大文字の拡張子可・100 字まで)', ['a.png', 'B.JPG', null, null], [
        core.imageName('img/a.png'), core.imageName('B.JPG'), core.imageName(`${'a'.repeat(100)}.png`), core.imageName('a.php'),
    ]);
    check('本文の形: BOM を外し、改行を LF に(サーバーの km_md_clean_source と同じ)', 'a\nb\nc', core.normalizeText('\uFEFFa\r\nb\rc'));
    check('フォルダ: 根は ""・斜線で終える・\\ は /・.. や空の段はだめ', ['', '', 'notes/', 'a/b/', null, null], [
        core.cleanFolder(''), core.cleanFolder('./'), core.cleanFolder('notes'), core.cleanFolder('a\\b\\'), core.cleanFolder('a/../b'), core.cleanFolder('a//b'),
    ]);
    const parsed = core.parseBindings(JSON.stringify({
        workspaces: { 'notes/': { slug: 'kosen-3dgs' }, './': { slug: 'root-ws' }, 'x/': { slug: 'Bad' }, '../z/': { slug: 'z' }, 'docs': { slug: 'docs' } },
        articles: { 'old.md': { slug: 'old', lang: 'ja' } },
    }));
    check('結び付け: 決まりに合うものだけ・根は ""・斜線の無いフォルダも読む', [['notes/', { slug: 'kosen-3dgs' }], ['', { slug: 'root-ws' }], ['docs/', { slug: 'docs' }]], [...parsed.workspaces]);
    check('結び付け: 段 22-2 の 1 ファイルの結び付けは数だけ(読み替えない)・壊れた JSON は空', [1, 0, 0], [parsed.legacy, core.parseBindings('{').workspaces.size, core.parseBindings('{').legacy]);
    const round = core.parseBindings(core.serializeBindings(parsed.workspaces));
    check('結び付け: 書いて読み戻すと同じ(フォルダの順)・articles は書かない', [[...parsed.workspaces].sort((a, b) => (a[0] < b[0] ? -1 : 1)), 0], [[...round.workspaces], round.legacy]);
    const map = parsed.workspaces;
    check('どの結び付けの中か: いちばん深いフォルダ・相対パスと種類', [
        { folder: 'notes/', slug: 'kosen-3dgs', rel: 'img/a.png', kind: 'image' }, { folder: '', slug: 'root-ws', rel: 'other.md', kind: 'md' }, null, null, null,
    ], [
        core.bindingFor(map, 'notes/img/a.png'), core.bindingFor(map, 'other.md'), core.bindingFor(map, 'km-articles.json'), core.bindingFor(map, 'notes/.obsidian/x.md'), core.bindingFor(map, 'src/app.js'),
    ]);
    check('同じワークスペースに結び付いたほかのフォルダ', ['notes/', null], [core.boundElsewhere(map, 'new/', 'kosen-3dgs'), core.boundElsewhere(map, 'notes/', 'kosen-3dgs')]);
    check('フォルダの中のファイル: ほかの結び付けの中(深いもの)は除く', [['README.md', 'notes/README.md'], ['img/a.png', 'notes/img/a.png']], [...core.folderFiles(map, 'notes/', [
        'notes/README.md', 'notes/img/a.png', 'notes/.obsidian/w.json', 'README.md', 'docs/a.md', 'notes/a.txt',
    ])]);
    const plan = core.planSync(new Map([['README.md', '1'], ['a.md', '2'], ['img/x.png', '3'], ['new.md', '4']]), new Map([['README.md', '1'], ['a.md', '9'], ['img/x.png', '3'], ['gone.md', '5']]));
    check('手元とサーバーの違い: 送る・取り込む・手元だけ・サーバーだけ・同じ', [['a.md', 'new.md'], ['a.md', 'gone.md'], ['new.md'], ['gone.md'], 2], [plan.upload, plan.download, plan.localOnly, plan.remoteOnly, plan.same]);
    check('送る順: md が先・それぞれパスの順', ['a.md', 'b/c.md', 'a.png', 'z.jpg'], core.uploadOrder(['z.jpg', 'b/c.md', 'a.png', 'a.md']));
    const remote = ['guide/a.md', 'guide/img/b.png', 'README.md'];
    check('名前の変更: ファイル・フォルダごと・同じ結び付けの中', [
        { pairs: [['README.md', 'index.md']], gone: [] },
        { pairs: [['guide/a.md', 'howto/a.md'], ['guide/img/b.png', 'howto/img/b.png']], gone: [] },
    ], [core.renamePairs(map, 'notes/README.md', 'notes/index.md', remote), core.renamePairs(map, 'notes/guide', 'notes/howto', remote)]);
    check('名前の変更: 外へ出した・使えない名前にした → 元で消す', [{ pairs: [], gone: ['README.md'] }, { pairs: [], gone: ['README.md'] }], [
        core.renamePairs(map, 'notes/README.md', 'docs/README.md', remote), core.renamePairs(map, 'notes/README.md', 'notes/README.txt', remote),
    ]);
    check('消したとき: ファイルとフォルダ(中のものすべて)', [['README.md'], ['guide/a.md', 'guide/img/b.png'], []], [
        core.removedRels(map, 'notes/README.md', remote), core.removedRels(map, 'notes/guide', remote), core.removedRels(map, 'notes/guid', remote),
    ]);
    check('ページの URL: 入口・英語の入口・奥のページ(各段を % に)・入口が決まらない', [
        'https://html.ito4.jp/md/k/', 'https://html.ito4.jp/md/k/?lang=en', 'https://html.ito4.jp/md/k/guide/%E6%89%8B%E9%A0%86%20a.md', 'https://html.ito4.jp/md/k/README.md',
    ], [
        core.pageUrl('https://html.ito4.jp/', 'k', 'README.md', 'README.md'), core.pageUrl('https://html.ito4.jp', 'k', 'en/README.md', 'README.md'),
        core.pageUrl('https://html.ito4.jp', 'k', 'guide/手順 a.md', 'README.md'), core.pageUrl('https://html.ito4.jp', 'k', 'README.md', null),
    ]);
    check('slug の候補: フォルダ・ファイル名から・日本語だけなら空', ['kosen-3dgs-log', '', 'a-b', 'notes'], [core.slugFromName('notes/Kosen 3DGS_log.md'), core.slugFromName('活動記録/'), core.slugFromName('--A__B--.md'), core.slugFromName('notes/')]);
    check('題の既定: 最初の # 見出し', ['学内3DGS', ''], [core.firstHeading('前置き\n# 学内3DGS #\n'), core.firstHeading('## b')]);
    check('記事の URL', ['https://html.ito4.jp/md/k/', 'https://html.ito4.jp/md/k/?lang=en'], [core.articleUrl('https://html.ito4.jp/', 'k', 'ja'), core.articleUrl('https://html.ito4.jp', 'k', 'en')]);
    check('送るまで: 打つのを止めて 1.5 秒・前に送ってから最短 2 秒', [1500, 1500, 1800], [core.sendDelay(10000, 0), core.sendDelay(10000, 9500), core.sendDelay(10000, 9800)]);
    check('送り直し: 5 秒から倍に・1 分まで', [5000, 10000, 40000, 60000, 60000], [1, 2, 4, 5, 30].map((n) => core.retryDelay(n)));
    check('まとめて送る間: 40 本までは続けて・そのあとは 0.55 秒おき(nginx の km_md 1 分 120)', [0, 0, 550], [0, 39, 40].map((i) => core.bulkPause(i)));
    console.log('[html-host/md-live]');
    const live = require(path.join(__dirname, '..', '..', 'html-host', 'md-live.js'));
    const min = 60 * 1000;
    check('記事の画面の聞く間隔: 開いた・変わった直後 2 分は 3 秒・10 分までは 15 秒・そのあとは 60 秒', [3000, 3000, 15000, 15000, 60000], [0, 1.9 * min, 2 * min, 9.9 * min, 10 * min].map((s) => live.kmMdLiveDelay(s, 0)));
    check('記事の画面の聞く間隔: 失敗が続けば 15 秒から倍に・2 分まで(遅い間隔より短くしない)', [15000, 30000, 120000, 120000, 60000], [
        live.kmMdLiveDelay(0, 1), live.kmMdLiveDelay(0, 2), live.kmMdLiveDelay(0, 5), live.kmMdLiveDelay(0, 50), live.kmMdLiveDelay(20 * min, 1),
    ]);

    console.log(failures === 0 ? `\nmd-publish: ${count} 件すべて通りました` : `\nmd-publish: ${failures} / ${count} 件が通りませんでした`);
    process.exit(failures === 0 ? 0 : 1);
})();
