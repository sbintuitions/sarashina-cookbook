"""やり取り: 聞き、名前で呼ばれていたら、見て、考えて、声で答える。"""
from __future__ import annotations

import sys
import time
from itertools import chain
from typing import Callable

from .attention import question_in
from .brain import Brain
from .ports import Ears, Mouth, Recorder, Speaker, Telemetry
from .speech import speakable


class Assistant:
    def __init__(self, recorder: Recorder, ears: Ears, brain: Brain, mouth: Mouth,
                 speaker: Speaker, telemetry: Telemetry,
                 look: Callable[[], str] = lambda: "") -> None:
        self._recorder = recorder
        self._ears = ears
        self._brain = brain
        self._mouth = mouth
        self._speaker = speaker
        self._telemetry = telemetry
        self._look = look  # いま見えているものの説明を返す。カメラが無ければ空

    def run(self) -> None:
        while True:
            try:
                self.turn()
            except Exception as error:  # 1回の失敗で止まらない
                print(f"エラー: {error}", file=sys.stderr)
                time.sleep(1)  # 失敗が続くとき（マイクが抜けたなど）に、空回りしない

    def turn(self) -> None:
        wav = self._recorder.record()
        with self._telemetry.step("wait"):  # 話し終わりから、答えの声が出るまで
            with self._telemetry.step("asr") as facts:
                question = question_in(heard := self._ears.transcribe(wav))
                if question:  # 自分宛てでない言葉は、画面にも残さない
                    facts["heard"] = heard
            if not question:
                return
            answer = self._brain.answer(question, situation=self._look())
            print(f"答え: {answer}")
            spoken = speakable(answer)
            with self._telemetry.step("tts", chars=len(spoken)):  # 最初の音が届くまで
                sound = self._mouth.speak(spoken)
                first = next(sound, b"")
        self._speaker.play(chain([first], sound))  # 続きは、届いた分から鳴らす
