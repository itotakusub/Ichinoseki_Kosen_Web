/*
 * ストリートビュー(360°)の写真を見る(2026-11-07、段 6。利用者の答え「見せ方は B: WebGL」「撮りそろうまで管理者だけ」)。
 *
 * - 写真は正距円筒(横:縦 = 2:1)。地点の詳細の「360°」ボタン(Main/app.js)と、地図編集の地点の窓(admin/assets/js/map-editor.js)から開く
 * - **押すまで写真を取らない**(1 枚 1〜2MB)。取り先は api/panorama.php?h=<ハッシュ>(自分の配信だけ。CSP の img-src 'self')
 * - 表示は WebGL(上下も見られる・指やホイールで拡大)。WebGL が使えない端末では、横に見回すだけの 2D の canvas に落とす(アプリと同じ見え方)
 * - 外の部品は使わない(Pannellum などを置くと、部品の更新を追う手間が増える。利用者の答え「自分で書く」)
 * - 写真の向き(heading)があれば「地図の上」の向きを針で出す。heading は写真の真ん中が地図のどの向きか(地図の上 = 0°・時計回り)
 * - 文は日本語で書き、英語は Main/i18n.js の辞書が置き換える
 * - 計算(KmPanoramaMath)は DOM に触らない純粋な関数。node で試す(scripts/js/panorama.test.js)
 * - 2026-12-23(段 59。ストリートビュー全体計画書の段A・段B): ストリートビューの点から開いたときの**歩く矢印**(walk)と、
 *   管理画面「ストリートビューの点」で写真の向きを決める**道具**(headingTool)。見た目は Main/panorama.css
 */
(function (root) {
    'use strict';

    const PITCH_LIMIT = 85;
    const FOV_MIN = 30;
    const FOV_MAX = 100;
    const FOV_START = 75;
    /** 写真を GPU に載せる大きさの上限(横)。端末の上限(MAX_TEXTURE_SIZE)と小さい方 */
    const TEXTURE_MAX = 8192;
    const KEY_STEP = 5;
    /*
     * 歩く矢印(2026-12-23、段 59 の A。ストリートビュー全体計画書の段A)。同じ階で 30m 以内の写真付きの点へ。
     * 見取り図の 1m は 10 単位(Main/app.js の KM_ROUTE_PX_PER_M・Main/nearby.js と同じ)
     */
    const UNITS_PER_METER = 10;
    const WALK_MAX_UNITS = 30 * UNITS_PER_METER;
    const WALK_MERGE_DEG = 25;
    const WALK_LIMIT = 6;
    const WALK_FIXED_DEG = 12;

    const math = {
        clampPitch(pitch) {
            return Math.max(-PITCH_LIMIT, Math.min(PITCH_LIMIT, Number(pitch) || 0));
        },
        clampFov(fov) {
            return Math.max(FOV_MIN, Math.min(FOV_MAX, Number(fov) || FOV_START));
        },
        /** 0 以上 360 未満へ */
        wrapYaw(yaw) {
            const value = (Number(yaw) || 0) % 360;
            return value < 0 ? value + 360 : value;
        },
        /**
         * 指(マウス)を動かした量 → 向きの変わる量。**写真を掴んで動かす**ので、右へ動かすと左を向く。
         * 1 px あたりの角度は、縦の視野 ÷ 画面の高さ
         */
        dragDelta(dx, dy, fov, height) {
            const perPx = math.clampFov(fov) / Math.max(1, Number(height) || 1);
            return { yaw: -dx * perPx, pitch: dy * perPx };
        },
        /** 2 本の指の間隔の比 → 新しい視野(広げると拡大 = 視野が狭くなる) */
        pinchFov(fov, startDistance, distance) {
            if (!(startDistance > 0) || !(distance > 0)) return math.clampFov(fov);
            return math.clampFov(fov * (startDistance / distance));
        },
        /** ホイール 1 回ぶん(deltaY)→ 新しい視野 */
        wheelFov(fov, deltaY) {
            return math.clampFov(fov * Math.exp((Number(deltaY) || 0) * 0.0015));
        },
        /** いま向いている方角(地図の上 = 0°・時計回り)。写真の向きが無ければ null */
        facing(heading, yaw) {
            if (heading === null || heading === undefined || !Number.isFinite(Number(heading))) return null;
            return math.wrapYaw(Number(heading) + Number(yaw || 0));
        },
        /** 針(地図の上を指す)を回す角度。向いている方角の逆 */
        needleRotation(heading, yaw) {
            const facing = math.facing(heading, yaw);
            return facing === null ? null : math.wrapYaw(-facing);
        },
        /** GPU に載せる大きさ。横:縦 = 2:1 を保ち、上限を超えたら縮める */
        textureSize(width, height, maxSize) {
            const limit = Math.max(256, Math.min(TEXTURE_MAX, Number(maxSize) || TEXTURE_MAX));
            const w = Math.max(1, Number(width) || 1);
            const h = Math.max(1, Number(height) || 1);
            if (w <= limit && h <= limit) return { width: w, height: h, scaled: false };
            const scale = Math.min(limit / w, limit / h);
            return { width: Math.max(1, Math.floor(w * scale)), height: Math.max(1, Math.floor(h * scale)), scaled: true };
        },
        /**
         * 2 点の方角(地図の上 = 0°・時計回り)。座標は Web の形(y は上へ増える)。同じ位置・数でなければ null
         */
        bearing(from, to) {
            const dx = Number(to && to.x) - Number(from && from.x);
            const dy = Number(to && to.y) - Number(from && from.y);
            if (!Number.isFinite(dx) || !Number.isFinite(dy) || (dx === 0 && dy === 0)) return null;
            return math.wrapYaw(Math.atan2(dx, dy) * 180 / Math.PI);
        },
        /** 2 つの方角の差(0〜180) */
        angleGap(a, b) {
            const diff = Math.abs(math.wrapYaw(a) - math.wrapYaw(b));
            return diff > 180 ? 360 - diff : diff;
        },
        /**
         * 歩いて行ける点(段 59 の A)。同じ階・写真あり・自分以外・30m 以内。方角が 25° 以内で重なれば近い方だけ。
         * 近い順に 6 本まで。返すのは [{point, bearing, meters}]
         */
        walkLinks(here, points, opts) {
            // 角の先の点は、まっすぐの方角だと矢印が壁を指す。一覧に廊下の方角(way)がある行き先へは、必ずその方角で出す(段 73)
            const way = here && here.way && typeof here.way === 'object' ? here.way : {};
            const o = opts || {};
            const maxUnits = Number(o.maxUnits) || WALK_MAX_UNITS;
            const mergeDeg = Number(o.mergeDeg) || WALK_MERGE_DEG;
            const limit = Number(o.limit) || WALK_LIMIT;
            if (!here || !Array.isArray(points)) return [];
            // 見通せる点の一覧(to)を持つ点からは、その点へだけ(段 68。矢印が壁を突き抜けないように)
            const sight = Array.isArray(here.to) ? here.to : null;
            const found = [];
            points.forEach((point) => {
                if (!point || point === here || (here.id !== undefined && point.id === here.id)) return;
                if (String(point.floor) !== String(here.floor)) return;
                if (sight && sight.indexOf(point.id) < 0) return;
                if (!Array.isArray(point.panoramas) || !point.panoramas.some((photo) => math.photoSrc(photo))) return;
                const distance = Math.hypot(Number(point.x) - Number(here.x), Number(point.y) - Number(here.y));
                if (!Number.isFinite(distance) || distance <= 0 || distance > maxUnits) return;
                const turn = Object.prototype.hasOwnProperty.call(way, point.id) ? way[point.id] : null;
                found.push({ point: point, bearing: Number.isFinite(turn) ? math.wrapYaw(turn) : math.bearing(here, point), distance: distance, fixed: Number.isFinite(turn) });
            });
            found.sort((a, b) => (Number(b.fixed) - Number(a.fixed)) || (a.distance - b.distance));
            const links = [];
            found.forEach((item) => {
                // 方角が近ければ、近い方の点だけ。必ず出す矢印のそばには、ほとんど重なるときだけ出さない
                if (links.length >= limit || (!item.fixed && links.some((link) => math.angleGap(link.bearing, item.bearing) <= (link.fixed ? WALK_FIXED_DEG : mergeDeg)))) return;
                links.push({
                    point: item.point,
                    fixed: item.fixed,
                    bearing: Math.round(item.bearing * 10) / 10,
                    // 試しの点(to を持つ)は、模式図の長さが本当の距離ではないので出さない(段 68)
                    meters: sight ? null : Math.max(1, Math.round(item.distance / UNITS_PER_METER)),
                });
            });
            return links;
        },
        /** 矢印を回す角度(いま向いている方角から見た、その点の方角)。向きが分からなければ null */
        linkRotation(bearing, facing) {
            if (facing === null || facing === undefined || bearing === null || bearing === undefined) return null;
            return math.wrapYaw(Number(bearing) - Number(facing));
        },
        /** 進んだ先の写真で、向いている方角をそのまま保つ yaw。どちらかの写真に向きが無ければ 0(写真の真ん中) */
        carryYaw(facing, nextHeading) {
            if (facing === null || facing === undefined || nextHeading === null || nextHeading === undefined
                || !Number.isFinite(Number(nextHeading))) return 0;
            return math.wrapYaw(Number(facing) - Number(nextHeading));
        },
        /**
         * 向きを決める道具(段 59 の B)。目印を真ん中の線に合わせたとき、目印の方角 − 回した角度 = 写真の向き。
         * 小数 1 桁(管理画面の入力欄と同じ)
         */
        headingFor(landmarkBearing, yaw) {
            const value = Math.round(math.wrapYaw(Number(landmarkBearing) - Number(yaw || 0)) * 10) / 10;
            return value >= 360 ? 0 : value;
        },
        /** 写真の取り先。ハッシュは 64 字の 16 進だけ通す(ほかは null) */
        photoUrl(hash) {
            return /^[0-9a-f]{64}$/.test(String(hash || '')) ? '/api/panorama.php?h=' + hash : null;
        },
        /**
         * 1 枚の写真の取り先。ふつうは sha256。Beta「ストリートビューの試し」(段 68。Main/map-layers.js)の写真とダミーは still(名前)で、
         * 見取り図と同じ口(api/floor-image.php)から取る
         */
        photoSrc(photo) {
            if (!photo) return null;
            // 1 地点だけ見せるページ(段 70。street.php)。どの写真かはサーバーがトークンから決める
            if (/^[0-9a-f]{48}$/.test(String(photo.oneToken || ''))) return '/street.php?t=' + photo.oneToken + '&photo=1';
            if (/^(?:[1-5]-[0-9]{2}|dummy)$/.test(String(photo.still || ''))) {
                return '/api/floor-image.php?layer=still&piece=' + photo.still + '&v=' + encodeURIComponent(String(photo.ver || ''));
            }
            return math.photoUrl(photo.sha256);
        },
    };

    root.KmPanoramaMath = math;
    if (typeof module !== 'undefined' && module.exports) {
        module.exports = math;
        return;
    }

    const VERTEX = `
attribute vec2 aPos;
varying vec2 vPos;
void main() {
    vPos = aPos;
    gl_Position = vec4(aPos, 0.0, 1.0);
}`;
    // 画面の 1 点ごとに、見ている向き(yaw・pitch)と視野から光の向きを出し、正距円筒の写真の位置を引く(球の網は作らない)
    const FRAGMENT = `
#ifdef GL_FRAGMENT_PRECISION_HIGH
precision highp float;
#else
precision mediump float;
#endif
uniform sampler2D uTex;
uniform float uYaw;
uniform float uPitch;
uniform float uTanHalf;
uniform float uAspect;
varying vec2 vPos;
const float PI = 3.14159265358979;
void main() {
    vec3 d = normalize(vec3(vPos.x * uTanHalf * uAspect, vPos.y * uTanHalf, 1.0));
    float cp = cos(uPitch);
    float sp = sin(uPitch);
    d = vec3(d.x, d.y * cp + d.z * sp, -d.y * sp + d.z * cp);
    float cy = cos(uYaw);
    float sy = sin(uYaw);
    d = vec3(d.x * cy + d.z * sy, d.y, -d.x * sy + d.z * cy);
    float lon = atan(d.x, d.z);
    float lat = asin(clamp(d.y, -1.0, 1.0));
    vec2 uv = vec2(fract(lon / (2.0 * PI) + 0.5), 0.5 - lat / PI);
    gl_FragColor = texture2D(uTex, uv);
}`;

    function el(tag, className, text) {
        const node = document.createElement(tag);
        if (className) node.className = className;
        if (text !== undefined) node.textContent = text;
        return node;
    }

    /** WebGL の描き手。作れなければ null */
    function createGlRenderer(canvas) {
        let gl = null;
        try {
            gl = canvas.getContext('webgl', { antialias: false, preserveDrawingBuffer: false })
                || canvas.getContext('experimental-webgl');
        } catch (error) {
            gl = null;
        }
        if (!gl) return null;
        const compile = (type, source) => {
            const shader = gl.createShader(type);
            gl.shaderSource(shader, source);
            gl.compileShader(shader);
            return gl.getShaderParameter(shader, gl.COMPILE_STATUS) ? shader : null;
        };
        const vs = compile(gl.VERTEX_SHADER, VERTEX);
        const fs = compile(gl.FRAGMENT_SHADER, FRAGMENT);
        if (!vs || !fs) return null;
        const program = gl.createProgram();
        gl.attachShader(program, vs);
        gl.attachShader(program, fs);
        gl.linkProgram(program);
        if (!gl.getProgramParameter(program, gl.LINK_STATUS)) return null;
        gl.useProgram(program);
        const buffer = gl.createBuffer();
        gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
        gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
        const aPos = gl.getAttribLocation(program, 'aPos');
        gl.enableVertexAttribArray(aPos);
        gl.vertexAttribPointer(aPos, 2, gl.FLOAT, false, 0, 0);
        const uniforms = {
            yaw: gl.getUniformLocation(program, 'uYaw'),
            pitch: gl.getUniformLocation(program, 'uPitch'),
            tanHalf: gl.getUniformLocation(program, 'uTanHalf'),
            aspect: gl.getUniformLocation(program, 'uAspect'),
        };
        const texture = gl.createTexture();
        const maxSize = Number(gl.getParameter(gl.MAX_TEXTURE_SIZE)) || 4096;
        let ready = false;
        return {
            kind: 'webgl',
            maxSize: maxSize,
            setImage(source) {
                gl.bindTexture(gl.TEXTURE_2D, texture);
                // 2 の累乗でない大きさでも載るように、端は伸ばすだけ・縮小の段(mipmap)は作らない
                gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
                gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
                gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
                gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
                gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGB, gl.RGB, gl.UNSIGNED_BYTE, source);
                ready = true;
            },
            /** 写真を替えるときに前の写真を消す(読めなかったときに前の写真が残って見えないように) */
            clear() {
                ready = false;
            },
            draw(view) {
                gl.viewport(0, 0, canvas.width, canvas.height);
                gl.clearColor(0, 0, 0, 1);
                gl.clear(gl.COLOR_BUFFER_BIT);
                if (!ready) return;
                gl.uniform1f(uniforms.yaw, view.yaw * Math.PI / 180);
                gl.uniform1f(uniforms.pitch, view.pitch * Math.PI / 180);
                gl.uniform1f(uniforms.tanHalf, Math.tan(view.fov * Math.PI / 360));
                gl.uniform1f(uniforms.aspect, canvas.width / Math.max(1, canvas.height));
                gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
            },
            dispose() {
                gl.deleteTexture(texture);
                gl.deleteBuffer(buffer);
                gl.deleteProgram(program);
                const lose = gl.getExtension('WEBGL_lose_context');
                if (lose) lose.loseContext();
            },
        };
    }

    /** 2D の描き手(WebGL が無いとき)。横に見回すだけ。上下は見られない */
    function createFlatRenderer(canvas) {
        const ctx = canvas.getContext('2d');
        let image = null;
        return {
            kind: 'flat',
            maxSize: TEXTURE_MAX,
            setImage(source) {
                image = source;
            },
            clear() {
                image = null;
            },
            draw(view) {
                ctx.fillStyle = '#000';
                ctx.fillRect(0, 0, canvas.width, canvas.height);
                if (!image) return;
                const iw = image.width;
                const ih = image.height;
                // 縦の視野で倍率を決める(写真の縦 = 180°)
                const scale = (canvas.height / ih) * (180 / view.fov) * 0.6;
                const drawW = iw * scale;
                const drawH = ih * scale;
                const top = (canvas.height - drawH) / 2;
                const centerX = (math.wrapYaw(view.yaw + 180) / 360) * drawW;
                let left = canvas.width / 2 - centerX;
                while (left > 0) left -= drawW;
                for (let x = left; x < canvas.width; x += drawW) ctx.drawImage(image, x, top, drawW, drawH);
            },
            dispose() {
                image = null;
            },
        };
    }

    function loadImage(url) {
        return new Promise((resolve, reject) => {
            const image = new Image();
            image.decoding = 'async';
            image.onload = () => resolve(image);
            image.onerror = () => reject(new Error('load'));
            image.src = url;
        });
    }

    /** 大きすぎる写真は 2D の canvas で縮めてから載せる */
    function fitImage(image, maxSize) {
        const size = math.textureSize(image.naturalWidth || image.width, image.naturalHeight || image.height, maxSize);
        if (!size.scaled) return image;
        const canvas = document.createElement('canvas');
        canvas.width = size.width;
        canvas.height = size.height;
        canvas.getContext('2d').drawImage(image, 0, 0, size.width, size.height);
        return canvas;
    }

    let current = null;

    const validPhotos = (list) => (Array.isArray(list) ? list : []).filter((p) => math.photoSrc(p));

    /**
     * 開く。photos は [{sha256, heading}](地図のデータの node.panoramas)。
     * onClose は閉じたあとに呼ぶ(地図編集で地点の窓を開き直す)。
     * walk(段 59 の A)= { here, points, label(point), onMove(point) }。ストリートビューの点から開いたとき、近くの点への矢印を出す。
     * headingTool(段 59 の B)= { onPick(yaw), onMapTop(yaw) }。管理画面で写真の向きを決めるとき。真ん中に線を出し、決め方を選ぶと閉じて yaw を渡す
     */
    function open(options) {
        let photos = validPhotos(options && options.photos);
        if (photos.length === 0) return false;
        if (current) current.close();

        const returnFocus = (options && options.returnFocus) || document.activeElement;
        const dialog = el('div', 'km-pano');
        dialog.setAttribute('role', 'dialog');
        dialog.setAttribute('aria-modal', 'true');
        dialog.setAttribute('aria-label', '360° 写真');
        const canvas = el('canvas', 'km-pano-canvas');
        canvas.tabIndex = 0;
        canvas.setAttribute('aria-label', '360° 写真。ドラッグか矢印のキーで見回す');
        const bar = el('div', 'km-pano-bar');
        const title = el('span', 'km-pano-title', (options && options.title) || '');
        const count = el('span', 'km-pano-count');
        const prev = el('button', 'km-pano-btn km-pano-prev', '‹');
        prev.type = 'button';
        prev.setAttribute('aria-label', '前の写真');
        const next = el('button', 'km-pano-btn km-pano-next', '›');
        next.type = 'button';
        next.setAttribute('aria-label', '次の写真');
        const close = el('button', 'km-pano-btn km-pano-close', '×');
        close.type = 'button';
        close.setAttribute('aria-label', '閉じる');
        bar.append(title, count, prev, next, close);
        const compass = el('div', 'km-pano-compass');
        const needle = el('span', 'km-pano-needle', '↑');
        needle.setAttribute('aria-hidden', 'true');
        compass.append(needle, el('span', 'km-pano-compass-label', '地図の上'));
        const hint = el('p', 'km-pano-hint', 'ドラッグで見回す・ピンチやホイールで拡大');
        const status = el('p', 'km-pano-status');
        status.setAttribute('role', 'status');
        dialog.append(canvas, bar, compass, hint, status);

        // 歩く矢印(段 59 の A)。矢印はボタン(Tab で選べる)。位置と回転は CSSOM で入れる(style 属性は CSP で使わない)
        const walkOpt = options && options.walk && options.walk.here ? options.walk : null;
        const walk = walkOpt ? { here: walkOpt.here, points: Array.isArray(walkOpt.points) ? walkOpt.points : [] } : null;
        const nameOf = (point) => String((walkOpt && typeof walkOpt.label === 'function' ? walkOpt.label(point) : point && point.label) || '') || 'ストリートビュー';
        const ring = el('div', 'km-pano-walk');
        ring.setAttribute('role', 'group');
        ring.setAttribute('aria-label', '近くのストリートビュー');
        ring.hidden = true;
        let links = [];
        let linkButtons = [];
        if (walk) dialog.append(ring);

        // 向きを決める道具(段 59 の B)。真ん中の黄色の線に目印を合わせてから決め方を選ぶ
        const toolOpt = options && options.headingTool ? options.headingTool : null;
        const toolButtons = [];
        if (toolOpt) {
            const aim = el('div', 'km-pano-aim');
            aim.setAttribute('aria-hidden', 'true');
            const tool = el('div', 'km-pano-tool');
            const pickButton = el('button', 'km-pano-tool-btn', '正面の目印を見取り図で選ぶ');
            pickButton.type = 'button';
            const topButton = el('button', 'km-pano-tool-btn', '正面を地図の上にする');
            topButton.type = 'button';
            const decide = (callback) => {
                const yaw = view.yaw;
                api.close();
                if (typeof callback === 'function') callback(yaw);
            };
            pickButton.addEventListener('click', () => decide(toolOpt.onPick));
            topButton.addEventListener('click', () => decide(toolOpt.onMapTop));
            tool.append(pickButton, topButton);
            toolButtons.push(pickButton, topButton);
            dialog.append(aim, tool);
            dialog.classList.add('km-pano-has-tool');
            hint.textContent = '目印(扉・階段・廊下の奥など)を黄色の線に合わせてから、決め方を選ぶ';
        }
        document.body.appendChild(dialog);
        document.body.classList.add('km-pano-open');

        let renderer = createGlRenderer(canvas);
        if (!renderer) {
            renderer = createFlatRenderer(canvas);
            hint.textContent = 'ドラッグで横に見回す(この端末では上下は見られません)';
        }
        const view = { yaw: 0, pitch: 0, fov: FOV_START };
        let index = Math.max(0, Math.min(photos.length - 1, Number(options && options.start) || 0));
        let frame = 0;
        let loadToken = 0;
        const pointers = new Map();
        let pinchStart = null;

        const paintCompass = () => {
            const rotation = math.needleRotation(photos[index].heading, view.yaw);
            compass.hidden = rotation === null;
            if (rotation !== null) needle.style.transform = 'rotate(' + rotation.toFixed(1) + 'deg)';
        };
        /**
         * 矢印の輪を回す。向いている方角が分かれば、輪(下に寝かせた楕円)の上の、その点の方角の位置へ置いて矢印を回す。
         * 写真に向きが無ければ方角が分からないので、回さずに「名前 約 n m」の札を並べる
         */
        const paintRing = () => {
            if (!walk) return;
            const facing = math.facing(photos[index].heading, view.yaw);
            ring.classList.toggle('is-plain', facing === null);
            links.forEach((link, i) => {
                const button = linkButtons[i];
                const rotation = math.linkRotation(link.bearing, facing);
                const label = button.querySelector('.km-pano-link-label');
                if (rotation === null) {
                    button.style.left = '';
                    button.style.top = '';
                    label.textContent = nameOf(link.point) + (link.meters === null ? '' : ' 約 ' + link.meters + ' m');
                    return;
                }
                const rad = rotation * Math.PI / 180;
                button.style.left = (50 + Math.sin(rad) * 42).toFixed(1) + '%';
                button.style.top = (50 - Math.cos(rad) * 36).toFixed(1) + '%';
                button.querySelector('.km-pano-link-arrow').style.transform = 'rotate(' + rotation.toFixed(1) + 'deg)';
                label.textContent = link.meters !== null ? '約 ' + link.meters + ' m' : (link.point.dummy ? '写真なし' : '進む');
            });
        };
        const draw = () => {
            frame = 0;
            renderer.draw(view);
            paintCompass();
            paintRing();
        };
        const requestDraw = () => {
            if (!frame) frame = window.requestAnimationFrame(draw);
        };
        const resize = () => {
            const ratio = Math.min(window.devicePixelRatio || 1, 2);
            const width = Math.max(1, Math.round(canvas.clientWidth * ratio));
            const height = Math.max(1, Math.round(canvas.clientHeight * ratio));
            if (canvas.width !== width || canvas.height !== height) {
                canvas.width = width;
                canvas.height = height;
            }
            requestDraw();
        };

        /** startYaw は歩いて進んだときだけ(向いている方角を保つ。段 59 の A)。前・次の写真は今までどおり真ん中から */
        const show = async (at, startYaw) => {
            index = (at + photos.length) % photos.length;
            count.textContent = photos.length > 1 ? (index + 1) + ' / ' + photos.length : '';
            prev.hidden = photos.length < 2;
            next.hidden = photos.length < 2;
            view.yaw = math.wrapYaw(startYaw || 0);
            view.pitch = 0;
            view.fov = FOV_START;
            renderer.clear();
            requestDraw();
            status.textContent = '写真を読み込んでいます…';
            const token = ++loadToken;
            try {
                const image = await loadImage(math.photoSrc(photos[index]));
                if (token !== loadToken || !current) return;
                renderer.setImage(fitImage(image, renderer.maxSize));
                status.textContent = '';
            } catch (error) {
                if (token !== loadToken) return;
                status.textContent = '写真を読み込めませんでした。通信の状態を確かめてから開き直してください。';
            }
            requestDraw();
        };

        const turn = (dYaw, dPitch) => {
            view.yaw = math.wrapYaw(view.yaw + dYaw);
            view.pitch = math.clampPitch(view.pitch + dPitch);
            requestDraw();
        };
        const zoomTo = (fov) => {
            view.fov = math.clampFov(fov);
            requestDraw();
        };

        const distance = () => {
            const points = Array.from(pointers.values());
            return points.length < 2 ? 0 : Math.hypot(points[0].x - points[1].x, points[0].y - points[1].y);
        };
        canvas.addEventListener('pointerdown', (event) => {
            canvas.setPointerCapture(event.pointerId);
            pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
            if (pointers.size === 2) pinchStart = { distance: distance(), fov: view.fov };
            canvas.classList.add('is-dragging');
        });
        canvas.addEventListener('pointermove', (event) => {
            const last = pointers.get(event.pointerId);
            if (!last) return;
            const point = { x: event.clientX, y: event.clientY };
            pointers.set(event.pointerId, point);
            if (pointers.size >= 2 && pinchStart) {
                zoomTo(math.pinchFov(pinchStart.fov, pinchStart.distance, distance()));
                return;
            }
            const delta = math.dragDelta(point.x - last.x, point.y - last.y, view.fov, canvas.clientHeight);
            turn(delta.yaw, delta.pitch);
        });
        const release = (event) => {
            pointers.delete(event.pointerId);
            if (pointers.size < 2) pinchStart = null;
            if (pointers.size === 0) canvas.classList.remove('is-dragging');
        };
        canvas.addEventListener('pointerup', release);
        canvas.addEventListener('pointercancel', release);
        canvas.addEventListener('wheel', (event) => {
            event.preventDefault();
            zoomTo(math.wheelFov(view.fov, event.deltaY));
        }, { passive: false });

        /** 歩く矢印を作り直す(開いたとき・進んだとき) */
        const buildRing = () => {
            if (!walk) return;
            links = math.walkLinks(walk.here, walk.points);
            linkButtons = links.map((link) => {
                const button = el('button', 'km-pano-link');
                button.type = 'button';
                button.setAttribute('aria-label', nameOf(link.point) + ' へ進む' + (link.meters === null ? '' : '(約 ' + link.meters + ' m)'));
                button.title = nameOf(link.point);
                const arrow = el('span', 'km-pano-link-arrow', '↑');
                arrow.setAttribute('aria-hidden', 'true');
                button.append(arrow, el('span', 'km-pano-link-label'));
                button.addEventListener('click', () => walkTo(link));
                return button;
            });
            ring.replaceChildren(...linkButtons);
            ring.hidden = links.length === 0;
            paintRing();
        };
        /** 矢印の点へ進む。写真に替え、向いている方角はそのまま(両方の写真に向きがあるとき)。地図もその点へ寄せる(onMove) */
        const walkTo = (link) => {
            const nextPhotos = validPhotos(link.point.panoramas);
            if (nextPhotos.length === 0) return;
            const facing = math.facing(photos[index].heading, view.yaw);
            photos = nextPhotos;
            walk.here = link.point;
            title.textContent = nameOf(link.point);
            show(0, math.carryYaw(facing, photos[0].heading));
            buildRing();
            if (walkOpt && typeof walkOpt.onMove === 'function') walkOpt.onMove(link.point);
            canvas.focus();
        };

        const focusables = () => [canvas].concat(linkButtons, toolButtons, [prev, next, close]).filter((node) => !node.hidden);
        const onKey = (event) => {
            if (event.key === 'Escape') {
                event.preventDefault();
                api.close();
                return;
            }
            if (event.key === 'Tab') {
                // 窓の外へ出さない
                const list = focusables();
                const at = list.indexOf(document.activeElement);
                event.preventDefault();
                list[(at + (event.shiftKey ? list.length - 1 : 1)) % list.length].focus();
                return;
            }
            if (event.target !== canvas) return;
            const moves = {
                ArrowLeft: [-KEY_STEP, 0], ArrowRight: [KEY_STEP, 0], ArrowUp: [0, KEY_STEP], ArrowDown: [0, -KEY_STEP],
            };
            if (moves[event.key]) {
                event.preventDefault();
                turn(moves[event.key][0], moves[event.key][1]);
            } else if (event.key === '+' || event.key === '=') {
                event.preventDefault();
                zoomTo(view.fov - KEY_STEP);
            } else if (event.key === '-') {
                event.preventDefault();
                zoomTo(view.fov + KEY_STEP);
            }
        };
        dialog.addEventListener('keydown', onKey);
        prev.addEventListener('click', () => show(index - 1));
        next.addEventListener('click', () => show(index + 1));
        close.addEventListener('click', () => api.close());
        window.addEventListener('resize', resize);

        const api = {
            close() {
                if (current !== api) return;
                current = null;
                loadToken++;
                if (frame) window.cancelAnimationFrame(frame);
                window.removeEventListener('resize', resize);
                renderer.dispose();
                dialog.remove();
                document.body.classList.remove('km-pano-open');
                if (returnFocus && typeof returnFocus.focus === 'function' && document.contains(returnFocus)) returnFocus.focus();
                if (options && typeof options.onClose === 'function') options.onClose();
            },
            /** 試験・確かめ用(いまの向き) */
            view() {
                return { yaw: view.yaw, pitch: view.pitch, fov: view.fov, renderer: renderer.kind, index: index };
            },
        };
        current = api;
        resize();
        show(index);
        buildRing();
        canvas.focus();
        return true;
    }

    root.KmPanorama = {
        open: open,
        close() {
            if (current) current.close();
        },
        current() {
            return current;
        },
    };
})(typeof window !== 'undefined' ? window : globalThis);
