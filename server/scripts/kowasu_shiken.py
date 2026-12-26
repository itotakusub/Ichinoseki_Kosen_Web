# -*- coding: utf-8 -*-
"""わざと壊す試験: 決まった 12 か所を 1 つずつ壊し、今ある試験が気づくかを見る。

元のフォルダは読むだけ。一時フォルダへ写し、その写しだけを壊して、終わったら消す。
秘密の入りうるもの(.env・*.local.*・uploads・backups・鍵)は写さない。

使い方(Windows の例):
  python scripts\\kowasu_shiken.py F:\\KosenProject\\Website\\server
要るもの: Python 3.9 以上・PHP 8.4(mbstring)・Node.js
終わり方: 0 = すべて気づいた / 1 = 見逃しがある / 2 = 始められなかった
"""
import argparse, os, re, shutil, subprocess, sys, tempfile

PHP = "PHP"
ITEMS = [
    ("管理者の権限を見ない(API の入口)", "src/logto_guard.php",
     "if (!in_array($permission, $granted, true)) {", "if (false) {", PHP),
    ("停止した利用者も API を使える", "src/logto_guard.php",
     "if (km_logto_user_is_suspended($subject)) {", "if (false) {", PHP),
    ("別の API 向けのトークンも通す", "src/logto_guard.php",
     "if (!in_array($audience, logto_audiences($claims['aud'] ?? null), true)) {", "if (false) {", PHP),
    ("1 地点リンク: トークンが違っても開く", "src/lib/street-one.php",
     "hash_equals($link['token'], $token)", "true", PHP),
    ("1 地点リンク: 期限が切れても開く", "src/lib/street-one.php",
     "|| $row['e'] <= $now ", "", PHP),
    ("管理画面: CSRF の印が違っても通す", "src/lib/csrf.php",
     "&& hash_equals($expected, $sent)", "", PHP),
    ("Web 中継: 登録していない IP も通す", "src/lib/relay.php",
     "return ['ok' => false, 'ip' => '', 'reason' => 'ip_not_registered'];",
     "return ['ok' => true, 'ip' => $clientIp, 'reason' => 'ip'];", PHP),
    ("仮アカウント: 台数の上限を外す", "src/lib/map-guest.php",
     " AND uses < max_uses", "", PHP),
    ("仮アカウント: 取り消したリンクも使える", "src/lib/map-guest.php",
     "WHERE token_hash = ? AND revoked_at IS NULL AND", "WHERE token_hash = ? AND", PHP),
    ("経路: 通行止めの線を無視する", "src/Main/auto-route.js",
     "if (!e || e.wall || !e.closed) return;", "return;", ["auto-route", "door-spec", "dijkstra"]),
    ("経路: 遠い方を選ぶ", "src/Main/dijkstra.js",
     "if (cost < bestCost) {", "if (cost > bestCost) {", ["dijkstra"]),
    ("経路: 何階またいでも 1 階分の重みにする", "src/Main/dijkstra.js",
     "Math.max(1, layers)", "Math.min(1, layers)", ["dijkstra", "auto-route", "route"]),
]
SKIP = shutil.ignore_patterns(".env", "*.local.*", "*.pem", "*.key", "*.jks", "*.keystore", "*.p12", "uploads", "backups",
                              "cache", "certs", "node_modules", "Old", ".git", "*.vsix")


def run(cmd, cwd):
    r = subprocess.run(cmd, cwd=cwd, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, timeout=300)
    return r.returncode, r.stdout.decode("utf-8", "replace")


def failures(out, cwd):
    out = out.replace(cwd, "X").replace(cwd.replace("\\", "/"), "X")
    return {re.sub(r"\s+", " ", l).strip()[:160] for l in out.splitlines() if " FAIL" in l or "組の途中で例外" in l}


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("server", help="Website の server フォルダ(src と scripts がある所)")
    ap.add_argument("--php", default="php")
    ap.add_argument("--php-arg", action="append", default=[], help="php へ足す引数(例: --php-arg=-d --php-arg=extension=mbstring)")
    ap.add_argument("--node", default="node")
    a = ap.parse_args()
    if not os.path.isfile(os.path.join(a.server, "src", "scripts", "check.php")):
        print("src/scripts/check.php が見つかりません:", a.server)
        return 2
    tmp = tempfile.mkdtemp(prefix="kowasu_")
    try:
        work = os.path.join(tmp, "server")
        shutil.copytree(a.server, work, ignore=SKIP)
        os.makedirs(os.path.join(work, "Old"), exist_ok=True)  # check.php が手元の作業ツリーと見分ける印
        check = [a.php, *a.php_arg, "src/scripts/check.php"]
        rc, out = run(check, work)
        m = re.search(r"件失敗 / (\d+) 件|(\d+) 件", out)
        if "件" not in out[-6000:] or m is None:
            print("元のままの check.php が終わりまで流れません:\n" + out[-800:])
            return 2
        base = failures(out, work)
        print(f"元のまま: check.php を最後まで流した(元から落ちる行 {len(base)}。写していない物が要る検査を含む)\n")
        missed = 0
        for name, rel, old, new, test in ITEMS:
            p = os.path.join(work, *rel.split("/"))
            with open(p, encoding="utf-8", newline="") as f:
                src = f.read()
            if old not in src:
                print(f"[対象なし] {name}  … {rel} の書き方が変わっています。この項目を直してください")
                missed += 1
                continue
            with open(p, "w", encoding="utf-8", newline="") as f:
                f.write(src.replace(old, new))
            try:
                if test is PHP:
                    rc, out = run(check, work)
                    caught = bool(failures(out, work) - base) or rc not in (0, 1)
                else:
                    caught = any(run([a.node, f"src/scripts/js/{t}.test.js"], work)[0] != 0 for t in test)
            finally:
                with open(p, "w", encoding="utf-8", newline="") as f:
                    f.write(src)
            print(f"[{'気づいた' if caught else '見逃した'}] {name}  ({rel})")
            missed += 0 if caught else 1
        print(f"\n気づいた {len(ITEMS) - missed} / {len(ITEMS)}")
        return 1 if missed else 0
    finally:
        shutil.rmtree(tmp, ignore_errors=True)


if __name__ == "__main__":
    sys.exit(main())
