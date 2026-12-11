"""CSS の書き換え(指示書 §6・試験 6)。"""

from app.css_rewriter import rewrite_declarations, rewrite_stylesheet


def make(url, depth):
    return f"/r/{depth}/{url}"


def test_url_forms():
    css = 'a{background:url(img/a.png)} b{background:url("../b.png")} c{background:url(\'/c.png\')}'
    out = rewrite_stylesheet(css, "https://example.com/css/site.css", make)
    assert 'url("/r/0/https://example.com/css/img/a.png")' in out
    assert 'url("/r/0/https://example.com/b.png")' in out
    assert 'url("/r/0/https://example.com/c.png")' in out


def test_font_face_and_media():
    css = '@font-face{font-family:x;src:url(f.woff2) format("woff2"),local(x)} @media (min-width:1px){d{background:url(d.png)}}'
    out = rewrite_stylesheet(css, "https://cdn.example.net/", make)
    assert 'url("/r/0/https://cdn.example.net/f.woff2") format("woff2")' in out
    assert 'url("/r/0/https://cdn.example.net/d.png")' in out


def test_import_increases_depth_and_stops():
    css = '@import "a.css"; @import url(b.css) screen; x{color:red}'
    out = rewrite_stylesheet(css, "https://example.com/", make, depth=0, max_depth=5)
    assert 'url("/r/1/https://example.com/a.css")' in out
    assert 'url("/r/1/https://example.com/b.css") screen' in out
    deep = rewrite_stylesheet(css, "https://example.com/", make, depth=5, max_depth=5)
    assert "@import" not in deep and "color:red" in deep


def test_charset_dropped_and_data_kept():
    css = '@charset "shift_jis"; e{background:url(data:image/png;base64,AAAA)} f{fill:url(#g)}'
    out = rewrite_stylesheet(css, "https://example.com/", make)
    assert "@charset" not in out
    assert "data:image/png;base64,AAAA" in out
    assert "url(#g)" in out


def test_image_set_and_declarations():
    out = rewrite_declarations('background-image: image-set("a.png" 1x, "b.png" 2x)', "https://example.com/p/", make)
    assert '"/r/0/https://example.com/p/a.png" 1x' in out
    assert '"/r/0/https://example.com/p/b.png" 2x' in out


def test_not_regex_tricks():
    # 文字列の中の url( は URL ではない(正規表現の置き換えなら誤って書き換える)
    css = 'g::after{content:"url(not-a-url.png)"}'
    out = rewrite_stylesheet(css, "https://example.com/", make)
    assert 'content:"url(not-a-url.png)"' in out


def test_invalid_becomes_about_invalid():
    out = rewrite_stylesheet("h{background:url(javascript:alert(1))}", "https://example.com/", make)
    assert "javascript" not in out
