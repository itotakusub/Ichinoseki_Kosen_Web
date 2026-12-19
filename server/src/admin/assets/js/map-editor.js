/*!
 * KosenMap Admin — 地図編集
 *
 * 旧 Main/builder.js の後継。操作感(地図クリックで配置 / マーカー2つクリックで結合 / 整列)は
 * 引き継ぎつつ、次の点を変えている:
 *
 *  - **保存は操作ごと**。旧実装はグラフ全体を毎回 POST し、サーバーがそれをコードファイルへ
 *    書き戻していた。今のスキーマには occupant_name(教職員氏名)があり、ブラウザ側の
 *    ノードはその列を持たないため、丸ごと保存すると氏名が全件消える
 *  - **移動・編集・削除を追加**。旧実装は追加と整列しかできなかった
 *  - **元に戻す / やり直すはサーバーが持つ**(2026-12-18、段 44。lib/map-edit-history.php)。旧実装のものは
 *    in-memory でリロードすると消え、整列は対象外で、「戻す」たびに全体を再保存していた。今は管理者ごとに
 *    直前 20 手(7 日)をサーバーの表に置き、今の DB が「後」と同じときだけ戻す。ここはボタンと Ctrl+Z / Ctrl+Y だけ
 */
(() => {
  'use strict';

  /*
   * KmI18n.t() は辞書に無いキーを**キーのまま**返す(i18n.js)。そのままだと
   * 辞書に足す前の文言が「page.mapEditor.…」と画面に出るので、そのときは既定の文へ落とす。
   */
  const t = (key, fallback) => {
    const value = window.KmI18n ? window.KmI18n.t(key) : null;
    return value && value !== key ? value : fallback;
  };

  const statusEl = document.getElementById('km-editor-status');
  const hintEl = document.getElementById('km-editor-hint');
  const wrap = document.getElementById('km-map-editor-wrap');
  const alignControls = document.getElementById('km-align-controls');
  const nodeCountEl = document.getElementById('km-node-count');

  let mode = 'none';
  let selectedForEdge = [];
  let selectedForAlign = [];
  let nodeModal = null;

  /*
   * ストリートビュー(2026-11-07、段 6)。地点の窓に「360° 写真を見る(n 枚)」を出す(写真がある地点だけ)。
   * 押したら窓を閉じて見る画面を開き、閉じたら窓を開き直す —— Bootstrap の窓は外へ出たフォーカスを引き戻すので、重ねて開かない
   */
  let panoNodeId = null;
  const showPanoramaButton = (id, node) => {
    const box = document.getElementById('km-node-pano-box');
    if (!box) return;
    const photos = Array.isArray(node.panoramas) ? node.panoramas : [];
    panoNodeId = photos.length > 0 && window.KmPanorama ? id : null;
    box.hidden = panoNodeId === null;
    const countEl = document.getElementById('km-node-pano-count');
    if (countEl) countEl.textContent = String(photos.length);
  };
  document.getElementById('km-node-pano-open')?.addEventListener('click', () => {
    const node = panoNodeId !== null ? window.graphData.nodes[panoNodeId] : null;
    if (!node || !window.KmPanorama) return;
    const modalEl = document.getElementById('km-node-modal');
    const reopen = () => nodeModal?.show();
    const start = () => window.KmPanorama.open({
      title: node.title ?? node.name ?? '',
      photos: node.panoramas || [],
      onClose: reopen,
    });
    if (nodeModal && modalEl?.classList.contains('show')) {
      modalEl.addEventListener('hidden.bs.modal', start, { once: true });
      nodeModal.hide();
    } else {
      start();
    }
  });

  const setStatus = (message, isError = false) => {
    if (!statusEl) return;
    statusEl.textContent = message;
    statusEl.classList.toggle('text-danger', isError);
    statusEl.classList.toggle('text-body-secondary', !isError);
  };

  /**
   * タイムアウト付きの fetch(既定 15 秒)。時間切れは AbortError で reject する。
   * **本文の読み取り(read)まで時間に含める**(ヘッダーだけ返って本文が止まる場合も打ち切る)。
   */
  const FETCH_TIMEOUT_MS = 15000;
  const fetchWithTimeout = async (url, options = {}, read = (response) => response, timeoutMs = FETCH_TIMEOUT_MS) => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const response = await fetch(url, { ...options, signal: controller.signal });
      return await read(response);
    } finally {
      clearTimeout(timer);
    }
  };

  /** サーバーへ1操作送る。CSRF トークンは head.php の meta から取る。 */
  const send = async (payload) => {
    let res;
    let body;
    try {
      [res, body] = await fetchWithTimeout('./api/map-edit.php', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-KM-CSRF': document.querySelector('meta[name="km-csrf"]')?.content ?? '',
        },
        body: JSON.stringify(payload),
      }, async (response) => {
        /*
         * JSON でない本文(nginx の 429 など)は {} にする。ただし時間切れ(AbortError)は
         * {} に潰さず外へ投げる。潰すと「保存に失敗しました」と言い切ってしまうため。
         */
        const parsed = await response.json().catch((error) => {
          if (error?.name === 'AbortError') {
            throw error;
          }
          return {};
        });
        return [response, parsed];
      });
    } catch (error) {
      /*
       * **時間切れは「失敗」と言い切らない。** 送った操作はサーバーで反映済みかもしれない
       * (応答だけが遅れた)。そのまま同じ操作を繰り返すと二重に入るので、読み直しを促す。
       */
      if (error?.name === 'AbortError') {
        throw new Error(t('page.mapEditor.timeout', 'サーバーから応答がありません。反映されたか分からないため、ページを再読み込みして確かめてください。'));
      }
      throw error;
    }
    // 戻した・食い違ったときも、ボタンの状態は新しくする(段 44)
    if (body && body.history) {
      updateHistory(body.history);
    }
    if (res.status === 429) {
      throw new Error(t('page.mapEditor.busy', '操作が多すぎます。少し待ってから試してください。'));
    }
    if (!res.ok || !body.success) {
      const failure = new Error(body.error || t('page.mapEditor.saveError', '保存に失敗しました'));
      // 409 のときは今の中身(node・display)も渡す(段 53。窓で見せる)
      failure.body = body;
      throw failure;
    }
    return body;
  };

  /** 変更後にローカルの graphData を描き直す。app.js が公開している関数を使う。 */
  const redraw = () => {
    window.renderGlobalLabels?.();
    window.renderGlobalEdges?.();
    window.renderEventOverlay?.();
    if (nodeCountEl && window.graphData) {
      nodeCountEl.textContent = String(Object.keys(window.graphData.nodes).length);
    }
  };

  /*
   * ---- 元に戻す / やり直す(2026-12-18、段 44)----
   *
   * 状態はサーバーの history(map-editor.php が最初の値を埋め、操作のたびに応答で入れ替える)。
   * イベント編集ではボタンが無い(重ね合わせは戻せない)。教職員の氏名は戻す対象にも札にも入らない
   */
  const undoButton = document.getElementById('km-history-undo');
  const redoButton = document.getElementById('km-history-redo');
  const HISTORY_LABELS = {
    'node.create': ['page.mapEditor.histNodeCreate', '地点を追加'],
    'node.update': ['page.mapEditor.histNodeUpdate', '名前・種類を変更'],
    'node.move': ['page.mapEditor.histNodeMove', '移動'],
    'node.delete': ['page.mapEditor.histNodeDelete', '削除'],
    'edge.create': ['page.mapEditor.histEdgeCreate', '経路をつなぐ'],
    'edge.delete': ['page.mapEditor.histEdgeDelete', '経路を外す'],
    'nodes.align': ['page.mapEditor.histAlign', '整列'],
  };
  const historyLabel = (step) => {
    const [key, fallback] = HISTORY_LABELS[step.action] ?? [null, step.action];
    const name = key ? t(key, fallback) : fallback;
    return step.subject ? `${name}: ${step.subject}` : name;
  };
  let historyBusy = false;
  function updateHistory(state) {
    if (!undoButton || !redoButton) return;
    window.KM_EDIT_HISTORY = state;
    const ready = !!state?.available;
    [[undoButton, state?.undo, 'page.mapEditor.undo', '元に戻す', 'Ctrl+Z'], [redoButton, state?.redo, 'page.mapEditor.redo', 'やり直す', 'Ctrl+Y']]
      .forEach(([button, step, key, fallback, keys]) => {
        button.disabled = !ready || !step || historyBusy;
        const label = t(key, fallback);
        button.title = step
          ? `${label}: ${historyLabel(step)}(${keys}・${t('page.mapEditor.historyLeft', 'あと')} ${step.count})`
          : `${label}(${keys})`;
      });
  }

  /** 戻した結果を手元の graphData に写す(地点は付けていた見せ方などを持ち越す) */
  const applyHistoryStep = (body) => {
    const data = window.graphData;
    Object.entries(body.nodes || {}).forEach(([id, node]) => {
      if (node) {
        data.nodes[id] = Object.assign({}, data.nodes[id] || {}, node);
        return;
      }
      delete data.nodes[id];
      data.edges = data.edges.filter((e) => e.source !== id && e.target !== id);
    });
    const removed = new Set((body.edgesRemoved || []).map(([a, b]) => [a, b].sort().join('|')));
    if (removed.size > 0) {
      data.edges = data.edges.filter((e) => !removed.has([e.source, e.target].sort().join('|')));
    }
    (body.edgesAdded || []).forEach(([source, target, distance]) => {
      data.edges.push({ source, target, distance });
    });
  };

  const runHistory = async (direction) => {
    const step = window.KM_EDIT_HISTORY?.[direction];
    if (historyBusy || !step || !undoButton) return;
    historyBusy = true;
    updateHistory(window.KM_EDIT_HISTORY);
    // 途中の選択(2 点目待ちなど)は捨てる。戻した地点を掴んだままにしない
    selectedForEdge = [];
    selectedForAlign = [];
    movingNodeId = null;
    try {
      const body = await send({ action: `history.${direction}` });
      applyHistoryStep(body);
      redraw();
      const done = direction === 'undo' ? t('page.mapEditor.undone', '元に戻しました') : t('page.mapEditor.redone', 'やり直しました');
      const note = body.restoredWithoutOccupant
        ? t('page.mapEditor.undoNoOccupant', '(教職員の氏名は戻りません。必要なら「編集」で入れ直してください)')
        : '';
      setStatus(`${done}: ${historyLabel(body)}${note}`);
    } catch (error) {
      setStatus(error.message, true);
    } finally {
      historyBusy = false;
      updateHistory(window.KM_EDIT_HISTORY);
    }
  };
  undoButton?.addEventListener('click', () => runHistory('undo'));
  redoButton?.addEventListener('click', () => runHistory('redo'));
  // Ctrl+Z / Ctrl+Y(Ctrl+Shift+Z も)。文字を打っている所と、窓が開いているときは効かせない
  document.addEventListener('keydown', (event) => {
    if (!undoButton || !(event.ctrlKey || event.metaKey) || event.altKey) return;
    const target = event.target;
    if (target instanceof HTMLElement && (target.isContentEditable || target.closest('input, textarea, select'))) return;
    if (document.querySelector('.modal.show')) return;
    const key = event.key.toLowerCase();
    if (key === 'z' && !event.shiftKey) {
      event.preventDefault();
      runHistory('undo');
    } else if (key === 'y' || (key === 'z' && event.shiftKey)) {
      event.preventDefault();
      runHistory('redo');
    }
  });

  /*
   * ---- イベント編集モード ----
   *
   * window.KM_EDIT_EVENT が入っているときだけ使える(map-editor.php が ?event=<id> で立てる)。
   * ここで触るのは**重ね合わせだけ**で、恒久データ(場所や経路)は変わらない。
   */
  const EVENT = window.KM_EDIT_EVENT || null;
  const eventId = EVENT ? EVENT.id : null;

  const POI_CATEGORIES = [
    ['food', '模擬店'], ['exhibit', '展示'], ['experience', '体験'], ['rest', '休憩・座れる場所'], ['reception', '受付'],
    ['firstaid', '救護'], ['toilet', 'トイレ'], ['stage', 'ステージ'], ['other', 'その他'],
  ];

  /** 通行止めを送って、手元の graphData にも同じ状態を反映する。 */
  const toggleEdgeClosure = async (from, to) => {
    const reason = window.prompt(
      t('page.mapEditor.promptClosureReason', '通行止めの理由(空欄可。解除するときは無視されます)'),
      '',
    );
    // prompt のキャンセルは中止。空文字は「理由なしで閉じる」
    if (reason === null) return;

    const body = await send({
      action: 'event.closure.toggle', eventId, target: 'edge', from, to, reason,
    });

    // **向きを問わず同じ1本**として扱う(サーバー側と同じ考え方)
    window.graphData.edges.forEach((edge) => {
      const match = (edge.source === from && edge.target === to)
        || (edge.source === to && edge.target === from);
      if (!match) return;
      edge.closed = body.closed;
      edge.closureReason = body.closed ? reason : '';
    });
    redraw();
    setStatus(body.closed
      ? t('page.mapEditor.savedClosure', '通行止めにしました')
      : t('page.mapEditor.savedClosureOff', '通行止めを解除しました'));
  };

  const toggleNodeClosure = async (id) => {
    const reason = window.prompt(
      t('page.mapEditor.promptClosureReason', '通行止めの理由(空欄可。解除するときは無視されます)'),
      '',
    );
    if (reason === null) return;

    const body = await send({
      action: 'event.closure.toggle', eventId, target: 'node', node: id, reason,
    });
    const node = window.graphData.nodes[id];
    node.closed = body.closed;
    node.closureReason = body.closed ? reason : '';
    redraw();
    setStatus(body.closed
      ? t('page.mapEditor.savedClosure', '立入禁止にしました')
      : t('page.mapEditor.savedClosureOff', '立入禁止を解除しました'));
  };

  const setNodeAlias = async (id) => {
    const node = window.graphData.nodes[id];
    const alias = window.prompt(
      `${t('page.mapEditor.promptAlias', '臨時の名前(空欄で解除)')}\n\n${node.name}`,
      node.alias || '',
    );
    if (alias === null) return;

    await send({ action: 'event.alias.set', eventId, node: id, alias });
    if (alias.trim() === '') {
      delete node.alias;
    } else {
      node.alias = alias.trim();
    }
    redraw();
    setStatus(alias.trim() === ''
      ? t('page.mapEditor.savedAliasOff', '臨時の名前を解除しました')
      : t('page.mapEditor.savedAlias', '臨時の名前を設定しました'));
  };

  // イベント中に出さない地点の入り切り(2026-10-23)。出さないだけで、経路は通れる
  const toggleNodeHidden = async (id) => {
    const body = await send({ action: 'event.hidden.toggle', eventId, node: id });
    const node = window.graphData.nodes[id];
    if (body.hidden) {
      node.hidden = true;
    } else {
      delete node.hidden;
    }
    redraw();
    setStatus(body.hidden ? 'イベント中は出さないにしました(経路は通れます)' : 'イベント中も出すにしました');
  };

  const createPoi = async (x, y) => {
    const name = window.prompt(t('page.mapEditor.promptPoiName', '臨時の地点の名前(例: たこ焼き)'), '');
    if (name === null || name.trim() === '') return;

    const list = POI_CATEGORIES.map(([, label], i) => `${i + 1}. ${label}`).join('\n');
    const choice = window.prompt(`${t('page.mapEditor.promptPoiCategory', '種別を番号で選んでください')}\n${list}`, '1');
    if (choice === null) return;
    const category = (POI_CATEGORIES[Number(choice) - 1] || POI_CATEGORIES[POI_CATEGORIES.length - 1])[0];

    /*
     * **案内先(アンカー)を付けるかどうか。**
     * 付けると検索候補に出て経路案内までできる。付けないと地図に出るだけ。
     * 中庭の模擬店のように経路グラフ上に点が無い場所もあるので、任意にしてある。
     */
    const anchorNodeId = window.prompt(
      t('page.mapEditor.promptPoiAnchor', '案内先にする地点のID(空欄なら表示のみ)'),
      '',
    );
    if (anchorNodeId === null) return;
    if (anchorNodeId.trim() !== '' && !window.graphData.nodes[anchorNodeId.trim()]) {
      setStatus(t('page.mapEditor.unknownAnchor', 'その地点IDは見つかりません'), true);
      return;
    }

    const body = await send({
      action: 'event.poi.create',
      eventId,
      floor: String(window.currentFloor),
      name,
      category,
      x,
      y,
      anchorNodeId: anchorNodeId.trim(),
      note: '',
    });

    window.graphData.eventPois = window.graphData.eventPois || [];
    window.graphData.eventPois.push({
      id: body.id, eventId, floor: String(window.currentFloor),
      name, category, x, y,
      anchorNodeId: anchorNodeId.trim() || null, note: null,
    });
    redraw();
    setStatus(t('page.mapEditor.savedPoi', '臨時の地点を追加しました'));
  };

  const HINTS = {
    none: ['page.mapEditor.hintNone', 'モードを選んでください。'],
    node: ['page.mapEditor.hintNode', '地図をクリックすると、その場所に地点を追加します。'],
    point: ['page.mapEditor.hintPoint', '地図をクリックすると通過点を追加します(経路用の目印)。'],
    move: ['page.mapEditor.hintMove', '動かしたい地点をクリックし、次に移動先をクリックします。'],
    edit: ['page.mapEditor.hintEdit', '編集したい地点をクリックします。'],
    edge: ['page.mapEditor.hintEdge', 'つなぎたい地点を2つ続けてクリックします。'],
    align: ['page.mapEditor.hintAlign', '揃えたい地点をクリックで選び、下のボタンを押します。'],
    delete: ['page.mapEditor.hintDelete', '削除したい地点をクリックします(つながる経路も消えます)。'],
    'event-closure': [
      'page.mapEditor.hintEventClosure',
      '経路を閉じるには両端の地点を2つ続けてクリック。地点そのものを閉じるには同じ地点を2回クリックします。',
    ],
    'event-poi': ['page.mapEditor.hintEventPoi', '地図をクリックすると、そこに臨時の地点を置きます。'],
    'event-alias': ['page.mapEditor.hintEventAlias', '臨時の名前を付けたい地点をクリックします。'],
    'event-hidden': ['page.mapEditor.hintEventHidden', 'イベント中に出さない地点をクリックします(もう一度で戻します)。札に「イベント中は出さない」と付きます。'],
  };

  const setMode = (next) => {
    mode = next;
    selectedForEdge = [];
    selectedForAlign = [];
    window.kmAdminSelect?.([]);
    window.builderMode = next === 'none' ? 'none' : next;

    document.querySelectorAll('.km-mode').forEach((b) => {
      b.classList.toggle('active', b.dataset.kmMode === next);
    });
    alignControls?.classList.toggle('d-none', next !== 'align');
    wrap?.classList.toggle('km-editing', next !== 'none');

    const [key, fallback] = HINTS[next] ?? HINTS.none;
    if (hintEl) {
      hintEl.dataset.i18n = key;
      hintEl.textContent = t(key, fallback);
    }
    setStatus('');
  };

  document.querySelectorAll('.km-mode').forEach((button) => {
    button.addEventListener('click', () => setMode(button.dataset.kmMode));
  });

  // 「移動」は 2 クリック(対象 → 移動先)。1つ目に選んだノードをここに覚える。
  let movingNodeId = null;

  /**
   * app.js の marker.on('click') は builderMode が "edge" / "align" のときだけ
   * window.handleMarkerClickForBuilder を呼ぶ。move / edit / delete でも
   * マーカーを掴みたいので、その両方の名前でこちらへ流し込む。
   */
  window.handleMarkerClickForBuilder = async (id) => {
    const node = window.graphData?.nodes?.[id];
    if (!node) return;

    // 選んだ地点の札に番号と座標を出す(段 53)。2 点・整列のモードは、選んでいる間ずっと
    const picked = mode === 'edge' || mode === 'event-closure' ? selectedForEdge : mode === 'align' ? selectedForAlign : [];
    window.kmAdminSelect?.([...picked, id]);

    try {
      if (mode === 'event-alias') {
        await setNodeAlias(id);
        return;
      }

      if (mode === 'event-hidden') {
        await toggleNodeHidden(id);
        return;
      }

      if (mode === 'event-closure') {
        /*
         * 2つ続けてクリックで経路、**同じ地点を2回**で地点そのもの。
         * 別々のモードに割るより、この方が操作が少なくて済む。
         */
        if (selectedForEdge.length === 1 && selectedForEdge[0] === id) {
          selectedForEdge = [];
          await toggleNodeClosure(id);
          return;
        }
        if (selectedForEdge.includes(id)) return;
        selectedForEdge.push(id);
        setStatus(`${selectedForEdge.length}/2 ${t('page.mapEditor.selected', '選択中')}`);
        if (selectedForEdge.length === 2) {
          const [from, to] = selectedForEdge;
          selectedForEdge = [];
          await toggleEdgeClosure(from, to);
        }
        return;
      }

      if (mode === 'edge') {
        if (selectedForEdge.includes(id)) return;
        selectedForEdge.push(id);
        setStatus(`${selectedForEdge.length}/2 ${t('page.mapEditor.selected', '選択中')}`);
        if (selectedForEdge.length === 2) {
          const [from, to] = selectedForEdge;
          const body = await send({ action: 'edge.create', from, to });
          window.graphData.edges.push({ source: from, target: to, distance: body.distance });
          selectedForEdge = [];
          redraw();
          setStatus(t('page.mapEditor.savedEdge', '経路を追加しました'));
        }
        return;
      }

      if (mode === 'align') {
        if (!selectedForAlign.includes(id)) selectedForAlign.push(id);
        setStatus(`${selectedForAlign.length} ${t('page.mapEditor.selected', '選択中')}`);
        return;
      }

      if (mode === 'move') {
        movingNodeId = id;
        setStatus(t('page.mapEditor.pickDestination', '移動先を地図上でクリックしてください'));
        return;
      }

      if (mode === 'edit') {
        document.getElementById('km-node-id').value = id;
        // 教職員の地点に割り当てるときに写す。uuid が無い環境(移行前)は id
        document.getElementById('km-node-uid').value = node.uuid || id;
        /*
         * **title と subtitle を別に出す。** 繋いだ `name` から分かれ目は戻せない
         * (部屋名に空白が入っていると、どこで切れるか決められない)。
         * 列がまだ無い環境では `title` が来ないので、そのときは `name` を入れる。
         */
        document.getElementById('km-node-title').value = node.title ?? node.name ?? '';
        document.getElementById('km-node-subtitle').value = node.subtitle ?? '';
        document.getElementById('km-node-type').value = node.type ?? 'room';
        document.getElementById('km-node-occupant').value = node.occupantName ?? '';
        fillDisplayFields(id, node);
        showPanoramaButton(id, node);
        rememberOpened(node);
        showNodeAlert(null);
        nodeModal ??= new bootstrap.Modal(document.getElementById('km-node-modal'));
        nodeModal.show();
        return;
      }

      if (mode === 'delete') {
        const label = node.name || id;
        if (!window.confirm(t('page.mapEditor.confirmDelete', 'この地点を削除しますか?') + `\n\n${label}`)) {
          return;
        }
        const body = await send({ action: 'node.delete', id });
        delete window.graphData.nodes[id];
        window.graphData.edges = window.graphData.edges.filter((e) => e.source !== id && e.target !== id);
        redraw();
        // 経路が1本も無かったときに「0本の経路も削除」と出るのは読みにくいので、
        // 巻き添えがあったときだけ本数を添える。
        const deleted = t('page.mapEditor.savedDelete', '削除しました。');
        setStatus(
          body.removedEdges > 0
            ? `${deleted} (${t('page.mapEditor.edgesRemoved', 'つながっていた経路も削除')}: ${body.removedEdges})`
            : deleted,
        );
      }
    } catch (error) {
      setStatus(error.message, true);
    }
  };

  /** 地図のクリック。追加系と、移動の2クリック目。 */
  const onMapClick = async (event) => {
    const noMapClick = ['none', 'edit', 'delete', 'align', 'edge', 'event-closure', 'event-alias', 'event-hidden'];
    if (noMapClick.includes(mode)) {
      return;
    }

    /*
     * Leaflet の CRS.Simple は lng=X / lat=Y。
     * **丸めない。** 列は decimal(10,2) にしてある(2026-09-03)——
     * Website が地図の正本になったので、丸めは往復のたびに積もる位置ずれになる。
     */
    const x = Math.round(event.latlng.lng * 100) / 100;
    const y = Math.round(event.latlng.lat * 100) / 100;

    try {
      if (mode === 'event-poi') {
        await createPoi(x, y);
        return;
      }

      if (mode === 'move') {
        if (!movingNodeId) {
          setStatus(t('page.mapEditor.pickNodeFirst', '先に動かす地点をクリックしてください'), true);
          return;
        }
        const moving = movingNodeId;
        movingNodeId = null;
        const from = window.graphData.nodes[moving] ?? {};
        let body;
        try {
          body = await send({ action: 'node.move', id: moving, x, y, base: { x: from.x, y: from.y } });
        } catch (error) {
          // ほかの人が先に動かしていた(段 53): 今の位置に描き直し、動かすかは選び直してもらう
          if (error.body?.conflict && error.body.node) {
            window.graphData.nodes[moving] = Object.assign({}, from, error.body.node);
            redraw();
            throw new Error(t('page.mapEditor.moveConflict', 'ほかの人が先に動かしていました。地図を今の位置に直したので、もう一度選んで動かしてください。'));
          }
          throw error;
        }
        window.graphData.nodes[moving] = Object.assign({}, from, body.node);
        redraw();
        setStatus(t('page.mapEditor.savedMove', '移動しました'));
        return;
      }

      /*
       * 地点の追加。**種類の語彙はアプリと同じ**になった(2026-09-03)——
       * 通過点は `point` ではなく `road`。
       */
      let title = '通過点';
      let type = 'road';
      if (mode === 'node') {
        title = window.prompt(t('page.mapEditor.promptName', '地点の名前を入力してください'), '');
        if (title === null || title.trim() === '') return;
        type = 'room';
      }

      const body = await send({
        action: 'node.create',
        floor: String(window.currentFloor),
        title,
        // 部屋番号は後から編集で入れる(置く操作を軽くしておく)
        subtitle: '',
        type,
        x,
        y,
      });
      window.graphData.nodes[body.node.id] = body.node;
      redraw();
      setStatus(t('page.mapEditor.savedNode', '追加しました'));
    } catch (error) {
      setStatus(error.message, true);
    }
  };

  /*
   * 地図での見せ方(2026-11-23、段 7。lib/map-node-display.php)。値は地図データ(lib/map-data.php)が編集画面に付けたもの。
   * 部屋の大きさ・出入口は建物だけ。出入口の候補は同じ階の出入口(地点の種類 entrance)
   */
  const DISPLAY_KEYS = ['displayHidden', 'priority', 'drawAsRoom', 'skipRouteCheck', 'skipReason', 'entrances', 'entranceUuids'];
  function fillDisplayFields(id, node) {
    const isFacility = (node.type ?? '') === 'facility';
    document.getElementById('km-node-hidden').checked = !!node.displayHidden;
    document.getElementById('km-node-priority').value = String(node.priority ?? 2);
    document.getElementById('km-node-draw-as-room').checked = !!node.drawAsRoom;
    document.getElementById('km-node-draw-as-room-box').hidden = !isFacility;
    document.getElementById('km-node-skip-route').checked = !!node.skipRouteCheck;
    document.getElementById('km-node-skip-reason').value = node.skipReason ?? '';
    const box = document.getElementById('km-node-entrances-box');
    const select = document.getElementById('km-node-entrances');
    box.hidden = !isFacility;
    select.innerHTML = '';
    if (!isFacility) return;
    // 扉は地図編集では地点にならないので、保存した uuid(ハイフンを抜くと扉の id)からも選んだものを引く(段 33-7)
    const chosen = new Set((node.entrances || []).concat((node.entranceUuids || []).map((uuid) => String(uuid).replace(/-/g, '').toLowerCase())));
    /*
     * 候補は出入口の地点と、出入口になる扉(段 33-7。外へ出る扉と名前のある扉。lib/map-doors.php の km_map_doors_entrance_choices)。
     * 出入口ノードから移した扉は同じ id なので、地点が残っている間は地点の方だけ出す
     */
    const candidates = Object.entries(window.graphData.nodes).filter(([, other]) => other.type === 'entrance');
    const nodeIds = new Set(candidates.map(([entranceId]) => entranceId));
    (window.graphData.entranceDoors || []).forEach((door) => {
      if (!nodeIds.has(door.id)) candidates.push([door.id, door]);
    });
    candidates
      .filter(([, other]) => String(other.floor) === String(node.floor))
      // 建物に近い順(選びやすいように)
      .sort(([, a], [, b]) => Math.hypot(a.x - node.x, a.y - node.y) - Math.hypot(b.x - node.x, b.y - node.y))
      .forEach(([entranceId, entrance]) => {
        const option = document.createElement('option');
        option.value = entranceId;
        // 名前が同じ「出入り口」が多いので、接続 ID があればそちらを出す(段 7-5。設定の案の CSV も接続 ID で書いた)
        const label = entrance.transferGroupId || entrance.name || entranceId;
        option.textContent = `${label}(${Math.round(Math.hypot(entrance.x - node.x, entrance.y - node.y))})`;
        option.selected = chosen.has(entranceId);
        select.appendChild(option);
      });
  }
  /** 見せ方の欄の今の値(送る形) */
  function readDisplayFields() {
    return {
      hidden: document.getElementById('km-node-hidden').checked,
      priority: Number(document.getElementById('km-node-priority').value),
      drawAsRoom: document.getElementById('km-node-draw-as-room').checked,
      skipRouteCheck: document.getElementById('km-node-skip-route').checked,
      skipReason: document.getElementById('km-node-skip-reason').value,
      entrances: Array.from(document.getElementById('km-node-entrances').selectedOptions).map((option) => option.value),
    };
  }

  /*
   * 2 人が同じ地点を直したとき(2026-12-19、段 53。lib/edit-guard.php)。
   * 窓を開いたときの値を覚え、**直した組だけ**を、開いたときの値(base)と一緒に送る。
   * 前は直していない組(見せ方など)も毎回送っていたので、ほかの人の直しを古い値で消していた
   */
  let opened = null;
  const nameOf = (node) => ({ title: node.title ?? node.name ?? '', subtitle: node.subtitle ?? '', type: node.type ?? '' });
  const displayOf = (node) => ({
    hidden: !!node.displayHidden,
    priority: node.priority ?? 2,
    drawAsRoom: !!node.drawAsRoom,
    skipRouteCheck: !!node.skipRouteCheck,
    skipReason: node.skipReason ?? '',
    // 在らなくなった出入口も含む(保存してある uuid のまま)
    entrances: (node.entranceUuids || []).slice(),
  });
  const readNameFields = () => ({
    title: document.getElementById('km-node-title').value,
    subtitle: document.getElementById('km-node-subtitle').value,
    type: document.getElementById('km-node-type').value,
  });
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  function rememberOpened(node) {
    opened = {
      name: nameOf(node),
      nameFields: readNameFields(),
      occupant: node.occupantName ?? '',
      display: displayOf(node),
      displayFields: readDisplayFields(),
    };
  }

  /** 窓の中の知らせ。lines は今の中身([見出し, 値])。message が null なら消す */
  function showNodeAlert(message, lines = []) {
    const box = document.getElementById('km-node-alert');
    if (!box) return;
    box.replaceChildren();
    box.hidden = message === null;
    if (message === null) return;
    const head = document.createElement('div');
    head.textContent = message;
    box.appendChild(head);
    if (lines.length > 0) {
      const list = document.createElement('ul');
      list.className = 'mb-1 mt-1';
      lines.forEach(([label, value]) => {
        const item = document.createElement('li');
        item.textContent = `${label}: ${value === '' ? '—' : value}`;
        list.appendChild(item);
      });
      box.appendChild(list);
      const next = document.createElement('div');
      next.textContent = t('page.mapEditor.conflictNext', '入力した内容は欄に残っています。もう一度「保存」を押すと、入力した内容に置き換わります。');
      box.appendChild(next);
    }
    box.scrollIntoView({ block: 'nearest' });
  }

  /** 保存を断られたとき。ほかの人が先に直していたなら今の中身を出し、次の保存の base を今の値にする */
  function showSaveFailure(id, error) {
    setStatus(error.message, true);
    const current = error.body?.conflict ? error.body.node : null;
    if (!current) {
      showNodeAlert(error.message);
      return;
    }
    const node = Object.assign(window.graphData.nodes[id] ?? {}, current);
    const yes = t('page.mapEditor.yes', 'はい');
    const no = t('page.mapEditor.no', 'いいえ');
    const lines = [];
    if (error.body.display) {
      const d = error.body.display;
      applyDisplay(node, d);
      opened.display = displayOf(node);
      // 次の保存で「直したか」は、開いたときではなく今の中身と比べる(開いたときの値へ戻す直しも送る)
      opened.displayFields = displayOf(node);
      lines.push([t('page.mapEditor.nowHidden', '今: 地図に出さない'), d.hidden ? yes : no]);
      lines.push([t('page.mapEditor.nowPriority', '今: 表示の優先度'), { 1: t('page.mapEditor.high', '高'), 2: t('page.mapEditor.middle', '中'), 3: t('page.mapEditor.low', '低') }[d.priority] ?? '']);
      lines.push([t('page.mapEditor.nowSkip', '今: 通路の点検を外す'), d.skipRouteCheck ? `${yes} ${d.skipReason}` : no]);
      if (node.type === 'facility') {
        lines.push([t('page.mapEditor.nowAsRoom', '今: 部屋の大きさで描く'), d.drawAsRoom ? yes : no]);
        lines.push([t('page.mapEditor.nowEntrances', '今: 建物の出入口の数'), String(d.entrances.length)]);
      }
    } else {
      opened.name = nameOf(node);
      opened.nameFields = nameOf(node);
      opened.occupant = node.occupantName ?? '';
      lines.push([t('page.mapEditor.nowName', '今の名前'), opened.name.title]);
      lines.push([t('page.mapEditor.nowSubtitle', '今の部屋番号など'), opened.name.subtitle]);
      lines.push([t('page.mapEditor.nowType', '今の種類'), opened.name.type]);
      const occupantField = document.getElementById('km-node-occupant');
      if (occupantField && !occupantField.readOnly) {
        lines.push([t('page.mapEditor.nowOccupant', '今の教職員氏名'), opened.occupant]);
      }
    }
    redraw();
    showNodeAlert(error.message, lines);
  }

  /** 保存した見せ方を手元の地点に写す */
  function applyDisplay(node, d) {
    DISPLAY_KEYS.forEach((key) => { delete node[key]; });
    if (d.hidden) node.displayHidden = true;
    if (d.priority !== 2) node.priority = d.priority;
    if (d.drawAsRoom) node.drawAsRoom = true;
    if (d.skipRouteCheck) { node.skipRouteCheck = true; node.skipReason = d.skipReason; }
    if (d.entrances.length > 0) node.entranceUuids = d.entrances.slice();
  }

  async function saveDisplayFields(id) {
    const fields = readDisplayFields();
    const body = await send({ action: 'node.display', id, ...fields, base: opened.display });
    const node = window.graphData.nodes[id];
    if (!node) return;
    applyDisplay(node, body.display);
    if (fields.entrances.length > 0) node.entrances = fields.entrances;
    opened.display = displayOf(node);
    opened.displayFields = fields;
  }

  // 編集の保存(モーダル)
  document.getElementById('km-node-save')?.addEventListener('click', async () => {
    const id = document.getElementById('km-node-id').value;
    // 名前の保存で地点が置き換わっても、見せ方の値は持ち越す(下の saveDisplayFields で書き直す)
    const keptDisplay = {};
    DISPLAY_KEYS.forEach((key) => {
      if (window.graphData.nodes[id] && key in window.graphData.nodes[id]) keptDisplay[key] = window.graphData.nodes[id][key];
    });
    try {
      const name = readNameFields();
      const nameChanged = !same(name, opened.nameFields);
      const typeChanged = name.type !== opened.nameFields.type;
      if (nameChanged) {
        const body = await send({
          action: 'node.update',
          id,
          ...name,
          base: opened.name,
        /*
         * **氏名はここでは送らない。**
         *
         * かつてここが氏名も一緒に送っており、画面が読み込んだ null を
         * そのまま送り返して氏名を消していた(氏名を伏せた状態で地点名を
         * 直しただけで失われた)。Website が正本へ戻ったいまも、
         * 氏名は下の専用の呼び出しでだけ書く。
         */
        });
        window.graphData.nodes[id] = Object.assign(body.node, keptDisplay);
        opened.name = nameOf(body.node);
        opened.nameFields = name;
      }

      /*
       * 氏名は**別の操作**として送る。値が変わったときだけ。
       * 伏せている(読めない)状態では触らない —— 読めない値を送り返さない。
       */
      const occupantField = document.getElementById('km-node-occupant');
      if (occupantField && !occupantField.readOnly) {
        if (occupantField.value !== opened.occupant) {
          const updated = await send({
            action: 'node.occupant',
            id,
            occupantName: occupantField.value,
            base: { occupantName: opened.occupant },
          });
          window.graphData.nodes[id] = Object.assign(updated.node, keptDisplay);
          opened.occupant = updated.node.occupantName ?? '';
        }
      }

      // 地図での見せ方(段 7)。別の操作で送る。部屋の大きさと出入口は建物だけなので、種類を替えたときも送る
      if (typeChanged || !same(readDisplayFields(), opened.displayFields)) {
        await saveDisplayFields(id);
      }

      nodeModal?.hide();
      redraw();
      setStatus(t('page.mapEditor.savedEdit', '保存しました'));
    } catch (error) {
      showSaveFailure(id, error);
    }
  });

  // 整列の実行
  document.getElementById('km-align-exec')?.addEventListener('click', async () => {
    if (selectedForAlign.length < 2) {
      setStatus(t('page.mapEditor.alignNeedTwo', '2つ以上選んでください'), true);
      return;
    }
    const axis = window.confirm(t('page.mapEditor.alignAxis', 'X座標を揃えますか? (キャンセルで Y)')) ? 'x' : 'y';
    const first = window.graphData.nodes[selectedForAlign[0]];
    const input = window.prompt(t('page.mapEditor.alignValue', '揃える値'), String(first?.[axis] ?? 0));
    if (input === null) return;

    try {
      await send({ action: 'nodes.align', ids: selectedForAlign, axis, value: Number(input) });
      selectedForAlign.forEach((id) => {
        if (window.graphData.nodes[id]) window.graphData.nodes[id][axis] = Number(input);
      });
      selectedForAlign = [];
      redraw();
      setStatus(t('page.mapEditor.savedAlign', '整列しました'));
    } catch (error) {
      setStatus(error.message, true);
    }
  });

  /*
   * フロア切り替えそのものは app.js に任せる。app.js は DOMContentLoaded 時に
   * document.querySelectorAll('.floor-btn') でハンドラを張り、changeFloor() の中で
   * window.currentFloor の更新・.active の付け替え・フロア画像の読み込みまで面倒を見る。
   * こちらのボタンにも .floor-btn と data-floor を付けてあるので、そのまま拾われる。
   *
   * ここでやるのは「階をまたいだ選択状態を持ち越さない」ことだけ。
   */
  document.getElementById('km-floor-buttons')?.addEventListener('click', (event) => {
    if (!event.target.closest('[data-floor]')) return;
    selectedForEdge = [];
    selectedForAlign = [];
    movingNodeId = null;
    setStatus('');
  });

  /*
   * 地点の札に出すもの(2026-10-23、利用者の指示「UUID と座標、先生の名前表示は ON-OFF で切り替え」)。
   * 閲覧者の手元(localStorage)に覚え、app.js の札(window.kmAdminLabelPrefs)を描き直す。既定は今までどおり全部 ON。
   * **読み込みは地図より先**(最初に描く札から効かせる)。壊れた値は既定に倒す
   */
  const LABEL_PREFS_KEY = 'km-editor-label-prefs';
  // all = 番号と座標を全部の地点に出す(段 53。既定は、選んだ地点と乗せた地点だけ)
  const labelPrefs = { id: true, xy: true, names: true, all: false };
  try {
    const saved = JSON.parse(window.localStorage.getItem(LABEL_PREFS_KEY) || '{}');
    Object.keys(labelPrefs).forEach((key) => {
      if (typeof saved[key] === 'boolean') labelPrefs[key] = saved[key];
    });
  } catch (_) {
    // 読めなければ既定のまま
  }
  window.kmAdminLabelPrefs = labelPrefs;
  document.querySelectorAll('.km-label-pref').forEach((input) => {
    const key = input.dataset.kmLabelPref;
    if (!(key in labelPrefs)) return;
    input.checked = labelPrefs[key];
    input.addEventListener('change', () => {
      labelPrefs[key] = input.checked;
      try {
        window.localStorage.setItem(LABEL_PREFS_KEY, JSON.stringify(labelPrefs));
      } catch (_) {
        // 覚えられなくても、この画面の間は効く
      }
      redraw();
    });
  });

  // app.js は DOMContentLoaded で地図を組み立てるので、window.map が出てから繋ぐ。
  /*
   * **見張るのは 60 秒まで。** 地図データの取得に失敗すると window.graphData は
   * 永遠に入らず、以前は 100ms ごとの見張りがタブを閉じるまで回り続けていた。
   * ただし回線が遅いと 60 秒を過ぎてから地図が出ることもある(app.js の 15 秒の打ち切りは
   * 応答ヘッダーまでで、本文の受信は含まない)。そのため見張りを止めた後も、app.js が
   * 地図を組み終えたときに出す km:map-ready で繋ぐ。**二重に繋がない**よう attached で守る。
   */
  const ATTACH_WAIT_LIMIT_MS = 60000;
  const attachStartedAt = Date.now();
  let attached = false;
  const attach = () => {
    if (attached) {
      return;
    }
    if (!window.map || !window.graphData) {
      if (Date.now() - attachStartedAt >= ATTACH_WAIT_LIMIT_MS) {
        setStatus(t('page.mapEditor.loadError', '地図データを読み込めませんでした。ページを再読み込みしてください。'), true);
        return;
      }
      setTimeout(attach, 100);
      return;
    }
    attached = true;
    window.map.on('click', onMapClick);
    setMode('none');
    if (nodeCountEl) {
      nodeCountEl.textContent = String(Object.keys(window.graphData.nodes).length);
    }
  };
  window.addEventListener('km:map-ready', attach, { once: true });
  attach();
  updateHistory(window.KM_EDIT_HISTORY || null);
})();
