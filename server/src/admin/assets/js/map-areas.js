/*
 * 地図の色分け(admin/map-areas.php。2026-10-30)。各階の床の画像を、Main/area-segmentation.js で塗って
 * admin/api/map-areas.php へ送る。**1 回に 1 つの階**(1 枚 1600×1200 で数百 ms。間を空けて画面を固めない)。
 *
 * 座標: サーバーの材料は Web の地図と同じ(y は上向き)。画素へは範囲(coordWidth・coordHeight。無ければ画像の大きさ)で直す
 * (Main/app.js の boundsForFloor と同じ考え方。範囲と画像の大きさが違う階もある)。文字は textContent で入れる。
 */
(function () {
  'use strict';

  const root = document.getElementById('km-map-areas');
  const area = window.KM_AREA_SEGMENTATION;
  if (!root) return;
  if (!area) {
    // 計算の部品(Main/area-segmentation.js)が読めないときは「読み込み中…」のまま止めず、理由を出す(2026-11-07)
    const status = document.getElementById('km-map-areas-status');
    if (status) {
      status.textContent = '色分けの計算の部品を読めませんでした。ページを読み込み直してください(直らなければ管理者へ)。';
      status.className = 'text-danger fs-7';
    }
    return;
  }

  const rowsBody = document.getElementById('km-map-areas-rows');
  const statusEl = document.getElementById('km-map-areas-status');
  const allButton = document.getElementById('km-map-areas-all');
  const centersButton = document.getElementById('km-map-areas-centers');
  const csrf = document.querySelector('meta[name="km-csrf"]')?.content ?? '';
  const SHOWN_KINDS = ['room', 'corridor', 'stairs', 'building', 'road'];
  const CHECK_KINDS = ['leak', 'unknown', 'ambiguous'];
  const SHOWN_LABELS = ['部屋', '廊下', '階段', '建物', '道'];
  const CHECK_LABELS = ['漏れ', '名前なし', 'あいまい'];
  let floors = [];
  let busy = false;

  const el = (tag, className, text) => {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  };

  function loadImage(url) {
    return new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = () => reject(new Error('床の画像を読めませんでした'));
      img.src = url;
    });
  }

  /** Web の座標(y は上向き)を画像の画素(y は下向き)へ */
  function toPixels(floor, width, height) {
    const cw = Number(floor.coordWidth) > 0 ? Number(floor.coordWidth) : width;
    const ch = Number(floor.coordHeight) > 0 ? Number(floor.coordHeight) : height;
    const sx = width / cw;
    const sy = height / ch;
    // 通路の網の点も道として数える(段 33-8。道ノードをやめた廊下が階段の色にならないように。lib/auto-paths.php の netPoints)
    const nets = area.netSeeds(floor.netPoints || []);
    return {
      seeds: floor.seeds.concat(nets).map((s) => Object.assign({}, s, { x: s.x * sx, y: (ch - s.y) * sy })),
      walls: floor.walls.map((w) => ({ x1: w[0] * sx, y1: (ch - w[1]) * sy, x2: w[2] * sx, y2: (ch - w[3]) * sy })),
    };
  }

  /**
   * 部屋の真ん中(2026-11-26、段 24。area.roomCenters)を Web の座標(y は上向き)へ直す。
   * 送る形は {地点の id: [x, y, 左, 下, 右, 上]}(lib/area-paint.php の km_area_centers_normalize)。区画の印など地点でないものは送らない
   */
  function centersToWeb(floor, width, height, centers) {
    const cw = Number(floor.coordWidth) > 0 ? Number(floor.coordWidth) : width;
    const ch = Number(floor.coordHeight) > 0 ? Number(floor.coordHeight) : height;
    const sx = width / cw;
    const sy = height / ch;
    const r = (v) => Math.round(v * 100) / 100;
    const out = {};
    Object.keys(centers).forEach((id) => {
      if (!/^[0-9a-f]{32}$/.test(id)) return;
      const c = centers[id];
      out[id] = [r(c.x / sx), r(ch - c.y / sy), r(c.minX / sx), r(ch - c.maxY / sy), r(c.maxX / sx), r(ch - c.minY / sy)];
    });
    return out;
  }

  /**
   * 区画の種類の画像(段 34、2026-12-07。色分けの正本から作る。lib/area-paint.php の km_area_paint_kind_url)を画素ごとの番号にする。
   * 無い階(差し替えた床)・読めない・大きさが床と違うときは null(区画の種類は地点で推し量る)
   */
  async function paintTagsFor(floor, width, height) {
    if (!floor.paintUrl) return null;
    try {
      const img = await loadImage(floor.paintUrl);
      if (img.naturalWidth !== width || img.naturalHeight !== height) return null;
      const canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext('2d', { willReadFrequently: true });
      ctx.drawImage(img, 0, 0);
      return area.paintTagsOf(ctx.getImageData(0, 0, width, height).data, width, height);
    } catch (error) {
      return null;
    }
  }

  /** 床の画像を読み、区画に分ける(塗る・真ん中を作るの両方で使う) */
  async function segmentFloor(floor) {
    const img = await loadImage(floor.imageUrl);
    const width = img.naturalWidth;
    const height = img.naturalHeight;
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    ctx.drawImage(img, 0, 0);
    const source = ctx.getImageData(0, 0, width, height);
    const input = toPixels(floor, width, height);
    const tags = await paintTagsFor(floor, width, height);
    const map = area.segmentAreas(source.data, width, height, input.seeds, input.walls, tags);
    // 区画の矢印を付けた地点は、わざと区画の外に置いてあるので動かさない
    const arrows = floor.seeds.filter((s) => s.arrow).map((s) => s.uuid);
    const centers = centersToWeb(floor, width, height, area.roomCenters(map, arrows));
    return { canvas, ctx, source, map, width, height, centers, tags, byPaint: tags !== null };
  }

  /** 1 つの階の部屋の真ん中だけを作って送る(塗りは触らない) */
  async function centersFloor(floor) {
    const { centers } = await segmentFloor(floor);
    const saved = await post({ floor: floor.floor, source: floor.imageUrl, centers });
    floor.centers = { at: saved.centers.at, count: saved.centers.count, current: true };
  }

  function blobToBase64(blob) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result).replace(/^data:[^,]*,/, ''));
      reader.onerror = () => reject(new Error('画像を送る形にできませんでした'));
      reader.readAsDataURL(blob);
    });
  }

  async function post(body) {
    const response = await fetch(root.dataset.src, {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json', 'X-KM-CSRF': csrf },
      body: JSON.stringify(body),
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok || !data.ok) throw new Error(data.error || `送れませんでした(${response.status})`);
    return data;
  }

  /** 1 つの階を塗って送る。返すのは種類ごとの区画の数 */
  async function paintFloor(floor, row) {
    const { canvas, ctx, source, map, width, height, centers, tags, byPaint } = await segmentFloor(floor);
    // 段 30-2: 空白は屋内の階なら薄い灰色・外の図なら緑。段 35(12-10): 種類の画像のある階は画素ごとに正本の色で塗る(paintByTags)
    const colorFor = (kind) => area.colorOf(kind, false, !!floor.outdoor);
    const painted = tags ? area.paintByTags(source.data, map, tags, colorFor) : area.paintAreas(source.data, map, colorFor);
    ctx.putImageData(new ImageData(painted, width, height), 0, 0);
    const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/png'));
    if (!blob) throw new Error('PNG にできませんでした');
    // 部屋の真ん中(段 24)も一緒に送る
    const saved = await post({ floor: floor.floor, source: floor.imageUrl, png: await blobToBase64(blob), centers });
    floor.painted = { at: saved.at, current: true };
    if (saved.centers) floor.centers = { at: saved.centers.at, count: saved.centers.count, current: true };
    // 見本は小さく(確かめの色で塗り直す: 漏れ・名前なし・あいまいが目立つ)
    const debug = area.paintAreas(source.data, map, (kind) => area.colorOf(kind, true, !!floor.outdoor));
    ctx.putImageData(new ImageData(debug, width, height), 0, 0);
    const thumb = row.querySelector('canvas');
    thumb.width = 240;
    thumb.height = Math.round(240 * height / width);
    thumb.getContext('2d').drawImage(canvas, 0, 0, thumb.width, thumb.height);
    return { kinds: area.countKinds(map), byPaint };
  }

  function statusText(floor) {
    if (!floor.painted) return 'まだ塗っていない';
    // どこで塗ったか(2026-11-07)。管理アプリが送った絵(api/area-paint.php)は「アプリの絵」
    const origin = floor.painted.origin === 'app' ? 'アプリの絵' : 'この画面で塗った';
    return floor.painted.current ? `塗ってある(${origin}・${floor.painted.at})` : '床の画像を差し替えたので古い(出していない)';
  }

  function centersText(floor) {
    if (!floor.centers) return 'まだ作っていない';
    return floor.centers.current ? `${floor.centers.count} 部屋(${floor.centers.at})` : '床の画像を差し替えたので古い(出していない)';
  }

  /*
   * 状態の欄は、文と色を**いつも一緒に**入れる(段 77-2)。床を差し替えて古くなった階は赤。
   * 文だけ替えていた頃は、一度失敗した階が、次に塗れても赤いまま残った
   */
  function showStatus(cell, floor) {
    cell.textContent = statusText(floor);
    cell.className = 'fs-7' + (floor.painted && !floor.painted.current ? ' text-danger' : '');
  }
  function showCenters(cell, floor) {
    cell.textContent = centersText(floor);
    cell.className = 'fs-7' + (floor.centers && !floor.centers.current ? ' text-danger' : '');
  }
  function showNote(cell, text, failed) {
    cell.textContent = text;
    cell.className = 'fs-7' + (failed ? ' text-danger' : '');
  }
  /** 数に名前を付けて並べる(「部屋 12・廊下 3…」)。見出しと順番を数え合わせなくて済むように */
  const named = (labels, keys, kinds) => keys.map((k, i) => `${labels[i]} ${kinds[k] || 0}`).join('・');

  function render() {
    rowsBody.replaceChildren();
    floors.forEach((floor) => {
      const row = el('tr');
      row.append(el('td', 'fw-bold', floor.label));
      const status = el('td');
      const centerCell = el('td');
      showStatus(status, floor);
      showCenters(centerCell, floor);
      const counts = el('td', 'fs-7 text-body-secondary', '—');
      const checks = el('td', 'fs-7 text-body-secondary', '—');
      const preview = el('td', 'km-card-wide');
      const thumb = el('canvas', 'border rounded');
      thumb.width = 0;
      thumb.height = 0;
      preview.append(thumb);
      const actions = el('td', 'text-nowrap km-card-wide');
      const make = el('button', 'btn btn-sm btn-outline-primary me-1', floor.painted ? '作り直す' : '作る');
      make.type = 'button';
      const clear = el('button', 'btn btn-sm btn-outline-secondary', '外す');
      clear.type = 'button';
      clear.disabled = !floor.painted;
      actions.append(make, clear);
      row.append(status, centerCell, counts, checks, preview, actions);
      rowsBody.append(row);

      const run = async () => {
        showNote(status, '塗っています…', false);
        try {
          const { kinds, byPaint } = await paintFloor(floor, row);
          showStatus(status, floor);
          showCenters(centerCell, floor);
          // 種類をどう決めたか(段 34): 色分けの画像か、地点で推し量ったか(種類の画像の無い・読めない階)
          counts.textContent = named(SHOWN_LABELS, SHOWN_KINDS, kinds) + (byPaint ? '(色分けで決めた)' : '(地点で推し量った)');
          checks.textContent = named(CHECK_LABELS, CHECK_KINDS, kinds);
          checks.className = 'fs-7 ' + ((kinds.leak || 0) > 0 ? 'text-danger fw-bold' : 'text-body-secondary');
          make.textContent = '作り直す';
          clear.disabled = false;
        } catch (error) {
          showNote(status, error.message, true);
        }
      };
      floor.run = run;
      // 部屋の真ん中だけ(段 24)
      floor.runCenters = async () => {
        showNote(centerCell, '計算しています…', false);
        try {
          await centersFloor(floor);
          showCenters(centerCell, floor);
        } catch (error) {
          showNote(centerCell, error.message, true);
        }
      };
      make.addEventListener('click', async () => {
        if (busy) return;
        busy = true;
        await run();
        busy = false;
      });
      clear.addEventListener('click', async () => {
        if (busy || !window.confirm(`${floor.label} の色分けを外しますか？(公開の地図は塗っていない床に戻ります)`)) return;
        busy = true;
        try {
          await post({ floor: floor.floor, clear: true });
          floor.painted = null;
          floor.centers = null;
          showStatus(status, floor);
          showCenters(centerCell, floor);
          clear.disabled = true;
          make.textContent = '作る';
        } catch (error) {
          showNote(status, error.message, true);
        }
        busy = false;
      });
    });
  }

  allButton.addEventListener('click', async () => {
    if (busy) return;
    busy = true;
    allButton.disabled = true;
    for (let i = 0; i < floors.length; i++) {
      statusEl.textContent = `${i + 1} / ${floors.length} 階目を塗っています…`;
      await floors[i].run();
      // 階の間に画面を描かせる
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    statusEl.textContent = 'すべての階を塗りました。公開の地図を開き直すと出ます。';
    allButton.disabled = false;
    busy = false;
  });

  centersButton.addEventListener('click', async () => {
    if (busy) return;
    busy = true;
    centersButton.disabled = true;
    allButton.disabled = true;
    for (let i = 0; i < floors.length; i++) {
      statusEl.textContent = `${i + 1} / ${floors.length} 階目の部屋の真ん中を計算しています…`;
      await floors[i].runCenters();
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    statusEl.textContent = 'すべての階の部屋の真ん中を作りました(塗りはそのまま)。公開の地図を開き直すと使えます。';
    centersButton.disabled = false;
    allButton.disabled = false;
    busy = false;
  });

  fetch(root.dataset.src, { credentials: 'same-origin' })
    .then((response) => response.json())
    .then((data) => {
      if (!Array.isArray(data.floors)) throw new Error(data.error || '地図を読めませんでした');
      floors = data.floors;
      render();
      statusEl.textContent = `${floors.length} 階`;
      allButton.disabled = floors.length === 0;
      centersButton.disabled = floors.length === 0;
    })
    .catch((error) => {
      statusEl.textContent = error.message;
      statusEl.className = 'text-danger fs-7';
    });
}());
