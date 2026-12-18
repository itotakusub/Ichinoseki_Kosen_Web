# 段 47(2026-12-18): Logto 1.47.0 の中の Node だけを 26.15.1 に替える(CVE-2026-143945 の当座の手当て)。
#
# Logto 1.47.0 の像は Node 26.14.0。26.15.0 までの JSON.parse に Critical の穴があり、回避策は無い(上げるのが唯一の直し方)。
# Logto の正式版がまだ出ていないので、公式の node 像から node の実行ファイルだけを写す。
# Logto の像は node:26.14.0-alpine(Alpine 3.25)の上に /etc/logto を置いただけで、ネイティブの部品(.node)も無い。
# 土台の Alpine が同じ 3.25 なので、node が使う musl・libstdc++ も同じものになる。npm・ENTRYPOINT・CMD は Logto の像のまま。
#
# **正式版(Node 26.15.1 以上)が出たら、compose.yaml の logto を元の image: に戻し、この Dockerfile を Old/ へ退避する**
# (docs/05-containers §6。そのあとは update-containers.ps1 の「3 Logto を次の版へ」でいつもどおり上げる)。
FROM ghcr.io/logto-io/logto:1.47.0@sha256:178f43826ac7fca253e1bb730ad6b18a969bec17894fd462ad655f8de4cd8bbf
COPY --from=node:26.15.1-alpine3.25@sha256:5f34ae846dc28d3666d2929d94301a3cf79ca946c36f467525ee869dfb171e33 /usr/local/bin/node /usr/local/bin/node
ENV NODE_VERSION=26.15.1
# 作るときに確かめる: 版が違う・ライブラリが足りず動かないなら、像を作らずに止まる(動いている Logto はそのまま)
RUN ["node", "-e", "if (process.version !== 'v26.15.1') process.exit(1)"]
RUN ["npm", "--version"]
