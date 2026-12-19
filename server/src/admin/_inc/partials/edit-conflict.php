<?php

declare(strict_types=1);

if (!defined('KM_ADMIN')) {
    http_response_code(404);
    exit;
}

/*
 * 「開いたあとに中身が変わった」の知らせ(2026-12-19、段 53。lib/edit-guard.php)。
 *
 * 呼ぶ側が置くもの:
 *   $kmEditConflict        KmEditConflict|null
 *   $kmEditConflictLabels  今の中身に出す項目 [値のキー => [辞書のキー, 日本語]]
 *   $kmEditConflictForm    書きかけの在る所の id(無ければ飛ぶ所を出さない)
 *
 * 書きかけは下のフォームに残してある。ここは今の中身を見せるだけ(書き換える口は無い)。
 */
if (!isset($kmEditConflict) || !$kmEditConflict instanceof KmEditConflict) {
    return;
}
?>
            <div class="alert alert-warning" role="alert" id="km-edit-conflict">
              <?php if ($kmEditConflict->current === null): ?>
                <strong data-i18n="editGuard.goneTitle">開いたあとに、ほかの人が消していました。まだ保存していません。</strong>
                <div data-i18n="editGuard.goneBody">入力した内容は欄に残っています。残したいときは、もう一度保存すると新しく足します。</div>
              <?php else: ?>
                <strong data-i18n="editGuard.title">開いたあとに、ほかの人が直していました。まだ保存していません。</strong>
                <div data-i18n="editGuard.body">入力した内容は欄に残っています。下の「今の中身」と見比べて、もう一度保存すると、入力した内容に置き換わります。</div>
                <details class="mt-2" open>
                  <summary data-i18n="editGuard.now">今の中身(ほかの人が保存したもの)</summary>
                  <dl class="mb-0 mt-2">
                    <?php foreach ($kmEditConflictLabels as $kmConflictKey => [$kmConflictI18n, $kmConflictText]): ?>
                      <dt class="fs-7" data-i18n="<?= km_e($kmConflictI18n) ?>"><?= km_e($kmConflictText) ?></dt>
                      <?php $kmConflictValue = (string) ($kmEditConflict->current[$kmConflictKey] ?? ''); ?>
                      <dd class="km-pre-wrap text-break"><?= $kmConflictValue === '' ? '—' : km_e($kmConflictValue) ?></dd>
                    <?php endforeach; ?>
                  </dl>
                </details>
              <?php endif; ?>
              <?php if (($kmEditConflictForm ?? '') !== ''): ?>
                <a class="btn btn-sm btn-outline-secondary mt-2" href="#<?= km_e($kmEditConflictForm) ?>" data-i18n="editGuard.toForm">入力した内容へ</a>
              <?php endif; ?>
            </div>
