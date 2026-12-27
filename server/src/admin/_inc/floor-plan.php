<?php
declare(strict_types=1);

if (!defined('KM_ADMIN')) {
    http_response_code(404);
    exit;
}

/**
 * 見取り図に、線と点を重ねて出す部品(2026-12-27、段 77-2)。
 *
 * 使う所: ダッシュボード(絵だけ)・地図データの点検の「届かない地点」。
 *
 * - 絵は公開の地図と同じ**色分けした床**(lib/map-data.php と同じ関数で URL を作る。色分けが無ければ線だけの床)
 * - 線と点は SVG の属性で書く(CSP で style 属性が使えないため)。JS は要らない
 * - 地点の座標は y が上向き、SVG は下向きなので、ここで上下を入れ替える
 * - 見取り図は**模式図**。点の位置は分かるが、距離や広さは読み取れない
 *
 * 見た目は assets/css/km-admin.css の .km-plan
 */

/**
 * 1 つの階の絵の URL と座標の範囲。階か絵が無ければ null。範囲が分からなければ width・height は 0(絵だけ出せる)。
 *
 * @return array{id:string, label:string, url:string, width:float, height:float}|null
 */
function km_admin_floor_plan(PDO $pdo, string $floorId): ?array
{
    require_once dirname(__DIR__, 2) . '/lib/map-data.php';
    require_once dirname(__DIR__, 2) . '/lib/area-paint.php';
    $statement = $pdo->prepare('SELECT label, svg_path FROM km_map_floors WHERE id = ?');
    $statement->execute([$floorId]);
    $row = $statement->fetch(PDO::FETCH_ASSOC);
    if (!is_array($row) || (string) $row['svg_path'] === '') {
        return null;
    }
    $plainUrl = km_map_floor_image_endpoint($floorId, (string) $row['svg_path']);
    $size = false;
    try {
        $bounds = $pdo->prepare('SELECT coord_width, coord_height FROM km_map_floor_bounds WHERE floor_id = ?');
        $bounds->execute([$floorId]);
        $size = $bounds->fetch(PDO::FETCH_ASSOC);
    } catch (Throwable $exception) {
        // 範囲の表がまだ無い(移行の前)。絵だけ出す
    }

    return [
        'id' => $floorId,
        'label' => (string) $row['label'],
        'url' => km_area_paint_url($floorId, $plainUrl, km_area_paint_records($pdo)[$floorId] ?? null) ?? $plainUrl,
        'width' => is_array($size) ? (float) $size['coord_width'] : 0.0,
        'height' => is_array($size) ? (float) $size['coord_height'] : 0.0,
    ];
}

/**
 * 絵の上に重ねる SVG。**純粋関数**。範囲の外の点は出さない。
 *
 * @param list<array{0:float, 1:float, 2:float, 3:float}> $segments 線(x1, y1, x2, y2)
 * @param list<array{x:float, y:float, title:string, href?:string}> $dots 点
 */
function km_admin_floor_plan_svg(float $width, float $height, array $segments, array $dots, string $label): string
{
    $n = static fn (float $v): string => (string) round($v, 1);
    $e = static fn (string $v): string => htmlspecialchars($v, ENT_QUOTES | ENT_SUBSTITUTE, 'UTF-8');
    $path = '';
    foreach ($segments as [$x1, $y1, $x2, $y2]) {
        $path .= 'M' . $n($x1) . ' ' . $n($height - $y1) . 'L' . $n($x2) . ' ' . $n($height - $y2);
    }
    $html = '<svg class="km-plan-marks" viewBox="0 0 ' . $n($width) . ' ' . $n($height) . '" preserveAspectRatio="none" role="group" aria-label="' . $e($label) . '">';
    if ($path !== '') {
        $html .= '<path class="km-plan-line" d="' . $path . '" />';
    }
    foreach ($dots as $dot) {
        if ($dot['x'] < 0 || $dot['x'] > $width || $dot['y'] < 0 || $dot['y'] > $height) {
            continue;
        }
        // 点の大きさは階の範囲に合わせる(校舎は 1600、建物の中は 600)
        $circle = '<circle class="km-plan-dot" cx="' . $n($dot['x']) . '" cy="' . $n($height - $dot['y']) . '" r="' . $n($width * 0.014) . '"><title>' . $e($dot['title']) . '</title></circle>';
        $html .= isset($dot['href']) ? '<a href="' . $e($dot['href']) . '" aria-label="' . $e($dot['title']) . '">' . $circle . '</a>' : $circle;
    }

    return $html . '</svg>';
}
