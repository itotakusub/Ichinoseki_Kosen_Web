"""HTML の書き換え(BeautifulSoup4・html.parser)。指示書 §5 と利用者の選択(リンク・GET のフォームも中継)。

- 読み込み(img・script・link・source・video・audio・iframe など)→ `/resource?id=…`
- 移動(a・area の href・GET のフォーム)→ `/fetch?url=…`(GET のフォームは `__relay_url` に宛先を入れる)
- POST のフォーム → GET の `/post-unsupported`(中継しない。項目の名前を外し、中身を送らせない)
- `base` 要素は読んでから外す・相対 URL は絶対 URL に・`srcset` は候補ごとに
- `style` 属性と `<style>` は css_rewriter で
- 中継で壊れるもの(`integrity`・`nonce`・`crossorigin`・meta の CSP / refresh / set-cookie)は外す

**JavaScript が実行時に作る URL(fetch・XHR・あとから入れる href / src)は、HTML を読むだけでは見つけられない。**
そこで head の先頭に台本(app/shim.js。段 17-2・2026-11-21)を差し込み、ブラウザの中で中継の URL に替える。
location への代入(`location.href = …` など)は台本では替えられないので、`<script>` の本文と onclick などの属性を
js_rewriter で書き換える(段 17-3・2026-11-21)。元のページが Shift_JIS などのときは、JS の読み込みとフォームの送信に
その文字コードを渡す(中継したページは UTF-8 なので、渡さないとブラウザが UTF-8 で読み・送ってしまう)。
それでも替えられないもの(別名を通した location・Worker・動的な import()・WebSocket・CSS を JS で書くもの)は README に書く。
"""

from __future__ import annotations

import codecs
import typing
from urllib.parse import urljoin, urlsplit

from bs4 import BeautifulSoup
from bs4.element import Tag

from .css_rewriter import rewrite_declarations, rewrite_stylesheet
from .js_rewriter import rewrite_script

MakePage = typing.Callable[[str], typing.Optional[str]]
# 読み込みの識別子を作る(URL・深さ。JS のときは元のページの文字コードも渡す = 3 つめ。UTF-8 なら渡さない)
MakeResource = typing.Callable[..., typing.Optional[str]]
# 台本の本文を作る(本当のページの URL・深さ → <script> の中身。元のページが UTF-8 でないときは文字コードも)
MakeShim = typing.Callable[..., str]

# 読み込みの属性(指示書の表 + 同じ働きのもの)
RESOURCE_ATTRS: dict[str, tuple[str, ...]] = {
    "img": ("src", "srcset"),
    "script": ("src",),
    "source": ("src", "srcset"),
    "video": ("poster", "src"),
    "audio": ("src",),
    "track": ("src",),
    "embed": ("src",),
    "object": ("data",),
    "input": ("src",),
    "image": ("href", "xlink:href"),
    "use": ("href", "xlink:href"),
}
FRAME_TAGS = ("iframe", "frame")
# link のうち、ブラウザが取りに行かない(移動や情報だけの)もの
LINK_INFO_RELS = {"canonical", "alternate", "author", "help", "license", "search", "next", "prev", "bookmark", "shortlink", "me"}
DROP_ATTRS = ("integrity", "nonce", "crossorigin", "ping", "formaction", "formmethod")
DROP_META = {"refresh", "content-security-policy", "content-security-policy-report-only", "set-cookie"}
# 本文を JS として動かす <script> の type(空・JS・module)。JSON や雛形(text/template など)は替えない
SCRIPT_TYPES = {"", "text/javascript", "application/javascript", "application/x-javascript", "text/ecmascript",
                "application/ecmascript", "text/jscript", "module"}


def page_charset(name: str | None) -> str | None:
    """元のページの文字コード(UTF-8・ASCII・分からないときは None)。Shift_JIS は Windows-31J(cp932)として扱う(ブラウザと同じ)。"""
    if not name:
        return None
    try:
        codec = codecs.lookup(str(name).strip()).name
    except LookupError:
        return None
    if codec in ("utf-8", "ascii", "utf-16-le", "utf-16-be", "utf-16"):
        return None
    if codec in ("shift_jis", "cp932"):
        return "cp932"
    return codec


def _absolute(base: str, value: str) -> str | None:
    try:
        url = urljoin(base, value.strip())
    except ValueError:
        return None
    return url if url.lower().startswith(("http://", "https://")) else None


def _is_inert(value: str) -> bool:
    v = value.strip().lower()
    return v.startswith(("data:", "blob:", "about:"))


def split_srcset(value: str) -> list[tuple[str, str]]:
    """`a.png 1x, b.png 2x` → [(a.png, 1x), (b.png, 2x)]。URL の中のカンマは区切りにしない(HTML の決まりと同じく、
    URL は空白までの続き。末尾のカンマだけが区切り)。"""
    out: list[tuple[str, str]] = []
    i, n = 0, len(value)
    while i < n:
        while i < n and (value[i].isspace() or value[i] == ","):
            i += 1
        start = i
        while i < n and not value[i].isspace():
            i += 1
        url = value[start:i]
        descriptor = ""
        if url.endswith(","):
            url = url.rstrip(",")
        else:
            d_start = i
            while i < n and value[i] != ",":
                i += 1
            descriptor = value[d_start:i].strip()
        if url:
            out.append((url, descriptor))
    return out


class HtmlRewriter:
    def __init__(
        self, make_page: MakePage, make_resource: MakeResource, max_depth: int = 5, make_shim: MakeShim | None = None
    ) -> None:
        self.make_page = make_page
        self.make_resource = make_resource
        self.max_depth = max_depth
        self.make_shim = make_shim
        # 元のページの文字コード(UTF-8 のときは None)。rewrite のたびに決める
        self.charset: str | None = None

    def _res(self, base: str, value: str, depth: int, charset: str | None = None) -> str:
        if _is_inert(value):
            return value
        url = _absolute(base, value)
        if url is None:
            return "about:invalid"
        made = self.make_resource(url, depth, charset) if charset else self.make_resource(url, depth)
        return made or "about:invalid"

    def _srcset(self, base: str, value: str, depth: int) -> str:
        parts = []
        for url, descriptor in split_srcset(value):
            new = self._res(base, url, depth)
            parts.append(f"{new} {descriptor}".strip())
        return ", ".join(parts)

    def rewrite(self, data: bytes | str, page_url: str, charset: str | None = None, depth: int = 0) -> str:
        if isinstance(data, bytes):
            soup = BeautifulSoup(data, "html.parser", from_encoding=charset)
        else:
            soup = BeautifulSoup(data, "html.parser")
        self.charset = page_charset(soup.original_encoding or charset)

        base = page_url
        base_tag = soup.find("base", href=True)
        if isinstance(base_tag, Tag):
            resolved = _absolute(page_url, str(base_tag.get("href", "")))
            if resolved is not None:
                base = resolved
        for tag in soup.find_all("base"):
            tag.decompose()

        for meta in soup.find_all("meta"):
            equiv = str(meta.get("http-equiv", "")).strip().lower()
            if equiv in DROP_META:
                meta.decompose()
            elif meta.has_attr("charset"):
                meta["charset"] = "utf-8"
            elif equiv == "content-type":
                meta["content"] = "text/html; charset=utf-8"

        for tag in soup.find_all(True):
            # イベント属性(onclick など)は sandbox の中で動くので残す(外すと多くのページが動かない)
            for attr in DROP_ATTRS:
                if attr in tag.attrs:
                    del tag.attrs[attr]

            name = tag.name
            if name in RESOURCE_ATTRS:
                for attr in RESOURCE_ATTRS[name]:
                    if attr in tag.attrs:
                        value = str(tag[attr])
                        if attr == "srcset":
                            tag[attr] = self._srcset(base, value, depth)
                        else:
                            # JS は元のページの文字コードで読む(<script charset> があればそれ)
                            cs = (page_charset(str(tag.get("charset", ""))) or self.charset) if name == "script" else None
                            tag[attr] = self._res(base, value, depth, cs)
            if name == "script" and "src" not in tag.attrs and tag.string is not None:
                kind = str(tag.get("type", "")).strip().lower()
                if kind in SCRIPT_TYPES:
                    tag.string.replace_with(rewrite_script(str(tag.string)))
            # イベント属性(onclick="location.href=…" など)
            for attr in [a for a in tag.attrs if a.lower().startswith("on")]:
                value = tag.attrs[attr]
                if isinstance(value, str):
                    tag.attrs[attr] = rewrite_script(value)
            if name == "link" and "href" in tag.attrs:
                rels = {r.lower() for r in (tag.get("rel") or [])}
                href = str(tag["href"])
                if rels and rels <= LINK_INFO_RELS:
                    absolute = _absolute(base, href)
                    tag["href"] = absolute or href
                else:
                    tag["href"] = self._res(base, href, depth)
                if "imagesrcset" in tag.attrs:
                    tag["imagesrcset"] = self._srcset(base, str(tag["imagesrcset"]), depth)
            if name in FRAME_TAGS and "src" in tag.attrs:
                src = str(tag["src"])
                if depth + 1 > self.max_depth:
                    tag["src"] = "about:blank"
                elif not _is_inert(src):
                    tag["src"] = self._res(base, src, depth + 1)
            if name in ("a", "area") and "href" in tag.attrs:
                tag["href"] = self._link(base, str(tag["href"]))
            if name == "form":
                self._form(soup, tag, base)
            if "style" in tag.attrs:
                tag["style"] = rewrite_declarations(
                    str(tag["style"]), base, self.make_resource, depth, self.max_depth
                )
            if name == "style" and tag.string is not None:
                tag.string.replace_with(
                    rewrite_stylesheet(str(tag.string), base, self.make_resource, depth, self.max_depth)
                )

        head = soup.find("head")
        referrer = soup.new_tag("meta", attrs={"name": "referrer", "content": "no-referrer"})
        added = [referrer]
        if self.make_shim is not None:
            # **ページのどの台本よりも先に**動かす(head の先頭。fetch や setter を先に替えておく)
            script = soup.new_tag("script")
            script.string = self.make_shim(base, depth, self.charset) if self.charset else self.make_shim(base, depth)
            added.append(script)
        parent = head if isinstance(head, Tag) else soup
        for index, tag in enumerate(added):
            parent.insert(index, tag)
        return str(soup)

    def _link(self, base: str, href: str) -> str:
        value = href.strip()
        lower = value.lower()
        if value.startswith("#") or lower.startswith(("mailto:", "tel:", "sms:")):
            return value
        if lower.startswith("javascript:"):
            return "#"
        url = _absolute(base, value)
        if url is None:
            return "#"
        # 同じページの中の #… は移動しないので、そのまま
        page, frag = url.split("#", 1) if "#" in url else (url, "")
        if frag and page == base.split("#", 1)[0]:
            return "#" + frag
        made = self.make_page(page)
        if made is None:
            return "#"
        return made + ("#" + frag if frag else "")

    def _form(self, soup: BeautifulSoup, form: Tag, base: str) -> None:
        method = str(form.get("method", "get")).strip().lower()
        action = _absolute(base, str(form.get("action", "") or base)) or base
        if method != "get":
            # sandbox のページからの POST には Cookie が付かず、門番が切ってしまう(画面が出ない)。
            # GET で「中継しません」の画面へ向け、項目の名前を外して入力したもの(パスワードなど)を送らせない
            form["action"] = "/post-unsupported"
            form["method"] = "get"
            for field in form.find_all(attrs={"name": True}):
                del field["name"]
            return
        # GET のフォームはブラウザが action のクエリを捨てて項目だけを付ける → 宛先は隠し項目で渡す
        parts = urlsplit(action)
        target = f"{parts.scheme}://{parts.netloc}{parts.path or '/'}"
        form["action"] = "/fetch"
        form["method"] = "get"
        hidden = soup.new_tag("input", attrs={"type": "hidden", "name": "__relay_url", "value": target})
        form.insert(0, hidden)
        # 中継したページは UTF-8 なので、ブラウザは項目を UTF-8 で送る。元のページ(か accept-charset)の文字コードを渡し、
        # /fetch が送り直す(Shift_JIS のサイトの検索の窓など)
        wanted = page_charset(str(form.get("accept-charset", "")).split()[0] if form.get("accept-charset") else None) or self.charset
        if wanted:
            form.insert(1, soup.new_tag("input", attrs={"type": "hidden", "name": "__relay_cs", "value": wanted}))
        if "accept-charset" in form.attrs:
            del form.attrs["accept-charset"]
