"""Web 中継の入口(FastAPI)。docs/22-web-relay.ipynb。

| 入口 | 通る条件 | 中身 |
|---|---|---|
| `POST /auth` | ito4.jp/relay.php が出した 1 回限りの札(60 秒・IP) | `__Host-relay` の Cookie を出す |
| `GET /fetch?url=` | Cookie(30 分・IP。「どこからでも」の人は IP を見ない) | HTML を取り、書き換えて sandbox で返す |
| `GET /resource?id=` | サーバーが出した識別子(2 時間・IP) | CSS・画像・JS・フォント・iframe の HTML |
| `/x?t=&k=&u=`(GET・HEAD・POST・OPTIONS) | ページの札(2 時間・IP) | ページの JS が実行時に作る URL(段 17-2)。`k=f` は fetch・XHR(書き換えずに流す・POST も)、`k=e` はあとから入れた読み込み(`/resource` と同じ扱い) |
| `GET /gate` | nginx の網からだけ | nginx の auth_request が聞く。通してよければ 204・だめなら 403 |
| `GET /health` | コンテナの中(healthcheck) | `{"status":"ok"}`(外からは nginx の門番が切る) |
| `POST /tunnel/auth` | web の通り道の札(60 秒・1 回・IP。段 40) | 通り道の札(30 分・IP)と、通すポートと上限(段 46-2。app/ports.py)を JSON で返す。tunnel.<ドメイン>(灰)からだけ |
| `WebSocket /tunnel?host=&port=` | `Authorization: Bearer 通り道の札` | 相手のサイト:443(80・札が許すポート)へつなぎ、バイトをそのまま流す(app/tunnel.py) |
| `WebSocket /tunnel?mode=udp` | 同じ札(UDP を許された人だけ) | 1 メッセージ = UDP 1 個を流す(app/tunnel_udp.py) |

**許可の無い要求にはページを見せない**(2026-11-19、利用者の指示「ログイントークンまたは使用できる IP でないなら、
ページを表示させずに接続をリセット」)。nginx が先に /gate へ聞き、403 なら応答を返さずに切る(444)。
/auth の札の失敗も nginx が 444 にする。Cloudflare(橙)の向こうでは 520 に見える(利用者が選んだ)。

中継したページは **CSP の sandbox(allow-same-origin なし)** で返す。ページは「どこでもないオリジン」になり、
`.ito4.jp` の Cookie にも、この中継の Cookie にも触れない。そのため読み込みは Cookie ではなく識別子で通す。
"""

from __future__ import annotations

import asyncio
import contextlib
import html
import ipaddress
import json
import logging
import re
import time
import typing
from pathlib import Path
from urllib.parse import parse_qsl, quote, urlencode, urlsplit

import anyio
import httpx
from fastapi import FastAPI, Request, WebSocket
from fastapi.responses import HTMLResponse, JSONResponse, RedirectResponse, Response, StreamingResponse
from starlette.background import BackgroundTask

from .config import Settings, load_settings
from .css_rewriter import rewrite_stylesheet
from .fetcher import Fetcher, charset_of, media_type
from .html_rewriter import HtmlRewriter, page_charset
from .js_rewriter import rewrite_script_bytes
from .models import Health, HealthDetail
from .resource_manager import ResourceIds
from .security import NonceBook, RelayError, derive_key, ip_matches, set_extra_blocked, sign, validate_url, verify
from .ports import WEB_PORTS, TunnelPolicy, contains, text
from .tunnel import CLOSE_BLOCKED, CLOSE_BUSY, TunnelHub, TunnelLimits, pump
from .tunnel_udp import pump_udp

COOKIE_NAME = "__Host-relay"
HTML_TYPES = ("text/html", "application/xhtml+xml")
CSS_TYPE = "text/css"
# 移動の書き換え(js_rewriter)と文字コードの読み直しをする JS(段 17-3)。大きいもの(html_max_bytes 超)は書き換えずに流す
JS_TYPES = ("application/javascript", "text/javascript", "application/x-javascript", "text/ecmascript",
            "application/ecmascript", "text/jscript")
# 流すときに引き継ぐ見出し(ほかは捨てる。Set-Cookie は必ず捨てる)
PASS_HEADERS = ("content-type", "content-length", "content-encoding", "last-modified", "etag", "content-disposition")

RELAYED_CSP = "sandbox allow-scripts allow-forms allow-popups"
OWN_CSP = "default-src 'none'; style-src 'self'; img-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'"

# 中継した HTML の head の先頭に差し込む台本(段 17-2。2026-11-21)。__KM_RELAY_CONFIG__ に札と URL を入れる
SHIM_SOURCE = Path(__file__).with_name("shim.js").read_text(encoding="utf-8")
# ページの JS の POST で受ける形(ほかは 415)。フォームの送信は今までどおり中継しない(html_rewriter の _form)
POST_TYPES = ("application/json", "text/plain", "application/x-www-form-urlencoded")
# CORS の下見で返す見出しの名前(求められた名前を形だけ確かめて返す。相手へは送らない)
_HEADER_LIST = re.compile(r"[A-Za-z0-9-]+(\s*,\s*[A-Za-z0-9-]+)*")


def shim_script(token: str, base: str, origin: str, charset: str | None = None) -> str:
    """台本の本文。JSON の `<` `>` `&` は \\u で書き、`</script>` で抜けられないようにする。

    charset は元のページの文字コード(UTF-8 でないときだけ)。台本があとから足す JS の読み込み(/x?k=e)に付ける。
    """
    fields = {"t": token, "base": base, "origin": origin}
    if charset:
        fields["cs"] = charset
    config = json.dumps(fields, ensure_ascii=True, separators=(",", ":"))
    config = config.replace("<", "\\u003c").replace(">", "\\u003e").replace("&", "\\u0026")
    return SHIM_SOURCE.replace("__KM_RELAY_CONFIG__", config)

log = logging.getLogger("relay")


def public_ip_listed(networks: typing.Iterable[str]) -> bool:
    """KM_RELAY_BLOCKED_IPS に公開の IP(VPS 自身の番地)が書いてあるか。無ければ通り道のポートを広げない。"""
    for net in networks:
        try:
            if ipaddress.ip_network(net, strict=False).network_address.is_global:
                return True
        except ValueError:
            continue
    return False


class RateLimiter:
    """利用者ごと・種類ごとの 1 分の数。超えたら記録に警告(大量のリクエストの検知)。"""

    def __init__(self) -> None:
        self._windows: dict[tuple[str, str], list[int]] = {}

    def allow(self, sub: str, kind: str, limit: int, now: float | None = None) -> bool:
        minute = int((time.time() if now is None else now) // 60)
        if len(self._windows) > 2000:
            self._windows = {k: v for k, v in self._windows.items() if v[0] == minute}
        window = self._windows.setdefault((sub, kind), [minute, 0])
        if window[0] != minute:
            window[0], window[1] = minute, 0
        window[1] += 1
        if window[1] == limit + 1:
            log.warning("rate %s %s over %d/min", kind, sub[:6], limit)
        return window[1] <= limit


class Relay:
    def __init__(self, settings: Settings, fetcher: Fetcher | None = None) -> None:
        self.settings = settings
        set_extra_blocked(settings.blocked_ips)
        self.fetcher = fetcher or Fetcher(settings)
        self.cookie_key = derive_key(settings.secret, "cookie")
        # ページの札(台本が /x に付ける。Cookie・識別子とは別の鍵)
        self.page_key = derive_key(settings.secret, "page")
        self.ids = ResourceIds(settings.secret, settings.resource_ttl)
        self.nonces = NonceBook(keep_seconds=120)
        self.rates = RateLimiter()
        # 通り道(段 40。app/tunnel.py)。札は web と同じ鍵・用途は tunnel-ticket(中継の札と取り違えない)
        self.tunnel = TunnelHub(
            settings.ticket_key,
            settings.secret,
            settings.blocked_domains,
            TunnelLimits(
                session_ttl=settings.tunnel_ttl,
                per_user=settings.tunnel_per_user,
                total=settings.tunnel_total,
                per_minute=settings.tunnel_per_minute,
                udp_total=settings.tunnel_udp_total,
            ),
            server_ip_known=public_ip_listed(settings.blocked_ips),
        )
        self.slots = asyncio.Semaphore(settings.concurrency)
        self.parse_slots = asyncio.Semaphore(settings.parse_concurrency)
        self.inflight = 0
        self.count_pages = 0
        self.count_resources = 0
        self._trusted = tuple(ipaddress.ip_network(n) for n in settings.trusted_proxies)

    # ------------------------------------------------------------ 送り元・利用者

    def client_ip(self, request: Request) -> str:
        """nginx(信じる網)から来たときだけ X-Real-IP を使う。それ以外は直の相手。"""
        peer = request.client.host if request.client else ""
        try:
            trusted = any(ipaddress.ip_address(peer) in net for net in self._trusted)
        except ValueError:
            trusted = False
        if trusted:
            real = request.headers.get("x-real-ip", "").strip()
            try:
                return str(ipaddress.ip_address(real))
            except ValueError:
                pass
        return peer

    def from_proxy(self, request: Request) -> bool:
        peer = request.client.host if request.client else ""
        try:
            return any(ipaddress.ip_address(peer) in net for net in self._trusted)
        except ValueError:
            return False

    def allowed(self, path: str, query: str, request: Request) -> bool:
        """門番の判定。読み込みは識別子と IP、ほかは Cookie と IP。札の口・health・門番そのものは通さない。"""
        if path == "/resource":
            ident = dict(parse_qsl(query, keep_blank_values=True)).get("id", "")
            return self.ids.open(ident, self.client_ip(request)) is not None
        if path == "/x":
            token = dict(parse_qsl(query, keep_blank_values=True)).get("t", "")
            return self.open_page_token(token, self.client_ip(request)) is not None
        if path in ("/auth", "/gate", "/health") or path.startswith("/tunnel"):
            # 通り道(段 40)は tunnel.<ドメイン> の口。acsess からは Cookie があっても通さない
            return False
        return self.session(request) is not None

    def session(self, request: Request) -> dict | None:
        token = request.cookies.get(COOKIE_NAME, "")
        payload = verify(self.cookie_key, "relay-cookie", token)
        if payload is None or not ip_matches(payload["ip"], self.client_ip(request)):
            return None
        return payload

    # ------------------------------------------------------------ ページの札(段 17-2)

    def page_token(self, sub: str, ip: str, depth: int, now: int | None = None) -> str:
        """中継したページの台本が /x に付ける札。利用者・IP・深さを入れ、2 時間(読み込みの識別子と同じ)で切れる。

        札はページの中に書かれるので、ページの JS からも見える。それでも使えるのは同じ利用者・同じ IP からだけで、
        中継できる先は /fetch と同じ(公開のインターネットだけ。security.validate_url と SafeNetworkBackend)。
        """
        now = int(time.time()) if now is None else now
        return sign(self.page_key, "relay-page", {"v": 1, "sub": sub, "ip": ip, "exp": now + self.settings.resource_ttl, "d": depth})

    def open_page_token(self, token: str, client_ip: str) -> dict | None:
        payload = verify(self.page_key, "relay-page", token)
        if payload is None or not isinstance(payload.get("d"), int) or not ip_matches(payload["ip"], client_ip):
            return None
        return payload

    def shim_maker(self, sub: str, ip: str) -> typing.Callable[[str, int], str]:
        def make(base: str, depth: int, charset: str | None = None) -> str:
            return shim_script(self.page_token(sub, ip, depth), base, self.settings.public_url, charset)

        return make

    # ------------------------------------------------------------ 中継の URL を作る

    def page_url(self, url: str) -> str | None:
        try:
            validate_url(url, self.settings.blocked_domains)
        except RelayError:
            return None
        return "/fetch?url=" + quote(url, safe="")

    def resource_maker(self, sub: str, ip: str) -> typing.Callable[[str, int], str | None]:
        def make(url: str, depth: int, charset: str | None = None) -> str | None:
            if depth > self.settings.max_depth:
                return None
            try:
                checked = validate_url(url, self.settings.blocked_domains)
            except RelayError:
                return None
            return "/resource?id=" + self.ids.issue(checked, sub, ip, depth, charset=charset)

        return make

    # ------------------------------------------------------------ 取って返す

    async def relay(
        self,
        request: Request,
        url: str,
        sub: str,
        bound_ip: str,
        depth: int,
        kind: str,
        raw: bool = False,
        method: str = "GET",
        body: bytes | None = None,
        content_type: str | None = None,
        charset_hint: str | None = None,
    ) -> Response:
        """取って返す。raw(/x の k=f)は HTML も CSS も JS も書き換えずに流す(ページの JS が読む形のまま)。

        charset_hint は JS を読み込んだページの文字コード(識別子の c・/x の c)。見出しに charset が無い JS をそれで読む。
        """
        try:
            await asyncio.wait_for(self.slots.acquire(), timeout=10)
        except TimeoutError:
            raise RelayError(503, "busy", "混み合っています。少し待ってから開き直してください。") from None
        released = False

        def release() -> None:
            nonlocal released
            if not released:
                released = True
                self.inflight -= 1
                self.slots.release()

        self.inflight += 1
        streaming = False
        try:
            accept = request.headers.get("accept", "*/*")[:200] or "*/*"
            async with asyncio.timeout(self.settings.total_timeout):
                response, final_url = await self.fetcher.open(
                    url, accept, request.headers.get("accept-language"), method, body, content_type
                )
            domain = urlsplit(final_url).hostname or "-"
            ctype = response.headers.get("content-type", "application/octet-stream")
            mtype = media_type(ctype)
            make_res = self.resource_maker(sub, bound_ip)

            if mtype in HTML_TYPES and not raw:
                try:
                    async with asyncio.timeout(self.settings.total_timeout):
                        page = await self.fetcher.read_limited(response, self.settings.html_max_bytes)
                finally:
                    await response.aclose()
                rewriter = HtmlRewriter(self.page_url, make_res, self.settings.max_depth, self.shim_maker(sub, bound_ip))
                async with self.parse_slots:
                    text = await anyio.to_thread.run_sync(
                        lambda: rewriter.rewrite(page, final_url, charset_of(ctype), depth)
                    )
                out = text.encode("utf-8")
                log.info("%s %s %s %d %d", kind, sub[:6], domain, response.status_code, len(out))
                return Response(
                    out, status_code=response.status_code, media_type="text/html; charset=utf-8",
                    headers=self.relayed_headers(kind, page=True),
                )

            if mtype == CSS_TYPE and not raw:
                try:
                    async with asyncio.timeout(self.settings.total_timeout):
                        sheet = await self.fetcher.read_limited(response, self.settings.html_max_bytes)
                finally:
                    await response.aclose()
                css = sheet.decode(charset_of(ctype) or "utf-8", errors="replace")
                async with self.parse_slots:
                    text = await anyio.to_thread.run_sync(
                        lambda: rewrite_stylesheet(css, final_url, make_res, depth, self.settings.max_depth)
                    )
                out = text.encode("utf-8")
                log.info("%s %s %s %d %d", kind, sub[:6], domain, response.status_code, len(out))
                return Response(
                    out, status_code=response.status_code, media_type="text/css; charset=utf-8",
                    headers=self.relayed_headers(kind, page=False),
                )

            if mtype in JS_TYPES and not raw:
                length = response.headers.get("content-length", "")
                if not (length.isdigit() and int(length) > self.settings.html_max_bytes):
                    try:
                        async with asyncio.timeout(self.settings.total_timeout):
                            head, rest = await self.fetcher.read_upto(response, self.settings.html_max_bytes)
                    except BaseException:
                        await response.aclose()
                        raise
                    if rest is None:
                        await response.aclose()
                        async with self.parse_slots:
                            out, changed = await anyio.to_thread.run_sync(
                                lambda: rewrite_script_bytes(head, charset_of(ctype), page_charset(charset_hint))
                            )
                        log.info("%s %s %s %d %d", kind, sub[:6], domain, response.status_code, len(out))
                        return Response(
                            out, status_code=response.status_code,
                            media_type="text/javascript; charset=utf-8" if changed else ctype,
                            headers=self.relayed_headers(kind, page=False),
                        )
                    # 大きい JS: 読んだ分と続きを書き換えずに流す(ほどいた中身なので Content-Encoding は付けない)
                    headers = self.relayed_headers(kind, page=False)
                    for name in ("last-modified", "etag"):
                        if name in response.headers:
                            headers[name] = response.headers[name]
                    log.info("%s %s %s %d %s", kind, sub[:6], domain, response.status_code, "big-js")
                    limit = self.settings.resource_max_bytes

                    async def decoded_iter() -> typing.AsyncIterator[bytes]:
                        total = len(head)
                        try:
                            yield head
                            async for chunk in rest:
                                total += len(chunk)
                                if total > limit:
                                    break
                                yield chunk
                        except httpx.HTTPError:
                            return
                        finally:
                            release()
                            await response.aclose()

                    async def close_big() -> None:
                        release()
                        await response.aclose()

                    big = StreamingResponse(
                        decoded_iter(), status_code=response.status_code, media_type=ctype, headers=headers,
                        background=BackgroundTask(close_big),
                    )
                    streaming = True
                    return big

            # そのほか(画像・JS・フォント・動画など)は流す。枠(slot)は流し終わるまで持つ
            headers = self.relayed_headers(kind, page=False)
            for name in PASS_HEADERS:
                if name in response.headers and name != "content-type":
                    headers[name] = response.headers[name]
            length = response.headers.get("content-length", "-")
            if length.isdigit() and int(length) > self.settings.resource_max_bytes:
                await response.aclose()
                raise RelayError(413, "too_large", "ファイルが大きすぎます。")
            log.info("%s %s %s %d %s", kind, sub[:6], domain, response.status_code, length)
            limit = self.settings.resource_max_bytes

            async def body_iter() -> typing.AsyncIterator[bytes]:
                try:
                    async for chunk in self.fetcher.stream_limited(response, limit):
                        yield chunk
                finally:
                    release()

            async def cleanup() -> None:
                # 流し始める前に切られたとき(body_iter の finally が走らない)も、枠と接続を必ず返す
                release()
                await response.aclose()

            stream = StreamingResponse(
                body_iter(), status_code=response.status_code, media_type=ctype, headers=headers,
                background=BackgroundTask(cleanup),
            )
            streaming = True  # 枠は流し終わったとき(body_iter の finally)に返す
            return stream
        except TimeoutError:
            raise RelayError(504, "timeout", "相手のサイトが時間内に応えませんでした。") from None
        finally:
            if not streaming:
                release()

    def relayed_headers(self, kind: str, page: bool) -> dict[str, str]:
        headers = {
            "Content-Security-Policy": RELAYED_CSP,
            "Referrer-Policy": "no-referrer",
            "X-Content-Type-Options": "nosniff",
            "Cache-Control": "private, no-store" if page else "private, max-age=600",
        }
        if kind in ("resource", "xhr"):
            # sandbox のページは「どこでもないオリジン」。フォント・module の JS・ページの JS の fetch は CORS で取りに来る。
            # 識別子と札が鍵なので、誰に読ませてもよい公開の中身だけ(Cookie は付けない・受けない)
            headers["Access-Control-Allow-Origin"] = "*"
            headers["Cross-Origin-Resource-Policy"] = "cross-origin"
        if kind == "xhr":
            # ページの JS が読むデータ。溜めない(利用者ごと・その時の中身)
            headers["Cache-Control"] = "private, no-store"
        return headers

    def preflight_headers(self, request: Request) -> dict[str, str]:
        """CORS の下見(OPTIONS)への答え。求められた見出しの名前は形だけ確かめて返す(相手へは Content-Type しか送らない)。"""
        wanted = request.headers.get("access-control-request-headers", "").strip()[:500]
        headers = {
            "Access-Control-Allow-Origin": "*",
            "Access-Control-Allow-Methods": "GET, HEAD, POST",
            "Access-Control-Max-Age": "600",
            "Cache-Control": "no-store",
        }
        if wanted and _HEADER_LIST.fullmatch(wanted):
            headers["Access-Control-Allow-Headers"] = wanted
        return headers


# ---------------------------------------------------------------- 画面(自分のページ)


def own_page(title: str, body_html: str, status: int = 200) -> HTMLResponse:
    page = (
        "<!doctype html><html lang=\"ja\"><head><meta charset=\"utf-8\">"
        "<meta name=\"viewport\" content=\"width=device-width, initial-scale=1\">"
        f"<title>{html.escape(title)} | acsess</title><link rel=\"stylesheet\" href=\"/static/relay.css\"></head>"
        f"<body><main class=\"relay-main\"><h1>{html.escape(title)}</h1>{body_html}</main></body></html>"
    )
    return HTMLResponse(
        page,
        status_code=status,
        headers={
            "Content-Security-Policy": OWN_CSP,
            "Cache-Control": "no-store",
            "Referrer-Policy": "no-referrer",
            "X-Content-Type-Options": "nosniff",
            "X-Frame-Options": "DENY",
        },
    )


def drop() -> Response:
    """許可の無い要求への答え。nginx が門番の 403 を 444(何も返さずに切る)に替える。中身は持たない。"""
    return Response(status_code=403, headers={"Cache-Control": "no-store"})


def error_page(error: RelayError, status: int | None = None) -> HTMLResponse:
    return own_page(
        "開けませんでした",
        f"<p data-relay-error=\"{html.escape(error.code)}\">{html.escape(error.message)}</p><p><a href=\"/\">URL を入れ直す</a></p>",
        error.status if status is None else status,
    )


def shown_status(path: str, error: RelayError) -> int:
    """利用者に返す番号。**ページを開いたとき(/fetch)の中継自身の 5xx は 200 にする**(段 23-1、2026-11-26)。

    acsess は Cloudflare(橙)の後ろにあり、5xx は Cloudflare の失敗の画面に見える(dospara.co.jp を開くと「Cloudflare の 502」
    に見えた。中身は中継の「名前を解決できませんでした」)。ページは人が読むので、中継の画面がそのまま見えるよう 200 で返す。
    読み込み(/resource)と /x は番号のまま(ページの JS が失敗の番号を読む)。4xx(400・403・413・429)も番号のまま。
    """
    if path == "/fetch" and error.status >= 500:
        return 200
    return error.status


def _rss_kb() -> int | None:
    try:
        with open("/proc/self/status", encoding="ascii") as fh:
            for line in fh:
                if line.startswith("VmRSS:"):
                    return int(line.split()[1])
    except OSError:
        return None
    return None


# ---------------------------------------------------------------- アプリ


def create_app(settings: Settings | None = None, fetcher: Fetcher | None = None) -> FastAPI:
    state: dict[str, Relay] = {}

    @contextlib.asynccontextmanager
    async def lifespan(app: FastAPI):
        try:
            state["relay"] = Relay(settings or load_settings(), fetcher)
        except RuntimeError as exc:
            # 鍵が無い・短いときは**落ちずに止まった顔をする**(再起動を繰り返さない。入口はどれも 503)。
            # 鍵を .env に書いて -Action up すれば読み直す
            log.error("not configured: %s", exc)
        yield
        if "relay" in state:
            await state["relay"].fetcher.aclose()

    app = FastAPI(lifespan=lifespan, docs_url=None, redoc_url=None, openapi_url=None)

    def relay() -> Relay:
        return state["relay"]

    @app.middleware("http")
    async def not_configured(request: Request, call_next):
        if "relay" in state:
            return await call_next(request)
        if request.url.path == "/health":
            # healthcheck は通す(止まった顔のまま再起動させない)。外から見ても「未設定」しか分からない
            return JSONResponse(Health(status="disabled").model_dump(), headers={"Cache-Control": "no-store"})
        if request.url.path == "/gate":
            return drop()
        return own_page("Web 中継", "<p>Web 中継は今は使えません(準備中)。</p>", 503)

    @app.exception_handler(RelayError)
    async def on_relay_error(request: Request, exc: RelayError):
        # 相手のホスト名と元の例外の種類まで残す(パス・クエリは残さない)。502 の原因を後から追えるように(段 23-1)
        log.info("error %s %d %s %s", exc.code, exc.status, exc.host or "-", exc.cause or "-")
        page = error_page(exc, shown_status(request.url.path, exc))
        if request.url.path == "/x":
            # ページの JS が失敗の番号を読めるように(CORS が無いと「通信の失敗」にしか見えない)
            page.headers["Access-Control-Allow-Origin"] = "*"
        return page

    @app.get("/gate")
    async def gate(request: Request):
        """nginx の auth_request(acsess の server の location /)が、要求ごとに先に聞く。"""
        r = relay()
        if not r.from_proxy(request):
            return drop()
        parts = urlsplit(request.headers.get("x-original-uri", "")[:4096])
        if r.allowed(parts.path, parts.query, request):
            return Response(status_code=204)
        return drop()

    @app.get("/")
    async def index(request: Request):
        # 門番が先に切るので、ここへ Cookie なしで来ることは無い(来ても中身は見せない)
        if relay().session(request) is None:
            return drop()
        return own_page(
            "Web 中継",
            "<form method=\"get\" action=\"/fetch\" class=\"relay-form\">"
            "<label for=\"u\">開く URL</label>"
            "<input id=\"u\" name=\"url\" type=\"url\" required maxlength=\"2048\" placeholder=\"https://example.com/\">"
            "<button type=\"submit\">開く</button></form>"
            "<p class=\"relay-note\">JavaScript で後から読み込む中身も中継します(動かないページもあります)。"
            "ログインが要るページは表示されないことがあります。フォームの送信(POST)は中継しません。</p>",
        )

    @app.post("/auth")
    async def auth(request: Request):
        r = relay()
        raw = await request.body()
        if len(raw) > 8192:
            raise RelayError(413, "too_large", "送られた内容が大きすぎます。")
        fields = dict(parse_qsl(raw.decode("ascii", errors="replace"), keep_blank_values=True))
        ticket = verify(r.settings.ticket_key, "relay-ticket", fields.get("t", ""))
        nonce = ticket.get("n") if ticket else None
        if ticket is None or not isinstance(nonce, str) or not (16 <= len(nonce) <= 64):
            raise RelayError(403, "ticket", "入るための札が正しくないか、期限が切れています。ito4.jp から開き直してください。")
        if not ip_matches(ticket["ip"], r.client_ip(request)):
            # 入り直しに戻すと IPv4 と IPv6 の違いで回り続けることがあるので、ここで止めて知らせる
            raise RelayError(403, "ip_changed", "接続元の IP が ito4.jp と中継とで違います。同じ回線から開き直してください。")
        if not r.nonces.use(nonce):
            raise RelayError(403, "ticket_used", "この札は使用済みです。ito4.jp から開き直してください。")
        now = int(time.time())
        cookie = sign(r.cookie_key, "relay-cookie", {"v": 1, "sub": ticket["sub"], "ip": ticket["ip"], "exp": now + r.settings.cookie_ttl})
        back = fields.get("r", "/")
        if not (back == "/" or back.startswith("/fetch?")) or len(back) > 3000 or "\\" in back:
            back = "/"
        response = RedirectResponse(back, status_code=303)
        response.set_cookie(
            COOKIE_NAME, cookie, max_age=r.settings.cookie_ttl, path="/", secure=True, httponly=True, samesite="lax"
        )
        log.info("auth %s %s", ticket["sub"][:6], "anywhere" if ticket["ip"] == "*" else "ip")
        return response

    @app.post("/tunnel/auth")
    async def tunnel_auth(request: Request):
        """web の通り道の札を、通り道の札に替える(段 40)。答えは JSON(アプリが読む)。"""
        r = relay()
        if not r.from_proxy(request):
            return drop()
        raw = await request.body()
        if len(raw) > 8192:
            return JSONResponse({"error": "too_large"}, status_code=413, headers={"Cache-Control": "no-store"})
        fields = dict(parse_qsl(raw.decode("ascii", errors="replace"), keep_blank_values=True))
        try:
            token, ttl, policy = r.tunnel.exchange_with_policy(fields.get("t", ""), r.client_ip(request))
        except RelayError as exc:
            log.info("tunnel-auth-refused %s", exc.code)
            return JSONResponse({"error": exc.code, "message": exc.message}, status_code=exc.status, headers={"Cache-Control": "no-store"})
        # 通すポートと上限(段 46-2)。アプリはこれに従って、通らない通信を送らない。守るのはこちら(札の中身)
        rules = {
            "tcp": text(policy.tcp), "udp": text(policy.udp), "held": policy.held,
            "tcpMax": policy.per_user or r.settings.tunnel_per_user, "udpMax": policy.udp_per_user,
        }
        return JSONResponse({"token": token, "expiresIn": ttl, "ports": rules}, headers={"Cache-Control": "no-store"})

    @app.websocket("/tunnel")
    async def tunnel(ws: WebSocket):
        """通り道(段 40)。札が正しくなければ受け入れずに閉じる(nginx の向こうでは 403)。"""
        r = relay()
        if not r.from_proxy(ws):
            await ws.close(code=1008)
            return
        session = r.tunnel.session(ws.headers.get("authorization", ""), r.client_ip(ws))
        if session is None:
            await ws.close(code=1008)
            return
        sub = session["sub"]
        policy = TunnelPolicy.from_claim(session.get("p"))
        if ws.query_params.get("mode", "") == "udp":
            await ws.accept()
            if not policy.udp or not r.tunnel.wide_allowed(sub) or not r.tunnel.acquire_udp(sub, policy):
                await ws.close(code=CLOSE_BUSY if policy.udp else CLOSE_BLOCKED, reason="busy" if policy.udp else "udp_off")
                return
            try:
                await pump_udp(ws, r.tunnel, sub, policy)
            finally:
                r.tunnel.release_udp(sub)
            return
        host = ws.query_params.get("host", "")[:300]
        try:
            port = int(ws.query_params.get("port", "443"))
        except ValueError:
            port = -1
        if (not contains(WEB_PORTS, port) and contains(policy.tcp, port) and not r.tunnel.wide_allowed(sub)) or not r.tunnel.acquire(sub, per_user=policy.per_user):
            await ws.accept()
            await ws.close(code=CLOSE_BUSY, reason="busy")
            return
        try:
            await ws.accept()
            await pump(ws, r.tunnel, sub, host, port, policy)
        finally:
            r.tunnel.release(sub)

    @app.get("/fetch")
    async def fetch(request: Request):
        r = relay()
        session = r.session(request)
        if session is None:
            return drop()
        params = list(request.query_params.multi_items())
        target = ""
        relay_base = next((v for k, v in params if k == "__relay_url"), None)
        if relay_base is not None:
            # GET のフォーム。元のページが UTF-8 でなければ、その文字コードで送り直す(ブラウザは UTF-8 で送ってくる。
            # 書けない字は数値の参照 &#…; にする = ブラウザと同じ)
            form_cs = page_charset(next((v for k, v in params if k == "__relay_cs"), "")[:40] or None)
            rest = [(k, v) for k, v in params if k not in ("__relay_url", "__relay_cs")]
            query = urlencode(rest, encoding=form_cs or "utf-8", errors="xmlcharrefreplace") if rest else ""
            target = relay_base + ("?" + query if query else "")
        else:
            target = request.query_params.get("url", "")
            # ページの JS が location.href(中継の URL)に項目を足して移動したもの(Google の確かめの sg_ss・sei など)は、
            # 相手の URL に付け直す(段 17-3)
            extra = [(k, v) for k, v in params if k != "url"]
            if target and extra:
                page, sep, frag = target.partition("#")
                target = page + ("&" if "?" in page else "?") + urlencode(extra) + (sep + frag)
        if not r.rates.allow(session["sub"], "page", r.settings.page_rate_per_min):
            raise RelayError(429, "rate", "短い間に開きすぎです。1 分ほど待ってください。")
        r.count_pages += 1
        return await r.relay(request, target, session["sub"], session["ip"], 0, "page")

    @app.get("/resource")
    async def resource(request: Request, id: str = ""):
        r = relay()
        data = r.ids.open(id, r.client_ip(request))
        if data is None:
            return drop()
        if not r.rates.allow(data["s"], "resource", r.settings.resource_rate_per_min):
            raise RelayError(429, "rate", "短い間に読み込みすぎです。")
        r.count_resources += 1
        return await r.relay(request, data["u"], data["s"], data["i"], int(data["d"]), "resource", charset_hint=data.get("c"))

    @app.api_route("/x", methods=["GET", "HEAD", "POST", "OPTIONS"])
    async def x(request: Request):
        """ページの JS が実行時に作る URL(段 17-2。app/shim.js が付け替える)。門番は札と IP を見る(nginx の location = /x)。"""
        r = relay()
        params = request.query_params
        data = r.open_page_token(params.get("t", ""), r.client_ip(request))
        kind = params.get("k", "")
        if data is None or kind not in ("f", "e"):
            return drop()
        if request.method == "OPTIONS":
            return Response(status_code=204, headers=r.preflight_headers(request))
        body: bytes | None = None
        content_type: str | None = None
        if request.method == "POST":
            # **POST はページの JS の fetch・XHR だけ**(k=f)。フォームの送信は書き換えで /post-unsupported へ向けてある
            if kind != "f":
                raise RelayError(405, "method", "この読み込みは送信できません。")
            content_type = request.headers.get("content-type", "").strip()[:200]
            if media_type(content_type) not in POST_TYPES:
                raise RelayError(415, "post_type", "この形の送信は中継できません。")
            chunks: list[bytes] = []
            total = 0
            async for chunk in request.stream():
                total += len(chunk)
                if total > r.settings.post_max_bytes:
                    raise RelayError(413, "too_large", "送る内容が大きすぎます。")
                chunks.append(chunk)
            body = b"".join(chunks)
        if not r.rates.allow(data["sub"], "xhr" if kind == "f" else "resource",
                             r.settings.xhr_rate_per_min if kind == "f" else r.settings.resource_rate_per_min):
            raise RelayError(429, "rate", "短い間に読み込みすぎです。")
        if kind == "f":
            return await r.relay(request, params.get("u", ""), data["sub"], data["ip"], int(data["d"]), "xhr",
                                 raw=True, method=request.method, body=body, content_type=content_type)
        r.count_resources += 1
        return await r.relay(request, params.get("u", ""), data["sub"], data["ip"], int(data["d"]), "resource",
                             method=request.method, charset_hint=page_charset(params.get("c", "")[:40] or None))

    @app.get("/post-unsupported")
    async def post_unsupported(request: Request):
        # POST のフォームは書き換えで GET のこの口へ向け、項目の名前を外してある(中身を送らせない)。
        # 中継したページ(sandbox)からの POST には Cookie が付かず、門番が切ってしまうため
        if relay().session(request) is None:
            return drop()
        return own_page("送信は中継しません", "<p>このフォームは送信(POST)を使うため、中継できません。</p><p><a href=\"/\">URL を入れ直す</a></p>")

    @app.get("/health")
    async def health(request: Request):
        r = relay()
        peer = request.client.host if request.client else ""
        if peer in ("127.0.0.1", "::1") and "x-real-ip" not in request.headers:
            return JSONResponse(
                HealthDetail(
                    status="ok", inflight=r.inflight, rss_kb=_rss_kb(), pages=r.count_pages, resources=r.count_resources
                ).model_dump()
            )
        return JSONResponse(Health(status="ok").model_dump(), headers={"Cache-Control": "no-store"})

    @app.get("/static/relay.css")
    async def static_css():
        return Response(_CSS, media_type="text/css; charset=utf-8", headers={"Cache-Control": "public, max-age=3600"})

    @app.get("/robots.txt")
    async def robots():
        return Response("User-agent: *\nDisallow: /\n", media_type="text/plain")

    return app


_CSS = """
:root { color-scheme: light dark; --fg: #1f2937; --bg: #f8fafc; --accent: #2563eb; --muted: #64748b; }
@media (prefers-color-scheme: dark) { :root { --fg: #e5e7eb; --bg: #0f172a; --accent: #60a5fa; --muted: #94a3b8; } }
body { margin: 0; font-family: system-ui, sans-serif; background: var(--bg); color: var(--fg); }
.relay-main { max-width: 40rem; margin: 3rem auto; padding: 0 1rem; }
h1 { font-size: 1.4rem; }
.relay-form { display: flex; flex-wrap: wrap; gap: .5rem; align-items: center; }
.relay-form label { width: 100%; font-weight: 600; }
.relay-form input { flex: 1 1 16rem; padding: .6rem; font-size: 1rem; border: 1px solid var(--muted); border-radius: .4rem; background: transparent; color: inherit; }
.relay-form button { padding: .6rem 1.2rem; font-size: 1rem; border: 0; border-radius: .4rem; background: var(--accent); color: #fff; }
.relay-note { color: var(--muted); font-size: .9rem; }
a { color: var(--accent); }
"""

# 記録は「ドメインだけ」(利用者の選択)。**中継先の URL を出す記録は全部止める**:
# - uvicorn のアクセスログ(パスとクエリ = 中継先)… 起動の引数 --no-access-log
# - httpx の INFO(「HTTP Request: GET <URL 全体>」を出す。11-19 に手元で見つけた)・httpcore の DEBUG
# - uvicorn.error の INFO の WebSocket の行(段 40。12-14 に本番で見つけた)… 受け入れ・断りのたびに
#   「送り元 - "WebSocket /tunnel?host=行き先&port=…" 403」を出す。通り道の記録は tunnel.py の 1 行だけにする。
#   接続ごとの「connection open / closed」も落とす(中身が無く、通り道では数が多い)。起動の知らせと WARNING 以上は残す
logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s %(message)s")
for _name in ("httpx", "httpcore", "uvicorn.access"):
    logging.getLogger(_name).setLevel(logging.WARNING)


class _DropWebSocketLines(logging.Filter):
    def filter(self, record: logging.LogRecord) -> bool:
        if record.levelno > logging.INFO:
            return True
        message = record.getMessage()
        return '"WebSocket ' not in message and message not in ("connection open", "connection closed")


logging.getLogger("uvicorn.error").addFilter(_DropWebSocketLines())

app = create_app()
