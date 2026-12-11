// Web 中継の入口(relay.php。段 17。2026-11-19)。札のフォームを自動で送る(CSP のためインラインに書かない)。
// 札は 60 秒で切れるので、戻るボタンで戻ってきた古いページからは送らない(pageshow の persisted)。
(() => {
  'use strict';
  const form = document.getElementById('km-relay-go');
  if (!form) {
    return;
  }
  let sent = false;
  const send = () => {
    if (sent) {
      return;
    }
    sent = true;
    form.submit();
  };
  window.addEventListener('pageshow', (event) => {
    if (event.persisted) {
      window.location.reload();
    }
  });
  send();
})();
