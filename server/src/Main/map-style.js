/*
 * 地図の見た目。**Android アプリと同じ決め方をここに1本で持つ。**
 *
 * ## なぜ要るのか
 *
 * Website の地図は、ノードが全部「透明な当たり判定」で、見えているのは文字のピルだけだった。
 * 種類ごとの色も形も無く、ズームの閾値は全体で1つ(`ZOOM_THRESHOLD = 1`)。
 * アプリ側は種類ごとに色・形・閾値を持ち、表示調整のパネルまである。
 * **同じ校舎の同じ地図なのに、見た目が別物**だった。
 *
 * 利用者の指示で揃える(2026-09-03)。写す元は
 * `app/src/main/java/com/ito/kosenmap/GeneralMapNodeRenderer.kt`。
 *
 * ## 倍率の読み替え
 *
 * アプリの `scale` は倍率(1.0 = 等倍)、Leaflet は `zoom`(整数を含む対数)。
 * **`scale = 2 ^ zoom`** で読み替える。こうすると:
 *
 *   - アプリの medium 閾値 1.0 → Leaflet の zoom 0
 *   - アプリの high 閾値 2.0 → Leaflet の zoom 1
 *
 * 元の Website も「zoom 1 以上で部屋名」だったので、**閾値を揃えると
 * 従来の見え方がそのまま再現される。** 設定を触っていない人の地図は変わらない。
 */
(function () {
    'use strict';

    /**
     * 種類ごとの色。`generalNodeColor()` と同じ値。
     *
     * **建物名と部屋名は違う色**(2026-09-03)。外を引くと建物名、寄ると部屋名へ
     * 入れ替わるが、同じ色の同じ丸だと**入れ替わったことが分からなかった**。
     */
    const COLORS = {
        room: '#06B6D4',
        facility: '#0F766E',
        stairs: '#8B5CF6',
        road: '#F59E0B',
        wall: '#64748B',
        entrance: '#10B981',
        wifi_router: '#2563EB',
    };

    /**
     * 扉の線(2026-12-06、段 33-6)。壁の上の短い茶の線。白い縁で壁の黒と分ける。アプリの GeneralMapNodeRenderer.kt と同じ色
     */
    const DOOR = { color: '#8B4513', halo: '#FFFFFF', weight: 4, haloWeight: 7 };

    /**
     * 種類ごとの大きさの既定(%)。`defaultNodeTypeSizePercent()` と同じ値。
     *
     * 建物名は引いているときに1つだけ見えるので大きく、
     * 道の点と壁は数が多いので小さく —— 同じ大きさだと点の網が地図を覆う。
     */
    const DEFAULT_SIZES = {
        facility: 130,
        road: 70,
        wall: 70,
    };

    /** 種類ごとの日本語。詳細と設定に出す。 */
    const LABELS = {
        room: '部屋',
        facility: '施設',
        stairs: '階段',
        road: '通路の点',
        entrance: '出入口',
        wall: '壁',
        wifi_router: 'Wi-Fi ルーター',
    };

    /** 置ける形。`MapNodeShape` と同じ顔ぶれ。 */
    const SHAPES = ['circle', 'square', 'triangle', 'diamond', 'hexagon', 'star', 'pin'];

    const SHAPE_LABELS = {
        circle: '円', square: '四角', triangle: '三角',
        diamond: '菱形', hexagon: '六角', star: '星', pin: 'ピン',
    };

    /** 種類ごとの既定の形。アプリの初期値に合わせてある。 */
    const DEFAULT_SHAPES = {
        room: 'circle',
        facility: 'hexagon',
        stairs: 'triangle',
        road: 'circle',
        entrance: 'pin',
        wall: 'square',
        wifi_router: 'diamond',
    };

    /** アプリの medium / high 閾値(倍率)。 */
    const MEDIUM_SCALE = 1;
    const HIGH_SCALE = 2;
    /*
     * 出入口を出し始める倍率(2026-12-19、段 50。利用者の決め「拡大で出す」)。中と高の真ん中(アプリの defaultNodeTypeZoomThreshold と同じ)。
     * 外の図の 35 個は、引いた所で 30 個・1 倍で 12 個・1.5 倍で 8 個が隣と重なる。1.5 倍で残るのは同じ玄関の隣り合う扉だけ。
     * 経路が通る出入口は引いていても出す(app.js の syncRouteEntrances)
     */
    const ENTRANCE_SCALE = (MEDIUM_SCALE + HIGH_SCALE) / 2;

    /*
     * ## 端末の実の画素でアプリと同じにする(2026-11-23、段 8-1。利用者の指示「Android に揃えてください」「札の文字も Android に」)
     *
     * アプリは印・札・倍率を**端末の実の画素**で持つ(GeneralMapNodeRenderer.kt の NODE_RADIUS 14 など。dp ではない)。
     * Website は CSS px で持っていたので、密度 2.625 のスマホでは印が 7 CSS px = 実の 18 画素(アプリは 14)、
     * 札の字は実の 33 画素(アプリは 17)になり、PC では逆に小さかった。
     * **ここから先の大きさは、アプリの数を実の画素のまま使い、px() で CSS px に直す。**
     * 倍率も同じ: アプリの scale は「地図の 1 単位が実の何画素か」、Leaflet の zoom は「2^zoom CSS px」なので、
     * scale = 2^zoom × devicePixelRatio。PC(密度 1)では今までの読み替え(2^zoom)と同じ。
     */
    function devicePixelRatio() {
        const ratio = Number(window.devicePixelRatio);
        return isFinite(ratio) && ratio > 0 ? ratio : 1;
    }

    /*
     * Website はアプリより少し小さく描く(2026-11-23、段 8-1。端末で見比べたあとの利用者の指示「Website 側を若干小さく。
     * Android が配った倍率 × 0.85 くらい」)。印・札・札の置き方の間のすべてに掛かる(拡大の範囲と出し入れの倍率は変えない)
     */
    const WEB_SIZE_RATIO = 0.85;

    /** アプリの大きさ(端末の実の画素)を、Website で描く CSS px にする(× WEB_SIZE_RATIO) */
    function px(devicePx) {
        return devicePx * WEB_SIZE_RATIO / devicePixelRatio();
    }

    /** アプリの大きさ(端末の実の画素。GeneralMapNodeRenderer.kt・LabelLayout.kt と同じ数) */
    const APP_PX = {
        nodeRadius: 14,       // NODE_RADIUS
        nodeCore: 5,          // NODE_CORE_RADIUS
        eventBorder: 3.5,     // EVENT_BORDER_WIDTH(赤を印の外へ敷く)
        eventHalo: 5,         // EVENT_BORDER_WIDTH + 1.5(その外の白)
        labelText: 17,        // LABEL_TEXT_SIZE
        labelMargin: 5,       // LABEL_MARGIN(印の上の縁から札の字まで)
        labelPadX: 6,         // LABEL_HORIZONTAL_PADDING
        labelPadY: 4,         // LABEL_VERTICAL_PADDING
        labelRadius: 5,       // LABEL_CORNER_RADIUS
        labelBorder: 1.5,
        distanceText: 11,     // DISTANCE_TEXT_SIZE
        nudges: [0, -14, 14, -30, 30],   // LABEL_NUDGE_STEPS
        adjacentGap: 4,       // LABEL_ADJACENT_GAP
        leaderGaps: [36, 68], // LABEL_LEADER_GAPS
        overlapMargin: 2,     // LABEL_OVERLAP_MARGIN
    };

    /** アプリの拡大の範囲(MapTransformState.kt の MIN_SCALE・MAX_SCALE) */
    const MIN_SCALE = 0.5;
    const MAX_SCALE = 5;

    /** Leaflet の zoom を、アプリの倍率へ読み替える(端末の実の画素で) */
    function scaleForZoom(zoom) {
        return Math.pow(2, zoom) * devicePixelRatio();
    }

    /** アプリの倍率を Leaflet の zoom へ */
    function zoomForScale(scale) {
        return Math.log2(scale / devicePixelRatio());
    }

    /**
     * 種類ごとの「表示を始める倍率」。`defaultNodeTypeZoomThreshold()` と同じ。
     *
     * - 出入口は少し寄ってから出す(段 50。それまでは縮小しても出していて、外の図で重なっていた)
     * - 建物名は縮小時から出し、拡大すると部屋名へ入れ替わる(下の hideScale)
     */
    function defaultShowScale(type) {
        if (type === 'facility') return 0;
        if (type === 'entrance') return ENTRANCE_SCALE;
        // 段 33-8 の「外の図の部屋は縮小時から」は段 34(2026-12-07、利用者「Outside のノードの例外を全て撤廃」)で外した。部屋はどの階も同じ
        if (type === 'room') return HIGH_SCALE;
        return MEDIUM_SCALE;
    }

    /**
     * 建物名が消える倍率。**これだけ「終わり」を持つ。**
     * 拡大すると建物名が消えて部屋名に入れ替わる、という見せ方を保つため。
     */
    function hideScale(type) {
        return type === 'facility' ? HIGH_SCALE : Infinity;
    }

    /* ------------------------------------------------ 表示調整(閲覧者ごと) */

    const STORAGE_KEY = 'km-map-tuning-v1';

    /**
     * 既定値。**触っていない人の見た目を変えないこと。**
     *
     * `roadGraph` と `accessPoints` は既定で消す —— 従来の Website も
     * 通過点は管理者にしか出していなかった。
     */
    const DEFAULTS = {
        nodeSize: 100,      // %
        labelSize: 100,     // %
        labelMode: 'icon_and_text', // icon_only / icon_and_text / text_only
        roomNames: true,
        accessPoints: false,
        roadGraph: false,
        /*
         * 壁の線(2026-09-05、利用者の要望)。**既定は出す** ——
         * これまで消す手段が無く常に出ていたので、既定を変えると
         * 設定を触っていない人の地図が勝手に変わる。
         */
        wallLines: true,
        distances: false,
        /*
         * 拡大したときの階段の行ける階(「▲上行き 2〜5F」「▼下行き 1F」。app.js の renderStairGuides)。
         * 2026-12-18、利用者「階段の上り下りの表示を非表示にできない」。それまで消す手段が無かった。
         * **既定は出す**(触っていない人の地図を変えない)。経路が通る階段の「▲ 2F へ上る」は案内そのものなので、これでは消さない
         */
        stairGuides: true,
        /*
         * 屋外で拡大したときの建物名(2026-09-25、利用者の要望)。
         * それまでは拡大すると**丸ごと消えていた** —— 屋外には入れ替わる部屋名が無いので、
         * 寄った途端に何の建物か分からなくなる。
         *   faded … 図形は消し、名前だけ薄く残す(既定。押せる地点の邪魔をしない)
         *   hidden … これまでどおり消す
         *   shown … 引いたときと同じに出す
         * アプリの `FacilityZoomMode`(GeneralMapNodeRenderer.kt)と同じ値。
         */
        facilityZoomed: 'faded',
        theme: 'system',    // system / light / dark
        /*
         * 暗い配色のとき床の画像も沈めるか(2026-10-29)。**既定は沈めない** —— 振り返りのフェーズ 1 で、暗い配色でも床は明るいままにした
         * (反転すると線の濃さが崩れた)。まぶしい人向けに残す。明るい配色では効かない
         */
        dimFloorImage: false,
        // 場所ごとの色分け(2026-10-30。管理画面で塗った床があれば出す。アプリの「色分け」と同じ。既定は出す)
        areaColors: true,
        /*
         * 軽い表示(2026-10-30、振り返りのフェーズ 2「軽くする」)。影・ぼかし・動き(脈打つ輪など)を止める。
         *   auto … 遅そうな端末だけ入れる(liteActive。メモリ 2GB 以下・4 コア以下・データ節約)
         *   on / off … いつも入れる / 入れない
         */
        liteMode: 'auto',
        /*
         * 便利な機能(2026-11-24、段 20 で Beta として足し、2026-12-24、段 67 で正式に)。表示調整の「便利な機能」の欄で切り替える(map-tuning.js)。
         * **鍵の名前は beta のまま**(変えると、使っている人の設定が消える)。既定は、ボタンや欄が増えるだけの物(メモ・経由地を無制限に)が ON、
         * 見た目が変わる物・カメラ・写真が OFF(アプリの MapPreferences.kt の BetaFeatures と同じ)
         * 配る既定(lib/display-defaults.php)には載せない —— 試すかどうかは閲覧者が自分で決める
         *   betaArrows       … 出発・到着の印を出さず、矢印だけで経路を出す(app.js の drawPath)
         *   betaRoadStart    … 通路の点を地図に出し、出発地にできる
         *   betaRoadGoal     … 通路の点を地図に出し、目的地にできる(2026-11-25。app.js の isGoalableNode)
         *   betaRoadVia      … 通路の点を地図に出し、経由地にできる(2026-12-23、段 66。app.js の isViaableNode。「経由地を使う」が ON のときに効く)
         *   betaMemo        … 場所に自分のメモを書ける(端末の中だけ。Main/room-memo.js)
         *   betaStreetView   … ストリートビューの写真を出す(管理画面で来場者に出していなくても)
         *   betaCamera       … カメラの景色で今いる場所を判断する(Main/scene-locate.js)
         *   betaHighContrast … ハイコントラスト(styles.css の data-km-contrast)
         *   betaMultiVia     … 経由地を無制限に(2026-11-26、段 23-2。app.js の routeVias。「経由地を使う」が ON のときに効く)
         *   (betaRoomCenter「場所の印を部屋の真ん中に」は 2026-11-27 に Release にして外した。段 26-2。app.js の displayPointOf は常に効く)
         *   (betaAutoPaths「見取り図から経路を作る」は 2026-11-27 に Release にして外した。段 27-1。app.js の kmSyncAutoPaths はいつも網を読む)
         *   betaFixedLabels  … 地図を上下左右に動かしても札を動かさない(2026-11-27、段 26-2b。app.js の scheduleDeclutter。拡大・縮小などでは並べ直す)
         *   betaFacilityText … 建物は図形と札の白い地を出さず、名前の字だけ(2026-12-10、段 36-2。app.js の createNodeMarker)
         *   (betaAppUi「検索・経路案内の画面をアプリと同じにする」は 2026-12-13 に Release にして外した。段 38-5。index.php の <html data-km-app-ui> がいつも付く)
         *   betaRouteSteps   … 経路を 1 手ずつ。地図の曲がる所の札を短く(今の手だけ文、ほかは番号の丸)・帯の上に前へ・次へ(2026-12-11、段 37-4。app.js の renderTurnPins・renderRouteSteps)
         */
        betaArrows: false,
        betaRoadStart: false,
        betaRoadGoal: false,
        betaRoadVia: false,
        betaMemo: true,
        betaStreetView: false,
        betaCamera: false,
        betaHighContrast: false,
        betaMultiVia: true,
        betaFixedLabels: false,
        betaFacilityText: false,
        betaRouteSteps: false,
        /*
         * Beta(2026-12-24、段 68。Main/map-layers.js)。撮影した 2・3 階の一部だけの試し。表示調整の「Beta(試し)」の欄
         *   betaLayers      … 地図の上に「航空写真・詳細図・模式図」の切り替えを出す
         *   betaStreetTrial … ストリートビューの点を出す(写真の無い廊下はダミー)
         */
        betaLayers: false,
        betaStreetTrial: false,
        types: {},          // { room: { shape, visible, label, showScale } }
    };

    /*
     * 管理アプリで配った表示調整の既定(2026-10-23、利用者の指示「表示調整が Website に配られ、既定になっているか」)。
     * index.php が <script type="application/json" id="km-display-defaults"> に置く(lib/display-defaults.php の km_display_defaults_for_web)。
     * **上の DEFAULTS を書き換える** —— 閲覧者が自分で変えていない項目と、「既定に戻す」がこの値になる。読めなければ今までの既定のまま
     */
    const DISTRIBUTED_TYPES = {};
    (function applyDistributedDefaults() {
        try {
            const el = document.getElementById('km-display-defaults');
            if (!el) return;
            const distributed = JSON.parse(el.textContent || '{}');
            if (!distributed || typeof distributed !== 'object') return;
            Object.keys(DEFAULTS).forEach(function (key) {
                if (key !== 'types' && typeof distributed[key] === typeof DEFAULTS[key]) DEFAULTS[key] = distributed[key];
            });
            if (distributed.types && typeof distributed.types === 'object') {
                Object.keys(COLORS).forEach(function (type) {
                    const entry = distributed.types[type];
                    if (entry && typeof entry === 'object') DISTRIBUTED_TYPES[type] = entry;
                });
            }
        } catch (e) {
            // 読めないだけ。今までの既定で出す
        }
    })();

    /*
     * 正式にして既定が ON になった物(段 67)。表示調整は 1 つ変えると全部の値を覚えるので、前からの人には「OFF」が残っている。
     * 印(released67)の無い保存では、その値を使わない。次に覚えるときに印が付き、そのあと自分で OFF にした値は残る
     */
    const RELEASED_ON = ['betaMemo', 'betaMultiVia'];

    /** 種類ごとの既定(配ったもの)の写し。読み出しと「既定に戻す」で使う */
    function defaultTypes() {
        const types = {};
        Object.keys(DISTRIBUTED_TYPES).forEach(function (type) {
            types[type] = Object.assign({}, DISTRIBUTED_TYPES[type]);
        });
        return types;
    }
    /**
     * 読み出す。**壊れていたら既定に戻す。**
     *
     * localStorage は閲覧者の手元にあり、古い版の値や手で書き換えた値が入りうる。
     * そこで落ちると**地図が真っ白になる**ので、読めなければ黙って既定へ倒す。
     */
    function load() {
        const tuning = Object.assign({}, DEFAULTS, { types: defaultTypes() });
        try {
            const raw = window.localStorage.getItem(STORAGE_KEY);
            if (!raw) return tuning;
            const stored = JSON.parse(raw);
            if (!stored || typeof stored !== 'object') return tuning;
            Object.keys(DEFAULTS).forEach(function (key) {
                if (key === 'types') return;
                if (stored.released67 !== true && RELEASED_ON.indexOf(key) >= 0) return;
                if (typeof stored[key] === typeof DEFAULTS[key]) tuning[key] = stored[key];
            });
            if (stored.types && typeof stored.types === 'object') {
                Object.keys(COLORS).forEach(function (type) {
                    const entry = stored.types[type];
                    // 自分で変えた種類は、その値を配った既定の上に重ねる
                    if (entry && typeof entry === 'object') tuning.types[type] = Object.assign({}, DISTRIBUTED_TYPES[type] || {}, entry);
                });
            }
        } catch (e) {
            // 読めないだけ。**地図は出す**
        }
        return tuning;
    }

    function save(tuning) {
        try {
            window.localStorage.setItem(STORAGE_KEY, JSON.stringify(Object.assign({}, tuning, { released67: true })));
        } catch (e) {
            // 保存できなくても今の表示は変えない(プライベートウィンドウなど)
        }
    }

    /* ------------------------------------------------ 図形 */

    /**
     * 図形を SVG のパスにする。中心 (0,0)、外接半径 r。
     * `drawNodeShape()` と同じ比率にしてある(面積感を揃えるための係数も同じ)。
     */
    function shapePath(shape, r) {
        function polygon(radius, sides, startDeg) {
            const points = [];
            for (let i = 0; i < sides; i++) {
                const a = (startDeg + i * 360 / sides) * Math.PI / 180;
                points.push((radius * Math.cos(a)).toFixed(2) + ',' + (radius * Math.sin(a)).toFixed(2));
            }
            return 'M' + points.join('L') + 'Z';
        }

        switch (shape) {
            case 'square': {
                const h = r * 0.85;
                return 'M' + (-h) + ',' + (-h) + 'h' + (h * 2) + 'v' + (h * 2) + 'h' + (-h * 2) + 'Z';
            }
            case 'triangle': return polygon(r * 1.15, 3, -90);
            case 'diamond': return polygon(r * 1.1, 4, -90);
            case 'hexagon': return polygon(r, 6, -90);
            case 'star': {
                const points = [];
                for (let i = 0; i < 10; i++) {
                    const radius = i % 2 === 0 ? r : r * 0.45;
                    const a = (-90 + i * 36) * Math.PI / 180;
                    points.push((radius * Math.cos(a)).toFixed(2) + ',' + (radius * Math.sin(a)).toFixed(2));
                }
                return 'M' + points.join('L') + 'Z';
            }
            case 'pin': {
                const head = r * 0.72;
                const cy = -r * 0.28;
                const foot = cy + head * 0.62;
                return 'M0,' + r
                    + 'L' + (-head * 0.78).toFixed(2) + ',' + foot.toFixed(2)
                    + 'L' + (head * 0.78).toFixed(2) + ',' + foot.toFixed(2) + 'Z'
                    + 'M0,' + cy.toFixed(2) + 'm' + (-head).toFixed(2) + ',0'
                    + 'a' + head.toFixed(2) + ',' + head.toFixed(2) + ' 0 1,0 ' + (head * 2).toFixed(2) + ',0'
                    + 'a' + head.toFixed(2) + ',' + head.toFixed(2) + ' 0 1,0 ' + (-head * 2).toFixed(2) + ',0';
            }
            case 'circle':
            default:
                return 'M0,' + (-r) + 'a' + r + ',' + r + ' 0 1,0 0,' + (r * 2)
                    + 'a' + r + ',' + r + ' 0 1,0 0,' + (-r * 2);
        }
    }

    window.KM_MAP_STYLE = {
        COLORS: COLORS,
        DOOR: DOOR,
        LABELS: LABELS,
        SHAPES: SHAPES,
        SHAPE_LABELS: SHAPE_LABELS,
        DEFAULT_SHAPES: DEFAULT_SHAPES,
        DEFAULT_SIZES: DEFAULT_SIZES,
        DEFAULTS: DEFAULTS,
        defaultTypes: defaultTypes,
        MEDIUM_SCALE: MEDIUM_SCALE,
        HIGH_SCALE: HIGH_SCALE,
        MIN_SCALE: MIN_SCALE,
        MAX_SCALE: MAX_SCALE,
        APP_PX: APP_PX,
        WEB_SIZE_RATIO: WEB_SIZE_RATIO,
        devicePixelRatio: devicePixelRatio,
        px: px,
        scaleForZoom: scaleForZoom,
        zoomForScale: zoomForScale,
        defaultShowScale: defaultShowScale,
        hideScale: hideScale,
        shapePath: shapePath,
        load: load,
        save: save,

        /** 種類の設定を、既定で埋めて返す。 */
        typeSetting: function (tuning, type) {
            const stored = (tuning.types && tuning.types[type]) || {};
            return {
                shape: SHAPES.indexOf(stored.shape) >= 0 ? stored.shape : (DEFAULT_SHAPES[type] || 'circle'),
                visible: stored.visible === undefined ? true : stored.visible !== false,
                label: stored.label === undefined ? null : stored.label !== false,
                size: typeof stored.size === 'number' ? stored.size : (DEFAULT_SIZES[type] || 100),
                showScale: typeof stored.showScale === 'number' ? stored.showScale : null,
            };
        },

        color: function (type) {
            return COLORS[type] || '#94A3B8';
        },

        /**
         * 「文字」のつまみを係数(1 = 等倍)にする。
         *
         * **壊れた値でも倒れないこと。** localStorage は閲覧者の手元にあり、
         * 古い版の値や手で書き換えた値が入りうる。つまみの範囲(50〜260%。2026-10-30 に上を 200 → 260)へ
         * 丸めてから返す —— 0 を書かれると**地図の文字が全部消える**。
         */
        labelScale: function (tuning) {
            const raw = Number(tuning && tuning.labelSize);
            if (!isFinite(raw)) return 1;
            return Math.min(260, Math.max(50, raw)) / 100;
        },

        /**
         * その係数を CSS へ渡す。
         *
         * ラベルは Leaflet の tooltip で、**大きさは CSS が持っている** ——
         * マーカーを作り直しても字は同じ大きさのまま出る。だから
         * 地点(`nodeSize`)のように描き直しでは変えられず、変数側を動かす。
         *
         * **`style="…"` を書かない**(CSP に `'unsafe-inline'` が無い)。
         * `setProperty` は CSSOM の API で、属性を書くのとは別物なので掛からない
         * —— 種類の色を DOM のプロパティで設定しているのと同じ理由。
         */
        applyLabelScale: function (tuning) {
            const root = document.documentElement;
            if (!root) return;
            root.style.setProperty('--km-label-scale', String(this.labelScale(tuning)));
            // 端末の実の 1 画素(段 8-1。札の字・余白・縁はアプリの数 × この長さ。styles.css の .km-label)
            root.style.setProperty('--km-dp', px(1).toFixed(4) + 'px');
        },

        /**
         * その倍率でこの種類を出すか。
         *
         * **層の設定は倍率とは別軸**(アプリと同じ)。
         * 「部屋名を消す」を選んだら、どれだけ寄っても出さない。
         */
        isVisible: function (tuning, type, zoom, floor) {
            const setting = this.typeSetting(tuning, type);
            if (!setting.visible) return false;

            if (type === 'facility' || type === 'room') {
                if (!tuning.roomNames) return false;
            } else if (type === 'wifi_router') {
                if (!tuning.accessPoints) return false;
            } else if (type === 'road') {
                if (!tuning.roadGraph) return false;
            }

            const scale = scaleForZoom(zoom);
            const start = setting.showScale === null ? defaultShowScale(type) : setting.showScale;
            if (scale < start) return false;

            if (scale < hideScale(type)) return true;
            // 拡大して消える側に入った建物名。**屋外だけ**、設定に応じて残す(薄くするのは facilityFaded)
            return String(floor) === 'outside' && this.facilityZoomMode(tuning) !== 'hidden';
        },

        /**
         * イベント中の**イベントの地点**(企画・臨時の名前・ポスター・一時地点)を出すか(2026-11-07、利用者の指示「イベント中のみ出しましょう」)。
         * いちばん引いた倍率(-1)では部屋の点を出さないので、イベントの地点も消えていた。**表示を始める倍率だけを無視**し、
         * 種類を外す・部屋名を消す(層の設定)と、建物名が拡大で消える倍率は今までどおり効かせる。イベント中でなければ呼ばない
         */
        eventVisible: function (tuning, type, zoom, floor) {
            if (this.isVisible(tuning, type, zoom, floor)) return true;
            const setting = this.typeSetting(tuning, type);
            if (!setting.visible) return false;
            if ((type === 'facility' || type === 'room') && !tuning.roomNames) return false;
            // 通路の点・ルーターはイベントの地点にならない(層の設定どおり)
            if (type === 'road' || type === 'wifi_router') return false;
            return scaleForZoom(zoom) < hideScale(type);
        },

        /**
         * 地点ごとの表示の優先度で出すか(2026-11-23、段 7。lib/map-node-display.php。アプリの GeneralMapNodeRenderer も同じ決まり)。
         * priority: 1 = 高(種類の「表示を始める倍率」を無視して出す。いちばん引いても出る)・2 = 中(今まで通り)・
         * 3 = 低(種類の開始の倍率の 2 倍、ただし 1 倍以上まで寄ったら出す)。層の設定・建物名が拡大で消える倍率は今までどおり効く
         */
        priorityVisible: function (tuning, type, zoom, floor, priority) {
            if (priority === 1) return this.eventVisible(tuning, type, zoom, floor);
            if (!this.isVisible(tuning, type, zoom, floor)) return false;
            if (priority !== 3) return true;
            const setting = this.typeSetting(tuning, type);
            const start = setting.showScale === null ? defaultShowScale(type) : setting.showScale;
            return scaleForZoom(zoom) >= Math.max(start * 2, MEDIUM_SCALE);
        },

        /**
         * 軽い表示を入れるか。env は { deviceMemory, cores, saveData }(navigator から。無い値は undefined)。
         * auto のときは**分かっている値だけ**で決める(deviceMemory は Chrome だけ。分からなければ入れない)
         */
        liteActive: function (tuning, env) {
            const mode = tuning && tuning.liteMode;
            if (mode === 'on') return true;
            if (mode === 'off') return false;
            const e = env || {};
            if (e.saveData === true) return true;
            if (typeof e.deviceMemory === 'number' && e.deviceMemory > 0 && e.deviceMemory <= 2) return true;
            return typeof e.cores === 'number' && e.cores > 0 && e.cores <= 4;
        },

        /** 屋外で拡大したときの建物名の扱い。**知らない値は既定(薄く)へ倒す。** */
        facilityZoomMode: function (tuning) {
            const value = tuning && tuning.facilityZoomed;
            return value === 'hidden' || value === 'shown' ? value : 'faded';
        },

        /**
         * いま建物名を**薄く**出す状態か。図形を消し、名前を薄く、押せなくする
         * (`styles.css` の `.km-facility-faded`)。屋外だけ。
         */
        facilityFaded: function (tuning, zoom, floor) {
            return String(floor) === 'outside'
                && this.facilityZoomMode(tuning) === 'faded'
                && scaleForZoom(zoom) >= hideScale('facility');
        },
    };
}());
