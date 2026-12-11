/*
 * 経路のデバッグ「位置ノードを全て繋ぐ」の Worker(2026-12-10、段 36-1 の割り込み。利用者の指示「Web Worker で並行にする」)。
 * 画面(Main/route-debug.js)が navigator.hardwareConcurrency の数だけ起こし、出発点を 1 つずつ配る。
 *
 *   init … { deps: [版付きの絶対 URL], nodes, edges, autoPaths, options, autoOptions }(options は今の網・autoOptions は見取り図の網の探し方の設定)
 *           deps(dijkstra.js・auto-route.js・route-debug-core.js・route-debug-solver.js)を読み、画面と**同じ材料**で
 *           今の網と見取り図の網の Dijkstra を組む(app.js の rebuildDijkstra・rebuildAutoDijkstra と同じ)。→ { type: 'ready' }
 *   job  … { id, from, targets } → { type: 'result', id, results: [{from, to, path, passThrough, auto, flags, length, straight, ratio, middle}] }
 *
 * 読むのは同じオリジンの /Main/ の下だけ(静的ファイルの CSP は default-src 'self')。地図の材料は画面から渡すので、ここから通信はしない
 */
/* global importScripts, Dijkstra */
(function () {
    'use strict';

    let ctx = null;
    let judgeNodes = null;

    function allowed(url) {
        try {
            const u = new URL(String(url), self.location.href);
            return u.origin === self.location.origin && u.pathname.indexOf('/Main/') === 0 && /\.js$/.test(u.pathname);
        } catch (e) {
            return false;
        }
    }

    function init(msg) {
        const deps = Array.isArray(msg.deps) ? msg.deps : [];
        if (deps.length === 0 || !deps.every(allowed)) throw new Error('読み込む台本が正しくありません。');
        importScripts.apply(self, deps);
        const nodes = msg.nodes || {};
        const edges = Array.isArray(msg.edges) ? msg.edges : [];
        const options = msg.options || {};
        const base = new Dijkstra(nodes, edges, options);
        let auto = null;
        judgeNodes = nodes;
        if (msg.autoPaths && self.KM_AUTO_ROUTE) {
            const graph = self.KM_AUTO_ROUTE.buildRouteGraph(nodes, edges, msg.autoPaths);
            auto = new Dijkstra(graph.nodes, graph.edges, msg.autoOptions || options);
            judgeNodes = graph.nodes;
        }
        ctx = { auto: auto, base: base };
    }

    function run(msg) {
        const core = self.KM_ROUTE_DEBUG;
        const routes = self.KM_ROUTE_DEBUG_SOLVER.routesFrom(ctx, String(msg.from), (msg.targets || []).map(String));
        return routes.map((r) => Object.assign(r, core.judge({ from: r.from, to: r.to, path: r.path, passThrough: r.passThrough }, judgeNodes)));
    }

    self.onmessage = function (event) {
        const msg = event.data || {};
        try {
            if (msg.type === 'init') {
                init(msg);
                self.postMessage({ type: 'ready' });
            } else if (msg.type === 'job') {
                if (!ctx) throw new Error('まだ準備ができていません。');
                self.postMessage({ type: 'result', id: msg.id, results: run(msg) });
            }
        } catch (e) {
            self.postMessage({ type: 'error', id: msg.id, message: String((e && e.message) || e) });
        }
    };
}());
