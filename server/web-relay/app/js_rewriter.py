"""JavaScript の「移動」の書き換え(段 17-3。2026-11-21)。

`location` は替えられない(ブラウザの決まりで、台本が上書きできない)。そこで中継が渡す JS の本文の
**代入と呼び出しの形だけ**を、台本(app/shim.js)の `__kmRelayLoc` に向け替える。

    location.href = "/search_results/…"     → (台本).href = "/search_results/…"   → /fetch?url=… へ移動
    window.location = url                    → (台本).href = url
    location.assign(u) / location.replace(u) → (台本).assign(u) / (台本).replace(u)
    location.search = "?q=…"                 → (台本).search = "?q=…"

読むほう(`location.href` を読む)は替えない(中継の URL が返る。/fetch は付け足された項目を相手の URL へ渡す)。
台本の無い所(Worker など)でも壊れないよう、`typeof` で無ければ元の `location` を使う。
JS を読み解かず正規表現で探すので、文字列の中の同じ並びも替わる(動きは同じなので害は無い)。
`e.location.href = …`(別名を通したもの)は替えられない(README の「できないこと」)。
"""

from __future__ import annotations

import codecs
import re

# 台本が無いとき(Worker・台本より前に動いたもの)は元の location
TARGET = '(typeof __kmRelayLoc!=="undefined"?__kmRelayLoc:location)'

_PREFIX = r"(?:(?:window|self|top|parent|document|globalThis)\s*\.\s*)"
# location.href = / location.search = / location.pathname = (== と === は比べなので除く)
_PROP_SET = re.compile(r"(?<![\w$.])" + _PREFIX + r"?location\s*\.\s*(href|search|pathname)\s*=(?!=)")
# location.assign( / location.replace(
_CALL = re.compile(r"(?<![\w$.])" + _PREFIX + r"?location\s*\.\s*(assign|replace)\s*\(")
# window.location = (前に window. などが付いたもの)
_WHOLE_SET = re.compile(r"(?<![\w$.])" + _PREFIX + r"location\s*=(?!=)")
# 裸の location = 。var / let / const の宣言(`var location = …`)を替えないよう、直前の文字で式の頭だけに絞る
_BARE_SET = re.compile(r"(^|[;{}()\n&|?:])(\s*)location\s*=(?!=)")

_QUICK = re.compile(r"location\s*(?:\.\s*(?:href|search|pathname|assign|replace)|=)")


def needs_rewrite(text: str) -> bool:
    return _QUICK.search(text) is not None


def rewrite_script(text: str) -> str:
    """JS の本文の、location への代入と assign / replace を台本へ向ける。替える所が無ければそのまま返す。"""
    if not needs_rewrite(text):
        return text
    text = _PROP_SET.sub(lambda m: TARGET + "." + m.group(1) + "=", text)
    text = _CALL.sub(lambda m: TARGET + "." + m.group(1) + "(", text)
    text = _WHOLE_SET.sub(TARGET + ".href=", text)
    text = _BARE_SET.sub(lambda m: m.group(1) + m.group(2) + TARGET + ".href=", text)
    return text


def _codec(name: str | None) -> str | None:
    if not name:
        return None
    try:
        codec = codecs.lookup(name.strip()).name
    except LookupError:
        return None
    return "cp932" if codec == "shift_jis" else codec


def rewrite_script_bytes(data: bytes, header_charset: str | None, page_charset: str | None) -> tuple[bytes, bool]:
    """外の JS ファイル。読む文字コードはブラウザと同じ順(BOM → 見出しの charset → 元のページの文字コード → UTF-8)。

    返すのは (中身, 書き換えたか)。書き換えたときは UTF-8(呼ぶ側は `charset=utf-8` を付ける)。
    UTF-8 のままで替える所も無ければ、**元のバイトをそのまま**返す(読めないバイトを壊さない)。
    """
    if data.startswith(codecs.BOM_UTF8):
        encoding = "utf-8-sig"
    elif data.startswith((codecs.BOM_UTF16_LE, codecs.BOM_UTF16_BE)):
        encoding = "utf-16"
    else:
        encoding = _codec(header_charset) or _codec(page_charset) or "utf-8"
    text = data.decode(encoding, errors="replace")
    changed = needs_rewrite(text)
    if not changed and encoding in ("utf-8", "ascii"):
        return data, False
    if changed:
        text = rewrite_script(text)
    return text.encode("utf-8"), True
