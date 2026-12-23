/*
 * 経路の見せ方の計算(2026-10-24、利用者の指示)。**純粋関数だけ**(DOM も地図も触らない)。
 * Main/app.js が画面の座標を渡して使い、src/scripts/js/route-view.test.js が Node で試す(search-rank.js と同じ形)。
 *
 * ## splitRouteByObstacles —— 線が地点や札に重なる所を見つける
 * 「ルート案内をしたときにルートの線が被っていたら、透明度を上げる(60〜80%)」。
 * 経路の線は地点の印より上の層に描く(Main/app.js の pane kmRouteLine)ので、重なると地点が隠れる。
 * 折れ線を、画面の座標で「障害物(地点の印・札の箱)に重なる区間」と「重ならない区間」に分ける。
 * 重なりは線の**中心線**で見る(太さのぶんは pad で箱を広げて足す)。
 *
 * ## routeFloorSequence —— 経路が使う階
 * 「ルートを設定したときに、使用する階を常時表示」。経路の地点の階を順に並べ、続けて同じ階は 1 つに畳む
 * (1F → 3F → 1F のように、戻ってくる階はもう一度出す)。
 */
(function (root) {
    'use strict';

    /**
     * 線分 p0→p1 のうち、箱 rect({left, top, right, bottom})の中にある部分。
     * 線分の割合 [t0, t1](0〜1)で返す。かからなければ null(Liang–Barsky の切り取り)
     */
    function clipSegment(p0, p1, rect) {
        const dx = p1.x - p0.x;
        const dy = p1.y - p0.y;
        let t0 = 0;
        let t1 = 1;
        const edges = [
            [-dx, p0.x - rect.left],
            [dx, rect.right - p0.x],
            [-dy, p0.y - rect.top],
            [dy, rect.bottom - p0.y],
        ];
        for (let i = 0; i < edges.length; i++) {
            const p = edges[i][0];
            const q = edges[i][1];
            if (p === 0) {
                // 辺と平行。外側なら、かからない
                if (q < 0) return null;
                continue;
            }
            const r = q / p;
            if (p < 0) {
                if (r > t1) return null;
                if (r > t0) t0 = r;
            } else {
                if (r < t0) return null;
                if (r < t1) t1 = r;
            }
        }
        return t1 > t0 ? [t0, t1] : null;
    }

    /** 区間 [a, b] の並びを、重なりを畳んで小さい順に */
    function mergeIntervals(intervals) {
        const sorted = intervals.slice().sort(function (a, b) { return a[0] - b[0]; });
        const out = [];
        sorted.forEach(function (range) {
            const last = out[out.length - 1];
            if (last && range[0] <= last[1]) {
                last[1] = Math.max(last[1], range[1]);
            } else {
                out.push([range[0], range[1]]);
            }
        });
        return out;
    }

    function lerp(p0, p1, t) {
        return { x: p0.x + (p1.x - p0.x) * t, y: p0.y + (p1.y - p0.y) * t };
    }

    /**
     * 折れ線 points([{x, y}, …])を、障害物 rects に重なる区間と重ならない区間に分ける。
     * pad は箱を外へ広げる幅(線の太さの半分など)。
     *
     * @return {Array<{points: Array<{x:number,y:number}>, overlap: boolean}>} つながった区間の並び(前の区間の終わり = 次の区間の始まり)
     */
    function splitRouteByObstacles(points, rects, pad) {
        const list = Array.isArray(points) ? points : [];
        if (list.length < 2) return list.length === 1 ? [{ points: [list[0]], overlap: false }] : [];
        const grow = Number(pad) || 0;
        const boxes = (Array.isArray(rects) ? rects : [])
            .filter(function (r) { return r && r.right > r.left && r.bottom > r.top; })
            .map(function (r) { return { left: r.left - grow, top: r.top - grow, right: r.right + grow, bottom: r.bottom + grow }; });

        // 1. 線分ごとに、重なる/重ならない小さな区間へ切る
        const pieces = [];
        for (let i = 0; i < list.length - 1; i++) {
            const p0 = list[i];
            const p1 = list[i + 1];
            const hits = [];
            boxes.forEach(function (box) {
                const range = clipSegment(p0, p1, box);
                if (range) hits.push(range);
            });
            let cursor = 0;
            mergeIntervals(hits).forEach(function (range) {
                if (range[0] > cursor) pieces.push({ a: lerp(p0, p1, cursor), b: lerp(p0, p1, range[0]), overlap: false });
                pieces.push({ a: lerp(p0, p1, range[0]), b: lerp(p0, p1, range[1]), overlap: true });
                cursor = range[1];
            });
            if (cursor < 1) pieces.push({ a: lerp(p0, p1, cursor), b: p1, overlap: false });
        }

        // 2. 同じ側が続く区間をつなぐ。境目の点は前の区間の終わりと次の区間の始まりの両方に置く(線が途切れない)
        const runs = [];
        pieces.forEach(function (piece) {
            if (piece.a.x === piece.b.x && piece.a.y === piece.b.y) return;   // 長さ 0
            const last = runs[runs.length - 1];
            if (last && last.overlap === piece.overlap) {
                last.points.push(piece.b);
            } else {
                runs.push({ points: [piece.a, piece.b], overlap: piece.overlap });
            }
        });
        return runs;
    }

    /**
     * 経路が使う階を順に。floors は経路の地点の階の並び(同じ階が続く)。続けて同じ階は 1 つに畳む。
     * 空・null は飛ばす。例: ['1','1','3','3','1'] → ['1','3','1']
     */
    function routeFloorSequence(floors) {
        const out = [];
        (Array.isArray(floors) ? floors : []).forEach(function (floor) {
            if (floor === null || floor === undefined || String(floor) === '') return;
            const value = String(floor);
            if (out[out.length - 1] !== value) out.push(value);
        });
        return out;
    }

    /*
     * ======== 曲がる所と目印 ========(2026-10-30、振り返りのフェーズ 3 の 3「曲がる所の案内」)
     *
     * 角度の決まりはアプリの RouteInstructions.kt と同じ: 向きの変わりが 20° 未満は直進、60° までは斜め、135° を超えると引き返す。
     * Web の地図の座標は**上が +y**(CRS.Simple。アプリは下が +y)。左右は yDown で切り替える。
     * 階が変わる所(階段・出入口)で向きを数え直す。短すぎる区間(minSegment 未満)は向きを決めるのに使わない(点の小さなずれで曲がらない)
     */
    const STRAIGHT_DEGREES = 20;
    const SLIGHT_TURN_DEGREES = 60;
    const TURN_BACK_DEGREES = 135;

    function normalizeTurn(degrees) {
        let value = degrees % 360;
        if (value > 180) value -= 360;
        if (value <= -180) value += 360;
        return value;
    }

    /**
     * @param points [{id, x, y, floor, stop?}] 経路の地点の並び。stop は経由地にした通路の点(2026-12-23、段 66)
     * @param opts { yDown?: boolean, minSegment?: number }
     * @return [{index, id, turn: 'right'|'left'|'slight-right'|'slight-left'|'back', degrees}] 曲がる地点(index は points の位置)
     */
    function routeTurns(points, opts) {
        const list = Array.isArray(points) ? points : [];
        const o = opts || {};
        const minSegment = o.minSegment === undefined ? 3 : o.minSegment;
        /*
         * 行き止まりの往復(2026-11-22、検証 #33)。通路の点が枝の先にあり、経路がそこへ入ってすぐ戻るとき
         * (曲がる前の点と曲がった先の点がほぼ同じ所)は、「引き返す」と言わない。人は枝の先まで行かない。
         * 経由地にした通路の点(stop)は別: 廊下の途中まで行って折り返す道順なので、そこで「引き返す」と言う(段 66)
         */
        const spurDistance = o.spurDistance === undefined ? 30 : o.spurDistance;
        const turns = [];
        let bearing = null;
        let from = null;   // いまの向きを決めた区間の始まり
        let heldStop = -1; // 短くて飛ばした線の始まりにあった経由地。戻る向きは次の線で決まるので、そこまで覚えておく
        for (let i = 0; i < list.length - 1; i++) {
            const a = list[i];
            const b = list[i + 1];
            if (String(a.floor) !== String(b.floor)) {
                bearing = null;
                from = null;
                continue;
            }
            const dx = b.x - a.x;
            const dy = b.y - a.y;
            if (Math.hypot(dx, dy) < minSegment) {
                if (a.stop) heldStop = i;
                continue;
            }
            const stopAt = a.stop ? i : heldStop;
            heldStop = -1;
            const next = Math.atan2(dy, dx) * 180 / Math.PI;
            if (bearing !== null) {
                const turn = normalizeTurn(next - bearing);
                const magnitude = Math.abs(turn);
                if (magnitude >= STRAIGHT_DEGREES) {
                    // 上が +y の座標では、角度が増える(反時計回り)のが左
                    const right = o.yDown ? turn > 0 : turn < 0;
                    let kind;
                    if (magnitude > TURN_BACK_DEGREES) kind = 'back';
                    else if (magnitude > SLIGHT_TURN_DEGREES) kind = right ? 'right' : 'left';
                    else kind = right ? 'slight-right' : 'slight-left';
                    const spur = kind === 'back' && stopAt < 0 && from && Math.hypot(b.x - from.x, b.y - from.y) < spurDistance;
                    // 引き返す所が経由地なら、札も経由地に付ける(向きが決まるのは、短い線の先の点)
                    const at = kind === 'back' && stopAt >= 0 ? stopAt : i;
                    if (!spur) turns.push({ index: at, id: list[at].id, turn: kind, degrees: Math.round(turn) });
                }
            }
            bearing = next;
            from = a;
        }
        return turns;
    }

    /*
     * ======== 線の引き方(地図に描く点と、曲がる所を数える点)========
     *
     * 2026-11-22(検証 #34)に app.js の routeEndLineOverrides として作り、2026-11-23(段 8-2、再検証 #33・#34・段 7 の 7号棟)に
     * ここへ移した。**描く線と曲がる所を同じ点で決める** —— それまで曲がる所は地点の元の座標で数えていたので、
     * 線では真っ直ぐ出ていくのに「管理・教育棟 階段で引き返す」と言っていた(玄関・ホールの点が、南の通路の点と北の出入口の間の線の上にある)。
     *
     *   1. 端の地点(部屋など)の隣の通路の点は、端の地点から通路の線へ下ろした足に置き換える(足が線の内側に落ちるとき)。
     *      線の先は通路のほか出入口・階段でもよい(玄関・ホール → 通路の点 → 出入口)。
     *      端が通路の端より先(斜め後ろ)にあるときは、通路の線を延ばした所で曲げる(L 字。先も通路のときだけ。1 区間ぶんまで)
     *   2. 階を移る地点(階段・出入口)も端と同じに扱う(足が線の内側に落ちるときだけ)。階段が少し先の通路の点にだけ
     *      つながっていると、通り過ぎてから戻る形になり「女WC 1号棟で引き返す」と言っていた
     *   3. 建物を出発地・目的地にして出入口まで案内するとき(dijkstra.js の findRoute)、建物の点は描かない(線は出入口で止める)。
     *      出入口から建物の中の印まで線が続いて、建物の中を歩くように見えた(段 7 の 7号棟)
     *
     *   4. 入れない場所(noEntry: true)の端は描かない(段 33-5)
     *   5. 経由地にした通路の点(stop: true)は置き換えない。線がその点を通らず、「経由」の印が線から離れてしまうため(段 66)
     *
     * @param points [{id, x, y, floor, type, noEntry?, stop?}] 経路の地点の並び
     * @return 同じ長さの並び。それぞれ「その地点の代わりに引く点 [{x, y}]」(置き換えない地点は自分 1 つ・描かない地点は空)
     */
    function routeLinePoints(points) {
        const list = Array.isArray(points) ? points : [];
        const n = list.length;
        const out = list.map(function (p) { return [{ x: p.x, y: p.y }]; });
        const touched = new Array(n).fill(false);
        const sameFloor = function (a, b) { return !!a && !!b && String(a.floor) === String(b.floor); };
        const passable = function (p) { return !!p && (p.type === 'road' || p.type === 'entrance' || p.type === 'stairs'); };
        // a→b の線の上で p にいちばん近い所の割合 t(0 = a、1 = b)
        const along = function (p, a, b) {
            const dx = b.x - a.x;
            const dy = b.y - a.y;
            const len2 = dx * dx + dy * dy;
            if (len2 === 0) return null;
            return ((p.x - a.x) * dx + (p.y - a.y) * dy) / len2;
        };
        const pointAt = function (a, b, t) { return { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t }; };
        /*
         * 通路の端から端の地点へ、もう横か縦に真っ直ぐ引けるか(15° 以内)。そのときは L 字にしない(段 8-2。再検証 #34 の後半:
         * 斜めの通路を延ばした先で曲げてから部屋へ戻るジグザグになり、壁を横切っていた。ゼミ室1 専-201)
         */
        const axisAligned = function (a, p) {
            const angle = Math.abs(Math.atan2(p.y - a.y, p.x - a.x) * 180 / Math.PI) % 90;
            return angle <= 15 || angle >= 75;
        };
        // end: 端の番号, road: 隣の通路の点, far: その先, atStart: 経路の始め側か(L 字の点の並び), elbow: L 字を許すか
        const tryFoot = function (end, road, far, atStart, elbow) {
            const p = list[end];
            const a = list[road];
            const b = list[far];
            if (!p || !a || !b || touched[road] || a.stop || a.type !== 'road' || !passable(b)) return;
            if (!sameFloor(p, a) || !sameFloor(a, b)) return;
            const t = along(p, a, b);
            if (t === null) return;
            if (t > 0 && t < 1) {
                out[road] = [pointAt(a, b, t)];
                touched[road] = true;
            } else if (elbow && b.type === 'road' && t < 0 && t >= -1 && !axisAligned(a, p)) {
                const bend = pointAt(a, b, t);
                out[road] = atStart ? [bend, { x: a.x, y: a.y }] : [{ x: a.x, y: a.y }, bend];
                touched[road] = true;
            }
        };
        // 3. 建物の端(隣が出入口)は描かない。隣が別の階の出入口なら、建物の中の出入口で着いた(発った)ことにしている(routeNodeFloors)
        const facilityEnd = function (i, j) {
            return list[i] && list[i].type === 'facility' && list[j] && list[j].type === 'entrance';
        };
        let first = 0;
        let last = n - 1;
        /*
         * 4. 入れない場所(段 33-5。色分けの画像の赤・網の noEntry。app.js が noEntry を付ける)の端は描かない(線は近い道で止める)。
         *    利用者の決め(12-06)「検索に出し、近くの道まで案内する」
         */
        const noEntryEnd = function (i, j) { return !!list[i] && list[i].noEntry === true && sameFloor(list[i], list[j]); };
        if (n >= 2 && noEntryEnd(0, 1)) { out[0] = []; first = 1; }
        if (n >= 2 && last > first && noEntryEnd(n - 1, n - 2)) { out[n - 1] = []; last = n - 2; }
        if (n >= 2 && first === 0 && facilityEnd(0, 1)) { out[0] = []; first = 1; }
        if (n >= 2 && last === n - 1 && last > first && facilityEnd(n - 1, n - 2)) { out[n - 1] = []; last = n - 2; }
        // 1. 端の地点(通路の点でないとき)
        if (last - first >= 2) {
            if (list[first].type !== 'road') tryFoot(first, first + 1, first + 2, true, true);
            if (list[last].type !== 'road' && last - 1 !== first + 1) tryFoot(last, last - 1, last - 2, false, true);
        }
        // 2. 階を移る地点(前か後ろが別の階)。足が内側に落ちるときだけ
        for (let i = first + 1; i < last; i++) {
            const p = list[i];
            if (!p || (p.type !== 'stairs' && p.type !== 'entrance')) continue;
            if (!sameFloor(p, list[i - 1]) && i + 2 <= last) tryFoot(i, i + 1, i + 2, true, false);
            if (!sameFloor(p, list[i + 1]) && i - 2 >= first) tryFoot(i, i - 1, i - 2, false, false);
        }
        return out;
    }

    /**
     * 経路の地点ごとの「その地点を描く階」(2026-11-23、段 8-2 の本番の確かめ。利用者の選択「中の出入口で到着にする」)。
     *
     * 建物を行き先にすると、dijkstra.js の findRoute は建物の出入口と同じ組の**中の出入口**(2号棟の 1F の出入り口など)で
     * 止めることがある。中から来た人は、そこでもう建物に着いている(外へ出て外の出入口へ回らせない)。
     * そのとき経路は「…→ 中の出入口(1F)→ 建物(外)」になる。建物の点は描かず(routeLinePoints)、階は中の出入口の階として数える
     * —— 案内の区間・使う階のチップ・「到着」の印を、外の図へ移さないため。出発が建物のときも同じ。
     *
     * @param points [{id, x, y, floor, type}]
     * @return 同じ長さの階の並び(文字)
     */
    function routeNodeFloors(points) {
        const list = Array.isArray(points) ? points : [];
        const floors = list.map(function (p) { return p ? String(p.floor) : ''; });
        const n = list.length;
        const inside = function (i, j) {
            return list[i] && list[j] && list[i].type === 'facility' && list[j].type === 'entrance' && floors[i] !== floors[j];
        };
        if (n >= 2 && inside(0, 1)) floors[0] = floors[1];
        if (n >= 2 && inside(n - 1, n - 2)) floors[n - 1] = floors[n - 2];
        return floors;
    }

    /**
     * 曲がる所の目印。曲がる地点そのものに名前があればそれ、無ければ同じ階で maxDist 以内のいちばん近い名前のある地点。
     * candidates は [{id, name, x, y, floor}](名前のある、人が見て分かる地点だけを渡す)。無ければ null。
     * exclude(段 8-2)は使わない地点の id の集まり(通り過ぎた地点・直前の曲がり角の目印。再検証 #34「降りたエレベーターを続けて目印にする」)
     */
    function turnLandmark(point, candidates, maxDist, exclude) {
        let best = null;
        let bestDistance = Infinity;
        const skip = exclude && typeof exclude.has === 'function' ? exclude : null;
        (Array.isArray(candidates) ? candidates : []).forEach(function (c) {
            if (!c || !String(c.name || '').trim() || String(c.floor) !== String(point.floor)) return;
            if (skip && skip.has(c.id)) return;
            if (c.id === point.id) {
                best = c;
                bestDistance = -1;
                return;
            }
            const d = Math.hypot(c.x - point.x, c.y - point.y);
            if (d <= maxDist && d < bestDistance) {
                best = c;
                bestDistance = d;
            }
        });
        return best;
    }

    const TURN_WORDS = {
        right: '右へ曲がる', left: '左へ曲がる', 'slight-right': '右斜め前へ', 'slight-left': '左斜め前へ', back: '引き返す',
    };
    const TURN_SHORT = { right: '右へ', left: '左へ', 'slight-right': '右斜め前へ', 'slight-left': '左斜め前へ', back: '引き返す' };
    const TURN_ARROWS = { right: '↱', left: '↰', 'slight-right': '↗', 'slight-left': '↖', back: '↩' };

    /** 「講義室1を目印に右へ」/ 目印が無ければ「右へ曲がる」 */
    function turnPhrase(turn, landmarkName) {
        const name = String(landmarkName || '').trim();
        if (!name) return TURN_WORDS[turn] || '';
        return turn === 'back' ? name + 'で引き返す' : name + 'を目印に' + (TURN_SHORT[turn] || '');
    }

    function turnArrow(turn) {
        return TURN_ARROWS[turn] || '';
    }

    /*
     * ======== 経路を 1 手ずつ ========(2026-12-11、段 37-4。Beta「経路を 1 手ずつ」。利用者の文書「Website UI 改善案」の案 7+1)
     * 地図の札は短く(「↱ 右へ」と目印の名前の 2 行目)。帯・道順の一覧・アプリの文は今の turnPhrase のまま
     */

    /** 札に出す短い文。「↱ 右へ」「↩ 引き返す」。知らない向きは '' */
    function turnShortText(turn) {
        const words = TURN_SHORT[turn];
        if (!words) return '';
        return (TURN_ARROWS[turn] ? TURN_ARROWS[turn] + ' ' : '') + words;
    }

    /** 目印の名前を max 字(既定 10)までに切る。長ければ max - 1 字と「…」。字は見た目の 1 字で数える(絵文字を割らない) */
    function clipLandmarkName(name, max) {
        const limit = typeof max === 'number' && max >= 2 ? Math.floor(max) : 10;
        const chars = Array.from(String(name || '').trim());
        if (chars.length <= limit) return chars.join('');
        return chars.slice(0, limit - 1).join('') + '…';
    }

    /**
     * 手(経由地・曲がる所・乗り継ぎ・到着)を経路の順に並べる。同じ地点なら 経由地 → 曲がる所 → 乗り継ぎ → 到着 の順(道順の一覧と同じ)。
     * 経由地は段 49(2026-12-19)から: 着いてから次へ曲がるので、曲がる所より前。
     * moves は [{index, kind: 'via' | 'turn' | 'transfer' | 'goal', …}]。元の並びは変えずに新しい配列を返す
     */
    function orderRouteMoves(moves) {
        const rank = { via: 0, turn: 1, transfer: 2, goal: 3 };
        return (Array.isArray(moves) ? moves : [])
            .filter(function (m) { return m && typeof m.index === 'number' && Number.isFinite(m.index); })
            .map(function (m, i) { return { m: m, i: i }; })
            .sort(function (a, b) {
                return a.m.index - b.m.index || (rank[a.m.kind] || 0) - (rank[b.m.kind] || 0) || a.i - b.i;
            })
            .map(function (x) { return x.m; });
    }

    /** 前へ・次へで動いた先の番号(0 〜 count - 1 に収める)。手が無ければ 0 */
    function stepMoveIndex(current, delta, count) {
        if (!(count > 0)) return 0;
        const now = Number.isFinite(current) ? Math.floor(current) : 0;
        return Math.min(count - 1, Math.max(0, now + (Number.isFinite(delta) ? Math.trunc(delta) : 0)));
    }

    /*
     * ======== 残りの距離と時間・方面看板・着いたら・今いる建物 ========
     * (2026-12-12、段 38-3。利用者の文書「カーナビ参考_UI提案」の N-2〜N-4 と「Web版_実機確認」の目印)
     */

    /** 歩く速さの目安(m/分)。80 m = 1 分 */
    const WALK_METERS_PER_MINUTE = 80;

    /**
     * points[from] から終わりまでの長さ(地図の座標のまま)。階が変わる所(階段・出入口の乗り継ぎ)の間は数えない。
     * points は [{x, y, floor}]。from が範囲の外・数でなければ頭から
     */
    function routeLengthFrom(points, from) {
        const list = Array.isArray(points) ? points : [];
        const start = Number.isFinite(Number(from)) ? Math.max(0, Math.floor(Number(from))) : 0;
        let total = 0;
        for (let i = start + 1; i < list.length; i++) {
            const a = list[i - 1];
            const b = list[i];
            if (!a || !b || String(a.floor) !== String(b.floor)) continue;
            const d = Math.hypot(Number(b.x) - Number(a.x), Number(b.y) - Number(a.y));
            if (Number.isFinite(d)) total += d;
        }
        return total;
    }

    /**
     * 「約 120 m・約 2 分」。m は 1 の位で丸める。時間は 80 m = 1 分で切り上げ、80 m までは「1 分以内」。
     * 1 m 未満・数でなければ ''(もう着いている)
     */
    function distanceTimeText(meters) {
        const m = Number(meters);
        if (!Number.isFinite(m) || m < 1) return '';
        const rounded = Math.round(m);
        const time = m <= WALK_METERS_PER_MINUTE ? '1 分以内' : '約 ' + Math.ceil(m / WALK_METERS_PER_MINUTE) + ' 分';
        return '約 ' + rounded + ' m・' + time;
    }

    /**
     * 乗り継ぎの方面看板(N-3)。「▲ 階段 A から 3F へ(講義室1 方面)」。
     * ▲▼ は屋内の階の数で決める(外・建物の階をまたぐときは →)。placeLabel は乗り継ぐ所の名前、
     * toward は次の階で最初に向かう所の名前(どちらも無ければ付けない)
     */
    function transferSignText(fromFloor, toFloor, placeLabel, toLabel, toward) {
        const a = floorNumber(fromFloor);
        const b = floorNumber(toFloor);
        const arrow = a !== null && b !== null && a !== b ? (b > a ? '▲' : '▼') : '→';
        const place = String(placeLabel || '').trim();
        const name = String(toward || '').trim();
        return arrow + ' ' + (place ? place + 'から ' : '') + String(toLabel || '').trim() + ' へ' + (name ? '(' + name + ' 方面)' : '');
    }

    /** 到着の手の文(N-4)。「🏁 講義室1に到着」 */
    function arrivalText(goalName) {
        return '🏁 ' + String(goalName || '目的地').trim() + 'に到着';
    }

    /** 経由地に着く手の文(段 49。F019)。「経由地 1: 図書館に到着」。1 か所だけなら番号を付けない(地図の印「経由」と同じ) */
    function viaArrivalText(no, count, name) {
        return '経由地' + (count > 1 ? ' ' + no : '') + ': ' + (String(name || '').trim() || '経由地') + 'に到着';
    }

    /**
     * goal({x, y})にいちばん近い候補と、そこまでの直線の長さ(段 49。経路が無いときの「近くまで案内」)。
     * maxDist より遠いものしか無ければ null(「近く」と言えない所は勧めない)。同じ長さなら先の候補
     * @return {{item: object, distance: number}|null}
     */
    function nearestCandidate(goal, candidates, maxDist) {
        let best = null;
        (Array.isArray(candidates) ? candidates : []).forEach(function (c) {
            const d = goal && c ? Math.hypot(Number(c.x) - Number(goal.x), Number(c.y) - Number(goal.y)) : NaN;
            if (!Number.isFinite(d) || d > maxDist) return;
            if (best === null || d < best.distance) best = { item: c, distance: d };
        });
        return best;
    }

    /**
     * 建物の名前 name が、nodes(同じ階で続けて通る地点)の建物か。副題が name・名前が「name …」「… name」なら、その建物の中を通っている。
     * 「専攻科・教育棟の中で専攻科・教育棟を目印に左へ」を出さないため(目印の候補から外す)。name が空なら false
     */
    function landmarkIsCurrentBuilding(name, nodes) {
        const target = String(name || '').trim();
        if (target === '') return false;
        return (Array.isArray(nodes) ? nodes : []).some(function (node) {
            if (!node) return false;
            if (String(node.subtitle || '').trim() === target) return true;
            const own = String(node.nameJa || node.name || '').trim();
            return own !== target && (own.startsWith(target + ' ') || own.endsWith(' ' + target));
        });
    }

    /*
     * ======== 階段の上り・下り ========(2026-10-30、振り返りのフェーズ 3 の 3。アプリの StairGuide.kt と同じ)
     */

    /** 屋内の階(1F〜)だけ数にする。外・建物の階は null */
    function floorNumber(floor) {
        const text = String(floor === null || floor === undefined ? '' : floor).trim();
        return /^\d+$/.test(text) ? Number(text) : null;
    }

    /** 階の並びを短く(続いていれば「2〜5F」、飛んでいれば「2・4F」) */
    function floorRangeLabel(floors) {
        const sorted = (Array.isArray(floors) ? floors : []).slice().sort(function (a, b) { return a - b; });
        if (sorted.length === 0) return '';
        const contiguous = sorted.every(function (f, i) { return i === 0 || f === sorted[i - 1] + 1; });
        return sorted.length >= 3 && contiguous ? sorted[0] + '〜' + sorted[sorted.length - 1] + 'F' : sorted.join('・') + 'F';
    }

    /**
     * その階段から行ける階。keyOf(node) が同じ階段(接続 ID)を集める。{up: 近い順, down: 近い順, elevator} か null
     * @param isElevator (node) => boolean
     */
    function stairReach(node, allNodes, keyOf, isElevator) {
        if (!node || node.type !== 'stairs') return null;
        const here = floorNumber(node.floor);
        const key = keyOf(node);
        if (here === null || !key) return null;
        const floors = [];
        (Array.isArray(allNodes) ? allNodes : []).forEach(function (other) {
            if (!other || other === node || other.type !== 'stairs' || keyOf(other) !== key) return;
            const f = floorNumber(other.floor);
            if (f !== null && f !== here && floors.indexOf(f) < 0) floors.push(f);
        });
        if (floors.length === 0) return null;
        return {
            up: floors.filter(function (f) { return f > here; }).sort(function (a, b) { return a - b; }),
            down: floors.filter(function (f) { return f < here; }).sort(function (a, b) { return b - a; }),
            elevator: !!(isElevator && isElevator(node)),
        };
    }

    /**
     * 入っていない上り口・下り口の向きを埋める(2026-11-07、利用者「階段の向きは 1 階のみ指定すれば良い。2F の下りは 1F の上りの反対」)。
     * アプリの StairGuide.kt の filledStairHeadings と同じ決まり。同じ階段(keyOf)ごとに、下の階から順に:
     *   - 上り口: 入っていなければ、すぐ下の階の上り口と同じ向き
     *   - 下り口: 入っていなければ、すぐ下の階の上り口の逆(+180°)
     * **手で入れた向きが優先**(違う造りの階段だけ入れれば直せる)。エレベーター・外・建物の階は埋めない。
     * @param stairs [{id, type, floor, stairUpHeading?, stairDownHeading?}]
     * @return Map(id → {up, down})。どちらも数か null
     */
    function filledStairHeadings(stairs, keyOf, isElevator) {
        const out = new Map();
        const groups = new Map();
        (Array.isArray(stairs) ? stairs : []).forEach(function (node) {
            if (!node || node.type !== 'stairs') return;
            const own = { up: typeof node.stairUpHeading === 'number' ? node.stairUpHeading : null, down: typeof node.stairDownHeading === 'number' ? node.stairDownHeading : null };
            out.set(node.id, own);
            const floor = floorNumber(node.floor);
            const key = keyOf(node);
            if (floor === null || !key || (isElevator && isElevator(node))) return;
            if (!groups.has(key)) groups.set(key, []);
            groups.get(key).push({ floor: floor, own: own });
        });
        const norm = function (deg) { return ((Math.round(deg) % 360) + 360) % 360; };
        groups.forEach(function (members) {
            const floors = members.map(function (m) { return m.floor; })
                .filter(function (f, i, arr) { return arr.indexOf(f) === i; })
                .sort(function (a, b) { return a - b; });
            let belowUp = null; // すぐ下の階の上り口(埋めたものも)
            floors.forEach(function (f) {
                const here = members.filter(function (m) { return m.floor === f; });
                if (belowUp !== null) {
                    here.forEach(function (m) {
                        if (m.own.up === null) m.own.up = belowUp;
                        if (m.own.down === null) m.own.down = norm(belowUp + 180);
                    });
                }
                // 同じ階に同じ階段が 2 つあれば、並びの先の方
                const first = here.find(function (m) { return m.own.up !== null; });
                belowUp = first ? first.own.up : null;
            });
        });
        return out;
    }

    /** 階段の札の行。エレベーターは「⇅ 1〜5F」の 1 行(今の階も入れる) */
    function stairReachLines(reach, hereFloor) {
        if (!reach) return [];
        if (reach.elevator) {
            const all = reach.up.concat(reach.down, [hereFloor]).filter(function (f, i, arr) { return arr.indexOf(f) === i; });
            return [{ kind: 'elevator', text: '⇅ ' + floorRangeLabel(all) }];
        }
        const lines = [];
        if (reach.up.length > 0) lines.push({ kind: 'up', text: '▲上行き ' + floorRangeLabel(reach.up) });
        if (reach.down.length > 0) lines.push({ kind: 'down', text: '▼下行き ' + floorRangeLabel(reach.down) });
        return lines;
    }

    /**
     * いまの階で、経路が通る階段の札。出発側は「▲ 2F へ上る」「▼ 1F へ下りる」「エレベーターで 3F へ」、着いた側は「2F から到着」。
     * pathNodes は経路の地点の並び([{id, type, floor}])。labelOf(floor) は階の呼び名
     * @return [{id, text, goingUp: true|false|null, arriving}]
     */
    function routeStairMarks(pathNodes, currentFloor, labelOf, isElevator) {
        const list = Array.isArray(pathNodes) ? pathNodes : [];
        const here = String(currentFloor);
        const marks = [];
        for (let i = 0; i < list.length - 1; i++) {
            const from = list[i];
            const to = list[i + 1];
            if (!from || !to || String(from.floor) === String(to.floor) || from.type !== 'stairs') continue;
            const a = floorNumber(from.floor);
            const b = floorNumber(to.floor);
            const up = a !== null && b !== null ? b > a : null;
            if (String(from.floor) === here) {
                let text;
                if (isElevator && isElevator(from)) text = 'エレベーターで ' + labelOf(to.floor) + ' へ';
                else if (up === true) text = '▲ ' + labelOf(to.floor) + ' へ上る';
                else if (up === false) text = '▼ ' + labelOf(to.floor) + ' へ下りる';
                else text = labelOf(to.floor) + ' へ';
                marks.push({ id: from.id, text: text, goingUp: up, arriving: false });
            }
            if (String(to.floor) === here) {
                marks.push({ id: to.id, text: labelOf(from.floor) + ' から到着', goingUp: up, arriving: true });
            }
        }
        return marks;
    }

    /**
     * 矢印だけの経路(2026-11-24、段 20。Beta「矢印だけで経路を出す」)の矢じりの位置と向き。**純粋関数**。
     * 画面の座標の線 [points] を頭から辿り、[spacing] ごとに 1 つ、最後の点(終点)に 1 つ置く。
     * 終点のすぐ手前(spacing の半分より近い)の途中の矢じりは省く(終点の矢じりと重ならないように)。
     * 向き angle は度(右が 0・下が 90。画面の y は下向き)。長さ 0 の線分は飛ばす。アプリの RouteArrows.kt と同じ決め方
     *
     * @param {Array<{x:number,y:number}>} points
     * @param {number} spacing
     * @return {Array<{x:number,y:number,angle:number,end:boolean}>}
     */
    function routeArrowMarks(points, spacing) {
        const list = (Array.isArray(points) ? points : []).filter(function (p) { return p && isFinite(p.x) && isFinite(p.y); });
        const marks = [];
        if (list.length < 2 || !(spacing > 0)) return marks;
        let total = 0;
        const segments = [];
        for (let i = 0; i < list.length - 1; i++) {
            const a = list[i];
            const b = list[i + 1];
            const length = Math.hypot(b.x - a.x, b.y - a.y);
            if (length <= 0) continue;
            segments.push({ a: a, b: b, length: length, start: total, angle: Math.atan2(b.y - a.y, b.x - a.x) * 180 / Math.PI });
            total += length;
        }
        if (segments.length === 0) return marks;
        let at = spacing;
        let index = 0;
        while (at < total - spacing / 2) {
            while (index < segments.length - 1 && segments[index].start + segments[index].length < at) index++;
            const s = segments[index];
            const t = (at - s.start) / s.length;
            marks.push({ x: s.a.x + (s.b.x - s.a.x) * t, y: s.a.y + (s.b.y - s.a.y) * t, angle: s.angle, end: false });
            at += spacing;
        }
        const last = segments[segments.length - 1];
        marks.push({ x: last.b.x, y: last.b.y, angle: last.angle, end: true });
        return marks;
    }

    const api = {
        routeArrowMarks: routeArrowMarks,
        clipSegment: clipSegment,
        splitRouteByObstacles: splitRouteByObstacles,
        routeFloorSequence: routeFloorSequence,
        routeTurns: routeTurns,
        turnLandmark: turnLandmark,
        routeLinePoints: routeLinePoints,
        routeNodeFloors: routeNodeFloors,
        turnPhrase: turnPhrase,
        turnArrow: turnArrow,
        turnShortText: turnShortText,
        clipLandmarkName: clipLandmarkName,
        orderRouteMoves: orderRouteMoves,
        stepMoveIndex: stepMoveIndex,
        routeLengthFrom: routeLengthFrom,
        distanceTimeText: distanceTimeText,
        transferSignText: transferSignText,
        arrivalText: arrivalText,
        viaArrivalText: viaArrivalText,
        nearestCandidate: nearestCandidate,
        landmarkIsCurrentBuilding: landmarkIsCurrentBuilding,
        floorNumber: floorNumber,
        floorRangeLabel: floorRangeLabel,
        stairReach: stairReach,
        stairReachLines: stairReachLines,
        routeStairMarks: routeStairMarks,
        filledStairHeadings: filledStairHeadings,
    };
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
    root.KmRouteView = api;
}(typeof window !== 'undefined' ? window : globalThis));
