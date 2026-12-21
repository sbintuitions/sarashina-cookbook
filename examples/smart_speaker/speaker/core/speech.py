"""読み上げ向けの整形。

音声合成は絵文字や一部の記号を受け付けないので、頭の返事を安全な文字だけにする。
"""
from __future__ import annotations

import re
import unicodedata

MAX_CHARS = 700  # 音声合成の1リクエストの上限
FALLBACK = "はい。"

_READINGS = {"℃": "度", "…": "。", "\n": "。"}  # 正規化で化ける前に読みへ直す
_UNSPEAKABLE = re.compile(
    r"[^0-9A-Za-zぁ-ゖァ-ヺー一-鿿々、。！？ ]")


def speakable(text: str) -> str:
    for mark, reading in _READINGS.items():
        text = text.replace(mark, reading)
    text = re.sub(r"(?<![0-9０-９])[-－−](?=\d)", "マイナス", text)  # 負の数の符号は、読みへ直す
    text = unicodedata.normalize("NFKC", text)
    text = re.sub(r"(?<=\d)[~〜](?=\d)", "から", text)        # 5〜10度 → 5から10度
    text = re.sub(r"(\d{1,2}):(\d{2})", r"\1時\2分", text)     # 12:30 → 12時30分
    text = re.sub(r"(?<=\d)[-−](?=\d)", "の", text)           # 2026-12-18 → 2026の12の18
    text = text.replace("!", "！").replace("?", "？").replace("%", "パーセント")
    text = re.sub(r"(?<=\d)\.(?=\d)", "点", text)          # 12.5 → 12点5
    text = text.replace(",", "、").replace(".", "。")
    text = _UNSPEAKABLE.sub("", text)
    text = re.sub(r"([、。！？])[、。]+", r"\1", text).strip()  # 句読点の連続をまとめる
    if not text.strip("、。！？ "):
        return FALLBACK  # 読める文字が残らなかった
    # 音声合成は2文字からなので、1文字の答えは意味を変えずに句点で補う（犬 → 犬。）
    return (text if len(text) >= 2 else text + "。")[:MAX_CHARS]
