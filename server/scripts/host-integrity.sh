#!/bin/sh
#
# 本番のファイルが**配備したときのまま**かを確かめる(改ざんの見張り。2026-11-20)。
#
#   sh host-integrity.sh --check              調べて表示する(違いがあれば終了コード 1)
#   sh host-integrity.sh --check --json       結果を JSON で(root なら last.json にも書く)
#   sh host-integrity.sh --check --tsv        1 行 1 件(段階・種類・パス・ハッシュの頭・説明)
#   sh host-integrity.sh --record-vendor      composer の vendor の控えを作る(配備の終わりに kmops が呼ぶ)
#   sudo sh host-integrity.sh --accept .env   手で直したホストだけのファイルを「これが正」として受け入れる
#   sudo sh host-integrity.sh --accept-all    いまのホストだけのファイルと、配備に無いファイルを全部受け入れる
#
# ## 何を見るか
#
#   A. 配備したファイル  配備(deploy-to-host.ps1)が荷の中身から作る「配備の控え」
#                        run/integrity/deployed.sha256 と比べる。違う・消えた → ★
#   B. 控えに無いファイル src・jinro・web-relay・nginx・docker・scripts と、置き場の直下の compose*.yaml など。
#                        配備したことの無いファイル → ★(手元で消して本番に残った古いものも出る。受け入れか退避)
#   C. ホストだけのファイル .env・*.local.conf・src/config/*.local.php・nginx/km/hsts-enable.conf など。
#                        root だけが書ける控え(STATE_DIR/hostfiles.sha256)と比べる。変わった・増えた・消えた → ☆
#                        **.env は鍵ごとのハッシュで比べ、変わった鍵の名前だけを出す(値は出さない)。**
#   D. 書ける場所        src/uploads・src/cache に PHP として動くもの(.php など・.htaccess・.user.ini)・シンボリックリンク、
#                        src/cache の中身に <?php → ★。サイトが書く設定 2 つ(app-map・map-access)は危ない書き方 → ★
#   E. composer の vendor 配備の終わりに作る run/integrity/vendor.sha256 と比べる → ★
#
# ## 受け入れは root だけ
#
# 控え(STATE_DIR)は root の持ち物。**配備の kmops は読めるが書けない** —— kmops が乗っ取られても、
# 書き換えたファイルを黙って「正」にはできない。受け入れは km で入って sudo で流す(メールにコマンドが載る)。
# 配備の控え(A・E)は kmops が置くので、乗っ取られれば書き換えられる。そのため:
#   - 控えの中身が替わった日時を root が覚え、**週のメールに出す**(配備していないのに替わっていれば気づける)
#   - PC にも同じ控えが残る(scripts/check-integrity.ps1 が本番と PC の控えを突き合わせる)
#
# ## 知らせるだけ
#
# 止めも戻しもしない(利用者の選択)。知らせは host-security-check.sh(毎日・すぐメール)と
# host-backup.sh(日曜・週のメールに 1 節)が、このスクリプトを呼んで載せる。
#
# POSIX sh。`[ … ] && cmd` を単独で書かない(set -e の下で落ちる)。echo にバックスラッシュを入れない(printf を使う)。

set -eu
LC_ALL=C
export LC_ALL
umask 022

PATH_ROOT="/opt/kosenmap"
STATE_DIR="/var/lib/kosenmap-integrity"
MODE=""
FORMAT="text"
STAMP=""
ACCEPT_ALL=0
ACCEPT_PATHS=""
# 1 回の知らせに載せる件数の上限(古いファイルが数百残っていても、メールが読める長さで止める)
MAX_ITEMS=60

usage() {
  sed -n '3,12p' "$0" | sed 's/^# \{0,1\}//'
}

while [ $# -gt 0 ]; do
  case "$1" in
    --path) PATH_ROOT="$2"; shift 2 ;;
    --state-dir) STATE_DIR="$2"; shift 2 ;;
    --check) MODE="check"; shift ;;
    --json) FORMAT="json"; shift ;;
    --tsv) FORMAT="tsv"; shift ;;
    --stamp) STAMP="$2"; shift 2 ;;
    --record-vendor) MODE="record-vendor"; shift ;;
    --accept-all) MODE="accept"; ACCEPT_ALL=1; shift ;;
    --accept)
      MODE="accept"; shift
      while [ $# -gt 0 ]; do
        case "$1" in
          --*) break ;;
        esac
        ACCEPT_PATHS="${ACCEPT_PATHS}$1
"
        shift
      done
      ;;
    -h|--help) usage; exit 0 ;;
    *) echo "知らない引数: $1" >&2; exit 2 ;;
  esac
done

if [ -z "$MODE" ]; then
  usage
  exit 2
fi

if ! cd "$PATH_ROOT" 2>/dev/null; then
  echo "$PATH_ROOT へ移動できません。--path を確かめてください。" >&2
  exit 2
fi

IS_ROOT=0
if [ "$(id -u)" -eq 0 ]; then
  IS_ROOT=1
fi

MANIFEST="run/integrity/deployed.sha256"
VENDOR_MANIFEST="run/integrity/vendor.sha256"
BASELINE="$STATE_DIR/hostfiles.sha256"
LAST_JSON="$STATE_DIR/last.json"

WORK="$(mktemp -d "${TMPDIR:-/tmp}/km-integrity.XXXXXX")"
trap 'rm -rf "$WORK"' EXIT INT TERM

json_escape() {
  printf '%s' "$1" | sed 's/\\/\\\\/g; s/"/\\"/g' | tr -d '\r' | awk 'BEGIN{ORS=""} NR>1{print "\\n"} {print}'
}

file_time() {
  # 最後に書き換えた日時(読めなければ空)
  date -d "@$(stat -c %Y "$1" 2>/dev/null || echo 0)" '+%Y-%m-%d %H:%M' 2>/dev/null || true
}

sha_of() {
  sha256sum < "$1" | cut -c1-64
}

# 書き換えを許さないパスの形(控えから読むパスを、そのままシェルとファイル操作に渡すため)
safe_path() {
  case "$1" in
    ''|/*|../*|*/../*|*/..|..) return 1 ;;
  esac
  return 0
}

# ---------------------------------------------------------------------------
# 一覧と計算
# ---------------------------------------------------------------------------
# 見る場所のファイル(普通のファイルとシンボリックリンク)。vendor・uploads・cache は別に見る
list_scanned() {
  for _d in src jinro web-relay nginx docker scripts; do
    if [ -d "$_d" ]; then
      find "$_d" \( -path src/vendor -o -path src/uploads -o -path src/cache -o -name __pycache__ -o -name .pytest_cache \) -prune \
        -o \( -type f -o -type l \) -print
    fi
  done
  find . -maxdepth 1 \( -type f -o -type l \) \( -name 'compose*.yaml' -o -name '*.example' -o -name '*.local.conf' -o -name '.env' -o -name '.env.*' \) -print \
    | sed 's:^\./::'
}

# 標準入力のパス(1 行 1 つ)の sha256 を「ハッシュ  パス」で出す
hash_paths() {
  # **パスは標準入力から。** 引数にすると数千のファイルで長さの上限に当たる
  xargs -d '\n' -r sha256sum -- 2>/dev/null || true
}

# .env の鍵ごとのハッシュ。「ハッシュ  .env#鍵」。**値は外へ出さない**(ハッシュにして比べるだけ)
env_key_hashes() {
  if [ ! -f .env ]; then
    return 0
  fi
  sed -n 's/^\([A-Za-z_][A-Za-z0-9_]*\)=.*/\1/p' .env | sort -u | while IFS= read -r _k; do
    _h="$(grep -E "^${_k}=" .env | sha256sum | cut -c1-64)"
    printf '%s  .env#%s\n' "$_h" "$_k"
  done
}

# 控え(配備・vendor)の形を確かめる。崩れた行が 1 つでもあれば 1
manifest_ok() {
  if grep -Evq '^[0-9a-f]{64}  [^/ ][^[:cntrl:]]*$' "$1"; then
    return 1
  fi
  if cut -c67- "$1" | grep -Eq '(^|/)\.\.(/|$)'; then
    return 1
  fi
  return 0
}

# いまのファイルのハッシュを集める(A〜C 用)。$WORK/cur.sha256
collect_current() {
  list_scanned > "$WORK/scanned.txt"
  : > "$WORK/manifest-present.txt"
  if [ -f "$MANIFEST" ] && manifest_ok "$MANIFEST"; then
    # 控えにあって見る場所の外のもの(念のため)も、在れば計算に入れる
    cut -c67- "$MANIFEST" | while IFS= read -r _p; do
      if [ -e "$_p" ] || [ -L "$_p" ]; then
        printf '%s\n' "$_p"
      fi
    done > "$WORK/manifest-present.txt"
  fi
  sort -u "$WORK/scanned.txt" "$WORK/manifest-present.txt" | hash_paths > "$WORK/cur.sha256"
  # 在るのに読めないもの(kmops から見た root:600 の *.local.conf など)。計算から落ちるので、「消えた」と取り違えないよう別に覚える
  # (2026-11-21。配備のあとの kmops の見張りが apk-inbox・cloudflare・geoblock の .local.conf を host-missing と出した)
  sort -u "$WORK/scanned.txt" "$WORK/manifest-present.txt" | while IFS= read -r _p; do
    if [ -f "$_p" ] && [ ! -r "$_p" ]; then
      printf '%s\n' "$_p"
    fi
  done > "$WORK/unreadable.txt"
  env_key_hashes > "$WORK/env.sha256"
}

# ---------------------------------------------------------------------------
# --record-vendor(kmops。配備の終わり)
# ---------------------------------------------------------------------------
if [ "$MODE" = "record-vendor" ]; then
  mkdir -p run/integrity
  if [ ! -d src/vendor ]; then
    echo "src/vendor がありません。vendor の控えは作りません。"
    rm -f "$VENDOR_MANIFEST"
    exit 0
  fi
  find src/vendor \( -type f -o -type l \) -print | sort | hash_paths > "$WORK/vendor.sha256"
  cp "$WORK/vendor.sha256" "$VENDOR_MANIFEST.tmp"
  mv -f "$VENDOR_MANIFEST.tmp" "$VENDOR_MANIFEST"
  echo "vendor の控えを作りました: $(wc -l < "$VENDOR_MANIFEST") ファイル($VENDOR_MANIFEST)"
  exit 0
fi

# ---------------------------------------------------------------------------
# --accept / --accept-all(root だけ)
# ---------------------------------------------------------------------------
if [ "$MODE" = "accept" ]; then
  if [ "$IS_ROOT" -ne 1 ]; then
    echo "受け入れは root だけです。km で入って sudo で流してください:" >&2
    echo "  sudo sh $PATH_ROOT/scripts/host-integrity.sh --accept <パス>" >&2
    exit 3
  fi
  mkdir -p "$STATE_DIR"
  chmod 755 "$STATE_DIR"
  collect_current

  # 配備のファイルと、サイトが書く設定は受け入れの対象にしない(前者は配備し直す・後者は D で見る)
  if [ -f "$MANIFEST" ]; then
    cut -c67- "$MANIFEST" | sort -u > "$WORK/manifest.paths"
  else
    : > "$WORK/manifest.paths"
  fi
  awk 'NR==FNR { m[$0]=1; next }
       { p=substr($0,67) }
       p in m { next }
       p=="src/config/app-map.local.php" || p=="src/config/map-access.local.php" { next }
       { print }' "$WORK/manifest.paths" "$WORK/cur.sha256" > "$WORK/acceptable.sha256"
  cat "$WORK/env.sha256" >> "$WORK/acceptable.sha256"

  if [ "$ACCEPT_ALL" -eq 1 ]; then
    sort -k2 "$WORK/acceptable.sha256" > "$WORK/new-baseline"
    _accepted="全部($(grep -vc '  \.env#' "$WORK/new-baseline" || true) ファイル・.env の鍵 $(grep -c '  \.env#' "$WORK/new-baseline" || true) 個)"
  else
    if [ -z "$ACCEPT_PATHS" ]; then
      echo "受け入れるパスを指定してください(例: --accept .env nginx/km/taskmgr-allow.local.conf)。" >&2
      exit 2
    fi
    if [ -f "$BASELINE" ]; then
      cp "$BASELINE" "$WORK/new-baseline"
    else
      : > "$WORK/new-baseline"
    fi
    _accepted=""
    printf '%s' "$ACCEPT_PATHS" | while IFS= read -r _raw; do
      _p="${_raw#"$PATH_ROOT"/}"
      _p="${_p#./}"
      if ! safe_path "$_p"; then
        echo "  断りました(形が違う): $_raw" >&2
        continue
      fi
      if grep -Fxq -- "$_p" "$WORK/manifest.paths"; then
        echo "  $_p は配備のファイルです。受け入れではなく、配備し直してください。" >&2
        continue
      fi
      # その名前(と .env なら鍵)の行を外し、在れば今の値を入れる
      awk -v p="$_p" '{ q=substr($0,67) } q==p { next } p==".env" && index(q,".env#")==1 { next } { print }' \
        "$WORK/new-baseline" > "$WORK/nb.tmp"
      awk -v p="$_p" '{ q=substr($0,67) } q==p || (p==".env" && index(q,".env#")==1) { print }' \
        "$WORK/acceptable.sha256" >> "$WORK/nb.tmp"
      sort -k2 "$WORK/nb.tmp" > "$WORK/new-baseline"
      if [ -e "$_p" ]; then
        echo "  受け入れました: $_p"
      else
        echo "  控えから外しました(もう在りません): $_p"
      fi
    done
    _accepted="指定したもの"
  fi

  cp "$WORK/new-baseline" "$BASELINE.tmp"
  chmod 644 "$BASELINE.tmp"
  mv -f "$BASELINE.tmp" "$BASELINE"
  echo "控えを更新しました: $_accepted($BASELINE)"
  if [ -f "$MANIFEST" ]; then
    _bad="$(awk 'NR==FNR { c[substr($0,67)]=substr($0,1,64); next }
                 { p=substr($0,67) } !(p in c) || c[p]!=substr($0,1,64) { n++ } END { print n+0 }' \
              "$WORK/cur.sha256" "$MANIFEST")"
    if [ "$_bad" -gt 0 ]; then
      echo "配備のファイルの違いが $_bad 件あります。受け入れでは消えません。手元から配備し直してください。"
    fi
  fi
  exit 0
fi

# ---------------------------------------------------------------------------
# --check
# ---------------------------------------------------------------------------
NOW_EPOCH="$(date +%s)"
NOW_TEXT="$(date '+%Y-%m-%d %H:%M')"
NOTES="$WORK/notes.txt"
ITEMS="$WORK/items.tsv"
: > "$NOTES"
: > "$ITEMS"

note() { printf '%s\n' "$1" >> "$NOTES"; }
# 段階(★ / ☆)・種類・パス・ハッシュの頭・説明。**空の欄は - にする** —— read の IFS がタブ(空白の仲間)だと、続いたタブが 1 つに潰れて欄がずれる
item() { printf '%s\t%s\t%s\t%s\t%s\n' "$1" "$2" "${3:--}" "${4:--}" "$5" >> "$ITEMS"; }

if [ "$IS_ROOT" -eq 1 ]; then
  mkdir -p "$STATE_DIR"
  chmod 755 "$STATE_DIR"
  # 配備の控えの置き場を、置き場の持ち主(kmops)のものとして用意する。
  # **run/ は root の持ち物**で、配備の kmops は中に作れない(2026-11-20 の初めての配備で
  # 「控えを run/integrity/ に置けませんでした」になった)。root の毎日の確かめが先に作っておく
  if [ ! -d run/integrity ]; then
    _owner="$(stat -c '%U' .)"
    _group="$(stat -c '%G' .)"
    install -d -o "$_owner" -g "$_group" -m 755 run/integrity
  fi
fi

collect_current

# --- A・B・C ----------------------------------------------------------------
MANIFEST_FILES=0
MANIFEST_SHA=""
MANIFEST_TIME=""
NO_MANIFEST=0
if [ ! -f "$MANIFEST" ]; then
  item "★" "no-manifest" "$MANIFEST" "" "配備の控えがありません(次の配備で作られます。配備していないのに消えていれば疑う)"
  : > "$WORK/manifest.sha256"
  NO_MANIFEST=1
elif ! manifest_ok "$MANIFEST"; then
  item "★" "bad-manifest" "$MANIFEST" "" "配備の控えの形が崩れています(書き換えを疑う。手元から配備し直す)"
  : > "$WORK/manifest.sha256"
  NO_MANIFEST=1
else
  cp "$MANIFEST" "$WORK/manifest.sha256"
  MANIFEST_FILES="$(wc -l < "$MANIFEST" | tr -d ' ')"
  MANIFEST_SHA="$(sha_of "$MANIFEST")"
  MANIFEST_TIME="$(file_time "$MANIFEST")"
fi

if [ -f "$BASELINE" ]; then
  grep -v '  \.env#' "$BASELINE" > "$WORK/base.sha256" || true
  grep '  \.env#' "$BASELINE" > "$WORK/base-env.sha256" || true
  FIRST_RUN=0
else
  : > "$WORK/base.sha256"
  : > "$WORK/base-env.sha256"
  FIRST_RUN=1
fi

# 控えが無い・崩れたときは「知らないファイル」を並べない(全部が知らないファイルになり、本物が埋もれる)
awk -F '\t' -v first="$FIRST_RUN" -v noman="$NO_MANIFEST" '
  function host(p) {
    if (p == "src/config/app-map.local.php" || p == "src/config/map-access.local.php") return 0
    return (p ~ /^\.env(\..*)?$/ || p ~ /^[^\/]*\.local\.conf$/ || p ~ /^src\/config\/[^\/]*\.local\.php$/ \
         || p ~ /^nginx\/km\/[^\/]*\.local\.conf$/ || p == "nginx/km/hsts-enable.conf" \
         || p == "jinro/config/config.local.php")
  }
  function site(p) { return (p == "src/config/app-map.local.php" || p == "src/config/map-access.local.php") }
  FILENAME == ARGV[1] { man[substr($0,67)] = substr($0,1,64); next }
  FILENAME == ARGV[2] { base[substr($0,67)] = substr($0,1,64); next }
  FILENAME == ARGV[3] { cur[substr($0,67)] = substr($0,1,64); next }
  FILENAME == ARGV[4] { unread[$0] = 1; next }
  END {
    for (p in man) {
      if (!(p in cur) && (p in unread)) print "★\tdeployed-unreadable\t" p "\t-\t配備したファイルを読めません(持ち主か権限が変わりました)"
      else if (!(p in cur)) print "★\tdeployed-missing\t" p "\t-\t配備したファイルが消えています"
      else if (cur[p] != man[p]) print "★\tdeployed-changed\t" p "\t" substr(cur[p],1,12) "\t配備したときと中身が違います"
    }
    for (p in cur) {
      if ((p in man) || site(p)) continue
      if (host(p)) {
        if (!(p in base)) {
          if (first == 1) print "init\thost-init\t" p "\t" substr(cur[p],1,12) "\t初めて控えに記録しました"
          else print "☆\thost-new\t" p "\t" substr(cur[p],1,12) "\tホストだけのファイルが増えました"
        } else if (base[p] != cur[p]) print "☆\thost-changed\t" p "\t" substr(cur[p],1,12) "\tホストだけのファイルが変わりました"
      } else if (p in base) {
        if (base[p] != cur[p]) print "★\tunknown-changed\t" p "\t" substr(cur[p],1,12) "\t受け入れたあとで中身が変わりました"
      } else if (noman != 1) {
        print "★\tunknown\t" p "\t" substr(cur[p],1,12) "\t配備したことの無いファイルです"
      }
    }
    for (p in base) {
      # 在るのに読めないだけ(root でない見張り)は「消えた」にしない。中身は root の見張り(毎日)が比べる
      if (!(p in cur) && host(p) && !(p in unread)) print "☆\thost-missing\t" p "\t-\tホストだけのファイルが消えました"
    }
  }' "$WORK/manifest.sha256" "$WORK/base.sha256" "$WORK/cur.sha256" "$WORK/unreadable.txt" | sort -t "$(printf '\t')" -k2,2 -k3,3 > "$WORK/abc.tsv"

# 初めての記録は項目にしない(覚えるだけ)。.env の変わり方は鍵の名前で言い直す
INIT_COUNT=0
while IFS="$(printf '\t')" read -r _lv _kind _p _h _what; do
  if [ "$_lv" = "init" ]; then
    INIT_COUNT=$((INIT_COUNT + 1))
    continue
  fi
  if [ "$_p" = ".env" ] && [ "$_kind" = "host-changed" ]; then
    _diff="$(awk '
      FILENAME == ARGV[1] { b[substr($0,72)] = substr($0,1,64); next }
      { k = substr($0,72); c[k] = substr($0,1,64) }
      END {
        for (k in c) { if (!(k in b)) add = add (add == "" ? "" : ", ") k; else if (b[k] != c[k]) chg = chg (chg == "" ? "" : ", ") k }
        for (k in b) if (!(k in c)) del = del (del == "" ? "" : ", ") k
        s = ""
        if (chg != "") s = s "値が変わった鍵: " chg "。"
        if (add != "") s = s "増えた鍵: " add "。"
        if (del != "") s = s "消えた鍵: " del "。"
        if (s == "") s = "鍵の値は同じです(コメントや空行が変わった)。"
        print s
      }' "$WORK/base-env.sha256" "$WORK/env.sha256")"
    _what="$_what。$_diff(値は出しません)"
  fi
  item "$_lv" "$_kind" "$_p" "$_h" "$_what"
done < "$WORK/abc.tsv"

if [ "$INIT_COUNT" -gt 0 ]; then
  if [ "$IS_ROOT" -eq 1 ]; then
    note "ホストだけのファイル $INIT_COUNT 個を初めて控えに記録しました(次からはこれと比べます)"
  else
    note "ホストだけのファイル $INIT_COUNT 個はまだ控えがありません(root の毎日の確かめが初回に記録します)"
  fi
fi

# --- D. 書ける場所 ------------------------------------------------------------
for _d in src/uploads src/cache; do
  if [ ! -d "$_d" ]; then
    continue
  fi
  find "$_d" -type l -print 2>/dev/null | while IFS= read -r _p; do
    item "★" "writable-link" "$_p" "" "書ける場所にシンボリックリンクがあります(先: $(readlink "$_p" 2>/dev/null || true))"
  done
  find "$_d" -type f \( -iname '*.php' -o -iname '*.php[0-9]' -o -iname '*.phtml' -o -iname '*.phar' -o -iname '*.pht' -o -iname '*.phps' -o -name '.htaccess' -o -name '.user.ini' \) -print 2>/dev/null \
    | while IFS= read -r _p; do
      item "★" "writable-php" "$_p" "$(sha_of "$_p" | cut -c1-12)" "書ける場所に PHP として動く名前のファイルがあります(サイトは上げた名前を使わないので、普通は出ません)"
    done
done
if [ -d src/cache ]; then
  grep -rla -e '<?php' src/cache 2>/dev/null | while IFS= read -r _p; do
    case "$_p" in
      *.php|*.php[0-9]|*.phtml|*.phar|*.pht|*.phps) continue ;;
    esac
    item "★" "writable-php" "$_p" "$(sha_of "$_p" | cut -c1-12)" "src/cache の中身に PHP のコードがあります"
  done
fi

# サイトが書く設定 2 つ(var_export の配列だけのはず)
DANGER='(^|[^A-Za-z0-9_$>:])(eval|assert|system|exec|shell_exec|passthru|popen|proc_open|pcntl_exec|include|include_once|require|require_once|base64_decode|gzinflate|gzuncompress|str_rot13|create_function|call_user_func|call_user_func_array|file_put_contents|file_get_contents|fopen|fsockopen|curl_init|unserialize|preg_replace|mail|putenv|ini_set|header)[[:space:]]*\(|`|\$_(GET|POST|REQUEST|COOKIE|SERVER|FILES|ENV)|\$\{|\$[A-Za-z_][A-Za-z0-9_]*[[:space:]]*\('
SITE_CONFIG_LINES=""
for _p in src/config/app-map.local.php src/config/map-access.local.php; do
  if [ ! -f "$_p" ]; then
    continue
  fi
  _lines="$(grep -nE "$DANGER" "$_p" | grep -Ev '^[0-9]+:[[:space:]]*//' | cut -d: -f1 | head -n 5 | tr '\n' ' ' || true)"
  if [ -n "$_lines" ]; then
    item "★" "site-config-danger" "$_p" "$(sha_of "$_p" | cut -c1-12)" "サイトが書く設定に、データでない書き方があります(行 ${_lines% })"
  fi
  SITE_CONFIG_LINES="${SITE_CONFIG_LINES}${_p}	$(file_time "$_p")
"
done

# --- E. vendor ----------------------------------------------------------------
VENDOR_FILES=0
VENDOR_TIME=""
VENDOR_SHA=""
if [ -d src/vendor ]; then
  if [ ! -f "$VENDOR_MANIFEST" ]; then
    note "composer の vendor の控えがありません(次の配備で作られます)"
  elif ! manifest_ok "$VENDOR_MANIFEST"; then
    item "★" "bad-manifest" "$VENDOR_MANIFEST" "" "vendor の控えの形が崩れています(書き換えを疑う。配備し直す)"
  else
    VENDOR_FILES="$(wc -l < "$VENDOR_MANIFEST" | tr -d ' ')"
    VENDOR_TIME="$(file_time "$VENDOR_MANIFEST")"
    VENDOR_SHA="$(sha_of "$VENDOR_MANIFEST")"
    find src/vendor \( -type f -o -type l \) -print | sort | hash_paths > "$WORK/vendor-cur.sha256"
    awk 'FILENAME == ARGV[1] { m[substr($0,67)] = substr($0,1,64); next }
         { c[substr($0,67)] = substr($0,1,64) }
         END {
           for (p in m) {
             if (!(p in c)) print "★\tvendor-missing\t" p "\t-\tvendor のファイルが消えています"
             else if (c[p] != m[p]) print "★\tvendor-changed\t" p "\t" substr(c[p],1,12) "\tvendor のファイルが控えと違います"
           }
           for (p in c) if (!(p in m)) print "★\tvendor-unknown\t" p "\t" substr(c[p],1,12) "\tvendor に控えに無いファイルがあります"
         }' "$VENDOR_MANIFEST" "$WORK/vendor-cur.sha256" | sort -t "$(printf '\t')" -k2,2 -k3,3 >> "$ITEMS"
  fi
fi

# --- 控えが替わった日時(root が覚える) ----------------------------------------
# 配備のたびに替わるのが正しい。**配備していないのに替わっていれば、kmops の乗っ取りを疑う**
seen_change() {
  # $1 名前・$2 今の sha。替わったと気づいた日時を出す
  _f="$STATE_DIR/$1.seen"
  _prev_sha="$(sed -n '1p' "$_f" 2>/dev/null || true)"
  _prev_at="$(sed -n '2p' "$_f" 2>/dev/null || true)"
  if [ "$_prev_sha" != "$2" ] && [ "$IS_ROOT" -eq 1 ]; then
    printf '%s\n%s\n' "$2" "$NOW_TEXT" > "$_f.tmp"
    chmod 644 "$_f.tmp"
    mv -f "$_f.tmp" "$_f"
    _prev_at="$NOW_TEXT"
  fi
  printf '%s' "$_prev_at"
}
MANIFEST_SEEN=""
VENDOR_SEEN=""
if [ -n "$MANIFEST_SHA" ]; then
  MANIFEST_SEEN="$(seen_change deployed "$MANIFEST_SHA")"
  note "配備の控え: $MANIFEST_FILES ファイル・置かれたのは $MANIFEST_TIME(見張りが替わったと気づいたのは ${MANIFEST_SEEN:-いま})・sha256 の頭 $(printf '%s' "$MANIFEST_SHA" | cut -c1-12)"
fi
if [ -n "$VENDOR_SHA" ]; then
  VENDOR_SEEN="$(seen_change vendor "$VENDOR_SHA")"
  note "vendor の控え: $VENDOR_FILES ファイル・作られたのは $VENDOR_TIME(気づいたのは ${VENDOR_SEEN:-いま})"
fi
printf '%s' "$SITE_CONFIG_LINES" | while IFS="$(printf '\t')" read -r _p _t; do
  if [ -n "$_p" ]; then
    note "サイトが書く設定 $_p: 最後に変わったのは $_t"
  fi
done
if [ "$IS_ROOT" -ne 1 ]; then
  note "root でないので、控えの更新と last.json の書き込みはしていません(読むだけ)"
fi
_unread="$(awk 'END { print NR }' "$WORK/unreadable.txt")"
if [ "$_unread" -gt 0 ]; then
  note "読めないので中身を比べていないもの: ${_unread} 件(root だけが読める *.local.conf など。毎日の root の見張りが比べます)"
fi

# --- 初めての記録(root のときだけ) ---------------------------------------------
if [ "$FIRST_RUN" -eq 1 ] && [ "$IS_ROOT" -eq 1 ]; then
  awk 'function host(p) {
         if (p == "src/config/app-map.local.php" || p == "src/config/map-access.local.php") return 0
         return (p ~ /^\.env(\..*)?$/ || p ~ /^[^\/]*\.local\.conf$/ || p ~ /^src\/config\/[^\/]*\.local\.php$/ \
              || p ~ /^nginx\/km\/[^\/]*\.local\.conf$/ || p == "nginx/km/hsts-enable.conf" \
              || p == "jinro/config/config.local.php")
       }
       FILENAME == ARGV[1] { m[substr($0,67)] = 1; next }
       { p = substr($0,67) } !(p in m) && host(p) { print }' "$WORK/manifest.sha256" "$WORK/cur.sha256" > "$WORK/init.sha256"
  cat "$WORK/env.sha256" >> "$WORK/init.sha256"
  sort -k2 "$WORK/init.sha256" > "$BASELINE.tmp"
  chmod 644 "$BASELINE.tmp"
  mv -f "$BASELINE.tmp" "$BASELINE"
fi

if [ -n "$STAMP" ] && [ "$IS_ROOT" -eq 1 ]; then
  case "$STAMP" in
    daily|weekly|manual) touch "$STATE_DIR/$STAMP.stamp" ;;
    *) echo "知らない --stamp: $STAMP" >&2 ;;
  esac
fi

# --- まとめ -------------------------------------------------------------------
TOTAL="$(wc -l < "$ITEMS" | tr -d ' ')"
URGENT="$(grep -c '^★' "$ITEMS" || true)"
HOSTCHG="$(grep -c '^☆' "$ITEMS" || true)"
HOST_FILES="$(awk 'END { print NR }' "$WORK/base.sha256")"
if [ "$FIRST_RUN" -eq 1 ]; then
  HOST_FILES="$INIT_COUNT"
fi

# ★ を先に。上限を超えた分は 1 行にまとめる
{ grep '^★' "$ITEMS" || true; grep '^☆' "$ITEMS" || true; } > "$WORK/items-sorted.tsv"
head -n "$MAX_ITEMS" "$WORK/items-sorted.tsv" > "$WORK/items-shown.tsv"
if [ "$TOTAL" -gt "$MAX_ITEMS" ]; then
  printf '%s\t%s\t%s\t%s\t%s\n' "★" "more" "-" "-" "ほか $((TOTAL - MAX_ITEMS)) 件(全部は sudo sh $PATH_ROOT/scripts/host-integrity.sh --check で)" >> "$WORK/items-shown.tsv"
fi

build_json() {
  _items=""
  while IFS="$(printf '\t')" read -r _lv _kind _p _h _what; do
    if [ "$_p" = "-" ]; then _p=""; fi
    if [ "$_h" = "-" ]; then _h=""; fi
    _e="{\"level\":\"$(json_escape "$_lv")\",\"kind\":\"$(json_escape "$_kind")\",\"path\":\"$(json_escape "$_p")\",\"hash\":\"$(json_escape "$_h")\",\"what\":\"$(json_escape "$_what")\"}"
    if [ -z "$_items" ]; then _items="$_e"; else _items="$_items,$_e"; fi
  done < "$WORK/items-shown.tsv"
  _notes=""
  while IFS= read -r _n; do
    _e="\"$(json_escape "$_n")\""
    if [ -z "$_notes" ]; then _notes="$_e"; else _notes="$_notes,$_e"; fi
  done < "$NOTES"
  _root=false
  if [ "$IS_ROOT" -eq 1 ]; then _root=true; fi
  printf '{"at":%s,"atText":"%s","root":%s,"total":%s,"urgent":%s,"hostChanged":%s,"counts":{"deployed":%s,"host":%s,"vendor":%s},"manifest":{"files":%s,"time":"%s","seen":"%s"},"vendorManifest":{"files":%s,"time":"%s","seen":"%s"},"items":[%s],"notes":[%s]}\n' \
    "$NOW_EPOCH" "$NOW_TEXT" "$_root" "$TOTAL" "$URGENT" "$HOSTCHG" \
    "$MANIFEST_FILES" "$HOST_FILES" "$VENDOR_FILES" \
    "$MANIFEST_FILES" "$(json_escape "$MANIFEST_TIME")" "$(json_escape "$MANIFEST_SEEN")" \
    "$VENDOR_FILES" "$(json_escape "$VENDOR_TIME")" "$(json_escape "$VENDOR_SEEN")" \
    "$_items" "$_notes"
}

build_json > "$WORK/last.json"
if [ "$IS_ROOT" -eq 1 ]; then
  cp "$WORK/last.json" "$LAST_JSON.tmp"
  chmod 644 "$LAST_JSON.tmp"
  mv -f "$LAST_JSON.tmp" "$LAST_JSON"
fi

case "$FORMAT" in
  json)
    cat "$WORK/last.json"
    ;;
  tsv)
    cat "$WORK/items-shown.tsv"
    ;;
  *)
    echo "== ファイルの確かめ($NOW_TEXT) =="
    while IFS= read -r _n; do
      echo "  $_n"
    done < "$NOTES"
    if [ "$TOTAL" -eq 0 ]; then
      echo "  大丈夫です(配備 $MANIFEST_FILES・ホストだけ $HOST_FILES・vendor $VENDOR_FILES ファイル)"
    else
      echo ""
      while IFS="$(printf '\t')" read -r _lv _kind _p _h _what; do
        if [ "$_p" = "-" ]; then _p=""; fi
        echo "  $_lv [$_kind] $_p  $_what"
      done < "$WORK/items-shown.tsv"
      echo ""
      echo "  ★ $URGENT 件・☆ $HOSTCHG 件。"
      echo "  配備のファイル(★)は手元から配備し直す。ホストだけのファイル(☆)を手で直したのなら、km で入って:"
      echo "    sudo sh $PATH_ROOT/scripts/host-integrity.sh --accept <パス>"
    fi
    ;;
esac

if [ "$TOTAL" -gt 0 ]; then
  exit 1
fi
exit 0
