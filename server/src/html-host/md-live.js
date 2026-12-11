/*
 * Markdown の記事の画面を、書き換わったら描き直す(段 22-2。2026-11-25。html.<本体>/_md/live-2.js。前の名前 live-1.js でも同じものを返す)。
 *
 * /code/(Website 版 VS Code)で書くと数秒で記事に入る。開いている画面はここで追いかける:
 *   - meta km-md-rev(ページを作ったときの印)と、そのページの印(data-rev-url = /_md/rev/<slug>/<パス>。段 22-3 でページごと)を見比べ、
 *     違えば同じページを取り直して中身だけ差し替える。data-rev-url の無い古いページは /_md/rev/<slug>(入口)
 *     (読んでいた場所は保つ)
 *   - 聞く間隔は、開いた直後と変わった直後の 2 分は 3 秒・それから 10 分までは 15 秒・そのあとは 60 秒
 *     (学校の網は 1 つの IP に大勢が並ぶので、使われていない画面はゆっくり聞く)。失敗が続けば延ばす(2 分まで)
 *   - タブを隠したら止め、戻ったらすぐ 1 回聞く。見られなくなった(403・404)ら止める
 * 問い合わせは同じオリジンだけ(CSP connect-src 'self')。本文はサーバーがエスケープして描いたもの
 */
(() => {
  'use strict';

  const FAST = 3000;
  const NORMAL = 15000;
  const SLOW = 60000;
  const MAX = 120000;

  /** 次に聞くまで(ミリ秒)。sinceChange は開いてから・変わってからの時間、failures は続けて失敗した数。**純粋関数** */
  const kmMdLiveDelay = (sinceChange, failures) => {
    const base = sinceChange < 2 * 60 * 1000 ? FAST : sinceChange < 10 * 60 * 1000 ? NORMAL : SLOW;
    if (failures <= 0) {
      return base;
    }
    return Math.min(MAX, Math.max(base, NORMAL) * 2 ** (Math.min(failures, 8) - 1));
  };

  if (typeof document === 'undefined') {
    // node の試験(src/scripts/js/md-publish.test.js)から読むとき
    if (typeof module !== 'undefined') {
      module.exports = { kmMdLiveDelay };
    }
    return;
  }

  const meta = document.querySelector('meta[name="km-md-rev"]');
  const slug = meta?.dataset.slug ?? '';
  if (!meta || !/^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$/.test(slug)) {
    return;
  }
  const revUrl = typeof meta.dataset.revUrl === 'string' && meta.dataset.revUrl.startsWith('/_md/rev/' + slug + '/') ? meta.dataset.revUrl : `/_md/rev/${slug}`;
  let rev = meta.content;
  let lastChange = Date.now();
  let failures = 0;
  let timer = 0;
  let busy = false;
  let stopped = false;

  const schedule = () => {
    clearTimeout(timer);
    if (stopped || document.hidden) {
      return;
    }
    timer = setTimeout(poll, kmMdLiveDelay(Date.now() - lastChange, failures));
  };

  /** 同じページを取り直して、中身(.km-md-page)・題・言葉だけを差し替える */
  async function refresh() {
    const response = await fetch(location.pathname + location.search, { cache: 'no-store', credentials: 'same-origin', redirect: 'error' });
    if (!response.ok) {
      throw new Error(`page ${response.status}`);
    }
    const doc = new DOMParser().parseFromString(await response.text(), 'text/html');
    const next = doc.querySelector('.km-md-page');
    const current = document.querySelector('.km-md-page');
    const nextRev = doc.querySelector('meta[name="km-md-rev"]')?.content;
    if (!next || !current || !nextRev) {
      throw new Error('page shape');
    }
    const y = window.scrollY;
    current.replaceWith(document.importNode(next, true));
    window.scrollTo(0, y);
    document.title = doc.title;
    document.documentElement.lang = doc.documentElement.lang || document.documentElement.lang;
    meta.content = nextRev;
    rev = nextRev;
  }

  async function poll() {
    if (busy || stopped || document.hidden) {
      return;
    }
    busy = true;
    try {
      const response = await fetch(revUrl, { cache: 'no-store', credentials: 'same-origin', headers: { Accept: 'application/json' } });
      if (response.status === 403 || response.status === 404) {
        // 消された・見られなくなった。開き直せば分かる
        stopped = true;
        return;
      }
      if (!response.ok) {
        throw new Error(`rev ${response.status}`);
      }
      const body = await response.json();
      if (typeof body?.rev === 'string' && body.rev !== rev) {
        await refresh();
        lastChange = Date.now();
      }
      failures = 0;
    } catch {
      failures++;
    } finally {
      busy = false;
      schedule();
    }
  }

  document.addEventListener('visibilitychange', () => {
    if (document.hidden) {
      clearTimeout(timer);
    } else {
      clearTimeout(timer);
      poll();
    }
  });
  schedule();
})();
