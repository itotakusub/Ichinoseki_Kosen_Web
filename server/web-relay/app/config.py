"""設定。**ENV だけから読む**(.env は compose が渡す)。鍵が無い・短いときは起動しない。"""

from __future__ import annotations

import os
from dataclasses import dataclass, field

# 鍵の最短の長さ(文字)。PHP の lib/relay.php の KM_RELAY_KEY_MIN と同じ
KEY_MIN = 32


def _int(name: str, default: int, low: int, high: int) -> int:
    raw = os.environ.get(name, "").strip()
    try:
        value = int(raw) if raw != "" else default
    except ValueError:
        value = default
    return max(low, min(high, value))


def _list(name: str, default: str) -> tuple[str, ...]:
    raw = os.environ.get(name, default)
    return tuple(part.strip().lower().strip(".") for part in raw.split(",") if part.strip())


@dataclass(frozen=True)
class Settings:
    ticket_key: bytes
    secret: bytes
    # 中継の公開の入口(例: https://acsess.ito4.jp)と、入り直しのページ(例: https://ito4.jp/relay.php)
    public_url: str
    start_url: str
    # 中継しないドメイン(自分のサイト・旧ドメイン。ループと自分への攻撃を防ぐ)。下の名前も含む
    blocked_domains: tuple[str, ...]
    user_agent: str
    # 中継しない IP・CIDR(VPS 自身の公開 IP など)。security.set_extra_blocked に渡す
    blocked_ips: tuple[str, ...] = ()
    # 上限
    html_max_bytes: int = 3 * 1024 * 1024
    resource_max_bytes: int = 20 * 1024 * 1024
    connect_timeout: float = 5.0
    read_timeout: float = 15.0
    total_timeout: float = 25.0
    concurrency: int = 5
    parse_concurrency: int = 2
    max_redirects: int = 5
    max_depth: int = 5
    cookie_ttl: int = 1800
    resource_ttl: int = 7200
    page_rate_per_min: int = 60
    resource_rate_per_min: int = 600
    # ページの JS の取得(/x?k=f。段 17-2)の 1 分の数と、POST の本文の上限(nginx の location = /x の 64k と揃える)
    xhr_rate_per_min: int = 300
    post_max_bytes: int = 64 * 1024
    # 通り道(段 40。app/tunnel.py)。通り道の札の寿命・1 人の同時の数・全体の同時の数・1 人の 1 分の新しい接続
    tunnel_ttl: int = 1800
    tunnel_per_user: int = 32
    tunnel_total: int = 96
    tunnel_per_minute: int = 600
    # UDP の全体の同時の数(段 46-2。1 人の数は管理画面の設定が札で来る)
    tunnel_udp_total: int = 16
    # nginx(reverse-proxy)の網。ここから来たときだけ X-Real-IP を信じる
    trusted_proxies: tuple[str, ...] = field(default_factory=lambda: ("172.30.9.0/24", "127.0.0.1/32"))


def load_settings() -> Settings:
    ticket_key = os.environ.get("KM_RELAY_TICKET_KEY", "")
    secret = os.environ.get("KM_RELAY_SECRET", "")
    if len(ticket_key) < KEY_MIN or len(secret) < KEY_MIN:
        raise RuntimeError(
            f"KM_RELAY_TICKET_KEY と KM_RELAY_SECRET は {KEY_MIN} 文字以上が要ります(.env)。"
        )
    if ticket_key == secret:
        raise RuntimeError("KM_RELAY_TICKET_KEY と KM_RELAY_SECRET は別の値にしてください。")
    public_url = os.environ.get("KM_RELAY_PUBLIC_URL", "").rstrip("/")
    start_url = os.environ.get("KM_RELAY_START_URL", "")
    if not public_url.startswith("https://") or not start_url.startswith("https://"):
        raise RuntimeError("KM_RELAY_PUBLIC_URL と KM_RELAY_START_URL は https:// で書いてください。")
    return Settings(
        ticket_key=ticket_key.encode("utf-8"),
        secret=secret.encode("utf-8"),
        public_url=public_url,
        start_url=start_url,
        blocked_domains=_list("KM_RELAY_BLOCKED_DOMAINS", "ito4.jp,ito8795.com"),
        blocked_ips=_list("KM_RELAY_BLOCKED_IPS", ""),
        user_agent=os.environ.get(
            "KM_RELAY_USER_AGENT",
            "Mozilla/5.0 (compatible; acsess-relay/1.0; +https://ito4.jp/)",
        ).strip()[:200],
        html_max_bytes=_int("KM_RELAY_HTML_MAX_BYTES", 3 * 1024 * 1024, 64 * 1024, 10 * 1024 * 1024),
        resource_max_bytes=_int("KM_RELAY_RESOURCE_MAX_BYTES", 20 * 1024 * 1024, 64 * 1024, 100 * 1024 * 1024),
        concurrency=_int("KM_RELAY_CONCURRENCY", 5, 1, 20),
        parse_concurrency=_int("KM_RELAY_PARSE_CONCURRENCY", 2, 1, 5),
        page_rate_per_min=_int("KM_RELAY_PAGE_RATE", 60, 1, 600),
        resource_rate_per_min=_int("KM_RELAY_RESOURCE_RATE", 600, 10, 6000),
        xhr_rate_per_min=_int("KM_RELAY_XHR_RATE", 300, 10, 3000),
        tunnel_ttl=_int("KM_RELAY_TUNNEL_TTL", 1800, 300, 86400),
        tunnel_per_user=_int("KM_RELAY_TUNNEL_PER_USER", 32, 4, 128),
        tunnel_total=_int("KM_RELAY_TUNNEL_TOTAL", 96, 8, 180),
        tunnel_per_minute=_int("KM_RELAY_TUNNEL_PER_MINUTE", 600, 30, 6000),
        tunnel_udp_total=_int("KM_RELAY_TUNNEL_UDP_TOTAL", 16, 1, 64),
    )
