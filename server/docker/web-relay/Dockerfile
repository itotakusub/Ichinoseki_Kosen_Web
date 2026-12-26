# Web 中継(段 17。2026-11-19。docs/22-web-relay.ipynb)の像。**依存だけを入れる**。
#
# - 元の像はタグと digest で固定(compose.yaml の画像の決まり)。2026-11-19 に Docker Hub で読んだ
#   python:3.13-slim の一覧(マルチアーキテクチャ)の digest。直すときは check-updates.sh --pins
# - 依存は web-relay/requirements.txt の**版とハッシュ**で入れる(--require-hashes・wheel だけ)
# - アプリのコード(web-relay/app)は焼かず、compose で :ro に入れる(直したら restart だけで済む)
# - 利用者は nobody(65534)。書けるのは tmpfs の /tmp だけ(compose の read_only)
# - uvicorn は 1 ワーカー(札の使用済みの印・回数の上限はメモリの中。2 つにすると分かれる)。
#   アクセスログは止める(パスとクエリ = 中継先が残るため。記録はアプリがドメインだけ書く)。
#   X-Forwarded-* は信じない(送り元はアプリが nginx の網からの X-Real-IP だけで見る)
# - WebSocket は wsproto(通り道。段 40)。--limit-concurrency は通り道の全体の上限(KM_RELAY_TUNNEL_TOTAL 96)+ 中継の分
FROM python:3.13-slim@sha256:8ecf205d1da0963036b80808e1d91b2a92c6eb305ecf9e663b5b4934e33d0f1f

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PIP_NO_CACHE_DIR=1 \
    PIP_DISABLE_PIP_VERSION_CHECK=1

COPY web-relay/requirements.txt /tmp/requirements.txt
RUN pip install --no-compile --require-hashes --only-binary=:all: -r /tmp/requirements.txt \
    && rm -f /tmp/requirements.txt

WORKDIR /srv/web-relay
USER 65534:65534
EXPOSE 8000

CMD ["python", "-m", "uvicorn", "app.main:app", \
     "--host", "0.0.0.0", "--port", "8000", "--workers", "1", \
     "--no-access-log", "--no-proxy-headers", "--no-server-header", \
     "--timeout-keep-alive", "15", "--limit-concurrency", "200", \
     "--ws", "wsproto", "--ws-ping-interval", "20", "--ws-ping-timeout", "20"]
