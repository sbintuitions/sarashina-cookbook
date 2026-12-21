"""見る: 写真を1枚撮り、目のモデルに、写っているものを説明させる。

目のモデルには質問を渡さない。渡すと、気温も知らないのに「寒くなさそうです」と自分で答えてしまう。
見えることだけを説明させ、判断は頭に任せる。
"""
from __future__ import annotations

import re
from typing import Callable

from .ports import Telemetry

INSTRUCTION = "写真に写っているものを説明してください。見えることだけを書き、判断や推測は書かないでください。"


def describe_photo(describe: Callable[[bytes, str], str], photo: bytes) -> str:
    """説明文だけを返す。目のモデルは <bbox>…</bbox> などのタグや、箇条書きの記号を混ぜることがある。"""
    seen = re.sub(r"<bbox>.*?</bbox>|</?[A-Za-z_]+>", "", describe(photo, INSTRUCTION), flags=re.DOTALL)
    return " ".join(line.strip(" ・-*　") for line in seen.splitlines() if line.strip(" ・-*　"))


class Eye:
    def __init__(self, snap: Callable[[], bytes], describe: Callable[[bytes, str], str],
                 telemetry: Telemetry) -> None:
        self._snap = snap          # 送ってよい写真を返す。無ければ空
        self._describe = describe
        self._telemetry = telemetry

    def look(self) -> str:
        """いま見えているものの説明。送れる写真が無ければ空。"""
        with self._telemetry.step("camera") as facts:
            photo = self._snap()
            facts["bytes"] = len(photo)
        if not photo:
            return ""
        with self._telemetry.step("vision") as facts:
            facts["seen"] = describe_photo(self._describe, photo)
        return facts["seen"]
