/*
 * 経路のデバッグ「位置ノードを全て繋ぐ」と、おかしい経路の報告(2026-12-10、段 36-1。利用者の指示
 * 「デバッグで、位置ノードを全て繋ぐ を追加してください。また、ルートがおかしいところを報告できるようにしてください」)。
 *
 * **管理者だけ。** index.php はサインインした人にだけこのファイルを読ませ、ここで口(api/route-report.php の state)に
 * 書ける管理者かを尋ねてから、左下に「🧪 経路のデバッグ」を出す。一般の人には何も増えない。
 *
 *   - 行き先になる地点のすべての組で、案内と同じ探し方の経路を引く(app.js の window.kmRouteDebugApi)。
 *     計算と怪しさの決まりは Main/route-debug-core.js(部屋を通る・遠回り・経路なし)。
 *     12-10(割り込み): 出発点ごとに 1 回の探索で全部の行き先を引き(Main/route-debug-solver.js)、Worker で並行に回す(Main/route-debug-worker.js)。
 *     結果は組ごとの探し方と同じ(本番の写しの 1F・2F・外の全部の組で一致を確かめた)
 *   - 地図に重ねる(ふつうは細い青・怪しいのは赤・選んだのは橙)。線を押すとその組を選ぶ
 *   - 選んだ組を案内で開く・報告する(一言を添えて表 km_route_reports へ。管理画面「経路の報告」で読む)
 *   - 経路の帯の 🐞 も、管理者のときは「いまの経路を報告」にする(問い合わせのフォームへは引き出しの中のリンクから)
 */
(function () {
    'use strict';

    const core = window.KM_ROUTE_DEBUG;
    if (!core || typeof window.fetch !== 'function') return;
    /** この台本のタグ(Worker の URL と、Worker が読む台本の版付き URL を data- に持つ。index.php) */
    const thisScript = document.currentScript;

    const SLICE_MS = 30;
    const LIST_MAX = 200;
    const COLORS = { normal: '#2563EB', bad: '#DC2626', selected: '#F59E0B' };

    let api = null;
    let layer = null;
    let renderer = null;
    let results = [];
    let job = null;
    let selected = null;
    let filter = 'all';
    let showAll = true;
    let panel = null;
    let confirmAllFloors = false;
    /** 前回の計算の様子({seconds, mode: 'worker'|'main', threads})。結果の下に出す */
    let lastRun = null;

    function csrfToken() {
        const meta = document.querySelector('meta[name="km-csrf"]');
        return meta ? meta.getAttribute('content') || '' : '';
    }

    function post(body) {
        return fetch('/api/route-report.php', {
            method: 'POST',
            credentials: 'same-origin',
            headers: { 'Content-Type': 'application/json', 'X-KM-CSRF': csrfToken() },
            body: JSON.stringify(body),
        }).then((response) => response.json().catch(() => ({ success: false, message: '応答を読めませんでした。' }))
            .then((json) => Object.assign({ status: response.status }, json)));
    }

    function el(tag, className, text) {
        const node = document.createElement(tag);
        if (className) node.className = className;
        if (text !== undefined && text !== null) node.textContent = String(text);
        return node;
    }

    function button(text, onClick, className) {
        const b = el('button', className || 'km-rd-btn', text);
        b.type = 'button';
        b.addEventListener('click', onClick);
        return b;
    }

    function floorLabel(floor) {
        const btn = document.querySelector('.floor-btn[data-floor="' + String(floor).replace(/"/g, '') + '"]');
        return btn ? btn.textContent.trim() : String(floor);
    }

    function reasonText(flags) {
        return (flags || []).map((f) => core.REASON_LABELS[f] || f).join('・');
    }

    /* ---------- 地図の線 ---------- */

    function ensureLayer() {
        if (layer || !window.map || !window.L) return;
        renderer = window.L.canvas({ padding: 0.5 });
        layer = window.L.layerGroup().addTo(window.map);
    }

    function segmentsOnFloor(path, floor) {
        const runs = [];
        let run = [];
        (path || []).forEach((id) => {
            const node = api.node(id);
            const at = node && String(node.floor) === floor ? api.point(id) : null;
            if (at && Number.isFinite(Number(at.x)) && Number.isFinite(Number(at.y))) {
                run.push([Number(at.y), Number(at.x)]);
            } else {
                if (run.length > 1) runs.push(run);
                run = [];
            }
        });
        if (run.length > 1) runs.push(run);
        return runs;
    }

    function drawLines() {
        ensureLayer();
        if (!layer) return;
        layer.clearLayers();
        const floor = api.currentFloor();
        const visible = filtered();
        const shown = showAll ? results : visible;
        const L = window.L;
        shown.forEach((r) => {
            if (!r.path || r === selected) return;
            const bad = r.flags.length > 0;
            if (!bad && !showAll) return;
            segmentsOnFloor(r.path, floor).forEach((latlngs) => {
                const line = L.polyline(latlngs, {
                    renderer: renderer,
                    color: bad ? COLORS.bad : COLORS.normal,
                    weight: bad ? 3 : 1.5,
                    opacity: bad ? 0.75 : 0.25,
                    interactive: true,
                    bubblingMouseEvents: false,
                });
                line.on('click', (event) => {
                    if (event && event.originalEvent) L.DomEvent.stopPropagation(event.originalEvent);
                    select(r);
                });
                layer.addLayer(line);
            });
        });
        if (selected && selected.path) {
            segmentsOnFloor(selected.path, floor).forEach((latlngs) => {
                layer.addLayer(L.polyline(latlngs, { renderer: renderer, color: COLORS.selected, weight: 7, opacity: 0.95, interactive: false }));
            });
        }
    }

    function clearLines() {
        if (layer) layer.clearLayers();
    }

    /* ---------- 計算 ---------- */

    function filtered() {
        const bad = core.sortSuspicious(results);
        return filter === 'all' ? bad : bad.filter((r) => r.flags.indexOf(filter) >= 0);
    }

    /*
     * 計算(2026-12-10、段 36-1 の割り込み。利用者の指示「Web Worker で並行」「1 つの出発点から全部の行き先を 1 回で」)。
     *
     *   - 組ごとに探さず、**出発点ごとに 1 回**の探索で全部の行き先を引く(Main/route-debug-solver.js。結果は組ごとの findRoute と同じ)
     *   - それを navigator.hardwareConcurrency の数(WORKER_MAX まで)の Worker に、出発点を 1 つずつ配って並行に回す
     *     (Main/route-debug-worker.js。地図の材料は最初に 1 回だけ渡す)。行き先の多い出発点から配る(終わりが揃う)
     *   - Worker が使えないとき(起こせない・材料を渡せない・途中で落ちた)は、同じ計算を画面の中で出発点ごとに区切って回す
     *   - 結果は組の並び(pairsOf の順)に戻してから一覧と線にする
     */
    const WORKER_MAX = 16;
    const WORKER_INIT_MS = 15000;

    function workerSetup() {
        const tag = thisScript;
        if (!tag || typeof window.Worker !== 'function' || !window.KM_ROUTE_DEBUG_SOLVER) return null;
        const url = tag.getAttribute('data-km-worker') || '';
        let deps = [];
        try {
            deps = JSON.parse(tag.getAttribute('data-km-worker-deps') || '[]');
        } catch (e) {
            deps = [];
        }
        if (!url || !Array.isArray(deps) || deps.length === 0) return null;
        const abs = (u) => new URL(String(u), document.baseURI).href;
        return { url: abs(url), deps: deps.map(abs) };
    }

    function stop() {
        if (job) {
            job.cancelled = true;
            (job.workers || []).forEach((w) => w.terminate());
            job.workers = [];
        }
        job = null;
        render();
    }

    function finish(current) {
        if (current.cancelled) return;
        (current.workers || []).forEach((w) => w.terminate());
        current.workers = [];
        results = [];
        current.byJob.forEach((list) => { (list || []).forEach((r) => results.push(r)); });
        current.seconds = (Date.now() - current.startedAt) / 1000;
        lastRun = { seconds: current.seconds, mode: current.mode, threads: current.threads };
        job = null;
        drawLines();
        render();
    }

    function accept(current, index, list) {
        current.byJob[index] = list;
        current.done += list.length;
        list.forEach((r) => { if (r.flags.length > 0) current.bad += 1; });
        current.finished += 1;
        if (current.finished >= current.jobs.length) finish(current);
        else renderProgress(current);
    }

    /** 画面の中で 1 つの出発点を引く(Worker と同じ計算) */
    function runHere(current, index) {
        const one = current.jobs[index];
        const nodes = api.nodes();
        const list = window.KM_ROUTE_DEBUG_SOLVER.routesFrom(api.routeContext(), one.from, one.targets)
            .map((r) => Object.assign(r, core.judge({ from: r.from, to: r.to, path: r.path, passThrough: r.passThrough }, nodes)));
        accept(current, index, list);
    }

    function runOnMainThread(current) {
        current.mode = 'main';
        current.threads = 1;
        (current.workers || []).forEach((w) => w.terminate());
        current.workers = [];
        const pending = [];
        current.jobs.forEach((one, i) => { if (!current.byJob[i]) pending.push(i); });
        function step() {
            if (current.cancelled) return;
            const until = performance.now() + SLICE_MS;
            while (pending.length > 0 && performance.now() < until && !current.cancelled) runHere(current, pending.shift());
            if (pending.length > 0 && !current.cancelled) setTimeout(step, 0);
        }
        renderProgress(current);
        setTimeout(step, 0);
    }

    function runOnWorkers(current, setup) {
        const count = Math.max(1, Math.min(WORKER_MAX, Number(navigator.hardwareConcurrency) || 4, current.jobs.length));
        let input;
        try {
            input = api.workerInput();
        } catch (e) {
            return false;
        }
        let next = 0;
        let ready = 0;
        let fellBack = false;
        const fallBack = () => {
            if (fellBack || current.cancelled) return;
            fellBack = true;
            runOnMainThread(current);
        };
        const give = (worker) => {
            if (current.cancelled || fellBack) return;
            if (next >= current.jobs.length) return;
            const index = next;
            next += 1;
            worker.kmJob = index;
            worker.postMessage({ type: 'job', id: index, from: current.jobs[index].from, targets: current.jobs[index].targets });
        };
        const timer = setTimeout(() => { if (ready === 0) fallBack(); }, WORKER_INIT_MS);
        current.mode = 'worker';
        current.threads = count;
        current.workers = [];
        for (let i = 0; i < count; i++) {
            let worker;
            try {
                worker = new Worker(setup.url);
            } catch (e) {
                clearTimeout(timer);
                return false;
            }
            worker.onmessage = (event) => {
                const msg = event.data || {};
                if (current.cancelled || fellBack) return;
                if (msg.type === 'ready') {
                    ready += 1;
                    if (ready === 1) clearTimeout(timer);
                    give(worker);
                } else if (msg.type === 'result') {
                    accept(current, msg.id, Array.isArray(msg.results) ? msg.results : []);
                    give(worker);
                } else if (msg.type === 'error') {
                    // 準備で落ちたら全部を画面の中へ。1 つの出発点で落ちたら、その出発点だけ画面の中で引く
                    if (msg.id === undefined || msg.id === null) {
                        if (ready === 0) { clearTimeout(timer); fallBack(); }
                        worker.terminate();
                        return;
                    }
                    runHere(current, msg.id);
                    give(worker);
                }
            };
            worker.onerror = (event) => {
                if (event && event.preventDefault) event.preventDefault();
                if (current.cancelled || fellBack) return;
                worker.terminate();
                current.workers = current.workers.filter((w) => w !== worker);
                if (typeof worker.kmJob === 'number' && !current.byJob[worker.kmJob]) runHere(current, worker.kmJob);
                if (current.workers.length === 0 && current.finished < current.jobs.length) { clearTimeout(timer); fallBack(); }
            };
            current.workers.push(worker);
            try {
                worker.postMessage({ type: 'init', deps: setup.deps, nodes: input.nodes, edges: input.edges, autoPaths: input.autoPaths, options: input.options, autoOptions: input.autoOptions });
            } catch (e) {
                // 材料を写せない(DataCloneError など)
                clearTimeout(timer);
                current.workers.forEach((w) => w.terminate());
                current.workers = [];
                return false;
            }
        }
        return true;
    }

    function start(scope, withTransfers) {
        stop();
        const floor = api.currentFloor();
        const ids = api.destinations(scope === 'all' ? null : floor, withTransfers);
        const jobs = window.KM_ROUTE_DEBUG_SOLVER ? window.KM_ROUTE_DEBUG_SOLVER.jobsOf(ids) : [];
        results = [];
        selected = null;
        filter = 'all';
        lastRun = null;
        const current = {
            cancelled: false, done: 0, bad: 0, finished: 0, total: core.pairCount(ids.length), jobs: jobs, byJob: new Array(jobs.length),
            scope: scope, floor: floor, startedAt: Date.now(), workers: [], mode: '', threads: 0,
        };
        job = current;
        render();
        if (jobs.length === 0) {
            finish(current);
            return;
        }
        const setup = workerSetup();
        if (!setup || !runOnWorkers(current, setup)) runOnMainThread(current);
        renderProgress(current);
    }

    /* ---------- 選ぶ・報告 ---------- */

    function select(r) {
        selected = r;
        if (r && r.path) {
            const firstOnFloor = r.path.map((id) => api.node(id)).find((n) => n && String(n.floor) === api.currentFloor());
            if (!firstOnFloor) {
                const n = api.node(r.from);
                if (n && String(n.floor) !== api.currentFloor()) api.changeFloor(n.floor);
            }
        }
        drawLines();
        openPanel();
        render();
    }

    function reportForm(target) {
        const box = el('div', 'km-rd-report');
        box.appendChild(el('h4', 'km-rd-subhead', '報告する'));
        const note = el('textarea', 'km-rd-note');
        note.rows = 3;
        note.maxLength = 500;
        note.placeholder = 'どこがおかしいか(例: 総務課の中を通っている・遠回り)';
        box.appendChild(note);
        const msg = el('p', 'km-rd-msg');
        msg.setAttribute('role', 'status');
        const send = button('報告を送る', () => {
            send.disabled = true;
            msg.textContent = '送っています…';
            const payload = core.reportPayload({
                platform: 'web',
                floor: (api.node(target.from) || {}).floor,
                from: target.from,
                to: target.to,
                vias: target.vias || [],
                path: target.path,
                length: target.length !== undefined ? target.length : core.routeLength(target.path || [], api.nodes()),
                flags: target.flags || core.judge({ from: target.from, to: target.to, path: target.path, passThrough: false }, api.nodes()).flags,
                note: note.value,
                mapSig: api.mapSig(),
            });
            post(Object.assign({ action: 'report' }, payload)).then((json) => {
                msg.textContent = json.success ? '送りました(管理画面「経路の報告」で読めます)。' : (json.message || '送れませんでした。');
                if (!json.success) send.disabled = false;
            }).catch(() => {
                msg.textContent = '送れませんでした。通信を確かめてください。';
                send.disabled = false;
            });
        }, 'km-rd-btn km-rd-primary');
        box.appendChild(send);
        box.appendChild(msg);
        return box;
    }

    function selectedBox() {
        const box = el('div', 'km-rd-selected');
        const r = selected;
        box.appendChild(el('h4', 'km-rd-subhead', '選んだ組'));
        box.appendChild(el('p', 'km-rd-pair', api.name(r.from) + ' → ' + api.name(r.to)));
        const facts = [];
        if (r.flags.length > 0) facts.push('理由: ' + reasonText(r.flags));
        if (r.path) facts.push('長さ ' + Math.round(r.length) + (r.straight > 0 ? '(直線 ' + Math.round(r.straight) + '・' + r.ratio.toFixed(1) + ' 倍)' : ''));
        if (r.path && !r.auto) facts.push('見取り図の網では見つからず、今までの通路で引いた');
        if (r.middle && r.middle.length > 0) facts.push('途中: ' + r.middle.map((id) => api.name(id)).join('・'));
        facts.forEach((t) => box.appendChild(el('p', 'km-rd-fact', t)));
        const row = el('div', 'km-rd-row');
        row.appendChild(button('この経路を案内で開く', () => api.openRoute(r.from, r.to)));
        row.appendChild(button('選ぶのをやめる', () => { selected = null; drawLines(); render(); }));
        box.appendChild(row);
        box.appendChild(reportForm(r));
        return box;
    }

    function currentRouteBox() {
        const route = api.currentRoute();
        const box = el('div', 'km-rd-selected');
        box.appendChild(el('h4', 'km-rd-subhead', 'いま出している経路'));
        if (!route) {
            box.appendChild(el('p', 'km-rd-fact', '経路を出していません。'));
            return box;
        }
        box.appendChild(el('p', 'km-rd-pair', api.name(route.from) + ' → ' + api.name(route.to)));
        const judged = core.judge({ from: route.from, to: route.to, path: route.path }, api.nodes());
        if (judged.flags.length > 0) box.appendChild(el('p', 'km-rd-fact', '理由(自動): ' + reasonText(judged.flags)));
        box.appendChild(reportForm(Object.assign({}, route, judged)));
        return box;
    }

    /* ---------- 引き出し ---------- */

    function renderProgress(current) {
        if (!panel) return;
        const p = panel.querySelector('.km-rd-progress');
        const how = current.mode === 'worker' ? '・並行 ' + current.threads : (current.mode === 'main' ? '・画面の中で' : '');
        if (p) p.textContent = '計算中 ' + current.done + ' / ' + current.total + ' 組(怪しい経路 ' + current.bad + how + ')';
    }

    function render() {
        if (!panel) return;
        panel.innerHTML = '';
        panel.appendChild(el('p', 'km-rd-lead', '行き先になる地点のすべての組で、案内と同じ探し方の経路を引いて地図に重ねます。赤は怪しい経路(途中で部屋や建物を通る・遠回り・経路なし)です。線を押すとその組を選べます。'));

        const form = el('div', 'km-rd-form');
        const scopeLabel = el('label', 'km-rd-field', '範囲 ');
        const scope = el('select', 'km-rd-select');
        [['floor', 'この階(' + floorLabel(api.currentFloor()) + ')'], ['all', '全階']].forEach(([value, text]) => {
            const o = el('option', null, text);
            o.value = value;
            scope.appendChild(o);
        });
        scope.value = panel.dataset.scope || 'floor';
        scope.addEventListener('change', () => { panel.dataset.scope = scope.value; confirmAllFloors = false; render(); });
        scopeLabel.appendChild(scope);
        form.appendChild(scopeLabel);

        const transferWrap = el('label', 'km-rd-check');
        const transfer = el('input');
        transfer.type = 'checkbox';
        transfer.checked = panel.dataset.transfers === '1';
        transfer.addEventListener('change', () => { panel.dataset.transfers = transfer.checked ? '1' : '0'; confirmAllFloors = false; render(); });
        transferWrap.appendChild(transfer);
        transferWrap.appendChild(document.createTextNode(' 階段・出入口も含める'));
        form.appendChild(transferWrap);

        const allWrap = el('label', 'km-rd-check');
        const all = el('input');
        all.type = 'checkbox';
        all.checked = showAll;
        all.addEventListener('change', () => { showAll = all.checked; drawLines(); });
        allWrap.appendChild(all);
        allWrap.appendChild(document.createTextNode(' 怪しくない経路の線も出す'));
        form.appendChild(allWrap);
        panel.appendChild(form);

        const withTransfers = transfer.checked;
        const count = api.destinations(scope.value === 'all' ? null : api.currentFloor(), withTransfers).length;
        const pairs = core.pairCount(count);
        const row = el('div', 'km-rd-row');
        if (job) {
            row.appendChild(button('止める', stop, 'km-rd-btn km-rd-danger'));
        } else if (scope.value === 'all' && !confirmAllFloors) {
            row.appendChild(button('位置ノードを全て繋ぐ(' + count + ' 地点・' + pairs + ' 組)', () => { confirmAllFloors = true; render(); }, 'km-rd-btn km-rd-primary'));
        } else if (scope.value === 'all') {
            row.appendChild(button('本当に始める(全階 ' + pairs + ' 組。時間がかかります)', () => { confirmAllFloors = false; start('all', withTransfers); }, 'km-rd-btn km-rd-danger'));
            row.appendChild(button('やめる', () => { confirmAllFloors = false; render(); }));
        } else {
            row.appendChild(button('位置ノードを全て繋ぐ(' + count + ' 地点・' + pairs + ' 組)', () => start('floor', withTransfers), 'km-rd-btn km-rd-primary'));
        }
        if (results.length > 0 && !job) row.appendChild(button('線を消す', () => { results = []; selected = null; clearLines(); render(); }));
        panel.appendChild(row);
        if (!api.ready()) panel.appendChild(el('p', 'km-rd-fact', '見取り図の通路の網を読み込んでいます。読み終わる前は今までの通路で引きます。'));
        panel.appendChild(el('p', 'km-rd-progress', job ? '計算中…' : ''));
        if (job) renderProgress(job);

        if (results.length > 0 && !job) {
            const sum = core.summarize(results);
            panel.appendChild(el('p', 'km-rd-summary', sum.total + ' 組のうち、怪しい経路 ' + sum.suspicious + '(部屋や建物を通る ' + sum.pass + '・遠回り ' + sum.detour + '・経路なし ' + sum.none + ')'));
            if (lastRun) {
                const how = lastRun.mode === 'worker' ? 'Worker ' + lastRun.threads + ' 本で並行' : '画面の中で';
                panel.appendChild(el('p', 'km-rd-fact', '計算 ' + lastRun.seconds.toFixed(1) + ' 秒(' + how + '・出発点ごとにまとめて探索)'));
            }
            const chips = el('div', 'km-rd-chips');
            [['all', 'すべて'], ['pass', '部屋を通る'], ['detour', '遠回り'], ['none', '経路なし']].forEach(([key, text]) => {
                const chip = button(text, () => { filter = key; drawLines(); render(); }, 'km-rd-chip' + (filter === key ? ' is-active' : ''));
                chip.setAttribute('aria-pressed', String(filter === key));
                chips.appendChild(chip);
            });
            panel.appendChild(chips);
            const list = filtered();
            const ul = el('ul', 'km-rd-list');
            list.slice(0, LIST_MAX).forEach((r) => {
                const li = el('li', null);
                const b = button('', () => select(r), 'km-rd-item' + (r === selected ? ' is-selected' : ''));
                b.appendChild(el('span', 'km-rd-item-reason', reasonText(r.flags)));
                b.appendChild(el('span', 'km-rd-item-pair', api.name(r.from) + ' → ' + api.name(r.to)));
                if (r.path) b.appendChild(el('span', 'km-rd-item-len', Math.round(r.length) + (r.straight > 0 ? ' / 直線 ' + Math.round(r.straight) : '')));
                li.appendChild(b);
                ul.appendChild(li);
            });
            panel.appendChild(ul);
            if (list.length > LIST_MAX) panel.appendChild(el('p', 'km-rd-fact', 'ほか ' + (list.length - LIST_MAX) + ' 組(地図の赤い線を押すと選べます)'));
        }

        if (selected) panel.appendChild(selectedBox());
        panel.appendChild(currentRouteBox());
        const link = el('a', 'km-rd-link', '問い合わせのフォームで送る(別のタブ)');
        link.href = '/contact.php?subject=bug&where=route';
        link.target = '_blank';
        link.rel = 'noopener';
        panel.appendChild(link);
    }

    function openPanel() {
        if (!window.KmSheet) return;
        if (!panel) panel = el('div', 'km-rd-panel');
        render();
        if (window.KmSheet.isOpen && window.KmSheet.isOpen('route-debug')) return;
        window.KmSheet.open({ key: 'route-debug', title: '🧪 経路のデバッグ', content: panel });
    }

    /* ---------- 入口 ---------- */

    function install() {
        const bar = document.getElementById('km-action-bar');
        if (bar && !bar.querySelector('.km-route-debug-open')) {
            const open = el('button', 'km-action-btn km-route-debug-open');
            open.type = 'button';
            open.title = '経路のデバッグ(位置ノードを全て繋ぐ・経路の報告。管理者だけ)';
            open.setAttribute('aria-label', '経路のデバッグを開く(管理者だけ)');
            open.appendChild(el('span', 'km-action-icon', '🧪'));
            open.lastChild.setAttribute('aria-hidden', 'true');
            open.appendChild(el('span', 'km-action-label', 'デバッグ'));
            open.addEventListener('click', openPanel);
            bar.appendChild(open);
        }
        // 経路の帯の 🐞(と狭い幅の「…」の中)は、管理者ならいまの経路を報告する
        document.querySelectorAll('.km-route-bug, [data-km-route-more="bug"]').forEach((link) => {
            link.title = 'この経路を報告する(管理者。経路のデバッグの引き出しで)';
            link.addEventListener('click', (event) => {
                event.preventDefault();
                selected = null;
                openPanel();
            });
        });
        window.addEventListener('km:floor', () => {
            if (results.length > 0) drawLines();
            if (panel && window.KmSheet && window.KmSheet.isOpen && window.KmSheet.isOpen('route-debug')) render();
        });
        window.addEventListener('km:route', () => {
            if (panel && window.KmSheet && window.KmSheet.isOpen && window.KmSheet.isOpen('route-debug')) setTimeout(render, 0);
        });
    }

    let tries = 0;
    function boot() {
        api = window.kmRouteDebugApi || null;
        if (!api) {
            tries += 1;
            if (tries < 40) setTimeout(boot, 250);
            return;
        }
        post({ action: 'state' }).then((json) => {
            if (json && json.success && json.canReport) {
                install();
                showAdminLinks();
            }
        }).catch(() => { /* 尋ねられなければ出さない */ });
    }

    /**
     * アカウントの欄の「管理画面へ」を出す(2026-12-11、段 37-3。利用者「ログイン済みでも、管理画面へを追加する」)。
     * index.php が hidden で置いておき、書ける管理者と分かったときだけ外す(地図の表示のたびに Logto へ尋ねない)
     */
    function showAdminLinks() {
        document.querySelectorAll('[data-km-admin-link]').forEach((link) => { link.hidden = false; });
    }

    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
    else boot();
}());
