"""SSRF 対策・札・Cookie(docs/22 §決まり)。

**接続先の検証は「名前を解決した IP」で行い、確かめた IP にそのままつなぐ**(DNS rebinding の対策)。
httpcore の network backend を差し替えるので、リダイレクトの先も、接続を作り直すたびに必ずここを通る。
TLS の SNI と証明書の検証は元のホスト名のまま(httpcore が start_tls に渡す)。
"""

from __future__ import annotations

import asyncio
import base64
import hashlib
import hmac
import ipaddress
import json
import re
import socket
import time
import typing
from urllib.parse import urlsplit, urlunsplit

import httpcore

MAX_URL_LENGTH = 2048
ALLOWED_PORTS = (80, 443)

# is_global に加えて明示して断る範囲(is_global の判定が版で変わっても閉じたままにする)
_BLOCKED_NETWORKS = tuple(
    ipaddress.ip_network(n)
    for n in (
        "0.0.0.0/8",
        "10.0.0.0/8",
        "100.64.0.0/10",
        "127.0.0.0/8",
        "169.254.0.0/16",  # リンクローカル(クラウドのメタデータ 169.254.169.254 を含む)
        "172.16.0.0/12",
        "192.0.0.0/24",
        "192.0.2.0/24",
        "192.88.99.0/24",
        "192.168.0.0/16",
        "198.18.0.0/15",
        "198.51.100.0/24",
        "203.0.113.0/24",
        "224.0.0.0/4",
        "240.0.0.0/4",
        "255.255.255.255/32",
        "::/128",
        "::1/128",
        "::ffff:0:0/96",  # IPv4 の写し(写しの先は下で IPv4 として見直す)
        "64:ff9b::/96",  # NAT64
        "64:ff9b:1::/48",
        "100::/64",
        "2001::/23",
        "2001:db8::/32",
        "2002::/16",  # 6to4
        "fc00::/7",  # ユニークローカル(fd00:ec2::254 のメタデータを含む)
        "fe80::/10",  # リンクローカル
        "fec0::/10",
        "ff00::/8",
    )
)

# 1 つのラベルだけの名前・内部向けの名前は解決する前に断る
_INTERNAL_SUFFIXES = (".localhost", ".local", ".internal", ".home.arpa", ".lan", ".intranet", ".corp")


class RelayError(Exception):
    """利用者に返す失敗。message は画面に出してよい文だけにする(URL・IP を含めない。ホスト名は利用者が入れたものなので可)。

    host・cause は記録だけに使う(段 23-1、2026-11-26)。host は相手のホスト名(パスとクエリは持たない)、
    cause は元の例外の種類の名前(httpx.ConnectError など)。
    """

    def __init__(self, status: int, code: str, message: str, host: str | None = None, cause: str | None = None) -> None:
        super().__init__(code)
        self.status = status
        self.code = code
        self.message = message
        self.host = host
        self.cause = cause


# ENV(KM_RELAY_BLOCKED_IPS)で足す範囲。VPS 自身の公開 IP など(直に IP で自分の nginx へ戻らせない)
_EXTRA_BLOCKED: list[ipaddress.IPv4Network | ipaddress.IPv6Network] = []


def set_extra_blocked(networks: typing.Iterable[str]) -> None:
    _EXTRA_BLOCKED.clear()
    for net in networks:
        try:
            _EXTRA_BLOCKED.append(ipaddress.ip_network(net, strict=False))
        except ValueError:
            raise RuntimeError("KM_RELAY_BLOCKED_IPS の形が正しくありません(IP か CIDR をカンマで並べる)。") from None


def ip_allowed(address: str) -> bool:
    """公開のインターネットの IP だけ True。"""
    try:
        ip = ipaddress.ip_address(address.split("%", 1)[0])
    except ValueError:
        return False
    if isinstance(ip, ipaddress.IPv6Address) and ip.ipv4_mapped is not None:
        return ip_allowed(str(ip.ipv4_mapped))
    if any(ip in net for net in _BLOCKED_NETWORKS) or any(ip in net for net in _EXTRA_BLOCKED):
        return False
    return bool(ip.is_global) and not ip.is_multicast and not ip.is_reserved


def _host_blocked(host: str, blocked_domains: typing.Iterable[str]) -> bool:
    for domain in blocked_domains:
        if host == domain or host.endswith("." + domain):
            return True
    return False


def validate_url(raw: str, blocked_domains: typing.Iterable[str]) -> str:
    """中継してよい URL か確かめ、形を揃えて返す(フラグメントは外す)。だめなら RelayError。"""
    url = (raw or "").strip()
    if url == "" or len(url) > MAX_URL_LENGTH:
        raise RelayError(400, "bad_url", "URL が空か、長すぎます。")
    if any(ch in url for ch in ("\r", "\n", "\t", "\x00")):
        raise RelayError(400, "bad_url", "URL の形が正しくありません。")
    try:
        parts = urlsplit(url)
        port = parts.port
    except ValueError:
        raise RelayError(400, "bad_url", "URL の形が正しくありません。") from None
    if parts.scheme not in ("http", "https"):
        raise RelayError(400, "bad_scheme", "http と https の URL だけ中継できます。")
    if parts.username is not None or parts.password is not None:
        raise RelayError(400, "bad_url", "ユーザー名やパスワードを含む URL は中継できません。")
    host = (parts.hostname or "").strip(".").lower()
    if host == "":
        raise RelayError(400, "bad_url", "URL にホスト名がありません。")
    if port is not None and port not in ALLOWED_PORTS:
        raise RelayError(400, "bad_port", "80 番と 443 番以外のポートは中継できません。")
    try:
        ipaddress.ip_address(host)
        is_ip = True
    except ValueError:
        is_ip = False
    if is_ip:
        if not ip_allowed(host):
            raise RelayError(403, "blocked_ip", "内部のアドレスへは中継できません。")
    else:
        try:
            ascii_host = host.encode("idna").decode("ascii")
        except UnicodeError:
            raise RelayError(400, "bad_url", "ホスト名の形が正しくありません。") from None
        if re.fullmatch(r"[a-z0-9.-]+", ascii_host) is None or "." not in ascii_host:
            raise RelayError(403, "blocked_host", "このホスト名へは中継できません。")
        if ascii_host == "localhost" or ascii_host.endswith(_INTERNAL_SUFFIXES):
            raise RelayError(403, "blocked_host", "内部のホスト名へは中継できません。")
        if _host_blocked(ascii_host, blocked_domains):
            raise RelayError(403, "blocked_domain", "このサイト自身へは中継できません。")
        host = ascii_host
    netloc = host if not is_ip or ":" not in host else f"[{host}]"
    if port is not None and not ((parts.scheme == "http" and port == 80) or (parts.scheme == "https" and port == 443)):
        netloc += f":{port}"
    return urlunsplit((parts.scheme, netloc, parts.path or "/", parts.query, ""))


def dns_error(host: str, cause: str | None = None) -> RelayError:
    """名前が無いときの失敗。dospara.co.jp のように www の無い名前が存在しないサイトがある(段 23-1)。"""
    shown = host if len(host) <= 100 else host[:100] + "…"
    return RelayError(502, "dns", f"名前が見つかりませんでした({shown})。綴りを確かめてください。", host=host, cause=cause)


async def resolve_checked(host: str, port: int) -> list[str]:
    """名前を解決し、**全部の** IP が公開のものなら返す。1 つでも内部なら断る(混ぜた答えで抜けさせない)。"""
    loop = asyncio.get_running_loop()
    try:
        infos = await loop.getaddrinfo(host, port, type=socket.SOCK_STREAM)
    except (socket.gaierror, UnicodeError) as exc:
        raise dns_error(host, type(exc).__name__) from None
    addresses: list[str] = []
    for info in infos:
        address = str(info[4][0])
        if address not in addresses:
            addresses.append(address)
    if not addresses:
        raise dns_error(host, "empty")
    if not all(ip_allowed(a) for a in addresses):
        raise RelayError(403, "blocked_ip", "内部のアドレスへは中継できません。")
    return addresses


class SafeNetworkBackend(httpcore.AsyncNetworkBackend):
    """解決 → 検証 → **確かめた IP に**つなぐ。httpcore の既定の backend を包む。"""

    def __init__(self, inner: httpcore.AsyncNetworkBackend | None = None, resolver=resolve_checked) -> None:
        self._inner = inner or httpcore.AnyIOBackend()
        self._resolve = resolver

    async def connect_tcp(
        self,
        host: str,
        port: int,
        timeout: float | None = None,
        local_address: str | None = None,
        socket_options: typing.Iterable[typing.Any] | None = None,
    ) -> httpcore.AsyncNetworkStream:
        if port not in ALLOWED_PORTS:
            raise RelayError(400, "bad_port", "80 番と 443 番以外のポートは中継できません。")
        addresses = await self._resolve(host.strip("[]"), port)
        last: Exception | None = None
        for address in addresses:
            if not ip_allowed(address):  # 解決の関数を差し替えても、ここで必ずもう一度見る
                raise RelayError(403, "blocked_ip", "内部のアドレスへは中継できません。")
            try:
                return await self._inner.connect_tcp(
                    address, port, timeout=timeout, local_address=local_address, socket_options=socket_options
                )
            except (httpcore.ConnectError, httpcore.ConnectTimeout, OSError) as exc:
                last = exc
        assert last is not None
        raise last

    async def connect_unix_socket(self, path: str, timeout: float | None = None, socket_options=None):
        raise RelayError(400, "bad_url", "このつなぎ方は使えません。")

    async def sleep(self, seconds: float) -> None:
        await self._inner.sleep(seconds)


# ---------------------------------------------------------------- 札・Cookie(HMAC)

SUB_PATTERN = re.compile(r"[A-Za-z0-9_-]{6,64}")


def b64e(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode("ascii")


def b64d(text: str) -> bytes:
    if re.fullmatch(r"[A-Za-z0-9_-]*", text) is None:
        raise ValueError("not base64url")
    return base64.urlsafe_b64decode(text + "=" * (-len(text) % 4))


def sign(key: bytes, purpose: str, payload: dict) -> str:
    """`本文.署名`。本文は JSON を base64url にしたもの。署名は HMAC-SHA256(key, purpose + "." + 本文)。

    PHP(lib/relay.php の km_relay_sign)と同じ形。確かめる側は**届いた本文の文字列**に署名を当てるので、
    JSON の並び順は合わせなくてよい。
    """
    body = b64e(json.dumps(payload, separators=(",", ":"), ensure_ascii=False).encode("utf-8"))
    mac = hmac.new(key, f"{purpose}.{body}".encode("ascii"), hashlib.sha256).digest()
    return f"{body}.{b64e(mac)}"


def verify(key: bytes, purpose: str, token: str, now: int | None = None) -> dict | None:
    """署名と期限が正しければ中身。だめなら None(理由は区別しない)。"""
    if not token or len(token) > 4096 or token.count(".") != 1:
        return None
    body, mac_text = token.split(".", 1)
    try:
        mac = b64d(mac_text)
        expected = hmac.new(key, f"{purpose}.{body}".encode("ascii"), hashlib.sha256).digest()
        if not hmac.compare_digest(mac, expected):
            return None
        payload = json.loads(b64d(body).decode("utf-8"))
    except (ValueError, UnicodeError):
        return None
    if not isinstance(payload, dict) or payload.get("v") != 1:
        return None
    exp = payload.get("exp")
    if not isinstance(exp, int) or exp <= (int(time.time()) if now is None else now):
        return None
    sub = payload.get("sub")
    ip = payload.get("ip")
    if not isinstance(sub, str) or SUB_PATTERN.fullmatch(sub) is None or not isinstance(ip, str) or ip == "":
        return None
    return payload


def ip_matches(bound: str, client_ip: str) -> bool:
    """`*` ならどこからでも。そうでなければ同じ IP のときだけ(表記の揺れは ipaddress で揃える)。"""
    if bound == "*":
        return True
    try:
        return ipaddress.ip_address(bound) == ipaddress.ip_address(client_ip)
    except ValueError:
        return False


class NonceBook:
    """使い終わった札の印(メモリ)。期限を過ぎたものは捨てる。1 プロセスなのでこれで足りる(uvicorn は 1 ワーカー)。"""

    def __init__(self, keep_seconds: int = 120, max_items: int = 10000) -> None:
        self._seen: dict[str, int] = {}
        self._keep = keep_seconds
        self._max = max_items

    def use(self, nonce: str, now: int | None = None) -> bool:
        """初めてなら True(印を付ける)。2 回目は False。"""
        now = int(time.time()) if now is None else now
        if len(self._seen) > self._max // 2:
            self._seen = {n: t for n, t in self._seen.items() if t > now}
        if nonce in self._seen and self._seen[nonce] > now:
            return False
        if len(self._seen) >= self._max:
            return False  # あふれたら新しい札も受けない(閉じる側)
        self._seen[nonce] = now + self._keep
        return True


def derive_key(secret: bytes, purpose: str) -> bytes:
    """1 つの秘密から用途ごとの鍵を作る(Cookie の署名と識別子の暗号で同じ鍵を使い回さない)。"""
    return hmac.new(secret, f"km-relay-{purpose}-v1".encode("ascii"), hashlib.sha256).digest()
