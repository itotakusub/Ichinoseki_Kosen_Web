/*
 * 通路の網を見取り図から作る(2026-11-27、段 25-1。道ノードを使わない経路。段 27-1 で公開の地図の経路に Release)。
 *
 * 床の下絵(白黒の線画)の「歩ける区画」(廊下・ホール・階段まわり)を細線化して、通路の点と線にする。
 * 部屋は扉が描かれていない閉じた枠なので、枠のうち壁越しに廊下と向き合う面を探して「扉」にし、扉から網へつなぐ。
 *
 *   1. Main/area-segmentation.js の segmentAreas で区画に分ける(**道の種を使わない**。区画の番号は線だけで決まる)
 *   2. 歩ける区画を決める(classifyWalkable。外とつながる区画・漏れ・小さい区画・部屋の区画は歩けない)
 *   3. 廊下の中の文字や柱(小さな穴)を埋める
 *   4. Zhang-Suen で細線化し、階段状の余りを削る
 *   5. 端と分かれ目を点、間を折れ線にする → 短いひげを刈る → Douglas-Peucker で間引く
 *   6. 広いホール・斜めの廊下で遠回りしないように、見通しの良い近道の線を足す
 *   7. 地点(部屋・施設・階段・出入口・道)を網へつなぐ(歩ける区画の中は区画の中の幅優先、部屋は扉、細い区画の階段は近くの見通し)
 *   8. つながりを点検する(離れた網の塊・つなげなかった地点)
 *
 * **来場者の端末では動かさない。** 管理画面「通路の網」(admin/map-auto-paths.php)が階ごとに作って置き、
 * 公開の地図は Beta を入れた人だけ api/map-data.php?autoPaths=1 で読む。純粋な計算だけで、node でも試験する(scripts/js/auto-paths.test.js)。
 * 座標: 計算は画像の画素(y は下向き・画素の中心は +0.5)。保存の形(toWeb)は Web の地図と同じ座標(y は上向き・小数 1 桁)。
 */
(function (root) {
    'use strict';

    const seg = (typeof module === 'object' && module.exports) ? require('./area-segmentation.js') : root.KM_AREA_SEGMENTATION;

    /**
     * 網を作る階(段 25 は 1〜5F で試す。段 33-4 で外全体図と別棟も。lib/auto-paths.php の KM_AUTO_PATHS_FLOORS と
     * lib/building-floors.php の KM_BUILDING_FLOORS の順と同じ。check.php が突き合わせる)
     */
    const AUTO_PATH_FLOORS = [
        '1', '2', '3', '4', '5', 'outside',
        'bldg_library_1f', 'bldg_library_2f', 'bldg_hagitomo_1f', 'bldg_hagitomo_2f', 'bldg_techno_1f', 'bldg_techno_2f',
        'bldg_gym1', 'bldg_gym2', 'bldg_budokan', 'bldg_machine', 'bldg_chem_shop',
    ];
    const MIN_WALK_SIZE = 600;
    const ELONGATED = 4;
    const ELONGATED_ONE_ROOM = 10;
    const ELONGATED_MIN_SIZE = 1500;
    const BIG_FRACTION = 0.004;
    const HOLE_MAX = 300;
    const DOOR_STEP_MAX = 8;
    const DOOR_END_MARGIN = 8;
    const DOOR_INSET = 1.5;
    const SECOND_DOOR_MIN = 20;
    const FALLBACK_RADIUS = 60;
    const FALLBACK_MAX_LINES = 8;
    const SHORTCUT_MIN = 20;
    const SHORTCUT_MAX = 250;
    const SHORTCUT_RATIO = 1.15;
    const SHORTCUT_CLEAR = 4;
    const SHORTCUT_PER_POINT = 4;
    const SHORTCUT_SEARCH = 375;
    const DP_EPSILON = 2;
    const MERGE_PX = 4;
    const BEND_DEGREES = 8;
    const SNAP_PX = 6;
    const SPUR_MIN = 12;
    const ISLAND_MIN_LENGTH = 20;
    /*
     * 縦横にそろえる(2026-11-27、段 26-3。利用者「道が真っ直ぐになっていないので真っ直ぐに。曲がるときもできるだけ直角」)。
     * 水平・垂直から AXIS_DEGREES 以内の線を横・縦とみなし、つながった横の線の組は y を、縦の線の組は x をそろえる。
     * 動かすのは廊下の半幅(と RECTIFY_MOVE_MIN)まで。横と縦を結ぶ短い斜めの線(半幅の CORNER_FACTOR 倍まで)は直角の角にする
     */
    const AXIS_DEGREES = 15;
    const RECTIFY_MOVE_MIN = 4;
    const CORNER_FACTOR = 5;
    const COLLINEAR_DEGREES = 3;
    /** 近道は縦か横だけ(ずれがこれ以内なら真っ直ぐとみなしてそろえる)。斜めは L 字の 2 本で */
    const AXIS_SHORTCUT_PX = 1.5;
    /** 線が交わる所でつなぐとき、点と線・点と点を「同じ所」とみなす距離(画素。段 51) */
    const CROSS_PX = 1.5;
    /** 前室を通るつなぎの、前室の中の点の数の上限(lib/auto-paths.php の KM_AUTO_PATHS_MAX_CHAIN と同じ) */
    const MAX_CHAIN = 8;
    /** 作り方の版(段 26-3 で 2・段 30-6 で 3・段 31 で 4(壁を突き抜けない)・段 32-2 で 5(扉の確かめ)・段 32-5 で 6(行き止まりを延ばす・自動の扉も直角に)・段 33 で 7(色分けの画像の扉)。管理画面が古い作り方の網に「作り直してください」と出す) */
    const ALGO_VERSION = 8;
    /** 行き止まりを延ばす長さ(画素)。DEAD_END_MIN より短い延びは無視する(段 32-5) */
    const DEAD_END_MIN = 3;
    const DEAD_END_MAX = 200;
    /*
     * 扉の確かめ(2026-12-05、段 32-2。利用者の指示書「ドアと経路」の V1〜V4・V6)。手で決めた扉ごとに、扉の点から 4 方向(向きのある扉は向きとその逆)へ
     * DOOR_PROBE_MAX まで進み、壁の線を挟んだ両側の区画を調べる。片側が自分の部屋なら、もう片側が「この扉の先」。
     *   - 先が無い・外(none)、先も自分の部屋(same-area) … V1(エラー)
     *   - 壁の線まで DOOR_WALL_NEAR より遠い(not-on-wall) … V2(エラー)
     *   - 向きと直角に ±DOOR_HALF_PX ずらすと同じ壁・同じ先にならない(near-corner。角に置いた) … V3(警告)
     *   - 同じ部屋の扉どうしが DOOR_GAP_PX より近い(too-close) … V4(警告)
     * 手で扉を決めていない部屋(自動の扉)は autoDoorRooms(V6)。V5(区画が重ならない)は、区画が画像の塗りなので要らない
     */
    const DOOR_PROBE_MAX = 60;
    const DOOR_WALL_NEAR = 12;
    const DOOR_HALF_PX = 8;
    const DOOR_GAP_PX = 16;
    const DOOR_ISSUES = ['none', 'same-area', 'not-on-wall', 'near-corner', 'too-close'];
    /** 手で決めた扉(段 26-4)から、歩ける画素か前室の画素を探す半径(画素) */
    const MANUAL_DOOR_SNAP = 24;
    /*
     * 扉の向き(2026-12-04、段 29-1。管理アプリの扉の [x, y, 向き]。向きは画像の上 = 0°・時計回り)。
     * 向きのある扉は、その向きの ±MANUAL_DOOR_AIM_DEGREES の扇の中だけを MANUAL_DOOR_SNAP_AIMED まで探す。扇に何も無ければ向きなしと同じ探し方に戻す
     */
    const MANUAL_DOOR_SNAP_AIMED = 40;
    const MANUAL_DOOR_AIM_DEGREES = 60;
    /*
     * 扉から直角に下ろす・部屋どうしの扉(2026-12-04、段 30-6。利用者「経路は扉から廊下の真ん中の線へ直角に」「room2・room3 は room1 を通って入る」)。
     * 向きのある扉は、扉の点から向きの方へまっすぐ進む(自分の部屋の画素と壁の線は通り抜ける)。DOOR_RAY_CROSS までに
     *   - 歩ける区画に入れば、そのまま DOOR_RAY_REACH まで進み、最初に当たる網の線へつなぐ(区画を出たら今の探し方に戻す)
     *   - 別の部屋の区画に入れば「部屋どうしの扉」。両方の部屋の扉とみなし(向こうの部屋から見ると逆向き)、廊下へ出る扉でつなげないときだけ使う
     */
    const DOOR_RAY_CROSS = 40;
    const DOOR_RAY_REACH = 120;
    const LINKED_TYPES = ['room', 'facility', 'stairs', 'entrance', 'road'];
    const ROOMISH_TYPES = ['room', 'facility'];
    const PROTECT_TYPES = ['stairs', 'entrance'];
    const WALK_KINDS = ['corridor', 'stairs', 'road'];
    /** 地点のつなぎ 1 つの経由(扉)の上限(lib/auto-paths.php の KM_AUTO_PATHS_MAX_VIA と同じ。段 33-4) */
    const LINK_VIA_MAX = 32;

    const DIRS4 = [[1, 0], [-1, 0], [0, 1], [0, -1]];

    /*
     * 色分けの画像(2026-12-06、段 33。利用者が見取り図に手で塗った画像。サーバーには置かず、管理画面で選んで読ませる)。
     * 画素ごとの種類: 1 道・2 部屋・3 階あり(外の図の建物)・4 入れない・5 何もない・6 エレベーター・7 白(外)・8 入口の印・9 黒線・0 そのほか(文字・塗らない)。
     * 色は実際の画像の値と、色一覧.md の値の両方を読む。灰色の系統は B3B3B3・B0B0B0 だけを「何もない」・F0 以上を白とし、ほかの灰(文字のにじみ)は数えない
     */
    const PAINT = { OTHER: 0, ROAD: 1, ROOM: 2, FLOORS: 3, NO_ENTRY: 4, EMPTY: 5, ELEVATOR: 6, WHITE: 7, DOOR: 8, LINE: 9 };
    const PAINT_COLORS = [
        [0xFFFE6F, 1], [0xF0F060, 1], [0x74CBFF, 2], [0x70C0F0, 2], [0x4AFFA8, 3], [0x40F0A0, 3],
        [0xFF0000, 4], [0xF00000, 4], [0xFF61FB, 6], [0xF060F0, 6], [0xFF8A1F, 8],
    ];
    /** 色の近さ(チャンネルごとの差の最大)。これより遠い色は数えない */
    const PAINT_TOLERANCE = 16;
    /** 入口の印の画素の数の下限(これより小さい塊はにじみ) */
    const DOOR_MARK_MIN = 4;
    /** 黒線を挟んで割れた印をまとめる、黒線の太さの上限(画素) */
    const DOOR_MARK_LINE_GAP = 4;
    /** 割れた印の片方とみなす塊の大きさ(縦横とも、この画素数より小さい) */
    const DOOR_MARK_HALF_MAX = 5;
    /** 印の先の区画を探す長さ(印の端から) */
    const DOOR_MARK_REACH = 14;
    /** 扉の線の半分の長さ(画素。扉の幅は 10) */
    const DOOR_LINE_HALF = 5;
    /** 出入口の地点から、外へ出る扉を自動で置く外壁を探す半径(画素。決め 5: 外へ出る印の無い棟) */
    const EXIT_FROM_ENTRANCE_RADIUS = 80;
    /** 色分けの画像の黒線のうち、床の画像の黒線と重なる割合の下限(管理画面が違う画像を断る) */
    const PAINT_MATCH_MIN = 0.98;

    /**
     * 歩かせない所の色(2026-12-08、利用者「号棟の間の中庭は整備されていない道なので、できれば歩いてほしくない」。外全体図の灰を塗り替えた)。
     * ひとかたまりで NO_WALK_MIN 画素以上の所は「入れない」と読む(通れない)。線のにじみの 1 画素に同じ色があるので、小さなかたまりは今までどおり。
     * 来場者の地図では空白の緑(scripts/map-source-lib.js の NO_WALK_COLOR・noWalkMask と同じ決まり)
     */
    const NO_WALK_COLOR = 0x4E4E4E;
    const NO_WALK_MIN = 64;

    /** 歩かせない所(NO_WALK_COLOR ちょうどの画素の、4 近傍のかたまりで NO_WALK_MIN 以上)を out に PAINT.NO_ENTRY で書く */
    function markNoWalk(rgba, width, height, out) {
        const total = width * height;
        const isColor = (p) => rgba[p * 4 + 3] >= 128 && ((rgba[p * 4] << 16) | (rgba[p * 4 + 1] << 8) | rgba[p * 4 + 2]) === NO_WALK_COLOR;
        let seen = null;
        let queue = null;
        for (let start = 0; start < total; start++) {
            if (!isColor(start) || (seen && seen[start])) continue;
            if (!seen) {
                seen = new Uint8Array(total);
                queue = new Int32Array(total);
            }
            let head = 0;
            let tail = 0;
            queue[tail++] = start;
            seen[start] = 1;
            while (head < tail) {
                const p = queue[head++];
                const x = p % width;
                if (x > 0 && !seen[p - 1] && isColor(p - 1)) { seen[p - 1] = 1; queue[tail++] = p - 1; }
                if (x < width - 1 && !seen[p + 1] && isColor(p + 1)) { seen[p + 1] = 1; queue[tail++] = p + 1; }
                if (p >= width && !seen[p - width] && isColor(p - width)) { seen[p - width] = 1; queue[tail++] = p - width; }
                if (p + width < total && !seen[p + width] && isColor(p + width)) { seen[p + width] = 1; queue[tail++] = p + width; }
            }
            if (tail >= NO_WALK_MIN) for (let i = 0; i < tail; i++) out[queue[i]] = PAINT.NO_ENTRY;
        }
    }

    /** 色分けの画像(RGBA)を画素ごとの種類(PAINT)にする。**純粋関数** */
    function paintKinds(rgba, width, height) {
        const total = width * height;
        const out = new Uint8Array(total);
        markNoWalk(rgba, width, height, out);
        for (let p = 0; p < total; p++) {
            if (out[p] === PAINT.NO_ENTRY) continue;
            const r = rgba[p * 4];
            const g = rgba[p * 4 + 1];
            const b = rgba[p * 4 + 2];
            if (rgba[p * 4 + 3] < 128) continue;
            if (r < 64 && g < 64 && b < 64) { out[p] = PAINT.LINE; continue; }
            if (r === g && g === b) {
                if (r >= 0xF0) out[p] = PAINT.WHITE;
                else if (r === 0xB3 || r === 0xB0) out[p] = PAINT.EMPTY;
                continue;
            }
            let best = PAINT.OTHER;
            let bestD = PAINT_TOLERANCE + 1;
            for (let i = 0; i < PAINT_COLORS.length; i++) {
                const c = PAINT_COLORS[i][0];
                const d = Math.max(Math.abs(r - (c >> 16)), Math.abs(g - ((c >> 8) & 0xFF)), Math.abs(b - (c & 0xFF)));
                if (d < bestD) { bestD = d; best = PAINT_COLORS[i][1]; }
            }
            out[p] = best;
        }
        return out;
    }

    /**
     * 色分けの画像(RGBA)から、塗りに使う画素ごとの種類(Main/area-segmentation.js の PAINT_TAG)を作る(2026-12-10、段 35。
     * 利用者「地図の色分けを色分けの画像を基準に」)。網づくりの paintKinds と同じ読みで、違うのは次の 2 つ。**純粋関数**
     * - 歩かせない所(NO_WALK_COLOR)は空白(EMPTY。来場者の地図では外の緑。scripts/map-source-lib.js の paintImage と同じ)
     * - 入口の印・線・ほかの色は 0(塗るときに近くの色で埋める)
     */
    function paintTagsFromSource(rgba, width, height) {
        const total = width * height;
        const noWalk = new Uint8Array(total);
        markNoWalk(rgba, width, height, noWalk);
        const kinds = paintKinds(rgba, width, height);
        const out = new Uint8Array(total);
        for (let p = 0; p < total; p++) {
            if (noWalk[p]) out[p] = PAINT.EMPTY;
            else if (kinds[p] >= PAINT.ROAD && kinds[p] <= PAINT.WHITE) out[p] = kinds[p];
        }
        return out;
    }

    /**
     * 色分けの画像が、この床の画像を塗ったものか。色分けの黒線の画素のうち、床の画像でも暗い画素の割合。**純粋関数**
     * 返すのは { lines, overlap, ratio, ok, dark, cover }(ok は ratio が PAINT_MATCH_MIN 以上で、黒線が 1000 画素以上)。
     * cover は逆向き(段 33-4): 床の画像の暗い画素のうち、色分けの画像で黒線か入口の印の画素の割合。壁の少ない階の画像は、
     * 壁の多い階の床の画像とも ratio が 100% になる(5F の壁は 3F の壁に含まれる)ので、管理画面は ok の階のうち cover の高い階に当てる
     */
    function comparePaint(paint, rgba, width, height) {
        let lines = 0;
        let overlap = 0;
        let dark = 0;
        let covered = 0;
        for (let p = 0; p < width * height; p++) {
            const isDark = rgba[p * 4 + 3] >= 128 && rgba[p * 4] + rgba[p * 4 + 1] + rgba[p * 4 + 2] < 384;
            if (isDark) {
                dark++;
                if (paint[p] === PAINT.LINE || paint[p] === PAINT.DOOR) covered++;
            }
            if (paint[p] !== PAINT.LINE) continue;
            lines++;
            if (isDark) overlap++;
        }
        const ratio = lines ? overlap / lines : 0;
        return { lines, overlap, ratio, ok: lines >= 1000 && ratio >= PAINT_MATCH_MIN, dark, cover: dark ? covered / dark : 0 };
    }

    /**
     * 入口の印(オレンジの短い印。壁を横切る)を探す。返すのは印ごとに { cx, cy, horiz, half }(画素の座標)。
     * horiz は通る向きが横(印の長い向き)。half は通る向きの半分の長さ。並びは上から・左から。**純粋関数**
     */
    function findDoorMarks(paint, width, height) {
        const total = width * height;
        const seen = new Uint8Array(total);
        const queue = new Int32Array(total);
        const marks = [];
        const boxes = [];
        for (let start = 0; start < total; start++) {
            if (seen[start] || paint[start] !== PAINT.DOOR) continue;
            let head = 0;
            let tail = 0;
            queue[tail++] = start;
            seen[start] = 1;
            let minX = width;
            let minY = height;
            let maxX = -1;
            let maxY = -1;
            while (head < tail) {
                const p = queue[head++];
                const x = p % width;
                const y = (p - x) / width;
                if (x < minX) minX = x;
                if (x > maxX) maxX = x;
                if (y < minY) minY = y;
                if (y > maxY) maxY = y;
                for (const q of [x > 0 ? p - 1 : -1, x < width - 1 ? p + 1 : -1, p - width, p + width]) {
                    if (q < 0 || q >= total || seen[q] || paint[q] !== PAINT.DOOR) continue;
                    seen[q] = 1;
                    queue[tail++] = q;
                }
            }
            if (tail >= DOOR_MARK_MIN) boxes.push({ minX, minY, maxX, maxY });
        }
        /*
         * 壁の上を塗っていない印(黒線を挟んで 2 つに割れた印。1F の前室で見つけた)は 1 つにまとめる。
         * まとめるのは、どちらも DOOR_MARK_HALF_MAX 以下の小さな塊で、上下か左右にそろい、間が DOOR_MARK_LINE_GAP までの黒線だけのとき
         * (細い壁を挟んで並んだ別々の扉は、ふつうの大きさの印なのでまとめない)
         */
        const small = (b) => b.maxX - b.minX < DOOR_MARK_HALF_MAX && b.maxY - b.minY < DOOR_MARK_HALF_MAX;
        const onlyLine = (x1, y1, x2, y2) => {
            for (let y = y1; y <= y2; y++) for (let x = x1; x <= x2; x++) if (paint[y * width + x] !== PAINT.LINE) return false;
            return true;
        };
        const joined = (a, b) => {
            if (!small(a) || !small(b)) return false;
            const [top, bottom] = a.minY <= b.minY ? [a, b] : [b, a];
            const [left, right] = a.minX <= b.minX ? [a, b] : [b, a];
            const vgap = bottom.minY - top.maxY - 1;
            const hgap = right.minX - left.maxX - 1;
            if (a.minX === b.minX && a.maxX === b.maxX && vgap >= 1 && vgap <= DOOR_MARK_LINE_GAP) return onlyLine(a.minX, top.maxY + 1, a.maxX, bottom.minY - 1);
            if (a.minY === b.minY && a.maxY === b.maxY && hgap >= 1 && hgap <= DOOR_MARK_LINE_GAP) return onlyLine(left.maxX + 1, a.minY, right.minX - 1, a.maxY);
            return false;
        };
        for (let i = 0; i < boxes.length; i++) {
            for (let j = i + 1; j < boxes.length; j++) {
                if (!joined(boxes[i], boxes[j])) continue;
                const a = boxes[i];
                const b = boxes[j];
                boxes[i] = { minX: Math.min(a.minX, b.minX), minY: Math.min(a.minY, b.minY), maxX: Math.max(a.maxX, b.maxX), maxY: Math.max(a.maxY, b.maxY) };
                boxes.splice(j, 1);
                j = i;
            }
        }
        boxes.forEach((b) => {
            const w = b.maxX - b.minX + 1;
            const h = b.maxY - b.minY + 1;
            const horiz = w >= h;
            marks.push({ cx: b.minX + w / 2, cy: b.minY + h / 2, horiz, half: (horiz ? w : h) / 2 });
        });
        return marks;
    }

    /** 区画の種類(色の多数決)から、扉の側の分け方。**純粋関数** */
    function paintSide(kind) {
        switch (kind) {
            case PAINT.ROAD: case PAINT.ELEVATOR: return 'walk';
            case PAINT.EMPTY: return 'ante';
            case PAINT.FLOORS: return 'bldg';
            case PAINT.NO_ENTRY: return 'noentry';
            case PAINT.ROOM: return 'room';
            case PAINT.WHITE: return 'out';
            default: return null;
        }
    }
    const ROOMLIKE_SIDES = ['room', 'noentry', 'bldg'];
    /** 印の片側(sgn -1 は左か上)の端の少し手前の点(画素の座標) */
    function markEnd(m, sgn) {
        const d = Math.max(0, m.half - 1);
        return m.horiz ? [m.cx + sgn * d, m.cy] : [m.cx, m.cy + sgn * d];
    }
    const WALK_SIDES = ['walk', 'ante'];

    /**
     * 扉の種類(両側の分け方から)。null は扉にしない(両側とも外)。**純粋関数**
     * room 部屋↔歩ける・inter 部屋↔部屋・ante 前室・gate 歩ける↔歩ける・exit 外へ出る扉と外の図の建物の入口(階あり↔道)
     */
    function doorKindOf(a, b) {
        const has = (k) => a === k || b === k;
        if (a === 'out' && b === 'out') return null;
        if (has('out')) return 'exit';
        if (has('ante')) return 'ante';
        if (has('bldg') && has('walk')) return 'exit';
        if (a === 'walk' && b === 'walk') return 'gate';
        if (has('walk')) return 'room';
        return 'inter';
    }

    /**
     * 色分けの画像から、区画の種類・扉・地点の扉を決める(buildAutoPaths の最初に呼ぶ)。
     * 返すのは { seeds(部屋の地点の doors を印の扉に置き換えたもの), marks, sideOf(区画 → 分け方), applyWalkable(walkable, reasons) }
     */
    function planPaint(map, paint, seeds, width, height, opts) {
        const comps = map.components;
        const votes = new Uint32Array(comps.length * 8);
        for (let p = 0; p < width * height; p++) {
            const l = map.labels[p];
            const k = paint[p];
            if (l > 0 && k >= 1 && k <= 7) votes[l * 8 + k]++;
        }
        const paintOf = new Uint8Array(comps.length);
        for (let l = 1; l < comps.length; l++) {
            let best = 0;
            for (let k = 1; k < 8; k++) if (votes[l * 8 + k] > votes[l * 8 + best]) best = k;
            paintOf[l] = best;
        }
        const sideOf = (l) => {
            if (!(l > 0)) return 'out';
            const side = paintSide(paintOf[l]);
            if (side) return side;
            const c = comps[l];
            return !c || c.kind === seg.AreaKind.EXTERIOR || c.kind === seg.AreaKind.LEAK ? 'out' : 'room';
        };
        /** 印の端から、通る向きの片側(sgn -1 は左か上)へ進み、最初の区画(長い印は壁を 2 枚またぐことがあるので、真ん中からは探さない) */
        const sideLabel = (m, sgn) => {
            for (let d = Math.max(0.5, m.half - 0.5); d <= m.half + DOOR_MARK_REACH; d += 0.5) {
                const x = Math.floor(m.horiz ? m.cx + sgn * d : m.cx);
                const y = Math.floor(m.horiz ? m.cy : m.cy + sgn * d);
                if (x < 0 || y < 0 || x >= width || y >= height) return 0;
                const l = map.labels[y * width + x];
                if (l > 0) return l;
            }
            return 0;
        };
        const marks = findDoorMarks(paint, width, height);
        const decide = (m) => {
            m.A = sideLabel(m, -1);
            m.B = sideLabel(m, 1);
            m.sideA = sideOf(m.A);
            m.sideB = sideOf(m.B);
            m.kind = doorKindOf(m.sideA, m.sideB);
        };
        marks.forEach(decide);
        // 決め 5(12-06): 外へ出る印の無い棟は、出入口の地点にいちばん近い外壁の上に扉を置く
        if (opts && opts.exitFromEntrances && !marks.some((m) => m.kind === 'exit')) {
            seeds.filter((s) => s.type === 'entrance').forEach((s) => {
                let best = null;
                const R = EXIT_FROM_ENTRANCE_RADIUS;
                for (let dy = -R; dy <= R; dy++) {
                    for (let dx = -R; dx <= R; dx++) {
                        const d = Math.hypot(dx, dy);
                        if (d > R || (best && d >= best.d)) continue;
                        const x = Math.floor(s.x) + dx;
                        const y = Math.floor(s.y) + dy;
                        if (x < 0 || y < 0 || x >= width || y >= height || map.labels[y * width + x] !== 0) continue;
                        for (const horiz of [true, false]) {
                            // from: 元の出入口の地点(段 33-4。管理画面がこの地点の id・名前・接続 ID を扉へ移す)
                            const m = { cx: x + 0.5, cy: y + 0.5, horiz, half: 0.5, auto: true, from: s.uuid };
                            decide(m);
                            if (m.kind === 'exit' && (m.sideA === 'out') !== (m.sideB === 'out')) { best = { d, m }; break; }
                        }
                    }
                }
                if (best && !marks.some((m) => Math.hypot(m.cx - best.m.cx, m.cy - best.m.cy) < DOOR_LINE_HALF * 2)) marks.push(best.m);
            });
        }
        const kept = marks.filter((m) => m.kind !== null);
        // 扉のある「何もない」区画は前室(歩ける。決め 4: 通り抜けられる)
        const anteLabels = new Set();
        kept.forEach((m) => [[m.A, m.sideA], [m.B, m.sideB]].forEach(([l, side]) => { if (side === 'ante') anteLabels.add(l); }));
        // 部屋の地点の扉(手の扉と同じ形 [x, y, 向き])。相手が外の扉は付けない(網へはつながない。経路は扉の一覧で)
        const roomSeedsOf = new Map();
        seeds.forEach((s) => {
            if (ROOMISH_TYPES.indexOf(s.type) < 0) return;
            const l = seg.labelNear(map.labels, width, height, s.x, s.y);
            if (l === null) return;
            if (!roomSeedsOf.has(l)) roomSeedsOf.set(l, []);
            roomSeedsOf.get(l).push(s);
        });
        const doorsOf = new Map();
        kept.forEach((m) => {
            const sides = [[m.A, m.sideA, m.sideB, m.horiz ? 90 : 180, -1], [m.B, m.sideB, m.sideA, m.horiz ? 270 : 0, 1]];
            const ids = sides.map(([l, side]) => {
                const list = ROOMLIKE_SIDES.indexOf(side) >= 0 ? roomSeedsOf.get(l) || [] : [];
                return list.length ? list[0].uuid : null;
            });
            m.a = ids[0];
            m.b = ids[1];
            sides.forEach(([l, side, other, heading, sgn]) => {
                if (ROOMLIKE_SIDES.indexOf(side) < 0 || other === 'out') return;
                // 扉の点は、その部屋の側の印の端(壁のすぐ内側。長い印は壁を 2 枚またぐので真ん中にしない)
                const [ex, ey] = markEnd(m, sgn);
                (roomSeedsOf.get(l) || []).forEach((s) => {
                    if (!doorsOf.has(s.uuid)) doorsOf.set(s.uuid, []);
                    doorsOf.get(s.uuid).push([ex, ey, heading]);
                });
            });
        });
        const planned = seeds.map((s) => (ROOMISH_TYPES.indexOf(s.type) >= 0 ? Object.assign({}, s, { doors: doorsOf.get(s.uuid) || [] }) : s));
        const applyWalkable = (walkable, reasons) => {
            for (let l = 1; l < comps.length; l++) {
                const k = paintOf[l];
                const c = comps[l];
                if (!k || !c) continue;
                const walk = k === PAINT.ROAD || k === PAINT.ELEVATOR || (k === PAINT.EMPTY && anteLabels.has(l));
                walkable[l] = walk ? 1 : 0;
                reasons[l] = 'paint-' + k;
                if (k === PAINT.WHITE) c.kind = seg.AreaKind.EXTERIOR;
                else if (walk) c.kind = seg.AreaKind.CORRIDOR;
                else c.kind = seg.AreaKind.ROOM;
            }
        };
        return { seeds: planned, marks: kept, sideOf, paintOf, applyWalkable };
    }

    /** 3-4 の面取り距離(壁からの距離 × 3)。inside が 0 の画素と画像の外を 0 とする */
    function distanceTransform(inside, width, height) {
        const total = width * height;
        const far = 1 << 29;
        const dist = new Int32Array(total);
        for (let p = 0; p < total; p++) dist[p] = inside[p] ? far : 0;
        const at = (x, y) => (x < 0 || y < 0 || x >= width || y >= height ? 0 : dist[y * width + x]);
        for (let y = 0; y < height; y++) {
            for (let x = 0; x < width; x++) {
                const i = y * width + x;
                if (dist[i] === 0) continue;
                dist[i] = Math.min(dist[i], at(x - 1, y) + 3, at(x, y - 1) + 3, at(x - 1, y - 1) + 4, at(x + 1, y - 1) + 4);
            }
        }
        for (let y = height - 1; y >= 0; y--) {
            for (let x = width - 1; x >= 0; x--) {
                const i = y * width + x;
                if (dist[i] === 0) continue;
                dist[i] = Math.min(dist[i], at(x + 1, y) + 3, at(x, y + 1) + 3, at(x + 1, y + 1) + 4, at(x - 1, y + 1) + 4);
            }
        }
        return dist;
    }

    /**
     * 歩ける区画を決める。返すのは {walkable: Uint8Array(区画の番号ごと), reasons: 区画ごとの理由の符号}。
     * 理由: exterior・leak・manual(手で廊下・階段・道)・manual-off(手で部屋・塗らない など)・small・stairs(階段・出入口がある)・
     * room・room-in-corridor(部屋の地点が 2 つ以上ある細長い区画)・shape(種が無く細長い)・void(種の無い太った大きな区画。中庭・吹き抜け)・
     * closet(種の無い小さな区画)
     */
    function classifyWalkable(map, seeds, dist) {
        const AK = seg.AreaKind;
        const comps = map.components;
        const total = map.width * map.height;
        const maxDist = new Int32Array(comps.length);
        for (let p = 0; p < total; p++) {
            const l = map.labels[p];
            if (l > 0 && dist[p] > maxDist[l]) maxDist[l] = dist[p];
        }
        const byLabel = new Map();
        seeds.forEach((s) => {
            if (s.type === 'road') return;
            const l = labelOf(map, s.x, s.y);
            if (l === null) return;
            if (!byLabel.has(l)) byLabel.set(l, []);
            byLabel.get(l).push(s);
        });
        const walkable = new Uint8Array(comps.length);
        const reasons = new Array(comps.length).fill(null);
        for (let id = 1; id < comps.length; id++) {
            const c = comps[id];
            if (!c) continue;
            const set = (walk, reason) => { walkable[id] = walk ? 1 : 0; reasons[id] = reason; };
            if (c.kind === AK.EXTERIOR) { set(false, 'exterior'); continue; }
            if (c.kind === AK.LEAK) { set(false, 'leak'); continue; }
            const inside = byLabel.get(id) || [];
            const ordered = inside.slice().sort((a, b) => (b.type === seg.AREA_MARKER_NODE_TYPE) - (a.type === seg.AREA_MARKER_NODE_TYPE));
            const manual = ordered.find((s) => seg.manualAreaKind(s.kind) !== null);
            if (manual) { set(WALK_KINDS.indexOf(manual.kind) >= 0, WALK_KINDS.indexOf(manual.kind) >= 0 ? 'manual' : 'manual-off'); continue; }
            if (c.size < MIN_WALK_SIZE) { set(false, 'small'); continue; }
            const r = Math.max(1, maxDist[id] / 3);
            const elongation = c.size / (4 * r * r);
            if (inside.some((s) => PROTECT_TYPES.indexOf(s.type) >= 0)) { set(true, 'stairs'); continue; }
            const rooms = inside.filter((s) => ROOMISH_TYPES.indexOf(s.type) >= 0).length;
            if (rooms > 0) {
                // 廊下の中の開いた部屋(枠の切れ目で廊下とつながった部屋)。部屋 1 つならとても細長いときだけ(細長い部屋を廊下にしない)
                if ((rooms >= 2 && elongation >= ELONGATED) || elongation >= ELONGATED_ONE_ROOM) set(true, 'room-in-corridor');
                else set(false, 'room');
                continue;
            }
            if (elongation >= ELONGATED && c.size >= ELONGATED_MIN_SIZE) set(true, 'shape');
            // 種の無い太った大きな区画は中庭・吹き抜けのことが多い(11-27、本番の 2F で見つけた)。種の無いホールは区画の印で「廊下」にする
            else if (c.size >= total * BIG_FRACTION) set(false, 'void');
            else set(false, 'closet');
        }
        return { walkable, reasons, byLabel };
    }

    function labelOf(map, x, y) {
        return seg.labelNear(map.labels, map.width, map.height, x, y);
    }

    /** 歩ける区画の番号を画素ごとに(歩けなければ 0)。廊下の中の小さな穴(文字・柱)を、囲む区画の番号で埋める */
    function walkLabels(map, walkable) {
        const width = map.width;
        const height = map.height;
        const total = width * height;
        const wl = new Int32Array(total);
        for (let p = 0; p < total; p++) {
            const l = map.labels[p];
            if (l > 0 && walkable[l]) wl[p] = l;
        }
        const seen = new Uint8Array(total);
        const queue = new Int32Array(total);
        const region = [];
        for (let start = 0; start < total; start++) {
            if (wl[start] || seen[start]) continue;
            let head = 0;
            let tail = 0;
            queue[tail++] = start;
            seen[start] = 1;
            region.length = 0;
            let border = false;
            let neighbor = 0;
            let mixed = false;
            while (head < tail) {
                const p = queue[head++];
                if (region.length <= HOLE_MAX) region.push(p);
                const x = p % width;
                const y = (p - x) / width;
                if (x === 0 || y === 0 || x === width - 1 || y === height - 1) border = true;
                for (let dy = -1; dy <= 1; dy++) {
                    for (let dx = -1; dx <= 1; dx++) {
                        if (!dx && !dy) continue;
                        const xx = x + dx;
                        const yy = y + dy;
                        if (xx < 0 || yy < 0 || xx >= width || yy >= height) continue;
                        const q = yy * width + xx;
                        if (wl[q]) {
                            if (dx === 0 || dy === 0) {
                                if (neighbor === 0) neighbor = wl[q];
                                else if (neighbor !== wl[q]) mixed = true;
                            }
                            continue;
                        }
                        if (!seen[q]) { seen[q] = 1; queue[tail++] = q; }
                    }
                }
            }
            if (!border && !mixed && neighbor > 0 && tail <= HOLE_MAX) {
                for (let i = 0; i < tail; i++) wl[queue[i]] = neighbor;
            }
        }
        return wl;
    }

    /** Zhang-Suen の細線化(sk を書き換える) */
    function thin(sk, width, height) {
        let list = [];
        for (let p = 0; p < sk.length; p++) if (sk[p]) list.push(p);
        const del = [];
        let changed = true;
        while (changed) {
            changed = false;
            for (let step = 0; step < 2; step++) {
                del.length = 0;
                for (let i = 0; i < list.length; i++) {
                    const p = list[i];
                    if (!sk[p]) continue;
                    const x = p % width;
                    const y = (p - x) / width;
                    if (x === 0 || y === 0 || x === width - 1 || y === height - 1) { del.push(p); continue; }
                    const p2 = sk[p - width]; const p3 = sk[p - width + 1]; const p4 = sk[p + 1]; const p5 = sk[p + width + 1];
                    const p6 = sk[p + width]; const p7 = sk[p + width - 1]; const p8 = sk[p - 1]; const p9 = sk[p - width - 1];
                    const b = p2 + p3 + p4 + p5 + p6 + p7 + p8 + p9;
                    if (b < 2 || b > 6) continue;
                    const a = (!p2 && p3) + (!p3 && p4) + (!p4 && p5) + (!p5 && p6) + (!p6 && p7) + (!p7 && p8) + (!p8 && p9) + (!p9 && p2);
                    if (a !== 1) continue;
                    if (step === 0) {
                        if (p2 && p4 && p6) continue;
                        if (p4 && p6 && p8) continue;
                    } else {
                        if (p2 && p4 && p8) continue;
                        if (p2 && p6 && p8) continue;
                    }
                    del.push(p);
                }
                for (let i = 0; i < del.length; i++) sk[del[i]] = 0;
                if (del.length) changed = true;
            }
            list = list.filter((p) => sk[p]);
        }
        // 階段状の余り(つながりを変えずに消せる、端でない画素)を 1 回で削る
        for (let i = 0; i < list.length; i++) {
            const p = list[i];
            if (!sk[p]) continue;
            const n = ring(sk, p, width);
            let count = 0;
            let crossing = 0;
            for (let k = 0; k < 8; k++) {
                count += n[k];
                if (!n[k] && n[(k + 1) % 8]) crossing++;
            }
            if (count >= 2 && crossing === 1) sk[p] = 0;
        }
    }

    /** 8 近傍(上から時計回り) */
    function ring(sk, p, width) {
        return [sk[p - width], sk[p - width + 1], sk[p + 1], sk[p + width + 1], sk[p + width], sk[p + width - 1], sk[p - 1], sk[p - width - 1]];
    }

    function neighbors8(p, width, height) {
        const x = p % width;
        const y = (p - x) / width;
        const out = [];
        for (let dy = -1; dy <= 1; dy++) {
            for (let dx = -1; dx <= 1; dx++) {
                if (!dx && !dy) continue;
                const xx = x + dx;
                const yy = y + dy;
                if (xx < 0 || yy < 0 || xx >= width || yy >= height) continue;
                out.push(yy * width + xx);
            }
        }
        return out;
    }

    /** 骨の画素から、点(端・分かれ目のまとまり)と画素の道筋の線を作る */
    function traceSkeleton(sk, width, height) {
        const total = width * height;
        const cluster = new Int32Array(total).fill(-1);
        const clusters = [];
        const degree = (p) => neighbors8(p, width, height).reduce((n, q) => n + sk[q], 0);
        // 端(近傍 1)と分かれ目(近傍 3 以上)
        const isNode = new Uint8Array(total);
        for (let p = 0; p < total; p++) {
            if (!sk[p]) continue;
            const d = degree(p);
            if (d !== 2 && d > 0) isNode[p] = 1;
        }
        for (let p = 0; p < total; p++) {
            if (!isNode[p] || cluster[p] >= 0) continue;
            const id = clusters.length;
            const members = [p];
            cluster[p] = id;
            for (let i = 0; i < members.length; i++) {
                neighbors8(members[i], width, height).forEach((q) => {
                    if (isNode[q] && cluster[q] < 0) { cluster[q] = id; members.push(q); }
                });
            }
            let sx = 0;
            let sy = 0;
            members.forEach((m) => { sx += m % width; sy += (m - (m % width)) / width; });
            sx /= members.length;
            sy /= members.length;
            let rep = members[0];
            let best = Infinity;
            members.forEach((m) => {
                const dx = (m % width) - sx;
                const dy = (m - (m % width)) / width - sy;
                if (dx * dx + dy * dy < best) { best = dx * dx + dy * dy; rep = m; }
            });
            clusters.push({ rep, members });
        }
        const visited = new Uint8Array(total);
        const edges = [];
        const directPairs = new Set();
        const traceFrom = (c, startPixel, firstStep) => {
            const path = [firstStep];
            visited[firstStep] = 1;
            let prev = startPixel;
            let cur = firstStep;
            for (;;) {
                const cand = neighbors8(cur, width, height).filter((t) => sk[t] && t !== prev
                    && (cluster[t] >= 0 ? (cluster[t] !== c || path.length > 2) : !visited[t]));
                if (cand.length === 0) {
                    // 行き止まり(ふつうは端の点で終わる)。ここを新しい端にする
                    const id = clusters.length;
                    clusters.push({ rep: cur, members: [cur] });
                    cluster[cur] = id;
                    path.pop();
                    return { b: id, path };
                }
                const node = cand.find((t) => cluster[t] >= 0);
                if (node !== undefined) return { b: cluster[node], path };
                const cx = cur % width;
                const four = cand.find((t) => (t % width) === cx || Math.abs(t - cur) === 1);
                const next = four !== undefined ? four : cand[0];
                visited[next] = 1;
                path.push(next);
                prev = cur;
                cur = next;
            }
        };
        for (let c = 0; c < clusters.length; c++) {
            const members = clusters[c].members.slice();
            members.forEach((q) => {
                neighbors8(q, width, height).forEach((s) => {
                    if (!sk[s] || cluster[s] === c) return;
                    if (cluster[s] >= 0) {
                        const o = cluster[s];
                        const key = Math.min(c, o) + ':' + Math.max(c, o);
                        if (directPairs.has(key)) return;
                        directPairs.add(key);
                        edges.push({ a: c, b: o, path: [], alive: true });
                        return;
                    }
                    if (visited[s]) return;
                    const t = traceFrom(c, q, s);
                    edges.push({ a: c, b: t.b, path: t.path, alive: true });
                });
            });
        }
        // 分かれ目の無い輪
        for (let p = 0; p < total; p++) {
            if (!sk[p] || visited[p] || cluster[p] >= 0) continue;
            const id = clusters.length;
            clusters.push({ rep: p, members: [p] });
            cluster[p] = id;
            const next = neighbors8(p, width, height).find((t) => sk[t] && !visited[t] && cluster[t] < 0);
            if (next === undefined) continue;
            const t = traceFrom(id, p, next);
            edges.push({ a: id, b: t.b, path: t.path, alive: true });
        }
        return { clusters, edges };
    }

    const px = (p, width) => [(p % width) + 0.5, (p - (p % width)) / width + 0.5];

    function edgeLength(edge, clusters, width) {
        const pts = [clusters[edge.a].rep].concat(edge.path, [clusters[edge.b].rep]).map((p) => px(p, width));
        let len = 0;
        for (let i = 1; i < pts.length; i++) len += Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
        return len;
    }

    /** 短いひげを刈り、刈ったあと 2 本になった分かれ目は 1 本につなぐ */
    function prune(graph, width, dist, protectedAt) {
        const { clusters, edges } = graph;
        const radius = (c) => dist[clusters[c].rep] / 3;
        const degreeOf = () => {
            const d = new Int32Array(clusters.length);
            edges.forEach((e) => { if (e.alive) { d[e.a]++; d[e.b]++; } });
            return d;
        };
        for (let round = 0; round < 3; round++) {
            const deg = degreeOf();
            let cut = false;
            edges.forEach((e) => {
                if (!e.alive || e.a === e.b) return;
                let leaf = -1;
                let joint = -1;
                if (deg[e.a] === 1 && deg[e.b] >= 3) { leaf = e.a; joint = e.b; } else if (deg[e.b] === 1 && deg[e.a] >= 3) { leaf = e.b; joint = e.a; }
                if (leaf < 0) return;
                if (protectedAt(clusters[leaf].rep, radius(joint))) return;
                if (edgeLength(e, clusters, width) < Math.max(SPUR_MIN, 1.2 * radius(joint) + 6)) { e.alive = false; cut = true; }
            });
            mergeDegreeTwo(graph);
            if (!cut) break;
        }
        // 種の無い小さな網(ひげの残り)を消す
        const parent = clusters.map((_, i) => i);
        const find = (i) => { while (parent[i] !== i) { parent[i] = parent[parent[i]]; i = parent[i]; } return i; };
        edges.forEach((e) => { if (e.alive) parent[find(e.a)] = find(e.b); });
        const lengths = new Map();
        const guarded = new Set();
        edges.forEach((e) => {
            if (!e.alive) return;
            const r = find(e.a);
            lengths.set(r, (lengths.get(r) || 0) + edgeLength(e, clusters, width));
        });
        clusters.forEach((c, i) => { if (protectedAt(c.rep, 0)) guarded.add(find(i)); });
        edges.forEach((e) => {
            if (!e.alive) return;
            const r = find(e.a);
            if ((lengths.get(r) || 0) < ISLAND_MIN_LENGTH && !guarded.has(r)) e.alive = false;
        });
    }

    function mergeDegreeTwo(graph) {
        const { clusters, edges } = graph;
        let merged = true;
        while (merged) {
            merged = false;
            const incident = clusters.map(() => []);
            edges.forEach((e, i) => {
                if (!e.alive) return;
                incident[e.a].push(i);
                if (e.b !== e.a) incident[e.b].push(i);
            });
            for (let c = 0; c < clusters.length; c++) {
                const list = incident[c];
                if (list.length !== 2) continue;
                const e1 = edges[list[0]];
                const e2 = edges[list[1]];
                if (!e1.alive || !e2.alive || e1 === e2 || e1.a === e1.b || e2.a === e2.b) continue;
                // e1 を c で終わる向き、e2 を c から始まる向きにそろえる
                const p1 = e1.b === c ? { a: e1.a, path: e1.path } : { a: e1.b, path: e1.path.slice().reverse() };
                const p2 = e2.a === c ? { b: e2.b, path: e2.path } : { b: e2.a, path: e2.path.slice().reverse() };
                if (p1.a === p2.b && p1.path.length + p2.path.length < 2) continue;
                e1.alive = false;
                e2.alive = false;
                edges.push({ a: p1.a, b: p2.b, path: p1.path.concat([clusters[c].rep], p2.path), alive: true });
                merged = true;
                break;
            }
        }
    }

    /** Douglas-Peucker */
    function simplifyLine(points, epsilon) {
        if (points.length <= 2) return points.slice();
        const keep = new Uint8Array(points.length);
        keep[0] = 1;
        keep[points.length - 1] = 1;
        const stack = [[0, points.length - 1]];
        while (stack.length) {
            const [s, e] = stack.pop();
            const [ax, ay] = points[s];
            const [bx, by] = points[e];
            const len = Math.hypot(bx - ax, by - ay) || 1;
            let best = -1;
            let bestD = 0;
            for (let i = s + 1; i < e; i++) {
                const d = Math.abs((bx - ax) * (ay - points[i][1]) - (ax - points[i][0]) * (by - ay)) / len;
                if (d > bestD) { bestD = d; best = i; }
            }
            if (best >= 0 && bestD > epsilon) {
                keep[best] = 1;
                stack.push([s, best], [best, e]);
            }
        }
        return points.filter((_, i) => keep[i]);
    }

    /**
     * 間引いた折れ線が歩ける所から出ないようにする(2026-12-05、段 31。利用者「ルートが壁を貫通している」)。
     * kept は raw(細線化の骨格の点の並び)の部分列で、最初と最後を含む。区間が ok でなければ、
     * raw のその間の点のうち区間からいちばん離れた点を戻して分ける(Douglas-Peucker と同じ選び方)。
     * 広いホールの分かれ目のまわりの折れ点を捨てると、ホールから細い通路を通る線が 1 本の直線になって通路の壁を突き抜けていた
     */
    function keepInside(raw, kept, ok) {
        const index = new Map(raw.map((q, i) => [q, i]));
        const idx = kept.map((q) => index.get(q));
        if (idx.some((i) => i === undefined)) return kept;
        const out = [raw[idx[0]]];
        const fill = (s, e) => {
            if (e - s < 2 || ok(raw[s], raw[e])) {
                out.push(raw[e]);
                return;
            }
            const [ax, ay] = raw[s];
            const [bx, by] = raw[e];
            const len = Math.hypot(bx - ax, by - ay) || 1;
            let best = s + 1;
            let bestD = -1;
            for (let i = s + 1; i < e; i++) {
                const d = Math.abs((bx - ax) * (ay - raw[i][1]) - (ax - raw[i][0]) * (by - ay)) / len;
                if (d > bestD) { bestD = d; best = i; }
            }
            fill(s, best);
            fill(best, e);
        };
        for (let k = 1; k < idx.length; k++) fill(idx[k - 1], idx[k]);
        return out;
    }

    function bendDegrees(a, b, c) {
        const v1x = b[0] - a[0]; const v1y = b[1] - a[1];
        const v2x = c[0] - b[0]; const v2y = c[1] - b[1];
        const l1 = Math.hypot(v1x, v1y); const l2 = Math.hypot(v2x, v2y);
        if (!l1 || !l2) return 0;
        const cos = Math.max(-1, Math.min(1, (v1x * v2x + v1y * v2y) / (l1 * l2)));
        return Math.acos(cos) * 180 / Math.PI;
    }

    /** 線の上をなぞって、条件を満たすか(1px ごと) */
    function lineOk(x1, y1, x2, y2, width, test) {
        const steps = Math.max(1, Math.ceil(Math.hypot(x2 - x1, y2 - y1)));
        for (let i = 0; i <= steps; i++) {
            const t = i / steps;
            const x = Math.floor(x1 + (x2 - x1) * t);
            const y = Math.floor(y1 + (y2 - y1) * t);
            if (!test(y * width + x, x, y)) return false;
        }
        return true;
    }

    function projectOnSegment(x, y, a, b) {
        const dx = b[0] - a[0];
        const dy = b[1] - a[1];
        const l2 = dx * dx + dy * dy;
        const t = l2 > 0 ? Math.max(0, Math.min(1, ((x - a[0]) * dx + (y - a[1]) * dy) / l2)) : 0;
        return { t, x: a[0] + dx * t, y: a[1] + dy * t };
    }

    /** 線の向き: 'h'(横)・'v'(縦)・'d'(斜め) */
    function axisOf(a, b) {
        const angle = Math.atan2(Math.abs(b[1] - a[1]), Math.abs(b[0] - a[0])) * 180 / Math.PI;
        if (angle <= AXIS_DEGREES) return 'h';
        return angle >= 90 - AXIS_DEGREES ? 'v' : 'd';
    }

    /** 線の上の、条件を満たさない画素の数 */
    function lineBad(a, b, okPixel, width) {
        let bad = 0;
        lineOk(a[0], a[1], b[0], b[1], width, (p) => { if (!okPixel(p)) bad++; return true; });
        return bad;
    }

    /**
     * 網の線を縦横にそろえる(段 26-3)。points は書き換える(角の点は足す)。返すのは新しい線の並び([a, b, 近道の印])。
     * okPixel は歩ける画素か・radiusAt は点のまわりの廊下の半幅。そろえて歩ける所から外へ出る線が増えるなら、その組はそろえない
     */
    function rectifyLines(points, lines, okPixel, radiusAt, width) {
        const list = lines.map((l) => l.slice());
        const incidentOf = () => {
            const inc = points.map(() => []);
            list.forEach((l, i) => { inc[l[0]].push(i); inc[l[1]].push(i); });
            return inc;
        };
        const badOf = (i) => lineBad(points[list[i][0]], points[list[i][1]], okPixel, width);

        // 1. 横の線の組は y を、縦の線の組は x を、長さの重みの平均にそろえる(角・T 字・十字は両方がそろって直角になる)
        ['h', 'v'].forEach((axis) => {
            const c = axis === 'h' ? 1 : 0;
            const inc = incidentOf();
            const parent = points.map((_, i) => i);
            const find = (i) => { while (parent[i] !== i) { parent[i] = parent[parent[i]]; i = parent[i]; } return i; };
            const axisLines = [];
            list.forEach((l, i) => {
                if (axisOf(points[l[0]], points[l[1]]) !== axis) return;
                axisLines.push(i);
                parent[find(l[0])] = find(l[1]);
            });
            const groups = new Map();
            axisLines.forEach((i) => {
                const r = find(list[i][0]);
                if (!groups.has(r)) groups.set(r, { pts: new Set(), lines: [] });
                const g = groups.get(r);
                g.pts.add(list[i][0]);
                g.pts.add(list[i][1]);
                g.lines.push(i);
            });
            [...groups.keys()].sort((p, q) => p - q).forEach((r) => {
                const g = groups.get(r);
                let sw = 0;
                let sv = 0;
                g.lines.forEach((i) => {
                    const a = points[list[i][0]];
                    const b = points[list[i][1]];
                    const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
                    sw += len;
                    sv += len * (a[c] + b[c]) / 2;
                });
                if (sw <= 0) return;
                const target = sv / sw;
                const pts = [...g.pts].sort((p, q) => p - q);
                if (pts.some((p) => Math.abs(points[p][c] - target) > Math.max(RECTIFY_MOVE_MIN, radiusAt(p)))) return;
                const touched = new Set();
                pts.forEach((p) => inc[p].forEach((i) => touched.add(i)));
                const before = new Map();
                touched.forEach((i) => before.set(i, badOf(i)));
                const old = pts.map((p) => points[p][c]);
                pts.forEach((p) => { points[p][c] = target; });
                if ([...touched].some((i) => badOf(i) > before.get(i))) pts.forEach((p, k) => { points[p][c] = old[k]; });
            });
        });

        /*
         * 1b. 段ずれ(廊下の幅が変わる所で、縦の線どうし・横の線どうしが数 px ずれ、その間を短い斜めの線が結ぶ。手元の 1F で 30〜60° の曲がりの元)。
         * 両側の組を 1 本にそろえる。動かしすぎるか歩ける所から出るなら、間の斜めの線を直角の段(Z)にする
         */
        {
            const inc = incidentOf();
            const has = (p, axis, skip) => inc[p].some((i) => i !== skip && axisOf(points[list[i][0]], points[list[i][1]]) === axis);
            const chainOf = (start, axis, skip) => {
                const pts = new Set([start]);
                const used = new Set();
                const open = [start];
                while (open.length) {
                    const p = open.pop();
                    inc[p].forEach((i) => {
                        if (i === skip || used.has(i) || axisOf(points[list[i][0]], points[list[i][1]]) !== axis) return;
                        used.add(i);
                        const o = list[i][0] === p ? list[i][1] : list[i][0];
                        if (!pts.has(o)) { pts.add(o); open.push(o); }
                    });
                }
                return { pts, lines: used };
            };
            const tryMove = (pts, c, target) => {
                const touched = new Set();
                pts.forEach((p) => inc[p].forEach((i) => touched.add(i)));
                const before = new Map();
                touched.forEach((i) => before.set(i, badOf(i)));
                const old = pts.map((p) => points[p][c]);
                pts.forEach((p) => { points[p][c] = target; });
                if ([...touched].some((i) => badOf(i) > before.get(i))) {
                    pts.forEach((p, k) => { points[p][c] = old[k]; });
                    return false;
                }
                return true;
            };
            list.forEach((l, i) => {
                const [a, b] = l;
                const A = points[a];
                const B = points[b];
                if (l[2] || axisOf(A, B) !== 'd') return;
                const limit = Math.max(12, CORNER_FACTOR * Math.max(radiusAt(a), radiusAt(b)));
                if (Math.hypot(B[0] - A[0], B[1] - A[1]) > limit) return;
                ['h', 'v'].some((axis) => {
                    const other = axis === 'h' ? 'v' : 'h';
                    if (!has(a, axis, i) || !has(b, axis, i) || has(a, other, i) || has(b, other, i)) return false;
                    const c = axis === 'h' ? 1 : 0;
                    const ca = chainOf(a, axis, i);
                    const cb = chainOf(b, axis, i);
                    if (ca.pts.has(b)) return false;
                    let sw = 0;
                    let sv = 0;
                    [...ca.lines, ...cb.lines].forEach((k) => {
                        const p = points[list[k][0]];
                        const q = points[list[k][1]];
                        const len = Math.hypot(q[0] - p[0], q[1] - p[1]);
                        sw += len;
                        sv += len * (p[c] + q[c]) / 2;
                    });
                    const pts = [...ca.pts, ...cb.pts].sort((p, q) => p - q);
                    if (sw > 0) {
                        const target = sv / sw;
                        if (!pts.some((p) => Math.abs(points[p][c] - target) > Math.max(RECTIFY_MOVE_MIN, radiusAt(p))) && tryMove(pts, c, target)) return true;
                    }
                    // 直角の段: 斜めの線の両端を、もう一方の座標でそろえる
                    tryMove([a, b], 1 - c, (A[1 - c] + B[1 - c]) / 2);
                    return true;
                });
            });
        }

        // 2. 横と縦を結ぶ短い斜めの線は、直角の角(縦の x, 横の y)に置き換える(2 本の脚が歩ける所に収まるときだけ)
        {
            const inc = incidentOf();
            const has = (p, axis, skip) => inc[p].some((i) => i !== skip && axisOf(points[list[i][0]], points[list[i][1]]) === axis);
            const added = [];
            list.forEach((l, i) => {
                const [a, b] = l;
                const A = points[a];
                const B = points[b];
                if (axisOf(A, B) !== 'd') return;
                const limit = Math.max(12, CORNER_FACTOR * Math.max(radiusAt(a), radiusAt(b)));
                if (Math.hypot(B[0] - A[0], B[1] - A[1]) > limit) return;
                const aH = has(a, 'h', i);
                const aV = has(a, 'v', i);
                const bH = has(b, 'h', i);
                const bV = has(b, 'v', i);
                let corner = null;
                if (aH && !aV && bV && !bH) corner = [B[0], A[1]];
                else if (aV && !aH && bH && !bV) corner = [A[0], B[1]];
                if (!corner) return;
                if (lineBad(A, corner, okPixel, width) + lineBad(corner, B, okPixel, width) > lineBad(A, B, okPixel, width)) return;
                const ci = points.length;
                points.push(corner);
                l[1] = ci;
                added.push([ci, b, l[2]]);
            });
            added.forEach((l) => list.push(l));
        }

        // 3. 同じ向きに続く間の点を消す(近道の線は触らない)
        let changed = true;
        while (changed) {
            changed = false;
            const inc = incidentOf();
            const keys = new Set(list.map((l) => Math.min(l[0], l[1]) + ':' + Math.max(l[0], l[1])));
            for (let p = 0; p < points.length; p++) {
                if (inc[p].length !== 2) continue;
                const [i, j] = inc[p];
                const l1 = list[i];
                const l2 = list[j];
                if (l1[2] || l2[2]) continue;
                const q = l1[0] === p ? l1[1] : l1[0];
                const r = l2[0] === p ? l2[1] : l2[0];
                if (q === r || keys.has(Math.min(q, r) + ':' + Math.max(q, r))) continue;
                if (bendDegrees(points[q], points[p], points[r]) >= COLLINEAR_DEGREES) continue;
                // 消すと歩ける所から出る画素が増えるなら消さない(長い線は 3° 未満の曲がりでも壁をかすめる。段 31)
                if (lineBad(points[q], points[r], okPixel, width) > lineBad(points[q], points[p], okPixel, width) + lineBad(points[p], points[r], okPixel, width)) continue;
                list[i] = [q, r, 0];
                list.splice(j, 1);
                changed = true;
                break;
            }
        }
        return list;
    }

    /**
     * 網を作る。
     * @param {Uint8ClampedArray|Uint8Array} rgba 下絵の画素(RGBA)
     * @param {{seeds:Array, walls:Array}} input 画素の座標(y は下向き)。種は area-segmentation と同じ形({uuid,type,x,y,kind,color,arrow,nodeX?,nodeY?})
     * @returns 画素の座標の結果(points・lines・links・unlinked・islands・walk・reasons・map・stats)
     */
    /**
     * 線が交わる所で乗り換えられるようにする(2026-12-19、段 51。調査 F004)。**points に足し、分けた線の並びを返す**。
     *
     * 近道の線は広間で何本も交わるが、交わる所に点が無いと経路はそこで曲がれず、端の点まで回っていた
     * (専攻科・教育棟 2F の男 WC → エレベーターが、向かい合わせなのに 2 倍の道のり)。線は 1 本も動かさない。
     *   1. 2 本の線が途中どうしで交わる所に点を置く(同じ所に点がもう在れば、それを使う)
     *   2. 点がほかの線の上(CROSS_PX 以内)にあれば、その線をそこで分ける(T 字・重なった線)
     *   3. 同じ所にある別々の点(L 字の角など)どうしを、短い線で結ぶ
     * 回り道の大きい所だけつなぐ形も測ったが(下限 20〜400 画素)、良くなる組が減るだけで、曲がりの増える組はほとんど減らなかった。
     * labelAt は歩ける区画の番号(0 は歩けない)。**同じ区画の中だけ**でつなぐので、壁・扉は越えない
     */
    function joinCrossings(points, lines, labelAt) {
        const gap = (p, q) => Math.hypot(p[0] - q[0], p[1] - q[1]);
        const labels = points.map(([x, y]) => labelAt(x, y));
        const marks = [...new Set(lines.flatMap(([a, b]) => [a, b]))].filter((i) => labels[i]).sort((a, b) => a - b);
        for (let i = 0; i < lines.length; i++) {
            const [ax, ay] = points[lines[i][0]];
            const ux = points[lines[i][1]][0] - ax;
            const uy = points[lines[i][1]][1] - ay;
            for (let j = i + 1; j < lines.length; j++) {
                const [cx, cy] = points[lines[j][0]];
                const vx = points[lines[j][1]][0] - cx;
                const vy = points[lines[j][1]][1] - cy;
                const det = ux * vy - uy * vx;
                // ほとんど平行な線は交わる所が決まらない(重なりは 2 で分ける)
                if (Math.abs(det) < 0.02 * Math.hypot(ux, uy) * Math.hypot(vx, vy)) continue;
                const t = ((cx - ax) * vy - (cy - ay) * vx) / det;
                const k = ((cx - ax) * uy - (cy - ay) * ux) / det;
                if (t < 0 || t > 1 || k < 0 || k > 1) continue;
                const at = [ax + ux * t, ay + uy * t];
                const label = labelAt(at[0], at[1]);
                if (!label || marks.some((m) => labels[m] === label && gap(points[m], at) <= CROSS_PX)) continue;
                marks.push(points.length);
                labels.push(label);
                points.push(at);
            }
        }
        const out = [];
        const keys = new Set();
        const add = (a, b, shortcut) => {
            const key = Math.min(a, b) + ':' + Math.max(a, b);
            if (a === b || keys.has(key)) return;
            keys.add(key);
            out.push([a, b, shortcut]);
        };
        lines.forEach(([a, b, shortcut]) => {
            const on = [];
            marks.forEach((m) => {
                if (m === a || m === b) return;
                const pr = projectOnSegment(points[m][0], points[m][1], points[a], points[b]);
                const at = [pr.x, pr.y];
                if (gap(points[m], at) > CROSS_PX || labelAt(pr.x, pr.y) !== labels[m]) return;
                if (gap(points[a], at) <= CROSS_PX || gap(points[b], at) <= CROSS_PX) return;
                on.push([pr.t, m]);
            });
            on.sort((p, q) => p[0] - q[0] || p[1] - q[1]);
            const chain = [a].concat(on.map(([, m]) => m), [b]);
            for (let i = 1; i < chain.length; i++) add(chain[i - 1], chain[i], shortcut);
        });
        marks.forEach((m, i) => {
            marks.slice(i + 1).forEach((n) => {
                if (labels[m] === labels[n] && gap(points[m], points[n]) <= CROSS_PX) add(m, n, 1);
            });
        });
        return out;
    }
    /**
     * 扉の確かめ(2026-12-05、段 32-2。定数の注記を参照)。手で決めた扉ごとに [地点 id, 扉の番号, 先の種類, 先の部屋の地点 id|null, [問題]]。
     * 先の種類: walk(廊下など歩ける区画)・room(部屋の地点のある区画)・ante(種の無い区画。前室)・none(外・無し)・same(自分の部屋)。
     * autoDoorRooms は扉を手で決めていない部屋(ほかの部屋が付けた部屋どうしの扉も無いもの)。**純粋関数**
     */
    function checkRoomDoors(map, seeds, walkable, byLabel, width, height, isRoomSeed, manualDoorsOf, headingOf, sharedDoorsByLabel) {
        const labelAt = (x, y) => {
            const xx = Math.floor(x);
            const yy = Math.floor(y);
            return xx < 0 || yy < 0 || xx >= width || yy >= height ? -1 : map.labels[yy * width + xx];
        };
        /** (x, y) から向き heading へ進み、最初の壁の線と、その手前・向こうの区画 { before, after, line }(扉の点が線の上なら手前は逆へ戻って探す) */
        const probe = (x, y, heading) => {
            const rad = (heading * Math.PI) / 180;
            const ax = Math.sin(rad);
            const ay = -Math.cos(rad);
            let line = -1;
            for (let t = 0; t <= DOOR_PROBE_MAX; t += 0.5) {
                const l = labelAt(x + ax * t, y + ay * t);
                if (l < 0) return null;
                if (l === 0) { if (line < 0) line = t; continue; }
                if (line < 0) continue;
                let before = 0;
                for (let u = line - 0.5; u >= -DOOR_PROBE_MAX; u -= 0.5) {
                    const b = labelAt(x + ax * u, y + ay * u);
                    if (b < 0) break;
                    if (b !== 0) { before = b; break; }
                }
                return { before, after: l, line };
            }
            return null;
        };
        /** 自分の部屋 own の扉として読む。壁の片側が own なら、もう片側が先 { other, dist(扉の点から壁の線まで), heading } */
        const read = (own, x, y, heading) => {
            const p = probe(x, y, heading);
            if (!p) return null;
            if (p.before === own) return { other: p.after, dist: p.line, heading };
            if (p.after === own) return { other: p.before, dist: p.line, heading };
            return null;
        };
        const roomSeedOf = (l) => (byLabel.get(l) || []).find((s) => ROOMISH_TYPES.indexOf(s.type) >= 0) || null;
        const kindOf = (l, own) => {
            if (l === own) return 'same';
            const c = l > 0 ? map.components[l] : null;
            if (!c || c.kind === seg.AreaKind.EXTERIOR || c.kind === seg.AreaKind.LEAK) return 'none';
            if (walkable[l]) return 'walk';
            return roomSeedOf(l) ? 'room' : 'ante';
        };
        const usable = (k) => k === 'walk' || k === 'room' || k === 'ante';

        const doorChecks = [];
        const autoDoorRooms = [];
        seeds.forEach((s) => {
            if (ROOMISH_TYPES.indexOf(s.type) < 0) return;
            const own = labelOf(map, s.x, s.y);
            if (!isRoomSeed(s, own)) return;
            const doors = manualDoorsOf(s);
            if (!doors.length) {
                if (!(sharedDoorsByLabel.get(own) || []).length) autoDoorRooms.push(s.uuid);
                return;
            }
            const rows = doors.map((d, i) => {
                const heading = headingOf(d);
                const dirs = heading !== null ? [heading, (heading + 180) % 360] : [0, 90, 180, 270];
                const found = dirs.map((h) => read(own, d[0], d[1], h)).filter(Boolean)
                    .sort((a, b) => (usable(kindOf(b.other, own)) - usable(kindOf(a.other, own))) || a.dist - b.dist);
                const best = found[0] || null;
                const kind = best ? kindOf(best.other, own) : 'none';
                const issues = [];
                if (kind === 'none') issues.push('none');
                if (kind === 'same') issues.push('same-area');
                if (best && best.dist > DOOR_WALL_NEAR) issues.push('not-on-wall');
                if (best && usable(kind) && best.dist <= DOOR_WALL_NEAR) {
                    // 向きと直角に両側へずらしても、同じ壁(近い線)の向こうが同じ先か
                    const rad = (best.heading * Math.PI) / 180;
                    const px = Math.cos(rad);
                    const py = Math.sin(rad);
                    const corner = [DOOR_HALF_PX, -DOOR_HALF_PX].some((k) => {
                        const r = read(own, d[0] + px * k, d[1] + py * k, best.heading);
                        return !r || r.other !== best.other || r.dist > DOOR_WALL_NEAR + 2;
                    });
                    if (corner) issues.push('near-corner');
                }
                const to = kind === 'room' ? roomSeedOf(best.other) : null;
                return [s.uuid, i, kind, to ? to.uuid : null, issues];
            });
            for (let i = 0; i < doors.length; i++) {
                for (let j = i + 1; j < doors.length; j++) {
                    if (Math.hypot(doors[i][0] - doors[j][0], doors[i][1] - doors[j][1]) >= DOOR_GAP_PX) continue;
                    [i, j].forEach((k) => { if (rows[k][4].indexOf('too-close') < 0) rows[k][4].push('too-close'); });
                }
            }
            rows.forEach((r) => doorChecks.push(r));
        });
        return { doorChecks, autoDoorRooms };
    }

    function buildAutoPaths(rgba, width, height, input) {
        const started = Date.now();
        // 色分けの画像(段 33)。画素ごとの種類(paintKinds)。あれば区画の種類と扉は画像で決め、壁ノードの線は使わない(画像の黒線が正本)
        const paint = input.paint && input.paint.length === width * height ? input.paint : null;
        let seeds = input.seeds || [];
        const walls = paint ? [] : (input.walls || []);
        // 区画の種類は planPaint・classifyWalkable が決めるので、ここでは種類の画像を渡さない(段 34 で外の引数は撤廃)
        const map = seg.segmentAreas(rgba, width, height, seeds.filter((s) => s.type !== 'road'), walls);
        const total = width * height;
        const insideAny = new Uint8Array(total);
        for (let p = 0; p < total; p++) insideAny[p] = map.labels[p] > 0 ? 1 : 0;
        const dist0 = distanceTransform(insideAny, width, height);
        const plan = paint ? planPaint(map, paint, seeds, width, height, input) : null;
        if (plan) seeds = plan.seeds;
        const { walkable, reasons, byLabel } = classifyWalkable(map, seeds, dist0);
        if (plan) plan.applyWalkable(walkable, reasons);
        const wl = walkLabels(map, walkable);
        const inside = new Uint8Array(total);
        for (let p = 0; p < total; p++) inside[p] = wl[p] ? 1 : 0;
        const dist = distanceTransform(inside, width, height);
        const roomish = new Uint8Array(map.components.length);
        byLabel.forEach((list, l) => {
            if (!walkable[l] && list.some((s) => ROOMISH_TYPES.indexOf(s.type) >= 0)) roomish[l] = 1;
        });

        // 細線化 → 点と線
        const sk = new Uint8Array(inside);
        thin(sk, width, height);
        const graph = traceSkeleton(sk, width, height);
        const protectSeeds = seeds.filter((s) => PROTECT_TYPES.indexOf(s.type) >= 0);
        const protectedAt = (p, r) => {
            const [x, y] = px(p, width);
            return protectSeeds.some((s) => Math.hypot(s.x - x, s.y - y) <= r + 6);
        };
        prune(graph, width, dist, protectedAt);

        // 折れ線にして間引く。walkOk は 2 点を結ぶ線が歩ける画素だけを通るか(段 31)
        const walkOk = (a, b) => lineOk(a[0], a[1], b[0], b[1], width, (p) => wl[p] > 0);
        const points = [];
        const pointOfCluster = new Map();
        const pointFor = (c) => {
            if (!pointOfCluster.has(c)) {
                pointOfCluster.set(c, points.length);
                points.push(px(graph.clusters[c].rep, width));
            }
            return pointOfCluster.get(c);
        };
        const lines = [];
        const lineKeys = new Set();
        const addLine = (a, b, shortcut) => {
            if (a === b) return false;
            const key = Math.min(a, b) + ':' + Math.max(a, b);
            if (lineKeys.has(key)) return false;
            lineKeys.add(key);
            lines.push([a, b, shortcut ? 1 : 0]);
            return true;
        };
        graph.edges.forEach((e) => {
            if (!e.alive) return;
            const ra = dist[graph.clusters[e.a].rep] / 3;
            const rb = dist[graph.clusters[e.b].rep] / 3;
            const raw = [graph.clusters[e.a].rep].concat(e.path, [graph.clusters[e.b].rep]).map((p) => px(p, width));
            let poly = simplifyLine(raw, DP_EPSILON);
            const first = poly[0];
            const last = poly[poly.length - 1];
            // 分かれ目のまわりの折れ点を捨てる(Y 字のゆがみ)
            let mid = poly.slice(1, -1).filter((q) => Math.hypot(q[0] - first[0], q[1] - first[1]) > ra && Math.hypot(q[0] - last[0], q[1] - last[1]) > rb);
            // 近すぎる点をまとめる
            const merged = [];
            mid.forEach((q) => {
                const prev = merged.length ? merged[merged.length - 1] : first;
                if (Math.hypot(q[0] - prev[0], q[1] - prev[1]) >= MERGE_PX) merged.push(q);
            });
            mid = merged.filter((q) => Math.hypot(q[0] - last[0], q[1] - last[1]) >= MERGE_PX);
            // 歩ける所から出る区間には骨格の点を戻す(段 31。壁を突き抜けない)
            mid = keepInside(raw, [first].concat(mid, [last]), walkOk).slice(1, -1);
            // 曲がりの小さい折れ点を消す(消したあとの線が歩ける所に収まるときだけ。段 31)
            let changed = true;
            while (changed && mid.length) {
                changed = false;
                for (let i = 0; i < mid.length; i++) {
                    const a = i === 0 ? first : mid[i - 1];
                    const c = i === mid.length - 1 ? last : mid[i + 1];
                    if (bendDegrees(a, mid[i], c) < BEND_DEGREES && walkOk(a, c)) { mid.splice(i, 1); changed = true; break; }
                }
            }
            if (e.a === e.b && mid.length < 2) return;
            const ids = [pointFor(e.a)];
            mid.forEach((q) => { ids.push(points.length); points.push(q); });
            ids.push(pointFor(e.b));
            for (let i = 1; i < ids.length; i++) addLine(ids[i - 1], ids[i], false);
        });

        // 縦横にそろえる・角を直角に・同じ向きの間の点を消す(段 26-3)
        {
            const rectified = rectifyLines(points, lines, (p) => wl[p] > 0, (i) => {
                const [x, y] = points[i];
                return dist[Math.floor(y) * width + Math.floor(x)] / 3;
            }, width);
            lines.length = 0;
            lineKeys.clear();
            rectified.forEach(([a, b, s]) => addLine(a, b, !!s));
        }

        /*
         * 行き止まりを延ばす(2026-12-06、段 32-5。指示書「ドアと経路」に足す案。奥の脇の部屋(校長室の形)へ斜めに入っていた)。細線化とひげ刈りで、廊下の奥の線は
         * 奥の壁の手前(廊下の半幅ほど)で切れる。奥の脇の部屋の扉から直角に下ろせるよう、次数 1 の点を最後の区間の向きに 1px ずつ延ばす。
         * 止めるのは、同じ区画を出る所か、壁からの距離が出発点の半分を下回る所(奥の壁から半幅の半分ほど手前)。
         * 階段・出入口のそばの端(守りの点)は動かさない。延ばした線が歩ける所に収まらなければ(段 31)延ばさない
         */
        {
            const degree = new Int32Array(points.length);
            const other = new Int32Array(points.length).fill(-1);
            lines.forEach(([a, b]) => { degree[a]++; degree[b]++; other[a] = b; other[b] = a; });
            for (let i = 0; i < points.length; i++) {
                if (degree[i] !== 1) continue;
                const [x0, y0] = points[i];
                const [x1, y1] = points[other[i]];
                const len = Math.hypot(x0 - x1, y0 - y1);
                if (len < 1) continue;
                const start = Math.floor(y0) * width + Math.floor(x0);
                const label = wl[start];
                const d0 = dist[start];
                if (!label || protectedAt(start, d0 / 3)) continue;
                const ux = (x0 - x1) / len;
                const uy = (y0 - y1) / len;
                let reach = 0;
                for (let k = 1; k <= DEAD_END_MAX; k++) {
                    const xx = Math.floor(x0 + ux * k);
                    const yy = Math.floor(y0 + uy * k);
                    if (xx < 0 || yy < 0 || xx >= width || yy >= height) break;
                    const q = yy * width + xx;
                    if (wl[q] !== label || dist[q] * 2 < d0) break;
                    reach = k;
                }
                if (reach < DEAD_END_MIN) continue;
                const moved = [x0 + ux * reach, y0 + uy * reach];
                if (walkOk(points[other[i]], moved)) points[i] = moved;
            }
        }

        // 網の残らなかった歩ける区画(部屋に囲まれた小さなホールなど。ひげを刈ると何も残らない)は、
        // いちばん広い所に点を 1 つ置き、まわりの部屋と階段のつなぎ先にする
        const hasLine = new Uint8Array(map.components.length);
        lines.forEach(([a, b]) => {
            lineOk(points[a][0], points[a][1], points[b][0], points[b][1], width, (p) => { if (wl[p]) hasLine[wl[p]] = 1; return true; });
        });
        const hubBest = new Map();
        for (let p = 0; p < total; p++) {
            const l = wl[p];
            if (!l || hasLine[l]) continue;
            const cur = hubBest.get(l);
            if (!cur || dist[p] > cur[0]) hubBest.set(l, [dist[p], p]);
        }
        const hubOf = new Map();
        [...hubBest.keys()].sort((a, b) => a - b).forEach((l) => {
            hubOf.set(l, points.length);
            points.push(px(hubBest.get(l)[1], width));
        });

        // 近道の線(同じ区画・見通し・壁から離れている・網での距離が 1.15 倍以上)
        const pointLabel = points.map(([x, y]) => wl[Math.floor(y) * width + Math.floor(x)] || 0);
        const adjacency = points.map(() => []);
        lines.forEach(([a, b]) => {
            const d = Math.hypot(points[a][0] - points[b][0], points[a][1] - points[b][1]);
            adjacency[a].push([b, d]);
            adjacency[b].push([a, d]);
        });
        const candidates = [];
        for (let u = 0; u < points.length; u++) {
            // 線の無い点(そろえたときに消した間の点・残りの区画の点)は近道の端にしない
            if (!pointLabel[u] || !adjacency[u].length) continue;
            const g = new Map([[u, 0]]);
            const open = [[0, u]];
            while (open.length) {
                open.sort((p, q) => p[0] - q[0]);
                const [d, n] = open.shift();
                if (d > (g.get(n) ?? Infinity)) continue;
                adjacency[n].forEach(([m, w]) => {
                    const nd = d + w;
                    if (nd <= SHORTCUT_SEARCH && nd < (g.get(m) ?? Infinity)) { g.set(m, nd); open.push([nd, m]); }
                });
            }
            for (let v = u + 1; v < points.length; v++) {
                if (pointLabel[v] !== pointLabel[u] || !adjacency[v].length) continue;
                const d = Math.hypot(points[u][0] - points[v][0], points[u][1] - points[v][1]);
                if (d < SHORTCUT_MIN || d > SHORTCUT_MAX) continue;
                const along = g.has(v) ? g.get(v) : SHORTCUT_SEARCH + d;
                const label = pointLabel[u];
                const clear = (p) => wl[p] === label && dist[p] >= SHORTCUT_CLEAR * 3;
                const [ux, uy] = points[u];
                const [vx, vy] = points[v];
                // 縦か横の近道はそのまま。斜めは L 字の 2 本(角は同じ区画の中・壁から離れている)。比は L 字の長さで測る(段 26-3)
                if (Math.min(Math.abs(ux - vx), Math.abs(uy - vy)) <= AXIS_SHORTCUT_PX) {
                    if (along / d < SHORTCUT_RATIO || !lineOk(ux, uy, vx, vy, width, clear)) continue;
                    candidates.push([along - d, u, v, null]);
                    continue;
                }
                const lLength = Math.abs(ux - vx) + Math.abs(uy - vy);
                if (along / lLength < SHORTCUT_RATIO) continue;
                const corner = [[vx, uy], [ux, vy]].find(([cx, cy]) => lineOk(ux, uy, cx, cy, width, clear) && lineOk(cx, cy, vx, vy, width, clear));
                if (corner) candidates.push([along - lLength, u, v, corner]);
            }
        }
        candidates.sort((p, q) => q[0] - p[0] || p[1] - q[1] || p[2] - q[2]);
        const shortcutCount = new Int32Array(points.length + candidates.length);
        let shortcuts = 0;
        candidates.forEach(([, u, v, corner]) => {
            if (shortcutCount[u] >= SHORTCUT_PER_POINT || shortcutCount[v] >= SHORTCUT_PER_POINT) return;
            if (corner) {
                const ci = points.length;
                points.push(corner.slice());
                addLine(u, ci, true);
                addLine(ci, v, true);
            } else if (!addLine(u, v, true)) {
                return;
            }
            shortcutCount[u]++;
            shortcutCount[v]++;
            shortcuts++;
        });

        // 地点を網へつなぐ
        const graphPixel = new Int32Array(total).fill(-1);
        lines.forEach(([a, b], i) => {
            lineOk(points[a][0], points[a][1], points[b][0], points[b][1], width, (p) => { if (graphPixel[p] < 0) graphPixel[p] = i; return true; });
        });
        const splits = new Map();
        const queue = new Int32Array(total);
        const stamp = new Int32Array(total);
        let stampId = 0;
        /** 歩ける画素 start から、同じ区画の中を幅優先で進み、いちばん近い網の線を探す */
        const nearestLine = (start, label) => {
            stampId++;
            let head = 0;
            let tail = 0;
            queue[tail++] = start;
            stamp[start] = stampId;
            while (head < tail) {
                const p = queue[head++];
                if (graphPixel[p] >= 0) return { line: graphPixel[p], pixel: p };
                const x = p % width;
                for (let k = 0; k < 4; k++) {
                    const q = k === 0 ? (x > 0 ? p - 1 : -1) : k === 1 ? (x < width - 1 ? p + 1 : -1) : k === 2 ? p - width : p + width;
                    if (q < 0 || q >= total || stamp[q] === stampId || wl[q] !== label) continue;
                    stamp[q] = stampId;
                    queue[tail++] = q;
                }
            }
            return null;
        };
        /** (x, y) を網の線 line の上へ下ろし、つなぎ目の点の番号を返す(端から SNAP_PX 以内なら端の点) */
        const joinAt = (x, y, line) => {
            const [a, b] = lines[line];
            const pr = projectOnSegment(x, y, points[a], points[b]);
            if (Math.hypot(pr.x - points[a][0], pr.y - points[a][1]) <= SNAP_PX) return a;
            if (Math.hypot(pr.x - points[b][0], pr.y - points[b][1]) <= SNAP_PX) return b;
            const list = splits.get(line) || [];
            const near = list.find((s) => Math.hypot(s.x - pr.x, s.y - pr.y) <= SNAP_PX);
            if (near) return near.point;
            const point = points.length;
            points.push([pr.x, pr.y]);
            list.push({ t: pr.t, x: pr.x, y: pr.y, point });
            splits.set(line, list);
            return point;
        };
        /** 歩ける画素 start(区画 label)から網へ。(x, y) はつなぐ元の位置 */
        const linkFrom = (start, label, x, y) => {
            const hit = nearestLine(start, label);
            if (!hit) return hubOf.has(label) ? hubOf.get(label) : null;
            const straight = lineOk(x, y, ...projectPoint(x, y, hit.line), width, (p) => wl[p] === label);
            if (straight) return joinAt(x, y, hit.line);
            const [hx, hy] = px(hit.pixel, width);
            return joinAt(hx, hy, hit.line);
        };
        const projectPoint = (x, y, line) => {
            const [a, b] = lines[line];
            const pr = projectOnSegment(x, y, points[a], points[b]);
            return [pr.x, pr.y];
        };
        const nearestWalkPixel = (x, y, label) => {
            const cx = Math.floor(x);
            const cy = Math.floor(y);
            for (let r = 0; r <= 8; r++) {
                for (let dy = -r; dy <= r; dy++) {
                    for (let dx = -r; dx <= r; dx++) {
                        if (Math.max(Math.abs(dx), Math.abs(dy)) !== r) continue;
                        const xx = cx + dx;
                        const yy = cy + dy;
                        if (xx < 0 || yy < 0 || xx >= width || yy >= height) continue;
                        if (wl[yy * width + xx] === label) return yy * width + xx;
                    }
                }
            }
            return -1;
        };
        const fallbackOffsets = [];
        for (let dy = -FALLBACK_RADIUS; dy <= FALLBACK_RADIUS; dy++) {
            for (let dx = -FALLBACK_RADIUS; dx <= FALLBACK_RADIUS; dx++) {
                const d = Math.hypot(dx, dy);
                if (d <= FALLBACK_RADIUS) fallbackOffsets.push([d, dx, dy]);
            }
        }
        fallbackOffsets.sort((p, q) => p[0] - q[0] || p[2] - q[2] || p[1] - q[1]);
        /** 近くの歩ける画素で、部屋の中を通らず、細い線を数本までしか越えない所(踏面の階段室・扉の見つからない部屋) */
        const fallbackDoor = (x, y, own) => {
            let tried = 0;
            for (const [, dx, dy] of fallbackOffsets) {
                const xx = Math.floor(x) + dx;
                const yy = Math.floor(y) + dy;
                if (xx < 0 || yy < 0 || xx >= width || yy >= height) continue;
                const q = yy * width + xx;
                if (!wl[q]) continue;
                if (++tried > 400) break;
                let crossings = 0;
                let onLine = false;
                const ok = lineOk(x, y, xx + 0.5, yy + 0.5, width, (p) => {
                    const l = map.labels[p];
                    if (l === 0) { if (!onLine) { crossings++; onLine = true; } return crossings <= FALLBACK_MAX_LINES; }
                    onLine = false;
                    return !(roomish[l] && l !== own);
                });
                if (ok) return q;
            }
            return -1;
        };
        /**
         * 部屋の扉: 枠のうち、壁越しに歩ける区画と向き合う一続きの面。
         * targetOf(q) は壁の向こうの画素 q が扉の先になるならその組の番号(既定は歩ける区画の番号)。all なら面をすべて(良い順)返す
         * (段 26-3。前室を通すつなぎは、向こうが前室の区画の面を探す)
         */
        const doorsOf = (label, x, y, targetOf, all) => {
            const target = targetOf || ((q) => wl[q]);
            const c = map.components[label];
            const cands = [];
            // 区画の箱は線の脇の 1px を戻す前の大きさなので、1px 広げて見る(線に接する画素は箱の外にある)
            for (let yy = Math.max(0, c.minY - 1); yy <= Math.min(height - 1, c.maxY + 1); yy++) {
                for (let xx = Math.max(0, c.minX - 1); xx <= Math.min(width - 1, c.maxX + 1); xx++) {
                    const p = yy * width + xx;
                    if (map.labels[p] !== label) continue;
                    for (let d = 0; d < 4; d++) {
                        const [dx, dy] = DIRS4[d];
                        let k = 1;
                        let hitLine = false;
                        for (; k <= DOOR_STEP_MAX; k++) {
                            const qx = xx + dx * k;
                            const qy = yy + dy * k;
                            if (qx < 0 || qy < 0 || qx >= width || qy >= height) { k = DOOR_STEP_MAX + 1; break; }
                            const l = map.labels[qy * width + qx];
                            if (l === 0) { hitLine = true; continue; }
                            break;
                        }
                        if (!hitLine || k > DOOR_STEP_MAX) continue;
                        const qx = xx + dx * k;
                        const qy = yy + dy * k;
                        const q = qy * width + qx;
                        const t = target(q);
                        if (!t) continue;
                        cands.push({ p, x: xx, y: yy, qx, qy, q, d, wlab: t });
                    }
                }
            }
            if (!cands.length) return [];
            // 向き・向き合う区画が同じで、部屋の側の画素が隣り合うものを 1 つの面にまとめる
            const parent = cands.map((_, i) => i);
            const find = (i) => { while (parent[i] !== i) { parent[i] = parent[parent[i]]; i = parent[i]; } return i; };
            const index = new Map();
            cands.forEach((cd, i) => index.set(cd.d + ':' + cd.p, i));
            cands.forEach((cd, i) => {
                for (let dy = -1; dy <= 1; dy++) {
                    for (let dx = -1; dx <= 1; dx++) {
                        const j = index.get(cd.d + ':' + ((cd.y + dy) * width + cd.x + dx));
                        if (j !== undefined && j !== i && cands[j].wlab === cd.wlab) parent[find(i)] = find(j);
                    }
                }
            });
            const faces = new Map();
            cands.forEach((cd, i) => {
                const r = find(i);
                if (!faces.has(r)) faces.set(r, []);
                faces.get(r).push(cd);
            });
            const scored = [...faces.values()].map((members) => {
                const minDist = Math.min(...members.map((m) => Math.hypot(m.qx + 0.5 - x, m.qy + 0.5 - y)));
                return { members, wlab: members[0].wlab, length: members.length, score: members.length - 0.5 * minDist };
            }).sort((a, b) => b.score - a.score || a.wlab - b.wlab);
            const pick = (face) => {
                const horizontal = face.members[0].d < 2;
                const sorted = face.members.slice().sort((a, b) => (horizontal ? a.y - b.y || a.x - b.x : a.x - b.x || a.y - b.y));
                const usable = sorted.length > DOOR_END_MARGIN * 2 + 1 ? sorted.slice(DOOR_END_MARGIN, sorted.length - DOOR_END_MARGIN) : sorted;
                let best = usable[0];
                let bestD = Infinity;
                usable.forEach((m) => {
                    const dd = Math.hypot(m.qx + 0.5 - x, m.qy + 0.5 - y);
                    if (dd < bestD) { bestD = dd; best = m; }
                });
                const [dx, dy] = DIRS4[best.d];
                // p・inX・inY は部屋の側の画素(前室を通すつなぎが、前室の中の道の終わりに使う)
                // d は面の向き(DIRS4 の番号。自動の扉を廊下の線へ直角に下ろすのに使う。段 32-5)
                return { q: best.q, p: best.p, wlab: best.wlab, d: best.d, x: best.qx + 0.5 + dx * DOOR_INSET, y: best.qy + 0.5 + dy * DOOR_INSET, inX: best.x + 0.5, inY: best.y + 0.5 };
            };
            if (all) return scored.map(pick);
            const out = [pick(scored[0])];
            const second = scored.find((f) => f.wlab !== scored[0].wlab && f.length >= SECOND_DOOR_MIN);
            if (second) out.push(pick(second));
            return out;
        };

        /*
         * 前室を通すつなぎ(2026-11-27、段 26-3。利用者「部屋の中に部屋があり、そこに案内できない場合の対処法」→「自動で前室を通す」)。
         * 廊下に面していない部屋は、壁の向こうの歩けない区画(前室。種の無い小さな枠が先・部屋の地点のある区画は後)を探し、
         * その区画が廊下に面していれば「奥の部屋の扉 → 前室の中 → 前室の廊下側の扉 → 網」と 1 本でつなぐ。
         * 前室の中の点は、つなぎの 4 つ目(chain)に持つ。網の点ではないので、ほかの経路の通り抜けには使われない
         */
        const anteKind = (l, own) => {
            const c = map.components[l];
            return !!c && l !== own && !walkable[l] && c.kind !== seg.AreaKind.EXTERIOR && c.kind !== seg.AreaKind.LEAK;
        };
        const innerPath = (A, from, to, fromPixel, toPixel) => {
            const inA = (p) => map.labels[p] === A;
            if (lineOk(from[0], from[1], to[0], to[1], width, inA)) return [];
            for (const corner of [[to[0], from[1]], [from[0], to[1]]]) {
                if (lineOk(from[0], from[1], corner[0], corner[1], width, inA) && lineOk(corner[0], corner[1], to[0], to[1], width, inA)) return [corner];
            }
            // 区画の中の幅優先の道を間引く
            const prev = new Map([[fromPixel, -1]]);
            const open = [fromPixel];
            for (let head = 0; head < open.length && !prev.has(toPixel); head++) {
                const p = open[head];
                const x = p % width;
                for (let k = 0; k < 4; k++) {
                    const q = k === 0 ? (x > 0 ? p - 1 : -1) : k === 1 ? (x < width - 1 ? p + 1 : -1) : k === 2 ? p - width : p + width;
                    if (q < 0 || q >= total || prev.has(q) || !inA(q)) continue;
                    prev.set(q, p);
                    open.push(q);
                }
            }
            if (!prev.has(toPixel)) return null;
            const trail = [];
            for (let p = toPixel; p !== -1; p = prev.get(p)) trail.push(px(p, width));
            trail.reverse();
            const slim = simplifyLine(trail, 1.5).slice(1, -1);
            return slim.length <= MAX_CHAIN - 2 ? slim : null;
        };
        const anteroomLink = (label, x, y) => {
            const faces = doorsOf(label, x, y, (q) => (anteKind(map.labels[q], label) ? map.labels[q] : 0), true);
            const ordered = faces.filter((f) => !roomish[f.wlab]).concat(faces.filter((f) => roomish[f.wlab]));
            for (const inner of ordered) {
                // 通り抜け「通れない」の部屋(段 32-4)は前室にしない
                if (noPassLabels.has(inner.wlab)) continue;
                const outs = doorsOf(inner.wlab, inner.x, inner.y);
                if (!outs.length) continue;
                const out = outs[0];
                const middle = innerPath(inner.wlab, [inner.x, inner.y], [out.inX, out.inY], inner.q, out.p);
                if (middle === null) continue;
                const point = autoDoorLink(out);
                if (point === null) continue;
                return [inner.x, inner.y, point, middle.concat([[out.inX, out.inY], [out.x, out.y]])];
            }
            return null;
        };
        /*
         * 手で決めた扉(2026-11-27、段 26-4。管理アプリの道具「部屋の扉」・lib/map-node-area.php の doors)。
         * 扉の点から MANUAL_DOOR_SNAP 以内の画素を近い順に見て、歩ける画素があればそこから網へ、無ければ前室(anteKind)の画素から
         * 前室の中を通って廊下へ(段 26-3 と同じ)。どちらも無い扉は使わない。返すのは via の 1 つか null。
         * 向きのある扉(段 29-1)は、まず向きの扇の中だけで探す。扇で見つからなければ向きなしと同じに探し、[missed] に数える
         */
        const manualDoorLink = (label, d, missed, hit) => {
            const heading = headingOf(d);
            if (heading !== null) {
                // 段 30-6: 向きの先が廊下なら、扉から向きの方へまっすぐ網の線まで(廊下の真ん中の線へ直角に入る)
                if (hit && hit.kind === 'walk') {
                    const point = straightLink(d[0], d[1], hit);
                    if (point !== null) return [d[0], d[1], point];
                }
                const rad = (heading * Math.PI) / 180;
                const step = manualDoorTry(label, d, manualDoorFind(label, d, [Math.sin(rad), -Math.cos(rad)]));
                if (step) return step;
            }
            const step = manualDoorTry(label, d, manualDoorFind(label, d, null));
            if (step && heading !== null) missed.count++;
            return step;
        };
        /** 扉の点の近くの、いちばん近い歩ける画素と前室の画素。[aim] は向きの単位の向き(null は向きなし) */
        const manualDoorFind = (label, d, aim) => {
            const cx = Math.floor(d[0]);
            const cy = Math.floor(d[1]);
            const radius = aim ? MANUAL_DOOR_SNAP_AIMED : MANUAL_DOOR_SNAP;
            const aimCos = Math.cos((MANUAL_DOOR_AIM_DEGREES * Math.PI) / 180);
            let walk = null;
            let ante = null;
            for (let dy = -radius; dy <= radius; dy++) {
                for (let dx = -radius; dx <= radius; dx++) {
                    const xx = cx + dx;
                    const yy = cy + dy;
                    const dd = Math.hypot(dx, dy);
                    if (dd > radius || xx < 0 || yy < 0 || xx >= width || yy >= height) continue;
                    // 扇の外は見ない(扉の点のすぐそばは向きを問わない)
                    if (aim && dd > 1.5 && dx * aim[0] + dy * aim[1] < aimCos * dd) continue;
                    const q = yy * width + xx;
                    if (wl[q]) { if (!walk || dd < walk.d) walk = { q, d: dd }; continue; }
                    if (anteKind(map.labels[q], label) && (!ante || dd < ante.d)) ante = { q, d: dd };
                }
            }
            return { walk, ante };
        };
        const manualDoorTry = (label, d, found) => {
            const { walk, ante } = found;
            const viaAnte = () => manualDoorAnte(label, d, ante);
            const viaWalk = () => {
                if (!walk) return null;
                const point = linkFrom(walk.q, wl[walk.q], d[0], d[1]);
                return point === null ? null : [d[0], d[1], point];
            };
            // 近い方を先に(前室との間の扉は、壁の向こうの廊下より前室が近い)
            if (walk && (!ante || walk.d <= ante.d)) {
                const step = viaWalk();
                if (step) return step;
            }
            const step = ante ? viaAnte() : null;
            return step || viaWalk();
        };
        const manualDoorAnte = (label, d, ante) => {
            const A = map.labels[ante.q];
            if (noPassLabels.has(A)) return null;
            const [ax, ay] = px(ante.q, width);
            const outs = doorsOf(A, ax, ay);
            if (!outs.length) return null;
            const out = outs[0];
            const middle = innerPath(A, [ax, ay], [out.inX, out.inY], ante.q, out.p);
            if (middle === null) return null;
            const point = autoDoorLink(out);
            if (point === null) return null;
            const chain = middle.concat([[out.inX, out.inY], [out.x, out.y]]);
            return [d[0], d[1], point, chain.length < MAX_CHAIN ? [[ax, ay]].concat(chain) : chain];
        };
        const headingOf = (d) => (d.length > 2 && isFinite(d[2]) ? Number(d[2]) : null);
        /**
         * 扉の点 (x, y) から向き heading へ進み、自分の部屋(label)と壁の線を抜けた先を調べる(段 30-6)。
         * { kind: 'walk' | 'room', q: 入った画素, t: 進んだ長さ, ax, ay: 向き, label: 部屋のとき向こうの区画 } か null
         */
        const castDoor = (label, x, y, heading) => {
            const rad = (heading * Math.PI) / 180;
            const ax = Math.sin(rad);
            const ay = -Math.cos(rad);
            for (let t = 0; t <= DOOR_RAY_CROSS; t += 0.5) {
                const xx = Math.floor(x + ax * t);
                const yy = Math.floor(y + ay * t);
                if (xx < 0 || yy < 0 || xx >= width || yy >= height) return null;
                const q = yy * width + xx;
                if (wl[q]) return { kind: 'walk', q, t, ax, ay };
                const l = map.labels[q];
                if (l === 0 || l === label) continue;
                return anteKind(l, label) ? { kind: 'room', q, t, ax, ay, label: l } : null;
            }
            return null;
        };
        /** castDoor が歩ける区画に入った扉から、同じ向きにまっすぐ進んで最初に当たる網の線へつなぐ。区画を出る・届かないなら null */
        const straightLink = (x, y, hit) => {
            const W = wl[hit.q];
            for (let t = hit.t; t <= hit.t + DOOR_RAY_REACH; t += 0.5) {
                const fx = x + hit.ax * t;
                const fy = y + hit.ay * t;
                const xx = Math.floor(fx);
                const yy = Math.floor(fy);
                if (xx < 0 || yy < 0 || xx >= width || yy >= height) return null;
                const q = yy * width + xx;
                if (wl[q] !== W) return null;
                // 線の画素は 1px ごとなので、まわり 4 つも見る(斜めに進むときにすり抜けない)
                for (const p of [q, xx > 0 ? q - 1 : -1, xx < width - 1 ? q + 1 : -1, q - width, q + width]) {
                    if (p >= 0 && p < total && graphPixel[p] >= 0) return joinAt(fx, fy, graphPixel[p]);
                }
            }
            return null;
        };
        /**
         * 自動の扉(doorsOf が選んだ面)を網へ(段 32-5。利用者の指示書「ドアと経路」の考え方: 扉から廊下の真ん中の線へ直角に)。
         * 面の向きにまっすぐ進んで当たる網の線へつなぐ(手の扉の straightLink と同じ)。当たらなければ今まで通り近い線へ(linkFrom)
         */
        const autoDoorLink = (door) => {
            if (typeof door.d === 'number' && wl[door.q]) {
                const [ax, ay] = DIRS4[door.d];
                const point = straightLink(door.x, door.y, { q: door.q, t: 0, ax, ay });
                if (point !== null) return point;
            }
            return linkFrom(door.q, door.wlab, door.x, door.y);
        };
        /** 扉の点から向きと逆へ戻り、部屋 B の中に入った最初の画素(無ければ -1) */
        const backInto = (B, x, y, hit) => {
            for (let t = 0; t <= DOOR_RAY_CROSS; t += 0.5) {
                const xx = Math.floor(x - hit.ax * t);
                const yy = Math.floor(y - hit.ay * t);
                if (xx < 0 || yy < 0 || xx >= width || yy >= height) return -1;
                const q = yy * width + xx;
                if (map.labels[q] === B) return q;
            }
            return -1;
        };
        /**
         * 部屋どうしの扉 d(castDoor が別の部屋 B に入った)から、B の中を通って B の廊下側の扉から網へ(段 30-6)。
         * B の手の扉で向きの先が廊下のものを先に使い、無ければ自動の扉(前室と同じ。manualDoorAnte)
         */
        const interRoomLink = (label, d, hit) => {
            const B = hit.label;
            // 通り抜け「通れない」の部屋(段 32-4)の中は通さない(指示書の T4: room1 を通れなければ room2 へは着けない)
            if (noPassLabels.has(B)) return null;
            const [bx, by] = px(hit.q, width);
            for (const exit of roomDoorsByLabel.get(B) || []) {
                if (!exit.hit || exit.hit.kind !== 'walk') continue;
                let point = straightLink(exit.d[0], exit.d[1], exit.hit);
                if (point === null) point = linkFrom(exit.hit.q, wl[exit.hit.q], exit.d[0], exit.d[1]);
                if (point === null) continue;
                const inside = backInto(B, exit.d[0], exit.d[1], exit.hit);
                if (inside < 0) continue;
                const [ox, oy] = px(inside, width);
                const middle = innerPath(B, [bx, by], [ox, oy], hit.q, inside);
                if (middle === null) continue;
                const chain = [[bx, by]].concat(middle, [[ox, oy], [exit.d[0], exit.d[1]]]);
                if (chain.length > MAX_CHAIN) continue;
                return [d[0], d[1], point, chain];
            }
            return manualDoorAnte(label, d, { q: hit.q });
        };
        const manualDoorsOf = (s) => (Array.isArray(s.doors) ? s.doors.filter((d) => Array.isArray(d) && isFinite(d[0]) && isFinite(d[1])) : []);
        /** 部屋として扉でつなぐ地点か(下の地点のつなぎと同じ決まり) */
        const isRoomSeed = (s, label) => label !== null && !(wl[Math.floor(s.y) * width + Math.floor(s.x)] || walkable[label])
            && ROOMISH_TYPES.indexOf(s.type) >= 0 && !!map.components[label] && map.components[label].kind !== seg.AreaKind.LEAK;
        // 区画ごとの手の扉(向きの先を先に調べる)と、ほかの部屋が付けた、この区画へ入る扉(逆向き)
        const roomDoorsByLabel = new Map();
        const sharedDoorsByLabel = new Map();
        seeds.forEach((s) => {
            if (LINKED_TYPES.indexOf(s.type) < 0) return;
            const label = labelOf(map, s.x, s.y);
            if (!isRoomSeed(s, label)) return;
            manualDoorsOf(s).forEach((d) => {
                const heading = headingOf(d);
                const hit = heading === null ? null : castDoor(label, d[0], d[1], heading);
                if (!roomDoorsByLabel.has(label)) roomDoorsByLabel.set(label, []);
                roomDoorsByLabel.get(label).push({ d, hit });
                if (!hit || hit.kind !== 'room') return;
                const back = [d[0], d[1], (((heading + 180) % 360) + 360) % 360];
                const backHit = castDoor(hit.label, back[0], back[1], back[2]);
                if (!backHit || backHit.kind !== 'room' || backHit.label !== label) return;
                if (!sharedDoorsByLabel.has(hit.label)) sharedDoorsByLabel.set(hit.label, []);
                sharedDoorsByLabel.get(hit.label).push({ d: back, hit: backHit });
            });
        });
        /*
         * 部屋の通り抜け(2026-12-06、段 32-4。利用者の指示書「ドアと経路」の passable。管理アプリの部屋の窓で決め、種の passThrough)。
         * 「通れない」(false)の部屋の区画は、ほかの部屋のつなぎに使わない(部屋どうしの扉・前室)。部屋そのものは扉でつなぐ(目的地にはなる)。
         * 未設定・「通れる」は今まで通り(経路でいつ通るかは Main/dijkstra.js の isAvoidedRoom)
         */
        const noPassLabels = new Set();
        seeds.forEach((s) => {
            if (s.type !== 'room' || s.passThrough !== false) return;
            const label = labelOf(map, s.x, s.y);
            if (label !== null) noPassLabels.add(label);
        });
        // 部屋の扉は部屋の真ん中に向けて選ぶ(印は真ん中に出るので、部屋 → 扉 → 廊下が真っ直ぐになる。段 26-3)。区画の矢印の地点は除く
        const centers = seg.roomCenters(map, seeds.filter((s) => s.arrow).map((s) => s.uuid));

        const links = {};
        const unlinked = [];
        const throughRooms = [];
        // 手で決めた扉の部屋(段 26-4): [id, 決めた数, 使えた数]
        const manualRooms = [];
        // 部屋どうしの扉で隣の部屋を通してつないだ部屋(段 30-6)
        const interRooms = [];
        let doors = 0;
        /*
         * 「扉は手で付けたものだけ」(2026-12-05、段 32-3。利用者の指示書「ドアと経路」・決定「階ごと」)。管理画面の階の行のチェックで input.manualOnly。
         * 部屋・施設(歩けない区画の中のもの)は、手の扉と部屋どうしの扉だけでつなぐ。手の扉の無い部屋は no-manual-door、
         * 手の扉が 1 つも使えない部屋は manual-failed でつながらない。階段・出入口・廊下の中の地点は今のまま
         */
        // 色分けの画像で作るときは、部屋は印の扉だけでつなぐ(段 33。扉の正本は画像の印)
        const manualOnly = !!(input && input.manualOnly) || !!plan;
        seeds.forEach((s) => {
            if (LINKED_TYPES.indexOf(s.type) < 0) return;
            const at = [typeof s.nodeX === 'number' ? s.nodeX : s.x, typeof s.nodeY === 'number' ? s.nodeY : s.y];
            const label = labelOf(map, s.x, s.y);
            if (label === null) { unlinked.push([s.uuid, 'outside']); return; }
            const via = [];
            let manualBlock = null;
            if (wl[Math.floor(s.y) * width + Math.floor(s.x)] || walkable[label]) {
                const wlab = wl[Math.floor(s.y) * width + Math.floor(s.x)] || label;
                const start = nearestWalkPixel(s.x, s.y, wlab);
                const point = start >= 0 ? linkFrom(start, wlab, s.x, s.y) : null;
                if (point !== null) via.push([null, null, point]);
            } else if (ROOMISH_TYPES.indexOf(s.type) >= 0 && map.components[label] && map.components[label].kind !== seg.AreaKind.LEAK) {
                const manual = manualDoorsOf(s);
                const shared = sharedDoorsByLabel.get(label) || [];
                if (manual.length || shared.length) {
                    // 扉が決めてあれば自動の扉の代わりに使う。1 つも使えなければ自動に戻す(一覧に出す)
                    // 4 つめは、向きの先に廊下が無く近い廊下へつないだ扉の数(段 29-1。1 つ以上のときだけ足す)
                    const missed = { count: 0 };
                    // 部屋どうしの扉(段 30-6)は後回し。廊下へ出る扉でつなげたら使わない(行き止まりの隣の部屋へ寄り道しない)
                    const later = [];
                    let usedOwn = 0;
                    manual.forEach((d) => {
                        const heading = headingOf(d);
                        const hit = heading === null ? null : castDoor(label, d[0], d[1], heading);
                        if (hit && hit.kind === 'room') { later.push({ d, hit, own: true }); return; }
                        const step = manualDoorLink(label, d, missed, hit);
                        if (!step) return;
                        via.push(step);
                        usedOwn++;
                        doors++;
                        if (step.length === 4 && throughRooms.indexOf(s.uuid) < 0) throughRooms.push(s.uuid);
                    });
                    if (via.length) {
                        // 使わなかった部屋どうしの扉も「使える扉」に数える(置き直しは要らない)
                        usedOwn += later.length;
                    } else {
                        // 廊下へ出る扉が無い部屋は、隣の部屋を通る(自分の扉が先・次に隣の部屋が付けた扉)
                        for (const door of later.concat(shared)) {
                            const step = interRoomLink(label, door.d, door.hit);
                            if (!step) continue;
                            via.push(step);
                            if (door.own) usedOwn++;
                            doors++;
                            if (step.length === 4 && throughRooms.indexOf(s.uuid) < 0) throughRooms.push(s.uuid);
                            interRooms.push(s.uuid);
                            break;
                        }
                    }
                    if (manual.length) manualRooms.push(missed.count > 0 ? [s.uuid, manual.length, usedOwn, missed.count] : [s.uuid, manual.length, usedOwn]);
                }
                // 「扉は手で付けたものだけ」の階(段 32-3)は、自動の扉・近くの廊下・前室を使わない(つながらない理由を分けて一覧に出す)
                if (!via.length && manualOnly) manualBlock = manual.length || shared.length ? 'manual-failed' : 'no-manual-door';
                if (!via.length && !manualBlock) {
                    const center = centers[s.uuid];
                    doorsOf(label, center ? center.x : s.x, center ? center.y : s.y).forEach((door) => {
                        const point = autoDoorLink(door);
                        if (point !== null) { via.push([door.x, door.y, point]); doors++; }
                    });
                }
            }
            if (!via.length && !manualBlock) {
                const q = fallbackDoor(s.x, s.y, label);
                if (q >= 0) {
                    const [qx, qy] = px(q, width);
                    const point = linkFrom(q, wl[q], qx, qy);
                    if (point !== null) via.push([qx, qy, point]);
                }
            }
            // 廊下に面していない部屋は前室を通す(段 26-3)
            if (!via.length && !manualBlock && ROOMISH_TYPES.indexOf(s.type) >= 0 && map.components[label] && map.components[label].kind !== seg.AreaKind.LEAK) {
                const center = centers[s.uuid];
                const step = anteroomLink(label, center ? center.x : s.x, center ? center.y : s.y);
                if (step) { via.push(step); throughRooms.push(s.uuid); doors++; }
            }
            // 経由はサーバーの上限(lib/auto-paths.php の KM_AUTO_PATHS_MAX_VIA)まで。段 33-4
            if (via.length) links[s.uuid] = { at, via: via.slice(0, LINK_VIA_MAX) };
            else unlinked.push([s.uuid, manualBlock || 'no-door']);
        });

        /*
         * 色分けの画像の扉(段 33)。扉ごとに網の点を決める(歩ける側から、通る向きにまっすぐ網の線へ)。
         * 門(両側とも歩ける。前室も)は、扉の点を網に足し、両側の網の点と線で結ぶ(扉を通る道)。
         * 入れない場所(赤)の地点は、扉が無くても近い網の線へまっすぐつなぎ、noEntry に入れる(決め 3: 検索に出し、近くの道まで案内)
         */
        const doorMarks = [];
        const noEntry = [];
        if (plan) {
            // 印のその側の端から進む(長い印の真ん中は壁と壁の間の別の区画のことがある)
            const walkRay = (m, sgn) => {
                const ax = m.horiz ? sgn : 0;
                const ay = m.horiz ? 0 : sgn;
                for (let t = Math.max(0, m.half - 1); t <= DOOR_RAY_CROSS + m.half; t += 0.5) {
                    const xx = Math.floor(m.cx + ax * t);
                    const yy = Math.floor(m.cy + ay * t);
                    if (xx < 0 || yy < 0 || xx >= width || yy >= height) return null;
                    const q = yy * width + xx;
                    if (wl[q]) return { q, t, ax, ay };
                    if (map.labels[q] > 0) return null;
                }
                return null;
            };
            const walkPoint = (m, sgn) => {
                const hit = walkRay(m, sgn);
                if (!hit) return null;
                const point = straightLink(m.cx, m.cy, hit);
                return point !== null ? point : linkFrom(hit.q, wl[hit.q], m.cx, m.cy);
            };
            plan.marks.forEach((m) => {
                const walkA = WALK_SIDES.indexOf(m.sideA) >= 0;
                const walkB = WALK_SIDES.indexOf(m.sideB) >= 0;
                let point = null;
                if (walkA && walkB) {
                    const pa = walkPoint(m, -1);
                    const pb = walkPoint(m, 1);
                    if (pa !== null && pb !== null && pa !== pb) {
                        point = points.length;
                        points.push([m.cx, m.cy]);
                        addLine(pa, point, false);
                        addLine(point, pb, false);
                    } else {
                        point = pa !== null ? pa : pb;
                    }
                } else if (walkA) {
                    point = walkPoint(m, -1);
                } else if (walkB) {
                    point = walkPoint(m, 1);
                }
                doorMarks.push(Object.assign({ x: m.cx, y: m.cy, vertical: m.horiz, kind: m.kind, point, a: m.a, b: m.b, sides: [m.sideA, m.sideB], auto: !!m.auto },
                    m.from ? { from: m.from } : {}));
            });
            const unlinkedAt = new Map(unlinked.map((u, i) => [u[0], i]));
            const drop = new Set();
            seeds.forEach((s) => {
                if (LINKED_TYPES.indexOf(s.type) < 0) return;
                const label = labelOf(map, s.x, s.y);
                if (label === null || plan.sideOf(label) !== 'noentry') return;
                noEntry.push(s.uuid);
                if (links[s.uuid] || !unlinkedAt.has(s.uuid)) return;
                let best = null;
                lines.forEach(([a, b], i) => {
                    const pr = projectOnSegment(s.x, s.y, points[a], points[b]);
                    const d = Math.hypot(pr.x - s.x, pr.y - s.y);
                    if (!best || d < best.d) best = { d, i };
                });
                if (!best) return;
                const at = [typeof s.nodeX === 'number' ? s.nodeX : s.x, typeof s.nodeY === 'number' ? s.nodeY : s.y];
                links[s.uuid] = { at, via: [[null, null, joinAt(s.x, s.y, best.i)]] };
                drop.add(unlinkedAt.get(s.uuid));
            });
            if (drop.size) {
                const rest = unlinked.filter((_, i) => !drop.has(i));
                unlinked.length = 0;
                rest.forEach((u) => unlinked.push(u));
            }
        }

        // 扉の確かめ(段 32-2)
        const { doorChecks, autoDoorRooms } = checkRoomDoors(map, seeds, walkable, byLabel, width, height, (s, label) => isRoomSeed(s, label), manualDoorsOf, headingOf, sharedDoorsByLabel);
        // つなぎ目で線を分ける
        const splitLines = [];
        lines.forEach((line, i) => {
            const list = splits.get(i);
            if (!list) { splitLines.push(line); return; }
            list.sort((p, q) => p.t - q.t);
            const chain = [line[0]].concat(list.map((s) => s.point), [line[1]]);
            for (let k = 1; k < chain.length; k++) if (chain[k - 1] !== chain[k]) splitLines.push([chain[k - 1], chain[k], line[2]]);
        });
        // 線が交わる所でも曲がれるようにする(段 51)
        const finalLines = joinCrossings(points, splitLines, (x, y) => wl[Math.floor(y) * width + Math.floor(x)] || 0);

        // つながりの点検
        const parent = points.map((_, i) => i);
        const find = (i) => { while (parent[i] !== i) { parent[i] = parent[parent[i]]; i = parent[i]; } return i; };
        finalLines.forEach(([a, b]) => { parent[find(a)] = find(b); });
        const groups = new Map();
        const groupOf = (i) => {
            const r = find(i);
            if (!groups.has(r)) groups.set(r, { root: r, points: 0, rooms: 0, transfers: 0, links: 0, minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity });
            return groups.get(r);
        };
        const seedById = new Map(seeds.map((s) => [s.uuid, s]));
        Object.keys(links).forEach((id) => {
            const s = seedById.get(id);
            const seen = new Set();
            links[id].via.forEach(([, , p]) => {
                const g = groupOf(p);
                if (seen.has(g)) return;
                seen.add(g);
                g.links++;
                if (ROOMISH_TYPES.indexOf(s.type) >= 0) g.rooms++;
                if (PROTECT_TYPES.indexOf(s.type) >= 0) g.transfers++;
            });
        });
        // 色分けの扉(段 33)の網の点も「つながっている」に数える(外へ出る扉だけの廊下を消さない)。外へ出る扉は乗り継ぎに数える
        doorMarks.forEach((m) => {
            if (m.point === null) return;
            const g = groupOf(m.point);
            g.links++;
            if (m.kind === 'exit') g.transfers++;
        });
        // 地点が 1 つもつながらない網の塊(種の無い大きな部屋の中の線など)は消す。つなぎ先だけの点(小さなホール)は塊に数える
        const keptLines = finalLines.filter(([a]) => (groups.get(find(a)) || { links: 0 }).links > 0);
        const used = new Uint8Array(points.length);
        keptLines.forEach(([a, b]) => { used[a] = 1; used[b] = 1; });
        Object.keys(links).forEach((id) => links[id].via.forEach(([, , p]) => { used[p] = 1; }));
        doorMarks.forEach((m) => { if (m.point !== null) used[m.point] = 1; });
        points.forEach(([x, y], i) => {
            if (!used[i]) return;
            const g = groupOf(i);
            g.points++;
            g.minX = Math.min(g.minX, x); g.minY = Math.min(g.minY, y); g.maxX = Math.max(g.maxX, x); g.maxY = Math.max(g.maxY, y);
        });
        const islands = [...groups.values()].filter((g) => g.points > 0 && g.links > 0).sort((a, b) => b.points - a.points || a.root - b.root);

        return {
            width, height, points, lines: keptLines, links, unlinked, islands, walk: wl, walkable, reasons, map, throughRooms, manualRooms, interRooms,
            doorChecks, autoDoorRooms, manualOnly, painted: !!plan, doorMarks, noEntry,
            stats: Object.assign({
                walkable: walkable.reduce((n, v) => n + v, 0), points: points.length, lines: keptLines.length,
                shortcuts, doors, anterooms: throughRooms.length, interRooms: interRooms.length, unlinked: unlinked.length, islands: islands.length,
                doorIssues: doorChecks.filter((c) => c[4].length > 0).length, ms: Date.now() - started,
            }, plan ? { doorMarks: doorMarks.length, noEntry: noEntry.length } : {}),
        };
    }

    /**
     * 画素の結果を、保存の形(Web の座標・y は上向き・小数 1 桁)へ直す。地点の id が 32 桁の 16 進でないもの(区画の印など)は入れない。
     * 線の距離は Web の座標で max(1, round(長さ))。並びは作った順(同じ材料なら同じ JSON)
     */
    /** 画素の座標 → Web の座標(y は上向き・小数 1 桁) */
    function webScale(result, floor) {
        const cw = Number(floor.coordWidth) > 0 ? Number(floor.coordWidth) : result.width;
        const ch = Number(floor.coordHeight) > 0 ? Number(floor.coordHeight) : result.height;
        const sx = result.width / cw;
        const sy = result.height / ch;
        const r1 = (v) => Math.round(v * 10) / 10;
        // fromX・fromY は逆(Web の座標 → 画素。段 33-4 で前の扉と比べる)
        return { toX: (x) => r1(x / sx), toY: (y) => r1(ch - y / sy), fromX: (x) => x * sx, fromY: (y) => (ch - y) * sy };
    }
    const isNodeId = (id) => typeof id === 'string' && /^[0-9a-f]{32}$/.test(id);

    function toWeb(result, floor) {
        const { toX, toY } = webScale(result, floor);
        const points = result.points.map(([x, y]) => [toX(x), toY(y)]);
        const doors = (result.doorMarks || []).filter((m) => isNodeId(m.uuid))
            .map((m) => [m.uuid, toX(m.x), toY(m.y), m.point, isNodeId(m.a) ? m.a : null, isNodeId(m.b) ? m.b : null, m.kind]);
        const noEntry = (result.noEntry || []).filter((id, i, all) => isNodeId(id) && all.indexOf(id) === i);
        const lines = result.lines.map(([a, b, s]) => {
            const d = Math.max(1, Math.round(Math.hypot(points[a][0] - points[b][0], points[a][1] - points[b][1])));
            return s ? [a, b, d, 1] : [a, b, d];
        });
        const links = {};
        Object.keys(result.links).forEach((id) => {
            if (!/^[0-9a-f]{32}$/.test(id)) return;
            const l = result.links[id];
            links[id] = {
                at: [toX(l.at[0]), toY(l.at[1])],
                // 4 つ目は前室の中の点の並び(段 26-3)
                via: l.via.map(([dx, dy, p, chain]) => {
                    if (dx === null) return [null, null, p];
                    return Array.isArray(chain) ? [toX(dx), toY(dy), p, chain.map(([x, y]) => [toX(x), toY(y)])] : [toX(dx), toY(dy), p];
                }),
            };
        });
        return {
            // v 2(段 26-3): つなぎに前室の中の点の並びが付くことがある。algo は作り方の版
            v: 2, algo: ALGO_VERSION, points, lines, links,
            stats: Object.assign({}, result.stats, {
                unlinked: result.unlinked.filter(([id]) => /^[0-9a-f]{32}$/.test(id)),
                through: (result.throughRooms || []).filter((id) => /^[0-9a-f]{32}$/.test(id)),
                manual: (result.manualRooms || []).filter(([id]) => /^[0-9a-f]{32}$/.test(id)),
                // 扉の確かめ(段 32-2): [地点 id, 扉の番号, 先の種類, 先の部屋の id|null, [問題]] と、扉を手で決めていない部屋
                doorChecks: (result.doorChecks || []).filter(([id]) => /^[0-9a-f]{32}$/.test(id))
                    .map(([id, i, kind, to, issues]) => [id, i, kind, typeof to === 'string' && /^[0-9a-f]{32}$/.test(to) ? to : null, issues.slice()]),
                autoDoorRooms: (result.autoDoorRooms || []).filter((id) => /^[0-9a-f]{32}$/.test(id)),
                islands: result.islands.map((g) => ({ points: g.points, rooms: g.rooms, transfers: g.transfers, box: [toX(g.minX), toY(g.maxY), toX(g.maxX), toY(g.minY)] })),
            }),
            // 作ったときの設定(段 32-3)。「扉は手で付けたものだけ」のときだけ足す(OFF の網は前と同じ形)。色分けの画像で作った網は paint も(段 33)
            ...(result.manualOnly ? { opts: Object.assign({ manualOnly: true }, result.painted ? { paint: true } : {}) } : {}),
            /*
             * 色分けの画像の扉(段 33): [扉 uuid, x, y, 網の点|null, 側 A の地点|null, 側 B の地点|null, 種類]。uuid の無い扉は入れない
             * (uuid は管理画面が前の扉から引き継ぐか新しく付ける。段 33-4)。入れない場所の地点の id
             */
            ...(doors.length ? { doors } : {}),
            ...(noEntry.length ? { noEntry } : {}),
        };
    }

    /**
     * 色分けの画像の扉の一覧(lib/map-doors.php の km_map_doors_normalize の形。Web の座標)。uuid の無い扉は入れない。**純粋関数**
     * 扉の線は壁に沿って、印の真ん中から両側へ DOOR_LINE_HALF ずつ
     */
    function doorList(result, floor) {
        const { toX, toY } = webScale(result, floor);
        return (result.doorMarks || []).filter((m) => isNodeId(m.uuid)).map((m) => {
            const [dx, dy] = m.vertical ? [0, DOOR_LINE_HALF] : [DOOR_LINE_HALF, 0];
            return {
                uuid: m.uuid, x1: toX(m.x - dx), y1: toY(m.y - dy), x2: toX(m.x + dx), y2: toY(m.y + dy), kind: m.kind,
                // 名前と接続 ID(段 33-4。assignDoorIds が前の扉か出入口の地点から引き継いだもの)
                name: typeof m.name === 'string' && m.name !== '' ? m.name : null,
                transferGroupId: typeof m.transferGroupId === 'string' && m.transferGroupId !== '' ? m.transferGroupId : null,
            };
        });
    }

    /** 前の扉を引き継ぐ距離(画素。扉の真ん中どうし)。作り直しで印が少し動いても同じ扉とみなす */
    const DOOR_KEEP_PX = 6;
    /** 出入口の地点から外へ出る扉へ移す距離(画素。地点は扉の内側か外側に少し離れて置いてある) */
    const DOOR_MOVE_PX = 25;
    /** 出入口の地点の既定の名前(lib/map-doors.php の KM_MAP_DOOR_DEFAULT_ENTRANCE_NAME と同じ)。扉には名前として持たせない */
    const DEFAULT_ENTRANCE_NAME = '出入り口';

    /**
     * 扉の uuid・名前・接続 ID を決める(2026-12-06、段 33-4)。**result.doorMarks に書く**(uuid・name・transferGroupId・origin)。
     *
     *   1. 前の扉(その階に置いてある扉。Web の座標)から DOOR_KEEP_PX 以内 → uuid・名前・接続 ID を引き継ぐ(origin 'kept')。
     *      ただし外へ出る扉で、前の扉に名前も接続 ID も無く、DOOR_MOVE_PX 以内にまだ移していない出入口の地点があれば引き継がない(2 で移す。12-08)
     *   2. 出入口の地点から移す(origin 'moved')。uuid は地点の id(「ここ」QR・読み・別名・英語の名前・URL が切れない)。
     *      自動で置いた扉(決め 5)は元の地点(from)から。外へ出る扉(exit)は DOOR_MOVE_PX 以内の地点から
     *   3. 残りは新しい uuid(newId。origin 'new')
     * 1 つの前の扉・1 つの地点は 1 つの扉にだけ。近い組から決める。前の扉と同じ id の地点(前に移したもの)は使い済み
     *
     * @param previous 前の扉 [{uuid, x1, y1, x2, y2, name, transferGroupId}](lib/map-doors.php の km_map_doors_all の 1 階分)
     * @param entrances 出入口の地点 [{uuid, x, y, name, transferGroupId}](x・y は**画素**)
     * @returns {{kept: number, moved: Array<[string, number]>, fresh: number, unmoved: string[], lost: object[]}}
     *   moved は [地点 id, 扉の番号]・unmoved は移せなかった地点・lost は引き継がれなかった前の扉
     */
    function assignDoorIds(result, floor, previous, entrances, newId) {
        const marks = result.doorMarks || [];
        const { fromX, fromY } = webScale(result, floor);
        const prev = (previous || []).filter((d) => isNodeId(d.uuid)).map((d) => ({
            d, x: fromX((d.x1 + d.x2) / 2), y: fromY((d.y1 + d.y2) / 2),
        }));
        const ents = (entrances || []).filter((e) => isNodeId(e.uuid));
        const usedIds = new Set();
        const text = (v) => (typeof v === 'string' && v.trim() !== '' ? v.trim() : null);
        const take = (m, uuid, name, transferGroupId, origin) => {
            m.uuid = uuid;
            m.name = name;
            m.transferGroupId = transferGroupId;
            m.origin = origin;
            usedIds.add(uuid);
        };
        // 近い組から決める(同じ距離なら並びの順)
        const pairUp = (cands, max, onPair) => {
            const pairs = [];
            marks.forEach((m, i) => {
                if (m.uuid) return;
                cands.forEach((c, j) => {
                    const d = Math.hypot(m.x - c.x, m.y - c.y);
                    if (d <= max) pairs.push([d, i, j]);
                });
            });
            pairs.sort((p, q) => p[0] - q[0] || p[1] - q[1] || p[2] - q[2]);
            const doneJ = new Set();
            pairs.forEach(([, i, j]) => {
                if (marks[i].uuid || doneJ.has(j) || !onPair(marks[i], cands[j])) return;
                doneJ.add(j);
            });
        };
        marks.forEach((m) => { delete m.uuid; delete m.name; delete m.transferGroupId; delete m.origin; });
        /*
         * まだ移していない出入口の地点(前の扉と同じ id の地点は前に移したもの)。外へ出る扉の近くにあれば、名前も接続 ID も無い
         * 前の扉より先に移す(2026-12-08、段 34-4。外通路の 2 つの印が建物どうしの扉だったときに自動の id で扉が置かれ、
         * 印を直して外へ出る扉になっても、その自動の id が先に引き継がれて出入口の地点(接続 ID)が移らなかった)
         */
        const prevIds = new Set(prev.map((c) => c.d.uuid));
        const pendingEnts = ents.filter((e) => !prevIds.has(e.uuid));
        const plainPrev = (c) => !text(c.d.name) && !text(c.d.transferGroupId);
        const entranceNear = (m) => m.kind === 'exit'
            && pendingEnts.some((e) => Math.hypot(m.x - e.x, m.y - e.y) <= DOOR_MOVE_PX);
        // 1. 前の扉
        pairUp(prev, DOOR_KEEP_PX, (m, c) => {
            if (plainPrev(c) && entranceNear(m)) return false;
            take(m, c.d.uuid, text(c.d.name), text(c.d.transferGroupId), 'kept');
            return true;
        });
        const nameOf = (e) => {
            const name = text(e.name);
            return name === DEFAULT_ENTRANCE_NAME ? null : name;
        };
        const moved = [];
        const moveFrom = (m, e) => {
            if (usedIds.has(e.uuid)) return false;
            take(m, e.uuid, nameOf(e), text(e.transferGroupId), 'moved');
            moved.push([e.uuid, marks.indexOf(m)]);
            return true;
        };
        // 2. 出入口の地点(自動の扉は元の地点・外へ出る扉は近い地点)
        marks.forEach((m) => {
            if (m.uuid || !m.from) return;
            const e = ents.find((x) => x.uuid === m.from);
            if (e) moveFrom(m, e);
        });
        const exitMarks = marks.filter((m) => m.kind === 'exit');
        const pairExits = (cands, onPair) => {
            const pairs = [];
            exitMarks.forEach((m, i) => {
                if (m.uuid) return;
                cands.forEach((c, j) => {
                    const d = Math.hypot(m.x - c.x, m.y - c.y);
                    if (d <= DOOR_MOVE_PX) pairs.push([d, i, j]);
                });
            });
            pairs.sort((p, q) => p[0] - q[0] || p[1] - q[1] || p[2] - q[2]);
            pairs.forEach(([, i, j]) => { if (!exitMarks[i].uuid) onPair(exitMarks[i], cands[j]); });
        };
        pairExits(ents, moveFrom);
        // 3. 新しい uuid(前の扉・地点の id と重ならないもの)
        let fresh = 0;
        marks.forEach((m) => {
            if (m.uuid) return;
            let id = newId();
            while (!isNodeId(id) || usedIds.has(id) || prev.some((c) => c.d.uuid === id) || ents.some((e) => e.uuid === id)) id = newId();
            take(m, id, null, null, 'new');
            fresh++;
        });
        const movedIds = new Set(moved.map(([id]) => id));
        return {
            kept: marks.filter((m) => m.origin === 'kept').length,
            moved,
            fresh,
            // 前に移した地点(前の扉と同じ id)は移せなかったに数えない
            unmoved: ents.filter((e) => !movedIds.has(e.uuid) && !usedIds.has(e.uuid)).map((e) => e.uuid),
            lost: prev.filter((c) => !usedIds.has(c.d.uuid)).map((c) => c.d),
        };
    }

    /** 乗り継ぎの組の案で、写した位置から組にする距離の下限と、すでにある組のずれに掛ける倍率(外の図の座標) */
    const PAIR_TOLERANCE_MIN = 12;
    const PAIR_TOLERANCE_FACTOR = 3;

    const keyText = (v) => String(v || '').replace(/[\s　]+/g, '').toLowerCase();

    /**
     * 乗り継ぎの組の案(2026-12-06、段 33-4)。接続 ID の無い外へ出る扉どうしを組にする案を出す。**純粋関数**(案は管理画面で利用者が確かめて採る)
     *
     * - 1F ↔ 外: すでに同じ接続 ID を持つ組(出入口の地点から移したもの)が 2 組以上あれば、1F の位置 → 外の位置の相似変換
     *   (拡大・回転・平行移動。最小二乗)を求め、接続 ID の無い 1F の扉を外の図へ写して、近い外の扉と組にする。
     *   許すずれは max(PAIR_TOLERANCE_MIN, すでにある組のずれの最大 × PAIR_TOLERANCE_FACTOR)。別棟の建物に面した外の扉は使わない
     * - 別棟 ↔ 外: 棟(keywords が同じ階をまとめる)の外へ出る扉と、外の図でその棟の地点(名前に keywords を含む)に面した外の扉が
     *   どちらも 1 つのときだけ組にする(多いときは扉の一覧で手で接続 ID を入れる)
     *
     * @param doorsByFloor { [階]: [{uuid, x1, y1, x2, y2, kind, transferGroupId}] }(置いてある扉。Web の座標)
     * @param opts { buildings: [{id, keywords}], outsideFacing: { [外の扉の uuid]: [面している地点の名前] } }
     * @returns {{pairs: Array<{floor: string, uuid: string, outside: string, why: string, d: number}>, matched: number, tolerance: number|null}}
     */
    function suggestTransferPairs(doorsByFloor, opts) {
        const exitsOf = (floorId) => ((doorsByFloor && doorsByFloor[floorId]) || []).filter((d) => d.kind === 'exit' && isNodeId(d.uuid));
        const center = (d) => [(d.x1 + d.x2) / 2, (d.y1 + d.y2) / 2];
        const free = (d) => !(typeof d.transferGroupId === 'string' && d.transferGroupId !== '');
        const facing = (opts && opts.outsideFacing) || {};
        // 棟ごと(keywords が同じ階をまとめる)
        const groups = new Map();
        ((opts && opts.buildings) || []).forEach((b) => {
            const words = (b.keywords || []).map(keyText).filter((w) => w !== '');
            if (!words.length) return;
            const key = words.slice().sort().join('|');
            if (!groups.has(key)) groups.set(key, { words, floors: [] });
            groups.get(key).floors.push(String(b.id));
        });
        const outside = exitsOf('outside');
        const buildingOf = (d) => {
            const names = (facing[d.uuid] || []).map(keyText);
            for (const g of groups.values()) {
                if (names.some((n) => g.words.some((w) => n.indexOf(w) >= 0))) return g;
            }
            return null;
        };
        const pairs = [];
        // 1F ↔ 外
        const mainOutside = outside.filter((d) => buildingOf(d) === null);
        const first = exitsOf('1');
        const known = [];
        first.forEach((d) => {
            if (free(d)) return;
            const o = mainOutside.find((x) => x.transferGroupId === d.transferGroupId);
            if (o) known.push([center(d), center(o)]);
        });
        let tolerance = null;
        if (known.length >= 2) {
            // 複素数の相似変換 w = a z + b(最小二乗)
            const n = known.length;
            const zx = known.reduce((s, k) => s + k[0][0], 0) / n;
            const zy = known.reduce((s, k) => s + k[0][1], 0) / n;
            const wx = known.reduce((s, k) => s + k[1][0], 0) / n;
            const wy = known.reduce((s, k) => s + k[1][1], 0) / n;
            let re = 0;
            let im = 0;
            let den = 0;
            known.forEach(([[x, y], [u, v]]) => {
                const ax = x - zx;
                const ay = y - zy;
                const bx = u - wx;
                const by = v - wy;
                re += bx * ax + by * ay;
                im += by * ax - bx * ay;
                den += ax * ax + ay * ay;
            });
            if (den > 0) {
                const ar = re / den;
                const ai = im / den;
                const map = ([x, y]) => [ar * (x - zx) - ai * (y - zy) + wx, ai * (x - zx) + ar * (y - zy) + wy];
                const worst = Math.max(...known.map(([z, w]) => { const p = map(z); return Math.hypot(p[0] - w[0], p[1] - w[1]); }));
                tolerance = Math.max(PAIR_TOLERANCE_MIN, worst * PAIR_TOLERANCE_FACTOR);
                const cands = [];
                first.forEach((d) => {
                    if (!free(d)) return;
                    const p = map(center(d));
                    mainOutside.forEach((o) => {
                        if (!free(o)) return;
                        const c = center(o);
                        const dist = Math.hypot(p[0] - c[0], p[1] - c[1]);
                        if (dist <= tolerance) cands.push([dist, d, o]);
                    });
                });
                cands.sort((p, q) => p[0] - q[0] || (p[1].uuid < q[1].uuid ? -1 : 1) || (p[2].uuid < q[2].uuid ? -1 : 1));
                const used = new Set();
                const chosen = [];
                cands.forEach(([dist, d, o]) => {
                    if (used.has(d.uuid) || used.has(o.uuid)) return;
                    used.add(d.uuid);
                    used.add(o.uuid);
                    chosen.push({ p: map(center(d)), d, o, dist });
                });
                // 近い順に組むと、並んだ扉(二枚扉など)が入れ替わることがある(写し方のずれの方が扉の間より大きい)。
                // 2 組の相手を入れ替えると合計のずれが減り、どちらも許すずれの内なら入れ替える
                const distTo = (p, o) => { const c = center(o); return Math.hypot(p[0] - c[0], p[1] - c[1]); };
                for (let swapped = true, round = 0; swapped && round < 20; round++) {
                    swapped = false;
                    for (let i = 0; i < chosen.length; i++) {
                        for (let j = i + 1; j < chosen.length; j++) {
                            const a = chosen[i];
                            const b = chosen[j];
                            const ab = distTo(a.p, b.o);
                            const ba = distTo(b.p, a.o);
                            if (ab <= tolerance && ba <= tolerance && ab + ba < a.dist + b.dist - 1e-9) {
                                [a.o, b.o] = [b.o, a.o];
                                a.dist = ab;
                                b.dist = ba;
                                swapped = true;
                            }
                        }
                    }
                }
                chosen.forEach(({ d, o, dist }) => {
                    pairs.push({ floor: '1', uuid: d.uuid, outside: o.uuid, why: 'shape', d: Math.round(dist * 10) / 10 });
                });
            }
        }
        // 別棟 ↔ 外
        groups.forEach((g) => {
            const inner = [];
            g.floors.forEach((f) => exitsOf(f).filter(free).forEach((d) => inner.push([f, d])));
            const outer = outside.filter((d) => free(d) && buildingOf(d) === g);
            if (inner.length === 1 && outer.length === 1) {
                pairs.push({ floor: inner[0][0], uuid: inner[0][1].uuid, outside: outer[0].uuid, why: 'building', d: 0 });
            }
        });
        return { pairs, matched: known.length, tolerance };
    }

    const api = {
        AUTO_PATH_FLOORS, ALGO_VERSION, MAX_CHAIN, DOOR_ISSUES, PAINT, PAINT_MATCH_MIN, DOOR_LINE_HALF, NO_WALK_COLOR, NO_WALK_MIN,
        buildAutoPaths, toWeb, doorList, paintKinds, paintTagsFromSource, comparePaint, findDoorMarks, doorKindOf, assignDoorIds, suggestTransferPairs,
        classifyWalkable, distanceTransform, simplifyLine, keepInside, rectifyLines, joinCrossings, axisOf,
    };
    root.KM_AUTO_PATHS = api;
    if (typeof module === 'object' && module.exports) module.exports = api;
}(typeof window !== 'undefined' ? window : globalThis));
