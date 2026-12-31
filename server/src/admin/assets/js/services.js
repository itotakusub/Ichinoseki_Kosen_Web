/*!
 * KosenMap Admin — 監視対象サービスの定義とカード生成
 *
 * エンドポイントはここ 1 箇所にまとめてある。実疎通を実装するフェーズでは
 * この配列に status を書き戻すだけで画面が追随する。
 *
 * 注意: ブラウザから各サービスを直接 fetch すると、自己署名証明書と CORS で必ず失敗する。
 * 実際の死活監視は PHP 側(api/health-check.php)がサーバー間通信で行う。
 *
 * 2026-11-02: phpMyAdmin と Soketi を外し、サービス監視の画面はタスクマネージャーの「サービス」へまとめた。
 */
(() => {
  'use strict';

  /*
   * ホスト名は **PHP が window.KM_SITE_HOST に入れて渡す**(出所は APP_URL =
   * lib/site.php)。ここに直書きしていると、VPS + 独自ドメインへ移したときに
   * この画面のリンクだけが古い宛先を指し続ける。
   * 未定義のときだけ従来の値へ落として、単体で開いても壊れないようにする。
   */
  const HOST = window.KM_SITE_HOST || '192.168.3.29';

  /*
   * **ポートと URL も PHP から受け取る。**
   * 以前はここで `https://${HOST}:9443` のように組み立てていたが、
   * 8080 / 9443 は校内 LAN 専用の番号で、VPS では 80 / 443 になる。
   * そのままだと **この画面のリンクだけが存在しない宛先を指す**
   * (しかも「開く」を押すまで気付けない)。
   * 受け取れないときだけ、下の直書きの値へ落ちる。
   */
  const FROM_PHP = window.KM_SITE_SERVICES || {};
  const urlOf = (id, fallback) => FROM_PHP[id]?.url ?? fallback;
  const portOf = (id, fallback) => FROM_PHP[id]?.port ?? fallback;

  /**
   * status は 'up' | 'down' | 'unknown'。ここに書いてある 'unknown' は**初期値**で、
   * 読み込み直後に refresh() が ./api/health-check.php の結果で上書きする。
   */
  const SERVICES = [
    {
      id: 'web-http',
      port: portOf('web-http', 8080),
      nameKey: 'svc.webHttp.name',
      roleKey: 'svc.webHttp.role',
      url: urlOf('web-http', `http://${HOST}:8080`),
      icon: 'bi-globe',
      containers: ['km-nginx-proxy'],
      openable: true,
      status: 'unknown',
    },
    {
      id: 'web-https',
      port: portOf('web-https', 9443),
      nameKey: 'svc.webHttps.name',
      roleKey: 'svc.webHttps.role',
      url: urlOf('web-https', `https://${HOST}:9443`),
      icon: 'bi-shield-lock-fill',
      containers: ['km-nginx-proxy'],
      openable: true,
      status: 'unknown',
    },
    {
      id: 'logto-core',
      port: portOf('logto-core', 3001),
      nameKey: 'svc.logtoCore.name',
      roleKey: 'svc.logtoCore.role',
      url: urlOf('logto-core', `https://${HOST}:3001`),
      icon: 'bi-key-fill',
      containers: ['km-logto'],
      openable: true,
      status: 'unknown',
    },
    {
      id: 'logto-admin',
      port: portOf('logto-admin', 3002),
      nameKey: 'svc.logtoAdmin.name',
      roleKey: 'svc.logtoAdmin.role',
      // Console は SSH のトンネルを張ってから http://localhost:3002 で開く(2026-11-02。設定の画面に開き方)
      url: urlOf('logto-admin', 'http://localhost:3002'),
      icon: 'bi-sliders',
      containers: ['km-logto'],
      openable: false,
      status: 'unknown',
    },
    {
      id: 'mailpit',
      // 監視しているのは SMTP の 1025 (health-check.php 参照)。
      // ここに出す port / url は「人が開く Web 画面」の方なので 8025 で正しい。
      port: portOf('mailpit', 8025),
      /*
       * **本番では Mailpit を起動せず、8025 も publish していない**(2026-09-18)。
       * PHP(km_site_service_map)はそのとき url を null にするので、ここは
       * 「開けない・名前も SMTP の口として出す」に切り替える。押しても繋がらないボタンを残さない。
       */
      nameKey: urlOf('mailpit', null) ? 'svc.mailpit.name' : 'svc.mailSmtp.name',
      roleKey: urlOf('mailpit', null) ? 'svc.mailpit.role' : 'svc.mailSmtp.role',
      url: urlOf('mailpit', null),
      icon: 'bi-envelope-at',
      // 本番は mailserver、ローカルは Mailpit(居る方を出す)
      containers: ['km-mailserver', 'km-mailpit'],
      openable: Boolean(urlOf('mailpit', null)),
      status: 'unknown',
    },
    {
      id: 'mariadb',
      port: portOf('mariadb', 3306),
      nameKey: 'svc.mariadb.name',
      roleKey: 'svc.mariadb.role',
      url: `${HOST}:${portOf('mariadb', 3306)}`,
      icon: 'bi-database-fill',
      containers: ['km-mariadb'],
      // TCP 直接続なのでブラウザからは開けない
      openable: false,
      status: 'unknown',
    },
  ];

  const STATUS_BADGE = {
    up: 'text-bg-success',
    down: 'text-bg-danger',
    unknown: 'text-bg-secondary',
  };

  const t = (key) => globalThis.KmI18n?.t(key) ?? key;

  const escapeHtml = (value) =>
    String(value).replace(
      /[&<>"']/g,
      (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char],
    );

  const statusBadge = (status) =>
    `<span class="badge ${STATUS_BADGE[status] ?? STATUS_BADGE.unknown}">${escapeHtml(
      t(`svc.status.${status}`),
    )}</span>`;

  /*
   * ダッシュボード用: AdminLTE の info-box をそのまま使った一覧。
   * アイコンの地の色は**止まっているときだけ赤**(2026-12-27)。サービスごとに色を変えていた頃は、
   * 動いているサービスが黄色で、警告に見えた
   */
  const compactCard = (service) => `
    <div class="col-12 col-sm-6 col-xl-4">
      <div class="info-box">
        <span class="info-box-icon ${service.status === 'down' ? 'text-bg-danger' : 'text-bg-secondary'} shadow-sm">
          <i class="bi ${service.icon}"></i>
        </span>
        <div class="info-box-content">
          <span class="info-box-text">${escapeHtml(t(service.nameKey))}</span>
          <span class="info-box-number">
            ${service.port}
            <small>/ ${escapeHtml(t(service.roleKey))}</small>
          </span>
          <span class="mt-1 d-block">${statusBadge(service.status)}</span>
        </div>
        <!-- /.info-box-content -->
      </div>
      <!-- /.info-box -->
    </div>
  `;

  /*
   * コンテナの様子(タスクマネージャーが host-stats.sh の集計から渡す。名前 → 「メモリ」などの短い文)。
   * null の間はまだ集計を読んでいない(名前だけ出す)。集計に名前が無ければ「見当たらない」。
   */
  let containerInfo = null;
  const containerCell = (service) => {
    const names = service.containers ?? [];
    if (names.length === 0) {
      return '<td class="text-body-secondary">—</td>';
    }
    if (containerInfo === null) {
      return `<td class="fs-7"><code>${escapeHtml(names[0])}</code></td>`;
    }
    const found = names.find((name) => Object.hasOwn(containerInfo, name));
    if (!found) {
      return `<td class="fs-7"><span class="badge text-bg-warning me-1">${escapeHtml(t('svc.containerMissing'))}</span><code>${escapeHtml(names[0])}</code></td>`;
    }
    return `<td class="fs-7"><code>${escapeHtml(found)}</code> <span class="text-body-secondary">${escapeHtml(containerInfo[found])}</span></td>`;
  };

  // タスクマネージャーの「サービス」用: 1 サービス 1 行(2026-11-02。以前のサービス監視のカードを置き換えた)
  const tableRow = (service) => {
    const open = service.openable
      ? `<a href="${escapeHtml(service.url)}" target="_blank" rel="noopener noreferrer">${escapeHtml(service.url)}</a>`
      : `<code class="text-break">${escapeHtml(service.url ?? '')}</code>`;
    return `
      <tr>
        <td><i class="bi ${service.icon} me-2" aria-hidden="true"></i>${escapeHtml(t(service.nameKey))}</td>
        <td>${statusBadge(service.status)}</td>
        <td class="text-end font-monospace">${service.port}</td>
        <td>${escapeHtml(t(service.roleKey))}</td>
        <td class="fs-7">${open}</td>
        ${containerCell(service)}
      </tr>
    `;
  };
  /*
   * 設定ページ用: 接続先の一覧表(ポートと役割だけ)。
   *
   * 以前は settings.php に7行が直接書いてあり、Mailpit(8025)を足したときに更新し忘れて
   * 実態とずれていた。「定義は services.js にまとまっています」と書いてある footer とも
   * 食い違っていたので、ここから描くようにして二重管理を無くした。
   */
  const endpointRow = (service) => `
    <tr>
      <td><code>${service.port}</code></td>
      <td>${escapeHtml(t(service.roleKey))}</td>
    </tr>
  `;

  // 生成した中身は data-i18n を持たないので、言語切り替え時は作り直す。
  // (i18n.js の apply は既存 DOM しか見ないため)
  const render = () => {
    document.querySelectorAll('[data-km-services="compact"]').forEach((container) => {
      container.innerHTML = SERVICES.map((service) => compactCard(service)).join('');
    });
    document.querySelectorAll('[data-km-services="table"]').forEach((tbody) => {
      tbody.innerHTML = SERVICES.map((service) => tableRow(service)).join('');
    });
    document.querySelectorAll('[data-km-endpoints]').forEach((tbody) => {
      tbody.innerHTML = SERVICES.map((service) => endpointRow(service)).join('');
    });
    document.querySelectorAll('input[data-km-services-host]').forEach((input) => {
      input.value = HOST;
    });
    document.querySelectorAll('[data-km-services-count]').forEach((element) => {
      element.textContent = String(SERVICES.length);
    });
  };

  const EVENT_REFRESHED = 'refreshed.km.services';

  let lastCheckedAt = null;
  let refreshing = false;

  /*
   * ---- 通信の上限と、失敗したときの間隔 ----
   *
   * health-check.php は 1 回で 8 サービスへサーバー間の TCP 接続を張る。
   * **応答が返らないまま待ち続けない**(15 秒で打ち切る)し、
   * **落ちているときほど叩く回数を減らす**(失敗が続くと間隔を倍々に延ばす。上限 5 分)。
   * 延ばした間隔には ±20% のゆらぎを入れ、開いている全員が同時に叩き直すのを避ける。
   */
  const FETCH_TIMEOUT_MS = 15000;
  const BACKOFF_MAX_MS = 5 * 60 * 1000;
  let consecutiveFailures = 0;
  // 最後に health-check を出した時刻(端末の時計)。表に戻ったときの叩き直しの判断に使う
  let lastAttemptAt = 0;

  /**
   * タイムアウト付きの fetch(既定 15 秒)。時間切れは AbortError で reject する。
   *
   * **本文の読み取り(read)まで時間に含める。** ヘッダーだけ返って本文が止まると、
   * response.json() が返らず refreshing が true のまま残り、以後の確認がすべて飛ばされるため。
   */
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

  /** 次の自動確認までの待ち時間。成功が続いていれば baseMs のまま。 */
  const nextDelay = (baseMs) => {
    if (consecutiveFailures === 0) {
      return baseMs;
    }
    const grown = Math.min(baseMs * 2 ** consecutiveFailures, BACKOFF_MAX_MS);
    return Math.round(grown * (0.8 + Math.random() * 0.4));
  };

  /*
   * ./api/health-check.php を叩いて SERVICES[].status を書き戻す。
   * PHP がサーバー間で各ポートへ TCP 接続を試すだけなので、ブラウザの
   * 自己署名証明書・CORS の制約を受けない(services.js 冒頭のコメント参照)。
   * 連打防止のため、実行中の呼び出しは無視する。
   */  /** 成功したら true。実行中で飛ばしたときは null(失敗の回数には数えない)。 */
  const refresh = async () => {
    if (refreshing) {
      return null;
    }
    refreshing = true;
    lastAttemptAt = Date.now();
    let ok = false;
    try {
      const data = await fetchWithTimeout('./api/health-check.php', { cache: 'no-store' }, (response) => {
        if (!response.ok) {
          throw new Error(`health-check.php: HTTP ${response.status}`);
        }
        return response.json();
      });
      SERVICES.forEach((service) => {
        const status = data[service.id];
        service.status = status === 'up' || status === 'down' ? status : 'unknown';
      });
      lastCheckedAt = data.checkedAt ? new Date(data.checkedAt) : new Date();
      ok = true;
      consecutiveFailures = 0;
    } catch (error) {
      // 取得できないときは前回の up/down を出し続けず unknown に戻す(古い情報の誤表示防止)
      console.warn('[km-services] health-check failed:', error);
      consecutiveFailures += 1;
      SERVICES.forEach((service) => {
        service.status = 'unknown';
      });
    } finally {
      refreshing = false;
      render();
      document.dispatchEvent(new CustomEvent(EVENT_REFRESHED, { detail: { at: lastCheckedAt } }));
    }
    return ok;
  };

  /*
   * ---- 自動確認 ----
   *
   * 呼ぶ側(taskmgr.js)が setInterval で refresh() を回すと、失敗が続いても
   * 同じ間隔で叩き続ける。ここで持つ:
   *   - **前回が終わってから**次を予約する(setTimeout の数珠つなぎ。重ならない)
   *   - 失敗が続くと nextDelay() で間隔を延ばす
   *   - **タブが見えていない間は予約しない**。表に戻ったら1回すぐ確認して追いつく
   */
  let autoBaseMs = 0;
  let autoTimer = null;

  const clearAutoTimer = () => {
    if (autoTimer !== null) {
      clearTimeout(autoTimer);
      autoTimer = null;
    }
  };

  const scheduleAuto = () => {
    clearAutoTimer();
    if (!autoBaseMs || document.hidden) {
      return;
    }
    autoTimer = setTimeout(async () => {
      autoTimer = null;
      if (!autoBaseMs || document.hidden) {
        return;
      }
      await refresh();
      scheduleAuto();
    }, nextDelay(autoBaseMs));
  };

  /** 自動確認を始める。間隔は 5 秒未満にしない。 */
  const startAuto = (intervalMs = 30000) => {
    autoBaseMs = Math.max(5000, Number(intervalMs) || 30000);
    scheduleAuto();
  };

  const stopAuto = () => {
    autoBaseMs = 0;
    clearAutoTimer();
  };

  document.addEventListener('visibilitychange', () => {
    if (!autoBaseMs) {
      return;
    }
    if (document.hidden) {
      clearAutoTimer();
      return;
    }
    /*
     * 見ていない間のぶんを取り戻す。ただし、失敗が続いているときは待ち時間を守り、
     * **直前(基本の間隔より前)に確かめたばかりなら叩かない**(タブを行き来するたびに
     * health-check が出るのを防ぐ)。
     */
    if (consecutiveFailures === 0 && Date.now() - lastAttemptAt >= autoBaseMs) {
      refresh().then(scheduleAuto);
    } else {
      scheduleAuto();
    }
  });

  globalThis.KmServices = {
    host: HOST,
    all: SERVICES,
    render,
    refresh,
    /** コンテナの様子を渡して表を描き直す(名前 → 短い文。null で「まだ読んでいない」に戻す) */
    setContainers(info) {
      containerInfo = info && typeof info === 'object' ? info : null;
      render();
    },
    // 自動確認(失敗時は間隔を延ばす・非表示の間は止める・重ならない)。タスクマネージャーの「サービス」から使う
    startAuto,
    stopAuto,
    event: EVENT_REFRESHED,
    get lastCheckedAt() {
      return lastCheckedAt;
    },
    get refreshing() {
      return refreshing;
    },
    /** 直前の確かめが失敗したか(全部「不明」になっている) */
    get failed() {
      return consecutiveFailures > 0;
    },
  };

  const boot = () => {
    render();
    document.addEventListener(globalThis.KmI18n?.event ?? 'changed.km.lang', render);
    if (document.querySelector('[data-km-services]')) {
      refresh();
    }
  };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot, { once: true });
  } else {
    boot();
  }
})();
