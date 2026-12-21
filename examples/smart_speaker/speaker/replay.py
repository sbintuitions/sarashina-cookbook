"""くり返し確かめる: 同じ言葉と同じ様子を、頭に何度も渡して、道具を使った割合を数える。

頭の答えは毎回ゆれるので、数回の印象で決めず、まとまった回数で見るための道具。マイクもカメラも要らない。

    # 様子を文で与える
    python -m speaker.replay "行ってきます。" --seen "黒いジャケットを着た人物" --times 20
    # 保存した写真（顔を切ったあとのもの）を、毎回、目のモデルに説明させる
    python -m speaker.replay "行ってきます。" photo1.jpg photo2.jpg --times 10
    # 頭への指示に1文足す / その言葉を含む文を抜く（本体のプロンプトは変えない）
    python -m speaker.replay "行ってきます。" --add "いまの外は、くもりで11度です。"
    python -m speaker.replay "行ってきます。" --drop 一度にまとめて
"""
from __future__ import annotations

import argparse
import dataclasses
import sys
from collections import Counter
from datetime import datetime
from pathlib import Path

from .adapters.sarashina import Sarashina
from .adapters.telemetry import Telemetry
from .config import ConfigError, Settings
from .core.brain import SORRY, TRUNCATED, Brain
from .core.prompt import system_prompt
from .core.sight import describe_photo
from .tools import tools_for


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("question", help="頭に渡す言葉")
    parser.add_argument("photos", nargs="*", help="送る写真（顔を切ったあとのもの）")
    parser.add_argument("--seen", default="", help="見えたものの説明を、文で与える")
    parser.add_argument("--times", type=int, default=5, help="1つの条件をくり返す回数")
    parser.add_argument("--add", default="", help="頭への指示の末尾に足す文")
    parser.add_argument("--drop", action="append", default=[], help="頭への指示から抜く文に含まれる言葉")
    args = parser.parse_args()
    if args.times < 1:
        parser.error("--times は1以上の整数で指定してください")
    try:
        settings = Settings.load()
    except ConfigError as error:
        sys.exit(str(error))

    sarashina = Sarashina(settings.sarashina_api_key, settings.reasoning_effort)
    used: list[str] = []  # 今回の1回で、頭が使った道具

    def counted(tool):
        def run(**arguments):
            used.append(tool.name)
            return tool.run(**arguments)
        return dataclasses.replace(tool, run=run)

    def persona() -> str:
        kept = [sentence for sentence in system_prompt(settings.home_area, datetime.now()).split("。")
                if sentence and not any(word in sentence for word in args.drop)]
        return "。".join(kept) + "。" + args.add

    tools = [counted(tool) for tool in tools_for(settings.brave_api_key, reranker=sarashina)]
    quiet = Telemetry(echo=lambda line: None)
    tally: Counter[str] = Counter()
    for photo in [Path(name).expanduser() for name in args.photos] or [None]:
        for _ in range(args.times):
            used.clear()
            try:
                seen = describe_photo(sarashina.describe, photo.read_bytes()) if photo else args.seen
                answer = Brain(sarashina, tools, quiet, persona).answer(args.question, situation=seen)  # 毎回、白紙から
                failed = answer in (SORRY, TRUNCATED)  # 答えを作れなかった回は、「道具なし」と分けて数える
            except Exception as error:  # 通信の失敗などで止まらず、それまでの集計も失わない
                seen, answer, failed = args.seen, f"エラー: {error}", True
            did = "失敗" if failed else " + ".join(sorted(set(used))) or "道具なし"
            tally[did] += 1
            print(f"[{did}] 見えたもの: {seen[:60] or '（なし）'}\n    → {answer}")
    if args.add or args.drop:
        print(f"\n頭への指示: {persona()}")
    print(f"\n集計（{args.question}）")
    for did, count in tally.most_common():
        print(f"  {did}: {count}/{sum(tally.values())}")


if __name__ == "__main__":
    main()
