# ファイルの地図(手書きの案内)

2026-11-22 に作った。目的は、直すときに 1 から調べ直さなくて済むようにすること。

- **全部のファイルの一覧**(パスと先頭の注記の 1 文目)は [FILE-INDEX.md](FILE-INDEX.md)。台本 `scripts/file-map.ps1` が作る。ファイルを足したり消したりしたら流し直す:
  `pwsh -File scripts/file-map.ps1`(Android は `-Repo Test` で `Test/FILE-INDEX.md` に出る)
- **全体図**は [docs/file-map.drawio](docs/file-map.drawio)。draw.io(diagrams.net)か VS Code の Draw.io 拡張で開く。
- **仕組みと設計の約束**のくわしい話は [docs/08-architecture.ipynb](docs/08-architecture.ipynb)。新しく触る人向けは [docs/11-getting-started.ipynb](docs/11-getting-started.ipynb)。
- 行番号は **2026-11-22 時点のもの**。直すとずれるので、目安にして関数名で探す。

---

## 1. 全体の流れ

```
端末(ブラウザ・Android アプリ)
  └─ Cloudflare(橙: ito4 / auth / share / html。灰: admin / ssh / mail。WAF で日本以外を止める)
      └─ nginx(reverse-proxy コンテナ。nginx/default.conf.template と nginx/km/*.conf)
          ├─ web(PHP 8.4 + Apache。src/ がそのまま /var/www/html)── MariaDB(km_* の表)
          ├─ Logto(auth.ito4.jp。サインイン)── Postgres
          ├─ jinro(人狼ゲーム。jinro/。jinro.ito4.jp)
          ├─ web-relay(Web 中継。web-relay/。acsess.ito4.jp。17-2・17-3 も本番。アプリからは api/relay-ticket.php の札で入る=段 39。tunnel.ito4.jp(灰)の通り道 /tunnel=段 40)
          └─ html / share(HTML 展開サイト。src/html-view.php・lib/html-host.php。html の /md/ は Markdown の記事 = lib/md-view.php)
ホストの cron(scripts/host-*.sh)── 控え・更新の確認・改ざんの見張り・メール
自宅 PC(guide-llm/)── 案内チャットの LLM(Cloudflare Tunnel の llm.ito4.jp)
この PC(scripts/*.ps1)── 配備・控えの取得・GitHub の控え・プロジェクト状況
```

- **地図データの正本は Web の DB**(`km_map_nodes` / `km_map_edges`。2026-09-03 から)。Android アプリは配信(`lib/app-map-publish.php`)で受け取る。
  - アプリからの取り込み(`lib/app-map-sync.php`)は、管理アプリで直したものを戻すときだけ使う。
- 配備は**利用者が**流す(`scripts/deploy-to-host.ps1`)。自己検査は `php src/scripts/check.php` の 1 本。

## 2. 何を直すときにどこを見るか

| 直したいもの | 見る場所 |
|---|---|
| 公開の地図の画面(HTML) | `src/index.php`(パネル・帯・ボタンの並び) |
| 地図の動き全般 | `src/Main/app.js`(大きい。下の 4 章の表を見る) |
| 経路の線・曲がり角の言葉 | `src/Main/app.js` の `drawPath` ほか・`src/Main/route-view.js`・`src/Main/dijkstra.js` |
| 場所の検索の並び(一致率 → 近い順。段 50) | `src/Main/search-rank.js`(`rank`・`floorGap`)と `app.js` の `kmEntryApi.search`。アプリは Test の `NodeSearch.kt`(`sortByNearness`) |
| 印を出し始める倍率・経路が通る出入口は引いても出す(段 50) | `src/Main/map-style.js` の `defaultShowScale`・`app.js` の `syncRouteEntrances`。アプリは Test の `GeneralMapNodeRenderer.kt` の `defaultNodeTypeZoomThreshold`・`withRouteEntrances` |
| 建物の階の帯「○○ の中 / 1F 2F / 外へ戻る」 | `app.js` の `renderBuildingBar`・`buildingSiblingFloors`(建物と階の一覧は `lib/building-floors.php`) |
| ジャンル(トイレ・食べる など) | `app.js` の `KM_GENRES`(アプリは `Test` の `EntryGenres.kt`。同じ決まり) |
| 最初の画面(段 43 から検索の窓 + 2 列のタイル。近く・履歴・ブックマーク・QR) | `src/Main/entry.js`(`searchBox`・`saved`・`nearby`・`window.kmEntry.open('nearby')`)・近い順の計算 `src/Main/nearby.js`(試験 `scripts/js/nearby.test.js`)・地点の側 `Main/app.js` の `kmEntryApi.item`・`nearby`。アプリは `EntryScreen.kt`・`EntryNearby.kt`(試験 `EntryNearbyTest.kt`) |
| 左下の帯(探す・検索・メニュー)と地図のメニュー(段 43) | `src/Main/map-menu.js`(帯のほかのボタンは**隠すだけ**で、タイルから押す。帯にボタンを足せばメニューの後ろに出る)・見た目は `Main/styles.css` の `.km-has-menu`・`.km-menu-*`・経路の設定は `KmAppUi.openRouteOptions()`。アプリは `MapMenuSheet.kt`(タイル・経路の設定)と `MapScreen.kt` の帯 |
| 履歴とブックマーク・「前回の経路」 | `src/Main/user-history.js`・サーバーは `lib/user-map-data.php` |
| 表示調整のパネル | `src/Main/map-tuning.js`(値は `map-style.js` の DEFAULTS) |
| Beta の機能(段 20。既定 OFF) | 切り替えは `map-tuning.js` の「Beta(試験中の機能)」、読むのは `app.js` の `kmBeta(key)`。矢印だけの経路は `paintRouteArrows` と `route-view.js` の `routeArrowMarks`、通路の点を出発地には `isStartableNode`・`roadStartHtml`(目的地には `isGoalableNode`・鍵 `betaRoadGoal`。Web だけ)、経由地には `isViaableNode`・`roadViaOn`・鍵 `betaRoadVia`(段 66。Web だけ。ON にすると「経由地を使う」も ON = `turnOnViaWithRoads`)。出す点は `autoPickPoints`(見取り図の網の点)・経由地にした点を間引かないのは `auto-route.js` の `simplifyAutoPath` の `stops`・共有では番号でなく場所 `r<階>~<x>~<y>`(作るのは `shareIdOf`、開くのは `sharedPlace`・`sharedStops`・`roadPointFromShare`、受け口は `index.php` の `KM_SHARE_ROAD_POINT`。アプリは読めないので `/index.php?` で渡す)、自分のメモは `src/Main/room-memo.js`(端末の中だけ)、ストリートビューは `api/map-data.php?panoramas=1`、ハイコントラストは `styles.css` の `data-km-contrast`、経由地を無制限に(段 23-2・鍵 `betaMultiVia`)は `app.js` の `routeVias`・`renderViaList`・`routeThrough`・並べ直し `orderViasShortest`(長さは案内と同じ網 `bestLeg` で測る。段 66)・共有 `viaShareParam`(`vias=`。読むのは `index.php` の `$kmFocusVias`)。アプリは `MapPreferences.kt` の `BetaFeatures`(経由地を無制限には段 23-3・鍵 `beta_multi_via`: `MapScreen.kt` の `routeViaNodeUuids`・`RouteSearch.kt` の `joinRouteLegs`・`usableVias`・`orderViasShortest`・一覧は `NodeInfoBottomSheet.kt`・`vias=` を読むのは `SharedMapLink.kt` の `sharedVias`)。場所の印を部屋の真ん中に(段 24・鍵 `betaRoomCenter`)は、計算が `area-segmentation.js` の `roomCenters`(試験 `scripts/js/area-segmentation.test.js`)・作るのは管理画面「地図の色分け」(`admin/assets/js/map-areas.js` の「部屋の真ん中だけ作る」・口 `admin/api/map-areas.php`)・記録は表 `km_map_area_centers`(`lib/area-paint.php` の `km_area_centers_*`)・配るのは `lib/map-data.php` の階の `roomCenters`(出している地点だけ)・見せるのは `app.js` の `displayPointOf`(印・経路の線の端・寄せ。曲がる所の数えは元の座標)。アプリ(段 24-2。段 26-5 で Release・鍵は外した)は `AreaSegmentation.kt` の `roomCenters`(区画 1 つの真ん中は `areaCenter`。Web の `areaCenter` と同じ)・`AreaRendering.kt` の `AreaRender.centers`・描く写しは `RoomCenterDisplay.kt`・使うのは `MapScreen.kt` の `shownMapNodes`・`shownRouteLines`。管理アプリの整列「部屋の真ん中へ動かす」(段 26-5・すべてのノード)は、決めるのが `AreaCenterAlign.kt` の `planAreaCenterAlign`(この階をまとめて・段 26-6 は `bulkCenterPoints`・`planFloorCenterAlign`。覚えは `AlignDialogMemory`・`AreaMapCache`)・区画の表は `AreaRendering.kt` の `buildAreaMap`・動かすのは `MapEditHistory.kt` の `alignNodesToAreaCenters`・画面は `AlignDialog.kt`(試験 `AreaCenterAlignTest`) |
| Markdown の記事(段 22。html.<本体>/md/<slug>/) | **記事はワークスペース(段 22-3。複数の md と画像)**: 表 `km_md_files`(1 ファイル 1 行。段 22 の記事は見る・書くときに `km_md_ws_ready` で README.md・en/README.md・根の画像へ移す)・入口の決め方 `km_md_pick_entry`・ZIP とフォルダの整え方 `km_md_ws_normalize`・URL はファイルの本当のパス(`/md/<slug>/guide/a.md`。入口は `/md/<slug>/`・英語は `en/`)・リンクと画像の解き方 `lib/md-render.php` の `km_md_ws_resolve`/`km_md_ws_find_image`・見せる側の振り分け `km_md_view_resolve`・管理画面の ZIP/フォルダ(nginx はこのページだけ 45m)。**/code/ から書く(段 22-2。管理者だけ。段 22-3 からフォルダを結び付ける)**: 拡張機能 `code-src/src/mdPublish.js`(純粋な部分 `mdPublishCore.js`・node の試験 `scripts/js/md-publish.test.js`・結び付けはプロジェクトの `km-articles.json` の `workspaces`・最後に合わせた印は localStorage `km-md-known:`)→ 口 `api/md-publish.php`(manifest・put_md・put_image・delete_file・rename_file・set_entry・render。nginx `km_md`)・本体のセッションで管理者を判定 `lib/admin-session.php`(権限の名前 `lib/admin-scopes.php`)・開いている画面の描き直し `html-host/md-live.js`(`/_md/live-2.js`。前の live-1 も同じ・変化の印はページごと `/_md/rev/<slug>/<パス>` で nginx `km_md_rev`)。見せる側 `lib/md-view.php`(`html-view.php` が `/md/`・`/_md/` を渡す。台本は live.js だけの CSP)・描き方 `lib/md-render.php` と `lib/md-render-alert.php`(composer の league/commonmark 2.10.7。コールアウト・タスク・画像の読み替え)・表と置き場 `lib/md-articles.php`(表 `km_md_articles`・`km_md_files`・段 22 の `km_md_images` は残す、ファイル `uploads/md/<public_id>/<sha256>`)・管理 `admin/md-articles.php`・サインインだけの記事の入口 `src/md.php`(札 → `/auth` → `__Host-KMHV`)・見た目 `vendor-web/github-markdown-css-5.9.0/`(`NOTICE.md`)と `html-host/md-page.css`・検査 `check.php md-pages`(見本 `scripts/fixtures/md-sample.md`) |
| ストリートビューの点(段 28-1。地点とは別の「360° を見られる点」) | 中身 `lib/street-view-points.php`(表 `km_street_view_points`。写真は `km_node_panoramas` に点の uuid `sv-…` で)・管理 `admin/street-view.php`・`admin/assets/js/street-view.js`。Web は `lib/map-data.php` の `streetViewPoints`・`api/map-data.php?panoramas=1` の `points`・`Main/app.js` の `renderStreetViewPoints`。アプリへは `api/app-map.php` → 封筒の `streetViewPoints`(`lib/app-map.php`)、アプリは `Panorama.kt`(`StreetViewPoint`)・`StreetViewPointRenderer.kt`・`MapScreen.kt`。取り込みで消す地点の写真は `lib/app-map-sync.php` が点へ移す。**歩く矢印と向きを決める道具**(段 59): 計算は `Main/panorama-viewer.js` の `walkLinks`・`carryYaw`・`headingFor`、見た目は `Main/panorama.css`(360° の画面全部。`styles.css` から移した)、向きの保存は `admin/street-view.php` の `photo_heading` → `lib/panorama.php` の `km_panorama_set_heading`。**まとめて取り込む**(段 61・計画書の段階 2)は、この PC の `scripts/street_view_3d.py`(3D から床・天井・壁を見つけ、目印 2 つで見取り図に合わせて manifest.json と写真を作る。床と天井は歩いた道筋の真下・真上で探す `level_layer`・往復した所をまとめるのは `pick_keyframes`(段 66)。見取り図は面積や距離を無視した図なので、出てくる高さと縮尺は目安。試験 `scripts/street_view_3d_test.py`)→ 管理画面の「まとめて取り込む」(`admin/assets/js/street-view-import.js`。下見は `parseManifest`・試験 `scripts/js/street-view-import.test.js`)→ 1 点ずつ `admin/api/street-view-import.php` → `lib/street-view-points.php` の `km_street_view_import_one`(近い点は `km_street_view_nearest`。記録 `map.street_view_import`) |
| ストリートビューは管理者だけ(段 72) | 判定は `lib/street-view-access.php` の 1 つ。印 `km_street_view_admin_until` は `index.php` が開くたびに立て直し、`sign-out.php` が外す。見る口は `api/map-data.php`(`?panoramas=1`・`?embeddings=1`)・`api/floor-image.php`(一覧の点・`layer=still`)・`api/panorama.php`(`?h=`。アプリは Bearer)・`api/app-map.php`。画面の切り替えは meta `km-street-view`(`Main/app.js` の `KM_STREET_KEYS`・`Main/map-tuning.js`)。来場者にも出すのは管理画面「地図データ公開設定」 |
| 教職員の氏名はサーバーに置かない(段 72) | `lib/occupant-policy.php`(書き出しから氏名の値だけ抜く)。入口は取り込み `lib/app-map-sync.php`・イベント用の添付 `lib/app-map-publish.php`・控え `lib/map-backup.php`・地図編集 `lib/map-edit.php`・教職員の提案 `lib/staff-nodes.php`。**12-25 より前の控えから戻したら `scripts/occupant-erase.php --yes`** |
| ストリートビューを 1 地点だけ、パスワードなしで見せるリンク(段 70) | 見る側 `street.php`(`Main/street-one.js` → `Main/panorama-viewer.js` の `photoSrc` の `oneToken`)・中身 `lib/street-one.php`(`km_settings` の `street_one_link`)・作る / 止めるは `admin/street-view.php`・`admin/assets/js/street-one.js`。nginx は `location = /street.php`(クエリをログに残さない)。**地図の錠は通らない**ので、返すのは選んだ 1 枚だけ |
| 学校の中をブラウザで歩く 3D(段 76。Unreal Engine の Wasm・限定リンク) | 入口 `walk.php`・中身 `lib/walk-link.php`(`km_settings` の `walk_link`・版は `walk/current.json`)・作る / 止めるは `admin/street-view.php` のカード。nginx は `nginx/default.conf.template` の `${KM_WALK_DOMAIN}` の server と `nginx/km/walk-headers.conf`。中身を送るのは `scripts/walk-push.ps1`(リポジトリにも配備にも入れない)。書き出しは `F:\KosenProject\3DGS\auto3dgs\unreal\web\package_web.ps1`(写しのプロジェクト `KosenRoomWeb`)。試験 `scripts/guards.test.php`・check.php の `walk` |
| 証明書に名前を足す(段 76) | PC で `scripts/cert.ps1`(引数なし。足りない名前を探して足す)。ホスト側は `scripts/host-cert.sh` の `missing`・`add` |
| Beta: 航空写真・詳細図の切り替えとストリートビューの試し(段 68) | 画面 `Main/map-layers.js`(計算は `KmMapLayers`・試験 `scripts/js/map-layers.test.js`)。点は `Main/app.js` の `kmSetTrialStreetPoints` → `renderStreetViewPoints`、写真の取り先は `Main/panorama-viewer.js` の `photoSrc`(`still` = 名前)。口は `api/floor-image.php` の `?layers=1`・`?layer=photo|detail|still&piece=…`(`lib/map-layers.php`)。絵は `Main/Picture/layers/`(DB なし・GitHub の控えには公開・非公開とも載せない)。作るのは `3DGS\auto3dgs` の `make_layers.py`・`make_street.py`・`make_dummy.py`。**段 73 から 1〜5 階・1920×960**: 作るのは `3DGS\作業_2\道具\street2.py make`(外す番号・場所と向きの直し・隠す所は `street_fix.json`)。角の先の点へは廊下の方角 `way`(`street.json`)で矢印を出す(`walkLinks`) |
| カメラの景色で今いる場所(段 20-C。Beta) | ページ `src/camera.php`(CSP `camera`)・`Main/camera-locate.js`・計算 `Main/camera-match.js`(試験 `scripts/js/camera-match.test.js`)・MediaPipe `src/vendor-web/mediapipe-1.2.2/`(`NOTICE.md`)。写真の特徴は管理 `admin/panorama-embed.php`(CSP `admin-camera`)・`admin/assets/js/panorama-embed.js`・`admin/api/panorama-embed.php`・`lib/panorama-embed.php`(表 `km_panorama_embeddings`)。一覧は `api/map-data.php?embeddings=1`。入口は `Main/entry.js`、アプリは `CameraLocate.kt`(WebView) |
| 見取り図から作る通路の網(段 25。1〜5F。段 27-1 で公開の地図の経路に Release・地図エディタは道ノードで探す) | 網を作る計算は `src/Main/auto-paths.js`(`buildAutoPaths`・線が交わる所をつなぐ `joinCrossings`・保存の形 `toWeb`。区画分けは `area-segmentation.js` の `segmentAreas`・`labelNear`。試験 `scripts/js/auto-paths.test.js`)・作って下見して置く管理画面 `admin/map-auto-paths.php` と `admin/assets/js/map-auto-paths.js`(口は「地図の色分け」と同じ `admin/api/map-areas.php` の `autoPaths`・`clearAutoPaths`。材料は `lib/area-paint.php` の `km_area_paint_inputs` の `name`・`nodeX`/`nodeY`・`roads`)・記録は表 `km_map_auto_paths`(`lib/auto-paths.php`。形を検める `km_auto_paths_normalize`・材料の印 `km_auto_paths_inputs_sig`・配る形 `km_auto_paths_public`)・配るのは `api/map-data.php?autoPaths=1`。公開の地図(段 25-2・鍵 `betaAutoPaths`)は、網と今の地点を合わせるのが `src/Main/auto-route.js`(`buildRouteGraph`・経路の自動の点を間引く `simplifyAutoPath`。試験 `scripts/js/auto-route.test.js`)・読むのは `app.js` の `kmSyncAutoPaths`・作るのは `rebuildAutoDijkstra`(自動の点は `graphData.nodes` に数えない形で足す)・探す順は自動の網 → 今の網(`routeThrough` の 4 つ目)・帯の一言は `autoRouteNote`・重ね表示は `renderGlobalEdges` の `km-auto-path`。段 26-3: 縦横にそろえて直角にするのは `auto-paths.js` の `rectifyLines`(1 組をそろえる・1b 段ずれ・2 直角の角・3 間の点を消す)・奥の部屋は `anteroomLink`(前室の中の点はつなぎの 4 つ目。網は v 2・作り方の版 `ALGO_VERSION` = `KM_AUTO_PATHS_ALGO`)・経路の前室の点は `auto:<階>:c:…`。段 26-4 の部屋の扉: 決めるのは管理アプリの道具「部屋の扉」(`Test/…/RoomDoors.kt`・`AdMapNode.doors`)・Web は表 `km_map_node_area` の列 `doors`(`lib/map-node-area.php` の `km_map_area_doors`)・網の材料の種の `doors`(`lib/area-paint.php`)・網は `auto-paths.js` の `manualDoorLink`(一覧は stats の `manual`)。段 29-1 の扉の向き: 扉は `[x, y, 向き]` も持つ(0〜359・画像の上 = 0°・時計回り)・アプリの窓は `Test/…/RoomDoorHeadingDialog.kt`・網は `manualDoorFind`(向きの扇を先に)・扇に無い扉は stats の `manual` の 4 つめ。段 29-2 の「1F の設定を写す」(扉・区画の矢印の先・区画の印を 2〜5F の同じ場所の部屋へ。区画の対応は IoU 0.7 以上): `Test/…/FloorCopy.kt`(`planFloorCopy`・`matchFloorAreas`)・窓は `FloorCopyDialog.kt`・試験 `FloorCopyTest`。段 29-3 の取り込みの下見を 1 件ずつ: `lib/app-map-convert.php` の `km_app_map_diff_details`(地点・経路・区画と扉・区画の印・階段の向き・企画の番号。氏名は値を出さない)・画面は `admin/map-sync.php` の「変わるところ(1 件ずつ)」・絞りは `admin/assets/js/map-sync-details.js`。段 27-2a のアプリ: 配る口は `api/app-auto-paths.php`(守りは `api/app-map.php` と同じ・つなぎは配る地図の地点だけ・印 `haveSig`)・アプリの座標へ直すのは `lib/app-auto-paths.php`(`km_app_auto_paths_build`)・アプリで読むのは `Test/…/AutoPathsClient.kt`(ファイル `auto_paths.json`。`WifiViewModel.refreshAutoPaths`)・合わせるのは `AutoRoute.kt`(`buildAutoRouteGraph`・`simplifyAutoRoute`。試験 `AutoRouteTest`)・使うのは `MapScreen.kt` の `autoRoute`・`searchRouteLeg`(網で見つからなければ今の道)。段 33-5: 扉の辺(合成した出入口・外へ出る扉と部屋どうしの扉の自動の点)と入れない場所は Web の `Main/auto-route.js`(`DOOR_EDGE_KINDS`・`noEntry`)・`route-view.js`(端を描かない)・アプリの `AutoRoute.kt`(`trimNoEntryRouteEnds`・`noEntryRouteEnd`)。アプリの扉の形と合成した出入口は `MapDoors.kt`(`mergeDoorEntrances`。試験 `MapDoorsTest`)。段 33-6: 扉の線を描くのは Web の `Main/app.js` の `renderDoorLines`(色は `map-style.js` の `DOOR`)・アプリの `GeneralMapNodeRenderer.kt` の `drawDoorLines`。扉の英語の名前は `lib/english-names.php` の `km_english_names_apply_app`。段 30-6: 向きのある扉から直角に網の線へ・部屋どうしの扉(隣の部屋を通す)は `auto-paths.js` の `castDoor`・`straightLink`・`interRoomLink`(作り方の版 3。`lib/auto-paths.php` の `KM_AUTO_PATHS_ALGO` と同じ)。段 31: 網の線が壁を突き抜けないように、間引いた区間に骨格の点を戻すのは `auto-paths.js` の `keepInside`(`buildAutoPaths` の `walkOk`。作り方の版 4)。段 32: 利用者の指示書「ドアと経路」の配置と試験 T1〜T9 は `src/scripts/js/door-spec.test.js`(網を作って Web の経路で扉の並びを比べる)。段 32-2: 扉の確かめ(この扉の先・V1〜V4・扉を決めていない部屋 V6)は `auto-paths.js` の `checkRoomDoors` → 網の stats の `doorChecks`・`autoDoorRooms`(`lib/auto-paths.php` の `km_auto_paths_stats`)→ 下見の一覧(`admin/assets/js/map-auto-paths.js`)とアプリ(`lib/app-auto-paths.php` の `checks` → `AutoRoute.kt` → `DoorChecks.kt`・診断 `MapDiagnostics.kt`・扉の窓 `RoomDoorHeadingDialog.kt`)。作り方の版 5。段 32-3: 階ごとの「扉は手で付けたものだけ」は `buildAutoPaths` の `input.manualOnly`(つながらない理由 `no-manual-door`・`manual-failed`)・置いた網の `paths.opts.manualOnly`(`km_auto_paths_normalize`・`km_auto_paths_attach`)・管理画面の行のチェック(`admin/assets/js/map-auto-paths.js`)。段 32-4: 部屋の通り抜け(自動 / 通れる / 通れない)は表 `km_map_node_area` の列 `pass_through`(`lib/map-node-area.php` の `km_map_area_pass`)→ 公開の地図の地点の `passThrough`(`lib/map-data.php`)・網の材料(`lib/area-paint.php`)→ 経路 `Main/dijkstra.js` の `isAvoidedRoom`・網 `auto-paths.js` の `noPassLabels`・下見の一覧「通り抜けを決めた部屋」。アプリは `Test/…/PassThrough.kt`(窓の部品・診断)・`RouteSearch.kt` の `isAvoidedRoom`・`AdMapNode.passThrough`。段 32-5: 行き止まりを延ばす所は `buildAutoPaths` の rectify の後(`DEAD_END_MIN`・`DEAD_END_MAX`)・自動の扉を直角に下ろすのは `autoDoorLink`(`doorsOf` の面の向き `d`)。作り方の版 6。段 32-6・32-7(管理アプリの道具「部屋の扉」): 白い点は選んでいる部屋だけ `showDoorDot`・扉を拾う `roomDoorAt`・壁へ寄せる `snapDoorToWall`・壁をまたがない線を断る `strokeCrossesWall`・壁に沿って動かす `slideDoorAlongWall`/`movedRoomDoor`(`Test/…/RoomDoors.kt`)、長押しとドラッグは `MapGesture.kt`、区画の表は `AdMapScreen.kt` の `roomDoorAreaMap` |
| 扉の線(段 33。正本は利用者の色分けの画像の入口の印。画像はサーバーに置かない) | 表と検め・合成は `lib/map-doors.php`(表 `km_map_doors`)。網と一緒に置く `lib/auto-paths.php` の `km_auto_paths_save`(口は `admin/api/map-areas.php`)。公開の地図は `lib/map-data.php` で外へ出る扉と名前のある扉を `entrance` の地点として合成し `doors` を返す(地図編集では合成しない)。アプリへ配る地図は `lib/app-map-convert.php` の `km_app_map_from_web` が `doors` を載せる。作るのは管理画面「通路の網」(`admin/map-auto-paths.php`・`admin/assets/js/map-auto-paths.js`。色分けの画像を選ぶ・扉の一覧・乗り継ぎの組の案)。画像の読みと扉の id は `Main/auto-paths.js` の `paintKinds`・`comparePaint`・`assignDoorIds`・`suggestTransferPairs`。名前・英語の名前・接続 ID を直す口は `admin/api/map-areas.php` の `doorEdits`(`km_map_doors_edit`)。段 33-7(出入口・壁ノードの廃止): 建物の出入口の扉の候補は `km_map_doors_entrance_choices`(地図編集の材料 `entranceDoors`)・保存は `admin/api/map-edit.php` の `node.display` が `km_map_doors_find_entrance`・Web の種類の決まりは `lib/map-edit.php` の `KM_MAP_RETIRED_NODE_TYPES`・管理アプリは `BottomToolbar.kt` の `RETIRED_TOOL_MODES` と `NodeEditDialog.kt` の `retiredTypeChoices`。記録は Website の `マップ_扉の線と壁・出入口ノードの整理.md` |
| 区画の矢印(管理アプリで塗る区画を矢印で指す。段 20) | Test の `AreaArrows.kt`、サーバーは `lib/map-node-area.php` の `point_x`・`point_y`、Web の塗りは `lib/area-paint.php` |
| 地点の印・札の大きさと拡大の範囲(アプリと同じ数を端末の実の画素で。段 8-1) | `src/Main/map-style.js` の `APP_PX`・`px()`・`scaleForZoom`/`zoomForScale`・`MIN_SCALE`/`MAX_SCALE`、印は `app.js` の `nodeBox`・`nodeIconHtml`、札は `styles.css` の `.km-label`(`--km-dp`)。元の数は Test の `GeneralMapNodeRenderer.kt`・`LabelLayout.kt`・`MapTransformState.kt` |
| 左の引き出し(場所の詳細・一覧) | `src/Main/km-sheet.js` |
| 「ダウンロード・設定」パネル | `src/Main/panel.js` |
| アイコン(段 42) | 絵は `src/Main/icons.svg`(Material Icons)。JS は `src/Main/icons.js` の `kmIcon`・`kmIconText`・`kmIconHtml`、PHP は `lib/assets.php` の `km_icon` |
| 英語 | `src/Main/i18n.js`・英語の名前は `lib/english-names.php`(表 `km_english_names`) |
| 名前の札の置き方 | `src/Main/label-layout.js`・`app.js` の `declutterLabels` |
| 見た目(色・大きさ・スマホ幅) | `src/Main/styles.css` |
| 地図データを画面へ埋める | `lib/map-data.php` の `km_map_data()`(`#km-map-data` に JSON) |
| 地図データの編集(管理) | `admin/map-editor.php`・`lib/map-edit.php`(`?node=<id>` でその地点を開く) |
| 地図編集の元に戻す・やり直す(段 44) | `lib/map-edit-history.php`(表 `km_map_edit_history`・管理者ごと直前 20 手・7 日・今の DB が「後」と同じときだけ戻す・氏名は持たない)・API は `admin/api/map-edit.php` の `history.undo` / `history.redo`・ボタンと Ctrl+Z / Ctrl+Y は `admin/assets/js/map-editor.js`・アプリの帯の組は Test の `BottomToolbar.kt` の `toolGroupsFor` |
| アプリの配布と受け箱のタブ・流れの 1 行(段 45) | 頭は `admin/_inc/partials/app-tabs.php`(`$kmAppTab` = dist / inbox)・中身は `lib/app-flow.php`(`km_app_flow_summary` は純粋関数・`km_app_flow_load` は読めないものを「読めません」に)・画面は `admin/downloads.php`(配布中)と `admin/apk-inbox.php`(受け箱。メールの URL と POST はそのまま)・辞書は `page.appFlow.*`・`page.apkInbox.*` |
| 地図の色分けの色(段 30-2 から空白は屋内なら灰・外は緑) | 色は `Main/area-segmentation.js` の `AreaPalette`・`colorOf(kind, debug, outdoor)`・`blankOf`(アプリは Test の `AreaSegmentation.kt` の `AreaPalette`。値をそろえる)・塗って置く画面は `admin/assets/js/map-areas.js` の `paintFloor`(外か = `lib/area-paint.php` の `outdoor`)・試験 `scripts/js/area-segmentation.test.js` |
| 地図データの点検(届かない地点・重複・表記の揺れ・英語の名前) | `admin/map-check.php`(点検は読むだけ。書くのは見せ方の CSV の取り込みだけ)・`lib/map-check.php`(経路と同じつながりの見方。段 30-1 から、網を置いた階は網の点・線・links でも数える = `km_map_check_auto_paths`・`km_map_check_auto_linked`。段 33-7 から扉も: 出入口になる扉を地点に混ぜる `km_map_check_merge_doors`・網の扉は網の点と両側の地点をつなぐ) |
| 経路のデバッグ「位置ノードを全て繋ぐ」とおかしい経路の報告(段 36-1。管理者だけ) | 画面 `Main/route-debug.js`(index.php がサインインした人にだけ読ませ、口の `state` が通ったら左下に「🧪 デバッグ」。管理者のときは経路の帯の 🐞 もいまの経路の報告になる)・計算と怪しさ(部屋を通る・遠回り 2.5 倍・経路なし)は `Main/route-debug-core.js`(試験 `scripts/js/route-debug.test.js`。アプリの `RouteDebug.kt` と同じ決まり)・経路を引く口は `app.js` の `window.kmRouteDebugApi`(案内と同じ網 → 今の網)・階の知らせ `km:floor`。速さ(12-10 の割り込み): 出発点ごとに 1 回の探索 `Main/route-debug-solver.js`(建物の出入口の選び方は `dijkstra.js` の `bestDoorRoute` を共有)・並行は `Main/route-debug-worker.js`(版付きの URL は route-debug.js のタグの `data-km-worker`・`data-km-worker-deps`)・試験 `scripts/js/route-debug-solver.test.js`。報告の口 `api/route-report.php`(アプリは Logto の管理者・Web はセッションの管理者と CSRF。nginx の `location = /api/route-report.php`)・表 `km_route_reports`(`lib/route-reports.php`。消さず「済み」)・管理画面 `admin/route-reports.php`(地図で開く = `/?from=&to=`)。アプリ(段 36-4・管理ビルドだけ)は Test の `RouteDebug.kt`(判定と並行の計算。決まりは route-debug-core.js と同じ)・`RouteDebugUi.kt`(表示調整の「経路のデバッグ(管理)」・帯・一覧・報告の窓)・`RouteReportClient.kt`(送る)・試験 `RouteDebugTest.kt` |
| 塗った区画を押して地点を選ぶ(段 36-2。Release)・Beta「建物は名前だけ」(鍵 `betaFacilityText`) | 判定は `Main/area-pick.js`(押した点を含む `roomCenters` の箱を小さい順に見て、塗りの画像で押した所から同じ色が部屋の真ん中まで続くものを選ぶ。試験 `scripts/js/area-pick.test.js`)・つなぎは `app.js` の `pickAreaAt`(地図の click。地図編集・経路のデバッグを開いている間は効かない)と `areaPickLoad`(今の階の塗りを canvas で読む・`km:floor` で先読み)。建物は `app.js` の `createNodeMarker` の `textOnly`(図形を空・札は `.km-label-text-only`。`styles.css` の末尾)。アプリ(段 36-4)は Beta `beta_facility_text`(`MapPreferences.kt` の `BetaFeatures.facilityTextOnly`)・描くのは `GeneralMapNodeRenderer.kt` の `drawGeneralMapNodes(facilityTextOnly)`|
| **アプリの地図の画面**(段 74 で 1 つの関数から分けた。フォルダは `Test\app\src\main\java\com\ito\kosenmap\`) | 入口と本体 `MapScreen.kt`(アクセスコードの窓・見る位置・Canvas の描画・経路の計算・部品の並べ方だけ)・共に使う状態 `MapScreenState.kt`(窓の開け閉め・選んだ地点・経路の端・いまの経路 `MapRouteInfo`)・会期の境目と共有のリンクとセンサー `MapScreenEffects.kt`・開く窓 `MapScreenDialogs.kt`・上と下の帯と知らせ `MapScreenBars.kt`・地点の詳細と 360° の写真 `MapNodeSheet.kt`・AR `MapArLayer.kt`・経路のデバッグ `MapRouteDebugLayer.kt`。**足す物は `MapScreenContent` に直に書かず、部品のファイルへ**(大きさは試験 `MethodSizeTest` が見張る)。部品は中身が同じ間は描き直されないので、**部品が読む値は Compose の状態で持つ**(`MapScreenStateTest`) |
| 「アプリと同じ画面」(段 36-3 で Beta → 段 38-5 で正式 → **段 41 で通常の画面を消した**。Web の公開の地図だけ) | 本体 `Main/app-ui.js`(左下の「検索」と窓「地点を探す」・詳細の下の経路の一行・経由地の ↑ ↓ × と近い順・道順・「↗ 経路を共有」・経路の設定を移して出す・外から開く口 `window.KmAppUi.openSearch(text)`)・見た目は `Main/styles.css` の `[data-km-app-ui]` の節(写す元はアプリの MapChrome.kt・MapScreen.kt・NodeSearchDialog.kt・NodeInfoBottomSheet.kt)・印は `index.php` の `<html data-km-app-ui>`(いつも付く)・経路の設定の置き場は `index.php` の `#km-route-options-home`(隠してある)・口は `app.js` の `window.kmAppUiApi`(routeInfo・resetRoute・focusPathIndex・removeSingleVia・moveVia・removeVia・optimizeVias・swapEnds・shareRoute)と知らせ `km:app-ui-route`・`km:route-render`・`km:route-hint`・`km:via-change`・経路の端は状態 `routeStartLabel` など・経路を引くのは `runRoute()`・候補とジャンルは `window.kmEntryApi`(search・suggest・genres・showGenre)・前に探した言葉は `KmUserHistory.recentSearches`・消す前の写しは `Old/stage41-hidden-ui-20261214/` |
| 地点ごとの見せ方(地図に出さない・優先度・部屋の大きさ・通路の点検を外す・建物の出入口。段 7) | 表 `km_map_node_display`・`lib/map-node-display.php`(CSV の下見と適用も)・地図エディタの「地図での見せ方」・公開は `Main/app.js`・`Main/map-style.js`・建物 → 出入口の経路は `Main/dijkstra.js` の `findRoute`・アプリは Test の `NodeDisplay.kt` |
| アプリへの配信 | `admin/map-publish.php`・`lib/app-map-publish.php`(組み立ては `km_app_map_build_release`)・`api/app-map.php` |
| アプリの地図の取り込み・Website からの書き出し | `admin/map-sync.php`(書き出しは `?export=1`)・`lib/app-map-sync.php`・`lib/app-map-publish.php` の `km_app_map_export`・パスワードの包み(開く・付ける)は `admin/assets/js/map-file-unlock.js`(アプリの `BackupCrypto.kt` と同じ形) |
| アプリとの変換 | `lib/app-map-convert.php`(両方向) |
| パスワードの決まりの文・アカウント変更の断り方(段 52) | `src/lib/logto-account.php` の `KM_LOGTO_PASSWORD_HINT`(Logto Console の設定と揃える)・`km_logto_account_explain`(一般の人と管理画面で文を分ける)。画面は `src/account.php`・`src/admin/profile.php` |
| 同時の編集の守り(段 53) | `src/lib/edit-guard.php`(`km_edit_hash`・`km_edit_save`・`KmEditConflict`)・断ったときの箱 `src/admin/_inc/partials/edit-conflict.php`。比べる値は各 lib の `KM_*_EDIT_KEYS`。地点は `src/admin/api/map-edit.php` の `$guarded` と `assets/js/map-editor.js` の `opened` |
| 管理画面の長いページ・狭い画面(段 53) | `src/admin/assets/js/km-layout.js`(`km-table-cards`・`data-km-more`・`data-km-filter`・`km-fold`・`data-km-checked`)と `assets/css/km-admin.css` |
| 管理画面の字の濃さ・色の決まり・スマホの表(段 77-1) | `src/admin/assets/css/km-admin.css` の「段 77-1」の塊(色は用事か異常があるときだけ・`code` は本文の色・表は `km-table-cards`・名前と操作の欄は `km-card-wide`)。比は `scripts/check.php` が色の値から計算して見る |
| 見取り図に線と点を重ねる部品(段 77-2) | `src/admin/_inc/floor-plan.php`(`km_admin_floor_plan` = 絵の URL と座標の範囲、`km_admin_floor_plan_svg` = 重ねる SVG。純粋関数)・見た目は `assets/css/km-admin.css` の `.km-plan`。点に `rank`・`weight` を付けると順位の丸(段 77-5)。使う所: ダッシュボード・点検の「届かない地点」・チャートの「よく行かれた場所」 |
| 配った日から期限までの線(段 77-3) | `src/admin/_inc/release-line.php`(`km_admin_release_tone` = 色、`km_admin_release_line` = SVG。純粋関数)・位置は `lib/app-map.php` の `km_app_map_release_elapsed_percent`。使う所: ダッシュボード・地図の配信 |
| 氏名の欄を 0 件の間は隠す(段 77-3) | `src/lib/occupant-policy.php` の `km_occupant_names_exist`(読めなければ true)。使う所: `admin/map-events.php`・`event-setup.php`・`_inc/event-setup-status.php` |
| 利用者の停止と再開(段 53) | `src/admin/users.php`・`src/lib/logto-management.php` の `km_logto_suspend_refusal`・`km_logto_user_set_suspended` |
| 規約・ポリシーの目次(段 52) | `src/lib/legal.php` の `km_legal_toc`・外枠 `src/lib/legal-page.php`・見た目 `src/Main/document.css` |
| 経路を出せないときの知らせと「近くまで案内」(段 49) | 理由と候補は `Main/app.js` の `runRoute`・`routeFailureMessage`・`nearbyReachable`、行けるかは `Main/dijkstra.js` の `reachableFrom`・`canReach`、画面は `Main/app-ui.js` の `showNotice`(詳細が開いていれば経路の節)。地図の余白は `app.js` の `mapFitPadding` と `drawPath` |
| 地図の上の部品を重ねない置き方・経路の収め方(段 79) | `Main/app-ui.js` の `placeCard`(「使う階」→ `placeCardBox` → `placeBuildingBar` → `placeFloors` の順)・横画面の知らせは `Main/top-bar.js` の `km:top-bar`。経路を画面に収めるのは `Main/app.js` の `drawPath` の `fitRoute`(拡大の動きの途中に出すと Leaflet が捨てるので `afterMapZoom` を通す)・余白は `mapFitPadding` |
| ログアウト(地図と管理画面の両方から出す)・出たあと「戻る」で見せない(段 48) | 印は `lib/device-mark.php`(Cookie `__Secure-KMDEV`・出た印のファイル `kmout_*` はセッションの置き場)・見るのは `lib/session.php` の `km_session_start`・置くのは `sign-out.php` と `account.php`。「戻る」は `Main/back-refresh.js` + `api/session-state.php`(試験 `scripts/js/back-refresh.test.js`)。私的な画面には `km_device_private_page_tags()` を入れる。無いページの画面は `src/404.html` + `docker/php/apache-km.conf` |
| イベントモード(通行止め・一時地点) | `lib/map-events.php`・`admin/map-events.php` |
| 現在地の QR | `lib/here-qr.php`・`admin/map-here-qr.php`・地図側は `app.js` の `hereFromUrl` |
| 読み・別名 | `lib/search-aliases.php`・CSV は `lib/search-alias-csv.php` |
| 階と平面図 | `lib/map-floors.php`・`admin/map-floors.php`・`lib/building-floors.php` |
| CSP・見出し(ヘッダー) | `lib/csp.php`・nginx の `nginx/km/*.conf` |
| サインイン | `logto_guard.php`・`logto-client.php`・`lib/logto-*.php` |
| ログイン API キー(段 27-2b。管理アプリに Logto なしで入る・生体認証必須・既定 OFF) | 仕組み `lib/login-keys.php`(表 `km_login_keys`・`km_login_key_nonces`・`km_login_key_tokens`。ON/OFF は km_settings の `login_keys_enabled`)・口 `api/login-key.php`(challenge・bind・login・logout。外れは錠 login-key)・管理画面 `admin/login-keys.php`・札(`kmt_`)は `logto_guard.php` の `logto_principal()` の頭で分ける。アプリは `auth/logto/LoginKeyAuth.kt`(Keystore の EC 鍵と BiometricPrompt)・`LogtoAuthManager`・`MainActivity` |
| 管理画面の外枠 | `admin/_inc/`(partials は左のメニューなど) |
| ダッシュボードの「今やること」(段 37-5) | `admin/index.php`・数え方 `admin/_inc/todo.php`(各画面と同じ関数を呼ぶ。書き込みの権限がある人だけ・0 件は出さない)・セットアップの印は `admin/_inc/event-setup-status.php` の `km_event_setup_collect`(`event-setup.php` と同じ) |
| ダッシュボードの数の箱の色・地図の期限の線(2026-12-27) | `admin/index.php`・見た目は `admin/assets/css/km-admin.css` の `.km-tile` と `.km-map-*`・線の位置は `lib/app-map.php` の `km_app_map_release_elapsed_percent`・サービスのアイコンの色は `admin/assets/js/services.js` の `compactCard`(止まっているときだけ赤) |
| 管理画面のメニューの検索 Ctrl+K(段 37-5) | 一覧と別名 `admin/_inc/partials/sidebar.php`(`$groups` から作る `$menuIndex`)・引く `admin/assets/js/menu-search.js`(試験 `scripts/js/menu-search.test.js`)・文言 `admin/assets/i18n/*.js` の `side.search*` |
| 自己検査 | `src/scripts/check.php`(文言を見ている検査があるので、直したら合わせる)。認証とリンクの守りが**本当に断るか**は `src/scripts/guards.test.php`(組 `guards` が別のプロセスで流す。段 73)。試験が守りの壊れに気づくかは `scripts/kowasu_shiken.py`(写しを 12 か所壊して流す。この PC だけ・1〜2 分。書き方を変えたら ITEMS も直す) |
| JS の試験 | `src/scripts/js/*.test.js`(node で流す) |
| ホストの定期処理 | `scripts/host-*.sh`・入れるのは `scripts/host-updates-setup.sh` |
| 配備 | `scripts/deploy-to-host.ps1`(送るファイルの確かめ `$mustContain` もここ) |
| 改ざんの見張り | `scripts/host-integrity.sh`・手元は `scripts/check-integrity.ps1` |
| コンテナ | `compose.yaml`(+ `compose.vps.yaml`)・`docker/*/Dockerfile` |
| Logto の Node の差し替え(段 47・2026-12-18・CVE-2026-143945。正式版が出るまでのつなぎ) | 像 `docker/logto/Dockerfile`(Logto 1.47.0 + node 26.15.1 の実行ファイル)・compose の logto は `build:`・auth の本文の上限は `nginx/default.conf.template` の auth の server・戻し方と正式版が出たときの手順は `docs/05-containers.ipynb` §6 |
| この PC で一式を動かす(段 21。Docker Desktop・Hyper-V) | `scripts/desktop-local.ps1`(setup・up・seed・logto・down)・重ね `compose.desktop.yaml`・Logto の組み立て `src/scripts/local-logto-seed.php`・置き場 `C:\KosenMapLocal`(リポジトリの外)・手順 docs/13 §12 |
| 取扱説明書 | `docs/00〜22-*.ipynb`(`.md` は `docs/status.md` だけ) |

## 3. 場所ごとの役割

### src/(web コンテナの中身)

- **公開ページ**: `index.php`(地図)・`faq.php`・`posters.php`・`qr.php`・`notice.php`・`terms.php`・`privacy.php`・`contact.php`・`account.php`
- **入口が別のもの**: `guest.php`(お試しリンク)・`share.php`(ファイル共有)・`html.php` と `html-view.php`(HTML 展開)・`relay.php`(Web 中継)・`md.php`(Markdown の記事のうちサインインした人だけのもの)・`embed/`(地図の埋め込み)
- **`Main/`**: 公開ページの JS と CSS。地図の主役は `app.js`。
- **`api/`**: JSON の口。中身はたいてい同じ名前の `lib/*.php` にある(例: `api/weather.php` → `lib/weather.php`)。
- **`lib/`**: 仕組みの本体。管理画面と API の両方から使う。
- **`admin/`**: 管理画面。1 ページ 1 ファイル。中身は `lib/` に置く決まり。
- **`config/`**: `*.example.php` が見本。`*.local.php` は秘密(読まない・送らない)。
- **`scripts/`**: `check.php`(自己検査)・`js/`(JS の試験)・`fixtures/`。
- **`code/`・`editor/`**: Web Code Editor の組み立て済み(元は `code-src/`・`editor-src/`)。

### それ以外

- **`nginx/`**: 入口。`default.conf.template` が本体、`km/` に共通の部品(proxy-web・maintenance・cloudflare-real-ip など)。本体の `/.well-known/assetlinks.json` と `/.well-known/security.txt`(Expires を毎年延ばす。check.php が 60 日前から落ちる)もここで返す。
- **`docker/`**: 像の作り方。`docker/php/Dockerfile` は注記だけ直しても検査の ☆ が出る(触るときは注意)。
- **`jinro/`**: 人狼ゲーム(段 16)。`src/GameMaster.php` が進行、`src/CpuPlayer.php` が CPU、`sql/migrations/` が移行。くわしくは `docs/21-jinro.ipynb`。
- **`web-relay/`**: Web 中継(段 17。FastAPI)。`app/main.py` が入口(17-2・17-3 も本番で動いている。12-14 に本番と手元が同じことを確かめた)。入口は Web が `src/relay.php`、アプリが `src/api/relay-ticket.php`(段 39。Bearer で札。判定は `lib/relay.php` の `km_relay_app_decision`。アプリ側は Test の `RelayBrowser.kt`・`RelayClient.kt`・`RelayVpnService.kt`)。**通り道(段 40)**: `app/tunnel.py`(`/tunnel/auth` で札を通り道の札に替え、WebSocket `/tunnel` で相手のサイトへバイトをそのまま流す)。**通すポートと UDP(段 46-2)**: 設定は管理画面 `src/admin/relay.php`(表 `km_relay_settings`・`km_relay_port_users`。`lib/relay.php` が札に入れる)→ `app/ports.py`(いつも断るポート)・`app/tunnel_udp.py`(`/tunnel?mode=udp`)。説明は docs/22 §1-3。札は `tunnel.ito4.jp/api/relay-ticket.php` に `{"kind":"tunnel"}`。nginx は `tunnel.<ドメイン>` の server。アプリは Test の `relayvpn/`(「高専マップ 中継 VPN」。入り口は 2 つ: プロキシを使うアプリ = `LocalProxy.kt`、使わないアプリ = 版 8 の経路 `HevTunnel.kt` → `Socks5Front.kt`・名前は `TunSniff.kt`。枠と WebSocket は `TunnelClient.kt`、知らされたポートは `PortSet.kt`、UDP は `UdpRelay.kt`、回線への出方は `LinePath.kt`、診断ログは `RelayLog.kt`、同梱の部品は `libs/`・表示は `assets/licenses.txt`)・共有のコードは Test の `shared/`。説明は docs/22 §1-2。
- **`guide-llm/`**: 案内チャットの LLM の門番(自宅 PC)。`server.py`。
- **`scripts/`**: この PC から流す `*.ps1` と、ホストで動く `*.sh`。`-Help` で使い方が出る(`km-help.ps1`)。
- **`code-src/`・`editor-src/`**: Web Code Editor の元(Vite)。

## 4. 地図(src/Main/app.js)の主な関数 — 経路まわり

| 区分 | 関数・場所(行は 11-22 時点) |
|---|---|
| 経路パネルの開け閉て | `setSearchPanelCollapsed` 467・`openRoutePanel` 2699(フォーカスの予約 2706) |
| 見つからないときの言葉 | `routeFailureMessage` 2416 |
| 経路を始める | `searchBtn` の click 2600(alert は 2613・2617・2662) |
| 経路を消す | 入れ直し 2667・`clearRoute` 2714・帯の ✕ 2728 |
| 札 ⇄ 地点 | `getLabelForNode` 2979(「[2F] 」を付ける)・`resolveNodeByLabel` 2998 |
| 線を描く | `drawRouteLine` 3506・`paintRouteRun` 3527 |
| 曲がり角・目印 | `computeRouteTurns` 3600(候補 3607)・`markRouteNodes` 3630 |
| 案内の札 | `drawRouteGuides` 3680・`renderStairGuides` 3719(出す拡大 3714) |
| 経路を描く本体 | `drawPath` 3744(線の点 3759・ピン 3771・`fitBounds` 3816) |
| 出発・到着を決める | `setAsLocation` 3912 |
| 現在地(QR) | `hereNodeId` 3969・`setHere` 3979・`hereFromUrl` 4012 |
| 地点の札 | `routeNodeLabel` 4082 |
| 案内の帯 | `buildRouteSteps` 4103・`renderRouteFloors` 4159・`renderRouteBar` 4198(番号 4243・「目的地」4252) |
| 位置を直す | `togglePositionPick` 4273(文 4215)・`pickCandidates` 4297・`renderPickCandidates` 4313 |
| 場所へ飛ぶ | `goToPlace` 4558 付近(`setView` は拡大 2 以上)・4566 |
| 最初の画面からの口 | `kmEntryApi.route` 4687 |
| 検索 | `attachSearch` 4720(フォーカス 4790・候補 4755)・上限 12 は 4672 |
| ジャンル | `KM_GENRES` 4870〜4883(判定 4910・隠す 4940)・`showCategoryResults` 4949 |
| 収める | `mapFitPadding` 1609・`refitCurrentFloor` 1742・`applyFit` 1847 |
| 名前の札 | `declutterLabels` 2157〜2272・6 文字で切る 1013 と `shortPoiName` 3138・詳細の「部屋番号」1290 |

ほかのファイル:

- **`route-view.js`**: `routeTurns` 156(「引き返す」180)・`turnLandmark` 195・`turnPhrase` 221
- **`user-history.js`**: `renderPanel` 322〜383・`km:route` の受け 440・`routeLabel` 280・`floorName` 228・`onReady` 485〜524(共有の印 496・前回の経路を尋ねる 512〜522)
- **`index.php`**: `$kmFromShare` 274 付近・ジャンルの札 641〜655・経路パネル 665・下のボタンの列 775〜827・階のボタン 843
- **`entry.js`**: 最初のボタンへのフォーカス 93〜105・4 つのボタン 57〜64・例の言葉 153
- **`map-tuning.js`**: 見出し 157・くわしい項目 192〜241・歯車 317

### 端末に覚えるもの(localStorage / sessionStorage)

| 名前 | 中身 |
|---|---|
| `km-user-map-data` | 履歴とブックマーク(サインイン中はサーバーと同期) |
| `km-map-tuning-v1` | 表示調整 |
| `km-user-map-route-choice:…` | 経路の選び方 |
| `km-route-resume` | 「開いたときに前回の経路を聞く」(既定 OFF。段 1 で足す) |
| sessionStorage `km-route-resume-asked` | このタブで前回の経路を尋ねたか |

## 5. Android(Test リポジトリ)

- **場所**: `app/src/main/java/com/ito/kosenmap/` に Kotlin がまとまっている。フレーバーは `visitor`(来場者)と `admin`(管理)。**直したら両方**組み立てる。
- **組み立て**: `scripts/build-release.ps1` の 1 本(`-Push` で受け箱まで・`-DebugOnly`・`-CheckOnly`)。配布は `scripts/apk-push.ps1`。
- **中継 VPN の配布**(段 40-5): `-RelayVpn` で作り、**管理画面からだけ**配る。種類は `src/lib/distributables.php` の `apk_relayvpn`(`adminPageOnly`。公開の `api/download.php`・`api/app-update.php` は出さない)・取る口は `src/admin/dist-download.php`・欄は `src/admin/downloads.php`。
- **中継 VPN の使ったポートと案内**(段 46-3・版 11): 数えるのは Test の `relayvpn/.../PortUsage.kt`(通した・通らなかった・管理画面に貼れる形)・Chrome も選ぶ案内は `AppHints.kt`(`OPENS_CHROME`)・画面は `MainActivity.kt` の `PortUsageSection`。
- **版**: versionCode は 1000000 + 版。
- **主なファイル**:
  - `MainActivity.kt`(入口)・`MapCanvas.kt`(地図を描く)・`MapDataRepository.kt`(地図データ)
  - `EntryScreen.kt` と `EntryGenres.kt`(Web の `entry.js` と `KM_GENRES` に対応)
  - `LabelLayout.kt`(Web の `label-layout.js` に対応)・`AppLanguage.kt`(Web の `i18n.js` に対応)
  - `MapAutoCheck.kt`(地図の新しい版を確かめる)・`AppUpdater.kt`(アプリの更新)
  - `positioning/`(Wi-Fi などの測位)・`auth/logto/`(サインイン)
- 全部の一覧は `Test/FILE-INDEX.md`。

## 6. 秘密の扱い

- `.env`・`*.local.*`・`config/*.local.php`・`logto_config.php`・`guide-llm/*.env`・鍵は**読まない・送らない・表示しない**。一覧の台本も名前だけを並べる。
- Website の GitHub の控えは**公開**。一覧の台本は IP アドレスを `<IP>` に伏せる。送る前の検査は `scripts/push-github-all.ps1`。
