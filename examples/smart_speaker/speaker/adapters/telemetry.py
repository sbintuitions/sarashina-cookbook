"""計測: 各処理の所要時間を、端末に1行ずつ出す。

asr / camera / vision / llm / tool / tts が並び、最後に wait が出る。
tts は、音声合成の最初の音が届くまで。wait は、話し終わってから答えの声が出るまで。
"""
from __future__ import annotations

import time
from contextlib import contextmanager
from typing import Any, Callable, Iterator


class Telemetry:
    def __init__(self, echo: Callable[[str], None] = print) -> None:
        self._echo = echo

    @contextmanager
    def step(self, name: str, **facts: Any) -> Iterator[dict[str, Any]]:
        started = time.monotonic()
        try:
            yield facts
        except Exception as error:
            facts["error"] = str(error) or type(error).__name__  # 失敗の理由を、ログに残す
            raise
        finally:
            known = {key: value for key, value in facts.items() if value is not None}
            self._echo(f"{time.monotonic() - started:7.2f}s  {name:<5} "
                       + "  ".join(f"{key}={_brief(value)}" for key, value in known.items()))


def _brief(value: Any, limit: int = 60) -> str:
    text = "\\n".join(str(value).splitlines())
    return text if len(text) <= limit else text[:limit] + "…"
