"""声の区切り: 音量だけを見て、話し始めと話し終わりを決める。"""
from __future__ import annotations

import math
from array import array
from collections import deque
from typing import Iterable

BLOCK_FRAMES = 480        # 16kHz で 0.03 秒
BLOCK_SECONDS = 0.03
LEAD_BLOCKS = 10          # 語頭が切れないよう、声の直前 0.3 秒も残す
SILENCE_SECONDS = 0.8     # これだけ静かなら話し終わり
MIN_LOUD_BLOCKS = 10      # 声が 0.3 秒に満たない音は、物音として捨てる
MAX_SECONDS = 20
QUIETEST_THRESHOLD = 300.0


def loudness(block: bytes) -> float:
    """16bit の音声ブロックの音量（二乗平均平方根）。"""
    samples = array("h", block)
    return math.sqrt(sum(s * s for s in samples) / len(samples)) if samples else 0.0


def threshold_for(ambient: Iterable[bytes]) -> float:
    """部屋の静けさから、声とみなす音量を決める。"""
    levels = [loudness(block) for block in ambient]
    return max(QUIETEST_THRESHOLD, 3 * sum(levels) / len(levels))


def next_utterance(blocks: Iterable[bytes], threshold: float) -> bytes:
    """音声の流れから発話を1つ切り出す。物音は読み飛ばす。流れが尽きたら空を返す。"""
    lead: deque[bytes] = deque(maxlen=LEAD_BLOCKS)
    voiced: list[bytes] = []
    loud_blocks = 0
    quiet = 0.0

    for block in blocks:
        loud = loudness(block) > threshold
        if not voiced:
            if loud:
                voiced, loud_blocks, quiet = [*lead, block], 1, 0.0
            else:
                lead.append(block)
            continue

        voiced.append(block)
        loud_blocks += loud
        quiet = 0.0 if loud else quiet + BLOCK_SECONDS
        if quiet >= SILENCE_SECONDS or len(voiced) * BLOCK_SECONDS >= MAX_SECONDS:
            if loud_blocks >= MIN_LOUD_BLOCKS:
                return b"".join(voiced)
            voiced = []   # 物音だった。聞き直す
            lead.clear()
    return b""
