"""注意: 聞こえた言葉が自分宛てかどうかを決める。"""
from __future__ import annotations

NAMES = ("サラシナ", "さらしな", "更級", "更科")  # 呼び名。音声認識の表記ゆれも含める
HEAD = 12                                        # 呼び名を探す範囲（文頭からの文字数）
SEPARATORS = "、。,.！？!? 　"


def question_in(heard: str) -> str:
    """「サラシナ、行ってきます」から「行ってきます」を取り出す。名前で呼ばれていなければ空。"""
    head = heard[:HEAD]
    for name in NAMES:
        at = head.find(name)
        if at != -1:
            return heard[at + len(name):].lstrip(SEPARATORS)
    return ""
