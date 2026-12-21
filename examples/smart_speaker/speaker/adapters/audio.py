"""マイクとスピーカー。Mac でも Raspberry Pi でも同じコードで動く。"""
from __future__ import annotations

import io
import itertools
import queue
import wave
from typing import Iterable, Iterator

import sounddevice

from . import vad
from .sarashina import SPEECH_RATE

SAMPLE_RATE = 16_000      # 音声認識が受け付ける形式: 16kHz・モノラル・16bit
AMBIENT_BLOCKS = 33       # 部屋の静けさを測る長さ（約1秒）


class Microphone:
    """声が始まってから、静かになるまでを録る。録るあいだだけマイクを開けるので、自分の声は聞かない。"""

    def __init__(self) -> None:
        self._threshold: float | None = None  # 声とみなす音量。最初の1回で、部屋に合わせて決める

    def record(self) -> bytes:
        blocks: queue.Queue[bytes] = queue.Queue()
        with sounddevice.RawInputStream(
                samplerate=SAMPLE_RATE, channels=1, dtype="int16", blocksize=vad.BLOCK_FRAMES,
                callback=lambda data, *_: blocks.put(bytes(data))):
            stream = iter(blocks.get, None)  # 終わりのない音声の流れ
            if self._threshold is None:
                print("周囲の音を測っています（1秒）")
                self._threshold = vad.threshold_for(itertools.islice(stream, AMBIENT_BLOCKS))
            return to_wav(vad.next_utterance(stream, self._threshold))


class Loudspeaker:
    def play(self, sound: Iterable[bytes]) -> None:
        """PCM を、届いた分から順に鳴らす。"""
        with sounddevice.RawOutputStream(samplerate=SPEECH_RATE, channels=1, dtype="int16") as out:
            for chunk in whole_samples(sound):
                out.write(chunk)


def whole_samples(chunks: Iterable[bytes]) -> Iterator[bytes]:
    """1サンプル（2バイト）が、届いた区切りで割れないようにそろえる。通信の区切りは、サンプルの境目と合わない。"""
    rest = b""
    for chunk in chunks:
        data = rest + chunk
        cut = len(data) - len(data) % 2
        rest = data[cut:]
        if cut:
            yield data[:cut]


def to_wav(pcm: bytes) -> bytes:
    buffer = io.BytesIO()
    with wave.open(buffer, "wb") as sound:
        sound.setnchannels(1)
        sound.setsampwidth(2)
        sound.setframerate(SAMPLE_RATE)
        sound.writeframes(pcm)
    return buffer.getvalue()
