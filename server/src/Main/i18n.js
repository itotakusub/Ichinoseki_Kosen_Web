/*
 * 公開ページの英語(2026-10-30、高専祭の振り返りのフェーズ 6 の 1)。
 *
 * - 言語は ?lang=en|ja → 端末に覚えたもの → ブラウザの言語(日本語でなければ英語)の順で決める
 * - 切り替えは data-km-lang-switch のボタン(右上のアカウントの欄・最初の画面)。押すと覚えて読み直す
 * - **画面の文を辞書で置き換える**(日本語の文 → 英語)。数百ある文を 1 つずつ書き換えると、日本語の画面を壊しやすいので、
 *   描いたあとの文字(と placeholder・title・aria-label)を MutationObserver で見て置き換える。辞書に無い文は日本語のまま
 * - 組み立てた文(「12 人待ち」「講義室1を目印に右へ」など)は PATTERNS の型で訳す。中の名前も辞書に当てる
 * - 地点・一時地点・ポスターの名前は、管理画面で入れた英語の名前(nameEn・titleEn。lib/english-names.php)に
 *   **app.js が読む前に**入れ替える(同梱の地図データを書き換える)。日本語の名前は読み(readings)に回して、日本語でも探せる
 * - 純粋な部分(translate)は node で試す(scripts/js/i18n.test.js)
 */
(function (root) {
    'use strict';

    const DICT = {
        // ---- 上の帯・検索・チップ ----
        '場所・企画の番号で検索': 'Search places or project numbers',
        // 会期の外の上の検索欄の例(2026-11-23、段 8-6。再検証 #4。会期の外は企画の番号が無い。index.php)
        '場所・部屋の名前で検索': 'Search places or rooms',
        '場所を検索': 'Search places',
        '検索の言葉を消す': 'Clear search',
        '検索の候補': 'Suggestions',
        '検索を閉じる': 'Close search',

        '畳む': 'Fold',
        // 経路を出せなかったときの一言(検証 #28)
        '候補から出発地と目的地を選ぶか、名前を正しく入力してください': 'Choose a start and a destination from the suggestions, or type the names exactly',
        '出発地と目的地が同じです': 'The start and the destination are the same',
        'ジャンルで探す': 'Browse by category',
        'ログイン': 'Log in',
        'ログアウト': 'Log out',
        'さん(ログイン中)': '(logged in)',
        'アカウント設定': 'Account settings',
        'アカウント設定を開く': 'Open account settings',
        '教職員の表示を出すには、ログインし直してください': 'Sign in again to see staff-only information',
        // ---- 下の操作の帯 ----
        '探す': 'Find',
        'メニュー': 'Menu',
        '設定': 'Settings',
        '経路': 'Route',
        '不具合': 'Report a bug',
        '履歴': 'History',
        '表示調整': 'Display',
        '予定': 'Schedule',
        '案内': 'Guide',
        '案内チャットを開く': 'Open the guide chat',
        '行き先を探す(最初の画面を開く)': 'Find a destination (open the start screen)',
        '行き先を探す(最初の画面)': 'Find a destination (start screen)',
        // ---- 地図のメニュー(Main/map-menu.js。段 43) ----
        '行き先を探す': 'Find a destination',
        '近く': 'Nearby',
        '不具合を報告する(別のタブで開きます)': 'Report a bug (opens a new tab)',
        '経路の不具合を報告する(別のタブで開きます)': 'Report a routing problem (opens a new tab)',
        '全画面で見る': 'Full screen',
        '全画面をやめる': 'Exit full screen',
        '上の帯を出す': 'Show the top bar',
        // ---- 最初の画面(Main/entry.js) ----
        'どこへ行きますか?': 'Where do you want to go?',
        '行き先の名前を入れて探す': 'Search for a destination by name',
        '企画の番号': 'Project number',
        'QR で今いる場所を決める': 'Set where I am with a QR code',
        '履歴とブックマークをすべて見る': 'See all history and bookmarks',
        // 近く(段 43)
        '近くを探す': 'Nearby places',
        'どこの近くを探しますか?': 'Near which place?',
        'または、近くにある場所の名前で探す:': 'Or search for a place near you:',
        '別の場所の近くを見る': 'Look near another place',
        'ジャンルで絞る': 'Filter by category',
        'すべて': 'All',
        'すぐそば': 'Right here',
        'この階にはありません。': 'None on this floor.',
        'ほかの階': 'Other floors',
        'ポスター・企画の番号': 'Poster / project number',
        'キーワード': 'Keyword',
        '部屋の名前': 'Room name',
        'ジャンル': 'Category',
        'ジャンルから探す': 'Browse by category',
        'すぐ地図へ': 'Go to the map',
        '地図へ': 'Map',
        '使い方を見る': 'How to use',
        'お知らせ': 'News',
        '次からこの画面を出さない(下の「探す」で開けます)': "Don't show this again (open it from \"Find\" below)",
        'もどる': 'Back',
        'で探す': 'Search',
        '例: 12': 'e.g. 12',
        '例: 2-1、物理実験室': 'e.g. 2-1, Physics Lab',
        '例: 電算部、たこ焼き、受付': 'e.g. computer club, takoyaki, reception',
        '見つかりませんでした。ほかの言葉か、もどって別の探し方を試してください。': 'Nothing found. Try other words, or go back and search another way.',
        'ここへ行きますか?': 'Go here?',
        'ここへの道順(出発地を選ぶ)': 'Directions here (choose a starting point)',
        '地図で場所を見る': 'Show on the map',
        'この場所へは道順を出せません(地図で場所を見てください)。': 'No directions to this place (see it on the map).',
        'どこから行きますか?': 'Where are you starting from?',
        '今いる場所': 'Where I am',
        '校内の QR を読む': 'Scan a campus QR code',
        // 画面の中で QR を読む(2026-11-23、検証 #46。Main/entry.js の startQrCamera)
        'この画面のカメラで読む': 'Scan with this device\'s camera',
        'スマホのカメラで読むときは:': 'To scan with your phone camera:',
        'カメラを起こしています…': 'Starting the camera…',
        'カメラを止める': 'Stop camera',
        'もう一度カメラで読む': 'Scan again',
        'カメラを止めました。': 'Camera stopped.',
        '「現在地の QR」をカメラに映してください。': 'Point the camera at a "You are here" QR code.',
        'この QR は校内の「現在地の QR」ではありません。': 'This is not a campus "You are here" QR code.',
        'この QR の場所は今は案内していません。名前で探してください。': 'This place is not available now. Please search by name.',
        'このブラウザは QR を読めません。スマホのカメラで読んでください。': 'This browser cannot read QR codes. Please use your phone camera.',
        'カメラを使えませんでした(許可されていません)。スマホのカメラで読んでください。': 'Could not use the camera (permission denied). Please use your phone camera.',
        'カメラを使えませんでした。スマホのカメラで読んでください。': 'Could not use the camera. Please use your phone camera.',
        'または、出発する場所の名前で探す:': 'Or search for your starting point:',
        '出発地は経路の欄で選ぶ': 'Choose the start in the route panel',
        '近くの壁や柱に貼ってある「現在地の QR」を、スマホのカメラで読んでください。': 'Scan a "You are here" QR code on a nearby wall or pillar with your phone camera.',
        'スマホのカメラ(または QR を読むアプリ)を開く': 'Open your camera (or a QR reader app)',
        'QR に向けて、出てきたリンクを開く': 'Point it at the QR code and open the link',
        '開いた地図で、もう一度行き先を選ぶ(出発地は「今いる場所」になります)': 'On the map that opens, choose your destination again (the start becomes "Where I am")',
        '開いた地図で、行き先を選ぶ(出発地は「今いる場所」になります)': 'On the map that opens, choose your destination (the start becomes "Where I am")',
        'QR が見つからないときは、もどって出発する場所の名前で探してください。': "If there's no QR code nearby, go back and search for your starting point by name.",
        '閉じて地図を見る': 'Close and view the map',
        // ---- 地点の詳細 ----
        // 段 9-2(2026-11-23): 「🧭 経路」を「目的地にする」に。案内AIのボタンも同じ名前
        '目的地にする': 'Set as destination',
        'ここから出発': 'Start here',
        // 段 9-3(2026-11-24): 経由地(Beta)
        '経由地にする': 'Add as a stop',
        '経由地を使う': 'Use stops on the way',
        '経由地': 'Stop',
        '経由地の候補': 'Stop suggestions',
        '経由': 'Via',
        '経由地を候補から選ぶか、名前を正しく入力してください(通らないなら空にしてください)': 'Choose the stop from the list, or leave it empty to skip it',
        '経由地を通る経路が見つかりませんでした。経由地を変えるか、空にしてください': 'No route through the stop. Change the stop or leave it empty.',
        '共有された経由地は、今は案内していません。経由地なしで経路を出します。': 'The shared stop is not available now. Showing the route without it.',
        // 段 23-2(2026-11-26): 経由地を無制限に(Beta)
        '経由地を無制限に(経由地を使うときに、いくつでも足せる)': 'Unlimited stops (add as many stops as you like)',
        // 段 26-2b(2026-11-27): 地図を動かしても札を動かさない(Beta)
        '地図を上下左右に動かしても札を動かさない(拡大・縮小のときだけ並べ直す)': 'Keep labels in place while panning the map (rearrange only when zooming)',
        '建物は名前だけ出す(図形と白い札を出さない)': 'Show buildings as names only (no shape or white label box)',
        // Beta「経路を 1 手ずつ」(段 37-4。Main/app.js の renderRouteSteps)
        '経路を 1 手ずつ(札を短く、前へ・次へで進む)': 'Route step by step (short labels, move with Back / Next)',
        '経路を 1 手ずつ': 'Route step by step',
        '‹ 前へ': '‹ Back',
        '次へ ›': 'Next ›',
        '前の手': 'Previous step',
        '次の手': 'Next step',
        // Beta「アプリと同じ画面」(段 36-3。Main/app-ui.js)。英語はアプリ(NodeSearchDialog.kt・NodeInfoBottomSheet.kt)と同じ言葉
        '地点を探す': 'Find a place',
        '検索': 'Search',
        '教室名・施設名・企画の番号': 'Room, building or project number',
        '教室名・施設名': 'Room or building',
        '前に探した言葉': 'Recent searches',
        'ひらがな・カタカナ・英数字のどれでも探せます。': 'Search in Japanese or English letters and numbers.',
        '経路を解除': 'Clear route',
        'ルート未指定': 'No route set',
        '道順': 'Directions',
        '出発地:': 'From:',
        '目的地:': 'To:',
        '接続なし': 'no connection',
        '出発地を選んでください(地図の場所を押して「ここから出発」、または「検索」)': 'Choose a starting point (tap a place on the map and "Start here", or use "Search")',
        '目的地を選んでください(地図の場所を押して「目的地にする」、または「検索」)': 'Choose a destination (tap a place on the map and "Set as destination", or use "Search")',
        '見取り図から作った通路では見つからなかったので、今までの通路で案内しています': 'No route on the walkways built from the floor plans, so guiding along the usual walkways',
        '通行止めのある階は、今までの通路で案内しています': 'Floors with closures use the usual walkways',
        '目的地の中には入れないので、近くの道まで案内しています': 'The destination cannot be entered, so guiding to the nearest path',
        '出発地の中には入れないので、近くの道から案内しています': 'The start cannot be entered, so guiding from the nearest path',
        '経由地(通る順)': 'Stops (in order)',
        '近い順に並べ直す': 'Reorder by shortest route',
        '近い順に並べ直しました': 'Reordered by the shortest route',
        '並べ直しています…': 'Reordering…',
        '出発地と目的地を先に選んでください': 'Choose the start and destination first',
        '前へ': 'Move up',
        '後ろへ': 'Move down',
        '外す': 'Remove',
        '経由地が 20 を超えると共有リンクは作れません': 'A shared link can include up to 20 stops',
        '↗ 共有': '↗ Share',
        // ストリートビュー(2026-11-07、段 6。Main/panorama-viewer.js)
        '360° 写真': '360° photo',
        '360° 写真。ドラッグか矢印のキーで見回す': '360° photo. Drag or use the arrow keys to look around',
        '前の写真': 'Previous photo',
        '次の写真': 'Next photo',
        '地図の上': 'Map top',
        'ドラッグで見回す・ピンチやホイールで拡大': 'Drag to look around · pinch or scroll to zoom',
        'ドラッグで横に見回す(この端末では上下は見られません)': 'Drag to look left and right (up and down is not available on this device)',
        '写真を読み込んでいます…': 'Loading the photo…',
        '写真を読み込めませんでした。通信の状態を確かめてから開き直してください。': 'Could not load the photo. Check your connection and open it again.',
        // 歩く矢印(2026-12-23、段 59 の A)。矢印の文は下の型(「… 約 n m」「… へ進む(約 n m)」)で訳す
        '近くのストリートビュー': 'Nearby street views',
        'ストリートビュー': 'Street view',
        '☆ ブックマーク': '☆ Bookmark',
        '★ ブックマーク済み': '★ Bookmarked',
        '普段の名前': 'Usual name',
        '部屋番号': 'Room no.',
        '担当': 'In charge',
        '分類': 'Type',
        'メモ': 'Note',
        '備考': 'Note',
        '立入禁止': 'No entry',
        '企画': 'Project',
        'くわしく見る': 'More info',
        '外のサイトで見る ↗': 'Open external site ↗',
        '中へ': 'Go inside',
        '建物そのものは行き先にできません。中の部屋を選んでください。': "A building can't be a destination. Choose a room inside.",
        // 段 8-2(再検証 N5)
        '経路はこの建物の出入口まで案内します。': 'Directions lead to this building\'s entrance.',
        'この建物はまだ案内できません。中の部屋を選んでください。': "Directions to this building aren't available yet. Choose a room inside.",
        'この建物の出入口が地図に登録されていないため、案内できません。': "This building's entrance isn't on the map yet, so no directions.",
        'この地点はまだ道につながっていないので、案内できません。': "This spot isn't connected to a path yet, so no directions.",
        'この場所の予定': 'Schedule here',
        '開催中': 'Now on',
        'スタッフだけ': 'Staff only',
        '屋台の今': 'Stall status',
        '売り切れ': 'Sold out',
        '待ちなし': 'No wait',
        'たった今': 'just now',
        '臨時の地点': 'Temporary spot',
        '通行止め': 'Closed',
        // ---- 種類 ----
        'トイレ': 'Restroom',
        '部屋': 'Room',
        '施設': 'Facility',
        '建物': 'Building',
        '階段': 'Stairs',
        'エレベーター': 'Elevator',
        '出入口': 'Entrance',
        '出入り口': 'Entrance',
        '外': 'Outside',
        '外へ戻る': 'Back outside',
        'この建物の階': 'Floors of this building',
        '受付': 'Reception',
        '受付・保健室': 'Reception / nurse',
        '救護': 'First aid',
        '休憩': 'Rest area',
        '休める所': 'Places to rest',
        '食堂・売店': 'Cafeteria / shop',
        '模擬店': 'Food stall',
        '展示': 'Exhibit',
        '体験': 'Hands-on',
        'ステージ': 'Stage',
        'その他': 'Other',
        '臨時': 'Temporary',
        '壁': 'Wall',
        '通路の点': 'Path point',
        'Wi-Fi ルーター': 'Wi-Fi router',
        // ---- 経路 ----
        'ルート案内': 'Directions',
        '経路を調べる': 'Find a route',
        '出発地': 'From',
        '目的地': 'To',
        '出発地(いまいる場所)': 'From (where you are)',
        '出発地・目的地の入力': 'Start and destination',
        '出発地と目的地を入れ替える': 'Swap start and destination',
        '出発地の候補': 'Start suggestions',
        '目的地の候補': 'Destination suggestions',
        '経路の設定': 'Route options',
        '階を移るとき': 'Changing floors',
        '指定なし': 'Any',
        '階段優先': 'Prefer stairs',
        'エレベーター優先': 'Prefer elevators',
        '階の移動を減らす': 'Fewer floor changes',
        '雨の日(外をなるべく通らない)': 'Rainy day (stay indoors)',
        '雨の日': 'Rainy day',
        '自動に戻す': 'Back to auto',
        '案内開始': 'Start guidance',
        '案内をやめる': 'Stop guidance',
        '画面で順に案内する': 'Step-by-step guidance',
        'この経路が使う階': 'Floors on this route',
        'この経路を共有': 'Share this route',
        '↗ この経路を共有': '↗ Share this route',
        '↗ 経路を共有': '↗ Share the route',
        'ほかの操作(共有・不具合の報告)': 'More (share, report a problem)',
        '行き先を地図の真ん中に出す': 'Center the destination',
        '使う階': 'Floors used',
        '出発': 'Start',
        '到着': 'Arrive',
        // 段 38-3(着いたら・残りの時間)
        '着きました': 'Arrived',
        // 経路の上の案内のカード(段 38-5。Main/app-ui.js の renderCard)
        '🏁 着きました': '🏁 Arrived',
        '次の動き': 'Next move',
        '前の手へ': 'Previous step',
        '次の手へ': 'Next step',
        '経路の詳しい情報を開く': 'Open route details',
        '1 分以内': 'within 1 min',
        '経路が見つかりませんでした': 'No route found',
        '出発地と目的地が同じです。': 'Start and destination are the same.',
        'リストから出発地と目的地を選択または正しく入力してください': 'Choose the start and destination from the list',
        '出発地を選んでください(検索するか、地図の地点を押して「ここから出発」)': 'Choose a start (search, or tap a spot and "Start here")',
        '目的地を選んでください(検索するか、地図の地点を押して「目的地にする」)': 'Choose a destination (search, or tap a spot and "Set as destination")',
        '✕ で案内を終えます': 'Tap ✕ to end guidance',
        '目印': 'Landmark',
        '右へ曲がる': 'Turn right',
        '左へ曲がる': 'Turn left',
        '右斜め前へ': 'Bear right',
        '左斜め前へ': 'Bear left',
        '引き返す': 'Turn back',
        '右へ': 'right',
        '左へ': 'left',
        '▲上行き': '▲ Up',
        '▼下行き': '▼ Down',
        'イベント中の通行止めにより、経路が見つかりませんでした。\n地図上の赤い破線が通れない場所です。': 'No route because of event closures.\nRed dashed lines on the map are closed.',
        'リンクを写しました': 'Link copied',
        'このリンクを写してください': 'Copy this link',
        // ---- 階 ----
        '階の切り替え': 'Floors',
        '階の一覧を閉じる': 'Close floor list',
        '階を選ぶ': 'Choose floor',
        // ---- 予定 ----
        'スケジュール': 'Schedule',
        '一覧': 'List',
        '会場 × 時間': 'Venue × time',
        '予定の見せ方': 'Schedule view',
        '地図で見る': 'Show on map',
        '地図で見る:': 'Show on map:',
        '教職員・係のアカウントにだけ見えています': 'Visible only to staff accounts',
        // ---- 案内チャット ----
        '模擬店や場所を言葉で聞く': 'Ask about stalls and places',
        '模擬店や場所を聞いてください。企画番号で聞くと、いちばん確実に見つかります。': 'Ask about stalls or places. Asking by project number works best.',
        '質問を入力': 'Type your question',
        '質問': 'Question',
        '送る': 'Send',
        '考えています…': 'Thinking…',
        '例(押すと聞けます)': 'Examples (tap to ask)',
        'トイレはどこ？': 'Where is the restroom?',
        '近くのトイレは？': 'Nearest restroom?',
        '休憩できる場所は？': 'Where can I rest?',
        '食べ物の店を教えて': 'Food stalls?',
        'おすすめ・人気の店は？': 'Popular stalls?',
        'いちばん空いている店は？': 'Least crowded stall?',
        '企画番号 8 の場所を教えて': 'Where is project 8?',
        // 2026-11-11: 英語の画面に日本語のまま残っていた例・苦手な質問・テスト用アカウントの札(本番の Chrome で見つけた)
        'いちばん確実': 'Most reliable',
        '怖い企画はどこ？': 'Where is the haunted house?',
        '第二実習室から体育館への行き方': 'From Practice Room 2 to the gym',
        '苦手な質問(答えられない・まちがえやすい)': 'Questions it handles poorly',
        'たこ焼きはいくら？': 'How much is takoyaki?',
        'ロボコンの展示は？': 'Where is the robot contest exhibit?',
        '「あ」「こんにちは」など': '"a", "hello", etc.',
        '順位の元になるデータ(味・人気)がありません': 'There is no data on taste or popularity.',
        '待ち時間・混み具合のデータがありません': 'There is no data on waiting times or crowds.',
        '値段・メニューは、ポスターの説明に書いてあるときだけ答えられます': 'Prices and menus are answered only when the poster description has them.',
        '登録の名前と違う呼び方・略し方は見つけにくいです。企画番号か、ポスターの名前で聞いてください': 'Nicknames and abbreviations are hard to find. Ask by project number or poster name.',
        '短すぎる言葉・あいさつには答えられません': 'Very short words and greetings cannot be answered.',
        'この PC での操作(検索した語・選んだ場所など)を、改善のために記録しています。お名前などは記録しません。': 'What you do on this PC (search words, places you choose) is recorded to improve the map. Names are not recorded.',
        '左下の「検索」で行き先を探し、詳細の「目的地にする」と「ここから出発」で経路を引きます': 'Find a place with "Search" at the bottom left, then use "Set as destination" and "Start here" in its details.',
        '部屋の点を押すと詳細が出ます。「目的地にする」で経路も引けます': 'Tap a room\'s dot for details. "Set as destination" draws a route.',
        '左下の「探す」の「ジャンル」で、トイレや自販機などをまとめて探せます': 'Use "Find" → "Category" at the bottom left to find restrooms, vending machines and more.',
        '右の「外・1F〜5F」で階を切り替えます': 'Switch floors with "Outside, 1F–5F" on the right.',
        '地図はドラッグで動かし、ホイールか ＋/− で拡大・縮小します': 'Drag to move the map; zoom with the wheel or +/−.',
        '次の方に代わるときは「始めから」を押してください': 'Press "Start over" before the next person uses this PC.',
        'テスト中の札を小さくする': 'Minimize the testing card',
        '操作方法を小さくする': 'Minimize the controls',
        '地図に経路を出す': 'Show route on map',
        'この答えはどうでしたか?': 'Was this answer helpful?',
        'よい': 'Good',
        'よくない': 'Not good',
        'よい答えだった': 'Good answer',
        'よくない答えだった': 'Bad answer',
        'ありがとうございました。': 'Thank you.',
        'ありがとうございました。案内をよくするために使います。': 'Thank you. We will use this to improve the guide.',
        'よくなかった理由を選んでください': 'What was wrong?',
        '理由を 1 つ選んでください。': 'Please choose a reason.',
        '場所や店が違う': 'Wrong place or stall',
        '経路が違う': 'Wrong route',
        '答えの内容がまちがっている': 'The answer is wrong',
        '答えが分かりにくい': 'Hard to understand',
        '答えが遅い': 'Too slow',
        '探しているものが出てこない': "Didn't find what I wanted",
        'ひとこと(なくてもよい)': 'Comment (optional)',
        'よくなかった理由のひとこと': 'Comment',
        '評価を送れませんでした。': "Couldn't send your rating.",
        '送れませんでした。電波を確かめて、もう一度試してください。': "Couldn't send. Check your connection and try again.",
        'いま案内できません。しばらくしてから試してください。': 'The guide is unavailable now. Please try again later.',
        'いまいる場所が分かりません。「◯◯から△△への行き方」のように場所の名前を入れてください': 'Your position is unknown. Ask like "from X to Y".',
        '不具合を報告': 'Report a bug',
        '関係': 'Relevance',
        'AIは間違えることがあります。大事なことは会場の案内や係の人に確かめてください。質問と答えは、案内をよくするために保存します(誰が聞いたかは残しません)。':
            'AI can make mistakes. Check important things with the information desk or staff. Questions and answers are saved anonymously to improve the guide.',
        // ---- 履歴 ----
        '履歴とブックマーク': 'History & bookmarks',
        'ブックマーク': 'Bookmarks',
        '開いた場所': 'Opened places',
        '経路の履歴': 'Route history',
        '検索した言葉': 'Searches',
        'まだありません。': 'Nothing yet.',
        '履歴を消す': 'Clear history',
        '履歴を全部消す': 'Clear all history',
        '開いたときに前回の経路を聞く': 'Ask about the last route when opening the map',
        '履歴を消しました': 'History cleared',
        '地点の詳細の ☆ でブックマークできます。': 'Bookmark places with ☆ in their details.',
        '前回の経路': 'Last route',
        '表示する': 'Show',
        'しない': 'No',
        '残す': 'Keep',
        '経路は残す': 'Keep routes',
        '経路も消す': 'Delete routes too',
        'この端末から消す': 'Remove from this device',
        'この端末だけ': 'This device only',
        'この端末の中だけに残ります(ログインすると端末どうしで揃えられます)。': 'Saved on this device only (sign in to sync across devices).',
        // ---- 表示調整 ----
        '既定に戻す': 'Reset to default',
        '文字': 'Text',
        '大きさ': 'Size',
        '配色': 'Colors',
        '明るい': 'Light',
        '暗い': 'Dark',
        '端末の設定に合わせる': 'Follow device',
        '軽い表示': 'Lite mode',
        '自動(遅い端末だけ)': 'Auto (slow devices)',
        'いつも軽くする': 'Always',
        '軽くしない': 'Never',
        '場所ごとの色分け': 'Color areas',
        '出すもの': 'Show',
        '名前の出し方': 'Labels',
        '図形と文字': 'Shape and text',
        '図形だけ': 'Shape only',
        '文字だけ': 'Text only',
        '部屋名と建物名': 'Room and building names',
        '暗い配色のとき床の画像も暗く': 'Darken floor plans in dark mode',
        // ---- 読み込み・錠 ----
        '地図を準備しています': 'Preparing the map',
        '読み込みを開始しています…': 'Starting…',
        '準備ができました': 'Ready',
        '見取り図を読み込んでいます…': 'Loading floor plans…',
        '地図データを読み込めませんでした。時間をおいて再度お試しください。': "Couldn't load the map. Please try again later.",
        'この階の見取り図を読み込めませんでした。通信環境を確認して、もう一度お試しください。': "Couldn't load this floor plan. Check your connection and try again.",
        'もう一度試す': 'Try again',
        '現在、地図は公開されていません。': 'The map is not public right now.',
        'パスワードが必要です': 'Password required',
        'パスワード': 'Password',
        '解除': 'Unlock',
        '見つかりませんでした。': 'Nothing found.',
        '見つかりませんでした。もしかして、こちらですか？': 'Nothing found. Did you mean this?',
        '見つかりませんでした。別の言葉で探すか、下の種類のボタンを使ってください。': 'Nothing found. Try other words or the category buttons.',
        'この場所は今は案内していません(イベントが終わったのかもしれません)。': 'This place is not available now (the event may have ended).',
        'この部屋は今は案内していません。地図から探してください。': 'This room is not available now. Find it on the map.',
        'この QR の場所は今は案内していません。地図から探してください。': "This QR code's place is not available now.",
        '共有された経路の場所は、今は案内していません。地図から探してください。': 'The shared route is not available now.',
        '共有された経路を読み込んでいます…': 'Loading the shared route…',
        '通路のデータを読めませんでした。ページを読み込み直してください。': 'Could not load the path data. Please reload the page.',
        '通路のデータを読み込んでいます。少し待ってから、もう一度お試しください。': 'The path data is still loading. Please wait a moment and try again.',
        'このポスターは今は掲示していません。': 'This poster is not on display now.',
        // ---- 設定(⚙️)・アカウント ----
        '管理者ログイン': 'Admin login',
        '一般ログイン': 'Log in',
        '管理者ログインは管理画面だけに入ります。地図で教職員の情報を見るには一般ログインを使ってください。': 'Admin login signs in to the admin console only. To see staff-only information on the map, use Log in.',
        // ログインを 1 つに(2026-12-11、段 37-3)
        '管理画面からログイン': 'Admin console login',
        '管理画面からのログインは管理画面だけに入ります。地図で教職員の情報を見るには、上の「ログイン」を使ってください。': 'Admin console login signs in to the admin console only. To see staff-only information on the map, use Log in above.',
        '管理画面へ': 'Admin console',
        'まだ配布用の APK はありません。': 'No APK available yet.',
        '使い方や、教職員氏名の表示についての質問をまとめています。': 'Answers to common questions about using the map.',
        '不具合の報告やご要望はこちらからお送りください。': 'Send bug reports and requests here.',
        'このサービスの利用条件と、情報の取り扱いについて。': 'Terms of service and how we handle information.',
        'はじめに': 'Introduction',
        'はじめにを読む': 'Read the introduction',
        '初めて開いたときに出した案内(利用規約・メールについて)を、もう一度読めます。': 'Read the first-time notice (terms and email) again.',
        '地図の QR': 'Map QR code',
        'アクセスコードの QR': 'Access code QR',
        'アンケートの QR': 'Survey QR',
        'アンケートにご協力ください': 'Please take our survey',
        '教職員氏名': 'Staff names',
        '地図の表示': 'Map display',
        '教員室・研究室と教職員氏名は、本校の教職員としてログインしたときだけ表示します。': 'Staff rooms, labs and staff names are shown only to school staff who sign in.',
        '教職員としてログインしています。教員室・研究室を表示し、先生が許可した地点では氏名とメモも表示します。': 'Signed in as staff. Staff rooms and labs are shown, with names where teachers allowed it.',
        '地図・経路・見取り図を見るにはパスワードが必要です。': 'A password is needed to see the map.',
        '地図・経路・見取り図を見るにはパスワードを入力してください。': 'Enter the password to see the map.',
        'パスワードを入力してください。': 'Please enter the password.',
        'パスワードが違います。': 'Wrong password.',
        '確認中...': 'Checking...',
        '解除しました。再読み込みします...': 'Unlocked. Reloading...',
        '試行回数が多すぎます。しばらく待ってから再試行してください。': 'Too many attempts. Please wait and try again.',
        'サーバーから応答がありません。時間をおいて再試行してください。': 'No response from the server. Please try again later.',
        '通信エラーが発生しました。': 'A network error occurred.',
        '外全体図': 'Campus overview',
        // ---- 表示調整(続き) ----
        '拡大したときの建物名(外)': 'Building names when zoomed (outside)',
        'Wi-Fi ルーターの位置': 'Wi-Fi routers',
        'くわしい設定(通路・Wi-Fi・種類ごとの図形)': 'Advanced (paths, Wi-Fi, shapes by type)',
        // ---- 便利な機能(段 20 の Beta。段 67 で正式に) ----
        '便利な機能': 'More features',
        '矢印だけで経路を出す(出発・到着の印を出さない)': 'Show the route as arrows only (no start/arrival pins)',
        '通路の点を出して、出発地にできるようにする': 'Show path points and allow them as a start',
        '通路の点を出して、目的地にできるようにする': 'Show path points and allow them as a destination',
        '通路の点を出して、経由地にできるようにする(「経由地を使う」も ON になります)': 'Show path points and allow them as a stop (also turns on "Use stops on the way")',
        '場所に自分のメモを書く(この端末の中だけ)': 'Write your own notes on places (kept on this device only)',
        'ストリートビューの写真を出す': 'Show street view photos',
        // Beta(段 68。Main/map-layers.js)
        'Beta(試し)': 'Beta (trial)',
        '航空写真・詳細図に切り替える(2 階・3 階の撮影した廊下だけ)': 'Switch to aerial photo / detailed plan (filmed hallways on floors 2 and 3 only)',
        'ストリートビューを試す(1〜5 階。写真の無い所はダミー)': 'Try street view (floors 1–5; placeholders where there is no photo)',
        '地図のレイヤー': 'Map layers',
        '航空写真': 'Aerial photo',
        '詳細図': 'Detailed plan',
        '模式図': 'Schematic',
        '写真なし': 'No photo',
        '進む': 'Go',
        'カメラの景色で今いる場所を探す': 'Find where you are from the camera view',
        'ハイコントラスト': 'High contrast',
        // カメラの景色で今いる場所(段 20-C。/camera.php・最初の画面の入口)
        'カメラで今いる場所': 'Find where you are with the camera',
        // タブの題名(document.title は丸ごと引く。本番で日本語のままだった)
        'カメラで今いる場所 | 高専マップ案内': 'Find where you are with the camera | Kosen Campus Map',
        '景色で今いる場所を探す': 'Find where you are from the view',
        '地図へ戻る': 'Back to the map',
        'まわりの景色をカメラに映して「この景色で探す」を押すと、ストリートビューの写真と比べて、近い場所を 3 つまで出します。選ぶと、そこを今いる場所にした地図を開きます。': 'Point the camera at your surroundings and press "Search with this view". It compares the view with street view photos and shows up to 3 nearby places. Choose one to open the map with that place as where you are.',
        '映像はこの端末の中だけで比べます。どこにも送らず、残しません。': 'The camera view is compared only on this device. It is never sent or kept.',
        '準備しています…': 'Getting ready…',
        'カメラを起こす': 'Start camera',
        'この景色で探す': 'Search with this view',
        'このページは JavaScript を使います。': 'This page needs JavaScript.',
        'まだ使えません。ストリートビューの写真がそろうと使えるようになります。': 'Not available yet. It will work once street view photos are ready.',
        '「カメラを起こす」を押して、まわりの景色を映してください。': 'Press "Start camera" and point it at your surroundings.',
        'このブラウザではカメラを使えません。': 'This browser cannot use the camera.',
        '探すしくみを読み込んでいます(初めてのときは約 19MB)…': 'Loading the search model (about 19 MB the first time)…',
        '廊下の先や目印になる物を映して「この景色で探す」を押してください。': 'Point at the corridor ahead or a landmark, then press "Search with this view".',
        'カメラを使えませんでした(許可されていません)。': 'Could not use the camera (permission denied).',
        'カメラを使えませんでした。': 'Could not use the camera.',
        '似た場所が見つかりませんでした。向きを変えて、もう一度押してください。': 'No similar place was found. Turn a little and try again.',
        '近い順に出しています。今いる場所を選んでください(違うときは、向きを変えてもう一度)。': 'Closest first. Choose where you are (if none is right, turn a little and try again).',
        '比べています…': 'Comparing…',
        '比べられませんでした。もう一度押してください。': 'Could not compare. Please try again.',
        'カメラを止めました(画面を離れたため)。': 'Camera stopped (you left the page).',
        // 通路の点を出発地に・自分のメモ(段 20-B)
        '通路の点です。ここから出発する道順を出せます。': 'This is a path point. You can start a route from here.',
        // 通路の点を目的地に(2026-11-25)
        '通路の点です。ここまでの道順を出せます。': 'This is a path point. You can get a route to here.',
        '通路の点です。ここまでの道順も、ここから出発する道順も出せます。': 'This is a path point. You can get a route to here or start one from here.',
        // 通路の点を経由地に(段 66)。文は app.js の roadStartHtml が組み立てる(組み合わせはこの 4 つと上の 3 つだけ)
        '通路の点です。ここを通る道順を出せます。': 'This is a path point. You can get a route through here.',
        '通路の点です。ここまでの道順も、ここを通る道順も出せます。': 'This is a path point. You can get a route to here or through here.',
        '通路の点です。ここから出発する道順も、ここを通る道順も出せます。': 'This is a path point. You can start a route from here or get one through here.',
        '通路の点です。ここまでの道順も、ここから出発する道順も、ここを通る道順も出せます。': 'This is a path point. You can get a route to here, start one from here, or get one through here.',
        '自分のメモ': 'My note',
        'この場所について自分用に書き残せます': 'Write a note about this place for yourself',
        'メモはこの端末の中だけに残ります(送りません)。': 'Notes stay on this device only (never sent).',
        'この端末に保存しました。': 'Saved on this device.',
        'この画面を閉じるまで覚えています(この端末には保存できませんでした)。': 'Kept until you close this page (could not save on this device).',
        '通路の点と線': 'Path points and lines',
        '壁の線': 'Wall lines',
        '階段の上り・下り(拡大したとき)': 'Stairs up/down (when zoomed in)',
        '経路の長さ': 'Route length',
        '種類ごと': 'By type',
        '出す': 'Show',
        'そのまま出す': 'Show as is',
        '図形を消して名前を薄く出す': 'Hide shapes, fade names',
        '地点': 'Spots',
        // ---- 使い方(チュートリアル) ----
        '「検索」を押して行きたい場所の名前を打つと、近い順に候補が出ます。候補を選ぶと、その場所が開きます。': 'Tap "Search" and type the place you want to go. Pick a suggestion to open it.',
        'トイレや階段は、「探す」の「ジャンル」でまとめて探せます。いまいる場所の近くも探せます。': 'Find restrooms and stairs with "Find" → "Category". You can also look near where you are.',
        '地図の上の点(部屋)を押しても、その場所の詳しい情報が出ます。': 'Tap a spot (room) on the map for details.',
        '「目的地にする」を押すと、ここまでの道順を調べられます。': 'Tap "Set as destination" to get a route here.',
        '次は出発地です。「検索」か地図の点で今いる場所を開いて「ここから出発」を押すと、地図に道順が出ます。': 'Next, the start. Open where you are with "Search" or a spot on the map, then tap "Start here".',
        '階はここで切り替えます。「外」は校舎の外の地図です。道順を出したままでも、拡大したまま移れます。': 'Change floors here. "Outside" is the campus map. The route and zoom stay.',
        '場所の詳細の「共有」で、その場所や道順のリンクを送れます。': 'Use "Share" in place details to send a link.',
        'チュートリアルが終わりました': 'Tutorial complete',
        '↺ 始めから': '↺ Start over',
        '広告': 'Ad',
        '広告を閉じる': 'Close ad',
        // ---- 履歴(続き) ----
        'アカウントで揃えています(経路はこの端末だけ)。': 'Synced with your account (routes stay on this device).',
        'アカウントで同じアカウントの端末と揃えています。': 'Synced across devices on your account.',
        'その経路の地点は、いまの地図にありません': "That route's places are not on the current map",
        '(地図に無い地点)': '(not on the map)',
        '開いた場所と検索した言葉を消します(ブックマークは残ります)。': 'Clears opened places and searches (bookmarks stay).',
        // ---- はじめに(最初に開いたときの案内) ----
        '校内の建物・部屋を探して、経路を案内する地図です。ログインしなくても使えます。': 'A map that finds buildings and rooms on campus and shows you the way. No login needed.',
        '使う前に一度お読みください。使い始めた時点で、利用規約に同意したものとして扱います。': 'Please read before use. By using the map you agree to the terms of service.',
        'メールが届かないときは迷惑メールフォルダを確認してください': "If an email doesn't arrive, check your spam folder",
        'ログインの確認コードやお問い合わせの返信は、迷惑メールとして振り分けられることがあります。 このサイトからのメールを受信できるように設定しておくと確実です。': 'Login codes and replies to inquiries may be marked as spam. Allow mail from this site to be sure.',
        'ログインの確認コードやお問い合わせの返信は、迷惑メールとして振り分けられることがあります。': 'Login codes and replies to inquiries may be marked as spam.',
        // 段 9-1(2026-11-23)で「位置の更新」を外し、文を書き換えた(index.php のヘルプ)
        'Web 版は端末の位置情報を読みません。階を移ったら、右の階の切り替えか画面の上の「使う階」でその階を開くと、案内がその階の区間に進みます。':
            'The web version does not read your location. When you change floors, open that floor with the floor switcher or the "floors used" row at the top of the screen, and the directions move to that part of the route.',
        '行きたい場所を検索して、経路を調べてみてください。': 'Search for where you want to go and get directions.',
        'スマホでもマップを見ることができます。QR を読むか、': 'You can also use the map on your phone. Scan the QR code or',
        'を開いてください。': 'open the link.',
        'アカウントを削除しました。地図はログインしなくても使えます。': 'Your account has been deleted. You can still use the map without logging in.',
        'パスワードが分からないときは、この地図を案内した人に聞いてください。': 'If you do not know the password, ask the person who told you about this map.',
        // ---- そのほか ----
        '閉じる': 'Close',
        'やめる': 'Cancel',
        '消す': 'Clear',
        'リセット': 'Reset',
        '戻る': 'Back',
        '広げる': 'Expand',
        '縮める': 'Collapse',
        '次へ': 'Next',
        'スキップ': 'Skip',
        'お問い合わせ': 'Contact',
        'お問い合わせフォーム': 'Contact form',
        '利用規約': 'Terms of use',
        'プライバシーポリシー': 'Privacy policy',
        '利用規約とプライバシーポリシー': 'Terms and privacy',
        '規約とポリシー': 'Terms & policy',
        'よくある質問': 'FAQ',
        'よくある質問を見る': 'View FAQ',
        'ポスター': 'Posters',
        '高専マップ案内': 'Kosen Campus Map',
        '高専マップ案内へようこそ': 'Welcome to the Kosen Campus Map',
        'はじめる': 'Get started',
        '操作の案内': 'How to use',
        '操作の案内を見る': 'How to use',
        '操作方法': 'Controls',
        'テスト中': 'Testing',
        'Android アプリ': 'Android app',
        'APK をダウンロード': 'Download APK',
        // 2026-11-23(検証 #18): 「ダウンロード・設定」から名前を変えた(表示の設定は「表示調整」にある)
        'アプリと案内': 'App & help',
        'アプリと案内(Android アプリ・よくある質問・お問い合わせ・規約)': 'App & help (Android app, FAQ, contact, terms)',

        '現在地は使いません': "We don't use your location",
        'イベント中です。部屋の名前が変わっていたり、通れない道や出していない場所があります。': 'An event is on. Some rooms are renamed, and some paths and places are closed.',
        'イベント期間中は、案内をよくするために、この画面での操作(検索した語・選んだ場所・開いた部屋・階の切り替え)を記録します。お名前やログインの情報は記録しません。':
            'During the event we record actions on this page (searches, selected places, floors) to improve the guide. We never record names or login details.',
    };

    const WEEKDAYS = { '日': 'Sun', '月': 'Mon', '火': 'Tue', '水': 'Wed', '木': 'Thu', '金': 'Fri', '土': 'Sat' };
    const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    const TURN_EN = { '右へ': 'Turn right', '左へ': 'Turn left', '右斜め前へ': 'Bear right', '左斜め前へ': 'Bear left' };
    /** 階の並び「2・3F」「2〜5F」を英語の書き方に(「2, 3F」「2–5F」) */
    const floorListEn = (text) => String(text).replace(/・/g, ', ').replace(/〜/g, '–');

    // 組み立てた文の型。t は中の名前を訳す(辞書に無ければそのまま)
    const PATTERNS = [
        // 「はじめに」のメールの文。送り主の番地が入る(index.php の $kmMailFrom。段 52、調査の F015)
        [/^ログインの確認コードやお問い合わせの返信は、迷惑メールとして振り分けられることがあります。 (\S+@\S+) を受信できるように設定しておくと確実です。$/, (m) => 'Login codes and replies to inquiries may be marked as spam. Allow mail from ' + m[1] + ' to be sure.'],
        // 近く(段 43。Main/nearby.js・entry.js)
        [/^直線で約 (\d+) m$/, (m) => 'about ' + m[1] + ' m in a straight line'],
        [/^ここの近く: (.+)$/, (m, t) => 'Near: ' + t(m[1])],
        [/^今いる場所\((.+)\)から$/, (m, t) => 'From where I am (' + t(m[1]) + ')'],
        [/^ここ\((.+)\)から$/, (m, t) => 'From here (' + t(m[1]) + ')'],
        [/^今いる場所\((.+)\)の近く$/, (m, t) => 'Near where I am (' + t(m[1]) + ')'],
        [/^(\d+)月(\d+)日\((.)\)$/, (m) => (WEEKDAYS[m[3]] || m[3]) + ', ' + MONTHS[Number(m[1]) - 1] + ' ' + Number(m[2])],
        // 通路の点の呼び名(段 20。Beta で出発地にしたとき)。近くの場所を添えた形(段 66)が先
        [/^通路\((.+?)・(.+) の近く\)$/, (m, t) => 'Path (' + t(m[1]) + ', near ' + t(m[2]) + ')'],
        [/^通路\((.+)\)$/, (m, t) => 'Path (' + t(m[1]) + ')'],
        // ストリートビューの歩く矢印(段 59 の A。Main/panorama-viewer.js)
        [/^(.+) へ進む$/, (m, t) => 'Go to ' + t(m[1])],
        [/^(.+) へ進む\(約 (\d+) m\)$/, (m, t) => 'Go to ' + t(m[1]) + ' (about ' + m[2] + ' m)'],
        [/^約 (\d+) m$/, (m) => 'about ' + m[1] + ' m'],
        [/^(.+) 約 (\d+) m$/, (m, t) => t(m[1]) + ' (about ' + m[2] + ' m)'],
        // カメラの景色で今いる場所の候補の近さ(段 20-C。Main/camera-locate.js)
        [/^近さ (\d+)%$/, (m) => 'Similarity ' + m[1] + '%'],
        [/^(\d+) 人待ち$/, (m) => m[1] + ' waiting'],
        [/^(.+)に更新$/, (m, t) => 'updated ' + t(m[1])],
        [/^(\d+) 分前$/, (m) => m[1] + ' min ago'],
        [/^(\d+) 時間前$/, (m) => m[1] + ' h ago'],
        [/^(\d+) 件$/, (m) => m[1] + (m[1] === '1' ? ' result' : ' results')],
        [/^見取り図を読み込んでいます… (\d+)\/(\d+)$/, (m) => 'Loading floor plans… ' + m[1] + '/' + m[2]],
        [/^地点を準備しています… (\d+)\/(\d+)$/, (m) => 'Preparing places… ' + m[1] + '/' + m[2]],
        [/^いいね\((\d+)\)$/, (m) => 'Like (' + m[1] + ')'],
        [/^いいねを外す\((\d+)\)$/, (m) => 'Unlike (' + m[1] + ')'],
        [/^企画 (.+) の場所$/, (m) => 'Location of project ' + m[1]],
        [/^企画 (.+)$/, (m) => 'Project ' + m[1]],
        [/^約 ([\d.]+) ?m$/, (m) => 'about ' + m[1] + ' m'],
        [/^地図で見る: (.+)$/, (m, t) => 'Show on map: ' + t(m[1])],
        /*
         * 帯の「次: …」「経由: …」は、曲がり角の「…を目印に右へ」より**前に**置く(2026-11-24、段 9-3 を本番で確かめて直した)。
         * 帯の文が「経由: …」で始まると「次: ↱ …を目印に右へ」が 1 つの部分として訳され、曲がり角の規則が先に当たって
         * 「Turn right at Next: ↱ …」になっていた(「次:」が文の頭のときは文全体に当たるので崩れなかった)
         */
        [/^次: (\S+) (.+)$/, (m, t) => 'Next: ' + m[1] + ' ' + t(m[2])],
        // 経由地(2026-11-24、段 9-3)。帯の「経由: …」
        [/^経由: (.+)$/, (m, t) => 'Via ' + t(m[1])],
        // 経由地が 2 つ以上(段 23-2)。帯の「経由 2: …」・地図の印の「経由 2」・一覧の数・共有で外した数
        [/^経由 (\d+): (.+)$/, (m, t) => 'Stop ' + m[1] + ': ' + t(m[2])],
        [/^経由 (\d+)$/, (m) => 'Stop ' + m[1]],
        [/^経由地 (\d+) か所$/, (m) => m[1] + (m[1] === '1' ? ' stop' : ' stops')],
        [/^共有された経由地のうち (\d+) か所は、今は案内していません。その経由地を外して経路を出します。$/, (m) => m[1] + ' of the shared stops are not available now. Showing the route without them.'],
        // 道順の番号「3. ↗ …を目印に右斜め前へ」(段 36-3。Main/app-ui.js)。曲がり角の型より前に置く(2026-12-11、段 37-4。後ろだと「Bear right at 3. ↗ …」になっていた)
        [/^(\d+)\. (.+)$/, (m, t) => m[1] + '. ' + t(m[2])],
        /*
         * 矢印で始まる曲がり角(2026-12-11、段 37-4)。Beta「経路を 1 手ずつ」の札「↱ 右へ」と、手の文・道順の一覧の「↱ …を目印に右へ」。
         * 下の「…を目印に右へ」が先に当たると矢印が名前の側に入り「Turn right at ↱ …」、札は辞書の部品の「右へ」で「↱ right」になっていた
         */
        [/^([↱↰↗↖↩]) (右へ|左へ|右斜め前へ|左斜め前へ|引き返す)$/, (m) => m[1] + ' ' + (TURN_EN[m[2]] || 'Turn back')],
        [/^([↱↰↗↖↩]) (.+)$/, (m, t) => m[1] + ' ' + t(m[2])],
        [/^(.+)を目印に(右へ|左へ|右斜め前へ|左斜め前へ)$/, (m, t) => TURN_EN[m[2]] + ' at ' + t(m[1])],
        [/^(.+)で引き返す$/, (m, t) => 'Turn back at ' + t(m[1])],
        // 階段の札「▲上行き 2・3F」「▼下行き 1〜2F」(2026-11-23、段 8-6。再検証 G: 英語の画面でも日本語のままだった。route-view.js の stairReachLines)
        [/^▲上行き (.+)$/, (m) => '▲ Up ' + floorListEn(m[1])],
        [/^▼下行き (.+)$/, (m) => '▼ Down ' + floorListEn(m[1])],
        // エレベーターの札「⇅ 1〜4F」(本番で確かめて足した。〜 だけが日本語の記号)
        [/^⇅ ([\d〜・F]+)$/, (m) => '⇅ ' + floorListEn(m[1])],
        // 建物の階の帯(app.js の renderBuildingBar。2026-11-23、段 8-6)
        [/^(.+) の中$/, (m, t) => 'Inside ' + t(m[1])],
        // 最初の画面の「今いる場所: ○○」(Main/entry.js。段 42 で足した。それまで英語の画面でも日本語のままだった)
        [/^今いる場所: (.+)$/, (m, t) => 'You are at: ' + t(m[1])],
        [/^▲ (.+) へ上る$/, (m, t) => '▲ Up to ' + t(m[1])],
        [/^▼ (.+) へ下りる$/, (m, t) => '▼ Down to ' + t(m[1])],
        // 乗り継ぎの方面看板「▲ 階段 Aから 3F へ(講義室1 方面)」(2026-12-12、段 38-3。route-view.js の transferSignText)。上の「へ上る」「へ下りる」より後
        [/^([▲▼→]) (.+ へ)(?:\((.+) 方面\))?$/, (m, t) => m[1] + ' ' + t(m[2]) + (m[3] ? ' (toward ' + t(m[3]) + ')' : '')],
        // 経路が無いときの「近くまで案内」と、道順の経由地の行(段 49)。下の「…に到着」より前
        [/^\[外\] (.+)$/, (m, t) => '[Outside] ' + t(m[1])],
        [/^近くまで案内: (.+)$/, (m, t) => 'Guide me nearby: ' + t(m[1])],
        [/^目的地から約 (\d+) m$/, (m) => 'About ' + m[1] + ' m from your destination'],
        [/^経由地(?: (\d+))?: (.+)に到着$/, (m, t) => 'Stop' + (m[1] ? ' ' + m[1] : '') + ': arrive at ' + t(m[2])],
        // 着いたら「🏁 講義室1に到着」「🏁 着きました」(段 38-3)。下の「…に到着」より前(旗が名前の側に入らないように)
        [/^🏁 (.+)$/, (m, t) => '🏁 ' + t(m[1])],
        [/^エレベーターで (.+) へ$/, (m, t) => 'Elevator to ' + t(m[1])],
        [/^(.+) から到着$/, (m, t) => 'Arriving from ' + t(m[1])],
        [/^(.+)に到着しました$/, (m, t) => 'Arrived at ' + t(m[1])],
        // Beta「アプリと同じ画面」の道順と経路の一行(段 36-3。Main/app-ui.js)。道順の番号の型は曲がり角の型より前へ移した(段 37-4)
        [/^(.+)に到着$/, (m, t) => 'Arrive at ' + t(m[1])],
        [/^(.+)から出発$/, (m, t) => 'Start from ' + t(m[1])],
        [/^階移動 (\d+)回$/, (m) => m[1] + (m[1] === '1' ? ' floor change' : ' floor changes')],
        [/^屋内外移動 (\d+)回$/, (m) => m[1] + ' in/out'],
        [/^(.+)に向かう$/, (m, t) => 'Head to ' + t(m[1])],
        [/^着いたら (.+) へ$/, (m, t) => 'then go to ' + t(m[1])],
        // 案内の帯の番号(2026-11-22、検証 #11)
        [/^区間 (\d+)\/(\d+)$/, (m) => 'Leg ' + m[1] + '/' + m[2]],
        // 残りの距離と時間「残り 約 120 m・約 2 分」(段 38-3。・で分けて訳す)
        [/^残り (.+)$/, (m, t) => 'Left: ' + t(m[1])],
        [/^約 (\d+) 分$/, (m) => 'about ' + m[1] + ' min'],
        [/^目的地まで曲がる所 (\d+) か所$/, (m) => m[1] + (m[1] === '1' ? ' turn' : ' turns') + ' to the destination'],
        [/^この先が目的地$/, () => 'Destination ahead'],
        // ジャンルの一覧でまとめた行の階のボタン(検証 #40・#42)
        [/^(.+)の階を選ぶ$/, (m, t) => 'Choose a floor of ' + t(m[1])],
        [/^(.+)から (.+) へ$/, (m, t) => 'From ' + t(m[1]) + ' to ' + t(m[2])],
        [/^(.+)を見る$/, (m, t) => 'View ' + t(m[1])],
        [/^(.+)の会場と時間$/, (m, t) => 'Venues and times on ' + t(m[1])],
        [/^「(.+)」を消す$/, (m) => 'Remove "' + m[1] + '"'],
        [/^(.+)(\(大きく見る\))$/, (m) => m[1] + ' (enlarge)'],
        [/^地点 (\d+)%$/, (m) => 'Spots ' + m[1] + '%'],
        [/^文字 (\d+)%$/, (m) => 'Text ' + m[1] + '%'],
        [/^(\d+)階$/, (m) => 'Floor ' + m[1]],
        [/^(\d+)号棟$/, (m) => 'Building ' + m[1]],
        // 数を添えた札(「ブックマーク(0)」)
        [/^(.+)\((\d+)\)$/, (m, t) => t(m[1]) + ' (' + m[2] + ')'],
    ];
    // 文の中の言葉(屋台の要約「3 人待ち・焼きそば 400 円 ほか 2 品」など)
    const INLINE = [
        [/(\d+) 人待ち/g, '$1 waiting'],
        [/(\d+) 円/g, '¥$1'],
        [/ほか (\d+) 品/g, '+$1 more'],
        [/待ちなし/g, 'no wait'],
        [/売り切れ/g, 'sold out'],
    ];
    const SEPARATORS = [' · ', '・', '、'];
    // 〜(U+301C)も日本語の字として扱う(エレベーターの札「⇅ 1〜4F」。訳せなければ元のまま返すので、ほかの文は変わらない)
    const JAPANESE = /[぀-ヿ一-鿿〜]/;

    /** 1 つの文を英語に。訳せなければ元のまま。**純粋関数** */
    function translate(text) {
        const raw = String(text);
        if (!JAPANESE.test(raw)) return raw;
        const lead = raw.match(/^\s*/)[0];
        const tail = raw.match(/\s*$/)[0];
        // HTML の改行と字下げ(「…です。\n            ログイン…」)は 1 つの空白にして辞書を引く。訳せなければ元のまま返す
        const body = raw.trim().replace(/\s+/g, ' ');
        const out = translateBody(body, 0);
        return out === body ? raw : lead + out + tail;
    }

    function translateBody(body, depth) {
        if (!JAPANESE.test(body) || depth > 4) return body;
        if (Object.prototype.hasOwnProperty.call(DICT, body)) return DICT[body];
        const t = (s) => translateBody(String(s).trim(), depth + 1);
        for (const [re, fn] of PATTERNS) {
            const m = re.exec(body);
            if (m) return fn(m, t);
        }
        // 絵文字や記号の頭(「🍽 たこ焼き屋」)は外して訳す
        const prefix = /^([^\p{L}\p{N}]+?)\s*(\p{L}.*)$/u.exec(body);
        if (prefix && prefix[1].trim() !== '' && Object.prototype.hasOwnProperty.call(DICT, prefix[2])) {
            return prefix[1] + (prefix[1].endsWith(' ') ? '' : ' ') + DICT[prefix[2]];
        }
        for (const sep of SEPARATORS) {
            if (body.includes(sep)) {
                const parts = body.split(sep);
                const out = parts.map(t);
                if (out.some((p, i) => p !== parts[i].trim())) return out.join(sep === '、' ? ', ' : (sep === '・' ? ' · ' : sep));
            }
        }
        let inline = body;
        INLINE.forEach(([re, to]) => { inline = inline.replace(re, to); });
        return inline;
    }

    /** 言語を決める(?lang= → 覚えたもの → ブラウザの言語)。**純粋関数** */
    function pickLanguage(search, saved, browserLanguages) {
        const param = /[?&]lang=(en|ja)\b/.exec(String(search || ''));
        if (param) return param[1];
        if (saved === 'en' || saved === 'ja') return saved;
        const first = (browserLanguages || [])[0] || 'ja';
        return /^ja\b/i.test(first) ? 'ja' : 'en';
    }

    /** 地図データの名前を英語の名前に入れ替える(日本語の名前は読みに回す)。**引数を書き換える** */
    function swapNames(data) {
        if (!data || typeof data !== 'object') return data;
        Object.values(data.nodes || {}).forEach((node) => {
            if (node && node.nameEn) {
                node.readings = (node.readings || []).concat([node.name]);
                // 日本語の名前も残す(ジャンルの判定は日本語の名前で行う。2026-11-22、検証 #23・#24。app.js の ownNameOf)
                node.nameJa = node.name;
                node.name = node.nameEn;
            }
        });
        (data.eventPois || []).forEach((poi) => {
            if (poi && poi.nameEn) {
                poi.readings = (poi.readings || []).concat([poi.name]);
                // 札を 2 行に折り返す目印(app.js の labelNameHtml)
                poi.nameJa = poi.name;
                poi.name = poi.nameEn;
            }
        });
        (data.posters || []).forEach((poster) => {
            if (poster && poster.titleEn) {
                poster.readings = (poster.readings || []).concat([poster.title]);
                poster.title = poster.titleEn;
            }
        });
        return data;
    }

    const api = { translate: translate, pickLanguage: pickLanguage, swapNames: swapNames, DICT: DICT };
    if (typeof module !== 'undefined' && module.exports) {
        module.exports = api;
        return;
    }
    root.KmI18n = api;

    // ---- ここから下はブラウザだけ ----
    const KEY = 'km-lang';
    let saved = null;
    try { saved = root.localStorage.getItem(KEY); } catch (e) { /* 覚えられない端末 */ }
    const lang = pickLanguage(root.location.search, saved, root.navigator.languages || [root.navigator.language]);
    api.lang = lang;
    document.documentElement.lang = lang;

    function setLanguage(next) {
        try { root.localStorage.setItem(KEY, next); } catch (e) { /* 覚えられなくても、この回は ?lang= で */ }
        let url = new URL(root.location.href);
        // 出していた経路は from=・to= で引き継ぐ(2026-11-23、段 8-6。読み直すと消えていた。Main/app.js の kmRouteShareQuery)
        let routeQuery = null;
        try { routeQuery = typeof root.kmRouteShareQuery === 'function' ? root.kmRouteShareQuery() : null; } catch (e) { routeQuery = null; }
        if (routeQuery) url = new URL('/?' + routeQuery, root.location.origin);
        url.searchParams.set('lang', next);
        root.location.replace(url.toString());
    }
    document.addEventListener('click', function (event) {
        const button = event.target.closest && event.target.closest('[data-km-lang-switch]');
        if (!button) return;
        event.preventDefault();
        setLanguage(lang === 'en' ? 'ja' : 'en');
    });
    function labelSwitches(scope) {
        const found = Array.from(scope.querySelectorAll ? scope.querySelectorAll('[data-km-lang-switch]') : []);
        if (scope.matches && scope.matches('[data-km-lang-switch]')) found.push(scope);
        found.forEach(function (button) {
            root.kmIconText(button, 'language', lang === 'en' ? '日本語' : 'English');
            button.setAttribute('lang', lang === 'en' ? 'ja' : 'en');
        });
    }

    // 日本語のときは何も置き換えない(切り替えのボタンは初めから「English」)
    if (lang !== 'en') return;

    // 地図のデータの名前(app.js が読む前。この script は app.js より先に読む)
    const inline = document.getElementById('km-map-data');
    if (inline) {
        try {
            inline.textContent = JSON.stringify(swapNames(JSON.parse(inline.textContent)));
        } catch (e) { /* 読めなければ app.js が取り直す。名前は日本語のまま */ }
    }

    const ATTRS = ['placeholder', 'title', 'aria-label', 'alt'];
    const SKIP = 'script,style,textarea,code,pre,[translate="no"],[data-km-no-translate]';

    function translateElement(el) {
        if (el.closest && el.closest(SKIP)) return;
        ATTRS.forEach(function (name) {
            const value = el.getAttribute && el.getAttribute(name);
            if (value && JAPANESE.test(value)) {
                const next = translate(value);
                if (next !== value) el.setAttribute(name, next);
            }
        });
    }
    function translateTree(rootNode) {
        if (rootNode.nodeType === 3) {
            translateText(rootNode);
            return;
        }
        if (rootNode.nodeType !== 1) return;
        // 言語の切り替えは訳さず、「日本語」の札にする(後から足された最初の画面のボタンも)
        labelSwitches(rootNode);
        if (rootNode.closest && rootNode.closest(SKIP)) return;
        translateElement(rootNode);
        rootNode.querySelectorAll('*').forEach(translateElement);
        const walker = document.createTreeWalker(rootNode, NodeFilter.SHOW_TEXT);
        let node;
        while ((node = walker.nextNode())) translateText(node);
    }
    function translateText(node) {
        const value = node.nodeValue;
        if (!value || !JAPANESE.test(value)) return;
        const parent = node.parentElement;
        if (parent && parent.closest(SKIP)) return;
        const next = translate(value);
        if (next !== value) node.nodeValue = next;
    }

    function start() {
        document.title = translate(document.title);
        labelSwitches(document);
        translateTree(document.body);
        new MutationObserver(function (records) {
            records.forEach(function (record) {
                if (record.type === 'characterData') translateText(record.target);
                else if (record.type === 'attributes') translateElement(record.target);
                else record.addedNodes.forEach(translateTree);
            });
        }).observe(document.body, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ATTRS });
    }
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start);
    else start();
}(typeof window !== 'undefined' ? window : globalThis));
