/*
 * 1 地点だけ見せるリンク(2026-12-24、段 70。admin/street-view.php)。
 * 地点を選ぶと下見の写真を替える・360° で確かめる・リンクをコピーする。作る・止めるはフォームの送信(PHP)
 */
(function () {
    'use strict';
    // リンクのコピー。data-km-copy に欄の id(1 地点のリンクと、学校の中を歩く 3D のリンク = 段 76)
    document.querySelectorAll('[data-km-copy]').forEach((copy) => {
        copy.addEventListener('click', async () => {
            const field = document.getElementById(copy.dataset.kmCopy);
            field.select();
            try {
                await navigator.clipboard.writeText(field.value);
                copy.textContent = 'コピーしました';
            } catch (error) {
                // 選んだままにしておくので、手でコピーできる
                copy.textContent = 'Ctrl + C でコピー';
            }
        });
    });

    const card = document.querySelector('[data-km-street-one]');
    if (!card) return;
    const select = card.querySelector('[data-km-street-one-point]');
    const preview = card.querySelector('[data-km-street-one-preview]');
    const photo = () => ({ still: select.value, ver: card.dataset.ver || '' });

    if (select && preview) {
        const show = () => {
            const url = window.KmPanoramaMath && window.KmPanoramaMath.photoSrc(photo());
            if (url) preview.src = url;
        };
        select.addEventListener('change', show);
        show();
        card.querySelector('[data-km-street-one-look]').addEventListener('click', (event) => {
            window.KmPanorama.open({ photos: [photo()], title: select.options[select.selectedIndex].text, returnFocus: event.currentTarget });
        });
    }

})();
