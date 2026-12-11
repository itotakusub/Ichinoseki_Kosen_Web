/*
 * カメラの景色で今いる場所(段 20-C。2026-11-24。公開の /camera.php が module として読む)。
 *
 * 流れ: 一覧(api/map-data.php?embeddings=1)を読む → 「カメラを起こす」で背面のカメラと MediaPipe を起こす →
 * 「この景色で探す」で 1 コマの真ん中の正方形を 224×224 にして特徴を作り、写真の特徴と比べる(Main/camera-match.js)→
 * 近い地点を 3 つまで出す → 選ぶと `/?here=<地点の id>`(アプリの WebView ではアプリがこの移動を受け取る)。
 *
 * - **映像は送らない・残さない。** 通信はこのページと同じオリジンだけ(CSP の connect-src 'self')。
 *   MediaPipe が Google へ送ろうとする使い方の記録は CSP が止める(vendor-web/mediapipe-1.2.2/NOTICE.md)
 * - カメラは押したときだけ起こし、止める・画面を離れる・ページを閉じると必ず止める(Main/entry.js の QR と同じ)
 * - 文言は日本語で書き、英語の画面では i18n.js の見張りが訳す。地点の名前だけは英語の名前(nameEn)をここで選ぶ
 */
import { FilesetResolver, ImageEmbedder } from '/vendor-web/mediapipe-1.2.2/vision_bundle.mjs';

const MEDIAPIPE = '/vendor-web/mediapipe-1.2.2';
const M = window.KmCameraMatch;
const page = document.querySelector('.km-camera');
const statusEl = page.querySelector('.km-camera-status');
const stage = page.querySelector('.km-camera-stage');
const video = page.querySelector('.km-camera-video');
const startBtn = document.getElementById('km-camera-start');
const shotBtn = document.getElementById('km-camera-shot');
const stopBtn = document.getElementById('km-camera-stop');
const results = document.getElementById('km-camera-results');

let index = { dims: 0, items: [] };
let places = {};
let embedderPromise = null;
let stream = null;

const english = () => !!(window.KmI18n && window.KmI18n.lang === 'en');
const say = (text) => { statusEl.textContent = text; };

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

function stopCamera() {
    if (stream) stream.getTracks().forEach((track) => track.stop());
    stream = null;
    video.srcObject = null;
    stage.hidden = true;
    shotBtn.hidden = true;
    stopBtn.hidden = true;
    startBtn.hidden = false;
}

async function loadIndex() {
    let body = null;
    try {
        const response = await fetch('/api/map-data.php?embeddings=1', { credentials: 'same-origin', cache: 'no-store' });
        body = response.ok ? await response.json() : null;
    } catch (error) {
        body = null;
    }
    index = M.decodeIndex(body);
    places = body && body.embeddings && body.embeddings.places && typeof body.embeddings.places === 'object' ? body.embeddings.places : {};
    if (index.items.length === 0) {
        startBtn.disabled = true;
        say('まだ使えません。ストリートビューの写真がそろうと使えるようになります。');
        return;
    }
    startBtn.disabled = false;
    say('「カメラを起こす」を押して、まわりの景色を映してください。');
}

async function startCamera() {
    results.replaceChildren();
    if (!navigator.mediaDevices || typeof navigator.mediaDevices.getUserMedia !== 'function') {
        say('このブラウザではカメラを使えません。');
        return;
    }
    startBtn.hidden = true;
    say('カメラを起こしています…');
    try {
        const got = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: 'environment' } }, audio: false });
        stream = got;
        video.srcObject = got;
        stage.hidden = false;
        await video.play();
        stopBtn.hidden = false;
        say('探すしくみを読み込んでいます(初めてのときは約 19MB)…');
        await loadEmbedder();
        if (!stream) return;
        shotBtn.hidden = false;
        say('廊下の先や目印になる物を映して「この景色で探す」を押してください。');
    } catch (error) {
        stopCamera();
        say(error && error.name === 'NotAllowedError' ? 'カメラを使えませんでした(許可されていません)。' : 'カメラを使えませんでした。');
    }
}

/** 今のコマの真ん中の正方形を、モデルの入力の大きさにした canvas */
function frameCanvas() {
    const size = M.SAMPLE_SIZE;
    const canvas = document.createElement('canvas');
    canvas.width = size;
    canvas.height = size;
    const width = video.videoWidth;
    const height = video.videoHeight;
    const side = Math.min(width, height);
    canvas.getContext('2d').drawImage(video, (width - side) / 2, (height - side) / 2, side, side, 0, 0, size, size);
    return canvas;
}

function placeLabel(id) {
    const place = places[id] || {};
    const name = english() && place.nameEn ? place.nameEn : (place.name || id);
    let floor = String(place.floorLabel || '');
    if (english() && window.KmI18n && typeof window.KmI18n.translate === 'function') floor = window.KmI18n.translate(floor);
    if (!floor) return name;
    return english() ? name + ' (' + floor + ')' : name + '(' + floor + ')';
}

function showResults(ranked) {
    results.replaceChildren();
    if (ranked.length === 0) {
        say('似た場所が見つかりませんでした。向きを変えて、もう一度押してください。');
        return;
    }
    say('近い順に出しています。今いる場所を選んでください(違うときは、向きを変えてもう一度)。');
    ranked.forEach((entry) => {
        const item = document.createElement('li');
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'km-camera-pick';
        const name = document.createElement('span');
        name.className = 'km-camera-pick-name';
        // 名前はここで言語を選んである(見張りに訳させない)
        name.setAttribute('translate', 'no');
        name.textContent = placeLabel(entry.node);
        const score = document.createElement('span');
        score.className = 'km-camera-pick-score';
        score.textContent = '近さ ' + Math.round(Math.max(0, entry.score) * 100) + '%';
        button.append(name, score);
        button.addEventListener('click', () => {
            stopCamera();
            // ストリートビューの点(段 28-1)は経路の端にならないので、近くの地点(places の here)を今いる場所にする
            const place = places[entry.node] || {};
            window.location.href = '/?here=' + encodeURIComponent(place.here || entry.node);
        });
        item.appendChild(button);
        results.appendChild(item);
    });
}

async function search() {
    if (!stream || !video.videoWidth) return;
    shotBtn.disabled = true;
    say('比べています…');
    try {
        const embedder = await loadEmbedder();
        const result = embedder.embed(frameCanvas());
        const first = result && result.embeddings && result.embeddings[0];
        if (!first || !first.floatEmbedding) throw new Error('no embedding');
        showResults(M.rankPlaces(M.quantize(first.floatEmbedding), index.items, index.dims, M.MAX_CANDIDATES));
    } catch (error) {
        console.warn('カメラの景色を比べられませんでした:', error);
        say('比べられませんでした。もう一度押してください。');
    } finally {
        shotBtn.disabled = false;
    }
}

startBtn.addEventListener('click', startCamera);
shotBtn.addEventListener('click', search);
stopBtn.addEventListener('click', () => {
    stopCamera();
    say('カメラを止めました。');
});
document.addEventListener('visibilitychange', () => {
    if (document.hidden && stream) {
        stopCamera();
        say('カメラを止めました(画面を離れたため)。');
    }
});
window.addEventListener('pagehide', stopCamera);
loadIndex();
