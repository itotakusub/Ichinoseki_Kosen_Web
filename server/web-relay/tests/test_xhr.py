"""ページの JS が実行時に作る URL(段 17-2。2026-11-21。/x と app/shim.js)。外へはつながない(httpx.MockTransport)。"""

import json
import re
import shutil
import subprocess
import time
from pathlib import Path

import httpx
import pytest
from fastapi.testclient import TestClient

from app.fetcher import Fetcher
from app.main import COOKIE_NAME, SHIM_SOURCE, create_app, shim_script
from app.security import derive_key, sign


class Chunks(httpx.AsyncByteStream):
    """まだ読んでいない流れ(tests/test_fetcher.py と同じ。content= の bytes は読み済みになり、流す口で使えない)。"""

    def __init__(self, data: bytes) -> None:
        self.data = data

    async def __aiter__(self):
        for i in range(0, len(self.data), 4):
            yield self.data[i:i + 4]


PAGE = b"""<!doctype html><html><head><script src="/app.js"></script></head>
<body><div class="model-list-wrap"><a href="" data-key="primeurl"></a></div></body></html>"""

seen: list[httpx.Request] = []


def handler(request: httpx.Request) -> httpx.Response:
    seen.append(request)
    assert "cookie" not in request.headers and "authorization" not in request.headers
    path = request.url.path
    if path == "/gamepc":
        return httpx.Response(200, content=PAGE, headers={"content-type": "text/html; charset=utf-8"})
    if path == "/api/rank" and request.method in ("GET", "HEAD"):
        return httpx.Response(200, stream=Chunks(b'{"returnCode": "000000", "url": "/TC30/MC1.html"}'),
                              headers={"content-type": "application/json", "set-cookie": "s=1"})
    if path == "/api/products" and request.method == "POST":
        got = json.dumps({"got": request.content.decode(), "type": request.headers.get("content-type")}).encode()
        return httpx.Response(200, stream=Chunks(got), headers={"content-type": "application/json"})
    if path == "/api/html":
        return httpx.Response(200, stream=Chunks(b"<p><img src='/x.png'></p>"), headers={"content-type": "text/html"})
    if path == "/post-303" and request.method == "POST":
        return httpx.Response(303, headers={"location": "/api/rank"})
    if path == "/post-307":
        return httpx.Response(307, headers={"location": "/api/products"})
    if path == "/frame":
        return httpx.Response(200, content=b"<html><head></head><body>f</body></html>", headers={"content-type": "text/html"})
    return httpx.Response(404, content=b"nf", headers={"content-type": "text/plain"})


@pytest.fixture
def app(settings):
    seen.clear()
    return create_app(settings, Fetcher(settings, transport=httpx.MockTransport(handler)))


@pytest.fixture
def client(app):
    with TestClient(app, base_url="https://acsess.example.jp", client=("127.0.0.1", 50000)) as c:
        yield c


def page_token(settings, ip="203.0.113.5", exp_in=600, depth=0):
    return sign(derive_key(settings.secret, "page"), "relay-page",
                {"v": 1, "sub": "abcdef123", "ip": ip, "exp": int(time.time()) + exp_in, "d": depth})


def xurl(token: str, kind: str, url: str) -> str:
    return "/x?" + httpx.QueryParams({"t": token, "k": kind, "u": url}).__str__()


HDR = {"x-real-ip": "203.0.113.5"}


def gate(app, uri: str, real_ip: str = "203.0.113.5") -> int:
    with TestClient(app, base_url="https://acsess.example.jp", client=("127.0.0.1", 50000)) as c:
        return c.get("/gate", headers={"x-original-uri": uri, "x-real-ip": real_ip}).status_code


def test_gate_checks_page_token_and_ip(app, settings):
    good = page_token(settings)
    assert gate(app, xurl(good, "f", "https://example.com/api/rank")) == 204
    assert gate(app, xurl(good, "f", "https://example.com/api/rank"), real_ip="198.51.100.9") == 403  # 別の IP
    assert gate(app, xurl(page_token(settings, exp_in=-1), "f", "https://example.com/")) == 403  # 期限切れ
    assert gate(app, xurl(good[:-2] + "AA", "f", "https://example.com/")) == 403  # 改ざん
    # Cookie の鍵で作った札では通らない(用途ごとに鍵が違う)
    cookie_like = sign(derive_key(settings.secret, "cookie"), "relay-page",
                       {"v": 1, "sub": "abcdef123", "ip": "*", "exp": int(time.time()) + 600, "d": 0})
    assert gate(app, xurl(cookie_like, "f", "https://example.com/")) == 403
    assert gate(app, "/x?k=f&u=https%3A%2F%2Fexample.com%2F") == 403


def test_fetch_kind_passes_json_through_with_cors(client, settings):
    r = client.get(xurl(page_token(settings), "f", "https://example.com/api/rank"), headers=HDR)
    assert r.status_code == 200
    assert r.json() == {"returnCode": "000000", "url": "/TC30/MC1.html"}  # 書き換えない(ページの JS が読む形のまま)
    assert r.headers["access-control-allow-origin"] == "*"
    assert "set-cookie" not in r.headers and r.headers["cache-control"] == "private, no-store"


def test_fetch_kind_does_not_rewrite_html(client, settings):
    r = client.get(xurl(page_token(settings), "f", "https://example.com/api/html"), headers=HDR)
    assert r.status_code == 200 and r.text == "<p><img src='/x.png'></p>"
    assert r.headers["content-security-policy"] == "sandbox allow-scripts allow-forms allow-popups"


def test_post_from_page_js_is_relayed(client, settings):
    body = json.dumps({"paramList": [{"pid": "MC19966", "q": "", "kflg": ""}]})
    r = client.post(xurl(page_token(settings), "f", "https://example.com/api/products"), headers={**HDR, "content-type": "application/json"},
                    content=body)
    assert r.status_code == 200
    assert r.json() == {"got": body, "type": "application/json"}
    sent = seen[-1]
    assert sent.method == "POST" and set(k.lower() for k in sent.headers) <= {
        "host", "accept", "accept-language", "accept-encoding", "user-agent", "content-type", "content-length", "connection"}
    # ページの見出し(x-requested-with など)や中継の Cookie は相手へ渡さない
    assert "x-real-ip" not in sent.headers and "x-requested-with" not in sent.headers


def test_post_limits(client, settings):
    token = page_token(settings)
    url = xurl(token, "f", "https://example.com/api/products")
    big = client.post(url, headers={**HDR, "content-type": "application/json"}, content=b"x" * (64 * 1024 + 1))
    assert big.status_code == 413 and big.headers["access-control-allow-origin"] == "*"
    bad_type = client.post(url, headers={**HDR, "content-type": "multipart/form-data; boundary=x"}, content=b"--x--")
    assert bad_type.status_code == 415
    element_post = client.post(xurl(token, "e", "https://example.com/api/products"), headers={**HDR, "content-type": "application/json"},
                               content=b"{}")
    assert element_post.status_code == 405
    assert not any(req.method == "POST" for req in seen)  # どれも相手へは送っていない


def test_post_redirects(client, settings):
    token = page_token(settings)
    ok = client.post(xurl(token, "f", "https://example.com/post-303"), headers={**HDR, "content-type": "text/plain"}, content=b"a")
    assert ok.status_code == 200 and ok.json()["returnCode"] == "000000"
    assert seen[-1].method == "GET"  # 303 のあとは GET でたどる
    no = client.post(xurl(token, "f", "https://example.com/post-307"), headers={**HDR, "content-type": "text/plain"}, content=b"a")
    assert no.status_code == 502


def test_preflight(client, settings):
    r = client.options(xurl(page_token(settings), "f", "https://example.com/api/products"),
                       headers={**HDR, "access-control-request-method": "POST", "access-control-request-headers": "content-type, x-requested-with"})
    assert r.status_code == 204
    assert r.headers["access-control-allow-origin"] == "*"
    assert r.headers["access-control-allow-headers"] == "content-type, x-requested-with"
    assert "POST" in r.headers["access-control-allow-methods"]
    odd = client.options(xurl(page_token(settings), "f", "https://example.com/"), headers={**HDR, "access-control-request-headers": "a\r\nb: c"})
    assert "access-control-allow-headers" not in odd.headers


def test_x_needs_valid_kind_token_and_url(client, settings):
    assert client.get(xurl(page_token(settings), "z", "https://example.com/api/rank"), headers=HDR).status_code == 403
    assert client.get(xurl(page_token(settings, ip="198.51.100.9"), "f", "https://example.com/api/rank"), headers=HDR).status_code == 403
    internal = client.get(xurl(page_token(settings), "f", "http://127.0.0.1/admin"), headers=HDR)
    assert internal.status_code == 403
    own = client.get(xurl(page_token(settings), "f", "https://ito4.jp/"), headers=HDR)
    assert own.status_code == 403


def test_pages_get_the_shim_with_token_and_base(client, settings):
    client.cookies.set(COOKIE_NAME, sign(derive_key(settings.secret, "cookie"), "relay-cookie",
                                         {"v": 1, "sub": "abcdef123", "ip": "*", "exp": int(time.time()) + 600}),
                       domain="acsess.example.jp")
    r = client.get("/fetch?url=https://example.com/gamepc", headers=HDR)
    assert r.status_code == 200
    head = r.text.split("<head>", 1)[1]
    # 台本は head の先頭(referrer の次)で、ページの台本より先
    assert head.index("<script>") < head.index('<script src="/resource?id=')
    config = json.loads(re.search(r'\}\)\((\{"t":.*?\}), typeof window', r.text).group(1))
    assert config["base"] == "https://example.com/gamepc" and config["origin"] == "https://acsess.example.jp"
    assert gate(client.app, xurl(config["t"], "f", "https://example.com/api/rank"), real_ip="198.51.100.20") == 204  # 「どこからでも」の人


def test_element_kind_rewrites_html_and_adds_shim(client, settings):
    r = client.get(xurl(page_token(settings, depth=1), "e", "https://example.com/frame"), headers=HDR)
    assert r.status_code == 200 and "__KM_RELAY_CONFIG__" not in r.text and '"origin":"https://acsess.example.jp"' in r.text


def test_shim_config_cannot_break_out_of_script():
    text = shim_script("t", "https://example.com/</script><script>alert(1)</script>&", "https://acsess.example.jp")
    assert "</script" not in text.lower() and "\\u003c/script\\u003e" in text and "\\u0026" in text
    assert "</script" not in SHIM_SOURCE.lower() and "<!--" not in SHIM_SOURCE


@pytest.mark.skipif(shutil.which("node") is None, reason="node が無い")
def test_shim_url_functions_in_node():
    """台本の URL を作る関数(DOM に触れない部分)を node で動かす。"""
    harness = Path(__file__).with_name("shim_harness.js")
    shim = Path(__file__).resolve().parents[1] / "app" / "shim.js"
    out = subprocess.run(["node", str(harness), str(shim)], capture_output=True, text=True, timeout=30)
    assert out.returncode == 0, out.stdout + out.stderr
    assert out.stdout.strip().endswith("ok")
