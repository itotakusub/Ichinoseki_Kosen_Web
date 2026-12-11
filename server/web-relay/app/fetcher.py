"""取得(HTTPX)。指示書 §7。

- 接続プールを 1 つ使い回す・TLS の検証は有効・環境変数のプロキシは使わない(trust_env=False)
- 接続は security.SafeNetworkBackend を通る(名前の解決 → 全部の IP を確かめる → その IP につなぐ)
- リダイレクトは自分でたどり、毎回 URL を確かめる(上限あり)
- 送る見出しは Accept・Accept-Language・User-Agent だけ(ページの JS の POST のときだけ Content-Type も)。
  利用者の Cookie と Authorization は送らない
- HTML と CSS は上限まで読み(ほどいてから書き換える)、そのほかは流す(Content-Encoding は付いたまま渡す)
"""

from __future__ import annotations

import ssl
import typing
from http.cookiejar import CookieJar
import ipaddress
from urllib.parse import urljoin, urlsplit, urlunsplit

import certifi
import httpcore
import httpx

from .config import Settings
from .security import RelayError, SafeNetworkBackend, validate_url

REDIRECT_STATUSES = (301, 302, 303, 307, 308)


def www_alternative(url: str) -> str | None:
    """名前が無いときに試す「www. を付けた URL」。付けられない(IP・すでに www.)なら None(段 23-1、2026-11-26)。

    dospara.co.jp のように **www の無い名前が DNS に無い**サイトがある。ブラウザの補い(Firefox の fixup など)と同じく、
    最初の 1 回だけ www. を付けて開き直す。付けた URL も validate_url と SafeNetworkBackend を通るので、守りは変わらない。
    """
    parts = urlsplit(url)
    host = (parts.hostname or "").lower()
    if host == "" or host.startswith("www."):
        return None
    try:
        ipaddress.ip_address(host)
        return None
    except ValueError:
        pass
    netloc = "www." + host + (f":{parts.port}" if parts.port else "")
    return urlunsplit((parts.scheme, netloc, parts.path, parts.query, ""))


class NoCookieJar(CookieJar):
    """**相手の Set-Cookie を覚えない**入れ物(11-19 の試験で見つけた)。

    httpx の Client は既定で Cookie を覚え、次の取得で送る。中継は 1 つの Client を全員で使い回すので、
    覚えると**ある人が受け取った Cookie が別の人の取得に付く**。ここで受け取りも送り出しも止める。
    """

    def extract_cookies(self, response, request) -> None:  # noqa: D401
        return None

    def set_cookie(self, cookie) -> None:
        return None

    def add_cookie_header(self, request) -> None:
        return None


class SafeTransport(httpx.AsyncHTTPTransport):
    """httpx の転送を、検証つきの backend を使う接続プールに差し替える。"""

    def __init__(self, backend: httpcore.AsyncNetworkBackend, max_connections: int = 20) -> None:
        super().__init__(trust_env=False, http2=False)
        context = ssl.create_default_context(cafile=certifi.where())
        context.minimum_version = ssl.TLSVersion.TLSv1_2
        self._pool = httpcore.AsyncConnectionPool(
            ssl_context=context,
            max_connections=max_connections,
            max_keepalive_connections=max(1, max_connections // 2),
            keepalive_expiry=30.0,
            http1=True,
            http2=False,
            network_backend=backend,
        )


def _accept_language(value: str | None) -> str:
    # 利用者のブラウザの言語だけは渡す(長さと文字を絞る)
    if not value:
        return "ja,en;q=0.8"
    cleaned = "".join(ch for ch in value[:100] if ch.isalnum() or ch in "-,;=. ")
    return cleaned or "ja,en;q=0.8"


class Fetcher:
    def __init__(
        self,
        settings: Settings,
        backend: httpcore.AsyncNetworkBackend | None = None,
        transport: httpx.AsyncBaseTransport | None = None,  # 試験だけ(MockTransport)。本番は必ず SafeTransport
    ) -> None:
        self.settings = settings
        self.client = httpx.AsyncClient(
            transport=transport or SafeTransport(backend or SafeNetworkBackend()),
            timeout=httpx.Timeout(
                connect=settings.connect_timeout, read=settings.read_timeout, write=10.0, pool=10.0
            ),
            follow_redirects=False,
            trust_env=False,
            headers={"User-Agent": settings.user_agent},
            cookies=NoCookieJar(),
        )

    async def aclose(self) -> None:
        await self.client.aclose()

    async def open(
        self,
        url: str,
        accept: str,
        accept_language: str | None,
        method: str = "GET",
        body: bytes | None = None,
        content_type: str | None = None,
    ) -> tuple[httpx.Response, str]:
        """URL を開く(リダイレクトをたどる)。返した応答は**呼ぶ側が必ず閉じる**。

        method は GET・HEAD・POST(POST はページの JS の fetch・XHR だけ。main.py の /x が形と大きさを確かめてから渡す)。
        POST のあとの 301・302・303 は GET でたどる(ブラウザと同じ)。307・308(本文をもう一度送れ)はたどらない。
        """
        if method not in ("GET", "HEAD", "POST"):
            raise RelayError(405, "method", "この送り方は中継できません。")
        current = validate_url(url, self.settings.blocked_domains)
        # www. を付けて開き直してよいのは、最初の 1 回の GET・HEAD で名前が無かったときだけ(リダイレクトの途中・POST はしない)
        retry_www = method in ("GET", "HEAD")
        headers = {
            "Accept": accept,
            "Accept-Language": _accept_language(accept_language),
            # br は入れていない(ほどけない)。gzip と deflate は httpx がほどける
            "Accept-Encoding": "gzip, deflate",
        }
        hops = 0
        first_dns: RelayError | None = None
        while hops <= self.settings.max_redirects:
            send_headers = dict(headers)
            if method == "POST":
                send_headers["Content-Type"] = content_type or "application/octet-stream"
            request = self.client.build_request(
                method, current, headers=send_headers, content=(body or b"") if method == "POST" else None
            )
            try:
                response = await self.client.send(request, stream=True)
            except RelayError as exc:
                if first_dns is not None and hops == 0 and exc.code == "dns":
                    raise first_dns from None  # www. 付きも無い: 利用者が入れた名前で知らせる
                alternative = www_alternative(current) if retry_www and hops == 0 and exc.code == "dns" else None
                retry_www = False
                if alternative is None:
                    raise
                try:
                    current = validate_url(alternative, self.settings.blocked_domains)
                except RelayError:
                    raise exc from None
                first_dns = exc
                continue
            except httpx.TimeoutException as exc:
                raise RelayError(504, "timeout", "相手のサイトが時間内に応えませんでした。",
                                 host=urlsplit(current).hostname, cause=type(exc).__name__) from None
            except httpx.HTTPError as exc:
                raise RelayError(502, "upstream", "相手のサイトにつなげませんでした。",
                                 host=urlsplit(current).hostname, cause=type(exc).__name__) from None
            retry_www = False
            if response.status_code in REDIRECT_STATUSES and "location" in response.headers:
                location = response.headers["location"]
                await response.aclose()
                if method == "POST":
                    if response.status_code in (307, 308):
                        raise RelayError(502, "post_redirect", "送信のあとの転送はたどれません。")
                    method, body = "GET", None
                current = validate_url(urljoin(current, location), self.settings.blocked_domains)
                hops += 1
                continue
            return response, current
        raise RelayError(508, "redirects", "リダイレクトが多すぎます。")

    @staticmethod
    async def read_limited(response: httpx.Response, limit: int) -> bytes:
        """ほどいた中身を上限まで読む。超えたら 413。"""
        length = response.headers.get("content-length")
        if length is not None and length.isdigit() and int(length) > limit:
            raise RelayError(413, "too_large", "ページが大きすぎます。")
        chunks: list[bytes] = []
        total = 0
        try:
            async for chunk in response.aiter_bytes():
                total += len(chunk)
                if total > limit:
                    raise RelayError(413, "too_large", "ページが大きすぎます。")
                chunks.append(chunk)
        except httpx.TimeoutException as exc:
            raise RelayError(504, "timeout", "相手のサイトが時間内に応えませんでした。",
                             host=response.request.url.host, cause=type(exc).__name__) from None
        except httpx.HTTPError as exc:
            raise RelayError(502, "upstream", "相手のサイトから読み切れませんでした。",
                             host=response.request.url.host, cause=type(exc).__name__) from None
        return b"".join(chunks)

    @staticmethod
    async def read_upto(response: httpx.Response, limit: int) -> tuple[bytes, typing.AsyncIterator[bytes] | None]:
        """ほどいた中身を limit まで読む。超えたら(読んだ分, 続きの流れ)を返す(JS は大きければ書き換えずに流すため。段 17-3)。

        続きの流れも**ほどいた中身**なので、流すときは Content-Encoding と Content-Length を付けない。
        """
        stream = response.aiter_bytes()
        chunks: list[bytes] = []
        total = 0
        try:
            async for chunk in stream:
                chunks.append(chunk)
                total += len(chunk)
                if total > limit:
                    return b"".join(chunks), stream
        except httpx.TimeoutException as exc:
            raise RelayError(504, "timeout", "相手のサイトが時間内に応えませんでした。",
                             host=response.request.url.host, cause=type(exc).__name__) from None
        except httpx.HTTPError as exc:
            raise RelayError(502, "upstream", "相手のサイトから読み切れませんでした。",
                             host=response.request.url.host, cause=type(exc).__name__) from None
        return b"".join(chunks), None

    @staticmethod
    async def stream_limited(response: httpx.Response, limit: int) -> typing.AsyncIterator[bytes]:
        """**ほどかずに**流す(Content-Encoding は元の見出しのまま渡すので、二重にほどかない)。上限で切る。"""
        total = 0
        try:
            async for chunk in response.aiter_raw():
                total += len(chunk)
                if total > limit:
                    break
                yield chunk
        except httpx.HTTPError:
            return
        finally:
            await response.aclose()


def charset_of(content_type: str) -> str | None:
    for part in content_type.split(";")[1:]:
        key, _, value = part.strip().partition("=")
        if key.lower() == "charset" and value:
            return value.strip().strip('"').lower()[:40]
    return None


def media_type(content_type: str) -> str:
    return content_type.split(";", 1)[0].strip().lower()
