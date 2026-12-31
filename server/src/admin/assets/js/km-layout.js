/*
 * 管理画面の長いページと狭い画面の手当て(2026-12-19、段 53。調査の F012・F030・「説明の箱」)。
 *
 * ページ側は印を付けるだけで、ここが動かす。**欄を DOM から外さない**(隠れていてもフォームで送られる。値が消えない)。
 *
 *   table.km-table-cards            狭い画面で 1 行を 1 枚のカードにする。各欄の見出し(data-label)は表の見出しから写す
 *   data-km-more="20"               表や並びの先頭だけ出し、残りは「残り n 件を出す」(狭い画面は data-km-more-mobile)
 *   input[data-km-filter="#id"]     その中の行(tr・.form-check・[data-km-filter-item])を、打った文字で絞る
 *   details.km-fold                 折りたたみ。絞っている間は当たりのある組だけを開いて出し、消したら元の開き方に戻す
 *   [data-km-checked="#id"]         その中で選んだ(チェックした)数を出す
 *   .alert-info(長い説明)           狭い画面では 2 行と「くわしく」
 */
(() => {
  'use strict';

  const narrow = window.matchMedia('(max-width: 767.98px)');
  const LANG_CHANGED = window.KmI18n?.event ?? 'changed.km.lang';
  const t = (key, fallback) => {
    const value = window.KmI18n ? window.KmI18n.t(key) : null;
    return value && value !== key ? value : fallback;
  };

  // ---- 表のカード: 見出しを各欄に写す(行を後から足す表・言葉の切り替えにも追い付く)
  const labelCells = (table) => {
    const heads = Array.from(table.tHead?.rows[0]?.cells ?? []).map((cell) => cell.textContent.trim());
    Array.from(table.tBodies).forEach((body) => Array.from(body.rows).forEach((row) => {
      if (row.cells.length === 1 && row.cells[0].colSpan > 1) return;
      let at = 0;
      Array.from(row.cells).forEach((cell) => {
        const label = heads[at] ?? '';
        if (cell.dataset.label !== label) cell.dataset.label = label;
        // 「—」だけの欄は、カードでは場所を取るだけなので出さない
        cell.classList.toggle('km-card-none', cell.textContent.trim() === '—');
        at += cell.colSpan;
      });
    }));
  };
  document.querySelectorAll('table.km-table-cards').forEach((table) => {
    labelCells(table);
    new MutationObserver(() => labelCells(table)).observe(table, { childList: true, subtree: true, characterData: true });
  });

  // ---- 先頭だけ出す
  const itemsOf = (box) => (box.matches('table') ? Array.from(box.tBodies).flatMap((body) => Array.from(body.rows)) : Array.from(box.children));
  document.querySelectorAll('[data-km-more]').forEach((box) => {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'btn btn-outline-secondary btn-sm w-100 km-more-button';
    const host = box.closest('.table-responsive') ?? box;
    host.after(button);
    let all = false;
    const apply = () => {
      const items = itemsOf(box);
      const limit = Number((narrow.matches && box.dataset.kmMoreMobile) || box.dataset.kmMore);
      // 2・3 件のために押させない
      const hidden = all || items.length <= limit + 3 ? 0 : items.length - limit;
      items.forEach((item, i) => item.classList.toggle('km-more-hidden', hidden > 0 && i >= limit));
      button.hidden = hidden === 0;
      button.textContent = t('layout.more', '残り {n} 件を出す').replace('{n}', String(hidden));
    };
    const open = () => { all = true; apply(); };
    button.addEventListener('click', open);
    // 直している行・URL の # の行が隠れる側に在れば、初めから全部出す
    const wanted = window.location.hash.length > 1 ? document.getElementById(window.location.hash.slice(1)) : null;
    if ((wanted && box.contains(wanted) && wanted !== box) || box.querySelector('.table-active')) all = true;
    // 開いたあとに # のリンクで隠れた行へ飛んだときも、出してからそこへ送る(段 77-3。スケジュールの「地図に無い番号」)
    window.addEventListener('hashchange', () => {
      const row = window.location.hash.length > 1 ? document.getElementById(window.location.hash.slice(1)) : null;
      if (row && row !== box && box.contains(row) && row.classList.contains('km-more-hidden')) { open(); row.scrollIntoView(); }
    });
    apply();
    narrow.addEventListener('change', apply);
    document.addEventListener(LANG_CHANGED, apply);
    new MutationObserver(apply).observe(box.matches('table') ? box.tBodies[0] : box, { childList: true });
  });

  // ---- 絞り込み
  const normalize = (text) => text.normalize('NFKC').toLowerCase().replace(/\s+/g, ' ').trim();
  document.querySelectorAll('input[data-km-filter]').forEach((input) => {
    const root = document.querySelector(input.dataset.kmFilter);
    if (!root) return;
    const groups = Array.from(root.querySelectorAll('details.km-fold'));
    const wasOpen = new Map();
    const status = document.createElement('span');
    status.className = 'text-body-secondary fs-7';
    status.setAttribute('role', 'status');
    input.after(status);
    // 欄の値(読み・英語の名前など)も当てる
    const textOf = (item) => normalize(`${item.textContent} ${Array.from(item.querySelectorAll('input[type="text"]')).map((field) => field.value).join(' ')}`);
    const apply = () => {
      const words = normalize(input.value).split(' ').filter(Boolean);
      const on = words.length > 0;
      if (on && !root.classList.contains('km-filtering')) groups.forEach((group) => wasOpen.set(group, group.open));
      const items = Array.from(root.querySelectorAll('tbody > tr, .form-check, [data-km-filter-item]'));
      let hits = 0;
      items.forEach((item) => {
        const text = on ? textOf(item) : '';
        const hit = !on || words.every((word) => text.includes(word));
        item.classList.toggle('km-filter-hidden', !hit);
        if (hit) hits += 1;
      });
      groups.forEach((group) => {
        const own = items.some((item) => group.contains(item) && !item.classList.contains('km-filter-hidden'));
        group.classList.toggle('km-filter-hidden', on && !own);
        if (on) group.open = own;
        else if (wasOpen.has(group)) group.open = wasOpen.get(group);
      });
      root.classList.toggle('km-filtering', on);
      if (!on) wasOpen.clear();
      status.textContent = on ? t('layout.hits', '{n} 件').replace('{n}', String(hits)) : '';
    };
    input.addEventListener('input', apply);
    // 絞り込みの Enter で、外側のフォーム(印刷など)を送らない
    input.addEventListener('keydown', (event) => { if (event.key === 'Enter') event.preventDefault(); });
    if (input.value !== '') apply();
    // 絞り込みで隠れている行へ # のリンクで飛んだら、絞り込みを消してから送る(押しても何も起きなかった。段 77-3)
    window.addEventListener('hashchange', () => {
      const row = window.location.hash.length > 1 ? document.getElementById(window.location.hash.slice(1)) : null;
      if (row && root.contains(row) && row.classList.contains('km-filter-hidden')) { input.value = ''; apply(); row.scrollIntoView(); }
    });
  });
  // # で折りたたみの中へ飛んだら開く
  const openHash = () => {
    const wanted = window.location.hash.length > 1 ? document.getElementById(window.location.hash.slice(1)) : null;
    const fold = wanted?.closest('details.km-fold');
    if (fold && !fold.open) { fold.open = true; wanted.scrollIntoView(); }
  };
  window.addEventListener('hashchange', openHash);
  openHash();

  // ---- 選んだ数
  document.querySelectorAll('[data-km-checked]').forEach((label) => {
    const root = document.querySelector(label.dataset.kmChecked);
    if (!root) return;
    const apply = () => {
      const n = root.querySelectorAll('input[type="checkbox"]:checked').length;
      // 上限(data-km-checked-max)を超えたら、赤い札で知らせる(超えた分は黙って消えていた。段 77-2)
      const max = Number(label.dataset.kmCheckedMax) || 0;
      const tooMany = max > 0 && n > max;
      const text = tooMany ? t('layout.checkedMax', '{n} 個選択(1 回に {max} 個まで)') : t('layout.checked', '{n} 個選択');
      label.textContent = n > 0 ? text.replace('{n}', String(n)).replace('{max}', String(max)) : '';
      if (max > 0) {
        label.classList.toggle('text-bg-primary', !tooMany);
        label.classList.toggle('text-bg-danger', tooMany);
      }
    };
    root.addEventListener('change', apply);
    document.addEventListener(LANG_CHANGED, apply);
    apply();
  });

  // ---- 長い説明: 狭い画面では 2 行と「くわしく」(広い画面では何も変わらない。見た目は km-admin.css)
  document.querySelectorAll('.app-content .alert.alert-info').forEach((alert) => {
    // 操作のある箱・自分で折りたたむ箱は触らない
    if (alert.querySelector('details, form, button:not(.btn-close), input') || alert.textContent.trim().length < 70) return;
    let body = alert.matches('.d-flex') ? alert.querySelector(':scope > div') : null;
    if (!body) {
      body = document.createElement('div');
      body.append(...Array.from(alert.childNodes).filter((node) => !(node instanceof HTMLElement && node.matches('.btn-close'))));
      alert.prepend(body);
    }
    const holder = document.createElement('div');
    holder.className = 'km-clamp';
    body.before(holder);
    holder.append(body);
    body.classList.add('km-clamp-body');
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'btn btn-link btn-sm p-0 km-clamp-button';
    const apply = (open) => {
      holder.classList.toggle('km-clamp-open', open);
      button.setAttribute('aria-expanded', String(open));
      button.dataset.i18n = open ? 'layout.less' : 'layout.details';
      button.textContent = open ? t('layout.less', 'たたむ') : t('layout.details', 'くわしく');
    };
    button.addEventListener('click', () => apply(!holder.classList.contains('km-clamp-open')));
    holder.append(button);
    apply(false);
  });
})();
