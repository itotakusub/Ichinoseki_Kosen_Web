import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import pytest

from app.config import Settings


@pytest.fixture
def settings() -> Settings:
    return Settings(
        ticket_key=b"t" * 32,
        secret=b"s" * 32,
        public_url="https://acsess.example.jp",
        start_url="https://example.jp/relay.php",
        blocked_domains=("ito4.jp", "ito8795.com"),
        user_agent="test-relay",
        html_max_bytes=64 * 1024,
        resource_max_bytes=128 * 1024,
        connect_timeout=1.0,
        read_timeout=1.0,
        total_timeout=3.0,
        trusted_proxies=("127.0.0.1/32",),
    )
