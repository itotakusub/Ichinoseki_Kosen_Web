"""取得と入口(指示書の試験 1〜4・7・10・11)。外へはつながない(httpx.MockTransport)。"""

import time

import httpx
import pytest
from fastapi.testclient import TestClient

from app.fetcher import Fetcher
from app.main import COOKIE_NAME, create_app
from app.security import RelayError, derive_key, dns_error, sign

PAGE = b"""<!doctype html><html><head><link rel="stylesheet" href="/s.css"></head>
<body><img src="/i.png"><script src="/a.js"></script><a href="/next">next</a></body></html>"""


class Chunks(httpx.AsyncByteStream):
    """本物のネットワークと同じく「まだ読んでいない」流れ(content= の bytes は httpx がその場で読んでしまう)。"""

    def __init__(self, data: bytes) -> None:
        self.data = data

    async def __aiter__(self):
        for i in range(0, len(self.data), 4):
            yield self.data[i:i + 4]


def handler(request: httpx.Request) -> httpx.Response:
    path = request.url.path
    host = request.url.host
    assert "cookie" not in request.headers and "authorization" not in request.headers
    # 名前の無いホスト(本物は SafeNetworkBackend の名前引きが dns_error を出す。段 23-1)
    if host in ("nowww.example", "missing.example", "www.missing.example", "inner.example"):
        raise dns_error(host, "gaierror")
    if host == "www.inner.example":
        raise RelayError(403, "blocked_ip", "内部のアドレスへは中継できません。")
    if path == "/to-nowww":
        return httpx.Response(302, headers={"location": "https://nowww.example/"})
    if path == "/":
        return httpx.Response(200, content=PAGE, headers={"content-type": "text/html", "set-cookie": "a=b"})
    if path == "/s.css":
        return httpx.Response(200, content=b"body{background:url(bg.png)}", headers={"content-type": "text/css"})
    if path == "/i.png":
        return httpx.Response(200, stream=Chunks(b"\x89PNG...."), headers={"content-type": "image/png"})
    if path == "/a.js":
        return httpx.Response(200, stream=Chunks(b"console.log(1)"), headers={"content-type": "text/javascript"})
    if path == "/huge.bin":
        return httpx.Response(200, stream=Chunks(b"x" * 200_000), headers={"content-type": "application/octet-stream"})
    if path == "/to-internal":
        return httpx.Response(302, headers={"location": "http://127.0.0.1/admin"})
    if path == "/to-self":
        return httpx.Response(301, headers={"location": "https://ito4.jp/"})
    if path == "/loop":
        return httpx.Response(302, headers={"location": "/loop"})
    if path == "/hop":
        return httpx.Response(302, headers={"location": "/"})
    if path == "/big":
        return httpx.Response(200, content=b"<p>" + b"x" * 200_000, headers={"content-type": "text/html"})
    if path == "/slow":
        raise httpx.ReadTimeout("slow", request=request)
    return httpx.Response(404, content=b"not found", headers={"content-type": "text/plain"})


@pytest.fixture
def fetcher(settings):
    return Fetcher(settings, transport=httpx.MockTransport(handler))


@pytest.fixture
def client(settings, fetcher):
    app = create_app(settings, fetcher)
    with TestClient(app, base_url="https://acsess.example.jp") as c:
        yield c


def login(client, settings, ip="*"):
    cookie = sign(derive_key(settings.secret, "cookie"), "relay-cookie",
                  {"v": 1, "sub": "abcdef123", "ip": ip, "exp": int(time.time()) + 600})
    client.cookies.set(COOKIE_NAME, cookie, domain="acsess.example.jp")


def test_redirect_to_internal_is_blocked(fetcher):
    import asyncio

    with pytest.raises(RelayError) as info:
        asyncio.run(fetcher.open("https://example.com/to-internal", "*/*", None))
    assert info.value.code == "blocked_ip"
    with pytest.raises(RelayError) as info:
        asyncio.run(fetcher.open("https://example.com/to-self", "*/*", None))
    assert info.value.code == "blocked_domain"
    with pytest.raises(RelayError) as info:
        asyncio.run(fetcher.open("https://example.com/loop", "*/*", None))
    assert info.value.status == 508


def test_no_session_shows_nothing(client):
    """Cookie が無ければ中身を返さない(nginx が 403 を 444 に替えて切る)。入り直しへの案内もしない。"""
    for path in ("/fetch?url=https://example.com/", "/", "/post-unsupported"):
        r = client.get(path, follow_redirects=False)
        assert r.status_code == 403 and r.content == b"" and "location" not in r.headers


def gate(app, uri: str, cookie: str | None = None, peer: str = "127.0.0.1", real_ip: str = "203.0.113.5"):
    headers = {"x-original-uri": uri, "x-real-ip": real_ip}
    if cookie is not None:
        headers["cookie"] = f"{COOKIE_NAME}={cookie}"
    with TestClient(app, base_url="https://acsess.example.jp", client=(peer, 50000)) as c:
        return c.get("/gate", headers=headers).status_code


def test_gate_lets_only_cookie_or_resource_id_through(settings, fetcher):
    from app.resource_manager import ResourceIds

    app = create_app(settings, fetcher)
    key = derive_key(settings.secret, "cookie")
    now = int(time.time())
    anywhere = sign(key, "relay-cookie", {"v": 1, "sub": "abcdef123", "ip": "*", "exp": now + 600})
    bound = sign(key, "relay-cookie", {"v": 1, "sub": "abcdef123", "ip": "203.0.113.5", "exp": now + 600})
    expired = sign(key, "relay-cookie", {"v": 1, "sub": "abcdef123", "ip": "*", "exp": now - 1})
    assert gate(app, "/fetch?url=https%3A%2F%2Fexample.com%2F", anywhere) == 204
    assert gate(app, "/", bound) == 204
    assert gate(app, "/", bound, real_ip="198.51.100.9") == 403  # 別の IP
    assert gate(app, "/", expired) == 403
    assert gate(app, "/", None) == 403
    assert gate(app, "/", "x.y") == 403
    ids = ResourceIds(settings.secret, 600)
    assert gate(app, "/resource?id=" + ids.issue("https://example.com/i.png", "abcdef123", "203.0.113.5", 0)) == 204
    assert gate(app, "/resource?id=" + ids.issue("https://example.com/i.png", "abcdef123", "198.51.100.9", 0)) == 403
    assert gate(app, "/resource?id=bogus") == 403
    # 札の口・health・門番は門番を通さない(札は /auth の location が別に見る)
    for path in ("/auth", "/health", "/gate"):
        assert gate(app, path, anywhere) == 403
    # nginx の網の外から門番を聞いても答えない
    assert gate(app, "/", anywhere, peer="203.0.113.77") == 403


def test_page_is_rewritten_and_sandboxed(client, settings):
    login(client, settings)
    r = client.get("/fetch?url=https://example.com/")
    assert r.status_code == 200
    assert r.headers["content-security-policy"] == "sandbox allow-scripts allow-forms allow-popups"
    assert "set-cookie" not in r.headers
    assert "/resource?id=" in r.text and 'href="/fetch?url=https%3A%2F%2Fexample.com%2Fnext"' in r.text
    assert "https://example.com/i.png" not in r.text  # 識別子は暗号化されていて、URL は見えない


def test_resources_css_image_js(client, settings):
    login(client, settings)
    r = client.get("/fetch?url=https://example.com/")
    import re

    ids = re.findall(r'/resource\?id=([A-Za-z0-9_-]+)', r.text)
    assert len(ids) == 3
    client.cookies.clear()  # 読み込みは Cookie なしで通る(sandbox のページから)
    css = client.get("/resource?id=" + ids[0])
    assert css.status_code == 200 and css.headers["content-type"].startswith("text/css")
    assert "/resource?id=" in css.text and "bg.png" not in css.text
    img = client.get("/resource?id=" + ids[1])
    assert img.status_code == 200 and img.content.startswith(b"\x89PNG")
    assert img.headers["access-control-allow-origin"] == "*"
    js = client.get("/resource?id=" + ids[2])
    assert js.status_code == 200 and js.text == "console.log(1)"


def test_resource_id_is_bound_to_ip(client, settings, fetcher):
    login(client, settings)
    relay = client.app  # noqa: F841
    r = client.get("/fetch?url=https://example.com/")
    import re

    ident = re.findall(r'/resource\?id=([A-Za-z0-9_-]+)', r.text)[1]
    tampered = ident[:-2] + ("AA" if not ident.endswith("AA") else "BB")
    for bad in (tampered, ""):
        r = client.get("/resource?id=" + bad)
        assert r.status_code == 403 and r.content == b""


def test_session_bound_to_other_ip_is_refused(client, settings):
    login(client, settings, ip="198.51.100.7")
    r = client.get("/fetch?url=https://example.com/", follow_redirects=False)
    assert r.status_code == 403 and r.content == b""


def test_bad_url_and_internal(client, settings):
    login(client, settings)
    assert client.get("/fetch?url=file:///etc/passwd").status_code == 400
    assert client.get("/fetch?url=http://127.0.0.1/").status_code == 403
    assert client.get("/fetch?url=https://example.com/to-internal").status_code == 403


def test_large_and_timeout(client, settings):
    login(client, settings)
    assert client.get("/fetch?url=https://example.com/big").status_code == 413
    # ページを開いたときの中継自身の 5xx は 200 の失敗の画面(Cloudflare の 5xx の画面に替えられない。段 23-1)
    slow = client.get("/fetch?url=https://example.com/slow")
    assert slow.status_code == 200 and 'data-relay-error="timeout"' in slow.text


def test_missing_name_is_retried_with_www(fetcher, client, settings):
    """dospara.co.jp のように www の無い名前が DNS に無いサイトは、最初の 1 回だけ www. を付けて開き直す(段 23-1)。"""
    import asyncio

    response, final = asyncio.run(fetcher.open("https://nowww.example/", "*/*", None))
    asyncio.run(response.aclose())
    assert response.status_code == 200 and final == "https://www.nowww.example/"
    login(client, settings)
    page = client.get("/fetch?url=https://nowww.example/")
    assert page.status_code == 200 and "/resource?id=" in page.text


def test_missing_name_shows_own_page_not_502(client, settings, caplog):
    import logging

    login(client, settings)
    with caplog.at_level(logging.INFO, logger="relay"):
        page = client.get("/fetch?url=https://missing.example/?secret-query=1")
    assert page.status_code == 200 and 'data-relay-error="dns"' in page.text
    assert "missing.example" in page.text and "www.missing.example" not in page.text  # 入れた名前で知らせる
    text = "\n".join(r.getMessage() for r in caplog.records)
    assert "error dns 502 missing.example gaierror" in text and "secret-query" not in text


def test_www_retry_only_first_get_and_still_guarded(fetcher):
    import asyncio

    # POST は付け直さない
    with pytest.raises(RelayError) as info:
        asyncio.run(fetcher.open("https://nowww.example/", "*/*", None, "POST", b"a=1", "application/x-www-form-urlencoded"))
    assert info.value.code == "dns"
    # リダイレクトの先の名前が無いときも付け直さない
    with pytest.raises(RelayError) as info:
        asyncio.run(fetcher.open("https://example.com/to-nowww", "*/*", None))
    assert info.value.code == "dns" and info.value.host == "nowww.example"
    # 付けた名前が内部を指すなら、今と同じく断る
    with pytest.raises(RelayError) as info:
        asyncio.run(fetcher.open("https://inner.example/", "*/*", None))
    assert info.value.code == "blocked_ip"
    # IP と www. で始まる名前には付けない
    from app.fetcher import www_alternative

    assert www_alternative("https://203.0.113.9/") is None
    assert www_alternative("https://www.example.com/a?b=1") is None
    assert www_alternative("http://example.com/a?b=1") == "http://www.example.com/a?b=1"


def test_resource_errors_keep_status(client, settings):
    """読み込み(/resource)の失敗は番号のまま(ページの JS が番号を読む)。"""
    from app.resource_manager import ResourceIds

    ids = ResourceIds(settings.secret, 600)
    slow = ids.issue("https://example.com/slow", "abcdef123", "*", 0)
    assert client.get("/resource?id=" + slow).status_code == 504


def test_redirect_is_followed_safely(client, settings):
    login(client, settings)
    r = client.get("/fetch?url=https://example.com/hop")
    assert r.status_code == 200 and "/resource?id=" in r.text


def test_get_form_target(client, settings):
    login(client, settings)
    r = client.get("/fetch", params={"__relay_url": "https://example.com/", "q": "abc"})
    assert r.status_code == 200


def test_auth_ticket_single_use(client, settings):
    ticket = sign(settings.ticket_key, "relay-ticket",
                  {"v": 1, "sub": "abcdef123", "ip": "*", "exp": int(time.time()) + 60, "n": "0123456789abcdef"})
    body = {"t": ticket, "r": "/fetch?url=https%3A%2F%2Fexample.com%2F"}
    r = client.post("/auth", data=body, follow_redirects=False)
    assert r.status_code == 303 and r.headers["location"] == "/fetch?url=https%3A%2F%2Fexample.com%2F"
    set_cookie = r.headers["set-cookie"]
    assert set_cookie.startswith(COOKIE_NAME + "=") and "HttpOnly" in set_cookie and "Secure" in set_cookie
    assert "samesite=lax" in set_cookie.lower()
    assert client.post("/auth", data=body, follow_redirects=False).status_code == 403  # 2 回目


def test_auth_rejects_bad_ticket_and_return(client, settings):
    assert client.post("/auth", data={"t": "x.y"}).status_code == 403
    ticket = sign(settings.ticket_key, "relay-ticket",
                  {"v": 1, "sub": "abcdef123", "ip": "*", "exp": int(time.time()) + 60, "n": "fedcba9876543210"})
    r = client.post("/auth", data={"t": ticket, "r": "https://evil.example/"}, follow_redirects=False)
    assert r.headers["location"] == "/"  # 外への戻り先は受けない


def test_stream_is_cut_at_limit_and_slots_are_returned(client, settings):
    from app.resource_manager import ResourceIds

    ids = ResourceIds(settings.secret, 600)
    huge = ids.issue("https://example.com/huge.bin", "abcdef123", "*", 0)
    r = client.get("/resource?id=" + huge)
    assert r.status_code == 200 and len(r.content) <= settings.resource_max_bytes
    # 枠(同時 5 件)が流し終わりで返っていなければ、6 件目から詰まる
    img = ids.issue("https://example.com/i.png", "abcdef123", "*", 0)
    started = time.time()
    for _ in range(settings.concurrency * 3):
        assert client.get("/resource?id=" + img).status_code == 200
    assert time.time() - started < 5


def test_upstream_cookies_are_never_kept(client, settings):
    # "/" は Set-Cookie を返す。続く取得に Cookie が付けば handler の assert が落ちる
    login(client, settings)
    assert client.get("/fetch?url=https://example.com/").status_code == 200
    assert client.get("/fetch?url=https://example.com/hop").status_code == 200


def test_logs_have_domain_only(client, settings, caplog):
    import logging

    login(client, settings)
    with caplog.at_level(logging.DEBUG):
        client.get("/fetch?url=https://example.com/?secret-query=1")
    text = "\n".join(r.getMessage() for r in caplog.records)
    assert "example.com" in text
    assert "secret-query" not in text and "/s.css" not in text  # httpx の「HTTP Request: GET <URL>」も無い
    assert not any(r.name.startswith(("httpx", "httpcore")) for r in caplog.records)


def test_health(client):
    r = client.get("/health")
    assert r.json() == {"status": "ok"}


def test_post_is_not_relayed(client, settings):
    assert client.post("/post-unsupported", data={"a": "b"}).status_code == 405  # POST は受けない
    login(client, settings)
    r = client.get("/post-unsupported")
    assert r.status_code == 200 and "中継できません" in r.text


def test_not_configured_serves_503_and_stays_healthy(monkeypatch):
    """鍵が無いときは起動に失敗せず、healthcheck は通し、ほかは 503(再起動を繰り返さない)。"""
    for name in ("KM_RELAY_TICKET_KEY", "KM_RELAY_SECRET", "KM_RELAY_PUBLIC_URL", "KM_RELAY_START_URL"):
        monkeypatch.delenv(name, raising=False)
    with TestClient(create_app(), base_url="https://acsess.example.jp") as c:
        health = c.get("/health")
        assert health.status_code == 200 and health.json() == {"status": "disabled"}
        page = c.get("/fetch", params={"url": "https://example.com/"}, follow_redirects=False)
        assert page.status_code == 503 and "使えません" in page.text
        assert c.post("/auth", data={"t": "x"}).status_code == 503
        assert c.get("/gate").status_code == 403