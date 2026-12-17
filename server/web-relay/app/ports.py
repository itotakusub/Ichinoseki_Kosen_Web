"""通り道で通すポート(段 46-2。2026-12-16。docs/22-web-relay.ipynb「通すポート」)。

どのポートを通すかは管理画面(src/admin/relay.php)で決め、web が札の `t` に入れて署名する。ここは札の中身を読み、
**いつも断るポートを引いてから**使う(管理画面で「すべて」を選んでも外せない)。

書き方は PHP(lib/relay.php の km_relay_ports_normalize)・アプリ(PortSet.kt)と同じ: `5222,5228-5230`。`*` はすべて。
"""

from __future__ import annotations

import re
import typing
from dataclasses import dataclass

Ranges = tuple[tuple[int, int], ...]

# 設定に関わらず、いつも通す(TCP)
WEB_PORTS: Ranges = ((80, 80), (443, 443))

# いつも断る(TCP): 迷惑メール(25・465・587)と Windows の共有(135〜139・445)
BLOCKED_TCP: Ranges = ((25, 25), (135, 139), (445, 445), (465, 465), (587, 587))

# いつも断る(UDP): 小さな問い合わせに大きく答えるので、攻撃の増幅に使われる番号(DNS・NTP・SSDP・memcached など)
BLOCKED_UDP: Ranges = (
    (19, 19), (53, 53), (69, 69), (111, 111), (123, 123), (137, 139), (161, 161), (389, 389),
    (1900, 1900), (5353, 5353), (11211, 11211),
)

QUIC_PORT = 443

MAX_SPEC = 400
MAX_RANGES = 60

_ITEM = re.compile(r"([0-9]{1,5})(?:-([0-9]{1,5}))?")


def parse(spec: object) -> Ranges:
    """`5222,5228-5230` か `*` を範囲の組に。形が 1 つでも崩れていれば空(閉じる側)。"""
    if not isinstance(spec, str) or len(spec) > MAX_SPEC:
        return ()
    if spec == "*":
        return ((1, 65535),)
    if spec == "":
        return ()
    items: list[tuple[int, int]] = []
    for part in spec.split(","):
        match = _ITEM.fullmatch(part)
        if match is None:
            return ()
        low = int(match[1])
        high = int(match[2]) if match[2] is not None else low
        if not 1 <= low <= high <= 65535:
            return ()
        items.append((low, high))
    return merge(items) if len(items) <= MAX_RANGES else ()


def merge(items: typing.Iterable[tuple[int, int]]) -> Ranges:
    """並べ直し、重なり・隣り合いを 1 つにする。"""
    out: list[tuple[int, int]] = []
    for low, high in sorted(items):
        if out and low <= out[-1][1] + 1:
            out[-1] = (out[-1][0], max(out[-1][1], high))
        else:
            out.append((low, high))
    return tuple(out)


def subtract(ranges: Ranges, removed: Ranges) -> Ranges:
    out = list(ranges)
    for r_low, r_high in removed:
        rest: list[tuple[int, int]] = []
        for low, high in out:
            if r_high < low or high < r_low:
                rest.append((low, high))
                continue
            if low < r_low:
                rest.append((low, r_low - 1))
            if r_high < high:
                rest.append((r_high + 1, high))
        out = rest
    return tuple(out)


def contains(ranges: Ranges, port: int) -> bool:
    return any(low <= port <= high for low, high in ranges)


def text(ranges: Ranges) -> str:
    return ",".join(str(low) if low == high else f"{low}-{high}" for low, high in ranges)


def _clamp(value: object, default: int, low: int, high: int) -> int:
    if isinstance(value, bool) or not isinstance(value, int):
        return default
    return max(low, min(high, value))


@dataclass(frozen=True)
class TunnelPolicy:
    """1 人分の決まり。既定 = 広げていない(TCP 80・443 だけ・UDP は通さない)。"""

    tcp: Ranges = WEB_PORTS
    udp: Ranges = ()
    per_user: int | None = None  # None なら hub の既定(32)
    udp_per_user: int = 4
    idle_seconds: int | None = None  # None なら hub の既定(120)
    udp_bytes_per_second: int = 256 * 1024
    # 管理画面では広げてあるが、VPS 自身の番地(KM_RELAY_BLOCKED_IPS)が無いので広げなかった
    held: bool = False

    def claim(self) -> dict:
        """通り道の札に入れる形(引き算は済んでいる)。"""
        return {
            "tcp": text(self.tcp), "udp": text(self.udp), "c": self.per_user, "uc": self.udp_per_user,
            "idle": self.idle_seconds, "ub": self.udp_bytes_per_second,
        }

    @classmethod
    def from_claim(cls, claim: object) -> TunnelPolicy:
        if not isinstance(claim, dict):
            return cls()
        return cls(
            tcp=merge(WEB_PORTS + subtract(parse(claim.get("tcp")), BLOCKED_TCP)),
            udp=subtract(parse(claim.get("udp")), BLOCKED_UDP),
            per_user=None if claim.get("c") is None else _clamp(claim.get("c"), 32, 4, 64),
            udp_per_user=_clamp(claim.get("uc"), 4, 1, 8),
            idle_seconds=None if claim.get("idle") is None else _clamp(claim.get("idle"), 120, 60, 300),
            udp_bytes_per_second=_clamp(claim.get("ub"), 256 * 1024, 64 * 1024, 1024 * 1024),
        )


def policy_from_ticket(setting: object, server_ip_known: bool) -> TunnelPolicy:
    """web の札の `t`(管理画面の設定)から決まりを作る。`t` が無ければ広げない。

    **VPS 自身の番地がわからなければ広げない**: 広げると、VPS の中から自分の SSH や管理用のポートに届き、
    nginx の送り元の制限をすり抜けるおそれがある。
    """
    if not isinstance(setting, dict):
        return TunnelPolicy()
    if not server_ip_known:
        return TunnelPolicy(held=True)
    udp = subtract(parse(setting.get("udp")), BLOCKED_UDP + ((QUIC_PORT, QUIC_PORT),))
    if setting.get("q") == 1 and setting.get("udp") not in (None, ""):
        udp = merge(udp + ((QUIC_PORT, QUIC_PORT),))
    return TunnelPolicy(
        tcp=merge(WEB_PORTS + subtract(parse(setting.get("tcp")), BLOCKED_TCP)),
        udp=udp,
        per_user=_clamp(setting.get("c"), 32, 4, 64),
        udp_per_user=_clamp(setting.get("uc"), 4, 1, 8),
        idle_seconds=_clamp(setting.get("idle"), 120, 60, 300),
        udp_bytes_per_second=_clamp(setting.get("ukb"), 256, 64, 1024) * 1024,
    )
