/*
 * アイコン(段 42。2026-12-17)。絵文字は端末ごとに形と色が違うので、アプリと同じ Material Icons の絵にした。
 *
 * - 形は Main/icons.svg に 1 回だけ置き、ここは <use href="…icons.svg#i-名前"> を作るだけ。PHP は lib/assets.php の km_icon()
 * - 色は文字の色(Main/styles.css の .km-icon)。大きさは文字の大きさに合わせて決まる
 * - 絵は飾り(aria-hidden)。**意味は必ず文字か aria-label で書く**
 * - 置き場(版つき)は、この台本のタグの data-km-sprite で受け取る。**絵を使う台本より先に読む**
 * - 文の中の記号(▲ ▼ ↱ 🏁 ♡ ☆ ✕ ↗ など)は文字のまま
 */
(function (root) {
    'use strict';

    const SVG = 'http://www.w3.org/2000/svg';
    const script = typeof document !== 'undefined' ? document.currentScript : null;
    const SPRITE = (script && script.dataset.kmSprite) || '/Main/icons.svg';

    /** 絵の URL。名前は英小文字・数字・_ だけ(ほかの字は落とす)。**純粋関数** */
    function href(name, sprite) {
        return (sprite || SPRITE) + '#i-' + String(name).replace(/[^a-z0-9_]/g, '');
    }

    /** 絵の HTML(divIcon や詳しい情報のように文字列で組む所)。**純粋関数** */
    function html(name, sprite) {
        const url = href(name, sprite).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
        return '<svg class="km-icon" aria-hidden="true" focusable="false"><use href="' + url + '"></use></svg>';
    }

    /** 絵の要素 */
    function icon(name) {
        const svg = document.createElementNS(SVG, 'svg');
        svg.setAttribute('class', 'km-icon');
        svg.setAttribute('aria-hidden', 'true');
        svg.setAttribute('focusable', 'false');
        const use = document.createElementNS(SVG, 'use');
        use.setAttribute('href', href(name));
        svg.appendChild(use);
        return svg;
    }

    /** 中身を「絵 + 文字」にする。文字は 1 つの節のまま(Main/i18n.js が節ごとに訳す)。その要素を返す */
    function iconText(node, name, text) {
        node.replaceChildren(icon(name), document.createTextNode(' ' + text));
        return node;
    }

    if (typeof module !== 'undefined' && module.exports) {
        module.exports = { href: href, html: html };
        return;
    }
    root.kmIcon = icon;
    root.kmIconHtml = html;
    root.kmIconText = iconText;
}(typeof window !== 'undefined' ? window : globalThis));
