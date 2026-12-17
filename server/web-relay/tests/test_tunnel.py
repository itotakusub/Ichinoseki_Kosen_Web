"""通り道(段 40。2026-12-14。app/tunnel.py と main.py の /tunnel・/tunnel/auth)。外へはつながない。"""

import functools
import logging
import socketserver
import threading
import time

import pytest
from fastapi.testclient import TestClient
from starlette.websockets import WebSocketDisconnect

from app import main
from app.security import RelayError, derive_key, sign
from app.tunnel import CLOSE_BLOCKED, CLOSE_BUSY, READY, TunnelHub, TunnelLimits, target_host

IP = "203.0.113.5"
HDR = {"x-real-ip": IP}
SUB = "abcdef123"


def ticket(settings, ip=IP, exp_in=60, nonce="0123456789abcdef", purpose="tunnel-ticket", sub=SUB):
    return sign(settings.ticket_key, purpose, {"v": 1, "sub": sub, "ip": ip, "exp": int(time.time()) + exp_in, "n": nonce})


def hub(settings, **limits):
    return TunnelHub(settings.ticket_key, settings.secret, settings.blocked_domains, TunnelLimits(**limits))


# ---------------------------------------------------------------- 行き先


@pytest.mark.parametrize("host,port", [
    ("ito4.jp", 443), ("www.ito4.jp", 443), ("tunnel.ito4.jp", 443), ("ito8795.com", 80),
    ("localhost", 443), ("printer.local", 443), ("intranet", 443),
    ("127.0.0.1", 443), ("10.1.2.3", 443), ("169.254.169.254", 80), ("[::1]", 443), ("::1", 443),
    ("example.com", 22), ("example.com", 8443), ("", 443), ("exa mple.com", 443), ("a/b.com", 443),
])
def test_target_host_refuses(host, port, settings):
    with pytest.raises(RelayError):
        target_host(host, port, settings.blocked_domains)


def test_target_host_normalizes(settings):
    assert target_host("Example.COM.", 443, settings.blocked_domains) == "example.com"
    assert target_host("8.8.8.8", 80, settings.blocked_domains) == "8.8.8.8"
    assert target_host("[2606:4700::1111]", 443, settings.blocked_domains) == "2606:4700::1111"


# ---------------------------------------------------------------- 札の交換・通り道の札


# PHP(src/lib/relay.php の km_relay_ticket(..., KM_RELAY_TUNNEL_TICKET_PURPOSE))が作る札と同じ値(src/scripts/check.php の段 40 にも同じ値)
PHP_TUNNEL_VECTOR = (
    "eyJ2IjoxLCJzdWIiOiJhYmNkZWYxMjMiLCJpcCI6IioiLCJleHAiOjQxMDI0NDQ4MDAsIm4iOiIwMTIzNDU2Nzg5YWJjZGVmIn0"
    ".SA1B6cw6VSYSy9x2qfr3vx22XFIc2OUWk67vR2igKiw"
)


def test_php_tunnel_ticket_matches():
    from app.security import verify

    data = verify(b"k" * 32, "tunnel-ticket", PHP_TUNNEL_VECTOR, now=4102444700)
    assert data == {"v": 1, "sub": "abcdef123", "ip": "*", "exp": 4102444800, "n": "0123456789abcdef"}
    assert verify(b"k" * 32, "relay-ticket", PHP_TUNNEL_VECTOR, now=4102444700) is None

def test_exchange_once_and_bound_to_ip(settings):
    h = hub(settings)
    token, ttl = h.exchange(ticket(settings), IP)
    assert ttl == 1800 and token.count(".") == 1
    with pytest.raises(RelayError) as used:
        h.exchange(ticket(settings), IP)
    assert used.value.code == "ticket_used"
    with pytest.raises(RelayError) as moved:
        h.exchange(ticket(settings, nonce="fedcba9876543210"), "198.51.100.9")
    assert moved.value.code == "ip_changed"


@pytest.mark.parametrize("bad", ["relay-ticket", "relay-cookie", "tunnel-session"])
def test_exchange_refuses_other_purposes(settings, bad):
    with pytest.raises(RelayError) as err:
        hub(settings).exchange(ticket(settings, purpose=bad), IP)
    assert err.value.code == "ticket"


def test_exchange_refuses_expired_and_short_nonce(settings):
    with pytest.raises(RelayError):
        hub(settings).exchange(ticket(settings, exp_in=-1), IP)
    with pytest.raises(RelayError):
        hub(settings).exchange(ticket(settings, nonce="short"), IP)


def test_session_checks_ip_and_scheme(settings):
    h = hub(settings)
    token, _ = h.exchange(ticket(settings), IP)
    assert h.session("Bearer " + token, IP)["sub"] == SUB
    assert h.session("bearer " + token, IP) is not None
    assert h.session("Bearer " + token, "198.51.100.9") is None
    assert h.session(token, IP) is None
    assert h.session("Basic " + token, IP) is None
    # 中継の Cookie や web の札をそのまま出しても通らない
    assert h.session("Bearer " + ticket(settings), IP) is None
    cookie = sign(derive_key(settings.secret, "cookie"), "relay-cookie", {"v": 1, "sub": SUB, "ip": IP, "exp": int(time.time()) + 600})
    assert h.session("Bearer " + cookie, IP) is None


def test_anywhere_ticket_is_not_bound(settings):
    h = hub(settings)
    token, _ = h.exchange(ticket(settings, ip="*"), IP)
    assert h.session("Bearer " + token, "198.51.100.9") is not None


# ---------------------------------------------------------------- 数


def test_limits_per_user_total_and_minute(settings):
    h = hub(settings, per_user=2, total=3, per_minute=4)
    now = 1_000_000.0
    assert h.acquire("aaaaaa1", now) and h.acquire("aaaaaa1", now)
    assert not h.acquire("aaaaaa1", now)  # 1 人 2 本まで
    assert h.acquire("bbbbbb1", now)
    assert not h.acquire("cccccc1", now)  # 全体 3 本まで
    h.release("aaaaaa1")
    h.release("aaaaaa1")
    assert h.acquire("aaaaaa1", now) and h.acquire("aaaaaa1", now)  # 1 分で 4 回目まで
    h.release("aaaaaa1")
    assert not h.acquire("aaaaaa1", now)  # 5 回目(1 分の数)
    assert h.acquire("aaaaaa1", now + 60)  # 次の分は数え直す
    for _ in range(10):
        h.release("zzzzzz1")
    assert h.total >= 0


# ---------------------------------------------------------------- 口(手元の折り返しの相手)


class Echo(socketserver.BaseRequestHandler):
    def handle(self):
        while True:
            data = self.request.recv(65536)
            if not data:
                break
            self.request.sendall(b"echo:" + data)


@pytest.fixture
def echo():
    server = socketserver.ThreadingTCPServer(("127.0.0.1", 0), Echo)
    server.daemon_threads = True
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    yield server.server_address[1]
    server.shutdown()
    server.server_close()


@pytest.fixture
def client(settings, echo, monkeypatch):
    import asyncio

    seen: list[tuple[str, int]] = []

    async def resolver(host, port):
        seen.append((host, port))
        return ["8.8.8.8"]

    async def opener(address, port):
        assert address == "8.8.8.8"
        return await asyncio.open_connection("127.0.0.1", echo)

    monkeypatch.setattr(main, "TunnelHub", functools.partial(TunnelHub, resolver=resolver, opener=opener))
    app = main.create_app(settings)
    with TestClient(app, base_url="https://tunnel.example.jp", client=("127.0.0.1", 50000)) as c:
        c.seen = seen
        yield c


def session_token(c, settings, nonce="0123456789abcdef"):
    r = c.post("/tunnel/auth", content=f"t={ticket(settings, nonce=nonce)}", headers={**HDR, "content-type": "application/x-www-form-urlencoded"})
    assert r.status_code == 200, r.text
    assert r.headers["cache-control"] == "no-store"
    return r.json()["token"]


def test_auth_endpoint(client, settings):
    token = session_token(client, settings)
    again = client.post("/tunnel/auth", content=f"t={ticket(settings)}", headers=HDR)
    assert again.status_code == 403 and again.json()["error"] == "ticket_used"
    assert "token" not in again.json()
    assert token.count(".") == 1


def test_auth_endpoint_only_from_proxy(settings):
    app = main.create_app(settings)
    with TestClient(app, base_url="https://tunnel.example.jp", client=("198.51.100.20", 50000)) as c:
        r = c.post("/tunnel/auth", content=f"t={ticket(settings)}", headers=HDR)
        assert r.status_code != 200 and "token" not in r.text


def test_tunnel_relays_bytes_and_logs_only_host(client, settings, caplog):
    token = session_token(client, settings)
    caplog.set_level(logging.INFO, logger="relay")
    with client.websocket_connect("/tunnel?host=Example.com&port=443", headers={**HDR, "authorization": "Bearer " + token}) as ws:
        assert ws.receive_text() == READY
        ws.send_bytes(b"\x16\x03\x01hello")
        assert ws.receive_bytes() == b"echo:\x16\x03\x01hello"
    assert client.seen == [("example.com", 443)]
    time.sleep(0.2)
    lines = [r.getMessage() for r in caplog.records if r.getMessage().startswith("tunnel ")]
    assert lines and lines[-1].startswith("tunnel abcdef example.com ")
    assert "hello" not in " ".join(r.getMessage() for r in caplog.records)


def test_tunnel_without_token_is_refused(client):
    with pytest.raises(WebSocketDisconnect) as err:
        with client.websocket_connect("/tunnel?host=example.com&port=443", headers=HDR) as ws:
            ws.receive_text()
    assert err.value.code == 1008


def test_tunnel_token_from_other_ip_is_refused(client, settings):
    token = session_token(client, settings)
    with pytest.raises(WebSocketDisconnect) as err:
        with client.websocket_connect("/tunnel?host=example.com&port=443", headers={"x-real-ip": "198.51.100.9", "authorization": "Bearer " + token}) as ws:
            ws.receive_text()
    assert err.value.code == 1008


@pytest.mark.parametrize("query", ["host=ito4.jp&port=443", "host=127.0.0.1&port=443", "host=example.com&port=22", "host=&port=443", "host=example.com&port=x"])
def test_tunnel_blocked_targets_close(client, settings, query):
    token = session_token(client, settings)
    with client.websocket_connect("/tunnel?" + query, headers={**HDR, "authorization": "Bearer " + token}) as ws:
        with pytest.raises(WebSocketDisconnect) as err:
            ws.receive_text()
    assert err.value.code == CLOSE_BLOCKED
    assert client.seen == []


def test_tunnel_busy_closes(client, settings, monkeypatch):
    token = session_token(client, settings)
    monkeypatch.setattr(TunnelHub, "acquire", lambda self, sub, now=None, per_user=None: False)
    with client.websocket_connect("/tunnel?host=example.com&port=443", headers={**HDR, "authorization": "Bearer " + token}) as ws:
        with pytest.raises(WebSocketDisconnect) as err:
            ws.receive_text()
    assert err.value.code == CLOSE_BUSY
    assert client.seen == []

def test_gate_never_opens_tunnel_paths(settings):
    app = main.create_app(settings)
    cookie = sign(derive_key(settings.secret, "cookie"), "relay-cookie", {"v": 1, "sub": SUB, "ip": IP, "exp": int(time.time()) + 600})
    with TestClient(app, base_url="https://acsess.example.jp", client=("127.0.0.1", 50000)) as c:
        c.cookies.set(main.COOKIE_NAME, cookie)
        for uri in ("/tunnel?host=example.com&port=443", "/tunnel/auth", "/"):
            code = c.get("/gate", headers={"x-original-uri": uri, "x-real-ip": IP}).status_code
            assert code == (204 if uri == "/" else 403), uri

def test_uvicorn_websocket_lines_are_dropped():
    # uvicorn.error の INFO は受け入れ・断りのたびに「送り元 - "WebSocket /tunnel?host=…&port=…"」を出す(12-14 に本番で見つけた)
    logger = logging.getLogger("uvicorn.error")

    def record(level, msg, *args):
        return logging.LogRecord("uvicorn.error", level, __file__, 1, msg, args, None)

    assert not logger.filter(record(logging.INFO, '%s - "WebSocket %s" %d', "172.30.9.3:1", "/tunnel?host=example.com&port=443", 403))
    assert not logger.filter(record(logging.INFO, '%s - "WebSocket %s" [accepted]', "172.30.9.3:1", "/tunnel?host=example.com&port=443"))
    assert not logger.filter(record(logging.INFO, "connection open"))
    assert not logger.filter(record(logging.INFO, "connection closed"))
    assert logger.filter(record(logging.INFO, "Started server process [%d]", 1))
    assert logger.filter(record(logging.ERROR, '%s - "WebSocket %s" %d', "x", "/y", 500))
