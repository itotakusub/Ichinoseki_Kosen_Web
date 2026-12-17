"""通すポートと UDP の通り道(段 46-2。2026-12-16。app/ports.py・app/tunnel_udp.py)。外へはつながない。"""

import dataclasses
import functools
import logging
import socketserver
import threading
import time

import pytest
from fastapi.testclient import TestClient
from starlette.websockets import WebSocketDisconnect

from app import main, ports, tunnel_udp
from app.security import set_extra_blocked, sign, verify
from app.tunnel import CLOSE_BLOCKED, CLOSE_BUSY, CLOSE_IDLE, READY, TunnelHub, TunnelLimits

IP = "203.0.113.5"
HDR = {"x-real-ip": IP}
SUB = "abcdef123"
WIDE = {"tcp": "5222,5228-5230", "udp": "20501", "q": 0, "c": 32, "uc": 4, "idle": 120, "ukb": 256}

# PHP(km_relay_ticket に通り道の設定を渡したもの)が作る札と同じ値(src/scripts/check.php の段 46-2 にも同じ値)
PHP_WIDE_VECTOR = (
    "eyJ2IjoxLCJzdWIiOiJhYmNkZWYxMjMiLCJpcCI6IioiLCJleHAiOjQxMDI0NDQ4MDAsIm4iOiIwMTIzNDU2Nzg5YWJjZGVmIiwidCI6eyJ0Y3AiOiI1MjIyLDUyMjgtNTIzMCIsInVkcCI6IjIwNTAxIiwicSI6MCwiYyI6MzIsInVjIjo0LCJpZGxlIjoxMjAsInVrYiI6MjU2fX0"
    ".6tdPXmQHqNtrRkIefY0798NAZeUtJ9ihPTCV0RHZZ1k"
)

# アプリ(UdpRelayTest.kt)と同じ見本: 8.8.4.4:20501 への 5 バイト・game.example.com:20501 への 2 バイト
FRAME_V4 = bytes.fromhex("00050a0108080404501568656c6c6f")
FRAME_NAME = bytes.fromhex("0002170310") + b"game.example.com" + bytes.fromhex("50156869")


# ---------------------------------------------------------------- ポートの書き方


@pytest.mark.parametrize("spec,expected", [
    ("", ()), ("20501", ((20501, 20501),)), ("5228-5230,5222", ((5222, 5222), (5228, 5230))),
    ("1-10,5-20,21", ((1, 21),)), ("*", ((1, 65535),)),
    ("0", ()), ("65536", ()), ("20-10", ()), ("80,", ()), ("a", ()), ("80;81", ()), ("-5", ()), (None, ()), (80, ()),
    ("1," * 300 + "1", ()), ("٣", ()),
])
def test_parse(spec, expected):
    assert ports.parse(spec) == expected


def test_all_never_includes_blocked_ports():
    policy = ports.policy_from_ticket({**WIDE, "tcp": "*", "udp": "*"}, True)
    for port in (25, 135, 137, 139, 445, 465, 587):
        assert not ports.contains(policy.tcp, port), port
    for port in (80, 443, 22, 140, 5222, 65535, 1):
        assert ports.contains(policy.tcp, port), port
    for port in (19, 53, 69, 111, 123, 137, 138, 139, 161, 389, 443, 1900, 5353, 11211):
        assert not ports.contains(policy.udp, port), port
    for port in (20501, 22101, 3478, 65535):
        assert ports.contains(policy.udp, port), port


def test_quic_is_a_separate_switch():
    assert not ports.contains(ports.policy_from_ticket({**WIDE, "udp": "443,20501"}, True).udp, 443)
    assert ports.contains(ports.policy_from_ticket({**WIDE, "q": 1}, True).udp, 443)
    assert ports.policy_from_ticket({**WIDE, "udp": "", "q": 1}, True).udp == ()  # UDP を通さないなら QUIC も通さない


def test_web_ports_always_stay():
    assert ports.policy_from_ticket({**WIDE, "tcp": ""}, True).tcp == ports.WEB_PORTS
    assert ports.policy_from_ticket({**WIDE, "tcp": "broken!"}, True).tcp == ports.WEB_PORTS


def test_no_setting_or_unknown_server_ip_stays_closed():
    assert ports.policy_from_ticket(None, True) == ports.TunnelPolicy()
    held = ports.policy_from_ticket(WIDE, False)
    assert held.held and held.tcp == ports.WEB_PORTS and held.udp == ()


def test_claim_round_trip_and_clamps():
    policy = ports.policy_from_ticket({"tcp": "*", "udp": "*", "q": 1, "c": 999, "uc": 99, "idle": 1, "ukb": 99999}, True)
    assert (policy.per_user, policy.udp_per_user, policy.idle_seconds, policy.udp_bytes_per_second) == (64, 8, 60, 1024 * 1024)
    # 通り道の札に入れて戻しても同じ(「すべて」から引いた形でも読める長さ)
    assert ports.TunnelPolicy.from_claim(policy.claim()) == policy
    assert ports.TunnelPolicy.from_claim("x") == ports.TunnelPolicy()
    assert ports.TunnelPolicy.from_claim({"tcp": "25", "udp": "53"}).udp == ()


def test_public_ip_listed():
    assert main.public_ip_listed(["8.8.8.8"]) and main.public_ip_listed(["10.0.0.1", "8.8.8.8/32"])
    assert not main.public_ip_listed([]) and not main.public_ip_listed(["10.0.0.1", "x"])


def test_php_wide_ticket_matches():
    data = verify(b"k" * 32, "tunnel-ticket", PHP_WIDE_VECTOR, now=4102444700)
    assert data == {"v": 1, "sub": SUB, "ip": "*", "exp": 4102444800, "n": "0123456789abcdef", "t": WIDE}


# ---------------------------------------------------------------- UDP の形


def test_frames():
    assert tunnel_udp.decode_frame(FRAME_V4) == ("8.8.4.4", 20501, b"hello")
    assert tunnel_udp.decode_frame(FRAME_NAME) == ("game.example.com", 20501, b"hi")
    assert tunnel_udp.encode_frame("8.8.4.4", 20501, b"hello") == FRAME_V4
    v6 = bytes.fromhex("0001160420010db8000000000000000000000001") + (443).to_bytes(2, "big") + b"x"
    assert tunnel_udp.decode_frame(v6) == ("2001:db8::1", 443, b"x")


@pytest.mark.parametrize("bad", [
    b"", FRAME_V4[:-1], FRAME_V4 + b"x", b"\x00\x05\x0b" + FRAME_V4[3:], FRAME_V4[:3] + b"\x09" + FRAME_V4[4:],
    b"\x00\x05\x07\x03\x00\x50\x15hello", b"\x00" * 12,
])
def test_broken_frames_are_ignored(bad):
    assert tunnel_udp.decode_frame(bad) is None


def test_names_cannot_break_the_log():
    assert tunnel_udp.decode_frame(bytes.fromhex("000109") + b"\x03\x02\n\n" + bytes.fromhex("5015") + b"x")[0] == "??"


def test_meter():
    meter = tunnel_udp.Meter(2, 100)
    assert meter.allow(60, 1.0) and not meter.allow(61, 1.2) and meter.allow(60, 1.2) and not meter.allow(1, 1.2)
    assert not meter.allow(101, 9.0) and meter.allow(100, 9.0)  # 貯まるのは 1 秒分まで
    assert not meter.allow(1, 9.0) and not meter.allow(1, 8.0)  # 時計が戻っても増えない


def test_login_burst_passes_but_a_long_flood_does_not():
    """本番の記録(2026-12-17)の形: 入る時に約 1,400 個・1.4MB が一度に来る。続けて流せる量は 256KB のまま。"""
    meter = tunnel_udp.Meter(512, 256 * 1024, tunnel_udp.BURST_PACKETS, tunnel_udp.BURST_BYTES)
    assert all(meter.allow(1034, 5.0 + i / 10_000) for i in range(1400))
    passed = sum(1034 for i in range(60_000) if meter.allow(1034, 6.0 + i / 1000))  # 1 秒 1MB を 60 秒
    assert passed <= tunnel_udp.BURST_BYTES + 60 * 256 * 1024


def test_burst_is_for_replies_only():
    r = tunnel_udp.UdpRelay(tunnel_udp.UdpLimits(), 64 * 1024)
    r.connection_made(FakeTransport())
    sent = sum(r.send("8.8.4.4", 1, b"x" * 1000) for _ in range(500))
    assert 60 <= sent <= 70 and r.drop_text() == f"{500 - sent}(up-rate={500 - sent})"
    for _ in range(1000):
        r.datagram_received(b"x" * 1000, ("8.8.4.4", 1))
    assert r.down.packets == 1000


class FakeTransport:
    def __init__(self):
        self.sent = []

    def sendto(self, data, peer):
        self.sent.append((data, peer))


def relay(**limits):
    r = tunnel_udp.UdpRelay(tunnel_udp.UdpLimits(**limits), 10_000)
    r.connection_made(FakeTransport())
    return r


def test_only_replies_from_contacted_peers_come_back():
    r = relay()
    r.datagram_received(b"early", ("8.8.4.4", 20501))
    assert r.send("8.8.4.4", 20501, b"hello")
    r.datagram_received(b"other port", ("8.8.4.4", 20502))
    r.datagram_received(b"stranger", ("9.9.9.9", 20501))
    assert r.replies.empty() and r.dropped == 3 and r.drop_text() == "3(stranger=3)"
    r.datagram_received(b"hello", ("8.8.4.4", 20501))
    assert r.replies.get_nowait() == FRAME_V4


def test_too_large_replies_full_queue_and_too_many_peers_are_dropped():
    r = relay(queue=1, peers=2)
    assert r.send("8.8.4.4", 1, b"a") and r.send("8.8.4.4", 2, b"a")
    assert not r.send("8.8.4.4", 3, b"a") and r.send("8.8.4.4", 1, b"a")
    r.datagram_received(b"x" * (tunnel_udp.MAX_REPLY + 1), ("8.8.4.4", 1))
    assert r.replies.empty()
    r.datagram_received(b"x" * tunnel_udp.MAX_REPLY, ("8.8.4.4", 1))
    r.datagram_received(b"y", ("8.8.4.4", 1))
    assert r.replies.qsize() == 1 and r.down.packets == 1 and r.dropped == 3
    assert dict(r.drops) == {"peers": 1, "size": 1, "queue": 1}


# ---------------------------------------------------------------- 数


def test_udp_slots_are_separate_from_tcp(settings):
    h = TunnelHub(settings.ticket_key, settings.secret, settings.blocked_domains, TunnelLimits(per_user=1, udp_total=3, wide_per_minute=2))
    policy = ports.TunnelPolicy(udp_per_user=2)
    assert h.acquire(SUB) and not h.acquire(SUB) and h.acquire(SUB, per_user=2)
    assert h.acquire_udp(SUB, policy) and h.acquire_udp(SUB, policy) and not h.acquire_udp(SUB, policy)
    assert h.acquire_udp("bbbbbb1", policy) and not h.acquire_udp("cccccc1", policy)
    h.release_udp(SUB)
    assert h.acquire_udp("cccccc1", policy)
    now = 1_000_000.0
    assert h.wide_allowed(SUB, now) and h.wide_allowed(SUB, now) and not h.wide_allowed(SUB, now)
    assert h.wide_allowed("bbbbbb1", now) and h.wide_allowed(SUB, now + 60)


# ---------------------------------------------------------------- 口(手元のおうむ返しの相手)


class UdpEcho(socketserver.BaseRequestHandler):
    def handle(self):
        data, sock = self.request
        sock.sendto(b"echo:" + data, self.client_address)


class TcpGreeter(socketserver.BaseRequestHandler):
    """サーバーから先に話す相手(SSH や古いゲームの形)"""

    def handle(self):
        self.request.sendall(b"hello-from-server")


@pytest.fixture
def udp_port():
    server = socketserver.ThreadingUDPServer(("127.0.0.1", 0), UdpEcho)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    yield server.server_address[1]
    server.shutdown()
    server.server_close()


@pytest.fixture
def tcp_port():
    server = socketserver.ThreadingTCPServer(("127.0.0.1", 0), TcpGreeter)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    yield server.server_address[1]
    server.shutdown()
    server.server_close()


@pytest.fixture
def make_client(settings, monkeypatch):
    """名前は 127.0.0.1 に解決したことにする。IP の検査は「手元の相手だけ通す」に差し替える(本物の検査は上の試験)。"""
    import asyncio

    opened = []

    async def resolver(host, port):
        return ["127.0.0.1"]

    async def opener(address, port):
        return await asyncio.open_connection("127.0.0.1", port)

    def make(blocked_ips=("8.8.8.8",)):
        monkeypatch.setattr(main, "TunnelHub", functools.partial(TunnelHub, resolver=resolver, opener=opener))
        monkeypatch.setattr(tunnel_udp, "ip_allowed", lambda a: a == "127.0.0.1")
        monkeypatch.setattr("app.tunnel.ip_allowed", lambda a: a == "127.0.0.1")
        app = main.create_app(dataclasses.replace(settings, blocked_ips=tuple(blocked_ips)))
        client = TestClient(app, base_url="https://tunnel.example.jp", client=("127.0.0.1", 50000))
        client.__enter__()
        opened.append(client)
        return client

    yield make
    for client in opened:
        client.__exit__(None, None, None)
    set_extra_blocked(())  # 8.8.8.8 を断る設定を、ほかの試験に残さない


def login(client, settings, setting, nonce="0123456789abcdef"):
    payload = {"v": 1, "sub": SUB, "ip": IP, "exp": int(time.time()) + 60, "n": nonce}
    if setting is not None:
        payload["t"] = setting
    r = client.post("/tunnel/auth", content="t=" + sign(settings.ticket_key, "tunnel-ticket", payload), headers=HDR)
    assert r.status_code == 200, r.text
    body = r.json()
    return {**HDR, "authorization": "Bearer " + body["token"]}, body["ports"]


def name_frame(port, data=b"hi", name=b"game.example.com"):
    return len(data).to_bytes(2, "big") + bytes([5 + len(name) + 2, 3, len(name)]) + name + port.to_bytes(2, "big") + data


def test_udp_round_trip(make_client, settings, udp_port, caplog):
    client = make_client()
    headers, rules = login(client, settings, {**WIDE, "udp": str(udp_port)})
    assert rules == {"tcp": "80,443,5222,5228-5230", "udp": str(udp_port), "held": False, "tcpMax": 32, "udpMax": 4}
    caplog.set_level(logging.INFO, logger="relay")
    with client.websocket_connect("/tunnel?mode=udp", headers=headers) as ws:
        assert ws.receive_text() == READY
        ws.send_bytes(b"broken")
        for text_ in (b"one", b"two"):
            ws.send_bytes(name_frame(udp_port, text_))
            assert tunnel_udp.decode_frame(ws.receive_bytes()) == ("127.0.0.1", udp_port, b"echo:" + text_)
    time.sleep(0.3)
    lines = [r.getMessage() for r in caplog.records if r.getMessage().startswith("tunnel-udp ")]
    assert lines and lines[-1].startswith(f"tunnel-udp abcdef game.example.com:{udp_port} 2/6 2/16 drop=1(form=1) closed")
    assert "echo" not in " ".join(r.getMessage() for r in caplog.records)


@pytest.mark.parametrize("frame", [
    name_frame(20502), name_frame(20501, name=b"ito4.jp"), name_frame(20501, name=b"printer.local"),
    b"\x00\x02\x0a\x01\x0a\x00\x00\x01\x50\x15hi", b"\x00\x02\x0a\x01\xa9\xfe\xa9\xfe\x50\x15hi",
])
def test_udp_refuses_other_ports_and_own_or_inner_targets(make_client, settings, frame):
    client = make_client()
    headers, _ = login(client, settings, WIDE)
    with client.websocket_connect("/tunnel?mode=udp", headers=headers) as ws:
        assert ws.receive_text() == READY
        ws.send_bytes(frame)
        with pytest.raises(WebSocketDisconnect) as err:
            ws.receive_bytes()
    assert err.value.code == CLOSE_BLOCKED


@pytest.mark.parametrize("setting,blocked_ips", [(None, ("8.8.8.8",)), (WIDE, ()), ({**WIDE, "udp": ""}, ("8.8.8.8",))])
def test_udp_is_off_by_default(make_client, settings, setting, blocked_ips):
    client = make_client(blocked_ips)
    headers, rules = login(client, settings, setting)
    assert rules["udp"] == "" and rules["held"] == (setting is WIDE and blocked_ips == ())
    with client.websocket_connect("/tunnel?mode=udp", headers=headers) as ws:
        with pytest.raises(WebSocketDisconnect) as err:
            ws.receive_text()
    assert err.value.code == CLOSE_BLOCKED


def test_udp_needs_a_token(make_client):
    with pytest.raises(WebSocketDisconnect) as err:
        with make_client().websocket_connect("/tunnel?mode=udp", headers=HDR) as ws:
            ws.receive_text()
    assert err.value.code == 1008


def test_udp_closes_when_quiet(make_client, settings, monkeypatch):
    monkeypatch.setattr(tunnel_udp, "UdpLimits", functools.partial(tunnel_udp.UdpLimits, idle_seconds=0.4))
    client = make_client()
    headers, _ = login(client, settings, WIDE)
    with client.websocket_connect("/tunnel?mode=udp", headers=headers) as ws:
        assert ws.receive_text() == READY
        with pytest.raises(WebSocketDisconnect) as err:
            ws.receive_bytes()
    assert err.value.code == CLOSE_IDLE


def test_udp_slots_return_after_close(make_client, settings):
    client = make_client()
    headers, _ = login(client, settings, {**WIDE, "uc": 1})
    with client.websocket_connect("/tunnel?mode=udp", headers=headers) as first:
        assert first.receive_text() == READY
        with client.websocket_connect("/tunnel?mode=udp", headers=headers) as second:
            with pytest.raises(WebSocketDisconnect) as err:
                second.receive_text()
        assert err.value.code == CLOSE_BUSY
    time.sleep(0.3)
    with client.websocket_connect("/tunnel?mode=udp", headers=headers) as third:
        assert third.receive_text() == READY


def test_wide_tcp_port_and_server_speaks_first(make_client, settings, tcp_port, caplog):
    client = make_client()
    headers, _ = login(client, settings, {**WIDE, "tcp": str(tcp_port)})
    caplog.set_level(logging.INFO, logger="relay")
    with client.websocket_connect(f"/tunnel?host=example.com&port={tcp_port}", headers=headers) as ws:
        assert ws.receive_text() == READY
        assert ws.receive_bytes() == b"hello-from-server"
        started = time.monotonic()
        with pytest.raises(WebSocketDisconnect):  # 相手が閉じたら、待たずに伝わる(前は 2 秒遅れた)
            ws.receive_bytes()
        assert time.monotonic() - started < 1
    time.sleep(0.3)
    assert any(r.getMessage().startswith(f"tunnel abcdef example.com:{tcp_port} ") for r in caplog.records)
    plain, _ = login(client, settings, None, nonce="fedcba9876543210")
    with client.websocket_connect(f"/tunnel?host=example.com&port={tcp_port}", headers=plain) as ws:
        with pytest.raises(WebSocketDisconnect) as err:
            ws.receive_text()
    assert err.value.code == CLOSE_BLOCKED
