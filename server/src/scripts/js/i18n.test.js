/*
 * 公開ページの英語(Main/i18n.js。2026-10-30、振り返りのフェーズ 6 の 1)。**node で走らせる**。
 *
 *   node src/scripts/js/i18n.test.js
 *
 * i18n.js は node では DOM に触らず、純粋関数だけを返す(写しを置かない)。
 */
'use strict';

const path = require('path');
const i18n = require(path.join(__dirname, '..', '..', 'Main', 'i18n.js'));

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

const t = i18n.translate;

console.log('辞書');
check('そのままの語', 'Admin login', t('管理者ログイン'));
check('前後の空白は残す', '  Admin login ', t('  管理者ログイン '));
check('日本語が無ければ触らない', 'Hello 123', t('Hello 123'));
check('辞書に無い名前はそのまま', '電算部の展示', t('電算部の展示'));
check('外全体図', 'Campus overview', t('外全体図'));
check('段 49: 近くまで案内・目的地からの長さ・経由地に着く行', ['Guide me nearby: [Outside] 電算部', 'About 6 m from your destination', 'Stop 2: arrive at 電算部', 'Stop: arrive at 電算部'],
    [t('近くまで案内: [外] 電算部'), t('目的地から約 6 m'), t('経由地 2: 電算部に到着'), t('経由地: 電算部に到着')]);
// 通路の点の呼び名と、経由地にしたときの文(段 66)
check('段 66: 通路の点の呼び名(近くの場所あり・なし・道順の中)', ['Path (2F, near Prep Room 3-202)', 'Path (2F)', 'Stop 2: arrive at Path (2F, near Prep Room 3-202)', '1. Start from Path (3F, near 4号棟 中央階段)'],
    [t('通路(2F・Prep Room 3-202 の近く)'), t('通路(2F)'), t('経由地 2: 通路(2F・Prep Room 3-202 の近く)に到着'), t('1. 通路(3F・4号棟 中央階段 の近く)から出発')]);
check('段 66: 通路の点の説明は、どの組み合わせも訳がある', [], [[1, 0, 0], [0, 1, 0], [0, 0, 1], [1, 1, 0], [1, 0, 1], [0, 1, 1], [1, 1, 1]].map((on) => {
    // app.js の roadStartHtml と同じ組み立て(check.php が、組み立ての行がこの形のままかを見る)
    const uses = ['ここまでの道順', 'ここから出発する道順', 'ここを通る道順'].filter((_, i) => on[i]);
    return uses.length > 1 ? `通路の点です。${uses.map((use) => use + 'も').join('、')}出せます。` : `通路の点です。${uses.join('')}を出せます。`;
}).filter((s) => /[ぁ-んァ-ヶ一-龠]/.test(t(s))));
check('HTML の改行と字下げは 1 つの空白にして引く', true, /^\n  Login codes .* to be sure\.\n$/.test(t('\n  ログインの確認コードやお問い合わせの返信は、迷惑メールとして振り分けられることがあります。\n          このサイトからのメールを受信できるように設定しておくと確実です。\n')));
check('段 52: 「はじめに」のメールの文(送り主の番地が入る)', 'Login codes and replies to inquiries may be marked as spam. Allow mail from noreply@example.com to be sure.',
    t('ログインの確認コードやお問い合わせの返信は、迷惑メールとして振り分けられることがあります。\n    noreply@example.com を受信できるように設定しておくと確実です。'));
check('訳せない文の改行はそのまま返す', '\n  電算部\n    展示\n', t('\n  電算部\n    展示\n'));
check('号棟', 'Building 4', t('4号棟'));
// 段 8-6(再検証 G): 階段の札
check('建物の階の帯', [' Inside Shuyu Hall 1F', 'Back outside'], [t(' Shuyu Hall 1F の中'), t('外へ戻る')]);
// 段 42(2026-12-17): 絵文字を SVG の絵にしたので、文は絵文字なしで来る(頭の空白は絵との間)
check('絵の後ろの文', [' You are at: Computer Room', ' Step-by-step guidance', ' Open external site ↗', ' Restroom'], [t(' 今いる場所: Computer Room'), t(' 画面で順に案内する'), t(' 外のサイトで見る ↗'), t(' トイレ')]);
check('案内の答えの一行(道のりと屋台は別の節)', [' about 120 m', ' 3 waiting · ¥400'], [t(' 約 120 m'), t(' 3 人待ち・400 円')]);
check('階段の札(上行き・下行き・並びと範囲)', ['▲ Up 2, 3F', '▼ Down 1–2F', '▲ Up 2–5F'], [t('▲上行き 2・3F'), t('▼下行き 1〜2F'), t('▲上行き 2〜5F')]);
check('エレベーターの札と、〜 だけの訳せない文', ['⇅ 1–4F', '10:00〜12:00'], [t('⇅ 1〜4F'), t('10:00〜12:00')]);
// 2026-11-11: 英語の画面に日本語のまま残っていたもの(案内の例・苦手な質問・テスト用アカウントの札)
check('案内の例と印', ['Most reliable', 'Where is the haunted house?', 'From Practice Room 2 to the gym'], [t('いちばん確実'), t('怖い企画はどこ？'), t('第二実習室から体育館への行き方')]);
check('苦手な質問とその理由', [false, false], [/[ぁ-んァ-ヶ一-龠]/.test(t('苦手な質問(答えられない・まちがえやすい)')), /[ぁ-んァ-ヶ一-龠]/.test(t('値段・メニューは、ポスターの説明に書いてあるときだけ答えられます'))]);
{
    // 案内の例・苦手な質問(Main/guide-chat.js)と操作方法の既定の文(lib/test-mode.php)は、どれも辞書にあること
    const fs = require('fs');
    const guideSrc = fs.readFileSync(path.join(__dirname, '..', '..', 'Main', 'guide-chat.js'), 'utf8');
    const block = guideSrc.slice(guideSrc.indexOf('const EXAMPLES = ['), guideSrc.indexOf('function examplesBlock()'));
    const texts = [...block.matchAll(/'((?:[^'\\]|\\.)+)'/g)].map((m) => m[1]);
    const testMode = fs.readFileSync(path.join(__dirname, '..', '..', 'lib', 'test-mode.php'), 'utf8');
    const guide = /KM_TEST_GUIDE_DEFAULT = <<<'TEXT'\r?\n([\s\S]*?)\r?\nTEXT;/.exec(testMode);
    const lines = guide ? guide[1].split(/\r?\n/) : ['(読めない)'];
    check('案内の例・苦手な質問は全部訳がある', [], texts.filter((s) => t(s) === s));
    check('操作方法の既定の文は全部訳がある', [], lines.filter((s) => t(s) === s));
}

console.log('型');
check('待ち人数', '12 waiting', t('12 人待ち'));
check('分前', '5 min ago', t('5 分前'));
check('件(1)', '1 result', t('1 件'));
check('件(複数)', '3 results', t('3 件'));
check('階', 'Floor 3', t('3階'));
check('地点の大きさ', 'Spots 120%', t('地点 120%'));
check('文字の大きさ', 'Text 80%', t('文字 80%'));
check('数を添えた札は中を訳して数を残す', 'Admin login (2)', t('管理者ログイン(2)'));
check('数を添えた札(辞書に無い)は日本語のまま', '電算部 (2)', t('電算部(2)'));
check('いいね は専用の型が先', 'Like (4)', t('いいね(4)'));
check('企画番号', 'Project A-12', t('企画 A-12'));
check('約 m', 'about 120 m', t('約 120 m'));
check('目印の名前は辞書に無ければそのまま', true, /講義室1/.test(t('講義室1を目印に右へ')));
check('目印の文は英語になる', false, /目印/.test(t('講義室1を目印に右へ')));
check('日付', true, /Nov/.test(t('11月3日(火)')));
// 段 9-3(2026-11-24): 帯の文が「経由: …」で始まっても、「次: …」は「Next: ↱ Turn right at …」の順(本番で「Turn right at Next: ↱ …」になった)
check('帯の「次:」は頭でも途中でも Next が先', ['Next: ↱ Turn right at 講義室1 · Leg 1/3', 'Via 講義室1 · Next: ↱ Turn right at 講義室1 · Leg 1/3'],
    [t('次: ↱ 講義室1を目印に右へ · 区間 1/3'), t('経由: 講義室1 · 次: ↱ 講義室1を目印に右へ · 区間 1/3')]);
// 段 37-4(2026-12-11): 矢印で始まる曲がり角。札の短い文と、手の文・道順の一覧(矢印は頭のまま)
check('札の短い文「↱ 右へ」', '↱ Turn right', t('↱ 右へ'));
check('札の短い文「↩ 引き返す」', '↩ Turn back', t('↩ 引き返す'));
check('手の文「↰ …を目印に左へ」は矢印が頭のまま', '↰ Turn left at 講義室1', t('↰ 講義室1を目印に左へ'));
check('道順の一覧の番号つき', '3. ↗ Bear right at 講義室1', t('3. ↗ 講義室1を目印に右斜め前へ'));
// 段 38-3(2026-12-12): 残りの距離と時間・方面看板・着いたら
check('帯の 2 行目「残り 約 ○ m・約 ○ 分」', 'Head to 講義室1 · Left: about 120 m · about 2 min · Leg 1/2',
    t('講義室1に向かう · 残り 約 120 m・約 2 分 · 区間 1/2'));
check('残り 1 分以内', 'Left: about 60 m · within 1 min', t('残り 約 60 m・1 分以内'));
check('近く(段 43)', ['Near: 講義室1', 'about 20 m in a straight line', 'From where I am (講義室1)', 'From here (講義室1)', 'Near where I am (講義室1)'],
    [t('ここの近く: 講義室1'), t('直線で約 20 m'), t('今いる場所(講義室1)から'), t('ここ(講義室1)から'), t('今いる場所(講義室1)の近く')]);
check('方面看板(上る・方面あり)', '▲ From 階段 A to 3F (toward 講義室1)', t('▲ 階段 Aから 3F へ(講義室1 方面)'));
check('方面看板(外へ・方面なし)', '→ From Entrance to Outside', t('→ 出入口から 外 へ'));
check('階段の札「▲ 2F へ上る」は今のまま', '▲ Up to 2F', t('▲ 2F へ上る'));
check('到着の手「🏁 …に到着」は旗が頭のまま', '🏁 Arrive at 講義室1', t('🏁 講義室1に到着'));
check('到着の吹き出し「🏁 着きました」', '🏁 Arrived', t('🏁 着きました'));

console.log('区切り');
check('・ で分けて訳す', 'Admin login · Log in', t('管理者ログイン・一般ログイン'));
check('どれも訳せなければ元のまま', 'たこ焼き・焼きそば', t('たこ焼き・焼きそば'));

console.log('言語を決める');
check('?lang=en が一番', 'en', i18n.pickLanguage('?lang=en', 'ja', ['ja-JP']));
check('?lang=ja が一番', 'ja', i18n.pickLanguage('?x=1&lang=ja', 'en', ['en-US']));
check('覚えたもの', 'en', i18n.pickLanguage('', 'en', ['ja-JP']));
check('ブラウザが日本語', 'ja', i18n.pickLanguage('', null, ['ja-JP', 'en']));
check('ブラウザがほかの言語', 'en', i18n.pickLanguage('', null, ['ko-KR']));
check('何も無ければ日本語', 'ja', i18n.pickLanguage('', null, []));
check('おかしな値は無視', 'ja', i18n.pickLanguage('?lang=fr', 'xx', ['ja']));

console.log('名前の入れ替え');
const data = {
    nodes: {
        a: { name: '図書館', nameEn: 'Library', readings: ['としょかん'] },
        b: { name: '講義室1' },
    },
    eventPois: [{ name: '受付', nameEn: 'Reception' }, { name: '救護' }],
    posters: [{ title: 'ロボット', titleEn: 'Robots' }],
};
i18n.swapNames(data);
check('地点は英語の名前に', 'Library', data.nodes.a.name);
check('日本語の名前は読みに回す(日本語でも探せる)', ['としょかん', '図書館'], data.nodes.a.readings);
check('英語の名前が無い地点はそのまま', '講義室1', data.nodes.b.name);
check('一時地点', ['Reception', '救護'], data.eventPois.map((p) => p.name));
check('ポスター', 'Robots', data.posters[0].title);
check('ポスターの読み', ['ロボット'], data.posters[0].readings);
check('空でも落ちない', null, i18n.swapNames(null));

console.log('');
console.log(count + ' 件中 ' + (count - failures) + ' 件が通りました。');
process.exit(failures === 0 ? 0 : 1);
