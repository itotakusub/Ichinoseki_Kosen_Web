<?php
declare(strict_types=1);

if (!defined('KM_ADMIN')) {
    http_response_code(404);
    exit;
}

$nav = $KM_PAGE['nav'] ?? '';

/*
 * アプリの受け箱で公開を待っている届けの数(2026-10-09。lib/apk-inbox.php)。DB が落ちていれば出さない。
 * **行き先は変えない**(2026-11-02)。以前は待ちがあると「ダウンロード」のリンク先が受け箱に変わり、
 * 開くたびに行き先が違った。数はバッジで知らせ、受け箱へはダウンロードの画面とヘッダーの通知から行く。
 */
$apkWaiting = (static function (): int {
    try {
        require_once dirname(__DIR__, 3) . '/lib/apk-inbox.php';
        return km_apk_inbox_waiting_count(km_db());
    } catch (Throwable $exception) {
        return 0;
    }
})();

/*
 * **サイドバーは目的ごとの組で並べる**(2026-11-02、利用者の指示「無理やり配置した項目を分かりやすく」)。
 *
 * 以前は「データベース」の下に地図・イベント・屋台・バックアップなど 13 項目が入り、
 * 「コンテンツ」に集計やアクセス制御が混ざり、「設定」が「連携サービス(Logto)」の見出しの下にあった。
 * 組は「何をしに来たか」で分ける。ページの URL と各ページの nav の名前は変えていない(ブックマークが生きる)。
 *
 * 1 項目 = [nav の名前, 行き先, アイコン, i18n の鍵, 日本語の既定]。組は開閉でき、いまのページの組だけ開いておく。
 * チャット・サービス監視・phpMyAdmin・Logto Console へのリンクは 2026-11-02 に外した
 * (チャットと Soketi は撤去、監視はタスクマネージャーへ、Console は SSH のトンネルで開く。設定の画面に開き方がある)。
 */
$groups = [
    'map' => ['bi-map', 'side.groupMap', '地図', [
        ['mapEditor', './map-editor.php', 'bi-pin-map', 'side.mapEditor', '地図編集'],
        ['mapFloors', './map-floors.php', 'bi-layers', 'side.mapFloors', '階と平面図'],
        // 見取り図から作る通路の網(2026-11-27、段 25-1)。2026-12-10(段 35)に「地図の色分け」と合体した(置くと塗りも作る)。
        // 色分けだけの画面(./map-areas.php)は合体した画面から開く(nav は mapAutoPaths)
        ['mapAutoPaths', './map-auto-paths.php', 'bi-bezier2', 'side.mapAutoPaths', '通路の網と色分け'],
        // 地点とは別の「360° を見られる点」(2026-11-28、段 28-1)
        ['streetView', './street-view.php', 'bi-camera', 'side.streetView', 'ストリートビューの点'],
        ['searchAliases', './search-aliases.php', 'bi-alphabet', 'side.searchAliases', '地点の読み・別名・URL'],
        ['mapHereQr', './map-here-qr.php', 'bi-qr-code', 'side.mapHereQr', '現在地の QR'],
        // 地図データの点検(2026-11-23、地図の検証 52 件の直し・段 6。読むだけ)
        ['mapCheck', './map-check.php', 'bi-clipboard-check', 'side.mapCheck', '地図データの点検'],
        // おかしい経路の報告(2026-12-10、段 36-1。経路のデバッグから管理者が送る)
        ['routeReports', './route-reports.php', 'bi-sign-turn-right', 'side.routeReports', '経路の報告'],
        ['mapSettings', './map-settings.php', 'bi-shield-lock', 'side.mapSettings', '地図の公開設定'],
    ]],
    'event' => ['bi-calendar-event', 'side.groupEvent', '会期', [
        ['eventSetup', './event-setup.php', 'bi-list-check', 'side.eventSetup', 'イベントのセットアップ'],
        ['mapEvents', './map-events.php', 'bi-cone-striped', 'side.mapEvents', 'イベントモード'],
        ['schedule', './schedule.php', 'bi-calendar-event', 'side.schedule', 'スケジュール'],
        ['stalls', './stalls.php', 'bi-shop', 'side.stalls', '屋台'],
        ['posters', './posters.php', 'bi-image', 'side.posters', 'ポスター・広告'],
        ['notices', './notices.php', 'bi-megaphone', 'side.notices', 'お知らせとチュートリアル'],
        ['guideChat', './guide-chat.php', 'bi-chat-dots', 'side.guideChat', '案内チャット(AI)'],
    ]],
    'app' => ['bi-phone', 'side.groupApp', 'アプリ', [
        ['mapPublish', './map-publish.php', 'bi-broadcast', 'side.mapPublish', '地図の配信'],
        ['mapSync', './map-sync.php', 'bi-arrow-repeat', 'side.mapSync', 'アプリの地図を取り込む'],
        ['downloads', './downloads.php', 'bi-download', 'side.downloads', 'アプリの配布'],
    ]],
    'public' => ['bi-globe', 'side.groupPublic', '公開ページ', [
        ['guestLinks', './guest-links.php', 'bi-link-45deg', 'side.guestLinks', 'お試しの閲覧リンク'],
        ['testMode', './test-mode.php', 'bi-clipboard2-data', 'side.testMode', 'テスト用アカウント'],
        ['qrLinks', './qr-links.php', 'bi-qr-code-scan', 'side.qrLinks', 'QR のリンク集'],
        ['editorSnippets', './editor-snippets.php', 'bi-braces', 'side.editorSnippets', 'エディタの雛形'],
        ['embedSites', './embed-sites.php', 'bi-window-stack', 'side.embedSites', '地図の埋め込み'],
        // Markdown の記事(段 22。2026-11-25。html.<本体>/md/<slug>/)
        ['mdArticles', './md-articles.php', 'bi-markdown', 'side.mdArticles', 'Markdown の記事'],
        ['faq', './faq.php', 'bi-question-circle', 'side.faq', 'FAQ'],
        ['legal', './legal.php', 'bi-file-earmark-text', 'side.legal', '規約とポリシー'],
    ]],
    'people' => ['bi-people-fill', 'side.groupPeople', '人', [
        ['users', './users.php', 'bi-people', 'side.users', 'ユーザー管理'],
        ['staffRequests', './staff-requests.php', 'bi-person-badge', 'side.staffRequests', '教職員の申請'],
        ['staffNodes', './staff-nodes.php', 'bi-geo-alt', 'side.staffNodes', '教職員の地点'],
        // ログイン API キー(段 27-2b。2026-11-28。管理アプリに Logto なしで入る・生体認証必須)
        ['loginKeys', './login-keys.php', 'bi-key', 'side.loginKeys', 'ログイン API キー'],
        ['relay', './relay.php', 'bi-globe-americas', 'side.relay', 'Web 中継'],
        ['mailbox', './mailbox.php', 'bi-envelope-fill', 'side.mailbox', '受信箱'],
    ]],
    'records' => ['bi-bar-chart-fill', 'side.groupRecords', '記録と分析', [
        ['visitors', './visitors.php', 'bi-globe2', 'side.visitors', '訪問者'],
        ['charts', './charts.php', 'bi-bar-chart', 'side.charts', 'チャート'],
        ['ranking', './ranking.php', 'bi-trophy', 'side.ranking', 'ランキングの語'],
        ['arCaptures', './ar-captures.php', 'bi-camera', 'side.arCaptures', 'AR の撮影'],
        ['timeline', './timeline.php', 'bi-clock-history', 'side.timeline', 'タイムライン'],
    ]],
    'ops' => ['bi-gear-wide-connected', 'side.groupOps', '運用', [
        ['taskmgr', './taskmgr.php', 'bi-cpu', 'side.taskmgr', 'タスクマネージャー'],
        ['backups', './backups.php', 'bi-archive', 'side.backups', 'バックアップ'],
        ['tables', './tables.php', 'bi-table', 'side.tables', 'テーブル管理'],
        ['settings', './settings.php', 'bi-gear-fill', 'side.settings', '管理画面の設定'],
    ]],
    'team' => ['bi-kanban', 'side.groupTeam', 'チーム', [
        ['projects', './projects.php', 'bi-list-check', 'side.projects', 'プロジェクト状況'],
        ['kanban', './kanban.php', 'bi-kanban-fill', 'side.kanban', 'カンバン'],
        ['calendar', './calendar.php', 'bi-calendar3', 'side.calendar', 'カレンダー'],
        ['filemanager', './file-manager.php', 'bi-folder-fill', 'side.fileManager', 'ファイル管理'],
    ]],
];

/** いまのページが入っている組(開いておく)。プロフィールはヘッダーの名前のメニューから開くので、どの組にも無い */
$openGroup = '';
foreach ($groups as $groupId => $group) {
    foreach ($group[3] as $item) {
        if ($item[0] === $nav) {
            $openGroup = $groupId;
        }
    }
}

/** サイドバーの子項目に付けるクラス */
$link = static fn(string $id): string => 'nav-link' . ($nav === $id ? ' active' : '');

/*
 * **メニューの検索(Ctrl+K / ⌘K)**(2026-12-11、段 37-5 の A2。受け取った UI 改善案の「管理 A2」)。
 * 項目は上の $groups から作る(二重に持たない)。日本語名・英語名(assets/i18n/en.js の side.*。JS が辞書から引く)・
 * 下の別名で引ける。引くのは assets/js/menu-search.js(CSP に合わせてインラインの script は使わない。一覧は data 属性の JSON)。
 * サイドバーに無いページで、よく探すもの(受け箱)も足す。
 */
$menuAliases = [
    'index' => ['ホーム', 'home', 'top', '今やること'],
    'mapEditor' => ['地点', 'ノード', 'node', '編集'],
    'mapAutoPaths' => ['通路', '網', '色分け', '塗り'],
    'routeReports' => ['経路', 'ルート', '報告', 'route'],
    'eventSetup' => ['会期', 'イベント', 'event'],
    'mapPublish' => ['配信', 'アクセスコード', 'code', 'publish', 'アプリへ地図を配信する'],
    'downloads' => ['apk', 'アプリ', 'ダウンロード', 'download'],
    'apkInbox' => ['apk', '受け箱', '公開', 'inbox'],
    'staffRequests' => ['承認', '申請', '教職員', 'staff'],
    'users' => ['logto', 'アカウント', 'account'],
    'loginKeys' => ['api キー', '鍵', 'key'],
    'mailbox' => ['メール', 'mail', '問い合わせ'],
    'mapSettings' => ['地図データ公開設定', '公開', '錠', '合言葉'],
    'guideChat' => ['案内チャット', 'ai', 'llm', 'チャット'],
    'kanban' => ['かんばん', 'kanban'],
    'visitors' => ['アクセス', 'cloudflare', '攻撃', 'waf'],
    'timeline' => ['ログ', '監査', '操作', 'log'],
    'taskmgr' => ['docker', 'コンテナ', 'cpu', 'メモリ', 'サービス', '監視'],
    'backups' => ['控え', 'backup'],
    'settings' => ['設定', 'config'],
];
$menuIndex = [['id' => 'index', 'href' => './index.php', 'icon' => 'bi-speedometer2', 'key' => 'side.dashboard', 'label' => 'ダッシュボード', 'groupKey' => '', 'groupLabel' => '', 'aliases' => $menuAliases['index']]];
foreach ($groups as [$groupIcon, $groupKey, $groupLabel, $items]) {
    foreach ($items as [$id, $href, $icon, $key, $label]) {
        $menuIndex[] = ['id' => $id, 'href' => $href, 'icon' => $icon, 'key' => $key, 'label' => $label, 'groupKey' => $groupKey, 'groupLabel' => $groupLabel, 'aliases' => $menuAliases[$id] ?? []];
    }
}
$menuIndex[] = ['id' => 'apkInbox', 'href' => './apk-inbox.php', 'icon' => 'bi-inbox', 'key' => 'nav.notifications.apkWaiting', 'label' => '公開を待つアプリ', 'groupKey' => 'side.groupApp', 'groupLabel' => 'アプリ', 'aliases' => $menuAliases['apkInbox']];
$menuIndexJson = json_encode($menuIndex, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES | JSON_THROW_ON_ERROR);
?>
      <!--begin::Sidebar-->
      <aside class="app-sidebar bg-body-secondary shadow" data-bs-theme="dark">
        <!--begin::Sidebar Brand-->
        <div class="sidebar-brand">
          <!--begin::Brand Link-->
          <a href="./index.php" class="brand-link">
            <?php // ロゴは自前のもの。AdminLTE の見本ロゴのままだと、どのサイトか分からない ?>
            <!--begin::Brand Image-->
            <img
              src="/favicon.svg"
              alt=""
              class="brand-image opacity-75 shadow"
            />
            <!--end::Brand Image-->
            <!--begin::Brand Text-->
            <span class="brand-text fw-light" data-i18n="side.brand">KosenMap 管理</span>
            <!--end::Brand Text-->
          </a>
          <!--end::Brand Link-->
        </div>
        <!--end::Sidebar Brand-->
        <!--begin::Sidebar Wrapper-->
        <div class="sidebar-wrapper">
          <?php // メニューの検索(段 37-5 の A2。assets/js/menu-search.js。JS が無ければ欄は出さない = hidden のまま) ?>
          <div class="km-menu-search" data-km-menu-search data-km-menu-current="<?= km_e($nav) ?>" data-km-menu-items="<?= km_e($menuIndexJson) ?>" hidden>
            <label class="visually-hidden" for="km-menu-search-input" data-i18n="side.searchLabel">メニューを探す</label>
            <input
              type="search"
              id="km-menu-search-input"
              class="form-control form-control-sm"
              placeholder="メニューを探す(Ctrl+K)"
              data-i18n-attr="placeholder:side.searchPlaceholder"
              autocomplete="off"
              spellcheck="false"
              role="combobox"
              aria-autocomplete="list"
              aria-expanded="false"
              aria-controls="km-menu-search-list"
            />
            <div class="km-menu-search-head" data-km-menu-search-head hidden></div>
            <ul class="km-menu-search-list" id="km-menu-search-list" role="listbox" aria-labelledby="km-menu-search-input" hidden></ul>
          </div>
          <nav
            class="mt-2"
            aria-label="メインナビゲーション"
            data-i18n-attr="aria-label:a11y.mainNav"
          >
            <!--begin::Sidebar Menu-->
            <ul
              class="nav sidebar-menu flex-column"
              data-lte-toggle="treeview"
              data-accordion="false"
              id="navigation"
            >
              <li class="nav-item">
                <a href="./index.php" class="<?= $link('index') ?>">
                  <i class="nav-icon bi bi-speedometer2"></i>
                  <p data-i18n="side.dashboard">ダッシュボード</p>
                </a>
              </li>
              <?php foreach ($groups as $groupId => [$groupIcon, $groupKey, $groupLabel, $items]): ?>
                <li class="nav-item<?= $openGroup === $groupId ? ' menu-open' : '' ?>">
                  <a href="#" class="nav-link<?= $openGroup === $groupId ? ' active' : '' ?>">
                    <i class="nav-icon bi <?= km_e($groupIcon) ?>"></i>
                    <p>
                      <span data-i18n="<?= km_e($groupKey) ?>"><?= km_e($groupLabel) ?></span>
                      <i class="nav-arrow bi bi-chevron-right"></i>
                    </p>
                  </a>
                  <ul class="nav nav-treeview">
                    <?php foreach ($items as [$id, $href, $icon, $key, $label]): ?>
                      <li class="nav-item">
                        <a href="<?= km_e($href) ?>" class="<?= $link($id) ?>">
                          <i class="nav-icon bi <?= km_e($icon) ?>"></i>
                          <p>
                            <span data-i18n="<?= km_e($key) ?>"><?= km_e($label) ?></span>
                            <?php if ($id === 'downloads' && $apkWaiting > 0): ?>
                              <span class="nav-badge badge text-bg-warning me-3" title="公開を待っているアプリ"><?= (int) $apkWaiting ?></span>
                            <?php endif; ?>
                          </p>
                        </a>
                      </li>
                    <?php endforeach; ?>
                  </ul>
                </li>
              <?php endforeach; ?>
            </ul>
            <!--end::Sidebar Menu-->
          </nav>
        </div>
        <!--end::Sidebar Wrapper-->
      </aside>
      <!--end::Sidebar-->
      <!--begin::App Main-->
      <main class="app-main">
