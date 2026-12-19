<?php
declare(strict_types=1);

if (!defined('KM_ADMIN')) {
    http_response_code(404);
    exit;
}

// サイドバーを持つページだけ OverlayScrollbars と services.js が要る
$isApp = ($KM_PAGE['layout'] ?? 'app') === 'app';
?>
    <!--begin::Script-->
    <?php if ($isApp): ?>
    <!--begin::Third Party Plugin(OverlayScrollbars)-->
    <script src="./vendor/overlayscrollbars/overlayscrollbars.browser.es6.min.js"></script>
    <!--end::Third Party Plugin(OverlayScrollbars)-->
    <?php endif; ?>
    <!--begin::Required Plugin(popperjs for Bootstrap 5)-->
    <script src="./vendor/popperjs/popper.min.js"></script>
    <!--end::Required Plugin(popperjs for Bootstrap 5)-->
    <!--begin::Required Plugin(Bootstrap 5)-->
    <script src="./vendor/bootstrap/bootstrap.min.js"></script>
    <!--end::Required Plugin(Bootstrap 5)-->
    <!--begin::Required Plugin(AdminLTE)-->
    <script src="./vendor/adminlte/js/adminlte.js"></script>
    <!--end::Required Plugin(AdminLTE)-->
    <?php if ($isApp): ?>
    <!--begin::OverlayScrollbars Configure-->
    <script<?= km_csp_nonce_attr() ?>>
      const SELECTOR_SIDEBAR_WRAPPER = '.sidebar-wrapper';
      const Default = {
        scrollbarTheme: 'os-theme-light',
        scrollbarAutoHide: 'leave',
        scrollbarClickScroll: true,
      };
      // OverlayScrollbars は環境を調べるとき <style> を差し込む。nonce を渡さないと CSP(style-src)が
      // 弾いて、ページごとにコンソールへ違反が 2 件出ていた(2026-11-24、手元の Docker Desktop で見つけた)。
      // この script の nonce をそのまま渡す(currentScript は読み込みの最中にしか取れないので、ここで受ける)
      const KM_OS_NONCE = document.currentScript?.nonce || '';
      if (KM_OS_NONCE && OverlayScrollbarsGlobal?.OverlayScrollbars?.nonce) {
        OverlayScrollbarsGlobal.OverlayScrollbars.nonce(KM_OS_NONCE);
      }
      document.addEventListener('DOMContentLoaded', function () {
        const sidebarWrapper = document.querySelector(SELECTOR_SIDEBAR_WRAPPER);

        // Disable OverlayScrollbars on mobile devices to prevent touch interference
        const isMobile = window.innerWidth <= 992;

        if (
          sidebarWrapper &&
          OverlayScrollbarsGlobal?.OverlayScrollbars !== undefined &&
          !isMobile
        ) {
          OverlayScrollbarsGlobal.OverlayScrollbars(sidebarWrapper, {
            scrollbars: {
              theme: Default.scrollbarTheme,
              autoHide: Default.scrollbarAutoHide,
              clickScroll: Default.scrollbarClickScroll,
            },
          });
        }
      });
    </script>
    <!--end::OverlayScrollbars Configure-->
    <?php endif; ?>
    <!--begin::KosenMap Admin(送信前の確認)-->
    <?php
    /*
     * **取り返しのつかない送信の前に確認を出す。** フォームに `data-km-confirm="文言"` を書く
     * (送信のボタンに書けば、そのボタンで送ったときだけ確かめる)。
     *
     * 以前は各ページが `onsubmit="return confirm(…)"` と書いていたが、
     * 管理画面の CSP は script-src が 'self' と nonce だけなので、**インラインの属性は動かず、
     * 確認を出さないまま送っていた**(host-facts: map-publish.php で実測)。
     * 1箇所でまとめて受ければ、ページごとに nonce 付きの script を書かずに済む。
     *
     * **`data-km-confirm-fallback` も持つフォームは受けない。** その形は map-publish.php が
     * data-km-confirm に**辞書のキー**を入れ、自分の script で訳して確認を出している。
     * ここでも受けると確認が2回出て、2回目は「page.mapPublish.…」というキーそのものが出る。
     */
    ?>
    <script<?= km_csp_nonce_attr() ?>>
      document.addEventListener('submit', (event) => {
        const form = event.target;
        if (!(form instanceof HTMLFormElement) || form.dataset.kmConfirmFallback !== undefined) {
          return;
        }
        // 押したボタンに data-km-confirm があればそちらを使う(2026-11-03。1 つのフォームでボタンごとに確かめを変える)
        const holder = event.submitter?.dataset.kmConfirm !== undefined ? event.submitter : form;
        let message = holder.dataset.kmConfirm;
        /*
         * data-km-confirm-i18n に辞書のキーがあれば、英語の画面ではそちらの文にする(2026-12-12、段 38-1)。
         * キーが辞書に無いとき(t がキーをそのまま返す)は data-km-confirm の日本語の文を出す。
         * calendar.php・mailbox.php が各自の script で window.confirm を出していたのを、ここ 1 か所に寄せた
         */
        const key = holder.dataset.kmConfirmI18n;
        if (key && window.KmI18n) {
          const translated = window.KmI18n.t(key);
          // 文の中の {name} は data-km-confirm-name の値(屋台の名前など。段 38-2)
          if (translated && translated !== key) message = translated.replaceAll('{name}', holder.dataset.kmConfirmName ?? '');
        }
        if (message && !window.confirm(message)) {
          event.preventDefault();
        }
      });
      // 切り替えたらすぐ送る(2026-10-23。インラインの onchange は CSP で動かないので、ここでまとめて受ける)
      document.addEventListener('change', (event) => {
        const input = event.target;
        if (input instanceof HTMLInputElement && input.dataset.kmAutosubmit !== undefined && input.form) {
          // 押した操作が終わってから送る(押している最中に送ると、Chrome で送られないことがあった)
          const form = input.form;
          window.setTimeout(() => form.requestSubmit(), 0);
        }
      });
    </script>
    <!--end::KosenMap Admin(送信前の確認)-->
    <!--begin::KosenMap Admin(i18n)-->
    <?php // km_asset() が更新時刻を付ける。付けないと配備しても古いものがブラウザに残る ?>
    <script src="<?= km_e(km_asset('./assets/i18n/ja.js')) ?>"></script>
    <script src="<?= km_e(km_asset('./assets/i18n/en.js')) ?>"></script>
    <script src="<?= km_e(km_asset('./assets/js/i18n.js')) ?>"></script>
    <?php if ($isApp): ?>
    <script src="<?= km_e(km_asset('./assets/js/services.js')) ?>"></script>
    <?php // お知らせを ✗ で閉じる(閉じたものはブラウザに覚える。2026-10-05) ?>
    <script src="<?= km_e(km_asset('./assets/js/km-notice.js')) ?>"></script>
    <?php // 狭い画面の表と説明・長いページの折りたたみと絞り込み(段 53) ?>
    <script src="<?= km_e(km_asset('./assets/js/km-layout.js')) ?>"></script>
    <?php // メニューの検索(Ctrl+K。段 37-5 の A2)。英語名を辞書から引くので ja.js・en.js・i18n.js の後 ?>
    <script src="<?= km_e(km_asset('./assets/js/menu-search.js')) ?>"></script>
    <?php endif; ?>
    <!--end::KosenMap Admin(i18n)-->
    <!--end::Script-->
  </body>
  <!--end::Body-->
</html>
