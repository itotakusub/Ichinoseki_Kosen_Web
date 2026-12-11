/*
 * カメラの景色で今いる場所(段 20-C。2026-11-24)の計算。**純粋関数だけ**(DOM も通信も使わない)。
 *
 * - ストリートビューの写真(正距円筒の 360°)を 8 方向の透視画像に切り出し(perspectiveSample)、
 *   MediaPipe の Image Embedder(MobileNet V3 small)で特徴の数の並び(埋め込み)にする
 * - 埋め込みは L2 で正規化して int8 にする(quantize。1 方向 1024 バイト)。サーバーには base64 で置く
 * - カメラの 1 枚の埋め込みと、写真の全方向を内積(= 余弦の近さ)で比べ、地点ごとの一番近い値で並べる(rankPlaces)
 *
 * 使う側: Main/camera-locate.js(公開の /camera.php)・Main/panorama-embed-admin.js(管理画面)。
 * 試験: src/scripts/js/camera-match.test.js
 */
(function (root) {
    'use strict';

    /** 1 枚の写真から切り出す方向の数(45° ずつ) */
    const VIEWS = 8;
    /** 切り出す画角(横も縦も同じ。スマホのカメラの横の画角に近い値) */
    const FOV_DEG = 70;
    /** 切り出す画像の一辺(モデルの入力と同じ 224) */
    const SAMPLE_SIZE = 224;
    /** 埋め込みの元(モデルの名前と版)。変えたら作り直し(サーバーの表も同じ値を見る) */
    const MODEL = 'mobilenet_v3_small@1';
    /** 候補に出す地点の数 */
    const MAX_CANDIDATES = 3;
    /**
     * これより遠い(近さが小さい)ものは候補に出さない。**仮の値**(写真がそろったら測って直す。status.md 段 20-C)
     */
    const MIN_SCORE = 0.35;

    /** L2 で正規化した Float32Array。長さ 0 のときは 0 のまま */
    function normalize(vec) {
        const out = new Float32Array(vec.length);
        let sum = 0;
        for (let i = 0; i < vec.length; i++) sum += vec[i] * vec[i];
        const norm = Math.sqrt(sum);
        if (!(norm > 0) || !isFinite(norm)) return out;
        for (let i = 0; i < vec.length; i++) out[i] = vec[i] / norm;
        return out;
    }

    /** 正規化して int8(-127〜127)にする */
    function quantize(vec) {
        const unit = normalize(vec);
        const out = new Int8Array(unit.length);
        for (let i = 0; i < unit.length; i++) {
            const v = Math.round(unit[i] * 127);
            out[i] = v > 127 ? 127 : (v < -127 ? -127 : v);
        }
        return out;
    }

    /** 2 つの int8 の並び(どちらも quantize 済み)の近さ(-1〜1)。a の aOffset から dims 個と、b の bOffset から dims 個 */
    function similarity(a, aOffset, b, bOffset, dims) {
        let dot = 0;
        for (let i = 0; i < dims; i++) dot += a[aOffset + i] * b[bOffset + i];
        return dot / (127 * 127);
    }

    const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

    /** Int8Array → base64(ブラウザでも node でも同じ結果) */
    function toBase64(int8) {
        const bytes = new Uint8Array(int8.buffer, int8.byteOffset, int8.byteLength);
        let out = '';
        for (let i = 0; i < bytes.length; i += 3) {
            const n = (bytes[i] << 16) | ((bytes[i + 1] || 0) << 8) | (bytes[i + 2] || 0);
            out += B64[(n >> 18) & 63] + B64[(n >> 12) & 63];
            out += i + 1 < bytes.length ? B64[(n >> 6) & 63] : '=';
            out += i + 2 < bytes.length ? B64[n & 63] : '=';
        }
        return out;
    }

    /** base64 → Int8Array。形が崩れていたら null */
    function fromBase64(text) {
        const s = String(text || '');
        if (s.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(s)) return null;
        const pad = s.endsWith('==') ? 2 : (s.endsWith('=') ? 1 : 0);
        const bytes = new Uint8Array(s.length / 4 * 3 - pad);
        let j = 0;
        for (let i = 0; i < s.length; i += 4) {
            const n = (B64.indexOf(s[i]) << 18) | (B64.indexOf(s[i + 1]) << 12)
                | ((s[i + 2] === '=' ? 0 : B64.indexOf(s[i + 2])) << 6) | (s[i + 3] === '=' ? 0 : B64.indexOf(s[i + 3]));
            if (j < bytes.length) bytes[j++] = (n >> 16) & 255;
            if (j < bytes.length) bytes[j++] = (n >> 8) & 255;
            if (j < bytes.length) bytes[j++] = n & 255;
        }
        return new Int8Array(bytes.buffer);
    }

    /** 切り出す方向(度。0 が写真の中央、右回り) */
    function viewYaws(views) {
        const count = views || VIEWS;
        const out = [];
        for (let i = 0; i < count; i++) out.push(i * 360 / count);
        return out;
    }

    /**
     * 正距円筒の写真から、ある方向の透視画像を切り出す(最近傍)。
     * src: {width, height, data: RGBA の並び}。yaw は写真の中央からの右回りの角度、pitch は上向きが正。
     * 返すのは一辺 size の RGBA(Uint8ClampedArray)
     */
    function perspectiveSample(src, yawDeg, pitchDeg, fovDeg, size) {
        const width = src.width;
        const height = src.height;
        const out = new Uint8ClampedArray(size * size * 4);
        const half = Math.tan((fovDeg * Math.PI / 180) / 2);
        const yaw = yawDeg * Math.PI / 180;
        const pitch = pitchDeg * Math.PI / 180;
        const cy = Math.cos(yaw), sy = Math.sin(yaw), cp = Math.cos(pitch), sp = Math.sin(pitch);
        for (let j = 0; j < size; j++) {
            const y = (1 - 2 * (j + 0.5) / size) * half;
            for (let i = 0; i < size; i++) {
                const x = (2 * (i + 0.5) / size - 1) * half;
                // 上下に傾けてから(x 軸のまわり)、左右に回す(y 軸のまわり)
                const y1 = y * cp + sp;
                const z1 = -y * sp + cp;
                const dx = x * cy + z1 * sy;
                const dz = -x * sy + z1 * cy;
                const lon = Math.atan2(dx, dz);
                const lat = Math.atan2(y1, Math.sqrt(dx * dx + dz * dz));
                let u = Math.floor((lon / (2 * Math.PI) + 0.5) * width);
                let v = Math.floor((0.5 - lat / Math.PI) * height);
                u = ((u % width) + width) % width;
                v = v < 0 ? 0 : (v >= height ? height - 1 : v);
                const from = (v * width + u) * 4;
                const to = (j * size + i) * 4;
                out[to] = src.data[from];
                out[to + 1] = src.data[from + 1];
                out[to + 2] = src.data[from + 2];
                out[to + 3] = 255;
            }
        }
        return out;
    }

    /**
     * サーバーの一覧({model, dims, items:[{node, sha256, vec}]})を、比べられる形にする。
     * モデルが違う・長さが dims の倍数でない・読めないものは落とす
     */
    function decodeIndex(body) {
        const index = body && body.embeddings ? body.embeddings : body;
        const dims = index ? Number(index.dims) : 0;
        if (!index || index.model !== MODEL || !Number.isInteger(dims) || dims < 1 || dims > 4096 || !Array.isArray(index.items)) {
            return { dims: 0, items: [] };
        }
        const items = [];
        index.items.forEach((item) => {
            if (!item || typeof item.node !== 'string' || item.node === '') return;
            const vec = fromBase64(item.vec);
            if (!vec || vec.length === 0 || vec.length % dims !== 0) return;
            items.push({ node: item.node, sha256: String(item.sha256 || ''), vec: vec });
        });
        return { dims: dims, items: items };
    }

    /**
     * カメラの 1 枚(quantize 済み)に近い地点を、近い順に limit 件まで。
     * 地点ごとに、その地点の全部の写真・全部の方向の中で一番近い値を使う。minScore より遠いものは入れない。
     * 返す形: [{node, score, sha256, view}]
     */
    function rankPlaces(query, items, dims, limit, minScore) {
        const best = new Map();
        if (!query || query.length !== dims) return [];
        (items || []).forEach((item) => {
            const views = Math.floor(item.vec.length / dims);
            for (let v = 0; v < views; v++) {
                const score = similarity(query, 0, item.vec, v * dims, dims);
                const current = best.get(item.node);
                if (!current || score > current.score) best.set(item.node, { node: item.node, score: score, sha256: item.sha256, view: v });
            }
        });
        const floor = typeof minScore === 'number' ? minScore : MIN_SCORE;
        return Array.from(best.values())
            .filter((entry) => entry.score >= floor)
            .sort((a, b) => b.score - a.score || (a.node < b.node ? -1 : 1))
            .slice(0, limit || MAX_CANDIDATES);
    }

    const api = {
        VIEWS: VIEWS,
        FOV_DEG: FOV_DEG,
        SAMPLE_SIZE: SAMPLE_SIZE,
        MODEL: MODEL,
        MAX_CANDIDATES: MAX_CANDIDATES,
        MIN_SCORE: MIN_SCORE,
        normalize: normalize,
        quantize: quantize,
        similarity: similarity,
        toBase64: toBase64,
        fromBase64: fromBase64,
        viewYaws: viewYaws,
        perspectiveSample: perspectiveSample,
        decodeIndex: decodeIndex,
        rankPlaces: rankPlaces,
    };
    if (typeof module !== 'undefined' && module.exports) {
        module.exports = api;
        return;
    }
    root.KmCameraMatch = api;
}(typeof self !== 'undefined' ? self : this));
