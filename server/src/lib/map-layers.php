<?php

declare(strict_types=1);

/**
 * 地図のレイヤー(航空写真・詳細図)と、ストリートビューの試し(2026-12-24、段 68。Beta)。
 *
 * 学内を 360° カメラで撮った物から手元で作った絵を `Main/Picture/layers/` に置き、api/floor-image.php が**地図の錠の内側から**配る
 * (`Main/Picture/*` の直リンクは nginx が 404 にする)。DB は使わない。作る道具は 3DGS\auto3dgs の make_layers.py・make_street.py・make_dummy.py
 *
 *   layers.json  … 階ごとの廊下(枠・長さ・幅・天井・扉の数)
 *   street.json  … ストリートビューの点(位置・向き・見通せる点)。dummy は写真がまだ無い所
 *   <廊下>.photo.webp / <廊下>.detail.svg / <点>.pano.webp / dummy.pano.webp
 *
 * **写真は GitHub の控えに載せない**(公開の Ichinoseki_Kosen_Web は tools/sync-from-website.ps1、非公開の Ichinoseki_Kosen_Full は tools/sync-full-mirror.ps1 がこのフォルダを外す。後の方は 2026-12-26 から)
 */

const KM_MAP_LAYER_DIR = __DIR__ . '/../Main/Picture/layers';

/** 種類ごとの、名前の形とファイルの終わり。形に合わない名前は開かない(../ などで外へ出さない) */
const KM_MAP_LAYER_KINDS = [
    'photo' => ['/^[1-5]-[a-z]+[0-9]?$/D', '.photo.webp'],
    'detail' => ['/^[1-5]-[a-z]+[0-9]?$/D', '.detail.svg'],
    'still' => ['/^(?:[1-5]-[0-9]{2}|dummy)$/D', '.pano.webp'],
];

/** 絵の場所。種類か名前の形が違う・ファイルが無ければ null */
function km_map_layer_file(string $kind, string $piece, string $dir = KM_MAP_LAYER_DIR): ?string
{
    $rule = KM_MAP_LAYER_KINDS[$kind] ?? null;
    if ($rule === null || preg_match($rule[0], $piece) !== 1) {
        return null;
    }
    $path = $dir . '/' . $piece . $rule[1];
    return is_file($path) ? $path : null;
}

/**
 * 画面へ渡す一覧。どちらかのファイルが無い・読めないときは、その分だけ空。
 * ver は中身が変わったら変わる印(絵の URL に付けて、端末に残った古い絵を使わせない)
 *
 * @return array{ver: string, floors: object|array<string, mixed>, points: list<mixed>}
 */
function km_map_layers_index(string $dir = KM_MAP_LAYER_DIR): array
{
    $read = static function (string $name) use ($dir): array {
        $path = $dir . '/' . $name;
        $body = is_file($path) ? json_decode((string) file_get_contents($path), true) : null;
        return is_array($body) ? $body : [];
    };
    $stamp = '';
    foreach (glob($dir . '/*') ?: [] as $path) {
        $stamp .= basename($path) . ':' . filesize($path) . ':' . filemtime($path) . "\n";
    }
    $floors = $read('layers.json')['floors'] ?? null;
    $points = $read('street.json')['points'] ?? null;
    return [
        'ver' => substr(hash('sha256', $stamp), 0, 12),
        'floors' => is_array($floors) && $floors !== [] ? $floors : new stdClass(),
        'points' => is_array($points) ? array_values($points) : [],
    ];
}