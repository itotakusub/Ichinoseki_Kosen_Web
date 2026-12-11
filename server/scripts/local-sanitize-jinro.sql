-- 人狼ゲームの DB(wolf_game)の写しから機密を抜く(段 21。2026-11-25)。
-- desktop-local.ps1 seed が、**使い捨ての MariaDB(網なし・tmpfs)の中で**流す。手元の DB へ入れるのは抜いたあとだけ。
--
--   残す   … ゲームの設定(game_settings)・定型文(fixed_phrases)・NG ワード(ng_words)・CPU のプレイヤー(cpu_players と users の CPU の行)・移行の記録
--   空にする … 話した中身(chat_*)・メモ(player_notes)・CPU の覚え(会話の要約が入る)・遊んだ記録すべて・人の利用者・Logto との対応(user_logto)・旧ログインの札(temp_users)
--   直す   … 進行(game_state)は募集中へ。CPU の行の合言葉・札は消す
--
-- 確かめは local-sanitize-jinro-check.sql(どれも 0 であること)。表を足したら両方に書く(check.php の desktop-local の組が見る)。

SET FOREIGN_KEY_CHECKS = 0;

-- 1. 話した中身・メモ・CPU の覚え
TRUNCATE TABLE chat_logs;
TRUNCATE TABLE chat_review;
TRUNCATE TABLE chat_authors;
TRUNCATE TABLE player_notes;
TRUNCATE TABLE cpu_memory;

-- 2. 遊んだ記録
TRUNCATE TABLE actions;
TRUNCATE TABLE role_actions;
TRUNCATE TABLE game_status;
TRUNCATE TABLE player_state;
TRUNCATE TABLE hijacks;
TRUNCATE TABLE game_effects;
TRUNCATE TABLE game_outcome;
TRUNCATE TABLE restraints;
TRUNCATE TABLE night_events;
TRUNCATE TABLE child_picks;
TRUNCATE TABLE child_reports;

-- 3. 人の利用者(CPU 以外)・Logto との対応・旧ログインの札
TRUNCATE TABLE user_logto;
TRUNCATE TABLE temp_users;
DELETE FROM users WHERE id NOT IN (SELECT user_id FROM cpu_players);
UPDATE users SET session_token = NULL, last_activity = NULL, password = '!';

-- 4. 進行は募集中へ
UPDATE game_state SET day_count = 1, phase = 'RECRUITMENT', phase_end_time = NULL, winner = NULL, vote_round = 0, revote_candidates = NULL;

SET FOREIGN_KEY_CHECKS = 1;
