/*
 * 色分けの画像(地図の正本)から、見せる見取り図(線画)と区画の種類の画像を作って置く(2026-12-07、段 34-1)。
 * ふだんは `map-source-build.ps1` から呼ぶ(前の絵を Old へ写し、WebP も作り直す)。決まりは `map-source-lib.js`。
 *
 *   node scripts/map-source-build.js --source <正本のフォルダ> --src <server/src> --drawable <アプリの res/drawable> [--dry-run]
 *
 * 書く先: Web の線画 `src/Main/Picture/…`・種類 `src/Main/Picture/paint/…`、アプリの線画 `drawable/<名前>`・種類 `drawable/paint_<名前>`。
 * 正本そのものはリポジトリにもサーバーにも入れない(利用者の決め 12-07)。
 */
'use strict';

const fs = require('fs');
const path = require('path');
const lib = require('./map-source-lib.js');
const auto = require('../src/Main/auto-paths.js');

function arg(name) {
    const i = process.argv.indexOf(name);
    return i >= 0 ? process.argv[i + 1] : null;
}

const sourceDir = arg('--source');
const srcDir = arg('--src');
const drawableDir = arg('--drawable');
const dryRun = process.argv.includes('--dry-run');
if (!sourceDir || !srcDir || !drawableDir) {
    console.error('使い方: node scripts/map-source-build.js --source <正本> --src <server/src> --drawable <res/drawable> [--dry-run]');
    process.exit(2);
}

const missing = lib.MAP_SOURCES.filter((e) => !fs.existsSync(path.join(sourceDir, e.source))).map((e) => e.source);
if (missing.length) {
    console.error('正本が足りません: ' + missing.join('・'));
    process.exit(1);
}

let failed = 0;
for (const entry of lib.MAP_SOURCES) {
    const source = lib.decodePng(fs.readFileSync(path.join(sourceDir, entry.source)));
    if (source.width !== entry.width || source.height !== entry.height) {
        console.error(`  NG  ${entry.source}: 大きさが ${source.width}x${source.height}(${entry.width}x${entry.height} のはず。地点の座標がこの大きさに乗っている)`);
        failed++;
        continue;
    }
    const { width, height } = source;
    const kinds = auto.paintKinds(source.rgba, width, height);
    // 歩かせない所(12-08。濃い灰のかたまり)は、線画では白・種類の画像では空白。網は正本の色を読むので通れないまま
    const noWalk = lib.noWalkMask(source.rgba, width, height);
    const lines = lib.lineArt(source.rgba, width, height, kinds, noWalk);
    const paint = lib.paintImage(width, height, kinds, noWalk);
    const noWalkCount = noWalk.reduce((n, v) => n + v, 0);
    // 色分けの黒線は、新しい線画ですべて黒(網の照合が 100% になる)
    let sourceLines = 0;
    let keptLines = 0;
    for (let p = 0; p < width * height; p++) {
        if (kinds[p] !== lib.PAINT.LINE) continue;
        sourceLines++;
        if (lines[p * 4] < 64) keptLines++;
    }
    // 前の線画との違い(初回は旧原本。違うのは利用者が直した所と透かしだけのはず)
    const webFile = path.join(srcDir, entry.web);
    let diff = '前の線画なし';
    if (fs.existsSync(webFile)) {
        const old = lib.decodePng(fs.readFileSync(webFile));
        if (old.width === width && old.height === height) {
            const c = lib.compareLines(old.rgba, lines, width, height);
            diff = `前と同じ黒 ${c.both}・前だけ ${c.onlyA}・新だけ ${c.onlyB}`;
        }
    }
    const linePng = lib.encodePng(width, height, lines);
    const paintPng = lib.encodePng(width, height, paint);
    const targets = lib.paintTargets(entry);
    if (!dryRun) {
        fs.mkdirSync(path.dirname(path.join(srcDir, targets.web)), { recursive: true });
        fs.writeFileSync(webFile, linePng);
        fs.writeFileSync(path.join(srcDir, targets.web), paintPng);
        fs.writeFileSync(path.join(drawableDir, entry.app), linePng);
        fs.writeFileSync(path.join(drawableDir, targets.app), paintPng);
    }
    const ratio = sourceLines ? (keptLines / sourceLines * 100).toFixed(1) : '0';
    console.log(`  OK  ${entry.source} → ${entry.web}(線画 ${(linePng.length / 1024).toFixed(1)} KB・種類 ${(paintPng.length / 1024).toFixed(1)} KB・黒線 ${ratio}%・${diff}${noWalkCount ? `・歩かせない所 ${noWalkCount} 画素` : ''})`);
}
console.log(dryRun ? '(--dry-run: 書いていません)' : `書きました(${lib.MAP_SOURCES.length - failed} 枚)`);
process.exit(failed ? 1 : 0);
