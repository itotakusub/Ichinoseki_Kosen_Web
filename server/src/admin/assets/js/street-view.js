/*
 * ストリートビューの点(2026-11-28、段 28-1。admin/street-view.php)。
 *
 * - 見取り図の上に点を置く(位置は data-x・data-y。Web の座標で y は上へ増える → 画面の上からの割合に直す)
 * - 見取り図を押すと、その位置を「点を置く」の x・y に入れ、赤い点を出す
 * 位置は CSSOM(element.style)で入れる(HTML の style 属性は CSP で使わない)。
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

    box.addEventListener('click', (event) => {
        // 置いてある点を押したときは、その点の一覧へ飛ぶ(リンクのまま)
        if (event.target.closest('a.km-sv-dot')) return;
        const rect = box.getBoundingClientRect();
        if (rect.width <= 0 || rect.height <= 0 || !inputX || !inputY) return;
        const x = (event.clientX - rect.left) / rect.width * width;
        const y = height - (event.clientY - rect.top) / rect.height * height;
        inputX.value = Math.min(width, Math.max(0, x)).toFixed(2);
        inputY.value = Math.min(height, Math.max(0, y)).toFixed(2);
        showNew();
        if (label) label.focus();
    });
    [inputX, inputY].forEach((input) => input && input.addEventListener('input', showNew));
})();
