"""UDP の通り道(段 46-2。2026-12-16。docs/22-web-relay.ipynb「UDP」)。

    アプリ ──(WebSocket /tunnel?mode=udp・Bearer 通り道の札)──▶ ここ ──(UDP)──▶ 相手

- WebSocket 1 本 = UDP の受け口 1 つ(送り元のポートが途中で変わらない。変わるとゲームの接続が切れる)。
- 1 メッセージ = UDP 1 個。形はアプリの中の部品(hev-socks5-tunnel)の UDP-in-TCP と同じで、アプリは組み直さない:
  `DATLEN(2) HDRLEN(1) ATYP(1) 宛先 ポート(2) 中身`。HDRLEN は DATLEN からポートまでの長さ。
- 通すポートは札に入っている(app/ports.py)。行き先の守りは TCP と同じ(公開の IP だけ・自分のドメインは断る)。
- **返すのは、こちらから送った相手(IP とポート)から来たものだけ。** 1 本で送れる相手と量にも上限がある。
- 量の上限は「続けて流せる量」(管理画面)と「一度に流せる量」(BURST)の 2 つ。ゲームは入る時に 1MB ほどを一度に送り、
  届かないとすぐ送り直す。1 秒ごとに切る上限だけだと 3 割を捨て、つなぎ直しになった(2026-12-17 の本番の記録)。
- 記録は「利用者の頭 6 字・行き先・個数・量・捨てた数(と理由)・秒」だけ(中身は書かない)。
"""

from __future__ import annotations

import asyncio
import collections
import ipaddress
import logging
import socket
import time
from dataclasses import dataclass

from . import ports as port_rules
from .security import RelayError, ip_allowed
from .tunnel import CLOSE_BLOCKED, CLOSE_IDLE, CLOSE_UPSTREAM, READY, TunnelHub, target_name

log = logging.getLogger("relay")

ATYP_V4, ATYP_NAME, ATYP_V6 = 1, 3, 4

# アプリの中の部品の受け皿は 1 個 1500 バイト(宛先 7 バイトと中身)。超えるとやりとりごと閉じられるので、ここで捨てる
MAX_REPLY = 1500 - 7
# 送る側(分割された大きい UDP は通さない)
MAX_SEND = 1500
# 返事を一度に流せる量(1 本につき。使った分は、続けて流せる量の速さで戻る)。上りは 1 秒分だけ
BURST_BYTES = 4 * 1024 * 1024
BURST_PACKETS = 8192


@dataclass(frozen=True)
class UdpLimits:
    # 部品の既定(60 秒)に合わせる。先に閉じると送り元のポートが変わる
    idle_seconds: float = 60
    max_seconds: float = 4 * 3600
    peers: int = 8
    # 1 秒の個数の下限。量の上限が大きいときは、1 個 512 バイトとして量に合わせて増やす
    packets_per_second: int = 300
    # 送り待ち。1 個は 1.5KB まで × 全体 16 本で 40MB に届かない(コンテナは 192MB)
    queue: int = 1536


def decode_frame(message: bytes) -> tuple[str, int, bytes] | None:
    """1 メッセージを (行き先, ポート, 中身) に。形が違えば None。"""
    if len(message) < 10:
        return None
    data_length = int.from_bytes(message[:2], "big")
    header_length = message[2]
    if len(message) != header_length + data_length:
        return None
    atyp = message[3]
    if atyp == ATYP_V4:
        size, start = 4, 4
    elif atyp == ATYP_V6:
        size, start = 16, 4
    elif atyp == ATYP_NAME:
        size, start = message[4], 5
    else:
        return None
    if size == 0 or header_length != start + size + 2:
        return None
    raw = message[start:start + size]
    if atyp == ATYP_NAME:
        try:
            host = raw.decode("ascii")
        except UnicodeDecodeError:
            return None
    else:
        host = str(ipaddress.ip_address(raw))
    port = int.from_bytes(message[start + size:start + size + 2], "big")
    return "".join(c if c.isprintable() and c != " " else "?" for c in host), port, message[header_length:]


def encode_frame(address: str, port: int, data: bytes) -> bytes:
    """返事 1 個を同じ形に(宛先の欄は返事の送り元。IPv4 だけ)。"""
    return len(data).to_bytes(2, "big") + b"\x0a\x01" + socket.inet_aton(address) + port.to_bytes(2, "big") + data


class Meter:
    """個数と量の上限。1 秒に packets 個・size バイトずつ貯まり、burst まで貯めておける。足りない分は通さない。"""

    def __init__(self, packets: int, size: int, burst_packets: int = 0, burst_size: int = 0) -> None:
        self._rates = (packets, size)
        self._caps = (max(packets, burst_packets), max(size, burst_size))
        self._p, self._b = map(float, self._caps)
        self._last: float | None = None

    def allow(self, size: int, now: float) -> bool:
        passed = 0.0 if self._last is None else max(0.0, now - self._last)
        self._last = now
        self._p = min(self._caps[0], self._p + passed * self._rates[0])
        self._b = min(self._caps[1], self._b + passed * self._rates[1])
        if self._p < 1 or self._b < size:
            return False
        self._p -= 1
        self._b -= size
        return True


class _Side:
    def __init__(self) -> None:
        self.packets = self.bytes = 0

    def add(self, size: int) -> None:
        self.packets += 1
        self.bytes += size


class UdpRelay(asyncio.DatagramProtocol):
    """UDP の受け口 1 つ。送った相手からの返事だけを列に積む。"""

    def __init__(self, limits: UdpLimits, bytes_per_second: int) -> None:
        self.limits = limits
        self.peers: set[tuple[str, int]] = set()
        self.replies: asyncio.Queue[bytes] = asyncio.Queue(limits.queue)
        self.up, self.down = _Side(), _Side()
        self.drops: collections.Counter[str] = collections.Counter()
        self.last = time.monotonic()
        self.transport: asyncio.DatagramTransport | None = None
        packets = max(limits.packets_per_second, bytes_per_second // 512)
        self._up_meter = Meter(packets, bytes_per_second)
        self._down_meter = Meter(packets, bytes_per_second, BURST_PACKETS, BURST_BYTES)

    @property
    def dropped(self) -> int:
        return self.drops.total()

    def drop_text(self) -> str:
        """記録用。`0` か `373(down-rate=370,size=3)`。"""
        reasons = ",".join(f"{name}={count}" for name, count in self.drops.most_common())
        return f"{self.dropped}({reasons})" if reasons else "0"

    def connection_made(self, transport) -> None:
        self.transport = transport

    def error_received(self, exc) -> None:  # 相手が閉じている(ICMP)。やりとりは続ける
        pass

    def send(self, address: str, port: int, data: bytes) -> bool:
        now = time.monotonic()
        peer = (address, port)
        if peer not in self.peers and len(self.peers) >= self.limits.peers:
            self.drops["peers"] += 1
            return False
        if self.transport is None or not self._up_meter.allow(len(data), now):
            self.drops["up-rate"] += 1
            return False
        self.peers.add(peer)
        self.transport.sendto(data, peer)
        self.up.add(len(data))
        self.last = now
        return True

    def datagram_received(self, data: bytes, addr) -> None:
        now = time.monotonic()
        peer = (str(addr[0]), int(addr[1]))
        if peer not in self.peers:
            self.drops["stranger"] += 1
            return
        if not 0 < len(data) <= MAX_REPLY:
            self.drops["size"] += 1
            return
        if not self._down_meter.allow(len(data), now):
            self.drops["down-rate"] += 1
            return
        try:
            self.replies.put_nowait(encode_frame(peer[0], peer[1], data))
        except asyncio.QueueFull:  # 古いものを溜めて遅らせるより、捨てる(UDP なので相手が送り直す)
            self.drops["queue"] += 1
            return
        self.down.add(len(data))
        self.last = now


class Destinations:
    """行き先の確かめ(1 本の間だけ覚える)。だめなら None。"""

    def __init__(self, hub: TunnelHub, policy: port_rules.TunnelPolicy, max_names: int = 16) -> None:
        self._hub = hub
        self._policy = policy
        self._names: dict[str, str | None] = {}
        self._max = max_names

    async def address(self, host: str, port: int) -> str | None:
        if not port_rules.contains(self._policy.udp, port):
            return None
        if host not in self._names:
            if len(self._names) >= self._max:
                return None
            self._names[host] = await self._resolve(host, port)
        return self._names[host]

    async def _resolve(self, host: str, port: int) -> str | None:
        try:
            name = target_name(host, self._hub.blocked_domains)
            addresses = await self._hub.resolve(name, port)
        except (RelayError, OSError):
            return None
        for address in addresses:
            if not ip_allowed(address):
                return None
        return next((a for a in addresses if ":" not in a), None)  # IPv4 だけ


async def pump_udp(ws, hub: TunnelHub, sub: str, policy: port_rules.TunnelPolicy, limits: UdpLimits | None = None) -> None:
    """受け入れた WebSocket と UDP の受け口をつなぎ、閉じるまで流す(数は呼ぶ側が取ってある)。"""
    limits = limits or UdpLimits()
    started = time.monotonic()
    relay = UdpRelay(limits, policy.udp_bytes_per_second)
    destinations = Destinations(hub, policy)
    first = "-"
    try:
        transport, _ = await asyncio.get_running_loop().create_datagram_endpoint(
            lambda: relay, local_addr=("0.0.0.0", 0), family=socket.AF_INET,
        )
    except OSError as exc:
        log.info("tunnel-udp-fail %s %s", sub[:6], type(exc).__name__)
        await ws.close(code=CLOSE_UPSTREAM, reason="socket")
        return
    hub.count_udp_opened += 1

    async def ws_to_udp() -> str:
        nonlocal first
        while True:
            message = await ws.receive()
            if message.get("type") == "websocket.disconnect":
                return "closed"
            frame = decode_frame(message.get("bytes") or b"")
            if frame is None or not 0 < len(frame[2]) <= MAX_SEND:
                relay.drops["form"] += 1
                continue
            host, port, data = frame
            address = await destinations.address(host, port)
            if address is None:
                relay.drops["blocked"] += 1
                if not relay.peers:  # 最初の行き先から断るなら、つないだままにしない
                    first = f"{host[:100]}:{port}"
                    return "blocked"
                continue
            if relay.send(address, port, data) and first == "-":
                first = f"{host[:100]}:{port}"

    async def udp_to_ws() -> str:
        while True:
            await ws.send_bytes(await relay.replies.get())

    async def watchdog() -> str:
        while True:
            await asyncio.sleep(min(5.0, limits.idle_seconds / 4))
            now = time.monotonic()
            if now - relay.last > limits.idle_seconds or now - started > limits.max_seconds:
                return "idle"

    tasks: set[asyncio.Task] = set()
    reason = "closed"
    try:
        await ws.send_text(READY)
        tasks = {asyncio.create_task(ws_to_udp()), asyncio.create_task(udp_to_ws()), asyncio.create_task(watchdog())}
        done, _ = await asyncio.wait(tasks, return_when=asyncio.FIRST_COMPLETED)
        for task in done:
            if task.exception() is None:
                reason = task.result()
    finally:
        # 待たずに片付ける(止められている最中に待つと、受け口が残る)
        for task in tasks:
            task.cancel()
        transport.close()
        log.info(
            "tunnel-udp %s %s %d/%d %d/%d drop=%s %s %ds", sub[:6], first,
            relay.up.packets, relay.up.bytes, relay.down.packets, relay.down.bytes, relay.drop_text(), reason,
            int(time.monotonic() - started),
        )
    if reason != "closed":  # 相手が先に閉じたときは、もう送れない
        try:
            await ws.close(code=CLOSE_IDLE if reason == "idle" else CLOSE_BLOCKED, reason=reason)
        except Exception:  # noqa: BLE001 — すれ違いで閉じられていてもよい
            pass
