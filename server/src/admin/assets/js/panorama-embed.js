/*
 * ストリートビューの写真の特徴を作る(段 20-C。2026-11-24。admin/panorama-embed.php が module として読む)。
 *
 * 1 枚ずつ: 写真(/api/panorama.php?h=。同じオリジン)を読み → 横 2048 まで縮め → 8 方向の透視画像に切り(Main/camera-match.js の
 * perspectiveSample)→ MediaPipe の Image Embedder で特徴にして int8 に → admin/api/panorama-embed.php へ置く。
 * 公開の /camera.php(Main/camera-locate.js)と**同じモデル・同じ切り方**にすること(違うと比べられない)。
 */
import { FilesetResolver, ImageEmbedder } from '/vendor-web/mediapipe-1.2.2/vision_bundle.mjs';

const MEDIAPIPE = '/vendor-web/mediapipe-1.2.2';
/** 切り出す前に縮める横幅(8 方向 × 224 画素には十分。大きい写真でもメモリを食わない) */
const MAX_SOURCE_WIDTH = 2048;
const M = window.KmCameraMatch;
const csrf = document.querySelector('meta[name="km-csrf"]')?.content ?? '';
const statusEl = document.getElementById('km-pe-status');
const rowsEl = document.getElementById('km-pe-rows');
const missingBtn = document.getElementById('km-pe-missing');
const allBtn = document.getElementById('km-pe-all');

let photos = [];
let info = { model: '', dims: 0, views: 0 };
let canWrite = false;
let busy = false;
let embedderPromise = null;

/** 辞書(ja.js / en.js)の文。無ければ日本語の既定。{name} を差し込む(段 52。調査の F029) */
const tr = (key, fallback, vars = {}) => {
    const raw = globalThis.KmI18n?.t('page.panoramaEmbed.' + key);
    const text = typeof raw === 'string' && raw !== 'page.panoramaEmbed.' + key ? raw : fallback;
    return text.replace(/\{(\w+)\}/g, (match, name) => (name in vars ? String(vars[name]) : match));
};
/** いまの様子。言語を替えたら同じ様子を言い直す */
let status = () => tr('loading', '読み込んでいます…');
const say = (make) => {
    status = make;
    statusEl.textContent = status();
};

function loadEmbedder() {
    if (!embedderPromise) {
        embedderPromise = (async () => {
            const fileset = await FilesetResolver.forVisionTasks(MEDIAPIPE + '/wasm');
            return ImageEmbedder.createFromOptions(fileset, {
                baseOptions: { modelAssetPath: MEDIAPIPE + '/mobilenet_v3_small.tflite', delegate: 'CPU' },
                runningMode: 'IMAGE',
                l2Normalize: true,
                quantize: false,
            });
        })().catch((error) => {
            embedderPromise = null;
            throw error;
        });
    }
    return embedderPromise;
}

function render() {
    rowsEl.replaceChildren();
    photos.forEach((photo) => {
        const row = document.createElement('tr');
        const sha = document.createElement('td');
        const code = document.createElement('code');
        code.textContent = photo.sha256.slice(0, 12) + '…';
        sha.appendChild(code);
        const nodes = document.createElement('td');
        nodes.textContent = photo.nodes.join(', ');
        const state = document.createElement('td');
        const badge = document.createElement('span');
        badge.className = 'badge ' + (photo.embedded ? 'text-bg-success' : 'text-bg-secondary');
        badge.textContent = photo.embedded ? tr('done', '済み') : tr('notYet', 'まだ');
        state.appendChild(badge);
        row.append(sha, nodes, state);
        rowsEl.appendChild(row);
    });
    const done = photos.filter((photo) => photo.embedded).length;
    missingBtn.disabled = busy || !canWrite || done === photos.length;
    allBtn.disabled = busy || !canWrite || photos.length === 0;
}

async function loadList() {
    const response = await fetch('./api/panorama-embed.php', { credentials: 'same-origin', cache: 'no-store' });
    const body = await response.json();
    if (!response.ok || !body.success) throw new Error(body.error || tr('listFailed', '一覧を読めませんでした。'));
    photos = Array.isArray(body.photos) ? body.photos : [];
    info = { model: String(body.model || ''), dims: Number(body.dims) || 0, views: Number(body.views) || 0 };
    canWrite = !!body.canWrite;
    if (info.model !== M.MODEL || info.views !== M.VIEWS) {
        canWrite = false;
        say(() => tr('mismatch', 'サーバーと画面の作り方が合いません。ページを再読み込みしてください。'));
    } else if (photos.length === 0) {
        say(() => tr('noPhotos', '写真がまだありません(写真はアプリの管理版から足します)。'));
    } else {
        const done = photos.filter((photo) => photo.embedded).length;
        say(() => tr('summary', '写真 {total} 枚のうち {done} 枚は作ってあります。', { total: photos.length, done: done })
            + (canWrite ? '' : tr('readOnly', '(読むだけの権限なので作れません)')));
    }
    render();
}

/** 写真を読み、横 MAX_SOURCE_WIDTH までに縮めた画素({width, height, data}) */
async function photoPixels(sha) {
    const response = await fetch('/api/panorama.php?h=' + encodeURIComponent(sha), { credentials: 'same-origin' });
    if (!response.ok) throw new Error('写真を読めませんでした。');
    const bitmap = await createImageBitmap(await response.blob());
    const width = Math.min(MAX_SOURCE_WIDTH, bitmap.width);
    const height = Math.max(1, Math.round(bitmap.height * width / bitmap.width));
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    ctx.drawImage(bitmap, 0, 0, width, height);
    bitmap.close();
    return ctx.getImageData(0, 0, width, height);
}

async function embedPhoto(embedder, sha) {
    const source = await photoPixels(sha);
    const size = M.SAMPLE_SIZE;
    const canvas = document.createElement('canvas');
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext('2d');
    const parts = M.viewYaws(M.VIEWS).map((yaw) => {
        ctx.putImageData(new ImageData(M.perspectiveSample(source, yaw, 0, M.FOV_DEG, size), size, size), 0, 0);
        const first = embedder.embed(canvas).embeddings[0];
        return M.quantize(first.floatEmbedding);
    });
    const dims = parts[0].length;
    if (dims !== info.dims) throw new Error('特徴の大きさがサーバーと合いません(' + dims + ')。');
    const vec = new Int8Array(dims * parts.length);
    parts.forEach((part, i) => vec.set(part, i * dims));
    const response = await fetch('./api/panorama-embed.php', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json', 'X-KM-CSRF': csrf },
        body: JSON.stringify({ sha256: sha, model: M.MODEL, dims: dims, views: parts.length, vec: M.toBase64(vec) }),
    });
    const body = await response.json().catch(() => ({}));
    if (!response.ok || !body.success) throw new Error(body.error || '置けませんでした。');
}

async function run(onlyMissing) {
    if (busy || !canWrite) return;
    const targets = photos.filter((photo) => !onlyMissing || !photo.embedded);
    if (targets.length === 0) return;
    busy = true;
    render();
    let failed = 0;
    try {
        say(() => tr('loadingModel', '探すしくみを読み込んでいます(初めてのときは約 19MB)…'));
        const embedder = await loadEmbedder();
        for (let i = 0; i < targets.length; i++) {
            say(() => tr('progress', '{n} / {total} 枚目を作っています…', { n: i + 1, total: targets.length }));
            try {
                await embedPhoto(embedder, targets[i].sha256);
                targets[i].embedded = true;
            } catch (error) {
                failed++;
                console.warn('特徴を作れませんでした:', targets[i].sha256, error);
            }
            render();
        }
        say(() => (failed === 0
            ? tr('finished', '{n} 枚の特徴を作りました。', { n: targets.length })
            : tr('partial', '{n} 枚作りました。{failed} 枚は作れませんでした(コンソールに理由)。', { n: targets.length - failed, failed: failed })));
    } catch (error) {
        console.warn(error);
        say(() => tr('modelFailed', '探すしくみを読み込めませんでした。ページを再読み込みしてください。'));
    } finally {
        busy = false;
        render();
    }
}

missingBtn.addEventListener('click', () => run(true));
allBtn.addEventListener('click', () => run(false));
document.addEventListener(globalThis.KmI18n?.event ?? 'changed.km.lang', () => {
    statusEl.textContent = status();
    render();
});
loadList().catch((error) => say(() => error.message || tr('listFailed', '一覧を読めませんでした。')));
