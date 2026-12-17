# Web 中継(web-relay)

段 17(2026-11-19)。`https://acsess.<ドメイン>/fetch?url=…` を開くと、VPS が公開サイトを取りに行き、
HTML・CSS・画像・JS・フォントの URL を中継の URL へ書き換えて返す。取扱説明書は `docs/22-web-relay.ipynb`。

```
端末 ─▶ (自宅のプロキシ) ─▶ Cloudflare ─▶ nginx(acsess)─▶ web-relay(FastAPI)─▶ 公開サイト
```

## 入り方

1. 地図のサイトでサインインしたまま `https://<ドメイン>/relay.php` を開く(`src/relay.php`)。
   PHP が確かめるのは「サインイン中・止められていない・管理画面「Web 中継」で許可された人・IP が登録済み(または「どこからでも」)」。
2. PHP が 60 秒で切れる 1 回限りの札(HMAC)を作り、**POST のフォーム**で `/auth` へ送る(札を URL に載せない)。
3. web-relay が札を確かめ、`__Host-relay` の Cookie(30 分・IP に結び付く。「どこからでも」の人は `*`)を出す。
4. **許可の無い要求にはページを見せず、接続を切る**(2026-11-19、利用者の指示)。nginx が要求ごとに `/gate` へ聞き(auth_request)、
   Cookie(と IP)か読み込みの識別子(と IP)が正しいときだけ通す。だめなら 444(応答を書かずに閉じる)。札の失敗・中継が居ないとき・
   nginx の回数の上限も 444。80 番は ACME の道だけ。Cloudflare(橙)の向こうでは **520 の画面**に見える(Cloudflare が出す。橙のままは利用者の選択)。
   Cookie が切れたら(30 分)、もう一度 `https://<ドメイン>/relay.php` から入る(自動で戻さない)。

## 入口

| パス | 通す条件 | 中身 |
|---|---|---|
| `/` | Cookie | URL を入れる画面 |
| `POST /auth` | 札 | Cookie を出して `/` か戻り先へ(失敗は nginx が 444) |
| `/fetch?url=` | Cookie | HTML を書き換えて返す(sandbox の CSP) |
| `/resource?id=` | 識別子(AES-GCM・2 時間・利用者と IP に結び付く) | CSS(書き換え)・画像・JS・フォント・iframe の HTML |
| `/x?t=&k=&u=` | ページの札(HMAC・2 時間・利用者と IP に結び付く) | ページの JS が実行時に作る URL(段 17-2)。`k=f` は fetch・XHR(書き換えずに流す・CORS `*`・GET / HEAD / POST / OPTIONS)、`k=e` はあとから入れた要素の読み込み(`/resource` と同じ扱い) |
| `/post-unsupported` | Cookie | POST のフォームは中継しない、と出す(書き換えで GET にし、項目の名前を外してある) |
| `/gate` | nginx の網からだけ | nginx の auth_request の答え(204 か 403) |
| `POST /tunnel/auth` | 通り道の札(`tunnel.<ドメイン>` からだけ) | 30 分の札と、通すポート・上限(中継 VPN。段 40・46-2) |
| `/tunnel?host=&port=`・`/tunnel?mode=udp` | `Authorization: Bearer` | WebSocket。TCP はバイトをそのまま(`app/tunnel.py`)・UDP は 1 個ずつ(`app/tunnel_udp.py`)。通すポートは管理画面で決める(`app/ports.py`・docs/22 §1-3) |
| `/health` | コンテナの中だけ | `{"status":"ok"}` と中の数(外からは門番が切る) |

通さない要求には、中継も中身の無い 403 しか返さない(門番を通らずに来ても中身を見せない)。

`/resource` が Cookie を見ないのは、中継したページが sandbox で「どこでもないオリジン」になり、
そこから読む CSS や画像には Cookie が付かないため。代わりにサーバーが出した期限付きの識別子で通す。

## JS の URL(段 17-2。2026-11-21)

中継した HTML(`/fetch`・iframe の `/resource`・`/x?k=e`)の `<head>` の先頭に、小さな台本 `app/shim.js` を差し込む。
設定は `{t: ページの札, base: 本当のページの URL, origin: 中継の URL}` の JSON(`<`・`>`・`&` は `\u00..` に替え、`</script>` で抜けられない)。
台本は、ページの JS が実行時に作る URL を中継の URL に替える。相対 URL は `base` で解く(`location.origin` で作った「中継の上の相対」も直す)。

- `fetch`・`XMLHttpRequest.open` → `/x?k=f`(`credentials: omit`・`withCredentials` は常に false)。返る中身は書き換えない(JSON はページの JS が読む形のまま)
- `a`・`area` の `href`・`window.open` → `/fetch?url=`(移動)
- `img`・`source` の `src` / `srcset`・`script`・`link`・`iframe`・`video` / `audio` の `src`・`poster` など → `/x?k=e`
- 入れ方は 3 つとも押さえる: 属性の setter(`img.src = …`)・`setAttribute`・`innerHTML` などで入った要素(`MutationObserver`)
- `navigator.sendBeacon` は送らずに true を返す(解析の送信は中継しない)
- `data:`・`blob:`・`#`・`javascript:` と、もう中継の URL のものは触らない

**POST はページの JS の fetch・XHR からだけ**(`/x?k=f`)。本文 64KB まで(超えれば 413)・Content-Type は
`application/json`・`text/plain`・`application/x-www-form-urlencoded` だけ(ほかは 415)。POST のあとの 301・302・303 は GET でたどり、307・308 は断る。
回数の上限は 1 人 1 分に 300(`KM_RELAY_XHR_RATE`)。nginx は `/x` だけ `client_max_body_size 64k`、門番には POST でも `proxy_method GET` で聞く。

## 移動・文字コード・sandbox の例外(段 17-3。2026-11-21)

利用者の頼み: 価格.com の検索と、Google の検索(「今日の天気」など)が中継で出ない。

- **移動**: `location` は台本では替えられないので、中継が渡す JS の本文(外の JS・`<script>`・`onclick` などの属性)の
  `location.href =`・`location =`・`location.search =`・`location.assign(`・`location.replace(` を `__kmRelayLoc` に向け替える
  (`app/js_rewriter.py`)。台本がそれを `/fetch?url=` に直して移動する。大きい JS(3MB 超)は書き換えずに流す
- **JS の文字コード**: 中継したページは UTF-8 なので、見出しに charset の無い JS(価格.com は Shift_JIS)をブラウザが UTF-8 で読み、
  文字が化けていた。元のページの文字コードを識別子(`c`)と `/x?k=e&c=` で渡し、中継がそれで読んで UTF-8 で返す
- **GET のフォーム**: 元のページが UTF-8 でなければ、隠し項目 `__relay_cs` で文字コードを渡し、`/fetch` がその文字コードで送り直す
- **sandbox の例外**: `document.cookie` は「Cookie を受け付けないブラウザ」と同じ空にする(書いても残らない)。
  `localStorage`・`sessionStorage` は、例外になるときだけ**このページの中だけ**の入れ物にする
- **付け足しの項目**: ページの JS が `location.href`(中継の URL)に項目を足して戻ったとき(Google の確かめの `sg_ss`・`sei`)、
  `/fetch` は `url` 以外の項目を相手の URL に付け直す

## 守り

- **SSRF**: http / https・ポート 80 と 443 だけ。user:pass 付き・2048 字超・1 語だけの名前・内部の名前(`.local` など)・自分のドメインは断る。
  名前を解決した**全部の IP**を確かめ(`is_global` と明示の拒否の一覧・`KM_RELAY_BLOCKED_IPS`)、**確かめた IP に直接**つなぐ
  (`SafeNetworkBackend`。DNS rebinding も防ぐ)。リダイレクトは手でたどり、毎回確かめる(5 回まで)。
- **送らない**: 相手へ送る見出しは Accept・Accept-Language・User-Agent だけ(`/x` の POST はこれに Content-Type)。利用者の Cookie・Authorization は送らない。
  相手の Set-Cookie は捨てる(`NoCookieJar`。httpx の既定の Cookie 置き場は利用者をまたいで送ってしまう)。
- **JS は隔離**: 中継したページは `Content-Security-Policy: sandbox allow-scripts allow-forms allow-popups`(allow-same-origin なし)。
  ito4.jp の Cookie にも中継の Cookie にも触れない。
- **上限**: HTML / CSS 3MB(書き換えるので読み切る)・ほか 20MB(流す)・同時 5 件(10 秒待って 503)・1 人 1 分にページ 60・リソース 600・JS の取得 300。
- **記録**: 利用者 ID の頭とドメインだけ。パス・クエリ・札・Cookie は出さない(httpx・httpcore・uvicorn.access の記録は WARNING 以上だけ)。
  nginx も `km_no_query` で書く。

## できないこと(決まり)

- **JS の URL でも中継できないもの**(台本が届かない): 別名を通した `location` への代入(`e.location.href = …`)・3MB を超える JS の中の移動・
  Worker と `import()`(台本の外で読む)・WebSocket と `EventSource`・CSS を JS で書いたときの `url()`(`style.backgroundImage` など)。
  台本より先に動く・台本を避ける JS(元の `fetch` を iframe から取り出すなど)も外へ直に出る(自宅のプロキシが止めれば止まる)。
- **POST のフォームは中継しない**(ログインや投稿は中継の外でする)。GET のフォーム(検索など)は中継する。JS の fetch・XHR の POST だけは中継する(上の段 17-2)。
- sandbox のため、Cookie を使うサイトの機能(ログイン状態など)は動かない。`localStorage` はページを移ると消える。
- Google の検索は、データセンターの IP には確かめの問題(JS)を出す。問題はブラウザで解き、答えを中継が渡すが、Google が通すかは Google しだい。
- WebSocket・Service Worker・動画のストリーミング(Range)は扱わない。

## 手元で試す

```powershell
python -m venv $env:TEMP\relay-venv
& $env:TEMP\relay-venv\Scripts\pip install -r requirements.txt pytest
& $env:TEMP\relay-venv\Scripts\python -m pytest -q -p no:cacheprovider
```

本番の札は PHP(`src/lib/relay.php` の `km_relay_ticket`)が作る。PHP と Python は同じ試験用の値
(`tests/test_security.py` と `src/scripts/check.php` の「Web 中継(段 17)」)で突き合わせている。

## 直したら

- `app/` だけ: `deploy-to-host.ps1 -Backup -Yes` のあと `-Action restart -Services web-relay`
- `requirements.txt` や Dockerfile: 配備のあと本番で `docker compose build web-relay` → `docker compose up -d web-relay`(**`-Action up` は像を作り直さない**)
- 鍵は `.env` の `KM_RELAY_TICKET_KEY`(web と共有)と `KM_RELAY_SECRET`(ここだけ)。見本は `.env.example`。
  鍵が無い・短い・同じ値のときは、落ちずにどの入口も 503 を返す(`/health` は `{"status":"disabled"}`)。
