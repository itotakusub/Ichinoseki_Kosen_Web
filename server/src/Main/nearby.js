/*
 * 近くの場所(段 43。2026-12-17)。決めた場所から、同じ階の場所を近い順に並べる。
 *
 * - 距離は見取り図の上の直線(経路の長さではない)。画面にも「直線で」と書く
 * - 階が違うと図の上の位置を比べても意味が無いので、ほかの階は距離を付けず、階の近い順に後ろへ分ける
 * - ここは計算だけ(画面は Main/entry.js・場所の一覧は Main/app.js の kmEntryApi.nearby)。アプリの EntryNearby.kt と同じ決まり
 */
(function (root) {
    'use strict';

    /** 見取り図の 1m(画素)。Main/app.js の KM_ROUTE_PX_PER_M・アプリの pixelsPerMeter の既定と同じ */
    const PX_PER_M = 10;

    /**
     * places: [{ floor, x, y, name, … }]・base: { floor, x, y }。
     * 返すのは { same: [{ place, meters }] 近い順, other: [place] 階の近い順 → 名前の順 }。floorOrder(floor) は階の並びの数
     */
    function rank(places, base, options) {
        const opts = options || {};
        const order = opts.floorOrder || function () { return 0; };
        const floor = String(base.floor);
        const same = [];
        const other = [];
        places.forEach(function (place) {
            if (String(place.floor) !== floor) { other.push(place); return; }
            const meters = Math.hypot(Number(place.x) - Number(base.x), Number(place.y) - Number(base.y)) / PX_PER_M;
            if (Number.isFinite(meters)) same.push({ place: place, meters: meters });
        });
        const byName = function (a, b) { return String(a.name).localeCompare(String(b.name), 'ja', { numeric: true }); };
        same.sort(function (a, b) { return a.meters - b.meters || byName(a.place, b.place); });
        const far = function (place) { return Math.abs(order(String(place.floor)) - order(floor)); };
        other.sort(function (a, b) { return far(a) - far(b) || order(String(a.floor)) - order(String(b.floor)) || byName(a, b); });
        return { same: same.slice(0, opts.limit || 30), other: other.slice(0, opts.otherLimit === undefined ? 10 : opts.otherLimit) };
    }

    /** 「直線で約 20 m」。10m に丸める(図の縮尺はおおよそなので、細かい数は出さない)。5m より近ければ「すぐそば」 */
    function distanceText(meters) {
        if (!Number.isFinite(meters) || meters < 0) return '';
        return meters < 5 ? 'すぐそば' : '直線で約 ' + Math.max(10, Math.round(meters / 10) * 10) + ' m';
    }

    const api = { rank: rank, distanceText: distanceText };
    if (typeof module === 'object' && module.exports) module.exports = api;
    else root.KmNearby = api;
}(typeof self !== 'undefined' ? self : this));
