/*
 * 通路の網(admin/map-auto-paths.php。2026-11-27、段 25-1)。各階の床の画像から Main/auto-paths.js で網を作り、
 * 下見を描いて、よければ admin/api/map-areas.php へ置く。**1 回に 1 つの階**(1 枚 1600×1200 で数秒。間を空けて画面を固めない)。
 *
 * 座標: サーバーの材料は Web の地図と同じ(y は上向き)。画素へは範囲(coordWidth・coordHeight。無ければ画像の大きさ)で直す
 * (admin/assets/js/map-areas.js の toPixels と同じ)。置く形は KM_AUTO_PATHS.toWeb(Web の座標)。文字は textContent で入れる。
 */
(function () {
  'use strict';

  const root = document.getElementById('km-auto-paths');
  const seg = window.KM_AREA_SEGMENTATION;
  const auto = window.KM_AUTO_PATHS;
  if (!root) return;
  const statusEl = document.getElementById('km-auto-paths-status');
  if (!seg || !auto) {
    statusEl.textContent = '網の計算の部品を読めませんでした。ページを読み込み直してください(直らなければ管理者へ)。';
    statusEl.className = 'text-danger fs-7';
    return;
  }

  const rowsBody = document.getElementById('km-auto-paths-rows');
  const allButton = document.getElementById('km-auto-paths-all');
  const putAllButton = document.getElementById('km-auto-paths-put-all');
  const previewCard = document.getElementById('km-auto-paths-preview-card');
  const previewTitle = document.getElementById('km-auto-paths-preview-title');
  const canvas = document.getElementById('km-auto-paths-canvas');
  const roadsToggle = document.getElementById('km-auto-paths-roads');
  const areasToggle = document.getElementById('km-auto-paths-areas');
  const unlinkedList = document.getElementById('km-auto-paths-unlinked');
  const throughList = document.getElementById('km-auto-paths-through');
  const manualList = document.getElementById('km-auto-paths-manual');
  const autoDoorList = document.getElementById('km-auto-paths-auto-doors');
  const passList = document.getElementById('km-auto-paths-pass');
  /* 扉の確かめ(段 32-2。Main/auto-paths.js の checkRoomDoors)。先の種類と問題の文 */
  const DOOR_TO = { walk: '廊下', ante: '前室(種の無い区画)', none: '無し', same: '自分の部屋' };
  const DOOR_ISSUE = {
    none: '先が無い(外か、どの区画にも面していない)',
    'same-area': '壁の両側が同じ部屋',
    'not-on-wall': '壁の線から離れている(壁の上か際に置き直す)',
    'near-corner': '壁の角に近い(壁の途中へ動かす)',
    'too-close': 'ほかの扉に近すぎる',
  };
  const ERROR_ISSUES = ['none', 'same-area', 'not-on-wall'];
  const csrf = document.querySelector('meta[name="km-csrf"]')?.content ?? '';
  const ROOMISH = ['room', 'facility'];
  const TRANSFER = ['stairs', 'entrance'];
  const UNLINKED_REASON = {
    outside: '区画の外(画像の外か線の上)', 'no-door': '廊下と向き合う面が無い',
    // 段 32-3: 「扉は手で付けたものだけ」の階
    // 段 33-7 で管理アプリの道具「部屋の扉」は外した(扉は色分けの画像の入口の印から)
    'no-manual-door': '扉を決めていない(この階は手の扉だけ。色分けの画像に入口の印を付けて作り直す)',
    'manual-failed': '手で決めた扉がどれも使えない(扉を廊下か前室の際へ置き直す)',
  };
  /*
   * 色分けの画像と扉(段 33-4)。画像はこのブラウザで読むだけで、サーバーへは送らない。どの階の画像かは、黒線を床の画像と比べて決める
   * (Main/auto-paths.js の comparePaint。ファイル名は階の id と合わないことがある)。扉の id は assignDoorIds、乗り継ぎの組の案は suggestTransferPairs
   */
  const paintInput = document.getElementById('km-auto-paths-paint');
  const paintClear = document.getElementById('km-auto-paths-paint-clear');
  const doorsMadeList = document.getElementById('km-auto-paths-doors-made');
  const doorFloorSelect = document.getElementById('km-auto-paths-door-floor');
  const doorRows = document.getElementById('km-auto-paths-door-rows');
  const doorSave = document.getElementById('km-auto-paths-door-save');
  const doorStatus = document.getElementById('km-auto-paths-door-status');
  const pairButton = document.getElementById('km-auto-paths-pair');
  const pairBox = document.getElementById('km-auto-paths-pair-box');
  const pairNote = document.getElementById('km-auto-paths-pair-note');
  const pairRows = document.getElementById('km-auto-paths-pair-rows');
  const pairSave = document.getElementById('km-auto-paths-pair-save');
  const DOOR_KIND = { exit: '外へ出る扉', gate: '門', room: '部屋の扉', inter: '部屋どうし', ante: '前室' };
  const DOOR_ORDER = Object.keys(DOOR_KIND);
  /* 下見の扉の色(門は水色・外へ出る扉は赤・前室は紫・部屋は茶。自動で置いた扉は破線) */
  const DOOR_COLOR = { gate: '#0dcaf0', exit: '#dc3545', ante: '#6f42c1', room: '#8b4513', inter: '#8b4513' };
  const PAIR_WHY = { shape: '1F と外の位置(すでにある組から写した)', building: 'その棟に面した外の扉が 1 つ' };
  let floors = [];
  let busy = false;
  let shown = null;
  /** 置いてある扉(階ごと。lib/map-doors.php の km_map_doors_all)・扉の英語の名前・別棟の手がかり */
  let doorsByFloor = {};
  let doorNamesEn = {};
  let buildings = [];
  /** 床の画像の画素(階ごと。照合と網づくりで使い回す) */
  const floorCache = new Map();

  const hexOf = (bytes) => Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  const newUuid = () => hexOf(crypto.getRandomValues(new Uint8Array(16)));
  const newGroupId = () => 'door-' + hexOf(crypto.getRandomValues(new Uint8Array(4)));
  const isId = (id) => typeof id === 'string' && /^[0-9a-f]{32}$/.test(id);
  const doorCenter = (d) => [Math.round((d.x1 + d.x2) / 2), Math.round((d.y1 + d.y2) / 2)];
  const floorLabel = (id) => {
    const f = floors.find((x) => String(x.floor) === String(id));
    return f ? f.label : String(id);
  };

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

  /** Web の座標(y は上向き)を画像の画素(y は下向き)へ。地点の本当の位置(nodeX・nodeY)も直す */
  function scaleOf(floor, width, height) {
    const cw = Number(floor.coordWidth) > 0 ? Number(floor.coordWidth) : width;
    const ch = Number(floor.coordHeight) > 0 ? Number(floor.coordHeight) : height;
    return { sx: width / cw, sy: height / ch, ch };
  }
  function toPixels(floor, width, height) {
    const { sx, sy, ch } = scaleOf(floor, width, height);
    const px = (x, y) => [x * sx, (ch - y) * sy];
    return {
      seeds: floor.seeds.map((s) => {
        const [x, y] = px(s.x, s.y);
        const [nodeX, nodeY] = px(typeof s.nodeX === 'number' ? s.nodeX : s.x, typeof s.nodeY === 'number' ? s.nodeY : s.y);
        // 部屋の扉(段 26-4)も画素へ。向き(段 29-1。3 つめ)は画素の向きのまま残す
        const doors = Array.isArray(s.doors) ? s.doors.map((d) => (d.length > 2 ? px(d[0], d[1]).concat([d[2]]) : px(d[0], d[1]))) : undefined;
        return Object.assign({}, s, { x, y, nodeX, nodeY }, doors ? { doors } : {});
      }),
      walls: floor.walls.map((w) => ({ x1: w[0] * sx, y1: (ch - w[1]) * sy, x2: w[2] * sx, y2: (ch - w[3]) * sy })),
      roads: (floor.roads || []).map((w) => [w[0] * sx, (ch - w[1]) * sy, w[2] * sx, (ch - w[3]) * sy]),
    };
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

  /** 床の画像の画素(一度読んだら使い回す) */
  async function floorPixels(floor) {
    if (floorCache.has(floor.floor)) return floorCache.get(floor.floor);
    const img = await loadImage(floor.imageUrl);
    const width = img.naturalWidth;
    const height = img.naturalHeight;
    const work = document.createElement('canvas');
    work.width = width;
    work.height = height;
    const ctx = work.getContext('2d', { willReadFrequently: true });
    ctx.drawImage(img, 0, 0);
    const out = { img, width, height, data: ctx.getImageData(0, 0, width, height).data };
    floorCache.set(floor.floor, out);
    return out;
  }

  /** 色分けの画像の画素。色の値をそのまま読む(ブラウザの色の変換をしない) */
  async function filePixels(file) {
    const bitmap = await createImageBitmap(file, { colorSpaceConversion: 'none', premultiplyAlpha: 'none' });
    const work = document.createElement('canvas');
    work.width = bitmap.width;
    work.height = bitmap.height;
    const ctx = work.getContext('2d', { willReadFrequently: true });
    ctx.drawImage(bitmap, 0, 0);
    const out = { width: bitmap.width, height: bitmap.height, data: ctx.getImageData(0, 0, bitmap.width, bitmap.height).data };
    bitmap.close();
    return out;
  }

  /** 1 つの階の網を作る(置かない)。結果は floor.built に持つ */
  async function buildFloor(floor) {
    const { img, width, height, data } = await floorPixels(floor);
    const input = toPixels(floor, width, height);
    // 段 33-4: 色分けの画像のある階は、扉を画像の印から作る(手の扉だけ。作り方が決める)
    const paint = floor.paint ? floor.paint.kinds : null;
    // 段 32-3: 階の行のチェック「扉は手で付けたものだけ」
    const manualOnly = !!floor.manualOnly || !!paint;
    // 決め 5(12-06): 別棟で外へ出る印の無い階は、出入口の地点のそばの外壁に扉を自動で置く
    const exitFromEntrances = !!paint && String(floor.floor).indexOf('bldg_') === 0;
    const result = auto.buildAutoPaths(data, width, height, { seeds: input.seeds, walls: input.walls, manualOnly, paint, exitFromEntrances });
    let doorInfo = null;
    let doorList = null;
    if (paint) {
      // 扉の id: 前に置いた扉から引き継ぐ → 出入口の地点から移す → 新しく付ける。出入口の位置は地点の本当の位置(画素)
      const entrances = input.seeds.filter((s) => s.type === 'entrance')
        .map((s) => ({ uuid: s.uuid, x: s.nodeX, y: s.nodeY, name: s.name, transferGroupId: s.transferGroupId }));
      doorInfo = auto.assignDoorIds(result, floor, doorsByFloor[floor.floor] || [], entrances, newUuid);
      doorList = auto.doorList(result, floor);
    }
    const web = auto.toWeb(result, floor);
    // 種類ごとに「つながった / 全部」を数える
    const counts = { rooms: [0, 0], transfers: [0, 0], roads: [0, 0] };
    input.seeds.forEach((s) => {
      const key = ROOMISH.indexOf(s.type) >= 0 ? 'rooms' : (TRANSFER.indexOf(s.type) >= 0 ? 'transfers' : (s.type === 'road' ? 'roads' : null));
      if (!key) return;
      counts[key][1]++;
      if (result.links[s.uuid]) counts[key][0]++;
    });
    floor.built = { img, width, height, data, walls: input.walls, result, web, roads: input.roads, seeds: input.seeds, counts, sig: floor.inputsSig, manualOnly, paint: !!paint, doorInfo, doorList };
    return floor.built;
  }

  /*
   * 色分け(段 35、2026-12-10。利用者「通路の網と地図の色分けを合体」「地図の色分けを色分けの画像を基準に」)。
   * 置いた網と同じ材料で区画に分け、塗りは種類の画像の色を画素ごとに写す(seg.paintByTags)。区画は押すと開く部屋と部屋の真ん中にだけ使う。
   * 種類は、選んだ色分けの画像(auto.paintTagsFromSource)→ サーバーの区画の種類の画像(floor.paintUrl)→ 無ければ地点で推し量る(差し替えた床)
   */
  function blobToBase64(blob) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result).replace(/^data:[^,]*,/, ''));
      reader.onerror = () => reject(new Error('画像を送る形にできませんでした'));
      reader.readAsDataURL(blob);
    });
  }

  /** サーバーの区画の種類の画像(lib/area-paint.php の km_area_paint_kind_url)の番号。無い・読めない・大きさが違えば null */
  async function serverPaintTags(floor, width, height) {
    if (!floor.paintUrl) return null;
    try {
      const img = await loadImage(floor.paintUrl);
      if (img.naturalWidth !== width || img.naturalHeight !== height) return null;
      const work = document.createElement('canvas');
      work.width = width;
      work.height = height;
      const ctx = work.getContext('2d', { willReadFrequently: true });
      ctx.drawImage(img, 0, 0);
      return seg.paintTagsOf(ctx.getImageData(0, 0, width, height).data, width, height);
    } catch (error) {
      return null;
    }
  }

  /** 部屋の真ん中(画素)を Web の座標へ(admin/assets/js/map-areas.js の centersToWeb と同じ。地点でないものは送らない) */
  function centersToWeb(floor, width, height, centers) {
    const { sx, sy, ch } = scaleOf(floor, width, height);
    const r = (v) => Math.round(v * 100) / 100;
    const out = {};
    Object.keys(centers).forEach((id) => {
      if (!isId(id)) return;
      const c = centers[id];
      out[id] = [r(c.x / sx), r(ch - c.y / sy), r(c.minX / sx), r(ch - c.maxY / sy), r(c.maxX / sx), r(ch - c.minY / sy)];
    });
    return out;
  }

  /** 作った網の材料で 1 つの階を塗り、部屋の真ん中と一緒に送る。返すのは何で塗ったか('image' 選んだ画像・'server' 種類の画像・'seeds' 地点) */
  async function paintFloor(floor) {
    const b = floor.built;
    const { width, height, data } = b;
    let tags = floor.paint && floor.paint.tags && floor.paint.tags.length === width * height ? floor.paint.tags : null;
    const by = tags ? 'image' : null;
    if (!tags) tags = await serverPaintTags(floor, width, height);
    const source = by || (tags ? 'server' : 'seeds');
    // 網の点も道として数える(段 33-8)。作った網の点は画素の座標
    const seeds = b.seeds.concat(seg.netSeeds(b.result.points || []));
    const map = seg.segmentAreas(data, width, height, seeds, b.walls || [], tags);
    const colorFor = (kind) => seg.colorOf(kind, false, !!floor.outdoor);
    const painted = tags ? seg.paintByTags(data, map, tags, colorFor) : seg.paintAreas(data, map, colorFor);
    const work = document.createElement('canvas');
    work.width = width;
    work.height = height;
    work.getContext('2d').putImageData(new ImageData(painted, width, height), 0, 0);
    const blob = await new Promise((resolve) => work.toBlob(resolve, 'image/png'));
    if (!blob) throw new Error('塗りを PNG にできませんでした');
    const arrows = (floor.seeds || []).filter((s) => s.arrow).map((s) => s.uuid);
    const centers = centersToWeb(floor, width, height, seg.roomCenters(map, arrows));
    const saved = await post({ floor: floor.floor, source: floor.imageUrl, png: await blobToBase64(blob), centers });
    floor.painted = { at: saved.at, current: true, origin: 'web', by: source };
    if (saved.centers) floor.centers = { at: saved.centers.at, count: saved.centers.count, current: true };
    return source;
  }

  const PAINT_BY = { image: '選んだ色分けの画像で', server: 'サーバーの種類の画像で', seeds: '地点で推し量って' };
  function paintedText(floor) {
    const painted = floor.painted;
    if (!painted) return ['まだ塗っていない', 'text-body-secondary'];
    if (!painted.current) return ['床の画像を差し替えたので古い(出していない)', 'text-danger'];
    const origin = painted.origin === 'app' ? 'アプリの絵' : (PAINT_BY[painted.by] ? PAINT_BY[painted.by] + '塗った' : 'この画面で塗った');
    return [`塗ってある(${origin}・${painted.at})`, painted.by === 'seeds' ? 'text-warning-emphasis' : ''];
  }

  function placedText(floor) {
    const placed = floor.autoPaths;
    if (!placed) return ['まだ置いていない', 'text-body-secondary'];
    if (!placed.current) return ['床の画像を差し替えたので古い(出していない)', 'text-danger'];
    // 段 33-4: 色分けの画像で作った網は、そう書いて扉の数も出す
    const base = `置いてある(${placed.at}・点 ${placed.points}・線 ${placed.lines}・地点 ${placed.links}`
      + (placed.paint ? `・色分けの画像・扉 ${(placed.doorSides || []).length}` : '') + ')';
    if (!placed.fresh) return ['地点か壁の線が変わったので作り直してください。' + base, 'text-warning-emphasis fw-bold'];
    // 段 32-3: 「扉は手で付けたものだけ」のチェックを変えた(色分けの画像で作った網は、いつも手の扉だけなので比べない)
    if (!placed.paint && !floor.paint && !!placed.manualOnly !== !!floor.manualOnly) return ['「扉は手で付けたものだけ」を変えたので作り直してください。' + base, 'text-warning-emphasis fw-bold'];
    // 作り方の版(段 26-3)。古い網は公開の地図でそのまま使うが、新しい作り方で作り直してもらう
    if ((placed.algo || 1) < (placed.algoNow || auto.ALGO_VERSION)) return ['作り方が新しくなりました。作り直してください。' + base, 'text-warning-emphasis fw-bold'];
    return [base, ''];
  }

  function islandsText(result) {
    const islands = result.islands;
    if (!islands.length) return '網なし';
    if (islands.length === 1) return '1 つ';
    return `${islands.length} つ(` + islands.slice(0, 4).map((g) => `点 ${g.points}・部屋 ${g.rooms}・階段 ${g.transfers}`).join(' / ') + (islands.length > 4 ? ' …' : '') + ')';
  }

  function ratio([linked, all]) {
    return all ? `${linked}/${all}` : '—';
  }

  /** 下見の「扉(色分けの画像の印)」の節。数・引き継ぎ・出入口の地点からの移し・消える扉・入れない場所 */
  function drawDoorsMade(floor, b, seedById) {
    doorsMadeList.replaceChildren();
    const before = (doorsByFloor[floor.floor] || []).length;
    if (!b.paint) {
      doorsMadeList.append(el('li', before ? 'text-danger' : 'text-body-secondary', '色分けの画像を選んでいない(扉は作らない)'
        + (before ? `。この網を置くと、今の扉 ${before} 本は消える` : '')));
      return;
    }
    const marks = b.result.doorMarks || [];
    const info = b.doorInfo;
    const counts = {};
    marks.forEach((m) => { counts[m.kind] = (counts[m.kind] || 0) + 1; });
    const autoCount = marks.filter((m) => m.auto).length;
    doorsMadeList.append(el('li', '', `扉 ${marks.length}(` + DOOR_ORDER.filter((k) => counts[k]).map((k) => `${DOOR_KIND[k]} ${counts[k]}`).join('・') + ')'
      + (autoCount ? `。出入口の地点のそばに自動で置いた外へ出る扉 ${autoCount}` : '')));
    doorsMadeList.append(el('li', '', `前に置いた扉から引き継ぐ ${info.kept}・出入口の地点から移す ${info.moved.length}・新しい扉 ${info.fresh}`));
    const nameOf = (id) => {
      const s = seedById.get(id);
      return s && s.name ? s.name : id;
    };
    info.moved.forEach(([id, i]) => {
      doorsMadeList.append(el('li', 'text-success', `出入口「${nameOf(id)}」→ 扉へ移す` + (marks[i] && marks[i].auto ? '(自動で置いた扉)' : '')
        + '。id・名前・接続 ID を引き継ぐ(地点はそのまま残る。消すのは段 33-7 のあと)'));
    });
    info.unmoved.forEach((id) => {
      const li = el('li', 'text-warning-emphasis');
      const a = el('a', '', nameOf(id));
      a.href = `${root.dataset.editor}?node=${encodeURIComponent(id)}`;
      a.target = '_blank';
      a.rel = 'noopener';
      li.append(document.createTextNode('出入口 '), a, document.createTextNode(' — 近くに外へ出る扉が無いので移さない(地点のまま残る。画像に印を足すと移せる)'));
      doorsMadeList.append(li);
    });
    const lostNamed = info.lost.filter((d) => d.name || d.transferGroupId);
    lostNamed.forEach((d) => {
      doorsMadeList.append(el('li', 'text-danger', `前の扉「${d.name || '名前なし'}」` + (d.transferGroupId ? `(接続 ID ${d.transferGroupId})` : '')
        + ' — 近くに扉が無いので、置くと消える(画像の印を見直す)'));
    });
    if (info.lost.length > lostNamed.length) {
      doorsMadeList.append(el('li', 'text-body-secondary', `名前の無い前の扉 ${info.lost.length - lostNamed.length} 本は、近くに扉が無いので置くと消える`));
    }
    const noEntry = b.result.noEntry || [];
    if (noEntry.length) {
      doorsMadeList.append(el('li', '', `入れない場所 ${noEntry.length}(${noEntry.slice(0, 6).map(nameOf).join('・')}${noEntry.length > 6 ? ' …' : ''})。近い網の線へつなぐ`));
    }
  }

  /**
   * 色分けの画像の階で、網の点が無くても扉をたどって着ける地点(段 33-4)。外へ出る扉の内側と網につながった地点から、
   * 扉の両側の地点(a・b)を渡っていく。廊下の無い棟(機械工場など)は、外へ出る扉と部屋どうしの扉だけでつながる(経路で使うのは段 33-5 から)
   */
  function doorReach(b) {
    const marks = (b.paint && b.result.doorMarks) || [];
    const reach = new Set(Object.keys(b.result.links || {}));
    marks.forEach((m) => { if (m.kind === 'exit') [m.a, m.b].forEach((id) => { if (id) reach.add(id); }); });
    for (let changed = true; changed;) {
      changed = false;
      marks.forEach((m) => {
        const p = m.a;
        const q = m.b;
        if (!p || !q) return;
        if (reach.has(p) && !reach.has(q)) { reach.add(q); changed = true; }
        if (reach.has(q) && !reach.has(p)) { reach.add(p); changed = true; }
      });
    }
    return reach;
  }

  /** 下見を描く(床の画像・区画の色・今の道の線・網・扉・つながらない地点・離れた塊) */
  function drawPreview(floor) {
    const b = floor.built;
    if (!b) return;
    shown = floor;
    previewCard.hidden = false;
    // 色分けの画像の階(段 33-4)は扉を印の数で出し、手の扉の確かめの問題の数は出さない(印が扉の正本。角に近いなどは目安)
    previewTitle.textContent = `${floor.label} の下見(点 ${b.result.stats.points}・線 ${b.result.stats.lines}・近道 ${b.result.stats.shortcuts}・`
      + (b.paint ? `扉 ${(b.result.doorMarks || []).length}(色分けの画像)` : `扉 ${b.result.stats.doors}`)
      + `・前室 ${b.result.stats.anterooms || 0}・部屋どうし ${b.result.stats.interRooms || 0}` + (b.paint ? '' : `・扉の問題 ${b.result.stats.doorIssues || 0}`) + ')';
    const { width, height, result } = b;
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    ctx.clearRect(0, 0, width, height);
    ctx.drawImage(b.img, 0, 0);
    if (areasToggle.checked) {
      const layer = document.createElement('canvas');
      layer.width = width;
      layer.height = height;
      const lctx = layer.getContext('2d');
      const image = lctx.createImageData(width, height);
      const px = image.data;
      const labels = result.map.labels;
      for (let p = 0; p < labels.length; p++) {
        const l = labels[p];
        if (l <= 0) continue;
        const reason = result.reasons[l];
        let c = null;
        if (reason === 'leak') c = [220, 53, 69, 120];
        else if (result.walkable[l]) c = [255, 193, 7, 110];
        else if (reason !== 'exterior') c = [108, 117, 125, 60];
        if (!c) continue;
        const i = p * 4;
        px[i] = c[0]; px[i + 1] = c[1]; px[i + 2] = c[2]; px[i + 3] = c[3];
      }
      lctx.putImageData(image, 0, 0);
      ctx.drawImage(layer, 0, 0);
    }
    if (roadsToggle.checked) {
      ctx.strokeStyle = 'rgba(80, 80, 80, 0.75)';
      ctx.lineWidth = 3;
      ctx.setLineDash([]);
      ctx.beginPath();
      b.roads.forEach(([x1, y1, x2, y2]) => { ctx.moveTo(x1, y1); ctx.lineTo(x2, y2); });
      ctx.stroke();
    }
    const pts = result.points;
    ctx.lineWidth = 2.5;
    ctx.strokeStyle = '#0d6efd';
    ctx.setLineDash([]);
    ctx.beginPath();
    result.lines.forEach(([a, c, s]) => { if (!s) { ctx.moveTo(pts[a][0], pts[a][1]); ctx.lineTo(pts[c][0], pts[c][1]); } });
    ctx.stroke();
    ctx.strokeStyle = '#0dcaf0';
    ctx.setLineDash([6, 4]);
    ctx.beginPath();
    result.lines.forEach(([a, c, s]) => { if (s) { ctx.moveTo(pts[a][0], pts[a][1]); ctx.lineTo(pts[c][0], pts[c][1]); } });
    ctx.stroke();
    ctx.setLineDash([]);
    // 地点から網へのつなぎ(細い緑)と扉(緑の点)
    ctx.strokeStyle = 'rgba(25, 135, 84, 0.8)';
    ctx.fillStyle = '#198754';
    ctx.lineWidth = 1.2;
    Object.keys(result.links).forEach((id) => {
      const link = result.links[id];
      link.via.forEach(([dx, dy, p, chain]) => {
        if (Array.isArray(chain)) {
          // 前室を通るつなぎ(紫): 部屋 → 扉 → 前室の中 → 網の点
          ctx.save();
          ctx.strokeStyle = '#6f42c1';
          ctx.lineWidth = 2.5;
          ctx.beginPath();
          ctx.moveTo(link.at[0], link.at[1]);
          ctx.lineTo(dx, dy);
          chain.forEach(([cx, cy]) => ctx.lineTo(cx, cy));
          ctx.lineTo(pts[p][0], pts[p][1]);
          ctx.stroke();
          ctx.restore();
          ctx.beginPath();
          ctx.arc(dx, dy, 3.5, 0, Math.PI * 2);
          ctx.fill();
          return;
        }
        ctx.beginPath();
        if (dx === null) {
          ctx.moveTo(link.at[0], link.at[1]);
        } else {
          ctx.moveTo(dx, dy);
        }
        ctx.lineTo(pts[p][0], pts[p][1]);
        ctx.stroke();
        if (dx !== null) {
          ctx.beginPath();
          ctx.arc(dx, dy, 3.5, 0, Math.PI * 2);
          ctx.fill();
        }
      });
    });
    // 離れた網の塊(いちばん大きい塊のほか)
    ctx.strokeStyle = '#fd7e14';
    ctx.lineWidth = 2;
    result.islands.slice(1).forEach((g) => ctx.strokeRect(g.minX - 6, g.minY - 6, g.maxX - g.minX + 12, g.maxY - g.minY + 12));
    const seedById = new Map(b.seeds.map((s) => [s.uuid, s]));
    // 色分けの画像の扉(段 33-4)。壁に沿った幅 10 の線を種類の色で(自動で置いた扉は破線)。入れない場所の地点は赤の枠
    (result.doorMarks || []).forEach((m) => {
      const h = auto.DOOR_LINE_HALF;
      const [dx, dy] = m.vertical ? [0, h] : [h, 0];
      ctx.strokeStyle = DOOR_COLOR[m.kind] || '#8b4513';
      ctx.lineWidth = 4;
      ctx.setLineDash(m.auto ? [3, 2] : []);
      ctx.beginPath();
      ctx.moveTo(m.x - dx, m.y - dy);
      ctx.lineTo(m.x + dx, m.y + dy);
      ctx.stroke();
    });
    ctx.setLineDash([]);
    (result.noEntry || []).forEach((id) => {
      const s = seedById.get(id);
      if (!s) return;
      ctx.strokeStyle = '#dc3545';
      ctx.lineWidth = 2;
      ctx.strokeRect(s.x - 6, s.y - 6, 12, 12);
    });
    drawDoorsMade(floor, b, seedById);
    // つながらない地点
    ctx.strokeStyle = '#dc3545';
    ctx.lineWidth = 3;
    result.unlinked.forEach(([id]) => {
      const s = seedById.get(id);
      if (!s) return;
      ctx.beginPath();
      ctx.moveTo(s.x - 7, s.y - 7); ctx.lineTo(s.x + 7, s.y + 7);
      ctx.moveTo(s.x + 7, s.y - 7); ctx.lineTo(s.x - 7, s.y + 7);
      ctx.stroke();
    });
    // 前室を通る部屋の一覧
    throughList.replaceChildren();
    const through = (result.throughRooms || []).filter((id) => /^[0-9a-f]{32}$/.test(id));
    if (!through.length) throughList.append(el('li', 'text-body-secondary', 'なし'));
    through.forEach((id) => {
      const s = seedById.get(id);
      const li = el('li');
      const a = el('a', '', s && s.name ? s.name : id);
      a.href = `${root.dataset.editor}?node=${encodeURIComponent(id)}`;
      a.target = '_blank';
      a.rel = 'noopener';
      // 段 30-6: 部屋どうしの扉で隣の部屋を通す部屋は、そう書く
      const inter = (result.interRooms || []).indexOf(id) >= 0;
      li.append(a, document.createTextNode(inter ? ' — 部屋どうしの扉から隣の部屋の中を通って廊下へ' : ' — 前室の中を通って廊下へ'));
      throughList.append(li);
    });
    // 手で決めた扉の部屋(段 26-4)。下見では扉の点を茶の四角で描く
    manualList.replaceChildren();
    if (b.paint) {
      manualList.append(el('li', 'text-body-secondary', 'この階は、色分けの画像の入口の印を部屋の扉にしています。「壁の角に近い」などは印の位置の目安です(直すときは GIMP で印を動かして作り直す)。'));
    }
    const manual = (result.manualRooms || []).filter(([id]) => /^[0-9a-f]{32}$/.test(id));
    if (!manual.length) manualList.append(el('li', 'text-body-secondary', 'なし(色分けの画像を選んで作ると、入口の印が扉になる)'));
    const reach = doorReach(b);
    manual.forEach(([id, given, used, missed]) => {
      const s = seedById.get(id);
      const byDoor = used === 0 && b.paint && reach.has(id);
      const li = el('li', used === 0 && !byDoor ? 'text-danger' : (missed > 0 ? 'text-warning-emphasis' : ''));
      li.textContent = `${s && s.name ? s.name : id} — 扉 ${given} か所のうち ${used} か所を使う`
        + (byDoor ? '(網の線は無いが、外へ出る扉と部屋どうしの扉でつながる)'
          : used === 0 ? (b.manualOnly ? '(使えないのでつながらない。扉を廊下か前室の際へ置き直す)' : '(使えないので自動の扉にした。扉を廊下か前室の際へ置き直す)') : '')
        + (missed > 0 ? `(${missed} か所は向きの先に廊下が無いので、近い廊下へつないだ。向きを見直す)` : '');
      manualList.append(li);
      // 扉ごとの先と問題(段 32-2)
      const sub = el('ul', 'mb-1');
      (result.doorChecks || []).filter((c) => c[0] === id).forEach(([, k, kind, to, issues]) => {
        const toSeed = to ? seedById.get(to) : null;
        const target = kind === 'room' ? (toSeed && toSeed.name ? toSeed.name : '部屋') : (DOOR_TO[kind] || kind);
        const bad = issues.some((c) => ERROR_ISSUES.indexOf(c) >= 0);
        const item = el('li', bad ? 'text-danger' : (issues.length ? 'text-warning-emphasis' : 'text-body-secondary'),
          `扉 ${k + 1}: この扉の先 ${target}` + (issues.length ? '。' + issues.map((c) => DOOR_ISSUE[c] || c).join('・') : ''));
        sub.append(item);
      });
      if (sub.childElementCount) li.append(sub);
      (s && s.doors ? s.doors : []).forEach((d) => {
        const [dx, dy] = d;
        // 向きのある扉(段 29-1)は向きへ矢印。向きは画像の上 = 0°・時計回り(画素の向きのまま)
        if (d.length > 2 && Number.isFinite(d[2])) {
          const rad = (d[2] * Math.PI) / 180;
          const tx = dx + Math.sin(rad) * 18;
          const ty = dy - Math.cos(rad) * 18;
          ctx.strokeStyle = '#8b4513';
          ctx.lineWidth = 2.5;
          ctx.beginPath();
          ctx.moveTo(dx, dy); ctx.lineTo(tx, ty);
          ctx.stroke();
          ctx.beginPath();
          ctx.arc(tx, ty, 3, 0, Math.PI * 2);
          ctx.fillStyle = '#8b4513';
          ctx.fill();
        }
        ctx.fillStyle = '#8b4513';
        ctx.fillRect(dx - 4, dy - 4, 8, 8);
        ctx.strokeStyle = '#fff';
        ctx.lineWidth = 1.5;
        ctx.strokeRect(dx - 4, dy - 4, 8, 8);
      });
    });
    // 扉を手で決めていない部屋(段 32-2。指示書の V6)。自動の扉でつないでいる(つながらなければ上の一覧にも出る)
    autoDoorList.replaceChildren();
    const autoDoors = (result.autoDoorRooms || []).filter((id) => /^[0-9a-f]{32}$/.test(id));
    if (!autoDoors.length) autoDoorList.append(el('li', 'text-body-secondary', 'なし'));
    autoDoors.forEach((id) => {
      const s = seedById.get(id);
      const linkedNow = !!result.links[id];
      autoDoorList.append(el('li', linkedNow ? '' : 'text-danger',
        `${s && s.name ? s.name : id} — ` + (linkedNow ? '自動の扉でつないだ' : 'つながらない') + '(色分けの画像の入口の印で決められる)'));
    });
    // 部屋の通り抜けを決めた部屋(段 32-4。管理アプリの部屋の窓)。「通れる」なのに手の扉が 1 か所以下の部屋は警告(通り抜けには入口と出口が要る)
    passList.replaceChildren();
    const passRooms = (b.seeds || []).filter((s) => s.type === 'room' && typeof s.passThrough === 'boolean' && /^[0-9a-f]{32}$/.test(s.uuid));
    if (!passRooms.length) passList.append(el('li', 'text-body-secondary', 'なし(管理アプリの部屋の窓「通り抜け」で決める。決めていない部屋は自動)'));
    passRooms.forEach((s) => {
      const doorCount = Array.isArray(s.doors) ? s.doors.length : 0;
      const few = s.passThrough && doorCount <= 1;
      passList.append(el('li', few ? 'text-warning-emphasis' : '', `${s.name || s.uuid} — `
        + (s.passThrough ? '通れる(経路は最初から通る)' : '通れない(経路は探し直しでも通らない。網はこの部屋の中を通るつなぎを作らない)')
        + (few ? `。手で決めた扉が ${doorCount} か所(通り抜けるには入口と出口の 2 か所が要る)` : '')));
    });
    // 一覧(押すと地図エディタで開く)
    unlinkedList.replaceChildren();
    const items = result.unlinked.filter(([id]) => /^[0-9a-f]{32}$/.test(id));
    if (!items.length) unlinkedList.append(el('li', 'text-body-secondary', 'なし'));
    items.forEach(([id, reason]) => {
      const s = seedById.get(id);
      const li = el('li');
      const a = el('a', '', `${s && s.name ? s.name : id}(${s ? s.type : '?'})`);
      a.href = `${root.dataset.editor}?node=${encodeURIComponent(id)}`;
      a.target = '_blank';
      a.rel = 'noopener';
      // 色分けの画像の階で扉が無いのは、その区画に入口の印が無いとき(段 33-4)。扉をたどって着ける地点は、網の線が無くてもつながる
      const byDoor = b.paint && reach.has(id);
      const why = byDoor ? '網の線は無いが、外へ出る扉と部屋どうしの扉でつながる(経路で使うのは段 33-5 から)'
        : b.paint && reason === 'no-manual-door' ? 'その区画に入口の印が無い(GIMP で印を足して作り直す)' : (UNLINKED_REASON[reason] || reason);
      if (byDoor) li.className = 'text-body-secondary';
      li.append(a, document.createTextNode(` — ${why}`));
      unlinkedList.append(li);
    });
  }

  function render() {
    rowsBody.replaceChildren();
    floors.forEach((floor) => {
      const row = el('tr');
      // 段 32-3: 「扉は手で付けたものだけ」。初めは置いてある網と同じ値(置いていなければ OFF)
      if (floor.manualOnly === undefined) floor.manualOnly = !!(floor.autoPaths && floor.autoPaths.manualOnly);
      const manualCell = el('td', 'text-center');
      const manualBox = el('input', 'form-check-input');
      manualBox.type = 'checkbox';
      // 色分けの画像のある階は、いつも手の扉(画像の印)だけ
      manualBox.checked = floor.manualOnly || !!floor.paint;
      manualBox.disabled = !!floor.paint;
      manualBox.setAttribute('aria-label', `${floor.label}: 扉は手で付けたものだけ`);
      manualCell.append(manualBox);
      // 段 33-4: 選んだ色分けの画像(ファイル名と、黒線の重なり)
      const paintCell = floor.paint
        ? el('td', 'fs-7 text-success', `${floor.paint.name}(${(floor.paint.ratio * 100).toFixed(1)}%)`)
        : el('td', 'fs-7 text-body-secondary', '—');
      const [text, cls] = placedText(floor);
      const placed = el('td', 'fs-7 ' + cls, text);
      const [paintedNow, paintedCls] = paintedText(floor);
      const paintedCell = el('td', 'fs-7 ' + paintedCls, paintedNow);
      const made = el('td', 'fs-7 text-body-secondary', '—');
      const linked = el('td', 'fs-7 text-body-secondary', '—');
      const islands = el('td', 'fs-7 text-body-secondary', '—');
      const time = el('td', 'fs-7 text-body-secondary', '—');
      const actions = el('td', 'text-nowrap');
      const make = el('button', 'btn btn-sm btn-outline-primary me-1', '作って見る');
      make.type = 'button';
      const look = el('button', 'btn btn-sm btn-outline-secondary me-1', '下見');
      look.type = 'button';
      look.disabled = true;
      const put = el('button', 'btn btn-sm btn-primary me-1', '置く');
      put.type = 'button';
      put.disabled = true;
      const clear = el('button', 'btn btn-sm btn-outline-secondary', '外す');
      clear.type = 'button';
      clear.disabled = !floor.autoPaths;
      actions.append(make, look, put, clear);
      row.append(el('td', 'fw-bold', floor.label), manualCell, paintCell, placed, paintedCell, made, linked, islands, time, actions);
      rowsBody.append(row);
      // チェックを変えたら、作った網は捨てて作り直してもらう(置いてある網の欄にも出す)
      manualBox.addEventListener('change', () => {
        floor.manualOnly = manualBox.checked;
        floor.built = null;
        made.textContent = '「作って見る」で作り直す';
        made.className = 'fs-7 text-warning-emphasis';
        look.disabled = true;
        put.disabled = true;
        putAllButton.disabled = !floors.some((f) => f.built);
        const [t, c] = placedText(floor);
        placed.textContent = t;
        placed.className = 'fs-7 ' + c;
      });

      const showBuilt = () => {
        const b = floor.built;
        const st = b.result.stats;
        // 色分けの画像で作った網の「扉」は画像の印の数(段 33-4)
        made.textContent = `点 ${st.points}・線 ${st.lines}・近道 ${st.shortcuts}・扉 ${b.paint ? (b.result.doorMarks || []).length : st.doors}`;
        made.className = 'fs-7';
        linked.textContent = `部屋 ${ratio(b.counts.rooms)}・階段と出入口 ${ratio(b.counts.transfers)}・道 ${ratio(b.counts.roads)}`;
        const roomShare = b.counts.rooms[1] ? b.counts.rooms[0] / b.counts.rooms[1] : 1;
        const transfersAll = b.counts.transfers[0] === b.counts.transfers[1];
        linked.className = 'fs-7 ' + (roomShare >= 0.9 && transfersAll ? '' : 'text-danger fw-bold');
        islands.textContent = islandsText(b.result);
        islands.className = 'fs-7 ' + (b.result.islands.length === 1 ? '' : 'text-warning-emphasis fw-bold');
        time.textContent = `${(st.ms / 1000).toFixed(1)} 秒`;
        look.disabled = false;
        put.disabled = false;
      };
      floor.build = async () => {
        made.textContent = '作っています…';
        // 「作っています」を描かせてから計算する
        await new Promise((resolve) => setTimeout(resolve, 30));
        try {
          await buildFloor(floor);
          showBuilt();
          drawPreview(floor);
        } catch (error) {
          made.textContent = error.message;
          made.className = 'fs-7 text-danger';
        }
      };
      floor.put = async () => {
        if (!floor.built) return;
        const b = floor.built;
        // 段 33-4: 扉が消える置き方は確かめる(画像なしで作った網・名前か接続 ID のある前の扉に近い扉が無い)
        const before = (doorsByFloor[floor.floor] || []).length;
        if (!b.paint && before && !window.confirm(`${floor.label} には扉が ${before} 本あります。色分けの画像なしで作った網を置くと、扉はすべて消えます。置きますか？`)) return;
        const lostNamed = b.doorInfo ? b.doorInfo.lost.filter((d) => d.name || d.transferGroupId) : [];
        if (lostNamed.length && !window.confirm(`${floor.label}: 名前か接続 ID のある扉 ${lostNamed.length} 本は、近くに扉が無いので消えます`
          + `(${lostNamed.slice(0, 5).map((d) => d.name || d.transferGroupId).join('・')})。置きますか？`)) return;
        try {
          const saved = await post({ floor: floor.floor, source: floor.imageUrl, inputsSig: b.sig, autoPaths: b.web, ...(b.doorList ? { doors: b.doorList } : {}) });
          floor.autoPaths = {
            at: saved.at, current: true, fresh: true, algo: auto.ALGO_VERSION, algoNow: auto.ALGO_VERSION, points: saved.points, lines: saved.lines, links: saved.links,
            manualOnly: b.manualOnly, paint: b.paint, doorSides: (b.web.doors || []).map((d) => [d[0], d[4], d[5]]),
          };
          // 置いた扉が、この階の扉の一覧になる(英語の名前は uuid で引くので、引き継いだ扉はそのまま)
          doorsByFloor[floor.floor] = (b.doorList || []).map((d) => Object.assign({ floor: String(floor.floor) }, d));
          renderDoorFloors();
          const [t, c] = placedText(floor);
          placed.textContent = t;
          placed.className = 'fs-7 ' + c;
          clear.disabled = false;
        } catch (error) {
          placed.textContent = error.message;
          placed.className = 'fs-7 text-danger';
          return;
        }
        // 段 35: 網と一緒に色分けと部屋の真ん中も作り直して置く(網は置けたので、塗りに失敗しても網はそのまま)
        paintedCell.textContent = '塗っています…';
        paintedCell.className = 'fs-7';
        try {
          await paintFloor(floor);
          const [pt, pc] = paintedText(floor);
          paintedCell.textContent = pt;
          paintedCell.className = 'fs-7 ' + pc;
        } catch (error) {
          paintedCell.textContent = '色分けを置けませんでした: ' + error.message;
          paintedCell.className = 'fs-7 text-danger';
        }
      };
      make.addEventListener('click', async () => {
        if (busy) return;
        busy = true;
        await floor.build();
        busy = false;
      });
      look.addEventListener('click', () => {
        drawPreview(floor);
        previewCard.scrollIntoView({ behavior: 'smooth', block: 'start' });
      });
      put.addEventListener('click', async () => {
        if (busy) return;
        busy = true;
        await floor.put();
        busy = false;
      });
      clear.addEventListener('click', async () => {
        if (busy || !window.confirm(`${floor.label} の通路の網を外しますか？(公開の地図の経路は、その階を道ノードで探します)`)) return;
        busy = true;
        try {
          await post({ floor: floor.floor, clearAutoPaths: true });
          floor.autoPaths = null;
          // 網を外すと、その階の扉も消える(段 33-2)
          delete doorsByFloor[floor.floor];
          renderDoorFloors();
          const [t, c] = placedText(floor);
          placed.textContent = t;
          placed.className = 'fs-7 ' + c;
          clear.disabled = true;
        } catch (error) {
          placed.textContent = error.message;
          placed.className = 'fs-7 text-danger';
        }
        busy = false;
      });
      // 描き直したとき(色分けの画像を選んだあとなど)も、作った網の数を出す
      if (floor.built) showBuilt();
    });
  }

  allButton.addEventListener('click', async () => {
    if (busy) return;
    busy = true;
    allButton.disabled = true;
    for (let i = 0; i < floors.length; i++) {
      statusEl.textContent = `${i + 1} / ${floors.length} 階目の網を作っています…`;
      await floors[i].build();
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    statusEl.textContent = 'すべての階の網を作りました(まだ置いていません)。下見を確かめてから「置く」を押してください。';
    allButton.disabled = false;
    putAllButton.disabled = !floors.some((f) => f.built);
    busy = false;
  });

  putAllButton.addEventListener('click', async () => {
    if (busy) return;
    const ready = floors.filter((f) => f.built);
    if (!ready.length || !window.confirm(`作った ${ready.length} 階の網を置きますか？(公開の経路が使います。色分けと部屋の真ん中も一緒に作り直します)`)) return;
    busy = true;
    putAllButton.disabled = true;
    for (let i = 0; i < ready.length; i++) {
      statusEl.textContent = `${i + 1} / ${ready.length} 階目の網を置いています…`;
      await ready[i].put();
    }
    statusEl.textContent = `${ready.length} 階の網と色分けを置きました。公開の地図を開き直すと出ます。`;
    putAllButton.disabled = false;
    busy = false;
  });

  [roadsToggle, areasToggle].forEach((toggle) => toggle.addEventListener('change', () => { if (shown) drawPreview(shown); }));

  /*
   * 色分けの画像を選ぶ(段 33-4。何枚でも)。大きさの同じ階の床の画像と黒線を比べ、いちばん重なる階に当てる(PAINT_MATCH_MIN 以上のときだけ)。
   * 当てた階の作った網は捨てる(作り直してもらう)
   */
  paintInput.addEventListener('change', async () => {
    const files = Array.from(paintInput.files || []);
    paintInput.value = '';
    if (!files.length || busy) return;
    busy = true;
    const notes = [];
    // この選択で当てた階。同じ選択の中では重なりの大きい画像を残し、前に選んだ画像は新しい方に替える(GIMP で直して選び直す)
    const thisTime = new Set();
    for (let i = 0; i < files.length; i++) {
      const file = files[i];
      statusEl.textContent = `${i + 1} / ${files.length} 枚目(${file.name})を床の画像と比べています…`;
      await new Promise((resolve) => setTimeout(resolve, 30));
      try {
        const pic = await filePixels(file);
        const kinds = auto.paintKinds(pic.data, pic.width, pic.height);
        // 合う階(ok)のうち、床の黒がいちばん覆われる階(cover)。壁の少ない階の画像は、壁の多い階とも ok になるため(5F の画像と 3F の床)
        let best = null;
        for (const floor of floors) {
          const base = await floorPixels(floor);
          if (base.width !== pic.width || base.height !== pic.height) continue;
          const cmp = auto.comparePaint(kinds, base.data, pic.width, pic.height);
          const better = !best || (cmp.ok !== best.cmp.ok ? cmp.ok : (cmp.ok ? cmp.cover > best.cmp.cover : cmp.ratio > best.cmp.ratio));
          if (better) best = { floor, cmp };
        }
        const held = best && best.cmp.ok ? best.floor.paint : null;
        const heldNow = held && thisTime.has(best.floor);
        if (heldNow && held.cover >= best.cmp.cover) {
          // この選択の中で、同じ階にもっと合う画像を選んである
          notes.push(`${file.name} は ${best.floor.label} に合いますが、${held.name} の方がよく合うので使いません`);
        } else if (best && best.cmp.ok) {
          if (heldNow) notes.push(`${held.name} は ${best.floor.label} から外しました(${file.name} の方がよく合う)`);
          else if (held) notes.push(`${best.floor.label} の画像を` + (held.name === file.name ? '選び直しました' : ` ${held.name} から替えました`));
          // 塗りの種類(段 35。歩かせない所は空白)も一緒に作っておく(置くと、この画像で色分けも塗る)
          best.floor.paint = { name: file.name, kinds, tags: auto.paintTagsFromSource(pic.data, pic.width, pic.height), ratio: best.cmp.ratio, cover: best.cmp.cover };
          best.floor.built = null;
          thisTime.add(best.floor);
          notes.push(`${file.name} → ${best.floor.label}`);
        } else {
          notes.push(`${file.name} は合う階がありません` + (best ? `(いちばん近い ${best.floor.label} で ${(best.cmp.ratio * 100).toFixed(1)}%)` : '(同じ大きさの床の画像がありません)'));
        }
      } catch (error) {
        notes.push(`${file.name} を読めませんでした`);
      }
    }
    render();
    paintClear.disabled = !floors.some((f) => f.paint);
    putAllButton.disabled = !floors.some((f) => f.built);
    statusEl.textContent = notes.join(' / ') + '。画像のある階は「作って見る」で作り直してください。';
    busy = false;
  });

  paintClear.addEventListener('click', () => {
    if (busy) return;
    floors.forEach((f) => {
      if (f.paint) f.built = null;
      delete f.paint;
    });
    render();
    paintClear.disabled = true;
    putAllButton.disabled = !floors.some((f) => f.built);
    statusEl.textContent = '色分けの画像を外しました(画像のあった階は作り直してください)。';
  });

  /* 扉の一覧(段 33-4)。置いてある扉の名前・英語の名前・接続 ID を直す */
  function renderDoorFloors() {
    const keep = doorFloorSelect.value;
    const ids = floors.map((f) => String(f.floor)).filter((id) => (doorsByFloor[id] || []).length);
    doorFloorSelect.replaceChildren();
    ids.forEach((id) => {
      const option = el('option', '', `${floorLabel(id)}(${doorsByFloor[id].length})`);
      option.value = id;
      doorFloorSelect.append(option);
    });
    if (!ids.length) doorFloorSelect.append(el('option', '', '扉はまだありません'));
    doorFloorSelect.disabled = !ids.length;
    if (ids.indexOf(keep) >= 0) doorFloorSelect.value = keep;
    renderDoorRows();
  }

  function renderDoorRows() {
    doorRows.replaceChildren();
    doorSave.disabled = true;
    const id = doorFloorSelect.value;
    const list = (doorsByFloor[id] || []).slice();
    const floor = floors.find((f) => String(f.floor) === id);
    const entranceNames = new Map(((floor && floor.seeds) || []).filter((s) => s.type === 'entrance').map((s) => [s.uuid, s.name]));
    // 種類の順 → 上から下(Web の y は上向き)→ 左から右
    list.sort((p, q) => DOOR_ORDER.indexOf(p.kind) - DOOR_ORDER.indexOf(q.kind) || doorCenter(q)[1] - doorCenter(p)[1] || doorCenter(p)[0] - doorCenter(q)[0]);
    list.forEach((d) => {
      const row = el('tr');
      row.dataset.uuid = d.uuid;
      const field = (key, value, label, max) => {
        const input = el('input', 'form-control form-control-sm');
        input.value = value || '';
        input.maxLength = max;
        input.dataset.key = key;
        input.dataset.orig = input.value;
        input.setAttribute('aria-label', `${DOOR_KIND[d.kind] || d.kind} ${doorCenter(d).join(', ')} の${label}`);
        // 名前と接続 ID は終わりの字まで見えないと、同じ扉どうしかを見比べられない(段 77-2)。入りきらない物は、重ねると全文が出る
        if (key !== 'nameEn') input.size = 34;
        input.title = input.value;
        input.addEventListener('input', () => { doorSave.disabled = false; input.title = input.value; });
        const cell = el('td');
        cell.append(input);
        return cell;
      };
      const origin = entranceNames.has(d.uuid) ? `出入口の地点「${entranceNames.get(d.uuid) || '名前なし'}」から` : '';
      row.append(
        el('td', 'fs-7 text-nowrap', DOOR_KIND[d.kind] || d.kind), el('td', 'fs-7 text-nowrap', doorCenter(d).join(', ')),
        field('name', d.name, '名前', 255), field('nameEn', doorNamesEn[d.uuid], '英語の名前', 80), field('transferGroupId', d.transferGroupId, '接続 ID', 64),
        el('td', 'fs-7 text-body-secondary', origin)
      );
      doorRows.append(row);
    });
  }

  /** 扉を直す(doorEdits)。直したら手元の一覧も同じにする */
  async function saveDoorEdits(edits) {
    await post({ doorEdits: edits });
    edits.forEach((e) => {
      const d = (doorsByFloor[e.floor] || []).find((x) => x.uuid === e.uuid);
      if (!d) return;
      if ('name' in e) d.name = e.name || null;
      if ('transferGroupId' in e) d.transferGroupId = e.transferGroupId || null;
      if ('nameEn' in e) {
        if (e.nameEn) doorNamesEn[e.uuid] = e.nameEn;
        else delete doorNamesEn[e.uuid];
      }
    });
  }

  doorFloorSelect.addEventListener('change', renderDoorRows);
  doorSave.addEventListener('click', async () => {
    if (busy) return;
    const floorId = doorFloorSelect.value;
    const edits = [];
    doorRows.querySelectorAll('tr').forEach((row) => {
      const edit = { floor: floorId, uuid: row.dataset.uuid };
      row.querySelectorAll('input[data-key]').forEach((input) => {
        if (input.value.trim() !== input.dataset.orig.trim()) edit[input.dataset.key] = input.value.trim();
      });
      if (Object.keys(edit).length > 2) edits.push(edit);
    });
    if (!edits.length) {
      doorStatus.textContent = '変えた扉がありません。';
      return;
    }
    busy = true;
    try {
      await saveDoorEdits(edits);
      doorStatus.textContent = `${edits.length} 本の扉を保存しました。`;
      doorStatus.className = 'fs-7 text-success';
      renderDoorFloors();
    } catch (error) {
      doorStatus.textContent = error.message;
      doorStatus.className = 'fs-7 text-danger';
    }
    busy = false;
  });

  /* 乗り継ぎの組の案(段 33-4)。外の扉の面している建物は、置いてある外の網の扉の両側の地点の名前で見る */
  let pairCandidates = [];
  pairButton.addEventListener('click', () => {
    const outside = floors.find((f) => String(f.floor) === 'outside');
    const outsideFacing = {};
    if (outside && outside.autoPaths) {
      const names = new Map((outside.seeds || []).map((s) => [s.uuid, s.name]));
      (outside.autoPaths.doorSides || []).forEach(([uuid, a, b]) => {
        outsideFacing[uuid] = [a, b].filter((x) => isId(x)).map((x) => names.get(x) || '').filter((x) => x !== '');
      });
    }
    const out = auto.suggestTransferPairs(doorsByFloor, { buildings, outsideFacing });
    pairCandidates = out.pairs;
    pairBox.hidden = false;
    pairNote.textContent = `1F と外で、すでに同じ接続 ID を持つ外へ出る扉 ${out.matched} 組`
      + (out.tolerance !== null ? `から位置を写して組みました(許すずれ ${out.tolerance.toFixed(1)})` : '(2 組より少ないので、1F の案は出せません)')
      + `。別棟は、外の図でその棟に面した外へ出る扉と、どちらも 1 つのときだけ組みます。案 ${out.pairs.length} 組。ほかは扉の一覧で接続 ID を手で入れてください。`;
    pairRows.replaceChildren();
    const describe = (floorId, uuid) => {
      const d = (doorsByFloor[floorId] || []).find((x) => x.uuid === uuid);
      return d ? `${floorLabel(floorId)} ${DOOR_KIND[d.kind] || d.kind}(${doorCenter(d).join(', ')})` + (d.name ? ` ${d.name}` : '') : uuid;
    };
    out.pairs.forEach((p, i) => {
      const row = el('tr');
      const box = el('input', 'form-check-input');
      box.type = 'checkbox';
      box.checked = true;
      box.dataset.index = String(i);
      box.setAttribute('aria-label', `案 ${i + 1} を採る`);
      const cell = el('td');
      cell.append(box);
      row.append(cell, el('td', 'fs-7', describe(p.floor, p.uuid)), el('td', 'fs-7', describe('outside', p.outside)),
        el('td', 'fs-7', PAIR_WHY[p.why] || p.why), el('td', 'fs-7', p.why === 'shape' ? String(p.d) : '—'));
      pairRows.append(row);
    });
    if (!out.pairs.length) {
      const row = el('tr');
      const cell = el('td', 'fs-7 text-body-secondary', '案はありません');
      cell.colSpan = 5;
      row.append(cell);
      pairRows.append(row);
    }
    pairSave.disabled = !out.pairs.length;
  });

  pairSave.addEventListener('click', async () => {
    if (busy) return;
    const chosen = Array.from(pairRows.querySelectorAll('input[type="checkbox"]')).filter((box) => box.checked).map((box) => pairCandidates[Number(box.dataset.index)]);
    if (!chosen.length) return;
    const edits = [];
    chosen.forEach((p) => {
      const group = newGroupId();
      edits.push({ floor: p.floor, uuid: p.uuid, transferGroupId: group }, { floor: 'outside', uuid: p.outside, transferGroupId: group });
    });
    busy = true;
    try {
      await saveDoorEdits(edits);
      doorStatus.textContent = `${chosen.length} 組に接続 ID を付けました。`;
      doorStatus.className = 'fs-7 text-success';
      pairBox.hidden = true;
      renderDoorFloors();
    } catch (error) {
      doorStatus.textContent = error.message;
      doorStatus.className = 'fs-7 text-danger';
    }
    busy = false;
  });

  fetch(root.dataset.src, { credentials: 'same-origin' })
    .then((response) => response.json())
    .then((data) => {
      if (!Array.isArray(data.floors)) throw new Error(data.error || '地図を読めませんでした');
      floors = data.floors.filter((f) => auto.AUTO_PATH_FLOORS.indexOf(String(f.floor)) >= 0);
      doorsByFloor = data.doors && typeof data.doors === 'object' ? data.doors : {};
      doorNamesEn = data.doorNamesEn && typeof data.doorNamesEn === 'object' ? data.doorNamesEn : {};
      buildings = Array.isArray(data.buildings) ? data.buildings : [];
      render();
      renderDoorFloors();
      statusEl.textContent = `${floors.length} 階(1〜5F・外全体図・別棟)`;
      allButton.disabled = floors.length === 0;
    })
    .catch((error) => {
      statusEl.textContent = error.message;
      statusEl.className = 'text-danger fs-7';
    });
}());
