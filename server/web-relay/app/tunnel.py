"""通り道(段 40。2026-12-14。docs/22-web-relay.ipynb「通り道」)。

アプリ「高専マップ 中継 VPN」が、選んだアプリの通信(HTTPS は暗号のまま)を流す口。

    アプリ ──(tunnel.<ドメイン>/api/relay-ticket.php・Logto)──▶ 札(60 秒・1 回・IP。web が作る)
           ──(POST /tunnel/auth)──▶ 通り道の札(30 分・IP)
           ──(WebSocket /tunnel?host=&port=・Bearer 通り道の札)──▶ ここが相手のサイト:443 へつなぎ、バイトをそのまま流す

- 名前は Cloudflare を通さない(灰)。札も同じ名前で取るので、札・交換・つなぐの IP がそろう。
- 行き先は中継と同じ守り(security.validate_url・resolve_checked: 内部の IP・自分のドメインは断る)。
- ポートは 80 と 443。ほかは、管理画面で「ポートを広げる」の印を付けた人の札に入っている分だけ(app/ports.py。段 46-2)。
  名前を解決した IP を確かめてから、**その IP に**つなぐ(DNS rebinding で抜けさせない)。
- 中身は見えない(HTTPS)。記録は「利用者の頭 6 字・ホスト名・上り・下り・秒」だけ。
"""

from __future__ import annotations

import asyncio
import ipaddress
import logging
import time
import typing
from dataclasses import dataclass

from .ports import WEB_PORTS, TunnelPolicy, contains, policy_from_ticket
from .security import (
    ALLOWED_PORTS,
    NonceBook,
    RelayError,
    derive_key,
    ip_allowed,
    ip_matches,
    resolve_checked,
    sign,
    validate_url,
    verify,
)

log = logging.getLogger("relay")

TICKET_PURPOSE = "tunnel-ticket"
SESSION_PURPOSE = "tunnel-session"

# つながったときに送る文字の合図(アプリはこれを見てから CONNECT に 200 を返す)
READY = "ok"

# 閉じるときの番号(アプリが理由を分けられるように。4000 番台はアプリが決めてよい範囲)
CLOSE_BLOCKED = 4403  # 行き先が内部・自分のドメイン・形の崩れ
CLOSE_BUSY = 4429  # 同時の数・1 分の数を超えた
CLOSE_UPSTREAM = 4502  # 相手につなげなかった(名前が無い・時間切れ)
CLOSE_IDLE = 4408  # 何も流れない時間が長すぎた

Opener = typing.Callable[..., typing.Awaitable[tuple[asyncio.StreamReader, asyncio.StreamWriter]]]
Resolver = typing.Callable[[str, int], typing.Awaitable[list[str]]]


@dataclass(frozen=True)
class TunnelLimits:
    session_ttl: int = 1800
    per_user: int = 32
    total: int = 96
    per_minute: int = 600
    idle_seconds: int = 120
    max_seconds: int = 3600
    connect_timeout: float = 10.0
    # 段 46-2: UDP の全体の同時の数・80 と 443 以外への 1 人 1 分の新しい接続(相手を順に探る使い方を止める)
    udp_total: int = 16
    wide_per_minute: int = 120
    chunk: int = 64 * 1024


def target_host(host: str, port: int, blocked_domains: typing.Iterable[str], policy: TunnelPolicy | None = None) -> str:
    """行き先の名前とポートを確かめて揃える。だめなら RelayError。"""
    if port not in ALLOWED_PORTS and not (policy is not None and contains(policy.tcp, port)):
        raise RelayError(400, "bad_port", "このポートへはつなげません。")
    return target_name(host, blocked_domains)


def target_name(host: str, blocked_domains: typing.Iterable[str]) -> str:
    """行き先の名前を確かめて揃える(中継の validate_url と同じ守り)。だめなら RelayError。"""
    raw = (host or "").strip()
    if raw == "" or len(raw) > 253:
        raise RelayError(400, "bad_url", "行き先の名前がありません。")
    try:
        literal = ipaddress.ip_address(raw.strip("[]"))
        shown = f"[{literal}]" if literal.version == 6 else str(literal)
    except ValueError:
        shown = raw
    url = validate_url(f"https://{shown}/", blocked_domains)
    netloc = url.split("://", 1)[1].split("/", 1)[0]
    return netloc.strip("[]")


class TunnelHub:
    """札の交換・通り道の札の確かめ・同時の数と 1 分の数・つなぐ。1 プロセス(uvicorn は 1 ワーカー)。"""

    def __init__(
        self,
        ticket_key: bytes,
        secret: bytes,
        blocked_domains: tuple[str, ...],
        limits: TunnelLimits | None = None,
        resolver: Resolver = resolve_checked,
        opener: Opener = asyncio.open_connection,
        server_ip_known: bool = False,
    ) -> None:
        self.ticket_key = ticket_key
        self.key = derive_key(secret, "tunnel")
        self.blocked_domains = blocked_domains
        self.limits = limits or TunnelLimits()
        self.nonces = NonceBook(keep_seconds=120)
        self.server_ip_known = server_ip_known
        self._resolve = resolver
        self._open = opener
        self.active: dict[str, int] = {}
        self.total = 0
        self.udp_active: dict[str, int] = {}
        self.udp_total = 0
        self._minutes: dict[str, list[int]] = {}
        self._wide_minutes: dict[str, list[int]] = {}
        self.count_opened = 0
        self.count_udp_opened = 0

    # ------------------------------------------------------------ 札

    def exchange(self, ticket: str, client_ip: str, now: int | None = None) -> tuple[str, int]:
        """web の札(60 秒・1 回・IP)を通り道の札(30 分・IP)に替える。だめなら RelayError。"""
        token, ttl, _ = self.exchange_with_policy(ticket, client_ip, now)
        return token, ttl

    def exchange_with_policy(self, ticket: str, client_ip: str, now: int | None = None) -> tuple[str, int, TunnelPolicy]:
        now = int(time.time()) if now is None else now
        data = verify(self.ticket_key, TICKET_PURPOSE, ticket, now)
        nonce = data.get("n") if data else None
        if data is None or not isinstance(nonce, str) or not (16 <= len(nonce) <= 64):
            raise RelayError(403, "ticket", "札が正しくないか、期限が切れています。")
        if not ip_matches(data["ip"], client_ip):
            raise RelayError(403, "ip_changed", "札をもらった回線と違います。もう一度接続してください。")
        if not self.nonces.use(nonce, now):
            raise RelayError(403, "ticket_used", "この札は使用済みです。")
        bound = data["ip"] if data["ip"] == "*" else client_ip
        exp = now + self.limits.session_ttl
        claims: dict = {"v": 1, "sub": data["sub"], "ip": bound, "exp": exp}
        policy = policy_from_ticket(data.get("t"), self.server_ip_known)
        if policy != TunnelPolicy() and not policy.held:
            claims["p"] = policy.claim()
        token = sign(self.key, SESSION_PURPOSE, claims)
        log.info("tunnel-auth %s %s%s", data["sub"][:6], "anywhere" if bound == "*" else "ip", " held" if policy.held else " wide" if "p" in claims else "")
        return token, self.limits.session_ttl, policy

    def session(self, authorization: str, client_ip: str, now: int | None = None) -> dict | None:
        """`Bearer 通り道の札` を確かめる。期限・IP が違えば None(理由は区別しない)。"""
        scheme, _, token = (authorization or "").partition(" ")
        if scheme.lower() != "bearer" or token == "":
            return None
        data = verify(self.key, SESSION_PURPOSE, token.strip(), now)
        if data is None or not ip_matches(data["ip"], client_ip):
            return None
        return data

    # ------------------------------------------------------------ 数

    def wide_allowed(self, sub: str, now: float | None = None) -> bool:
        """80・443 以外への新しい接続(UDP も)の 1 分の数。超えたら断る。"""
        minute = int((time.time() if now is None else now) // 60)
        if len(self._wide_minutes) > 2000:
            self._wide_minutes = {k: v for k, v in self._wide_minutes.items() if v[0] == minute}
        window = self._wide_minutes.setdefault(sub, [minute, 0])
        if window[0] != minute:
            window[0], window[1] = minute, 0
        window[1] += 1
        if window[1] == self.limits.wide_per_minute + 1:
            log.warning("tunnel-rate %s over %d/min (wide)", sub[:6], self.limits.wide_per_minute)
        return window[1] <= self.limits.wide_per_minute

    def acquire_udp(self, sub: str, policy: TunnelPolicy) -> bool:
        """UDP の同時の数(TCP とは別に数える)。空いていれば 1 つ取る。"""
        if self.udp_total >= self.limits.udp_total or self.udp_active.get(sub, 0) >= policy.udp_per_user:
            return False
        self.udp_active[sub] = self.udp_active.get(sub, 0) + 1
        self.udp_total += 1
        return True

    def release_udp(self, sub: str) -> None:
        left = self.udp_active.get(sub, 0) - 1
        if left > 0:
            self.udp_active[sub] = left
        else:
            self.udp_active.pop(sub, None)
        self.udp_total = max(0, self.udp_total - 1)

    def acquire(self, sub: str, now: float | None = None, per_user: int | None = None) -> bool:
        """同時の数と 1 分の数を見て、空いていれば 1 つ取る。per_user は札に入っている 1 人の数(無ければ既定)。"""
        per_user = self.limits.per_user if per_user is None else per_user
        minute = int((time.time() if now is None else now) // 60)
        if len(self._minutes) > 2000:
            self._minutes = {k: v for k, v in self._minutes.items() if v[0] == minute}
        window = self._minutes.setdefault(sub, [minute, 0])
        if window[0] != minute:
            window[0], window[1] = minute, 0
        if window[1] >= self.limits.per_minute:
            if window[1] == self.limits.per_minute:
                log.warning("tunnel-rate %s over %d/min", sub[:6], self.limits.per_minute)
                window[1] += 1
            return False
        if self.total >= self.limits.total or self.active.get(sub, 0) >= per_user:
            return False
        window[1] += 1
        self.active[sub] = self.active.get(sub, 0) + 1
        self.total += 1
        return True

    def release(self, sub: str) -> None:
        left = self.active.get(sub, 0) - 1
        if left > 0:
            self.active[sub] = left
        else:
            self.active.pop(sub, None)
        self.total = max(0, self.total - 1)

    # ------------------------------------------------------------ つなぐ

    async def resolve(self, name: str, port: int) -> list[str]:
        return await self._resolve(name, port)

    async def connect(self, host: str, port: int, policy: TunnelPolicy | None = None) -> tuple[asyncio.StreamReader, asyncio.StreamWriter]:
        """名前を確かめ、解決した**公開の IP に**つなぐ。だめなら RelayError か OSError。"""
        name = target_host(host, port, self.blocked_domains, policy)
        addresses = await self._resolve(name, port)
        last: Exception | None = None
        for address in addresses:
            if not ip_allowed(address):  # 解決の関数を差し替えても、ここで必ずもう一度見る
                raise RelayError(403, "blocked_ip", "内部のアドレスへはつなげません。")
            try:
                return await asyncio.wait_for(self._open(address, port), self.limits.connect_timeout)
            except (OSError, asyncio.TimeoutError) as exc:
                last = exc
        raise OSError(f"connect failed: {type(last).__name__ if last else 'none'}")


async def pump(ws, hub: TunnelHub, sub: str, host: str, port: int, policy: TunnelPolicy | None = None) -> None:
    """受け入れた WebSocket を相手のサイトへつなぎ、閉じるまで流す(数は呼ぶ側が取ってある)。"""
    started = time.monotonic()
    up = down = 0
    try:
        host = target_host(host, port, hub.blocked_domains, policy)  # 記録にも揃えた名前を残す
        reader, writer = await hub.connect(host, port, policy)
    except RelayError as exc:
        log.info("tunnel-refused %s %s %s", sub[:6], exc.code, (host or "-")[:100])
        await ws.close(code=CLOSE_BLOCKED, reason=exc.code)
        return
    except OSError as exc:
        log.info("tunnel-fail %s %s %s", sub[:6], (host or "-")[:100], str(exc)[:60])
        await ws.close(code=CLOSE_UPSTREAM, reason="connect")
        return
    hub.count_opened += 1
    last = time.monotonic()
    limits = hub.limits
    idle_seconds = limits.idle_seconds if policy is None or policy.idle_seconds is None else policy.idle_seconds

    async def ws_to_tcp() -> None:
        nonlocal up, last
        while True:
            message = await ws.receive()
            if message.get("type") == "websocket.disconnect":
                break
            data = message.get("bytes")
            if not data:
                continue  # 文字の合図は使わない
            up += len(data)
            last = time.monotonic()
            writer.write(data)
            await writer.drain()
        if writer.can_write_eof():
            try:
                writer.write_eof()
            except OSError:
                pass

    async def tcp_to_ws() -> None:
        nonlocal down, last
        while True:
            data = await reader.read(limits.chunk)
            if not data:
                break
            down += len(data)
            last = time.monotonic()
            await ws.send_bytes(data)

    async def watchdog() -> str:
        while True:
            await asyncio.sleep(5)
            now = time.monotonic()
            if now - last > idle_seconds:
                return "idle"
            if now - started > limits.max_seconds:
                return "max"

    try:
        await ws.send_text(READY)
        tasks = {asyncio.create_task(ws_to_tcp()), asyncio.create_task(tcp_to_ws())}
        dog = asyncio.create_task(watchdog())
        done, _ = await asyncio.wait(tasks | {dog}, return_when=asyncio.FIRST_COMPLETED)
        if dog in done:
            reason = "idle"
        else:
            # 片方が終わったら、もう片方の残りを少しだけ待つ(相手が送り終えて閉じた直後の取りこぼしを避ける)
            reason = "closed"
            rest = [t for t in tasks if not t.done()]
            if rest:
                await asyncio.wait(rest, timeout=2)
        for t in tasks | {dog}:
            t.cancel()
        try:
            await ws.close(code=CLOSE_IDLE if reason == "idle" else 1000)
        except Exception:  # noqa: BLE001 — 相手が先に閉じていてもよい
            pass
    finally:
        try:
            writer.close()
        except Exception:  # noqa: BLE001
            pass
        shown = host[:100] if contains(WEB_PORTS, port) else f"{host[:100]}:{port}"
        log.info("tunnel %s %s %d %d %ds", sub[:6], shown, up, down, int(time.monotonic() - started))
