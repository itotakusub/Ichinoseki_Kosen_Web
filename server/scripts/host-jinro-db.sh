#!/bin/sh
#
# 人狼ゲーム(段 16、2026-11-16)の DB を用意する。**何度流してもよい**(在るものは作り直さない)。
#
#   sh ./scripts/host-jinro-db.sh --path /opt/kosenmap           用意する(下の 1〜5)
#   sh ./scripts/host-jinro-db.sh --path /opt/kosenmap --check   いまの様子を出すだけ(何も変えない)
#
# **sudo は要らない。** 配備の利用者(kmops。docker の群れ・.env を書ける)で流す。
#
#   1. .env に JINRO_DB_PASS が無ければ作って書く(openssl rand。**画面にもログにも出さない**)
#   2. MariaDB に DB wolf_game と利用者 jinro_app@'172.30.7.%'(jinrodb の網からだけ・TLS 必須)を作り、パスワードを .env にそろえる
#   3. 権限は SELECT・INSERT・UPDATE・DELETE・CREATE・INDEX・REFERENCES だけ(**ALTER と DROP は渡さない**。表を作る以外の形の変更は root で)
#   4. jinro のコンテナを .env の値で作り直す
#   5. 表が無ければ bin/install.php(作る)、在れば bin/migrate.php(足りない分だけ当てる)
#
# SQL は**標準入力で**流す(パスワードを引数に載せない。/proc/<pid>/cmdline から読めるため)。
# root のパスワードもコンテナの中の環境変数(MARIADB_ROOT_PASSWORD)を MYSQL_PWD に移して使う(host-backup.sh と同じ)。
#
# POSIX sh。`[ … ] && cmd` を単独で書かない(set -e の下で落ちる)。

set -eu
umask 077

PATH_ROOT="/opt/kosenmap"
CHECK_ONLY=0
DB_NAME="wolf_game"
DB_USER="jinro_app"
# compose.yaml の jinrodb の網(172.30.7.0/24)。変えるときは両方
DB_HOST_PATTERN="172.30.7.%"
SERVICE="jinro"

while [ $# -gt 0 ]; do
  case "$1" in
    --path) PATH_ROOT="$2"; shift 2 ;;
    --check) CHECK_ONLY=1; shift ;;
    -h|--help) sed -n '2,21p' "$0"; exit 0 ;;
    *) echo "知らない引数: $1" >&2; exit 2 ;;
  esac
done

if ! cd "$PATH_ROOT"; then
  echo "$PATH_ROOT へ移動できません。--path を確かめてください。" >&2
  exit 1
fi
if [ ! -f .env ]; then
  echo ".env がありません($PATH_ROOT/.env)。" >&2
  exit 1
fi
if ! grep -q '^  jinro:$' compose.yaml; then
  echo "compose.yaml に jinro のサービスがありません。先に配備してください(deploy-to-host.ps1 -Action up)。" >&2
  exit 1
fi

# root で MariaDB に SQL を流す(SQL は標準入力。-N -B で表の飾りを付けない)
root_sql() {
  docker compose exec -T mariadb sh -c '
    MYSQL_PWD="$MARIADB_ROOT_PASSWORD"
    export MYSQL_PWD
    exec mariadb -uroot -N -B
  '
}

# .env の値(最後の行が勝つ。CR を落とす)。**値は変数に入れるだけで、出さない**
env_value() {
  sed -n "s/^$1=//p" .env | tail -n 1 | tr -d '\r'
}

PASS="$(env_value JINRO_DB_PASS)"

echo "== いまの様子 =="
if [ -n "$PASS" ]; then
  echo "  .env の JINRO_DB_PASS: あり(${#PASS} 字)"
else
  echo "  .env の JINRO_DB_PASS: なし"
fi
_db="$(printf "SHOW DATABASES LIKE '%s';\n" "$DB_NAME" | root_sql 2>/dev/null | tr -d '\r' || true)"
_user="$(printf "SELECT CONCAT(User, '@', Host, ' ssl=', ssl_type) FROM mysql.user WHERE User = '%s';\n" "$DB_USER" | root_sql 2>/dev/null | tr -d '\r' || true)"
_tables="$(printf "SELECT COUNT(*) FROM information_schema.tables WHERE table_schema = '%s';\n" "$DB_NAME" | root_sql 2>/dev/null | tr -d '\r' || true)"
echo "  DB $DB_NAME: ${_db:-なし}"
echo "  利用者: ${_user:-なし}"
echo "  表の数: ${_tables:-0}"

if [ "$CHECK_ONLY" -eq 1 ]; then
  exit 0
fi

echo "== 1. パスワード =="
if [ -z "$PASS" ]; then
  if ! command -v openssl >/dev/null 2>&1; then
    echo "openssl がありません。パスワードを作れないので止めます。" >&2
    exit 1
  fi
  PASS="$(openssl rand -hex 24)"
  # 空の行(JINRO_DB_PASS=)は外してから足す。**cat で書き戻す**(.env の持ち主と権限を変えない)
  _tmp="$(mktemp)"
  grep -v '^JINRO_DB_PASS=[[:space:]]*$' .env > "$_tmp" || true
  printf 'JINRO_DB_PASS=%s\n' "$PASS" >> "$_tmp"
  cat "$_tmp" > .env
  rm -f "$_tmp"
  echo "  作って .env に書きました(${#PASS} 字。値は出しません)"
else
  echo "  .env の値を使います"
fi
case "$PASS" in
  *[!A-Za-z0-9]*) echo ".env の JINRO_DB_PASS に英数字以外が入っています。SQL に渡せないので止めます(空にして流し直すと作り直します)。" >&2; exit 1 ;;
esac

echo "== 2・3. DB・利用者・権限 =="
# ALTER USER でパスワードと TLS 必須を毎回 .env にそろえる(表の ALTER ではない)
printf '%s\n' \
  "CREATE DATABASE IF NOT EXISTS \`$DB_NAME\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;" \
  "CREATE USER IF NOT EXISTS '$DB_USER'@'$DB_HOST_PATTERN' IDENTIFIED BY '$PASS' REQUIRE SSL;" \
  "ALTER USER '$DB_USER'@'$DB_HOST_PATTERN' IDENTIFIED BY '$PASS' REQUIRE SSL;" \
  "GRANT SELECT, INSERT, UPDATE, DELETE, CREATE, INDEX, REFERENCES ON \`$DB_NAME\`.* TO '$DB_USER'@'$DB_HOST_PATTERN';" \
  "FLUSH PRIVILEGES;" | root_sql
echo "  済み($DB_USER@'$DB_HOST_PATTERN'・TLS 必須)"

echo "== 4. jinro のコンテナ =="
docker compose up -d --no-deps "$SERVICE" </dev/null
_cid="$(docker compose ps -q "$SERVICE")"
_waited=0
while :; do
  _health="$(docker inspect -f '{{if .State.Health}}{{.State.Health.Status}}{{else}}{{.State.Status}}{{end}}' "$_cid" 2>/dev/null || true)"
  if [ "$_health" = "healthy" ]; then
    break
  fi
  if [ "$_waited" -ge 90 ]; then
    echo "jinro が 90 秒たっても healthy になりません(いま: ${_health:-不明})。docker compose logs jinro を見てください。" >&2
    exit 1
  fi
  sleep 2
  _waited=$((_waited + 2))
done
echo "  healthy(${_waited} 秒)"

echo "== 5. 表 =="
_has_users="$(printf "SELECT COUNT(*) FROM information_schema.tables WHERE table_schema = '%s' AND table_name = 'users';\n" "$DB_NAME" | root_sql | tr -d '\r')"
if [ "$_has_users" = "0" ]; then
  docker compose exec -T -u www-data "$SERVICE" php bin/install.php </dev/null
else
  docker compose exec -T -u www-data "$SERVICE" php bin/migrate.php </dev/null
fi

echo "== 終わり =="
_tables="$(printf "SELECT COUNT(*) FROM information_schema.tables WHERE table_schema = '%s';\n" "$DB_NAME" | root_sql | tr -d '\r')"
echo "  表の数: $_tables"
