/*
 * 塗った区画を押して地点を選ぶ(2026-12-10、段 36-2。利用者「Website側で、色を塗ったところを選択するとノードを選択できるように」)。
 *
 * 公開の地図に届く区画の情報は、塗った画像(areaPath)と部屋の真ん中(roomCenters。{地点の id: [x, y, 左, 下, 右, 上]}・Web の座標)だけ。
 * 1. 押した点を含む箱を、小さい順に並べる(candidates)。
 * 2. 塗った画像が読めていれば、押した画素から同じ色でつながる所を箱の中だけ塗りつぶし、その部屋の真ん中に届くかを見る(regionReaches)。
 *    届かなければ次の箱へ。廊下・空白・ほかの部屋(L 字の箱の重なり)を押しても選ばない。
 *    画像が無い・まだ読めていないときは、いちばん小さい箱を選ぶ。
 * 純粋関数だけ(検査は src/scripts/js/area-pick.test.js)。画像を読むのは app.js
 */
(function (root, factory) {
    const api = factory();
    if (typeof module === 'object' && module.exports) module.exports = api;
    else root.KM_AREA_PICK = api;
}(typeof self !== 'undefined' ? self : this, function () {
    'use strict';

    /** 箱の外へこれだけはみ出していても中とみなす(Web の座標。箱は線の脇の 1px を含まない) */
    const BOX_SLACK = 1;
    /** 同じ色とみなす幅(各色 ±16。area-segmentation.js の PAINT_TAG_TOLERANCE と同じ) */
    const COLOR_TOLERANCE = 16;
    /** 真ん中のこれだけ近くに届けば届いたとみなす(画素) */
    const NEAR_PX = 3;
    /** 塗りつぶしで見る画素の上限(大きな建物の箱でも止まるように) */
    const FILL_MAX = 400000;

    function boxOf(c) {
        if (!Array.isArray(c) || c.length !== 6) return null;
        const v = c.map(Number);
        if (!v.every(Number.isFinite)) return null;
        return { cx: v[0], cy: v[1], left: v[2], bottom: v[3], right: v[4], top: v[5] };
    }

    /**
     * 押した点(Web の座標)を含む箱の地点を、箱の小さい順に返す。usable(id) が false の地点は外す
     * (地図に無い・隠した地点・地点を別の部屋へ動かしたあとの古い箱)
     */
    function candidates(centers, x, y, usable) {
        if (!centers || typeof centers !== 'object') return [];
        const s = BOX_SLACK;
        const hits = [];
        Object.keys(centers).forEach((id) => {
            const b = boxOf(centers[id]);
            if (!b) return;
            if (!(x >= b.left - s && x <= b.right + s && y >= b.bottom - s && y <= b.top + s)) return;
            if (typeof usable === 'function' && !usable(id)) return;
            hits.push({ id: id, area: Math.max(0, b.right - b.left) * Math.max(0, b.top - b.bottom), box: b });
        });
        hits.sort((a, b) => a.area - b.area || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
        return hits;
    }

    /** Web の座標 → 画像の画素(整数)。coord は {w, h}(座標の大きさ)、size は {w, h}(画像の画素の大きさ) */
    function toPixel(x, y, coord, size) {
        const sx = size.w / coord.w;
        const sy = size.h / coord.h;
        return { px: Math.floor(x * sx), py: Math.floor((coord.h - y) * sy) };
    }

    function sameColor(data, i, j, tol) {
        return Math.abs(data[i] - data[j]) <= tol
            && Math.abs(data[i + 1] - data[j + 1]) <= tol
            && Math.abs(data[i + 2] - data[j + 2]) <= tol;
    }

    /**
     * 押した画素 start から、同じ色(start の色 ±tol)でつながる所を箱 rect(画素。left・top・right・bottom を含む)の中だけたどり、
     * target の NEAR_PX 以内に届くか。image は {data: RGBA, width, height}
     */
    function regionReaches(image, start, target, rect, tol) {
        const t = tol === undefined ? COLOR_TOLERANCE : tol;
        const w = image.width;
        const h = image.height;
        const data = image.data;
        const left = Math.max(0, Math.floor(rect.left));
        const top = Math.max(0, Math.floor(rect.top));
        const right = Math.min(w - 1, Math.ceil(rect.right));
        const bottom = Math.min(h - 1, Math.ceil(rect.bottom));
        if (start.px < left || start.px > right || start.py < top || start.py > bottom) return false;
        const bw = right - left + 1;
        const bh = bottom - top + 1;
        if (bw <= 0 || bh <= 0 || bw * bh > FILL_MAX) return false;
        const seen = new Uint8Array(bw * bh);
        const base = (start.py * w + start.px) * 4;
        const stack = [start.px, start.py];
        seen[(start.py - top) * bw + (start.px - left)] = 1;
        const near = NEAR_PX;
        while (stack.length > 0) {
            const y = stack.pop();
            const x = stack.pop();
            if (Math.abs(x - target.px) <= near && Math.abs(y - target.py) <= near) return true;
            const nb = [x - 1, y, x + 1, y, x, y - 1, x, y + 1];
            for (let k = 0; k < 8; k += 2) {
                const nx = nb[k];
                const ny = nb[k + 1];
                if (nx < left || nx > right || ny < top || ny > bottom) continue;
                const si = (ny - top) * bw + (nx - left);
                if (seen[si]) continue;
                seen[si] = 1;
                if (!sameColor(data, (ny * w + nx) * 4, base, t)) continue;
                stack.push(nx, ny);
            }
        }
        return false;
    }

    /**
     * 押した点で選ぶ地点の id(無ければ null)。
     * image が無ければ箱だけで決める(いちばん小さい箱)。あれば塗りの色で確かめる
     */
    function pick(centers, x, y, coord, image, usable) {
        const list = candidates(centers, x, y, usable);
        if (list.length === 0) return null;
        if (!image || !coord || !(coord.w > 0) || !(coord.h > 0)) return list[0].id;
        const size = { w: image.width, h: image.height };
        const start = toPixel(x, y, coord, size);
        if (start.px < 0 || start.py < 0 || start.px >= image.width || start.py >= image.height) return null;
        for (const hit of list) {
            const b = hit.box;
            const target = toPixel(b.cx, b.cy, coord, size);
            const lt = toPixel(b.left, b.top, coord, size);
            const rb = toPixel(b.right, b.bottom, coord, size);
            const rect = { left: lt.px - 2, top: lt.py - 2, right: rb.px + 2, bottom: rb.py + 2 };
            if (regionReaches(image, start, target, rect)) return hit.id;
        }
        return null;
    }

    return {
        BOX_SLACK: BOX_SLACK,
        COLOR_TOLERANCE: COLOR_TOLERANCE,
        NEAR_PX: NEAR_PX,
        candidates: candidates,
        toPixel: toPixel,
        regionReaches: regionReaches,
        pick: pick,
    };
}));
