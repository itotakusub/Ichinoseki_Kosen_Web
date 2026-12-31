<?php
declare(strict_types=1);

if (!defined('KM_ADMIN')) {
    http_response_code(404);
    exit;
}

/**
 * 見取り図に、線と点を重ねて出す部品(2026-12-27、段 77-2)。
 *
 * 使う所: ダッシュボード(絵だけ)・地図データの点検の「届かない地点」・チャートの「よく行かれた場所」。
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
 * @param list<array{x:float, y:float, title:string, href?:string, rank?:int, weight?:float}> $dots 点。
 *   rank があれば、赤い点の代わりに順位の番号つきの丸(1 位を最後に描いて上に出す)。weight = 1 位との比(0〜1)で、多いほど大きい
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
    // 順位の丸は、下の順位から描く
    usort($dots, static fn (array $a, array $b): int => ($b['rank'] ?? 0) <=> ($a['rank'] ?? 0));
    foreach ($dots as $dot) {
        if ($dot['x'] < 0 || $dot['x'] > $width || $dot['y'] < 0 || $dot['y'] > $height) {
            continue;
        }
        if (isset($dot['rank'])) {
            // 大きさは「幅 1600 の図」で決めて、階の範囲に合わせて縮める(校舎と建物の中で同じ大きさに見える)
            $html .= '<g class="km-plan-rank" transform="translate(' . $n($dot['x']) . ' ' . $n($height - $dot['y']) . ') scale(' . round($width / 1600, 4) . ')"><g>'
                . '<circle r="' . $n(26 + 18 * sqrt(max(0.0, min(1.0, (float) ($dot['weight'] ?? 0))))) . '" /><text text-anchor="middle" dominant-baseline="central">' . (int) $dot['rank'] . '</text>'
                . '<title>' . $e($dot['title']) . '</title></g></g>';
            continue;
        }
        // 点の大きさは階の範囲に合わせる(校舎は 1600、建物の中は 600)
        $circle = '<circle class="km-plan-dot" cx="' . $n($dot['x']) . '" cy="' . $n($height - $dot['y']) . '" r="' . $n($width * 0.014) . '"><title>' . $e($dot['title']) . '</title></circle>';
        $html .= isset($dot['href']) ? '<a href="' . $e($dot['href']) . '" aria-label="' . $e($dot['title']) . '">' . $circle . '</a>' : $circle;
    }

    return $html . '</svg>';
}
