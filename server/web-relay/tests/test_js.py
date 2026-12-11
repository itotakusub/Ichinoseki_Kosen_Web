"""移動の書き換え・文字コード・付け足しの項目(段 17-3。2026-11-21。価格.com の検索と Google の確かめ)。外へはつながない。"""

import time
from urllib.parse import parse_qs, quote, urlsplit

import httpx
import pytest
from fastapi.testclient import TestClient

from app.fetcher import Fetcher
from app.html_rewriter import HtmlRewriter, page_charset
from app.js_rewriter import TARGET, rewrite_script, rewrite_script_bytes
from app.main import COOKIE_NAME, create_app
from app.security import derive_key, sign


class Chunks(httpx.AsyncByteStream):
    def __init__(self, data: bytes) -> None:
        self.data = data

    async def __aiter__(self):
        for i in range(0, len(self.data), 4096):
            yield self.data[i:i + 4096]


# ------------------------------------------------------------------ js_rewriter


@pytest.mark.parametrize("src, want", [
    ('window.location.href = "/search_results/" + q + "/";', TARGET + '.href= "/search_results/" + q + "/";'),
    ("location.href=url", TARGET + ".href=url"),
    ("document.location.href = u", TARGET + ".href= u"),
    ("top.location.replace(u)", TARGET + ".replace(u)"),
    ("location.assign( u )", TARGET + ".assign( u )"),
    ("window.location = href;", TARGET + ".href= href;"),
    ("if(a){location=b}", "if(a){" + TARGET + ".href=b}"),
    ("location.search = '?q=1'", TARGET + ".search= '?q=1'"),
])
def test_location_assignments_are_redirected(src, want):
    assert rewrite_script(src) == want


@pytest.mark.parametrize("src", [
    "if (location.href == x) {}",          # 比べ
    "if (location.href === x) {}",
    "var u = location.href;",               # 読む
    "var location = 1; let location2 = 2;",  # 宣言
    "e.location.href = x",                  # 別名(替えられない)
    "a = location; a.replace(b)",           # Google の形(行き先が中継の URL なのでよい)
    "obj.mylocation.href = 1",
    "location.reload()",
])
def test_other_uses_are_left_alone(src):
    assert rewrite_script(src) == src


def test_script_bytes_follow_browser_charset_order():
    sjis = 'var w="検索"; window.location.href="/s/"+w;'.encode("cp932")
    out, changed = rewrite_script_bytes(sjis, None, "cp932")
    assert changed and out.decode("utf-8") == 'var w="検索"; ' + TARGET + '.href="/s/"+w;'
    # 替える所が無くても、元が Shift_JIS なら UTF-8 にして返す(中継したページは UTF-8 なので)
    out, changed = rewrite_script_bytes('var w="価格";'.encode("cp932"), None, "cp932")
    assert changed and out.decode("utf-8") == 'var w="価格";'
    # 見出しの charset が先・BOM はもっと先
    out, _ = rewrite_script_bytes('a="é";location="/x"'.encode("latin-1"), "iso-8859-1", "cp932")
    assert out.decode("utf-8").startswith('a="é";')
    out, _ = rewrite_script_bytes(b"\xef\xbb\xbfvar a='\xe3\x81\x82';", None, "cp932")
    assert out.decode("utf-8") == "var a='あ';"
    # UTF-8 で替える所が無ければ、元のバイトのまま(読めないバイトも壊さない)
    raw = b"console.log('\xff')"
    assert rewrite_script_bytes(raw, None, None) == (raw, False)


def test_page_charset_names():
    assert page_charset("Shift_JIS") == "cp932" and page_charset("windows-31j") == "cp932"
    assert page_charset("EUC-JP") == "euc_jp"
    assert page_charset("utf-8") is None and page_charset("UTF8") is None and page_charset(None) is None
    assert page_charset("no-such-charset") is None


# ------------------------------------------------------------------ html_rewriter


def rewriter(seen: list):
    def make_res(url, depth, charset=None):
        seen.append((url, charset))
        return "/resource?id=" + str(len(seen))
    return HtmlRewriter(lambda u: "/fetch?url=" + quote(u, safe=""), make_res, 5,
                        lambda base, depth, charset=None: "/*shim " + str(charset) + "*/")


def test_sjis_page_scripts_forms_and_handlers():
    page = ('<html><head><meta charset="Shift_JIS"><script src="/s.js"></script>'
            '<script>function go(){ window.location.href = "/search_results/" + q; }</script>'
            '<script type="application/ld+json">{"location":"x","a":"location.href=1"}</script></head>'
            '<body><form action="/search" method="get"><input name="q"></form>'
            '<button onclick="location.href=\'/a\'">a</button><img src="/i.png"></body></html>').encode("cp932")
    seen: list = []
    out = rewriter(seen).rewrite(page, "https://kakaku.example/", None)
    assert ("https://kakaku.example/s.js", "cp932") in seen
    assert ("https://kakaku.example/i.png", None) in seen  # 画像に文字コードは要らない
    assert TARGET + '.href= "/search_results/" + q;' in out
    assert '{"location":"x","a":"location.href=1"}' in out  # JSON は替えない
    assert 'onclick="' + TARGET.replace('"', "&quot;") + ".href='/a'\"" in out
    assert '<input name="__relay_cs" type="hidden" value="cp932"/>' in out
    assert "/*shim cp932*/" in out


def test_utf8_page_has_no_charset_hints():
    seen: list = []
    out = rewriter(seen).rewrite(b'<html><head><meta charset="utf-8"><script src="/s.js"></script></head>'
                                 b'<body><form><input name="q"></form></body></html>', "https://a.example/", None)
    assert seen == [("https://a.example/s.js", None)]
    assert "__relay_cs" not in out and "/*shim None*/" in out


# ------------------------------------------------------------------ 通しで(/fetch・/resource)

SJIS_JS = 'var label="検索"; function search(){ window.location.href = "/search_results/" + label + "/"; }'.encode("cp932")
BIG_JS = b"var a=1;location.href='/x';" + b"/*" + b"x" * (64 * 1024) + b"*/"
seen: list[httpx.Request] = []


def handler(request: httpx.Request) -> httpx.Response:
    seen.append(request)
    path = request.url.path
    if path == "/":
        body = ('<html><head><meta http-equiv="Content-Type" content="text/html; charset=Shift_JIS">'
                '<script src="/s.js"></script></head><body>価格</body></html>').encode("cp932")
        return httpx.Response(200, stream=Chunks(body), headers={"content-type": "text/html"})
    if path == "/s.js":
        return httpx.Response(200, stream=Chunks(SJIS_JS), headers={"content-type": "application/x-javascript"})
    if path == "/big.js":
        return httpx.Response(200, stream=Chunks(BIG_JS), headers={"content-type": "text/javascript"})
    return httpx.Response(200, stream=Chunks(b"ok"), headers={"content-type": "text/plain"})


@pytest.fixture
def client(settings):
    seen.clear()
    from dataclasses import replace
    small = replace(settings, html_max_bytes=64 * 1024)
    app = create_app(small, Fetcher(small, transport=httpx.MockTransport(handler)))
    with TestClient(app, base_url="https://acsess.example.jp", client=("127.0.0.1", 50000)) as c:
        c.cookies.set(COOKIE_NAME, sign(derive_key(settings.secret, "cookie"), "relay-cookie",
                                        {"v": 1, "sub": "abcdef123", "ip": "*", "exp": int(time.time()) + 600}),
                      domain="acsess.example.jp")
        yield c


HDR = {"x-real-ip": "203.0.113.5"}


def test_sjis_js_is_read_with_page_charset_and_rewritten(client):
    page = client.get("/fetch?url=" + quote("https://kakaku.example/", safe=""), headers=HDR)
    assert page.status_code == 200 and "価格" in page.text and '"cs":"cp932"' in page.text
    src = page.text.split('<script src="', 1)[1].split('"', 1)[0]
    js = client.get(src.replace("&amp;", "&"), headers=HDR)
    assert js.status_code == 200 and js.headers["content-type"] == "text/javascript; charset=utf-8"
    assert js.text == 'var label="検索"; function search(){ ' + TARGET + '.href= "/search_results/" + label + "/"; }'


def test_big_js_streams_unchanged(client, settings):
    token = sign(derive_key(settings.secret, "page"), "relay-page",
                 {"v": 1, "sub": "abcdef123", "ip": "*", "exp": int(time.time()) + 600, "d": 0})
    r = client.get("/x?" + str(httpx.QueryParams({"t": token, "k": "e", "u": "https://kakaku.example/big.js"})), headers=HDR)
    assert r.status_code == 200 and r.content == BIG_JS  # 上限(ここでは 64KB)を超えたら書き換えない
    assert "content-encoding" not in r.headers


def test_x_element_uses_charset_param(client, settings):
    token = sign(derive_key(settings.secret, "page"), "relay-page",
                 {"v": 1, "sub": "abcdef123", "ip": "*", "exp": int(time.time()) + 600, "d": 0})
    r = client.get("/x?" + str(httpx.QueryParams({"t": token, "k": "e", "c": "cp932", "u": "https://kakaku.example/s.js"})), headers=HDR)
    assert r.status_code == 200 and 'var label="検索";' in r.text


def test_form_is_resent_in_page_charset(client):
    r = client.get("/fetch", params={"__relay_url": "https://kakaku.example/search", "__relay_cs": "cp932", "q": "価格 &"}, headers=HDR)
    assert r.status_code == 200
    assert seen[-1].url.raw_path == b"/search?q=%89%BF%8Ai+%26"  # Shift_JIS で
    r = client.get("/fetch", params={"__relay_url": "https://kakaku.example/search", "__relay_cs": "cp932", "q": "😀"}, headers=HDR)
    assert seen[-1].url.raw_path == b"/search?q=%26%23128512%3B"  # 書けない字は &#…;(ブラウザと同じ)
    client.get("/fetch", params={"__relay_url": "https://kakaku.example/search", "q": "価格"}, headers=HDR)
    assert seen[-1].url.raw_path == b"/search?q=%E4%BE%A1%E6%A0%BC"  # 無ければ UTF-8(今までどおり)


def test_fetch_passes_extra_query_to_target(client):
    # Google の確かめ: ページの JS が location.href(中継の URL)に sg_ss と sei を足して戻ってくる
    url = "https://www.google.example/search?q=" + quote("今日の天気")
    r = client.get("/fetch?url=" + quote(url, safe="") + "&sg_ss=TOKEN%2B1&sei=abc", headers=HDR)
    assert r.status_code == 200
    sent = seen[-1].url
    assert sent.path == "/search" and parse_qs(urlsplit(str(sent)).query) == {"q": ["今日の天気"], "sg_ss": ["TOKEN+1"], "sei": ["abc"]}
    client.get("/fetch?url=" + quote("https://a.example/p#frag", safe="") + "&x=1", headers=HDR)
    assert str(seen[-1].url) == "https://a.example/p?x=1"
