/*
 * 訪問者の画面の「攻撃文の入った要求」(2026-12-05、利用者「${jndi: などを入れる UA の記録を Website で抽出できるように」)。
 *
 * 3 つの記録から、攻撃文が UA か URL に入った要求を拾って 1 つの表にし、CSV に書き出す。
 *   1. 攻撃文の記録(admin/api/visit-log.php?kind=attack)… nginx が**攻撃文の入った要求だけ**を書く(全部のページ・URL はクエリつき。
 *      nginx/km/attack-map.conf。2026-12-05 の配備から)。正確に決めるのは nginx の map で、ここでも同じ KINDS で種類を付け直す
 *   2. 訪問の記録(visitors.js がもう読んだもの)… 公開のページだけ・URL はクエリなし。1 と同じ要求は 1 にまとめる
 *   3. Cloudflare で止めた記録(admin/api/cloudflare-data.php?waf_page=1&attack=1)… サーバーまで届かなかった分。
 *      サーバーは候補をゆるく渡し、ここで KINDS に当たるものだけ残す
 *
 * **KINDS は nginx/km/attack-map.conf の 2 つの正規表現と同じ並び**(どちらかを直したら両方。check.php が見る)。
 * powershell は数えない(自分の PowerShell の台本が当たるため。危険の判定の ua-payload とは別)。
 *
 * 描くのは visitors.js の render() の最後(window.KmVisitorAttacks.render)。部品もそこから受け取る。
 * 読み込み(visitors.js の load)のたびに 1 度だけ拾い直し、位置が分かるたびの描き直しでは拾い直さない。
 * 文字はすべて textContent で入れる(攻撃文を HTML として読まない)。style 属性は使わない(CSP)。
 */
(() => {
  const ROWS = 200;

  /** 攻撃文の種類。ua は UA に、url は URL(パス・クエリ。% の形のままも見る)に当てる */
  const KINDS = [
    { id: 'jndi', label: '${(Log4Shell など)', ua: /\$\{/i, url: /\$\{|%24%7b/i },
    { id: 'shellshock', label: '() {(Shellshock)', ua: /\(\)\s*\{/i, url: /\(\)\s*\{|%28%29(%20|\+)*%7b/i },
    { id: 'script', label: '<script', ua: /<\s*script/i, url: /<\s*script|%3c(%20)*script/i },
    { id: 'union', label: 'union select', ua: /union(\s|\+|\/\*.*?\*\/)+(all(\s|\+)+)?select/i, url: /union(\+|%20|%09|\/\*.*?\*\/|%2f%2a.*?%2a%2f)+(all(\+|%20)+)?select/i },
    { id: 'traversal', label: '../', ua: /\.\.\//i, url: /\.\.\/|\.\.%2f|%2e%2e/i },
    { id: 'passwd', label: '/etc/passwd', ua: /\/etc\/passwd/i, url: /\/etc\/passwd|%2fetc%2fpasswd/i },
    { id: 'command', label: 'cmd.exe・wget/curl の URL', ua: /cmd\.exe|(wget|curl)(\s|\+)+https?:/i, url: /cmd\.exe|(wget|curl)(\+|%20)+https?/i },
  ];
  const SOURCE_LABEL = { attack: '攻撃文の記録', visit: '訪問の記録', waf: 'Cloudflare で止めた' };

  /** UA と URL に当たった種類(id の並び)。**純粋関数** */
  const kindsOf = (ua, url) => ({
    ua: KINDS.filter((k) => k.ua.test(ua || '')).map((k) => k.id),
    url: KINDS.filter((k) => k.url.test(url || '')).map((k) => k.id),
  });
  const labelOf = (ids) => ids.map((id) => KINDS.find((k) => k.id === id)?.label || id).join('・');

  /** 1 行 1 つの JSON を読む(形の合わない行は捨てる) */
  const parseLines = (text) => {
    const out = [];
    text.split('\n').forEach((line) => {
      if (!line.trim()) {
        return;
      }
      try {
        const v = JSON.parse(line);
        if (v && typeof v.ip === 'string') {
          out.push(v);
        }
      } catch {
        // 読めない行は捨てる
      }
    });
    return out;
  };

  /**
   * 3 つの記録を 1 つの形にそろえ、攻撃文のあるものだけを新しい順に。**純粋関数**(試験から呼ぶ)
   *   attackLines … 攻撃文の記録の行(t・ip・h・m・u・s・ua)
   *   visits      … 訪問の記録の行(t・ip・m・p・s・ua)
   *   waf         … Cloudflare で止めた記録(at・ip・country・asn・asnName・host・method・path・ua・action・description・rule)
   */
  const collect = (attackLines, visits, waf) => {
    const rows = [];
    const seen = new Set();
    const keyOf = (t, ip, ua) => `${t}\n${ip}\n${ua || ''}`;
    attackLines.forEach((a) => {
      const kinds = kindsOf(a.ua, a.u);
      seen.add(keyOf(a.t, a.ip, a.ua));
      rows.push({
        src: 'attack', at: Date.parse(a.t) || 0, time: a.t || '', ip: a.ip, host: a.h || '', method: a.m || '', url: a.u || '',
        status: String(a.s ?? ''), ua: a.ua || '', kinds, country: '', asn: '',
      });
    });
    visits.forEach((v) => {
      const kinds = kindsOf(v.ua, v.p);
      if ((kinds.ua.length === 0 && kinds.url.length === 0) || seen.has(keyOf(v.t, v.ip, v.ua))) {
        return;
      }
      rows.push({
        src: 'visit', at: Date.parse(v.t) || 0, time: v.t || '', ip: v.ip, host: '', method: v.m || '', url: v.p || '',
        status: String(v.s ?? ''), ua: v.ua || '', kinds, country: '', asn: '',
      });
    });
    waf.forEach((e) => {
      const kinds = kindsOf(e.ua, e.path);
      if (kinds.ua.length === 0 && kinds.url.length === 0) {
        return;
      }
      rows.push({
        src: 'waf', at: (Number(e.at) || 0) * 1000, time: e.at ? new Date(e.at * 1000).toISOString() : '', ip: e.ip,
        host: (e.host || '').replace(/:443$/, ''), method: e.method || '', url: e.path || '',
        status: [e.action, e.description || e.rule].filter((x) => x).join(' '), ua: e.ua || '', kinds,
        country: e.country || '', asn: [e.asn ? `AS${e.asn}` : '', e.asnName || ''].filter((x) => x).join(' '),
      });
    });
    return rows.sort((a, b) => b.at - a.at);
  };

  let state = { seq: -1, rows: [], notes: [], busy: false, error: '' };
  let latestCtx = null;

  const scan = async (ctx) => {
    const seq = ctx.loadSeq;
    state = { seq, rows: [], notes: [], busy: true, error: '' };
    const notes = [];
    let attackLines = [];
    try {
      const res = await fetch(`${ctx.root.dataset.src}?days=${encodeURIComponent(ctx.days)}&kind=attack`, { credentials: 'same-origin', cache: 'no-store' });
      if (!res.ok) {
        throw new Error(`HTTP ${res.status}`);
      }
      attackLines = parseLines(await res.text());
      if (res.headers.get('X-KM-Truncated') === '1') {
        notes.push('攻撃文の記録が多すぎるので古い方を切りました');
      }
    } catch (e) {
      notes.push(`攻撃文の記録を読めませんでした(${e.message})`);
    }
    let waf = [];
    const cf = window.KmVisitorCloudflare;
    if (cf?.fetchAll && cf.ready?.()) {
      try {
        waf = await cf.fetchAll(() => {}, true);
      } catch (e) {
        notes.push(`Cloudflare の記録を読めませんでした(${e.message})`);
      }
    }
    if (seq !== state.seq) {
      return;   // 読み込み直した(期間を変えたなど)。古い結果は捨てる
    }
    state = { seq, rows: collect(attackLines, ctx.visits, waf), notes, busy: false, error: '' };
    if (latestCtx) {
      draw(latestCtx);
    }
  };

  const filterSelect = () => document.getElementById('km-visitors-attack-where');
  const shownRows = () => {
    const where = filterSelect()?.value || 'all';
    return state.rows.filter((r) => where === 'all' || (where === 'ua' ? r.kinds.ua.length > 0 : r.kinds.url.length > 0));
  };

  // 表は折り返さずに横へ流す(visitors.js が text-nowrap を付ける)。長い URL と UA は切り、全部はマウスを載せたときに
  const CLIP = 90;
  const clipped = (cell, text) => {
    const s = text || '';
    const td = cell(s.length > CLIP ? `${s.slice(0, CLIP)}…` : s);
    td.title = s;
    return td;
  };

  const placeText = (ctx, r) => {
    const p = ctx.place(r.ip);
    if (p.code || p.label === 'LAN') {
      return p.label;
    }
    return r.country ? ctx.countryName(r.country) : p.label;
  };

  const draw = (ctx) => {
    const { cell, badge, fill, setText } = ctx;
    if (state.busy) {
      setText('attacksSub', '探しています…');
      return;
    }
    const rows = shownRows();
    const ua = rows.filter((r) => r.kinds.ua.length > 0).length;
    const url = rows.filter((r) => r.kinds.url.length > 0).length;
    const bySource = Object.keys(SOURCE_LABEL).map((s) => `${SOURCE_LABEL[s]} ${rows.filter((r) => r.src === s).length}`).join('・');
    setText('attacksSub', `${rows.length} 件(UA ${ua}・URL ${url})—— ${bySource}${state.notes.length ? ` —— ${state.notes.join('・')}` : ''}`);
    fill('attacks', rows.slice(0, ROWS).map((r) => {
      const tr = document.createElement('tr');
      const where = [];
      if (r.kinds.ua.length) {
        where.push(badge('UA', 'text-bg-light border'));
      }
      if (r.kinds.url.length) {
        where.push(badge('URL', 'text-bg-light border'));
      }
      tr.append(
        cell(r.at ? new Date(r.at).toLocaleString() : r.time, [], 'text-nowrap'),
        cell(SOURCE_LABEL[r.src] || r.src, [], 'text-nowrap'),
        cell(labelOf([...new Set([...r.kinds.ua, ...r.kinds.url])]), where, 'text-nowrap'),
        cell(r.ip, [], 'text-nowrap'),
        cell(placeText(ctx, r)),
        cell(r.status, [], 'text-nowrap'),
        clipped(cell, `${r.method && r.method !== 'GET' ? `${r.method} ` : ''}${r.host}${r.url}`),
        clipped(cell, r.ua),
      );
      return tr;
    }), state.seq < 0 ? '読み込み中…' : '攻撃文の入った要求はありません');
  };

  const exportCsv = () => {
    const ctx = latestCtx;
    if (!ctx) {
      return;
    }
    const header = ['時刻', '出どころ', '当たった所', '種類(UA)', '種類(URL)', 'IP', '場所', 'ISP・ASN', 'ホスト', 'メソッド', 'URL', '状態・処置', '端末(User-Agent)'];
    const rows = shownRows().map((r) => [
      r.time, SOURCE_LABEL[r.src] || r.src, [r.kinds.ua.length ? 'UA' : '', r.kinds.url.length ? 'URL' : ''].filter((x) => x).join('・'),
      labelOf(r.kinds.ua), labelOf(r.kinds.url), r.ip, placeText(ctx, r), r.asn || ctx.ispLabel(r.ip), r.host, r.method, r.url, r.status, r.ua,
    ]);
    ctx.csvDownload(`attack-requests-${ctx.stamp()}.csv`, [header, ...rows]);
  };

  const render = (ctx) => {
    latestCtx = ctx;
    const button = document.getElementById('km-visitors-export-attacks');
    if (button && !button.dataset.kmBound) {
      button.dataset.kmBound = '1';
      button.addEventListener('click', exportCsv);
      filterSelect()?.addEventListener('change', () => latestCtx && draw(latestCtx));
    }
    if (ctx.loadSeq !== state.seq) {
      scan(ctx);
    }
    draw(ctx);
  };

  window.KmVisitorAttacks = { KINDS, kindsOf, collect, parseLines, render };
})();
