#!/bin/sh
# 人狼ゲームの DB(wolf_game)を、控えから機密を抜いて手元の環境へ入れる(段 21。2026-11-25)。
# desktop-local.ps1 seed が道具のコンテナ(docker の CLI)の中で呼ぶ。**手元の環境だけ**(目印 /etc/kosenmap-test-host が無いと止まる)。
#
#   sh scripts/local-import-jinro.sh --from <使い捨ての MariaDB> --to <手元の MariaDB> --dump /in/km-jinro.sql
#
# 1. 使い捨ての方(網なし・tmpfs)に wolf_game を作って控えを入れる
# 2. local-sanitize-jinro.sql で抜き、local-sanitize-jinro-check.sql が全部 0 か確かめる(0 でなければ手元へは入れない)
# 3. 手元の wolf_game を作り直し、抜いたものだけを入れて、もう一度確かめる
set -eu

FROM=''; TO=''; DUMP=''
while [ $# -gt 0 ]; do
  case "$1" in
    --from) FROM="$2"; shift 2 ;;
    --to) TO="$2"; shift 2 ;;
    --dump) DUMP="$2"; shift 2 ;;
    *) echo "知らない引数: $1" >&2; exit 2 ;;
  esac
done
[ -f /etc/kosenmap-test-host ] || { echo '★ 手元の環境の目印がありません(本番では流さない)' >&2; exit 1; }
[ -n "$FROM" ] && [ -n "$TO" ] && [ -n "$DUMP" ] || { echo '使い方: --from <使い捨て> --to <手元> --dump <km-jinro.sql>' >&2; exit 2; }
[ -f "$DUMP" ] || { echo "  人狼の DB は控えにありません(飛ばします): $DUMP"; exit 0; }

# root で流す(パスワードは各コンテナの環境変数。引数に載せない)
sql() { _c="$1"; shift; docker exec -i "$_c" sh -c 'MYSQL_PWD="$MARIADB_ROOT_PASSWORD"; export MYSQL_PWD; exec mariadb -uroot --default-character-set=utf8mb4 "$@"' sh "$@"; }

check() {
  _out="$(sql "$1" -N -B wolf_game < scripts/local-sanitize-jinro-check.sql)"
  printf '%s\n' "$_out" | while IFS="$(printf '\t')" read -r _name _n; do
    if [ "$_n" = "0" ]; then echo "  OK   $_name: 0"; else echo "  ★    $_name: $_n"; fi
  done
  printf '%s\n' "$_out" | awk -F'\t' '$2 != "0" { bad = 1 } END { exit bad }'
}

echo "== 人狼の DB: 使い捨ての方へ入れて抜く($(wc -c < "$DUMP") バイト)"
sql "$FROM" -e 'CREATE DATABASE wolf_game CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci'
sql "$FROM" wolf_game < "$DUMP"
sql "$FROM" wolf_game < scripts/local-sanitize-jinro.sql
check "$FROM" || { echo '★ 抜き残しがあります。手元へは入れません' >&2; exit 1; }

echo "== 人狼の DB: 抜いたものだけを手元へ(作り直す)"
sql "$TO" -e 'DROP DATABASE IF EXISTS wolf_game; CREATE DATABASE wolf_game CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci'
docker exec "$FROM" sh -c 'MYSQL_PWD="$MARIADB_ROOT_PASSWORD"; export MYSQL_PWD; exec mariadb-dump -uroot --single-transaction --default-character-set=utf8mb4 wolf_game' \
  | sql "$TO" wolf_game
check "$TO"
echo "  残したもの: 設定 $(sql "$TO" -N -B wolf_game -e 'SELECT COUNT(*) FROM game_settings') 件・定型文 $(sql "$TO" -N -B wolf_game -e 'SELECT COUNT(*) FROM fixed_phrases') 件・NG ワード $(sql "$TO" -N -B wolf_game -e 'SELECT COUNT(*) FROM ng_words') 件・CPU $(sql "$TO" -N -B wolf_game -e 'SELECT COUNT(*) FROM cpu_players') 人"
