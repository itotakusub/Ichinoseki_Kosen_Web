"""CSS の書き換え(tinycss2)。**字句の単位で直す**(正規表現で置き換えない。指示書 §6)。

対象: `url()`(引用符あり・なし)・`@import`・`@font-face` の src・背景画像・`image-set()` の文字列。
`@import` は 1 段ごとに深さを 1 つ増やし、上限を超えたら規則ごと落とす(無限の再帰の禁止)。
`@charset` は外す(書き換えたあとは UTF-8 で返す)。
"""

from __future__ import annotations

import typing
from urllib.parse import urljoin

import tinycss2
from tinycss2 import ast

# (絶対 URL, 深さ) → 中継の URL。中継しないもの(形が変など)は None
MakeResource = typing.Callable[[str, int], typing.Optional[str]]

_IMAGE_SET = ("image-set", "-webkit-image-set")


def _keep_as_is(value: str) -> bool:
    v = value.strip().lower()
    return v == "" or v.startswith(("data:", "#", "about:", "blob:"))


def _absolute(base: str, value: str) -> str | None:
    try:
        url = urljoin(base, value.strip())
    except ValueError:
        return None
    return url if url.lower().startswith(("http://", "https://")) else None


def _quoted(path: str) -> str:
    # 中継の URL は base64url と / ? = だけなので、引用符や括弧で切れることは無い
    return '"' + path + '"'


class _Rewriter:
    def __init__(self, base: str, make: MakeResource, depth: int, max_depth: int) -> None:
        self.base = base
        self.make = make
        self.depth = depth
        self.max_depth = max_depth

    def _swap(self, value: str, depth: int) -> str | None:
        if _keep_as_is(value):
            return None
        url = _absolute(self.base, value)
        if url is None:
            return "about:invalid"
        return self.make(url, depth) or "about:invalid"

    def tokens(self, nodes: list) -> list:
        out = []
        for node in nodes:
            if isinstance(node, ast.URLToken):
                new = self._swap(node.value, self.depth)
                if new is not None:
                    node = ast.URLToken(node.source_line, node.source_column, new, f"url({_quoted(new)})")
            elif isinstance(node, ast.FunctionBlock):
                name = node.lower_name
                if name == "url":
                    strings = [t for t in node.arguments if isinstance(t, ast.StringToken)]
                    if strings:
                        new = self._swap(strings[0].value, self.depth)
                        if new is not None:
                            node = ast.URLToken(node.source_line, node.source_column, new, f"url({_quoted(new)})")
                else:
                    args = node.arguments
                    if name in _IMAGE_SET:
                        args = [self._string_url(t) for t in args]
                    node = ast.FunctionBlock(node.source_line, node.source_column, node.name, self.tokens(args))
            elif isinstance(node, (ast.SquareBracketsBlock, ast.ParenthesesBlock, ast.CurlyBracketsBlock)):
                node.content = self.tokens(node.content)
            out.append(node)
        return out

    def _string_url(self, node):
        if isinstance(node, ast.StringToken):
            new = self._swap(node.value, self.depth)
            if new is not None:
                return ast.StringToken(node.source_line, node.source_column, new, _quoted(new))
        return node

    def rules(self, rules: list, top: bool) -> list:
        out = []
        for rule in rules:
            if isinstance(rule, ast.AtRule):
                keyword = rule.lower_at_keyword
                if keyword == "charset":
                    continue
                if keyword == "import" and top:
                    replaced = self._import(rule)
                    if replaced is not None:
                        out.append(replaced)
                    continue
                rule.prelude = self.tokens(rule.prelude)
                if rule.content is not None:
                    rule.content = self.tokens(rule.content)
            elif isinstance(rule, ast.QualifiedRule):
                rule.prelude = self.tokens(rule.prelude)
                rule.content = self.tokens(rule.content)
            out.append(rule)
        return out

    def _import(self, rule: ast.AtRule):
        """@import の先を、深さを 1 つ増やした識別子に替える。深すぎる・読めないものは規則ごと落とす。"""
        if self.depth + 1 > self.max_depth:
            return None
        prelude = list(rule.prelude)
        for i, tok in enumerate(prelude):
            if isinstance(tok, ast.WhitespaceToken):
                continue
            value = None
            if isinstance(tok, (ast.StringToken, ast.URLToken)):
                value = tok.value
            elif isinstance(tok, ast.FunctionBlock) and tok.lower_name == "url":
                strings = [t for t in tok.arguments if isinstance(t, ast.StringToken)]
                value = strings[0].value if strings else None
            if value is None or _keep_as_is(value):
                return None
            url = _absolute(self.base, value)
            new = self.make(url, self.depth + 1) if url is not None else None
            if new is None:
                return None
            prelude[i] = ast.URLToken(tok.source_line, tok.source_column, new, f"url({_quoted(new)})")
            rule.prelude = prelude
            return rule
        return None


def rewrite_stylesheet(text: str, base_url: str, make: MakeResource, depth: int = 0, max_depth: int = 5) -> str:
    rules = tinycss2.parse_stylesheet(text, skip_comments=True, skip_whitespace=False)
    return tinycss2.serialize(_Rewriter(base_url, make, depth, max_depth).rules(rules, top=True))


def rewrite_declarations(text: str, base_url: str, make: MakeResource, depth: int = 0, max_depth: int = 5) -> str:
    """style 属性の中身。"""
    tokens = tinycss2.parse_component_value_list(text, skip_comments=True)
    return tinycss2.serialize(_Rewriter(base_url, make, depth, max_depth).tokens(tokens))
