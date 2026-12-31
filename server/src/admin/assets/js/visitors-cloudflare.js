/*
 * 訪問者の画面の Cloudflare のカード(2026-11-08。admin/visitors.php)。
 *
 * admin/api/cloudflare-data.php が渡す 2 つ(取り込むのはホストの cron。lib/cloudflare-analytics.php):
 *   - WAF で止めた記録 … **サーバーまで届かない**ので訪問者の記録には無い分。同じ IP の訪問(記録)と判定を横に並べる
 *   - 時間ごとの通信量 … 日ごとにまとめ、「サーバーに届いた訪問」(記録)と並べる
 *
 * 描くのは visitors.js の render() の最後(window.KmVisitorCloudflare.render)。部品(cell・badge・fill など)もそこから受け取る。
 * 文字はすべて textContent で入れる(パス・端末名を HTML として読まない)。style 属性は使わない(CSP)。
 */
(() => {
  const WAF_ROWS = 100;
  let data = null;
  let error = '';
  // 書き出しのボタンは 1 度だけ結ぶので、いちばん新しい描画の中身をここに置く
  let latest = { visitsByIp: new Map(), ctx: null };

  const p2 = (n) => String(n).padStart(2, '0');
  const dayOf = (epoch) => {
    const d = new Date(epoch * 1000);
    return `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}`;
  };
  const bytes = (n) => {
    if (!Number.isFinite(n) || n <= 0) {
      return '0';
    }
    const units = ['B', 'KB', 'MB', 'GB', 'TB'];
    const i = Math.min(units.length - 1, Math.floor(Math.log(n) / Math.log(1000)));
    return `${(n / 1000 ** i).toFixed(i === 0 ? 0 : 1)} ${units[i]}`;
  };
  const percent = (a, b) => (b > 0 ? `${Math.round((a / b) * 100)}%` : '—');

  const load = async (root, days) => {
    const src = root.dataset.cloudflareSrc;
    if (!src) {
      return;
    }
    try {
      const res = await fetch(`${src}?days=${encodeURIComponent(days)}`, { credentials: 'same-origin', cache: 'no-store' });
      if (!res.ok) {
        throw new Error(`HTTP ${res.status}`);
      }
      data = await res.json();
      error = '';
    } catch (e) {
      data = null;
      error = e.message;
    }
  };

  const render = (ctx) => {
    const { visits, judged, geo, countryName, cell, badge, row, fill, setText, setStatus, LEVEL_LABEL, LEVEL_BADGE, LEVEL_CLASS } = ctx;

    // 取り込みの様子
    const state = data?.state || {};
    const notes = [];
    let bad = false;
    if (error) {
      bad = true;
      notes.push(`読み込めませんでした(${error})`);
    } else if (!data?.configured) {
      notes.push('まだ取り込んでいません(ホストに cloudflare.local.conf を置き、cron を版 14 にする。docs/17 §6)');
    } else {
      if (state.last_success?._at) {
        notes.push(`最後に取り込んだ: ${new Date(state.last_success._at * 1000).toLocaleString()}`);
      }
      if (state.last_error?._at && (!state.last_success?._at || state.last_error._at > state.last_success._at)) {
        bad = true;
        notes.push(`★ 取り込みに失敗: ${state.last_error.message || ''}(${new Date(state.last_error._at * 1000).toLocaleString()})`);
      }
      if (state.settings?.note) {
        notes.push(state.settings.note);
      }
    }
    setStatus('cfStatus', notes.join(' —— '), bad);

    const waf = Array.isArray(data?.waf) ? data.waf : [];
    const traffic = Array.isArray(data?.traffic) ? data.traffic : [];

    // 同じ IP の訪問(サーバーまで届いた分)
    const visitsByIp = new Map();
    visits.forEach((v) => visitsByIp.set(v.ip, (visitsByIp.get(v.ip) || 0) + 1));
    latest = { visitsByIp, ctx };
    const visitsByDay = new Map();
    visits.forEach((v) => {
      const day = (v.t || '').slice(0, 10);
      visitsByDay.set(day, (visitsByDay.get(day) || 0) + 1);
    });

    // 日別(Cloudflare 全体と、サーバーに届いた訪問)
    const days = new Map();
    traffic.forEach((h) => {
      const day = dayOf(h.hour);
      const d = days.get(day) || { requests: 0, cached: 0, bytes: 0, threats: 0, pageViews: 0, waf: 0 };
      d.requests += h.requests;
      d.cached += h.cachedRequests;
      d.bytes += h.bytes;
      d.threats += h.threats;
      d.pageViews += h.pageViews;
      days.set(day, d);
    });
    // 止めた数は DB で全部を数えた時間ごとの数(wafHours)で。古い口の答えなら、渡された一覧で数える
    const wafHours = Array.isArray(data?.wafHours) ? data.wafHours : waf.map((e) => ({ hour: e.at, n: 1 }));
    wafHours.forEach((h) => {
      const day = dayOf(h.hour);
      const d = days.get(day) || { requests: 0, cached: 0, bytes: 0, threats: 0, pageViews: 0, waf: 0 };
      d.waf += Number(h.n) || 0;
      days.set(day, d);
    });
    fill('cfByDay', [...days.entries()].sort((a, b) => b[0].localeCompare(a[0])).map(([day, d]) => row([
      day, String(d.requests), percent(d.cached, d.requests), bytes(d.bytes), String(d.threats), String(d.waf), String(visitsByDay.get(day) || 0),
    ])), data?.configured ? '記録がありません' : 'まだ取り込んでいません');

    // 止めた国(上位)。地図の国名と同じ書き方
    // DB で全部を数えた国ごとの数(wafCountries)。古い口の答えなら、渡された一覧で数える
    const byCountry = new Map();
    if (Array.isArray(data?.wafCountries)) {
      data.wafCountries.forEach((c) => byCountry.set(c.country || '?', { n: Number(c.n) || 0, ips: Number(c.ips) || 0 }));
    } else {
      const ipsOf = new Map();
      waf.forEach((e) => {
        const key = e.country || '?';
        const d = byCountry.get(key) || { n: 0, ips: 0 };
        d.n += 1;
        byCountry.set(key, d);
        ipsOf.set(key, (ipsOf.get(key) || new Set()).add(e.ip));
      });
      ipsOf.forEach((set, key) => { byCountry.get(key).ips = set.size; });
    }
    fill('cfByCountry', [...byCountry.entries()].sort((a, b) => b[1].n - a[1].n).slice(0, 30)
      .map(([code, d]) => row([code === '?' ? '不明' : countryName(code), String(d.n), String(d.ips)])), '止めた記録はありません');

    // 止めた記録(新しい順)。同じ IP の訪問と判定を並べる
    const total = Number(data?.wafTotal) || waf.length;
    setText('cfWaf', String(total));
    setText('cfWafSub', `IP ${Number(data?.wafIps) || new Set(waf.map((e) => e.ip)).size}・国 ${byCountry.size}`);
    setText('cfWafListSub', `${Math.min(WAF_ROWS, waf.length)} / ${total} 件`);
    fill('cfWafList', waf.slice(0, WAF_ROWS).map((e) => {
      const tr = document.createElement('tr');
      const seen = visitsByIp.get(e.ip) || 0;
      const judge = judged.ips.get(e.ip);
      const g = geo.get(e.ip);
      const placeText = [e.country ? countryName(e.country) : '不明', g && g.src !== 'cloudflare' ? [g.region, g.city].filter((x) => x).join(' / ') : '']
        .filter((x) => x).join(' / ');
      tr.append(
        cell(new Date(e.at * 1000).toLocaleString(), [], 'text-nowrap'),
        cell(e.ip),
        cell(placeText),
        cell([e.asn ? `AS${e.asn}` : '', e.asnName].filter((x) => x).join(' ')),
        cell(`${e.method && e.method !== 'GET' ? `${e.method} ` : ''}${(e.host || '').replace(/:443$/, '')}${e.path}`),
        cell(e.description || e.rule || e.source || ''),
        cell(seen ? String(seen) : '—', [], 'text-end'),
        cell(judge?.score ? String(judge.score) : '', judge?.level ? [badge(LEVEL_LABEL[judge.level], LEVEL_BADGE[judge.level])] : [], 'text-nowrap'),
      );
      // サーバーにも届いていた IP(止める前・日本からの別の回線など)は色で見分ける
      if (seen > 0) {
        tr.className = LEVEL_CLASS[judge?.level] || 'table-info';
      }
      tr.title = e.ua || '';
      return tr;
    }), data?.configured ? '止めた記録はありません' : 'まだ取り込んでいません');

    // 書き出し(調べもの用。いま読んでいる期間の全部。画面の一覧は 5000 件までなので、続きを 5000 件ずつ読み直す。2026-11-30)
    const button = document.getElementById('km-visitors-export-waf');
    if (button && !button.dataset.kmBound) {
      button.dataset.kmBound = '1';
      button.addEventListener('click', () => exportAll(button));
    }
  };

  // 期間の WAF の記録を全部読む。since は画面の答えのものを使い続ける(読むうちに期間がずれないように)。
  // attack なら、UA かパスに攻撃文の候補がある行だけ(2026-12-05。assets/js/visitors-attacks.js が使う)
  const fetchAll = async (onProgress, attack = false) => {
    const root = document.getElementById('km-visitors');
    const src = root?.dataset.cloudflareSrc;
    if (!src || !Number.isFinite(Number(data?.since))) {
      // 古い口の答え(since が無い)なら、画面の一覧のまま
      return Array.isArray(data?.waf) ? data.waf : [];
    }
    const all = [];
    let cursor = '';
    for (;;) {
      const query = `waf_page=1&since=${encodeURIComponent(data.since)}${attack ? '&attack=1' : ''}${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`;
      const res = await fetch(`${src}?${query}`, { credentials: 'same-origin', cache: 'no-store' });
      if (!res.ok) {
        throw new Error(`HTTP ${res.status}`);
      }
      const page = await res.json();
      if (!Array.isArray(page?.waf)) {
        throw new Error('答えの形が違います');
      }
      all.push(...page.waf);
      onProgress(all.length);
      if (!page.next || page.waf.length === 0) {
        return all;
      }
      cursor = page.next;
    }
  };

  const exportAll = async (button) => {
    if (button.disabled || !latest.ctx) {
      return;
    }
    const label = button.querySelector('span');
    const original = label?.textContent || '';
    const total = Number(data?.wafTotal) || 0;
    button.disabled = true;
    try {
      const list = await fetchAll((n) => {
        if (label) {
          label.textContent = `読み込み中… ${n}${total ? ` / ${total}` : ''} 件`;
        }
      });
      const header = ['時刻', 'Ray ID', '動作', 'ルール', '仕組み', 'IP', '国', 'ASN', 'ASN の名前', 'ホスト', 'メソッド', 'パス', '端末(User-Agent)', 'この IP の訪問(記録)'];
      const rows = list.map((e) => [
        new Date(e.at * 1000).toISOString(), e.ray, e.action, e.description || e.rule, e.source, e.ip, e.country,
        e.asn ? `AS${e.asn}` : '', e.asnName, e.host, e.method, e.path, e.ua, latest.visitsByIp.get(e.ip) || 0,
      ]);
      latest.ctx.csvDownload(`cloudflare-waf-${latest.ctx.stamp()}.csv`, [header, ...rows]);
    } catch (e) {
      latest.ctx.setStatus('cfStatus', `止めた記録を書き出せませんでした(${e.message})`, true);
    } finally {
      if (label) {
        label.textContent = original;
      }
      button.disabled = false;
    }
  };

  // 取り込みの済んだ答えがあるか(攻撃文の抽出が、WAF を読めるかを知るため)
  const ready = () => Boolean(data?.configured);
  window.KmVisitorCloudflare = { load, render, fetchAll, ready };
})();
