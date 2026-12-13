/*!
 * KosenMap Admin — メニューの検索(Ctrl+K / ⌘K)
 *
 * 2026-12-11、段 37-5 の A2(受け取った UI 改善案の「管理 A2」)。サイドバーの上の欄で、管理画面のページを名前で探して開く。
 *   - 一覧は _inc/partials/sidebar.php が data-km-menu-items に JSON で置く(サイドバーの $groups から作る。二重に持たない)
 *   - 引く言葉: 日本語名・英語名(KM_I18N.en の side.*)・組の名前・別名(sidebar.php の $menuAliases)。
 *     大文字と小文字・全角と半角・カタカナとひらがなは同じに扱う。空白で区切ると全部を含むものだけ
 *   - 欄が空のときは最近開いた 5 件(localStorage。使えなくても動く)
 *   - Ctrl+K(Mac は ⌘K)でどこからでも欄へ。サイドバーが閉じていれば開く。↑↓ で選び Enter で開く・Esc で閉じる
 *   - **管理画面の CSP**(script-src は 'self' と nonce だけ)に合わせて、インラインの script も style 属性も使わない
 *
 * 純粋な部分(normalize・search・pushRecent)は node から読める(src/scripts/js/menu-search.test.js)。
 */
(function (root) {
  'use strict';

  const RECENT_KEY = 'kmadmin-menu-recent';
  const RECENT_MAX = 5;
  const RESULT_MAX = 8;

  /** 比べるための形: NFKC(全角 → 半角)・小文字・カタカナ → ひらがな・空白を詰める */
  function normalize(text) {
    return String(text == null ? '' : text)
      .normalize('NFKC')
      .toLowerCase()
      .replace(/[\u30a1-\u30f6]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) - 0x60))
      .replace(/\s+/g, ' ')
      .trim();
  }

  /**
   * 1 項目の当たり方。0 = 当たらない。名前の頭に当たるものを上に、別名や組の名前だけで当たるものを下に。
   * @param {{label:string, en?:string, groupLabel?:string, groupEn?:string, aliases?:string[]}} item
   */
  function score(item, query) {
    const words = normalize(query).split(' ').filter(Boolean);
    if (words.length === 0) return 0;
    const names = [normalize(item.label), normalize(item.en || '')].filter(Boolean);
    const extra = [normalize(item.groupLabel || ''), normalize(item.groupEn || '')]
      .concat((item.aliases || []).map(normalize))
      .filter(Boolean);
    let total = 0;
    for (const word of words) {
      let best = 0;
      for (const name of names) {
        if (name.startsWith(word)) best = Math.max(best, 30);
        else if (name.split(/[ ・()()、/&]/).some((part) => part.startsWith(word))) best = Math.max(best, 20);
        else if (name.includes(word)) best = Math.max(best, 10);
      }
      for (const text of extra) {
        if (text === word) best = Math.max(best, 8);
        else if (text.includes(word)) best = Math.max(best, 4);
      }
      if (best === 0) return 0; // 言葉は全部当たらないといけない
      total += best;
    }
    return total;
  }

  /** 当たる項目を、当たり方の強い順に(同じなら元の並び = サイドバーの順) */
  function search(items, query, max) {
    const limit = max || RESULT_MAX;
    return items
      .map((item, index) => ({ item, index, s: score(item, query) }))
      .filter((row) => row.s > 0)
      .sort((a, b) => b.s - a.s || a.index - b.index)
      .slice(0, limit)
      .map((row) => row.item);
  }

  /** 最近開いたものの並び(新しいものが先・重ねない・max 件まで) */
  function pushRecent(list, id, max) {
    const limit = max || RECENT_MAX;
    const out = [id].concat((Array.isArray(list) ? list : []).filter((x) => typeof x === 'string' && x !== id));
    return out.slice(0, limit);
  }

  const api = { normalize, score, search, pushRecent, RECENT_MAX, RESULT_MAX };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
    return;
  }
  root.KmMenuSearch = api;

  // ---- ここから画面 ----

  const readRecent = () => {
    try {
      const raw = JSON.parse(localStorage.getItem(RECENT_KEY) || '[]');
      return Array.isArray(raw) ? raw.filter((x) => typeof x === 'string') : [];
    } catch {
      return [];
    }
  };
  const writeRecent = (list) => {
    try {
      localStorage.setItem(RECENT_KEY, JSON.stringify(list));
    } catch {
      // 保存できなくても検索は動かす
    }
  };

  const tr = (key, fallback) => {
    const lang = root.KmI18n ? root.KmI18n.current : 'ja';
    const dict = (root.KM_I18N || {})[lang] || {};
    return Object.prototype.hasOwnProperty.call(dict, key) ? dict[key] : fallback;
  };
  const en = (key) => {
    const dict = (root.KM_I18N || {}).en || {};
    return key && Object.prototype.hasOwnProperty.call(dict, key) ? dict[key] : '';
  };

  function attach(box) {
    let items;
    try {
      items = JSON.parse(box.dataset.kmMenuItems || '[]');
    } catch {
      return;
    }
    if (!Array.isArray(items) || items.length === 0) return;
    items.forEach((item) => {
      item.en = en(item.key);
      item.groupEn = en(item.groupKey);
    });
    const byId = new Map(items.map((item) => [item.id, item]));

    const input = box.querySelector('input');
    const list = box.querySelector('[role="listbox"]');
    const head = box.querySelector('[data-km-menu-search-head]');
    if (!input || !list || !head) return;

    // 開いたページを最近の先頭へ(ダッシュボードも含む)。今のページは **URL で**見分ける
    // (受け箱の画面はサイドバーでは「アプリの配布」の所属 = nav が downloads なので、nav の名前だけだと受け箱自身が「最近」に出た)
    const file = String(root.location.pathname).split('/').pop() || 'index.php';
    const byHref = items.find((item) => item.href === './' + file);
    const current = byHref ? byHref.id : (box.dataset.kmMenuCurrent || '');
    if (byId.has(current)) writeRecent(pushRecent(readRecent(), current));

    let shown = [];
    let active = -1;

    const close = () => {
      list.hidden = true;
      head.hidden = true;
      list.replaceChildren();
      shown = [];
      active = -1;
      input.setAttribute('aria-expanded', 'false');
      input.removeAttribute('aria-activedescendant');
    };

    const setActive = (index) => {
      active = shown.length === 0 ? -1 : (index + shown.length) % shown.length;
      list.querySelectorAll('[role="option"]').forEach((el, i) => {
        const on = i === active;
        el.classList.toggle('active', on);
        el.setAttribute('aria-selected', on ? 'true' : 'false');
        if (on) {
          input.setAttribute('aria-activedescendant', el.id);
          el.scrollIntoView({ block: 'nearest' });
        }
      });
    };

    const label = (item) => tr(item.key, item.label);
    const groupLabel = (item) => (item.groupKey ? tr(item.groupKey, item.groupLabel) : '');

    const render = () => {
      const query = input.value;
      const recentMode = normalize(query) === '';
      shown = recentMode
        ? readRecent().filter((id) => id !== current && byId.has(id)).map((id) => byId.get(id)).slice(0, RECENT_MAX)
        : search(items, query);
      list.replaceChildren();
      if (recentMode && shown.length === 0) {
        close();
        return;
      }
      head.textContent = recentMode ? tr('side.searchRecent', '最近開いた') : (shown.length === 0 ? tr('side.searchEmpty', '見つかりません') : '');
      head.hidden = head.textContent === '';
      shown.forEach((item, i) => {
        const li = document.createElement('li');
        li.id = 'km-menu-search-opt-' + i;
        li.setAttribute('role', 'option');
        li.setAttribute('aria-selected', 'false');
        li.dataset.href = item.href;
        li.dataset.id = item.id;
        const icon = document.createElement('i');
        icon.className = 'bi ' + (item.icon || 'bi-circle') + ' km-menu-search-icon';
        icon.setAttribute('aria-hidden', 'true');
        const name = document.createElement('span');
        name.className = 'km-menu-search-name';
        name.textContent = label(item);
        li.append(icon, name);
        const group = groupLabel(item);
        if (group) {
          const g = document.createElement('span');
          g.className = 'km-menu-search-group';
          g.textContent = group;
          li.append(g);
        }
        list.append(li);
      });
      list.hidden = shown.length === 0;
      input.setAttribute('aria-expanded', shown.length > 0 ? 'true' : 'false');
      setActive(recentMode ? -1 : 0);
    };

    const go = (item) => {
      if (!item) return;
      writeRecent(pushRecent(readRecent(), item.id));
      root.location.href = item.href;
    };

    input.addEventListener('input', render);
    input.addEventListener('focus', render);
    input.addEventListener('keydown', (event) => {
      if (event.key === 'ArrowDown') {
        event.preventDefault();
        if (list.hidden) render();
        setActive(active + 1);
      } else if (event.key === 'ArrowUp') {
        event.preventDefault();
        setActive(active - 1);
      } else if (event.key === 'Enter') {
        if (shown.length > 0) {
          event.preventDefault();
          go(shown[active >= 0 ? active : 0]);
        }
      } else if (event.key === 'Escape') {
        event.preventDefault();
        if (input.value !== '') {
          input.value = '';
          render();
        } else {
          close();
          input.blur();
        }
      }
    });
    // 押した瞬間に欄から焦点が外れて一覧が閉じないよう、mousedown で受ける
    list.addEventListener('mousedown', (event) => {
      const option = event.target instanceof Element ? event.target.closest('[role="option"]') : null;
      if (!option) return;
      event.preventDefault();
      go(byId.get(option.dataset.id));
    });
    input.addEventListener('blur', () => root.setTimeout(close, 100));
    // 言葉を切り替えたら、出ている一覧も訳し直す
    document.addEventListener(root.KmI18n ? root.KmI18n.event : 'changed.km.lang', () => {
      if (!list.hidden) render();
    });

    // Ctrl+K / ⌘K。サイドバーが閉じていれば開いてから欄へ
    document.addEventListener('keydown', (event) => {
      if (event.defaultPrevented || event.altKey || event.shiftKey) return;
      if (!(event.ctrlKey || event.metaKey) || String(event.key).toLowerCase() !== 'k') return;
      event.preventDefault();
      const body = document.body;
      const mobile = root.innerWidth <= 992;
      const closed = mobile ? !body.classList.contains('sidebar-open') : body.classList.contains('sidebar-collapse');
      if (closed) {
        const toggle = document.querySelector('[data-lte-toggle="sidebar"]');
        if (toggle) toggle.click();
      }
      root.setTimeout(() => {
        input.focus();
        input.select();
      }, closed ? 50 : 0);
    });

    box.hidden = false;
  }

  const boot = () => document.querySelectorAll('[data-km-menu-search]').forEach(attach);
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
})(typeof globalThis !== 'undefined' ? globalThis : this);
