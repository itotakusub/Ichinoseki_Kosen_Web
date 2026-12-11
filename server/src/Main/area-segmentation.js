/*
 * 場所ごとの色分け(2026-10-30、高専祭の振り返りのフェーズ 1 の 3)。アプリの AreaSegmentation.kt を JS に移したもの。
 *
 * 床の下絵は線画で、部屋は閉じた枠で描かれている。部屋の形のデータは無いので、
 * **線で閉じた区画ごとに番号を振り、中にある地点の種類で区画の種類を決める**(決まりはアプリと同じ):
 *
 *   1. 暗い画素(明るさ BARRIER_LUMINANCE 未満)と、データの壁の線(太さ 3px)を「壁」にする。1px 太らせて切れ目を塞ぐ
 *   2. 壁でない画素を、つながりごとに番号を振る(4 近傍)
 *   3. 画像の端に届いた区画は建物の外、広すぎる区画は漏れとする(段 30-2 から空白の色で塗る。屋内は薄い灰色・外は緑)
 *   4. 種類の画像(段 34。色分けの正本から作る)があれば、区画の中で多い色で種類を決める(classifyByPaint)。
 *      無い階・色の無い区画は中の地点で推し量る(classifyArea)。どちらも管理アプリで手で決めた種類と色が勝つ(applyManualArea)
 *
 * **来場者の端末では動かさない。** 管理画面「地図の色分け」(admin/map-areas.php)が各階を塗って置き、
 * 公開の地図は塗った画像を出すだけ(1600×1200 で数百 ms かかり、遅い端末のズームを邪魔しないように)。
 *
 * 画素は canvas の ImageData と同じ RGBA の並び(Uint8ClampedArray / 長さ = 幅 × 高さ × 4)。
 * 地点と壁の線は**画像の画素の座標**(y は下向き)。純粋な計算だけで、node でも試験する(scripts/js/area-segmentation.test.js)。
 */
(function (root) {
    'use strict';

    const AreaKind = Object.freeze({
        ROOM: 'room', CORRIDOR: 'corridor', STAIRS: 'stairs', UNKNOWN: 'unknown', BUILDING: 'building',
        ROAD: 'road', AMBIGUOUS: 'ambiguous', EXTERIOR: 'exterior', LEAK: 'leak', NONE: 'none',
    });

    const BARRIER_LUMINANCE = 200;
    /** これより広い区画は漏れ(種類の画像で決まらない区画だけ)。段 34 で外の図の値(0.5)は撤廃した */
    const LEAK_FRACTION = 0.2;
    const MIN_AREA_PIXELS = 40;
    const UNKNOWN_MAX_FRACTION = 0.015;
    const SEED_SEARCH_RADIUS = 6;
    const AREA_MARKER_NODE_TYPE = 'area';
    /** 区画を決めるのに使う地点の種類(AreaRendering.kt の AREA_SEED_TYPES) */
    const AREA_SEED_TYPES = ['room', 'facility', 'road', 'stairs', 'entrance', AREA_MARKER_NODE_TYPE];
    /** 手で決める区画の種類(Website の KM_MAP_AREA_KINDS・アプリの MANUAL_AREA_KINDS と同じ語) */
    const MANUAL_AREA_KINDS = ['room', 'corridor', 'stairs', 'building', 'road', 'none'];
    /**
     * 通路の網の点を区画の種にするときの種類(2026-12-07、段 33-8。利用者「網の点を『道』として区画の判定に入れる」)。
     * 道ノードと出入口ノードをやめたので、廊下の区画に階段しか残らず階段の色になっていた。網の点は道として数えるが、
     * 部屋の区画(部屋が 1 つで道が 2 つまで)と外の建物の決めには数えない。押しても開かない。アプリの AREA_NET_SEED_TYPE と同じ
     */
    const NET_SEED_TYPE = 'net';

    /**
     * 区画の種類の画像の番号(段 34、2026-12-07。利用者「区画の種類は色分けの画像で決める」)。
     * 種類の画像は色分けの画像(地図の正本・リポジトリの外)から scripts/map-source-build.ps1 が作る(Main/Picture/paint/・アプリの paint_*)。
     * 番号は auto-paths.js の PAINT と同じ(paintKinds の結果をそのまま渡してもよい)。アプリの AreaPaintTag と同じ
     */
    const PAINT_TAG = Object.freeze({ NONE: 0, ROAD: 1, ROOM: 2, FLOORS: 3, NO_ENTRY: 4, EMPTY: 5, ELEVATOR: 6, WHITE: 7 });
    /** 種類の画像の色(scripts/map-source-lib.js の PAINT_BASE_COLORS。入れない場所は部屋に畳んであるので赤は無い) */
    const PAINT_TAG_COLORS = Object.freeze([
        [PAINT_TAG.ROAD, 0xFFFE6F], [PAINT_TAG.ROOM, 0x74CBFF], [PAINT_TAG.FLOORS, 0x4AFFA8],
        [PAINT_TAG.EMPTY, 0xB3B3B3], [PAINT_TAG.ELEVATOR, 0xFF61FB], [PAINT_TAG.WHITE, 0xFFFFFF],
    ]);
    /** 色の許し(各色 ±16。auto-paths.js の paintKinds と同じ) */
    const PAINT_TAG_TOLERANCE = 16;

    /** 色(0xRRGGBB)。アプリの AreaPalette と同じ値(Okabe-Ito を薄めた色。色覚の型ごとの見え方でも見分けられる) */
    const AreaPalette = Object.freeze({
        ROOM: 0xCDE7F7,
        CORRIDOR: 0xFBF3C4,
        STAIRS: 0xE3B9A6,
        UNKNOWN: 0xE4E7EB,
        BUILDING: 0xC8D2DC,
        ROAD: 0xF4E1BE,
        /** 外の図の空白(芝生・駐車場など。段 30-2)。建物・外の道と色覚の型ごとにも ΔE 12 以上。屋内の階の空白は UNKNOWN の薄い灰色 */
        OUTDOOR_BLANK: 0xA2D394,
        DEBUG_LEAK: 0xF4A6A6,
        DEBUG_UNKNOWN: 0xF9D29D,
        DEBUG_AMBIGUOUS: 0xC9A7F0,
    });

    /** 空白の色(段 30-2)。屋内の階は薄い灰色・外の図は淡い緑(アプリの AreaPalette.blankOf と同じ) */
    function blankOf(outdoor) {
        return outdoor ? AreaPalette.OUTDOOR_BLANK : AreaPalette.UNKNOWN;
    }

    /**
     * 種類の色。段 30-2(2026-12-04、利用者「完全に空白の場所は外以外全て薄い灰色、外は緑」)から、
     * 建物の外・地点の無い区画・漏れ(確かめでないとき)も空白の色で塗る。外の図では名前のない区画も緑。確かめの色は今のまま
     */
    function colorOf(kind, debug, outdoor) {
        switch (kind) {
            case AreaKind.ROOM: return AreaPalette.ROOM;
            case AreaKind.CORRIDOR: return AreaPalette.CORRIDOR;
            case AreaKind.STAIRS: return AreaPalette.STAIRS;
            case AreaKind.UNKNOWN: return debug ? AreaPalette.DEBUG_UNKNOWN : blankOf(outdoor);
            case AreaKind.BUILDING: return AreaPalette.BUILDING;
            case AreaKind.ROAD: return AreaPalette.ROAD;
            case AreaKind.AMBIGUOUS: return debug ? AreaPalette.DEBUG_AMBIGUOUS : AreaPalette.CORRIDOR;
            case AreaKind.LEAK: return debug ? AreaPalette.DEBUG_LEAK : blankOf(outdoor);
            case AreaKind.EXTERIOR:
            case AreaKind.NONE: return blankOf(outdoor);
            default: return null;
        }
    }

    /** 下絵の線か(不透明で暗い)。透明な所は線ではない */
    function isDrawnLine(rgba, p) {
        const i = p * 4;
        if (rgba[i + 3] < 128) return false;
        return ((rgba[i] * 299 + rgba[i + 1] * 587 + rgba[i + 2] * 114) / 1000 | 0) < BARRIER_LUMINANCE;
    }

    function manualAreaKind(value) {
        return MANUAL_AREA_KINDS.indexOf(value) >= 0 ? value : null;
    }

    /**
     * 種類の画像の画素ごとの番号(PAINT_TAG)。透明・ほかの色は 0
     * @returns {Uint8Array}
     */
    function paintTagsOf(rgba, width, height) {
        const total = width * height;
        const out = new Uint8Array(total);
        for (let p = 0; p < total; p++) {
            const i = p * 4;
            if (rgba[i + 3] < 128) continue;
            for (let k = 0; k < PAINT_TAG_COLORS.length; k++) {
                const c = PAINT_TAG_COLORS[k][1];
                if (Math.abs(rgba[i] - ((c >> 16) & 0xFF)) <= PAINT_TAG_TOLERANCE && Math.abs(rgba[i + 1] - ((c >> 8) & 0xFF)) <= PAINT_TAG_TOLERANCE
                    && Math.abs(rgba[i + 2] - (c & 0xFF)) <= PAINT_TAG_TOLERANCE) {
                    out[p] = PAINT_TAG_COLORS[k][0];
                    break;
                }
            }
        }
        return out;
    }

    /** 色の無い画素(入口の印・透かし・線の下)を近くの色で埋めるときに広げる回数 */
    const PAINT_FILL_STEPS = 8;

    /** 色の無い画素(番号 0)を、4 近傍の色で PAINT_FILL_STEPS 回まで広げて埋めた写し。**純粋関数**(アプリの fillPaintTags と同じ) */
    function fillPaintTags(tags, width, height) {
        const total = width * height;
        let filled = Uint8Array.from(tags);
        for (let step = 0; step < PAINT_FILL_STEPS; step++) {
            const next = Uint8Array.from(filled);
            let changed = false;
            for (let p = 0; p < total; p++) {
                if (filled[p] !== 0) continue;
                const x = p % width;
                const v = (x > 0 && filled[p - 1]) || (x < width - 1 && filled[p + 1]) || (p >= width && filled[p - width]) || (p + width < total && filled[p + width]) || 0;
                if (v !== 0) {
                    next[p] = v;
                    changed = true;
                }
            }
            filled = next;
            if (!changed) break;
        }
        return filled;
    }

    /** 種類の画像の番号 → 塗りの種類(段 35。入れない場所は部屋・何もないと白は空白) */
    const KIND_OF_PAINT_TAG = Object.freeze({
        [PAINT_TAG.ROAD]: AreaKind.CORRIDOR, [PAINT_TAG.ROOM]: AreaKind.ROOM, [PAINT_TAG.FLOORS]: AreaKind.BUILDING,
        [PAINT_TAG.NO_ENTRY]: AreaKind.ROOM, [PAINT_TAG.EMPTY]: AreaKind.NONE, [PAINT_TAG.ELEVATOR]: AreaKind.STAIRS, [PAINT_TAG.WHITE]: AreaKind.NONE,
    });

    /**
     * 種類の画像の色の境目を区画の壁にする(段 34)。色分けの画像では、入口の印の無い開口や線の欠けでも塗りの色で区画が分かれている
     * (テクノセンター 1F の入口は線が開いていて、前は透かしが塞いでいた。線だけで分けると廊下が建物の外とつながった)。
     * 線は描かない(塗れば色が切り替わるだけ)。色の無い画素は先に近くの色で埋める(入口の印は片側の色になり、境目は印の中にできる)。
     * 壁にするのは、右か下の隣(線でない)と色が違う画素。アプリの AreaSegmentation.kt の addPaintEdges と同じ
     */
    function addPaintEdges(barrier, line, tags, width, height) {
        const total = width * height;
        const filled = fillPaintTags(tags, width, height);
        for (let p = 0; p < total; p++) {
            const v = filled[p];
            if (line[p] || v === 0) continue;
            const x = p % width;
            const right = x < width - 1 && !line[p + 1] ? filled[p + 1] : 0;
            const down = p + width < total && !line[p + width] ? filled[p + width] : 0;
            if ((right !== 0 && right !== v) || (down !== 0 && down !== v)) barrier[p] = 1;
        }
    }

    /** 押したときに開く地点: 部屋の地点が 1 つならそれ。部屋の地点が無ければ建物の地点が 1 つならそれ */
    function tappableOf(seeds) {
        const roomNodes = seeds.filter((s) => s.type === 'room');
        const rooms = roomNodes.length > 0 ? roomNodes : seeds.filter((s) => s.type === 'facility');
        return rooms.length === 1 ? rooms[0].uuid : null;
    }

    /**
     * 種類の画像の色(区画の中で多い方)から区画の種類を決める(段 34)。返すのは [種類, 押したときに開く地点の uuid か null]、決まらなければ null。
     * - 道 → 廊下(外の道も。段 34 で外の分岐を撤廃)。地点では決めない(2026-12-08。道ノードを撤廃したので、網の点が無いと
     *   図書館 1F の廊下が「部屋が無く階段 1 つ」で階段の色になった。階段室はエレベーターの色に塗られるか廊下と同じ区画なので、本番の 17 階で
     *   道に塗られて階段になる区画は網の点ありで 0 個)
     * - 部屋(入れない場所も)→ 部屋・階あり → 建物(押せるのは tappableOf)・エレベーター → 階段
     * - 何もない(灰)と白 → 塗らない(空白の色。白は建物の外と同じ色だが、区画の印で手で決めた色が効くように「塗らない」にする)
     */
    function classifyByPaint(tag, seeds) {
        switch (tag) {
            case PAINT_TAG.ROAD: return [AreaKind.CORRIDOR, null];
            case PAINT_TAG.ROOM:
            case PAINT_TAG.NO_ENTRY: return [AreaKind.ROOM, tappableOf(seeds)];
            case PAINT_TAG.FLOORS: return [AreaKind.BUILDING, tappableOf(seeds)];
            case PAINT_TAG.ELEVATOR: return [AreaKind.STAIRS, null];
            case PAINT_TAG.EMPTY:
            case PAINT_TAG.WHITE: return [AreaKind.NONE, null];
            default: return null;
        }
    }

    /**
     * 中の地点から区画の種類を推し量る(種類の画像が無い階・色の無い区画)。返すのは [種類, 押したときに開く地点の uuid か null]。
     * 部屋が 1 つで道が 2 つまで・階段が無い → 部屋。部屋が無く階段 → 階段。道・出入口・階段 → 廊下。部屋が 2 つ以上 → あいまい。
     * 段 34(2026-12-07)で外の図の分岐(道 → 道・施設 → 建物・網の点が 3 つ以上なら道)は撤廃した(利用者「Outside のノードの例外を全て撤廃」)
     */
    function classifyArea(seeds) {
        const roomNodes = seeds.filter((s) => s.type === 'room');
        const facilities = seeds.filter((s) => s.type === 'facility');
        const rooms = roomNodes.length > 0 ? roomNodes : facilities;
        const count = (type) => seeds.filter((s) => s.type === type).length;
        const roads = count('road');
        const stairs = count('stairs');
        const entrances = count('entrance');
        // エレベーターでない階段(種の elevator。lib/area-paint.php の km_area_paint_is_elevator。無い入力は階段として数える)
        const plainStairs = seeds.filter((s) => s.type === 'stairs' && s.elevator !== true).length;
        // 通路の網の点(段 33-8。NET_SEED_TYPE)。道として数えるが、部屋・建物の決めには数えない
        const nets = count(NET_SEED_TYPE);
        if (rooms.length === 1 && roads <= 2 && stairs === 0) return [AreaKind.ROOM, rooms[0].uuid];
        /*
         * 階段(エレベーターを除く)が廊下の区画に重なる(同じ区画に道か出入口がある)ときは、道の数によらず廊下の色
         * (2026-11-27、段 26-2。利用者「階段が重なっている場合は常に道の色にする」→ 確かめた答え「階段が廊下の区画に重なる」。
         * それまでは道が 2 つまでなら階段の色で、廊下の一部が茶色になっていた)。道の無い階段室・エレベーターは今までどおり
         */
        if (rooms.length === 0 && plainStairs > 0 && (roads > 0 || entrances > 0 || nets > 0)) return [AreaKind.CORRIDOR, null];
        if (rooms.length === 0 && stairs > 0 && roads <= 2) return [AreaKind.STAIRS, null];
        if (roads > 0 || entrances > 0 || stairs > 0 || (nets > 0 && rooms.length === 0)) return [AreaKind.CORRIDOR, null];
        if (rooms.length >= 2) return [AreaKind.AMBIGUOUS, null];
        return [AreaKind.UNKNOWN, null];
    }

    /**
     * 手で決めた種類と色を当てる。区画の中で最初に指定のある地点(区画の印を先に)を使う。
     * 建物の外と漏れには当てない。種類を「塗らない」にしたら色も付けない。返すのは [種類, 色(0xRRGGBB)か null]
     */
    function applyManualArea(autoKind, seeds) {
        if (autoKind === AreaKind.EXTERIOR || autoKind === AreaKind.LEAK) return [autoKind, null];
        const ordered = seeds.slice().sort((a, b) => (b.type === AREA_MARKER_NODE_TYPE) - (a.type === AREA_MARKER_NODE_TYPE));
        const manual = ordered.find((s) => manualAreaKind(s.kind) !== null || typeof s.color === 'number');
        if (!manual) return [autoKind, null];
        const kind = manualAreaKind(manual.kind) || (autoKind === AreaKind.NONE ? AreaKind.UNKNOWN : autoKind);
        return [kind, typeof manual.color === 'number' && kind !== AreaKind.NONE ? manual.color : null];
    }

    /** 壁の線を太さ 3px で書き込む */
    function stampSegment(line, width, height, wall) {
        const steps = Math.max(1, Math.round(Math.max(Math.abs(wall.x2 - wall.x1), Math.abs(wall.y2 - wall.y1))));
        for (let i = 0; i <= steps; i++) {
            const t = i / steps;
            const x = Math.round(wall.x1 + (wall.x2 - wall.x1) * t);
            const y = Math.round(wall.y1 + (wall.y2 - wall.y1) * t);
            for (let dy = -1; dy <= 1; dy++) {
                for (let dx = -1; dx <= 1; dx++) {
                    const xx = x + dx;
                    const yy = y + dy;
                    if (xx >= 0 && xx < width && yy >= 0 && yy < height) line[yy * width + xx] = 1;
                }
            }
        }
    }

    /** 地点の画素の区画。壁の上なら SEED_SEARCH_RADIUS の中でいちばん近い区画 */
    function labelNear(labels, width, height, fx, fy) {
        const cx = Math.round(fx);
        const cy = Math.round(fy);
        if (cx < 0 || cx >= width || cy < 0 || cy >= height) return null;
        if (labels[cy * width + cx] > 0) return labels[cy * width + cx];
        let best = null;
        let bestDistance = Infinity;
        for (let dy = -SEED_SEARCH_RADIUS; dy <= SEED_SEARCH_RADIUS; dy++) {
            for (let dx = -SEED_SEARCH_RADIUS; dx <= SEED_SEARCH_RADIUS; dx++) {
                const x = cx + dx;
                const y = cy + dy;
                if (x < 0 || x >= width || y < 0 || y >= height) continue;
                const label = labels[y * width + x];
                const distance = dx * dx + dy * dy;
                if (label > 0 && distance < bestDistance) {
                    best = label;
                    bestDistance = distance;
                }
            }
        }
        return best;
    }

    /**
     * 区画に分ける。
     * @param {Uint8ClampedArray|Uint8Array} rgba 下絵の画素(RGBA)
     * @param {Array<{uuid:string,type:string,x:number,y:number,tappable?:boolean,kind?:string|null,color?:number|null}>} seeds
     * @param {Array<{x1:number,y1:number,x2:number,y2:number}>} walls
     * @param {Uint8Array|null} [paintTags] 種類の画像の画素ごとの番号(paintTagsOf。段 34)。あれば区画の種類は色の多い方で決める。
     *   無い・長さが違うときは地点で推し量る。段 34 で前の引数「外の全体図か」は撤廃した(真偽値を渡されても使わない)
     * @returns {{width:number,height:number,labels:Int32Array,components:Array}}
     */
    function segmentAreas(rgba, width, height, seeds, walls, paintTags) {
        const total = width * height;
        const tags = paintTags && typeof paintTags === 'object' && paintTags.length === total ? paintTags : null;
        const line = new Uint8Array(total);
        for (let p = 0; p < total; p++) if (isDrawnLine(rgba, p)) line[p] = 1;
        walls.forEach((wall) => stampSegment(line, width, height, wall));
        // 1px 太らせる(線の切れ目を塞ぐ)
        const barrier = new Uint8Array(total);
        for (let y = 0; y < height; y++) {
            for (let x = 0; x < width; x++) {
                if (!line[y * width + x]) continue;
                for (let dy = -1; dy <= 1; dy++) {
                    const yy = y + dy;
                    if (yy < 0 || yy >= height) continue;
                    for (let dx = -1; dx <= 1; dx++) {
                        const xx = x + dx;
                        if (xx >= 0 && xx < width) barrier[yy * width + xx] = 1;
                    }
                }
            }
        }
        // 種類の画像があれば、色の境目も区画の壁にする(段 34。線は描かない)
        if (tags) addPaintEdges(barrier, line, tags, width, height);

        // つながりごとに番号を振る(4 近傍の幅優先)
        const labels = new Int32Array(total);
        const queue = new Int32Array(total);
        const sizes = [0];
        const borders = [false];
        const boxes = [[0, 0, 0, 0]];
        let next = 1;
        for (let start = 0; start < total; start++) {
            if (barrier[start] || labels[start] !== 0) continue;
            const id = next++;
            let head = 0;
            let tail = 0;
            queue[tail++] = start;
            labels[start] = id;
            let size = 0;
            let touches = false;
            let minX = width;
            let minY = height;
            let maxX = 0;
            let maxY = 0;
            while (head < tail) {
                const p = queue[head++];
                size++;
                const x = p % width;
                const y = (p - x) / width;
                if (x === 0 || y === 0 || x === width - 1 || y === height - 1) touches = true;
                if (x < minX) minX = x;
                if (x > maxX) maxX = x;
                if (y < minY) minY = y;
                if (y > maxY) maxY = y;
                if (x > 0) { const q = p - 1; if (!barrier[q] && labels[q] === 0) { labels[q] = id; queue[tail++] = q; } }
                if (x < width - 1) { const q = p + 1; if (!barrier[q] && labels[q] === 0) { labels[q] = id; queue[tail++] = q; } }
                if (y > 0) { const q = p - width; if (!barrier[q] && labels[q] === 0) { labels[q] = id; queue[tail++] = q; } }
                if (y < height - 1) { const q = p + width; if (!barrier[q] && labels[q] === 0) { labels[q] = id; queue[tail++] = q; } }
            }
            sizes.push(size);
            borders.push(touches);
            boxes.push([minX, minY, maxX, maxY]);
        }

        // 太らせた分(線の脇の 1px)を、となりの区画へ戻す。塗ったときに線の脇が白く残らないように。
        // 種類の画像があるときは、色の境目と線の太らせに囲まれた画素も残らないよう、戻らなくなるまで繰り返す(段 34。透かしのあった所に白い点が残った)
        const settleRounds = tags ? 4 : 1;
        for (let round = 0; round < settleRounds; round++) {
            let settled = 0;
            for (let p = 0; p < total; p++) {
                if (labels[p] !== 0 || line[p]) continue;
                const x = p % width;
                let neighbor = 0;
                if (x > 0 && labels[p - 1] > 0) neighbor = labels[p - 1];
                else if (x < width - 1 && labels[p + 1] > 0) neighbor = labels[p + 1];
                else if (p >= width && labels[p - width] > 0) neighbor = labels[p - width];
                else if (p + width < total && labels[p + width] > 0) neighbor = labels[p + width];
                if (neighbor > 0) {
                    labels[p] = -neighbor;
                    settled++;
                }
            }
            for (let p = 0; p < total; p++) if (labels[p] < 0) labels[p] = -labels[p];
            if (settled === 0) break;
        }

        // 地点を区画へ
        const seedsByLabel = new Map();
        seeds.forEach((seed) => {
            const label = labelNear(labels, width, height, seed.x, seed.y);
            if (label === null) return;
            if (!seedsByLabel.has(label)) seedsByLabel.set(label, []);
            seedsByLabel.get(label).push(seed);
        });

        // 区画ごとに種類の画像の色を数える(段 34)
        const TAG_SLOTS = 8;
        const votes = tags ? new Int32Array(next * TAG_SLOTS) : null;
        if (votes) {
            for (let p = 0; p < total; p++) {
                const label = labels[p];
                const tag = tags[p];
                if (label > 0 && tag > 0 && tag < TAG_SLOTS) votes[label * TAG_SLOTS + tag]++;
            }
        }
        const voteOf = (id) => {
            let best = 0;
            let bestCount = 0;
            for (let tag = 1; tag < TAG_SLOTS; tag++) {
                const n = votes[id * TAG_SLOTS + tag];
                if (n > bestCount) {
                    best = tag;
                    bestCount = n;
                }
            }
            return best;
        };

        const leakLimit = Math.floor(total * LEAK_FRACTION);
        const components = [null];
        for (let id = 1; id < next; id++) {
            const size = sizes[id];
            const areaSeeds = seedsByLabel.get(id) || [];
            // 種類の画像があれば、小さな区画も色で塗る(色の境目と斜めの線に挟まれた 1 画素が、外の道の中で緑の点にならないように)
            const byPaint = votes && !borders[id] ? classifyByPaint(voteOf(id), areaSeeds) : null;
            let auto;
            if (borders[id]) auto = [AreaKind.EXTERIOR, null];
            else if (byPaint) auto = byPaint;
            else if (size < MIN_AREA_PIXELS) auto = [AreaKind.NONE, null];
            else if (size > leakLimit) auto = [AreaKind.LEAK, null];
            else {
                auto = classifyArea(areaSeeds);
                if (auto[0] === AreaKind.UNKNOWN && size > total * UNKNOWN_MAX_FRACTION) auto = [AreaKind.NONE, null];
            }
            /*
             * 種類の画像のある階は、手で決めた種類と色を使わない(2026-12-10、段 35。利用者「地図の色分けを色分けの画像を基準に」。
             * 12-04 に透かしの文字の穴へ置いた「塗らない」の区画の印が、透かしをやめて戻った壁の内側に入り、テクノセンターの廊下と部屋を空白にしていた)
             */
            const [kind, color] = tags ? [auto[0], null] : applyManualArea(auto[0], areaSeeds);
            // 押して開くのは描いている地点だけ(イベントで隠した部屋は色だけ付けて開かない)
            const roomUuid = auto[1] !== null && areaSeeds.some((s) => s.uuid === auto[1] && s.tappable !== false)
                && (kind === AreaKind.ROOM || kind === AreaKind.BUILDING) ? auto[1] : null;
            const box = boxes[id];
            components.push({ id, size, kind, roomUuid, minX: box[0], minY: box[1], maxX: box[2], maxY: box[3], color });
        }
        return {
            width, height, labels, components,
            componentAt(x, y) {
                const ix = Math.floor(x);
                const iy = Math.floor(y);
                if (ix < 0 || ix >= width || iy < 0 || iy >= height) return null;
                const label = labels[iy * width + ix];
                return label > 0 ? components[label] : null;
            },
        };
    }

    /**
     * 塗った画素を作る(RGBA の写し)。線はそのまま、区画の画素だけを色に替える。色の無い種類は塗らない
     * @param {(kind:string)=>number|null} colorFor
     */
    function paintAreas(rgba, map, colorFor) {
        const out = new Uint8ClampedArray(rgba);
        const colors = map.components.map((c) => (c ? (typeof c.color === 'number' ? c.color : colorFor(c.kind)) : null));
        const total = map.width * map.height;
        for (let p = 0; p < total; p++) {
            const label = map.labels[p];
            if (label <= 0 || isDrawnLine(rgba, p)) continue;
            const color = colors[label];
            if (color === null || color === undefined) continue;
            const i = p * 4;
            out[i] = (color >> 16) & 0xFF;
            out[i + 1] = (color >> 8) & 0xFF;
            out[i + 2] = color & 0xFF;
            out[i + 3] = 255;
        }
        return out;
    }

    /**
     * 種類の画像で塗った画素を作る(RGBA の写し。2026-12-10、段 35。利用者「地図の色分けを色分けの画像を基準に」)。
     * 線はそのまま、線でない画素は**画素ごとに**種類の画像の色の種類で塗る(区画の多数決や地点の推し量りを通さないので、正本と同じ所が同じ色になる)。
     * 色の無い画素(入口の印の跡など)は近くの色で埋め(fillPaintTags)、それでも無ければ区画の種類の色。アプリの paintByTags と同じ
     * @param {Uint8Array} tags 種類の画像の番号(paintTagsOf か Main/auto-paths.js の paintTagsFromSource)
     * @param {(kind:string)=>number|null} colorFor
     */
    function paintByTags(rgba, map, tags, colorFor) {
        const out = new Uint8ClampedArray(rgba);
        const total = map.width * map.height;
        if (!tags || tags.length !== total) return paintAreas(rgba, map, colorFor);
        const filled = fillPaintTags(tags, map.width, map.height);
        const byKind = {};
        const colorOfKind = (kind) => {
            if (!(kind in byKind)) byKind[kind] = colorFor(kind);
            return byKind[kind];
        };
        for (let p = 0; p < total; p++) {
            if (isDrawnLine(rgba, p)) continue;
            const kind = KIND_OF_PAINT_TAG[filled[p]];
            let color = kind ? colorOfKind(kind) : null;
            if (color === null || color === undefined) {
                const c = map.labels[p] > 0 ? map.components[map.labels[p]] : null;
                color = colorOfKind(c ? c.kind : AreaKind.NONE);
            }
            if (color === null || color === undefined) continue;
            const i = p * 4;
            out[i] = (color >> 16) & 0xFF;
            out[i + 1] = (color >> 8) & 0xFF;
            out[i + 2] = color & 0xFF;
            out[i + 3] = 255;
        }
        return out;
    }

    /** 真ん中を壁からこれだけ離す(画素)。近ければ区画の中でいちばん壁から遠い点へ移す */
    const CENTER_MIN_WALL_PX = 3;

    /**
     * 部屋の真ん中(2026-11-26、段 24。Beta「場所の印を部屋の真ん中に」。アプリの AreaSegmentation.kt の roomCenters と同じ決まり)。
     * 押すと開く地点がある部屋(屋外は建物)の区画ごとに、印を出す所を決める。返すのは {uuid: {x, y, minX, minY, maxX, maxY}}(画素の座標)。
     *
     * - まず外接の箱の真ん中。その画素が区画の中で、壁(区画でない画素)から CENTER_MIN_WALL_PX 以上離れていればそれ
     * - そうでなければ(L 字の部屋など)、区画の中で壁からいちばん遠い画素(3-4 の面取り距離。同じなら箱の真ん中に近い方)
     * - [exclude] の地点(区画の矢印を付けた地点。わざと区画の外に置いてある)は出さない
     * 箱は画素の端で持つ(maxX・maxY は最後の画素 + 1)。地点の今の座標がこの箱の外なら、見せる側は真ん中を使わない
     */
    function roomCenters(map, exclude) {
        const skip = new Set(exclude || []);
        const out = {};
        map.components.forEach((c) => {
            if (!c || !c.roomUuid || skip.has(c.roomUuid)) return;
            if (c.kind !== AreaKind.ROOM && c.kind !== AreaKind.BUILDING) return;
            const center = areaCenter(map, c);
            if (center) out[c.roomUuid] = center;
        });
        return out;
    }

    /**
     * 区画 1 つの真ん中(2026-11-27、段 26-5。アプリの管理アプリの「整列」の「部屋の真ん中へ動かす」が、部屋以外の区画にも使う。
     * アプリの AreaSegmentation.kt の areaCenter と同じ決まり。roomCenters はこれを部屋・建物ごとに呼ぶ)。
     * 返すのは {x, y, minX, minY, maxX, maxY}(画素の座標)か null(区画の中に画素が無い)
     */
    function areaCenter(map, c) {
        const width = map.width;
        const labels = map.labels;
        const bw = c.maxX - c.minX + 1;
        const bh = c.maxY - c.minY + 1;
        const dist = new Int32Array(bw * bh);
        const far = 1 << 29;
        for (let y = 0; y < bh; y++) {
            for (let x = 0; x < bw; x++) {
                dist[y * bw + x] = labels[(c.minY + y) * width + c.minX + x] === c.id ? far : 0;
            }
        }
        // 箱の外は区画ではない(区画は箱に収まる)ので 0 として数える
        const at = (x, y) => (x < 0 || y < 0 || x >= bw || y >= bh ? 0 : dist[y * bw + x]);
        for (let y = 0; y < bh; y++) {
            for (let x = 0; x < bw; x++) {
                const i = y * bw + x;
                if (dist[i] === 0) continue;
                dist[i] = Math.min(dist[i], at(x - 1, y) + 3, at(x, y - 1) + 3, at(x - 1, y - 1) + 4, at(x + 1, y - 1) + 4);
            }
        }
        for (let y = bh - 1; y >= 0; y--) {
            for (let x = bw - 1; x >= 0; x--) {
                const i = y * bw + x;
                if (dist[i] === 0) continue;
                dist[i] = Math.min(dist[i], at(x + 1, y) + 3, at(x, y + 1) + 3, at(x + 1, y + 1) + 4, at(x - 1, y + 1) + 4);
            }
        }
        // 箱の真ん中(画素の端で数える)
        const cx = bw / 2;
        const cy = bh / 2;
        const ix = Math.min(bw - 1, Math.floor(cx));
        const iy = Math.min(bh - 1, Math.floor(cy));
        let px;
        let py;
        if (dist[iy * bw + ix] >= CENTER_MIN_WALL_PX * 3) {
            px = cx;
            py = cy;
        } else {
            let best = -1;
            let bestGap = Infinity;
            for (let y = 0; y < bh; y++) {
                for (let x = 0; x < bw; x++) {
                    const d = dist[y * bw + x];
                    if (d < best || d === 0) continue;
                    const gap = (x + 0.5 - cx) ** 2 + (y + 0.5 - cy) ** 2;
                    if (d > best || gap < bestGap) {
                        best = d;
                        bestGap = gap;
                        px = x + 0.5;
                        py = y + 0.5;
                    }
                }
            }
            if (best <= 0) return null;
        }
        return { x: c.minX + px, y: c.minY + py, minX: c.minX, minY: c.minY, maxX: c.maxX + 1, maxY: c.maxY + 1 };
    }

    /** 種類ごとの区画の数(管理画面の確かめに出す) */
    function countKinds(map) {
        const counts = {};
        map.components.forEach((c) => {
            if (c && c.size >= MIN_AREA_PIXELS) counts[c.kind] = (counts[c.kind] || 0) + 1;
        });
        return counts;
    }

    /**
     * 通路の網の点([x, y] の並び。座標は地点と同じ)を区画の種にする(段 33-8)。読めない点は飛ばす。
     * uuid は net:00000 の形(番号は網の点の番号。アプリの areaInputs と同じ)
     */
    function netSeeds(points) {
        const out = [];
        (Array.isArray(points) ? points : []).forEach((p, i) => {
            if (!Array.isArray(p) || !Number.isFinite(p[0]) || !Number.isFinite(p[1])) return;
            out.push({ uuid: 'net:' + String(i).padStart(5, '0'), type: NET_SEED_TYPE, x: p[0], y: p[1], tappable: false });
        });
        return out;
    }

    const api = {
        AreaKind, AreaPalette, AREA_SEED_TYPES, AREA_MARKER_NODE_TYPE, MIN_AREA_PIXELS, NET_SEED_TYPE, netSeeds,
        PAINT_TAG, PAINT_TAG_COLORS, paintTagsOf, fillPaintTags, classifyByPaint, LEAK_FRACTION,
        colorOf, blankOf, classifyArea, applyManualArea, manualAreaKind, segmentAreas, paintAreas, paintByTags, countKinds, roomCenters, areaCenter,
        CENTER_MIN_WALL_PX,
        // 通路の網(段 25-1。Main/auto-paths.js)が地点の区画を引くのに使う
        labelNear,
    };
    root.KM_AREA_SEGMENTATION = api;
    if (typeof module === 'object' && module.exports) module.exports = api;
}(typeof window !== 'undefined' ? window : globalThis));
