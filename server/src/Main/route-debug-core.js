/*
 * 経路のデバッグ「位置ノードを全て繋ぐ」の計算(2026-12-10、段 36-1。利用者の指示
 * 「デバッグで、位置ノードを全て繋ぐ を追加してください。また、ルートがおかしいところを報告できるようにしてください」)。
 *
 * 行き先になる地点のすべての組で経路を引き、**怪しい経路**を見つける。画面は Main/route-debug.js(管理者だけ)、
 * 報告は api/route-report.php。**純粋関数**(node で試す: scripts/js/route-debug.test.js)。
 * アプリの RouteDebug.kt(Test)も同じ決まり・同じしきい値にする。
 *
 *   - pass   途中で部屋や建物を通る(出発地・目的地は除く。通り抜けを「通れる」にした部屋は除く)。
 *            探し直して通り抜けた(dijkstra.js の roomPassThroughUsed)ときも
 *   - detour 遠回り。出発地と目的地が同じ階で、経路の長さ(同じ階の区間だけ数える)が直線の DETOUR_RATIO 倍を超える。
 *            直線が DETOUR_MIN_STRAIGHT より短い組は数えない(隣どうしは少しの回り道でも倍率が大きくなる)
 *   - none   経路なし
 */
(function (root) {
    'use strict';

    const DETOUR_RATIO = 2.5;
    const DETOUR_MIN_STRAIGHT = 40;
    const REASONS = ['pass', 'detour', 'none'];
    const REASON_LABELS = {
        pass: '途中で部屋や建物を通る',
        detour: '遠回り',
        none: '経路なし',
    };
    /** 報告で送る点の数の上限(api/route-report.php の KM_ROUTE_REPORT_PATH_MAX と同じ) */
    const PATH_MAX = 2000;

    /** ids のすべての組(順は問わない。a → b と b → a は 1 組) */
    function pairsOf(ids) {
        const list = Array.isArray(ids) ? ids.map(String) : [];
        const out = [];
        for (let i = 0; i < list.length; i++) {
            for (let j = i + 1; j < list.length; j++) out.push([list[i], list[j]]);
        }
        return out;
    }

    /** 組の数(pairsOf を作らずに。「全階」の確かめに出す) */
    function pairCount(n) {
        const k = Math.max(0, Math.floor(Number(n) || 0));
        return (k * (k - 1)) / 2;
    }

    function xy(node) {
        return [Number(node.x), Number(node.y)];
    }

    /** 経路の長さ。**同じ階の区間だけ**数える(階段・出入口の乗り継ぎは 0) */
    function routeLength(path, nodes) {
        let total = 0;
        for (let i = 1; i < (path || []).length; i++) {
            const a = nodes[path[i - 1]];
            const b = nodes[path[i]];
            if (!a || !b || String(a.floor) !== String(b.floor)) continue;
            const [ax, ay] = xy(a);
            const [bx, by] = xy(b);
            if ([ax, ay, bx, by].every(Number.isFinite)) total += Math.hypot(bx - ax, by - ay);
        }
        return total;
    }

    /** 途中で通る部屋・建物(出発地・目的地と、通り抜けを「通れる」にした部屋は除く) */
    function middleRooms(path, nodes) {
        return (path || []).slice(1, -1).filter((id) => {
            const node = nodes[id];
            if (!node) return false;
            const type = String(node.type);
            if (type !== 'room' && type !== 'facility') return false;
            return node.passThrough !== true;
        });
    }

    /**
     * 1 組の経路の怪しさ。
     * @param {{from: string, to: string, path: string[]|null, passThrough?: boolean}} route
     * @param {Object<string, object>} nodes 地点(自動の点も引けること)
     * @returns {{flags: string[], length: number, straight: number, ratio: number, middle: string[]}}
     */
    function judge(route, nodes) {
        const path = route && Array.isArray(route.path) ? route.path.map(String) : null;
        const from = nodes[String(route.from)];
        const to = nodes[String(route.to)];
        let straight = 0;
        const sameFloor = !!from && !!to && String(from.floor) === String(to.floor);
        if (sameFloor) {
            const [ax, ay] = xy(from);
            const [bx, by] = xy(to);
            if ([ax, ay, bx, by].every(Number.isFinite)) straight = Math.hypot(bx - ax, by - ay);
        }
        if (!path || path.length === 0) {
            return { flags: ['none'], length: 0, straight: straight, ratio: 0, middle: [] };
        }
        const length = routeLength(path, nodes);
        const middle = middleRooms(path, nodes);
        const flags = [];
        if (middle.length > 0 || route.passThrough === true) flags.push('pass');
        const ratio = straight > 0 ? length / straight : 0;
        if (sameFloor && straight >= DETOUR_MIN_STRAIGHT && ratio > DETOUR_RATIO) flags.push('detour');
        return { flags: flags, length: length, straight: straight, ratio: ratio, middle: middle };
    }

    /** 理由ごとの数({pass, detour, none, total, suspicious}) */
    function summarize(results) {
        const out = { total: 0, suspicious: 0 };
        REASONS.forEach((r) => { out[r] = 0; });
        (results || []).forEach((r) => {
            out.total += 1;
            const flags = (r && r.flags) || [];
            if (flags.length > 0) out.suspicious += 1;
            flags.forEach((f) => { if (f in out) out[f] += 1; });
        });
        return out;
    }

    /** 怪しい経路を、経路なし → 部屋を通る → 遠回り(倍率の大きい順)に並べる */
    function sortSuspicious(results) {
        const rank = (r) => (r.flags.indexOf('none') >= 0 ? 0 : (r.flags.indexOf('pass') >= 0 ? 1 : 2));
        return (results || []).filter((r) => r && r.flags && r.flags.length > 0)
            .slice()
            .sort((a, b) => rank(a) - rank(b) || (b.ratio || 0) - (a.ratio || 0));
    }

    /**
     * 報告の本文(api/route-report.php が検める形)。
     * @param {{platform: string, floor?: string, from: string, to: string, vias?: string[], path?: string[]|null,
     *          length?: number, flags?: string[], note?: string, mapSig?: string}} r
     */
    function reportPayload(r) {
        const path = Array.isArray(r.path) ? r.path.map(String).slice(0, PATH_MAX) : [];
        return {
            platform: r.platform === 'app' ? 'app' : 'web',
            floor: r.floor === undefined || r.floor === null ? '' : String(r.floor),
            fromId: String(r.from || ''),
            toId: String(r.to || ''),
            vias: Array.isArray(r.vias) ? r.vias.map(String).slice(0, 50) : [],
            path: path,
            length: Number.isFinite(Number(r.length)) ? Math.round(Number(r.length) * 10) / 10 : 0,
            flags: (Array.isArray(r.flags) ? r.flags : []).filter((f) => REASONS.indexOf(f) >= 0),
            note: String(r.note || '').slice(0, 500),
            mapSig: String(r.mapSig || '').slice(0, 64),
        };
    }

    const api = {
        DETOUR_RATIO, DETOUR_MIN_STRAIGHT, REASONS, REASON_LABELS, PATH_MAX,
        pairsOf, pairCount, routeLength, middleRooms, judge, summarize, sortSuspicious, reportPayload,
    };
    root.KM_ROUTE_DEBUG = api;
    if (typeof module === 'object' && module.exports) module.exports = api;
}(typeof window !== 'undefined' ? window : globalThis));
