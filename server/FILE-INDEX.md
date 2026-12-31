# ファイルの一覧 — Website

台本 `scripts/file-map.ps1` が作る(2026-12-31 14:12)。**手で直さない**(直すのは各ファイルの先頭の注記)。
手で書いた案内(全体の流れ・何を直すときにどこを見るか)は FILE-MAP.md。
ファイルの数: 803(除いた場所: vendor・node_modules・uploads・cache・組み立てた assets・控え・Old ほか)

## ./

- `.env.example` — server/.env の見本。
- `apk-inbox.local.conf.example` — アプリの受け箱の設定(scripts/host-apk-inbox.sh。2026-10-09)。
- `cloudflare.local.conf.example` — Cloudflare の分析の取り込み(scripts/host-cloudflare-import.sh。2026-11-08)
- `compose.desktop.yaml` — この PC の Docker Desktop(Hyper-V)で、本番と同じ一式を「検証するときだけ」起こす(段 21。2026-11-24)。
- `compose.local.yaml` — (秘密の入りうるファイル。中は読まない)
- `compose.vps.yaml` — VPS(Linux + 独自ドメイン + Let's Encrypt)で使う差分。
- `compose.yaml` — 名前で本番とテストを見分けられるようにする(2026-09-07)。
- `FILE-MAP.md` — ファイルの地図(手書きの案内)
- `geoblock.local.conf.example` — 国単位のアクセス拒否の設定(scripts/host-geoblock.sh。2026-10-06)。

## code-src/

- `package-lock.json`
- `package.json`
- `vite.config.js` — VS Code 型のエディタ(https://ito4.jp/code/。段 11。2026-11-08)の組み立て。

## code-src/extensions/

- `christian-kohler.path-intellisense-2.8.0.vsix`
- `esbenp.prettier-vscode-12.4.0.vsix`
- `extensions.lock.json`
- `usernamehw.errorlens-3.30.0.vsix`

## code-src/public/

- `index.php` — VS Code 型のエディタの殻(https://<ドメイン>/code/。段 11。2026-11-08)。
- `preview.php` — VS Code 型のエディタのプレビューの窓(https://<ドメイン>/code/preview.php?p=<プロジェクト>。段 11-3。2026-11-09)。

## code-src/src/

- `about.js` — VS Code 型のエディタ(/code/)の「このエディタについて」(段 11-6。2026-11-09)。
- `codeSync.js` — VS Code 型のエディタ(/code/)のサーバーとの同期(段 11-4。2026-11-09)。
- `commands.js` — VS Code 型のエディタの自前のコマンド(段 11-1。2026-11-08)。
- `jaExtension.js` — 自作の日本語の用法(段 11-2。2026-11-08)。
- `jaHelp.js` — 自作の日本語の用法を、カーソルの位置から引く(段 11-2。2026-11-08)。
- `main.js` — VS Code 型のエディタの入口(段 11。2026-11-08)。
- `mdPublish.js` — code/ で書いた Markdown を、そのまま記事(html.<本体>/md/<slug>/)にする(段 22-2。2026-11-25)。
- `mdPublishCore.js` — code/ から Markdown の記事を書く(段 22-2。2026-11-25)の、純粋な部分。
- `paths.js` — VS Code 型のエディタのファイルの口の、純粋な部分(段 11。2026-11-08)。
- `preview-main.js` — VS Code 型のエディタのプレビューの窓(/code/preview.php?p=<プロジェクト>。段 11-3。2026-11-09)。
- `projectFs.js` — VS Code のファイルの口を、/editor/ と同じプロジェクトの置き場(IndexedDB `km-editor`)の上に作る(段 11。2026-11-08)。
- `webChecks.js` — 自作の拡張機能「Web の検査」(段 11-8。2026-11-09)。
- `webChecksCore.js` — 自作の「Web の検査」(段 11-8。2026-11-09)の純粋な部分。
- `workbench.js` — VS Code のワークベンチを起こす(段 11-0 の試作。2026-11-08)。

## code-src/src/shims/

- `path.js` — ESLint の Linter(eslint/universal)がブラウザで使う node:path の代わり(段 11-8。2026-11-09)。

## docker/jinro/

- `apache-jinro-global.conf` — 人狼ゲーム(段 16)の Apache 全体の設定。
- `apache-jinro.conf` — 人狼ゲーム(段 16)の Apache の site。
- `Dockerfile` — 人狼ゲーム(段 16、2026-11-16)の PHP + Apache。
- `php-jinro.ini`

## docker/logto/

- `Dockerfile` — 段 47(2026-12-18): Logto 1.47.0 の中の Node だけを 26.15.1 に替える(CVE-2026-143945 の当座の手当て)。

## docker/php/

- `99-errors.ini`
- `99-limits.ini`
- `99-local-ca.ini`
- `99-timezone.ini`
- `99-uploads.ini`
- `apache-km.conf` — Apache の追加設定(2026-09-14 の診断で追加)。
- `Dockerfile` — ベースイメージを digest で固定する**(2026-09-15)。
- `start-with-local-ca.sh`

## docker/phpmyadmin/

- `config.user.inc.php` — phpMyAdmin の追加設定(2026-09-14 の診断で追加)。

## docker/web-relay/

- `Dockerfile` — Web 中継(段 17。2026-11-19。docs/22-web-relay.ipynb)の像。

## docs/

- `.env` — (秘密の入りうるファイル。中は読まない)
- `00-start.ipynb` — 1. 準備(この PC で一度だけ)
- `01-daily-check.ipynb` — 日々の確認と自己検査
- `02-deploy.ipynb` — 配備
- `03-backup.ipynb` — バックアップと復元
- `04-host-jobs-and-mail.ipynb` — ホストの定期処理とメール
- `05-containers.ipynb` — コンテナの更新と追加
- `06-emergency.ipynb` — もしものとき
- `07-map-qr.ipynb` — 地図の配信と QR
- `08-architecture.ipynb` — どう出来ているか —— 構造・設定・落とし穴・設計の約束
- `09-new-host.ipynb` — 新しいホストを作る・移す
- `10-security-review-2026-09-14.ipynb` — 診断の報告(2026-09-14)
- `11-getting-started.ipynb` — 新しく使う人へ —— 全体の地図と、最初の一歩
- `12-hardening-2026-09-15.ipynb` — 多層防御の底上げ —— 2026-09-15
- `13-local-env.ipynb` — ローカル環境(LAN の検証機)—— `KM_ENV=local`
- `14-domain-ito4.ipynb` — ito4.jp に統一する(2026-09-17)
- `15-staff-org.ipynb`
- `16-security-review-2026-09-25.ipynb` — 16. 診断の報告(2026-09-25)— Website
- `17-cloudflare.ipynb` — 17. Cloudflare に載せる(2026-10-06 の計画を 2026-11-08 に書き直し。**2026-11-08 に完了**: 配備・ネームサーバー・4 つの名前を橙・WAF の国のルールまで)
- `18-room-shape-research.ipynb` — 18. 写真から部屋の形を作る —— 調査の報告(2026-10-06。**実装しない**)
- `19-security-fixes-2026-10-06.ipynb` — 19. 診断(2026-10-05)の反映(2026-10-06)
- `20-indoor-positioning.ipynb` — 20. 現在地の測位の再構築(2026-10-06)
- `21-jinro.ipynb` — 21. 人狼ゲーム(`https://jinro.ito4.jp/`。段 16、2026-11-16〜)
- `22-web-relay.ipynb` — 22. Web 中継(`https://acsess.ito4.jp/`。段 17、2026-11-19〜)
- `file-map.drawio`
- `km_nb.py` — KosenMap の取扱説明書(docs/*.ipynb)から、手元の PowerShell 7 とホストのシェルを動かす道具。
- `logto-email-templates.json`
- `stage4-vm-mimic.sh` — docs/12 §7-4 段 4-1 用。
- `status.md` — 現況

## docs/map-fixes-2026-11-23/

- `01-名前の直し案.csv` — (大きいファイル)
- `02-届かない地点.csv`
- `03-英語の名前の直し案(読み・別名の取り込み用).csv`
- `04-設定の案.csv`
- `05-名前の直し案(再検証 #15).csv`
- `06-英語の名前の直し案(再検証 #24・#25。読み・別名の取り込み用).csv`

## docs/stage52/

- `english-names.csv`
- `README.md` — 段 52: 管理画面と Logto Console で直す所(2026-12-19)

## editor-src/

- `package-lock.json`
- `package.json`
- `vite.config.js` — Web Code Editor(https://ito4.jp/editor/)の組み立て。

## editor-src/public/

- `index.php` — Web Code Editor の殻(https://<ドメイン>/editor/。2026-11-08。段 10 で複数ファイル・プロジェクト・読み込みを足した)。

## editor-src/src/

- `i18n.js` — 画面の日英(2026-11-08)。
- `keybindings.js` — ショートカット(段 10。計画書 25「キーボード操作を拡張できる」。2026-11-08)。
- `main.js` — Web Code Editor の画面(2026-11-08。https://<ドメイン>/editor/)。
- `settings.js` — 設定の値(2026-11-08)。
- `storage.js` — 書いたものと設定を、この端末のブラウザ(localStorage)にだけ置く(2026-11-08)。
- `templates.js` — テンプレート(計画書 7 章の 19。2026-11-08)。

## editor-src/src/data/

- `css-more.js` — CSS のプロパティの日本語の説明の足し分(段 14-5。2026-11-14。**文はすべて自分で書いた**。MDN などの文は写していない)。
- `css.js` — CSS の日本語の用法(2026-11-08。**文はすべて自分で書いた**)。
- `html.js` — HTML の日本語の用法(2026-11-08。**文はすべて自分で書いた**。MDN などの文は写していない)。
- `js.js` — JavaScript の日本語の用法(2026-11-08。**文はすべて自分で書いた**)。
- `merge.js` — 標準のデータ(英語)に、日本語の説明と例を重ねる(2026-11-08)。
- `snippets.js` — 雛形(候補に出る「a — リンク」「for」など)の JSON と、サーバーに取り込んだ雛形の読み込み(段 14-4。2026-11-13)。

## editor-src/src/editor/

- `languages.js` — 補完と用法を Monaco に渡す(2026-11-08)。
- `monaco.js` — Monaco を、この画面に要る分だけ読む(2026-11-08)。

## editor-src/src/preview/

- `htmlBuilder.js` — HTML・CSS・JavaScript を 1 つの文書に組む(2026-11-08。計画書 5-3)。
- `preview.js` — プレビューの枠とのやり取り(2026-11-08。段 10 で複数ファイルにした)。
- `projectBuilder.js` — 複数ファイルのプロジェクトを、プレビュー用の 1 つの文書に組む(段 10。2026-11-08)。

## editor-src/src/project/

- `db.js` — プロジェクトをこの端末のブラウザ(IndexedDB `km-editor`)に置く(段 10。2026-11-08)。
- `import.js` — プロジェクトへ読み込む(段 10。計画書 24「インポート」。2026-11-08)。
- `migrate.js` — 段 9 の書きかけ(localStorage `km-editor-v1` の html・css・js)を、段 10 のプロジェクトへ移す(2026-11-08)。
- `model.js` — プロジェクトの形(段 10。2026-11-08)。
- `sync.js` — サインインした人のプロジェクトをサーバーへ同期する(段 10-B。2026-11-08。口は api/editor.php、規約は第8条の3)。
- `syncManager.js` — サーバーとの同期の進め方(段 11-4。2026-11-09)。

## editor-src/src/styles/

- `editor.css` — Web Code Editor の見た目(2026-11-08)。

## editor-src/src/ui/

- `dom.js` — 画面の部品を作る小さな道具(段 10)。
- `fileTree.js` — 左の「ファイル」の欄(段 10。計画書 21)。
- `tabs.js` — 開いたファイルのタブ(段 10。計画書 4-3「タブの追加と削除」)。

## guide/

- `visitor-guide.md` — 高専マップの使い方(来場者向け)

## guide-llm/

- `.gitignore` — 鍵が入る(秘密)。
- `bench-20261029-233651.json`
- `bench.py` — 模型を選ぶための測り(自宅 PC。2026-10-24、2026-10-25 に門番越しに直した)。
- `guide-llm.env` — (秘密の入りうるファイル。中は読まない)
- `guide-llm.env.example` — 案内チャットの LLM(自宅 PC)の設定の見本。
- `server.py` — 案内チャットの門番(自宅 PC。2026-10-24、利用者の企画書「模擬店案内・会場内ルート案内システム」)。
- `start-guide-llm.ps1` — 案内チャットの LLM を自宅 PC から出す(門番 server.py を起こし、Cloudflare Tunnel で https に出す)。

## jinro/

- `.gitignore`
- `evaluation-guide.md` — Werewolf Game Evaluation Guide — Round 3
- `status.md` — 人狼ゲーム プロジェクト status

## jinro/bin/

- `cpu-worker.php` — bin/cpu-worker.php — plays the CPU players (stage 16-8, 2026-11-16). Runs in the jinro-cpu container (compose), CLI only. php bin/cpu-worke…
- `install.php` — bin/install.php — fresh install: creates all tables + seed data (no admin account; see the end). Usage: php bin/install.php
- `migrate.php` — bin/migrate.php — applies pending files from sql/migrations/ in order. Usage: php bin/migrate.php [--from=9] --from=N For a database create…
- `simulate.php` — bin/simulate.php — smoke test of the game engine. php bin/simulate.php --pure Logic-only checks (no database needed) php bin/simulate.php P…

## jinro/config/

- `config.sample.php` — config/config.sample.php Copy this file to config/config.local.php and fill in the real values. config.local.php is git-ignored. Every key …

## jinro/public/

- `game_main.php` — — the game screen (participants / chat / info & actions)
- `healthz.php` — public/healthz.php — compose の healthcheck が見る(段 16-2、2026-11-16)。
- `index.php` — — top page: sign in with Logto (stage 16-6, 2026-11-16). The game's own username/password login and the guest IDs were removed (O…
- `logout.php` — — POST + CSRF. A GET shows a confirmation button. Stage 16-6: also signs out of Logto (shared PCs at school events), which then …
- `result.php` — — winner and every player's role

## jinro/public/admin/

- `chat-guard.php` — admin/chat-guard.php — the NG-word bot (stage 16-11, 2026-11-16): the admins' own NG words, what the bot did in this game. The built-in wor…
- `config.php` — admin/config.php — game settings, start recruitment, force end
- `cpu.php` — admin/cpu.php — CPU players (stage 16-8, 2026-11-16): the LLM state, add / remove CPUs while recruiting. The CPUs are played by bin/cpu-wor…
- `dashboard.php` — admin/dashboard.php
- `debug.php` — admin/debug.php — stage 16-17 (2026-11-17, the user: "毎回 1 時間やるのは無理なので、テストで簡易的に回せるように"). Admins only, POST only, CSRF checked. Two actions;…
- `rules-export.php` — admin/rules-export.php — the rules as a JSON file (stage 16-16, 2026-11-17). Admins only, GET only, writes nothing. The settings (not the d…
- `rules-import.php` — admin/rules-import.php — reading a rules file (stage 16-16, 2026-11-17). Admins only, POST only, CSRF. 1. the file (≤ 256 KB) → RulesBundle…
- `users.php` — admin/users.php — ban / unban / delete / force sign-out (the account comes back at the next Logto sign-in after delete)
- `watch-data.php` — admin/watch-data.php — the watch page's data (stage 16-14). GET only, admins only, reads only. It may move the phase on when its timer ran …
- `watch.php` — admin/watch.php — watching the game as a spectator (stage 16-14, 2026-11-17). Admins only. The spectator does not join the game (not counte…

## jinro/public/api/

- `action.php` — api/action.php — vote / attack / divine / guard / ghost guard / skip + stage 16-12: LOVER (menhera) / KILL (psychopath) / REVIVE (reviver) …
- `chat.php` — api/chat.php GET ?action=get_phrases → phrases this player may use now, the channels for free text, whether free text is on GET ?after=N → …
- `check_status.php` — api/check_status.php — polled by the lobby and the game screen. Also drives the game: if the current phase timer has expired, it advances t…
- `notes.php` — api/notes.php — my own marks / notes on the other players (stage 16-11). Shown to me only. GET → my notes in this game + the marks to choos…

## jinro/public/assets/css/

- `admin.css` — assets/css/admin.css
- `style.css` — assets/css/style.css

## jinro/public/assets/js/

- `admin.js` — assets/js/admin.js — the admin pages (stage 16-7, 2026-11-16: moved out of the pages; the CSP allows no inline script). - [data-confirm] bu…
- `game_loop.js` — assets/js/game_loop.js — polling, chat and actions for game_main.php
- `lobby.js` — assets/js/lobby.js — lobby/index.php: poll the server, update the timer, and reload only when the situation changes. Stage 16-7: moved out …
- `ui_enhancements.js` — assets/js/ui_enhancements.js
- `watch.js` — assets/js/watch.js — the admin's watch page (stage 16-14). Reads admin/watch-data.php every 2 s and draws it with textContent only (names a…

## jinro/public/auth/

- `callback.php` — auth/callback.php — Logto comes back here (stage 16-6, 2026-11-16). See src/LogtoAuth.php. nginx does not log the query of /auth/ (the code…
- `login.php` — auth/login.php — start signing in with Logto (stage 16-6, 2026-11-16). See src/LogtoAuth.php. ?switch=1 show Logto's sign-in screen even wh…

## jinro/public/lobby/

- `index.php` — lobby/index.php
- `join.php` — lobby/join.php — join (or leave) the recruiting game. HTML form POST from the lobby.

## jinro/sql/

- `schema.sql` — sql/schema.sql Complete schema for a FRESH install (equivalent to migrations 002..015). Run via: php bin/install.php (do not run on a datab…

## jinro/sql/migrations/

- `002_v2.sql` — update_schema_v2.sql 1. Alter users table 2. Create game_status table
- `003_v3.sql` — update_schema_v3.sql 1. Game State Table (Single record for the room) Initialize game state
- `004_v4.sql` — update_schema_v4.sql 1. Game Settings Table (Key-Value storage) Initialize default settings
- `005_v5.sql` — update_schema_v5.sql 1. Add UUID to users Note: We are adding a new column. Existing users need a UUID.
- `006_v6.sql` — update_schema_v6.sql 1. Single Session Support Add session_token to users to track the valid login session
- `007_v7.sql` — update_schema_v7.sql 1. Last Activity for Strict Session Lock 2. Game Settings - We might need to store more complex configs, but the key-v…
- `008_v8.sql` — update_schema_v8.sql Modify actions table to include 'SKIP' in action_type Note: Modifying ENUM can be tricky.
- `009_v9.sql` — update_schema_v9.sql
- `010_fixes.sql` — sql/migrations/010_fixes.sql Upgrade an existing v9 (XAMPP-era) database to the fixed version. Run-off vote support
- `011_logto.sql` — 011: sign-in with Logto (stage 16-6, 2026-11-16). A NEW table only (no ALTER): the DB user jinro_app has no ALTER/DROP privilege. One row p…
- `012_cpu.sql` — 012: CPU players driven by the local LLM (stage 16-8, 2026-11-16). NEW table only (no ALTER): the DB user jinro_app has no ALTER/DROP privi…
- `013_chat.sql` — 013: free-text chat, the NG-word bot, CPU memory, players' own notes, max players (stage 16-11, 2026-11-16). NEW tables only (no ALTER): th…
- `014_roles.sql` — 014: new roles (menhera, baker, tough guy, reviver, impostor, psychopath, guard observer, masons, fanatic, nekomata, mayor), starvation aft…
- `015_restraints.sql` — 015: the police (detention), the magician (sleep) and the child (tells one event of the night) (stage 16-13, 2026-11-17). NEW tables only (…
- `016_mason_phrase.sql` — 016: the masons' coming out as a fixed phrase (stage 16-17, 2026-11-17). The evaluation agent: the phrases had CO for the seer, the medium …

## jinro/src/

- `bootstrap.php` — src/bootstrap.php Every entry point (public/*.php, bin/*.php) requires this file first. It loads the config, sets up error handling, the se…
- `ChatMaster.php` — src/ChatMaster.php — chat: fixed phrases and free text (16-11), who may say what, who may read what, the NG-word bot's queue
- `CpuPlayer.php` — src/CpuPlayer.php — CPU players thinking with the local LLM (stage 16-8, 2026-11-16). Decided with the user (11-16): CPUs exist only while …
- `functions.php` — src/functions.php — shared helpers (loaded by bootstrap.php)
- `GameMaster.php` — src/GameMaster.php — game progression for the single room (game_state.id = 1) All phase transitions run inside withStateLock(): a transacti…
- `GameSettings.php` — src/GameSettings.php — the game settings admin/config.php sets, in one place (stage 16-16, 2026-11-17). admin/config.php and the rules impo…
- `LlmClient.php` — src/LlmClient.php — calls the home PC's LLM gatekeeper (guide-llm/server.py) for the CPU players (stage 16-8, 2026-11-16). Only bin/cpu-wor…
- `LogtoAuth.php` — src/LogtoAuth.php — sign-in with Logto (stage 16-6, 2026-11-16). The game has no password login of its own any more. Flow (OpenID Connect, …
- `NgFilter.php` — src/NgFilter.php — the NG-word bot's word list (stage 16-11, 2026-11-16). Decided with the user (11-16): in a game with CPUs the bot is alw…
- `PlayerNotes.php` — src/PlayerNotes.php — each player's own marks and notes on the others (stage 16-11, 2026-11-16). Decided with the user: a fixed mark (MARKS…
- `RoleManager.php` — src/RoleManager.php — assigns roles to the players in game_status
- `Roles.php` — src/Roles.php — every role's facts and the pure rules around them (stage 16-12, 2026-11-16). The user (11-16) gave the roles menhera (×2), …
- `RulesBundle.php` — src/RulesBundle.php — the rules as one JSON file: export / check / differences / apply (stage 16-16, 2026-11-17). Decided with the user (11…
- `Spectator.php` — src/Spectator.php — what an admin watching the game sees (stage 16-14, 2026-11-17). The user (11-17): "watching a game of LLMs only looks f…
- `SqlRunner.php` — src/SqlRunner.php — executes .sql files statement by statement (used by bin/*.php)

## nginx/

- `default.conf.template` — etc/nginx/templates/default.conf.template

## nginx/km/

- `allow-admin-home.local.conf.example` — 管理系ポートへ入れる「自分の固定 IP」。
- `allow-admin.conf` — 管理系ポート(8025 Mailpit)へ入れる送信元。
- `attack-log.conf` — 攻撃文の入った要求だけを書く(2026-12-05。map と log_format は km/attack-map.conf)。
- `attack-map.conf` — 攻撃文の入った要求の記録(2026-12-05、利用者「${jndi: などを入れる UA を Website で抽出できるように」)。
- `cloudflare-real-ip.conf` — Cloudflare の中継(橙の名前)越しでも、本当の送り元を $remote_addr にする(2026-11-08。docs/17 §2)。
- `gate-location.conf` — 管理系ポート(8025。2026-11-02 までは 8281 と 3002 も)で使う、Logto ログインのゲート。
- `hsts-enable.conf.example` — HSTS(HTTP Strict Transport Security)を有効にするための見本。
- `logto-otp-autocomplete.js` — Logto のサインイン画面の確認コード欄に autocomplete="one-time-code" を付ける(2026-10-12、利用者の希望)。
- `maintenance.conf` — メンテナンス中の画面(2026-10-21、利用者の指示)。
- `maintenance.html` — メンテナンス中 \| KosenMap
- `proxy-jinro.conf` — 人狼ゲーム(段 16-4、2026-11-16。jinro.<ドメイン>)へ渡す共通の設定。
- `proxy-relay.conf` — Web 中継(段 17、2026-11-19。acsess.<ドメイン>)へ渡す共通の設定。
- `proxy-web.conf` — 9443(Web アプリ)へ渡すときの共通設定。
- `taskmgr-allow.local.conf.example` — タスクマネージャー(/admin/taskmgr.php とそのデータの口)に入れる送り元(2026-10-05)。
- `walk-gone.html` — 学校の中を歩く \| 高専マップ案内
- `walk-headers.conf` — 学校の中を歩く 3D(walk.<ドメイン>。段 76、2026-12-26)のファイル全部に付ける見出し。

## scripts/

- `apk-push.ps1` — リリース版の APK 2 つを、GitHub の非公開リポジトリ(アプリの受け箱)へ送る(2026-10-09)。
- `app-map-config-set.php` — config/app-map.local.php を書き換える。
- `ar-blur-faces.ps1` — AR の撮影の zip(管理画面「AR の撮影」で落としたもの)を展開し、写った人の顔をぼかす(2026-10-06)。
- `ar-depth-cloud.py` — AR の撮影の深さから、部屋の点群(色付き)を作る(2026-10-09、利用者の発想「ARCore の深さから Blender で大体のモデルを作る」)。
- `ar-realityscan-prep.ps1` — AR の撮影(ぼかしたあとのフォルダ)から、RealityScan に読ませる位置のデータを作る(2026-10-08)。
- `backup-data.ps1` — 稼働中のホストから、移行と復旧に必要なデータ一式を取得してこの PC へ持ち帰る。
- `backup-keys.ps1` — バックアップを暗号化するための鍵を、この PC で1回だけ作る。
- `backup-lib.ps1`
- `backup-task-run.ps1` — タスクスケジューラから呼ぶ週次バックアップ。
- `bench-web.ps1` — この PC から本番の Web の応答を測り、ベンチマークの履歴に足す(2026-11-06)。
- `cert.ps1` — 本番の証明書に、足りない名前を足す(引数なしで動かすだけ)。
- `check-integrity.ps1` — 本番のファイルのハッシュを、PC に残した配備の控えと突き合わせる(改ざんの見張り。読むだけ)。
- `check-qr-port.ps1` — PHP の QR 実装(src/lib/qr.php)が、PowerShell 版(new-map-qr.ps1)と一致するか確かめる。
- `check-updates.sh` — コンテナの更新を調べ、変化があれば管理者へメールを送る。
- `deploy-to-host.ps1` — この作業ツリーの server/ を本番(ito4.jp)へ配備する。
- `desktop-local.ps1` — この PC の Docker Desktop(Hyper-V)で、本番と同じ一式を「検証するときだけ」起こす・止める(段 21。2026-11-24)。
- `file-map.ps1` — ファイルの一覧(FILE-INDEX.md)を作る。
- `host-apk-inbox.sh` — アプリの受け箱: GitHub の非公開リポジトリから新しい APK を取ってきて、web に検めさせる(2026-10-09)。
- `host-backup.sh` — ホストの上でバックアップを作り、**その場で暗号化する。
- `host-cert.sh` — Let's Encrypt の証明書を見る・更新する・新しく取る。
- `host-cloudflare-import.sh` — Cloudflare の分析(WAF で止めた記録・時間ごとの通信量)を取ってきて、web に DB へ入れさせる(2026-11-08)。
- `host-docker-prune.sh` — 使っていない Docker のイメージと、古いビルドのキャッシュを片付ける(2026-11-06、利用者の指示「自動で解放」)。
- `host-domain.sh` — ドメインを変える。
- `host-emergency.sh` — もしものときに、まず1本これを叩く。
- `host-geoblock.sh` — 国単位のアクセス拒否(2026-10-06。2026-10-05 の計画 C8、利用者の質問「ほぼリソース消費なしで拒否できるか」)。
- `host-image-scan.sh` — コンテナのイメージに既知の脆弱性(HIGH・CRITICAL)が無いかを Trivy で調べる(2026-11-06)。
- `host-integrity.sh` — 本番のファイルが**配備したときのまま**かを確かめる(改ざんの見張り。2026-11-20)。
- `host-jinro-db.sh` — 人狼ゲーム(段 16、2026-11-16)の DB を用意する。
- `host-local.sh` — ローカル環境(LAN の中の検証機)を .env の切り替えで立てる。
- `host-ops-user.sh` — km の降格(docs/12 §7-4 B)。
- `host-pma-window.sh` — phpMyAdmin は**ふだん止めておき、トンネル(デスクトップの「トンネル開通SSH.cmd」)が開いている間だけ**動かす (2026-11-07、利用者の指示「常時 OFF・起動はトンネル開通SSH.cmd・OFF にする条件は Chrome を終了したとき」。11-…
- `host-resource-alert.sh` — メモリ・スワップ・負荷が高いとき、コンテナがメモリ不足で止められたときにメールで知らせる(2026-10-05、利用者の指示)。
- `host-security-check.sh` — ホスト(Ubuntu)のセキュリティ状態を調べ、問題があれば管理者へメールを送る。
- `host-setup.ps1` — 配備後の後片付け(所有権・権限・コンテナ)をホストで実行する。
- `host-setup.sh` — 配備したあとの後片付けを1本で行う。
- `host-stats.sh` — ホストとコンテナごとの使用量を JSON にして置く(管理画面のタスクマネージャーが読む。2026-10-05)。
- `host-updates-setup.sh` — 更新の自動化をホストへ仕込む。
- `index.php`
- `java-home.ps1` — この PC の JDK の指し先(JAVA_HOME・PATH・Android の gradle.properties)を、入っている新しい JDK 21 に合わせる(2026-11-06)。
- `jinro-sim-testhost.ps1` — 検証機(既定 <IP>)で人狼の台本(jinro/bin/simulate.php)を 1 本で流す。
- `km-help.ps1` — スクリプトのオプションとその意味を出す(各スクリプトの -Help から呼ばれる)。
- `km-ssh.ps1` — 配備・バックアップ・復元の3スクリプトが共有する SSH の接続部分。
- `kowasu_shiken.py` — わざと壊す試験: 決まった 12 か所を 1 つずつ壊し、今ある試験が気づくかを見る。
- `local-disable.sh` — 検証機で、**外へ出る・本番の代わりに動いてしまう機能**を止める。
- `local-import-jinro.sh` — 人狼ゲームの DB(wolf_game)を、控えから機密を抜いて手元の環境へ入れる(段 21。2026-11-25)。
- `local-import.sh` — 控えの MariaDB のダンプを、**使い捨ての MariaDB(網なし・データはメモリの上)で抜いてから**検証機の DB へ入れる。
- `local-logto-seed.sh` — 検証機の空の Logto を本番の形に組む(src/scripts/local-logto-seed.php の包み)。
- `local-refresh.ps1` — 検証機の VM(既定 <IP>)を、本番の最新の控えから「機密なしのコピー」に入れ替える。
- `local-sanitize-jinro-check.sql` — local-sanitize-jinro.sql のあとに流す確かめ(段 21。2026-11-25)。
- `local-sanitize-jinro.sql` — 人狼ゲームの DB(wolf_game)の写しから機密を抜く(段 21。2026-11-25)。
- `local-sanitize.sh` — 検証機(機密なしのコピー)の MariaDB から、機密と個人の情報を抜いてダミーにする。
- `local-sanitize.tables` — 検証機(機密なしのコピー)へ持ち込む MariaDB の表の台帳。
- `logto-db-role.sql` — Logto の Postgres まわりの手当て(2026-09-15)。
- `map-source-build.js` — 色分けの画像(地図の正本)から、見せる見取り図(線画)と区画の種類の画像を作って置く(2026-12-07、段 34-1)。
- `map-source-build.ps1` — 色分けの画像(地図の正本)から、見せる見取り図(線画)と区画の種類の画像を作り、Website とアプリへ置く(2026-12-07、段 34-1)。
- `map-source-lib.js` — 色分けの画像(地図の正本)から、見せる見取り図(線画)と区画の種類の画像を作る純粋関数(2026-12-07、段 34-1)。
- `move-to-kosenproject.ps1` — Website・Test・3DGS を F:\KosenProject へ写し、元の場所に入口(ジャンクション)を残す。
- `new-map-qr.ps1` — 来場者アプリ用のアクセスコードQRを作る。
- `open-backup.ps1` — 暗号化されたバックアップを、この PC で開く。
- `perf-probe.js` — 地図の動きの重さを測る(2026-10-29、高専祭の振り返りのフェーズ 0 の 6「直す前の値を残す」)。
- `proj-passkey-sync.ps1` — 手元の鍵 KM_PROJ_PASSKEY(server/docs/.env)を、本番の /opt/kosenmap/.env へ写す(2026-11-07)。
- `proj-tasks.ps1` — プロジェクト状況(管理画面の「プロジェクト状況」・かんばん)を手元から読み書きする(2026-11-07)。
- `push-github-all.ps1` — GitHub の控え 3 つ(Android・Website・非公開の完全コピー)へ、手元の原本を写してから検査して push する。
- `register-backup-task.ps1` — backup-data.ps1 を、この PC のタスクスケジューラへ週1で登録する。
- `send-log.sh` — スクリプトの実行結果・ログをメールで送る。
- `ssh-backup-gate.sh` — 控え専用の SSH 鍵の門番。
- `ssh-host-alias.ps1` — ito4.jp を Cloudflare の中継(橙)にしても、この PC の SSH が本番へ届くようにする(~\.ssh\config に 1 つの段を足す)。
- `ssh-kick.sh` — SSH の接続を切る・接続元を BAN する(2026-09-25、利用者の指示)。
- `ssh-login-notify-setup.sh` — SSH ログインの知らせと、切る・BAN する道具をホストへ仕込む(2026-09-25)。
- `ssh-login-notify.sh` — SSH でログインがあったら、管理者(MAIL_ADMIN_TO)へメールで知らせる(2026-09-25、利用者の指示)。
- `street_view_3d_test.py` — street_view_3d.py の試験(2026-12-23、段階 2)。
- `street_view_3d.py` — 360 度動画から作った 3D(カメラの姿勢と点群)から、床と壁を見つけて見取り図に重ね、 ストリートビューの点(位置・向き・写真)を自動で作る(2026-12-23、段階 2・段 H。利用者「正面を撮影したら、 自動で床と壁などを認識して無編集ですぐ取り込めるようにしてほしい…
- `testhost-bootstrap.sh` — 利用者が入れた Ubuntu Server 24.04(検証機の VM)を、本番と同じ形の土台にする。
- `testhost-sync.ps1` — 検証機(既定 <IP>)を本番と同じにする: 手元のコードを配備(up)→ nginx を起こし直す(restart)→ 本番の控えからデータを移す。
- `testhost-windows.ps1` — 検証機の入れ物(<IP> の Windows)で、要らない機能・サービスを止める。
- `update-containers.ps1` — コンテナの更新(Node・PHP・Logto・DB など)を、番号を選んで順に進める。
- `walk-push.ps1` — 学校の中を歩く 3D(Unreal Engine の Wasm 版)を、本番の walk/ に置いて切り替える。

## scripts/tests/

- `test_ar_depth_cloud.py` — scripts/ar-depth-cloud.py の試験(numpy だけ。Blender は要らない)。

## src/

- `404.html` — ページが見つかりません \| 高専マップ案内
- `account.php` — アカウント設定(サインインした人なら誰でも使える公開ページ)。
- `api_bootstrap.php` — 公開の JSON API が受ける本文の上限(バイト)。
- `auto-route.js`
- `callback.php`
- `camera.php` — カメラの景色で今いる場所(段 20-C。2026-11-24。Beta「カメラの景色で今いる場所」。誰でも開ける公開ページ)。
- `composer.json`
- `contact.php` — お問い合わせ(誰でも使える公開ページ)。
- `faq.php` — よくある質問(誰でも見られる公開ページ)。
- `favicon.svg` — KosenMap のファビコン。
- `guest.php` — お試しの閲覧リンクの受け口(lib/map-guest.php。2026-09-30)。
- `healthz.php` — web の healthcheck だけが叩くページ(compose.yaml。2026-10-12)。
- `html-view.php` — HTML 展開サイトの**見せる側**(https://html.<本体>/)の入口 1 本(2026-11-05。仕組みは lib/html-host.php)。
- `html.php` — HTML 展開サイトの**道具のページ**(誰でも使える公開ページ。2026-11-05、利用者の指示。仕組みは lib/html-host.php)。
- `index.php` — KosenMap のホームページ(誰でも見られる公開マップ)。
- `logo-sign-in.svg` — ログイン画面(Logto)に出すサイトの名前(段 52)。
- `logto_config.example.php` — Copy outside version control as logto_config.local.php, or configure the equivalent environment variables on the PHP server.
- `logto_config.php` — (秘密の入りうるファイル。中は読まない)
- `logto_guard.php` — 運営スタッフ区分。
- `logto_me.php`
- `logto-client.php`
- `md.php` — Markdown の記事の入口(本体側。段 22。2026-11-25)。
- `notice.php` — お知らせのくわしいページ(誰でも見られる公開ページ。2026-10-24)。
- `posters.php` — ポスターの一覧(誰でも見られる公開ページ。2026-10-21、利用者の指示。lib/posters.php)。
- `privacy.php` — プライバシーポリシー(誰でも見られる公開ページ)。
- `qr.php` — QR のリンク集(誰でも見られる公開ページ。2026-10-24、利用者の指示)。
- `relay.php` — Web 中継の入口(段 17。2026-11-19。docs/22-web-relay.ipynb・lib/relay.php)。
- `share.php` — ファイル管理の共有リンクの受け口(lib/file-share.php。2026-10-05、利用者の指示)。
- `sign-in.php`
- `sign-out.php` — 「押せば出られる」画面。
- `street.php` — ストリートビューを 1 地点だけ見せるページ(2026-12-24、段 70。lib/street-one.php)。
- `terms.php` — 利用規約(誰でも見られる公開ページ)。
- `walk.php` — 学校の中をブラウザで歩く 3D の、限定リンクの入口(2026-12-26、段 76。lib/walk-link.php)。

## src/admin/

- `403.php`
- `404.php`
- `500.php`
- `apk-inbox.php` — アプリの受け箱(2026-10-09。lib/apk-inbox.php)。
- `ar-captures.php` — AR の撮影(2026-10-06、lib/ar-capture.php)。
- `backups.php` — バックアップ(2026-10-23、利用者の指示「サーバーでもバックアップデータを見れるように」)。
- `calendar.php`
- `charts.php`
- `dist-download.php` — 管理画面からだけ配る APK のダウンロード(2026-12-14、段 40。今は中継 VPN だけ)。
- `downloads.php`
- `editor-snippets.php` — エディタの雛形の取り込み(段 14-4。2026-11-13。中身は lib/editor-snippets.php)。
- `embed-sites.php` — 地図の埋め込み(段 15。2026-11-14。中身は lib/map-embed.php)。
- `event-setup.php` — イベントのセットアップ(2026-11-03、利用者の指示「イベントを設定するときのセットアップ画面 (例: 1. 会期の日付と開始時間、終了時間を設定してください。2. …)」)。
- `faq.php`
- `file-manager.php`
- `guest-links.php` — お試しの閲覧リンク(lib/map-guest.php。2026-09-30、利用者の指示)。
- `guide-chat.php` — 案内チャットの設定(2026-10-24、利用者の企画書「模擬店案内・会場内ルート案内システム」。中身は lib/guide-chat.php)。
- `index.php`
- `kanban.php`
- `legal.php`
- `login-keys.php` — ログイン API キー(2026-11-28、段 27-2b。lib/login-keys.php・api/login-key.php・アプリの LoginKeyAuth.kt)。
- `login.php`
- `mailbox.php`
- `map-areas.php` — 地図の色分け(2026-10-30、高専祭の振り返りのフェーズ 1 の 3。lib/area-paint.php)。
- `map-auto-paths.php` — 通路の網(2026-11-27、段 25-1。段 27-1 で公開の地図の経路に Release。lib/auto-paths.php・Main/auto-paths.js)。
- `map-check.php` — 地図データの点検(2026-11-23、地図の検証 52 件の直し・段 6。中身は lib/map-check.php)。
- `map-editor.php`
- `map-events.php` — イベントモードの管理。
- `map-floors.php` — 階と平面図(2026-10-21、利用者の指示「地図画像の差し替え、階や内部の地図の差し替え・追加・削除」。lib/map-floors.php)。
- `map-here-qr.php` — 現在地の QR(2026-10-30、高専祭の振り返りのフェーズ 3 の 6。lib/here-qr.php)。
- `map-publish.php` — この Website の地図を、アプリへ配る。
- `map-settings.php`
- `map-sync.php` — 管理アプリの書き出しを、この Website の地点と経路へ取り込む。
- `md-articles.php` — Markdown の記事(段 22。2026-11-25)。
- `monitor.php` — サービス監視は 2026-11-02 にタスクマネージャーの「サービス」へまとめた(利用者の指示)。
- `notices.php` — お知らせの編集(2026-10-24、利用者の指示「お知らせは今の管理画面に編集画面(詳細ページも)を足す。プレビュー機能があると尚良し」)。
- `panorama-embed.php` — ストリートビューの写真の特徴(段 20-C。2026-11-24。Beta「カメラの景色で今いる場所」)。
- `posters.php` — ポスター・広告(2026-10-21、利用者の指示。lib/posters.php)。
- `profile.php`
- `projects.php`
- `qr-links.php` — QR のリンク集の編集(2026-10-24、利用者の指示「qr.php に URL を並べて表示。管理画面で設定」。中身は lib/qr-links.php)。
- `ranking.php` — ランキングの「調べられた語」を選んで公開する・一覧から外す(2026-09-25、診断 W-45。2026-10-06 に承認制へ)。
- `relay.php` — Web 中継(段 17。2026-11-19。docs/22-web-relay.ipynb・lib/relay.php)の許可。
- `route-reports.php` — おかしい経路の報告(2026-12-10、段 36-1。利用者の指示「ルートがおかしいところを報告できるようにしてください」)。
- `schedule.php` — スケジュール(2026-10-23、利用者の指示「Website 側でスケジュール表を作成。それを元に、どのノードで何が開催されているか表記。 一般向けに表示するかはチェックマークで」。中身は lib/event-schedule.php)。
- `search-aliases.php` — 読み・別名(2026-10-30、高専祭の振り返りのフェーズ 4 の 1。lib/search-aliases.php)。
- `settings.php`
- `staff-nodes.php` — 教職員の地点(docs/15 段 G。2026-09-18)。
- `staff-requests.php` — 教職員の権限の申請(docs/15-staff-org.ipynb。2026-09-18)。
- `stalls.php` — 屋台(2026-10-30、高専祭の振り返りのフェーズ 5 の 2。中身は lib/stalls.php)。
- `street-view.php` — ストリートビューの点(2026-11-28、段 28-1。lib/street-view-points.php)。
- `suspended.php` — 停止されたアカウントに見せる画面。
- `table-data.php` — datetime-local の "2026-08-08T14:30" 形式を MySQL の "2026-08-08 14:30:00" へ。
- `tables.php` — 許可されている型の候補(UI からはこの固定リストだけを選ばせる。将来もっと細かい指定が 要るようになったら、ここへ選択肢を足すだけで lib/table-manage.php 側は変更不要)。
- `taskmgr.php` — タスクマネージャー(2026-10-05、利用者の指示)。
- `test-mode.php` — テスト用アカウント(展示の PC。2026-10-15、利用者の指示。lib/test-mode.php)。
- `timeline.php`
- `users.php`
- `visitors.php` — 訪問者と大まかな位置(2026-10-06。2026-10-05 の計画 B、利用者の指示「外国からのアクセスを確かめる」)。

## src/admin/_inc/

- `bootstrap.php` — 管理画面の共通ブートストラップ。
- `event-import.php`
- `event-setup-status.php` — イベントのセットアップ(admin/event-setup.php。2026-11-03)の 10 の手順と、それぞれの印。
- `floor-plan.php` — 見取り図に、線と点を重ねて出す部品(2026-12-27、段 77-2)。
- `guard.php` — 管理画面のアクセス制御。
- `release-line.php` — 地図の配信の「配った日から期限まで」の 1 本の線(2026-12-27。ダッシュボードで作り、段 77-3 で部品にした)。
- `todo.php` — ダッシュボードの「今やること」(2026-12-11、段 37-5 の A1。受け取った UI 改善案の「管理 A1」)。

## src/admin/_inc/partials/

- `app-tabs.php` — アプリまわりの 2 つの画面の頭(2026-12-18、段 45「アプリまわりの管理画面の統合」)。
- `edit-conflict.php`
- `event-import.php`
- `footer.php`
- `head.php` — 直接叩かれた場合は存在しないことにする。
- `header.php`
- `map-releases.php`
- `page-header.php`
- `poster-bulk.php` — ポスター・広告の一括の出す・止める(2026-11-03、利用者の指示)。
- `scripts.php`
- `sidebar.php`

## src/admin/api/

- `avatar.php` — プロフィール画像の配信。
- `bench.php` — ベンチマークの口(2026-11-06。タスクマネージャーの「ベンチマーク」。中身は lib/bench.php)。
- `cloudflare-data.php` — Cloudflare の分析(2026-11-08。lib/cloudflare-analytics.php)を訪問者の画面へ渡す。
- `file-download.php` — アップロードしたファイルの受け渡し。
- `floor-staging-image.php` — zip から読み込んだ、まだ階に当てていない画像(admin/map-floors.php の表の小さな画像。2026-10-21)。
- `gate.php` — 管理系ポート(8025 Mailpit)の入場判定。
- `health-check.php` — 死活監視の実疎通。
- `map-areas.php` — 地図の色分け(admin/map-areas.php。2026-10-30、lib/area-paint.php)。
- `map-edit.php` — 地図編集(admin/map-editor.php)の保存先。
- `panorama-embed.php` — ストリートビューの写真の埋め込み(段 20-C。2026-11-24。lib/panorama-embed.php・admin/panorama-embed.php)。
- `poster-image.php` — ポスターの画像(管理画面の一覧とプレビュー。2026-10-21)。
- `poster-import.php` — ポスター(広告)をまとめて取り込む口(admin/posters.php の「まとめて取り込む」。2026-10-21、lib/poster-import.php)。
- `poster-preview.php` — 「URL から」の画像のプレビュー(admin/posters.php。2026-10-21)。
- `street-view-import.php` — ストリートビューの点をまとめて取り込む(2026-12-23、段階 2。利用者「無編集ですぐ取り込めるように」)。
- `task-move.php` — kanban.php でカードをドラッグしたときに、レーン(status)と並び順を保存する。
- `taskmgr-data.php` — タスクマネージャーの数値(2026-10-05、利用者の指示)。
- `visit-log.php` — 訪問者の記録(2026-10-06。lib/visit-log.php)。
- `visitor-bans.php` — BAN の様子(2026-10-08、利用者の指示「BAN されているところやアクセスしてきた回数も表示」)。
- `visitor-geo.php` — 訪問者の位置を DB に残す・読む(2026-11-08。lib/visitor-geo.php)。

## src/admin/assets/css/

- `km-admin.css` — KosenMap Admin — 自前の追加スタイル **AdminLTE は無編集で使う**方針なので、本体の CSS には一切手を入れない。

## src/admin/assets/i18n/

- `en.js` — KosenMap Admin — English dictionary Keys must stay in sync with ja.js. `scratchpad/check-dicts.js` diffs the two key sets; a missing key fa…
- `ja.js` — KosenMap Admin — 日本語辞書 PHP に書かれている日本語が原文で、このファイルはそれと対になっています。

## src/admin/assets/js/

- `bench.js` — ベンチマーク(2026-11-06。タスクマネージャーの「ベンチマーク」タブ。口は ../api/bench.php、中身は lib/bench.php)。
- `i18n.js` — KosenMap Admin — 言語切り替え (日本語 / English) AdminLTE には一切手を入れず、adminlte.js の ColorMode と同じ流儀で実装する。
- `km-layout.js` — 管理画面の長いページと狭い画面の手当て(2026-12-19、段 53。調査の F012・F030・「説明の箱」)。
- `km-notice.js` — 管理画面のお知らせを ✗ で閉じる(2026-10-05、利用者の指示)。
- `map-areas.js` — 地図の色分け(admin/map-areas.php。2026-10-30)。
- `map-auto-paths.js` — 通路の網(admin/map-auto-paths.php。2026-11-27、段 25-1)。
- `map-editor.js` — KosenMap Admin — 地図編集 旧 Main/builder.js の後継。
- `map-file-unlock.js` — パスワード付きの地図のファイルを、**ブラウザの中だけで**開いてから上げる(2026-11-23、段 7-4。 利用者「アプリの地図を取り込むで、パスワードを付けたのが取り込めない」)。
- `map-floors.js` — 階と平面図(admin/map-floors.php。2026-10-21)の画面の動き。
- `map-sync-details.js` — 取り込みの下見「変わるところ(1 件ずつ)」を、階と文字で絞る(2026-12-04、段 29-3。admin/map-sync.php)。
- `menu-search.js` — KosenMap Admin — メニューの検索(Ctrl+K / ⌘K) 2026-12-11、段 37-5 の A2(受け取った UI 改善案の「管理 A2」)。
- `panorama-embed.js` — ストリートビューの写真の特徴を作る(段 20-C。2026-11-24。admin/panorama-embed.php が module として読む)。
- `poster-bulk.js` — ポスター・広告の一括の出す・止める(admin/_inc/partials/poster-bulk.php。2026-11-03)。
- `poster-import.js` — ポスター・広告(admin/posters.php)の「まとめて取り込む」(2026-10-21。lib/poster-import.php)。
- `posters.js` — ポスター・広告(admin/posters.php。2026-10-21)の画面の動き。
- `services.js` — KosenMap Admin — 監視対象サービスの定義とカード生成 エンドポイントはここ 1 箇所にまとめてある。
- `street-one.js` — 1 地点だけ見せるリンク(2026-12-24、段 70。admin/street-view.php)。
- `street-view-import.js` — ストリートビューの点をまとめて取り込む(2026-12-23、段階 2。admin/street-view.php の「まとめて取り込む」)。
- `street-view.js` — ストリートビューの点(2026-11-28、段 28-1。admin/street-view.php)。
- `taskmgr.js` — タスクマネージャー(2026-10-05、利用者の指示)。
- `visitors-attacks.js` — 訪問者の画面の「攻撃文の入った要求」(2026-12-05、利用者「${jndi: などを入れる UA の記録を Website で抽出できるように」)。
- `visitors-cloudflare.js` — 訪問者の画面の Cloudflare のカード(2026-11-08。admin/visitors.php)。
- `visitors-threats.js` — 訪問者の色分け(2026-10-08、利用者の指示)。
- `visitors-world.js` — 訪問者のページの世界地図のカード(2026-10-08、利用者の指示。admin/visitors.php)。
- `visitors.js` — 訪問者と大まかな位置(2026-10-06。admin/visitors.php)。

## src/api/

- `app-auto-paths.php` — アプリへ通路の網を配る(2026-11-28、段 27-2a。lib/app-auto-paths.php・アプリの AutoPathsClient.kt)。
- `app-avatar.php` — Android アプリ用のアカウント画像。
- `app-map.php` — Android アプリ(来場者版)への地図配信。
- `app-ranking.php` — ランキングの取得と記録。
- `app-schedule.php` — アプリの「予定」(2026-10-30、振り返りのフェーズ 5 の 1。Web の公開の地図の「スケジュール」と同じ中身)。
- `app-settings.php` — Android アプリの設定をアカウントへ預ける／取り戻す。
- `app-stats.php` — Android アプリのヘッダーに出す人数。
- `app-update.php` — アプリの更新の確認(2026-10-05、利用者の指示「自動アップデート」)。
- `ar-capture.php` — AR 実測の記録と画像(2026-10-06。中身は lib/ar-capture.php)。
- `area-paint.php` — 管理アプリが塗った「場所の色分け」の絵を受け取る口(2026-11-07、利用者の指示「場所の色分けの絵は Android アプリのものを持ってくる」)。
- `display-defaults.php` — アプリの表示調整の既定を配る口(2026-10-23、利用者の指示。中身は lib/display-defaults.php)。
- `download.php` — 配布物(Android アプリ)のダウンロード。
- `editor-snippets.php` — エディタの雛形(段 14-4。2026-11-13。中身は lib/editor-snippets.php)。
- `editor.php` — Web Code Editor のプロジェクトをサーバーに預かる口(段 10-B。2026-11-08。仕組みは lib/editor-projects.php、画面は editor-src/src/project/sync.js)。
- `embed-places.php` — 地図の地点・階を JSON で配る(段 15-7。2026-11-14。仕組みは lib/map-embed.php)。
- `floor-image.php` — 見取り図(階の平面図)を配る。
- `guide-chat.php` — 模擬店・会場内の案内チャット(2026-10-24、利用者の企画書。中身は lib/guide-chat.php)。
- `html-host.php` — HTML 展開サイトの道具のページ(html.php・Main/html-host.js)の口(2026-11-05。仕組みは lib/html-host.php)。
- `learning.php` — Wi-Fi の学習データと精度の評価(2026-10-06。中身は lib/learning-data.php)。
- `login-key.php` — ログイン API キーの口(2026-11-28、段 27-2b。lib/login-keys.php・アプリの LoginKeyAuth.kt)。
- `logto-webhook.php` — Logto の webhook の受け口。
- `map-backup.php` — 地図のノードのクラウドバックアップ(2026-10-06。中身は lib/map-backup.php)。
- `map-calibration.php` — 地図の北と距離の補正を配る口(2026-10-05、利用者の指示)。
- `map-data.php` — 地図データ(階・ノード・経路)を JSON で返す。
- `map-events.php` — Website のイベントを管理アプリへ渡す口(2026-10-23、利用者の指示「アプリのイベントを Web でも直す」。中身は lib/map-event-export.php)。
- `map-unlock.php` — 地図の occupant_name を解除するためのパスワード確認エンドポイント。
- `md-publish.php` — code/(Website 版 VS Code)から Markdown の記事を書く口(段 22-2。2026-11-25。記事は lib/md-articles.php、見せる側は lib/md-view.php)。
- `node-extras.php` — アプリの部屋の詳細に出す写真(ポスター)と「いいね」(2026-10-22。中身は lib/node-extras.php)。
- `panorama.php` — ストリートビューの写真(2026-10-06。中身は lib/panorama.php)。
- `positioning-params.php` — アプリの測位のパラメータを配る口(2026-10-06、利用者の指示)。
- `poster-event.php` — ポスター・広告の数を記録する(2026-10-21、利用者の指示「広告の表示回数とリンクを踏んだ人数を保存」。lib/posters.php)。
- `poster-image.php` — ポスターの画像(公開ページ。2026-10-21、lib/posters.php)。
- `poster-like.php` — ポスターの ♡(2026-10-23、利用者の指示。中身は lib/poster-likes.php)。
- `project-tasks.php` — プロジェクト状況(管理画面 admin/projects.php・kanban.php と同じ km_tasks)を読み書きする口(2026-11-07、利用者の指示)。
- `relay-ticket.php` — アプリから Web 中継へ入る札(段 39。2026-12-14。docs/22-web-relay.ipynb「アプリから入る」・lib/relay.php)。
- `release.php` — いま配っている版の印(2026-11-02。lib/release.php)。
- `route-report.php` — おかしい経路の報告を受ける口(2026-12-10、段 36-1)。
- `route-weights.php` — 経路の重みを配る口(2026-09-25、利用者の指示)。
- `session-state.php` — いまサインインしているか(2026-10-25、利用者の報告「posters.php からブラウザの戻るボタンで地図へ戻ると、 ログインが切れている(ログインボタンを押すとすぐ入れる)」)。
- `stall.php` — 屋台がメニューと混み具合を送る口(2026-10-30、振り返りのフェーズ 5 の 2。中身は lib/stalls.php)。
- `stalls.php` — 屋台の今の値(メニュー・混み具合)を読む口(2026-10-30、振り返りのフェーズ 5 の 2。中身は lib/stalls.php)。
- `test-events.php` — テスト用アカウントの操作の記録を受ける(2026-10-15。lib/test-mode.php)。
- `user-map-data.php` — 地図の履歴とブックマークの同期(2026-10-23。中身は lib/user-map-data.php)。
- `weather.php` — 一関の天気(2026-11-05。中身は lib/weather.php)。

## src/code/

- `index.php` — VS Code 型のエディタの殻(https://<ドメイン>/code/。段 11。2026-11-08)。
- `preview.php` — VS Code 型のエディタのプレビューの窓(https://<ドメイン>/code/preview.php?p=<プロジェクト>。段 11-3。2026-11-09)。

## src/config/

- `app-map.example.php` — Android アプリ(来場者版)へ配信する地図データの設定。
- `app-map.local.php` — (秘密の入りうるファイル。中は読まない)
- `db.example.php` — MariaDB 接続情報の見本。
- `db.local.php` — (秘密の入りうるファイル。中は読まない)
- `logto-m2m.example.php` — Logto Management API を叩くための m2m(machine-to-machine)アプリの資格情報の見本。
- `map-access.example.php` — 地図データの公開設定。
- `recaptcha.example.php` — 公開の問い合わせフォーム(src/contact.php)で使う reCAPTCHA の設定の見本。

## src/editor/

- `index.php` — Web Code Editor の殻(https://<ドメイン>/editor/。2026-11-08。段 10 で複数ファイル・プロジェクト・読み込みを足した)。

## src/embed/

- `index.php` — 別のサイトに埋め込む地図(段 15。2026-11-14。仕組みは lib/map-embed.php)。
- `v1.js` — 高専マップを自分のサイトに埋め込む(段 15。2026-11-14。https://<ドメイン>/embed/v1.js)。

## src/html-host/

- `bridge.html` — HTML 展開サイトのローカルの置き場(2026-11-05。lib/html-host.php の「置き場所は 3 つ」の 1)。
- `bridge.js` — HTML 展開サイトのローカルの置き場(2026-11-05。lib/html-host.php の「置き場所は 3 つ」の 1)。
- `editor-run.css` — Web Code Editor のプレビューを走らせる側(editor-run.html)。
- `editor-run.html` — Web Code Editor のプレビューを走らせる側(2026-11-08。https://html.<ドメイン>/editor-run.html)。
- `editor-run.js` — Web Code Editor のプレビューを走らせる側(2026-11-08。editor-run.html が読む)。
- `md-live.js` — Markdown の記事の画面を、書き換わったら描き直す(段 22-2。2026-11-25。html.<本体>/_md/live-2.js。前の名前 live-1.js でも同じものを返す)。
- `md-page.css` — Markdown の記事のページ(段 22。html.<本体>/md/<slug>/。lib/md-view.php が /_md/page.css として返す)。
- `sw.js` — HTML 展開サイトのローカルの置き場の Service Worker(2026-11-05。範囲は /l/。登録は bridge.js)。

## src/lib/

- `account-delete.php` — アカウントが消されたときの後片付け。
- `admin-log.php` — 管理操作の監査ログ。
- `admin-scopes.php` — 管理者の権限の名前(API リソースと scope)。
- `admin-session.php` — 本体(ito4.jp)のサインインのセッションで、書ける管理者かを確かめる**(段 22-2。2026-11-25)。
- `apk-inbox.php` — アプリ(APK)の受け箱(2026-10-09、利用者の指示「APK をいちいちアップロードするのが面倒。 一時ファイルにアップロード → 届いたらメール → その URL を開いてアップロード完了」)。
- `apk-version.php` — APK の中から版番号(versionCode)を読む(2026-10-06、診断の「情報」)。
- `app-auto-paths.php` — アプリへ配る通路の網(2026-11-28、段 27-2a。api/app-auto-paths.php・アプリの AutoPathsClient.kt / AutoRoute.kt)。
- `app-flow.php` — アプリまわりの管理画面の「流れ」の 1 行(2026-12-18、段 45)。
- `app-map-cache.php` — アプリへ配る地図の作り置き(2026-10-06。2026-10-05 の計画 E2「サーバーのメモリを減らす」)。
- `app-map-convert.php` — 管理アプリの地図(MapDataSnapshot)と、Website の `km_map_nodes` / `km_map_edges` を **両方向に**変換する。
- `app-map-publish.php` — DB の地図を、アプリへ配る形にして置く。
- `app-map-sync.php` — 管理アプリの書き出しを Website へ取り込む。
- `app-map.php` — Android アプリ(来場者版)向けの地図配信。
- `app-ranking.php` — ランキングの集計。
- `app-secret.php` — サーバーだけが知る鍵(HMAC 用)。
- `app-settings.php` — Android アプリの設定をアカウントへ紐付けて預かる。
- `ar-capture.php` — AR 実測の記録と画像の置き場(2026-10-06、利用者の指示「ARCore は画像を保存するようにする」 「学習データは基本的にサーバーに保存し、データをダウンロードしてクライアントだけで処理する」)。
- `area-paint.php` — 場所ごとの色分けした床の画像(2026-10-30、高専祭の振り返りのフェーズ 1 の 3)。
- `assets.php` — 公開ページ(index.php / faq.php)から読む自前の静的ファイルに、更新時刻を付ける。
- `auto-paths.php` — 見取り図から作った「通路の網」(2026-11-27、段 25-1。道ノードを使わない経路の試し・Beta)。
- `backup-notice.php` — バックアップの結果通知。
- `bench.php` — サーバーのベンチマーク(2026-11-06、利用者の指示「サーバーでベンチマークを測れるようにしたい」)。
- `building-floors.php` — 建物の階(2026-09-24、利用者の指示)。
- `cloudflare-analytics.php` — Cloudflare の分析を DB に取り込む(2026-11-08、利用者「GraphQL Analytics API は Free プラン OK。作ってください(管理画面の訪問者に紐づける)」)。
- `csp.php` — Content-Security-Policy。
- `csrf.php` — CSRF 対策のトークン。
- `db.php` — MariaDB への PDO 接続をここに集約する。
- `device-mark.php` — 端末(ブラウザ)の印。
- `display-defaults.php` — アプリの表示調整の既定を配る(2026-10-23、利用者の指示「Android で設定した表示調整の既定も配れるように」)。
- `distributables.php` — 配布物(Android アプリ)の差し替え。
- `edit-guard.php` — 2 人が同じものを同時に直したとき、先の人の直しを黙って消さない(2026-12-19、段 53。調査の F031)。
- `editor-projects.php` — Web Code Editor のプロジェクトをサーバーに預かる(段 10-B。2026-11-08、利用者の指示「サインインしてサーバーにも」)。
- `editor-snippets.default.json`
- `editor-snippets.php` — エディタの雛形(/editor/ と /code/ の候補に出る「a — リンク」「for」など)を JSON で取り込む(段 14-4。2026-11-13)。
- `english-names.php` — 英語の名前(2026-10-30、高専祭の振り返りのフェーズ 6 の 1)。
- `event-schedule.php` — 企画のスケジュール(2026-10-23、利用者の指示「Website 側でスケジュール表を作成。それを元に、どのノードで何が開催されているか表記。 一般向けに表示するかはチェックマークで」)。
- `events.php` — カレンダーの予定(admin/calendar.php)。
- `faq.php` — よくある質問(admin/faq.php で編集し、公開ページ /faq.php にも出す)。
- `file-share.php` — ファイル管理の共有リンク(2026-10-05、利用者の指示)。
- `floor-webp.php` — 床の画像を WebP にして配る(2026-10-30、振り返りのフェーズ 2 の 5「軽くする」)。
- `forms.php` — 問い合わせフォームの投稿(admin/forms.php が保存し、admin/mailbox.php が読む)。
- `guide-chat.php` — 模擬店・会場内の案内チャット(2026-10-24、利用者の企画書「模擬店案内・会場内ルート案内システム」)。
- `guide-distance.php` — 案内チャットの「近い順」(2026-10-30、高専祭の振り返りのフェーズ 4 の 4)。
- `here-qr.php` — 校内に貼る「現在地の QR」(2026-10-30、高専祭の振り返りのフェーズ 3 の 6)。
- `html-host.php` — HTML 展開サイト(2026-11-05、利用者の指示)。
- `html-share-view.php` — HTML 展開サイトの**共有リンク**(https://share.<本体>/<32 字>/)の入口(2026-11-05、利用者の指示)。
- `image-scan.php` — コンテナのイメージの検査結果を読む(2026-11-06。タスクマネージャーの「イメージの検査」)。
- `image-thumb.php` — 画像の縮小版(2026-10-30、振り返りのフェーズ 2 の 5「ポスターは縮小画像を使う」)。
- `learning-backup.php` — Wi-Fi の学習データを**消す前の控え**(2026-10-23、利用者の指示「Wi-Fi データは初期化する。サーバーでもバックアップデータを見れるように」)。
- `learning-data.php` — Wi-Fi の学習データと精度の評価の置き場(2026-10-06、利用者の指示「学習データは基本的にサーバーに保存し、 データをダウンロードしてクライアントだけで処理する」)。
- `legal-db.php` — 利用規約とプライバシーポリシーへ**足す章**。
- `legal-page.php` — 利用規約・プライバシーポリシーの**ページの外枠**。
- `legal.php` — 利用規約とプライバシーポリシーの本文。
- `log-notice.php` — スクリプトの実行結果・ログをメールで送るための文面。
- `login-keys.php` — ログイン API キー(2026-11-28、段 27-2b。利用者の指示「ログイン API キーを作成して、管理画面で登録したロールで Logto なしでログインできるように。 ON-OFF できるかつ、生体認証必須に」)。
- `logto-account.php` — Logto Account API —— **利用者が自分のアカウントを直す**ための口。
- `logto-management.php` — Logto Management API クライアント(ユーザー一覧の取得に使う)。
- `logto-sdk-client.php` — トークンの中身を base64url として読む**(2026-09-17)。
- `logto-webhook.php` — Logto の webhook を受ける側の判定。
- `mailer.php` — メール送信。
- `map-access.php` — 地図データ公開設定の読み書き。
- `map-backup.php` — 地図のノードのクラウドバックアップ(2026-10-06。2026-10-05 の計画 D1、利用者の指示「バックアップ先は自鯖」)。
- `map-calibration.php` — 地図の北と距離の補正(2026-10-05、利用者の指示)。
- `map-check.php` — 地図データの点検(2026-11-23、地図の検証 52 件の直し・段 6)。
- `map-data.php` — 地図データ(階・ノード・経路)の取得。
- `map-doors.php` — 扉の一覧(2026-12-06、段 33-2)。
- `map-edit-history.php` — 地図編集の「元に戻す / やり直す」(2026-12-18、段 44)。
- `map-edit.php` — 地図データ(km_map_nodes / km_map_edges)の編集。
- `map-embed.php` — 地図を別のサイトに埋め込む(段 15。2026-11-14)。
- `map-event-export.php` — Website のイベントを、管理アプリのイベント(MapEvent)の形で渡す(2026-10-23、利用者の指示「アプリのイベントを Web でも直す」)。
- `map-event-import.php` — 管理アプリで作ったイベントを Website へ取り込む(2026-10-14、利用者の指示)。
- `map-events.php` — イベントモード —— 地図への一時的な重ね合わせ。
- `map-floors.php` — 階と平面図の管理(2026-10-21、利用者の指示「地図画像の差し替え、階や内部の地図の差し替え・追加・削除」)。
- `map-guest.php` — お試しの閲覧リンク(2026-09-30、利用者の指示)。
- `map-layers.php` — 地図のレイヤー(航空写真・詳細図)と、ストリートビューの試し(2026-12-24、段 68。Beta)。
- `map-node-area.php` — 区画の色分けを手で決める(2026-10-23、利用者の指示「部屋の色分けは手動でもできるように」)。
- `map-node-display.php` — 地点ごとの表示の設定(2026-11-23、地図の検証の続き・段 7。利用者の指示)。
- `map-node-projects.php` — 企画の番号(2026-10-23、利用者の指示「Android 側で番号を振り分け、その番号でポスターなどを決める。 Android 側で番号のみ設定、Website 側で番号を元にポスターの位置を決定。1 つのノードに複数入る」)。
- `map-node-stairs.php` — 階段の上り口・下り口の向き(2026-10-22、利用者の指摘「階段に矢印。どっち側に行くのか、上行き下行きの文字も」)。
- `map-rate-limit.php` — 合言葉の解除試行に対するレート制限(総当たり対策)。
- `map-switches.php` — 地図を開いたときに出すもののスイッチ(2026-10-24、利用者の指示「イベント時のチュートリアルを削除。お知らせ削除」→ 「両方とも機能ごと ON/OFF で」)。
- `md-articles.php` — Markdown の記事(段 22。2026-11-25)。
- `md-render-alert.php` — コールアウトの描き分け(段 22。lib/md-render.php の km_md_render だけが、commonmark を読んだあとに読む)。
- `md-render.php` — Markdown の記事を HTML にする(段 22。2026-11-25。見せるのは html.<本体>/md/<slug>/ = lib/md-view.php)。
- `md-view.php` — Markdown の記事の**見せる側**(段 22。2026-11-25)。
- `node-extras.php` — アプリの部屋の詳細に出す写真(ポスター)と「いいね」(2026-10-22、利用者の指示「部屋をタップすると写真やレビュー」→ 決定「写真といいね」)。
- `node-visibility.php` — 教員室・研究室の地点と、先生の名前・備考を**誰に出すか**(2026-10-22、利用者の指示「ノード表示の権限チェックを厳格化」)。
- `notices.php` — 来場者へのお知らせ(2026-10-24、利用者の指示)。
- `occupant-policy.php` — 教職員の氏名は、サーバーに置かない**(2026-12-25、段 72。利用者「サイバー攻撃されたときにどうしようもないので」)。
- `opcache.php` — PHP が書き換えた設定ファイル(config/*.local.php)を、OPcache にすぐ読み直させる(2026-10-06、診断の「情報」)。
- `panorama-embed.php` — ストリートビューの写真の埋め込み(段 20-C。2026-11-24。Beta「カメラの景色で今いる場所」)。
- `panorama.php` — ストリートビューの写真(2026-10-06。2026-10-05 の計画 D2、利用者の指示「画像の保存場所は自鯖」)。
- `positioning-params.php` — アプリの測位のパラメータ(2026-10-06、利用者の指示「各パラメータは編集(確認必要)+表示」・測位の再構築)。
- `poster-archive.php` — 会期のあとの片付け: ポスター・広告を**控え(zip)へ移してから消す**(2026-11-03、利用者の指示 「会期が終了したら、ポスター(画像も)をバックアップに移して消してください」)。
- `poster-import.php` — ポスター(広告)をまとめて取り込む(2026-10-21、利用者の指示)。
- `poster-likes.php` — ポスターの ♡(いいね。2026-10-23、利用者の指示「ポスターに ♡ を付けられるように」)。
- `posters.php` — ポスター(広告)と、地点の URL(2026-10-21、利用者の指示)。
- `privacy-retention.php` — IP アドレスを含む記録の保存期限(2026-09-25、診断 W-49)。
- `profile.php` — 利用者ごとのプロフィール画像(admin/profile.php でアップロードする)。
- `proj-passkey.php` — 手元の道具の鍵 `KM_PROJ_PASSKEY`(2026-11-07、利用者の指示)。
- `qr-links.php` — QR のリンク集(2026-10-24、利用者の指示「https://ito4.jp/qr.php の QR を作った。このページに URL を並べて表示。管理画面で設定」)。
- `qr.php` — QR の符号化(バイトモード、型1〜10)。
- `raster-image.php` — 画像の中身を確かめる(2026-10-21。ポスター lib/posters.php と階の画像 lib/map-floors.php が使う)。
- `recaptcha.php` — reCAPTCHA v2(「私はロボットではありません」)の検証。
- `relay.php` — Web 中継(段 17。2026-11-19。docs/22-web-relay.ipynb)の PHP 側。
- `release.php` — いま配っている版の印(2026-11-02、利用者の指示「デプロイ前のページを開いていた人に、更新を促す」)。
- `route-reports.php` — おかしい経路の報告(2026-12-10、段 36-1。利用者の指示「ルートがおかしいところを報告できるようにしてください」・ 決め「新しい表と管理画面」)。
- `route-weights.php` — 経路の重みを**一般の既定として配る**(2026-09-25、利用者の指示)。
- `search-alias-csv.php` — 読み・別名と英語の名前を CSV でまとめて書き出す・取り込む(2026-11-07、plan.md 段 2-1「まとめて取り込む口が無ければ足す」)。
- `search-aliases.php` — 読み・別名(2026-10-30、高専祭の振り返りのフェーズ 4 の 1)。
- `security-audit.php` — 脆弱性が出たら知らせる(2026-10-30、高専祭の振り返りのフェーズ 6 の 2)。
- `security-notice.php` — ホスト(Ubuntu)側のセキュリティ通知。
- `session.php` — PHP セッションの開始。
- `settings.php` — 管理画面から変えられる小さな設定の置き場。
- `site.php` — このサイトが外からどう見えているか(ホスト名・スキーム・ポート)の**単一の出所**。
- `staff-nodes.php` — 教職員による地点の編集(docs/15 段 G。2026-09-18)。
- `staff-org.php` — 教職員の権限(Logto の組織と組織ロール)。
- `stalls.php` — 屋台がつなぐ API(メニュー・混み具合。2026-10-30、高専祭の振り返りのフェーズ 5 の 2)。
- `street-one.php` — ストリートビューを 1 地点だけ、パスワードなしで見せるリンク(2026-12-24、段 70。 利用者「見せたい人がいるので、パスワードなしでアクセスできるように。1 地点だけ見せます」)。
- `street-view-access.php` — ストリートビューを見てよい人か**(2026-12-25、段 72。利用者「ストリートビューは共有しない限り管理者限定公開で」)。
- `street-view-points.php` — ストリートビューの点(2026-11-28、段 28-1)。
- `table-manage.php` — 汎用テーブル管理機能(admin/tables.php, admin/table-data.php)向けのライブラリ。
- `tasks.php` — projects.php(進捗表)と kanban.php(ボード)が共有するタスク。
- `test-mode.php` — テスト用アカウント(展示の PC。2026-10-15、利用者の指示)。
- `update-notice.php` — コンテナの更新通知。
- `uploads.php` — ファイルのアップロード(admin/file-manager.php)。
- `user-error.php` — 利用者に見せてよい例外と、見せてはいけない例外を分ける。
- `user-map-data.php` — 地図の履歴とブックマーク(2026-10-23、利用者の指示「両方(Android と Web)に履歴とブックマークを追加」 「端末の中だけで、ログインしているなら同期。規約・プライバシーポリシーの追記」)。
- `user-stats.php` — Android アプリのヘッダーに出す利用者の人数。
- `visit-log.php` — 訪問者の記録(2026-10-06。2026-10-05 の計画 B、利用者の指示「外国からのアクセスを確かめる」)。
- `visitor-geo.php` — 訪問者の位置(国・地域・都市・ASN・ISP)を DB に残す(2026-11-08)。
- `walk-link.php` — 学校の中をブラウザで歩く 3D(Unreal Engine の Wasm 版)を、限定リンクで見せる(2026-12-26、段 76。 利用者「限定リンクで公開します」「写真なしだけで、walk.ito4.jp でお願いします」)。
- `weather-telops.php` — 気象庁の天気予報の「天気の番号(テロップ番号)」の表(2026-11-05)。
- `weather.php` — 一関の天気(2026-11-05、利用者の指示「一関の天気を取得して、天候に関係する項目に自動でチェックを付ける」)。
- `zip-read.php` — zip の中身を取り出す(2026-10-21。階の画像をまとめて差し替える admin/map-floors.php が使う)。

## src/Main/

- `app-ui.js` — 「検索・経路案内の画面をアプリと同じにする」(2026-12-10 に Beta で足した。段 36-3。利用者の指示「検索や、ルート案内など全ての UI を Android 側に統一してください。Beta で」。 決め: Web だけ)。
- `app.js`
- `area-pick.js` — 塗った区画を押して地点を選ぶ(2026-12-10、段 36-2。利用者「Website側で、色を塗ったところを選択するとノードを選択できるように」)。
- `area-segmentation.js` — 場所ごとの色分け(2026-10-30、高専祭の振り返りのフェーズ 1 の 3)。
- `auto-paths.js` — 通路の網を見取り図から作る(2026-11-27、段 25-1。道ノードを使わない経路。段 27-1 で公開の地図の経路に Release)。
- `auto-route.js` — 見取り図から作った通路の網で経路を探すためのグラフ(2026-11-27、段 25-2 で Beta・段 27-1 で Release)。
- `back-refresh.js` — 戻るボタンで戻った地図のサインインの状態を確かめる(2026-10-25、利用者の報告「posters.php からブラウザの戻るボタンで 地図へ戻ると、ログインが切れている(ログインボタンを押すとすぐ入れる)」)。
- `camera-locate.js` — カメラの景色で今いる場所(段 20-C。2026-11-24。公開の /camera.php が module として読む)。
- `camera-match.js` — カメラの景色で今いる場所(段 20-C。2026-11-24)の計算。
- `camera.css` — カメラの景色で今いる場所(/camera.php。段 20-C。2026-11-24)の見た目。
- `cursor-map.svg` — 地図の上のカーソル(2026-10-29、高専祭の振り返り「背景が白でカーソルが見えない」)。
- `dijkstra.js` — ダイクストラ法を用いた最短経路計算アルゴリズム
- `document.css` — 「縦に読む文書」のページ共通の見た目。
- `embed.css` — 別のサイトに埋め込む地図(段 15。embed/index.php・Main/embed.js)。
- `embed.js` — 別のサイトに埋め込む地図を描く(段 15。2026-11-14。入口は embed/index.php、仕組みは lib/map-embed.php)。
- `entry.js` — 最初の画面(2026-10-30、高専祭の振り返りのフェーズ 3 の 1。利用者の答え「最初の画面で選ばせる」)。
- `event-schedule.js` — 企画のスケジュールの一覧(2026-10-23、利用者の指示「スケジュール表を作成。それを元に、どのノードで何が開催されているか表記」)。
- `guide-chat.js` — 案内チャット(2026-10-24、利用者の企画書「模擬店案内・会場内ルート案内システム」)。
- `html-host.js` — HTML 展開サイトの道具のページ(/html.php)の動き(2026-11-05、利用者の指示。仕組みは lib/html-host.php)。
- `html-zip.js` — HTML 展開サイトの道具のページ(/html.php)で、ZIP を読む・作る(2026-11-05、利用者の指示)。
- `i18n.js` — 公開ページの英語(2026-10-30、高専祭の振り返りのフェーズ 6 の 1)。
- `icons.js` — アイコン(段 42。2026-12-17)。
- `icons.svg` — 公開の地図・公開ページのアイコン(段 42。2026-12-17)。
- `km-sheet.js` — 左から出る引き出し(2026-10-23、利用者の指示「Google マップのように、場所の詳細は左から」)。
- `label-layout.js` — 地図の名前の札をどこに置くか。
- `map-layers.js` — 地図のレイヤー(航空写真・詳細図・模式図)と、ストリートビューの試し(2026-12-24、段 68。Beta)。
- `map-menu.js` — 地図のメニュー(段 43。2026-12-17)。
- `map-style.js` — 地図の見た目。
- `map-tuning.js` — 表示調整。
- `nearby.js` — 近くの場所(段 43。2026-12-17)。
- `panel.js` — 「ダウンロード・設定」パネルの開閉と、教職員氏名の解除フォームだけを担当する。
- `panorama-viewer.js` — ストリートビュー(360°)の写真を見る(2026-11-07、段 6。利用者の答え「見せ方は B: WebGL」「撮りそろうまで管理者だけ」)。
- `panorama.css` — ストリートビュー(360°)の写真を見る画面の見た目(Main/panorama-viewer.js)。
- `poster-stats.js` — ポスター・広告の数を送る(2026-10-21、利用者の指示「広告の表示回数とリンクを踏んだ人数を保存」)。
- `posters-page.js` — ポスターの一覧のページ(/posters.php)で、画像を押したら**大きく見る幕**を開く(2026-10-22、利用者の指示 「押して飛ばすより、押して拡大してから飛ぶほうがいい」)。
- `relay-start.css` — Web 中継の入口(relay.php。段 17。2026-11-19)
- `relay-start.js` — Web 中継の入口(relay.php。段 17。2026-11-19)。
- `release-watch.js` — 新しい版を配備したら「ページを更新してください」と出す(2026-11-02、利用者の指示)。
- `room-memo.js` — 場所の自分のメモ(2026-11-24、段 20。Beta「場所に自分のメモを書く(この端末の中だけ)」。利用者の答え「端末の中だけ」)。
- `route-debug-core.js` — 経路のデバッグ「位置ノードを全て繋ぐ」の計算(2026-12-10、段 36-1。利用者の指示 「デバッグで、位置ノードを全て繋ぐ を追加してください。また、ルートがおかしいところを報告できるようにしてください」)。
- `route-debug-solver.js` — 経路のデバッグ「位置ノードを全て繋ぐ」を速くする(2026-12-10、段 36-1 の割り込み。利用者の指示「1 つの出発点から全部の行き先を 1 回で求める」)。
- `route-debug-worker.js` — 経路のデバッグ「位置ノードを全て繋ぐ」の Worker(2026-12-10、段 36-1 の割り込み。利用者の指示「Web Worker で並行にする」)。
- `route-debug.js` — 経路のデバッグ「位置ノードを全て繋ぐ」と、おかしい経路の報告(2026-12-10、段 36-1。利用者の指示 「デバッグで、位置ノードを全て繋ぐ を追加してください。また、ルートがおかしいところを報告できるようにしてください」)。
- `route-view.js` — 経路の見せ方の計算(2026-10-24、利用者の指示)。
- `schedule-grid.js` — 予定の「会場 × 時間」の表の並べ方(2026-10-30、高専祭の振り返りのフェーズ 5 の 1。配布資料と同じ形)。
- `search-rank.js` — 場所の検索の一致率(2026-10-23、利用者の指示「場所を検索したときに一致率順に項目を上げて。Google マップのような動き」)。
- `stalls.js` — 屋台のメニューと混み具合(2026-10-30、高専祭の振り返りのフェーズ 5 の 2。lib/stalls.php)。
- `street-one.js` — ストリートビューを 1 地点だけ見せるページ(street.php)の動き(2026-12-24、段 70)。
- `styles.css` — 配色・角丸・文字の尺度 ======== **アプリと同じ値を使う**(2026-09-03、利用者の指示)。
- `test-mode.js` — 操作の記録(lib/test-mode.php)。
- `top-bar.js` — 全画面と横画面の上の帯(2026-10-30、振り返りのフェーズ 2 の 4。アプリの TopBarController.kt と同じ動き)。
- `tutorial-end.js` — チュートリアルが終わったとき(2026-10-21、利用者の指示)。
- `tutorial.js` — 初回の操作案内(2026-10-15、利用者の指示「ここを押して出発点を決めてください、と矢印かハイライトで」)。
- `unlock.js` — パスワード解除フォームを組み立てる。
- `user-history.js` — 地図の履歴とブックマーク(2026-10-23、利用者の指示「両方に履歴とブックマーク」「端末の中だけで、ログインしているなら同期」 「アプリ、または Website でルート履歴が残っている場合には確認画面を出す」)。
- `weather.js` — 一関の天気(2026-11-05、利用者の指示「一関の天気を取得して、天候に関係する項目に自動でチェックを付ける」)。
- `welcome.js` — 「はじめに」(index.php の #km-welcome)の開け閉て。

## src/Main/Picture/layers/

- `2-center.detail.svg`
- `2-hall1.detail.svg`
- `2-hall3.detail.svg`
- `3-center.detail.svg`
- `3-hall1.detail.svg`
- `3-hall4.detail.svg`
- `layers.json`
- `street.json`

## src/scripts/

- `apk-inbox.php` — アプリの受け箱に、ホストが GitHub から取ってきた届けを入れる(2026-10-09。lib/apk-inbox.php)。
- `bench-record.php` — 外(この PC)から測った応答をベンチマークの履歴に足す(2026-11-06。scripts/bench-web.ps1 が ssh 越しに呼ぶ)。
- `bench-worker.php` — ベンチマークの並列の段の 1 本(2026-11-06。lib/bench.php の km_bench_parallel が proc_open で同時に起こす)。
- `bench.php` — ベンチマークを CLI で回す(2026-11-06。中身は lib/bench.php、画面はタスクマネージャーの「ベンチマーク」)。
- `check.php` — 自己検査の入口。
- `cloudflare-import.php` — Cloudflare の分析の取り込み(2026-11-08。lib/cloudflare-analytics.php)。
- `create-rate-limit-table.sql` — 合言葉の解除試行を記録するテーブル(lib/map-rate-limit.php)。
- `csp-style-hash.php` — AdminLTE が**実行時に差し込む `<style>`** の中身から、CSP 用の SHA-256 を求める CLI。
- `fix-admin-log-deleted-actor.sql` — 既に残ってしまった「消えた人の名前」を落とす(2026-09-03) ## なぜ
- `guards.test.php` — 認証とリンクの守りが、**本当に断るか**を試す(2026-12-26。scripts/kowasu_shiken.py の「わざと壊す試験」で見逃した所)。
- `local-dummy-files.php` — 検証機の uploads/ に、DB が指しているのに無いファイルの**ダミー**を作る。
- `local-logto-seed.php` — 検証機の空の Logto に、本番と同じ形(アプリ・API リソース・ロール・組織・webhook・メール)とダミーの利用者を作る。
- `logto-account-center.php` — Logto の「アカウント設定(Account API)」の状態を見て、**退会の案内先だけ**を直す。
- `logto-api-resource.php` — Logto の API リソース(= アクセストークンの audience)を**別の識別子へ移す。
- `logto-domain.php` — ドメインを変えたあと、Logto に登録してある**戻り先の URL** を新しい名前へ書き換える。
- `logto-email-templates.php` — Logto のメール(SMTP のコネクタ)のテンプレートを、正本 `docs/logto-email-templates.json` に合わせる(2026-11-07)。
- `make-floor-webp.php` — 組み込みの床の画像(Main/Picture の PNG)の横に、可逆の WebP の写しを作る(2026-10-30。lib/floor-webp.php)。
- `migrate-admin-log-user-agent.sql` — km_admin_log に user_agent を足す(2026-09-03) ## なぜ
- `migrate-map-app-schema.sql` — 地図の正本を Website へ移す(2026-09-03) ## なぜ
- `migrate-node-title-subtitle.sql` — km_map_nodes を title / subtitle に分ける(2026-09-03) ## なぜ
- `notify-backup.php` — バックアップの結果メールを1通送る。
- `notify-log.php` — スクリプトの実行結果・ログをメールで1通送る。
- `notify-security.php` — ホストのセキュリティ通知メールを1通送る。
- `notify-update.php` — 更新の通知メールを1通送る。
- `occupant-erase.php` — サーバーに残っている教職員の氏名をすべて消す(2026-12-25、段 72。lib/occupant-policy.php)。
- `reset-app-ranking.php` — ランキングの集計を消す。
- `security-audit.php` — 脆弱性を調べて 1 行ずつ出す(2026-10-30、振り返りのフェーズ 6 の 2。決まりは lib/security-audit.php)。
- `seed-building-floors.php` — 建物の階を `km_map_floors` に用意する(2026-09-24)。

## src/scripts/fixtures/

- `md-sample.md` — 学内3DGS 活動記録

## src/scripts/fixtures/weather/

- `amedas-latest_time.txt`
- `amedas-point-33911.json`
- `forecast-030000.json`

## src/scripts/js/

- `area-pick.test.js` — `Main/area-pick.js` の検査(2026-12-10、段 36-2。塗った区画を押して地点を選ぶ)。
- `area-segmentation.test.js` — `Main/area-segmentation.js` の検査(2026-10-30)。
- `auto-paths.test.js` — `Main/auto-paths.js` の検査(2026-11-27、段 25-1。見取り図から通路の網を作る)。
- `auto-route.test.js` — `Main/auto-route.js` の検査(2026-11-27、段 25-2。Beta「見取り図から経路を作る」)。
- `back-refresh.test.js` — `Main/back-refresh.js` の検査(2026-12-19、段 48。ログアウトしたあと「戻る」で前の画面を見せない)。
- `building.test.js` — 施設から中の階へ入る道と、ラベルの重なりほどき。
- `camera-match.test.js` — カメラの景色で今いる場所の計算(Main/camera-match.js。2026-11-24、段 20-C)。
- `dijkstra.test.js` — 経路探索の検査。
- `door-spec.test.js` — 利用者の指示書「マップ_ドアと経路_指示書.md」の試験 T1〜T9 を、今の通路の網で確かめる(2026-12-05、段 32)。
- `editor.test.js` — Web Code Editor(/editor/。2026-11-08)の純粋関数の検査。
- `i18n.test.js` — 公開ページの英語(Main/i18n.js。2026-10-30、振り返りのフェーズ 6 の 1)。
- `icons.test.js` — アイコン(Main/icons.js・Main/icons.svg。段 42、2026-12-17)。
- `label-layout.test.js` — 札の置き方(`Main/label-layout.js`)の検査。
- `map-file-unlock.test.js` — `admin/assets/js/map-file-unlock.js` の検査(2026-11-23、段 7-4)。
- `map-layers.test.js` — 地図のレイヤー(航空写真・詳細図)とストリートビューの試しの計算(2026-12-24、段 68。Main/map-layers.js の KmMapLayers)。
- `map-source.test.js` — `scripts/map-source-lib.js` の検査(2026-12-07、段 34-1)。
- `map-style.test.js` — `map-style.js` の検査。
- `md-publish.test.js` — code/ から Markdown の記事を書く(段 22-2。2026-11-25)の純粋な部分。
- `menu-search.test.js` — `admin/assets/js/menu-search.js` の検査(2026-12-11、段 37-5 の A2)。
- `nearby.test.js` — 近くの場所(段 43。2026-12-17。Main/nearby.js)。
- `panorama.test.js` — ストリートビュー(360°)の見る画面の計算(2026-11-07、段 6。Main/panorama-viewer.js の KmPanoramaMath)。
- `room-memo.test.js` — 場所の自分のメモ(Main/room-memo.js。2026-11-24、段 20。Beta「場所に自分のメモを書く(この端末の中だけ)」)。
- `routable.test.js` — 出発地・目的地に選べる地点の判定。
- `route-debug-solver.test.js` — 経路のデバッグを速くした計算(Main/route-debug-solver.js・Main/route-debug-worker.js)の試験。
- `route-debug.test.js` — `Main/route-debug-core.js` の検査(2026-12-10、段 36-1。経路のデバッグ「位置ノードを全て繋ぐ」)。
- `route-view.test.js` — 経路の見せ方(Main/route-view.js。2026-10-24、利用者の指示「ルートの線が被っていたら透明度を上げる」 「使用する階を常時表示」)。
- `route.test.js` — ルート案内の帯(2026-09-25)。
- `run-all.ps1` — 公開ページの JavaScript の検査をまとめて走らせる。
- `schedule-grid.test.js` — 予定の「会場 × 時間」の表の並べ方(Main/schedule-grid.js。2026-10-30、振り返りのフェーズ 5 の 1)。
- `search-rank.test.js` — 場所の検索の一致率(Main/search-rank.js。2026-10-23、利用者の指示「一致率順に」)。
- `stalls.test.js` — 屋台のメニューと混み具合の見せ方(Main/stalls.js。2026-10-30、振り返りのフェーズ 5 の 2)。
- `street-view-import.test.js` — `admin/assets/js/street-view-import.js` の parseManifest の検査(2026-12-23、段階 2)。
- `visitors-attacks.test.js` — `admin/assets/js/visitors-attacks.js` の検査(2026-12-05)。
- `weather.test.js` — 一関の天気と「雨の日」の自動(Main/weather.js。2026-11-05)。

## walk/

- `README.md` — 学校の中を歩く 3D の置き場(段 76)

## web-relay/

- `.env.example` — Web 中継(web-relay)が読む ENV。
- `README.md` — Web 中継(web-relay)
- `requirements.txt` — Web 中継の依存(docs/22-web-relay.ipynb)。

## web-relay/app/

- `__init__.py` — Web 中継(acsess.<ドメイン>)。
- `config.py` — 設定。
- `css_rewriter.py` — CSS の書き換え(tinycss2)。
- `fetcher.py` — 取得(HTTPX)。
- `html_rewriter.py` — HTML の書き換え(BeautifulSoup4・html.parser)。
- `js_rewriter.py` — JavaScript の「移動」の書き換え(段 17-3。2026-11-21)。
- `main.py` — Web 中継の入口(FastAPI)。
- `models.py` — 応答の形(pydantic)。
- `ports.py` — 通り道で通すポート(段 46-2。2026-12-16。docs/22-web-relay.ipynb「通すポート」)。
- `resource_manager.py` — `/resource?id=` の識別子。
- `security.py` — SSRF 対策・札・Cookie(docs/22 §決まり)。
- `shim.js` — acsess の台本(段 17-2。2026-11-21。README「JS の URL」)。
- `tunnel_udp.py` — UDP の通り道(段 46-2。2026-12-16。docs/22-web-relay.ipynb「UDP」)。
- `tunnel.py` — 通り道(段 40。2026-12-14。docs/22-web-relay.ipynb「通り道」)。

## web-relay/tests/

- `conftest.py`
- `shim_harness.js` — app/shim.js の URL を作る関数を node で試す(tests/test_xhr.py が呼ぶ)。
- `test_css.py` — CSS の書き換え(指示書 §6・試験 6)。
- `test_fetcher.py` — 取得と入口(指示書の試験 1〜4・7・10・11)。
- `test_html.py` — HTML の書き換え(指示書 §5・試験 5)。
- `test_js.py` — 移動の書き換え・文字コード・付け足しの項目(段 17-3。2026-11-21。価格.com の検索と Google の確かめ)。
- `test_ports_udp.py` — 通すポートと UDP の通り道(段 46-2。2026-12-16。app/ports.py・app/tunnel_udp.py)。
- `test_security.py` — SSRF 対策・札・Cookie(指示書 §8・試験 8・9)。
- `test_tunnel.py` — 通り道(段 40。2026-12-14。app/tunnel.py と main.py の /tunnel・/tunnel/auth)。
- `test_xhr.py` — ページの JS が実行時に作る URL(段 17-2。2026-11-21。/x と app/shim.js)。

