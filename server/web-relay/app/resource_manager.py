"""`/resource?id=` の識別子。**サーバーが出したものだけ**を受ける(任意の URL を直接受けない)。

中身(URL・利用者・IP・期限・深さ。JS は元のページの文字コード c も。段 17-3)を AES-GCM で包むので、DB もメモリの表も要らない。
改ざん・他人の識別子の流用(IP が違う)・期限切れは開けない。
"""

from __future__ import annotations

import json
import os
import time

from cryptography.hazmat.primitives.ciphers.aead import AESGCM

from .security import b64d, b64e, derive_key, ip_matches

_AAD = b"km-relay-resource-v1"


class ResourceIds:
    def __init__(self, secret: bytes, ttl: int) -> None:
        self._aead = AESGCM(derive_key(secret, "resource"))
        self._ttl = ttl

    def issue(self, url: str, sub: str, ip: str, depth: int, now: int | None = None, charset: str | None = None) -> str:
        now = int(time.time()) if now is None else now
        data: dict = {"u": url, "s": sub, "i": ip, "e": now + self._ttl, "d": depth}
        if charset:
            data["c"] = charset[:40]
        payload = json.dumps(data, separators=(",", ":"), ensure_ascii=False).encode("utf-8")
        nonce = os.urandom(12)
        return b64e(nonce + self._aead.encrypt(nonce, payload, _AAD))

    def open(self, token: str, client_ip: str, now: int | None = None) -> dict | None:
        """開けて、期限と IP が合えば中身(u・s・i・e・d。c は在れば)。だめなら None。"""
        if not token or len(token) > 8192:
            return None
        try:
            raw = b64d(token)
            if len(raw) < 12 + 16:
                return None
            data = json.loads(self._aead.decrypt(raw[:12], raw[12:], _AAD).decode("utf-8"))
        except Exception:  # 壊れた・偽の識別子はどれも同じ扱い
            return None
        now = int(time.time()) if now is None else now
        if not isinstance(data, dict) or not isinstance(data.get("e"), int) or data["e"] <= now:
            return None
        if not isinstance(data.get("u"), str) or not isinstance(data.get("s"), str) or not isinstance(data.get("d"), int):
            return None
        if not isinstance(data.get("i"), str) or not ip_matches(data["i"], client_ip):
            return None
        if "c" in data and not (isinstance(data["c"], str) and len(data["c"]) <= 40):
            return None
        return data
