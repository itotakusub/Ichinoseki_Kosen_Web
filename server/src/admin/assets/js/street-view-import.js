/*
 * ストリートビューの点をまとめて取り込む(2026-12-23、段階 2。admin/street-view.php の「まとめて取り込む」)。
 *
 * - この PC の scripts/street_view_3d.py が 3D から作った manifest.json と photos\ の写真を選ぶ
 * - 下見: 形・版・階・範囲・向き・写真があるかを見て、見取り図に橙の点で出す(**まだ何も送らない**)
 * - 「取り込む」を押すと、1 点ずつ admin/api/street-view-import.php へ送る(写真 1 枚 = 1 回。/admin/ の 12MB の中)
 * - 位置は CSSOM(element.style)で入れる(HTML の style 属性は CSP で使わない)
 *
 * node では DOM に触らず、純粋な部分(parseManifest)だけを返す(src/scripts/js/street-view-import.test.js)
 */
(function (root) {
  'use strict';

  const FORMAT = 'kosenmap-street-view-import';
  const VERSION = 1;
  /** lib/street-view-points.php の KM_STREET_VIEW_MAX_PER_FLOOR・KM_STREET_VIEW_LABEL_MAX と同じ */
  const MAX_POINTS = 300;
  const LABEL_MAX = 60;

  /**
   * manifest の中身を確かめる。戻りは {points, skipped, errors}。errors が空でないときは取り込めない。
   * points は [{index, label, x, y, heading, photo}](photo は選んだ写真の名前)、skipped は [{index, reason}]
   */
  function parseManifest(text, fileNames, floorId, width, height) {
    const out = { points: [], skipped: [], errors: [] };
    let data;
    try {
      data = JSON.parse(String(text));
    } catch (error) {
      out.errors.push('manifest.json を読めません(JSON ではありません)。');
      return out;
    }
    if (!data || typeof data !== 'object' || data.format !== FORMAT) {
      out.errors.push('manifest.json の形が違います(street_view_3d.py が作ったものを選んでください)。');
      return out;
    }
    if (data.version !== VERSION) {
      out.errors.push('manifest.json の版 ' + data.version + ' は読めません(読めるのは版 ' + VERSION + ')。');
      return out;
    }
    if (String(data.floor) !== String(floorId)) {
      out.errors.push('この manifest は ' + data.floor + ' の階の分です。上のタブでその階を開いてから選んでください。');
      return out;
    }
    const list = Array.isArray(data.points) ? data.points : [];
    if (list.length === 0) {
      out.errors.push('manifest.json に点がありません。');
      return out;
    }
    if (list.length > MAX_POINTS) {
      out.errors.push('点が ' + list.length + ' 個あります。1 つの階に置けるのは ' + MAX_POINTS + ' 個までです。');
      return out;
    }
    const names = new Map();
    (Array.isArray(fileNames) ? fileNames : []).forEach((name) => {
      names.set(String(name), String(name));
      if (!names.has(String(name).toLowerCase())) names.set(String(name).toLowerCase(), String(name));
    });
    list.forEach((item, index) => {
      const skip = (reason) => out.skipped.push({ index: index, reason: reason });
      if (!item || typeof item !== 'object') return skip('点の形が違う');
      const x = Number(item.x);
      const y = Number(item.y);
      if (!Number.isFinite(x) || !Number.isFinite(y) || x < 0 || y < 0 || x > width || y > height) {
        return skip('位置が階の図の外');
      }
      let heading = null;
      if (item.heading !== null && item.heading !== undefined && item.heading !== '') {
        heading = Number(item.heading);
        if (!Number.isFinite(heading) || heading < 0 || heading >= 360) return skip('向きが 0 以上 360 未満ではない');
      }
      const photoName = String(item.photo || '');
      const photo = photoName ? (names.get(photoName) || names.get(photoName.toLowerCase())) : undefined;
      if (!photo) return skip(photoName ? '写真 ' + photoName + ' が選ばれていない' : '写真の名前が無い');
      const label = String(item.label || '').replace(/[\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, LABEL_MAX);
      out.points.push({ index: index, label: label, x: Math.round(x * 100) / 100, y: Math.round(y * 100) / 100, heading: heading, photo: photo });
    });
    if (out.points.length === 0) out.errors.push('取り込める点がありません(下の「飛ばす点」を見てください)。');
    return out;
  }

  const api = { parseManifest: parseManifest, FORMAT: FORMAT, VERSION: VERSION };
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
    return;
  }
  root.KmStreetViewImport = api;

  const form = document.querySelector('[data-km-sv-import]');
  const box = document.querySelector('[data-km-sv-map]');
  if (!form || !box) return;
  const width = Number(box.dataset.coordWidth) || 0;
  const height = Number(box.dataset.coordHeight) || 0;
  const floorId = String(box.dataset.floorId || '');
  const manifestInput = form.querySelector('[data-km-sv-import-manifest]');
  const photosInput = form.querySelector('[data-km-sv-import-photos]');
  const mergeInput = form.querySelector('[data-km-sv-import-merge]');
  const startBtn = form.querySelector('[data-km-sv-import-start]');
  const summary = form.querySelector('[data-km-sv-import-summary]');
  const skippedList = form.querySelector('[data-km-sv-import-skipped]');
  const progress = form.querySelector('[data-km-sv-import-progress]');
  const csrf = document.querySelector('meta[name="km-csrf"]')?.content ?? '';
  let parsed = null;
  let files = new Map();
  let dots = [];
  let running = false;

  function setText(el, text) {
    if (el) el.textContent = text;
  }
  function clearDots() {
    dots.forEach((dot) => dot.remove());
    dots = [];
  }
  function showDots(points) {
    clearDots();
    points.forEach((point) => {
      const dot = document.createElement('span');
      dot.className = 'km-sv-dot km-sv-dot-import';
      dot.title = (point.label || '名前なし') + (point.heading === null ? '(向きなし)' : '(向き ' + point.heading + '°)');
      dot.style.left = (point.x / width * 100) + '%';
      dot.style.top = ((height - point.y) / height * 100) + '%';
      box.appendChild(dot);
      dots.push(dot);
    });
  }
  function renderSkipped(list) {
    if (!skippedList) return;
    skippedList.replaceChildren();
    list.slice(0, 50).forEach((item) => {
      const li = document.createElement('li');
      li.textContent = (item.index + 1) + ' 番目: ' + item.reason;
      skippedList.appendChild(li);
    });
    if (list.length > 50) {
      const li = document.createElement('li');
      li.textContent = 'ほか ' + (list.length - 50) + ' 件';
      skippedList.appendChild(li);
    }
    skippedList.hidden = list.length === 0;
  }

  async function preview() {
    parsed = null;
    startBtn.disabled = true;
    clearDots();
    renderSkipped([]);
    setText(progress, '');
    const manifestFile = manifestInput.files && manifestInput.files[0];
    files = new Map(Array.from(photosInput.files || []).map((file) => [file.name, file]));
    if (!manifestFile) {
      setText(summary, 'manifest.json と写真を選ぶと、ここに下見が出ます。');
      return;
    }
    const result = parseManifest(await manifestFile.text(), Array.from(files.keys()), floorId, width, height);
    renderSkipped(result.skipped);
    if (result.errors.length > 0) {
      setText(summary, result.errors.join(' '));
      return;
    }
    parsed = result;
    const noHeading = result.points.filter((p) => p.heading === null).length;
    setText(summary, '取り込める点 ' + result.points.length + ' 個(見取り図の橙の点)'
      + (result.skipped.length ? '・飛ばす点 ' + result.skipped.length + ' 個' : '')
      + (noHeading ? '・向きの無い点 ' + noHeading + ' 個(あとで「向きを決める」で決められます)' : '')
      + '。よければ「取り込む」を押してください。まだ何も送っていません。');
    showDots(result.points);
    startBtn.disabled = false;
  }

  async function sendOne(point) {
    const body = new FormData();
    body.append('floor', floorId);
    body.append('x', String(point.x));
    body.append('y', String(point.y));
    body.append('label', point.label);
    body.append('heading', point.heading === null ? '' : String(point.heading));
    body.append('merge', mergeInput && mergeInput.checked ? '1' : '0');
    body.append('photo', files.get(point.photo), point.photo);
    const response = await fetch('./api/street-view-import.php', {
      method: 'POST', credentials: 'same-origin', headers: { 'X-KM-CSRF': csrf }, body: body,
    });
    let json = null;
    try {
      json = await response.json();
    } catch (error) {
      json = null;
    }
    if (!response.ok || !json || !json.ok) throw new Error((json && json.error) || ('HTTP ' + response.status));
    return json;
  }

  async function run() {
    if (!parsed || running) return;
    running = true;
    startBtn.disabled = true;
    manifestInput.disabled = true;
    photosInput.disabled = true;
    const counts = { created: 0, merged: 0, duplicate: 0, failed: 0 };
    const failures = [];
    for (let i = 0; i < parsed.points.length; i++) {
      const point = parsed.points[i];
      setText(progress, '取り込んでいます… ' + (i + 1) + ' / ' + parsed.points.length);
      try {
        const done = await sendOne(point);
        if (done.duplicate) counts.duplicate++;
        else if (done.created) counts.created++;
        else counts.merged++;
        if (dots[i]) dots[i].classList.add('is-done');
      } catch (error) {
        counts.failed++;
        failures.push({ index: point.index, reason: String(error.message || error) });
        if (dots[i]) dots[i].classList.add('is-failed');
      }
    }
    running = false;
    renderSkipped(parsed.skipped.concat(failures));
    setText(progress, '終わりました: 新しく置いた点 ' + counts.created + '・近くの点へ写真を足した ' + counts.merged
      + '・同じ写真があって飛ばした ' + counts.duplicate + '・失敗 ' + counts.failed
      + '。ページを読み直すと一覧に出ます。');
    const reload = form.querySelector('[data-km-sv-import-reload]');
    if (reload) reload.hidden = false;
  }

  manifestInput.addEventListener('change', preview);
  photosInput.addEventListener('change', preview);
  startBtn.addEventListener('click', run);
  const reload = form.querySelector('[data-km-sv-import-reload]');
  if (reload) reload.addEventListener('click', () => window.location.reload());
  window.addEventListener('beforeunload', (event) => {
    if (running) {
      event.preventDefault();
      event.returnValue = '';
    }
  });
})(typeof window !== 'undefined' ? window : globalThis);
