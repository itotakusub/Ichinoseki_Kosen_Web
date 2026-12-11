"""応答の形(pydantic)。"""

from __future__ import annotations

from pydantic import BaseModel


class Health(BaseModel):
    status: str


class HealthDetail(Health):
    inflight: int
    rss_kb: int | None
    pages: int
    resources: int
