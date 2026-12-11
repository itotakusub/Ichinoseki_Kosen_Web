-- local-sanitize-jinro.sql のあとに流す確かめ(段 21。2026-11-25)。1 行 = 「名前<TAB>残っている数」。**全部 0 でなければ手元へ入れない**
SELECT '話した中身(chat_logs・chat_review・chat_authors)', (SELECT COUNT(*) FROM chat_logs) + (SELECT COUNT(*) FROM chat_review) + (SELECT COUNT(*) FROM chat_authors);
SELECT 'メモ・CPU の覚え', (SELECT COUNT(*) FROM player_notes) + (SELECT COUNT(*) FROM cpu_memory);
SELECT '遊んだ記録', (SELECT COUNT(*) FROM actions) + (SELECT COUNT(*) FROM role_actions) + (SELECT COUNT(*) FROM game_status) + (SELECT COUNT(*) FROM player_state) + (SELECT COUNT(*) FROM hijacks) + (SELECT COUNT(*) FROM game_effects) + (SELECT COUNT(*) FROM game_outcome) + (SELECT COUNT(*) FROM restraints) + (SELECT COUNT(*) FROM night_events) + (SELECT COUNT(*) FROM child_picks) + (SELECT COUNT(*) FROM child_reports);
SELECT '人の利用者(CPU 以外)', (SELECT COUNT(*) FROM users WHERE id NOT IN (SELECT user_id FROM cpu_players));
SELECT 'Logto との対応・旧ログインの札', (SELECT COUNT(*) FROM user_logto) + (SELECT COUNT(*) FROM temp_users);
SELECT '合言葉・札の残り', (SELECT COUNT(*) FROM users WHERE session_token IS NOT NULL OR password <> '!');
SELECT '進行中のゲーム', (SELECT COUNT(*) FROM game_state WHERE phase <> 'RECRUITMENT' OR winner IS NOT NULL);
