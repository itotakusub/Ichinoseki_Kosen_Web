<?php

declare(strict_types=1);

define('KM_ADMIN', true);
require __DIR__ . '/_inc/guard.php';
require_once dirname(__DIR__) . '/lib/db.php';
require_once dirname(__DIR__) . '/lib/site.php';
require_once dirname(__DIR__) . '/lib/qr.php';
require_once dirname(__DIR__) . '/lib/csp.php';
require_once dirname(__DIR__) . '/lib/here-qr.php';

/**
 * 現在地の QR(2026-10-30、高専祭の振り返りのフェーズ 3 の 6。lib/here-qr.php)。
 *
 * 校内の壁や柱に貼る QR を印刷する。読むと、その場所を「今いる場所」にした地図が開き、そこからの道順を出せる
 * (Website は現在地を測れないので、来場者に QR を読んでもらう)。
 * 地点を選んで「印刷用に並べる」→ 1 枚に 12 個(名前・階・説明つき)を並べたページ → ブラウザで印刷。
 * 何も書き込まない(読むだけ)ので CSRF は要らない。
 */

$KM_PAGE = [
    'nav' => 'mapHereQr',
    'titleKey' => 'page.mapHereQr.title',
    'title' => '現在地の QR | KosenMap 管理',
    'h1Key' => 'page.mapHereQr.h1',
    'h1' => '現在地の QR',
    'crumbs' => [
        ['key' => 'side.groupMap', 'text' => '地図'],
        ['key' => 'page.mapHereQr.h1', 'text' => '現在地の QR'],
    ],
];

$dbError = null;
$floorLabels = [];
$candidates = [];
try {
    $pdo = km_db();
    foreach ($pdo->query('SELECT id, label FROM km_map_floors ORDER BY sort_order, id')->fetchAll() as $row) {
        $floorLabels[(string) $row['id']] = (string) $row['label'];
    }
    $nodes = $pdo->query('SELECT id, floor_id AS floor, name, type, transfer_group_id AS transfer FROM km_map_nodes')->fetchAll();
    $candidates = km_here_qr_candidates($nodes, $floorLabels);
} catch (Throwable $exception) {
    error_log('admin/map-here-qr.php: ' . $exception->getMessage());
    $dbError = km_admin_error_message($exception, '詳しくはサーバーのログを照合してください。');
}

$selected = km_here_qr_selected($_GET['ids'] ?? null, $candidates);
$origin = km_site_url(null, '');
// 上限で切った数(印刷のページで知らせる。黙って消さない。段 77-2)
$chosenCount = is_array($_GET['ids'] ?? null) ? count(array_unique(array_filter($_GET['ids'], 'is_string'))) : 0;

/*
 * ---- 印刷のページ(?print=1)----
 * 管理画面の枠(横の一覧・上の帯)を付けない 1 枚のページ。A4 に 3 列 × 4 段
 *
 * 2026-11-23(地図の検証 #49): 用紙を A4 に決めた(@page)。選んだのが 1〜2 個なら A4 いっぱいの大きなカードにする
 * (1 個は QR 160mm・2 個は 1 枚に 2 つで 110mm)。左上に小さなカードが 1 枚あるだけで、少し離れると 640×480 のカメラでは読めなかった
 */
if (($_GET['print'] ?? '') === '1' && $selected !== []) {
    $kmBig = count($selected) <= 2;
    $kmSheetClass = 'sheet' . ($kmBig ? ' big' : '') . (count($selected) === 1 ? ' one' : '');
    $byId = [];
    foreach ($candidates as $floor => $list) {
        $sameNames = array_count_values(array_column($list, 'name'));
        foreach ($list as $node) {
            // 同じ階に「出入り口」が並ぶと、刷った紙をどこに貼るのか分からない。そのときだけ接続 ID を階の横に出す(紙にも出る。段 77-2)
            $byId[$node['id']] = $node + ['floor' => $floor, 'mark' => $node['transfer'] !== '' && $sameNames[$node['name']] > 1 ? $node['transfer'] : ''];
        }
    }
    ?>
<!DOCTYPE html>
<html lang="ja">
<head>
    <meta charset="UTF-8">
    <title>現在地の QR(印刷)</title>
    <style<?= km_csp_nonce_attr() ?>>
        body { margin: 0; font-family: "Noto Sans JP", sans-serif; color: #0f172a; background: #fff; }
        .bar { padding: 12px 16px; display: flex; gap: 12px; align-items: center; border-bottom: 1px solid #cbd5e1; }
        .cut { color: #b02a37; }
        .sheet { display: grid; grid-template-columns: repeat(3, 1fr); gap: 0; padding: 8mm; }
        .card { border: 1px dashed #94a3b8; padding: 5mm 4mm; text-align: center; break-inside: avoid; page-break-inside: avoid; }
        .card svg { width: 40mm; height: 40mm; }
        .title { font-size: 11pt; font-weight: 700; margin: 0 0 2mm; }
        .name { font-size: 13pt; font-weight: 700; margin: 2mm 0 1mm; overflow-wrap: anywhere; }
        .floor { font-size: 10pt; margin: 0; }
        .hint { font-size: 8pt; color: #475569; margin: 2mm 0 0; }
        .url { font: 8pt ui-monospace, monospace; color: #475569; margin: 2mm 0 0; overflow-wrap: anywhere; user-select: all; }
        @page { size: A4; margin: 10mm; }
        /* 1〜2 個のときの大きなカード(検証 #49)。2 個は A4 の上下に 1 つずつ */
        .sheet.big { grid-template-columns: 1fr; gap: 6mm; }
        .sheet.big .card { padding: 6mm; }
        .sheet.big .card svg { width: 110mm; height: 110mm; }
        .sheet.big.one .card svg { width: 160mm; height: 160mm; }
        .sheet.big .title { font-size: 16pt; }
        .sheet.big .name { font-size: 24pt; }
        .sheet.big .floor { font-size: 15pt; }
        .sheet.big .hint { font-size: 11pt; }
        @media print { .bar, .url { display: none; } .sheet { padding: 0; } }
    </style>
</head>
<body>
    <div class="bar">
        <button type="button" id="km-print">印刷する</button>
        <a href="./map-here-qr.php">選び直す</a>
        <?php if ($chosenCount > KM_HERE_QR_MAX): ?><strong class="cut">選んだ <?= $chosenCount ?> 個のうち、先頭の <?= count($selected) ?> 個だけを並べています(1 回に <?= KM_HERE_QR_MAX ?> 個まで)</strong><?php else: ?><span><?= count($selected) ?> 個</span><?php endif; ?>
    </div>
    <div class="<?= km_e($kmSheetClass) ?>">
        <?php foreach ($selected as $id): ?>
            <?php $node = $byId[$id]; $url = km_here_qr_url($origin, $id); if ($url === null) { continue; } ?>
            <div class="card">
                <p class="title">📍 現在地の QR</p>
                <?= str_replace('アクセスコードの QR', km_e('現在地 ' . $node['name']), km_qr_svg(km_qr_matrix($url, 'M'), 4, 2)) ?>
                <p class="name"><?= km_e($node['name']) ?></p>
                <p class="floor"><?= km_e(($floorLabels[$node['floor']] ?? $node['floor']) . ($node['mark'] !== '' ? '(' . $node['mark'] . ')' : '')) ?></p>
                <p class="hint">スマホのカメラで読むと、ここから行き先までの道順を出せます</p>
                <?php /* NFC のシールに書く URL(画面だけ。印刷には出さない。docs/plan.md「位置を自動で取る方法」) */ ?>
                <p class="url"><?= km_e($url) ?></p>
            </div>
        <?php endforeach; ?>
    </div>
    <script<?= km_csp_nonce_attr() ?>>
        document.getElementById('km-print').addEventListener('click', function () { window.print(); });
    </script>
</body>
</html>
    <?php
    exit;
}

require __DIR__ . '/_inc/partials/head.php';
require __DIR__ . '/_inc/partials/header.php';
require __DIR__ . '/_inc/partials/sidebar.php';
require __DIR__ . '/_inc/partials/page-header.php';
?>
        <!--begin::App Content-->
        <div class="app-content">
          <div class="container-fluid">
            <?php if ($dbError !== null): ?>
              <div class="alert alert-warning" role="alert">データベースに接続できません。<?= km_e($dbError) ?></div>
            <?php endif; ?>
            <div class="alert alert-info d-flex align-items-start" role="alert">
              <i class="bi bi-qr-code me-2 mt-1" aria-hidden="true"></i>
              <div>
                校内の壁や柱に貼る QR を印刷します。来場者がスマホのカメラで読むと、その場所を「今いる場所」にした地図が開き、
                そこから行き先までの道順を出せます(Website は現在地を測れないため)。案内チャットの「現在地から」にも使います。<br>
                貼る場所の地点を選んで「印刷用に並べる」を押してください(1 回に <?= KM_HERE_QR_MAX ?> 個まで。A4 に 12 個。1〜2 個だけ選ぶと A4 いっぱいの大きな QR になり、離れた所からでも読めます)。
                QR の中身は <code><?= km_e($origin) ?>/?here=…</code> です。同じ URL を NFC のシールに書けば、かざすだけでも開きます
                (印刷のページの画面に URL を出します。印刷には出ません)。
              </div>
            </div>
            <?php if (($_GET['print'] ?? '') === '1' && $selected === [] && $dbError === null): ?>
              <div class="alert alert-warning" role="alert">貼る場所を 1 つ以上選んでから「印刷用に並べる」を押してください。</div>
            <?php endif; ?>
            <form method="get" action="./map-here-qr.php">
              <input type="hidden" name="print" value="1">
              <div class="d-flex flex-wrap align-items-center gap-2 mb-3">
                <button type="submit" class="btn btn-primary"><i class="bi bi-printer me-1" aria-hidden="true"></i>印刷用に並べる</button>
                <span class="badge text-bg-primary" data-km-checked="#km-here-qr-list" data-km-checked-max="<?= KM_HERE_QR_MAX ?>"></span>
                <input type="search" class="form-control form-control-sm w-auto" data-km-filter="#km-here-qr-list" placeholder="名前で絞る" aria-label="名前で絞る">
                <span class="text-body-secondary fs-7">出入口・階段・部屋・建物のうち、名前のある地点だけ並べています。</span>
              </div>
              <?php /* 階ごとに折りたたむ(段 53)。閉じても選んだ印は残る */ ?>
              <div class="row" id="km-here-qr-list">
                <?php foreach ($candidates as $floor => $list): ?>
                  <?php $sameNames = array_count_values(array_column($list, 'name')); // 同じ名前が並ぶ階では、接続 ID を添えて見分ける ?>
                  <div class="col-12 col-md-6 col-xl-4">
                    <details class="card mb-3 km-fold" id="km-here-qr-<?= km_e((string) $floor) ?>">
                      <summary class="card-header"><h3 class="card-title mb-0"><?= km_e($floorLabels[$floor] ?? $floor) ?> <span class="text-body-secondary fs-7">(<?= count($list) ?>)</span></h3> <span class="badge text-bg-primary" data-km-checked="#km-here-qr-<?= km_e((string) $floor) ?>"></span></summary>
                      <div class="card-body km-here-qr-list">
                        <?php foreach ($list as $node): ?>
                          <div class="form-check">
                            <input class="form-check-input" type="checkbox" name="ids[]" value="<?= km_e($node['id']) ?>" id="here-<?= km_e($node['id']) ?>">
                            <label class="form-check-label" for="here-<?= km_e($node['id']) ?>"><?= km_e($node['name']) ?><?php if ($node['transfer'] !== '' && $sameNames[$node['name']] > 1): ?> <span class="text-body-secondary fs-7">(<?= km_e($node['transfer']) ?>)</span><?php endif; ?></label>
                          </div>
                        <?php endforeach; ?>
                      </div>
                    </details>
                  </div>
                <?php endforeach; ?>
              </div>
            </form>
          </div>
        </div>
        <!--end::App Content-->
<?php require __DIR__ . '/_inc/partials/footer.php'; ?>
