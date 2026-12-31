<?php

declare(strict_types=1);

/**
 * 管理操作の監査ログ。admin/timeline.php が表示し、admin/index.php が件数を出す。
 *
 * lib/map-rate-limit.php と同じ「初回アクセス時に CREATE TABLE IF NOT
 * EXISTS」パターン。DB ユーザー Main の現権限(SELECT/INSERT/UPDATE/CREATE/DELETE)だけで
 * 完結し、権限の追加付与は要らない。
 *
 * 訪問者 IP の判定は lib/map-rate-limit.php の km_map_rate_limit_ip() をそのまま使う。
 * 「X-Forwarded-For ではなく X-Real-IP を信頼する」という判断はフェーズ5で調べて確定した
 * もので、同じ結論を2箇所に書くと片方だけ直されて食い違うため、定義を1つに保つ。
 *
 * このファイルは admin/_inc/guard.php(= 全管理ページの先頭)から読まれる一方、各ページは
 * その後で自前に lib/db.php を読む。そのため lib の読み込みは全て require_once で統一して
 * ある(plain require が混ざると「後から素の require で再度読まれて関数の二重定義で落ちる」
 * という順序依存の事故が起きる)。
 */

require_once __DIR__ . '/db.php';
require_once __DIR__ . '/map-rate-limit.php';

/**
 * timeline.php のフィルターボタンの data-km-filter と同じ値。**両方を同時に直すこと。**
 *
 * content は「管理画面で編集できるコンテンツ」(タスク・予定・ファイル・問い合わせ)用。
 * table(DB のテーブル操作)とは別にしてある。
 */
const KM_ADMIN_LOG_CATEGORIES = ['auth', 'table', 'settings', 'system', 'content'];

/** category ごとのアイコン(色は付けない。赤は下の KM_ADMIN_LOG_ALERT_ACTIONS だけ)。キーは km_admin_log.category と timeline のフィルター値に対応する。 */
const KM_ADMIN_LOG_ICONS = [
    'auth' => ['icon' => 'bi-box-arrow-in-right'],
    'table' => ['icon' => 'bi-table'],
    'settings' => ['icon' => 'bi-sliders'],
    'system' => ['icon' => 'bi-hdd-network'],
    'content' => ['icon' => 'bi-pencil-square'],
];

/** 断った・確かめられなかった記録。タイムラインで赤くする(段 77-5。ふつうの操作に埋もれないように) */
const KM_ADMIN_LOG_ALERT_ACTIONS = ['admin.denied', 'admin.write_denied', 'gate.denied', 'account.suspended_blocked', 'map.unlock_failed', 'webhook.signature_failed'];

/**
 * 操作の文言。日本語を原文として PHP 側に持ち、辞書(log.action.*)は対訳を持つだけ
 * ——他のページと同じ原則。
 *
 * ここを持たずに raw な action 名("form.submit" 等)を原文にしていると、
 * i18n の JS が走る前や辞書にキーが無いときに、利用者へ内部の識別子がそのまま見えてしまう。
 *
 * **記録側と対で維持すること。** 抜けは検査(scripts/check.php の admin-log)が拾う ——
 * km_admin_log_record() に渡している action を全ファイルから拾い、ここに在るかを見ている。
 *
 * 表示は admin/timeline.php(全員ぶん)と admin/profile.php(自分のぶん)の2箇所。
 * **だから lib に置いてある** —— ページ側に持つと、片方だけ新しい操作を知らない状態になる。
 */
const KM_ADMIN_LOG_ACTION_LABELS = [
    'login' => 'がログインしました',
    /*
     * 拒否とサインアウト(2026-09-14、診断 server-ops#8)。以前は error_log にだけ出ていて、
     * 権限の無い人の試行や停止済みアカウントの再訪がタイムラインに現れなかった。
     * 拒否の2つは「ブラウザセッションにつき1回」に絞って記録している(guard.php / gate.php)。
     */
    'logout' => 'がログアウトしました',
    'admin.denied' => 'が管理画面を開こうとしましたが、管理の権限がありませんでした',
    'admin.write_denied' => 'の変更は、書き込みの権限が無いため断られました',
    'gate.denied' => 'が管理用ポート(Mailpit など)へ入ろうとしましたが、権限がありませんでした',
    'account.suspended_blocked' => 'は停止されたアカウントのため、入れませんでした',
    // 実行者は居ない(Logto からの呼び出し)。残る IP は送ってきた相手のもの
    'webhook.signature_failed' => 'が送った Logto の webhook は、署名を確かめられず受け付けませんでした',
    'table.create' => 'がテーブルを作成しました',
    'table.delete' => 'がテーブルを削除しました',
    'row.insert' => 'がレコードを追加しました',
    'row.update' => 'がレコードを更新しました',
    'row.delete' => 'がレコードを削除しました',
    'map.settings' => 'が地図の公開設定を変更しました',
    // 経路の重み(2026-09-25)。管理アプリから api/route-weights.php で配る
    'route.weights_publish' => 'が経路の重みを一般の既定として配りました',
    'route.weights_reset' => 'が経路の重みを配るのをやめました(各端末は既定に戻ります)',
    // おかしい経路の報告(2026-12-10、段 36-1。api/route-report.php・admin/route-reports.php)
    'route.report' => 'がおかしい経路を報告しました',
    'route.report_done' => 'が経路の報告を済みにしました',
    'route.report_reopen' => 'が経路の報告を未処理に戻しました',
    'map.calibration_publish' => 'が地図の北と距離の補正を全員の端末に配りました',
    'map.calibration_unpublish' => 'が地図の北と距離の補正を配るのをやめました',
    // ノードのクラウドバックアップ(2026-10-06、lib/map-backup.php)。管理アプリから api/map-backup.php で
    'map.backup_create' => 'がノードをサーバーへバックアップしました',
    'map.backup_restore' => 'がサーバーのバックアップからノードを取り出しました',
    'map.backup_delete' => 'がサーバーのノードのバックアップを消しました',
    'map.backup_download' => 'が管理画面で地図のバックアップをダウンロードしました',
    'learning.backup_download' => 'が管理画面で Wi-Fi 学習の控えをダウンロードしました',
    'learning.backup_restore' => 'が Wi-Fi 学習の控えをサーバーへ戻しました',
    'schedule.create' => 'がスケジュールに催しを足しました',
    'schedule.update' => 'がスケジュールの催しを直しました',
    'schedule.delete' => 'がスケジュールから催しを消しました',
    'schedule.edit_conflict' => 'がスケジュールの催しを保存しようとしましたが、ほかの人が先に直していたため止めました',
    'schedule.public' => 'がスケジュールの「一般に出す」を切り替えました',
    'schedule.export' => 'がスケジュールを CSV に書き出しました',
    'schedule.import' => 'がスケジュールに CSV を取り込みました',
    'stall.create' => 'が屋台を足して鍵を出しました',
    'stall.update' => 'が屋台を直しました',
    'stall.rekey' => 'が屋台の鍵を出し直しました',
    'stall.revoke' => 'が屋台を止めました',
    'stall.delete' => 'が屋台を消しました',
    'stall.status' => 'が屋台のメニューと混み具合を入れました',
    'display.defaults_publish' => 'がアプリの表示調整の既定を配りました',
    'display.defaults_unpublish' => 'がアプリの表示調整の既定を配るのをやめました',
    // ストリートビューの写真(2026-10-06、lib/panorama.php)
    'map.panorama_add' => 'が地点にストリートビューの写真を足しました',
    'map.panorama_delete' => 'が地点のストリートビューの写真を外しました',
    // 写真の向きを直す(2026-12-23、段 59 の B。admin/street-view.php の「向きを保存」)
    'map.panorama_heading' => 'がストリートビューの写真の向きを直しました',
    // ストリートビューの点(2026-11-28、段 28-1。admin/street-view.php)
    'map.street_view_add' => 'がストリートビューの点を置きました',
    'map.street_view_update' => 'がストリートビューの点を直しました',
    'map.street_view_delete' => 'がストリートビューの点を消しました',
    'map.street_view_adopt' => 'が道ノードのストリートビューの写真を点へ移しました',
    // まとめて取り込む(2026-12-23、段 61。admin/api/street-view-import.php)
    'map.street_view_import' => 'がストリートビューの点をまとめて取り込みました',
    // 1 地点だけ見せるリンク(2026-12-24、段 70。lib/street-one.php)
    'map.street_one_make' => 'がストリートビューを 1 地点だけ見せるリンクを作りました',
    'map.street_one_clear' => 'がストリートビューを 1 地点だけ見せるリンクを止めました',
    'map.walk_make' => 'が学校の中を歩く 3D の限定リンクを作りました',
    'map.walk_clear' => 'が学校の中を歩く 3D の限定リンクを止めました',
    // 段 20-C(2026-11-24)。admin/panorama-embed.php(カメラの景色で今いる場所に使う写真の特徴)
    'map.panorama_embed' => 'がストリートビューの写真の特徴を作りました',
    // 公開の地図にも出すか(2026-11-07、段 6。admin/map-settings.php)
    'map.panorama_public' => 'がストリートビューを来場者に出すかを切り替えました',
    // ランキングの「調べられた語」を外した(2026-09-25、W-45)。**語そのものは記録しない**(詳細は年だけ)
    'ranking.query_hidden' => 'がランキングの調べられた語を一覧から外しました',
    // アプリの測位のパラメータ(2026-10-06、lib/positioning-params.php)。詳細は「既定と違う項目の数」だけ
    'positioning.params_publish' => 'がアプリの測位のパラメータを全員に配りました',
    'positioning.params_unpublish' => 'がアプリの測位のパラメータを配るのをやめました',
    // Wi-Fi の学習データ・評価をサーバーから消した(2026-10-06、lib/learning-data.php)。詳細は種類・件数・範囲
    'learning.delete' => 'が Wi-Fi の学習データをサーバーから消しました',
    // AR 実測の記録と画像(2026-10-06、lib/ar-capture.php)。詳細は撮影の uuid と階・枚数だけ
    'ar.capture_upload' => 'が AR 実測の記録を置きました',
    'ar.capture_download' => 'が AR の撮影を zip で落としました',
    'ar.capture_delete' => 'が AR の撮影を消しました',
    // 今月の公開の一覧を写し取った(2026-10-06、W-45 の承認制)。詳細は「月 / 語の数」だけ
    'ranking.queries_published' => 'がランキングの調べられた語の今月の一覧を公開しました',
    // お試しの閲覧リンク(2026-09-30、lib/map-guest.php)。発行と取り消しは管理者
    'guest.link_create' => 'がお試しの閲覧リンクを発行しました',
    'guest.link_revoke' => 'がお試しの閲覧リンクを取り消しました',
    // 仮アカウント(2026-09-30 の 2 回目)。作った・入り直したのは公開ページの利用者なので実行者は無く、IP だけ残る。詳細は「#リンク / アカウント」
    'guest.account_create' => 'がお試しの閲覧の仮アカウントを作りました',
    'guest.account_reenter' => 'がお試しの閲覧の仮アカウントで入り直しました',
    'guest.account_revoke' => 'がお試しの閲覧の仮アカウントを止めました',
    'guest.account_names_allow' => 'がお試しの閲覧の仮アカウントに教員名を見せるようにしました',
    'guest.account_names_deny' => 'がお試しの閲覧の仮アカウントの教員名を隠しました',
    // 機能のスイッチと表のロック(2026-10-05)
    'guest.feature_enable' => 'がお試しの閲覧リンクを有効にしました',
    'guest.feature_disable' => 'がお試しの閲覧リンクを無効にしました',
    'guest.tables_lock' => 'がお試しの閲覧の表を読み取り専用にしました',
    'guest.tables_unlock' => 'がお試しの閲覧の表の読み取り専用を外しました',
    // 実行者(公開ページの利用者)を頭に置く前提なので「が」から始める
    'map.unlock_failed' => 'が教職員氏名のパスワード解除に失敗しました',
    // 利用者の停止と再開(段 53。admin/users.php)
    'user.suspend' => 'が利用者を停止しました',
    'user.resume' => 'が利用者の停止を解きました',
    'task.create' => 'がタスクを追加しました',
    'task.update' => 'がタスクを更新しました',
    'task.delete' => 'がタスクを削除しました',
    'task.move' => 'がタスクを移動しました',
    'event.create' => 'が予定を追加しました',
    'event.update' => 'が予定を更新しました',
    'event.delete' => 'が予定を削除しました',
    'event.edit_conflict' => 'が予定を保存しようとしましたが、ほかの人が先に直していたため止めました',
    'faq.create' => 'がよくある質問を追加しました',
    'notice.create' => 'がお知らせを足しました',
    'notice.update' => 'がお知らせを直しました',
    'notice.delete' => 'がお知らせを消しました',
    'map.switches' => 'が地図を開いたときに出すもの(チュートリアル・お知らせ)を切り替えました',
    'guide.settings' => 'が案内チャットの設定を変えました',
    'guide.log_clear' => 'が案内チャットの質問と答えをまとめて消しました',
    // エディタの雛形の取り込み(段 14-4。2026-11-13。admin/editor-snippets.php)
    'editor-snippets.import' => 'がエディタの雛形を JSON で取り込みました',
    'editor-snippets.reset' => 'がエディタの雛形を同梱のものに戻しました',
    // 地図の埋め込み(段 15。2026-11-14。admin/embed-sites.php)
    'embed-site.create' => 'が地図を埋め込むサイトを登録しました',
    'embed-site.update' => 'が地図を埋め込むサイトを直しました',
    'embed-site.enable' => 'が地図を埋め込むサイトを使えるようにしました',
    'embed-site.disable' => 'が地図を埋め込むサイトを止めました',
    'embed-site.delete' => 'が止めてあった埋め込みのサイトを消しました',
    'embed-site.show-locked' => 'が地図を埋め込むサイトの「錠の間も出す」を変えました',
    'qr_link.create' => 'が QR のリンク集にリンクを足しました',
    'qr_link.update' => 'が QR のリンク集のリンクを直しました',
    'qr_link.delete' => 'が QR のリンク集からリンクを消しました',
    'qr_link.move' => 'が QR のリンク集の並びを変えました',
    'faq.update' => 'がよくある質問を編集しました',
    'faq.delete' => 'がよくある質問を削除しました',
    'faq.edit_conflict' => 'がよくある質問を保存しようとしましたが、ほかの人が先に直していたため止めました',
    'faq.move' => 'がよくある質問の並び順を変えました',
    // 規約とポリシーへ足した章(本文はコードのまま。admin/legal.php を参照)
    'legal.create' => 'が規約・ポリシーに章を足しました',
    'legal.update' => 'が規約・ポリシーの章を編集しました',
    'legal.delete' => 'が規約・ポリシーの章を削除しました',
    'legal.edit_conflict' => 'が規約・ポリシーの章を保存しようとしましたが、ほかの人が先に直していたため止めました',
    'legal.move' => 'が規約・ポリシーの章の並び順を変えました',
    'form.submit' => 'が問い合わせを送信しました',
    'form.delete' => 'が問い合わせを削除しました',
    'dist.update' => 'が配布ファイルを差し替えました',
    'dist.delete' => 'が配布ファイルの登録を取り消しました',
    'dist.download' => 'が管理画面だけの配布ファイル(中継 VPN など)を落としました',
    // アプリの受け箱(2026-10-09。admin/apk-inbox.php)
    'apk.publish' => 'が受け箱のアプリを公開しました',
    'apk.cancel' => 'が受け箱のアプリを取り消しました',
    'apk.rollback' => 'がアプリを前の版に戻しました',
    'apk.auto_publish' => 'がアプリの自動公開を切り替えました',
    'profile.avatar_update' => 'がプロフィール画像を変更しました',
    'profile.avatar_clear' => 'がプロフィール画像を既定に戻しました',
    // **新しいパスワードそのものは記録しない。** 変えたという事実だけ残す
    // アプリへの地図配信。**停止と削除は結果が大きく違う**ので言い分ける
    'map.pause' => 'がアプリへの地図配信を停止しました',
    'map.resume' => 'がアプリへの地図配信を再開しました',
    'map.delete' => 'がアプリへの地図配信を削除しました',
    'account.password' => 'がパスワードを変更しました',
    'account.profile' => 'が利用者名または表示名を変更しました',
    // 教職員の権限(lib/staff-org.php。2026-09-18)。**誰が誰を承認・取り消したか**を残す
    'staff.requested' => 'が教職員の権限を申請しました',
    'staff.approved' => 'が教職員の権限の申請を承認しました',
    'staff.rejected' => 'が教職員の権限の申請を却下しました',
    'staff.revoked' => 'が教職員の権限を取り消しました',
    // ログイン API キー(段 27-2b。lib/login-keys.php・admin/login-keys.php。2026-11-28)。detail は #id と名前・端末
    'login_key.enable' => 'が API キーでのログインを ON にしました',
    'login_key.disable' => 'が API キーでのログインを OFF にしました',
    'login_key.create' => 'がログイン API キーを作りました',
    'login_key.revoke' => 'がログイン API キーを止めました',
    'login_key.unbind' => 'がログイン API キーの端末の結び付けを外しました',
    'login_key.bind' => 'がログイン API キーを端末に結び付けました',
    'login_key.delete' => 'が止めたログイン API キーを一覧から消しました',
    'login_key.approve' => 'が指紋・顔の無い端末のログイン API キーを承認しました',
    // Web 中継(段 17。lib/relay.php・admin/relay.php。2026-11-19)。detail は利用者 ID か CIDR
    'relay.user_added' => 'が Web 中継を使える人を足しました',
    'relay.user_removed' => 'が Web 中継を使える人を外しました',
    'relay.anywhere_on' => 'が Web 中継を「どこからでも」使えるようにしました',
    'relay.anywhere_off' => 'が Web 中継を「登録した IP だけ」に戻しました',
    'relay.ip_added' => 'が Web 中継を使える IP を登録しました',
    'relay.ip_removed' => 'が Web 中継を使える IP を外しました',
    'relay.tunnel_saved' => 'が中継 VPN の通すポートと上限を変えました',
    'relay.ports_on' => 'が中継 VPN の「ポートを広げる」の印を付けました',
    'relay.ports_off' => 'が中継 VPN の「ポートを広げる」の印を外しました',
    'staffnode.assigned' => 'が地点を教職員に割り当てました',
    'staffnode.unassigned' => 'が地点の割り当てを外しました',
    'staffnode.proposed' => 'が地点の変更を提案しました',
    'staffnode.approved' => 'が地点の変更の提案を承認しました',
    'staffnode.rejected' => 'が地点の変更の提案を却下しました',
    'staffnode.consent_withdrawn' => 'が地点の名前・備考の表示をやめました',
    /*
     * 主語は「あなた」ではない —— 記録するのは webhook を受けたサーバー側で、
     * その時点で**消えた人はもう居ない。**それでも辞書は同じ形にしておく
     * (文言を2つ持つと、片方だけ古くなる)。
     */
    'account.deleted' => 'が削除されたアカウントの情報を片付けました',
    'file.upload' => 'がファイルをアップロードしました',
    'file.delete' => 'がファイルを削除しました',
    // 共有リンク(2026-10-05、lib/file-share.php)。受け取りは公開ページの利用者なので実行者は無く、IP だけ残る
    'file.share_create' => 'がファイルの共有リンクを作りました',
    'file.share_revoke' => 'がファイルの共有リンクを取り消しました',
    'file.share_download' => 'が共有リンクからファイルを受け取りました',
    // Markdown の記事(段 22。2026-11-25。admin/md-articles.php)
    'md.create' => 'が Markdown の記事を作りました',
    'md.replace' => 'が Markdown の記事の本文を差し替えました',
    'md.settings' => 'が Markdown の記事の設定(題・公開範囲)を変えました',
    'md.image_add' => 'が Markdown の記事に画像を置きました',
    'md.image_delete' => 'が Markdown の記事の画像を消しました',
    'md.delete' => 'が Markdown の記事を消しました',
    // 段 22-3(2026-11-25): ワークスペース(複数の md と画像)
    'md.upload' => 'が Markdown のワークスペースを丸ごと上げました(ZIP・フォルダ)',
    'md.entry' => 'が Markdown のワークスペースの入口を選びました',
    'md.file_add' => 'が Markdown のワークスペースにページを足しました',
    'md.file_delete' => 'が Markdown のワークスペースのファイルを消しました',
    'md.file_rename' => 'が Markdown のワークスペースのファイルの名前を変えました',
    'map.node_create' => 'が地図に地点を追加しました',
    'map.node_update' => 'が地図の地点を編集しました',
    'map.node_move' => 'が地図の地点を移動しました',
    'map.node_delete' => 'が地図の地点を削除しました',
    'map.edge_create' => 'が地図の経路をつなぎました',
    'map.edge_delete' => 'が地図の経路を削除しました',
    'map.nodes_align' => 'が地図の地点を整列しました',
    // 氏名は専用の操作でだけ書く(名前や種類と一緒に送れる形にしない)
    'map.node_occupant' => 'が地図の地点の教職員氏名を変えました',
    // 2026-12-25(段 72)に本番の 67 件を 1 度だけ消した記録。以後は氏名を預からない(lib/occupant-policy.php)
    'map.occupant_erase' => 'がサーバーから教職員氏名をすべて消しました',
    // 元に戻す / やり直す(段 44。lib/map-edit-history.php)
    'map.history_undo' => 'が地図編集を 1 手元に戻しました',
    'map.history_redo' => 'が地図編集を 1 手やり直しました',
    // 開いたあとにほかの人が直していて、保存を断った(段 53。lib/edit-guard.php)
    'map.edit_conflict' => 'が地図の地点を保存しようとしましたが、ほかの人が先に直していたため止めました',
    'map.history_conflict' => 'が地図編集を戻そうとしましたが、ほかの変更と食い違ったため戻しませんでした',
    'map.node_display' => 'が地図の地点の見せ方(非表示・優先度など)を変えました',
    'map.node_display_import' => 'が地図の地点の見せ方を CSV で取り込みました',
    'map.outdoor_rooms' => 'が外の図の中の階が無い建物を部屋にしました',
    'map.export' => 'が Website の地図を書き出しました',
    // アプリの地図からの作り直し(admin/map-sync.php)
    /*
     * 2026-09-03 に向きが変わった。**作り直しではなく取り込み** ——
     * 上げた地図に無いものは既定で残す(両方で編集するため)。
     */
    'map.import_upload' => 'がアプリの地図を読み込みました',
    'map.sync' => 'がアプリの地図を取り込みました',
    // 配信(admin/map-publish.php)。手元の new-map-release.ps1 から移した
    'map.publish' => 'が地図をアプリへ配信しました',
    'map.code_add' => 'が地図のアクセスコードを作りました',
    'map.code_remove' => 'が地図のアクセスコードを止めました',
    // 配信 ID を2つに分けた(2026-09-14)。どこにも配信先の無いコードを付け替える。詳細は「旧 → 新」
    'map.code_reassign' => 'が地図のアクセスコードの配信先を付け替えました',
    // イベントモード(1.0.4)。ここが抜けていたので内部名がそのまま出ていた
    'map.event_create' => 'がイベントを作成しました',
    'map.event_update' => 'がイベントを更新しました',
    'map.event_delete' => 'がイベントを削除しました',
    'map.event_toggle' => 'がイベントの有効/無効を切り替えました',
    'map.event_closure' => 'がイベントの通行止めを変更しました',
    'map.event_poi' => 'がイベントの臨時地点を変更しました',
    'map.event_alias' => 'がイベントの臨時名称を変更しました',
    'map.event_hidden' => 'がイベント中に出さない地点を切り替えました',
    'map.event_import' => 'が管理アプリのイベントを取り込みました',
    // イベントのセットアップの「会期を終える」(2026-11-03、admin/event-setup.php)。詳細に何をしたかを書く
    'map.event_finish' => 'が会期を終えました',
    'test.mark' => 'がアカウントにテスト用の印を付けました',
    'test.unmark' => 'がアカウントのテスト用の印を外しました',
    'test.settings' => 'がテスト用の表示(アンケート・操作方法)を変更しました',
    'test.events_csv' => 'がテスト用アカウントの記録を書き出しました',
    'test.events_delete' => 'がテスト用アカウントの記録を消しました',
    // ポスター・広告と地点の URL(2026-10-21、admin/posters.php。2026-11-02 から地点の URL は search-aliases.php・終わりの知らせは notices.php・部屋のいいねは charts.php)
    'poster.mode' => 'がポスターの出し方を変更しました',
    'poster.create' => 'がポスターを足しました',
    'poster.update' => 'がポスターを変更しました',
    'poster.delete' => 'がポスターを消しました',
    'poster.import' => 'がポスターをまとめて取り込みました',
    'node.likes_reset' => 'が部屋のいいねを 0 に戻しました',
    'poster.likes_reset' => 'がポスターの ♡ を 0 に戻しました',
    // 一括の出す・止めると、会期の終わりの片付け(2026-11-03。admin/_inc/partials/poster-bulk.php・lib/poster-archive.php)
    'poster.bulk' => 'がポスターをまとめて出す・止めるに切り替えました',
    'poster.archive' => 'がポスター・広告を控えへ移して消しました',
    'poster.archive_download' => 'がポスターの控えをダウンロードしました',
    'poster.archive_delete' => 'がポスターの控えを消しました',
    // HTML 展開サイト(2026-11-05、lib/html-host.php・admin/backups.php)。利用者が保存したサイトを管理者が消した
    'html.delete' => 'が HTML 展開サイトのサイトを消しました',
    'html.share_stop' => 'が HTML 展開サイトの共有リンクを止めました',
    // ベンチマーク(2026-11-06、lib/bench.php・admin/api/bench.php)
    'bench.run' => 'がベンチマークを測りました',
    'bench.delete' => 'がベンチマークの履歴を消しました',
    // テーブル管理の外部接続(table.api_*)は 2026-11-02 に口ごと外した(本番のキーは 0 件だった)
    'poster.tutorial_end' => 'がチュートリアルの終わりの知らせを変更しました',
    // 地点の読み・別名・英語の名前(admin/search-aliases.php)。save は 2026-10-30 からあったのに文言が抜けていた(11-07 に足した)。import は CSV でまとめて(11-07)
    'search-aliases.save' => 'が読み・別名・英語の名前を保存しました',
    'search-aliases.import' => 'が読み・別名・英語の名前を CSV で取り込みました',
    'map.node_link' => 'が地点の URL を変更しました',
    // 階と平面図(2026-10-21、admin/map-floors.php)
    'map.floor_image' => 'が階の画像を差し替えました',
    'map.floor_update' => 'が階の名前・並び順を変更しました',
    'map.floor_add' => 'が階を足しました',
    'map.floor_delete' => 'が階を消しました',
    'map.floor_zip' => 'が zip で階の画像をまとめて差し替えました',
    // 場所ごとの色分け(2026-10-30、admin/map-areas.php)
    'map.area_paint' => 'が階の色分けを作り直しました',
    'map.area_clear' => 'が階の色分けを外しました',
    // 管理アプリが塗った絵を送った(2026-11-07、api/area-paint.php)
    'map.area_paint_app' => 'が管理アプリの色分けの絵を Website に置きました',
    // 部屋の真ん中(2026-11-26、段 24。Beta「場所の印を部屋の真ん中に」)
    'map.area_centers' => 'が階の部屋の真ん中を作り直しました',
    // 見取り図から作った通路の網(2026-11-27、段 25-1。Beta)
    'map.auto_paths' => 'が階の通路の網を置きました',
    'map.auto_paths_clear' => 'が階の通路の網を外しました',
    // 扉の一覧で名前・英語の名前・接続 ID を直した(2026-12-06、段 33-4。対象は直した扉の数)
    'map.doors_edit' => 'が扉の名前・接続 ID を直しました',
    'map.event_cleanup_mode' => 'が期限切れイベントの掃除方法を変更しました',
    'map.event_cleanup' => 'が期限切れのイベントを削除しました',
    /*
     * 自動削除は**人が指示した操作ではない**(イベント一覧を開いた副作用として走る)。
     * 記録には開いた人が残るので、「が…しました」と書くとその人がやったことになる。
     * 監査ログでそれをやると、後から責任の所在を誤って読むことになる。
     */
    'map.event_cleanup_auto' => 'の操作をきっかけに、期限切れのイベントが自動削除されました',
];

function km_admin_log_ensure_table(PDO $pdo): void
{
    $pdo->exec(<<<'SQL'
        CREATE TABLE IF NOT EXISTS km_admin_log (
            id INT AUTO_INCREMENT PRIMARY KEY,
            category VARCHAR(16) NOT NULL,
            action VARCHAR(64) NOT NULL,
            actor_id VARCHAR(191) NULL,
            actor_name VARCHAR(255) NULL,
            detail VARCHAR(500) NULL,
            ip_address VARBINARY(16) NULL,
            /*
             * 端末の名乗り。**上限の無い自由文字列をそのまま入れない** ——
             * 長い User-Agent で INSERT ごと落ちる。書き込む側でも切る。
             *
             * **既にある表には効かない**(CREATE TABLE IF NOT EXISTS なので)。
             * 既存の DB は scripts/migrate-admin-log-user-agent.sql を流す。
             * 流していなければ記録も表示もしないだけで、他は今までどおり動く。
             */
            user_agent VARCHAR(255) NULL,
            created_at DATETIME NOT NULL,
            INDEX (created_at),
            INDEX (category)
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
        SQL);
}

/**
 * 操作を1件記録する。
 *
 * **記録に失敗してもアプリを止めない。** 監査ログの不調が原因で「テーブルが作れない」
 * 「設定が保存できない」が起きる方が害が大きいため、DB 接続の取得も含めて丸ごと捕まえて
 * サーバーログへ落とすだけにする(km_map_rate_limited() の fail open と同じ考え方)。
 *
 * 実行者は admin/_inc/guard.php が組み立てる $KM_USER から取る。公開側(api/map-unlock.php)
 * のように $KM_USER が存在しない経路では null のまま IP だけ残す。
 *
 * ## $anonymous —— 実行者を**わざと**残さない
 *
 * アカウント削除だけは、$KM_USER が居るのに残してはいけない。
 * 「その人を消しました」という行にその人の名前と ID が入ると、
 * **消したことの記録が、消したはずの情報になる。**
 *
 * 実際に起きた: 後片付けが `km_admin_log` の名前と ID を落とした**あと**に
 * この関数を呼んでいたため、最後の1行だけが匿名化を免れ、
 * タイムラインに「Test が削除されたアカウントの情報を片付けました」と
 * 消えた人の名前が残り続けた(2026-09-03、利用者の指摘で判明)。
 *
 * **順番で直さない。** 「先に記録すれば UPDATE が拾う」は、
 * 行を足す順を1つ入れ替えただけで静かに戻る。**呼ぶ側が明示する。**
 */
function km_admin_log_record(
    string $category,
    string $action,
    ?string $detail = null,
    bool $anonymous = false
): void {
    try {
        if (!in_array($category, KM_ADMIN_LOG_CATEGORIES, true)) {
            throw new InvalidArgumentException("不正なカテゴリです: {$category}");
        }

        $user = $anonymous ? null : ($GLOBALS['KM_USER'] ?? null);
        $actorId = is_array($user) && isset($user['sub']) ? (string) $user['sub'] : null;
        $actorName = is_array($user) && isset($user['name']) ? (string) $user['name'] : null;

        $pdo = km_db();
        km_admin_log_ensure_table($pdo);

        /*
         * `user_agent` は**列が在るときだけ**書く。
         * 移行 SQL は配備利用者が別に流すもので、コードの配備との順番が決まっていない。
         * 決め打ちにすると、流す前は**記録そのものが全部失敗する** ——
         * 監査の記録が静かに止まるのが一番困る。
         */
        $withUserAgent = km_admin_log_has_user_agent($pdo);

        $columns = 'category, action, actor_id, actor_name, detail, ip_address';
        $placeholders = '?, ?, ?, ?, ?, INET6_ATON(?)';
        $values = [
            $category,
            $action,
            $actorId,
            $actorName,
            $detail !== null ? mb_substr($detail, 0, 500) : null,
            /*
             * **匿名の記録には接続元も端末も入れない。**
             * 名前と ID だけ落として IP を残すと、時刻と併せてその人を指せてしまう ——
             * 「特定できません」と書いてある文書と食い違う。
             */
            $anonymous ? null : km_map_rate_limit_ip(),
        ];
        if ($withUserAgent) {
            $columns .= ', user_agent';
            $placeholders .= ', ?';
            $values[] = $anonymous ? null : km_admin_log_user_agent();
        }

        $stmt = $pdo->prepare(
            "INSERT INTO km_admin_log ({$columns}, created_at) VALUES ({$placeholders}, NOW())"
        );
        $stmt->execute($values);

        // 期限を過ぎた IP を消す(1 日 1 回だけ動く。lib/privacy-retention.php、W-49)。失敗しても記録は済んでいる
        require_once __DIR__ . '/privacy-retention.php';
        km_privacy_purge_daily($pdo);
    } catch (Throwable $exception) {
        error_log('km_admin_log_record failed (' . $category . '/' . $action . '): ' . $exception->getMessage());
    }
}

/**
 * 新しい順に取り出す。
 *
 * 時刻は datetime の文字列ではなく UNIX_TIMESTAMP() の epoch で返す。
 *
 * フェーズ13で DB も PHP も Asia/Tokyo に揃えたので、今は文字列で持ち出しても結果は同じになる。
 * それでも epoch を続けるのは、**設定が食い違ったときに黙って9時間ずれる状態へ戻したくない**から。
 * epoch は絶対時刻なので、どこから繋いでも・どちらの設定が変わっても正しい現地時刻に直せる。
 *
 * @return array<int, array{id:int, category:string, action:string, actorName:?string,
 *                          detail:?string, ip:?string, createdAtEpoch:int}>
 */
/** `user_agent` に入れてよい長さ。列は varchar(255)。 */
const KM_ADMIN_LOG_USER_AGENT_MAX = 255;

/**
 * 記録する端末の名乗り。**長さで切る。**
 *
 * 上限の無い自由文字列をそのまま入れると、長い User-Agent で INSERT ごと落ちる。
 * **切ったことが分かるように末尾へ「…」を付ける** ——
 * 切れた文字列を完全な値だと思って読むと、端末の判別を誤る。
 *
 * 空なら null。「送ってこなかった」と「空文字だった」を分ける意味は無い。
 */
function km_admin_log_user_agent(?string $raw = null): ?string
{
    $value = trim($raw ?? (string) ($_SERVER['HTTP_USER_AGENT'] ?? ''));
    if ($value === '') {
        return null;
    }
    if (mb_strlen($value) <= KM_ADMIN_LOG_USER_AGENT_MAX) {
        return $value;
    }

    return mb_substr($value, 0, KM_ADMIN_LOG_USER_AGENT_MAX - 1) . '…';
}

/**
 * 端末の名乗りを、**見分けが付く程度まで畳む。**
 *
 * ## なぜ生のまま出さないのか
 *
 * User-Agent は 150 字を超えることがある。そのまま並べると表が読めなくなり、
 * **隣の IP まで読まれなくなる。** ここで知りたいのは
 * 「いつもと違う端末から入られていないか」だけなので、その判別に要る分だけ残す。
 *
 * ## 当てにいかない
 *
 * 細かく言い当てようとすると、**規則が増えるほど外れたときに嘘になる。**
 * 見つからなければ「不明な端末」と言う ——
 * **間違った端末名を出すより、分からないと言う方がよい。**
 *
 * 全文は画面側が `title` に入れてある(畳んだ結果しか残らない形にしない)。
 */
function km_admin_log_device_label(string $userAgent): string
{
    $ua = trim($userAgent);
    if ($ua === '') {
        return '不明な端末';
    }

    // 順番に意味がある。**Edge は Chrome を名乗り、Chrome は Safari を名乗る。**
    // 細かい方から見ないと、全部 Safari になる
    $browsers = [
        'Edg/' => 'Edge',
        'OPR/' => 'Opera',
        'Firefox/' => 'Firefox',
        'Chrome/' => 'Chrome',
        'Safari/' => 'Safari',
    ];
    $platforms = [
        'Android' => 'Android',
        'iPhone' => 'iPhone',
        'iPad' => 'iPad',
        'Windows NT' => 'Windows',
        'Mac OS X' => 'Mac',
        'Linux' => 'Linux',
    ];

    $browser = null;
    foreach ($browsers as $needle => $label) {
        if (str_contains($ua, $needle)) {
            $browser = $label;
            break;
        }
    }
    $platform = null;
    foreach ($platforms as $needle => $label) {
        if (str_contains($ua, $needle)) {
            $platform = $label;
            break;
        }
    }

    if ($browser === null && $platform === null) {
        // 当てられないものを名乗らせない。**先頭だけ出して、あとは title に任せる**
        return mb_strlen($ua) > 40 ? mb_substr($ua, 0, 39) . '…' : $ua;
    }

    return trim(($platform ?? '') . ' ' . ($browser ?? '')) ?: '不明な端末';
}

/**
 * `km_admin_log` に `user_agent` の列があるか。
 *
 * 列を足すのは `scripts/migrate-admin-log-user-agent.sql` で、
 * **`ALTER` はアプリの DB 利用者に与えていない** —— つまり配備利用者が別に流すもので、
 * コードの配備との順番が決まっていない。
 *
 * **決め打ちにすると、流す前は記録そのものが全部失敗する。**
 * 監査の記録が静かに止まるのが一番困る。
 *
 * 1リクエストの間は覚えておく(記録のたびに聞かない)。
 */
function km_admin_log_has_user_agent(PDO $pdo): bool
{
    static $known = null;
    if ($known !== null) {
        return $known;
    }

    try {
        $stmt = $pdo->query(
            "SELECT COUNT(*) FROM information_schema.COLUMNS
             WHERE TABLE_SCHEMA = DATABASE()
               AND TABLE_NAME = 'km_admin_log'
               AND COLUMN_NAME = 'user_agent'"
        );
        $known = ((int) $stmt->fetchColumn()) === 1;
    } catch (Throwable $exception) {
        // 聞けなければ「無い」側に倒す。**無い前提の SQL は、在っても通る**
        error_log('km_admin_log_has_user_agent failed: ' . $exception->getMessage());
        $known = false;
    }

    return $known;
}

function km_admin_log_recent(PDO $pdo, int $limit = 100): array
{
    km_admin_log_ensure_table($pdo);

    $stmt = $pdo->prepare(
        'SELECT id, category, action, actor_name AS actorName, detail,
                INET6_NTOA(ip_address) AS ip, UNIX_TIMESTAMP(created_at) AS createdAtEpoch
         FROM km_admin_log ORDER BY id DESC LIMIT ?'
    );
    $stmt->bindValue(1, $limit, PDO::PARAM_INT);
    $stmt->execute();

    return $stmt->fetchAll();
}

/**
 * **1つのアカウントの**記録だけを新しい順に取り出す。admin/profile.php が使う。
 *
 * ## なぜ全体の一覧(timeline.php)と別に要るのか
 *
 * 「自分の覚えの無い操作が残っていないか」を見るためのもの。全員ぶんの中から自分の行を
 * 探すのは、件数が増えるほど現実的でなくなる。**身に覚えのない行に気づける形**にする。
 *
 * IP も返す。日時と操作だけでは「いつもと違う場所から入られた」が分からない。
 *
 * `actor_id` は Logto の `sub`。表示名ではなく ID で絞るのは、
 * **名前は変えられる**ため —— 改名した前後で自分の記録が切れてしまう。
 *
 * @return array<int, array{id:int, category:string, action:string, detail:?string,
 *                          ip:?string, createdAtEpoch:int}>
 */
function km_admin_log_for_actor(PDO $pdo, string $actorId, int $limit = 20): array
{
    if ($actorId === '') {
        return [];
    }

    km_admin_log_ensure_table($pdo);

    // 列が無い環境でも同じ形を返す。**画面側に分岐を持ち込まない**
    $userAgent = km_admin_log_has_user_agent($pdo) ? 'user_agent AS userAgent' : 'NULL AS userAgent';

    $stmt = $pdo->prepare(
        "SELECT id, category, action, detail,
                INET6_NTOA(ip_address) AS ip, {$userAgent},
                UNIX_TIMESTAMP(created_at) AS createdAtEpoch
         FROM km_admin_log WHERE actor_id = ? ORDER BY id DESC LIMIT ?"
    );
    $stmt->bindValue(1, $actorId, PDO::PARAM_STR);
    $stmt->bindValue(2, $limit, PDO::PARAM_INT);
    $stmt->execute();

    return $stmt->fetchAll();
}

/**
 * 記録の中の地点の番号(32 桁の 16 進など)を、読める名前に置き換える(2026-12-19、段 53)。**表の中身は変えない**(出すときだけ)。
 *
 * - 地図に在る地点は「名前(1F)」
 * - もう無い地点は、地図の操作の記録だけ「無くなった地点 1a2b3c4d…」に縮める(ほかの記録の 16 進は地点とは限らないので触らない)
 *
 * @param array<int, array<string, mixed>> $entries
 * @return array<int, array<string, mixed>>
 */
function km_admin_log_name_nodes(PDO $pdo, array $entries): array
{
    $pattern = '/\b(?:n_[0-9a-f]{24}|[0-9a-f]{32}|[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})\b/';
    $ids = [];
    foreach ($entries as $entry) {
        if (preg_match_all($pattern, (string) ($entry['detail'] ?? ''), $matches) > 0) {
            foreach ($matches[0] as $id) {
                $ids[$id] = true;
            }
        }
    }
    if ($ids === []) {
        return $entries;
    }

    $names = [];
    foreach (array_chunk(array_keys($ids), 200) as $chunk) {
        $marks = implode(',', array_fill(0, count($chunk), '?'));
        $statement = $pdo->prepare("SELECT id, name, floor_id FROM km_map_nodes WHERE id IN ({$marks})");
        $statement->execute($chunk);
        foreach ($statement->fetchAll(PDO::FETCH_ASSOC) as $row) {
            $floor = (string) $row['floor_id'];
            $floorLabel = $floor === 'outside' ? '外' : (ctype_digit($floor) ? $floor . 'F' : $floor);
            $names[(string) $row['id']] = trim((string) $row['name']) . "({$floorLabel})";
        }
    }

    foreach ($entries as &$entry) {
        if (($entry['detail'] ?? null) === null) {
            continue;
        }
        $isMap = str_starts_with((string) ($entry['action'] ?? ''), 'map.');
        $entry['detail'] = preg_replace_callback(
            $pattern,
            static fn (array $m): string => $names[$m[0]] ?? ($isMap ? '無くなった地点 ' . substr($m[0], 0, 8) . '…' : $m[0]),
            (string) $entry['detail']
        );
    }
    unset($entry);

    return $entries;
}

/** 直近 $days 日の記録件数。ダッシュボードのタイル用。 */
function km_admin_log_count_since(PDO $pdo, int $days = 1): int
{
    km_admin_log_ensure_table($pdo);

    // 比較は DB 内で完結させる(PHP 側で時刻を組み立てるとタイムゾーン差で狂う)。
    $stmt = $pdo->prepare('SELECT COUNT(*) FROM km_admin_log WHERE created_at >= DATE_SUB(NOW(), INTERVAL ? DAY)');
    $stmt->bindValue(1, $days, PDO::PARAM_INT);
    $stmt->execute();

    return (int) $stmt->fetchColumn();
}
