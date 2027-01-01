// app.js

/*
 * **Leaflet の札(L.Tooltip)の位置決めで、大きさを毎回読まない**(2026-11-01)。
 *
 * Pixel 7a の Chrome で測ると、ズームのたびに 70〜130ms の長い処理が出てコマが落ちていた(PC は速くて出ない)。
 * CPU の記録では Leaflet の Tooltip._setPosition が 532ms、スタイルの計算し直し(UpdateLayoutTree)が 622 回。
 * _setPosition は呼ばれるたびに offsetWidth / offsetHeight を読み、そのあと位置(transform)を書く。
 * ズームのアニメーションではコマごとに札 1 枚ずつ呼ばれるので、「前の札が書いた分の計算し直し」が札の数(70〜80)だけ起きていた。
 *
 * 札の大きさは px で決まり、ズームでは変わらない。**上向きの札だけ**、大きさを 1 度読んで札に覚えさせる
 * (このサイトの札はすべて direction: 'top')。中身を書き換えたら(_updateContent)忘れる。
 * 文字の大きさなどを変えたとき(Main/app.js の kmDeclutterLabels → forgetLabelGeometry)は世代を上げて全部忘れる。
 * 大きさ 0(出ていない)は覚えない。計算は Leaflet 1.9.4 の _setPosition の 'top' と同じ
 */
window.kmTooltipSizeGeneration = 0;
(function cacheTooltipSize() {
    const proto = window.L && L.Tooltip && L.Tooltip.prototype;
    if (!proto || typeof proto._setPosition !== 'function' || proto._kmSizeCached) return;
    proto._kmSizeCached = true;
    const originalSetPosition = proto._setPosition;
    const originalUpdateContent = proto._updateContent;
    proto._updateContent = function () {
        this._kmSize = null;
        return originalUpdateContent.apply(this, arguments);
    };
    proto._setPosition = function (pos) {
        const container = this._container;
        if (this.options.direction !== 'top' || !container) return originalSetPosition.call(this, pos);
        // 英語の画面では Main/i18n.js が札の文字を後から書き換える(「出入り口」→「Entrance」)。文字が変わったら読み直す
        const text = container.textContent;
        let size = this._kmSize;
        if (!size || size.generation !== window.kmTooltipSizeGeneration || size.text !== text) {
            size = { width: container.offsetWidth, height: container.offsetHeight, generation: window.kmTooltipSizeGeneration, text: text };
            this._kmSize = size.width === 0 && size.height === 0 ? null : size;
        }
        const point = pos.subtract(L.point(size.width / 2, size.height, true))
            .add(L.point(this.options.offset)).add(this._getAnchor());
        L.DomUtil.removeClass(container, 'leaflet-tooltip-right');
        L.DomUtil.removeClass(container, 'leaflet-tooltip-left');
        L.DomUtil.removeClass(container, 'leaflet-tooltip-bottom');
        L.DomUtil.addClass(container, 'leaflet-tooltip-top');
        L.DomUtil.setPosition(container, point);
    };
})();

/**
 * 読み込み画面(index.php の #km-loading)の進捗表示。
 *
 * 「全部揃ってから地図を見せる」方式にしたので、**利用者はここしか見ていない時間が
 * ある**。何をどこまで読んだのかを必ず出す。要素が無いページ(admin/map-editor.php)
 * では、どの呼び出しも黙って何もしない。
 */
const kmLoading = (() => {
    const root = document.getElementById('km-loading');
    const bar = document.getElementById('km-loading-bar');
    const status = document.getElementById('km-loading-status');
    let done = false;

    /*
     * 段ごとに進み具合を持つ。**1本の変数で上書きし合う形にしない。**
     * 見取り図(通信)と地点の準備(CPU)は同時に進み、後者はすぐ終わるので、
     * 素直に「最後に更新した方」を出すと、実際は通信を待っているのに
     * 「地点を準備しています… 6/6」と出たまま止まって見える(実際にそうなった)。
     *
     * weight は進捗バーの取り分。かかる時間はほぼ通信なので見取り図に厚く配る。
     * 文言は「まだ終わっていない最初の段」を出す。
     */
    const stages = [
        { key: 'images', weight: 0.85, done: 0, total: 0, text: (d, t) => `見取り図を読み込んでいます… ${d}/${t}` },
        { key: 'markers', weight: 0.15, done: 0, total: 0, text: (d, t) => `地点を準備しています… ${d}/${t}` },
    ];

    function render() {
        if (!root || done) return;

        let ratio = 0;
        for (const stage of stages) {
            if (stage.total > 0) ratio += stage.weight * (stage.done / stage.total);
        }
        if (bar) bar.style.width = `${Math.round(Math.min(Math.max(ratio, 0), 1) * 100)}%`;

        if (status) {
            const pending = stages.find(stage => stage.total === 0 || stage.done < stage.total);
            status.textContent = pending && pending.total > 0
                ? pending.text(pending.done, pending.total)
                : '準備ができました';
        }
    }

    return {
        /** 既に閉じたか。起動処理の時間切れ判定が見る。 */
        get isDone() {
            return done || root === null;
        },
        /** @param {string} key 段の名前 @param {number} doneCount @param {number} total */
        progress(key, doneCount, total) {
            const stage = stages.find(s => s.key === key);
            if (!stage) return;
            stage.done = doneCount;
            stage.total = total;
            render();
        },
        /** 読み込み画面を閉じて地図を見せる。**何度呼んでも1回しか効かない。** */
        finish() {
            if (!root || done) return;
            // 途中で打ち切った場合でも、閉じる直前は満杯にしておく
            if (bar) bar.style.width = '100%';
            if (status) status.textContent = '準備ができました';
            done = true;
            root.classList.add('is-done');
            // 初回の操作案内(Main/tutorial.js)は、地図が出てから始める
            window.kmMapReady = true;
            document.dispatchEvent(new CustomEvent('km-map-ready'));
        },
    };
})();

document.addEventListener('DOMContentLoaded', async () => {
    // ---- 地図データの取得 ----
    // 旧実装は graph.js が同期的に定義するグローバル graphData をそのまま使っていた。
    // 今は MariaDB 化した内容を受け取る。形は graph.js と揃えてある
    // ({nodes: {id: node}}, {edges: [{source,target,distance}]})ので以降は変えていない。
    //
    // 取得元は2通り:
    //   1. index.php が HTML へ同梱した <script type="application/json" id="km-map-data">
    //      … 公開ページはこちら。**往復が発生しない**ので即座に読める
    //   2. /api/map-data.php を fetch
    //      … admin/map-editor.php(同梱しない)と、1が無いときのフォールバック
    const graphData = await readMapData();

    async function readMapData() {
        const inline = document.getElementById('km-map-data');
        if (inline) {
            try {
                return JSON.parse(inline.textContent);
            } catch (error) {
                // 壊れた同梱データで詰むより、取りに行き直した方がよい
                console.error('同梱された地図データを読めませんでした。APIへ切り替えます:', error);
            }
        }
        /*
         * **待ち続けない。** 応答が返らないまま接続だけ残ると、読み込み画面が閉じても
         * 地図が空のままになり、利用者は再読み込みを重ねる(= サーバーの負荷が増える)。
         * 時間切れは取得失敗と同じ扱いにして、下の「取得できませんでした」を出す。
         */
        return fetchWithTimeout('/api/map-data.php')
            .then((res) => res.json())
            .catch((error) => {
                console.error('地図データの取得に失敗しました:', error);
                return null;
            });
    }

    /**
     * タイムアウト付きの fetch(既定 15 秒)。時間切れは AbortError で reject する。
     *
     * **打ち切るのは応答ヘッダーが届くまで。** 本文(地図データ)は大きく、遅い回線で
     * 15 秒を超えても正常なことがあるので含めない。本文が止まった場合は nginx の
     * send_timeout / proxy_read_timeout(60 秒)で接続が切れ、res.json() が失敗する。
     *
     * **このファイルの中に置く。** 共通ファイルを増やすと index.php と
     * admin/map-editor.php の両方で読み込み順を合わせる必要が出るため。
     */
    /**
     * 地図が描けないとき(錠が掛かっている・データが無い)。**地図の操作を画面から下げる。**
     *
     * このあとの初期化(検索の開閉・階の切り替え・閉じるボタン)は走らないので、
     * 検索・階・表示調整のボタンは**押しても何も起きない**まま画面に残っていた。
     * スマホでは検索のシートが開いたまま解除欄の上に被さり、「パスワードを入れる前は
     * ボタンが効かない」状態になっていた(2026-09-25、利用者の指摘)。
     *
     * 残すのはトップバー(ログイン・ダウンロード・設定)と解除欄だけ。
     * 見た目は styles.css の `.km-map-unavailable`。
     */
    function markMapUnavailable() {
        document.body.classList.add('km-map-unavailable');
    }

    function fetchWithTimeout(url, options = {}, timeoutMs = 15000) {
        const controller = new AbortController();
        const timer = window.setTimeout(() => controller.abort(), timeoutMs);
        return fetch(url, { ...options, signal: controller.signal })
            .finally(() => window.clearTimeout(timer));
    }

    // Main/panel.js(ダウンロード・パスワード解除パネル)が参照する。
    // namesUnlocked/mode は /api/map-data.php のレスポンスにそのまま入っている。
    window.kmMapMeta = {
        namesUnlocked: graphData && graphData.namesUnlocked === true,
        mode: graphData && graphData.mode,
        // 地図そのものに錠が掛かっているか。掛かっていればノードも階も空で届く。
        mapLocked: graphData && graphData.mapLocked === true,
        // どちらかの錠がパスワードを求めているか。入力欄を出すかの判断に使う。
        passwordRequested: graphData && graphData.passwordRequested === true,
    };

    /*
     * 地図そのものに錠が掛かっている場合。
     *
     * **空の地図を描かない。** サーバーは nodes と edges を空で返すが、空配列は
     * JavaScript では真なので、下の「取得できませんでした」の判定はすり抜ける。
     * そのまま進むと**何も無い地図が黙って表示される**ことになり、
     * 利用者には壊れているようにしか見えない。理由と、次にすることを出す。
     */
    if (graphData && graphData.mapLocked === true) {
        markMapUnavailable();
        const mapEl = document.getElementById('map');
        if (mapEl) {
            const notice = document.createElement('div');
            notice.className = 'km-map-error km-map-locked';

            /*
             * **入力欄をここに出す。**
             *
             * 以前は「右下の『ダウンロード・設定』から入力してください」と案内するだけ
             * だった。地図が真っ白な画面で、隠れているパネルを開かせるのは無理がある ——
             * 実際、開ける手段が無いという報告になった。**塞いだ本人が鍵を渡す。**
             *
             * フォームは Main/unlock.js が組み立てる(パネル側と同じもの)。
             * admin/map-editor.php は unlock.js を読まないので、有無を見てから呼ぶ
             * (そちらは guard.php で錠の内側に入るため、ここには来ない)。
             */
            if (graphData.passwordRequested && typeof window.kmRenderUnlockForm === 'function') {
                window.kmRenderUnlockForm(notice, {
                    heading: 'パスワードが必要です',
                    description: '地図・経路・見取り図を見るにはパスワードを入力してください。',
                    autoFocus: true,
                });
            } else {
                notice.textContent = graphData.passwordRequested
                    ? '地図を見るにはパスワードが必要です。左下の「メニュー」の「アプリと案内」からパスワードを入力してください。'
                    : '現在、地図は公開されていません。';
            }
            mapEl.prepend(notice);
        }
        kmLoading.finish();
        return;
    }

    // データベースが落ちている・移行前などで nodes/edges が無い場合は、
    // 意味の無いエラーで落ちる前にここで止める。
    if (!graphData || !graphData.nodes || !graphData.edges) {
        markMapUnavailable();
        console.error('地図データを取得できませんでした:', graphData && graphData.error);
        const mapEl = document.getElementById('map');
        if (mapEl) {
            // 見た目は styles.css のクラスで作る。style="…" 属性は CSP に弾かれて
            // **文字だけが裸で出る**(このメッセージ自体が読めなくなっていた)。
            const notice = document.createElement('div');
            notice.className = 'km-map-error';
            notice.textContent = '地図データを読み込めませんでした。時間をおいて再度お試しください。';
            mapEl.prepend(notice);
        }
        // 読み込み画面を残すと、失敗したことが利用者に伝わらないまま固まる
        kmLoading.finish();
        return;
    }

    // 地図編集ツール(admin/map-editor.php の editor.js)が読み書きする。
    // 閲覧だけの公開ページでも公開しておいて構わない(中身は /api/map-data.php が
    // 返したものと同じで、教職員氏名は解除していなければ既に null になっている)。
    window.graphData = graphData;

    /*
     * ---- ポスター(2026-10-21、lib/posters.php) ----
     *
     * 出し方(表示しない / イベント中のみ / 常に表示)はサーバーが決め、出さないときは空で届く。
     * 地点に置いたものは、その地点の詳細に出し、地図の名前に 🖼️ を付ける。
     * 一覧のページ(/posters.php)から来たとき(`?room=…&poster=<番号>`)は、そのポスターを詳細の先頭に出す。
     */
    const postersById = new Map();
    const postersByNode = new Map();
    (graphData.posters || []).forEach(function (poster) {
        postersById.set(Number(poster.id), poster);
        // 企画の番号で置いたポスターは、その番号の地点全部に出す(2026-10-23。nodeIds。無い古い応答は nodeId だけ)
        const nodeIds = Array.isArray(poster.nodeIds) && poster.nodeIds.length > 0 ? poster.nodeIds : (poster.nodeId ? [poster.nodeId] : []);
        nodeIds.forEach(function (nodeId) {
            if (!postersByNode.has(nodeId)) postersByNode.set(nodeId, []);
            postersByNode.get(nodeId).push(poster);
        });
        // 名前が番号の一時地点(臨時の地点)にも出す。鍵は 'poi:<番号>'(2026-10-23)
        (poster.poiIds || []).forEach(function (poiId) {
            const key = 'poi:' + poiId;
            if (!postersByNode.has(key)) postersByNode.set(key, []);
            postersByNode.get(key).push(poster);
        });
    });

    /*
     * ---- 企画のスケジュール(2026-10-23、lib/event-schedule.php) ----
     * 一般に出す印の行だけが届く。場所は企画の番号から引いた地点(nodeIds)。地点の詳細に「この場所の予定」を出す。
     * 一覧は Main/event-schedule.js が出す
     */
    const scheduleByNode = new Map();
    (graphData.schedule || []).forEach(function (entry) {
        (entry.nodeIds || []).forEach(function (nodeId) {
            if (!scheduleByNode.has(nodeId)) scheduleByNode.set(nodeId, []);
            scheduleByNode.get(nodeId).push(entry);
        });
        (entry.poiIds || []).forEach(function (poiId) {
            const key = 'poi:' + poiId;
            if (!scheduleByNode.has(key)) scheduleByNode.set(key, []);
            scheduleByNode.get(key).push(entry);
        });
    });
    const focusPosterMeta = document.querySelector('meta[name="km-focus-poster"]');
    const focusPosterId = focusPosterMeta ? Number(focusPosterMeta.getAttribute('content')) : 0;

    // ---- 初期設定 ----
    /*
     * 階を移るときの好み(2026-09-22)。**端末に覚える**(閲覧者ごとの好みなのでサーバーへは送らない)。
     * 値を変えるとグラフの重みが変わるので、`dijkstra` を作り直す。
     */
    const KM_VERTICAL_KEY = 'km-route-vertical-v1';

    function loadVerticalPreference() {
        try {
            const saved = window.localStorage.getItem(KM_VERTICAL_KEY);
            if (saved === 'elevator' || saved === 'stairs' || saved === 'any') return saved;
        } catch (e) {
            // 読めないだけ。指定なしで進む
        }
        return 'any';
    }

    let verticalPreference = loadVerticalPreference();

    /*
     * 経路の条件(2026-09-25)。C 階の移動を減らす / D 雨の日。**端末に覚える**(閲覧者ごとの好み)。
     * 重みそのもの(KM_ROUTE_WEIGHTS)は触らせない —— 決めるのは管理側で、将来は
     * 配信データの routeWeights で一般の既定を配る予定(graphData.routeWeights があれば使う)。
     */
    const KM_ROUTE_OPTIONS_KEY = 'km-route-options-v1';

    /*
     * 「雨の日」は一関の天気で自動に付け外しする(2026-11-05。Main/weather.js)。**自分で切り替えたら、その日だけ手動**
     * (rainManualDay にその日を覚える)。端末に覚えるのは手で選んだ値(savedRouteOptions)で、効いている値(routeOptions)とは分ける
     */
    function loadRouteOptions() {
        try {
            const saved = JSON.parse(window.localStorage.getItem(KM_ROUTE_OPTIONS_KEY) || '{}');
            return {
                fewerFloors: saved.fewerFloors === true,
                rain: saved.rain === true,
                rainManualDay: typeof saved.rainManualDay === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(saved.rainManualDay) ? saved.rainManualDay : null,
                // 経由地を使う(段 9-3)。段 67 で正式にして既定は ON。前はほかの設定を変えただけで OFF も覚えていたので、自分で切り替えた印があるときだけ使う
                via: saved.viaChosen === true ? saved.via === true : true,
                viaChosen: saved.viaChosen === true,
            };
        } catch (e) {
            return { fewerFloors: false, rain: false, rainManualDay: null, via: true, viaChosen: false };
        }
    }

    function saveRouteOptions() {
        try {
            window.localStorage.setItem(KM_ROUTE_OPTIONS_KEY, JSON.stringify(savedRouteOptions));
        } catch (e) {
            // 保存できなくても、この画面の間は効く
        }
    }

    let savedRouteOptions = loadRouteOptions();
    const weatherApi = window.KmWeather || null;
    let routeOptions = {
        fewerFloors: savedRouteOptions.fewerFloors,
        // 天気を読む前は、その日に手で選んでいればそれ、無ければ付けない(天気が届いたら合わせる)
        rain: weatherApi ? weatherApi.rainState(savedRouteOptions, null, weatherApi.localDay()).rain : savedRouteOptions.rain,
    };

    function dijkstraOptions() {
        return {
            vertical: verticalPreference,
            fewerFloors: routeOptions.fewerFloors,
            rain: routeOptions.rain,
            weights: graphData.routeWeights,
        };
    }

    let dijkstra = new Dijkstra(graphData.nodes, graphData.edges, dijkstraOptions());

    /*
     * 見取り図から作った通路の網で探す方(2026-11-27、段 25-2 で Beta・段 27-1 で Release。Main/auto-route.js)。
     * 網(?autoPaths=1)を読むまでと、地図エディタ(window.isAdmin。道ノードを直す所なので今の網で探す)では null。
     * 今の網(dijkstra)はいつも残す(網の無い階・見つからないときに戻る)
     */
    let autoPathsData = null;
    let autoRouteGraph = null;
    let autoDijkstra = null;
    /** 入れない場所の地点(段 33-5。網の noEntry。色分けの画像の赤) */
    let autoNoEntry = new Set();
    function rebuildAutoDijkstra() {
        autoRouteGraph = null;
        autoDijkstra = null;
        autoNoEntry = new Set();
        if (!autoPathsData || !window.KM_AUTO_ROUTE || window.isAdmin) return;
        autoRouteGraph = window.KM_AUTO_ROUTE.buildRouteGraph(graphData.nodes, graphData.edges, autoPathsData);
        autoNoEntry = new Set(autoRouteGraph.noEntry || []);
        /*
         * 自動の点は graphData.nodes に**数えない形で**足す(enumerable: false)。経路の線・案内文・帯は id で引くので要るが、
         * 一覧・印・検索・通路の点の描画(Object.keys で回す所)には出さない。今の網(dijkstra)も for…in で回すので入らない。
         * 作り直しても残す(出ている経路が壊れないように)
         */
        Object.keys(autoRouteGraph.autoNodes).forEach((id) => {
            Object.defineProperty(graphData.nodes, id, { value: autoRouteGraph.autoNodes[id], enumerable: false, configurable: true, writable: true });
        });
        autoDijkstra = new Dijkstra(autoRouteGraph.nodes, autoRouteGraph.edges, dijkstraOptions());
    }

    function rebuildDijkstra() {
        dijkstra = new Dijkstra(graphData.nodes, graphData.edges, dijkstraOptions());
        rebuildAutoDijkstra();
    }
    // 地図編集ツールが地点や線を変えたあとにも作り直せるようにしておく
    window.kmRebuildDijkstra = rebuildDijkstra;

    // 階の初期値。index.php 側でも同名のグローバルを立てていたが、こちらが後から
    // 上書きするため二重管理になっていた。**編集ツールは新規ノードの階として
    // この値をそのまま保存する**ので、ずれていると違う階に作られてしまう。
    // 正本をここ1箇所に統一し、index.php 側の宣言は外してある。
    window.currentFloor = "1"; // 文字列として扱う
    let currentRoutePath = null;
    /*
     * 出発地・目的地は**地点の id で持つ**(2026-10-23、利用者の報告「出発地・目的地にできない。ボタンが反応しない」)。
     * 以前は入力欄の文字(札)から引き直していたので、同じ札の地点が 2 つあると先の方になり、
     * 一時地点(つなぎ先が道や階段)は札にできず黙って断られていた。手で打ち直したら id は捨てて、文字から引く
     */
    let routeStartId = null;
    let routeEndId = null;
    // 一時地点を選んだときはその番号(共有のリンクに入れる。つなぎ先の道の id では、開いた人に名前が出ない)
    let routeStartPoi = null;
    let routeEndPoi = null;
    /*
     * 経由地(2026-11-24、段 9-3。Beta・既定は OFF)。出発地・目的地と同じく地点の id(一時地点ならその番号も)で持つ。
     * 経路の中の経由地の位置は routeViaIndexes(段 23-2 で並びにした)
     */
    let routeViaId = null;
    let routeViaPoi = null;
    /*
     * 経由地の一覧(2026-11-26、段 23-2。Beta「経由地を無制限に」)。{id, poi, label} を通る順に持つ。
     * Beta が ON なら、経由地の欄で選んだ所をここの最後に足して欄を空ける。OFF なら空のまま(経由地は今までどおり欄の 1 つ)。
     * 経由地が 2 つ以上の共有のリンク(vias=)から開いたときは、Beta が OFF でもここに入れる。
     * routeViaIndexes・routeViaStops は、いま出している経路の中の経由地の位置と、その経由地(同じ並び。経由地なしは空)
     */
    let routeVias = [];
    let routeViaIndexes = [];
    let routeViaStops = [];
    // 共有のリンクに入れられる経由地の数(index.php の vias= と同じ)。超えたら共有のリンクを作らない(利用者の決め、11-26)
    const KM_VIA_SHARE_MAX = 20;
    // 経由地つきの共有のリンクから開いたとき(このページの間だけ、設定が OFF でも経由地の欄を出す)
    let routeViaFromShare = false;
    // 経路を引き直したところ。この 1 回だけ経路に合わせて寄せる(階を移るたびに拡大率を戻さない。2026-10-23)
    let routeFitPending = false;
    /*
     * 階のレールを畳むための状態(使うのは下の「階のレールを自動で畳む」節)。
     *
     * **宣言だけ先に置く。** 畳む処理は地図の `dragstart` からも呼ばれ、
     * そちらの登録はこの節より前にある —— 途中に await が1つ入るだけで
     * 「初期化前の変数に触れた」で止まる(検索パネルで一度そうなった)。
     */
    const KM_FLOOR_IDLE_MS = 5000;
    let floorIdleTimer = null;
    let floorPointerInside = false;
    let currentMarkers = [];
    let adminEdges = []; // 管理者用の全経路表示用

    /*
     * 経路の端の名前(2026-12-14、段 41。正式化の段 2)。それまでは経路の欄(出発地・目的地・経由地の入力欄)の文字が正本だったが、
     * 欄はアプリと同じ画面(段 38-5 で正式)で隠したまま使われていなかったので、欄ごと外して名前をここに持つ。
     * 地点(routeStartId など)が決まっているときの見せ方の名前。経路を引くのは runRoute(下の方)。
     * var にする(起動の早い所・宣言より前の関数からも読まれる。let だと宣言前の参照で止まる)
     */
    var routeStartLabel = '';
    var routeEndLabel = '';
    var routeViaLabel = '';

    /*
     * 案内の文(次の動き・残り)は renderRouteBar が組み立て、経路の上のカード(Main/app-ui.js)へ渡す。
     * 段 41 で通常の画面の帯(#km-route-bar)は外した(カードが同じ文を出す)。
     */
    let routeSteps = [];
    // 曲がる所と目印(computeRouteTurns。2026-10-30、振り返りのフェーズ 3 の 3)
    let routeTurnList = [];
    // いま案内している区間。見ている階に合わせて進む(syncRouteStepToFloor。段 9-1 で「位置の更新」を外した)
    let routeStepIndex = 0;
    /*
     * 手(曲がる所・乗り継ぎ・到着を経路の順に。buildRouteMoves)と、いま見ている手の番号(2026-12-11、段 37-4。
     * Beta「経路を 1 手ずつ」の前へ・次へと番号の丸が動かす。道順の一覧もこの並びで出す)
     */
    let routeMoves = [];
    let routeTurnIndex = 0;

    /*
     * ページごと送られたままにしない(2026-10-24、利用者の指摘)。スマホでキーボードを出すと、ブラウザが入力欄を見せようとして
     * ページ全体を上へ送ることがあり、閉じたあとも上の検索の窓が画面の外に残った。このページは送らない作り
     * (html・body は overflow: hidden)なので、入力欄から離れたときとキーボードが下りたときに元へ戻す
     */
    function resetPageScroll() {
        const active = document.activeElement;
        if (active && (active.tagName === 'INPUT' || active.tagName === 'SELECT' || active.tagName === 'TEXTAREA')) return;
        const root = document.scrollingElement || document.documentElement;
        if (root.scrollTop !== 0 || root.scrollLeft !== 0) window.scrollTo(0, 0);
        if (document.body.scrollTop !== 0) document.body.scrollTop = 0;
    }
    document.addEventListener('focusout', () => window.setTimeout(resetPageScroll, 150));
    if (window.visualViewport) window.visualViewport.addEventListener('resize', () => window.setTimeout(resetPageScroll, 150));

    const floorBtns = document.querySelectorAll('.floor-btn');

    // 管理者用グローバル変数 (builder.jsと共有)
    window.builderMode = "none";
    window.selectedNodesForEdge = [];


    // ---- Leaflet マップ初期化 ----
    // mapStyle(下で const にする)より前なので、window から直接読む
    const KM_MIN_ZOOM = window.KM_MAP_STYLE.zoomForScale(window.KM_MAP_STYLE.MIN_SCALE);
    const KM_MAX_ZOOM = window.KM_MAP_STYLE.zoomForScale(window.KM_MAP_STYLE.MAX_SCALE);
    window.map = L.map('map', {
        crs: L.CRS.Simple,
        /*
         * 拡大の範囲はアプリと同じ倍率 0.5〜5(MapTransformState.kt。端末の実の画素で。段 8-1)。
         * それまでは -1〜3(PC で 0.5〜8 倍・スマホで実の 1.3〜21 倍)で、アプリより深く寄れた
         */
        minZoom: KM_MIN_ZOOM,
        maxZoom: KM_MAX_ZOOM,
        zoomControl: false,
        /*
         * 倍率を 0.25 刻みにする。既定の 1 刻みだと、収まる一番大きい倍率が
         * **実際に使える広さの半分**になることがある(2倍飛びなので)。
         * 検索パネルを畳んでも地図が大きくならない、という形で現れていた。
         * ボタンでの拡大縮小は従来どおり 1 ずつ動かす(zoomDelta は既定の 1)。
         */
        zoomSnap: 0.25,
    });
    /*
     * ズームボタンは**右下**(2026-09-05)。左下は操作ピル(検索・表示調整)が使う。
     *
     * 以前は 'bottomleft' に置き、スマホ幅のときだけ Main/zoom.js が
     * トップバーへ引っ越しさせていた。バーを一段に細くしたことで置き場所が無くなり、
     * そもそも画面の一番上は**片手で持ったときに親指が最も届かない**。
     * zoom.js は Old/Main/ へ退避した。
     */
    L.control.zoom({ position: 'bottomright' }).addTo(window.map);

    /*
     * 経路の重ね(2026-10-23、利用者の指摘「出発の表示がノードよりも後ろ。最前面に」)。
     * Leaflet の既定では地点の点(markerPane 600)より札(tooltipPane 650)が前で、出発・到着の印は点と同じ層にいた。
     *   kmRouteLine 610 … 経路の線と途中の点。地点の点より前、札より後ろ
     *   kmRoutePins 680 … 出発・到着の印。札より前、吹き出し(popupPane 700)より後ろ
     * z-index は CSSOM で入れる(style 属性ではないので CSP に掛からない。Leaflet 自身も同じことをしている)
     */
    window.map.createPane('kmRouteLine').style.zIndex = '610';
    window.map.createPane('kmRoutePins').style.zIndex = '680';

    /*
     * 経路の線と扉の線の SVG は、画面の周り 1 画面ぶんまで描いておく(2026-12-11、段 37-3。利用者の文書「画面外から戻すと矢印と扉が消える件」)。
     * Leaflet の既定は周り 10%(padding .1)で、描く範囲は動かし終わったとき(moveend)にしか取り直さない。
     * そのため、画面の外へ出して指を離してから戻すと、もう一度指を離すまで線と扉が消えていた。
     * 経路と扉は線の数が少ないので、範囲を広げても重くなりにくい。ほかの線(区画・通行止めなど)は今のまま既定の SVG
     */
    const KM_SVG_PADDING = 1;
    const routeLineRenderer = L.svg({ pane: 'kmRouteLine', padding: KM_SVG_PADDING });
    const doorRenderer = L.svg({ padding: KM_SVG_PADDING });

    /*
     * 地図の初期化が終わったことを知らせる。**送出は残す** ——
     * 地図を触る側から見れば「使える状態になった」合図(Main/top-bar.js が全画面のボタンを置く。2026-10-30)。
     */
    window.dispatchEvent(new CustomEvent('km:map-ready'));

    // 先頭の "/" があることが重要。ブラウザは <img src> をページの URL 基準で解決するため、
    // "Main/Picture/…" のような文書相対だと /admin/map-editor.php から読んだときに
    // /admin/Main/Picture/… になって 404 する。ルート相対にしておけば公開ページ("/")と
    // 管理画面(/admin/…)のどちらから読んでも同じ場所を指す。
    const fallbackFloorImages = {
        "outside": "/Main/Picture/外全体図.png",
        "1": "/Main/Picture/１階.png",
        "2": "/Main/Picture/２階.png",
        "3": "/Main/Picture/３階.png",
        "4": "/Main/Picture/４階.png",
        "5": "/Main/Picture/５階.png"
    };

    /*
     * 見取り図のURLは、サーバーが返す floors(km_map_floors 由来)を正本にする。
     * lib/map-data.php が ?v=<更新時刻> を付けた形で返すので、**nginx に 30日の
     * キャッシュ指示を入れても差し替えが反映される**。
     * floors が空/壊れている場合だけ、上の埋め込みへ落ちる(地図が出ない方が困る)。
     */
    const floorImages = (() => {
        const fromServer = {};
        for (const floor of (graphData.floors || [])) {
            if (floor && floor.id != null && typeof floor.svgPath === 'string' && floor.svgPath !== '') {
                fromServer[String(floor.id)] = floor.svgPath;
            }
        }
        return Object.keys(fromServer).length > 0 ? fromServer : fallbackFloorImages;
    })();

    /*
     * 場所ごとに色分けした床(2026-10-30、振り返りのフェーズ 1。管理画面「地図の色分け」が塗って置く。lib/area-paint.php)。
     * 塗っていない階・塗ったあと床を差し替えた階は無い(塗っていない床を出す)。表示調整の「場所ごとの色分け」で切れる
     * (tuning より先に読むので、ここでは保存した値を直に見る。切り替えは applyTuning が reloadFloorImages で反映する)
     */
    const floorAreaImages = {};
    (graphData.floors || []).forEach((floor) => {
        if (floor && floor.id != null && typeof floor.areaPath === 'string' && floor.areaPath !== '') floorAreaImages[String(floor.id)] = floor.areaPath;
    });
    /*
     * 部屋の真ん中(2026-11-26、段 24。管理画面「地図の色分け」が作って置く。lib/area-paint.php)。
     * 階ごとに {地点の id: [x, y, 左, 下, 右, 上]}(Web の座標)。印・札・経路の端をそこへ出す。
     * 2026-11-27(段 26-2、利用者「完璧なので Beta から外して Release に」): Beta を外し、公開の地図では誰でも常に効く。
     * **地図エディタ(window.isAdmin)では効かせない**(地点を置き直すときは本当の位置を見る)。
     * **地点のデータの座標は変えない**(経路の距離・案内・地図エディタは元の座標)
     */
    const floorRoomCenters = {};
    (graphData.floors || []).forEach((floor) => {
        if (floor && floor.id != null && floor.roomCenters && typeof floor.roomCenters === 'object') floorRoomCenters[String(floor.id)] = floor.roomCenters;
    });
    /** 箱の外へこれだけはみ出していても同じ部屋とみなす(Web の座標。区画の箱は線の脇の 1px を含まない) */
    const ROOM_CENTER_BOX_SLACK = 4;
    /**
     * 地点を描く位置。真ん中があり、**地点の今の座標が作ったときの部屋の箱の中**なら真ん中
     * (地点を別の部屋へ動かしたあとに古い真ん中を使わない)。それ以外は地点そのもの(x・y を読むだけ)
     */
    function displayPointOf(id, node) {
        if (!node || window.isAdmin) return node;
        const centers = floorRoomCenters[String(node.floor)];
        const c = centers ? centers[String(id)] : null;
        if (!Array.isArray(c) || c.length !== 6) return node;
        const x = Number(node.x);
        const y = Number(node.y);
        const s = ROOM_CENTER_BOX_SLACK;
        if (!(x >= c[2] - s && x <= c[4] + s && y >= c[3] - s && y <= c[5] + s)) return node;
        return { x: Number(c[0]), y: Number(c[1]) };
    }
    window.kmDisplayPointOf = displayPointOf;

    let areaColorsOn = window.KM_MAP_STYLE ? window.KM_MAP_STYLE.load().areaColors !== false : true;
    /** その階で出す床の画像(色分けがあって ON ならそちら) */
    function floorImageUrl(floor) {
        return (areaColorsOn && floorAreaImages[floor]) || floorImages[floor];
    }

    /*
     * ---- ノード座標系 ----
     *
     * **ノードの座標は画像の解像度に従属させない。**
     *
     * ノードは admin/assets/js/map-editor.js が `Math.round(event.latlng.lng)` で作る。
     * L.CRS.Simple では latlng が imageOverlay の bounds の座標そのものなので、
     * bounds を画像の固有サイズから作っていると「画像を差し替えた瞬間に全ノードがずれる」。
     * 実際、見取り図を 1122x1122 の SVG から 801x801 の PNG へ替えたときに約1.4倍ずれる。
     *
     * そこで座標系は km_map_floors(coord_width / coord_height)を正本にする。
     * 値が無い階だけ、従来どおり画像の固有サイズへ落ちる(移行前と同じ挙動)。
     */
    const floorCoordSpace = (() => {
        const map = {};
        for (const floor of (graphData.floors || [])) {
            if (!floor || floor.id == null) continue;
            const w = Number(floor.coordWidth);
            const h = Number(floor.coordHeight);
            if (Number.isFinite(w) && w > 0 && Number.isFinite(h) && h > 0) {
                map[String(floor.id)] = { w, h };
            }
        }
        return map;
    })();

    /** その階の bounds。座標系が分かっていればそれを使い、無ければ画像の実寸に従う。 */
    function boundsForFloor(floor, naturalWidth, naturalHeight) {
        const space = floorCoordSpace[String(floor)];
        if (space) return [[0, 0], [space.h, space.w]];

        const w = (naturalWidth && naturalWidth > 0) ? naturalWidth : 1500;
        const h = (naturalHeight && naturalHeight > 0) ? naturalHeight : 1000;
        return [[0, 0], [h, w]];
    }

    /*
     * ---- 画像・ノードの事前読み込み ----
     *
     * 従来は changeFloor() のたびに new Image() でネットワークから読みに行っていた。
     * ブラウザキャッシュが効けば2回目以降は速いが、キャッシュが効かない環境
     * (キャッシュ無効化・初回切替など)では毎回ロード待ちが発生し、切替直後に
     * 建物が一瞬崩れて見える原因になっていた。ここで先読みしてサイズ込みでキャッシュしておき、
     * 切替時はキャッシュを最優先で使う。**読むのはいまの階と隣の階だけ**(2026-10-30。下の neighborFloors)。
     */
    const preloadedImages = {}; // floor -> { src, bounds }
    const imagePreloadPromises = {};

    function preloadFloorImage(floor) {
        if (imagePreloadPromises[floor]) return imagePreloadPromises[floor];
        const url = floorImageUrl(floor);
        if (!url) return Promise.resolve(null);

        imagePreloadPromises[floor] = new Promise((resolve) => {
            const img = new Image();
            img.onload = function () {
                const entry = { src: img.src, bounds: boundsForFloor(floor, this.width, this.height) };
                preloadedImages[floor] = entry;
                resolve(entry);
            };
            img.onerror = function () {
                console.error("Failed to preload image: " + img.src);
                delete imagePreloadPromises[floor]; // 失敗時は次回また試せるようにする
                resolve(null);
            };
            img.src = encodeURI(url);
        });
        return imagePreloadPromises[floor];
    }

    /*
     * 全階の見取り図を読み込む。**読み込み画面はこれが終わるまで閉じない。**
     *
     * 同時に投げる数を絞る(PRELOAD_CONCURRENCY)。共有ホスティングや PHP 組み込み
     * サーバーは同時接続数が少なく、一度に6枚投げるとコネクションが握りつぶされる
     * ことがある(開発サーバーで実測)。かといって1枚ずつでは遅いので、間を取る。
     * 本番は nginx の HTTP/2 で多重化されるため、この程度で詰まらない。
     *
     * 表示中の階を最優先で読む。読み込み画面を抜けた直後に見えるのはその階なので、
     * 万一タイムアウトで打ち切られても地図が出せる状態にしておく。
     */
    const PRELOAD_CONCURRENCY = 3;

    /**
     * 読み込む順を決める。**Object.keys() の順に頼らない。**
     *
     * JS のオブジェクトは整数風のキー("1"〜"5")を昇順で先に、文字列キー("outside")を
     * 後ろに並べる。今はその偶然で外全体図(74KB・全画像の約半分)が最後に来ているが、
     * 階の id を足したり変えたりすると黙って順序が変わる。ここで明示しておく。
     *
     * 現在の階 → 数字の階(昇順) → その他、の順。重い外全体図は後回しでよい
     * (最初に映すのは数字の階で、そちらが先に揃うほど早く地図を見せられる)。
     */
    function preloadOrder(firstFloor) {
        const first = String(firstFloor);
        const rest = Object.keys(floorImages).filter(floor => floor !== first);
        rest.sort((a, b) => {
            const na = Number(a), nb = Number(b);
            const aNum = Number.isFinite(na), bNum = Number.isFinite(nb);
            if (aNum && bNum) return na - nb;
            if (aNum) return -1;   // 数字の階を先に
            if (bNum) return 1;
            return a.localeCompare(b);
        });
        return [first, ...rest].filter(floor => floorImages[floor]);
    }

    /**
     * 隣の階(上下)。並びは 外 → 1F → 2F → …(外の隣は 1F)。数字でない階(足した建物など)はその後ろ。
     * **先読みはいまの階と隣だけ**(2026-10-30、振り返りのフェーズ 2「軽くする」)。
     * それまでは全階を読んでいた。遅い端末では 1600×1200 の絵を 6 枚ほどいて持つだけで重い
     */
    function neighborFloors(floor) {
        const ordered = preloadOrder(floor).slice();
        ordered.sort((a, b) => floorRank(a) - floorRank(b) || a.localeCompare(b));
        const at = ordered.indexOf(String(floor));
        if (at < 0) return [];
        return [ordered[at - 1], ordered[at + 1]].filter(Boolean);
    }
    function floorRank(floor) {
        if (floor === 'outside') return 0;
        const n = Number(floor);
        return Number.isFinite(n) ? n : 1000;
    }
    /** 切り替えた先の階の隣を、裏で読んでおく */
    function preloadNeighborFloors(floor) {
        neighborFloors(floor).forEach((next) => { preloadFloorImage(next); });
    }

    /**
     * いまの階と隣の階の見取り図を読む(ほかの階は切り替えたときに読む)。
     *
     * @param {Function} onFirstReady 現在の階が読めた時点で呼ぶ。**ここで地図を見せる。**
     *   全階を待ってから見せていた頃は、1Mbps で「1階は6.0秒で揃っているのに
     *   読み込み画面が閉じるのは19.3秒」という状態だった(実測)。
     * @returns {Promise<void>} 読み終えたら解決する(裏で進む)
     */
    async function preloadAllFloorImages(firstFloor, onProgress, onFirstReady) {
        const queue = [String(firstFloor)].concat(neighborFloors(firstFloor)).filter(floor => floorImages[floor]);
        const total = queue.length;
        let loaded = 0;
        let next = 0;

        // 表示中の階だけは先に読み切る(残りと競争させない)
        if (queue.length > 0) {
            next = 1;
            await preloadFloorImage(queue[0]);
            loaded += 1;
            if (onProgress) onProgress(loaded, total);
            if (onFirstReady) onFirstReady();
        }

        const worker = async () => {
            while (next < queue.length) {
                const floor = queue[next++];
                await preloadFloorImage(floor);
                loaded += 1;
                if (onProgress) onProgress(loaded, total);
            }
        };

        await Promise.all(
            Array.from({ length: Math.min(PRELOAD_CONCURRENCY, queue.length) }, worker)
        );
    }

    /*
     * 全ノード・全エッジは/api/map-data.phpから一括取得済み(=事前読み込み済み)だが、
     * renderGlobalLabels/renderGlobalEdges は毎回 graphData 全体を走査してから
     * 現在階のものだけに絞っていた。起動時に一度だけ階ごとへ仕分けておけば、
     * フロア切替のたびに無関係な階のノード・エッジまで見に行かずに済む。
     */
    const nodesByFloor = new Map();
    const edgesByFloor = new Map();

    /*
     * 管理画面(admin/map-editor.php)は window.graphData.nodes/edges を直接書き換えてから
     * renderGlobalLabels()/renderGlobalEdges() を呼ぶ(ノード追加・移動・削除、経路の追加・削除)。
     * そのため事前分類したマップをキャッシュしたままだと編集が反映されなくなる。
     * 管理者モードのときだけ、描画のたびに graphData から作り直す
     * (編集操作の頻度は低く、公開ページの主な負荷源であるズーム連打とは別なので割ける)。
     */
    function buildFloorIndex() {
        nodesByFloor.clear();
        for (const [id, node] of Object.entries(graphData.nodes)) {
            /*
             * イベント中に出さない地点(2026-10-14。lib/map-events.php の km_map_event_hidden)。
             * **印も名前も描かない。** 経路の計算(graphData.nodes をそのまま使う)からは外さない ——
             * 通さないのは通行止めで、出さないのとは別。編集画面では掴めるように出す。
             */
            if (node.hidden && !window.isAdmin) continue;
            const floor = String(node.floor);
            if (!nodesByFloor.has(floor)) nodesByFloor.set(floor, []);
            nodesByFloor.get(floor).push([id, node]);
        }

        edgesByFloor.clear();
        graphData.edges.forEach(edge => {
            const n1 = graphData.nodes[edge.source];
            const n2 = graphData.nodes[edge.target];
            if (!n1 || !n2) return;
            if (String(n1.floor) !== String(n2.floor)) return; // 階をまたぐ経路の一部は描画対象外
            const floor = String(n1.floor);
            if (!edgesByFloor.has(floor)) edgesByFloor.set(floor, []);
            // closed / closureReason はイベントモードの重ね合わせ(lib/map-events.php)
            // wall はサーバーが決める(両端が壁の線だけ)。**ここで種類を見に行かない** ——
            // 経路探索と描画で判定が分かれると、案内と見た目が食い違う
            edgesByFloor.get(floor).push({
                n1, n2,
                closed: !!edge.closed,
                closureReason: edge.closureReason || '',
                wall: !!edge.wall,
            });
        });
    }
    buildFloorIndex();

    /*
     * ---- ノード(マーカー)の事前生成 ----
     *
     * ここが**このページで一番重かった処理**。renderGlobalLabels() は呼ばれるたびに
     * 現在階のマーカーを全部 removeLayer() してから作り直していた。しかも
     * zoomend にぶら下がっているので、**拡大縮小するたび**に 100 個前後の
     * circleMarker と、それにぶら下がる常時表示ツールチップの DOM が丸ごと
     * 捨てられ、作り直されていた(実測: 1階・zoom2 で 1 回あたり 35〜85ms)。
     *
     * ノード自体は /api/map-data.php で全階ぶん取得済みなのだから、マーカーも
     * 最初に 1 度だけ作ってしまえばよい。外・1〜5階の全ノードぶんを起動時に
     * 用意しておき、階の切り替えとズームでは**作り直さず、表示の出し入れだけ**を行う。
     *
     * 出し入れの単位は LayerGroup。表示条件ごとに 4 つに分けてあるので、
     * 「引いたら建物名だけ」「寄ったら部屋名」の切り替えがグループの
     * 付け外し 1 回で済む(以前は 1 個ずつ判定して作り直していた)。
     */
    /*
     * 表示調整。**閲覧者ごとの好み**なので localStorage に置く(サーバーには送らない)。
     * 既定値は「設定を触っていない人の見た目が変わらない」ように選んである
     * (`Main/map-style.js` を参照)。
     */
    const mapStyle = window.KM_MAP_STYLE;
    const tuning = mapStyle.load();
    /*
     * 文字の大きさだけは**描き直しでは変わらない。**
     * ラベルは Leaflet の tooltip で、大きさを持っているのは CSS の側なので、
     * マーカーを作り直しても同じ字で出てくる(つまみが効いていなかった原因)。
     * ここで CSS 変数へ渡す。**編集画面(調整パネルを出さない)でも通る場所に置く。**
     */
    mapStyle.applyLabelScale(tuning);

    /*
     * ======== 便利な機能 ========(2026-11-24、段 20 で Beta として足し、2026-12-24、段 67 で正式に。鍵の名前は beta のまま)
     *
     * 切り替えは表示調整の「便利な機能」の欄(Main/map-tuning.js)。値は表示調整と一緒に端末に覚える(map-style.js の DEFAULTS)。
     * 地図編集の画面(window.isAdmin)では使わない。ほかのファイル(room-memo.js・scene-locate.js)は window.kmBeta で読む。
     * 切り替えたら km:beta-change を出す(detail に変わった鍵の一覧)
     */
    // betaRoomCenter(場所の印を部屋の真ん中に)は 2026-11-27 に Release にして外した(段 26-2。displayPointOf は常に効く)
    // betaFixedLabels(地図を動かしても札を動かさない)は 2026-11-27 に足した(段 26-2b。scheduleDeclutter・showSelectedLabelOnly)
    // betaAutoPaths(見取り図から経路を作る)は 2026-11-27 に Release にして外した(段 27-1。kmSyncAutoPaths はいつも網を読む)
    // betaFacilityText(建物は名前だけ)は 2026-12-10 に足した(段 36-2。createNodeMarker)
    // betaRouteSteps(経路を 1 手ずつ)は 2026-12-11 に足した(段 37-4。renderTurnPins。前へ・次へは段 41 からカードと経路の節)
    // betaAppUi(アプリと同じ画面)は 2026-12-10 に足し(段 36-3)、2026-12-13 に正式にして外した(段 38-5。appUiOn は地図編集のほかいつも true)
    // betaRoadVia(通路の点を経由地に)は 2026-12-23 に足した(段 66。利用者「道ノードも経由地として設定できるように」)
    // betaLayers(航空写真・詳細図)と betaStreetTrial(ストリートビューの試し)は 2026-12-24 に足した(段 68。Main/map-layers.js)
    const KM_BETA_KEYS = ['betaArrows', 'betaRoadStart', 'betaRoadGoal', 'betaRoadVia', 'betaMemo', 'betaStreetView', 'betaCamera', 'betaHighContrast', 'betaMultiVia', 'betaFixedLabels', 'betaFacilityText', 'betaRouteSteps', 'betaLayers', 'betaStreetTrial'];
    // ストリートビューは管理者だけ(2026-12-25、段 72)。前に ON にした端末でも、管理者でなければ効かせない(取りに行っても空か 403)
    const KM_STREET_KEYS = ['betaStreetView', 'betaCamera', 'betaStreetTrial'];
    const streetViewAllowed = !!document.querySelector('meta[name="km-street-view"][content="1"]');
    function kmBeta(key) {
        return !window.isAdmin && tuning[key] === true && (streetViewAllowed || !KM_STREET_KEYS.includes(key));
    }
    window.kmBeta = kmBeta;
    let betaSnapshot = KM_BETA_KEYS.map((key) => kmBeta(key));

    /*
     * 「アプリと同じ画面」(段 36-3 に Beta で足し、段 38-5 で正式に)。<html data-km-app-ui> は index.php の <html> にいつも付く
     * (見た目は styles.css、部品は Main/app-ui.js)。ここは地図編集(window.isAdmin)で外すため。地図編集は今の画面のまま
     */
    function appUiOn() {
        return !window.isAdmin;
    }
    function syncAppUi() {
        document.documentElement.toggleAttribute('data-km-app-ui', appUiOn());
    }
    syncAppUi();

    /*
     * Beta「ストリートビューの写真を出す」(段 20)。公開の設定が OFF でも、ON にした管理者だけ写真の一覧を読み、地点に付ける(段 72)。
     * 読むのは /api/map-data.php?panoramas=1(この人に出している地点の分だけ)。OFF に戻したら、Beta で付けた分だけ外す
     * (公開の設定が ON で最初から付いていた分はそのまま)
     */
    const betaPanoramaNodes = new Set();
    let betaPanoramaLoad = null;

    /*
     * ======== ストリートビューの点 ========(2026-11-28、段 28-1。lib/street-view-points.php・管理画面「ストリートビューの点」)
     *
     * 地点(部屋・道)とは別の「360° 写真を見られる点」。経路・現在地には使わない。いまの階の点を印で出し、押すと 360° を開く
     * (Main/panorama-viewer.js。地点の「360° 写真」と同じ口)。点は地図のデータ(写真を付ける時だけ。公開の設定が ON か地図編集)か、
     * Beta「ストリートビューの写真を出す」の ?panoramas=1 の points から来る。写真のある点・この人に出している階の点だけが届く
     */
    // var にしてある: 最初の階の絵(applyFloorImage)がここより先に走っても、宣言前の参照で落ちないように(まだなら描かない)
    var streetViewState = {
        fromData: Array.isArray(graphData.streetViewPoints) && graphData.streetViewPoints.length > 0,
        points: Array.isArray(graphData.streetViewPoints) ? graphData.streetViewPoints : [],
        layer: null,
        // Beta「ストリートビューの試し」(段 68)の点。写真のまだ無い所のダミーを含む(Main/map-layers.js が入れる)
        trial: [],
    };
    function streetViewLabel(point) {
        const label = String(point.label || '');
        if (label) return label;
        return window.KmI18n && window.KmI18n.lang === 'en' ? 'Street view' : 'ストリートビュー';
    }
    function renderStreetViewPoints() {
        if (!streetViewState || !window.map) return;
        if (streetViewState.layer) {
            window.map.removeLayer(streetViewState.layer);
            streetViewState.layer = null;
        }
        if (!window.KmPanorama) return;
        const isHere = (point) => point && String(point.floor) === String(window.currentFloor)
            && Number.isFinite(Number(point.x)) && Number.isFinite(Number(point.y)) && Array.isArray(point.panoramas) && point.panoramas.length > 0;
        const onFloor = streetViewState.points.filter(isHere);
        // 試しの点は数が多いので、いまの倍率で重ならない分だけ出す(寄ると増える。矢印では全部へ進める)
        const trial = streetViewState.trial.filter(isHere);
        if (trial.length > 0) onFloor.push(...window.KmMapLayers.thin(trial, window.map.options.crs.scale(window.map.getZoom()), 60, onFloor));
        if (onFloor.length === 0) return;
        const everyPoint = streetViewState.points.concat(streetViewState.trial);
        const layer = L.layerGroup();
        onFloor.forEach((point) => {
            const label = streetViewLabel(point);
            const marker = L.marker([Number(point.y), Number(point.x)], {
                icon: L.divIcon({ className: 'km-sv-point' + (point.dummy ? ' is-dummy' : ''), html: '<span class="km-sv-point-icon">' + window.kmIconHtml('360') + '</span>', iconSize: [30, 30], iconAnchor: [15, 15] }),
                title: point.dummy ? label : label + '(360° 写真)',
                alt: label,
                keyboard: true,
                riseOnHover: true,
            });
            // 歩く矢印(段 59 の A)。同じ階の近くの点へ進める。進んだら地図もその点へ寄せる
            marker.on('click', () => window.KmPanorama.open({
                title: label,
                photos: point.panoramas,
                walk: {
                    here: point,
                    points: everyPoint,
                    label: streetViewLabel,
                    onMove: (next) => window.map.panTo([Number(next.y), Number(next.x)]),
                },
            }));
            layer.addLayer(marker);
        });
        streetViewState.layer = layer.addTo(window.map);
    }
    renderStreetViewPoints();
    window.kmSetTrialStreetPoints = function (points) {
        if (streetViewState.trial.length === 0 && points.length === 0) return;
        streetViewState.trial = points;
        renderStreetViewPoints();
    };
    if (window.map) window.map.on('zoomend', () => { if (streetViewState.trial.length > 0) renderStreetViewPoints(); });
    function kmSyncBetaPanoramas() {
        if (!graphData || !graphData.nodes) return;
        if (!kmBeta('betaStreetView')) {
            betaPanoramaNodes.forEach((id) => { if (graphData.nodes[id]) delete graphData.nodes[id].panoramas; });
            betaPanoramaNodes.clear();
            if (!streetViewState.fromData && streetViewState.points.length > 0) {
                streetViewState.points = [];
                renderStreetViewPoints();
            }
            return;
        }
        if (betaPanoramaLoad) return;
        betaPanoramaLoad = fetchWithTimeout('/api/map-data.php?panoramas=1', { credentials: 'same-origin' })
            .then((response) => (response.ok ? response.json() : null))
            .then((body) => {
                const list = body && body.panoramas && typeof body.panoramas === 'object' ? body.panoramas : {};
                if (!kmBeta('betaStreetView')) return;
                Object.keys(list).forEach((id) => {
                    const node = graphData.nodes[id];
                    if (!node || !Array.isArray(list[id]) || list[id].length === 0 || Array.isArray(node.panoramas)) return;
                    node.panoramas = list[id];
                    betaPanoramaNodes.add(id);
                });
                // ストリートビューの点(段 28-1)。最初から付いていなければ(公開の設定が OFF)、Beta で読んだ分を出す
                if (!streetViewState.fromData && Array.isArray(body && body.points)) {
                    streetViewState.points = body.points;
                    renderStreetViewPoints();
                }
            })
            .catch((error) => console.warn('ストリートビューの一覧を読めませんでした:', error))
            .finally(() => { betaPanoramaLoad = null; });
    }
    window.addEventListener('km:beta-change', (event) => {
        if (event.detail && Array.isArray(event.detail.keys) && event.detail.keys.includes('betaStreetView')) kmSyncBetaPanoramas();
    });
    kmSyncBetaPanoramas();
    // Main/map-layers.js(段 68)へ: kmBeta と点の入れ口が使えるようになった(地図は DOMContentLoaded の後に作るので、台本の順番だけでは待てない)
    window.dispatchEvent(new CustomEvent('km:beta-ready'));

    /*
     * 見取り図から作った通路の網(段 25-2 で Beta・段 27-1 で Release)。網を一度だけ読む(/api/map-data.php?autoPaths=1。この人に出している地点の分だけ)。
     * 読めたら自動の網の Dijkstra を作り、経路が出ていれば探し直す。地図エディタでは読まない(今の網で探す)
     */
    let autoPathsLoad = null;
    // 網を読めなかった(通信の失敗・サーバーの誤り)。まだ作っていないだけの空の網とは分ける(段 66)
    let autoPathsFailed = false;
    /** 通路の網が手元に無いわけ(段 66)。1〜5F は網が無いとどこへも引けないので、そのときに「道が無い」と言わない。網があれば '' */
    function autoPathsProblem() {
        if (autoPathsFailed) return '通路のデータを読めませんでした。ページを読み込み直してください。';
        return autoPathsLoad ? '通路のデータを読み込んでいます。少し待ってから、もう一度お試しください。' : '';
    }
    function rerouteIfShown() {
        if (currentRoutePath && (routeStartId || routeStartLabel) && (routeEndId || routeEndLabel)) runRoute();
    }
    function kmSyncAutoPaths() {
        if (!graphData || !graphData.nodes || window.isAdmin) return;
        if (autoPathsData) {
            if (!autoDijkstra) {
                rebuildAutoDijkstra();
                rerouteIfShown();
            }
            return;
        }
        if (autoPathsLoad) return;
        autoPathsLoad = fetchWithTimeout('/api/map-data.php?autoPaths=1', { credentials: 'same-origin' })
            .then((response) => {
                autoPathsFailed = !response.ok;
                return response.ok ? response.json() : null;
            })
            .then((body) => {
                autoPathsData = body && body.autoPaths && typeof body.autoPaths === 'object' ? body.autoPaths : {};
                rebuildAutoDijkstra();
                renderGlobalEdges();
                rerouteIfShown();
            })
            .catch((error) => {
                autoPathsFailed = true;
                console.warn('見取り図の通路の網を読めませんでした:', error);
            })
            .finally(() => { autoPathsLoad = null; });
    }
    kmSyncAutoPaths();

    /**
     * 表示調整で何か変わったときに、地図を引き直す。
     *
     * **作り置きを捨ててから作り直す。** 大きさや形はマーカーの中身なので、
     * 出し入れだけでは変わらない(`buildFloorMarkers` は作成済みを返す)。
     */
    function applyTuning() {
        mapStyle.applyLabelScale(tuning);
        // 場所ごとの色分けを切り替えたら、床の画像を読み直す(先読みした絵を捨てて、いまの階から)
        if ((tuning.areaColors !== false) !== areaColorsOn) {
            areaColorsOn = tuning.areaColors !== false;
            Object.keys(preloadedImages).forEach((floor) => { delete preloadedImages[floor]; });
            Object.keys(imagePreloadPromises).forEach((floor) => { delete imagePreloadPromises[floor]; });
            loadFloorImageDynamic(String(window.currentFloor));
        }
        clearFloorMarkers();
        renderGlobalLabels();
        renderGlobalEdges();
        renderEventOverlay();
        renderDoorLines();
        renderBuildingSwitcher();
        renderBuildingOverlays();
        // 階段の行ける階の札(2026-12-18)。「階段の上り・下り」と「種類ごと」の階段の切り替えを、その場で効かせる
        renderStairGuides();
        // 文字の大きさが変わるとラベルの箱も変わる。重なりを取り直す
        if (window.kmDeclutterLabels) window.kmDeclutterLabels();
        // Beta を切り替えたら(段 20)、経路を描き直し(矢印・ハイコントラストの線)、ほかのファイルに知らせる
        const nextBeta = KM_BETA_KEYS.map((key) => kmBeta(key));
        const changed = KM_BETA_KEYS.filter((key, i) => nextBeta[i] !== betaSnapshot[i]);
        betaSnapshot = nextBeta;
        if (changed.length > 0) {
            if (currentRoutePath) drawPath(currentRoutePath);
            window.dispatchEvent(new CustomEvent('km:beta-change', { detail: { keys: changed } }));
        }
    }

    // 編集画面には出さない(そちらは全部出したままにしてある)
    if (!window.isAdmin && window.KM_MAP_TUNING) {
        window.KM_MAP_TUNING.install(tuning, applyTuning);
    }

    // floor -> { 種類 -> LayerGroup }
    const floorMarkerLayers = new Map();
    // いま地図に載せている LayerGroup。差分を取って、変わったぶんだけ付け外しする。
    let activeMarkerGroups = [];
    // ノードID -> マーカー。検索結果からポップアップを開くのに使う。
    const markersById = new Map();
    // 臨時の地点の番号 -> マーカー。「予定」の一覧から開くため(2026-10-23。公開の地図は部屋のマーカーと一緒に作る)
    const poiMarkers = new Map();

    /** 臨時の地点の種類の絵(Main/icons.svg の名前。ジャンルの KM_GENRE_CHIPS と同じ絵) */
    const KM_POI_ICONS = {
        food: 'restaurant', exhibit: 'palette', experience: 'science', rest: 'chair', reception: 'assignment',
        firstaid: 'medical_services', toilet: 'wc', stage: 'mic', other: 'place',
    };

    /** 臨時の地点の種類の言葉(Website の値。lib/map-events.php の KM_MAP_EVENT_POI_CATEGORIES) */
    const KM_POI_LABELS = {
        food: '模擬店', exhibit: '展示', experience: '体験', rest: '休憩', reception: '受付',
        firstaid: '救護', toilet: 'トイレ', stage: 'ステージ', other: '臨時の地点',
    };

    /**
     * ノードの図形。**種類ごとに色と形を変える**(アプリと同じ)。
     *
     * `circleMarker` では形を描き分けられないので `divIcon` に SVG を入れる。
     * 685 ノードを一度に置くと重いが、**地図に載せるのは今の階だけ**なので
     * 実際に DOM へ出るのは 120〜250 個。
     */
    /**
     * 図形の半径と、それを収める箱の大きさ。**1箇所で決める。**
     * マーカーの当たり判定(`iconSize`)と中身の SVG が別々に計算すると、
     * 大きさを変えたときに図形と箱がずれ、**掴める場所と見えている場所が食い違う。**
     */
    /**
     * 地図に描くときの種類(2026-11-23、段 7。地図エディタの「部屋の大きさで描く」)。建物でその設定があれば部屋として描く
     * (大きさ・形・色・出し入れの倍率・札・外で拡大したときに薄くしない)。データの種類(詳細・ジャンル・経路)は建物のまま。
     * 一時地点を部屋として描く poiNodeType と同じ考え。関数の宣言にしておく(起動の途中で呼ばれる)
     */
    function drawTypeOf(node) {
        const type = String(node.type || '');
        return type === 'facility' && node.drawAsRoom ? 'room' : type;
    }

    /** 地点ごとの表示の優先度(1 高・2 中・3 低。段 7)。無ければ中 */
    function displayPriorityOf(node) {
        const p = Number(node && node.priority);
        return p === 1 || p === 3 ? p : 2;
    }

    /*
     * 大きさはアプリと同じ数を**端末の実の画素**で(2026-11-23、段 8-1。利用者の指示「Android に揃えてください」)。
     * 半径 14・芯 5(GeneralMapNodeRenderer.kt の NODE_RADIUS・NODE_CORE_RADIUS)を mapStyle.px で CSS px にする。
     * それまでは半径 7 CSS px で、スマホでは実の 18 画素(アプリは 14)、PC では 7 画素だった。
     * 箱(当たり判定)はイベントの外の白(半径 + 5)まで入る大きさにする
     */
    function nodeBox(type) {
        const setting = mapStyle.typeSetting(tuning, type);
        const app = mapStyle.APP_PX;
        const k = (tuning.nodeSize / 100) * (setting.size / 100);
        const r = mapStyle.px(app.nodeRadius) * k;
        const core = mapStyle.px(app.nodeCore) * k;
        const outer = r + mapStyle.px(app.eventHalo);
        return { r: r, core: core, box: Math.ceil(Math.max(r * 2.6, outer * 2 + 2)) };
    }

    /** 札の下の縁を、印の中心から上へどれだけ離すか(Leaflet の offset。styles.css で .leaflet-tooltip-top の margin を 0 にしてある) */
    function labelOffsetY(type) {
        /*
         * アプリは字の基準線を「印の上の縁 − 5」に置き、札の箱はその下へ字の下の端 + 4 だけ出る(GeneralMapNodeRenderer.kt)。
         * CSS の札は基準線の下に行の下側(約 0.25 字)と余白 4 と縁 1.5 が付くので、下の縁は印の上の縁から約 4 画素下になる
         */
        return -(nodeBox(type).r) + mapStyle.px(4);
    }

    function nodeIconHtml(node, type, event) {
        const setting = mapStyle.typeSetting(tuning, type);
        const color = mapStyle.color(type);
        const { r, core: coreRadius, box } = nodeBox(type);
        const hasLabel = type !== 'road' && String(node.title || node.name || '').trim() !== '';

        // ラベルがある地点は中心に白を置く。アプリの `NODE_CORE_RADIUS` と同じ見せ方
        const core = hasLabel
            ? `<circle cx="0" cy="0" r="${coreRadius.toFixed(2)}" fill="#ffffff"></circle>`
            : '';
        /*
         * イベントの地点の太い赤い縁。アプリと同じく**同じ形を外側に 2 枚(白・赤)敷いてから**地点を描く
         * (白は半径 + 5、赤は半径 + 3.5。端末の実の画素)。線で描くと形によって縁の太さが変わる
         */
        const app = mapStyle.APP_PX;
        const halo = event
            ? `<path class="km-node-halo" d="${mapStyle.shapePath(setting.shape, r + mapStyle.px(app.eventHalo))}" fill="#ffffff"></path>`
              + `<path class="km-node-ring" d="${mapStyle.shapePath(setting.shape, r + mapStyle.px(app.eventBorder))}" fill="#dc2626"></path>`
            : '';

        return `<svg width="${box}" height="${box}" viewBox="${-box / 2} ${-box / 2} ${box} ${box}"
                     class="km-node-shape" aria-hidden="true">
                  ${halo}
                  <path class="km-node-fill" d="${mapStyle.shapePath(setting.shape, r)}" fill="${color}"></path>
                  ${core}
                </svg>`;
    }

    function createNodeMarker(id, node) {
        // 描く種類(部屋の大きさで描く建物は room。段 7)。詳細は本当の種類で出す(dataType)
        const type = drawTypeOf(node) || 'room';
        const dataType = String(node.type || 'room');
        const priority = displayPriorityOf(node);
        // 札の間引きの順(高は先に残し、低は先に隠す)と、編集画面で「地図に出さない」地点を薄く描く印
        const extraClass = (priority === 1 ? ' km-prio-high' : priority === 3 ? ' km-prio-low' : '') + (node.displayHidden ? ' km-display-hidden' : '');
        const setting = mapStyle.typeSetting(tuning, type);
        const box = nodeBox(type).box;
        // ポスターのある地点。図形に輪を付け、名前に 🖼️ を付ける(styles.css の .km-node-has-poster)
        const hasPoster = postersByNode.has(id);
        // イベント中の見分け(2026-10-24): イベントの地点は赤い太い縁、関係ない地点は薄く(下の eventNodeRole)
        const role = eventNodeRole(node, hasPoster);
        /*
         * Beta「建物は名前だけ」(2026-12-10、段 36-2。利用者「Facility は、白箱・ノードを表示せず文字だけ表示する」)。
         * 建物(部屋の大きさで描く建物は除く)の図形と札の白い地・縁を出さず、縁取りの字だけ(styles.css の .km-label-text-only)。
         * 札は押せるまま。出す・消す倍率と、屋外で寄ったときの薄い表示(.km-facility-faded)は今のまま
         */
        const textOnly = type === 'facility' && kmBeta('betaFacilityText');

        // 描く位置(部屋の真ん中があればそこ。段 24・段 26-2 から常に)。札もこの印に付いて動く
        const at = displayPointOf(id, node);
        const marker = L.marker([at.y, at.x], {
            icon: L.divIcon({
                className: 'km-node km-node-' + type + (hasPoster ? ' km-node-has-poster' : '') + (role ? ' km-node-' + role : '') + extraClass + (textOnly ? ' km-node-text-only' : ''),
                html: textOnly ? '' : nodeIconHtml(node, type, role === 'event'),
                iconSize: textOnly ? [2, 2] : [box, box],
                iconAnchor: textOnly ? [1, 1] : [box / 2, box / 2],
            }),
            keyboard: false,
            // 掴みやすさは変えない。編集画面で小さな点を掴む操作がある
            interactive: true,
        });
        // 描いた図形の半径(札を置くときの点の大きさ。declutterLabels)。名前だけの建物は点が無い
        marker.kmRadius = textOnly ? 1 : nodeBox(type).r;

        // ツールチップは html: true で描くので、DB 由来の文字列は必ずエスケープする
        // 企画の地点はイベント中、一時地点と同じく番号のポスターの見出しを出す(2026-10-23)
        const project = projectDisplayFor(id, node);
        let tooltipContent = (hasPoster ? '<span class="km-label-poster">' + window.kmIconHtml('image') + '</span>' : '')
            /*
             * **札はすべて 7 文字以上なら「6 文字 + …」**(2026-10-24、利用者の指示「すべてのノードを 6 文字で…にする」)。
             * それまではポスターの見出しと一時地点だけを縮めていた。詳細・検索の候補・案内の帯は縮めない(読む所)
             */
            // 英語の名前は 2 行まで折り返す(2026-11-23、段 6。labelNameHtml)
            + (project ? escapeHtml(shortPoiName(project.name)) : labelNameHtml(labelNameFor(node), Boolean(node.nameJa)));
        if (window.isAdmin) {
            /*
             * **`style="…"` を書かない。** CSP に `'unsafe-inline'` が無く、
             * style 属性には nonce もハッシュも効かない(`lib/csp.php`)。
             * ここは以前インラインの style を持っており、**効かないまま気付かれていなかった。**
             */
            /*
             * 出すもの(ID・座標・先生の名前)は地図編集の切り替えに従う(2026-10-23。admin/map-editor.php・map-editor.js)。
             * 切り替えが無い画面では今までどおり全部出す
             */
            const prefs = window.kmAdminLabelPrefs || { id: true, xy: true, names: true };
            const name = prefs.names ? displayNameFor(node) : (node.alias || node.name);
            tooltipContent = '<div class="km-admin-tip">'
                + (prefs.id ? `<span class="km-admin-tip-id">${escapeHtml(id)}</span><br>` : '')
                + escapeHtml(name)
                // 企画の番号(管理アプリで振る)と、イベント中に出さない印(2026-10-23。地図編集で見分けるため)。
                // 番号はイベント中か、イベントを選んで編集しているときだけ(2026-12-19。番号は地点に残るので、会期の外でも出ていた)
                + (graphData.event && Array.isArray(node.projects) && node.projects.length > 0
                    ? `<br><span class="km-admin-tip-project">企画 ${node.projects.map(escapeHtml).join('・')}</span>` : '')
                + (node.hidden ? '<br><span class="km-admin-tip-hidden">イベント中は出さない</span>' : '')
                // 地点ごとの表示の設定(段 7。地図エディタの「地図での見せ方」)
                + (node.displayHidden ? '<br><span class="km-admin-tip-hidden">地図に出さない</span>' : '')
                + (priority !== 2 ? `<br><span class="km-admin-tip-project">優先度 ${priority === 1 ? '高' : '低'}</span>` : '')
                + (node.drawAsRoom ? '<br><span class="km-admin-tip-project">部屋の大きさ</span>' : '')
                + (prefs.xy ? `<br><span class="km-admin-tip-xy">(${node.x}, ${node.y})</span>` : '')
                + '</div>';
        }

        /*
         * 文字を出すか。**道の点は名前を持たないことが多い**ので、
         * 図形だけにする(アプリの `hasLabel` と同じ判定)。
         */
        const hasLabel = type !== 'road' && String(node.name || '').trim() !== '';
        const typeAllowsLabel = setting.label === null
            ? tuning.labelMode !== 'icon_only'
            : setting.label;
        // 名前だけの建物は、札を出さない設定でも名前を出す(図形を出さないので、札が無いと何も見えない)
        const drawText = hasLabel && (typeAllowsLabel || textOnly);

        if (drawText || window.isAdmin) {
            marker.bindTooltip(tooltipContent, {
                permanent: true,
                direction: 'top',
                // 名前だけの建物は点が無いので、札の下の端を点の位置へ寄せる
                offset: [0, textOnly ? 0 : labelOffsetY(type)],
                interactive: true,
                className: 'km-label km-label-' + type + (role ? ' km-label-' + role : '') + extraClass + (textOnly ? ' km-label-text-only' : '')
                    // 地図編集: 番号と座標は選んだ地点・乗せた地点だけ(段 53。styles.css の .km-admin-label)
                    + (window.isAdmin && !window.kmAdminLabelPrefs?.all ? ' km-admin-label' + (type === 'road' ? ' km-admin-label-quiet' : '') : ''),
                html: true,
            });
        }
        if (window.isAdmin) {
            adminMarkers.set(id, marker);
            marker.on('mouseover', () => setAdminTipOpen(marker, true));
            marker.on('mouseout', () => setAdminTipOpen(marker, adminSelected.has(id)));
        }

        if (!window.isAdmin) {
            /*
             * 詳細は**左の引き出し**に出す(2026-10-23、Google マップ風。下の openPlaceSheet)。
             * 引き出しの無いページだけ、今までどおり点の吹き出し。
             *
             * **onclick 属性は使えない。** CSP(script-src に 'unsafe-inline' なし)は
             * インラインのイベントハンドラを実行させない — nonce もハッシュも
             * 属性には効かない。実際 1.0.1 でここが動かなくなっていた。
             * 行き先は data 属性に置き、クリックは委譲リスナー(handleDetailClick)で受ける。
             */
            if (!window.KmSheet) marker.bindPopup(nodeDetailHtml(id, node, dataType));
            // どの地点の詳細が開いたかを、popupopen で引けるようにする(テスト用アカウントの記録)
            marker.kmNodeId = id;
        }

        marker.on('click', (e) => {
            // 編集ツールが動いている間は、どのモードでもマーカーのクリックを
            // そちらへ渡す(移動・編集・削除でもマーカーを掴む必要があるため)。
            // stopPropagation で地図側のクリックには流さない
            // — 例えば「移動」では、対象を選ぶクリックが移動先の指定として
            // 二重に解釈されてしまう。
            if (window.builderMode && window.builderMode !== "none") {
                L.DomEvent.stopPropagation(e);
                if (window.handleMarkerClickForBuilder) {
                    window.handleMarkerClickForBuilder(id, marker);
                }
                return;
            }
            // 地図編集の「選択」: 押した地点の番号と座標を出す(指で使うときは乗せられないので。段 53)
            if (window.isAdmin) {
                L.DomEvent.stopPropagation(e);
                window.kmAdminSelect([id]);
                return;
            }
            // 公開の地図: 左の引き出しに詳細(2026-10-23)
            if (window.KmSheet) {
                L.DomEvent.stopPropagation(e);
                openPlaceSheet({ nodeId: id });
            }
        });

        return marker;
    }

    /**
     * 臨時の地点(一時ノード)のマーカー。**部屋(外は建物)の地点と同じ見た目と振る舞い**(2026-10-23、利用者の指示)。
     * 形・色・大きさ・札の出し方は表示調整のその種類の設定に従う。名前はポスターの見出し(poiDisplay。札は 7 文字以上なら縮める)。
     * 吹き出しは poiDetailHtml。案内はつなぎ先の地点へ(公開の地図だけで使う)
     */
    function createPoiMarker(poi, type) {
        const shown = poiDisplay(poi);
        const setting = mapStyle.typeSetting(tuning, type);
        const box = nodeBox(type).box;
        const hasPoster = postersByNode.has('poi:' + poi.id);

        // 一時地点はイベントの地点(赤い太い縁。2026-10-24)。一時地点はイベント中にしか無い
        const role = window.isAdmin ? '' : 'event';

        const marker = L.marker([poi.y, poi.x], {
            icon: L.divIcon({
                className: 'km-node km-node-' + type + (hasPoster ? ' km-node-has-poster' : '') + (role ? ' km-node-' + role : ''),
                html: nodeIconHtml({ name: shown.name }, type, role === 'event'),
                iconSize: [box, box],
                iconAnchor: [box / 2, box / 2],
            }),
            keyboard: false,
            interactive: true,
        });
        marker.kmRadius = nodeBox(type).r;

        const typeAllowsLabel = setting.label === null ? tuning.labelMode !== 'icon_only' : setting.label;
        if (shown.name.trim() !== '' && typeAllowsLabel) {
            marker.bindTooltip((hasPoster ? '<span class="km-label-poster">' + window.kmIconHtml('image') + '</span>' : '')
                + labelNameHtml(shown.name, Boolean(poi.nameJa) && shown.name === poi.name), {
                permanent: true,
                direction: 'top',
                offset: [0, labelOffsetY(type)],
                interactive: true,
                className: 'km-label km-label-' + type + (role ? ' km-label-' + role : ''),
                html: true,
            });
        }
        // 詳細は左の引き出し(2026-10-23)。引き出しの無いページだけ点の吹き出し
        if (window.KmSheet) {
            marker.on('click', (e) => {
                L.DomEvent.stopPropagation(e);
                openPlaceSheet({ poiId: Number(poi.id) });
            });
        } else {
            marker.bindPopup(poiDetailHtml(poi, shown));
        }
        return marker;
    }

    /**
     * 地点の詳細。アプリのボトムシート(`NodeInfoBottomSheet`)に合わせる。
     *
     * **担当者名を独立した項目にする。** 以前は `"部屋名 氏名"` と1本の文字列に
     * 繋いでいたので、どこからが人の名前なのか読む側に判断させていた。
     */
    /**
     * その地点を出発地・目的地にしてよいか。**判定はここ1箇所。**
     *
     * 選べる入口が4つある(候補一覧・地点の詳細・分類検索・手入力)。
     * 別々に書くと必ずずれ、**片方からだけ選べる**状態になる。
     *
     * ## 1〜5F の建物名を外す(2026-09-03、利用者の指示)
     *
     * 建物名は「その建物のどこか」でしかない。屋内の階で目的地に選ばれても、
     * **その階のどこへ向かえばよいのか決められない。**
     * 屋外図では建物そのものが行き先になりうるので、そちらは残す。
     *
     * **地図からは消さない。** 場所を探す手がかりとして要る(利用者の判断)。
     */
    function isRoutableNode(node) {
        if (!node) return false;
        // イベント中に出さない地点は、行き先の候補にも出さない(2026-10-14)
        if (node.hidden) return false;
        // 通路の点・壁・Wi-Fi ルーターは、そもそも人が行く場所ではない
        if (node.type === 'road' || node.type === 'wall' || node.type === 'wifi_router') return false;
        if (!String(node.name || '').trim()) return false;
        if (node.type === 'facility' && String(node.floor) !== 'outside') return false;

        return true;
    }
    // 検査(src/scripts/js/)から呼ぶ
    window.kmIsRoutableNode = isRoutableNode;

    /**
     * 出発地にできるか(2026-11-24、段 20。Beta「通路の点を出して、出発地にできるようにする」)。
     * 行き先にできる地点に加えて、Beta が ON のときだけ通路の点(road)も受ける。経由地は isViaableNode
     */
    function isStartableNode(node) {
        if (isRoutableNode(node)) return true;
        return Boolean(node) && !node.hidden && node.type === 'road' && kmBeta('betaRoadStart');
    }
    window.kmIsStartableNode = isStartableNode;

    /**
     * 目的地にできるか(2026-11-25。Beta「通路の点を出して、目的地にできるようにする」。利用者の指示)。
     * 出発地(isStartableNode)と同じく、Beta が ON のときだけ通路の点も受ける。経由地は isViaableNode
     */
    function isGoalableNode(node) {
        if (isRoutableNode(node)) return true;
        return Boolean(node) && !node.hidden && node.type === 'road' && kmBeta('betaRoadGoal');
    }
    window.kmIsGoalableNode = isGoalableNode;

    /**
     * 経由地にできるか(2026-12-23、段 66。Beta「通路の点を出して、経由地にできるようにする」。利用者「道ノードも経由地として設定できるように」)。
     * 廊下の途中まで行って折り返す・遠回りの廊下を選ぶ、が部屋の無い所でもできる。「経由地を使う」が OFF なら、呼ぶ側(viaActive)が受けない
     */
    function isViaableNode(node) {
        if (isRoutableNode(node)) return true;
        return Boolean(node) && !node.hidden && node.type === 'road' && kmBeta('betaRoadVia');
    }
    window.kmIsViaableNode = isViaableNode;

    /**
     * Beta「通路の点を…」で出す網の点(段 58。2026-12-23)。段 28 で道ノードを消したので、網の本体の点
     * (`auto:<階>:<番号>`)を出す。扉・足を下ろした点・前室の点は出さない。
     * [graph] は autoRouteGraph。網を使っている階(graph.floors)の [floor] の点だけ ——
     * 通行止めで網を外した階(fallbackFloors)は、押しても経路が引けないので出さない。
     * 線の無い点も同じ理由で出さない(段 66。網を整えたときに残る点。本番では 1,111 点のうち 91 点が、押すと必ず「経路が見つかりません」だった)
     * @returns {Array<[string, Object]>} [点の id, 点]
     */
    function autoPickPoints(graph, floor) {
        if (!graph || !graph.autoNodes || !Array.isArray(graph.floors)) return [];
        const f = String(floor);
        if (!graph.floors.map(String).includes(f)) return [];
        const linked = new Set();
        (graph.edges || []).forEach((edge) => {
            linked.add(edge.source);
            linked.add(edge.target);
        });
        return Object.keys(graph.autoNodes)
            .filter((id) => /^auto:[^:]+:\d+$/.test(id) && String(graph.autoNodes[id].floor) === f && linked.has(id))
            .map((id) => [id, graph.autoNodes[id]]);
    }
    window.kmAutoPickPoints = autoPickPoints;

    /**
     * 通路の点のいちばん近くにある、名前のある場所(部屋・階段・出入口)。60(6 m ほど)より遠ければ ''(2026-12-23、段 66)。
     * 建物の名前は広すぎて手がかりにならないので使わない。地図の描き始めからも呼ばれるので、後ろで決まる定数(KM_LANDMARK_…)は使わない
     */
    function roadNearbyName(node) {
        let best = '';
        let bestDistance = 60;
        (nodesByFloor.get(String(node.floor)) || []).forEach(([, other]) => {
            if (other.hidden || (other.type !== 'room' && other.type !== 'stairs' && other.type !== 'entrance')) return;
            const name = String(other.alias || other.name || '').trim();
            const distance = Math.hypot(Number(other.x) - Number(node.x), Number(other.y) - Number(node.y));
            if (name && distance < bestDistance) {
                best = name;
                bestDistance = distance;
            }
        });
        return best;
    }

    /**
     * 通路の点の呼び名(段 20)。「通路(1F・準備室 1-101 の近く)」。近くに名前のある場所が無ければ「通路(1F)」。
     * 段 66 で近くの場所を添えた: 経由地にすると一覧に何個も並ぶので、「通路(2F)」だけではどれか分からない
     */
    function roadStartLabel(node) {
        const near = roadNearbyName(node);
        const label = near ? `通路(${plainFloorLabel(node.floor)}・${near} の近く)` : `通路(${plainFloorLabel(node.floor)})`;
        // 入力欄の value は i18n の見張りが訳さないので、英語の画面ではここで訳す(段 20。本番で「通路(1F)」のまま入っていた)
        const i18n = window.KmI18n;
        return i18n && i18n.lang === 'en' && typeof i18n.translate === 'function' ? i18n.translate(label) : label;
    }

    /**
     * 建物の中の階の建物名に対応する、外の図の同じ名前の建物(行き先にできるもの)。無ければ null(段 8-2。再検証 N5)。
     * 名前は「1号棟」のように建物ごとに 1 つ(外の図の建物は経路の行き先になり、出入口まで案内する。dijkstra.js の findRoute)
     */
    function outsideFacilityFor(node) {
        const name = String((node && node.name) || '').trim();
        if (!name) return null;
        for (const [id, other] of Object.entries(graphData.nodes)) {
            if (other && other.type === 'facility' && String(other.floor) === 'outside' && String(other.name || '').trim() === name && isRoutableNode(other)) return id;
        }
        return null;
    }

    /*
     * ======== 施設から中の階へ ========(2026-09-22、利用者の要望)
     *
     * 屋外の建物名(facility)を押しても、これまでは「中の部屋を選んでください」と
     * 言うだけだった。**どの階があるのかも、どう入るのかも分からない。**
     *
     * 建物の階は**接続ID(transferGroupId)から分かる。** 本番の実測では
     * 「4号棟 出入り口」「4号棟 階段」「エレベーター 4号棟」のように、
     * 階段・エレベーター・出入口の接続IDに建物名が入っている。
     * その接続IDを持つ地点が居る階が、その建物の階。
     *
     * **新しい項目を足さない。** 建物ごとの平面図も要らない(今の図はキャンパス全体の
     * 1階〜5階で、階を移せば同じ場所が写っている)。
     */
    function normalizeBuildingText(value) {
        return String(value || '').replace(/[\s　]+/g, '').toLowerCase();
    }

    /**
     * 階の呼び名(画面の状態に左右されない。検索の候補の文字はこれで作るので、作るときと引くときで同じになる)。
     * 外 → 「外」・数字 → 「nF」・建物の階 → 「萩友会館 2F」など・ほかは階の表の名前。
     * 2026-11-07: 建物の階で「bldg_hagitomo_2fF」と出ていた(`${floor}F` のまま)
     */
    function plainFloorLabel(floor) {
        const key = String(floor);
        if (key === 'outside') return '外';
        if (/^\d+$/.test(key)) return key + 'F';
        const building = (graphData.buildingFloors || []).find(f => String(f.id) === key);
        if (building && building.label) return englishBuildingFloorLabel(building.label) || building.label;
        const known = (graphData.floors || []).find(f => String(f.id) === key);
        if (known && known.label) return known.label;
        return key + 'F';
    }
    window.kmPlainFloorLabel = plainFloorLabel;

    /*
     * 英語の画面では、建物の階の名前(「萩友会館 1F」「武道館」)を建物の地点の英語の名前にする(2026-11-23、段 8-6。再検証 #25:
     * 一覧の 2 行目が日本語のままだった)。建物の地点の日本語の名前(nameJa)が、階の名前から階(「1F」)を外したものと同じか、
     * 「（…）」の前と同じなら、その地点の名前(英語)+ 階。英語の画面でない・当たる建物が無いときは ''(呼ぶ側が元の名前を出す)
     */
    function englishBuildingFloorLabel(label) {
        if (!(window.KmI18n && window.KmI18n.lang === 'en')) return '';
        // 覚え場所は関数に持たせる(const だと、この行より前に呼ばれたとき宣言前の参照で止まる。labelNameFor と同じ用心)
        const englishFloorLabelCache = englishBuildingFloorLabel.cache || (englishBuildingFloorLabel.cache = new Map());
        const text = String(label || '').trim();
        if (englishFloorLabelCache.has(text)) return englishFloorLabelCache.get(text);
        const parts = /^(.*?)\s*(\d+F)?$/.exec(text);
        const core = parts ? parts[1].trim() : '';
        let found = '';
        if (core !== '') {
            for (const other of Object.values(graphData.nodes || {})) {
                if (!other || other.type !== 'facility' || !other.nameJa) continue;
                const ja = String(other.nameJa).replace(/\s+/g, ' ').trim();
                const inner = /[（(]([^）)]*)[）)]/.exec(ja);
                /*
                 * 「（…）」の前・後ろに続きのある名前の頭(「化学工学実習工場 idemitsu ミライチ」)・「（…）」の中
                 * (「メディアセンター（図書館）」の階は「図書館 1F」)も当てる(2026-11-23、段 8-6 を本番で確かめて足した)
                 */
                if (ja === core || ja.replace(/[（(].*$/, '').trim() === core || ja.startsWith(core + ' ') || (inner && inner[1].trim() === core)) {
                    found = String(other.name) + (parts[2] ? ' ' + parts[2] : '');
                    break;
                }
            }
        }
        englishFloorLabelCache.set(text, found);
        return found;
    }

    /**
     * 建物の階(2026-09-24)。**平面図 1 枚が 1 つの階。**
     * 中にまだ地点が無くても出したいので、地点ではなく名前の手がかりで結ぶ
     * (手がかりはサーバーから届く。`lib/building-floors.php` が正本)。
     */
    function buildingFloorLinksFor(facilityNode) {
        /*
         * 手がかりは日本語の名前に当てる(2026-11-23、段 8-6 を本番で確かめて直した。英語の画面では name が英語に替わり
         * 〔i18n.js の swapNames。日本語は nameJa〕、萩友会館の「中へ」の階も、建物の階の帯の「外へ戻る」も出なかった)
         */
        const key = normalizeBuildingText(facilityNode && (facilityNode.nameJa || facilityNode.name));
        if (key.length < 2) return [];

        return (graphData.buildingFloors || [])
            .filter(function (floor) {
                return (floor.keywords || []).some(function (word) {
                    return key.indexOf(normalizeBuildingText(word)) >= 0;
                });
            })
            .filter(function (floor) { return Boolean(floorImages[String(floor.id)]); })
            .map(function (floor) {
                // その階に地点があれば、そこへ寄せる。無ければ階を開くだけ
                let nodeId = '';
                for (const [id, node] of Object.entries(graphData.nodes)) {
                    if (String(node.floor) === String(floor.id)) { nodeId = id; break; }
                }
                // 押す文字は階の名前(英語の画面では建物の英語の名前。plainFloorLabel)
                return { floor: String(floor.id), nodeId: nodeId, label: plainFloorLabel(floor.id) };
            });
    }

    function facilityFloorLinks(facilityNode) {
        // 接続 ID は日本語なので、日本語の名前で当てる(英語の画面。上の buildingFloorLinksFor と同じ)
        const key = normalizeBuildingText(facilityNode && (facilityNode.nameJa || facilityNode.name));
        if (key.length < 2) return [];   // 1文字の建物名では他と当たりすぎる

        // 建物の階(萩友会館 1F など)は下の buildingFloorLinksFor が出す。ここで数えると同じ階が 2 度出る
        // (2026-11-07、利用者「萩友会館の中の階層が 2 つのはずが 4 つ」。中の階段・出入口の接続 ID にも建物名が入っている。
        // アプリの BuildingFloors.kt は isBuildingFloor で外していた)
        const buildingIds = new Set((graphData.buildingFloors || []).map(function (f) { return String(f.id); }));
        const byFloor = new Map();
        for (const [id, node] of Object.entries(graphData.nodes)) {
            if (String(node.floor) === 'outside' || buildingIds.has(String(node.floor))) continue;
            if (normalizeBuildingText(node.transferGroupId).indexOf(key) < 0) continue;
            const floor = String(node.floor);
            const current = byFloor.get(floor);
            // 入口として分かりやすい順に選ぶ(出入口 → 階段・エレベーター → その他)
            const rank = node.type === 'entrance' ? 0 : (node.type === 'stairs' ? 1 : 2);
            if (!current || rank < current.rank) byFloor.set(floor, { id: id, rank: rank });
        }

        const campus = Array.from(byFloor.entries())
            .map(function (entry) { return { floor: entry[0], nodeId: entry[1].id, label: plainFloorLabel(entry[0]) }; })
            .sort(function (a, b) { return Number(a.floor) - Number(b.floor); });

        // キャンパスの階(1F〜5F)が先、その建物だけの平面図が後
        return campus.concat(buildingFloorLinksFor(facilityNode));
    }
    // 検査(src/scripts/js/)から呼ぶ
    window.kmFacilityFloorLinks = facilityFloorLinks;

    function nodeDetailHtml(id, node, type) {
        const floorLabel = plainFloorLabel(node.floor);
        const typeLabel = mapStyle.LABELS[type] || type;
        // イベント中の名前は**置き換える**(2026-10-14、利用者の判断)。普段の名前は下に小さく残す
        // 企画の地点はイベント中、ポスターの見出しを名前に・説明を備考に(一時地点の吹き出しと同じ。2026-10-23)
        const project = projectDisplayFor(id, node);
        const title = project ? project.name : (node.alias || node.name);

        let rows = '';
        if ((project && project.fromPoster) || node.alias) {
            rows += `<div class="km-detail-row"><span>普段の名前</span><b>${escapeHtml(node.name)}</b></div>`;
        }
        /*
         * 副題は部屋番号(「5-101」)のことも、建物名(「萩友会館（食堂・保健室）」)のこともある(2026-11-23、検証 #7。
         * 「部屋番号」の欄に建物名が出ていた)。建物名なら「建物」と書き、階の名前(「萩友会館 1F」)に入っていれば出さない。
         * 決まりは札の名前(labelNameFor)と同じ。データの直しは段 6
         */
        if (node.subtitle) {
            const subtitle = String(node.subtitle).trim();
            const isBuilding = /棟|館|センター|工場|施設/.test(subtitle) && !/\d+-\d+/.test(subtitle);
            const core = subtitle.replace(/[（(].*$/, '').trim();
            if (!isBuilding) {
                rows += `<div class="km-detail-row"><span>部屋番号</span><b>${escapeHtml(subtitle)}</b></div>`;
            } else if (core === '' || plainFloorLabel(node.floor).indexOf(core) < 0) {
                rows += `<div class="km-detail-row"><span>建物</span><b>${escapeHtml(englishBuildingName(subtitle, node) || subtitle)}</b></div>`;
            }
        }
        if (node.occupantName) {
            rows += `<div class="km-detail-row"><span>担当</span><b>${escapeHtml(node.occupantName)}</b></div>`;
        }
        if (node.type2) {
            rows += `<div class="km-detail-row"><span>分類</span><b>${escapeHtml(node.type2)}</b></div>`;
        }
        if (node.note) {
            rows += `<div class="km-detail-row"><span>メモ</span><b>${escapeHtml(node.note)}</b></div>`;
        }
        if (node.closed) {
            rows += `<div class="km-detail-row km-detail-closed"><span>立入禁止</span>`
                + `<b>${escapeHtml(node.closureReason || '')}</b></div>`;
        }
        // 地点の URL(2026-10-21)。サーバーが http / https だけに確かめてあるが、ここでも形を見てから出す
        if (node.linkUrl && /^https?:\/\//i.test(node.linkUrl)) {
            rows += `<a class="km-detail-link" href="${escapeHtml(node.linkUrl)}" target="_blank" rel="noopener noreferrer">`
                + `${escapeHtml(node.linkLabel || 'くわしく見る')} ↗</a>`;
        }
        /*
         * 企画の番号(2026-10-23。管理アプリで振る)。**イベント中だけ**(2026-12-06、段 33-6。利用者の指摘「イベントモードが終わっているのに、
         * イベントのときに設定したノードに企画番号が表示されている」)。番号は地点に残るので、会期の外は出さない。
         * 地図編集でも同じ(2026-12-19、利用者の指摘「イベント中ではないのに企画が出る」。イベントを選んで編集しているときは event が入る)。
         * 札と名前(projectDisplayFor)・アプリの NodeDetail.kt と同じ
         */
        if (graphData.event && Array.isArray(node.projects) && node.projects.length > 0) {
            rows += `<div class="km-detail-row"><span>企画</span><b>${node.projects.map(escapeHtml).join('・')}</b></div>`;
        }
        if (project && project.note) {
            rows += `<div class="km-detail-row"><span>備考</span><b>${escapeHtml(project.note)}</b></div>`;
        }
        const posters = posterListHtml(id);
        const schedule = scheduleListHtml(id);

        /*
         * **押せないボタンを出さない。** 目的地にできない地点で
         * 灰色のボタンだけ見せても、なぜ押せないのかは伝わらない。
         * 建物名のときは、代わりに何を選べばよいかを一行で言う。
         */
        /*
         * ボタン(2026-10-23 から Google マップ風に「目的地にする」「ここから出発」「共有」)。
         * 「目的地にする」はここを目的地にして、出発地を選んでもらう(詳細の下の経路の行で言う)。
         * 2026-11-23 まで「🧭 経路」だった。段 9-2(利用者「分かりやすく『ここから出発』『目的地にする』に」)で名前を変えた
         */
        const share = `<button type="button" class="popup-btn secondary km-detail-share" data-km-share="place" data-km-node="${escapeHtml(id)}">↗ 共有</button>`;
        /*
         * 建物の中の階の建物名(2026-11-23、段 8-2。再検証 N5)。段 7 から建物を行き先にすると出入口まで案内するようになったのに、
         * 「建物そのものは行き先にできません」と出ていた。外の図に同じ名前の建物があれば、その建物(出入口まで案内)を行き先にする
         */
        const outsideTwin = !isRoutableNode(node) && node.type === 'facility' ? outsideFacilityFor(node) : null;
        const routeTarget = isRoutableNode(node) ? id : outsideTwin;
        const actions = routeTarget
            ? `${routeTarget !== id ? '<p class="km-detail-note">経路はこの建物の出入口まで案内します。</p>' : ''}<div class="km-detail-actions">
                 <button class="popup-btn km-detail-route" data-km-pick="end" data-km-node="${escapeHtml(routeTarget)}">目的地にする</button>
                 <button class="popup-btn secondary" data-km-pick="start" data-km-node="${escapeHtml(routeTarget)}">ここから出発</button>
                 ${viaActive() ? `<button class="popup-btn secondary km-detail-via" data-km-pick="via" data-km-node="${escapeHtml(routeTarget)}">経由地にする</button>` : ''}
                 ${share}
               </div>`
            : (node.type === 'facility'
                ? `<p class="km-detail-note">この建物はまだ案内できません。中の部屋を選んでください。</p><div class="km-detail-actions">${share}</div>`
                : `<div class="km-detail-actions">${share}</div>`);

        /*
         * 中の階へ入る道(2026-09-22)。**階があるときだけ出す。**
         * 中の地図がまだ無い建物で空のボタンを並べても、押せる先が無い。
         */
        const links = node.type === 'facility' ? facilityFloorLinks(node) : [];
        const enter = links.length === 0
            ? ''
            : `<div class="km-detail-enter">
                 <span class="km-detail-enter-label">中へ</span>
                 ${links.map((link) => `<button class="popup-btn secondary km-enter-btn"
                        data-km-enter="${escapeHtml(link.floor)}"
                        data-km-node="${escapeHtml(link.nodeId)}">${escapeHtml(link.label || link.floor)}</button>`).join('')}
               </div>`;

        // ストリートビュー(2026-11-07、段 6)。地図のデータに写真が付いているときだけ(公開の地図は管理画面の設定が ON のときだけ付く)。
        // 写真は押してから取る(Main/panorama-viewer.js)
        const panoCount = Array.isArray(node.panoramas) ? node.panoramas.length : 0;
        const pano = panoCount > 0 && window.KmPanorama
            ? `<button type="button" class="popup-btn secondary km-detail-pano" data-km-pano="${escapeHtml(id)}">${window.kmIconHtml('360')} 360° 写真</button>`
            : '';

        // ブックマーク(2026-10-23。Main/user-history.js が押したときと開いたときの状態を受け持つ)
        const bookmark = window.KmUserHistory && window.KmUserHistory.enabled
            ? `<button type="button" class="popup-btn secondary km-bookmark-btn" data-km-bookmark="${escapeHtml(id)}" aria-pressed="false">☆ ブックマーク</button>`
            : '';

        return `
            <div class="popup-content km-detail">
                <span class="popup-title">${escapeHtml(title)}</span>
                <div class="km-detail-meta">
                    <span class="km-detail-chip km-chip-${escapeHtml(type)}">${escapeHtml(typeLabel)}</span>
                    <span class="km-detail-floor">${escapeHtml(floorLabel)}</span>
                </div>
                ${rows}
                ${stallSlotHtml(id)}
                ${schedule}
                ${posters}
                ${enter}
                ${actions}
                ${pano}
                ${bookmark}
            </div>
        `;
    }

    /** スケジュールの日時を「11/3 10:00〜11:00」の形に(サーバーは Y-m-d H:i:s。端末の時刻帯に関係なく字のまま読む) */
    function scheduleTimeLabel(entry) {
        const parse = (value) => /^(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2})/.exec(String(value || ''));
        const start = parse(entry.startsAt);
        if (!start) return '';
        const end = parse(entry.endsAt);
        const day = `${Number(start[2])}/${Number(start[3])}`;
        let label = `${day} ${start[4]}:${start[5]}`;
        if (end) {
            label += end[1] === start[1] && end[2] === start[2] && end[3] === start[3]
                ? `〜${end[4]}:${end[5]}`
                : `〜${Number(end[2])}/${Number(end[3])} ${end[4]}:${end[5]}`;
        }
        return label;
    }
    window.kmScheduleTimeLabel = scheduleTimeLabel;

    /** 予定が開催中か(始まり〜終わり。終わりが無ければ始まりから 1 時間)。字の日時を端末の時刻として比べる */
    function scheduleIsNow(entry, now) {
        const toDate = (value) => {
            const m = /^(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2})/.exec(String(value || ''));
            return m ? new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4]), Number(m[5])) : null;
        };
        const start = toDate(entry.startsAt);
        if (!start) return false;
        const end = toDate(entry.endsAt) || new Date(start.getTime() + 3600000);
        return start <= now && now < end;
    }
    window.kmScheduleIsNow = scheduleIsNow;

    /**
     * 屋台のメニューと混み具合(2026-10-30、振り返りのフェーズ 5 の 2)。中身は Main/stalls.js が作り、
     * 30 秒ごとに読み直したら、開いている詳細の枠(data-km-stall)の中を描き直す。鍵は地点の id か 'poi:<一時地点の id>'
     */
    function stallSlotHtml(key) {
        const html = typeof window.kmStallHtml === 'function' ? window.kmStallHtml(key) : '';
        return `<div class="km-stall-slot" data-km-stall="${escapeHtml(key)}">${html}</div>`;
    }

    /** 地点の詳細に出す「この場所の予定」(2026-10-23)。開催中には印を付ける */
    function scheduleListHtml(nodeId) {
        const list = scheduleByNode.get(nodeId) || [];
        if (list.length === 0) return '';
        const now = new Date();
        return `<div class="km-schedule-list" aria-label="この場所の予定"><div class="km-schedule-head">この場所の予定</div>${list.map(function (entry) {
            const live = scheduleIsNow(entry, now);
            return `<div class="km-schedule-item${live ? ' is-live' : ''}">
                <span class="km-schedule-time">${escapeHtml(scheduleTimeLabel(entry))}${live ? ' <em>開催中</em>' : ''}</span>
                <b class="km-schedule-title">${escapeHtml(entry.title)}</b>
                ${entry.staffOnly ? '<span class="km-schedule-staff">スタッフだけ</span>' : ''}
                ${entry.organizer ? `<span class="km-schedule-org">${escapeHtml(entry.organizer)}</span>` : ''}
                ${entry.description ? `<span class="km-schedule-desc">${escapeHtml(entry.description)}</span>` : ''}
            </div>`;
        }).join('')}</div>`;
    }

    /**
     * 地点の詳細に出すポスター(2026-10-21)。一覧のページから来たポスターを先頭にし、印を付ける。
     * 画像の箱は**大きさを決めてある**(styles.css の .km-poster-thumb) —— 画像が読み終わってから
     * 吹き出しの高さが変わると、寄せた位置からずれる。押すと大きく見られる(openPosterViewer)。
     */
    function posterListHtml(nodeId) {
        const list = (postersByNode.get(nodeId) || []).slice();
        if (list.length === 0) return '';
        list.sort(function (a, b) {
            return (Number(b.id) === focusPosterId) - (Number(a.id) === focusPosterId);
        });

        return `<div class="km-poster-list" aria-label="ポスター">${list.map(function (poster) {
            const focused = Number(poster.id) === focusPosterId;
            const link = poster.linkUrl && /^https?:\/\//i.test(poster.linkUrl)
                ? `<a class="km-poster-link" href="${escapeHtml(poster.linkUrl)}" target="_blank" rel="noopener noreferrer" data-km-poster-link="${Number(poster.id)}">${window.kmIconHtml('language')} 外のサイトで見る ↗</a>`
                : '';
            return `<figure class="km-poster${focused ? ' is-focused' : ''}">
                <button type="button" class="km-poster-thumb" data-km-poster-view="${escapeHtml(String(poster.id))}"
                        aria-label="${escapeHtml(poster.title)}(大きく見る)">
                    <img src="${escapeHtml(poster.thumbUrl || poster.imageUrl)}" alt="" width="${Number(poster.width) || 0}" height="${Number(poster.height) || 0}" loading="lazy">
                </button>
                <figcaption class="km-poster-caption">
                    <b class="km-poster-title">${escapeHtml(poster.title)}</b>
                    ${poster.description ? `<span class="km-poster-desc">${escapeHtml(poster.description)}</span>` : ''}
                    ${link}
                    <button type="button" class="secondary-btn km-like-btn" data-km-poster-like="${Number(poster.id)}" aria-pressed="false">♡ ${Number(poster.likes) || 0}</button>
                </figcaption>
            </figure>`;
        }).join('')}</div>`;
    }

    // ポスターを大きく見るのは左の引き出し(下の「場所の詳細・検索・共有」の節の openPosterViewer。2026-10-23)

    /** その階のマーカー一式を作る(作成済みならそれを返す)。種類ごとに分ける。 */
    function buildFloorMarkers(floor) {
        const key = String(floor);
        const cached = floorMarkerLayers.get(key);
        if (cached) return cached;

        const groups = {};
        Object.keys(mapStyle.COLORS).forEach(function (type) {
            groups[type] = L.layerGroup();
        });
        /*
         * イベント中は、イベントの地点を種類ごとの別の束(`event:<種類>`)に入れる(2026-11-07、利用者の指示「イベント中のみ出しましょう」)。
         * 出し入れは renderGlobalLabels が mapStyle.eventVisible で決める(いちばん引いた倍率でも出す)。
         * イベント中でなければ束は作らない(今までと同じ顔ぶれ)
         */
        const eventMode = !window.isAdmin && !!graphData.event;
        const eventGroup = function (type) {
            const k = 'event:' + type;
            if (!groups[k]) groups[k] = L.layerGroup();
            return groups[k];
        };

        /*
         * 地点ごとの表示の優先度(段 7)。高・低の地点は種類の束とは別の束(<種類>@1 / <種類>@3)に入れ、
         * 出し入れは renderGlobalLabels が mapStyle.priorityVisible で決める。中(既定)は今まで通り種類の束
         */
        const priorityGroup = function (type, priority) {
            if (priority === 2) return groups[type];
            const k = type + '@' + priority;
            if (!groups[k]) groups[k] = L.layerGroup();
            return groups[k];
        };

        for (const [id, node] of nodesByFloor.get(key) || []) {
            // 描く種類(部屋の大きさで描く建物は room。段 7)
            const type = drawTypeOf(node);
            /*
             * **知らない種類は描かない。** 色も形も決められないものを
             * 灰色の点で出すと、「そういう地点がある」と読まれてしまう。
             * (移行 SQL を流す前の `point` や、旧実装の `ad` がここに来る)
             */
            if (!groups[type]) continue;

            const marker = createNodeMarker(id, node);
            markersById.set(id, marker);
            const isEventNode = eventMode && eventNodeRole(node, postersByNode.has(id)) === 'event';
            (isEventNode ? eventGroup(type) : priorityGroup(type, displayPriorityOf(node))).addLayer(marker);
        }

        /*
         * 臨時の地点(一時ノード)も部屋の地点と同じに描く(2026-10-23、利用者の指示「Room ノードのような動作。外は Facility」)。
         * 同じ種類の束に入れるので、出し入れ(表示調整の種類・倍率)・外の建物名を薄くする・札の重なりの間引きも部屋・建物と同じに効く。
         * 編集画面は renderEventOverlay が今までどおり印で描く
         */
        if (!window.isAdmin) {
            (graphData.eventPois || []).forEach(function (poi) {
                if (String(poi.floor) !== key) return;
                const type = poiNodeType(poi);
                if (!groups[type]) return;
                const marker = createPoiMarker(poi, type);
                poiMarkers.set(Number(poi.id), marker);
                // 一時地点はイベントの地点(createPoiMarker で 'event')。イベント中は引いた倍率でも出す
                (eventMode ? eventGroup(type) : groups[type]).addLayer(marker);
            });
        }

        floorMarkerLayers.set(key, groups);
        return groups;
    }

    /** 作り置きを全部捨てる。graphData が書き換わった(管理画面での編集)ときに使う。 */
    function clearFloorMarkers() {
        activeMarkerGroups.forEach(group => window.map.removeLayer(group));
        activeMarkerGroups = [];
        floorMarkerLayers.clear();
        markersById.clear();
        poiMarkers.clear();
    }

    /** 画面の描画を止めないよう、空いた時間に実行する。 */
    function runWhenIdle(task) {
        if (typeof window.requestIdleCallback === 'function') {
            window.requestIdleCallback(task, { timeout: 2000 });
        } else {
            window.setTimeout(task, 0);
        }
    }

    /**
     * 外・1〜5階の全ノードぶんのマーカーを作っておく。
     *
     * まとめて作るとその間だけ画面が固まるので、空き時間に**1 階ずつ**進める。
     * ここまで済ませておけば、階を切り替えたときのマーカー生成コストがゼロになる。
     *
     * 読み込み画面はこの完了も待つ(進捗の最後の段)。待たずに閉じると、
     * 「地図は出たのに最初の階切り替えでだけ引っかかる」状態が残ってしまう。
     *
     * @returns {Promise<void>} 全階ぶんを作り終えたら解決する
     */
    function prebuildAllFloorMarkers(onProgress) {
        const floors = [...nodesByFloor.keys()];
        let index = 0;

        return new Promise((resolve) => {
            const step = () => {
                if (index >= floors.length) {
                    resolve();
                    return;
                }
                buildFloorMarkers(floors[index++]);
                if (onProgress) onProgress(index, floors.length);
                runWhenIdle(step);
            };
            runWhenIdle(step);
        });
    }

    let imageOverlay = L.imageOverlay("", [[0, 0], [1, 1]]).addTo(window.map);

    /*
     * ---- 収まりの計算 ----
     *
     * #map は画面全面(inset: 0)で、その上に UI レイヤーが浮いている。素の fitBounds は
     * **地図コンテナの大きさしか見ない**ので、トップバー・検索パネル・フロアバーの裏に
     * 建物が隠れる。実際「地図が見にくい」の主因がこれだった。
     *
     * パネルの寸法は固定値にしない。ログイン中の名前が出る/出ないでトップバーの高さが
     * 変わるし、パネルは畳める。**その場で実測**して余白に変換する。
     */
    let currentFloorBounds = null;
    let userMovedMap = false; // 利用者が自分で動かしたら、勝手に戻さない

    const PANEL_GAP = 12; // パネルと地図内容のあいだに置く隙間
    const EDGE_GAP = 20;
    // 共有のリンクから来た人に広告を出すまでの間(開いた場所・経路を先に見せる。下の「共有のリンクから開いたとき」)
    const SHARE_AD_DELAY_MS = 1500;

    function isPanelVisible(element) {
        if (!element || element.classList.contains('collapsed')) return false;
        const style = window.getComputedStyle(element);
        if (style.display === 'none' || style.visibility === 'hidden') return false;
        const rect = element.getBoundingClientRect();
        return rect.width > 0 && rect.height > 0;
    }

    /*
     * 拡大・縮小の途中なら、終わってから fn を呼ぶ(段 79)。**Leaflet は拡大の動き(0.25 秒)の間に来た fitBounds・setView を黙って捨てる。**
     * 目的地と出発地を続けて決めると(最初の画面の「ここへの道順」)、1 つ目の地点へ寄る動きの途中で経路を収める指示が来て捨てられ、
     * スマホでは経路の線が画面の外に残っていた
     */
    /** 経路を収めたときの { again: もう一度収める, center: 収めた所 }。引いた階・経路が変われば again は何もしない */
    let routeFit = null;
    let mapZooming = false;
    window.map.on('zoomstart', () => { mapZooming = true; });
    window.map.on('zoomend', () => { mapZooming = false; });
    function afterMapZoom(fn) {
        if (mapZooming) window.map.once('zoomend', fn);
        else fn();
    }

    function mapFitPadding() {
        const width = window.innerWidth;
        const height = window.innerHeight;
        let top = EDGE_GAP, left = EDGE_GAP, right = EDGE_GAP, bottom = EDGE_GAP;


        // 左の引き出し(場所の詳細など。Main/km-sheet.js)。PC は左に立つ、スマホは下から出る
        const sheetEl = document.getElementById('km-sheet');
        if (sheetEl && sheetEl.classList.contains('is-open')) {
            // 滑り出している途中でも、出きったときの大きさで数える(位置ではなく幅と高さを見る)
            if (width > 768) {
                left = Math.max(left, sheetEl.offsetWidth + PANEL_GAP);
            } else {
                bottom = Math.max(bottom, sheetEl.offsetHeight + PANEL_GAP);
            }
        }

        /*
         * 階の切り替えは**右のふちの縦並び**へ移した(2026-09-05)。
         * ここは以前「下辺」として数えていて、そのままにすると
         * **右が隠れたまま、下だけ無駄に空く**(見た目からは原因が分からない)。
         */
        const floorNav = document.querySelector('.floor-nav');
        if (isPanelVisible(floorNav)) {
            right = Math.max(right, width - floorNav.getBoundingClientRect().left + PANEL_GAP);
        }

        // 左下の操作ピル(検索・表示調整)。開いた表示調整のパネルも同じ側から出る
        const actionBar = document.querySelector('.km-action-bar');
        if (isPanelVisible(actionBar)) {
            bottom = Math.max(bottom, height - actionBar.getBoundingClientRect().top + PANEL_GAP);
        }

        /*
         * 「使う階」の列と、その下の案内のカード(2026-11-23、段 8-5。再検証 U6: 「出発」の印と経路の始まりがこの列の裏に入っていた)。
         * 列は段 38-5 で**上の真ん中**へ移ったのに下の辺として数え続け、カードは数えていなかった(2026-12-19、段 49。F003)。
         * どちらの辺かは決め打ちにせず、画面の上半分に在るかで決める。
         * カードの下に積む建物の帯も数える(段 79。線の始まりが帯の裏に入っていた)
         */
        [document.getElementById('km-route-floors'), document.querySelector('.km-appui-stepcard'), document.querySelector('.km-building-bar')].forEach((box) => {
            if (!box || box.hidden || !isPanelVisible(box)) return;
            const rect = box.getBoundingClientRect();
            if (rect.top + rect.height / 2 < height / 2) top = Math.max(top, rect.bottom + PANEL_GAP);
            else bottom = Math.max(bottom, height - rect.top + PANEL_GAP);
        });

        /*
         * 余白が画面を食い尽くすと Leaflet が破綻する(縦横が 0 以下になる)。
         *
         * **辺ごとに 40% で頭を打つ。** 以前は「左右の合計」で見て、超えたら
         * 左だけを削っていた —— 右だけで 75% を超えると左が**負の値**になり、
         * その先の計算がまとめて狂う。階のレールが右へ移って右が伸びる形になったので、
         * 片側だけを削る形は成り立たなくなった。
         */
        left = Math.min(left, width * 0.4);
        right = Math.min(right, width * 0.4);
        top = Math.min(top, height * 0.4);
        bottom = Math.min(bottom, height * 0.4);

        return {
            paddingTopLeft: L.point(Math.round(left), Math.round(top)),
            paddingBottomRight: L.point(Math.round(right), Math.round(bottom)),
        };
    }

    /**
     * 余白を考えたうえで、その階の全体が入るように収める。
     *
     * **ズームの下限も一緒に決め直す。** 既定の minZoom は -1 で、画面が狭いと
     * 全体を入れるのに -1 より小さい倍率が要る。そのとき Leaflet は下限で止まるので、
     * fitBounds を呼んでいるのに**右側や下側がはみ出したまま**になる
     * (実測: 幅400pxで zoom が -1 に張り付き、6号棟から先が画面の外に出ていた)。
     */
    function applyFit(rawBounds) {
        const bounds = floorContentBounds(rawBounds);
        fitMinZoom(bounds);
        window.map.fitBounds(bounds, mapFitPadding());
    }

    /*
     * 階の全体として収める範囲は、図の画像の全体ではなく**その階の地点(壁・通路・部屋など)を囲む範囲**に 8% の余白を足したもの
     * (2026-11-23、段 8-5。再検証 #17・U17: 図の画像は建物の周りに白い余白が大きく、横長の画面では左右に余白が残り、
     * 幅 390px では地図が画面幅の半分ほどに小さく出て建物名が出なかった)。画像の外へは出さない。地点が少ない階は画像の全体
     */
    function floorContentBounds(rawBounds) {
        const image = L.latLngBounds(rawBounds);
        if (window.isAdmin) return image;   // 編集画面は図の全体を見せる(端に地点を足すため)
        const list = nodesByFloor.get(String(window.currentFloor)) || [];
        let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity, count = 0;
        list.forEach(([, node]) => {
            const x = Number(node.x);
            const y = Number(node.y);
            if (!Number.isFinite(x) || !Number.isFinite(y)) return;
            minX = Math.min(minX, x); maxX = Math.max(maxX, x);
            minY = Math.min(minY, y); maxY = Math.max(maxY, y);
            count++;
        });
        if (count < 3 || maxX <= minX || maxY <= minY) return image;
        const padX = (maxX - minX) * 0.08;
        const padY = (maxY - minY) * 0.08;
        const south = Math.max(image.getSouth(), minY - padY);
        const north = Math.min(image.getNorth(), maxY + padY);
        const west = Math.max(image.getWest(), minX - padX);
        const east = Math.min(image.getEast(), maxX + padX);
        if (north <= south || east <= west) return image;
        return L.latLngBounds([[south, west], [north, east]]);
    }

    /** その階の全体が入る倍率(fitMinZoom が出す)。拡大したら部品を隠す所(下の「地図以外を隠す」)の基準 */
    let floorFitZoom = null;

    /** その階の全体が入る倍率まで、ズームの下限を下げる(収めはしない。経路の途中で階を移るとき用。2026-10-23) */
    function fitMinZoom(rawBounds) {
        /*
         * 呼び出し側は [[0,0],[h,w]] の素の配列を渡してくる(Leaflet はそれを受け付ける)。
         * ここでは getNorthWest() などを使うので、**LatLngBounds へ揃えてから触る**。
         * 配列のまま扱おうとして例外になり、画像の描画ごと止まった。
         */
        const bounds = L.latLngBounds(rawBounds);
        const padding = mapFitPadding();
        const total = padding.paddingTopLeft.add(padding.paddingBottomRight);

        /*
         * 必要な倍率は自分で出す。**map.getBoundsZoom() は現在の minZoom で
         * 頭打ちにされる**ため、下限そのものを決めたいこの用途には使えない
         * (実測: 余白 0 で呼んでも -1 が返り、「これ以上引けない」ことに気付けない)。
         * zoom 0 の座標系に投影して、入れたい寸法との比から素直に計算する。
         */
        const available = window.map.getSize().subtract(total);
        const northWest = window.map.project(bounds.getNorthWest(), 0);
        const southEast = window.map.project(bounds.getSouthEast(), 0);
        const boundsSize = southEast.subtract(northWest);
        const width = Math.abs(boundsSize.x);
        const height = Math.abs(boundsSize.y);

        if (available.x > 0 && available.y > 0 && width > 0 && height > 0) {
            const scale = Math.min(available.x / width, available.y / height);
            // 下限は zoomSnap(0.25)の刻みに合わせて、必要なぶんだけ下げる
            const fitZoom = Math.floor(Math.log2(scale) * 4) / 4;
            floorFitZoom = fitZoom;
            window.map.setMinZoom(Math.min(KM_MIN_ZOOM, fitZoom));
        }
    }

    /** いまの経路がその階で始まる所。無ければ null */
    function firstRouteLatLngOn(floor) {
        for (const id of currentRoutePath || []) {
            const node = graphData.nodes[id];
            if (node && String(node.floor) === String(floor)) { const at = displayPointOf(id, node); return [at.y, at.x]; }
        }
        return null;
    }

    /** いまの階を、パネルを避けた形で収め直す。 */
    function refitCurrentFloor(force = false) {
        if (!currentFloorBounds) return;
        window.map.invalidateSize();
        if (userMovedMap && !force) return; // 自分で拡大した人の視点を奪わない
        applyFit(currentFloorBounds);
    }
    window.kmRefitMap = refitCurrentFloor; // パネル側(panel.js)からも呼べるように

    /*
     * ---- 見取り図が読めなかったときの案内 ----
     *
     * 読めなかった階の表示をそのままにすると、**前の階の見取り図が残ったまま**
     * フロアバーだけが新しい階を指す状態になる。利用者からは「読み込めなかった」
     * ではなく「違う階が表示されている」ようにしか見えない(実際にそう見えた)。
     * 古い絵を消し、何が起きたのかを出し、やり直せるようにする。
     *
     * 地図の操作は止めない — 他の階へは移れるべきなので、覆いかぶせない小さな札にする。
     * index.php には置かず JS で作る。失敗して初めて要るものなので先に描く必要が無く、
     * こうしておけば同じ app.js を読む admin/map-editor.php でも出る。
     */
    let floorNotice = null;
    let floorNoticeText = null;
    let floorNoticeRetry = null;

    const FLOOR_NOTICE_LOADING = '見取り図を読み込んでいます…';
    const FLOOR_NOTICE_FAILED = 'この階の見取り図を読み込めませんでした。通信環境を確認して、もう一度お試しください。';

    /**
     * @param {'loading'|'failed'} state
     *   loading … まだ取得中。**今いる階だけ先に読む方式にしたので、裏の取得が
     *             追いつく前に切り替えられると数秒待つことがある**(1Mbps で実測)。
     *             何も出さないと地図が消えただけに見えるので、状況を出す。
     *   failed  … 再試行も尽きた。やり直す手段を添える。
     */
    function showFloorNotice(state) {
        if (!floorNotice) {
            floorNotice = document.createElement('div');
            floorNotice.className = 'km-floor-notice';
            // 見た目はクラスで作る。style="…" は CSP に弾かれる(lib/csp.php)
            const card = document.createElement('div');
            card.className = 'km-floor-notice-card';

            floorNoticeText = document.createElement('p');
            floorNoticeText.className = 'km-floor-notice-text';

            floorNoticeRetry = document.createElement('button');
            floorNoticeRetry.type = 'button';
            floorNoticeRetry.className = 'secondary-btn km-floor-notice-retry';
            floorNoticeRetry.textContent = 'もう一度試す';
            floorNoticeRetry.addEventListener('click', () => {
                hideFloorNotice();
                loadFloorImageDynamic(window.currentFloor);
            });

            card.append(floorNoticeText, floorNoticeRetry);
            floorNotice.append(card);
            document.body.append(floorNotice);
        }

        const loading = state === 'loading';
        floorNoticeText.textContent = loading ? FLOOR_NOTICE_LOADING : FLOOR_NOTICE_FAILED;
        // 取得中はまだ押せることが無いので、ボタンごと隠す
        floorNoticeRetry.classList.toggle('is-hidden', loading);
        floorNotice.classList.toggle('is-loading', loading);
        floorNotice.classList.add('is-visible');
    }

    function hideFloorNotice() {
        if (floorNotice) floorNotice.classList.remove('is-visible');
    }

    /**
     * 読めなかった階に切り替わったときの後始末。
     * 古い絵を消したうえで、いまの階のラベルは出す(データはあるので、
     * 「絵だけが無い」ことが伝わる状態にしておく)。
     */
    function clearFloorImage() {
        if (imageOverlay) {
            window.map.removeLayer(imageOverlay);
            imageOverlay = null;
        }
        // 収める対象が無くなったので、画面サイズ変更時に前の階へ合わせ直さないようにする
        currentFloorBounds = null;
        renderGlobalLabels();
        renderGlobalEdges();
        renderEventOverlay();
        renderDoorLines();
        renderBuildingSwitcher();
        renderBuildingOverlays();
    }

    /** プリロード済み(またはロードし終えた)画像を実際に地図へ反映する。 */
    function applyFloorImage(src, bounds) {
        hideFloorNotice(); // 読めたので、前に出していた案内は引っ込める

        // 既存のオーバーレイを削除して再作成（Android WebViewの描画バグ対策）
        if (imageOverlay) {
            window.map.removeLayer(imageOverlay);
        }
        imageOverlay = L.imageOverlay(src, bounds).addTo(window.map);
        // 地図の周りを、いま載せた図の空白の色に(段 79-3。styles.css の --km-map-field)。外の図の空白が緑なのは色分けが載っているときだけ
        const shownFloor = String(window.currentFloor);
        window.map.getContainer().toggleAttribute('data-km-outdoor', shownFloor === 'outside' && areaColorsOn && Boolean(floorAreaImages[shownFloor]));

        /*
         * 階を切り替えたら、その階の全体像をもう一度見せる。ここは「利用者が
         * 自分で動かしたか」に関わらず収め直してよい(別の階へ移った時点で
         * それまでの視点は意味を持たない)。
         */
        currentFloorBounds = bounds;
        window.map.invalidateSize(); // コンテナサイズの再計算
        /*
         * **経路を出している間は、拡大率を戻さない**(2026-10-23、利用者の指摘「ルートを設定して別の階に行くと
         * 拡大率がリセットされて面倒」)。下限の倍率だけその階に合わせ直し、位置は drawPath がその階の経路の始まりへ動かす。
         * 経路を引いた直後(routeFitPending)と、経路の無いときは今までどおり階の全体を見せる。
         */
        if (currentRoutePath && !routeFitPending) {
            // 下限の基準も地点を囲む範囲で(applyFit と同じ。段 8-5)
            fitMinZoom(floorContentBounds(bounds));
            if (!firstRouteLatLngOn(window.currentFloor)) {
                window.map.setView(L.latLngBounds(bounds).getCenter(), window.map.getZoom());
            }
        } else if (currentRoutePath && firstRouteLatLngOn(window.currentFloor)) {
            // このあと drawPath が経路に収める。階の全体を収める動きを先に出すとぶつかる(段 79)ので、ズームの下限だけ決める
            userMovedMap = false;
            fitMinZoom(floorContentBounds(bounds));
        } else {
            userMovedMap = false;
            applyFit(bounds);
        }

        renderGlobalLabels();
        renderGlobalEdges();
        renderEventOverlay();
        renderDoorLines();
        renderBuildingSwitcher();
        renderBuildingOverlays();
        renderStairGuides();
        renderHereMarker();
        // ストリートビューの点(段 28-1)。いまの階の分を出し直す(最初の階もここを通る)
        renderStreetViewPoints();

        if (currentRoutePath) {
            drawPath(currentRoutePath);
        }
    }

    const IMAGE_RETRY_LIMIT = 3;

    function loadFloorImageDynamic(floor, attempt = 0) {
        if (!floorImages[floor]) return;

        // 先読み済みなら即座に反映(ネットワーク待ちが発生しない)
        const cached = preloadedImages[floor];
        if (cached) {
            applyFloorImage(cached.src, cached.bounds);
            // 次に行きそうな階(上下)を裏で読んでおく。先読みは隣だけにした(neighborFloors)
            preloadNeighborFloors(floor);
            return;
        }

        /*
         * 先読みがまだ済んでいない階。ここから取り直すが、**待っているあいだ前の階の絵を
         * 残さない。** 残すと「違う階が表示されている」状態になる(見えている時間が短い
         * だけで、諦めたときと同じ誤解を与える)。
         *
         * 消したうえで、取得中であることを出す。今いる階だけ先に読んで地図を見せる方式に
         * したため、**裏の取得が追いつく前に切り替えられると数秒空く**(1Mbps で実測)。
         * 何も出さないと地図が消えただけに見えてしまう。
         */
        if (attempt === 0) {
            clearFloorImage();
            showFloorNotice('loading');
        }

        preloadFloorImage(floor).then((entry) => {
            // 非同期の間に他の階へ切り替えられていたら、古い画像を出さない
            if (String(window.currentFloor) !== String(floor)) return;

            if (entry) {
                applyFloorImage(entry.src, entry.bounds);
                preloadNeighborFloors(floor);   // いまの階が載ってから(取り合わせない)
                return;
            }

            /*
             * 読み込みに失敗した。回線が一瞬切れただけということが多い(実測: 開発用の
             * PHP 組み込みサーバーでも、同時接続が重なると普通に落ちる)。
             * **今表示しようとしている階に限って**少し待って試し直す。
             * ここで諦めると、地図が白いまま何も起きないページになってしまう。
             */
            if (attempt < IMAGE_RETRY_LIMIT) {
                window.setTimeout(() => loadFloorImageDynamic(floor, attempt + 1), 400 * (attempt + 1));
                return;
            }

            /*
             * 試し直しても駄目だった。**ここで黙って戻らないこと。**
             * 戻ると前の階の絵が残り、フロアバーだけが新しい階を指す —— 利用者には
             * 「違う階が出ている」ようにしか見えない。古い絵を消して事情を出す。
             */
            console.error(`見取り図を読み込めませんでした(${IMAGE_RETRY_LIMIT}回試行): ${floorImages[floor]}`);
            clearFloorImage();
            showFloorNotice('failed');
        });
    }

    /*
     * ---- 起動時の読み込み ----
     *
     * **今いる階が使える状態になった時点で読み込み画面を閉じる。** 残りの階は裏で読み続ける。
     *
     * 以前は全6階が揃うまで見せない作りにしていた。速い回線では全部で1秒未満なので
     * 差が出ないが、細い回線では致命的だった —— 1Mbps の実測で、1階の見取り図は
     * 6.0秒 で届いているのに読み込み画面が閉じるのは 19.3秒。**13秒は「もう見せられる
     * ものを見せずに待たせていた」時間**だった。
     *
     * 今いる階のマーカーは applyFloorImage() → renderGlobalLabels() が同期的に作るので、
     * 画像が地図へ載った時点で操作できる状態は揃っている。
     *
     * **抜け道は残す。** 今いる階の1枚すら取れないことは普通に起こる(学内WiFiの混雑、
     * モバイルの瞬断)。時間切れで打ち切り、揃っているぶんで開始する。
     */
    const LOADING_TIMEOUT_MS = 15000;

    /*
     * ======== QR から開いた部屋 ========(2026-10-14、利用者の指示「URL にオプションを付ける」)
     *
     * `/?room=<地点の id>` で開かれたら、その部屋の階へ移って寄せ、詳細を開く。
     * id は index.php が字の形だけ確かめて `<meta name="km-focus-room">` に入れる(DB は引かない)。
     * **イベントの外でも効く**(普段の掲示にも使える)。
     *
     * 詳細は印のポップアップではなく、その場で開く —— 拡大の度合いによっては部屋の印が
     * まだ出ていない(種類ごとの出し入れ)。印が無くても詳細は出したい。
     */
    let focusRoomDone = false;
    function focusRoomFromUrl() {
        if (focusRoomDone) return;
        focusRoomDone = true;
        const meta = document.querySelector('meta[name="km-focus-room"]');
        const id = meta ? meta.getAttribute('content') : '';
        if (!id) return;
        const node = graphData.nodes[id];
        if (!node || node.hidden) {
            // 出さない地点・地図から消えた部屋。**黙らない** —— QR を読んだのに何も起きないと壊れて見える
            showRoomNotice('この部屋は今は案内していません。地図から探してください。');
            return;
        }
        if (focusPosterId && !postersById.has(focusPosterId)) {
            // 一覧のページを開いたあとで出し方が変わった・止められた。部屋は開く
            showRoomNotice('このポスターは今は掲示していません。');
        }
        /*
         * 引き出しのあるページ(公開の地図)は、検索から選んだときと同じ寄せ方にする(2026-11-23、段 8-5 を本番で確かめて直した。
         * 共有・QR の `?room=` だけ下の古い寄せ方のままで、萩友会館の部屋は階の一部しか見えず、建物は収めていなかった。検証 #6・#43)
         */
        if (sheet) {
            goToPlace({ nodeId: id });
            return;
        }
        const floor = String(node.floor);
        const open = () => {
            userMovedMap = true;   // このあと収め直して位置を戻さない
            /*
             * 部屋を**見えている範囲の下寄り**に置く。詳細の吹き出しは部屋の上へ伸びるので、
             * 真ん中に置くとトップバーの裏に潜る(手元で実測)。見えている範囲は、
             * トップバー・検索パネル・階の並びを除いたところ(mapFitPadding)。
             */
            const zoom = Math.max(window.map.getZoom(), 1);
            const padding = mapFitPadding();
            const size = window.map.getSize();
            const visibleX = (padding.paddingTopLeft.x + size.x - padding.paddingBottomRight.x) / 2;
            const visibleY = padding.paddingTopLeft.y
                + (size.y - padding.paddingTopLeft.y - padding.paddingBottomRight.y) * 0.75;
            // 描く位置へ寄せる(段 24。部屋の真ん中があればそこ。段 26-2 から常に)
            const at = displayPointOf(id, node);
            const center = window.map.project([at.y, at.x], zoom)
                .add([size.x / 2 - visibleX, size.y / 2 - visibleY]);
            window.map.setView(window.map.unproject(center, zoom), zoom, { animate: false });
            // 詳細は左の引き出し(2026-10-23)。引き出しの無いページは今までどおり、その場の吹き出し
            if (!openPlaceSheet({ nodeId: id })) {
                L.popup({ autoPan: false })
                    .setLatLng([at.y, at.x])
                    .setContent(nodeDetailHtml(id, node, String(node.type || 'room')))
                    .openOn(window.map);
            }
        };
        if (floor !== String(window.currentFloor) && floorImages[floor]) {
            // 階の図は非同期に載る。**載ってから寄せる**(kmEnterBuilding と同じ)
            window.map.once('moveend', open);
            changeFloor(floor);
        } else {
            open();
        }
    }

    function showRoomNotice(text, ms = 6000) {
        // どれも同じ所に出る。前の知らせが残っていると重なって、どちらも読めない
        document.querySelectorAll('.km-room-notice').forEach((old) => old.remove());
        const notice = document.createElement('div');
        notice.className = 'km-room-notice';
        notice.setAttribute('role', 'status');
        notice.textContent = text;
        document.body.append(notice);
        window.setTimeout(() => notice.remove(), ms);
        return notice;
    }

    (async () => {
        const imagesDone = preloadAllFloorImages(
            window.currentFloor,
            (loaded, total) => kmLoading.progress('images', loaded, total),
            () => {
                /*
                 * 今いる階が読めた。地図へ載せて、**収め終えてから**見せる(2026-11-22、検証 #14・#17。
                 * すぐ見せると、収める前の小さな地図や動いている途中が見えた)。収めが来なくても 600ms で見せる
                 */
                loadFloorImageDynamic(window.currentFloor);
                let shown = false;
                const show = () => {
                    if (shown) return;
                    shown = true;
                    kmLoading.finish();
                    window.setTimeout(focusRoomFromUrl, 0);
                    window.setTimeout(hereFromUrl, 0);
                };
                window.map.once('moveend', () => window.requestAnimationFrame(show));
                window.setTimeout(show, 600);
            }
        );

        // マーカーの作り置きは表示を待たせない(今いる階のぶんは上で作られている)
        const markersDone = prebuildAllFloorMarkers((built, total) => {
            kmLoading.progress('markers', built, total);
        });

        /*
         * 時間切れの見張り。onFirstReady が来ていれば kmLoading.finish() は
         * 二度目を無視するので、ここは「1枚目すら来なかったとき」の保険として働く。
         */
        window.setTimeout(() => {
            if (!kmLoading.isDone) {
                console.warn(`地図の準備が ${LOADING_TIMEOUT_MS}ms 以内に終わりませんでした。揃っているぶんで開始します。`);
                loadFloorImageDynamic(window.currentFloor);
                kmLoading.finish();
                window.setTimeout(focusRoomFromUrl, 0);
                window.setTimeout(hereFromUrl, 0);
            }
        }, LOADING_TIMEOUT_MS);

        // 残りは裏で進む。失敗しても表示済みの地図には影響させない
        Promise.all([imagesDone, markersDone]).catch(() => {});
    })();

    /*
     * ======== ラベルの重なりをほどく ========(2026-09-22、利用者の指摘)
     *
     * **屋外で施設名が重なって読めない。** 1〜3号棟のように建物の点が数十 px しか
     * 離れていない場所があり、名前のピルは点より遥かに大きいので必ず被る。
     *
     * 座標そのものは触らない —— 地図の正本で、アプリにも同じものが配られる。
     * **見せ方の側で、ずらして、それでも駄目なら引っ込める。**
     *
     *   1. 大事なものから順に置く(施設 → 出入口 → 階段 → 部屋 → その他)
     *   2. 重なったら上下にずらす → 点の横・下に付ける → **点から離して線で結ぶ**(2026-10-14)
     *   3. どこへ置いても重なるなら、**そのラベルは出さない**(点は出したまま。
     *      押せば名前が読めるので、情報は失われない)。2026-10-30 から建物の中も同じ(下の declutterLabels)
     *
     * 置き方の計算は `Main/label-layout.js`(アプリと同じ手順)。
     * ズームを上げると点どうしの間が開くので、隠れていたものから順に戻ってくる。
     *
     * **大事な順**(2026-10-30、振り返りのフェーズ 2「大事な地点だけ出す」): イベントの地点 > 施設・出入口 > 階段 > 部屋 > ほか。
     * 中くらいの倍率では下の方から隠れる。イベントで関係ない地点(薄くしている)は一番後ろ
     */
    const KM_LABEL_PRIORITY = { facility: 1, entrance: 1, stairs: 2, room: 3, wifi_router: 4, road: 5, wall: 6 };
    const KM_LABEL_PRIORITY_EVENT = 0;
    const KM_LABEL_PRIORITY_UNRELATED = 10;
    let declutterTimer = null;
    let lastDeclutterKey = '';
    let declutterGeneration = 0;
    /** 1 コマに書く札の数(書くだけなので軽い。測るのは 1 回にまとめる) */
    const DECLUTTER_CHUNK = 60;

    function labelPriority(el) {
        if (el.classList.contains('km-label-event')) return KM_LABEL_PRIORITY_EVENT;
        const type = (el.className.match(/km-label-([a-z_]+)/) || [])[1];
        let base = KM_LABEL_PRIORITY[type] === undefined ? 9 : KM_LABEL_PRIORITY[type];
        // 地点ごとの表示の優先度(段 7): 高は種類の順より 1 つ前(イベントの地点よりは後)・低は 3 つ後
        if (el.classList.contains('km-prio-high')) base = Math.max(0.5, base - 1);
        else if (el.classList.contains('km-prio-low')) base += 3;
        return el.classList.contains('km-label-unrelated') ? KM_LABEL_PRIORITY_UNRELATED + base : base;
    }

    /*
     * **点と札の形は、測ったら覚える**(2026-11-01。本番で測り直したら、ズームのたびに点と札を全部測っていた: 1 回 230 回前後)。
     * 点も札も大きさは px で決まり、点の位置からのずれもズームで変わらない(札は点の上に direction: 'top' で付く)。
     * 1 度だけ測って「点の位置からのずれと大きさ」を覚え、あとは latLngToContainerPoint(計算だけ)から箱を出す。
     * 要素が作り直されれば新しい要素として測る。**中身が変わったとき(kmDeclutterLabels)は全部忘れる**(文字の大きさ・階・表示調整)。
     * 案内中・薄く出す建物名・軽い表示で変わるのは透け具合と影だけ(大きさは変わらない。styles.css)
     */
    let labelGeometry = new WeakMap();
    function forgetLabelGeometry() {
        labelGeometry = new WeakMap();
        // Leaflet の札が覚えた大きさも捨てる(このファイルの先頭の cacheTooltipSize)
        window.kmTooltipSizeGeneration++;
    }
    /** 点の位置(画面の座標)。containerRect は地図の箱(1 回の並べ直しで 1 回だけ測る) */
    function markerAnchor(marker, containerRect) {
        const p = window.map.latLngToContainerPoint(marker.getLatLng());
        return { x: containerRect.left + p.x, y: containerRect.top + p.y };
    }
    /** 要素の箱。覚えていれば計算だけ、なければ 1 度測って覚える。出ていなければ(大きさ 0)覚えずに 0 の箱 */
    function rectFromAnchor(el, anchor) {
        // 英語の画面では Main/i18n.js が札の文字を後から書き換える。文字が変わったら測り直す
        const text = el.textContent;
        let g = labelGeometry.get(el);
        if (!g || g.text !== text) {
            const r = el.getBoundingClientRect();
            if (r.width === 0 && r.height === 0) return r;
            g = { dx: r.left - anchor.x, dy: r.top - anchor.y, width: r.width, height: r.height, text: text };
            labelGeometry.set(el, g);
        }
        const left = anchor.x + g.dx;
        const top = anchor.y + g.dy;
        return { left: left, top: top, right: left + g.width, bottom: top + g.height, width: g.width, height: g.height };
    }

    /** 札の要素 → その点のマーカー(点の中心を測って、線の根元にする) */
    function markersByLabel() {
        const byLabel = new Map();
        forEachPointMarker(function (marker) {
            const tip = marker.getTooltip && marker.getTooltip();
            const el = tip && tip.getElement && tip.getElement();
            if (el && el.isConnected) byLabel.set(el, marker);
        });
        return byLabel;
    }

    /** 地点のマーカー全部(臨時の地点も部屋と同じに数える。2026-10-23) */
    function forEachPointMarker(fn) {
        markersById.forEach(fn);
        poiMarkers.forEach(fn);
    }

    function clearLabelLayout(el) {
        el.classList.remove('km-label-hidden', 'km-label-led');
        el.style.marginTop = '';
        el.style.marginLeft = '';
        ['--km-lead-x', '--km-lead-y', '--km-lead-len', '--km-lead-ang'].forEach(function (name) {
            el.style.removeProperty(name);
        });
        // 書いた置き方(段 26-1。軽い並べ直しが、変わった札だけを書き直すのに使う)
        el.kmPlacementKey = undefined;
        el.kmShift = undefined;
    }

    /*
     * 札の元の margin-top(全部の並べ直しで測る)。軽い並べ直しは札を戻さないので、ずらしたあとの値しか読めない(段 26-1)
     */
    let labelBaseMarginTop = null;

    /**
     * 札を並べ直す。light(段 26-1、2026-11-27)は「横へ動かしただけ」のときの軽い並べ直し:
     * 札を戻さず、覚えた形(labelGeometry)から箱を出して計算し、置き方が変わった札だけを書き直す。
     * 画面の端(keepInside)・操作の箱・案内の札の端寄せは画面に依るので、動かしたあとも測り直す必要がある
     * (利用者「地図を少し動かして再度ノードを選択すると、階段の上行きなどが右側に表示される」)。
     * 覚えた形の無い札が 1 つでもあれば、全部の並べ直しに落とす
     */
    function declutterLabels(light) {
        /*
         * **編集画面では間引かない。** 管理者は全部見えている前提で位置を直す
         * (隠れたラベルを探して地図を拡大する作業になってしまう)。
         */
        if (window.isAdmin) return;
        const all = Array.from(document.querySelectorAll('.km-label'));
        // 札が 1 つも無い階でも、案内の札どうしの重なりは見る(labelBlockedBoxes が隠す)
        if (all.length === 0) {
            labelBlockedBoxes();
            return;
        }
        if (light && labelBaseMarginTop === null) light = false;
        if (light) {
            const byLabelLight = markersByLabel();
            const known = (el) => {
                const g = labelGeometry.get(el);
                return !!g && g.text === el.textContent;
            };
            // 数に入れない札(消えかけ・薄く出す建物名)は見ない
            const fadedNow = window.map.getContainer().classList.contains('km-facility-faded');
            const skipped = (el) => el.style.opacity === '0' || (fadedNow && el.classList.contains('km-label-facility'));
            if (!all.every((el) => skipped(el) || !byLabelLight.get(el) || known(el))) light = false;
        }

        // 前回の結果を戻してから測る。**戻さずに測ると、ずらした位置を元の位置として扱う**(軽い並べ直しは測らないので戻さない)
        if (!light) all.forEach(clearLabelLayout);
        const layoutApi = window.KM_LABEL_LAYOUT;
        if (!layoutApi) return;

        /*
         * 置けない札は**建物の中でも出さない**(2026-10-30、振り返りのフェーズ 2。利用者の判断「B」)。
         * それまで建物の中は消さずに元の位置で重ねていたが(2026-09-25)、重なった札はどれも読めなかった。
         * 点は残るので押せば名前が分かり、拡大すると出てくる。**選んだ場所の札だけは隠さない**(keep)
         */
        const selectedAt = selectionRing ? selectionRing.getLatLng() : null;

        /*
         * 薄く出している建物名は**数に入れない。** 下敷きの文字なので、
         * 押せる地点の名前を押しのけたり、隠したりしてはいけない。
         */
        const faded = window.map.getContainer().classList.contains('km-facility-faded');
        const labels = all.filter(function (el) {
            /*
             * 地図から外した札は、Leaflet が opacity 0 にして 0.2 秒ほど残してから消す(fadeAnimation)。
             * 数えると、もう無い札に押されて隣の札がずれる(2026-11-01。拡大で建物の札を外した直後に、試し場で 9 枚)
             */
            if (el.style.opacity === '0') return false;
            return !(faded && el.classList.contains('km-label-facility'));
        });

        /*
         * **先に全部測ってから、まとめて書く。** 測る・書くを交互にすると、
         * 札の数だけ組版をやり直させることになる(建物の中は 200 個を超える)。
         */
        const byLabel = markersByLabel();
        /*
         * 初めて測る札・文字が変わった札(英語の画面の書き換え)は、測る前に Leaflet に置き直させる。
         * 文字が変わっても Leaflet は前の幅で置いたままなので、そのまま測ると点の真上からずれた位置を覚えてしまう。
         * 置き直しは書くだけ(大きさは札が覚えた値。先頭の cacheTooltipSize)なので、ここで読み書きが交互にならない
         */
        if (!light) labels.forEach(function (el) {
            const g = labelGeometry.get(el);
            if (g && g.text === el.textContent) return;
            const marker = byLabel.get(el);
            const tip = marker && marker.getTooltip && marker.getTooltip();
            if (tip && typeof tip._updatePosition === 'function' && tip._map) tip._updatePosition();
        });
        const items = [];
        const targets = [];
        const nodes = [];
        // 点と札の箱は、覚えた形と点の位置から出す(上の labelGeometry。測るのは初めての要素だけ)
        const c = window.map.getContainer().getBoundingClientRect();
        // 覚えた形は CSS で消したことを知らない。消している点(引いた屋外の建物の図形。styles.css の .km-facility-faded)はここで外す
        const shapeHidden = function (icon) {
            return faded && icon.classList.contains('km-node-facility');
        };
        forEachPointMarker(function (marker) {
            const icon = marker.getElement && marker.getElement();
            if (!icon || !icon.isConnected || shapeHidden(icon)) return;
            const r = rectFromAnchor(icon, markerAnchor(marker, c));
            if (r.width === 0 && r.height === 0) return;
            // 点の大きさは描いた図形の半径(kmRadius。段 8-1。箱はイベントの縁まで入る大きさなので、箱の半分ではアプリより大きい)
            nodes.push({ x: (r.left + r.right) / 2, y: (r.top + r.bottom) / 2, radius: marker.kmRadius || r.width / 2 });
        });
        labels.forEach(function (el) {
            const marker = byLabel.get(el);
            // 点の無い札(建物の名前など)は今までどおり毎回測る
            const anchor = marker && marker.getLatLng ? markerAnchor(marker, c) : null;
            // 軽い並べ直しでは、点の無い札はずらした分を戻して元の箱にする(札は戻していない)
            const base = anchor ? rectFromAnchor(el, anchor) : unshiftedRect(el, light);
            if (base.width === 0 && base.height === 0) return;   // そもそも出ていない
            const icon = marker && marker.getElement && marker.getElement();
            const r = icon && anchor && !shapeHidden(icon) ? rectFromAnchor(icon, anchor) : null;
            items.push({
                box: { left: base.left, top: base.top, right: base.right, bottom: base.bottom },
                anchor: r && r.width > 0 ? { x: (r.left + r.right) / 2, y: (r.top + r.bottom) / 2 } : null,
                radius: r ? (marker.kmRadius || r.width / 2) : 0,
                priority: labelPriority(el),
                keep: !!(selectedAt && marker && marker.getLatLng && marker.getLatLng().equals(selectedAt)),
            });
            targets.push(el);
        });
        /*
         * 札の元の margin-top(leaflet.css の .leaflet-tooltip-top は -6px)。ずらす量はこれに**足して**書く。
         * 2026-10-30 まで dy だけを書いて -6px を消していたので、上下にずらした札は 6px 下へ落ち、隣の札と重なっていた
         */
        if (!light && targets.length > 0) labelBaseMarginTop = parseFloat(window.getComputedStyle(targets[0]).marginTop) || 0;
        const baseMarginTop = labelBaseMarginTop === null ? 0 : labelBaseMarginTop;
        // ずらす量・線の長さ・余白はアプリと同じ数を端末の実の画素で(段 8-1。LabelLayout.kt・GeneralMapNodeRenderer.kt)
        const appPx = mapStyle.APP_PX;
        const blocked = labelBlockedBoxes();
        const placements = layoutApi.layout(items, {
            hideWhenCrowded: true,
            nudges: appPx.nudges.map(mapStyle.px),
            adjacentGap: mapStyle.px(appPx.adjacentGap),
            leaderGaps: appPx.leaderGaps.map(mapStyle.px),
            margin: mapStyle.px(appPx.overlapMargin),
            bounds: { left: c.left, top: c.top, right: c.right, bottom: c.bottom },
            nodes: nodes,
            blocked: blocked,
        });
        /*
         * 薄く出している建物名は並べ直しの数に入れないが、「出発」「到着」の印・案内の札・操作の上に掛かるものは隠す
         * (2026-11-23、段 8-5。再検証 #8・U7・U8: 外の図で「到着」の印が「6号棟」「5号棟」の名前に重なって読めなかった。
         * 下敷きの字なので、ずらさずに隠すだけ。印から離れれば戻る)
         */
        if (faded) {
            all.forEach(function (el) {
                if (!el.classList.contains('km-label-facility') || el.style.opacity === '0') return;
                const r = el.getBoundingClientRect();
                if (r.width === 0 && r.height === 0) return;
                // 付け外しで書く(軽い並べ直しは札を戻さないので、印から離れたら外す)
                el.classList.toggle('km-label-hidden', blocked.some(function (b) { return layoutApi.overlaps(r, b, 2); }));
            });
        }

        /*
         * **書くのはコマに分ける**(2026-10-30、振り返りのフェーズ 2。利用者の案「数ミリ秒ずらす」)。建物の中は札が 200 を超え、
         * 一度に書くとズームの直後に 1 コマ大きく止まった。DECLUTTER_CHUNK 個ずつ requestAnimationFrame で書く。
         * 途中で次の並べ直しが始まったら、古い分は書かない(generation)
         */
        const generation = ++declutterGeneration;
        let next = 0;
        let changed = 0;
        const writeChunk = function () {
            if (generation !== declutterGeneration) return;
            const end = Math.min(placements.length, next + DECLUTTER_CHUNK);
            for (; next < end; next++) {
                const el = targets[next];
                const style = placementStyle(placements[next], items[next], baseMarginTop);
                // 軽い並べ直しは、置き方が変わった札だけを書き直す(全部を戻して書くと、動かすたびにちらつく)
                if (light && el.kmPlacementKey === style.key) continue;
                if (light) clearLabelLayout(el);
                writePlacement(el, style);
                changed++;
            }
            if (next < placements.length) {
                window.requestAnimationFrame(writeChunk);
                return;
            }
            // 札が落ち着いたので、経路の線の重なりを塗り直す(札の位置で透かす所が変わる)
            if (routeLineRuns.length > 0 && (!light || changed > 0)) routeLineRuns.forEach(paintRouteRun);
        };
        writeChunk();
    }

    /** 点の無い札の箱。軽い並べ直しでは、書いたずらし(kmShift)を戻した元の箱にする */
    function unshiftedRect(el, light) {
        const r = el.getBoundingClientRect();
        const s = light ? el.kmShift : null;
        if (!s || (s.dx === 0 && s.dy === 0)) return r;
        return { left: r.left - s.dx, top: r.top - s.dy, right: r.right - s.dx, bottom: r.bottom - s.dy, width: r.width, height: r.height };
    }

    /*
     * 札を載せない箱(2026-11-22、検証 #8・#10・#35)。
     *   - 経路の「出発」「到着」の印・曲がり角の札・階段の札(kmRoutePins の層)。札がこの下に入って読めなかった
     *   - 地図の上の操作(上の検索の窓とチップ・右の階の列・左下のボタンの列・案内の帯)。札が操作の裏に入っていた
     * あわせて、操作の裏に入った案内の札(右端の階の列に重なる階段の札など)は隠す(km-guide-covered)
     */
    /** 端へ寄せた案内の札も、自分の点からこれだけは札の内側に残す(px。段 26-1) */
    const KM_PIN_SHIFT_KEEP = 10;
    const KM_UI_BLOCK_SELECTORS =['#floor-nav', '#km-action-bar', '.km-route-dock', '.km-account', '.km-building-bar'];
    function labelBlockedBoxes() {
        const ui = [];
        KM_UI_BLOCK_SELECTORS.forEach((selector) => {
            const el = document.querySelector(selector);
            if (!el || el.hidden) return;
            const style = window.getComputedStyle(el);
            if (style.display === 'none' || style.visibility === 'hidden') return;
            // 中身が一部だけのとき(案内の帯が出ていない入れ物など)は、見えている子だけ数える
            const parts = selector === '.km-route-dock' ? Array.from(el.children).filter(ch => !ch.hidden) : [el];
            parts.forEach((part) => {
                const r = part.getBoundingClientRect();
                if (r.width > 0 && r.height > 0) ui.push({ left: r.left, top: r.top, right: r.right, bottom: r.bottom });
            });
        });
        const boxes = ui.slice();
        const pane = window.map.getPane && window.map.getPane('kmRoutePins');
        if (pane) {
            /*
             * 案内の札どうし・「出発」「到着」の印との重なりも見る(2026-11-23、本番で確かめて直した。階段を上がってすぐ曲がる所で
             * 曲がり角の札 2 つと「到着」の印が同じ所に重なり、どれも読めなかった)。印 → 階を移る札 → 曲がり角 → ほかの階段の札の順に置き、
             * 先に置いたものと重なる札は隠す(手順は下の案内の帯で 1 つずつ読める)。印そのものは隠さない
             */
            const hit = (r, u) => !(r.right <= u.left + 2 || r.left >= u.right - 2 || r.bottom <= u.top + 2 || r.top >= u.bottom - 2);
            // 0 印 / 1 経路の階を移る札・今いる場所 / 2 曲がり角 / 3 ほかの階段の行き先(km-reach-pin。経路の手順ではない)
            const rank = (pin) => {
                if (pin.classList.contains('route-pin')) return 0;
                if (pin.classList.contains('km-reach-pin')) return 3;
                return pin.classList.contains('km-turn-pin') ? 2 : 1;
            };
            const pins = Array.from(pane.querySelectorAll('.route-pin, .km-guide-pin'))
                .map((pin, order) => ({ pin, order, rank: rank(pin) }))
                .sort((a, b) => a.rank - b.rank || a.order - b.order);
            const kept = [];
            const view = window.map.getContainer().getBoundingClientRect();
            pins.forEach(({ pin, rank: kind }) => {
                // 前に隠したものも測れるように、いったん外してから測る
                pin.classList.remove('km-guide-covered');
                const target = pin.querySelector('.pin-bubble, .km-pin-chip') || pin;
                let r = target.getBoundingClientRect();
                if (r.width === 0 || r.height === 0) return;
                /*
                 * 案内の札が地図の左右の端からはみ出すときは、端の内側へ寄せる(2026-11-23、段 8-5。再検証 #10・U15:
                 * 「管理・教育棟 階段を目印に右へ」「エレベーター 専攻科・教育棟を目印に右へ」が画面の左端で切れていた)。
                 * 札は点の真上の真ん中に置くので、長い札ほど切れやすい。寄せる量は CSS の translate(--km-pin-shift)
                 */
                if (target.classList.contains('km-pin-chip')) {
                    const prevShift = parseFloat(target.style.getPropertyValue('--km-pin-shift')) || 0;
                    const left = r.left - prevShift;
                    const right = r.right - prevShift;
                    /*
                     * 2026-11-27(段 26-1、利用者「階段の上行きなどが右側に表示される」): 画面の外の階段の札まで端へ寄せていた
                     * (手元の 2F で 430px)。札は階段から離れた所に出て、どの階段の札か分からない。
                     * 寄せるのは**点が画面の中にあるときだけ**にし、寄せても札が自分の点の上に掛かる範囲に留める。
                     * 点は .km-guide-pin(大きさ 0)の位置
                     */
                    const ax = pin.getBoundingClientRect().left;
                    let shift = 0;
                    if (ax >= view.left && ax <= view.right) {
                        if (left < view.left + 4) shift = view.left + 4 - left;
                        else if (right > view.right - 4) shift = view.right - 4 - right;
                        shift = Math.max(ax + KM_PIN_SHIFT_KEEP - right, Math.min(ax - KM_PIN_SHIFT_KEEP - left, shift));
                    }
                    if (shift !== prevShift) {
                        if (shift === 0) target.style.removeProperty('--km-pin-shift');
                        else target.style.setProperty('--km-pin-shift', Math.round(shift) + 'px');
                        r = target.getBoundingClientRect();
                    }
                }
                const covered = kind > 0 && (ui.some(u => hit(r, u)) || kept.some(k => hit(r, k)));
                pin.classList.toggle('km-guide-covered', covered);
                if (!covered) {
                    const box = { left: r.left, top: r.top, right: r.right, bottom: r.bottom };
                    kept.push(box);
                    boxes.push(box);
                }
            });
        }
        return boxes;
    }

    /**
     * 1 つの札の置き方を、書く値にする(declutterLabels がコマに分けて書く)。key は書く値を並べたもの
     * (段 26-1。線の値は札からの向きと長さなので、地図を横へ動かしても変わらない)
     */
    function placementStyle(p, item, baseMarginTop) {
        if (p === null) return { hidden: true, dx: 0, dy: 0, key: 'hidden' };
        // 0.01px に丸める(箱の位置から引き算した値は、動かすたびに 62.30000000000001 と 62.299999999999955 のように揺れる)
        const round = (value) => Math.round(value * 100) / 100;
        const style = {
            hidden: false, dx: p.dx, dy: p.dy,
            marginTop: p.dy !== 0 ? round(baseMarginTop + p.dy) + 'px' : '',
            marginLeft: p.dx !== 0 ? round(p.dx) + 'px' : '',
            lead: null,
        };
        if (p.leader) {
            /*
             * 線は札の ::after で描く(styles.css の .km-label-led)。札と一緒に動くので、
             * 地図を動かしている間もずれない。始点は札の縁、向きは点の方。
             */
            const box = item.box;
            const left = box.left + p.dx;
            const top = box.top + p.dy;
            const vx = p.leader.x1 - p.leader.x2;
            const vy = p.leader.y1 - p.leader.y2;
            // 1.5px は札の枠。::after の left/top は枠の内側から測る
            style.lead = [
                (p.leader.x2 - left - 1.5).toFixed(1) + 'px',
                (p.leader.y2 - top - 1.5).toFixed(1) + 'px',
                Math.sqrt(vx * vx + vy * vy).toFixed(1) + 'px',
                (Math.atan2(vy, vx) * 180 / Math.PI).toFixed(1) + 'deg',
            ];
        }
        style.key = [style.marginTop, style.marginLeft, style.lead ? style.lead.join(',') : ''].join('|');
        return style;
    }

    /** 置き方を札に書く(札は clearLabelLayout で戻してあること)。**style 属性ではなく CSSOM で入れる**(CSP は style 属性を止めるが、JS からの代入は通す) */
    function writePlacement(el, style) {
        el.kmPlacementKey = style.key;
        el.kmShift = { dx: style.dx, dy: style.dy };
        if (style.hidden) {
            el.classList.add('km-label-hidden');
            return;
        }
        if (style.marginTop) el.style.marginTop = style.marginTop;
        if (style.marginLeft) el.style.marginLeft = style.marginLeft;
        if (style.lead) {
            el.classList.add('km-label-led');
            el.style.setProperty('--km-lead-x', style.lead[0]);
            el.style.setProperty('--km-lead-y', style.lead[1]);
            el.style.setProperty('--km-lead-len', style.lead[2]);
            el.style.setProperty('--km-lead-ang', style.lead[3]);
        }
    }

    /*
     * 連続して呼ばれる(ズーム中・移動中)ので、落ち着いてから1回だけ測る。
     *
     * **横へ動かしただけ(拡大率も階も札の数も同じ)なら測り直さない**(2026-10-30、振り返りのフェーズ 2「ズームがカクつく」)。
     * 札と点は同じだけ動くので、ずらし方は変わらない。それまでは moveend のたびに全部の札を測り直していた(200 個 × 2 回の測り)
     */
    /*
     * 2026-11-27(段 26-1): 横へ動かしただけのときも**軽い並べ直し**をする(declutterLabels(true)。測らずに計算し、変わった札だけ書く)。
     * 画面の端・操作の箱・案内の札の端寄せは画面に依るので、飛ばすと動かす前の置き方が残っていた。
     * あわせて、**地図が動いている最中は並べ直さない**(地点を選ぶと revealLatLng が panBy で 0.25 秒動かす。
     * その途中で測ると、端寄せとずらし方が途中の位置で決まり、動き終わっても戻らなかった)。moveend がもう一度呼ぶ
     */
    function declutterKey() {
        return [window.map.getZoom(), String(window.currentFloor), document.querySelectorAll('.km-label').length].join('|');
    }
    let mapMoving = false;
    let mapMoveStartedAt = 0;
    let declutterNeedsFull = false;
    /** これより長く動き続けるとき(長いドラッグ)は、待たずに並べ直す */
    const DECLUTTER_MOVE_WAIT_MAX = 1500;
    function scheduleDeclutter(force) {
        if (force === true || declutterKey() !== lastDeclutterKey) declutterNeedsFull = true;
        /*
         * Beta「地図を動かしても札を動かさない」(2026-11-27、段 26-2b。利用者「拡大縮小の札移動を除き、上下左右に動かした時に札を動かさない」)。
         * 全部の並べ直し(拡大・縮小・階・札の数・中身が変わった)が要らないなら、何もしない。名前の札も案内の札(端寄せ)もそのまま。
         * 予約済みの全部の並べ直し(拡大の直後の moveend など)は消さない
         */
        if (!declutterNeedsFull && kmBeta('betaFixedLabels')) return;
        window.clearTimeout(declutterTimer);
        declutterTimer = window.setTimeout(function () {
            if (mapMoving && Date.now() - mapMoveStartedAt < DECLUTTER_MOVE_WAIT_MAX) return;   // 動き終わり(moveend)で呼び直す
            if (!declutterNeedsFull && kmBeta('betaFixedLabels')) return;
            const light = !declutterNeedsFull;
            declutterNeedsFull = false;
            lastDeclutterKey = declutterKey();
            declutterLabels(light);
        }, 120);
    }
    window.map.on('movestart', () => {
        mapMoving = true;
        mapMoveStartedAt = Date.now();
    });
    // 外から呼ばれるのは札の中身が変わったとき(表示調整・階の切り替えなど)。覚えた形も捨てて必ず測り直す
    window.kmDeclutterLabels = function () {
        forgetLabelGeometry();
        scheduleDeclutter(true);
    };
    // Beta「地図を動かしても札を動かさない」を切り替えたら、今の画面で並べ直す(段 26-2b)
    window.addEventListener('km:beta-change', (event) => {
        if (event.detail && Array.isArray(event.detail.keys) && event.detail.keys.includes('betaFixedLabels')) window.kmDeclutterLabels();
    });

    // 部屋の詳細を開いた(テスト用アカウントの記録。createNodeMarker が marker.kmNodeId を付ける)
    window.map.on('popupopen', (e) => {
        const source = e.popup && e.popup._source;
        if (source && source.kmNodeId) testLog('detail', { node: source.kmNodeId, floor: String(window.currentFloor) });
        // 履歴の「開いた場所」とブックマークの ☆(2026-10-23。Main/user-history.js)
        if (source && source.kmNodeId) window.dispatchEvent(new CustomEvent('km:node-opened', { detail: { id: source.kmNodeId } }));
    });

    window.map.on('zoomend', () => {
        renderGlobalLabels();
        scheduleDeclutter(true);
    });
    window.map.on('moveend', () => {
        mapMoving = false;
        scheduleDeclutter(false);
    });

    /*
     * 利用者が自分で拡大・移動したかを覚えておく。Leaflet はプログラムからの
     * fitBounds でも同じイベントを出すので、**入力由来かどうか**を見る
     * (originalEvent があるのは実際の操作のとき)。
     */
    window.map.on('dragstart', () => {
        userMovedMap = true;
        // 地図を触った = 見る先が地図へ移った。階の一覧は畳む(下の「畳む」節)
        setFloorNavCollapsed(true);
    });
    window.map.on('zoomstart', (event) => {
        if (!event || !event.originalEvent) return;   // fitBounds では畳まない
        userMovedMap = true;
        setFloorNavCollapsed(true);
    });

    /*
     * ======== 拡大したら地図以外を隠す ========(2026-10-30、振り返りのフェーズ 2)
     *
     * スマホで部屋を探して拡大すると、上の検索・チップと下の操作の帯で地図の半分近くが埋まる。
     * **利用者が自分で**その階の全体の 4 倍(2 段)より拡大したら、検索・チップ・アカウント・操作の帯を薄く消す。
     * 縮めるか、地図の何もない所を軽くたたくと戻る。階のボタン・経路の帯・ズームのボタンは残す(今どこかと戻り方)。
     *
     * 「自分で」は、地図の上の操作(指・ホイール・ズームのボタン・キー)から 1.5 秒以内の拡大で見る。
     * Leaflet はピンチやホイールの zoomstart に originalEvent を付けないので、上の zoomstart の判定は使えない。
     * 検索の候補で飛んだとき(fitBounds)は隠さない
     */
    const KM_CHROME_HIDE_STEPS = 2;
    const KM_CHROME_INPUT_MS = 1500;
    let mapInputAt = 0;
    ['pointerdown', 'wheel', 'touchstart', 'keydown'].forEach(function (type) {
        window.map.getContainer().addEventListener(type, function () { mapInputAt = Date.now(); }, { passive: true });
    });
    function setChromeHidden(hidden) {
        document.body.classList.toggle('km-chrome-hidden', hidden);
    }
    /** 使っている最中は隠さない(アカウントの欄・左下の操作に触れている・アカウントの欄が開いている) */
    function chromeInUse() {
        const active = document.activeElement;
        if (active && active.closest && active.closest('#km-account, #km-action-bar')) return true;
        const account = document.getElementById('km-account');
        return Boolean(account && account.open);
    }
    window.map.on('zoomend', function () {
        if (floorFitZoom === null) return;
        /*
         * アプリの shouldHideChromeForZoom(MapChrome.kt)と同じ: 全体の 4 倍(2 段)か、上限の倍率の 8 割を超えたら隠す。
         * 上限をアプリと同じ 5 倍にしたので(段 8-1)、スマホでは全体から 2 段寄れないことがある
         */
        const zoomNow = window.map.getZoom();
        const deep = zoomNow - floorFitZoom >= KM_CHROME_HIDE_STEPS || mapStyle.scaleForZoom(zoomNow) > mapStyle.MAX_SCALE * 0.8;
        if (!deep) {
            setChromeHidden(false);
        } else if (Date.now() - mapInputAt < KM_CHROME_INPUT_MS && !chromeInUse()) {
            setChromeHidden(true);
        }
    });
    // 地図の何もない所をたたく(点を押したときは点が止めるので来ない)。塗った区画の中なら、その地点を選ぶ(段 36-2)
    window.map.on('click', function (event) {
        setChromeHidden(false);
        if (zoomInForRooms(event && event.latlng)) return;
        pickAreaAt(event && event.latlng);
    });

    /*
     * 全体表示で部屋を押したら、部屋の印が出る所まで寄せる(2026-12-12、段 38-3。利用者の文書「Web版_実機確認」の 4:
     * 全体表示で部屋を押しても何も起きない。拡大しないと部屋を選べない)。
     * 部屋の印の束がいまの倍率で地図に出ていないときだけ。押した所が部屋の箱(roomCenters)の中なら寄せる。
     * 箱の無い階は図の中を押したときに寄せる。寄せる倍率は、表示調整の値で部屋が出る最初の倍率(0.25 段ずつ探す)
     * @returns {boolean} 寄せたか(寄せたら区画の選択はしない。寄ったあとにもう一度押せば選べる)
     */
    function zoomInForRooms(latlng) {
        if (window.isAdmin || !latlng) return false;
        const floor = String(window.currentFloor);
        const groups = floorMarkerLayers.get(floor);
        const roomGroup = groups && groups.room;
        if (!roomGroup || activeMarkerGroups.includes(roomGroup)) return false;
        const centers = floorRoomCenters[floor];
        const space = floorCoordSpace[floor];
        const x = latlng.lng;
        const y = latlng.lat;
        const inside = centers && window.KM_AREA_PICK
            ? window.KM_AREA_PICK.candidates(centers, x, y, () => true).length > 0
            : Boolean(space) && x >= 0 && y >= 0 && x <= space.w && y <= space.h;
        if (!inside) return false;
        const zoom = window.map.getZoom();
        const max = window.map.getMaxZoom();
        let target = zoom + 0.25;
        while (target < max && !mapStyle.isVisible(tuning, 'room', target, floor)) target += 0.25;
        window.map.setView(latlng, Math.min(max, Math.max(target, zoom + 1)));
        return true;
    }

    /*
     * ======== 塗った区画を押して地点を選ぶ ========(2026-12-10、段 36-2。利用者「色を塗ったところを選択するとノードを選択できるように」)
     *
     * Release(Beta ではない)。**地図編集(window.isAdmin)では効かせない。** 判定は Main/area-pick.js(純粋関数):
     * 押した点を含む部屋の箱(roomCenters)を小さい順に見て、塗りの画像で押した所から同じ色が部屋の真ん中まで続くものを選ぶ。
     * 廊下・空白・仕切りの線を押しても選ばない。塗りの画像は同じオリジン(/api/floor-image.php?area=1)なので canvas で読める。
     * 覚えておくのは今の階の 1 枚だけ。塗りの無い階・読めないときは箱だけで決める
     */
    let areaPickCache = { url: null, promise: null };
    function areaPickLoad(floor) {
        const url = floorAreaImages[floor] || null;
        if (!url) return Promise.resolve(null);
        if (areaPickCache.url === url) return areaPickCache.promise;
        const promise = new Promise((resolve) => {
            const img = new Image();
            img.onload = () => {
                try {
                    const canvas = document.createElement('canvas');
                    canvas.width = img.naturalWidth;
                    canvas.height = img.naturalHeight;
                    const ctx = canvas.getContext('2d', { willReadFrequently: true });
                    ctx.drawImage(img, 0, 0);
                    const d = ctx.getImageData(0, 0, canvas.width, canvas.height);
                    resolve({ data: d.data, width: d.width, height: d.height });
                } catch (e) {
                    resolve(null);
                }
            };
            img.onerror = () => resolve(null);
            img.src = url;
        });
        areaPickCache = { url: url, promise: promise };
        return promise;
    }
    /** 区画で選んでよい地点: 今の階で地図に出ており、地点が今もその部屋の箱の中にある(displayPointOf が真ん中を返す) */
    function areaPickUsable(floor) {
        return (id) => {
            const node = graphData.nodes[id];
            return Boolean(node) && !node.hidden && String(node.floor) === floor && markersById.has(id) && displayPointOf(id, node) !== node;
        };
    }
    function pickAreaAt(latlng) {
        if (window.isAdmin || !window.KmSheet || !window.KM_AREA_PICK || !latlng) return;
        // 経路のデバッグ(段 36-1)を見ている間は、引き出しを替えない
        if (window.KmSheet.isOpen('route-debug')) return;
        const floor = String(window.currentFloor);
        const centers = floorRoomCenters[floor];
        if (!centers) return;
        const x = latlng.lng;
        const y = latlng.lat;
        const usable = areaPickUsable(floor);
        if (window.KM_AREA_PICK.candidates(centers, x, y, usable).length === 0) return;
        areaPickLoad(floor).then((image) => {
            if (String(window.currentFloor) !== floor) return;
            const space = floorCoordSpace[floor] || (image ? { w: image.width, h: image.height } : null);
            const id = window.KM_AREA_PICK.pick(centers, x, y, space, image, usable);
            if (id) openPlaceSheet({ nodeId: id });
        });
    }
    // 階を移ったら、その階の塗りを先に読んでおく(押したときに待たせない)
    window.addEventListener('km:floor', (event) => {
        const floor = event && event.detail ? String(event.detail.floor) : '';
        if (!window.isAdmin && floorRoomCenters[floor]) areaPickLoad(floor);
    });
    // キーで動かす人は、隠れたボタンへ Tab で行けない。Tab・Esc で戻す
    document.addEventListener('keydown', function (event) {
        if (event.key === 'Tab' || event.key === 'Escape') setChromeHidden(false);
    });

    // 画面サイズが変わったら収め直す。連続発火するので落ち着いてから1回だけ。
    let resizeTimer = null;
    window.addEventListener('resize', () => {
        window.clearTimeout(resizeTimer);
        resizeTimer = window.setTimeout(() => refitCurrentFloor(), 200);
    });

    /**
     * 経路が見つからなかった理由を言い分ける。
     *
     * **同じ文言で済ませない。**
     *   - イベント中なら「いま塞がっているから」で、別の日には通れる
     *   - 屋外と中をまたぐのに出入口の対応付けが1つも無いなら、**地図の登録漏れ**。
     *     これは「経路が見つかりません」と言われても直しようが無い ——
     *     利用者の指摘(2026-09-05)は、まさにこの状態を「壊れている」と読んだもの
     *   - 通路の網がまだ届いていない・読めなかったなら、道ではなく通信のせい(段 66)
     *   - どれでもなければ、素直に繋がっていない
     */
    function routeFailureMessage(startId, endId) {
        const problem = autoPathsProblem();
        if (problem) return problem;
        if (dijkstra.blockedByEvent > 0) {
            return 'イベント中の通行止めにより、経路が見つかりませんでした。\n地図上の赤い破線が通れない場所です。';
        }

        const start = graphData.nodes[startId];
        const end = graphData.nodes[endId];
        const outside = (node) => node && String(node.floor) === 'outside';
        // 片方だけが屋外 = 出入口を通る必要がある
        const needsEntrance = start && end && outside(start) !== outside(end);

        if (needsEntrance && dijkstra.entranceTransfers === 0) {
            return window.isAdmin
                ? '屋外と建物の中を繋ぐ出入口が1組もありません。\n'
                    + '1階側と屋外側の出入口ノードに**同じ接続ID**を付けてください'
                    + '(アプリの「接続ID」と同じもの)。'
                : '屋外と建物の中を繋ぐ出入口が地図に登録されていないため、\n'
                    + '外と中をまたぐ案内ができません。管理者にお知らせください。';
        }

        /*
         * 建物を出発地・目的地にしたのに、線も近い出入口も無い(段 8-2。再検証 N4)。決まり文句だと地図が壊れて見えるので言い分ける
         */
        const isLoneFacility = (id, node) => node && node.type === 'facility'
            && (dijkstra.adjacencyList[id] || []).length === 0 && dijkstra.facilityEntrances(id).length === 0;
        if (isLoneFacility(startId, start) || isLoneFacility(endId, end)) {
            return 'この建物の出入口が地図に登録されていないため、案内できません。';
        }

        return '経路が見つかりませんでした';
    }

    // ---- UIイベントリスナー ----
    /*
     * 階を移るときの好み。**選び直したらその場で引き直す** ——
     * 経路が出たまま好みだけ変わると、画面の線と設定が食い違う。
     */
    const verticalSelect = document.getElementById('vertical-pref');
    if (verticalSelect) {
        verticalSelect.value = verticalPreference;
        verticalSelect.addEventListener('change', () => {
            verticalPreference = verticalSelect.value === 'elevator' || verticalSelect.value === 'stairs'
                ? verticalSelect.value
                : 'any';
            try {
                window.localStorage.setItem(KM_VERTICAL_KEY, verticalPreference);
            } catch (e) {
                // 保存できなくても、この画面の間は効く
            }
            rebuildDijkstra();
            rerouteIfShown();
        });
    }

    /*
     * C・D の切り替え。**選び直したらその場で引き直す**(「階を移るとき」と同じ理由)。
     */
    [['route-fewer-floors', 'fewerFloors'], ['route-rain', 'rain']].forEach(([elementId, key]) => {
        const box = document.getElementById(elementId);
        if (!box) return;
        box.checked = routeOptions[key];
        box.addEventListener('change', () => {
            routeOptions = Object.assign({}, routeOptions, { [key]: box.checked });
            savedRouteOptions = Object.assign({}, savedRouteOptions, { [key]: box.checked });
            // 雨の日を手で切り替えたら、その日だけ手動(天気で変えない)
            if (key === 'rain' && weatherApi) savedRouteOptions.rainManualDay = weatherApi.localDay();
            saveRouteOptions();
            rebuildDijkstra();
            updateRouteOptionsState();
            if (key === 'rain') showRainWeather();
            rerouteIfShown();
        });
    });

    /*
     * ======== 経由地 ========(2026-11-24、段 9-3。利用者「経由地もルート設定でできるようにしましょう(Beta にして既定で OFF)」。段 67 で正式にして既定は ON)
     *
     * 「経路の設定」の「経由地を使う」が ON のときだけ、場所の詳しい情報に「経由地にする」を出す(段 41 までは経路の欄にも経由地の欄)。
     * 経路は「出発地 → 経由地」と「経由地 → 目的地」を findRoute で引いてつなぐ(routeThrough。段 23-2 で経由地をいくつでも)。帯の案内・曲がる所・使う階は、
     * つないだ経路で数える。帯の区間は増やさない(同じ階で経由地に着いても、区間を進める手立てが無いため)。
     * 経由地がいまの区間の中にあれば、帯に「経由: …」を添える。共有のリンクには via= を足す(OFF の人が開いても経由地つきで引く)。
     * Beta「通路の点を出して、経由地にできるようにする」(段 66)も ON なら、地図の通路の点も経由地にできる(isViaableNode)
     */
    function viaActive() {
        return savedRouteOptions.via === true || routeViaFromShare;
    }
    /*
     * 経由地を一覧で持つか(段 23-2)。Beta「経由地を無制限に」が ON のときと、経由地が 2 つ以上の共有のリンクから開いたとき
     */
    function multiViaActive() {
        return viaActive() && (kmBeta('betaMultiVia') || routeVias.length > 0);
    }
    function clearVia() {
        routeViaId = null;
        routeViaPoi = null;
        routeViaLabel = '';
        routeVias = [];
        renderViaList();
    }
    function syncViaField() {
        // 「経由地を使う」が OFF なら経由地は使わない(OFF にしたら外す)
        if (!viaActive()) clearVia();
        renderViaList();
    }
    /*
     * 1 つで選んであった経由地を一覧へ移す(段 23-2)。Beta を ON にしたとき・一覧に足す前
     */
    function moveViaInputToList() {
        if (!routeViaId || routeViaLabel === '') return;
        routeVias.push({ id: routeViaId, poi: routeViaPoi, label: routeViaLabel });
        routeViaId = null;
        routeViaPoi = null;
        routeViaLabel = '';
    }

    /*
     * ======== 経由地の一覧(段 23-2。Beta「経由地を無制限に」)========(2026-11-26、利用者「Beta で、経由地を無制限にするを追加」)
     *
     * 利用者の決め: 回る順は両方 —— ふだんは足した順(↑ ↓ で入れ替え・× で外す)、「近い順に並べ直す」で短い順にする。
     * 共有のリンクにはすべての経由地を入れ、KM_VIA_SHARE_MAX を超えたら作らない。
     * 段 41(2026-12-14): 一覧を描くのはアプリと同じ画面の経路の節(Main/app-ui.js)。ここは中身を持ち、変わったら km:via-change で知らせる
     * (経路の欄の一覧 #km-via-list は欄ごと外した。入れ替え・外す・並べ直すは kmAppUiApi の moveVia・removeVia・optimizeVias)
     */
    function renderViaList() {
        window.dispatchEvent(new CustomEvent('km:via-change', { detail: { count: routeVias.length } }));
    }
    // 一覧を変えたら、経路を出していれば引き直す(出していなければ一覧だけ)
    function rerouteAfterViaChange() {
        renderViaList();
        if (currentRoutePath) runRoute();
    }
    /** 経由地の at 番目を 1 つ前(-1)・後ろ(+1)へ。範囲の外なら何もしない */
    function moveVia(at, delta) {
        const to = at + delta;
        if (!(at >= 0 && at < routeVias.length) || to < 0 || to >= routeVias.length) return;
        [routeVias[at], routeVias[to]] = [routeVias[to], routeVias[at]];
        rerouteAfterViaChange();
    }
    /** 経由地の at 番目を外す */
    function removeVia(at) {
        if (!(at >= 0 && at < routeVias.length)) return;
        routeVias.splice(at, 1);
        rerouteAfterViaChange();
    }
    /** 経由地を近い順に並べ直す(出発地と目的地は動かさない) */
    function optimizeVias() {
        const startNode = routeStartId || resolveNodeByLabel(routeStartLabel);
        const endNode = routeEndId || resolveNodeByLabel(routeEndLabel);
        if (!startNode || !endNode) {
            setRouteHint('出発地と目的地を先に選んでください', true);
            return;
        }
        moveViaInputToList();
        const stops = routeVias.slice();
        // 長さの表は経由地の数の 2 乗ほど道を引く(8 個で 44 回・1 秒ほど)。その間は画面が止まるので、先に一言を出してから数える。
        // 一言は画面の下に出す。詳細の経路の行(setRouteHint)は、経路が出ている間は一言を出さない
        const waiting = stops.length >= 3 ? toast('並べ直しています…', 20000) : null;
        const run = () => {
            const points = [startNode].concat(stops.map((s) => s.id), [endNode]);
            const memo = new Map();
            const cost = (a, b) => {
                if (points[a] === points[b]) return 0;
                // 行きと帰りは同じ長さなので、1 回だけ引く
                const key = Math.min(a, b) + '>' + Math.max(a, b);
                if (!memo.has(key)) {
                    // 案内と同じ網で測る(段 66)。今の網だけで測っていたので、道ノードを消した 1〜5F ではどの長さも「道なし」になり、順が変わらなかった
                    const leg = bestLeg(points[a], points[b]);
                    memo.set(key, leg ? leg.cost : Infinity);
                }
                return memo.get(key);
            };
            const order = orderViasShortest(stops.length, cost);
            routeVias = order.map((i) => stops[i]);
            rerouteAfterViaChange();
            if (waiting) waiting.remove();
            toast('近い順に並べ直しました');
        };
        if (waiting) window.setTimeout(run, 30);
        else run();
    }
    /**
     * 「通路の点を出して、経由地にできるようにする」を ON にしたら、「経由地を使う」も ON にする(段 66)。
     * 片方だけでは点もボタンも出ず、ON にしたのに何も起きないように見える。あとで「経由地を使う」を OFF にすれば、点も消える
     */
    function turnOnViaWithRoads() {
        if (!kmBeta('betaRoadVia') || savedRouteOptions.via === true) return;
        savedRouteOptions = Object.assign({}, savedRouteOptions, { via: true });
        saveRouteOptions();
        if (viaBox) viaBox.checked = true;
        syncViaField();
        updateRouteOptionsState();
        renderGlobalEdges();
    }
    /*
     * Beta を切り替えたとき(段 23-2)。ON: 1 つで選んであった経由地を一覧へ。OFF: 一覧の最初の 1 つを 1 つの形へ戻し、残りは外す
     * (共有のリンクで出した一覧はそのまま)。経路を出していれば引き直す
     */
    window.addEventListener('km:beta-change', (event) => {
        const keys = event.detail && Array.isArray(event.detail.keys) ? event.detail.keys : [];
        if (keys.includes('betaRoadVia')) turnOnViaWithRoads();
        if (!keys.includes('betaMultiVia')) return;
        if (kmBeta('betaMultiVia')) {
            moveViaInputToList();
        } else if (!routeViaFromShare && routeVias.length > 0) {
            const first = routeVias[0];
            routeVias = [];
            if (routeViaLabel === '') {
                routeViaId = first.id;
                routeViaPoi = first.poi;
                routeViaLabel = first.label;
            }
        }
        rerouteAfterViaChange();
    });

    /**
     * 経由地を回る順を、つないだ長さがいちばん短くなるように選ぶ(段 23-2)。**出発地と目的地は動かさない。**
     * 点の番号は 0 = 出発地、1〜count = 経由地(今の順)、count + 1 = 目的地。cost(a, b) は点の番号どうしの長さ(道が無ければ Infinity)。
     * 8 個までは全部の順を試す(8! = 40320)。9 個からは近い順に選んでから 2-opt で詰める。同じ長さなら今の順を残す。
     * @returns {number[]} 経由地の新しい順(今の順の 0 始まりの番号)
     */
    function orderViasShortest(count, cost) {
        const end = count + 1;
        const total = (order) => {
            let sum = 0;
            let prev = 0;
            for (const v of order) {
                sum += cost(prev, v);
                prev = v;
            }
            return sum + cost(prev, end);
        };
        const original = Array.from({ length: count }, (_, i) => i + 1);
        let best = original.slice();
        let bestCost = total(best);
        if (count >= 2 && count <= 8) {
            const used = new Array(count + 1).fill(false);
            const order = [];
            const walk = (prev, sum) => {
                if (sum >= bestCost) return;
                if (order.length === count) {
                    const all = sum + cost(prev, end);
                    if (all < bestCost) {
                        bestCost = all;
                        best = order.slice();
                    }
                    return;
                }
                for (let v = 1; v <= count; v++) {
                    if (used[v]) continue;
                    used[v] = true;
                    order.push(v);
                    walk(v, sum + cost(prev, v));
                    order.pop();
                    used[v] = false;
                }
            };
            walk(0, 0);
        } else if (count > 8) {
            const left = new Set(original);
            const greedy = [];
            let prev = 0;
            while (left.size > 0) {
                let pick = null;
                let pickCost = Infinity;
                left.forEach((v) => {
                    const c = cost(prev, v);
                    if (pick === null || c < pickCost) {
                        pick = v;
                        pickCost = c;
                    }
                });
                greedy.push(pick);
                left.delete(pick);
                prev = pick;
            }
            let current = greedy;
            let currentCost = total(current);
            let improved = true;
            for (let round = 0; improved && round < 50; round++) {
                improved = false;
                for (let i = 0; i < count - 1; i++) {
                    for (let j = i + 1; j < count; j++) {
                        const next = current.slice(0, i).concat(current.slice(i, j + 1).reverse(), current.slice(j + 1));
                        const nextCost = total(next);
                        if (nextCost < currentCost) {
                            current = next;
                            currentCost = nextCost;
                            improved = true;
                        }
                    }
                }
            }
            if (currentCost < bestCost) best = current;
        }
        return best.map((v) => v - 1);
    }

    /**
     * 経路を引くときの経由地(段 9-3・段 23-2)。「経由地を使う」が OFF なら空。一覧(Beta)の後ろに、1 つの形で選んである経由地を足す。
     * 名前が地点に当たらなければ null(「候補から選んで」と出す)
     */
    function plannedVias() {
        if (!viaActive()) return [];
        const list = multiViaActive() ? routeVias.slice() : [];
        const typed = routeViaLabel.trim();
        if (typed !== '') {
            const id = routeViaId || resolveNodeByLabel(typed);
            if (!id) return null;
            list.push({ id: id, poi: routeViaId === id ? routeViaPoi : null, label: typed });
        }
        return list;
    }
    const viaBox = document.getElementById('route-via');
    if (viaBox) {
        viaBox.checked = savedRouteOptions.via === true;
        viaBox.addEventListener('change', () => {
            savedRouteOptions = Object.assign({}, savedRouteOptions, { via: viaBox.checked, viaChosen: true });
            saveRouteOptions();
            // 自分で切り替えたら、共有のリンクで出していた欄もその選択に従う
            routeViaFromShare = false;
            const hadVia = routeViaIndexes.length > 0;
            syncViaField();
            updateRouteOptionsState();
            // 経由地にする通路の点を出し入れする(段 66)
            if (kmBeta('betaRoadVia')) renderGlobalEdges();
            // 詳しい情報の「経由地にする」は、次に場所を開いたときから出し入れする
            // 経由地つきの経路を出していて OFF にしたら、経由地なしで引き直す
            if (hadVia && !viaBox.checked && currentRoutePath) runRoute();
        });
    }
    syncViaField();

    /*
     * 「雨の日」の自動(2026-11-05)。地図を開いたときと、15 分ごと(画面が表に出ているとき)に天気を読み直す。
     * 共有のリンクの経路の選択で開いたページ(routeOptionsFromShare)では、天気で変えない(共有した人の選択を優先)
     */
    let lastWeather = null;
    let routeOptionsFromShare = false;
    const rainWeatherBox = document.getElementById('route-rain-weather');
    const rainWeatherText = document.getElementById('route-rain-weather-text');
    const rainAutoButton = document.getElementById('route-rain-auto');

    function showRainWeather() {
        if (!weatherApi || !rainWeatherBox || !rainWeatherText) return;
        const state = weatherApi.rainState(savedRouteOptions, lastWeather, weatherApi.localDay());
        const lang = typeof weatherApi.lang === 'function' ? weatherApi.lang() : 'ja';
        if (routeOptionsFromShare) {
            rainWeatherText.textContent = lang === 'en' ? 'Using the shared route settings' : '共有された経路の設定を使っています';
        } else if (state.mode === 'manual') {
            rainWeatherText.textContent = lang === 'en' ? 'Set by you for today' : '今日は手で選んだ設定';
        } else {
            rainWeatherText.textContent = weatherApi.autoText(lastWeather, lang);
        }
        if (rainAutoButton) rainAutoButton.hidden = state.mode !== 'manual' || routeOptionsFromShare;
        rainWeatherBox.hidden = false;
    }

    function applyRainWeather() {
        if (!weatherApi) return;
        if (!routeOptionsFromShare) {
            const state = weatherApi.rainState(savedRouteOptions, lastWeather, weatherApi.localDay());
            if (state.rain !== routeOptions.rain) {
                routeOptions = Object.assign({}, routeOptions, { rain: state.rain });
                const rainBox = document.getElementById('route-rain');
                if (rainBox) rainBox.checked = state.rain;
                rebuildDijkstra();
                updateRouteOptionsState();
                rerouteIfShown();
            }
        }
        showRainWeather();
    }

    function loadRainWeather(force) {
        if (!weatherApi || typeof weatherApi.load !== 'function') return;
        weatherApi.load(force).then((weather) => {
            if (weather) lastWeather = weather;
            applyRainWeather();
        });
    }

    if (rainAutoButton) {
        rainAutoButton.addEventListener('click', () => {
            savedRouteOptions = Object.assign({}, savedRouteOptions, { rainManualDay: null });
            saveRouteOptions();
            applyRainWeather();
        });
    }
    if (weatherApi) {
        loadRainWeather(false);
        const WEATHER_REFRESH_MS = 15 * 60 * 1000;
        window.setInterval(() => {
            if (!document.hidden) loadRainWeather(true);
            else applyRainWeather();   // 日付が変わったら手動を外す
        }, WEATHER_REFRESH_MS);
        document.addEventListener('visibilitychange', () => {
            if (!document.hidden && typeof weatherApi.age === 'function' && weatherApi.age() >= WEATHER_REFRESH_MS) loadRainWeather(true);
        });
    }

    /*
     * 「経路の設定」は畳んである(2026-10-24。スマホで経路の欄を短くし、キーボードに隠れないようにした)。
     * 畳んでいても効いている設定が分かるよう、見出しの横に出す
     */
    const routeOptionsState = document.getElementById('km-route-options-state');
    function updateRouteOptionsState() {
        if (!routeOptionsState) return;
        const parts = [];
        if (verticalPreference === 'elevator') parts.push('エレベーター優先');
        if (verticalPreference === 'stairs') parts.push('階段優先');
        if (routeOptions.fewerFloors) parts.push('階の移動を減らす');
        if (routeOptions.rain) parts.push('雨の日');
        routeOptionsState.textContent = parts.join('・');
    }
    updateRouteOptionsState();
    if (verticalSelect) verticalSelect.addEventListener('change', updateRouteOptionsState);

    /*
     * テスト用アカウント(展示の PC。2026-10-15)の操作の記録。`window.kmTestLog` は
     * Main/test-mode.js が**印の付いたアカウントのときだけ**用意する。無ければ何もしない
     * (一般の閲覧者の操作は、どこへも送らない)。
     */
    function testLog(kind, data) {
        if (typeof window.kmTestLog === 'function') window.kmTestLog(kind, data);
    }

    // 共有のリンクから引いている間だけ true(focusFromUrl)。km:route に載せて履歴に入れないようにする
    let routeFromShare = false;

    /*
     * 経路を引く(出発地・目的地・経由地の今の状態から)。段 41(2026-12-14)までは経路の欄の「案内開始」(#search-btn)を押す形で、
     * 呼ぶ側もそのボタンを押していた。欄を外したのでこの関数を直に呼ぶ。名前だけで地点が決まっていなければ名前で引く
     */
    function runRoute() {
        {
            const startText = routeStartLabel;
            const endText = routeEndLabel;

            const startNode = routeStartId || resolveNodeByLabel(startText);
            const endNode = routeEndId || resolveNodeByLabel(endText);

            if (!startNode || !endNode) {
                // 片方だけのときは、足りない方を選んでもらう(黙って何もしないと、ボタンが壊れて見える)
                if (startNode || endNode) {
                    openRoutePanel(startNode ? 'end' : 'start');
                    return;
                }
                /*
                 * alert はやめる(2026-11-22、検証 #28。押すたびに画面が止まり、閉じたあとも前の経路が残っていた)。
                 * 理由は欄の一言に出し、前の経路は消す(#31)
                 */
                showRouteFailure('候補から出発地と目的地を選ぶか、名前を正しく入力してください');
                return;
            }
            if (startNode === endNode) {
                showRouteFailure('出発地と目的地が同じです');
                return;
            }

            // 経由地(段 9-3・段 23-2)。欄が出ているときだけ。出発地・目的地と同じ所・すぐ前と同じ所は通らない
            const planned = plannedVias();
            if (planned === null) {
                showRouteFailure('経由地を候補から選ぶか、名前を正しく入力してください(通らないなら空にしてください)');
                return;
            }
            const stops = [];
            planned.forEach((stop) => {
                const prev = stops.length > 0 ? stops[stops.length - 1].id : startNode;
                if (stop.id !== startNode && stop.id !== endNode && stop.id !== prev) stops.push(stop);
            });
            // 建物は出入口を通して探す(段 7。dijkstra.findRoute)。経由地があれば区間ごとに引いてつなぐ(routeThrough)
            /*
             * 見取り図から作った通路の網(段 25-2・段 27-1 で Release): 自動の網で探し、見つからなければ今の網で探し直す。今の網に戻ったときだけ帯に出す
             */
            let joined = null;
            let autoMode = '';
            if (autoDijkstra) {
                joined = routeThrough(startNode, stops.map((s) => s.id), endNode, autoDijkstra);
                if (!joined) autoMode = 'fallback';
                else if (window.KM_AUTO_ROUTE.usesAutoPath(joined.path)) autoMode = 'auto';
            }
            if (!joined) joined = routeThrough(startNode, stops.map((s) => s.id), endNode);
            if (joined && autoMode === 'auto') {
                // 網の分かれ目の小さな折れを曲がり角と数えないよう、自動の点が続く所を間引く。経由地は通路の点でも残す(段 66)
                const slim = window.KM_AUTO_ROUTE.simplifyAutoPath(joined.path, graphData.nodes, joined.viaIndexes);
                joined = { path: slim.path, viaIndexes: joined.viaIndexes.map((at) => slim.keep.indexOf(at)) };
            }
            const path = joined ? joined.path : null;
            routeModeNote = autoRouteNote(autoMode, path);
            // 条件も残す(階段・エレベーターの好み、雨の日など)。引けなかったことも手がかりになる
            testLog('route', {
                node: startNode,
                node2: endNode,
                text: [
                    'vertical=' + verticalPreference,
                    routeOptions.fewerFloors ? 'fewerFloors' : '',
                    routeOptions.rain ? 'rain' : '',
                    stops.length > 0 ? 'via=' + stops.map((s) => s.id).join('|') : '',
                    autoMode ? 'autoPaths=' + autoMode : '',
                    path ? '' : 'notFound',
                ].filter(Boolean).join(','),
            });
            if (path) {
                // 履歴の「経路」と「検索した言葉」(2026-10-23。Main/user-history.js)
                window.dispatchEvent(new CustomEvent('km:route', { detail: { from: startNode, to: endNode, fromText: startText, toText: endText, shared: routeFromShare } }));
                currentRoutePath = path;
                routeViaIndexes = joined.viaIndexes;
                routeViaStops = stops;
                routeFitPending = true;
                setRouteHint('');
                /*
                 * 好みを変えて引き直したときも、**最初の区間から**案内し直す ——
                 * 経路が変われば、それまでの「いま何番目」は別の経路の番号になる。
                 */
                routeSteps = buildRouteSteps(path);
                routeTurnList = computeRouteTurns(path);
                routeMoves = buildRouteMoves(path);
                routeStepIndex = 0;
                routeTurnIndex = 0;
                renderRouteBar();
                /*
                 * **出発地の階を開く。** いまの階に経路が無いと、線が 1 本も見えないまま
                 * 「案内が始まった」ことになる(従来はそうだった)。
                 * 階を変えると、図が載ったところで applyFloorImage → drawPath が走る。
                 */
                const startFloor = routeFloorsOf(path)[0];
                if (startFloor !== String(window.currentFloor) && floorImages[startFloor]) {
                    changeFloor(startFloor);
                } else {
                    drawPath(path);
                }
            } else if (stops.length > 0 && bestLeg(startNode, endNode)) {
                // 経由地を通らなければ引ける(経由地への道が無い)
                showRouteFailure('経由地を通る経路が見つかりませんでした。経由地を変えるか、空にしてください');
            } else {
                showRouteFailure(routeFailureMessage(startNode, endNode), stops.length === 0 ? nearbyReachable(startNode, endNode) : null);
            }
        }
    }

    /**
     * 経由地を通る経路(段 9-3。段 23-2 で経由地をいくつでも)。「出発地 → 経由地 1 → … → 目的地」を区間ごとに findRoute で引いてつなぐ
     * (つなぎ目の点は 1 つにする)。経由地が無ければ findRoute をそのまま。1 区間でも引けなければ null。
     * 重さは区間の数に比例するだけ(区間ごとに 1 回引く)。
     * @returns {{path: string[], viaIndexes: number[]}|null} viaIndexes はつないだ経路の中の経由地の位置(経由地なしは空)
     */
    function routeThrough(startNode, vias, endNode, finder) {
        // finder: どの網で探すか(段 25-2。既定は今の網。見取り図の網は autoDijkstra)
        const d = finder || dijkstra;
        const points = [startNode].concat(vias || [], [endNode]);
        let path = null;
        const viaIndexes = [];
        for (let i = 0; i < points.length - 1; i++) {
            const leg = points[i] === points[i + 1] ? [points[i]] : d.findRoute(points[i], points[i + 1]);
            if (!leg) return null;
            path = path === null ? leg.slice() : path.concat(leg.slice(1));
            if (i < points.length - 2) viaIndexes.push(path.length - 1);
        }
        return { path: path, viaIndexes: viaIndexes };
    }

    /**
     * 2 点の間の道と長さ(段 66)。案内(runRoute)と同じ順で、見取り図の網 → 見つからなければ今の網。どちらにも無ければ null
     * @returns {{path: string[], cost: number}|null}
     */
    function bestLeg(a, b) {
        for (const finder of [autoDijkstra, dijkstra]) {
            const path = finder ? finder.findRoute(a, b) : null;
            if (path) return { path: path, cost: finder.lastPathCost };
        }
        return null;
    }

    /*
     * 帯の一言(段 25-2。段 27-1 で Release)。auto = 自動の網を通った(ふつうなので何も出さない)・fallback = 自動の網で見つからず今の網で案内。
     * 通行止めのある階(autoRouteGraph.fallbackFloors)を経路が通るときは、その階は今の網だと出す
     */
    let routeModeNote = '';
    function autoRouteNote(mode, path) {
        if (!path) return '';
        // 入れない場所(段 33-5。決め 3「検索に出し、近くの道まで案内」)。線は近い道で止めている
        const noEntryNote = path.length > 0 && autoNoEntry.has(String(path[path.length - 1])) ? '目的地の中には入れないので、近くの道まで案内しています'
            : (path.length > 0 && autoNoEntry.has(String(path[0])) ? '出発地の中には入れないので、近くの道から案内しています' : '');
        if (!mode) return noEntryNote;
        if (mode === 'fallback') return '見取り図から作った通路では見つからなかったので、今までの通路で案内しています';
        const closedFloors = autoRouteGraph ? autoRouteGraph.fallbackFloors : [];
        const touchesClosed = closedFloors.length > 0 && path.some((id) => graphData.nodes[id] && closedFloors.indexOf(String(graphData.nodes[id].floor)) >= 0);
        return touchesClosed ? '通行止めのある階は、今までの通路で案内しています' : noEntryNote;
    }

    /**
     * 共有のリンクの経由地の部分(段 9-3・段 23-2)。stops は {id, poi}(poi は一時地点の番号か null)を通る順に。
     * 1 つなら今までの via= / viaPoi=(古い版のアプリでも開ける)、2 つ以上なら vias=n<id>,p<番号>,…(index.php が読む)。無ければ ''
     * 通路の点は shareIdOf の形(r<階>~<x>~<y>)で来る。vias= でも n を付けずにそのまま並べる(段 66)
     */
    function viaShareParam(stops) {
        if (!stops || stops.length === 0) return '';
        if (stops.length === 1) {
            return stops[0].poi !== null && stops[0].poi !== undefined ? 'viaPoi=' + stops[0].poi : 'via=' + encodeURIComponent(stops[0].id);
        }
        return 'vias=' + stops.map((s) => (s.poi !== null && s.poi !== undefined ? 'p' + s.poi : (/^r.+~\d+~\d+$/.test(s.id) ? '' : 'n') + encodeURIComponent(s.id))).join(',');
    }

    /**
     * 共有のリンクに入れる地点の id(段 66)。網の通路の点は番号(auto:<階>:<番号>)ではなく**場所**で入れる: r<階>~<x>~<y>。
     * 番号は網を作り直すと別の場所を指すようになる。index.php も UUID の形しか通さなかったので、通路の点を端にした共有は開けなかった
     */
    function shareIdOf(id) {
        const node = graphData.nodes[id];
        return node && node.autoPath && /^auto:/.test(String(id)) ? `r${node.floor}~${Math.round(node.x)}~${Math.round(node.y)}` : String(id);
    }

    /** 共有のリンクの通路の点(shareIdOf の形)→ 今の網のいちばん近い点の id。50(5 m ほど)より離れていれば ''(段 66) */
    function roadPointFromShare(token) {
        const m = /^r(.+)~(\d+)~(\d+)$/.exec(String(token));
        if (!m) return '';
        let best = '';
        let bestDistance = 50;
        autoPickPoints(autoRouteGraph, m[1]).forEach(([id, node]) => {
            const distance = Math.hypot(node.x - Number(m[2]), node.y - Number(m[3]));
            if (distance < bestDistance) {
                best = id;
                bestDistance = distance;
            }
        });
        return best;
    }

    /**
     * 共有のリンクの場所 → 今の地図の地点(段 66)。shared は地点の id か通路の点(shareIdOf の形)、poiNo は一時地点の番号。
     * どちらも空なら null、今の地図に無ければ false。通路の点は、開いた人の Beta が OFF でも送ったとおり通す
     * @returns {{id: string, label: string, poi: number|null}|null|false}
     */
    function sharedPlace(shared, poiNo) {
        if (shared) {
            const id = /^r/.test(shared) ? roadPointFromShare(shared) : shared;
            const node = graphData.nodes[id];
            if (!node || node.hidden) return false;
            return { id: id, label: node.type === 'road' ? roadStartLabel(node) : getLabelForNode(id, node), poi: null };
        }
        if (!poiNo) return null;
        const poi = (graphData.eventPois || []).find((p) => Number(p.id) === Number(poiNo));
        return poi && poi.anchorNodeId && graphData.nodes[poi.anchorNodeId] ? { id: poi.anchorNodeId, label: poiSearchLabel(poi), poi: Number(poi.id) } : false;
    }

    /**
     * 共有のリンクの 2 つ以上の経由地(vias=。n<地点の id>・p<一時地点の番号>・通路の点)→ 通る順の一覧(段 23-2・段 66)。
     * 今の地図に無い物と、経由地にできない地点は外し、その数を missing に入れる
     * @returns {{list: Array<{id: string, label: string, poi: number|null}>, missing: number}}
     */
    function sharedStops(text) {
        const stops = text.split(',').map((token) => {
            const kind = token.charAt(0);
            if (kind === 'p') return sharedPlace('', token.slice(1));
            const stop = sharedPlace(kind === 'r' ? token : token.slice(1), '');
            return stop && (graphData.nodes[stop.id].type === 'road' || isRoutableNode(graphData.nodes[stop.id])) ? stop : false;
        });
        const list = stops.filter(Boolean);
        return { list: list, missing: stops.length - list.length };
    }

    /**
     * 経路を出せなかったとき(2026-11-22、検証 #28・#31)。前の経路と帯を消し、理由を出す(詳細の下の経路の行。詳細が閉じていれば画面の下の知らせ。Main/app-ui.js)。
     * 出発地・目的地は残す(選び直せるように)。near は代わりに行ける近い場所(nearbyReachable。無ければ null)
     */
    function showRouteFailure(text, near) {
        clearRoute();
        setRouteHint(String(text).replace(/\*\*/g, ''), true, near || null);
    }

    /** 「近くまで案内」で勧める、目的地からの直線の長さの上限(地図の座標。10 = 1 m) */
    const KM_NEAR_GOAL_MAX_PX = 600;

    /**
     * 行けない目的地の近くで、出発地から行ける場所(2026-12-19、段 49。利用者の選んだ機能「近い場所の候補」)。{id, name, meters} か null。
     * 目的地と同じ階の、行き先にできる地点だけ(階が違えば、地図の上で近くても近くない)。見取り図の網と今の網のどちらかで行ければよい(runRoute と同じ)
     */
    function nearbyReachable(startId, endId) {
        const view = window.KmRouteView;
        const goal = graphData.nodes[endId];
        if (!goal || !view || !view.nearestCandidate) return null;
        const finders = [autoDijkstra, dijkstra].filter(Boolean).map((d) => ({ d: d, seen: d.reachableFrom(startId) }));
        const candidates = Object.keys(graphData.nodes)
            .filter((id) => {
                const node = graphData.nodes[id];
                return id !== String(startId) && id !== String(endId) && isRoutableNode(node) && !node.displayHidden && !node.closed
                    && String(node.floor) === String(goal.floor) && finders.some((f) => f.d.canReach(f.seen, id));
            })
            .map((id) => ({ id: id, x: graphData.nodes[id].x, y: graphData.nodes[id].y }));
        const best = view.nearestCandidate(goal, candidates, KM_NEAR_GOAL_MAX_PX);
        if (!best) return null;
        return { id: best.item.id, name: getLabelForNode(best.item.id, graphData.nodes[best.item.id]), meters: Math.max(1, Math.round(best.distance / KM_ROUTE_PX_PER_M)) };
    }

    /** 経路を解除(出発地・目的地・経由地も外す)。アプリと同じ画面の「経路を解除」(kmAppUiApi.resetRoute) */
    function resetRoute() {
        routeStartLabel = '';
        routeEndLabel = '';
        routeStartId = null;
        routeEndId = null;
        routeStartPoi = null;
        routeEndPoi = null;
        clearVia();
        setRouteHint('');
        clearRoute();
    }

    /*
     * 経路の一言(2026-10-23)。片方だけ選んだときの「出発地を選んでください」・引けなかった理由。
     * 段 41(2026-12-14)から詳細の下の経路の行に出す(Main/app-ui.js が km:route-hint を受ける。経路の欄は外した)。
     * 詳細が閉じていると失敗が見えなかったので、引けなかった理由だけは画面の下にも出す(段 49。F001)。near は「近くまで案内」の候補
     */
    function setRouteHint(text, isError = false, near = null) {
        window.dispatchEvent(new CustomEvent('km:route-hint', { detail: { text: String(text || ''), error: !!isError, near: near } }));
    }

    /*
     * 足りない方('start' か 'end')を選んでもらう。地点の詳細は開いたまま、その下の経路の行で足りない方を言う
     * (Main/app-ui.js が km:app-ui-route を受けて書き直す。段 36-3。段 41 で経路の欄を外したので、いつもこの形)
     */
    function openRoutePanel(missing) {
        window.dispatchEvent(new CustomEvent('km:app-ui-route', { detail: { missing: missing } }));
    }

    /**
     * 経路を消して、案内のカードを下げる。**出発地・目的地は残す**(同じ行き先をもう一度引くことはよくある)。
     * 出発地・目的地まで外すのは resetRoute の役目。
     */
    function clearRoute() {
        clearPendingEndpoint();
        restoreEndpointNames();
        currentRoutePath = null;
        routeViaIndexes = [];
        routeViaStops = [];
        routeSteps = [];
        routeTurnList = [];
        routeMoves = [];
        routeStepIndex = 0;
        routeTurnIndex = 0;
        currentMarkers.forEach(m => window.map.removeLayer(m));
        currentMarkers = [];
        clearTurnPins();
        routeLineRuns = [];
        markRouteNodes(new Set());
        renderStairGuides();
        renderHereMarker();
        renderRouteBar();
    }

    /*
     * 「アプリと同じ画面」(段 36-3。段 38-5 で正式)の口。画面は Main/app-ui.js。アプリの NodeInfoBottomSheet の下半分
     * (経路の一行・経由地の一覧・道順)に要るものを返す。段 41(2026-12-14)から経由地の入れ替え・外す・並べ直すもここ(経路の欄は外した)
     */
    /** 長さを m にする(アプリの pixelsPerMeter の既定と同じ 10。dijkstra.js の重みの注記) */
    const KM_ROUTE_PX_PER_M = 10;
    if (!window.isAdmin) {
        window.kmAppUiApi = {
            on: appUiOn,
            /** 経路の様子。active は経路を描いているか */
            routeInfo() {
                const nameOf = (id) => (id && graphData.nodes[id] ? getLabelForNode(id, graphData.nodes[id]) : '');
                const multi = multiViaActive();
                const vias = multi
                    ? routeVias.map((stop) => ({ label: stop.label }))
                    : (routeViaId && routeViaLabel.trim() !== '' ? [{ label: routeViaLabel.trim() }] : []);
                const info = {
                    startId: routeStartId,
                    endId: routeEndId,
                    startName: routeStartId ? nameOf(routeStartId) : routeStartLabel.trim(),
                    endName: routeEndId ? nameOf(routeEndId) : routeEndLabel.trim(),
                    vias: vias,
                    viaMulti: multi,
                    active: currentRoutePath !== null && routeSteps.length > 0,
                    meters: 0,
                    floorChanges: 0,
                    inOut: 0,
                    note: routeModeNote || '',
                    // 共有のリンクを作れないときの理由(経由地が KM_VIA_SHARE_MAX を超えた。段 23-2)。作れるなら ''
                    shareBlocked: routeViaIndexes.length > KM_VIA_SHARE_MAX ? `経由地が ${KM_VIA_SHARE_MAX} を超えると共有リンクは作れません` : '',
                    directions: [],
                };
                if (!info.active) return info;
                const path = currentRoutePath;
                const floors = path.every((id) => graphData.nodes[id]) ? routeFloorsOf(path) : path.map((id) => String((graphData.nodes[id] || {}).floor));
                let px = 0;
                for (let i = 1; i < path.length; i++) {
                    const a = graphData.nodes[path[i - 1]];
                    const b = graphData.nodes[path[i]];
                    if (!a || !b) continue;
                    if (String(a.floor) === String(b.floor)) {
                        const d = Math.hypot(Number(b.x) - Number(a.x), Number(b.y) - Number(a.y));
                        if (Number.isFinite(d)) px += d;
                    } else if (a.type === 'stairs' && b.type === 'stairs') {
                        info.floorChanges += 1;
                    } else if (a.type === 'entrance' && b.type === 'entrance') {
                        info.inOut += 1;
                    }
                }
                info.meters = px / KM_ROUTE_PX_PER_M;
                // 道順: 出発 → 曲がる所・乗り継ぎ(経路の並び順)→ 到着。アプリの「道順」と同じく、押すとその場所へ
                // 段 37-4(2026-12-11): 出発のあとは手の一覧(buildRouteMoves。前へ・次へと同じ並び・同じ文)
                const items = [{ index: 0, text: `${nameOf(path[0]) || '出発地'}から出発` }]
                    .concat(routeMoves.map((move) => ({ index: move.index, text: move.text })));
                info.directions = items.map((item) => ({ index: item.index, text: item.text, floor: floorLabelFor(floors[item.index]) }));
                return info;
            },
            /** 経路を解除(アプリの「経路を解除」= 出発地・目的地・経由地も外す。今のリセットと同じ) */
            resetRoute() {
                resetRoute();
            },
            /** 出発地と目的地を入れ替えて引き直す(どちらも決まっていれば) */
            swapEnds() {
                [routeStartLabel, routeEndLabel] = [routeEndLabel, routeStartLabel];
                [routeStartId, routeEndId] = [routeEndId, routeStartId];
                [routeStartPoi, routeEndPoi] = [routeEndPoi, routeStartPoi];
                if ((routeStartId || routeStartLabel) && (routeEndId || routeEndLabel)) runRoute();
            },
            /** 経由地(一覧の形)の at 番目を前(-1)・後ろ(+1)へ。経路を出していれば引き直す */
            moveVia(at, delta) {
                moveVia(Number(at), Number(delta) < 0 ? -1 : 1);
            },
            /** 経由地(一覧の形)の at 番目を外す */
            removeVia(at) {
                removeVia(Number(at));
            },
            /** 経由地を近い順に並べ直す */
            optimizeVias() {
                optimizeVias();
            },
            /** 道順の index 番目の地点へ移る(階が違えばその階へ) */
            focusPathIndex(index) {
                // Beta「経路を 1 手ずつ」が ON なら、押した行の手を今の手にする(段 37-4。前へ・次へと番号の丸がそこから続く)
                selectRouteMoveAt(index);
                focusRoutePathIndex(index);
            },
            /*
             * Beta「経路を 1 手ずつ」の今の手(段 38-3。アプリと同じ画面では帯が隠れるので、経路の節の頭に前へ・次へを出す)。
             * Beta が OFF・経路が無ければ active: false。remain は今の手から目的地までの「約 ○ m・約 ○ 分」
             */
            stepInfo() {
                const active = currentRoutePath !== null && routeSteps.length > 0 && routeMoves.length > 0 && kmBeta('betaRouteSteps');
                if (!active) return { active: false };
                const n = Math.min(routeTurnIndex, routeMoves.length - 1);
                const move = routeMoves[n];
                return {
                    active: true, index: n, count: routeMoves.length, text: move.text, floor: floorLabelFor(move.floor),
                    remain: routeRemainingText(move.index, KM_ROUTE_PX_PER_M),
                };
            },
            /** 経路の上の案内のカードの中身(段 38-5)。経路が無ければ null。帯と同じ文(renderRouteBar の publishRouteCard) */
            cardInfo() {
                return currentRoutePath !== null && routeSteps.length > 0 ? routeCardState : null;
            },
            /** 今の経路の共有のリンク(段 41。それまでは案内の帯の ↗) */
            shareRoute() {
                shareRoute();
            },
            /** 前へ(-1)・次へ(+1)。カードの ‹ › と同じ動き */
            stepBy(delta) {
                const view = window.KmRouteView;
                if (routeMoves.length === 0) return;
                goToRouteMove(view && view.stepMoveIndex ? view.stepMoveIndex(routeTurnIndex, delta, routeMoves.length) : routeTurnIndex + delta);
            },
            /** 経由地 1 つの形(Beta「経由地を無制限に」が OFF)で、その経由地を外して引き直す */
            removeSingleVia() {
                routeViaId = null;
                routeViaPoi = null;
                routeViaLabel = '';
                rerouteIfShown();
            },
        };
    }

    /*
     * 経路のデバッグ「位置ノードを全て繋ぐ」の口(2026-12-10、段 36-1)。画面は Main/route-debug.js(管理者だけ読み込む)。
     * **案内と同じ探し方**で引く(見取り図の網 → 見つからなければ今の網。runRoute と同じ順)。地図編集では出さない
     */
    if (!window.isAdmin) {
        window.kmRouteDebugApi = {
            /** 行き先になる地点(階を渡せばその階だけ)。withTransfers が false なら階段・出入口を除く */
            destinations(floor, withTransfers) {
                return Object.keys(graphData.nodes).filter((id) => {
                    const node = graphData.nodes[id];
                    if (!isRoutableNode(node)) return false;
                    if (!withTransfers && (node.type === 'stairs' || node.type === 'entrance')) return false;
                    return floor === undefined || floor === null || String(node.floor) === String(floor);
                });
            },
            route(a, b) {
                let finder = autoDijkstra || dijkstra;
                let path = finder.findRoute(a, b);
                let passThrough = !!finder.roomPassThroughUsed;
                let auto = !!autoDijkstra && !!path;
                if (!path && autoDijkstra) {
                    path = dijkstra.findRoute(a, b);
                    passThrough = !!dijkstra.roomPassThroughUsed;
                    auto = false;
                }
                return { path: path, passThrough: passThrough, auto: auto };
            },
            /*
             * 出発点ごとにまとめて引く材料(2026-12-10、段 36-1 の割り込み。Main/route-debug-solver.js)。
             * routeContext は画面の中で引くとき(Worker が使えないとき)、workerInput は Worker へ渡す材料。
             * Worker は同じ材料で同じ Dijkstra を組み直す(自動の点は graphData.nodes に数えない形で在るので、写しには入らない = rebuildAutoDijkstra と同じ材料)
             */
            routeContext() { return { auto: autoDijkstra, base: dijkstra }; },
            workerInput() {
                const optionsOf = (d) => ({ vertical: d.vertical, fewerFloors: d.fewerFloors, rain: d.rain, weights: d.weights });
                return {
                    nodes: graphData.nodes,
                    edges: graphData.edges || [],
                    autoPaths: autoDijkstra ? autoPathsData : null,
                    options: optionsOf(dijkstra),
                    autoOptions: autoDijkstra ? optionsOf(autoDijkstra) : null,
                };
            },
            node(id) { return graphData.nodes[id] || null; },
            nodes() { return graphData.nodes; },
            name(id) {
                const node = graphData.nodes[id];
                return node ? getLabelForNode(id, node) : String(id);
            },
            point(id) {
                const node = graphData.nodes[id];
                return node ? displayPointOf(id, node) : null;
            },
            floors() { return Object.keys(floorImages); },
            currentFloor() { return String(window.currentFloor); },
            changeFloor(floor) { changeFloor(floor); },
            /** いま出している経路(無ければ null) */
            currentRoute() {
                if (!currentRoutePath || !routeStartId || !routeEndId) return null;
                return { from: routeStartId, to: routeEndId, vias: routeViaStops.map((s) => s.id), path: currentRoutePath.slice() };
            },
            /** 案内で開く(出発地 → 目的地) */
            openRoute(a, b) {
                window.setAsLocation(a, 'start');
                window.setAsLocation(b, 'end');
            },
            /** 地図と網の大まかな版(報告に残す。何を見て報告したかの手がかり) */
            mapSig() {
                const floorsWithNet = autoPathsData ? Object.keys(autoPathsData).length : 0;
                return 'n' + Object.keys(graphData.nodes).length + '-e' + (graphData.edges || []).length + '-a' + floorsWithNet + (autoDijkstra ? '' : '-old');
            },
            ready() { return !!autoDijkstra || !autoPathsLoad; },
        };
    }

    floorBtns.forEach(btn => {
        btn.addEventListener('click', (e) => {
            const floor = e.target.dataset.floor;
            changeFloor(floor);
        });
    });

    /*
     * ======== 階のレールを自動で畳む ========(2026-09-05、利用者の指示)
     *
     * 丸を6つ縦に積むと右のふちに 300px 前後の帯ができ、**地図の右側が常に隠れる**。
     * 階を変えるのは「たまに」の操作なので、ふだんは丸1つ(いまの階)にしておき、
     * 押したときだけ一覧を出す。
     *
     * 畳む合図は3つ。**どれも「もう使い終わった」と読める瞬間だけ**にする:
     *   1. 階を選んだ            —— 用が済んだ(changeFloor の末尾)
     *   2. 地図を触った・回した   —— 見る先が地図へ移った
     *   3. しばらく触っていない   —— KM_FLOOR_IDLE_MS
     *
     * **畳んでも地図の収まりは取り直さない。** 取り直すと、何も操作していないのに
     * 一定時間後に地図がひとりでに動く。余白(mapFitPadding)はレールの実寸を読むので、
     * 次に取り直すときの姿で自然に合う。
     *
     * **起動時は開いたまま出す。** 畳んだ姿から始めると、丸1つが階の一覧だと
     * 気づけない。一度見せてから畳むことで、置き場所が残る。
     */
    /* 状態(KM_FLOOR_IDLE_MS / floorIdleTimer / floorPointerInside)は上で宣言済み。理由はそこに */

    /** 畳んだ取っ手に出す名前。ボタンの文字(外 / 1F …)をそのまま借りる */
    function floorToggleTextFor(floor) {
        const btn = document.querySelector(`.floor-nav .floor-btn[data-floor="${floor}"]`);
        // 建物の中は並びにボタンが無い。id(bldg_…)ではなく名前を出す(2026-10-21)
        return btn ? btn.textContent.trim() : floorLabelFor(floor);
    }

    function syncFloorToggle() {
        const nav = document.getElementById('floor-nav');
        const toggle = document.getElementById('floor-toggle');
        if (!nav || !toggle) return;
        const collapsed = nav.classList.contains('is-collapsed');
        const label = toggle.querySelector('.floor-toggle-label');
        /*
         * **中の要素ごと入れ替えない。** 検索のピルで一度やらかしている ——
         * textContent で丸ごと書き換えると、次に差し替える先が消える。
         */
        if (label) label.textContent = collapsed ? floorToggleTextFor(window.currentFloor) : '✕';
        const name = collapsed ? '階を選ぶ' : '階の一覧を閉じる';
        toggle.setAttribute('aria-expanded', collapsed ? 'false' : 'true');
        toggle.setAttribute('aria-label', name);
        toggle.setAttribute('title', name);
    }

    function startFloorIdleTimer() {
        window.clearTimeout(floorIdleTimer);
        const nav = document.getElementById('floor-nav');
        if (!nav || nav.classList.contains('is-collapsed')) return;
        floorIdleTimer = window.setTimeout(() => {
            /*
             * マウスが乗っている間は畳まない。読んでいる最中に押す先が消える。
             *
             * **一覧の中にキーボードの位置があるときも畳まない。**
             * 畳むと `display: none` でその要素ごと消えるので、
             * タブで辿っている人はフォーカスを body へ飛ばされ、現在地を失う。
             *
             * 見るのは**一覧の中だけ**(取っ手は除く)。取っ手はマウスで押した
             * 直後もフォーカスを持つので、そこまで数えると二度と畳まなくなる ——
             * そして取っ手は畳んでも消えないので、守る必要が無い。
             */
            const scroll = document.querySelector('.floor-nav .floor-scroll');
            /*
             * `:focus` ではなく `activeElement` で見る。**窓が裏に回っていると
             * `:focus` はどれにも当たらない**(実測)ので、タブで辿っている最中に
             * 別の窓へ切り替えて戻ってくると、守りが外れる。
             */
            const focusInList = !!(scroll && scroll.contains(document.activeElement));
            if (floorPointerInside || focusInList) {
                startFloorIdleTimer();
                return;
            }
            setFloorNavCollapsed(true);
        }, KM_FLOOR_IDLE_MS);
    }

    function setFloorNavCollapsed(collapsed) {
        const nav = document.getElementById('floor-nav');
        if (!nav) return;
        nav.classList.toggle('is-collapsed', collapsed);
        syncFloorToggle();
        /*
         * 畳んでも収め直さない(下の check.php の決まり。畳むのは時間でも起きるので、何もしていないのに地図が動く)。
         * 列は畳んでも幅が同じ(丸 1 つ)なので、右の余白は変わらない。検証 #17(開いた直後の地図が小さい)の原因は
         * 最初の収めのときに経路の欄が開いた形で描かれ、左に欄の幅を取っていたこと。欄を畳んだ形で描いて直した(index.php・#14)
         */
        if (collapsed) {
            window.clearTimeout(floorIdleTimer);
        } else {
            startFloorIdleTimer();
        }
    }

    const floorNavEl = document.getElementById('floor-nav');
    const floorToggleEl = document.getElementById('floor-toggle');
    if (floorNavEl && floorToggleEl) {
        floorToggleEl.addEventListener('click', () => {
            setFloorNavCollapsed(!floorNavEl.classList.contains('is-collapsed'));
        });

        /*
         * **マウスのときだけ「乗っている」と数える。**
         * 指で1回触ると pointerenter は飛んでくるが pointerleave は来ない ——
         * 種類を見ないと、スマホでは一度触った時点で二度と畳まなくなる。
         */
        floorNavEl.addEventListener('pointerenter', (e) => {
            if (e.pointerType === 'mouse') floorPointerInside = true;
        });
        floorNavEl.addEventListener('pointerleave', (e) => {
            if (e.pointerType !== 'mouse') return;
            floorPointerInside = false;
            startFloorIdleTimer();
        });
        // レールを触っているあいだは数え直す(送っている最中に消えないように)
        floorNavEl.addEventListener('pointerdown', startFloorIdleTimer);

        /*
         * 地図を触ったときに畳むのは `window.map.on('dragstart' / 'zoomstart')` 側。
         * **この判断を2つ持たない** —— あちらは既に「人が動かしたか」を
         * `originalEvent` の有無で見分けている(fitBounds でも同じイベントが飛ぶ)。
         * ここで別のやり方を足すと、起動直後の収まり合わせで
         * 一度も見せないまま畳む、という取りこぼし方をする。
         */

        syncFloorToggle();
        startFloorIdleTimer();

        /*
         * ======== 階の列の上でホイール・縦のスワイプ ========(2026-10-30、振り返りのフェーズ 3 の 4)
         *
         * 畳んだ丸(いまの階)の上でホイールを回すか、指で上下にはらうと、上下の階へ移る。上へ = 上の階(外 → 1F → 2F …)。
         * 開いた一覧が縦に送れる(階が多くてはみ出している)ときは、一覧を送る方を優先する。
         * 地図の上のホイールは拡大なので、列の上では地図へ渡さない(preventDefault)。続けて回しても 1 段ずつ(250ms)
         */
        const floorStepOrder = () => Array.from(floorBtns)
            .map(b => String(b.dataset.floor || ''))
            .filter(f => f !== '' && floorImages[f])
            .sort((a, b) => floorRank(a) - floorRank(b) || a.localeCompare(b));
        let floorStepAt = 0;
        function stepFloor(direction) {
            const now = Date.now();
            if (now - floorStepAt < 250) return;
            const order = floorStepOrder();
            const at = order.indexOf(String(window.currentFloor));
            const next = order[at + direction];
            if (at < 0 || !next) return;
            floorStepAt = now;
            changeFloor(next);
        }
        const floorListScrolls = () => {
            const scroll = floorNavEl.querySelector('.floor-scroll');
            return !floorNavEl.classList.contains('is-collapsed') && !!scroll && scroll.scrollHeight > scroll.clientHeight + 1;
        };
        floorNavEl.addEventListener('wheel', (e) => {
            if (floorListScrolls() || Math.abs(e.deltaY) < Math.abs(e.deltaX) || e.deltaY === 0) return;
            e.preventDefault();
            e.stopPropagation();
            stepFloor(e.deltaY < 0 ? 1 : -1);
        }, { passive: false });
        let floorSwipeY = null;
        floorNavEl.addEventListener('touchstart', (e) => {
            floorSwipeY = e.touches.length === 1 && !floorListScrolls() ? e.touches[0].clientY : null;
        }, { passive: true });
        floorNavEl.addEventListener('touchend', (e) => {
            if (floorSwipeY === null || e.changedTouches.length !== 1) return;
            const dy = e.changedTouches[0].clientY - floorSwipeY;
            floorSwipeY = null;
            // 30px 以上はらったときだけ(軽く触っただけなら、今までどおり押した扱い)
            if (Math.abs(dy) < 30) return;
            e.preventDefault();   // はらった指で取っ手を「押した」ことにしない(一覧が開かない)
            stepFloor(dy < 0 ? 1 : -1);
        });
    }

    // 種類でまとめて探すのは、検索の窓の下のチップ(下の「種類でまとめて探す」。2026-10-23)


    // ---- 関数類 ----

    /*
     * HTML へ差し込む前のエスケープ(1.0.0 のセキュリティ確認で追加)。
     *
     * 部屋名・教職員氏名は DB の値で、管理画面の地図編集から書き換えられる。
     * それを innerHTML やツールチップ(html: true)へそのまま入れていたため、
     * 名前に HTML を仕込むと**公開ページを見た人の画面で動いてしまう**状態だった。
     * 入れる側(管理者)は信頼できる相手だが、出す先は誰でも見られる公開ページなので塞ぐ。
     */
    function escapeHtml(value) {
        return String(value ?? '').replace(
            /[&<>"']/g,
            (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]
        );
    }

    // 部屋名 + (パスワード解除済みで割り当てがあれば)教職員氏名 をまとめて組み立てる。
    // 移行前の graph.js は "教員室 管-310 架空 三郎" のように1本の文字列だったが、
    // フェーズ3の DB 移行で name(部屋名)と occupantName(教職員氏名)を別カラムに
    // 分離したため、表示側で元の見た目に組み立て直す。
    /*
     * 地図の札に出す名前(2026-11-22、検証 #12)。部屋の名前は「女WC 萩友会館（食堂・保健室）」のように建物名が付くので、
     * 6 文字で切ると「女WC 萩友会…」になり、どれも同じに見えた。札は部屋そのものの名前(題)だけにする。
     * 副題が建物名(棟・館・センターなど)のときだけ。部屋番号が副題の部屋(「研究室 5-101」)・建物・出入口・階段・
     * 臨時の名前・英語の名前(題は日本語のまま)は今までどおり。詳細・検索・案内の帯は今までどおりの名前
     */
    // 決まりは関数の中に書く(地点の札は起動の途中で作るので、この行より前に呼ばれる。const だと宣言前の参照で止まる)
    function labelNameFor(node) {
        /*
         * 英語の部屋の名前も、副題が建物名なら「, 建物名」を外す(2026-11-23、段 8-6。再検証 #25: 「Women's Restroom, Adv. Course Bldg.」
         * 「Men's Restroom, Bldg. 4 1F」が札で切れていた。本番の英語の名前 319 件のうち、2 行で切れる札が 151 件 → 外して 3 行までで 13 件)
         */
        if (node.nameJa && !node.alias && String(node.type) === 'room') {
            const english = displayNameFor(node);
            const comma = english.lastIndexOf(', ');
            return comma > 0 && /棟|館|センター|工場|施設/.test(String(node.subtitle || '')) ? english.slice(0, comma) : english;
        }
        if (node.alias || node.nameJa || ['facility', 'entrance', 'stairs'].includes(String(node.type))) return displayNameFor(node);
        const title = String(node.title || '').trim();
        const subtitle = String(node.subtitle || '').trim();
        if (title === '' || subtitle === '' || !/棟|館|センター|工場|施設/.test(subtitle)) return displayNameFor(node);
        return node.occupantName ? `${title} ${node.occupantName}` : title;
    }

    /**
     * 英語の表示のとき、副題の建物名(日本語)を建物の地点の英語の名前にする(2026-11-23、地図の検証・段 6)。
     * 建物の地点(facility)の日本語の名前(nameJa)が副題と同じか、副題の「（…）」の前と同じなら、その地点の名前(英語)。
     * 英語の表示でない地点・当たる建物が無いときは ''(呼ぶ側が副題のまま出す)
     */
    function englishBuildingName(subtitle, node) {
        if (!node || !node.nameJa) return '';
        const text = String(subtitle || '').trim();
        const core = text.replace(/[（(].*$/, '').trim();
        for (const other of Object.values(graphData.nodes || {})) {
            if (!other || other.type !== 'facility' || !other.nameJa) continue;
            const ja = String(other.nameJa).trim();
            if (ja === text || (core !== '' && ja === core)) return String(other.name);
        }
        return '';
    }

    function displayNameFor(node) {
        /*
         * イベント中の臨時名称。**置き換える**(2026-10-14、利用者の判断)。
         * 以前は「ステージ会場(第1体育館)」と併記していたが、イベントの名前(模擬店・展示)が
         * 主役になる会期では長くて読めない。普段の名前は地点の詳細に残す(nodeDetailHtml)。
         */
        if (node.alias) {
            return node.alias;
        }
        // 通路の点(段 20。Beta で出発地にしたとき)は名前が無いので「通路(1F)」
        if (node.type === 'road' && !String(node.name || '').trim()) return roadStartLabel(node);
        return node.occupantName ? `${node.name} ${node.occupantName}` : node.name;
    }

    /**
     * 企画の番号がある地点(教室など)の、イベント中の名前と備考(2026-10-23、利用者の指摘「教室に企画番号を設定したが、うまく表示されない」)。
     * 一時地点(poiDisplay)と同じ見せ方 —— 番号のポスターがあれば、名前はポスターの見出し・備考はポスターの説明。
     * ポスターが無ければ、番号を名前の前に付ける。**イベント中だけ**(普段は部屋の名前のまま)。当たらなければ null
     */
    function projectDisplayFor(id, node) {
        const numbers = Array.isArray(node.projects) ? node.projects : [];
        if (!graphData.event || numbers.length === 0) return null;
        const base = node.alias || node.name;
        const posters = (postersByNode.get(id) || []).filter(p => p.projectNo && numbers.indexOf(p.projectNo) >= 0);
        if (posters.length === 0) {
            // イベント中の名前そのものが番号(「32」)なら、二重に出さない
            const prefix = numbers.filter(n => n !== String(base || '').trim().toUpperCase()).join('・');
            return { name: prefix ? `${prefix} ${base}` : base, note: '', fromPoster: false };
        }
        return {
            name: posters.map(p => p.title).join('・'),
            note: posters.map(p => p.description).filter(Boolean).join(' / '),
            fromPoster: true,
        };
    }

    /**
     * イベント中の地点の見分け(2026-10-24、利用者の指示「イベントノードは太い赤い縁」「イベントで関係ないものは透明度を上げる(50%〜)」)。
     *   'event'     … イベントの地点。臨時の名前(alias)・企画の番号(projects)・ポスターのどれかがある(一時地点は createPoiMarker で 'event')
     *   'unrelated' … それ以外(階段・出入口・トイレ・道なども。出してはいるが、イベントには関係ない)
     *   ''          … イベント中でない・管理画面(地図編集では見分けない)
     * 見た目は styles.css の .km-node-event / .km-node-unrelated(札は .km-label-*)。アプリの eventNodeUuids(MapEvent.kt)と同じ決め方
     */
    function eventNodeRole(node, hasPoster) {
        if (window.isAdmin || !graphData.event) return '';
        const hasProject = Array.isArray(node.projects) && node.projects.length > 0;
        return node.alias || hasProject || hasPoster ? 'event' : 'unrelated';
    }

    function getLabelForNode(id, node) {
        // 通路の点には名前が無い(段 66。経路の一行と道順が「[3F] から出発」と空になっていた)
        if (node.type === 'road' && !String(node.alias || node.name || '').trim()) return roadStartLabel(node);
        const floorLabel = plainFloorLabel(node.floor);
        // 臨時名称があるときは、その名前で引く(2026-10-14 から置き換え。displayNameFor と同じ)
        const name = node.alias || node.name;
        // 企画の地点はポスターの見出しでも探せる(部屋の名前も残す。2026-10-23)
        const project = projectDisplayFor(id, node);
        if (project) {
            return project.fromPoster ? `[${floorLabel}] ${project.name}(${node.name})` : `[${floorLabel}] ${project.name}`;
        }
        return `[${floorLabel}] ${name}`;
    }

    /**
     * 地点の札(「[2F] 名前」など)から目的のノード ID を引く(経路の端の名前・案内チャットの名前)。
     *
     * 札には**臨時の地点も混ざる**ので、ノードだけを探すと引けない。臨時の地点はアンカーのノードへ読み替える。
     */
    function resolveNodeByLabel(text) {
        /*
         * **選べない地点は、手で打たれても受けない。**
         * 候補一覧から外しただけでは、前に選んだ文字列が入力欄に残っていたり、
         * 覚えて打った人が通ってしまう。**入口ごとに塞ぐ。**
         */
        const hit = Object.keys(graphData.nodes)
            .find(id => isRoutableNode(graphData.nodes[id])
                && getLabelForNode(id, graphData.nodes[id]) === text);
        if (hit) return hit;

        const poi = (graphData.eventPois || []).find(p => {
            if (!p.anchorNodeId) return false;
            const floorLabel = plainFloorLabel(p.floor);
            // 名前が番号の一時地点はポスターの見出しで探せる(2026-10-23。poiDisplay)
            return `[${floorLabel}] ${poiDisplay(p).name}` === text;
        });

        return poi && graphData.nodes[poi.anchorNodeId] ? poi.anchorNodeId : undefined;
    }

    /*
     * 地図編集の札(2026-12-19、段 53。調査の F013「全地点に番号と座標の札が出て、地図が見えない」)。
     * 番号と座標は、選んだ地点と、マウスを乗せた地点だけに出す。全部に出すのは kmAdminLabelPrefs.all(admin/assets/js/map-editor.js)。
     * 札の中身は初めから全部入れてあり、見せ方だけを替える(styles.css)。大きさが変わるので Leaflet に置き直させる
     */
    const adminMarkers = new Map();
    let adminSelected = new Set();
    function setAdminTipOpen(marker, open) {
        const tooltip = marker.getTooltip();
        const element = tooltip ? tooltip.getElement() : null;
        if (!element || element.classList.contains('km-admin-label-open') === open) return;
        element.classList.toggle('km-admin-label-open', open);
        tooltip.update();
    }
    /*
     * 重なる札は畳む(印は残るので、押す・乗せるで読める。拡大すると出てくる)。部屋と建物の名前を先に置く。
     * 公開の地図の declutterLabels は札をずらすので使わない(編集では札の下の点を掴む)
     */
    const ADMIN_LABEL_ORDER = { facility: 0, room: 1, stairs: 2, entrance: 3 };
    let adminThinFrame = 0;
    function thinAdminLabels() {
        const items = [];
        adminMarkers.forEach((marker, id) => {
            const element = marker.getTooltip() && marker.getTooltip().getElement();
            if (!element || !element.isConnected || !element.classList.contains('km-admin-label')) return;
            const type = (graphData.nodes[id] || {}).type;
            if (type === 'road') return;
            items.push({ element, rank: ADMIN_LABEL_ORDER[type] ?? 4, box: element.getBoundingClientRect() });
        });
        items.sort((a, b) => a.rank - b.rank);
        const placed = [];
        items.forEach(({ element, box }) => {
            const hit = placed.some((p) => box.left < p.right && box.right > p.left && box.top < p.bottom && box.bottom > p.top);
            element.classList.toggle('km-admin-label-quiet', hit);
            if (!hit) placed.push(box);
        });
    }
    function scheduleThinAdminLabels() {
        window.cancelAnimationFrame(adminThinFrame);
        adminThinFrame = window.requestAnimationFrame(thinAdminLabels);
    }

    /** 選んでいる地点を入れ替える(地図編集だけが呼ぶ) */
    window.kmAdminSelect = function (ids) {
        const before = adminSelected;
        adminSelected = new Set(ids);
        before.forEach((id) => {
            if (!adminSelected.has(id) && adminMarkers.has(id)) setAdminTipOpen(adminMarkers.get(id), false);
        });
        adminSelected.forEach((id) => {
            if (adminMarkers.has(id)) setAdminTipOpen(adminMarkers.get(id), true);
        });
    };

    window.renderGlobalLabels = function() {
        if (window.isAdmin) {
            // 編集直後で graphData が変わっている可能性があるため、作り直す
            buildFloorIndex();
            clearFloorMarkers();
            adminMarkers.clear();
        }

        const groups = buildFloorMarkers(window.currentFloor);
        const zoom = window.map.getZoom();

        /*
         * 種類ごとに出し入れする(アプリの `visibleGeneralMapNodes` と同じ決め方)。
         *
         * **編集画面では間引かない。** 移動・編集・削除・結合で掴みたいマーカーが
         * そもそも存在しなくなる(管理画面のカードに収めた初期表示は zoom -1 で、
         * どの閾値も下回る)。閲覧側の挙動は変わらない。
         */
        const floor = String(window.currentFloor);
        /*
         * 建物の階(萩友会館など。校舎の図から切り離した小さな別の図)は、出し入れの倍率を「階の全体を収めた倍率」から数える
         * (2026-11-23、段 8-5。再検証 #12: 開いた直後は全体を収めた倍率が部屋の札を出す倍率(HIGH_SCALE)に届かず、
         * 部屋の札が 1 枚しか出なかった。食堂・売店などは拡大するまで出なかった)。全体を収めた倍率で部屋の札が出るだけ足す。
         * 重なる札は今までどおり間引く(declutterLabels)
         */
        const isBuildingFloor = (graphData.buildingFloors || []).some((f) => String(f.id) === floor);
        const visZoom = !window.isAdmin && isBuildingFloor && floorFitZoom !== null
            ? zoom + Math.max(0, mapStyle.zoomForScale(mapStyle.HIGH_SCALE) - floorFitZoom)
            : zoom;
        const wanted = [];
        Object.keys(groups).forEach(function (key) {
            // `event:<種類>` はイベント中のイベントの地点(buildFloorMarkers)。表示を始める倍率を無視して出す
            const isEvent = key.startsWith('event:');
            // <種類>@1 / <種類>@3 は地点ごとの表示の優先度の束(段 7。buildFloorMarkers)
            const [type, prio] = (isEvent ? key.slice(6) : key).split('@');
            const show = window.isAdmin
                || (isEvent ? mapStyle.eventVisible(tuning, type, zoom, floor)
                    : prio ? mapStyle.priorityVisible(tuning, type, visZoom, floor, Number(prio)) : mapStyle.isVisible(tuning, type, visZoom, floor));
            if (show) wanted.push(groups[key]);
        });

        /*
         * 屋外で拡大したときの建物名(2026-09-25)。**図形を消し、名前を薄く、押せなくする。**
         * 出し入れの顔ぶれは変わらない(建物名は出したまま)ので、**下の早期リターンより前で**
         * 切り替えること —— 後ろに置くと、閾値をまたいでも見た目が変わらない。
         * 見た目は styles.css の `.km-facility-faded`。
         */
        window.map.getContainer().classList.toggle(
            'km-facility-faded',
            !window.isAdmin && mapStyle.facilityFaded(tuning, zoom, floor)
        );

        /*
         * 出す顔ぶれが前回と同じなら何もしない。**ここが効く。** この関数は zoomend
         * にぶら下がっていて、拡大縮小のたびに呼ばれるが、実際に表示が変わるのは
         * 閾値(ZOOM_THRESHOLD)をまたいだ一瞬だけ。それ以外は素通りさせる。
         */
        const unchanged = wanted.length === activeMarkerGroups.length
            && wanted.every((group, i) => group === activeMarkerGroups[i]);
        if (unchanged) {
            if (window.kmSyncRouteEntrances) window.kmSyncRouteEntrances();
            return;
        }

        activeMarkerGroups.forEach(group => {
            if (!wanted.includes(group)) window.map.removeLayer(group);
        });
        wanted.forEach(group => {
            if (!window.map.hasLayer(group)) group.addTo(window.map);
        });
        activeMarkerGroups = wanted;
        if (window.kmSyncRouteEntrances) window.kmSyncRouteEntrances();
        // 地図へ載せ直した印は作り直されるので、案内中の「濃く出す」印を付け直す(下の markRouteNodes)
        if (window.kmReapplyRouteMarks) window.kmReapplyRouteMarks();
        // 描き直しても、選んでいる地点の札は開いたまま(段 53)
        if (window.isAdmin) {
            window.kmAdminSelect(Array.from(adminSelected));
            scheduleThinAdminLabels();
        }
    }


    /*
     * ---- イベントモードの重ね合わせ ----
     *
     * 通行止め(赤い破線と ✕)と臨時の地点(模擬店・受付など)を描く。
     *
     * **管理者だけでなく公開ページでも描く。** 通常のエッジは管理者にしか出していないが、
     * 「この廊下は通れません」は来場者にこそ要る情報で、出さないと
     * 経路が遠回りになった理由が伝わらない。
     */
    /**
     * 臨時の地点に出す名前と備考(2026-10-23、利用者の指示「名前はポスターに対応した名前、備考には説明」)。
     * 名前が企画の番号の一時地点で、その番号のポスターがあれば、ポスターの見出しと説明。無ければ地点の名前とメモ
     */
    function poiDisplay(poi) {
        const poster = (postersByNode.get('poi:' + poi.id) || [])[0];
        const number = /^[0-9A-Za-z][0-9A-Za-z_-]{0,15}$/.test(String(poi.name || '').trim()) ? String(poi.name).trim().toUpperCase() : null;
        return {
            name: poster ? poster.title : String(poi.name || ''),
            note: poster && poster.description ? poster.description : String(poi.note || ''),
            number: number,
        };
    }

    /**
     * 札の名前。**7 文字以上なら 6 文字 + …**(文字は見た目の 1 文字で数える。絵文字や合成文字を割らない)。
     * 半角(英数字・記号・半角カナ)は 0.5 文字と数える(2026-11-11。英語の名前「Building 1」〜「Building 7」が
     * どれも「Buildi…」になり、見分けられなかった。幅は全角 6 文字と同じ)
     */
    function shortPoiName(name) {
        const chars = Array.from(String(name || ''));
        const width = (ch) => (/^[\u0000-\u00ff\uff61-\uff9f]$/.test(ch) ? 0.5 : 1);
        if (chars.reduce((sum, ch) => sum + width(ch), 0) <= 6) return chars.join('');
        let used = 0;
        let out = '';
        for (const ch of chars) {
            if (used + width(ch) > 6) break;
            used += width(ch);
            out += ch;
        }
        return out.replace(/\s+$/, '') + '…';
    }
    window.kmShortPoiName = shortPoiName;

    /**
     * 札の HTML(2026-11-23、地図の検証・段 6)。**英語の名前は 6 文字で切らず、語の切れ目で 2 行まで折り返す**
     * (「Building 1」〜「Building 7」や「Multimedia Classroom」が「Buildi…」「Multim…」になり、読めなかった)。
     * 1 行は半角 16 文字まで・**3 行まで**(2026-11-23、段 8-6。再検証 #25: 14 文字・2 行では「Administration & Education…」
     * 「Advanced Course &…」と切れた)。4 行目にはみ出す分だけ「…」にする。日本語の名前は今までどおり shortPoiName。
     * english は「英語の名前に入れ替えた地点か」(i18n.js の swapNames が nameJa を残す)。**エスケープはここでする**
     */
    function labelNameHtml(name, english) {
        if (!english) return escapeHtml(shortPoiName(name));
        const max = 16;
        const maxLines = 3;
        const lines = [''];
        let cut = false;
        for (const word of String(name || '').trim().split(/\s+/)) {
            const line = lines[lines.length - 1];
            const joined = line === '' ? word : line + ' ' + word;
            if (joined.length <= max) { lines[lines.length - 1] = joined; continue; }
            if (lines.length === maxLines) { cut = true; break; }
            if (line === '') { lines[0] = word.slice(0, max); cut = word.length > max; if (cut) break; continue; }
            lines.push(word.length <= max ? word : word.slice(0, max));
            if (word.length > max) { cut = true; break; }
        }
        if (cut) lines[lines.length - 1] = lines[lines.length - 1].slice(0, max - 1).replace(/\s+$/, '') + '…';
        return lines.filter(l => l !== '').map(escapeHtml).join('<br>');
    }

    /** 臨時の地点が地図で何として振る舞うか(2026-10-23、利用者の指示「一時ノードは Room ノードのような動作。外は Facility」) */
    function poiNodeType(poi) {
        /*
         * いつも部屋(2026-10-23、利用者の判断「Outside の Facility は厳しい。Room みたいに」)。
         * 建物にしていた間は、外で拡大すると建物名と一緒に薄くなり、押せなくなっていた
         */
        return 'room';
    }

    /** 臨時の地点の吹き出し。部屋の詳細(nodeDetailHtml)と同じ形(種類は部屋・外は建物。模擬店などは「分類」に出す) */
    function poiDetailHtml(poi, shown) {
        const floorLabel = plainFloorLabel(poi.floor);
        const type = poiNodeType(poi);
        let rows = `<div class="km-detail-row"><span>分類</span><b>${escapeHtml(KM_POI_LABELS[poi.category] || KM_POI_LABELS.other)}</b></div>`;
        if (shown.number) {
            rows += `<div class="km-detail-row"><span>企画</span><b>${escapeHtml(shown.number)}</b></div>`;
        }
        if (shown.note) {
            rows += `<div class="km-detail-row"><span>備考</span><b>${escapeHtml(shown.note)}</b></div>`;
        }
        // ボタンは onclick を書かない(CSP)。data 属性 + 委譲で拾う。案内先(つなぎ先)が無ければ出さない
        const actions = poi.anchorNodeId && graphData.nodes[poi.anchorNodeId]
            ? `<div class="km-detail-actions">
                 <button class="popup-btn km-detail-route" data-km-pick="end" data-km-node="${escapeHtml(poi.anchorNodeId)}" data-km-poi="${Number(poi.id)}">目的地にする</button>
                 <button class="popup-btn secondary" data-km-pick="start" data-km-node="${escapeHtml(poi.anchorNodeId)}" data-km-poi="${Number(poi.id)}">ここから出発</button>
                 ${viaActive() ? `<button class="popup-btn secondary km-detail-via" data-km-pick="via" data-km-node="${escapeHtml(poi.anchorNodeId)}" data-km-poi="${Number(poi.id)}">経由地にする</button>` : ''}
                 <button type="button" class="popup-btn secondary km-detail-share" data-km-share="place" data-km-poi="${Number(poi.id)}">↗ 共有</button>
               </div>`
            : '<p class="km-detail-note">この地点はまだ道につながっていないので、案内できません。</p>';
        return `
            <div class="popup-content km-detail">
                <span class="popup-title">${escapeHtml(shown.name)}</span>
                <div class="km-detail-meta">
                    <span class="km-detail-chip km-chip-${escapeHtml(type)}">${escapeHtml(mapStyle.LABELS[type] || type)}</span>
                    <span class="km-detail-floor">${escapeHtml(floorLabel)}</span>
                </div>
                ${rows}
                ${stallSlotHtml('poi:' + poi.id)}
                ${scheduleListHtml('poi:' + poi.id)}
                ${posterListHtml('poi:' + poi.id)}
                ${actions}
            </div>
        `;
    }

    let doorLayers = [];

    /**
     * 扉の線(2026-12-06、段 33-6)。公開の地図データの doors(色分けの画像の入口の印から作った扉。lib/map-doors.php の km_map_doors_public)を、
     * 今の階の分だけ壁の上の短い茶の線で描く。押せない(地点や区画を押すのを邪魔しない)。名前のある扉と外へ出る扉は、
     * 出入口の地点としても出ている(札・検索・経路)。地図編集では doors が来ないので描かない
     */
    function renderDoorLines() {
        doorLayers.forEach(layer => window.map.removeLayer(layer));
        doorLayers = [];
        const floor = String(window.currentFloor);
        const style = mapStyle.DOOR;
        (Array.isArray(graphData.doors) ? graphData.doors : []).forEach((door) => {
            if (!door || String(door.floor) !== floor || !Array.isArray(door.line) || door.line.length !== 4) return;
            const [x1, y1, x2, y2] = door.line.map(Number);
            if (![x1, y1, x2, y2].every(Number.isFinite)) return;
            const latlngs = [[y1, x1], [y2, x2]];
            [[style.halo, style.haloWeight], [style.color, style.weight]].forEach(([color, weight]) => {
                doorLayers.push(L.polyline(latlngs, { color, weight, opacity: 1, lineCap: 'butt', interactive: false, renderer: doorRenderer }).addTo(window.map));
            });
        });
    }

    let eventLayers = [];

    function renderEventOverlay() {
        eventLayers.forEach(layer => window.map.removeLayer(layer));
        eventLayers = [];

        const floor = String(window.currentFloor);

        // --- 通行止めの経路 ---
        (edgesByFloor.get(floor) || []).forEach(({ n1, n2, closed, closureReason }) => {
            if (!closed) return;
            const line = L.polyline([[n1.y, n1.x], [n2.y, n2.x]], {
                color: '#dc2626', weight: 5, opacity: 0.85, dashArray: '10, 6',
            }).addTo(window.map);
            line.bindPopup(closureReason
                ? `<b>通行止め</b><br>${escapeHtml(closureReason)}`
                : '<b>通行止め</b>');
            eventLayers.push(line);

            const mid = L.circleMarker([(n1.y + n2.y) / 2, (n1.x + n2.x) / 2], {
                radius: 9, color: '#dc2626', weight: 2, fillColor: '#fff', fillOpacity: 1,
            }).addTo(window.map);
            mid.bindTooltip('✕', { permanent: true, direction: 'center', className: 'km-closure-mark' });
            mid.bindPopup(closureReason
                ? `<b>通行止め</b><br>${escapeHtml(closureReason)}`
                : '<b>通行止め</b>');
            eventLayers.push(mid);
        });

        // --- 立入禁止の地点 ---
        (nodesByFloor.get(floor) || []).forEach(([closedId, node]) => {
            if (!node.closed) return;
            const closedAt = displayPointOf(closedId, node);
            const marker = L.circleMarker([closedAt.y, closedAt.x], {
                radius: 12, color: '#dc2626', weight: 3, fillColor: '#fecaca', fillOpacity: 0.85,
            }).addTo(window.map);
            marker.bindPopup(
                `<b>${escapeHtml(displayNameFor(node))}</b><br>立入禁止`
                + (node.closureReason ? `<br>${escapeHtml(node.closureReason)}` : '')
            );
            eventLayers.push(marker);
        });

        /*
         * --- 臨時の地点(地図編集の画面だけ) ---
         * 公開の地図では部屋(外は建物)の地点と同じに描く(2026-10-23、利用者の指示。buildFloorMarkers の createPoiMarker)。
         * 編集画面は今までどおり印で描く(地点の札と取り違えないため)
         */
        if (!window.isAdmin) return;
        (graphData.eventPois || []).forEach(poi => {
            if (String(poi.floor) !== floor) return;
            const icon = KM_POI_ICONS[poi.category] || KM_POI_ICONS.other;
            const marker = L.marker([poi.y, poi.x], {
                icon: L.divIcon({
                    className: 'km-event-poi',
                    html: `<span class="km-event-poi-icon">${window.kmIconHtml(icon)}</span>`,
                    iconSize: [28, 28],
                    iconAnchor: [14, 14],
                }),
            }).addTo(window.map);

            // 部屋と同じ吹き出し(km-detail)にする(2026-10-23、利用者の指示)。名前はポスターの見出し・備考はポスターの説明
            const shown = poiDisplay(poi);
            marker.bindPopup(poiDetailHtml(poi, shown));
            // 地図の札は 7 文字以上なら縮める(部屋の札と同じ形)
            marker.bindTooltip(labelNameHtml(shown.name, Boolean(poi.nameJa) && shown.name === poi.name), {
                permanent: true,
                direction: 'top',
                // 札の margin-top は 0(段 8-1。styles.css)。今までの見た目(-14 と Leaflet の -6)のまま
                offset: [0, -20],
                className: 'km-label km-label-poi',
            });
            eventLayers.push(marker);
        });
    }

    /**
     * 線を引く。**アプリと同じ見せ方に揃えた**(2026-09-03)。
     *
     * それまでは管理者にしか出していなかった。アプリ側は来場者にも
     * 壁を実線で、通路の線は破線で描いている(`GeneralMapNodeRenderer` の
     * `shouldDrawGeneralMapLine` / `isWallLine`)。
     *
     * **道グラフは既定で伏せる。** 通路の点を繋いだ線を出すと、
     * 建物の形より線の網の方が目立ってしまう。表示調整で出せる。
     */
    function renderGlobalEdges() {
        if (window.isAdmin) buildFloorIndex(); // 編集直後で graphData が変わっている可能性があるため

        adminEdges.forEach(e => window.map.removeLayer(e));
        adminEdges = [];

        const showRoadGraph = window.isAdmin || tuning.roadGraph;
        const floorEdges = edgesByFloor.get(String(window.currentFloor)) || [];

        floorEdges.forEach(({ n1, n2, wall }) => {
            const touchesRoad = n1.type === 'road' || n2.type === 'road';
            if (touchesRoad && !showRoadGraph) return;
            /*
             * 壁の線を消せるようにした(2026-09-05、利用者の要望)。
             *
             * **経路には影響しない。** 壁は `dijkstra.js` が最初からグラフに載せて
             * いないので、ここで消しても通れるようにはならない ——
             * 消えるのは線だけで、案内が壁を抜けることはない。
             */
            if (wall && !tuning.wallLines) return;

            const color = (n1.type === 'stairs' || n2.type === 'stairs')
                ? mapStyle.color('stairs')
                : (wall ? mapStyle.color('wall') : '#94a3b8');

            const polyline = L.polyline([[n1.y, n1.x], [n2.y, n2.x]], {
                color: color,
                weight: wall ? 3 : 2,
                opacity: wall ? 0.85 : 0.5,
                // **壁は実線。**通れないものと通れるものを、線の引き方で分ける
                dashArray: wall ? null : '4, 4',
            }).addTo(window.map);
            adminEdges.push(polyline);

            if (tuning.distances && !wall) {
                /*
                 * 距離。**画素をそのまま出さない** —— 図面 1600px が何メートルかは
                 * 校正しないと分からない。いまは校正値を持っていないので、
                 * アプリと同じ「m」表記は出せる状態にない。**px と明示する。**
                 */
                const label = L.marker([(n1.y + n2.y) / 2, (n1.x + n2.x) / 2], {
                    icon: L.divIcon({
                        className: 'km-edge-distance',
                        html: escapeHtml(String(Math.round(Math.hypot(n2.x - n1.x, n2.y - n1.y))) + ' px'),
                        iconSize: [48, 14],
                        iconAnchor: [24, 7],
                    }),
                    interactive: false,
                    keyboard: false,
                }).addTo(window.map);
                adminEdges.push(label);
            }
        });

        // 見取り図から作った通路の網(段 25-2・段 27-1 で Release)。道のつながりを出しているときだけ、今の道の線と比べられるよう青の破線で重ねる
        if (showRoadGraph && autoRouteGraph && !window.isAdmin) {
            const floor = String(window.currentFloor);
            autoRouteGraph.edges.forEach((edge) => {
                if (!edge.autoPath) return;
                const a = autoRouteGraph.nodes[edge.source];
                const b = autoRouteGraph.nodes[edge.target];
                if (!a || !b || String(a.floor) !== floor || String(b.floor) !== floor) return;
                adminEdges.push(L.polyline([[a.y, a.x], [b.y, b.x]], {
                    color: '#2563eb', weight: 2, opacity: 0.8, dashArray: '6, 4', interactive: false, className: 'km-auto-path',
                }).addTo(window.map));
            });
        }

        /*
         * 通路の点(2026-11-24、段 20。Beta「通路の点を出して、出発地にできるようにする」。11-25 に「…目的地に…」、12-23 の段 66 に「…経由地に…」も)。
         * どれかが ON なら、いまの階の点だけを小さく描き、押すと詳しい情報に「通路(1F・…の近く)」と、ON にした物のボタンだけを出す
         * (roadStartHtml)。地図編集の画面では出さない(kmBeta)。経由地は「経由地を使う」も ON のときだけ(押しても何もできない点を出さない)
         */
        if (kmBeta('betaRoadStart') || kmBeta('betaRoadGoal') || roadViaOn()) {
            // 道ノード(残っている地図だけ)と、通路の網の本体の点(段 58。道ノードは段 28 で消した)
            const roadPoints = Object.keys(graphData.nodes).map((id) => [id, graphData.nodes[id]])
                .filter(([, node]) => node && node.type === 'road' && !node.hidden && String(node.floor) === String(window.currentFloor))
                .concat(autoPickPoints(autoRouteGraph, window.currentFloor));
            roadPoints.forEach(([id, node]) => {
                const dot = L.circleMarker([node.y, node.x], {
                    radius: 5, color: '#334155', weight: 2, fillColor: '#ffffff', fillOpacity: 1, className: 'km-road-start',
                }).addTo(window.map);
                dot.kmNodeId = id;
                // sheet(下の const)はこの関数より後ろで決まる。初めの描画でも止まらないよう window.KmSheet を見る
                if (window.KmSheet) {
                    dot.on('click', (e) => {
                        L.DomEvent.stopPropagation(e);
                        openPlaceSheet({ nodeId: id });
                    });
                } else {
                    dot.bindPopup(roadStartHtml(id, node));
                }
                adminEdges.push(dot);
            });
        }
    }

    /** 通路の点を経由地にできる状態か(段 66)。Beta と「経由地を使う」の両方が ON */
    function roadViaOn() {
        return kmBeta('betaRoadVia') && viaActive();
    }

    /**
     * 通路の点の詳しい情報(段 20)。呼び名と、Beta で ON にした物のボタンだけ(「目的地にする」は 11-25 から・「経由地にする」は段 66 から)。
     * 並びは場所の詳しい情報と同じ(目的地にする → ここから出発 → 経由地にする)
     */
    function roadStartHtml(id, node) {
        const canGoal = kmBeta('betaRoadGoal');
        const canStart = kmBeta('betaRoadStart');
        const canVia = roadViaOn();
        // できることを並べる(文は i18n.js の辞書と同じ組み合わせだけ)
        const uses = [canGoal ? 'ここまでの道順' : '', canStart ? 'ここから出発する道順' : '', canVia ? 'ここを通る道順' : ''].filter(Boolean);
        const note = uses.length > 1 ? `通路の点です。${uses.map((use) => use + 'も').join('、')}出せます。` : `通路の点です。${uses.join('')}を出せます。`;
        const goalBtn = canGoal ? `<button class="popup-btn km-detail-route" data-km-pick="end" data-km-node="${escapeHtml(id)}">目的地にする</button>` : '';
        const startBtn = canStart ? `<button class="popup-btn ${canGoal ? 'secondary' : 'km-detail-route'}" data-km-pick="start" data-km-node="${escapeHtml(id)}">ここから出発</button>` : '';
        const viaBtn = canVia ? `<button class="popup-btn ${canGoal || canStart ? 'secondary' : 'km-detail-route'} km-detail-via" data-km-pick="via" data-km-node="${escapeHtml(id)}">経由地にする</button>` : '';
        return `
            <div class="popup-content km-detail">
                <span class="popup-title">${escapeHtml(roadStartLabel(node))}</span>
                <p class="km-detail-note">${note}</p>
                <div class="km-detail-actions">
                    ${goalBtn}${startBtn}${viaBtn}
                </div>
            </div>`;
    }

    /*
     * ---- 建物平面図の重ね ----
     *
     * 屋外図の上に、建物の中の見取り図を小さく置く。
     * アプリは APK の中の画像で描いており(`MapOverlayRenderer.kt`)、
     * **Website には無かった** —— 同じ配置データを持っているのに描けていなかった。
     *
     * 画像は 600×600 で、配置は「中心 (x,y)・倍率・角度」。アプリと同じ置き方をする。
     */
    let buildingLayers = [];
    /** 屋外図の上で「建物 1F / 2F」を切り替える。null は全部出す。 */
    let buildingFloor = null;

    function buildingOverlaysForFloor() {
        const floor = String(window.currentFloor);
        const all = (graphData.buildings && graphData.buildings.items) || [];

        return all.filter(function (item) {
            if (String(item.floor) !== floor) return false;
            // 接尾辞の無い画像(平屋)は、どちらを選んでいても出す
            if (buildingFloor === null || item.buildingFloor === null) return true;
            return item.buildingFloor === buildingFloor;
        });
    }

    /*
     * **2026-09-24 から、屋外図の上には重ねない**(利用者の指示)。
     *
     * 平面図は「1 枚 = 1 つの階」になった(`lib/building-floors.php`)。同じ絵を
     * 屋外にも小さく重ねると、**同じ建物が 2 か所に出て、どちらを見ればよいのか分からない。**
     *
     * 配置のデータ(`km_map_overlays`)は消さずに残してある —— 戻したくなったら
     * この 1 行を外せば元どおり描く。
     */
    const KM_DRAW_BUILDING_OVERLAYS = false;

    function renderBuildingOverlays() {
        buildingLayers.forEach(layer => window.map.removeLayer(layer));
        buildingLayers = [];
        if (!KM_DRAW_BUILDING_OVERLAYS) return;

        buildingOverlaysForFloor().forEach(function (item) {
            // 画像の実寸 600px を倍率で伸ばし、中心を (x,y) に合わせる
            const half = (600 * (item.scale || 1)) / 2;
            const bounds = [[item.y - half, item.x - half], [item.y + half, item.x + half]];
            const layer = L.imageOverlay(
                '/api/floor-image.php?building=' + encodeURIComponent(item.imageKey),
                bounds,
                { opacity: item.opacity === undefined ? 1 : item.opacity, interactive: false }
            ).addTo(window.map);

            if (item.rotationDegrees) {
                /*
                 * 角度。**Leaflet は回転を知らない**ので、画像そのものに掛ける。
                 *
                 * **`transform` は使えない。** Leaflet は位置決めに
                 * `translate3d(...)` を入れており、上書きすると
                 * **回した絵が左上へ飛ぶ**(実際に飛んだ。検証で見つけた)。
                 * 足し算しようにも、Leaflet は動かすたびに書き直すので追いつかない。
                 *
                 * 独立した `rotate` プロパティを使う —— `transform` とは別枠で
                 * 合成されるので、Leaflet の位置決めと喧嘩しない。
                 * 対応していない古いブラウザでは**回らないだけ**で、位置は正しい。
                 *
                 * `style="…"` 属性は CSP に弾かれるが、**プロパティへの代入は
                 * 属性ではない**ので通る。
                 */
                const applyRotation = function () {
                    const el = layer.getElement();
                    if (el) {
                        el.style.rotate = item.rotationDegrees + 'deg';
                    }
                };
                layer.once('load', applyRotation);
                applyRotation();
            }

            buildingLayers.push(layer);
        });
    }

    /**
     * 「建物 1F / 2F」の切り替え。**置かれているときだけ出す。**
     *
     * アプリも、その階に平面図があるときにだけ出している(`MapScreen`)。
     * 常に出すと、押しても何も変わらないボタンが並ぶ。
     */
    let buildingSwitcher = null;

    function renderBuildingSwitcher() {
        const floor = String(window.currentFloor);
        // 重ね合わせをやめたので、切り替えるものが無い(上の KM_DRAW_BUILDING_OVERLAYS)
        const all = KM_DRAW_BUILDING_OVERLAYS
            ? ((graphData.buildings && graphData.buildings.items) || [])
            : [];
        const floors = [];
        all.forEach(function (item) {
            if (String(item.floor) === floor && item.buildingFloor !== null
                && floors.indexOf(item.buildingFloor) < 0) {
                floors.push(item.buildingFloor);
            }
        });
        floors.sort();

        if (buildingSwitcher) {
            buildingSwitcher.remove();
            buildingSwitcher = null;
        }
        if (floors.length < 2) {
            // 選ぶものが1つしか無いなら切り替えは要らない
            buildingFloor = null;
            return;
        }
        if (floors.indexOf(buildingFloor) < 0) {
            buildingFloor = floors[0];
        }

        buildingSwitcher = document.createElement('div');
        buildingSwitcher.className = 'km-building-switcher';
        floors.forEach(function (n) {
            const button = document.createElement('button');
            button.type = 'button';
            button.className = 'km-building-btn' + (n === buildingFloor ? ' active' : '');
            button.textContent = '建物 ' + n + 'F';
            button.addEventListener('click', function () {
                buildingFloor = n;
                renderBuildingSwitcher();
                renderBuildingOverlays();
            });
            buildingSwitcher.appendChild(button);
        });
        document.body.appendChild(buildingSwitcher);
    }

    // 地図編集ツールが、経路を追加・削除した直後に引き直すために呼ぶ。
    // (これまでモジュール内の関数だったので、外から再描画できなかった)
    window.renderGlobalEdges = renderGlobalEdges;
    // イベント編集モード(admin/assets/js/editor.js)も、重ね合わせを変えたら引き直す
    window.renderEventOverlay = renderEventOverlay;

    function changeFloor(floor) {
        if (String(floor) !== String(window.currentFloor)) testLog('floor', { floor: String(floor) });
        window.currentFloor = floor;
        floorBtns.forEach(b => b.classList.remove('active'));
        const activeBtn = document.querySelector(`.floor-btn[data-floor="${floor}"]`);
        if (activeBtn) activeBtn.classList.add('active');
        // 前の階について出していた案内を持ち越さない(この階も駄目なら出し直される)
        hideFloorNotice();
        /*
         * 階を選んだら一覧を畳む。用が済んだのに残ると、地図の右が隠れたままになる。
         * **地点の一覧や建物の切り替えから階が変わったときもここを通る** ——
         * 取っ手に出している階名も、この呼び出しで書き換わる。
         */
        setFloorNavCollapsed(true);
        if (floorImages[floor]) loadFloorImageDynamic(floor);
        // 階が変われば並びも変わる。出すラベルを取り直す(上の「ラベルの重なりをほどく」)
        if (window.kmDeclutterLabels) window.kmDeclutterLabels();
        // 経路が使う階のチップの「いまの階」を塗り直す(下の renderRouteFloors。宣言より前に呼ばれうるので window 経由)
        if (window.kmRenderRouteFloors) window.kmRenderRouteFloors();
        // 片方だけ決めた地点の仮の印は、その地点の階でだけ出す(検証 #29。下の placePendingPin)
        if (window.kmPlacePendingPin) window.kmPlacePendingPin();
        if (window.kmSyncSelectedPin) window.kmSyncSelectedPin();
        // 建物の階なら「建物名 の中・外へ戻る」の帯(検証 #6。下の renderBuildingBar)
        if (window.kmRenderBuildingBar) window.kmRenderBuildingBar();
        // 階が変わったことを知らせる(段 36-1。経路のデバッグの線を描き直す。Main/route-debug.js)
        window.dispatchEvent(new CustomEvent('km:floor', { detail: { floor: String(floor) } }));
    }

    /**
     * 経路の線。**太い赤の上に白の破線を重ねる**(アプリの `drawRouteLines` と同じ)。
     *
     * 1本の赤い破線だと、通行止めの赤い破線と見分けが付かない。
     * 地の色が濃い見取り図の上でも、白が乗ることで線が追える。
     *
     * 2本の線を1つの FeatureGroup にまとめて返す —— 呼ぶ側は
     * 「経路の線を1つ足した」として扱えばよく、消すときも1回で済む。
     */
    function drawRouteLine(latlngs) {
        const group = L.featureGroup().addTo(window.map);
        const run = { latlngs: latlngs, group: group };
        routeLineRuns.push(run);
        paintRouteRun(run);
        return group;
    }

    /*
     * ======== 線が地点や札に重なる所は透かす ========(2026-10-24、利用者の指示
     * 「ルート案内をしたときにルートの線が被っていたら、透明度を上げる(60〜80%)」)
     *
     * 経路の線は地点の印より上の層(pane kmRouteLine)に描くので、重なると地点が隠れて読めない。
     * 画面の座標で、いま出している地点の印と札の箱に**重なる区間だけ** 70% 透かす(Main/route-view.js の splitRouteByObstacles)。
     * 札の出し入れと位置は拡大・移動で変わるので、動き終わるたびに塗り直す(下の refreshRouteOverlap)。
     */
    const ROUTE_LINE_OPACITY = 0.9;
    const ROUTE_OVERLAP_OPACITY = 0.3;   // 70% 透かす
    const ROUTE_OVERLAP_PAD = 3;         // 線の太さ(7px)の半分。中心線が箱のふちを通るときも重なりとみなす
    let routeLineRuns = [];              // [{latlngs, group}] いま描いている経路の線(階ごとの切れ目ごと)

    // 矢印だけの経路(段 20。Beta)の矢じりの間隔(画面の px)
    const ROUTE_ARROW_SPACING = 80;
    function paintRouteRun(run) {
        run.group.clearLayers();
        /*
         * Beta(段 20): ハイコントラストは濃い赤で太く、重なりもあまり透かさない。
         * 矢印だけのときは白い破線を描かず(実線)、向きの矢じりを置く(下の paintRouteArrows)
         */
        const contrast = kmBeta('betaHighContrast');
        const arrows = kmBeta('betaArrows');
        routeOverlapPieces(run.latlngs).forEach((piece) => {
            const opacity = piece.overlap ? (contrast ? 0.6 : ROUTE_OVERLAP_OPACITY) : (contrast ? 1 : ROUTE_LINE_OPACITY);
            // 地点の点より前に描く。線そのものは押せなくする(下の点を押せるように)
            run.group.addLayer(L.polyline(piece.latlngs, {
                color: contrast ? '#991b1b' : '#ef4444', weight: contrast ? 9 : 7, opacity: opacity, pane: 'kmRouteLine', renderer: routeLineRenderer, interactive: false,
            }));
            if (!arrows) {
                run.group.addLayer(L.polyline(piece.latlngs, {
                    color: '#ffffff', weight: contrast ? 3 : 2.5, opacity: opacity, dashArray: '10, 10', pane: 'kmRouteLine', renderer: routeLineRenderer, interactive: false,
                }));
            }
        });
        if (arrows) paintRouteArrows(run, contrast);
    }

    /**
     * 矢印だけの経路の矢じり(段 20。Beta)。画面の座標で 80px ごとと終点に置く(route-view.js の routeArrowMarks)。
     * 拡大・移動のたびに塗り直す(refreshRouteOverlap が paintRouteRun を呼ぶ)。向きは要素の style.transform(CSP に掛からないプロパティ)
     */
    function paintRouteArrows(run, contrast) {
        const view = window.KmRouteView;
        if (!view || !view.routeArrowMarks || !window.map || run.latlngs.length < 2) return;
        const map = window.map;
        const points = run.latlngs.map((ll) => {
            const p = map.latLngToContainerPoint(ll);
            return { x: p.x, y: p.y };
        });
        view.routeArrowMarks(points, ROUTE_ARROW_SPACING).forEach((mark) => {
            const size = mark.end ? 30 : 20;
            const icon = L.divIcon({
                className: 'km-route-arrow' + (mark.end ? ' is-end' : '') + (contrast ? ' is-contrast' : ''),
                html: '<span class="km-route-arrow-head" aria-hidden="true"></span>',
                iconSize: [size, size],
                iconAnchor: [size / 2, size / 2],
            });
            const marker = L.marker(map.containerPointToLatLng([mark.x, mark.y]), {
                icon: icon, pane: 'kmRouteLine', interactive: false, keyboard: false,
            });
            run.group.addLayer(marker);
            const head = marker.getElement() ? marker.getElement().querySelector('.km-route-arrow-head') : null;
            if (head) head.style.transform = `rotate(${mark.angle}deg)`;
        });
    }

    /** 線を「重なる区間」と「重ならない区間」に分ける。分けられないとき(route-view.js が無い等)は 1 本のまま */
    function routeOverlapPieces(latlngs) {
        const view = window.KmRouteView;
        if (!view || !window.map || latlngs.length < 2) return [{ latlngs: latlngs, overlap: false }];
        const map = window.map;
        const points = latlngs.map((ll) => {
            const p = map.latLngToContainerPoint(ll);
            return { x: p.x, y: p.y };
        });
        return view.splitRouteByObstacles(points, routeObstacleRects(), ROUTE_OVERLAP_PAD).map((run) => ({
            overlap: run.overlap,
            latlngs: run.points.map((p) => map.containerPointToLatLng([p.x, p.y])),
        }));
    }

    /** いま出している地点の印と札の箱(地図の左上を原点にした画面の座標)。隠した札・大きさの無いものは数えない */
    function routeObstacleRects() {
        const container = window.map.getContainer();
        const origin = container.getBoundingClientRect();
        const rects = [];
        container.querySelectorAll('.leaflet-marker-pane .km-node, .leaflet-tooltip-pane .km-label').forEach((el) => {
            if (el.classList.contains('km-label-hidden')) return;
            const r = el.getBoundingClientRect();
            if (r.width === 0 || r.height === 0) return;
            rects.push({ left: r.left - origin.left, top: r.top - origin.top, right: r.right - origin.left, bottom: r.bottom - origin.top });
        });
        return rects;
    }

    /*
     * 拡大率が変わったら塗り直す。札の並べ直し(kmDeclutterLabels)が先に済むよう、少し待つ(並べ直しが書き終えたときにも塗り直す)。
     * **横へ動かしただけでは塗り直さない**(2026-10-30、振り返りのフェーズ 2)。線と札は同じだけ動くので重なる所は変わらない。
     * それまでは moveend のたびに全部の印と札の箱を測っていた
     */
    let routeOverlapTimer = null;
    function refreshRouteOverlap() {
        if (routeOverlapTimer) window.clearTimeout(routeOverlapTimer);
        routeOverlapTimer = window.setTimeout(() => {
            routeOverlapTimer = null;
            routeLineRuns.forEach(paintRouteRun);
        }, 250);
    }
    window.map.on('zoomend', refreshRouteOverlap);

    /*
     * ======== 曲がる所の目印・階段の上り下り・案内中は関係ない地点を薄く ========(2026-10-30、振り返りのフェーズ 3 の 3)
     *
     * 振り返り: 「どこで曲がるのか分からない」「階段を上るのか下りるのか」「案内中も地図がごちゃごちゃ」。
     * - 曲がる所: 角度の決まりはアプリと同じ(Main/route-view.js の routeTurns)。近くの名前のある地点を目印にして
     *   「講義室1を目印に右へ」を、その角に札で出す。案内の帯にも、次の曲がり角を出す
     * - 階段: 経路が通る階段に「▲ 2F へ上る」「▼ 1F へ下りる」「2F から到着」(アプリの StairGuide.kt と同じ)。
     *   上り口・下り口の向き(地図データの stairUpHeading / stairDownHeading。管理アプリで入れる)があれば矢印を向ける
     * - 拡大すると、階段に行ける階(▲上行き 2〜5F / ▼下行き 1F / エレベーターは ⇅)を出す(renderStairGuides)
     * - 案内中は、経路の地点と目印だけを濃く、ほかの地点と札を薄くする(body.km-route-active と .km-on-route。styles.css)
     */
    const KM_LANDMARK_TYPES = ['room', 'facility', 'entrance', 'stairs'];
    /** 目印を探す範囲(地図の座標。床の画像は横 1600。廊下 2〜3 本分) */
    const KM_LANDMARK_DISTANCE = 60;

    function computeRouteTurns(pathNodeIds) {
        const view = window.KmRouteView;
        if (!view || !view.routeTurns) return [];
        /*
         * 曲がる所は**地図に引く線と同じ点**で数える(2026-11-23、段 8-2。再検証 #33。route-view.js の routeLinePoints)。
         * 地点の元の座標で数えると、線は真っ直ぐ出ていくのに「管理・教育棟 階段で引き返す」と言っていた。
         * 曲がる所の番号(index)は経路の地点の番号に戻して返す(案内の帯・札は地点の番号で引く)
         */
        const base = routePathPoints(pathNodeIds);
        const expanded = [];
        (view.routeLinePoints ? view.routeLinePoints(base) : base.map((p) => [p])).forEach((pts, i) => {
            pts.forEach((p) => expanded.push({ id: base[i].id, x: p.x, y: p.y, floor: base[i].floor, src: i, stop: base[i].stop === true }));
        });
        const candidatesByFloor = new Map();
        // 出発地と目的地は目印にしない(2026-11-22、検証 #35。「目的地を目印に右へ」は、着く前に目的地の名前が出て紛らわしい)
        const endpoints = new Set([pathNodeIds[0], pathNodeIds[pathNodeIds.length - 1]]);
        const candidatesOn = (floor) => {
            if (!candidatesByFloor.has(floor)) {
                candidatesByFloor.set(floor, (nodesByFloor.get(floor) || [])
                    .filter(([id, n]) => !endpoints.has(id) && !n.hidden && KM_LANDMARK_TYPES.includes(String(n.type)) && String(n.alias || n.name || '').trim() !== '')
                    .map(([id, n]) => ({ id: id, name: n.alias || n.name, nameJa: n.nameJa || n.name, type: String(n.type), x: n.x, y: n.y, floor: floor })));
            }
            return candidatesByFloor.get(floor);
        };
        /*
         * 目印は、通り過ぎた経路の地点(降りたエレベーター・出てきた階段など)と、直前の曲がり角の目印を使わない
         * (段 8-2。再検証 #34「エレベーター 専攻科・教育棟を目印に右へ」「…を目印に左斜め前へ」と続けて同じものを目印にしていた)
         */
        let previousLandmark = null;
        /*
         * 今いる建物を目印にしない(2026-12-12、段 38-3。利用者の文書「Web版_実機確認」: 専攻科・教育棟の中で
         * 「専攻科・教育棟を目印に左へ」と出た)。屋内の階には建物の名前の札(facility)が各階にある。
         * 曲がる所を含む「同じ階を続けて通る区間」の地点が、その建物の地点(副題・名前。fitBuilding と同じ決まり)なら候補から外す。
         * 外の階は外さない(外から建物を目印にするのは役に立つ)
         */
        const insideRunOf = (i) => {
            const floor = String(base[i].floor);
            let from = i;
            let to = i;
            while (from > 0 && String(base[from - 1].floor) === floor) from -= 1;
            while (to < base.length - 1 && String(base[to + 1].floor) === floor) to += 1;
            return pathNodeIds.slice(from, to + 1).map((id) => graphData.nodes[id]).filter(Boolean);
        };
        return view.routeTurns(expanded).map((turn) => {
            const point = expanded[turn.index];
            const index = point.src;
            /*
             * 経路の地点は目印にしない。通り過ぎた所に加えて、これから向かう乗り継ぎ(階段・エレベーター・出入口)も
             * (段 38-3。「エレベーター 4号棟を目印に右へ」の先がそのエレベーター。目的地を外すのと同じ理由)
             */
            const exclude = new Set(pathNodeIds);
            if (previousLandmark) exclude.add(previousLandmark);
            if (String(point.floor) !== 'outside' && view.landmarkIsCurrentBuilding) {
                const run = insideRunOf(index);
                candidatesOn(point.floor).forEach((c) => {
                    if (c.type === 'facility' && view.landmarkIsCurrentBuilding(c.nameJa, run)) exclude.add(c.id);
                });
            }
            const landmark = view.turnLandmark(point, candidatesOn(point.floor), KM_LANDMARK_DISTANCE, exclude);
            previousLandmark = landmark ? landmark.id : null;
            return Object.assign({}, turn, {
                index: index,
                id: pathNodeIds[index],
                floor: point.floor,
                landmarkId: landmark ? landmark.id : null,
                // 札の 2 行目(段 37-4。Beta「経路を 1 手ずつ」で今の手に出す)
                landmarkName: landmark ? String(landmark.name || '') : '',
                phrase: view.turnPhrase(turn.turn, landmark ? landmark.name : ''),
                arrow: view.turnArrow(turn.turn),
            });
        });
    }

    /*
     * ======== 経路を 1 手ずつ ========(2026-12-11、段 37-4。Beta「経路を 1 手ずつ」。利用者の文書「Website UI 改善案」の案 7+1)
     *
     * 手 = 曲がる所・乗り継ぎ(階を移る・出入口)・到着を経路の順に並べたもの。道順の一覧と同じ並び・同じ文。
     * Beta が ON のとき:
     *   - 地図の曲がる所の札は、今の手だけ短い文(「↱ 右へ」と目印の名前)、ほかは手の番号の丸。丸を押すとその手へ
     *   - 帯の上に「‹ 前へ」「n/m と今の手の文」「次へ ›」。押すとその手の所へ寄せる(別の階ならその階を開く)
     *   - Beta「アプリと同じ画面」も ON なら帯は隠れる(前へ・次へも隠す)。札と、道順の一覧の行を押してその手へ移るのは効く
     * 帯の文・道順の一覧の文・アプリの文は今の turnPhrase のまま(route-view.js の turnShortText は札だけ)
     */
    function buildRouteMoves(path) {
        const view = window.KmRouteView;
        const moves = routeTurnList.map((turn) => ({ index: turn.index, floor: String(turn.floor), kind: 'turn', turn: turn, text: `${turn.arrow} ${turn.phrase}` }));
        routeSteps.forEach((step, k) => {
            const node = graphData.nodes[step.nodeId];
            if (!node) return;
            const at = typeof step.index === 'number' ? step.index : path.indexOf(step.nodeId);
            moves.push({
                index: at,
                floor: String(step.floor),
                kind: step.kind === 'goal' ? 'goal' : 'transfer',
                text: step.kind === 'goal' ? goalMoveText(node) : transferMoveText(step, routeSteps[k + 1]),
            });
        });
        // 経由地に着く手(段 49。F019: 道順に経由地の行が無く、どこで寄るのか分からなかった)
        if (view && view.viaArrivalText) {
            const floors = path.every((id) => graphData.nodes[id]) ? routeFloorsOf(path) : null;
            routeViaIndexes.forEach((at, n) => {
                const node = graphData.nodes[path[at]];
                if (!node) return;
                const stop = routeViaStops[n];
                moves.push({
                    index: at, floor: String(floors ? floors[at] : node.floor), kind: 'via',
                    text: view.viaArrivalText(n + 1, routeViaIndexes.length, stop && stop.label ? stop.label : routeNodeLabel(node)),
                });
            });
        }
        return view && view.orderRouteMoves ? view.orderRouteMoves(moves) : moves.sort((a, b) => a.index - b.index);
    }

    /*
     * 乗り継ぎの手の文(2026-12-12、段 38-3。N-3 の方面看板)。「▲ 階段 A から 3F へ(講義室1 方面)」。
     * 方面は次の区間で向かう所(次の乗り継ぎか目的地)。route-view.js の transferSignText
     */
    function transferMoveText(step, nextStep) {
        const view = window.KmRouteView;
        const node = graphData.nodes[step.nodeId];
        const nextNode = nextStep ? graphData.nodes[nextStep.nodeId] : null;
        const toward = nextNode ? (nextStep.kind === 'goal' ? goalLabel(nextNode) : routeNodeLabel(nextNode)) : '';
        if (!view || !view.transferSignText) return `${routeNodeLabel(node)}から ${floorLabelFor(step.nextFloor)} へ`;
        return view.transferSignText(step.floor, step.nextFloor, routeNodeLabel(node), floorLabelFor(step.nextFloor), toward);
    }
    /** 到着の手の文(段 38-3。N-4)。「🏁 講義室1に到着」 */
    function goalMoveText(node) {
        const view = window.KmRouteView;
        return view && view.arrivalText ? view.arrivalText(goalLabel(node)) : `${goalLabel(node)}に到着`;
    }

    /** 経路の index 番目の地点へ寄せる(階が違えばその階を開いてから)。道順の一覧の行と、前へ・次へが使う */
    function focusRoutePathIndex(index) {
        if (!currentRoutePath) return;
        const id = currentRoutePath[index];
        const node = graphData.nodes[id];
        if (!node) return;
        const floor = currentRoutePath.every((p) => graphData.nodes[p]) ? routeFloorsOf(currentRoutePath)[index] : String(node.floor);
        const go = () => {
            const at = displayPointOf(id, node);
            userMovedMap = true;
            const zoom = floorFitZoom !== null ? Math.max(window.map.getZoom(), floorFitZoom + 1) : window.map.getZoom();
            window.map.setView([at.y, at.x], zoom);
        };
        if (String(floor) !== String(window.currentFloor) && floorImages[floor]) {
            let done = false;
            const once = () => { if (!done) { done = true; go(); } };
            window.map.once('moveend', once);
            window.setTimeout(once, 700);
            changeFloor(String(floor));
        } else {
            go();
        }
    }

    /** 経路の index 番目の地点にある手を今の手にする(Beta が ON のときだけ。道順の一覧の行を押したとき) */
    function selectRouteMoveAt(index) {
        if (!kmBeta('betaRouteSteps')) return;
        const n = routeMoves.findIndex((move) => move.index === index);
        if (n < 0 || n === routeTurnIndex) return;
        routeTurnIndex = n;
        // 帯(前へ・次へ・残りの距離と時間)を書き直す。帯が出す km:route-render でアプリと同じ画面も書き直る(段 38-3)
        renderRouteBar();
        renderTurnPins();
    }

    /** n 番目の手へ移る(前へ・次へ・番号の丸)。その手の所へ寄せ、札と帯を書き直す */
    function goToRouteMove(n) {
        const view = window.KmRouteView;
        if (!currentRoutePath || routeMoves.length === 0) return;
        routeTurnIndex = view && view.stepMoveIndex ? view.stepMoveIndex(n, 0, routeMoves.length) : Math.max(0, Math.min(routeMoves.length - 1, n));
        // 帯(前へ・次へ・残りの距離と時間)を書き直す。帯が出す km:route-render でアプリと同じ画面も書き直る(段 38-3)
        renderRouteBar();
        // 別の階なら focusRoutePathIndex が階を開き、drawPath → drawRouteGuides が札を描き直す。同じ階ならここで描き直す
        renderTurnPins();
        focusRoutePathIndex(routeMoves[routeTurnIndex].index);
    }

    /**
     * 階を移ったら、今の手をその階の手に合わせる(区間の syncRouteStepToFloor と同じ決まり。
     * 同じ階が経路に 2 度出るときは、いまより後の手を先に選ぶ)。@returns {boolean} 変えたか
     */
    function syncRouteTurnToFloor() {
        if (!kmBeta('betaRouteSteps') || routeMoves.length === 0) return false;
        const floor = String(window.currentFloor);
        const now = routeMoves[Math.min(routeTurnIndex, routeMoves.length - 1)];
        if (now && String(now.floor) === floor) return false;
        let index = routeMoves.findIndex((move, i) => i > routeTurnIndex && String(move.floor) === floor);
        if (index < 0) index = routeMoves.findIndex((move) => String(move.floor) === floor);
        if (index < 0 || index === routeTurnIndex) return false;
        routeTurnIndex = index;
        return true;
    }

    /*
     * 地図の曲がる所の札。drawPath が消す currentMarkers とは別に持つ(手を移るたびに札だけ描き直す。drawPath は地図を動かす)。
     * Beta が OFF なら今までどおり、全部の曲がる所に「↱ 講義室1を目印に右へ」
     */
    // var にしておく(clearRoute が宣言より前に呼ばれても止まらない。fullNameMarkers と同じ)
    var turnPinMarkers = [];
    function clearTurnPins() {
        (turnPinMarkers || []).forEach((marker) => window.map.removeLayer(marker));
        turnPinMarkers = [];
    }
    /*
     * 着いたら(2026-12-12、段 38-3。N-4)。Beta「経路を 1 手ずつ」で今の手が到着なら、到着の吹き出しを「🏁 着きました」にする。
     * 吹き出しは drawPath が描き直すたびに「到着」に戻るので、札を描くたびに合わせる
     */
    function syncArrivedPin() {
        const arrived = currentRoutePath !== null && kmBeta('betaRouteSteps') && routeMoves.length > 0
            && routeMoves[Math.min(routeTurnIndex, routeMoves.length - 1)].kind === 'goal';
        window.map.getContainer().querySelectorAll('.route-pin.pin-end:not(.is-pending)').forEach((pin) => {
            pin.classList.toggle('is-arrived', arrived);
            const bubble = pin.querySelector('.pin-bubble');
            if (bubble) bubble.textContent = arrived ? '🏁 着きました' : '到着';
        });
    }

    function renderTurnPins() {
        clearTurnPins();
        if (!currentRoutePath) return;
        syncArrivedPin();
        const floor = String(window.currentFloor);
        const view = window.KmRouteView;
        if (!kmBeta('betaRouteSteps') || !view || !view.turnShortText) {
            routeTurnList.filter((turn) => turn.floor === floor).forEach((turn) => {
                const node = graphData.nodes[turn.id];
                if (!node) return;
                turnPinMarkers.push(guideMarker([node.y, node.x], 'km-turn-pin',
                    `<span class="km-pin-chip km-turn" title="${escapeHtml(turn.phrase)}"><b aria-hidden="true">${escapeHtml(turn.arrow)}</b><span class="km-guide-text">${escapeHtml(turn.phrase)}</span></span>`));
            });
            return;
        }
        routeMoves.forEach((move, n) => {
            if (move.kind !== 'turn' || String(move.floor) !== floor) return;
            const turn = move.turn;
            const node = graphData.nodes[turn.id];
            if (!node) return;
            if (n === routeTurnIndex) {
                const landmark = view.clipLandmarkName(turn.landmarkName, 10);
                turnPinMarkers.push(guideMarker([node.y, node.x], 'km-turn-pin is-current',
                    `<span class="km-pin-chip km-turn km-turn-step" title="${escapeHtml(turn.phrase)}"><span class="km-turn-step-main">${escapeHtml(view.turnShortText(turn.turn))}</span>`
                    + (landmark ? `<span class="km-turn-step-sub">${escapeHtml(landmark)}</span>` : '') + '</span>'));
                return;
            }
            // ほかの手は番号の丸。押すとその手へ(印は押せるようにする。丸の外は地図に通す)
            const marker = guideMarker([node.y, node.x], 'km-turn-pin km-turn-num',
                `<span class="km-pin-chip km-turn-dot" title="${escapeHtml(`${n + 1}. ${turn.phrase}`)}">${n + 1}</span>`, null, true);
            marker.on('click', () => goToRouteMove(n));
            turnPinMarkers.push(marker);
        });
    }
    window.addEventListener('km:beta-change', (event) => {
        if (!(event.detail && Array.isArray(event.detail.keys) && event.detail.keys.includes('betaRouteSteps'))) return;
        // 帯ごと書き直す(1 行目・残りの起点が変わる。アプリと同じ画面の前へ・次へも km:route-render で出し入れする。段 38-3)
        renderRouteBar();
        renderTurnPins();
    });

    /** 案内中に濃く出す地点(経路の地点と目印)。前に付けた印は外す */
    let routeMarkedIds = new Set();
    /*
     * 経路が通る出入口は、引いていても出す(2026-12-19、段 50)。出入口は少し寄ってから出すようにしたので、そのままだと
     * 案内に「出入り口から 外 へ」とあるのに印が無い。種類の束はそのままで、経路の分の印だけを直に地図へ載せる。
     * 表示調整で出入口を外した人には出さない(mapStyle.eventVisible = 表示を始める倍率だけを無視する)
     */
    const forcedEntrances = new Set();
    function syncRouteEntrances(ids) {
        const wanted = new Set();
        if (!window.isAdmin) {
            const floor = String(window.currentFloor);
            const tuning = mapStyle.load();
            const zoom = window.map.getZoom();
            (ids || routeMarkedIds).forEach((id) => {
                const node = graphData.nodes[id];
                const marker = node && node.type === 'entrance' && String(node.floor) === floor ? markersById.get(id) : null;
                if (marker && mapStyle.eventVisible(tuning, 'entrance', zoom, floor)) wanted.add(marker);
            });
        }
        forcedEntrances.forEach((marker) => {
            if (wanted.has(marker)) return;
            forcedEntrances.delete(marker);
            if (!activeMarkerGroups.some((group) => group.hasLayer(marker))) window.map.removeLayer(marker);
        });
        wanted.forEach((marker) => {
            if (window.map.hasLayer(marker)) return;
            marker.addTo(window.map);
            forcedEntrances.add(marker);
        });
    }
    window.kmSyncRouteEntrances = () => syncRouteEntrances();
    function markRouteNodes(ids) {
        syncRouteEntrances(ids);
        const apply = (id, on) => {
            // 'poi:<番号>' は一時地点の印(出発地・目的地に選んだとき)
            const marker = String(id).startsWith('poi:') ? poiMarkers.get(Number(String(id).slice(4))) : markersById.get(id);
            if (!marker) return;
            const icon = marker.getElement && marker.getElement();
            if (icon) icon.classList.toggle('km-on-route', on);
            const tip = marker.getTooltip && marker.getTooltip();
            const tipEl = tip && tip.getElement && tip.getElement();
            if (tipEl) tipEl.classList.toggle('km-on-route', on);
        };
        routeMarkedIds.forEach((id) => { if (!ids.has(id)) apply(id, false); });
        ids.forEach((id) => apply(id, true));
        routeMarkedIds = ids;
    }
    window.kmReapplyRouteMarks = () => { if (routeMarkedIds.size > 0) markRouteNodes(new Set(routeMarkedIds)); };

    /*
     * 階段の上り口・下り口の向き。入っていない階は、同じ階段のすぐ下の階の上り口から埋める(2026-11-07、利用者「1 階のみ指定すれば良い」。
     * Main/route-view.js の filledStairHeadings)。地図データは変わらないので、初めて使うときに 1 回だけ作る
     */
    let stairHeadings = null;
    function stairHeadingOf(id, kind) {
        if (kind !== 'up' && kind !== 'down') return null;
        if (!stairHeadings) {
            const view = window.KmRouteView;
            const stairs = Object.entries(graphData.nodes).filter(([, n]) => n.type === 'stairs').map(([nodeId, n]) => Object.assign({ id: nodeId }, n));
            stairHeadings = view && view.filledStairHeadings ? view.filledStairHeadings(stairs, Dijkstra.stairKey, Dijkstra.isElevator) : new Map();
        }
        const heading = stairHeadings.get(id);
        const value = heading ? heading[kind] : null;
        return typeof value === 'number' ? value : null;
    }

    /** 地図の上の札(divIcon)。向き(度)があれば ↑ の矢印をその向きへ回す(style 属性は CSP で効かないので CSSOM で入れる) */
    // interactive(段 37-4): Beta「経路を 1 手ずつ」の番号の丸だけ押せる(既定は押せない)
    function guideMarker(latlng, className, html, heading, interactive) {
        const marker = L.marker(latlng, {
            icon: L.divIcon({ className: 'km-guide-pin ' + className, html: html, iconSize: null }),
            pane: 'kmRoutePins',
            interactive: interactive === true,
            keyboard: interactive === true,
        }).addTo(window.map);
        const arrow = marker.getElement() && marker.getElement().querySelector('.km-guide-arrow');
        if (arrow) {
            if (typeof heading === 'number') arrow.style.setProperty('--km-heading', heading + 'deg');
            else arrow.remove();
        }
        return marker;
    }

    function drawRouteGuides(pathNodeIds) {
        renderStairGuides();   // 経路の階段の「行ける階」を外す
        renderHereMarker();    // 今いる場所から始まる経路なら、出発のピンと重ねない
        const view = window.KmRouteView;
        const floor = String(window.currentFloor);
        const onRoute = new Set();
        pathNodeIds.forEach((id) => {
            const node = graphData.nodes[id];
            if (node && node.type !== 'road' && String(node.floor) === floor) onRoute.add(id);
        });
        if (routeStartPoi !== null) onRoute.add('poi:' + routeStartPoi);
        if (routeEndPoi !== null) onRoute.add('poi:' + routeEndPoi);
        routeTurnList.filter((turn) => turn.floor === floor).forEach((turn) => {
            if (turn.landmarkId) onRoute.add(turn.landmarkId);
        });
        // 曲がる所の札(段 37-4 から renderTurnPins。Beta「経路を 1 手ずつ」で短い札と番号の丸になる)
        if (pathNodeIds === currentRoutePath) renderTurnPins();
        else clearTurnPins();
        if (view && view.routeStairMarks) {
            const pathNodes = pathNodeIds.map((id) => Object.assign({ id: id }, graphData.nodes[id]));
            view.routeStairMarks(pathNodes, floor, floorLabelFor, Dijkstra.isElevator).forEach((mark) => {
                const node = graphData.nodes[mark.id];
                if (!node) return;
                const heading = mark.arriving ? null : stairHeadingOf(mark.id, mark.goingUp === true ? 'up' : mark.goingUp === false ? 'down' : null);
                const tone = mark.arriving ? 'is-arriving' : mark.goingUp === true ? 'is-up' : mark.goingUp === false ? 'is-down' : '';
                currentMarkers.push(guideMarker([node.y, node.x], 'km-stair-pin ' + tone,
                    `<span class="km-pin-chip km-stair-mark"><span class="km-guide-arrow" aria-hidden="true">↑</span>${escapeHtml(mark.text)}</span>`,
                    typeof heading === 'number' ? heading : null));
            });
        }
        markRouteNodes(onRoute);
        showFullEndpointNames([pathNodeIds[0], pathNodeIds[pathNodeIds.length - 1]]);
        // 経路の印と札を置いたので、名前の札をよけ直す(検証 #8・#35。地図が動かないときは並べ直しが走らない)
        if (window.kmDeclutterLabels) window.requestAnimationFrame(() => window.kmDeclutterLabels());
    }

    /*
     * 案内中は、出発地と目的地の札を縮めずに出す(2026-11-22、検証 #35。「到着」の印の下で目的地の名前が「…」になっていた)。
     * 札は印をよけて置かれる(labelBlockedBoxes)。経路を消したら元の札へ戻す。var にしておく(clearRoute が先に呼ばれても止まらない)
     */
    var fullNameMarkers = [];
    function restoreEndpointNames() {
        (fullNameMarkers || []).forEach(([marker, before]) => { if (marker.getTooltip()) marker.setTooltipContent(before); });
        fullNameMarkers = [];
    }
    function showFullEndpointNames(ids) {
        restoreEndpointNames();
        if (window.isAdmin) return;
        ids.forEach((id) => {
            const marker = markersById.get(id);
            const node = graphData.nodes[id];
            const tip = marker && marker.getTooltip && marker.getTooltip();
            if (!tip || !node) return;
            const before = tip.getContent();
            const project = projectDisplayFor(id, node);
            const poster = typeof before === 'string' && before.startsWith('<span class="km-label-poster"') ? before.slice(0, before.indexOf('</span>') + 7) : '';
            marker.setTooltipContent(poster + escapeHtml(project ? project.name : displayNameFor(node)));
            fullNameMarkers.push([marker, before]);
        });
    }

    /** 拡大したときの、階段の行ける階(経路が無くても出す)。階・拡大率が変わるたびに描き直す */
    // アプリの STAIR_GUIDE_MIN_SCALE(StairGuide.kt)と同じ倍率で(端末の実の画素。段 8-1。それまでは zoom 0.5 = PC で 1.41 倍)
    const KM_STAIR_GUIDE_MIN_SCALE = 1.2;
    let stairGuideMarkers = [];
    let allStairs = null;
    /** 引いて見ているとき(階の全体から 1.5 段未満)は、曲がる所の札を矢印だけにする(札どうし・出発のピンと重なる) */
    const KM_GUIDE_TEXT_STEPS = 1.5;
    function renderStairGuides() {
        window.map.getContainer().classList.toggle('km-guides-compact', floorFitZoom !== null && window.map.getZoom() - floorFitZoom < KM_GUIDE_TEXT_STEPS);
        stairGuideMarkers.forEach((m) => window.map.removeLayer(m));
        stairGuideMarkers = [];
        const view = window.KmRouteView;
        if (window.isAdmin || !view || !view.stairReach || mapStyle.scaleForZoom(window.map.getZoom()) < KM_STAIR_GUIDE_MIN_SCALE) return;
        /*
         * 表示調整で消せる(2026-12-18、利用者「階段の上り下りの表示を非表示にできない」)。それまでは「出すもの」に項目が無く、
         * 「種類ごと」で階段を消しても、この札だけ残っていた。どちらかを OFF にすれば出さない。
         * 経路が通る階段の「▲ 2F へ上る」(drawRouteGuides)は案内そのものなので、ここでは消さない
         */
        if (tuning.stairGuides === false || !mapStyle.typeSetting(tuning, 'stairs').visible) return;
        /*
         * 案内中で、経路が階を変えないときは、ほかの階段の「行ける階」の札を出さない(2026-11-22、検証 #9。
         * 同じ階の中の案内なのに、階段の札が経路の札と並んで、どれを見ればよいか迷った)
         */
        if (currentRoutePath && currentRoutePath.length > 0) {
            const routeFloors = currentRoutePath.every((id) => graphData.nodes[id]) ? routeFloorsOf(currentRoutePath) : [];
            if (routeFloors.length > 0 && routeFloors.every((floor) => floor === routeFloors[0])) return;
        }
        if (!allStairs) allStairs = Object.entries(graphData.nodes).filter(([, n]) => n.type === 'stairs').map(([id, n]) => Object.assign({ id: id }, n));
        const floor = String(window.currentFloor);
        // 経路が通る階段は「▲ 2F へ上る」の札(drawRouteGuides)の方を出す。重ねない
        const routeIds = new Set(currentRoutePath || []);
        allStairs.filter((s) => String(s.floor) === floor && !s.hidden && !routeIds.has(s.id)).forEach((stair) => {
            const reach = view.stairReach(stair, allStairs, Dijkstra.stairKey, Dijkstra.isElevator);
            const here = view.floorNumber(stair.floor);
            if (!reach || here === null) return;
            view.stairReachLines(reach, here).forEach((line, index) => {
                const heading = stairHeadingOf(stair.id, line.kind);
                const marker = guideMarker([stair.y, stair.x], 'km-reach-pin is-' + line.kind + ' is-line-' + index,
                    `<span class="km-pin-chip km-reach"><span class="km-guide-arrow" aria-hidden="true">↑</span>${escapeHtml(line.text)}</span>`,
                    typeof heading === 'number' ? heading : null);
                stairGuideMarkers.push(marker);
            });
        });
    }
    window.map.on('zoomend', renderStairGuides);

    /*
     * 最初と最後の線の引き方(2026-11-22、検証 #34)。部屋の点から、いちばん近い通路の点へ斜めに線を引くと、
     * 通路を一度通り過ぎて戻るように見えた。部屋の点から通路の線へ下ろした足(垂線の足)を、その通路の点の代わりに使う。
     * 足が通路の線の内側に落ちるときだけ。返すのは「経路の何番目 → その点の代わりに引く [lat, lng] の並び」。
     *
     * 2026-11-23(本番で確かめて直した): 部屋が通路の端より先(斜め後ろ)にあると、足が線の外に落ちて置き換わらず、
     * 部屋の中を斜めに横切ったまま(1-3 専-303)。そのときは通路の線を部屋の横まで延ばした所で曲げる(L 字)。
     * 延ばすのは通路の 1 区間ぶんまで(遠い所で曲げると、通路の無い所に線が出る)
     */
    /*
     * 2026-11-23(段 8-2): 決め方は Main/route-view.js の routeLinePoints へ移した(曲がる所もその点で数える。computeRouteTurns)。
     * ここは [lat, lng] に直して、置き換える地点だけを返す(描かない地点は空の並び)
     */
    /**
     * [forDrawing] のときは、描く位置(部屋の真ん中があればそこ。段 24・段 26-2 から常に)で返す。
     * 曲がる所の数え方(computeRouteTurns)と距離は元の座標のまま(案内の文を変えない)
     */
    function routePathPoints(pathNodeIds, forDrawing) {
        // 経由地にした通路の点(段 66)には stop を付ける。線の引き直しで動かさず、そこでの折り返しを「引き返す」と言う(route-view.js)
        const viaAt = pathNodeIds === currentRoutePath ? routeViaIndexes : [];
        return pathNodeIds.map((id, i) => {
            const node = graphData.nodes[id];
            const at = forDrawing ? displayPointOf(id, node) : node;
            // 入れない場所(段 33-5。網の noEntry)は線を近い道で止める(route-view.js の routeLinePoints)
            return Object.assign({ id: id, x: at.x, y: at.y, floor: String(node.floor), type: String(node.type || '') },
                autoNoEntry.has(String(id)) ? { noEntry: true } : {},
                node.type === 'road' && viaAt.includes(i) ? { stop: true } : {});
        });
    }
    /**
     * 経路の地点ごとの「描く階」(段 8-2。建物の中の出入口で着いたとき、建物の点をその階として数える。route-view.js の routeNodeFloors)
     */
    function routeFloorsOf(pathNodeIds) {
        const view = window.KmRouteView;
        const points = routePathPoints(pathNodeIds);
        return view && view.routeNodeFloors ? view.routeNodeFloors(points) : points.map((p) => p.floor);
    }
    function routeEndLineOverrides(pathNodeIds) {
        const overrides = new Map();
        const view = window.KmRouteView;
        if (!view || !view.routeLinePoints) return overrides;
        view.routeLinePoints(routePathPoints(pathNodeIds, true)).forEach((pts, i) => {
            const node = graphData.nodes[pathNodeIds[i]];
            if (pts.length === 1 && pts[0].x === node.x && pts[0].y === node.y) return;
            overrides.set(i, pts.map((p) => [p.y, p.x]));
        });
        return overrides;
    }

    /** 経路を引いた直後に寄せるとき、階の全体から何段まで寄るか(検証 #32) */
    const KM_ROUTE_FIT_MAX_STEPS = 2.5;
    function drawPath(pathNodeIds) {
        clearPendingEndpoint();   // 片方だけのときの仮の印(検証 #29)
        // 階を移って描き直すときは、帯をその階の区間に合わせる(段 9-1。「位置の更新」の代わり)
        if (pathNodeIds === currentRoutePath && syncRouteStepToFloor()) renderRouteBar();
        // 今の手もその階の手に合わせる(段 37-4。Beta「経路を 1 手ずつ」)
        if (pathNodeIds === currentRoutePath && syncRouteTurnToFloor()) renderRouteBar();
        currentMarkers.forEach(m => window.map.removeLayer(m));
        currentMarkers = [];
        routeLineRuns = [];
        let currentFloorLatLngs = [];
        let pathBoundsGroup = new L.FeatureGroup();
        // この階で経路が始まる所(階を移ったとき、拡大率を保ったままここへ動かす)
        let firstOnFloor = null;
        const lineOverrides = routeEndLineOverrides(pathNodeIds);
        // 描かない建物の端の隣(出入口)。「出発」「到着」の印をそこへ立てるので、途中の印は付けない
        const lastIndex = pathNodeIds.length - 1;
        const pinnedNeighbors = new Set();
        if (lineOverrides.has(0) && lineOverrides.get(0).length === 0) pinnedNeighbors.add(1);
        if (lineOverrides.has(lastIndex) && lineOverrides.get(lastIndex).length === 0) pinnedNeighbors.add(lastIndex - 1);
        // 建物の中の出入口で着いたときは、建物の点をその階に数える(「到着」の印を中の出入口に立てる。段 8-2)
        const drawFloors = routeFloorsOf(pathNodeIds);
        const arrowsOnly = kmBeta('betaArrows');

        for (let i = 0; i < pathNodeIds.length; i++) {
            const id = pathNodeIds[i];
            const node = graphData.nodes[id];
            const isStart = (i === 0);
            const isEnd = (i === pathNodeIds.length - 1);
            // 経由地(段 9-3)。いま出している経路のときだけ印を立てる
            // 経由地が 2 つ以上なら印に番号(段 23-2。「経由 1」「経由 2」)
            const viaNo = pathNodeIds === currentRoutePath ? routeViaIndexes.indexOf(i) : -1;
            const isVia = !isStart && !isEnd && viaNo >= 0;

            if (drawFloors[i] === String(window.currentFloor)) {
                currentFloorLatLngs.push(...(lineOverrides.get(i) || [[node.y, node.x]]));
                /*
                 * 建物を出発地・目的地にして出入口まで案内するときは、建物の点を描かない(段 8-2。routeLinePoints が空を返す)。
                 * 「出発」「到着」の印は隣の出入口に立てる
                 */
                const skipped = lineOverrides.has(i) && lineOverrides.get(i).length === 0;
                const neighborId = skipped ? pathNodeIds[isStart ? i + 1 : i - 1] : null;
                const neighbor = neighborId !== null ? graphData.nodes[neighborId] : null;
                // 印は描く位置へ(段 24。部屋の真ん中があればそこ。段 26-2 から常に)
                const drawAt = displayPointOf(id, node);
                const neighborAt = neighbor ? displayPointOf(neighborId, neighbor) : null;
                const pinAt = neighborAt ? [neighborAt.y, neighborAt.x] : [drawAt.y, drawAt.x];
                if (!firstOnFloor) firstOnFloor = pinAt;

                // 出発・到着ピン、または中間地点の表示
                if (arrowsOnly) {
                    // Beta「矢印だけで経路を出す」(段 20): 出発・到着・経由の吹き出しと途中の丸を出さない(向きは線の矢じり)
                } else if (isStart || isEnd) {
                    const pinClass = isStart ? 'pin-start' : 'pin-end';
                    const pinText = isStart ? '出発' : '到着';
                    /*
                     * 大きくする(2026-10-30、高専祭の振り返り「高齢の方が目的地を見失う」)。到着は赤い面に白い字で、
                     * 指す点に脈打つ輪(km-dest-pulse)を付ける。吹き出しの高さが変わったら下の fitBounds の上の余白も直す
                     */
                    const pinIcon = L.divIcon({
                        className: `route-pin ${pinClass}`,
                        html: `<div class="pin-bubble">${pinText}</div><div class="pin-arrow"></div>${isEnd ? '<span class="km-dest-pulse" aria-hidden="true"></span>' : ''}`,
                        iconSize: [96, 56],
                        iconAnchor: [48, 56]
                    });
                    const marker = L.marker(pinAt, {
                        icon: pinIcon,
                        // 札より前の専用の層(上の kmRoutePins)。同じ層の中でも前へ
                        pane: 'kmRoutePins',
                        zIndexOffset: 2000,
                        interactive: false,
                        keyboard: false,
                    }).addTo(window.map);
                    currentMarkers.push(marker);
                    pathBoundsGroup.addLayer(marker);
                } else if (isVia) {
                    // 経由地の印(段 9-3)。出発(青い縁)・到着(赤い面)と取り違えないよう、緑の縁にする(styles.css の .pin-via)
                    const marker = L.marker([drawAt.y, drawAt.x], {
                        icon: L.divIcon({
                            className: 'route-pin pin-via',
                            html: `<div class="pin-bubble">${routeViaIndexes.length > 1 ? '経由 ' + (viaNo + 1) : '経由'}</div><div class="pin-arrow"></div>`,
                            iconSize: [96, 56],
                            iconAnchor: [48, 56],
                        }),
                        pane: 'kmRoutePins',
                        zIndexOffset: 1900,
                        interactive: false,
                        keyboard: false,
                    }).addTo(window.map);
                    currentMarkers.push(marker);
                    pathBoundsGroup.addLayer(marker);
                } else if (node.type !== 'road' && !pinnedNeighbors.has(i)) {
                    /*
                     * **名前は必ずエスケープする。** Leaflet のツールチップは文字列を
                     * innerHTML で入れる。ここだけ escapeHtml を通しておらず、地点名に
                     * 仕込んだ HTML が経路を引いた人の画面へ出る状態だった(2026-09-14 の診断)。
                     */
                    // 描き先は経路の線と同じ 1 画面ぶん広い SVG(段 37-6。既定の SVG だと画面の外から戻すまで丸だけ消えていた)
                    const marker = L.circleMarker([drawAt.y, drawAt.x], {
                        radius: 6, color: '#e11d48', fillColor: '#f43f5e', fillOpacity: 1, pane: 'kmRouteLine', renderer: routeLineRenderer,
                    }).bindTooltip(escapeHtml(node.alias || node.name)).addTo(window.map);
                    currentMarkers.push(marker);
                    pathBoundsGroup.addLayer(marker);
                }
            } else if (currentFloorLatLngs.length > 0) {
                const polyline = drawRouteLine(currentFloorLatLngs);
                currentMarkers.push(polyline);
                pathBoundsGroup.addLayer(polyline);
                currentFloorLatLngs = [];
            }
        }
        if (currentFloorLatLngs.length > 0) {
            const polyline = drawRouteLine(currentFloorLatLngs);
            currentMarkers.push(polyline);
            pathBoundsGroup.addLayer(polyline);
        }
        drawRouteGuides(pathNodeIds);
        /*
         * 寄せるのは**経路を引いた直後の 1 回だけ**(2026-10-23、利用者の指摘「別の階に行くと拡大率がリセットされて面倒」)。
         * 階を移ったあと(案内の帯・階のボタン)は拡大率をそのままにして、その階の経路の始まりへ動かすだけ。
         */
        if (routeFitPending && pathBoundsGroup.getLayers().length > 0) {
            routeFitPending = false;
            const fitFloor = String(window.currentFloor);
            const fitCurrent = pathNodeIds === currentRoutePath;
            const fitRoute = () => {
                // 待つ間に階を移った・経路を消した・引き直したなら、古い経路に寄せない
                if (String(window.currentFloor) !== fitFloor || (fitCurrent && pathNodeIds !== currentRoutePath)) return;
                /*
                 * **パネルと帯を避けて収める**(mapFitPadding は案内の帯も数える)。
                 * 以前は四方 50px 固定で、出発・到着のピンが下の操作やシートの裏に潜った。
                 */
                const padding = mapFitPadding();
                // 出発・到着の吹き出しは点の**上へ 56px** 伸びる。そのぶん上を空けないと検索の窓の裏に潜る
                // (背の低い画面では、上下の余白だけで地図が無くならないぶんに止める。段 49)
                /*
                 * スマホの下から出る引き出しは画面の半分ほどあり、mapFitPadding の 40% の頭打ちでは足りない。経路を引くと引き出しが開くので、
                 * 出発か到着の印がいつも裏に入っていた(写しで 4 組中 4 組)。地図が 96px 以上残るなら、引き出しの高さそのもので空ける
                 */
                const routeSheet = document.getElementById('km-sheet');
                if (window.innerWidth <= 768 && routeSheet && routeSheet.classList.contains('is-open')) {
                    const covered = routeSheet.offsetHeight + PANEL_GAP;
                    if (window.innerHeight - padding.paddingTopLeft.y - covered >= 96) padding.paddingBottomRight = L.point(padding.paddingBottomRight.x, Math.max(padding.paddingBottomRight.y, covered));
                }
                const pinRoom = window.innerHeight * 0.88 - padding.paddingTopLeft.y - padding.paddingBottomRight.y;
                // 吹き出しは点の左右へも 48px ずつ。左の端と右の階の列で切れないように空ける(狭い画面では、経路の幅が 120px 残るまで。段 79)
                const sideRoom = (window.innerWidth - padding.paddingTopLeft.x - padding.paddingBottomRight.x - 120) / 2;
                const pinSide = Math.round(Math.max(0, Math.min(36, sideRoom)));
                padding.paddingTopLeft = padding.paddingTopLeft.add([pinSide, Math.round(Math.max(0, Math.min(64, pinRoom)))]);
                padding.paddingBottomRight = padding.paddingBottomRight.add([pinSide, 0]);
                // 近すぎる経路で寄りすぎない(2026-11-22、検証 #32。隣の部屋への経路で、周りが何も見えないほど寄っていた)
                if (floorFitZoom !== null) padding.maxZoom = floorFitZoom + KM_ROUTE_FIT_MAX_STEPS;
                // 引き出しを閉じたときに収め直すため、収めた所を覚える(下の km:sheet)。動かさなければ moveend は来ないので、先に今の所で作る
                routeFit = { again: fitRoute, center: null };
                window.map.once('moveend', () => { if (routeFit) routeFit.center = window.map.getCenter(); });
                window.map.fitBounds(pathBoundsGroup.getBounds(), padding);
            };
            afterMapZoom(fitRoute);
        } else if (firstOnFloor) {
            window.map.setView(firstOnFloor, window.map.getZoom());
        }
    }


    /*
     * ポップアップのボタンを受ける委譲リスナー。
     *
     * ポップアップは**開くたびに作り直される**ので、ボタン1つずつに
     * addEventListener を付ける形にすると付け直しの管理が要る。地図コンテナで
     * まとめて受ければ、いつ作られたものでも拾える。
     */
    /*
     * 2026-10-23 から、公開の地図の詳細は左の引き出し(Main/km-sheet.js)に出る。**同じ口で受ける**
     * (引き出しにもこの関数を付ける。下の「場所の詳細・検索・共有」の節)
     */
    function handleDetailClick(event) {
        const enterButton = event.target.closest('[data-km-enter]');
        if (enterButton) {
            window.kmEnterBuilding(enterButton.dataset.kmEnter, enterButton.dataset.kmNode);
            return;
        }
        // ポスターの画像(地点の詳細)。大きく見る
        const posterButton = event.target.closest('[data-km-poster-view]');
        if (posterButton) {
            openPosterViewer(posterButton.dataset.kmPosterView, posterButton);
            return;
        }
        // ♡(ポスターのいいね)
        const likeButton = event.target.closest('[data-km-poster-like]');
        if (likeButton) {
            togglePosterLike(likeButton);
            return;
        }
        // ストリートビュー(2026-11-07、段 6。Main/panorama-viewer.js)
        const panoButton = event.target.closest('[data-km-pano]');
        if (panoButton) {
            const panoNode = graphData.nodes[panoButton.dataset.kmPano];
            if (panoNode && window.KmPanorama) {
                window.KmPanorama.open({ title: displayNameFor(panoNode), photos: panoNode.panoramas || [], returnFocus: panoButton });
            }
            return;
        }
        // 共有(場所)
        const shareButton = event.target.closest('[data-km-share]');
        if (shareButton) {
            sharePlace(shareButton);
            return;
        }
        const button = event.target.closest('[data-km-pick]');
        if (!button) return;
        window.setAsLocation(button.dataset.kmNode, button.dataset.kmPick, { poiId: button.dataset.kmPoi });
    }
    document.getElementById('map')?.addEventListener('click', handleDetailClick);

    /**
     * 建物の中(その階)へ移る。**入口の地点まで寄せてから開く** ——
     * 階だけ変えると、キャンパス全体の図のどこを見ればよいのか分からない。
     */
    window.kmEnterBuilding = function (floor, nodeId) {
        if (!floorImages[String(floor)]) return;
        const node = nodeId ? graphData.nodes[nodeId] : null;
        window.map.closePopup();
        changeFloor(String(floor));
        /*
         * **地点が無くても開く。** 建物の階(平面図 1 枚 = 1 つの階)は、中をこれから
         * 作るところでは地点が 0 件 —— そのときは図を出すだけにする。
         */
        if (!node) return;
        /*
         * 階の図は非同期に載る。**載ってから寄せる** —— 先に setView すると
         * 図が載ったときの収め直し(applyFit)で位置が戻ってしまう。
         */
        window.map.once('moveend', () => {
            const at = displayPointOf(nodeId, node);
            window.map.setView([at.y, at.x], Math.max(window.map.getZoom(), 1));
            const marker = markersById.get(nodeId);
            window.renderGlobalLabels();
            if (marker && window.map.hasLayer(marker)) marker.openPopup();
        });
    };

    /**
     * 出発地・目的地にする。`opts.poiId` は臨時の地点(一時ノード)の番号 —— そのときの nodeId はつなぎ先。
     * 両方そろえば経路を出す。片方だけなら詳細の下の経路の行で、もう片方を選んでもらう(2026-10-23。段 41 までは経路の欄を開いた)。
     */
    window.setAsLocation = function (nodeId, type, opts) {
        const node = graphData.nodes[nodeId];
        if (!node) return;
        const poiId = opts && opts.poiId !== undefined && opts.poiId !== null && opts.poiId !== '' ? Number(opts.poiId) : null;
        const poi = poiId !== null ? (graphData.eventPois || []).find(p => Number(p.id) === poiId) : null;
        /*
         * **口の側でも弾く。** `window.setAsLocation` は誰でも呼べる形で外に出ている。
         * ただし一時地点のつなぎ先は道・階段のことがある(取り込みが道を先に選ぶ)ので、一時地点のときは弾かない
         * —— ここで弾いていたのが「ボタンが反応しない」の原因だった(2026-10-23)
         */
        // Beta が ON なら通路の点も受ける(出発地 = 段 20 の isStartableNode・目的地 = 11-25 の isGoalableNode・経由地 = 段 66 の isViaableNode)
        if (poi ? String(poi.anchorNodeId) !== String(nodeId) : !(type === 'start' ? isStartableNode(node) : type === 'via' ? isViaableNode(node) : isGoalableNode(node))) return;
        const label = poi ? poiSearchLabel(poi) : (node.type === 'road' ? roadStartLabel(node) : getLabelForNode(nodeId, node));
        if (type === 'via') {
            // 経由地(段 9-3)。欄が出ていないとき(設定が OFF)は受けない
            if (!viaActive()) return;
            if (multiViaActive()) {
                // Beta「経由地を無制限に」(段 23-2): 一覧の最後に足し、欄は次の経由地のために空ける
                moveViaInputToList();
                routeVias.push({ id: nodeId, poi: poi ? Number(poi.id) : null, label: label });
                routeViaId = null;
                routeViaPoi = null;
                routeViaLabel = '';
                renderViaList();
            } else {
                routeViaId = nodeId;
                routeViaPoi = poi ? Number(poi.id) : null;
                routeViaLabel = label;
            }
            window.map.closePopup();
            if (routeStartId && routeEndId) {
                runRoute();
            } else {
                openRoutePanel(routeEndId ? 'start' : 'end');
            }
            return;
        }
        if (type === 'start') {
            routeStartId = nodeId;
            routeStartPoi = poi ? Number(poi.id) : null;
            routeStartLabel = label;
        } else {
            routeEndId = nodeId;
            routeEndPoi = poi ? Number(poi.id) : null;
            routeEndLabel = label;
            // 呼ぶ側が出発地をこのあと入れるとき(案内チャットの経路。opts.noTestStart)は入れない(2026-10-25)
            if (!routeStartId && !(opts && opts.noTestStart)) applyTestStart(nodeId);
        }
        // テスト用アカウントの記録(段 41 までは経路の欄の change で残していた)
        testLog('search', { field: type === 'start' ? 'start' : 'goal', text: label, node: nodeId });
        window.map.closePopup();
        if (routeStartId && routeEndId) {
            runRoute();
        } else {
            showPendingEndpoint(nodeId, type);
            openRoutePanel(type === 'start' ? 'end' : 'start');
        }
    };

    /*
     * 片方だけ決めたときの仮の印(2026-11-22、検証 #29)。決めた地点の階へ移り、そこに「出発」か「到着」のピンを置く
     * (それまでは何も起きないように見え、別の階の地点を選んだときはどこが選ばれたのか分からなかった)。
     * 印は経路を描いたとき・経路を消したときに外す。階を移ったら、その地点の階のときだけ出し直す
     */
    // var にしておく(clearRoute・drawPath がこの行より前に呼ばれても止まらないように。let だと宣言前の参照で止まる)
    var pendingEndpoint = null;
    var pendingEndpointPin = null;
    function removePendingPin() {
        if (pendingEndpointPin) window.map.removeLayer(pendingEndpointPin);
        pendingEndpointPin = null;
    }
    function clearPendingEndpoint() {
        pendingEndpoint = null;
        removePendingPin();
    }
    function placePendingPin() {
        removePendingPin();
        if (!pendingEndpoint || currentRoutePath) return;
        const node = graphData.nodes[pendingEndpoint.nodeId];
        if (!node || String(node.floor) !== String(window.currentFloor)) return;
        const isStart = pendingEndpoint.type === 'start';
        const pendingAt = displayPointOf(pendingEndpoint.nodeId, node);
        pendingEndpointPin = L.marker([pendingAt.y, pendingAt.x], {
            icon: L.divIcon({
                className: `route-pin ${isStart ? 'pin-start' : 'pin-end'} is-pending`,
                html: `<div class="pin-bubble">${isStart ? '出発' : '到着'}</div><div class="pin-arrow"></div>`,
                iconSize: [96, 56],
                iconAnchor: [48, 56],
            }),
            pane: 'kmRoutePins',
            zIndexOffset: 2000,
            interactive: false,
            keyboard: false,
        }).addTo(window.map);
    }
    window.kmPlacePendingPin = placePendingPin;
    function showPendingEndpoint(nodeId, type) {
        const node = graphData.nodes[nodeId];
        if (!node) return;
        pendingEndpoint = { nodeId: nodeId, type: type };
        const floor = String(node.floor);
        let done = false;
        const go = () => {
            if (done) return;
            done = true;
            userMovedMap = true;   // 階の図が載ったときの収め直しで戻さない
            /*
             * 印は**見えている範囲の真ん中より少し下**に置く(2026-11-23、段 8-4。再検証 U2: 幅 500px 以下では経路の欄が上いっぱいに出るので、
             * 地図の真ん中に置くと「出発」「到着」の印が欄の裏に入っていた)。見えている範囲は mapFitPadding(開いた経路の欄の下から)
             */
            const zoom = Math.max(window.map.getZoom(), 1);
            const padding = mapFitPadding();
            const size = window.map.getSize();
            const visibleX = (padding.paddingTopLeft.x + size.x - padding.paddingBottomRight.x) / 2;
            const visibleY = padding.paddingTopLeft.y + (size.y - padding.paddingTopLeft.y - padding.paddingBottomRight.y) * 0.6;
            const at = displayPointOf(nodeId, node);
            const center = window.map.project([at.y, at.x], zoom).add([size.x / 2 - visibleX, size.y / 2 - visibleY]);
            window.map.setView(window.map.unproject(center, zoom), zoom);
            placePendingPin();
        };
        /*
         * もう片方もすぐ決まるとき(最初の画面の「ここへの道順」・共有のリンク)は経路が引けるので、ここでは寄せない(段 79)。
         * 寄せる動きの途中に来た「経路を収める」指示は、Leaflet が捨ててしまう
         */
        window.setTimeout(() => {
            if (currentRoutePath || !pendingEndpoint || pendingEndpoint.nodeId !== nodeId || pendingEndpoint.type !== type) return;
            if (floor !== String(window.currentFloor) && floorImages[floor]) {
                window.map.once('moveend', go);
                window.setTimeout(go, 700);
                changeFloor(floor);
            } else {
                go();
            }
        }, 0);
    }

    /**
     * テスト用アカウント(展示の PC)は、出発地が空なら展示の場所を入れる(2026-10-25、利用者「テストユーザーのみ、
     * 出発点を Let's Play Densan に」)。地点は index.php の <meta name="km-test-start">(一般の人には出さない)。
     * 目的地と同じ所・地図に無い所・経路に使えない所なら入れない(いつもどおり出発地を選んでもらう)
     */
    function applyTestStart(endId) {
        // 現在地の QR で決めた「今いる場所」が先(下の hereNodeId)。無ければ展示の場所
        const meta = document.querySelector('meta[name="km-test-start"]');
        const startId = hereNodeId() || (meta ? meta.getAttribute('content') : '');
        const node = startId ? graphData.nodes[startId] : null;
        if (!node || startId === endId || !isRoutableNode(node)) return;
        routeStartId = startId;
        routeStartPoi = null;
        routeStartLabel = getLabelForNode(startId, node);
    }

    /*
     * ======== 今いる場所(現在地の QR)========(2026-10-30、振り返りのフェーズ 3 の 6)
     *
     * Website は現在地を測れない。校内に貼った QR(`/?here=<地点>`。管理画面「現在地の QR」で印刷)を読むと、その地点を
     * 「今いる場所」にする。**このタブの間だけ**覚える(sessionStorage。サーバーへは送らない。読めない環境ではこの画面の間だけ)。
     * 使う所: 経路の出発地が空のとき(applyTestStart)・最初の画面の「今いる場所から」・案内チャットの「現在地」(Main/guide-chat.js)。
     * (2026-11-23 まで「位置の更新」で選んだ地点も今いる場所にしていた。段 9-1 でその操作ごと外した)
     */
    const KM_HERE_KEY = 'km-here';
    let hereMemory = '';
    function hereNodeId() {
        let id = hereMemory;
        try {
            id = window.sessionStorage.getItem(KM_HERE_KEY) || hereMemory;
        } catch (e) {
            // 覚えられない環境。この画面の間だけ
        }
        const node = id ? graphData.nodes[id] : null;
        return node && !node.hidden && isRoutableNode(node) ? id : '';
    }
    function setHere(id) {
        const node = graphData.nodes[id];
        if (!node || node.hidden || !isRoutableNode(node)) return false;
        hereMemory = id;
        try {
            window.sessionStorage.setItem(KM_HERE_KEY, id);
        } catch (e) {
            // この画面の間だけ覚える
        }
        renderHereMarker();
        return true;
    }
    /** 最初の画面(Main/entry.js)・案内チャットが使う。無ければ null */
    window.kmHere = function () {
        const id = hereNodeId();
        if (!id) return null;
        const node = graphData.nodes[id];
        return { kind: 'node', id: id, name: routeNodeLabel(node), floor: String(node.floor), type: String(node.type), routable: true };
    };
    /**
     * 画面の中で読んだ「現在地の QR」の地点を今いる場所にする(2026-11-23、検証 #46。Main/entry.js のカメラ)。
     * `/?here=` で開き直したときと同じ setHere。出さない地点・通れない地点なら null
     */
    window.kmUseHere = function (id) {
        if (!setHere(String(id || ''))) return null;
        return window.kmHere();
    };

    let hereMarker = null;
    function renderHereMarker() {
        if (hereMarker) window.map.removeLayer(hereMarker);
        hereMarker = null;
        const id = hereNodeId();
        const node = id ? graphData.nodes[id] : null;
        // 経路が今いる場所から始まるなら、出発のピンがその印になる(重ねない)
        if (!node || String(node.floor) !== String(window.currentFloor) || (currentRoutePath && currentRoutePath[0] === id)) return;
        const hereAt = displayPointOf(id, node);
        hereMarker = guideMarker([hereAt.y, hereAt.x], 'km-here-pin', '<span class="km-pin-chip km-here">' + window.kmIconHtml('place') + ' 今いる場所</span>');
    }

    /** `/?here=` で開いたとき: 今いる場所にして、その階を開いて寄せる。出さない地点なら知らせる */
    let hereFromUrlDone = false;
    function hereFromUrl() {
        if (hereFromUrlDone) return;
        hereFromUrlDone = true;
        const meta = document.querySelector('meta[name="km-here"]');
        const id = meta ? meta.getAttribute('content') : '';
        if (!id) {
            renderHereMarker();
            return;
        }
        if (!setHere(id)) {
            showRoomNotice('この QR の場所は今は案内していません。地図から探してください。');
            return;
        }
        const node = graphData.nodes[id];
        let done = false;
        const center = () => {
            if (done) return;
            done = true;
            userMovedMap = true;
            const at = displayPointOf(id, node);
            window.map.setView([at.y, at.x], Math.max(window.map.getZoom(), 1));
            renderHereMarker();
        };
        if (String(node.floor) !== String(window.currentFloor) && floorImages[String(node.floor)]) {
            window.map.once('moveend', center);
            window.setTimeout(center, 700);
            changeFloor(String(node.floor));
        } else {
            center();
        }
    }

    /**
     * 出発地・目的地を空にする(2026-10-24。案内チャット Main/guide-chat.js が新しい経路を出す前に呼ぶ)。
     * 前の経路の端が残ったまま片方だけ入れると、その古い端で経路を引いてしまう
     */
    window.kmClearRouteEnds = function () {
        routeStartId = null;
        routeStartPoi = null;
        routeEndId = null;
        routeEndPoi = null;
        routeStartLabel = '';
        routeEndLabel = '';
        // 前の経由地も残さない(段 9-3。案内チャットの新しい経路が、知らない経由地を通らないように)
        clearVia();
    };

    /** 臨時の地点の札(検索の候補・経路の欄と同じ)。名前が番号ならポスターの見出し */
    function poiSearchLabel(poi) {
        const floorLabel = plainFloorLabel(poi.floor);
        return `[${floorLabel}] ${poiDisplay(poi).name}`;
    }

    /**
     * 階の呼び名。ボタンの文字(外 / 1F …)→ 建物の階の名前(図書館 1F …)→ 「nF」の順に探す。
     */
    function floorLabelFor(floor) {
        const key = String(floor);
        const btn = document.querySelector(`.floor-nav .floor-btn[data-floor="${key}"]`);
        if (btn) return btn.textContent.trim();
        return plainFloorLabel(key);
    }

    /** 目的地の呼び名。一時地点を選んだときは、つなぎ先(道)ではなく一時地点の名前(2026-10-23) */
    function goalLabel(node) {
        if (routeEndPoi !== null) {
            const poi = (graphData.eventPois || []).find(p => Number(p.id) === routeEndPoi);
            if (poi) return poiDisplay(poi).name;
        }
        // 通路の点を目的地にしたとき(段 66。それまでは「この地点に到着」)
        if (node && node.type === 'road' && !String(node.name || '').trim()) return roadStartLabel(node);
        return routeNodeLabel(node);
    }

    /** 案内の帯に出す地点の呼び名。**名前が無くても何のことか分かる言葉にする。** */
    function routeNodeLabel(node) {
        const name = String((node && node.name) || '').trim();
        if (name) return name;
        if (node && node.type === 'stairs') {
            return Dijkstra.isElevator(node) ? 'エレベーター' : '階段';
        }
        if (node && node.type === 'entrance') return '出入口';
        return 'この地点';
    }

    /**
     * 経路を「目指す所」の列にする(2026-09-25)。
     *
     * 目指す所は**階が変わる所(階段・エレベーター・出入口)と目的地だけ。**
     * 途中の部屋を全部並べていた頃は、案内が画面の半分を埋めていた。
     *
     * 階段で 1F → 2F → 3F と続けて上るときは、**1 つにまとめる**
     * (途中の 2F の踊り場で区間を区切らない)。
     *
     * @returns {{nodeId: string, floor: string, nextFloor?: string, kind: 'transfer'|'goal'}[]}
     */
    function buildRouteSteps(pathNodeIds) {
        const steps = [];
        // 階は「描く階」で数える(建物の中の出入口で着いたとき、外へ出る区間を作らない。段 8-2)
        const floors = pathNodeIds.every((id) => graphData.nodes[id]) ? routeFloorsOf(pathNodeIds)
            : pathNodeIds.map((id) => (graphData.nodes[id] ? String(graphData.nodes[id].floor) : ''));
        for (let i = 0; i < pathNodeIds.length - 1; i++) {
            const node = graphData.nodes[pathNodeIds[i]];
            const next = graphData.nodes[pathNodeIds[i + 1]];
            if (!node || !next || floors[i + 1] === floors[i]) continue;

            const prev = i > 0 ? graphData.nodes[pathNodeIds[i - 1]] : null;
            const last = steps[steps.length - 1];
            const arrivedByTransfer = prev && floors[i - 1] !== floors[i];
            if (last && last.kind === 'transfer' && arrivedByTransfer) {
                // 乗り継いだ先でそのまま次の階へ。行き先の階だけ書き換える
                last.nextFloor = floors[i + 1];
                continue;
            }
            steps.push({
                nodeId: pathNodeIds[i],
                floor: floors[i],
                nextFloor: floors[i + 1],
                kind: 'transfer',
                // 経路の中の位置(段 9-3。経由地で引き返すと同じ地点が 2 度出るので、id から探さない)
                index: i,
            });
        }
        const goalId = pathNodeIds[pathNodeIds.length - 1];
        if (goalId !== undefined && graphData.nodes[goalId]) {
            steps.push({ nodeId: goalId, floor: floors[pathNodeIds.length - 1], kind: 'goal', index: pathNodeIds.length - 1 });
        }
        return steps;
    }
    // 検査(src/scripts/js/)から呼ぶ
    window.kmBuildRouteSteps = buildRouteSteps;

    /*
     * ======== 経路が使う階をいつも見せる ========(2026-10-24、利用者の指示「ルートを設定したときに、使用する階を常時表示」)
     *
     * 「使う階 1F → 3F → 1F」のチップを並べる(押すとその階へ。いまの階は塗る。アプリと同じ画面では上の真ん中)。
     * 右の階の列でも、経路が通る階のボタンに印を付ける(.floor-btn.is-on-route)。
     * 階の並びは Main/route-view.js の routeFloorSequence(続けて同じ階は畳む。戻る階はもう一度出す)。
     */
    /*
     * 左下の操作の帯の高さを測って CSS へ渡す(styles.css の .km-route-dock が --km-action-bar-height の上に置く)。
     * スマホでは操作が 2 行に折り返すので、1 行ぶんの決め打ちでは案内の帯と階の列が操作に重なった(2026-10-24、実測)
     */
    const actionBarEl = document.getElementById('km-action-bar');
    if (actionBarEl && typeof ResizeObserver === 'function') {
        new ResizeObserver(() => {
            document.documentElement.style.setProperty('--km-action-bar-height', `${actionBarEl.offsetHeight}px`);
        }).observe(actionBarEl);
    }

    /*
     * 横に送れる列の「→」(2026-11-22、検証 #50・#52。スマホ幅でジャンルが 4 つしか見えず、残りがあると分からなかった。
     * 下の操作の列も 2 段で画面の 3 分の 1 を占めたので 1 行にして横に送る)。列の最後に右端へ貼り付く印(sticky)を置き、
     * 右にまだあるときだけ出す。押すと 8 割ぶん送る。読み上げとキーボードの順には入れない(列の中の物は Tab で辿れる)
     */
    function attachScrollHint(row) {
        if (!row) return;
        const hint = document.createElement('button');
        hint.type = 'button';
        hint.className = 'km-scroll-hint';
        hint.tabIndex = -1;
        hint.setAttribute('aria-hidden', 'true');
        hint.textContent = '→';
        hint.addEventListener('click', () => row.scrollBy({ left: Math.max(80, row.clientWidth * 0.8), behavior: 'smooth' }));
        const update = () => {
            const more = row.scrollWidth - row.clientWidth - row.scrollLeft > 4;
            hint.hidden = !more;
            // 右にまだあるときは、列の右端を「→」の手前で薄く消す(段 8-4。再検証 U10: 最後のボタンが「→」に切られて見えた。styles.css)。
            // 「→」から列の右端までの間(列の右の余白)は列ごとに違うので測って渡す
            row.classList.toggle('km-has-more', more);
            if (more) {
                const gap = Math.max(0, Math.round(row.getBoundingClientRect().right - hint.getBoundingClientRect().right));
                row.style.setProperty('--km-hint-right', gap + 'px');
            }
        };
        const keepLast = () => {
            if (row.lastElementChild !== hint) row.appendChild(hint);
            update();
        };
        keepLast();
        row.addEventListener('scroll', update, { passive: true });
        if (typeof MutationObserver === 'function') new MutationObserver(keepLast).observe(row, { childList: true });
        if (typeof ResizeObserver === 'function') new ResizeObserver(update).observe(row);
        window.addEventListener('resize', update);
    }

    attachScrollHint(actionBarEl);

    const routeFloorsEl = document.getElementById('km-route-floors');
    function renderRouteFloors(active) {
        const view = window.KmRouteView;
        const sequence = active && view && currentRoutePath
            ? view.routeFloorSequence(currentRoutePath.every((id) => graphData.nodes[id]) ? routeFloorsOf(currentRoutePath) : [])
            : [];
        const onRoute = new Set(sequence);
        document.querySelectorAll('.floor-nav .floor-btn[data-floor]').forEach((btn) => {
            btn.classList.toggle('is-on-route', onRoute.has(btn.dataset.floor));
        });
        const nav = document.getElementById('floor-nav');
        if (nav) nav.classList.toggle('has-route', sequence.length > 0);
        if (!routeFloorsEl) return;
        routeFloorsEl.hidden = sequence.length === 0;
        routeFloorsEl.replaceChildren();
        if (sequence.length === 0) return;
        const head = document.createElement('span');
        head.className = 'km-route-floors-head';
        head.textContent = '使う階';
        routeFloorsEl.appendChild(head);
        sequence.forEach((floor, index) => {
            if (index > 0) {
                const arrow = document.createElement('span');
                arrow.className = 'km-route-floors-arrow';
                arrow.setAttribute('aria-hidden', 'true');
                arrow.textContent = '→';
                routeFloorsEl.appendChild(arrow);
            }
            const chip = document.createElement('button');
            chip.type = 'button';
            chip.className = 'km-route-floor' + (String(floor) === String(window.currentFloor) ? ' is-current' : '');
            chip.textContent = floorLabelFor(floor);
            chip.title = `${floorLabelFor(floor)}を見る`;
            if (String(floor) === String(window.currentFloor)) chip.setAttribute('aria-current', 'true');
            chip.addEventListener('click', () => changeFloor(String(floor)));
            routeFloorsEl.appendChild(chip);
        });
    }
    window.kmRenderRouteFloors = () => renderRouteFloors(currentRoutePath !== null && routeSteps.length > 0);

    /*
     * 案内の文を組み立てて、経路の上のカード(Main/app-ui.js)へ渡す。段 41(2026-12-14)で通常の画面の帯(#km-route-bar)・
     * 帯の上の前へ・次へ(#km-route-steps)は外した。名前は呼ぶ側が多いので renderRouteBar のまま
     */
    function renderRouteBar() {
        const active = currentRoutePath !== null && routeSteps.length > 0;
        document.body.classList.toggle('km-route-active', active);
        renderRouteFloors(active);
        // アプリと同じ画面(Main/app-ui.js)が、詳細の下の経路の行・道順を書き直す合図
        window.dispatchEvent(new CustomEvent('km:route-render', { detail: { active: active } }));
        if (!active) {
            publishRouteCard(null);
            return;
        }

        const step = routeSteps[Math.min(routeStepIndex, routeSteps.length - 1)];
        const node = graphData.nodes[step.nodeId];
        /*
         * **出発地が乗り継ぎの地点**(階段やエレベーターを出発地にしたとき)。
         * 「階段に向かう」では、もう着いている所へ向かえと言うことになる。行き先の階を言う。
         */
        const standingThere = step.kind === 'transfer' && currentRoutePath && step.nodeId === currentRoutePath[0];
        const view = window.KmRouteView;
        const headText = standingThere
            ? (view && view.transferSignText
                ? view.transferSignText(step.floor, step.nextFloor, routeNodeLabel(node), floorLabelFor(step.nextFloor), '')
                : `${routeNodeLabel(node)}から ${floorLabelFor(step.nextFloor)} へ`)
            : `${step.kind === 'goal' ? goalLabel(node) : routeNodeLabel(node)}に向かう`;
        /*
         * 次の曲がり角(2026-10-30、振り返りのフェーズ 3 の 3)。**この区間の中**(前の区間の乗り継ぎの地点より後、
         * いま目指している所より前)の最初の曲がり角が「次」。曲がらずに着くなら出さない。
         * 段 9-1 から区間は見ている階で進むので、経路の頭から数えると前の区間の曲がり角まで入ってしまう
         */
        const stepIndexOf = (s) => (typeof s.index === 'number' ? s.index : (currentRoutePath ? currentRoutePath.indexOf(s.nodeId) : -1));
        const stepAt = stepIndexOf(step);
        const prevStep = routeStepIndex > 0 ? routeSteps[routeStepIndex - 1] : null;
        const legFrom = prevStep ? stepIndexOf(prevStep) : -1;
        const turnsBefore = routeTurnList.filter((turn) => turn.index > legFrom && (stepAt < 0 || turn.index < stepAt));
        // Beta「経路を 1 手ずつ」なら、今の手から先の最初の曲がる所(今の手が曲がる所ならそれ)。帯の前へ・次へと食い違わないように
        const stepping = kmBeta('betaRouteSteps') && routeMoves.length > 0;
        const moveAt = stepping ? routeMoves[Math.min(routeTurnIndex, routeMoves.length - 1)].index : -1;
        const nextTurn = turnsBefore.find((turn) => turn.index >= moveAt);
        /*
         * 1 行目は「次の動き」(2026-12-12、段 38-3。利用者の文書の W-3・N-1。カーナビと同じく、次にすることを大きく)。
         * 曲がる所があれば「↱ 講義室1を目印に右へ」、行き先(「○○に向かう」)は 2 行目の頭へ。曲がらずに着くなら今までどおり行き先
         */
        let headLine = nextTurn ? `${nextTurn.arrow} ${nextTurn.phrase}` : headText;
        const turnHint = nextTurn ? headText : '';
        // 1 手ずつで今の手が到着なら、1 行目は「🏁 ○○に到着」(段 38-3。N-4)
        const arrivedNow = stepping && routeMoves[Math.min(routeTurnIndex, routeMoves.length - 1)].kind === 'goal';
        if (arrivedNow) headLine = routeMoves[Math.min(routeTurnIndex, routeMoves.length - 1)].text;
        /*
         * 残りの距離と時間(段 38-3。N-2。「約 120 m・約 2 分」)。目的地までの長さ。Beta「経路を 1 手ずつ」なら今の手から、そうでなければこの区間の始まりから。
         * 長さは道順の一行(routeInfo の meters)と同じく地図の座標 ÷ 10(KM_ROUTE_PX_PER_M)。宣言より前に呼ばれうるので値を書く
         */
        const remainFrom = stepping ? moveAt : Math.max(legFrom, 0);
        const remain = routeRemainingText(remainFrom, 10);
        /*
         * 経路の上の案内のカード(2026-12-13、段 38-5。利用者「段1に入れる」。Main/app-ui.js)。段 41 で帯を外し、文はここで組み立ててカードにだけ渡す。1 手ずつなら今の手の文と前へ・次へ、そうでなければ次の曲がる所と残りだけ
         */
        const nowMove = stepping ? routeMoves[Math.min(routeTurnIndex, routeMoves.length - 1)] : null;
        publishRouteCard({
            stepping: stepping,
            index: stepping ? Math.min(routeTurnIndex, routeMoves.length - 1) : 0,
            count: stepping ? routeMoves.length : 0,
            arrived: arrivedNow,
            text: nowMove ? nowMove.text : headLine,
            sub: arrivedNow ? '' : [stepping ? '' : turnHint, remain ? `残り ${remain}` : ''].filter(Boolean).join(' · '),
        });
    }

    /** 案内のカードの中身を覚えて知らせる(段 38-5)。null は経路なし。app-ui.js は kmAppUiApi.cardInfo() と km:route-card で読む */
    // renderRouteBar は宣言より前に呼ばれうる(起動の早い所)ので let にしない(TDZ で落ちる)
    var routeCardState = null;
    function publishRouteCard(state) {
        routeCardState = state;
        window.dispatchEvent(new CustomEvent('km:route-card', { detail: { active: state !== null } }));
    }

    /** 経路の index 番目から終わりまでの「約 ○ m・約 ○ 分」(段 38-3)。地点が欠けていれば '' */
    function routeRemainingText(fromIndex, pxPerMeter) {
        const view = window.KmRouteView;
        const path = currentRoutePath;
        if (!view || !view.routeLengthFrom || !view.distanceTimeText || !path || !path.every((id) => graphData.nodes[id])) return '';
        const floors = routeFloorsOf(path);
        const points = path.map((id, i) => ({ x: Number(graphData.nodes[id].x), y: Number(graphData.nodes[id].y), floor: floors[i] }));
        return view.distanceTimeText(view.routeLengthFrom(points, fromIndex) / pxPerMeter);
    }

    /*
     * ======== 区間は見ている階で進む ========(2026-11-23、段 9-1。利用者の指示「位置の更新は手順が難しいので削除」)
     *
     * **Website は現在地を測れない。** それまでは「位置の更新」で今見えている部屋を選んでもらい、そこから引き直していた
     * (2026-09-25)。いまは、利用者が階を移って**その階を開いたら**(右の階の切り替え・帯の上の「使う階」)、
     * 帯をその階の区間に合わせる。同じ階が経路に 2 度出るとき(外 → 1F → 外)は、いまより後の区間を先に選ぶ。
     * 前の階へ戻れば、その階の最初の区間に戻る。経路に無い階では変えない。
     * @returns {boolean} 区間を変えたか
     */
    function syncRouteStepToFloor() {
        if (!currentRoutePath || routeSteps.length === 0) return false;
        const floor = String(window.currentFloor);
        const current = routeSteps[Math.min(routeStepIndex, routeSteps.length - 1)];
        if (current && String(current.floor) === floor) return false;
        let index = routeSteps.findIndex((s, i) => i > routeStepIndex && String(s.floor) === floor);
        if (index < 0) index = routeSteps.findIndex((s) => String(s.floor) === floor);
        if (index < 0 || index === routeStepIndex) return false;
        routeStepIndex = index;
        return true;
    }

    /*
     * ======== 場所の詳細・検索・共有(Google マップ風。2026-10-23、利用者の指示) ========
     *
     * 流れは「場所を検索(一致率順)→ 左の引き出しに場所の詳細 → 経路」。先生に「完成形は Google マップだね」と言われたので、
     * 動きを参考にした(見た目は写さない)。
     *
     * - 地点の詳細は地図の吹き出しではなく、左から出る引き出し(Main/km-sheet.js)に出す。押した点には輪を付ける
     * - 検索(Main/app-ui.js の窓・最初の画面)は一致率の順の候補(Main/search-rank.js。kmEntryApi)。候補のアイコンはその場所のポスター
     * - 「共有」は場所(?room= / ?poi=)と経路(?from=&to=)の URL。navigator.share が無ければリンクを写す
     */
    const sheet = window.KmSheet || null;
    window.map.createPane('kmSelect').style.zIndex = '640';
    let selectionRing = null;

    /*
     * 選んだ場所には大きな赤いピンと脈打つ輪(2026-10-30、高齢の方の声「どこを選んだか分からない」)。
     * それまでは青い輪(半径 15px)で、地点の印と見分けにくかった。ピンの先が場所を指す(iconAnchor は下の真ん中)
     */
    let selectionFloor = '';
    /** 選んだ場所のピンは、その場所の階でだけ出す(2026-12-19、段 50。別の階へ移っても同じ座標に残り、違う部屋を指していた) */
    function syncSelectedPin() {
        const icon = selectionRing && selectionRing.getElement();
        if (icon) icon.classList.toggle('is-other-floor', selectionFloor !== String(window.currentFloor));
    }
    window.kmSyncSelectedPin = syncSelectedPin;
    function markSelected(latlng, floor) {
        clearSelected();
        selectionFloor = String(floor);
        selectionRing = L.marker(latlng, {
            pane: 'kmSelect',
            interactive: false,
            keyboard: false,
            icon: L.divIcon({
                className: 'km-dest-pin',
                html: '<span class="km-dest-pulse" aria-hidden="true"></span><span class="km-dest-head" aria-hidden="true"></span>',
                iconSize: [44, 52],
                iconAnchor: [22, 48],
            }),
        }).addTo(window.map);
        syncSelectedPin();
        // 選んだ場所の札は隠さない(declutterLabels の keep)。重なりで隠れていたら出す
        // Beta「地図を動かしても札を動かさない」(段 26-2b)では、ほかの札は動かさず、選んだ札だけを出す
        if (kmBeta('betaFixedLabels')) showSelectedLabelOnly(latlng);
        else scheduleDeclutter(true);
    }
    function clearSelected() {
        if (!selectionRing) return;
        window.map.removeLayer(selectionRing);
        selectionRing = null;
        if (kmBeta('betaFixedLabels')) restoreSelectedLabel();
        else scheduleDeclutter(true);
    }

    /*
     * Beta「地図を動かしても札を動かさない」(2026-11-27、段 26-2b。利用者の答え「選んだ札だけ出す」)。
     * 選んだ場所の札が重なりで隠れていたら、その札だけを元の位置(ずらしなし)で出す。ほかの札は書き換えない。
     * 選びを外したら隠し直す。あいだに全部の並べ直し(拡大・縮小など)があれば、そちらの置き方が正なので触らない
     */
    let shownSelectedLabel = null;
    function showSelectedLabelOnly(latlng) {
        restoreSelectedLabel();
        let found = null;
        forEachPointMarker((marker) => {
            if (found || !marker.getLatLng || !marker.getLatLng().equals(latlng)) return;
            const tip = marker.getTooltip && marker.getTooltip();
            const el = tip && tip.getElement && tip.getElement();
            if (el && el.isConnected) found = el;
        });
        if (!found || !found.classList.contains('km-label-hidden')) return;
        clearLabelLayout(found);
        found.kmPlacementKey = 'shown-selected';
        shownSelectedLabel = { el: found, generation: declutterGeneration };
    }
    function restoreSelectedLabel() {
        const shown = shownSelectedLabel;
        shownSelectedLabel = null;
        if (!shown || !shown.el.isConnected || shown.generation !== declutterGeneration) return;
        clearLabelLayout(shown.el);
        writePlacement(shown.el, placementStyle(null));
    }

    /** 引き出しが隠している所を避けて、その点が見えるように動かす(拡大率は変えない) */
    function revealLatLng(latlng) {
        /*
         * mapFitPadding は 1 辺を画面の 40% で頭打ちにする(寄せの計算が壊れないように)。スマホの引き出しは 50% を超えるので、
         * ここでは引き出しの大きさそのもので「見えている所」を出し、点がその外ならその真ん中へ動かす
         */
        const sheetEl = document.getElementById('km-sheet');
        if (!sheetEl || !sheetEl.classList.contains('is-open')) return;
        const point = window.map.latLngToContainerPoint(latlng);
        const size = window.map.getSize();
        const top = mapFitPadding().paddingTopLeft.y;
        let dx = 0;
        let dy = 0;
        if (size.x > 768) {
            const left = sheetEl.offsetWidth + PANEL_GAP;
            if (point.x < left + 24 || point.x > size.x - 24) dx = point.x - (left + size.x) / 2;
        } else {
            const bottom = size.y - sheetEl.offsetHeight - PANEL_GAP;
            if (point.y > bottom - 24 || point.y < top) dy = point.y - (top + bottom) / 2;
        }
        if (dx !== 0 || dy !== 0) window.map.panBy([dx, dy]);
    }

    function floorText(floor) {
        return String(floor) === 'outside' ? '外' : floorLabelFor(floor);
    }

    /**
     * 場所の詳細を左の引き出しに出す。target は { nodeId } か { poiId }。
     * 引き出しが無いページ(地図編集)では false を返す(呼ぶ側が今までの吹き出しを使う)
     */
    function openPlaceSheet(target) {
        if (!sheet) return false;
        let html;
        let title;
        let latlng;
        let placeFloor;
        if (target.poiId !== undefined && target.poiId !== null) {
            const poi = (graphData.eventPois || []).find(p => Number(p.id) === Number(target.poiId));
            if (!poi) return false;
            const shown = poiDisplay(poi);
            html = poiDetailHtml(poi, shown);
            title = shown.name;
            latlng = [poi.y, poi.x];
            placeFloor = poi.floor;
            testLog('detail', { node: poi.anchorNodeId || '', text: 'poi:' + poi.id, floor: String(poi.floor) });
        } else {
            const id = target.nodeId;
            const node = graphData.nodes[id];
            if (!node) return false;
            const project = projectDisplayFor(id, node);
            // 通路の点(段 20。Beta)は呼び名と、ON にした物のボタン(目的地にする・ここから出発・経由地にする)だけ
            html = node.type === 'road' ? roadStartHtml(id, node) : nodeDetailHtml(id, node, String(node.type || 'room'));
            title = node.type === 'road' ? roadStartLabel(node) : (project ? project.name : displayNameFor(node));
            const at = displayPointOf(id, node);
            latlng = [at.y, at.x];
            placeFloor = node.floor;
            testLog('detail', { node: id, floor: String(window.currentFloor) });
        }
        const content = document.createElement('div');
        content.className = 'km-place';
        // 中身は nodeDetailHtml / poiDetailHtml(DB の値はそちらでエスケープ済み)
        content.innerHTML = html;
        /*
         * 自分のメモ(2026-11-24、段 20。Beta「場所に自分のメモを書く」。Main/room-memo.js)。この端末の中だけに残し、送らない。
         * 通路の点には付けない。OFF にしても書いたメモは消さない(出さないだけ)
         */
        if (kmBeta('betaMemo') && window.KmRoomMemo && !(target.nodeId && graphData.nodes[target.nodeId] && graphData.nodes[target.nodeId].type === 'road')) {
            window.KmRoomMemo.attach(content, target);
        }
        sheet.open({ key: 'place', title: title, content: content, onClose: clearSelected, focus: false });
        markSelected(latlng, placeFloor);
        // ポスターの ♡ の数と、この端末が押したか
        const likeIds = Array.from(content.querySelectorAll('[data-km-poster-like]')).map(b => Number(b.dataset.kmPosterLike));
        likeIds.forEach(posterId => {
            const poster = postersById.get(posterId);
            if (poster && !posterLikeState.has(posterId)) posterLikeState.set(posterId, { count: Number(poster.likes) || 0, liked: false });
        });
        paintLikes();
        refreshPosterLikes(likeIds);
        // 引き出しが出きって(0.3 秒)、寄せの動きも終わってから、隠れた所を避けて動かす
        window.setTimeout(() => revealLatLng(latlng), 550);
        if (target.nodeId) window.dispatchEvent(new CustomEvent('km:node-opened', { detail: { id: target.nodeId } }));
        return true;
    }
    window.kmOpenPlace = openPlaceSheet;

    /**
     * その場所へ移って詳細を開く(検索・一覧・予定・ポスターから)。階が違えばその階へ移ってから。
     * 拡大は「部屋が見えるところ」まで(小さいときだけ上げる)
     */
    function goToPlace(target) {
        let floor;
        let latlng;
        if (target.poiId !== undefined && target.poiId !== null) {
            const poi = (graphData.eventPois || []).find(p => Number(p.id) === Number(target.poiId));
            if (!poi) return;
            floor = String(poi.floor);
            latlng = [poi.y, poi.x];
        } else {
            const node = graphData.nodes[target.nodeId];
            if (!node) return;
            floor = String(node.floor);
            const at = displayPointOf(target.nodeId, node);
            latlng = [at.y, at.x];
            testLog('pick', { node: target.nodeId });
        }
        let done = false;
        const go = () => {
            if (done) return;
            done = true;
            userMovedMap = true;   // 階の図が載ったときの収め直しで戻さない
            const node = target.poiId == null ? graphData.nodes[target.nodeId] : null;
            /*
             * 建物の階(萩友会館など)は、部屋に寄せずに階の全体を収める(2026-11-23、本番で確かめて直した。検証 #6)。
             * 建物の図は 1 枚が小さく、部屋に寄せると白い床と壁の一部しか見えず、どこにいるのか分からなかった。
             * 引き出しを先に開いて、その幅も余白に数えてから収める(収めたあと、印が隠れていれば revealLatLng が動かす)
             */
            const inBuilding = (graphData.buildingFloors || []).some((f) => String(f.id) === floor);
            if (inBuilding && currentFloorBounds) {
                const opened = openPlaceSheet(target);
                applyFit(currentFloorBounds);
                window.renderGlobalLabels();
                if (!opened) {
                    const marker = target.poiId != null ? poiMarkers.get(Number(target.poiId)) : markersById.get(target.nodeId);
                    if (marker && window.map.hasLayer(marker)) marker.openPopup();
                }
                return;
            }
            if (!(node && node.type === 'facility' && fitBuilding(target.nodeId, node))) {
                /*
                 * 寄せる量は階の全体からの段数で決める(2026-11-22、検証 #6。拡大率 2 と決め打ちしていたので、小さな建物の図では
                 * 白い床しか見えないほど寄っていた)。全体から 1〜2.5 段の間。自分で寄せていればその拡大率(2.5 段まで)
                 */
                const zoom = floorFitZoom !== null
                    ? Math.min(Math.max(window.map.getZoom(), floorFitZoom + 1), floorFitZoom + KM_PLACE_MAX_STEPS)
                    : Math.max(window.map.getZoom(), 2);
                window.map.setView(latlng, zoom);
            }
            window.renderGlobalLabels();
            if (!openPlaceSheet(target)) {
                // 引き出しの無いページ: 今までどおり点の吹き出し
                const marker = target.poiId != null ? poiMarkers.get(Number(target.poiId)) : markersById.get(target.nodeId);
                if (marker && window.map.hasLayer(marker)) marker.openPopup();
            }
        };
        if (floor !== String(window.currentFloor) && floorImages[floor]) {
            window.map.once('moveend', go);
            window.setTimeout(go, 700);
            changeFloor(floor);
        } else {
            go();
        }
    }

    /*
     * 建物を選んだときは、建物が見える広さに収める(2026-11-22、検証 #43。「1号棟」を選ぶと廊下の 1 点まで寄り、
     * 建物名も形も見えなかった)。地図に建物の形のデータは無いので、建物の地点と、同じ階にあるその建物の地点
     * (名前が「1号棟 …」・副題が「1号棟」の出入口や部屋)を囲む範囲にする。1 点しか無ければ、階の全体から 1 段だけ寄る
     */
    const KM_BUILDING_FIT_MAX_STEPS = 2;
    /** 場所へ飛ぶとき、階の全体から何段まで寄るか(検証 #6) */
    const KM_PLACE_MAX_STEPS = 2.5;

    /*
     * 建物の階の上の帯(2026-11-22、検証 #6。萩友会館などの建物の階は校舎の図から切り離された別の図で、
     * 校内のどこにいるのか分からなかった)。建物の階を開いている間、「🏢 建物名 の中」と「外へ戻る」を出す。
     * 「外へ戻る」は屋外の図に戻り、その建物に寄せる(fitBuilding)。建物の地点は buildingFloorLinksFor で結ぶ
     */
    let buildingBar = null;
    let buildingOfFloor = null;
    function facilityForBuildingFloor(floor) {
        if (!buildingOfFloor) {
            buildingOfFloor = new Map();
            for (const [id, node] of Object.entries(graphData.nodes)) {
                if (node.type !== 'facility' || String(node.floor) !== 'outside') continue;
                buildingFloorLinksFor(node).forEach((link) => { if (!buildingOfFloor.has(link.floor)) buildingOfFloor.set(link.floor, id); });
            }
        }
        return buildingOfFloor.get(String(floor)) || null;
    }
    /** 同じ建物の平面図の階(手がかりの先頭が同じもの。lib/building-floors.php の並び = 下の階から)。図の無い階は外す */
    function buildingSiblingFloors(floor) {
        const all = graphData.buildingFloors || [];
        const own = all.find((f) => String(f.id) === floor);
        const word = own && Array.isArray(own.keywords) ? own.keywords[0] : '';
        if (!word) return [];
        return all.filter((f) => (f.keywords || [])[0] === word && floorImages[String(f.id)]).map((f) => String(f.id));
    }
    function renderBuildingBar() {
        if (window.isAdmin) return;
        const floor = String(window.currentFloor);
        const isBuilding = (graphData.buildingFloors || []).some((f) => String(f.id) === floor);
        const facilityId = isBuilding ? facilityForBuildingFloor(floor) : null;
        if (!isBuilding) {
            if (buildingBar) buildingBar.hidden = true;
            return;
        }
        if (!buildingBar) {
            buildingBar = document.createElement('div');
            buildingBar.className = 'km-building-bar glass-panel';
            buildingBar.setAttribute('role', 'status');
            (document.getElementById('ui-layer') || document.body).appendChild(buildingBar);
        }
        buildingBar.replaceChildren();
        const text = document.createElement('span');
        text.className = 'km-building-bar-text';
        const facility = facilityId ? graphData.nodes[facilityId] : null;
        window.kmIconText(text, 'apartment', `${plainFloorLabel(floor)} の中`);
        buildingBar.appendChild(text);
        /*
         * 同じ建物の階のボタン(2026-12-19、段 50。アプリの帯と同じ)。右の階の列は校舎の階(外・1F〜5F)だけなので、
         * 萩友会館 1F から 2F へは、一度外へ戻って建物を選び直すしかなかった。階が 1 つの建物では出さない
         */
        const siblings = buildingSiblingFloors(floor);
        if (siblings.length > 1) {
            const group = document.createElement('span');
            group.className = 'km-building-bar-floors';
            group.setAttribute('role', 'group');
            group.setAttribute('aria-label', 'この建物の階');
            siblings.forEach((id) => {
                const b = document.createElement('button');
                b.type = 'button';
                b.className = 'km-building-bar-floor' + (id === floor ? ' is-current' : '');
                const short = id.match(/_(\d+f)$/i);
                b.textContent = short ? short[1].toUpperCase() : plainFloorLabel(id);
                b.setAttribute('aria-label', `${plainFloorLabel(id)}を見る`);
                if (id === floor) b.setAttribute('aria-current', 'true');
                b.addEventListener('click', () => { if (id !== String(window.currentFloor)) changeFloor(id); });
                group.appendChild(b);
            });
            buildingBar.appendChild(group);
        }
        if (facility && floorImages.outside) {
            const back = document.createElement('button');
            back.type = 'button';
            back.className = 'km-building-bar-back';
            back.textContent = '外へ戻る';
            back.title = `${displayNameFor(facility)}の場所を外の地図で見る`;
            back.addEventListener('click', () => goToPlace({ nodeId: facilityId }));
            buildingBar.appendChild(back);
        }
        buildingBar.hidden = false;
    }
    window.kmRenderBuildingBar = renderBuildingBar;
    function fitBuilding(nodeId, node) {
        if (floorFitZoom === null) return false;
        // 副題・名前の頭は日本語なので、英語の画面でも日本語の名前で当てる(段 8-6)
        const name = String(node.nameJa || node.name || '').trim();
        const floor = String(node.floor);
        const points = [[node.y, node.x]];
        /*
         * 地点の設定で結んだ出入口(段 7-1 の entrances)も囲みに入れる(2026-11-23、段 8-5 を本番で確かめて直した。
         * 「1号棟」は名前・副題で結べる地点が 1 つも無く、下の「1 点だけ」の形で校内のほぼ全体まで引いていた)
         */
        (Array.isArray(node.entrances) ? node.entrances : []).forEach((entranceId) => {
            const entrance = graphData.nodes[entranceId];
            if (entrance && !entrance.hidden && String(entrance.floor) === floor) points.push([entrance.y, entrance.x]);
        });
        if (name !== '') {
            (nodesByFloor.get(floor) || []).forEach(([id, other]) => {
                if (id === nodeId || other.hidden || other.type === 'road' || other.type === 'wall' || other.type === 'wifi_router') return;
                const otherName = String(other.nameJa || other.name || '');
                if (String(other.subtitle || '').trim() === name || otherName.startsWith(name + ' ')) points.push([other.y, other.x]);
            });
        }
        if (points.length < 2) {
            window.map.setView([node.y, node.x], floorFitZoom + 1);
            return true;
        }
        /*
         * 地点(出入口・部屋)は建物の内側にあり、外壁はその外にある。囲みを広め(0.3)にし、上は建物名の札の分も空ける
         * (2026-11-23、段 8-5。再検証 #43: 0.15 では「1号棟」の北の端が上の検索欄の下で切れていた)
         */
        const padding = mapFitPadding();
        padding.paddingTopLeft = padding.paddingTopLeft.add([0, 40]);
        padding.maxZoom = floorFitZoom + KM_BUILDING_FIT_MAX_STEPS;
        window.map.fitBounds(L.latLngBounds(points).pad(0.3), padding);
        return true;
    }

    // 臨時の地点を開く(Main/event-schedule.js の「地図で見る」・ポスターの「地図で見る」)
    window.kmOpenPoi = function (id) { goToPlace({ poiId: Number(id) }); };
    // 履歴とブックマークの一覧から開く(Main/user-history.js)
    window.kmOpenNode = function (id) { if (graphData.nodes[id]) goToPlace({ nodeId: id }); };
    /** 一覧から選んだ地点へ寄せて、詳細を開く(カテゴリーの結果)。 */
    function openNodeFromList(node) {
        goToPlace({ nodeId: node.id });
    }

    /* ---------------- 検索の候補(一致率順) ---------------- */

    const rankApi = window.KmSearchRank || null;
    let searchItems = null;

    /**
     * 候補にするもの。地点(人が行く所)・臨時の地点。名前のほかに別名(ポスターの見出し・説明・部屋番号・分類・企画の番号)も引く。
     * 読み・別名(readings。2026-10-30、振り返りのフェーズ 4 の 1。管理画面「読み・別名」)も別名に入れる。
     * 企画の番号は numbers にも入れ、番号だけで打ったときに先頭へ出す(Main/search-rank.js)。**会期の間だけ**(2026-12-19)
     */
    function buildSearchItems() {
        const items = [];
        for (const [id, node] of Object.entries(graphData.nodes)) {
            if (node.hidden) continue;
            // 出入口は検索に出さない(2026-11-23、段 7。利用者の決定。地図の点と経路はそのまま。アプリも同じ)
            if (node.type === 'road' || node.type === 'wall' || node.type === 'wifi_router' || node.type === 'area' || node.type === 'entrance') continue;
            if (!String(node.name || '').trim()) continue;
            const project = projectDisplayFor(id, node);
            const posters = postersByNode.get(id) || [];
            const projectNumbers = graphData.event && Array.isArray(node.projects) ? node.projects : [];
            items.push({
                kind: 'node',
                id: id,
                floor: String(node.floor),
                name: project ? project.name : (node.alias || node.name),
                extras: [node.name, node.alias, node.title, node.subtitle, node.type2, mapStyle.LABELS[node.type]]
                    .concat(node.readings || [], projectNumbers, posters.map(p => p.title), posterSearchExtras(posters))
                    .filter(Boolean),
                numbers: projectNumbers,
                type: String(node.type || 'room'),
                routable: isRoutableNode(node),
                poster: posters[0] || null,
            });
        }
        (graphData.eventPois || []).forEach(poi => {
            const shown = poiDisplay(poi);
            const posters = postersByNode.get('poi:' + poi.id) || [];
            items.push({
                kind: 'poi',
                poiId: Number(poi.id),
                id: poi.anchorNodeId || '',
                floor: String(poi.floor),
                name: shown.name,
                extras: [poi.name, KM_POI_LABELS[poi.category] || '', poi.note || '']
                    .concat(poi.readings || [], posters.map(p => p.title), posterSearchExtras(posters)).filter(Boolean),
                // 名前が番号の一時地点(「21」)は番号でもある
                numbers: /^[0-9A-Za-z][0-9A-Za-z_-]{0,15}$/.test(String(poi.name || '').trim()) ? [String(poi.name).trim()] : [],
                type: poiNodeType(poi),
                routable: Boolean(poi.anchorNodeId && graphData.nodes[poi.anchorNodeId]),
                poster: posters[0] || null,
            });
        });
        return items;
    }

    /** ポスターの説明と読み(2026-10-30、振り返りのフェーズ 4 の 1「ポスターの説明も検索に入れる」) */
    function posterSearchExtras(posters) {
        const out = [];
        posters.forEach(p => {
            if (p.description) out.push(p.description);
            (p.readings || []).forEach(r => out.push(r));
        });
        return out;
    }

    /** 何も当たらなかったときの「もしかして」(2026-10-30、振り返りのフェーズ 4 の 2。AI を使わない)。無ければ null */
    function suggestCandidate(query, onlyRoutable, types) {
        if (!rankApi || typeof rankApi.suggest !== 'function') return null;
        if (!searchItems) searchItems = buildSearchItems();
        const pool = searchItems.filter(item => (!onlyRoutable || item.routable) && (!types || types.indexOf(item.type) >= 0));
        return rankApi.suggest(pool, query);
    }

    /*
     * 最初の画面(Main/entry.js。2026-10-30、振り返りのフェーズ 3 の 1)が使う口。地図の検索と同じ一致率・同じアイコン。
     * opts.types は種類で絞る(「部屋の名前から」は room だけ)。opts.onlyRoutable は出発地を選ぶとき
     */
    window.kmEntryApi = {
        search(query, opts) {
            const o = opts || {};
            if (!rankApi || String(query || '').trim() === '') return [];
            if (!searchItems) searchItems = buildSearchItems();
            const pool = searchItems.filter(item => (!o.onlyRoutable || item.routable) && (!o.types || o.types.indexOf(item.type) >= 0));
            // 同じ点の候補は、今いる場所(選んでいれば)か、開いている階に近い順(段 50)
            const here = window.kmHere();
            const at = here ? itemPoint(here) : null;
            return rankApi.rank(pool, String(query).trim(), {
                floor: at ? at.floor : String(window.currentFloor), at: at, pointOf: itemPoint, limit: o.limit || 12,
            });
        },
        /** 当たらないときの「もしかして」(1 件か null) */
        suggest(query, opts) {
            const o = opts || {};
            return String(query || '').trim() === '' ? null : suggestCandidate(String(query).trim(), !!o.onlyRoutable, o.types);
        },
        icon: candidateIcon,
        sub(item) {
            return [floorText(item.floor), item.kind === 'poi' ? '臨時' : (mapStyle.LABELS[item.type] || '')].filter(Boolean).join(' · ');
        },
        open(item) {
            if (item.kind === 'poi') goToPlace({ poiId: item.poiId });
            else goToPlace({ nodeId: item.id });
        },
        route(to, from) {
            window.setAsLocation(to.id, 'end', Object.assign(to.kind === 'poi' ? { poiId: to.poiId } : {}, { noTestStart: !!from }));
            if (from) window.setAsLocation(from.id, 'start', from.kind === 'poi' ? { poiId: from.poiId } : undefined);
        },
        /** 地点の id から、検索の候補と同じ形の 1 件(履歴・ブックマークから選ぶとき。段 43)。検索に出さない地点・地図に無い地点は null */
        item(id) {
            if (!searchItems) searchItems = buildSearchItems();
            return searchItems.find(item => item.kind === 'node' && item.id === id) || null;
        },
        /**
         * base(候補と同じ形の 1 件か kmHere の値)の近くの場所(段 43)。genreKey があればそのジャンルだけ。
         * { same: [{ item, meters }] 同じ階を近い順, other: [item] ほかの階(ジャンルを選んだときだけ) }。計算は Main/nearby.js
         */
        nearby(base, genreKey) {
            const at = itemPoint(base);
            if (!at || !window.KmNearby) return { same: [], other: [] };
            if (!searchItems) searchItems = buildSearchItems();
            let wanted = null;
            if (genreKey) {
                wanted = new Set();
                genreResults(genreKey).forEach(row => {
                    if (row.poiId !== undefined) wanted.add('poi:' + row.poiId);
                    else row.floors.forEach(f => wanted.add(f.id));
                });
            }
            const keyOf = item => (item.kind === 'poi' ? 'poi:' + item.poiId : item.id);
            const places = searchItems
                .filter(item => keyOf(item) !== keyOf(base) && (!wanted || wanted.has(keyOf(item))))
                .map(item => Object.assign({ item: item, name: item.name }, itemPoint(item)))
                .filter(place => place.floor !== undefined);
            const found = window.KmNearby.rank(places, at, {
                floorOrder: rankApi && rankApi.floorOrder ? rankApi.floorOrder : undefined, otherLimit: wanted ? 10 : 0,
            });
            return {
                same: found.same.map(row => ({ item: row.place.item, meters: row.meters })),
                other: found.other.map(place => place.item),
            };
        },
    };

    /** 候補の 1 件の、図の上の位置。臨時の地点は自分の位置、地点は地点の位置。無ければ null */
    function itemPoint(item) {
        if (!item) return null;
        const spot = item.kind === 'poi'
            ? (graphData.eventPois || []).find(poi => Number(poi.id) === Number(item.poiId))
            : graphData.nodes[item.id];
        return spot ? { floor: String(spot.floor), x: Number(spot.x), y: Number(spot.y) } : null;
    }

    /** 候補のアイコン。ポスターがあればその画像、無ければ種類の色と形(地図の点と同じ) */
    function candidateIcon(item) {
        const box = document.createElement('span');
        box.className = 'km-result-icon';
        if (item.poster && item.poster.imageUrl) {
            const img = document.createElement('img');
            // 小さなアイコンなので縮小版(2026-10-30。lib/image-thumb.php)
            img.src = item.poster.thumbUrl || item.poster.imageUrl;
            img.alt = '';
            img.loading = 'lazy';
            img.decoding = 'async';
            box.classList.add('has-poster');
            box.appendChild(img);
        } else {
            // nodeIconHtml は地図の点と同じ SVG(色と形は表示調整の種類の設定)。名前は入らない
            box.innerHTML = nodeIconHtml({ name: item.name }, item.type);
        }
        return box;
    }

    /* ---------------- 種類でまとめて探す(チップ) ---------------- */

    /*
     * ======== ジャンル(大 → 小) ========(2026-10-30、振り返りのフェーズ 3 の 2)
     *
     * 振り返り: 「トイレの一時地点が 🚻 に出ない」「食べる所・休める所を探したい」。それまでのチップは地点(恒久)だけを見て、
     * 一時地点(模擬店・救護・臨時のトイレ)を拾っていなかった。
     * 大きなジャンルごとに、入る一時地点の種類(poi)・地点の種類(types)・名前の言葉(pattern)・企画の地点(projects)を決める。
     * 結果は小さい分類(一時地点の種類・地点の種類)ごとに見出しを付けて並べる(大 → 小)。
     * 当てはまる所が 1 つも無いジャンルはチップを出さない(会期の外に「食べる・飲む」が空で並ばないように)。
     * 最初の画面(Main/entry.js)の「ジャンルから」は、出ているチップをそのまま並べる。
     */
    /*
     * 2026-11-22(検証 #3・#23・#24・#39〜#42)の直し:
     *   - 言葉は**部屋そのものの名前**(題 title。無ければ名前から後ろの建物名を外したもの)で当てる。地点の名前は
     *     「女WC 萩友会館（食堂・保健室）」のように建物名が付くので、建物名の「食堂」「保健室」で萩友会館の部屋が全部入っていた。
     *     題は英語の表示でも日本語のまま残る(i18n.js の swapNames は name だけ替える)ので、英語でも同じ中身になる
     *   - nameTypes: 言葉で当てるのはこの種類の地点だけ(食べる・休む・受付は部屋だけ。階段や出入口の名前に建物名の「食堂」が入る)
     *   - requireName: 種類が合い、**かつ**言葉が当たるものだけ(「教室」にサーバー室・メールボックスが入っていた)
     *   - 企画の地点(projects)は会期の間だけ(会期の外に「見る(展示)」にふだんの教室が並んでいた)
     *   - groupBy: 同じ階段(transferGroupId)・同じ建物(名前)を 1 行にまとめ、階は行の中で選ぶ
     * アプリの EntryGenres.kt も同じ決まりにそろえる(段 6 でアプリを組み立てるとき)
     */
    const KM_WC_PATTERN = /WC|トイレ|便所|お手洗い|restroom|toilet|lavatory/i;
    const KM_GENRES = {
        WC: { poi: ['toilet'], pattern: KM_WC_PATTERN, label: 'トイレ' },
        food: { poi: ['food'], pattern: /食堂|売店|カフェ|喫茶|模擬店|自販機|自動販売/, nameTypes: ['room'], exclude: KM_WC_PATTERN, label: '食堂・売店' },
        exhibit: { poi: ['exhibit'], projects: true },
        experience: { poi: ['experience'], pattern: /体験|ワークショップ/, nameTypes: ['room'], label: '体験' },
        rest: { poi: ['rest'], pattern: /休憩|ラウンジ|ロビー|ベンチ|談話|リフレッシュ|コミュニケーションスペース|ラーニングコモンズ|和室|食堂/, nameTypes: ['room'], exclude: KM_WC_PATTERN, label: '休める所' },
        help: { poi: ['reception', 'firstaid'], pattern: /受付|保健室|救護|案内所/, nameTypes: ['room'], exclude: KM_WC_PATTERN, label: '受付・保健室' },
        stage: { poi: ['stage'], pattern: /ステージ/, nameTypes: ['room', 'facility'], label: 'ステージ' },
        stairs: { types: ['stairs'], pattern: /階段|エレベーター|EV/i, groupBy: 'transfer' },
        // トイレは「教室」に入れない(2026-11-07、利用者の答え。トイレの地点も種類は room。アプリの EntryGenres.kt と同じ)
        room: {
            types: ['room'],
            requireName: true,
            // ホームルーム(2C・1-3)・教室・講義室・演習室・実習室・実験室・ゼミ室・ラボ・コンピュータ室など
            pattern: /^\d[A-Za-z]$|^\d-\d$|教室|講義室|演習|実習室|実験室|ゼミ室|ラボ|コンピュータ|コンピューター|メディアルーム|ラーニングコモンズ|グループワーク|工房|ファブ|研究室|製図|CAD/i,
            exclude: new RegExp(KM_WC_PATTERN.source + '|準備室|器具庫|倉庫|薬品室|サーバー|メールボックス|更衣|ロッカー|シャワー', 'i'),
        },
        facility: { types: ['facility'], pattern: /棟|館|ホール|センター/i, groupBy: 'name' },
        event: { allPoi: true, projects: true },
    };

    /** 部屋そのものの名前(題)。題が無ければ、名前の後ろの建物名(副題)を外す。英語の表示でも日本語の名前で見る */
    function ownNameOf(node) {
        const title = String(node.title || '').trim();
        if (title) return title;
        const name = String(node.nameJa || node.name || '').trim();
        const sub = String(node.subtitle || '').trim();
        return sub && name.endsWith(' ' + sub) ? name.slice(0, -sub.length - 1).trim() : name;
    }

    /** 種類で集めるジャンルが「別の種類」とみなす地点の種類(アプリの EntryGenres.kt の NODE_TYPE_LABELS と同じ) */
    const KM_GENRE_KIND_TYPES = { room: true, facility: true, stairs: true, entrance: true };

    /** そのジャンルに入る場所。group は小さい分類の名前(見出しにする) */
    function genreResults(key) {
        const genre = KM_GENRES[key];
        if (!genre) return [];
        const results = [];
        const seen = new Set();
        (graphData.eventPois || []).forEach(poi => {
            const category = KM_POI_LABELS[poi.category] ? poi.category : 'other';
            if (!genre.allPoi && !(genre.poi || []).includes(category)) return;
            results.push({ poiId: Number(poi.id), name: poiDisplay(poi).name, floor: String(poi.floor), type: 'room', group: category === 'other' ? KM_POI_LABELS.other : '臨時の' + KM_POI_LABELS[category], poster: (postersByNode.get('poi:' + poi.id) || [])[0] || null });
        });
        const inEvent = Boolean(graphData.event);
        for (const [id, node] of Object.entries(graphData.nodes)) {
            // 人が行ける場所だけ。通路の点・壁・Wi-Fi ルーター・イベント中に出さない地点は出さない
            // 出入口はジャンルにも出さない(段 7。検索と同じ)
            if (node.type === 'road' || node.type === 'wall' || node.type === 'wifi_router' || node.type === 'area' || node.type === 'entrance' || node.hidden) continue;
            // 段 33-8 の「外の図の部屋はジャンルでは建物」は段 34(2026-12-07、利用者「Outside のノードの例外を全て撤廃」)で外した。部屋は部屋として数える
            const type = String(node.type);
            const shownName = node.alias || node.name;
            const isProject = Array.isArray(node.projects) && node.projects.length > 0;
            // 企画の地点は会期の間だけ(検証 #39)
            const byProject = genre.projects && isProject && inEvent;
            const typeOk = (genre.types || []).includes(type);
            // 種類で集めるジャンル(階段・教室・建物)は、名前が当たっても別の種類の地点は入れない(2026-10-30、アプリの実機で「建物」に階段が並んだ)
            const otherKind = (genre.types || []).length > 0 && Object.prototype.hasOwnProperty.call(KM_GENRE_KIND_TYPES, node.type) && !typeOk;
            const nameTypeOk = !genre.nameTypes || genre.nameTypes.includes(type);
            // 部屋そのものの名前・臨時の名前・分類で当てる(建物名では当てない。検証 #3)。type2 は建物名が入っていることがあるので、建物名と同じなら見ない
            const subtitle = String(node.subtitle || '').trim();
            const texts = [ownNameOf(node), node.alias, node.type2 && String(node.type2).trim() !== '' && !subtitle.startsWith(String(node.type2).trim()) ? node.type2 : ''];
            const byName = !otherKind && nameTypeOk && Boolean(genre.pattern) && texts.some(v => genre.pattern.test(v || ''));
            const hit = byProject || (genre.requireName ? typeOk && byName : typeOk || byName);
            if (!hit) continue;
            if (!byProject && genre.exclude && texts.some(v => genre.exclude.test(v || ''))) continue;
            if (seen.has(id)) continue;
            seen.add(id);
            const project = isProject && inEvent ? projectDisplayFor(id, node) : null;
            results.push({
                id: id,
                name: project ? project.name : shownName,
                floor: String(node.floor),
                type: type,
                // 常設の場所はジャンルの言葉(トイレなら「トイレ」)。階段・教室・建物のジャンルは地点の種類の言葉
                group: byProject ? '企画' : (genre.label || mapStyle.LABELS[type] || '場所'),
                poster: (postersByNode.get(id) || [])[0] || null,
                // 1 行にまとめるときの鍵(検証 #40・#42)
                key: genre.groupBy === 'transfer' ? 'tg:' + String(node.transferGroupId || shownName)
                    : genre.groupBy === 'name' ? 'name:' + String(shownName) : '',
            });
        }
        // 小さい分類の順(最初に出てきた順)→ いまの階を先に → 階の順 → 名前の順
        const groupOrder = [];
        results.forEach(r => { if (!groupOrder.includes(r.group)) groupOrder.push(r.group); });
        const current = String(window.currentFloor);
        const floorOrder = rankApi && rankApi.floorOrder ? rankApi.floorOrder : ((f) => String(f));
        results.sort((a, b) => groupOrder.indexOf(a.group) - groupOrder.indexOf(b.group)
            || (a.floor === current ? 0 : 1) - (b.floor === current ? 0 : 1)
            || (floorOrder(a.floor) - floorOrder(b.floor))
            || String(a.floor).localeCompare(String(b.floor), 'ja', { numeric: true })
            || String(a.name).localeCompare(String(b.name), 'ja'));
        return mergeGenreRows(results);
    }

    /*
     * 一覧の行をまとめる(2026-11-22)。
     *   - 階段(transferGroupId)・建物(名前)は 1 行にし、行の中に階のボタンを並べる(検証 #40・#42。同じ階段・建物が階ごとに並んでいた)
     *   - それ以外は、名前・階・分類が同じものを 1 行に(検証 #26。「女WC 第二体育館」が 2 行あった。データの重なりは段 6 で直す)
     * 行の floors は [{ floor, id }](外 → 1F → 2F の順)。最初の行の位置(並び)を保つ
     */
    function mergeGenreRows(results) {
        const floorOrder = rankApi && rankApi.floorOrder ? rankApi.floorOrder : (() => 0);
        const rows = [];
        const byKey = new Map();
        results.forEach((item) => {
            const key = item.key || (item.poiId !== undefined ? '' : `same:${item.group}|${item.name}|${item.floor}`);
            if (key && byKey.has(key)) {
                const row = byKey.get(key);
                if (item.key && !row.floors.some(f => f.floor === item.floor)) row.floors.push({ floor: item.floor, id: item.id });
                return;
            }
            const row = Object.assign({}, item, { floors: [{ floor: item.floor, id: item.id }] });
            if (key) byKey.set(key, row);
            rows.push(row);
        });
        rows.forEach((row) => row.floors.sort((a, b) => floorOrder(a.floor) - floorOrder(b.floor)));
        return rows;
    }

    /*
     * ジャンルの並びと見出し(段 41。2026-12-14 まで index.php の上のチップ #km-category-chips に書いていた。チップはアプリと同じ画面で隠れていたので外した)。
     * 最初の画面(Main/entry.js)の「ジャンルから」が kmEntryApi.genres() で読む。イベントは会期中だけ。
     * 並びは キー・名前・英語の名前・絵(Main/icons.svg)。英語は「Restrooms」のように複数形なので、1 つの所の種類を訳す
     * Main/i18n.js の辞書(トイレ = Restroom)とは別にここで持つ(段 42)
     */
    const KM_GENRE_CHIPS = [
        ['WC', 'トイレ', 'Restrooms', 'wc'], ['food', '食べる・飲む', 'Food & drink', 'restaurant'],
        ['exhibit', '見る(展示)', 'Exhibits', 'palette'], ['experience', '体験', 'Hands-on', 'science'],
        ['rest', '休む・座れる', 'Rest & seating', 'chair'], ['help', '受付・救護', 'Reception & first aid', 'assignment'],
        ['stage', 'ステージ', 'Stage', 'mic'], ['stairs', '階段・EV', 'Stairs & elevators', 'stairs'],
        ['room', '教室', 'Classrooms', 'school'], ['facility', '建物', 'Buildings', 'apartment'], ['event', 'イベント', 'Event', 'festival'],
    ];
    const genreLabel = (chip) => (window.KmI18n && window.KmI18n.lang === 'en' ? chip[2] : chip[1]);
    /** 出せるジャンル(当てはまる所が無いものは除く。会期の外は「食べる・飲む」などが出ない) */
    window.kmEntryApi.genres = () => KM_GENRE_CHIPS
        .filter(([key]) => (key !== 'event' || Boolean(graphData.event)) && genreResults(key).length > 0)
        .map((chip) => ({ key: chip[0], label: genreLabel(chip), icon: chip[3] }));
    /** ジャンルの一覧を左の引き出しに出す */
    window.kmEntryApi.showGenre = (key) => {
        const chip = KM_GENRE_CHIPS.find(([k]) => k === key);
        if (!chip) return;
        // 検索で打った「トイレ」と混ざらないように、ジャンルと分かる形で記録する
        testLog('category', { text: `ジャンル「${chip[1]}」` });
        showCategoryResults(genreLabel(chip), chip[3], genreResults(key));
    };

    /** 種類でまとめた結果を、左の引き出しに並べる */
    function showCategoryResults(title, icon, results) {
        if (!sheet) return;
        const box = document.createElement('div');
        box.className = 'km-category-sheet';
        const count = document.createElement('p');
        count.className = 'km-category-count';
        count.textContent = results.length === 0 ? '見つかりませんでした。' : `${results.length} 件`;
        box.appendChild(count);
        const list = document.createElement('ul');
        list.className = 'km-category-list';
        // 小さい分類が 2 つ以上なら見出しを入れる(大 → 小。genreResults が分類の順に並べてある)
        const groups = new Set(results.map(item => item.group).filter(Boolean));
        let lastGroup = null;
        results.forEach(item => {
            if (groups.size > 1 && item.group !== lastGroup) {
                lastGroup = item.group;
                const heading = document.createElement('li');
                heading.className = 'km-category-group';
                heading.setAttribute('role', 'presentation');
                heading.textContent = `${item.group}(${results.filter(r => r.group === item.group).length})`;
                list.appendChild(heading);
            }
            const li = document.createElement('li');
            const button = document.createElement('button');
            button.type = 'button';
            button.className = 'km-result km-category-item';
            const text = document.createElement('span');
            text.className = 'km-result-text';
            const name = document.createElement('b');
            name.className = 'km-result-name';
            name.textContent = item.name;
            const sub = document.createElement('small');
            sub.className = 'km-result-sub';
            const floors = item.floors || [{ floor: item.floor, id: item.id }];
            // まとめた行(階段・建物)は使える階を並べる(検証 #40・#42)
            sub.textContent = floors.length > 1 ? floors.map(f => floorText(f.floor)).join('・') : floorText(item.floor);
            text.append(name, sub);
            button.append(candidateIcon(item), text);
            /*
             * 選んだら、その場所の詳細へ(「←」でこの一覧へ戻れる)。まとめた行は、いまの階のもの → 建物なら外のもの → いちばん下の階
             */
            const current = String(window.currentFloor);
            const preferred = floors.find(f => f.floor === current)
                || (item.type === 'facility' ? floors.find(f => f.floor === 'outside') : null)
                || floors[0];
            button.addEventListener('click', () => {
                const target = item.poiId !== undefined ? { poiId: item.poiId } : { nodeId: preferred.id };
                goToPlace(target);
            });
            li.appendChild(button);
            if (floors.length > 1) {
                const chips = document.createElement('div');
                chips.className = 'km-category-floors';
                chips.setAttribute('role', 'group');
                chips.setAttribute('aria-label', `${item.name}の階を選ぶ`);
                floors.forEach((f) => {
                    const chip = document.createElement('button');
                    chip.type = 'button';
                    chip.className = 'km-category-floor' + (f.floor === current ? ' is-current' : '');
                    chip.textContent = floorText(f.floor);
                    chip.addEventListener('click', () => goToPlace({ nodeId: f.id }));
                    chips.appendChild(chip);
                });
                li.appendChild(chips);
            }
            list.appendChild(li);
        });
        box.appendChild(list);
        sheet.open({ key: 'category', icon: icon, title: title, content: box });
    }

    /* ---------------- 共有 ---------------- */

    /** 引き出しや窓より上に出す知らせ(showRoomNotice と同じ形) */
    function toast(text, ms = 3500) {
        const note = showRoomNotice(text, ms);
        note.classList.add('km-toast');
        return note;
    }

    /** URL を共有する。共有の画面があればそれ、無ければクリップボードへ写す */
    async function shareUrl(path, title) {
        const url = new URL(path, window.location.origin).toString();
        testLog('share', { text: path });
        if (navigator.share) {
            try {
                await navigator.share({ title: title, text: title, url: url });
                return;
            } catch (error) {
                if (error && error.name === 'AbortError') return;   // 自分で閉じた
            }
        }
        try {
            await navigator.clipboard.writeText(url);
            toast('リンクを写しました');
        } catch (error) {
            // 写せない(古いブラウザ・権限)。リンクを見せて手で写してもらう
            window.prompt('このリンクを写してください', url);
        }
    }

    function sharePlace(button) {
        if (button.dataset.kmPoi) {
            const poi = (graphData.eventPois || []).find(p => Number(p.id) === Number(button.dataset.kmPoi));
            shareUrl('/?poi=' + Number(button.dataset.kmPoi), poi ? poiDisplay(poi).name : '高専マップ案内');
            return;
        }
        const id = button.dataset.kmNode;
        const node = graphData.nodes[id];
        shareUrl('/?room=' + encodeURIComponent(id), node ? displayNameFor(node) : '高専マップ案内');
    }

    /** いま出している経路を開き直す URL の問い合わせ部分(「共有」と、言葉の切り替え)。経路が無ければ null */
    function routeShareQuery() {
        if (!currentRoutePath || currentRoutePath.length < 2) return null;
        const from = currentRoutePath[0];
        const to = currentRoutePath[currentRoutePath.length - 1];
        // 一時地点はその番号で渡す(?fromPoi= / ?toPoi=)。開いた人の欄に、つなぎ先の道ではなく一時地点の名前が出る
        const fromPart = routeStartPoi !== null && routeStartId === from ? 'fromPoi=' + routeStartPoi : 'from=' + encodeURIComponent(shareIdOf(from));
        const toPart = routeEndPoi !== null && routeEndId === to ? 'toPoi=' + routeEndPoi : 'to=' + encodeURIComponent(shareIdOf(to));
        // 経由地(段 9-3・段 23-2)。いまの経路が経由地を通るときだけ・すべてを通る順に。開いた人の設定が OFF でも経由地つきで引く
        const viaPart = viaShareParam(routeViaIndexes.map((at, n) => {
            const id = currentRoutePath[at];
            const stop = routeViaStops[n];
            return { id: shareIdOf(id), poi: stop && stop.id === id ? stop.poi : null };
        }));
        // 経路の選択も載せる(2026-10-29)。載せないと、開いた人の端末の設定で別の経路が引かれる(階段を避けたのに階段の経路が出る)
        const optionParts = [
            verticalPreference === 'elevator' || verticalPreference === 'stairs' ? 'vp=' + verticalPreference : '',
            routeOptions.fewerFloors ? 'ff=1' : '',
            routeOptions.rain ? 'rain=1' : '',
        ].filter(Boolean);
        return [fromPart, toPart, viaPart].filter(Boolean).concat(optionParts).join('&');
    }
    /*
     * 言葉を切り替えても、出していた経路を引き継ぐ(2026-11-23、段 8-6。再検証: 日本語と英語を切り替えると経路が消えた)。
     * 切り替えはページを読み直すので、Main/i18n.js の setLanguage がこれで from=・to= を URL に載せる
     */
    window.kmRouteShareQuery = routeShareQuery;
    function shareRoute() {
        // 経由地が多すぎると共有のリンクを作らない(段 23-2。利用者「上限突破したら共有リンクを作成できないように」)
        if (routeViaIndexes.length > KM_VIA_SHARE_MAX) {
            showRoomNotice(`経由地が ${KM_VIA_SHARE_MAX} を超えると共有リンクは作れません`);
            return;
        }
        const query = routeShareQuery();
        if (query === null) return;
        const from = currentRoutePath[0];
        const to = currentRoutePath[currentRoutePath.length - 1];
        const viaLabel = routeViaIndexes.map((at, n) => ` → ${routeViaStops[n] && routeViaStops[n].label ? routeViaStops[n].label : routeNodeLabel(graphData.nodes[currentRoutePath[at]])}`).join('');
        const label = `${routeStartLabel || routeNodeLabel(graphData.nodes[from])}${viaLabel} → ${routeEndLabel || routeNodeLabel(graphData.nodes[to])}`;
        // 通路の点(~ が入る)は、まだアプリが読めない。リンクでアプリが開くと、経由地が知らせも無く外れる。アプリが受けるのは / だけなので /index.php で渡し、ブラウザで開かせる(段 66)
        shareUrl((query.includes('~') ? '/index.php?' : '/?') + query, label + '(高専マップ案内)');
    }

    /* ---------------- ポスター(拡大・♡・地図で見る) ---------------- */

    /** ポスターを大きく見る。左の引き出しに出す(場所の詳細から開けば「←」で戻れる) */
    function openPosterViewer(posterId) {
        const poster = postersById.get(Number(posterId));
        if (!poster || !sheet) return;
        const box = document.createElement('div');
        box.className = 'km-poster-sheet';
        const img = document.createElement('img');
        img.className = 'km-poster-sheet-image';
        img.src = poster.imageUrl;
        img.alt = poster.title;
        box.appendChild(img);
        const actions = document.createElement('div');
        actions.className = 'km-poster-sheet-actions';
        actions.appendChild(posterLikeButton(poster));
        if (poster.linkUrl && /^https?:\/\//i.test(poster.linkUrl)) {
            const link = document.createElement('a');
            link.className = 'secondary-btn km-poster-link';
            link.href = poster.linkUrl;
            link.target = '_blank';
            link.rel = 'noopener noreferrer';
            window.kmIconText(link, 'language', '外のサイトで見る ↗');
            // 押したら数える(Main/poster-stats.js。同じ端末は 1 人)
            link.setAttribute('data-km-poster-link', String(Number(poster.id)));
            actions.appendChild(link);
        }
        box.appendChild(actions);
        if (poster.description) {
            const desc = document.createElement('p');
            desc.className = 'km-poster-sheet-desc';
            desc.textContent = poster.description;
            box.appendChild(desc);
        }
        // 結びつけた場所(企画の番号の地点・一時地点)へ(2026-10-23、利用者の指示)
        const places = posterPlaces(poster);
        if (places.length > 0) {
            const head = document.createElement('p');
            head.className = 'km-poster-sheet-head';
            head.textContent = poster.projectNo ? `企画 ${poster.projectNo} の場所` : '場所';
            box.appendChild(head);
            places.forEach(place => {
                const go = document.createElement('button');
                go.type = 'button';
                go.className = 'secondary-btn km-poster-go';
                window.kmIconText(go, 'place', `${place.label}(${floorText(place.floor)})`);
                go.addEventListener('click', () => goToPlace(place.target));
                box.appendChild(go);
            });
        }
        sheet.open({ key: 'poster', title: poster.title, content: box, push: sheet.isOpen() });
        refreshPosterLikes([poster.id]);
    };

    /** ポスターを結びつけた場所(地図に出している地点と一時地点) */
    function posterPlaces(poster) {
        const places = [];
        const nodeIds = Array.isArray(poster.nodeIds) && poster.nodeIds.length > 0 ? poster.nodeIds : (poster.nodeId ? [poster.nodeId] : []);
        nodeIds.forEach(id => {
            const node = graphData.nodes[id];
            if (node && !node.hidden) places.push({ target: { nodeId: id }, label: node.alias || node.name, floor: node.floor });
        });
        (poster.poiIds || []).forEach(poiId => {
            const poi = (graphData.eventPois || []).find(p => Number(p.id) === Number(poiId));
            if (poi) places.push({ target: { poiId: Number(poi.id) }, label: String(poi.name || ''), floor: poi.floor });
        });
        return places;
    }

    /*
     * ♡(ポスターのいいね。2026-10-23、利用者の指示)。数は地図のデータの poster.likes、押したかは api/poster-like.php の GET。
     * 端末の印はこの端末のでたらめな値(localStorage)。サーバーは鍵つきの印にしてだけ持つ(lib/poster-likes.php)
     */
    const posterLikeState = new Map();   // id → { count, liked }
    // 端末の印は**♡ を押すときだけ作る**(プライバシーポリシーのとおり。見るだけの人の端末には何も残さない)
    function deviceId(create) {
        try {
            let id = window.localStorage.getItem('km-device-id');
            if (!/^[0-9a-f]{32}$/.test(id || '')) {
                if (!create) return null;
                const bytes = new Uint8Array(16);
                window.crypto.getRandomValues(bytes);
                id = Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('');
                window.localStorage.setItem('km-device-id', id);
            }
            return id;
        } catch (e) {
            return null;
        }
    }
    function csrfToken() {
        const meta = document.querySelector('meta[name="km-csrf"]');
        return meta ? meta.getAttribute('content') : '';
    }
    function posterLikeButton(poster) {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'secondary-btn km-like-btn';
        button.dataset.kmPosterLike = String(Number(poster.id));
        if (!posterLikeState.has(Number(poster.id))) posterLikeState.set(Number(poster.id), { count: Number(poster.likes) || 0, liked: false });
        paintLike(button);
        return button;
    }
    function paintLike(button) {
        const state = posterLikeState.get(Number(button.dataset.kmPosterLike)) || { count: 0, liked: false };
        button.textContent = `${state.liked ? '♥' : '♡'} ${state.count}`;
        button.classList.toggle('is-liked', state.liked);
        button.setAttribute('aria-pressed', String(state.liked));
        button.setAttribute('aria-label', state.liked ? `いいねを外す(${state.count})` : `いいね(${state.count})`);
    }
    function paintLikes() {
        document.querySelectorAll('[data-km-poster-like]').forEach(paintLike);
    }
    async function refreshPosterLikes(ids) {
        if (ids.length === 0) return;
        const device = deviceId(false);
        try {
            // 端末の印は URL に載せない(アクセスの記録に残る)。見出しで送る
            const response = await fetch('/api/poster-like.php?ids=' + ids.map(Number).join(','), { credentials: 'same-origin', headers: device ? { 'X-KM-Device': device } : {} });
            if (!response.ok) return;
            const data = await response.json();
            (data.likes || []).forEach(entry => posterLikeState.set(Number(entry.id), { count: Number(entry.count) || 0, liked: Boolean(entry.liked) }));
            paintLikes();
        } catch (e) {
            // 数が読めなくても見る分には困らない
        }
    }
    async function togglePosterLike(button) {
        const id = Number(button.dataset.kmPosterLike);
        const device = deviceId(true);
        if (!device) { toast('この端末では ♡ を覚えられません'); return; }
        const before = posterLikeState.get(id) || { count: 0, liked: false };
        const like = !before.liked;
        // 先に見た目を変える(押した手応え)。断られたら戻す
        posterLikeState.set(id, { count: Math.max(0, before.count + (like ? 1 : -1)), liked: like });
        paintLikes();
        try {
            const response = await fetch('/api/poster-like.php', {
                method: 'POST',
                credentials: 'same-origin',
                headers: { 'Content-Type': 'application/json', 'X-KM-CSRF': csrfToken() },
                body: JSON.stringify({ poster: id, device: device, like: like }),
            });
            const data = await response.json().catch(() => ({}));
            if (!response.ok || !data.success) throw new Error(data.message || 'failed');
            posterLikeState.set(id, { count: Number(data.count) || 0, liked: Boolean(data.liked) });
            testLog('like', { text: 'poster:' + id + (like ? ':on' : ':off') });
        } catch (error) {
            posterLikeState.set(id, before);
            toast(error && error.message && error.message !== 'failed' ? error.message : '♡ を送れませんでした。時間をおいてもう一度試してください');
        }
        paintLikes();
    }

    /* ---------------- 引き出しの中のボタン(地図の吹き出しと同じ口) ---------------- */

    if (sheet) {
        sheet.element().addEventListener('click', handleDetailClick);
        // 地図の寄せの余白に引き出しを数え直す
        window.addEventListener('km:sheet', (event) => {
            document.body.classList.toggle('km-place-open', Boolean(event.detail && event.detail.open));
            if (!event.detail || !event.detail.open) {
                clearSelected();
                // スマホで引き出しを閉じると、画面の下半分が空く。自分で動かしていなければ、広くなった所に経路を収め直す(段 79)
                // (下のボタンと階の列が元の形に戻るのは動きの終わり。その大きさを余白に数えるので、少し待つ)
                const fit = routeFit;
                if (fit && window.innerWidth <= 768) window.setTimeout(() => {
                    const now = window.map.getCenter();
                    const still = fit === routeFit && fit.center && Math.abs(now.lat - fit.center.lat) < 1 && Math.abs(now.lng - fit.center.lng) < 1;
                    if (still && currentRoutePath && !document.body.classList.contains('km-sheet-open')) fit.again();
                }, 360);
                return;
            }
            /*
             * 左の引き出しを開いたら(2026-11-23、検証 #20)、右の「アプリと案内」は閉じる(両方が開いて地図がほとんど隠れた)。
             * 経路の欄を畳む所は段 41 で欄ごと外した
             */
            const drawer = document.getElementById('info-panel');
            if (drawer && drawer.classList.contains('is-open') && typeof window.kmCloseInfoPanel === 'function') window.kmCloseInfoPanel();
        });
    }

    /* ---------------- 共有のリンクから開いたとき ---------------- */

    let focusShareDone = false;
    function focusFromUrl() {
        if (focusShareDone) return;
        focusShareDone = true;
        /*
         * 経路の共有は、通路の網を読み終えてから開く(2026-12-23、段 66)。1〜5F は網が無いと経路が引けず、網が後から届いても
         * 失敗した経路は引き直さない。端や経由地が通路の点のときは、点を探すのにも網が要る。
         * 本文の途中で通信が止まると読み込みが終わらないので、20 秒で見切って進む。待つ間に自分で場所を選んだ人の経路は上書きしない
         */
        if (document.querySelector('meta[name="km-focus-route-options"]') && autoPathsLoad) {
            const waiting = showRoomNotice('共有された経路を読み込んでいます…', 20000);
            Promise.race([autoPathsLoad, new Promise((resolve) => window.setTimeout(resolve, 20000))]).then(() => {
                waiting.remove();
                if (!routeStartId && !routeEndId) openSharedFocus();
            });
            return;
        }
        openSharedFocus();
    }
    function openSharedFocus() {
        const read = (name) => {
            const meta = document.querySelector(`meta[name="${name}"]`);
            return meta ? meta.getAttribute('content') : '';
        };
        const poiId = read('km-focus-poi');
        // 通路の点は、網が手元に無いと探せない。そのときは「今は案内していない」と言わず、網を読めなかったことを言う(段 66)
        const hasRoadPoint = ['km-focus-from', 'km-focus-to', 'km-focus-via', 'km-focus-vias'].some((name) => /(^|,)r/.test(read(name)));
        const noticeMissing = (text) => showRoomNotice((hasRoadPoint && autoPathsProblem()) || text);
        const from = sharedPlace(read('km-focus-from'), read('km-focus-from-poi'));
        const to = sharedPlace(read('km-focus-to'), read('km-focus-to-poi'));
        if (from !== null && to !== null) {
            if (!from || !to) {
                noticeMissing('共有された経路の場所は、今は案内していません。地図から探してください。');
                return;
            }
            routeStartId = from.id;
            routeStartPoi = from.poi;
            routeEndId = to.id;
            routeEndPoi = to.poi;
            routeStartLabel = from.label;
            routeEndLabel = to.label;
            /*
             * 経由地(段 9-3)。開いた人の「経由地を使う」が OFF でも、このページの間だけ経由地つきで引く(設定は書き換えない)。
             * いまの地図に無い経由地なら、経由地なしで引いて知らせる
             */
            /*
             * 経由地が 2 つ以上(段 23-2。vias=)。開いた人の Beta が OFF でも、送ったとおり全部を通る(一覧に入れる)。
             * いまの地図に無い経由地・経由地にできない地点は外して知らせる
             */
            const viasText = read('km-focus-vias');
            const via = viasText ? null : sharedPlace(read('km-focus-via'), read('km-focus-via-poi'));
            if (viasText) {
                const { list, missing } = sharedStops(viasText);
                routeViaFromShare = true;
                routeViaId = null;
                routeViaPoi = null;
                routeViaLabel = '';
                routeVias = list;
                syncViaField();
                if (missing > 0) noticeMissing(`共有された経由地のうち ${missing} か所は、今は案内していません。その経由地を外して経路を出します。`);
            } else if (via) {
                routeViaFromShare = true;
                syncViaField();
                routeViaId = via.id;
                routeViaPoi = via.poi;
                routeViaLabel = via.label;
                // 「経由地を無制限に」が ON(段 67 から既定)なら一覧へ移す。移さないと、経由地を通るのに経路の節に出ず、× で外せない
                if (kmBeta('betaMultiVia')) moveViaInputToList();
                renderViaList();
            } else if (via === false) {
                noticeMissing('共有された経由地は、今は案内していません。経由地なしで経路を出します。');
            }
            /*
             * 共有した人の経路の選択で引く(2026-10-29)。**このページの間だけ**で、端末に保存した設定は書き換えない
             * (localStorage に書かない。欄の表示だけ合わせる。読み込み直せば自分の設定に戻る)
             */
            const shared = (read('km-focus-route-options') || '').split(',');
            if (shared[0] === 'elevator' || shared[0] === 'stairs' || shared[0] === 'any') {
                verticalPreference = shared[0];
                routeOptions = { fewerFloors: shared.includes('ff'), rain: shared.includes('rain') };
                // 天気の自動より共有した人の選択を優先する(このページの間だけ)
                routeOptionsFromShare = true;
                showRainWeather();
                if (verticalSelect) verticalSelect.value = verticalPreference;
                const ffBox = document.getElementById('route-fewer-floors');
                const rainBox = document.getElementById('route-rain');
                if (ffBox) ffBox.checked = routeOptions.fewerFloors;
                if (rainBox) rainBox.checked = routeOptions.rain;
                rebuildDijkstra();
                updateRouteOptionsState();
            }
            // 共有から引いた経路は「前回の経路」(履歴)に入れない(Main/user-history.js が km:route の shared を見る)
            routeFromShare = true;
            runRoute();
            routeFromShare = false;
            return;
        }
        if (poiId) {
            if (!(graphData.eventPois || []).some(p => Number(p.id) === Number(poiId))) {
                showRoomNotice('この場所は今は案内していません(イベントが終わったのかもしれません)。');
                return;
            }
            goToPlace({ poiId: Number(poiId) });
        }
    }
    window.setTimeout(() => {
        if (window.kmMapReady) focusFromUrl();
        else document.addEventListener('km-map-ready', () => window.setTimeout(focusFromUrl, 0), { once: true });
    }, 0);

    /*
     * 共有のリンクから来た人にも**広告は出す**(2026-10-24、利用者の指示「共有から開いた時は、チュートリアル、前回の経路を
     * 全て無視(広告は無視しない)」)。広告はチュートリアルの終わりから出していたので、チュートリアルを出さない共有では
     * 出なくなる。開いた場所・経路を出し終えてから(focusFromUrl / focusRoomFromUrl のあと)、セッションで 1 回だけ
     * (Main/tutorial-end.js の kmShowAd)
     */
    if (document.querySelector('meta[name="km-from-share"]')) {
        const showShareAd = () => window.setTimeout(() => {
            if (typeof window.kmShowAd === 'function') window.kmShowAd();
        }, SHARE_AD_DELAY_MS);
        if (window.kmMapReady) showShareAd();
        else document.addEventListener('km-map-ready', showShareAd, { once: true });
    }
});
