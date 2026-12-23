/*
 * ストリートビューの点(2026-11-28、段 28-1。admin/street-view.php)。
 *
 * - 見取り図の上に点を置く(位置は data-x・data-y。Web の座標で y は上へ増える → 画面の上からの割合に直す)
 * - 見取り図を押すと、その位置を「点を置く」の x・y に入れ、赤い点を出す
 * 位置は CSSOM(element.style)で入れる(HTML の style 属性は CSP で使わない)。
 * - 2026-12-23(段 59 の B): 写真の向きを決める道具。下の「写真の向きを決める道具」の節
 */
(function () {
    'use strict';
    const box = document.querySelector('[data-km-sv-map]');
    if (!box) return;
    const width = Number(box.dataset.coordWidth) || 0;
    const height = Number(box.dataset.coordHeight) || 0;
    if (width <= 0 || height <= 0) return;

    function place(el, x, y) {
        el.style.left = (x / width * 100) + '%';
        el.style.top = ((height - y) / height * 100) + '%';
    }

    box.querySelectorAll('.km-sv-dot[data-x]').forEach((dot) => {
        place(dot, Number(dot.dataset.x), Number(dot.dataset.y));
    });

    const marker = box.querySelector('[data-km-sv-new]');
    const inputX = document.querySelector('[data-km-sv-x]');
    const inputY = document.querySelector('[data-km-sv-y]');
    const label = document.getElementById('km-sv-label');

    function showNew() {
        if (!marker || !inputX || !inputY) return;
        const x = Number(inputX.value);
        const y = Number(inputY.value);
        if (inputX.value === '' || inputY.value === '' || !Number.isFinite(x) || !Number.isFinite(y)) {
            marker.hidden = true;
            return;
        }
        place(marker, x, y);
        marker.hidden = false;
    }

    /** 押した位置 → 見取り図の座標(y は上へ増える)。測れなければ null */
    function pointAt(event) {
        const rect = box.getBoundingClientRect();
        if (rect.width <= 0 || rect.height <= 0) return null;
        return {
            x: (event.clientX - rect.left) / rect.width * width,
            y: height - (event.clientY - rect.top) / rect.height * height,
        };
    }

    /*
     * ======== 写真の向きを決める道具(2026-12-23、段 59 の B)========
     * 「向きを決める」→ 360° を開く(Main/panorama-viewer.js の headingTool)。目印を真ん中の黄色の線に合わせてから
     * - 正面の目印を見取り図で選ぶ: 見取り図に撮った位置の紫の点を出し、目印の位置を押してもらう。向き = 目印の方角 − 回した角度
     * - 正面を地図の上にする: 向き = 0 − 回した角度
     * どちらも入力欄に入れるだけ。**送信はしない**(「向きを保存」を押すまで保存しない)
     */
    const math = window.KmPanoramaMath;
    const shot = box.querySelector('[data-km-sv-shot]');
    const note = box.querySelector('[data-km-sv-pick-note]');
    let picking = null;

    function stopPicking() {
        if (!picking) return null;
        const state = picking;
        picking = null;
        box.classList.remove('is-picking');
        if (shot) shot.hidden = true;
        if (note) {
            note.hidden = true;
            note.textContent = '';
        }
        return state;
    }
    function startPicking(state) {
        if (!shot || !note) return;
        picking = state;
        place(shot, state.x, state.y);
        shot.hidden = false;
        note.textContent = '線に合わせた目印の位置を、見取り図で押してください(Esc でやめる)';
        note.hidden = false;
        box.classList.add('is-picking');
        box.scrollIntoView({ block: 'center', behavior: 'smooth' });
    }
    function fillHeading(input, value) {
        input.value = String(value);
        input.classList.add('km-sv-heading-filled');
        input.focus();
    }
    document.querySelectorAll('[data-km-sv-heading-tool]').forEach((button) => {
        button.addEventListener('click', () => {
            const input = document.getElementById(button.dataset.target || '');
            if (!input || !math || !window.KmPanorama) return;
            stopPicking();
            const x = Number(button.dataset.x);
            const y = Number(button.dataset.y);
            window.KmPanorama.open({
                title: (button.dataset.label || '') + ' の向きを決める',
                photos: [{ sha256: button.dataset.sha256 || '', heading: null }],
                returnFocus: button,
                headingTool: {
                    onPick: (yaw) => startPicking({ x: x, y: y, yaw: yaw, input: input, button: button }),
                    onMapTop: (yaw) => fillHeading(input, math.headingFor(0, yaw)),
                },
            });
        });
    });
    document.addEventListener('keydown', (event) => {
        if (event.key !== 'Escape' || !picking) return;
        const state = stopPicking();
        if (state && state.button) state.button.focus();
    });

    box.addEventListener('click', (event) => {
        // 目印を選んでいる間は、押した位置で向きを入れる(点のリンクも飛ばない)
        if (picking) {
            event.preventDefault();
            const at = pointAt(event);
            const landmark = at && math.bearing({ x: picking.x, y: picking.y }, at);
            if (landmark === null || landmark === undefined) return;
            const state = stopPicking();
            fillHeading(state.input, math.headingFor(landmark, state.yaw));
            return;
        }
        // 置いてある点を押したときは、その点の一覧へ飛ぶ(リンクのまま)
        if (event.target.closest('a.km-sv-dot')) return;
        const at = pointAt(event);
        if (!at || !inputX || !inputY) return;
        const x = at.x;
        const y = at.y;
        inputX.value = Math.min(width, Math.max(0, x)).toFixed(2);
        inputY.value = Math.min(height, Math.max(0, y)).toFixed(2);
        showNew();
        if (label) label.focus();
    });
    [inputX, inputY].forEach((input) => input && input.addEventListener('input', showNew));
})();
