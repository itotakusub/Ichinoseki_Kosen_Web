<?php

declare(strict_types=1);

/**
 * アプリまわりの 2 つの画面の頭(2026-12-18、段 45「アプリまわりの管理画面の統合」)。
 *
 *   [配布中のアプリ] [受け箱 (待ちの数)]          ← タブ(downloads.php と apk-inbox.php を行き来する)
 *   地図: 地図編集 → 地図の配信 (配信中 rev 12・残り 30 日) | アプリ: PC で組み立て → 受け箱 (…) → 配布中 (…)
 *
 * 受け箱は apk-inbox.php のまま(メールの URL ?t= と、公開・取り消し・前の版に戻すの POST をそのまま使う)。
 * タブは JS の切り替えではなく 2 つのページへのリンク —— 読み込み直しても、メールから開いても同じ画面になる。
 *
 * 使い方: `$kmAppTab = 'dist'` か `'inbox'` を決めてから require する。中身は lib/app-flow.php。
 */

require_once dirname(__DIR__, 3) . '/lib/app-flow.php';

$kmAppFlow = km_app_flow_load();
$kmAppTab = ($kmAppTab ?? 'dist') === 'inbox' ? 'inbox' : 'dist';
$kmAppFlowMapStates = [
    'ok' => ['配信中', 'text-bg-success'],
    'soon' => ['期限が近い', 'text-bg-warning'],
    'expired' => ['期限切れ', 'text-bg-danger'],
    'paused' => ['止めている', 'text-bg-secondary'],
    'unknown' => ['期限が読めない', 'text-bg-danger'],
    'none' => ['配信なし', 'text-bg-secondary'],
    'unread' => ['読めません', 'text-bg-secondary'],
];
$kmAppFlowState = isset($kmAppFlowMapStates[$kmAppFlow['map']['state']]) ? $kmAppFlow['map']['state'] : 'unread';
[$kmAppFlowMapLabel, $kmAppFlowMapBadge] = $kmAppFlowMapStates[$kmAppFlowState];
$kmAppFlowWaiting = $kmAppFlow['inbox']['waiting'];
?>
<ul class="nav nav-tabs mb-2" id="km-app-tabs">
  <li class="nav-item">
    <a class="nav-link<?= $kmAppTab === 'dist' ? ' active' : '' ?>" href="./downloads.php"<?= $kmAppTab === 'dist' ? ' aria-current="page"' : '' ?>>
      <i class="bi bi-download me-1" aria-hidden="true"></i><span data-i18n="page.appFlow.tabDist">配布中のアプリ</span>
    </a>
  </li>
  <li class="nav-item">
    <a class="nav-link<?= $kmAppTab === 'inbox' ? ' active' : '' ?>" href="./apk-inbox.php"<?= $kmAppTab === 'inbox' ? ' aria-current="page"' : '' ?>>
      <i class="bi bi-inbox me-1" aria-hidden="true"></i><span data-i18n="page.appFlow.tabInbox">受け箱</span>
      <?php if ($kmAppFlowWaiting > 0): ?>
        <span class="badge text-bg-warning ms-1"><?= (int) $kmAppFlowWaiting ?></span>
      <?php endif; ?>
    </a>
  </li>
</ul>

<div class="km-app-flow d-flex flex-wrap align-items-center column-gap-2 row-gap-1 fs-7 mb-3" role="group" aria-label="地図とアプリの流れ" data-i18n-attr="aria-label:page.appFlow.label">
  <span class="text-nowrap">
    <span class="fw-semibold" data-i18n="page.appFlow.map">地図</span>:
    <a href="./map-editor.php" data-i18n="page.appFlow.mapEdit">地図編集</a>
    <span aria-hidden="true">→</span>
    <a href="./map-publish.php#map-releases" data-i18n="page.appFlow.mapPublish">地図の配信</a>
    <span class="badge <?= km_e($kmAppFlowMapBadge) ?>">
      <span data-i18n="page.appFlow.mapState.<?= km_e($kmAppFlowState) ?>"><?= km_e($kmAppFlowMapLabel) ?></span>
      <?php if ($kmAppFlow['map']['revision'] !== null): ?>
        rev <?= (int) $kmAppFlow['map']['revision'] ?>
      <?php endif; ?>
      <?php if ($kmAppFlow['map']['daysLeft'] !== null && in_array($kmAppFlowState, ['ok', 'soon'], true)): ?>
        ・<span data-i18n="page.appFlow.daysLeft">残り</span> <?= (int) $kmAppFlow['map']['daysLeft'] ?> <span data-i18n="page.appFlow.daysUnit">日</span>
      <?php endif; ?>
    </span>
  </span>
  <span class="text-body-secondary" aria-hidden="true">|</span>
  <span class="text-nowrap">
    <span class="fw-semibold" data-i18n="page.appFlow.app">アプリ</span>:
    <span data-i18n="page.appFlow.build">PC で組み立て</span> <code>build-release.ps1 -Push</code>
    <span aria-hidden="true">→</span>
    <a href="./apk-inbox.php" data-i18n="page.appFlow.inbox">受け箱</a>
    <?php if ($kmAppFlow['inbox']['known']): ?>
      <span class="badge <?= $kmAppFlowWaiting > 0 ? 'text-bg-warning' : 'text-bg-light border' ?>">
        <span data-i18n="page.appFlow.waiting">待ち</span> <?= (int) $kmAppFlowWaiting ?>
        ・<?php if ($kmAppFlow['inbox']['auto']): ?><span data-i18n="page.appFlow.autoOn">自動で公開</span><?php else: ?><span data-i18n="page.appFlow.autoOff">押して公開</span><?php endif; ?>
      </span>
    <?php else: ?>
      <span class="badge text-bg-secondary"><span data-i18n="page.appFlow.unread">読めません</span></span>
    <?php endif; ?>
    <span aria-hidden="true">→</span>
    <a href="./downloads.php" data-i18n="page.appFlow.dist">配布中</a>
    <?php if ($kmAppFlow['apps']['known']): ?>
      <span class="badge text-bg-light border">
        <?php foreach (['apk' => ['page.appFlow.visitor', '一般'], 'apk_admin' => ['page.appFlow.admin', '管理']] as $kmAppFlowSlug => [$kmAppFlowKey, $kmAppFlowName]): ?>
          <?php if ($kmAppFlowSlug === 'apk_admin'): ?>・<?php endif; ?>
          <span data-i18n="<?= km_e($kmAppFlowKey) ?>"><?= km_e($kmAppFlowName) ?></span>
          <?php if ($kmAppFlow['apps'][$kmAppFlowSlug] !== null): ?>
            <span data-i18n="page.appFlow.ver">版</span> <?= km_e((string) $kmAppFlow['apps'][$kmAppFlowSlug]) ?>
          <?php else: ?>
            <span data-i18n="page.appFlow.noApk">なし</span>
          <?php endif; ?>
        <?php endforeach; ?>
      </span>
    <?php else: ?>
      <span class="badge text-bg-secondary"><span data-i18n="page.appFlow.unread">読めません</span></span>
    <?php endif; ?>
  </span>
</div>
