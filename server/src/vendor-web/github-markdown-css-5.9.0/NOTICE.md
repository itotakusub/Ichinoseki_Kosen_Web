# github-markdown-css 5.9.0(段 22「Markdown の記事」)

html の見せる側の `/md/<slug>/` だけが読む(`/_md/github-markdown-5.9.0.css` として `html-view.php` が返す)。**地図本体・管理画面は読まない。**

| ファイル | 取得元 | sha256 |
|---|---|---|
| `github-markdown.css` | npm `github-markdown-css@5.9.0`(MIT。tgz の sha512 は npm の dist.integrity と一致を確認) | `6112686f954db5d3806fb96116d2ab20ad3018469ab1015c587fd8efe7d25cf4` |
| `LICENSE` | 同上の `license` | — |

- 取得: 2026-11-25。5.9.0 は 2026-02-03 公開(公開から 2 週間たった版)。
- **中身は書き換えていない**(ハッシュが公式と一致するように)。明るい・暗い(`prefers-color-scheme`)・コールアウト(`.markdown-alert`)・タスク(`.task-list-item`)が入っている。
- `url(` は見出しの印(アンカー)の `mask-image` の data: 2 つだけ。アンカーは出さない(commonmark の `heading_permalink.insert = none`)ので使われない。CSP は `img-src 'self'` のままでよい。`@import` は 0 件。
- コールアウトのアイコンは `@primer/octicons@19.42.0`(MIT・2026-10-23 公開・integrity 一致)の `info-16`・`light-bulb-16`・`report-16`・`alert-16`・`stop-16` の path を `lib/md-render.php` に書いた。
- **置き場の名前に版を入れてある**(長くキャッシュされる)。版を上げたら新しい名前の置き場にし、古い置き場は Old/ へ。`html-view.php`・`lib/md-view.php` の名前と、`scripts/check.php` のハッシュも直す。
