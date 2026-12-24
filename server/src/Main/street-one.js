/*
 * ストリートビューを 1 地点だけ見せるページ(street.php)の動き(2026-12-24、段 70)。
 *
 * 開いたらそのまま 360° を出す。× で閉じたあとは「写真を見る」でもう一度開ける。
 * 向き(heading)は渡さない。地図を見られない人には「地図の上」の針の意味が無いため
 */
(function () {
    'use strict';
    const button = document.querySelector('[data-km-street-one]');
    if (!button || !window.KmPanorama) return;
    const open = () => window.KmPanorama.open({
        photos: [{ oneToken: button.dataset.token }],
        title: button.dataset.title || '',
        returnFocus: button,
    });
    button.addEventListener('click', open);
    open();
})();
