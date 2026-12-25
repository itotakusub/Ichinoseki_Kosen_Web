<?php

declare(strict_types=1);

/**
 * サーバーに残っている教職員の氏名をすべて消す(2026-12-25、段 72。lib/occupant-policy.php)。
 *
 *   docker compose exec -T -u www-data web php scripts/occupant-erase.php          下見(数を出すだけ)
 *   docker compose exec -T -u www-data web php scripts/occupant-erase.php --yes    消す
 *
 * **2026-12-25 より前の控えから DB や uploads/ を戻したときは、これを流す**(控えには氏名が残っている)。
 * 消すのは 3 か所: km_map_nodes の occupant_name・uploads/ の配布用の地図(app-map-*.json)・配布の作り置き(cache/app-map)。
 * 氏名そのものは画面にも記録にも出さない。部屋の名前・番号には触らない。
 */

if (PHP_SAPI !== 'cli') {
    http_response_code(404);
    exit;
}

require_once __DIR__ . '/../lib/db.php';
require_once __DIR__ . '/../lib/app-map.php';
require_once __DIR__ . '/../lib/app-map-cache.php';
require_once __DIR__ . '/../lib/occupant-policy.php';
require_once __DIR__ . '/../lib/admin-log.php';

$apply = in_array('--yes', $argv, true);
$pdo = km_db();
$count = static fn (): int => (int) $pdo->query("SELECT COUNT(*) FROM km_map_nodes WHERE COALESCE(occupant_name, '') <> ''")->fetchColumn();

$inTable = $count();
echo "地点の表: {$inTable} 件\n";
$files = [];
foreach (glob(rtrim(km_app_map_storage_dir(km_app_map_config()), '/') . '/app-map-*.json') ?: [] as $path) {
    $raw = (string) file_get_contents($path);
    $clean = km_occupant_strip_json($raw);
    if ($clean !== $raw) {
        $files[$path] = $clean;
    }
}
echo '配布用の地図: ' . count($files) . " 個\n";
// 作り置きは中を見ずに全部消してよい(次に取りに来たときに作り直される)
$cached = glob(km_app_map_cache_dir() . '/*.json') ?: [];
echo '作り置き: ' . count($cached) . " 個\n";

if (!$apply) {
    echo "下見だけです。消すには --yes を付けてください。\n";
    exit(0);
}

$erased = (int) $pdo->exec("UPDATE km_map_nodes SET occupant_name = NULL WHERE COALESCE(occupant_name, '') <> ''");
foreach ($files as $path => $clean) {
    if (file_put_contents($path, $clean, LOCK_EX) !== strlen($clean)) {
        fwrite(STDERR, '書き直せませんでした: ' . basename($path) . "\n");
        exit(1);
    }
}
foreach ($cached as $path) {
    @unlink($path);
}
$GLOBALS['KM_USER'] = ['sub' => 'cli', 'name' => 'ホストの台本'];
km_admin_log_record('content', 'map.occupant_erase', "地点 {$erased} 件・配布用の地図 " . count($files) . ' 個');
echo "消しました(地点 {$erased} 件)。残り: " . $count() . " 件\n";
exit($count() === 0 ? 0 : 1);
