"""HTML の書き換え(指示書 §5・試験 5)。"""

from bs4 import BeautifulSoup

from app.html_rewriter import HtmlRewriter, split_srcset


def page(url):
    return "/fetch?url=" + url


def res(url, depth):
    return f"/r/{depth}/{url}"


def rewrite(html, url="https://example.com/dir/page.html", depth=0, max_depth=5):
    return BeautifulSoup(HtmlRewriter(page, res, max_depth).rewrite(html, url, None, depth), "html.parser")


def test_resources_and_relative_urls():
    s = rewrite(
        '<img src="a.png" srcset="b.png 1x, /c.png 2x"><script src="//cdn.example.net/x.js"></script>'
        '<link rel="stylesheet" href="../s.css"><source src="v.mp4"><video poster="p.jpg"></video>'
        '<audio src="a.mp3"></audio>'
    )
    assert s.img["src"] == "/r/0/https://example.com/dir/a.png"
    assert s.img["srcset"] == "/r/0/https://example.com/dir/b.png 1x, /r/0/https://example.com/c.png 2x"
    assert s.script["src"] == "/r/0/https://cdn.example.net/x.js"
    assert s.find("link", rel="stylesheet")["href"] == "/r/0/https://example.com/s.css"
    assert s.source["src"] == "/r/0/https://example.com/dir/v.mp4"
    assert s.video["poster"] == "/r/0/https://example.com/dir/p.jpg"
    assert s.audio["src"] == "/r/0/https://example.com/dir/a.mp3"


def test_base_element_is_used_then_removed():
    s = rewrite('<head><base href="https://other.example/base/"></head><img src="x.png">')
    assert s.find("base") is None
    assert s.img["src"] == "/r/0/https://other.example/base/x.png"


def test_links_and_forms():
    s = rewrite(
        '<a href="next.html#top">n</a><a href="#here">h</a><a href="javascript:alert(1)">j</a>'
        '<a href="mailto:a@example.com">m</a>'
        '<form action="/search?q=old" method="get"><input name="q"></form>'
        '<form action="/login" method="post"><input name="p"></form>'
    )
    links = s.find_all("a")
    assert links[0]["href"] == "/fetch?url=https://example.com/dir/next.html#top"
    assert links[1]["href"] == "#here"
    assert links[2]["href"] == "#"
    assert links[3]["href"] == "mailto:a@example.com"
    get_form, post_form = s.find_all("form")
    assert get_form["action"] == "/fetch"
    assert get_form.find("input", attrs={"name": "__relay_url"})["value"] == "https://example.com/search"
    assert post_form["action"] == "/post-unsupported" and post_form["method"] == "get"
    assert post_form.find("input").get("name") is None  # 入力したものを送らせない


def test_iframe_depth():
    assert rewrite('<iframe src="f.html"></iframe>').iframe["src"] == "/r/1/https://example.com/dir/f.html"
    assert rewrite('<iframe src="f.html"></iframe>', depth=5).iframe["src"] == "about:blank"


def test_dangerous_meta_and_attrs_removed():
    s = rewrite(
        '<head><meta http-equiv="refresh" content="0;url=https://evil.example/">'
        '<meta http-equiv="Content-Security-Policy" content="default-src *"><meta charset="shift_jis"></head>'
        '<script src="x.js" integrity="sha384-x" nonce="n" crossorigin="use-credentials"></script>'
    )
    assert s.find("meta", attrs={"http-equiv": "refresh"}) is None
    assert s.find("meta", attrs={"http-equiv": "Content-Security-Policy"}) is None
    assert s.find("meta", charset=True)["charset"] == "utf-8"
    assert s.find("meta", attrs={"name": "referrer"})["content"] == "no-referrer"
    assert not {"integrity", "nonce", "crossorigin"} & set(s.script.attrs)


def test_style_attr_and_block():
    s = rewrite('<div style="background:url(bg.png)"></div><style>p{background:url(/p.png)}</style>')
    assert 'url("/r/0/https://example.com/dir/bg.png")' in s.div["style"]
    assert 'url("/r/0/https://example.com/p.png")' in s.style.string


def test_data_urls_kept():
    s = rewrite('<img src="data:image/gif;base64,R0lGOD">')
    assert s.img["src"] == "data:image/gif;base64,R0lGOD"


def test_charset_bytes():
    html = "<p>日本語</p>".encode("shift_jis")
    out = HtmlRewriter(page, res).rewrite(html, "https://example.com/", "shift_jis")
    assert "日本語" in out


def test_split_srcset_with_commas_in_url():
    assert split_srcset("a.png?x=1,2 1x, b.png 2x") == [("a.png?x=1,2", "1x"), ("b.png", "2x")]
    assert split_srcset("only.png") == [("only.png", "")]
