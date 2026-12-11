/*
 * 取り込みの下見「変わるところ(1 件ずつ)」を、階と文字で絞る(2026-12-04、段 29-3。admin/map-sync.php)。
 *
 * - 行は `tr[data-km-details-row]`(data-floor に階の名前)。節は `[data-km-details-section]` と見出し `[data-km-details-heading]`
 * - 絞った結果、行が 1 つも無い節は見出しごと隠す。何件出しているかを `[data-km-details-status]` に書く
 * - CSP のため inline にしない。隠すのは hidden 属性(style 属性は書かない)
 *
 * node では DOM に触らず、純粋な部分(matches)だけを返す
 */
(function (root) {
  'use strict';

  /** 行を出すか。floor は空ならすべての階。text は大文字小文字と前後の空白を無視して、行の文字に含まれるか */
  function matches(rowFloor, rowText, floor, text) {
    if (floor && rowFloor !== floor) {
      return false;
    }
    const needle = String(text || '').trim().toLowerCase();
    return needle === '' || String(rowText || '').toLowerCase().indexOf(needle) !== -1;
  }

  if (typeof module === 'object' && module.exports) {
    module.exports = { matches: matches };
    return;
  }

  const doc = root.document;
  const card = doc && doc.querySelector('[data-km-sync-details]');
  if (!card) {
    return;
  }
  const floorSelect = card.querySelector('[data-km-details-floor]');
  const textInput = card.querySelector('[data-km-details-text]');
  const status = card.querySelector('[data-km-details-status]');
  const rows = Array.prototype.slice.call(card.querySelectorAll('tr[data-km-details-row]'));
  // 行の文字は 1 回だけ作る(数千行で入力のたびに読み直さない)
  const texts = rows.map(function (row) { return row.textContent.replace(/\s+/g, ' '); });

  function apply() {
    const floor = floorSelect ? floorSelect.value : '';
    const text = textInput ? textInput.value : '';
    let shown = 0;
    rows.forEach(function (row, i) {
      const ok = matches(row.getAttribute('data-floor') || '', texts[i], floor, text);
      row.hidden = !ok;
      if (ok) {
        shown++;
      }
    });
    card.querySelectorAll('[data-km-details-section]').forEach(function (section) {
      const any = section.querySelector('tr[data-km-details-row]:not([hidden])') !== null;
      section.hidden = !any;
      const heading = card.querySelector('[data-km-details-heading="' + section.getAttribute('data-km-details-section') + '"]');
      if (heading) {
        heading.hidden = !any;
      }
    });
    if (status) {
      status.textContent = shown === rows.length ? 'すべて ' + rows.length + ' 件' : rows.length + ' 件のうち ' + shown + ' 件';
    }
  }

  if (floorSelect) {
    floorSelect.addEventListener('change', apply);
  }
  if (textInput) {
    textInput.addEventListener('input', apply);
  }
  apply();
})(typeof window !== 'undefined' ? window : globalThis);
