/*
 * 経路のデバッグ「位置ノードを全て繋ぐ」を速くする(2026-12-10、段 36-1 の割り込み。利用者の指示「1 つの出発点から全部の行き先を 1 回で求める」)。
 *
 * 組ごとに Dijkstra.findRoute を呼ぶと、探索は n(n−1)/2 回。ダイクストラ法は 1 回の探索で出発点から全部の地点までの最短経路が出るので、
 * **出発点ごとに 1 回**(建物は出入口ごと・避け方の 3 通りまで)にまとめる。**純粋関数**(node で試す: scripts/js/route-debug-solver.test.js)。
 * 画面は Main/route-debug.js、Worker は Main/route-debug-worker.js。
 *
 * **結果は組ごとの findRoute と同じにする**(案内の画面と食い違わないように。試験で全部の組を突き合わせる):
 *   - キューの扱い(並べ替えて先頭を取る・同じ長さなら先に入った方)は dijkstra.js の searchPath のまま
 *   - 組ごとの探索は「途中の部屋・建物を避ける(出発地・目的地は除く)」。1 回の探索では、避ける地点を
 *     **たどり着けるが、そこから先へは進まない**点として扱う。どの行き先 e についても、e までの経路の途中に避ける地点が
 *     入らず、e 自身には入れる —— 組ごとの探索と同じ。出発点は避ける地点でも先へ進む(組ごとの探索と同じ)
 *   - 避けて見つからなければ通り抜けを許して探し直す(findShortestPath)・建物は出入口の組み合わせで選ぶ(Dijkstra.bestDoorRoute)
 *   - 見取り図の網で見つからなければ今の網で引く(app.js の kmRouteDebugApi.route と同じ順)
 */
(function (root) {
    'use strict';

    /**
     * start から全部の地点への探索(searchPath と同じキュー)。start が閉じていれば null。
     * @returns {{distances: Object<string, number>, previous: Object<string, string|null>}|null}
     */
    function searchFrom(dij, start, avoidRooms) {
        if (!dij.adjacencyList[start]) return null;
        const distances = {};
        const previous = {};
        const queue = [];
        for (const id in dij.nodes) {
            if (!dij.adjacencyList[id]) continue;
            if (id === start) {
                distances[id] = 0;
                queue.push({ id: id, priority: 0 });
            } else {
                distances[id] = Infinity;
                queue.push({ id: id, priority: Infinity });
            }
            previous[id] = null;
        }
        while (queue.length) {
            queue.sort((a, b) => a.priority - b.priority);
            const current = queue.shift();
            if (current.priority === Infinity) break;
            const id = current.id;
            // 避ける地点はたどり着けるが、そこから先へは進まない(出発点は除く)
            if (id !== start && dij.isAvoidedRoom(id, avoidRooms)) continue;
            for (const neighbor of dij.adjacencyList[id] || []) {
                const alt = distances[id] + neighbor.weight;
                if (alt < distances[neighbor.node]) {
                    distances[neighbor.node] = alt;
                    previous[neighbor.node] = id;
                    const qi = queue.findIndex((item) => item.id === neighbor.node);
                    if (qi !== -1) queue[qi].priority = alt;
                    else queue.push({ id: neighbor.node, priority: alt });
                }
            }
        }
        return { distances: distances, previous: previous };
    }

    /** 探索の木から end までの経路(searchPath と同じ組み立て)。届かなければ null */
    function pathTo(tree, end) {
        if (!tree || !(tree.distances[end] < Infinity)) return null;
        const path = [];
        let current = end;
        while (current) {
            path.unshift(current);
            current = tree.previous[current];
        }
        return path;
    }

    /** 1 つの Dijkstra について、探索の木と建物の出入口を覚えておく入れ物(出発点が変わったら作り直す) */
    function makeSolver(dij) {
        return { dij: dij, trees: new Map(), doors: new Map() };
    }

    function treeOf(solver, start, avoid) {
        const key = avoid + ':' + start;
        if (!solver.trees.has(key)) solver.trees.set(key, searchFrom(solver.dij, start, avoid));
        return solver.trees.get(key);
    }

    function doorsOf(solver, id) {
        if (!solver.doors.has(id)) solver.doors.set(id, solver.dij.endpointDoors(id));
        return solver.doors.get(id);
    }

    /** findShortestPath(s, e) と同じ答え({path, cost, pass} か null) */
    function shortest(solver, s, e) {
        const dij = solver.dij;
        if (dij.weights.noRoomPassThrough) {
            const strict = treeOf(solver, s, true);
            const path = pathTo(strict, e);
            if (path) return { path: path, cost: strict.distances[e], pass: false };
            // 部屋だけ許す(建物の印は避けたまま。段 51。dijkstra.js の findShortestPath と同じ順)
            const roomsOnly = treeOf(solver, s, 'buildings');
            const through = pathTo(roomsOnly, e);
            if (through) return { path: through, cost: roomsOnly.distances[e], pass: true };
            const loose = treeOf(solver, s, false);
            const again = pathTo(loose, e);
            return again ? { path: again, cost: loose.distances[e], pass: true } : null;
        }
        const tree = treeOf(solver, s, false);
        const path = pathTo(tree, e);
        return path ? { path: path, cost: tree.distances[e], pass: false } : null;
    }

    /** findRoute(a, b) と同じ答え({path, cost, pass} か null) */
    function solve(solver, a, b) {
        const starts = doorsOf(solver, a);
        const ends = doorsOf(solver, b);
        if (!starts.facility && !ends.facility) return shortest(solver, a, b);
        return solver.dij.bestDoorRoute(a, b, starts, ends, (s, e) => shortest(solver, s, e));
    }

    /**
     * 出発点 a から targets の全部へ(kmRouteDebugApi.route(a, b) を targets の数だけ呼んだのと同じ)。
     * @param {{auto: object|null, base: object}} ctx 見取り図の網の Dijkstra(無ければ null)と今の網の Dijkstra
     * @returns {Array<{from: string, to: string, path: string[]|null, passThrough: boolean, auto: boolean}>}
     */
    function routesFrom(ctx, a, targets) {
        const autoSolver = ctx.auto ? makeSolver(ctx.auto) : null;
        const baseSolver = makeSolver(ctx.base);
        const first = autoSolver || baseSolver;
        return (targets || []).map((b) => {
            let found = solve(first, a, b);
            let auto = !!autoSolver && !!found;
            if (!found && autoSolver) {
                found = solve(baseSolver, a, b);
                auto = false;
            }
            return { from: a, to: b, path: found ? found.path : null, passThrough: found ? found.pass : false, auto: auto };
        });
    }

    /**
     * 組(pairsOf の並び。[ids[i], ids[j]]、i < j)を出発点ごとにまとめる。返す順に並べ直せば組の並びに戻る。
     * @returns {Array<{from: string, targets: string[]}>}
     */
    function jobsOf(ids) {
        const list = Array.isArray(ids) ? ids.map(String) : [];
        const out = [];
        for (let i = 0; i < list.length - 1; i++) out.push({ from: list[i], targets: list.slice(i + 1) });
        return out;
    }

    const api = { searchFrom, pathTo, routesFrom, jobsOf };
    root.KM_ROUTE_DEBUG_SOLVER = api;
    if (typeof module === 'object' && module.exports) module.exports = api;
}(typeof self !== 'undefined' ? self : (typeof window !== 'undefined' ? window : globalThis)));
