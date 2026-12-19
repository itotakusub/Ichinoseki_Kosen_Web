// dijkstra.js
// ダイクストラ法を用いた最短経路計算アルゴリズム

/*
 * ======== 経路の重み ========(2026-09-25 に1か所へまとめた)
 *
 * **アプリ(`RouteSearch.kt` の `RouteWeights`)と同じ値・同じ意味。** 片方だけ直すと、
 * アプリと Website で違う道を案内する(check.php の route-weights が突き合わせる)。
 * あちらはメートルで持ち px/m(既定 10)を掛けて使う。こちらは画素で持つので、掛けた後の値を置く。
 *
 *   floorTransferPx       … 階段・エレベーター 1 層ぶん(20m)。0 にしない —— 階の移動がタダになると、
 *                            同じ階を少し歩けば済む場面でも上り下りする経路が選ばれる
 *   entranceTransferPx    … 屋内外の出入り 1 回ぶん。**A 屋内優先**で 3m → 15m に上げた(利用者の指示)。
 *                            3m だと「外へ出て入り直す」がほぼタダで、中に道があっても外回りが選ばれた
 *   outsideMultiplier     … 屋外の道の重み。**A 屋内優先**(1.3 倍)
 *   noRoomPassThrough     … **B 部屋を通り抜けない**。部屋は出発地・目的地のときだけ通る
 *                            (通れる道がそれしか無いときは、黙って通り抜けを許す —— 経路を消さない)
 *   verticalPenalty       … エレベーター優先・階段優先で、好みでない方にかける倍率
 *   fewerFloorsMultiplier … **C 階の移動を減らす**(設定)。1 層ぶんの重みにかける
 *   rainOutsideMultiplier … **D 雨の日モード**(設定)。屋外の道にさらにかける
 *
 * 値は管理アプリで試せる(アプリの設定「経路の重み(管理)」)。**将来は、管理アプリで決めた値を
 * 一般の既定として配る予定**(map-data の routeWeights)。そのときもこの形で受け取る。
 */
const KM_ROUTE_WEIGHTS = Object.freeze({
    floorTransferPx: 200,         // 20m × 10px/m
    entranceTransferPx: 150,      // 15m × 10px/m
    outsideMultiplier: 1.3,
    noRoomPassThrough: true,
    verticalPenalty: 4,
    fewerFloorsMultiplier: 2,
    rainOutsideMultiplier: 3,
});

/** 建物の出入口を自動で選ぶときの距離の上限(地図の単位。段 7。lib/map-check.php の KM_MAP_CHECK_FACILITY_ENTRANCE_MAX と同じ) */
const KM_FACILITY_ENTRANCE_MAX_PX = 100;

// 以前の名前。検査や他のファイルが読んでいるので残す(値は上の表から取る)
const KM_FLOOR_TRANSFER_PX = KM_ROUTE_WEIGHTS.floorTransferPx;
const KM_ENTRANCE_TRANSFER_PX = KM_ROUTE_WEIGHTS.entranceTransferPx;

/*
 * エレベーター優先・階段優先(2026-09-22、利用者の要望)。**アプリ(`RouteSearch.kt`)と同じ値。**
 *
 * 選ばれなかった方を**重くするだけで、外さない。** 外すと「その建物にはエレベーターが無い」
 * 「階段が閉じている」場面で経路そのものが消え、**案内が壊れたように見える。**
 * 4 倍だと 1 層ぶんが 20m → 80m 相当。少し遠回りでも好みの方を通り、
 * 好みの方が無ければ黙ってもう一方を使う。
 */
const KM_VERTICAL_PENALTY = KM_ROUTE_WEIGHTS.verticalPenalty;

/** 縦の移動の好み。'any'(指定なし)/ 'elevator' / 'stairs'。 */
const KM_VERTICAL_MODES = ['any', 'elevator', 'stairs'];

/**
 * 重みを読む。**知らない値・壊れた値は既定へ倒す**(将来は配信データから来る。何が入っていても落ちない)。
 * 倍率は 1 未満にさせない —— 屋外を軽くすると「屋内優先」が逆に効く。
 */
function kmRouteWeights(source) {
    const w = Object.assign({}, KM_ROUTE_WEIGHTS);
    if (!source || typeof source !== 'object') return w;
    const positive = function (key, min) {
        const v = Number(source[key]);
        if (Number.isFinite(v) && v >= min) w[key] = v;
    };
    positive('floorTransferPx', 1);
    positive('entranceTransferPx', 0);
    positive('outsideMultiplier', 1);
    positive('verticalPenalty', 1);
    positive('fewerFloorsMultiplier', 1);
    positive('rainOutsideMultiplier', 1);
    if (typeof source.noRoomPassThrough === 'boolean') w.noRoomPassThrough = source.noRoomPassThrough;
    return w;
}
class Dijkstra {
    /**
     * @param {object} nodes
     * @param {Array}  edges
     * @param {{vertical?: string, fewerFloors?: boolean, rain?: boolean, weights?: object}} [options]
     *   vertical: 'any' | 'elevator' | 'stairs'
     *   fewerFloors: C 階の移動を減らす / rain: D 雨の日モード(どちらも閲覧者の設定)
     *   weights: 重みの上書き(既定は KM_ROUTE_WEIGHTS)
     */
    constructor(nodes, edges, options) {
        this.nodes = nodes;
        this.adjacencyList = {};
        const vertical = String((options && options.vertical) || 'any');
        // 知らない値は「指定なし」に倒す(localStorage は閲覧者の手元にあり、何でも入りうる)
        this.vertical = KM_VERTICAL_MODES.indexOf(vertical) >= 0 ? vertical : 'any';
        this.fewerFloors = !!(options && options.fewerFloors === true);
        this.rain = !!(options && options.rain === true);
        this.weights = kmRouteWeights(options && options.weights);

        /*
         * イベントモードで閉じられた経路・地点は、**隣接リストに載せない**。
         *
         * 配信データ側では閉じたエッジも消さずに closed を立てて送っている
         * (地図に破線で残して理由を見せるため)。ここで弾くのは経路計算だけ。
         *
         * 「通行止めのせいで経路が無い」ことを呼び出し側が言い分けられるよう、
         * 弾いた本数を数えておく(0 なら、経路が無い理由は通行止めではない)。
         */
        this.blockedByEvent = 0;

        // 隣接リストの初期化。閉じた地点はそもそも作らない(誰からも辿れなくなる)
        for (const nodeId in nodes) {
            if (nodes[nodeId] && nodes[nodeId].closed) {
                this.blockedByEvent += 1;
                continue;
            }
            this.adjacencyList[nodeId] = [];
        }

        // 無向グラフとしてエッジを登録
        for (const edge of edges) {
            /*
             * **壁は通れない。**
             *
             * 壁のノードを持つようになった(2026-09-03)ので、壁を繋ぐ線も
             * エッジとして届く。地図には描くが、経路には載せない ——
             * 載せると**案内が壁を通り抜ける。**
             *
             * 判定はサーバーが済ませている(両端が `wall` の線だけ)。
             * ここで種類を見に行かないのは、アプリと Web で判定が分かれるのを避けるため。
             *
             * **通行止めと数えない。** これは会期の都合ではなく地形なので、
             * 「通行止めのせいで経路がありません」と言うと嘘になる。
             */
            if (edge.wall) {
                continue;
            }
            if (edge.closed) {
                this.blockedByEvent += 1;
                continue;
            }
            if (this.adjacencyList[edge.source] && this.adjacencyList[edge.target]) {
                const weight = edge.distance * this.outsideFactor(nodes[edge.source], nodes[edge.target]);
                this.adjacencyList[edge.source].push({ node: edge.target, weight: weight });
                // 逆方向の経路も登録
                this.adjacencyList[edge.target].push({ node: edge.source, weight: weight });
            }
        }

        /*
         * ---- 線として引かれていない繋がりを足す(2026-09-05、利用者の指摘)----
         *
         * **屋外から建物の中への案内が必ず失敗していた。**
         *
         * アプリ(`RouteSearch.kt`)は、保存された線に加えて
         * **階段と出入口を「接続ID」(`transferGroupId`)で結ぶ辺**を、
         * 探索のたびに自分で足している。線を引かなくても、同じ接続IDを持つ
         * 1F 側と屋外側の出入口が繋がる、という作りになっている。
         *
         * Website は**保存された線だけ**でグラフを組んでいた。屋外と 1F を繋ぐ線は
         * どこにも無いので、外から中(または中から外)は**常に「経路が見つかりません」**。
         * アプリで通るのに Website で通らないのはこれが理由だった。
         *
         * ここで同じ辺を足す。**判定はアプリに合わせる** ——
         * 別の繋ぎ方をすると、今度は「アプリと違う道を案内する」ことになる。
         */
        this.entranceTransfers = 0;
        this.stairTransfers = 0;
        this.addTransferEdges(nodes);
    }

    /**
     * エレベーターか。**種類は階段と同じ `stairs`** で、見分けるものが名前しか無い
     * (本番の実測: `transfer_group_id` が「エレベーター 4号棟」・`type2` が「エレベーター」)。
     * アプリの `isElevatorNode` と同じ判定にしてある。
     */
    static isElevator(node) {
        if (!node) return false;
        const text = [node.transferGroupId, node.title, node.name, node.subtitle, node.type2]
            .map(function (v) { return String(v || '').toLowerCase(); })
            .join(' ');
        return text.indexOf('エレベーター') >= 0 || text.indexOf('elevator') >= 0;
    }

    /**
     * 縦の移動 1 本にかける倍率。**好みでない方を重くするだけで、外さない。**
     * 外すと、片方しか無い建物で経路が消える。
     */
    verticalMultiplier(node) {
        if (this.vertical === 'any') return 1;
        const wantsElevator = this.vertical === 'elevator';
        return Dijkstra.isElevator(node) === wantsElevator ? 1 : this.weights.verticalPenalty;
    }

    /**
     * 屋外の道にかける倍率(A 屋内優先・D 雨の日)。**両端とも屋外の線だけ**に効かせる。
     */
    outsideFactor(a, b) {
        if (!a || !b || !Dijkstra.isOutside(a.floor) || !Dijkstra.isOutside(b.floor)) return 1;
        return this.weights.outsideMultiplier * (this.rain ? this.weights.rainOutsideMultiplier : 1);
    }

    /** 接続ID。空なら「指定なし」。 */
    static transferId(node) {
        return String((node && node.transferGroupId) || '').trim().toLowerCase();
    }

    /**
     * 階段をまとめる鍵。
     *
     * **接続IDが無ければ名前で寄せる**(アプリの `routeStairTransferKey` と同じ)。
     * 接続IDを付ける前からある地図でも、同じ名前の階段は繋がってほしいため。
     */
    static stairKey(node) {
        const id = Dijkstra.transferId(node);
        if (id) return id;
        const title = String((node && (node.title || node.name)) || '').trim();
        const fallback = title || String((node && node.subtitle) || '').trim();
        return fallback.toLowerCase();
    }

    /**
     * 階の番号。屋外(`outside`)のように数にできない階は null。
     * Website の階は `"1"`〜`"5"` と `"outside"`(アプリは `"1F"` と `"OUTSIDE"`)。
     */
    static floorNumber(floor) {
        const n = Number(String(floor).replace(/F$/i, ''));
        return Number.isFinite(n) ? n : null;
    }

    static isOutside(floor) {
        return String(floor).toLowerCase() === 'outside';
    }

    /**
     * 建物の階か(2026-09-24。`lib/building-floors.php` の id)。**平面図 1 枚が 1 つの階。**
     * アプリ(`BuildingFloorCatalog.kt` の `isBuildingFloor`)と同じ規則。
     */
    static isBuildingFloor(floor) {
        return /^bldg_/i.test(String(floor));
    }

    addTransferEdges(nodes) {
        /*
         * **閉じた地点は最初から数えない。**
         * 隣接リストを作っていない地点(イベントで閉じた地点)を繋ぐと、
         * 塞いだはずの階段や出入口を経路が素通りする。
         */
        const usable = [];
        for (const id in nodes) {
            const node = nodes[id];
            if (!node || !this.adjacencyList[id]) continue;
            usable.push({ id: String(id), node: node });
        }

        const link = (entries, weight) => {
            this.adjacencyList[entries[0]].push({ node: entries[1], weight: weight });
            this.adjacencyList[entries[1]].push({ node: entries[0], weight: weight });
        };

        /** 同じ鍵のものを総当たりで繋ぐ(アプリの `addTransferPairs` と同じ)。 */
        const pairUp = (type, keyOf, canConnect, weightOf, onLink) => {
            const groups = new Map();
            usable.forEach((entry) => {
                if (String(entry.node.type) !== type) return;
                const key = keyOf(entry.node);
                if (!key) return;   // 鍵が無いものは繋がない(全部が1つに繋がってしまう)
                if (!groups.has(key)) groups.set(key, []);
                groups.get(key).push(entry);
            });

            groups.forEach((group) => {
                for (let i = 0; i < group.length; i++) {
                    for (let j = i + 1; j < group.length; j++) {
                        const a = group[i];
                        const b = group[j];
                        if (!canConnect(a.node, b.node)) continue;
                        link([a.id, b.id], weightOf(a.node, b.node));
                        onLink();
                    }
                }
            });
        };

        // 階段。屋外は階段で繋がない。またぐ層の数だけ重みを積む
        pairUp(
            'stairs',
            Dijkstra.stairKey,
            (a, b) => String(a.floor) !== String(b.floor)
                && !Dijkstra.isOutside(a.floor) && !Dijkstra.isOutside(b.floor),
            (a, b) => {
                const from = Dijkstra.floorNumber(a.floor);
                const to = Dijkstra.floorNumber(b.floor);
                const layers = (from === null || to === null) ? 1 : Math.abs(to - from);
                // 片側でもエレベーターなら、その乗り換えはエレベーターとして扱う
                // (同じ接続IDで結ぶので、両端は同じ設備になる)
                const multiplier = Math.max(
                    this.verticalMultiplier(a),
                    this.verticalMultiplier(b)
                );
                const fewer = this.fewerFloors ? this.weights.fewerFloorsMultiplier : 1;
                return Math.max(1, layers) * this.weights.floorTransferPx * multiplier * fewer;
            },
            () => { this.stairTransfers += 1; }
        );

        /*
         * 出入口。**接続IDだけで結ぶ**(アプリの `routeEntranceTransferKey` と同じ ——
         * 名前で寄せない)。「玄関」という名前は建物ごとに在りうるので、
         * 名前で繋ぐと**別の建物の中へ出てしまう。**
         *
         * 繋ぐのは 1F と屋外の組だけ。2F と屋外を繋ぐ出入口は今のところ扱わない。
         */
        pairUp(
            'entrance',
            Dijkstra.transferId,
            (a, b) => {
                const floors = [String(a.floor), String(b.floor)];
                if (floors[0] === floors[1]) return false;
                /*
                 * 建物の階(2026-09-24)。平面図 1 枚が 1 つの階になったので、
                 * **その中の出入口は屋外(や 1F)と繋ぐ**。接続IDが同じものだけなので、
                 * 別の建物へ出ることはない。
                 */
                if (floors.some(Dijkstra.isBuildingFloor)) return true;
                return floors.some(Dijkstra.isOutside)
                    && floors.some((f) => Dijkstra.floorNumber(f) === 1);
            },
            () => this.weights.entranceTransferPx,
            () => { this.entranceTransfers += 1; }
        );
    }

    /**
     * 最短経路を検索します
     * @param {string} startNodeId 
     * @param {string} endNodeId 
     * @returns {string[] | null} 経路のノードID配列。経路がない場合はnull
     */
    findShortestPath(startNodeId, endNodeId) {
        /*
         * **B 部屋を通り抜けない**(2026-09-25、利用者の指示)。部屋は出発地・目的地のときだけ通る。
         * 部屋どうしが線で繋がっていると、教室の中を突っ切る経路になりうるため。
         *
         * **それで道が無くなるなら、通り抜けを許してもう一度探す。** ホールや吹き抜けを「部屋」として
         * 描いてあり、そこを通らないと行けない場所がある —— 経路を消すより、通り抜けて案内する方がよい
         * (エレベーター優先と同じ考え方)。どちらになったかは roomPassThroughUsed に残す。
         *
         * 探し直すときも、**先に「部屋だけ許す」で探す**(2026-12-19、段 51)。一度に全部を許すと、実習工場の中の部屋を
         * 通るための探し直しで、途中の 1号棟の印まで通れることになり、外の図で線が建物の上を横切っていた。
         * アプリは建物の印を経路のグラフに入れないので、これで同じ道になる
         */
        this.roomPassThroughUsed = false;
        if (this.weights.noRoomPassThrough) {
            const strict = this.searchPath(startNodeId, endNodeId, true);
            if (strict) return strict;
            const roomsOnly = this.searchPath(startNodeId, endNodeId, 'buildings');
            if (roomsOnly) {
                this.roomPassThroughUsed = true;
                return roomsOnly;
            }
            const loose = this.searchPath(startNodeId, endNodeId, false);
            this.roomPassThroughUsed = loose !== null;
            return loose;
        }
        return this.searchPath(startNodeId, endNodeId, false);
    }

    /**
     * 建物を出発地・行き先にしたとき、代わりに経路を始める・終える出入口(2026-11-23、段 7。利用者の決定
     * 「出入り口ノードがあるため接続していない建物は、近い出入口へ案内する。どの出入口かは建物ごとに設定できるように」)。
     *
     * - 地図エディタで出入口を選んであれば、それ(通れるものだけ)
     * - 選んでいなくて、建物が線を 1 本も持たなければ、同じ階の**距離 100 以内**のいちばん近い出入口 3 つ(線を持つものだけ)。
     *   本番で測った: 建物と自分の出入口は 18〜76、寮・A〜E 棟・川からほかの建物の出入口は 116 以上(11-23)
     * - 「通路の点検を外す」(わざと結んでいない)建物も、出入口を選んでいなければ近い出入口まで案内する
     *   (2026-11-23、段 8-2。再検証 N4: 6号棟・総合情報センターが候補に出るのに「経路が見つかりませんでした」になっていた。
     *   利用者の選択「外の出入口まで案内」。建物の中へは入らない —— 線は出入口で止める。route-view.js の routeLinePoints)
     * - 地図に出さない地点は、出入口を選んでいなければ案内しない
     * - 建物ではない・線を持つ建物(今まで通り直接つながる)は空
     */
    facilityEntrances(nodeId) {
        const node = this.nodes[nodeId];
        if (!node || String(node.type) !== 'facility') return [];
        const usable = (id) => !!this.nodes[id] && Array.isArray(this.adjacencyList[id]) && this.adjacencyList[id].length > 0;
        const listed = (Array.isArray(node.entrances) ? node.entrances : []).map(String).filter(usable);
        if (listed.length > 0) return listed;
        if ((this.adjacencyList[nodeId] || []).length > 0 || node.displayHidden || node.hidden) return [];
        const distance = (id) => Math.hypot(Number(this.nodes[id].x) - Number(node.x), Number(this.nodes[id].y) - Number(node.y));
        return Object.keys(this.nodes)
            .filter((id) => String(this.nodes[id].type) === 'entrance' && String(this.nodes[id].floor) === String(node.floor) && usable(id) && distance(id) <= KM_FACILITY_ENTRANCE_MAX_PX)
            .sort((a, b) => distance(a) - distance(b))
            .slice(0, 3);
    }

    /**
     * 出入口と同じ接続 ID を持つ、別の階の出入口(建物の中の側)。線のあるものだけ。接続 ID が無ければ空
     */
    entranceTwins(entranceId) {
        const e = this.nodes[entranceId];
        const group = Dijkstra.transferId(e);
        if (!group) return [];
        return Object.keys(this.nodes).filter((id) => {
            const n = this.nodes[id];
            return id !== String(entranceId) && String(n.type) === 'entrance' && Dijkstra.transferId(n) === group
                && String(n.floor) !== String(e.floor) && Array.isArray(this.adjacencyList[id]) && this.adjacencyList[id].length > 0;
        });
    }

    /**
     * 経路を探す(画面はこれを呼ぶ)。建物は facilityEntrances の出入口を試し、いちばん短い経路の前後に建物を付けて返す
     * (帯の到着・出発は建物の名前のまま。線は出入口から建物の印まで引く)。出入口を使ったかは facilityEntranceUsed に残す
     */
    findRoute(startNodeId, endNodeId) {
        const starts = this.endpointDoors(startNodeId);
        const ends = this.endpointDoors(endNodeId);
        this.facilityEntranceUsed = starts.facility || ends.facility;
        if (!this.facilityEntranceUsed) return this.findShortestPath(startNodeId, endNodeId);
        const found = this.bestDoorRoute(startNodeId, endNodeId, starts, ends, (s, e) => {
            const path = this.findShortestPath(s, e);
            return path ? { path: path, cost: this.lastPathCost, pass: this.roomPassThroughUsed } : null;
        });
        this.roomPassThroughUsed = found ? found.pass : false;
        if (!found) return null;
        this.lastPathCost = found.cost;
        return found.path;
    }

    /**
     * 経路の端にする点(2026-12-10、findRoute から切り出した。経路のデバッグの Main/route-debug-solver.js も使う)。
     * 建物で出入口があれば {facility: true, doors: [{node: 経路の端, door: 外の出入口}]}、それ以外は {facility: false, doors: [自分]}。
     *
     * 出入口と同じ組の**中の出入口**でも着いた(発った)ことにする(2026-11-23、段 8-2 の本番の確かめ。利用者の選択「中の出入口で到着にする」)。
     * 2号棟は中を通って 1F の出入り口まで 758 なのに、外へ出る重み(entranceTransferPx)が足され、外を回る 890 の経路になっていた。
     * 中から来た人は中の出入口でもう建物に着いている。長さは「建物の点から外の出入口まで」で数える(外の出入口と同じ)。
     * 画面は route-view.js の routeNodeFloors で、建物の点を中の出入口の階として数える。
     * 中の出入口を使うのは、建物が**自分の出入口として選んだもの**(地図エディタの「出入口」。node.entrances)だけ。
     * 近いものを自動で借りたとき(6号棟 → 5号棟の出入口)の中の側は別の建物の中なので、そこで「到着」にしない
     */
    endpointDoors(nodeId) {
        const list = this.facilityEntrances(nodeId);
        if (list.length === 0) return { facility: false, doors: [{ node: nodeId, door: nodeId }] };
        const facility = this.nodes[nodeId];
        const own = new Set((facility && Array.isArray(facility.entrances) ? facility.entrances : []).map(String));
        const doors = [];
        list.forEach((id) => {
            doors.push({ node: id, door: id });
            if (own.has(String(id))) this.entranceTwins(id).forEach((twin) => doors.push({ node: twin, door: id }));
        });
        return { facility: true, doors: doors };
    }

    /**
     * 建物の点から出入口まで(2026-11-23、段 8-2。再検証の段 7 の 2号棟)。出入口ごとの長さに足す。
     * 足さないと、建物の裏側の出入口でも、そこまでが少し短ければ選ばれる
     */
    facilityLeg(facilityId, entranceId) {
        const f = this.nodes[facilityId];
        const e = this.nodes[entranceId];
        return f && e ? Math.hypot(Number(f.x) - Number(e.x), Number(f.y) - Number(e.y)) : 0;
    }

    /**
     * 出入口の組み合わせから、いちばん短い経路を選ぶ(findRoute と経路のデバッグで共通)。
     * leg(s, e) は {path, cost, pass} か null。並び順と「より短いときだけ入れ替える」は findRoute のまま(同じ長さなら先の組)。
     * 端が同じ点の組は通り抜けなし(2026-12-10。以前は前の探索の roomPassThroughUsed が残っていた)
     */
    bestDoorRoute(startNodeId, endNodeId, starts, ends, leg) {
        let best = null;
        let bestCost = Infinity;
        for (const sd of starts.doors) {
            for (const ed of ends.doors) {
                const s = sd.node;
                const e = ed.node;
                const found = s === e ? { path: [s], cost: 0, pass: false } : leg(s, e);
                if (!found) continue;
                const cost = found.cost
                    + (starts.facility ? this.facilityLeg(startNodeId, sd.door) : 0)
                    + (ends.facility ? this.facilityLeg(endNodeId, ed.door) : 0);
                if (cost < bestCost) {
                    best = found;
                    bestCost = cost;
                }
            }
        }
        if (!best) return null;
        let path = best.path;
        if (starts.facility) path = [startNodeId].concat(path);
        if (ends.facility) path = path.concat([endNodeId]);
        return { path: path, cost: bestCost, pass: best.pass };
    }

    /**
     * 出発地から行ける点の集まり(2026-12-19、段 49。経路が無いときに「近くまで案内」を探す)。長さは見ない。
     * findRoute が引けるかと同じ決まり: 建物は出入口から始める・「通り抜け」を禁じた部屋は、入れるがその先へは進まない
     * @returns {Set<string>}
     */
    reachableFrom(startNodeId) {
        const seen = new Set();
        const stack = [];
        this.endpointDoors(startNodeId).doors.forEach((d) => {
            const id = String(d.node);
            if (this.adjacencyList[id] && !seen.has(id)) { seen.add(id); stack.push(id); }
        });
        const starts = new Set(seen);
        while (stack.length > 0) {
            const id = stack.pop();
            if (!starts.has(id) && this.isAvoidedRoom(id, false)) continue;
            this.adjacencyList[id].forEach((edge) => {
                const next = String(edge.node);
                if (!seen.has(next)) { seen.add(next); stack.push(next); }
            });
        }
        return seen;
    }

    /** reachableFrom の集まりから、その地点を行き先にできるか(建物は出入口のどれかに着ければよい) */
    canReach(reachable, nodeId) {
        return this.endpointDoors(nodeId).doors.some((d) => reachable.has(String(d.node)));
    }

    /** 部屋か(B の判定)。 */
    isRoom(nodeId) {
        const node = this.nodes[nodeId];
        return !!node && String(node.type) === 'room';
    }

    /** 建物の印か(B で途中に避ける。2026-12-10) */
    isFacility(nodeId) {
        const node = this.nodes[nodeId];
        return !!node && String(node.type) === 'facility';
    }

    /**
     * 途中で避ける部屋か(2026-12-06、段 32-4。利用者の指示書「ドアと経路」の passable)。部屋ごとの「通り抜け」(管理アプリの地点の窓):
     *   未設定 … 今まで通り。まず避けて探し、道が無ければ通り抜けを許して探し直す(avoidRooms のときだけ避ける)
     *   true   … いつでも通ってよい(最初の探し方でも避けない)
     *   false  … 探し直しでも通らない
     * 出発地・目的地は呼ぶ側で除く。
     *
     * 建物の印(facility)も部屋と同じく途中で避ける(2026-12-10、利用者「ルートが教員室をまたいでいる。目的地か出発地だけドアを経由するように」)。
     * 通路の網は、部屋の区画の中にある建物の印(1F の「管理・教育棟」は総務課の区画の中)も部屋と同じく扉で網につなぐ。
     * 部屋しか避けていなかったので「廊下 → 扉 → 建物の印 → 別の扉 → 廊下」と総務課を抜けていた。建物の印に通り抜けの設定は無い(未設定と同じ)
     *
     * @param {boolean|'buildings'} avoidRooms true は部屋も建物の印も避ける・'buildings' は建物の印だけ避ける(段 51)・false は避けない
     */
    isAvoidedRoom(nodeId, avoidRooms) {
        if (this.isFacility(nodeId)) return !!avoidRooms;
        if (!this.isRoom(nodeId)) return false;
        const pass = this.nodes[nodeId].passThrough;
        if (pass === false) return true;
        if (pass === true) return false;
        return avoidRooms === true;
    }

    /**
     * 探索の本体。
     * @param {boolean|'buildings'} avoidRooms 途中で部屋を通らない(出発地・目的地は除く。値は isAvoidedRoom)
     */
    searchPath(startNodeId, endNodeId, avoidRooms) {
        const distances = {};
        const previous = {};
        const priorityQueue = []; 

        /*
         * 出発地・目的地そのものが閉じているなら、探すまでもない。
         * (「その部屋が立入禁止」を経路なしと同じ扱いにする)
         */
        if (!this.adjacencyList[startNodeId] || !this.adjacencyList[endNodeId]) {
            return null;
        }

        // 初期化処理。**閉じた地点はキューに入れない** ——
        // 入れると取り出したときに隣接リストが無く、for...of が落ちる
        for (const nodeId in this.nodes) {
            if (!this.adjacencyList[nodeId]) continue;
            if (nodeId === startNodeId) {
                distances[nodeId] = 0;
                priorityQueue.push({ id: nodeId, priority: 0 });
            } else {
                distances[nodeId] = Infinity;
                priorityQueue.push({ id: nodeId, priority: Infinity });
            }
            previous[nodeId] = null;
        }

        while (priorityQueue.length) {
            // 最短距離のノードをソートして先頭を取り出す
            priorityQueue.sort((a, b) => a.priority - b.priority);
            const currentNode = priorityQueue.shift();
            const currentId = currentNode.id;

            /*
             * **到達不能の判定を先に行う。**
             *
             * 以前は目的地かどうかを先に見ていたため、目的地が到達不能でも
             * 優先度 Infinity のまま取り出された時点で「経路あり」と判断し、
             * **目的地1点だけの偽の経路**([E] のような配列)を返していた。
             * 全域が繋がっているうちは表に出なかったが、イベントモードで
             * 通行止めを入れると普通に起きる(実測で踏んだ)。
             */
            if (currentNode.priority === Infinity) break;

            // 目的地に到達したか
            if (currentId === endNodeId) {
                const path = [];
                let current = endNodeId;
                while (current) {
                    path.unshift(current);
                    current = previous[current];
                }
                // 経路の長さ(重み込み)。建物の出入口をいくつか試して短い方を選ぶのに使う(findRoute。段 7)
                this.lastPathCost = distances[endNodeId];
                return path;
            }

            // 隣接ノードの距離を更新(閉じた地点は上で除いてあるが、念のため守る)
            for (const neighbor of this.adjacencyList[currentId] || []) {
                if (neighbor.node !== endNodeId && neighbor.node !== startNodeId
                    && this.isAvoidedRoom(neighbor.node, avoidRooms)) {
                    continue;
                }
                const alt = distances[currentId] + neighbor.weight;
                if (alt < distances[neighbor.node]) {
                    distances[neighbor.node] = alt;
                    previous[neighbor.node] = currentId;

                    // キューの優先度更新
                    const qi = priorityQueue.findIndex(item => item.id === neighbor.node);
                    if (qi !== -1) {
                        priorityQueue[qi].priority = alt;
                    } else {
                        priorityQueue.push({ id: neighbor.node, priority: alt });
                    }
                }
            }
        }

        return null; // 経路が見つからなかった場合
    }
}
