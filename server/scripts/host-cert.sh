#!/bin/sh
#
# Let's Encrypt の証明書を見る・更新する・新しく取る。**本番(compose.vps.yaml)用。**
#
#   ./host-cert.sh status                  残り日数と、nginx が**実際に出している**証明書(読むだけ)
#   ./host-cert.sh renew                   期限が近ければ更新し、更新されたら nginx に読み込ませる
#   ./host-cert.sh renew --dry-run         試験用の発行元で手順だけ通す(本物の証明書は変えない)
#   ./host-cert.sh issue --domain D --email E [--www] [--also NAME]… [--drop NAME]… [--dry-run]
#                                          新しいドメインの証明書を取る(ドメインを変えるとき)
#                                          --also は同じ証明書に足す名前(管理画面を別オリジンにするときの
#                                          管理用のホスト名など。何度でも書ける。証明書の名前は D のまま)
#                                          **今の証明書(置き場 D)にある名前は、全部 --also に並べる。**
#                                          1 つでも抜けていると発行の前に止まる(2026-12-14 に acsess.ito4.jp が
#                                          抜けて Web 中継が Cloudflare の 526 になった)。意図して外すなら --drop NAME
#   ./host-cert.sh add [NAME]… [--dry-run]  **今の証明書に名前を足す。今ある名前は自分で読んで全部残す**(2026-12-26。
#                                          利用者「コマンド文が長くなっているので短く」)。walk のように、前だけでも書ける。
#                                          NAME を省くと、足りない名前(missing)を全部足す。PC からは scripts/cert.ps1
#   ./host-cert.sh missing                 このサイトが使うのに証明書に無い名前を、1 行ずつ出す(読むだけ)
#   ./host-cert.sh fix-conf [--dry-run]    更新の設定(renewal/*.conf)を webroot に揃える
#
#   cron(host-updates-setup.sh が仕込む):
#     send-log.sh --label 証明書の更新 --only-failure --run "host-cert.sh renew"
#
# ## certbot コンテナの 12 時間ループがあるのに、なぜ要るのか
#
# 1. **更新に失敗しても誰にも届かない。** ループは `--quiet` で、失敗しても眠り続ける。
#    healthcheck は残り 14 日を切るまで黙っており、それも `docker ps` を見た人にしか見えない。
#    HSTS を有効にしてあるので、**切れた時点で誰もサイトに入れなくなる。**
# 2. **更新しても、nginx は古い証明書を出し続ける。** 拾うのは 12 時間ごとの reload だけ。
#    ここでは更新を検出した直後に reload し、**出している証明書の指紋まで**突き合わせる。
# 3. **更新の設定が standalone のまま**だった(2026-09-14 に実測)。ループは毎回
#    `--webroot` を渡しているので通るが、**素の `certbot renew` は 80 番を掴めずに失敗する。**
#    手で叩いた人が「更新が壊れている」と誤解する。fix-conf で設定そのものを揃える。
#
# ループは残す(二重の備え)。certbot は自分でロックを取るので、同時に走ると片方が
# 「Another instance of Certbot is already running」で止まる —— そのときは待ってやり直す。
#
# ## 何を変えるか
#
#   status            … 何も変えない
#   renew --dry-run   … 何も変えない(試験用の発行元に問い合わせるだけ)
#   renew             … 期限が近い証明書だけ入れ替え、nginx を reload する(接続は切れない)
#   issue             … letsencrypt ボリュームに証明書を足す。**.env と nginx は変えない**
#   fix-conf          … renewal/*.conf の authenticator を書き換える
#
# POSIX sh。**`[ … ] && cmd` を単独で書かない**(set -e の下で、偽のときにスクリプトごと終わる)。

set -eu

DEFAULT_ARGS=""

PATH_ROOT="/opt/kosenmap"
CMD=""
DOMAIN=""
EMAIL=""
WWW=0
ALSO=""
DROP=""
ADD=""
DRY=0

# 残りがこれを切ったら注意、さらにこれを切ったら失敗(= cron からメールが届く)。
# certbot は残り 30 日で更新する。**21 日まで減っているのは更新が1週間以上効いていない**
WARN_DAYS=21
FAIL_DAYS=14
WEBROOT="/var/www/certbot"

if [ -n "$DEFAULT_ARGS" ]; then
  # shellcheck disable=SC2086
  set -- $DEFAULT_ARGS "$@"
fi

while [ $# -gt 0 ]; do
  case "$1" in
    --path) PATH_ROOT="$2"; shift 2 ;;
    --domain) DOMAIN="$2"; shift 2 ;;
    --email) EMAIL="$2"; shift 2 ;;
    --www) WWW=1; shift ;;
    --also) ALSO="$ALSO $2"; shift 2 ;;
    --drop) DROP="$DROP $2"; shift 2 ;;
    --dry-run) DRY=1; shift ;;
    status|renew|issue|add|missing|fix-conf) CMD="$1"; shift ;;
    -h|--help) sed -n '2,46p' "$0"; exit 0 ;;
    *)
      # add のあとは、足す名前(walk でも walk.ito4.jp でもよい)
      if [ "$CMD" = "add" ] && printf '%s' "$1" | grep -Eq '^[A-Za-z0-9]([A-Za-z0-9.-]*[A-Za-z0-9])?$'; then
        ADD="$ADD $1"; shift
      else
        echo "知らない引数: $1" >&2; exit 2
      fi ;;
  esac
done

if [ -z "$CMD" ]; then
  echo "status / renew / add / issue / missing / fix-conf のどれかを指定してください(--help で説明)" >&2
  exit 2
fi

if ! cd "$PATH_ROOT"; then
  echo "$PATH_ROOT へ移動できません。--path を確かめてください。" >&2
  exit 1
fi

# .env から1つだけ読む。**.env を丸ごと source しない**(秘密を環境へ撒かない)
env_value() {
  sed -n "s/^$1=//p" .env 2>/dev/null | tail -n 1 | sed "s/^\"\\(.*\\)\"\$/\\1/; s/^'\\(.*\\)'\$/\\1/"
}

# ---------------------------------------------------------------------------
# certbot を叩く口。**動いているコンテナへ exec する**(新しいコンテナを作らない)
# ---------------------------------------------------------------------------
certbot_defined() {
  docker compose config --services 2>/dev/null | grep -qx certbot
}

certbot_running() {
  docker compose ps --status running --services 2>/dev/null | grep -qx certbot
}

certbot_exec() {
  if certbot_running; then
    docker compose exec -T certbot certbot "$@"
  else
    docker compose run --rm --no-deps -T --entrypoint certbot certbot "$@"
  fi
}

certbot_sh() {
  if certbot_running; then
    docker compose exec -T certbot sh -c "$1"
  else
    docker compose run --rm --no-deps -T --entrypoint sh certbot -c "$1"
  fi
}

# 名前|期限|SAN|指紋 を1行ずつ
cert_list() {
  certbot_sh '
    for d in /etc/letsencrypt/live/*/; do
      if [ ! -f "$d/fullchain.pem" ]; then continue; fi
      n=$(basename "$d")
      e=$(openssl x509 -noout -enddate -in "$d/fullchain.pem" | cut -d= -f2)
      s=$(openssl x509 -noout -ext subjectAltName -in "$d/fullchain.pem" 2>/dev/null | tail -n +2 | tr -d " \n")
      f=$(openssl x509 -noout -fingerprint -sha256 -in "$d/fullchain.pem" | cut -d= -f2)
      a=$(sed -n "s/^authenticator *= *//p" "/etc/letsencrypt/renewal/$n.conf" 2>/dev/null)
      echo "$n|$e|$s|$f|$a"
    done'
}

# nginx が 443 で**実際に出している**証明書の指紋。更新しても reload しなければ古いまま
served_fingerprint() {
  # 標準入力は空で渡す(s_client は入力が尽きたら閉じる)。**行頭を echo にしない** ——
  # 行末の継続の `\` が check.php の「echo にバックスラッシュを渡さない」に当たる
  printf '' | timeout 15 openssl s_client -connect 127.0.0.1:443 -servername "$1" 2>/dev/null \
    | openssl x509 -noout -fingerprint -sha256 2>/dev/null | cut -d= -f2
}

days_until() {
  _end="$(date -d "$1" +%s 2>/dev/null || echo 0)"
  echo $(( (_end - $(date +%s)) / 86400 ))
}

reload_proxy() {
  if ! docker compose exec -T reverse-proxy nginx -t >/dev/null 2>&1; then
    echo "★ nginx の設定検査が通りません。reload しません:"
    docker compose exec -T reverse-proxy nginx -t 2>&1 | sed 's/^/    /'
    return 1
  fi
  docker compose exec -T reverse-proxy nginx -s reload
  echo "nginx に新しい証明書を読み込ませました(reload。接続は切れません)。"
  sleep 2
}

# ---------------------------------------------------------------------------
# status
# ---------------------------------------------------------------------------
do_status() {
  _rc=0
  _domain="$(env_value KM_DOMAIN)"
  _found=0

  if ! _lines="$(cert_list)"; then
    echo "★ 証明書を読めませんでした(certbot のコンテナ / letsencrypt ボリュームを確かめてください)"
    return 1
  fi
  if [ -z "$_lines" ]; then
    echo "★ 証明書がありません(/etc/letsencrypt/live が空)。issue で取ってください。"
    return 1
  fi

  echo "証明書(注意 ${WARN_DAYS} 日 / 失敗 ${FAIL_DAYS} 日を切ったら):"
  while IFS='|' read -r _name _end _san _fp _auth; do
    [ -n "$_name" ] || continue
    _days="$(days_until "$_end")"
    _mark="  "
    if [ "$_days" -lt "$FAIL_DAYS" ]; then
      _mark="★ "; _rc=1
    elif [ "$_days" -lt "$WARN_DAYS" ]; then
      _mark="注 "
    fi
    echo "${_mark}${_name}  残り ${_days} 日(${_end})  名前: ${_san:-?}  更新方式: ${_auth:-?}"
    if [ "$_auth" = "standalone" ]; then
      echo "   注意: 更新方式が standalone です。コンテナのループと cron は webroot を渡すので通りますが、"
      echo "         素の certbot renew は失敗します。 ./host-cert.sh fix-conf で揃えられます。"
    fi

    if [ "$_name" = "$_domain" ]; then
      _found=1
      # 管理画面を別オリジンにしているなら、その名前も証明書に入っていること(2026-09-15)。
      # 入っていないと、管理用のホストを開いた時点でブラウザが証明書の名前の不一致で止める
      _admin="$(env_value KM_ADMIN_DOMAIN)"
      if [ -n "$_admin" ] && [ "$_admin" != "$_domain" ]; then
        case ",${_san}," in
          *",DNS:${_admin},"*) echo "   管理用の名前(${_admin})も入っています。" ;;
          *) echo "★ 管理用の名前(${_admin})が証明書にありません。add ${_admin} で足してください。"; _rc=1 ;;
        esac
      fi
      # サインインの入口(443 番の Logto。2026-10-19)を .env で切り替えているなら、その名前も入っていること。
      # 入っていないと、サインインを押した時点でブラウザが証明書の名前の不一致で止める
      _auth="$(env_value KM_AUTH_DOMAIN)"
      if [ -n "$_auth" ]; then
        case ",${_san}," in
          *",DNS:${_auth},"*) echo "   サインインの名前(${_auth})も入っています。" ;;
          *) echo "★ サインインの名前(${_auth})が証明書にありません。add ${_auth} で足してください。"; _rc=1 ;;
        esac
      fi
      # HTML 展開サイトの見せる側(2026-11-05。nginx の html の server)。.env に無ければ html.<ドメイン>(compose.vps.yaml と同じ導き方)。
      # 入っていないと、上げたページを開いた時点でブラウザが証明書の名前の不一致で止める
      _html="$(env_value KM_HTML_DOMAIN)"
      _html="${_html:-html.${_domain}}"
      case ",${_san}," in
        *",DNS:${_html},"*) echo "   HTML 展開の名前(${_html})も入っています。" ;;
        *) echo "★ HTML 展開の名前(${_html})が証明書にありません。add ${_html} で足してください。"; _rc=1 ;;
      esac
      # HTML 展開の共有リンク(2026-11-05。同じ html の server)。.env に無ければ share.<ドメイン>
      _share="$(env_value KM_SHARE_DOMAIN)"
      _share="${_share:-share.${_domain}}"
      case ",${_san}," in
        *",DNS:${_share},"*) echo "   共有リンクの名前(${_share})も入っています。" ;;
        *) echo "★ 共有リンクの名前(${_share})が証明書にありません。add ${_share} で足してください。"; _rc=1 ;;
      esac
      # VS Code 型のエディタ(/code/)の枠(段 11-3。2026-11-08。nginx の webview の server)。.env に無ければ webview.<ドメイン>。
      # **11-7 で /code/ を本番へ出すまでは注意だけ**(失敗にしない。それまでは本番で使わない名前のため)
      _webview="$(env_value KM_WEBVIEW_DOMAIN)"
      _webview="${_webview:-webview.${_domain}}"
      case ",${_san}," in
        *",DNS:${_webview},"*) echo "   エディタの枠の名前(${_webview})も入っています。" ;;
        *) echo "   注意: エディタの枠の名前(${_webview})が証明書にありません(/code/ を出すとき。add ${_webview})" ;;
      esac
      # 人狼ゲーム(段 16-4。2026-11-16。nginx の jinro の server)。.env に無ければ jinro.<ドメイン>。
      # **開く(段 16-10)までは注意だけ**(失敗にしない。DNS もまだ無い)
      _jinro="$(env_value KM_JINRO_DOMAIN)"
      _jinro="${_jinro:-jinro.${_domain}}"
      case ",${_san}," in
        *",DNS:${_jinro},"*) echo "   人狼ゲームの名前(${_jinro})も入っています。" ;;
        *) echo "   注意: 人狼ゲームの名前(${_jinro})が証明書にありません(開くとき。add ${_jinro})" ;;
      esac
      # Web 中継(段 17。2026-11-19。nginx の acsess の server)。.env に無ければ acsess.<ドメイン>(綴りは指示書のまま)。
      # **使い始めるまでは注意だけ**(失敗にしない)。Cloudflare(橙・Full strict)は名前の無い証明書を 526 で断る
      _acsess="$(env_value KM_ACSESS_DOMAIN)"
      _acsess="${_acsess:-acsess.${_domain}}"
      case ",${_san}," in
        *",DNS:${_acsess},"*) echo "   Web 中継の名前(${_acsess})も入っています。" ;;
        *) echo "   注意: Web 中継の名前(${_acsess})が証明書にありません(使うとき。add ${_acsess})" ;;
      esac
      # 通り道(段 40。2026-12-14。nginx の tunnel の server・Cloudflare を通さない灰)。**使い始めるまでは注意だけ**。
      # 名前が無いと、アプリ「高専マップ 中継 VPN」が証明書の名前違いで入れない
      _tunnel="$(env_value KM_TUNNEL_DOMAIN)"
      _tunnel="${_tunnel:-tunnel.${_domain}}"
      case ",${_san}," in
        *",DNS:${_tunnel},"*) echo "   通り道の名前(${_tunnel})も入っています。" ;;
        *) echo "   注意: 通り道の名前(${_tunnel})が証明書にありません(使うとき。add ${_tunnel})" ;;
      esac
      # ブラウザの中を歩く 3D(段 76。2026-12-26。nginx の walk の server・橙)。**使い始めるまでは注意だけ**
      _walk="$(env_value KM_WALK_DOMAIN)"
      _walk="${_walk:-walk.${_domain}}"
      case ",${_san}," in
        *",DNS:${_walk},"*) echo "   3D で歩くページの名前(${_walk})も入っています。" ;;
        *) echo "   注意: 3D で歩くページの名前(${_walk})が証明書にありません(使うとき。add ${_walk})" ;;
      esac
      _served="$(served_fingerprint "$_domain" || true)"
      if [ -z "$_served" ]; then
        echo "★ 443 番から証明書を受け取れません(nginx が動いているか確かめてください)"
        _rc=1
      elif [ "$_served" != "$_fp" ]; then
        echo "★ nginx が**古い証明書**を出しています(更新後に reload されていない)。renew で直ります。"
        _rc=1
      else
        echo "   nginx が出している証明書と一致しています。"
      fi
    fi
  done <<EOF
$_lines
EOF

  if [ -n "$_domain" ] && [ "$_found" -eq 0 ]; then
    echo "★ KM_DOMAIN(${_domain})の証明書がありません。issue --domain ${_domain} で取ってください。"
    _rc=1
  fi
  return "$_rc"
}

# ---------------------------------------------------------------------------
# renew
# ---------------------------------------------------------------------------
do_renew() {
  _before="$(cert_list || true)"
  set -- renew --webroot -w "$WEBROOT" --non-interactive --no-random-sleep-on-renew
  if [ "$DRY" -eq 1 ]; then
    set -- "$@" --dry-run
  fi

  _try=1
  while :; do
    set +e
    _out="$(certbot_exec "$@" 2>&1)"
    _code=$?
    set -e
    printf '%s\n' "$_out"
    if [ "$_code" -ne 0 ] && [ "$_try" -lt 3 ] && printf '%s' "$_out" | grep -q 'Another instance of Certbot is already running'; then
      echo "(certbot コンテナのループと重なりました。60 秒待ってやり直します: ${_try}/2)"
      _try=$((_try + 1))
      sleep 60
      continue
    fi
    break
  done

  if [ "$_code" -ne 0 ]; then
    echo "★ 更新に失敗しました(certbot の終了コード ${_code})。"
    echo "   よくある原因: 80 番の /.well-known/acme-challenge/ が届かない(DNS・ufw・nginx)、発行回数の上限"
    do_status || true
    return 1
  fi

  if [ "$DRY" -eq 1 ]; then
    echo "試しの更新は通りました(本物の証明書は変えていません)。"
    return 0
  fi

  _after="$(cert_list || true)"
  if [ "$_before" != "$_after" ]; then
    echo "証明書が入れ替わりました。"
    reload_proxy
  else
    echo "更新の時期ではありませんでした(残り 30 日を切ると更新します)。"
    # **更新が無くても、出している証明書が古ければ reload する**(ループ側で更新された場合)
    _domain="$(env_value KM_DOMAIN)"
    _fp="$(printf '%s\n' "$_after" | awk -F'|' -v d="$_domain" '$1 == d {print $4}')"
    _served="$(served_fingerprint "$_domain" || true)"
    if [ -n "$_fp" ] && [ -n "$_served" ] && [ "$_fp" != "$_served" ]; then
      echo "ただし nginx が古い証明書を出していたので読み込ませます。"
      reload_proxy
    fi
  fi
  do_status
}

# IPv4 が Cloudflare の番地か。一覧は nginx の realip と同じファイル(段 8。写しを作らない)。
# 一覧が無ければ「違う」(DNS の下見は今までどおりこのホストの IP だけを認める)
CLOUDFLARE_IPS="nginx/km/cloudflare-real-ip.conf"
is_cloudflare_ip() {
  if [ ! -r "$CLOUDFLARE_IPS" ]; then
    return 1
  fi
  awk -v ip="$1" '
    function num(a,   p) { split(a, p, "."); return ((p[1] * 256 + p[2]) * 256 + p[3]) * 256 + p[4] }
    BEGIN { if (ip !~ /^[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+$/) exit 1; x = num(ip); found = 0 }
    $1 == "set_real_ip_from" && $2 ~ /^[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+\/[0-9]+;?$/ {
      c = $2; sub(/;$/, "", c); split(c, q, "/")
      size = 2 ^ (32 - q[2]); base = num(q[1]); base -= base % size
      if (x >= base && x < base + size) { found = 1 }
    }
    END { exit found ? 0 : 1 }
  ' "$CLOUDFLARE_IPS"
}

# ---------------------------------------------------------------------------
# issue
# ---------------------------------------------------------------------------
lower() {
  printf '%s' "$1" | tr '[:upper:]' '[:lower:]'
}

# 今の証明書(置き場 $DOMAIN)にあって、今回の名前の一覧($@)に無い名前を探し、あれば止める。
# --cert-name で置き換えるので、抜けた名前は黙って証明書から消える(2026-12-14 に acsess.ito4.jp が
# 抜けて、Web 中継が Cloudflare の 526 になった)。意図して外す名前は --drop で渡す。初めて取る置き場は見ない
check_dropped_names() {
  if ! _lines="$(cert_list)"; then
    echo "★ 今の証明書を読めないので、名前が抜けていないかを確かめられません(certbot のコンテナ / letsencrypt ボリュームを確かめてください)"
    return 1
  fi
  _cur=""
  while IFS='|' read -r _name _end _san _fp _auth; do
    if [ "$_name" = "$DOMAIN" ]; then
      _cur="$_san"
    fi
  done <<EOF
$_lines
EOF
  if [ -z "$_cur" ]; then
    return 0
  fi

  _lost=""
  while IFS= read -r _entry; do
    case "$_entry" in
      DNS:*) ;;
      *) continue ;;
    esac
    _n="$(lower "${_entry#DNS:}")"
    _keep=0
    for _want in "$@"; do
      if [ "$(lower "$_want")" = "$_n" ]; then
        _keep=1
      fi
    done
    for _d in $DROP; do
      if [ "$(lower "$_d")" = "$_n" ]; then
        _keep=1
        echo "  外します(--drop): $_n"
      fi
    done
    if [ "$_keep" -eq 0 ]; then
      _lost="$_lost $_n"
    fi
  done <<EOF
$(printf '%s' "$_cur" | tr ',' '\n')
EOF

  if [ -z "$_lost" ]; then
    echo "  今の証明書の名前は全部残ります(${_cur})"
    return 0
  fi
  echo "★ 今の証明書($DOMAIN)にある次の名前が、今回の一覧にありません。このまま取り直すと証明書から消え、"
  echo "  その名前のサイトは名前の不一致で開けなくなります(Cloudflare の橙の名前なら 526):"
  for _n in $_lost; do
    echo "    $_n"
  done
  _keep_args="--domain $DOMAIN"
  _first=1
  for _want in "$@"; do
    if [ "$_first" -eq 1 ]; then
      _first=0
      continue
    fi
    _keep_args="$_keep_args --also $_want"
  done
  for _n in $_lost; do
    _keep_args="$_keep_args --also $_n"
  done
  echo "  残すなら(これが今の名前と今回足す名前の全部です):"
  echo "    sh ./scripts/host-cert.sh issue $_keep_args --email <メール>"
  echo "  意図して外すなら、外す名前ごとに --drop <名前> を足してください。何も変えていません。"
  return 1
}

# このサイトが使う名前(compose.vps.yaml と同じ導き方)を 1 行ずつ。.env に無ければ <前>.<ドメイン>。
# 管理画面とサインインは、.env で別の名前にしているときだけ
expected_names() {
  _base="$(env_value KM_DOMAIN)"
  for _prefix in ADMIN AUTH; do
    _value="$(env_value "KM_${_prefix}_DOMAIN")"
    if [ -n "$_value" ] && [ "$_value" != "$_base" ]; then
      lower "$_value"; echo
    fi
  done
  for _prefix in HTML SHARE WEBVIEW JINRO ACSESS TUNNEL WALK; do
    _value="$(env_value "KM_${_prefix}_DOMAIN")"
    lower "${_value:-${_prefix}.${_base}}"; echo
  done
}

# 今の証明書(置き場 = KM_DOMAIN)に入っている名前を 1 行ずつ。読めなければ失敗
current_names() {
  _base="$(env_value KM_DOMAIN)"
  _lines="$(cert_list)" || return 1
  printf '%s\n' "$_lines" | awk -F'|' -v d="$_base" '$1 == d {print $3}' | tr ',' '\n' | sed -n 's/^DNS://p' | tr '[:upper:]' '[:lower:]'
}

do_missing() {
  if ! _have="$(current_names)" || [ -z "$_have" ]; then
    echo "★ 今の証明書を読めません(certbot のコンテナ / letsencrypt ボリュームを確かめてください)" >&2
    return 1
  fi
  for _name in $(expected_names); do
    if ! printf '%s\n' "$_have" | grep -Fqx -- "$_name"; then
      echo "$_name"
    fi
  done
}

# 名前を足す。**今ある名前は全部残す**(issue だと全部を手で並べる必要があり、コマンドが長くなっていた)。
# メールは要らない(証明書があるなら、Let's Encrypt の登録も済んでいる)
do_add() {
  DOMAIN="$(env_value KM_DOMAIN)"
  if [ -n "$ALSO$DROP" ] || [ "$WWW" -eq 1 ]; then
    echo "add は --also・--drop・--www と一緒に使えません(名前を外すのは issue の --drop)" >&2
    return 2
  fi
  if [ -z "$DOMAIN" ] || ! _have="$(current_names)" || [ -z "$_have" ]; then
    echo "★ 今の証明書を読めません。初めて取るときは issue を使ってください。"
    return 1
  fi
  _want="$ADD"
  if [ -z "$_want" ]; then
    _want="$(do_missing)"
  fi
  _new=""
  for _name in $_want; do
    case "$_name" in
      *.*) _name="$(lower "$_name")" ;;
      *) _name="$(lower "$_name").$DOMAIN" ;;
    esac
    if printf '%s\n' "$_have" | grep -Fqx -- "$_name"; then
      echo "  もう入っています: $_name"
    else
      _new="$_new $_name"
    fi
  done
  if [ -z "$_new" ]; then
    echo "足す名前はありません。証明書はそのままです。"
    return 0
  fi
  echo "足す名前:$_new"
  for _name in $_have; do
    if [ "$_name" != "$(lower "$DOMAIN")" ]; then
      ALSO="$ALSO $_name"
    fi
  done
  ALSO="$ALSO$_new"
  do_issue
}

do_issue() {
  if [ -z "$DOMAIN" ] || { [ -z "$EMAIL" ] && [ "$CMD" != "add" ]; }; then
    echo "--domain と --email が要ります(email は期限切れの警告を Let's Encrypt から受け取る宛先)" >&2
    return 2
  fi
  if ! printf '%s' "$DOMAIN" | grep -Eq '^[A-Za-z0-9]([A-Za-z0-9-]*[A-Za-z0-9])?(\.[A-Za-z0-9]([A-Za-z0-9-]*[A-Za-z0-9])?)+$'; then
    echo "ドメインの形ではありません: $DOMAIN" >&2
    return 2
  fi

  set -- "$DOMAIN"
  if [ "$WWW" -eq 1 ]; then
    set -- "$@" "www.$DOMAIN"
  fi
  for _extra in $ALSO; do
    if ! printf '%s' "$_extra" | grep -Eq '^[A-Za-z0-9]([A-Za-z0-9-]*[A-Za-z0-9])?(\.[A-Za-z0-9]([A-Za-z0-9-]*[A-Za-z0-9])?)+$'; then
      echo "--also の値がドメインの形ではありません: $_extra" >&2
      return 2
    fi
    set -- "$@" "$_extra"
  done
  for _d in $DROP; do
    if ! printf '%s' "$_d" | grep -Eq '^[A-Za-z0-9]([A-Za-z0-9-]*[A-Za-z0-9])?(\.[A-Za-z0-9]([A-Za-z0-9-]*[A-Za-z0-9])?)+$'; then
      echo "--drop の値がドメインの形ではありません: $_d" >&2
      return 2
    fi
    for _want in "$@"; do
      if [ "$(lower "$_want")" = "$(lower "$_d")" ]; then
        echo "--drop の名前が今回の一覧(--domain / --www / --also)にもあります: $_d" >&2
        return 2
      fi
    done
  done

  echo "== 0. 今の証明書の名前が全部残るか(抜けると黙って消えるため)"
  if ! check_dropped_names "$@"; then
    return 1
  fi

  echo "== 1. DNS がこのホストを指しているか(Cloudflare の橙の名前は Cloudflare の番地でよい)"
  _mine="$(hostname -I 2>/dev/null || true)"
  _bad=0
  for _name in "$@"; do
    _ips="$(getent ahostsv4 "$_name" 2>/dev/null | awk '{print $1}' | sort -u | tr '\n' ' ')"
    _hit=0
    _cf=1
    for _ip in $_ips; do
      case " $_mine " in *" $_ip "*) _hit=1 ;; esac
      if ! is_cloudflare_ip "$_ip"; then
        _cf=0
      fi
    done
    if [ -z "$_ips" ]; then
      echo "★ $_name は名前を引けません(A レコードが無い / まだ広まっていない)"
      _bad=1
    elif [ "$_hit" -eq 1 ]; then
      echo "  $_name → $_ips(このホスト)"
    elif [ "$_cf" -eq 1 ]; then
      # 段 8(2026-11-08)から ito4・auth・share・html・webview は Cloudflare を通る(橙。段 17 の acsess も橙にする)。HTTP-01 の確認も
      # Cloudflare 経由で 80 番に届く(docs/17: Always Use HTTPS は切・WAF は acme-challenge を除く)。届くかは次の 2 で確かめる
      echo "  $_name → $_ips(Cloudflare 経由。届くかは次の 2 で確かめます)"
    else
      echo "★ $_name → $_ips は、このホストの IP($_mine)ではありません"
      _bad=1
    fi
  done
  if [ "$_bad" -ne 0 ]; then
    echo "DNS を直してから、もう一度実行してください。発行を試すと失敗回数の上限を消費します。"
    return 1
  fi

  echo "== 2. 80 番の確認用の道(/.well-known/acme-challenge/)が外から届くか"
  _tok="km-probe-$(od -An -N8 -tx1 /dev/urandom | tr -d ' \n')"
  certbot_sh "mkdir -p '$WEBROOT/.well-known/acme-challenge' && printf '%s' '$_tok' > '$WEBROOT/.well-known/acme-challenge/$_tok'"
  _bad=0
  for _name in "$@"; do
    _got="$(curl -fsS -m 15 "http://$_name/.well-known/acme-challenge/$_tok" 2>/dev/null || true)"
    if [ "$_got" = "$_tok" ]; then
      echo "  http://$_name/.well-known/acme-challenge/ … 届きました"
    else
      echo "★ http://$_name/.well-known/acme-challenge/ に届きません(ufw の 80 番・nginx の 80 番の server を確かめる)"
      _bad=1
    fi
  done
  certbot_sh "rm -f '$WEBROOT/.well-known/acme-challenge/$_tok'"
  if [ "$_bad" -ne 0 ]; then
    return 1
  fi

  echo "== 3. 発行"
  _args=""
  for _name in "$@"; do
    _args="$_args -d $_name"
  done
  if [ "$DRY" -eq 1 ]; then
    _args="$_args --dry-run"
  fi
  # --cert-name で置き場の名前を D に固定し、--expand で**既にある証明書に名前を足す**ことを許す
  # (無いと certbot は「名前が増えた」ことを尋ね、--non-interactive の下では止まる)
  # shellcheck disable=SC2086
  if ! certbot_exec certonly --webroot -w "$WEBROOT" --cert-name "$DOMAIN" --expand $_args ${EMAIL:+--email "$EMAIL"} \
      --agree-tos --no-eff-email --key-type ecdsa --non-interactive --keep-until-expiring; then
    echo "★ 発行に失敗しました。"
    return 1
  fi

  if [ "$DRY" -eq 1 ]; then
    echo "試しの発行は通りました。--dry-run を外すと本物を取ります。"
    return 0
  fi

  # **今のドメインの証明書に名前を足しただけ**(--also html.… など)なら、切り替えは要らない。
  # nginx は reload するまで古い証明書を出し続けるので、ここで読み込ませる(2026-11-05 に reload 漏れで html.ito4.jp が開けなかった)
  if [ "$DOMAIN" = "$(env_value KM_DOMAIN)" ]; then
    echo
    echo "取れました: /etc/letsencrypt/live/$DOMAIN/(今のドメインの証明書を置き換えました)"
    reload_proxy
    do_status
    return 0
  fi

  cat <<EOF

取れました: /etc/letsencrypt/live/$DOMAIN/
**まだ切り替わっていません。** 次は取扱説明書 09-new-host の「ドメインを変える」:
  1. scripts/host-domain.sh check $DOMAIN      (何が変わるかを見る)
  2. scripts/host-domain.sh apply $DOMAIN      (.env の KM_DOMAIN を書き換える)
  3. docker compose up -d                       (新しい名前で立ち上げ直す)
EOF
}

# ---------------------------------------------------------------------------
# fix-conf
# ---------------------------------------------------------------------------
do_fix_conf() {
  _lines="$(cert_list)"
  _changed=0
  while IFS='|' read -r _name _end _san _fp _auth; do
    [ -n "$_name" ] || continue
    if [ "$_auth" = "webroot" ]; then
      echo "  $_name: すでに webroot です"
      continue
    fi
    if [ "$DRY" -eq 1 ]; then
      echo "  $_name: ${_auth:-?} → webroot に揃えます(--dry-run なので変えていません)"
      continue
    fi
    echo "  $_name: ${_auth:-?} → webroot(試験用の発行元で1回通してから書き換えます)"
    certbot_exec reconfigure --cert-name "$_name" --webroot -w "$WEBROOT" --non-interactive
    _changed=1
  done <<EOF
$_lines
EOF
  if [ "$_changed" -eq 1 ]; then
    echo "書き換えました。証明書そのものは変わっていません。"
  fi
}

# **ローカル環境では Let's Encrypt を使わない**(2026-09-17)。証明書は scripts/host-local.sh が自作 CA で作る。
# cron(版 6)は毎日ここを呼ぶので、失敗扱いにせず 0 で終わる
if [ "$(env_value KM_ENV)" = "local" ]; then
  echo "ローカル環境(KM_ENV=local)では Let's Encrypt を使いません。証明書は scripts/host-local.sh status で見ます。"
  exit 0
fi

if ! certbot_defined; then
  echo "この構成には certbot がありません(校内 LAN の mkcert 構成など)。Let's Encrypt は使っていません。"
  exit 0
fi

case "$CMD" in
  status) do_status ;;
  renew) do_renew ;;
  issue) do_issue ;;
  add) do_add ;;
  missing) do_missing ;;
  fix-conf) do_fix_conf ;;
esac
