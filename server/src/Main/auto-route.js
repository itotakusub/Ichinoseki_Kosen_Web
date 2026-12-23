/*
 * 見取り図から作った通路の網で経路を探すためのグラフ(2026-11-27、段 25-2 で Beta・段 27-1 で Release)。
 *
 * 網は管理画面「通路の網」が作って置いたもの(api/map-data.php?autoPaths=1。lib/auto-paths.php・Main/auto-paths.js)。
 * 今の地点と線(graphData)に網を合わせて、Dijkstra(Main/dijkstra.js)にそのまま渡せる形を返す。**純粋関数**(node で試す: scripts/js/auto-route.test.js)。
 *
 *   - 網のある階(1〜5F)だけ。その階の「道ノードに付いた線」だけを外す。**道ノードは消さない**(ほかの地点と同じく網へつなぎ直す。
 *     通路の点を出発地・目的地にする Beta・共有の from=・一時地点・現在地の QR がそのまま動く)
 *   - 自動の点は `auto:<階>:<番号>`(扉は `auto:<階>:d:<地点>:<k>`・足を下ろした点は `auto:<階>:f:<地点>`・
 *     前室の中の点は `auto:<階>:c:<地点>:<k>:<j>`(段 26-3。v 2 の網))。種類は 'road'・autoPath: true
 *     (route-view.js の routeLinePoints・案内文・部屋の通り抜け禁止がそのまま効く)
 *   - 地点のつなぎ(links)は、作ったときから LINK_MOVE_MAX(20)より動いた地点には使わない。つなぎが無い地点は、いちばん近い自動の線へ足を下ろす
 *   - 道の線か道ノードに通行止め(closed)がある階は、網を使わない(今の道で探す。fallbackFloors に返す)
 *   - 前室の中の点は「部屋 → 扉 → 前室の中 → 網の点」の 1 本の行き止まりにしかつながらない。ほかの経路の通り抜けには使われない
 *   - 扉(段 33-5。網の doors: [uuid, x, y, 網の点|null, 側 A の地点|null, 側 B の地点|null, 種類]。色分けの画像で作った網だけ):
 *     公開の地図が扉から合成した出入口(nodes に扉の uuid で在る。外へ出る扉と名前のある扉)は、扉の点として網の点と両側の地点へつなぐ
 *     (接続 ID で dijkstra.js が 1F・外・別棟を乗り継ぐ)。合成していない扉は、外へ出る扉と部屋どうしの扉だけ自動の点
 *     `auto:<階>:x:<扉>` にしてつなぐ(部屋の扉・前室・門は links と網の線が持っている)。廊下の無い棟(網の点が 0)もこれでつながる。
 *     合成した出入口は links・足を下ろす方ではつながない(扉の線の上に在るので、近い線へ下ろすと壁を越える)
 *   - 入れない場所(段 33-5。網の noEntry)は noEntry に返す(線は近い道で止め、帯に一言。route-view.js・app.js)
 */
(function (root) {
    'use strict';

    const LINK_MOVE_MAX = 20;
    const AUTO_PREFIX = 'auto:';

    function isAutoId(id) {
        return typeof id === 'string' && id.indexOf(AUTO_PREFIX) === 0;
    }

    /** 扉の点を自動の点にしてつなぐ種類(合成していない扉。段 33-5) */
    const DOOR_EDGE_KINDS = ['exit', 'inter'];

    /** 網の点が 0 でも、扉があれば使う(廊下の無い棟。段 33-5) */
    function validPaths(p) {
        return !!p && (p.v === 1 || p.v === 2) && Array.isArray(p.points) && Array.isArray(p.lines)
            && (p.points.length > 0 || (Array.isArray(p.doors) && p.doors.length > 0));
    }

    function finite(...values) {
        return values.every((v) => typeof v === 'number' && isFinite(v));
    }

    /** 線分 a-b へ (x, y) から下ろした足。t は 0〜1 */
    function project(x, y, a, b) {
        const dx = b.x - a.x;
        const dy = b.y - a.y;
        const len2 = dx * dx + dy * dy;
        const t = len2 > 0 ? Math.max(0, Math.min(1, ((x - a.x) * dx + (y - a.y) * dy) / len2)) : 0;
        const px = a.x + dx * t;
        const py = a.y + dy * t;
        return { x: px, y: py, t, d: Math.hypot(x - px, y - py) };
    }

    /**
     * @param {Object<string, object>} nodes graphData.nodes(id がキー。x・y・floor・type・closed)
     * @param {Array<object>} edges graphData.edges({source, target, distance, wall?, closed?})
     * @param {Object<string, {v:number, points:Array, lines:Array, links:Object}>} autoByFloor ?autoPaths=1 の autoPaths
     * @returns {{nodes:Object, edges:Array, autoNodes:Object, floors:string[], fallbackFloors:string[], footDrops:number, staleLinks:number,
     *   doorEdges:number, noEntry:string[]}}
     */
    function buildRouteGraph(nodes, edges, autoByFloor) {
        const byFloor = autoByFloor && typeof autoByFloor === 'object' ? autoByFloor : {};
        const candidates = Object.keys(byFloor).filter((f) => validPaths(byFloor[f])).sort();
        // 道の線・道ノードに通行止めがある階は使わない
        const closedFloors = new Set();
        const isRoad = (n) => !!n && String(n.type) === 'road';
        Object.keys(nodes).forEach((id) => {
            const n = nodes[id];
            if (n && n.closed && isRoad(n)) closedFloors.add(String(n.floor));
        });
        edges.forEach((e) => {
            if (!e || e.wall || !e.closed) return;
            [nodes[e.source], nodes[e.target]].forEach((n) => { if (isRoad(n)) closedFloors.add(String(n.floor)); });
        });
        const floors = candidates.filter((f) => !closedFloors.has(f));
        const fallbackFloors = candidates.filter((f) => closedFloors.has(f));
        const used = new Set(floors);

        // その階の、道ノードに付いた線を外す(外した線の端は「つなぎ直しが要る地点」)
        const outEdges = [];
        const lost = new Set();
        edges.forEach((e) => {
            const a = nodes[e.source];
            const b = nodes[e.target];
            if (!e.wall && a && b && String(a.floor) === String(b.floor) && used.has(String(a.floor)) && (isRoad(a) || isRoad(b))) {
                lost.add(String(e.source));
                lost.add(String(e.target));
                return;
            }
            outEdges.push(e);
        });

        const autoNodes = {};
        const addEdge = (s, t, list) => {
            const a = autoNodes[s] || nodes[s];
            const b = autoNodes[t] || nodes[t];
            // 長さは座標のまま(2026-12-19)。以前は 1 未満の線を 1 と数えていて、長さがほぼ同じ 2 本の道でアプリ(AutoRoute.kt)と違う方を選んでいた
            const edge = { source: s, target: t, distance: Math.hypot(Number(a.x) - Number(b.x), Number(a.y) - Number(b.y)), autoPath: true };
            list.push(edge);
            return edge;
        };
        let footDrops = 0;
        let staleLinks = 0;
        let doorEdges = 0;
        const noEntry = new Set();
        const ids = Object.keys(nodes).sort();

        floors.forEach((f) => {
            const paths = byFloor[f];
            const pointIds = [];
            paths.points.forEach((pt, i) => {
                const id = AUTO_PREFIX + f + ':' + i;
                pointIds.push(finite(pt[0], pt[1]) ? id : null);
                if (finite(pt[0], pt[1])) autoNodes[id] = { type: 'road', floor: f, x: pt[0], y: pt[1], name: '', autoPath: true };
            });
            // 網の線(足を下ろすときに分けるので、この階の分は別に持つ)
            let floorEdges = [];
            // 地点から網へのつなぎ(足を下ろす先にはしない)
            const linkEdges = [];
            paths.lines.forEach((line) => {
                const s = pointIds[line[0]];
                const t = pointIds[line[1]];
                if (!s || !t || s === t) return;
                addEdge(s, t, floorEdges);
            });
            const links = paths.links && typeof paths.links === 'object' ? paths.links : {};
            const doors = (Array.isArray(paths.doors) ? paths.doors : [])
                .filter((d) => Array.isArray(d) && d.length >= 7 && typeof d[0] === 'string' && finite(d[1], d[2]));
            // 合成した出入口(扉と同じ id の地点)。links・足を下ろす方ではつながない
            const doorNodeIds = new Set(doors.map((d) => d[0]).filter((id) => nodes[id] && String(nodes[id].floor) === f));
            (Array.isArray(paths.noEntry) ? paths.noEntry : []).forEach((id) => { if (typeof id === 'string') noEntry.add(id); });
            const footDrop = (id, n) => {
                let best = null;
                floorEdges.forEach((e, k) => {
                    const pr = project(Number(n.x), Number(n.y), autoNodes[e.source], autoNodes[e.target]);
                    if (!best || pr.d < best.pr.d) best = { pr, k };
                });
                if (!best) return false;
                const e = floorEdges[best.k];
                let foot;
                if (best.pr.t <= 0.0001) foot = e.source;
                else if (best.pr.t >= 0.9999) foot = e.target;
                else {
                    foot = AUTO_PREFIX + f + ':f:' + id;
                    autoNodes[foot] = { type: 'road', floor: f, x: best.pr.x, y: best.pr.y, name: '', autoPath: true };
                    floorEdges.splice(best.k, 1);
                    addEdge(e.source, foot, floorEdges);
                    addEdge(foot, e.target, floorEdges);
                }
                addEdge(id, foot, linkEdges);
                footDrops++;
                return true;
            };
            ids.forEach((id) => {
                const n = nodes[id];
                if (!n || String(n.floor) !== f || String(n.type) === 'wall' || isAutoId(id) || !finite(Number(n.x), Number(n.y))) return;
                if (doorNodeIds.has(id)) return;
                const link = links[id];
                if (!lost.has(id) && !link) return;
                const fresh = link && Array.isArray(link.at) && Array.isArray(link.via) && link.via.length > 0
                    && Math.hypot(Number(n.x) - link.at[0], Number(n.y) - link.at[1]) <= LINK_MOVE_MAX
                    && link.via.every((v) => Array.isArray(v) && pointIds[v[2]]);
                if (fresh) {
                    link.via.forEach((v, k) => {
                        if (v[0] === null || v[1] === null) {
                            addEdge(id, pointIds[v[2]], linkEdges);
                            return;
                        }
                        const door = AUTO_PREFIX + f + ':d:' + id + ':' + k;
                        autoNodes[door] = { type: 'road', floor: f, x: v[0], y: v[1], name: '', autoPath: true, door: true };
                        addEdge(id, door, linkEdges);
                        // 前室の中の点(v 2): 扉 → 並び → 網の点
                        let last = door;
                        const chain = paths.v === 2 && Array.isArray(v[3]) ? v[3] : [];
                        chain.forEach((c, j) => {
                            if (!Array.isArray(c) || !finite(c[0], c[1])) return;
                            const cid = AUTO_PREFIX + f + ':c:' + id + ':' + k + ':' + j;
                            autoNodes[cid] = { type: 'road', floor: f, x: c[0], y: c[1], name: '', autoPath: true, anteroom: true };
                            addEdge(last, cid, linkEdges);
                            last = cid;
                        });
                        addEdge(last, pointIds[v[2]], linkEdges);
                    });
                    return;
                }
                if (link) staleLinks++;
                footDrop(id, n);
            });
            // 扉(段 33-5): 扉の点 → 網の点・両側の地点
            doors.forEach(([uuid, x, y, point, sideA, sideB, kind]) => {
                let doorId = doorNodeIds.has(uuid) ? uuid : null;
                if (!doorId) {
                    if (DOOR_EDGE_KINDS.indexOf(kind) < 0) return;
                    doorId = AUTO_PREFIX + f + ':x:' + uuid;
                    autoNodes[doorId] = { type: 'road', floor: f, x, y, name: '', autoPath: true, door: true };
                }
                const target = Number.isInteger(point) ? pointIds[point] : null;
                if (target) { addEdge(doorId, target, linkEdges); doorEdges++; }
                [sideA, sideB].forEach((side) => {
                    const n = typeof side === 'string' ? nodes[side] : null;
                    if (!n || side === doorId || String(n.floor) !== f || String(n.type) === 'wall' || !finite(Number(n.x), Number(n.y))) return;
                    addEdge(doorId, side, linkEdges);
                    doorEdges++;
                });
            });
            floorEdges.concat(linkEdges).forEach((e) => outEdges.push(e));
        });

        const merged = Object.assign({}, nodes, autoNodes);
        return { nodes: merged, edges: outEdges, autoNodes, floors, fallbackFloors, footDrops, staleLinks, doorEdges, noEntry: Array.from(noEntry).sort() };
    }

    /** 経路が自動の点を通ったか */
    function usesAutoPath(path) {
        return Array.isArray(path) && path.some(isAutoId);
    }

    /** 線分 a-b から p までの距離 */
    function segmentDistance(p, a, b) {
        return project(p.x, p.y, a, b).d;
    }

    /*
     * 経路のうち、自動の点が続く所を間引く(段 25-2。本番の写しで、廊下を真っ直ぐ行くだけの経路が「曲がる所 12 か所」になった。
     * 網の分かれ目のまわりの小さな折れを、案内文が曲がり角と数えていた)。**消すのは自動の点だけ**(地点・経由地は残る)。
     * 段 26-3: Douglas-Peucker をやめた(直角の角を斜めに結んでしまう)。前から順に、残した点から見て
     * **曲がりが SIMPLIFY_TURN_DEGREES(10°)未満**か、**前後を結ぶ線から SIMPLIFY_JITTER(2)未満しか外れない**点だけを消す。
     * 扉で行き過ぎて戻る点(曲がり SIMPLIFY_BACKTRACK_DEGREES(150°)超で、前か後ろの点が来た線・行く線の上)も消す(線の上を戻るだけなので壁を越えない)。
     * 返すのは {path, keep}(keep は元の経路の何番目を残したか。経由地の位置を付け直すのに使う)
     *
     * stops(2026-12-23、段 66。省ける)は、必ず残す位置の並び。通路の点を経由地にできるようになったので、真っ直ぐな廊下の途中の経由地や
     * 折り返す所の経由地も自動の点になる。そこで区切って間引く(省けば今までと同じ。アプリの AutoRoute.kt と同じ動き)
     */
    const SIMPLIFY_TURN_DEGREES = 10;
    const SIMPLIFY_JITTER = 2;
    const SIMPLIFY_BACKTRACK_DEGREES = 150;
    function simplifyAutoPath(path, nodes, stops) {
        const list = Array.isArray(path) ? path : [];
        const mustKeep = new Set(Array.isArray(stops) ? stops : []);
        const keepFlags = list.map((id) => !isAutoId(id));
        const at = (i) => nodes[list[i]];
        const sameFloor = (i, j) => at(i) && at(j) && String(at(i).floor) === String(at(j).floor);
        const turnOf = (a, b, c) => {
            const d1 = Math.atan2(b.y - a.y, b.x - a.x);
            const d2 = Math.atan2(c.y - b.y, c.x - b.x);
            let t = Math.abs(d2 - d1) * 180 / Math.PI;
            if (t > 180) t = 360 - t;
            return t;
        };
        let i = 0;
        while (i < list.length) {
            if (!isAutoId(list[i])) { i++; continue; }
            let j = i;
            while (j + 1 < list.length && isAutoId(list[j + 1]) && sameFloor(j, j + 1)) j++;
            // 前後の地点を錨にする(同じ階で在るときだけ。無ければ続きの端の自動の点を残す)
            const from = i > 0 && sameFloor(i - 1, i) ? i - 1 : i;
            const to = j + 1 < list.length && sameFloor(j, j + 1) ? j + 1 : j;
            keepFlags[from] = true;
            keepFlags[to] = true;
            let anchor = from;
            for (let k = from + 1; k < to; k++) {
                if (mustKeep.has(k)) {
                    keepFlags[k] = true;
                    anchor = k;
                    continue;
                }
                const a = at(anchor);
                const b = at(k);
                const c = at(k + 1);
                const samePlace = Math.hypot(b.x - a.x, b.y - a.y) < 0.01 || Math.hypot(c.x - b.x, c.y - b.y) < 0.01;
                const turn = samePlace ? 0 : turnOf(a, b, c);
                const backtrack = turn > SIMPLIFY_BACKTRACK_DEGREES && (segmentDistance(c, a, b) < SIMPLIFY_JITTER * 1.5 || segmentDistance(a, b, c) < SIMPLIFY_JITTER * 1.5);
                if (samePlace || backtrack || turn < SIMPLIFY_TURN_DEGREES || segmentDistance(b, a, c) < SIMPLIFY_JITTER) continue;
                keepFlags[k] = true;
                anchor = k;
            }
            i = j + 1;
        }
        const keep = [];
        keepFlags.forEach((k, idx) => { if (k) keep.push(idx); });
        return { path: keep.map((idx) => list[idx]), keep };
    }

    const api = { buildRouteGraph, usesAutoPath, simplifyAutoPath, isAutoId, LINK_MOVE_MAX, SIMPLIFY_TURN_DEGREES, SIMPLIFY_JITTER };
    root.KM_AUTO_ROUTE = api;
    if (typeof module === 'object' && module.exports) module.exports = api;
}(typeof window !== 'undefined' ? window : globalThis));
