"""模型を選ぶための測り(自宅 PC。2026-10-24、2026-10-25 に門番越しに直した)。

動いている門番 server.py(127.0.0.1)越しに 頼み先(Unsloth / Bionic)の API へ、案内でよく来そうな質問 20 件を、Website と同じ
「分ける」頼み方で送り、1 件ごとの時間と返事を出す。Bionic で読む模型(Gemma4 E4B / 12B QAT / Qwen3.5-9B / GPT-OSS-20B)を
入れ替えて走らせ、**速さ(中央値)と、返事が JSON として読めた数**で比べる。日本語の出来は、出した返事を目で見て決める。

    pwsh -File start-guide-llm.ps1 -Bench   # 結果は bench-<時刻>.json にも残す(質問は下の決まった文だけ。利用者の質問は使わない)

鍵とポートは guide-llm.env と同じ環境変数(start-guide-llm.ps1 -Bench が渡す)。標準ライブラリだけで動く。

    pwsh -File start-guide-llm.ps1 -BenchParallel   # 段 16-8: 同時の頼みで速くなるか(下の parallel_main。門番を通さない)
"""

from __future__ import annotations

import json
import os
import statistics
import time
import urllib.error
import urllib.request

PORT = int(os.environ.get("GUIDE_LLM_PORT", "8192"))
KEY = os.environ.get("KM_GUIDE_LLM_KEY", "")

QUESTIONS = [
    "食べ物の模擬店を教えて", "たこ焼きはどこ?", "甘いものが食べたい", "飲み物を売っている店", "安く遊べるゲームはある?",
    "お化け屋敷はどこ", "ステージの時間を知りたい", "救護室はどこですか", "トイレはどこ", "受付の場所",
    "第二実習室から体育館への行き方", "図書館までの道", "正門から2Eに行きたい", "3階の展示を教えて", "子ども向けの企画",
    "写真の展示", "人気の企画は?", "ロボットの展示", "休める場所はある?", "こんにちは",
]

SYSTEM = (
    "あなたは学校祭の会場案内の受付です。利用者の質問を分類し、次の形の JSON だけを返してください。説明や前置きは書かないでください。\n"
    '{"intent":"shop|route|place|other","keywords":["探す言葉"],"category":"種類か null","from":"出発地の言葉か null","to":"目的地の言葉か null"}'
)


def ask(question: str) -> tuple[float, str, str]:
    body = json.dumps({
        "model": "bench",
        "messages": [{"role": "system", "content": SYSTEM}, {"role": "user", "content": question}],
        "max_tokens": 160,
        "temperature": 0.2,
    }).encode()
    request = urllib.request.Request(
        f"http://127.0.0.1:{PORT}/v1/chat/completions",
        data=body,
        headers={"Content-Type": "application/json", "Authorization": f"Bearer {KEY}"},
    )
    started = time.time()
    with urllib.request.urlopen(request, timeout=120) as response:
        data = json.loads(response.read())
    # 答えた模型(門番が返事に入れる「unsloth:<id>」)も返す
    return time.time() - started, data["choices"][0]["message"]["content"], str(data.get("model") or "")


def parses(text: str) -> bool:
    start, end = text.find("{"), text.rfind("}")
    if start < 0 or end <= start:
        return False
    try:
        return isinstance(json.loads(text[start:end + 1]), dict)
    except ValueError:
        return False


def main() -> None:
    results = []
    models: set[str] = set()
    for question in QUESTIONS:
        try:
            seconds, text, model = ask(question)
            models.add(model)
        except urllib.error.HTTPError as error:
            # 門番が断った・空の答え(502)でも止めずに NG として数える
            seconds, text = 0.0, f"(HTTP {error.code})"
        results.append({"question": question, "seconds": round(seconds, 2), "json": parses(text), "reply": text})
        print(f"{seconds:6.2f}s  {'OK ' if parses(text) else 'NG '} {question} → {text[:80]!r}")
    times = [r["seconds"] for r in results]
    summary = {
        "model": ", ".join(sorted(m for m in models if m)),
        "median_seconds": round(statistics.median(times), 2),
        "max_seconds": round(max(times), 2),
        "json_ok": sum(1 for r in results if r["json"]),
        "count": len(results),
    }
    print(json.dumps(summary, ensure_ascii=False))
    with open(f"bench-{time.strftime('%Y%m%d-%H%M%S')}.json", "w", encoding="utf-8") as handle:
        json.dump({"summary": summary, "results": results}, handle, ensure_ascii=False, indent=2)


# ---------------------------------------------------------------- 並列の測り(段 16-8、2026-11-16)
# 利用者「ローカル LLM は 1 つまでしかロードできません。同時進行でリクエストできますか?」→「測ってから決める」。
# 門番を**通さず**、既定の頼み先(Unsloth / Bionic)へ直に、人狼の CPU と同じ形の短い頼みを同時 1・2・4 件で送る。
# 頼みの本文は下の決まった文だけ(利用者やゲームのデータは使わない)。**いま読んでいる模型だけを使う**(読み込み・入れ替えはしない)。
#   pwsh -File start-guide-llm.ps1 -BenchParallel   # 結果は bench-parallel-<時刻>.json にも残す
PARALLEL_LEVELS = (1, 2, 4)
PARALLEL_REQUESTS = 12

JINRO_SYSTEM = (
    "あなたは人狼ゲームのプレイヤーです。部屋の定型文だけで話し、投票と夜の行動で勝ちを目指します。"
    "あなたの役職は「村人」です。下の JSON はゲームの記録です。答えは JSON を 1 つだけ。説明は書かないでください。"
)
JINRO_USER = (
    "ゲームの記録:\n"
    + json.dumps({
        "自分": {"番号": 1, "名前": "CPU1", "役職": "村人"}, "日": 2, "時間": "投票",
        "参加者": [{"番号": i, "名前": f"参加者{i}", "状態": "生存"} for i in range(1, 9)],
        "チャット": [{"日": 2, "発言者": f"参加者{i}", "場": "全体", "内容": "私は人間です。"} for i in range(2, 8)],
    }, ensure_ascii=False)
    + "\n\n処刑したい人に投票します。次の中から 1 人の番号を選んでください。\n"
    + json.dumps([{"番号": i, "名前": f"参加者{i}"} for i in range(2, 9)], ensure_ascii=False)
    + '\n答えの形: {"target": 番号}'
)


def loaded_model(server_module, backend) -> str:
    """いま読み込まれている模型(無ければ止める。読み込みは始めない)"""
    entries = server_module.catalog_unsloth(backend) if backend.name == "unsloth" else server_module.catalog_bionic(backend)
    for entry in entries:
        if entry.get("loaded"):
            return str(entry["id"])
    raise SystemExit(f"{backend.name} に読み込まれている模型がありません。模型を読み込んでから測ってください(この測りは読み込みをしません)")


def parallel_main() -> None:
    import concurrent.futures
    import server as server_module  # 同じフォルダの門番。頼み先の扱い(道具を止める・考えを止める)をそのまま使う

    name = os.environ.get("BENCH_BACKEND", "").strip().lower()
    url = os.environ.get("BENCH_API_URL", "").strip()
    if name not in server_module.BACKEND_NAMES or not server_module.is_local_url(url):
        raise SystemExit("BENCH_BACKEND / BENCH_API_URL が要ります(start-guide-llm.ps1 -BenchParallel が渡す。この PC の中の API だけ)")
    backend = server_module.Backend(name, url, os.environ.get("BENCH_API_KEY", ""))
    model_id = loaded_model(server_module, backend)
    messages = [{"role": "system", "content": JINRO_SYSTEM}, {"role": "user", "content": JINRO_USER}]
    body = server_module.build_upstream_request(name, model_id, messages, 60, 0.7, "none")

    def one(_: int) -> tuple[float, bool]:
        started = time.time()
        try:
            text, _usage, _finish = server_module.answer_text(server_module.post_chat(backend, body))
            return time.time() - started, parses(text)
        except (urllib.error.URLError, OSError, ValueError, KeyError, IndexError, TypeError, server_module.BadRequest):
            return time.time() - started, False

    print(f"{name}: {model_id}(いま読み込まれている模型)へ直に、同時 {', '.join(map(str, PARALLEL_LEVELS))} 件 × {PARALLEL_REQUESTS} 件")
    one(0)  # 空回し(最初の 1 件は遅いことがある)
    levels = []
    for level in PARALLEL_LEVELS:
        started = time.time()
        with concurrent.futures.ThreadPoolExecutor(max_workers=level) as pool:
            rows = list(pool.map(one, range(PARALLEL_REQUESTS)))
        wall = time.time() - started
        times = [seconds for seconds, _ in rows]
        result = {
            "parallel": level,
            "requests": PARALLEL_REQUESTS,
            "wall_seconds": round(wall, 2),
            "per_second": round(PARALLEL_REQUESTS / wall, 3) if wall > 0 else 0,
            "median_seconds": round(statistics.median(times), 2),
            "max_seconds": round(max(times), 2),
            "json_ok": sum(1 for _, ok in rows if ok),
        }
        levels.append(result)
        print(f"同時 {level}: 全体 {result['wall_seconds']}s・{result['per_second']} 件/秒・1 件の中央値 {result['median_seconds']}s・"
              f"最長 {result['max_seconds']}s・JSON {result['json_ok']}/{PARALLEL_REQUESTS}")
    base = levels[0]["per_second"] or 1
    for row in levels[1:]:
        print(f"同時 {row['parallel']} は 1 件ずつの {row['per_second'] / base:.2f} 倍の速さ")
    with open(f"bench-parallel-{time.strftime('%Y%m%d-%H%M%S')}.json", "w", encoding="utf-8") as handle:
        json.dump({"backend": name, "model": model_id, "levels": levels}, handle, ensure_ascii=False, indent=2)


if __name__ == "__main__":
    import sys
    if "--parallel" in sys.argv[1:]:
        parallel_main()
    else:
        main()
