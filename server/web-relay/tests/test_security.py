"""SSRF 対策・札・Cookie(指示書 §8・試験 8・9)。"""

import asyncio

import httpcore
import pytest

from app.security import (
    NonceBook,
    RelayError,
    SafeNetworkBackend,
    ip_allowed,
    ip_matches,
    sign,
    validate_url,
    verify,
)

BLOCKED = ("ito4.jp", "ito8795.com")

# PHP(lib/relay.php の km_relay_sign)と同じ値になること。check.php にも同じ文字列がある
PHP_VECTOR = (
    "eyJ2IjoxLCJzdWIiOiJhYmNkZWYxMjMiLCJpcCI6IioiLCJleHAiOjQxMDI0NDQ4MDAsIm4iOiIwMTIzNDU2Nzg5YWJjZGVmIn0"
    ".3Kn0S2eyv34-SdW8D2uSJScNOoRpweiRoM5PivNQQbI"
)


@pytest.mark.parametrize(
    "address",
    [
        "127.0.0.1", "10.1.2.3", "172.16.0.1", "192.168.3.29", "169.254.169.254", "100.64.0.1", "0.0.0.0",
        "198.18.0.1", "224.0.0.1", "255.255.255.255", "::1", "fe80::1", "fd00:ec2::254", "fc00::1",
        "::ffff:127.0.0.1", "::ffff:192.168.0.1", "64:ff9b::7f00:1", "2002:7f00:1::", "192.0.2.1", "::",
    ],
)
def test_internal_addresses_are_blocked(address):
    assert ip_allowed(address) is False


@pytest.mark.parametrize("address", ["8.8.8.8", "1.1.1.1", "2606:4700:4700::1111", "93.184.215.14"])
def test_public_addresses_are_allowed(address):
    assert ip_allowed(address) is True


@pytest.mark.parametrize(
    "url",
    [
        "", "ftp://example.com/", "file:///etc/passwd", "javascript:alert(1)", "gopher://x.example/",
        "http://user:pass@example.com/", "http://localhost/", "http://foo.localhost/", "http://printer.local/",
        "http://intranet/", "http://127.0.0.1/", "http://[::1]/", "http://169.254.169.254/latest/meta-data/",
        "http://example.com:8080/", "http://example.com:22/", "https://ito4.jp/", "https://admin.ito4.jp/",
        "https://acsess.ito4.jp/fetch?url=x", "http://ito8795.com/", "http://0x7f000001/", "http://2130706433/",
        "http://exa mple.com/", "https://example.com/\r\nX: y", "https://" + "a" * 2050 + ".com/",
    ],
)
def test_bad_urls_are_rejected(url):
    with pytest.raises(RelayError):
        validate_url(url, BLOCKED)


def test_extra_blocked_ips():
    from app.security import set_extra_blocked

    set_extra_blocked(["93.184.215.0/24"])
    try:
        assert ip_allowed("93.184.215.14") is False
        with pytest.raises(RelayError):
            validate_url("http://93.184.215.14/", BLOCKED)
    finally:
        set_extra_blocked([])
    assert ip_allowed("93.184.215.14") is True
    with pytest.raises(RuntimeError):
        set_extra_blocked(["not-an-ip"])
    set_extra_blocked([])


def test_good_urls_are_normalized():
    assert validate_url("https://Example.COM", BLOCKED) == "https://example.com/"
    assert validate_url("https://example.com:443/a?b=1#frag", BLOCKED) == "https://example.com/a?b=1"
    assert validate_url("http://example.com:80/x", BLOCKED) == "http://example.com/x"
    assert validate_url("https://日本語.jp/", BLOCKED) == "https://xn--wgv71a119e.jp/"


class FakeInner(httpcore.AsyncNetworkBackend):
    def __init__(self):
        self.connected = []

    async def connect_tcp(self, host, port, timeout=None, local_address=None, socket_options=None):
        self.connected.append(host)
        raise httpcore.ConnectError("fake")

    async def sleep(self, seconds):
        pass


def test_backend_connects_only_to_checked_ip():
    inner = FakeInner()

    async def resolver(host, port):
        return ["93.184.215.14"]

    backend = SafeNetworkBackend(inner, resolver)
    with pytest.raises(httpcore.ConnectError):
        asyncio.run(backend.connect_tcp("example.com", 443))
    assert inner.connected == ["93.184.215.14"]  # 名前ではなく、確かめた IP につないだ


def test_dns_rebinding_second_answer_is_blocked():
    """1 回目は公開の IP、2 回目は 127.0.0.1 を返す DNS。2 回目の接続は IP の検証で止まる。"""
    inner = FakeInner()
    answers = iter([["93.184.215.14"], ["127.0.0.1"]])

    async def resolver(host, port):
        return next(answers)

    backend = SafeNetworkBackend(inner, resolver)
    with pytest.raises(httpcore.ConnectError):
        asyncio.run(backend.connect_tcp("rebind.example", 80))
    with pytest.raises(RelayError) as info:
        asyncio.run(backend.connect_tcp("rebind.example", 80))
    assert info.value.code == "blocked_ip"
    assert inner.connected == ["93.184.215.14"]


def test_mixed_dns_answer_is_blocked():
    from app.security import resolve_checked

    async def fake_getaddrinfo(*args, **kwargs):
        return [(2, 1, 6, "", ("93.184.215.14", 80)), (2, 1, 6, "", ("10.0.0.5", 80))]

    async def run():
        loop = asyncio.get_running_loop()
        loop.getaddrinfo = fake_getaddrinfo
        return await resolve_checked("mixed.example", 80)

    with pytest.raises(RelayError):
        asyncio.run(run())


def test_backend_refuses_other_ports():
    backend = SafeNetworkBackend(FakeInner(), None)
    with pytest.raises(RelayError):
        asyncio.run(backend.connect_tcp("example.com", 25))


def test_sign_and_verify():
    key = b"k" * 32
    token = sign(key, "relay-cookie", {"v": 1, "sub": "abcdef123", "ip": "*", "exp": 2000})
    assert verify(key, "relay-cookie", token, now=1999)["sub"] == "abcdef123"
    assert verify(key, "relay-cookie", token, now=2000) is None  # 期限
    assert verify(key, "relay-ticket", token, now=1) is None  # 用途が違う
    assert verify(b"x" * 32, "relay-cookie", token, now=1) is None  # 鍵が違う
    body, mac = token.split(".")
    assert verify(key, "relay-cookie", body + "x." + mac, now=1) is None  # 改ざん
    assert verify(key, "relay-cookie", "", now=1) is None
    bad_sub = sign(key, "relay-cookie", {"v": 1, "sub": "../x", "ip": "*", "exp": 2000})
    assert verify(key, "relay-cookie", bad_sub, now=1) is None


def test_php_vector_matches():
    payload = verify(b"k" * 32, "relay-ticket", PHP_VECTOR, now=1)
    assert payload == {"v": 1, "sub": "abcdef123", "ip": "*", "exp": 4102444800, "n": "0123456789abcdef"}


def test_ip_matches():
    assert ip_matches("*", "203.0.113.9")
    assert ip_matches("2001:db8::1", "2001:0db8:0::1")
    assert not ip_matches("198.51.100.1", "198.51.100.2")
    assert not ip_matches("bad", "198.51.100.2")


def test_nonce_is_single_use():
    book = NonceBook(keep_seconds=60)
    assert book.use("n1", now=100)
    assert not book.use("n1", now=101)
    assert book.use("n2", now=101)
