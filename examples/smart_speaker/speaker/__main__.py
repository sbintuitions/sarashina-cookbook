"""組み立て: 設定を読み、実物をつないで動かす。全体を知っているのはこのファイルだけ。

    sarashina-speaker        「サラシナ、行ってきます」のように、名前で呼んでから話しかける
"""
from __future__ import annotations

import sys
from contextlib import suppress
from datetime import datetime

from .adapters.audio import Loudspeaker, Microphone
from .adapters.faceless import faceless_camera
from .adapters.sarashina import Sarashina
from .adapters.telemetry import Telemetry
from .config import ConfigError, Settings
from .core.assistant import Assistant
from .core.attention import NAMES
from .core.brain import Brain
from .core.prompt import system_prompt
from .core.sight import Eye
from .tools import tools_for


def main() -> None:
    try:
        settings = Settings.load()
    except ConfigError as error:
        sys.exit(str(error))

    telemetry = Telemetry()
    sarashina = Sarashina(settings.sarashina_api_key, settings.reasoning_effort)
    brain = Brain(llm=sarashina, tools=tools_for(settings.brave_api_key, reranker=sarashina),
                  telemetry=telemetry,
                  persona=lambda: system_prompt(settings.home_area, datetime.now()))
    snap = faceless_camera(settings.camera_options)  # 顔を切ってから渡すカメラ。無ければ None
    look = Eye(snap, sarashina.describe, telemetry).look if snap else lambda: ""
    assistant = Assistant(recorder=Microphone(), ears=sarashina, brain=brain, mouth=sarashina,
                          speaker=Loudspeaker(), telemetry=telemetry, look=look)
    print(f"「{NAMES[0]}、行ってきます」のように話しかけてください")
    with suppress(KeyboardInterrupt):
        assistant.run()


if __name__ == "__main__":
    main()
