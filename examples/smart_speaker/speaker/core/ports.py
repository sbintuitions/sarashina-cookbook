"""core が外の世界に求める約束。

core はここにある型だけを知っている。Sarashina もマイクもカメラも知らない。
実物は adapters/ と tools/ にあり、__main__.py が組み立てる。
"""
from __future__ import annotations

from dataclasses import dataclass
from typing import Any, Callable, ContextManager, Iterable, Iterator, Protocol, Sequence


@dataclass(frozen=True)
class Tool:
    """頭に持たせる道具。いつ使うかは、description を読んで頭が決める。"""

    name: str
    description: str
    parameters: dict[str, Any]
    run: Callable[..., str]

    @property
    def schema(self) -> dict[str, Any]:
        return {"type": "function",
                "function": {"name": self.name,
                             "description": self.description,
                             "parameters": self.parameters}}


@dataclass(frozen=True)
class ToolCall:
    """頭からの「この道具をこの引数で使って」という依頼。"""

    id: str
    name: str
    arguments: dict[str, Any]


@dataclass(frozen=True)
class Reply:
    """頭の1回分の返事。"""

    message: dict[str, Any]              # 次の呼び出しにそのまま送り返す
    text: str = ""
    tool_calls: tuple[ToolCall, ...] = ()
    truncated: bool = False              # 上限に達して途中で切れた
    completion_tokens: int | None = None


class Recorder(Protocol):
    def record(self) -> bytes:
        """次の発話を1つ録り、WAV で返す。"""


class Ears(Protocol):
    def transcribe(self, wav: bytes) -> str: ...


class Llm(Protocol):
    def chat(self, messages: list[dict[str, Any]], tools: list[dict[str, Any]],
             may_use_tools: bool) -> Reply: ...


class Reranker(Protocol):
    def rank(self, query: str, documents: Sequence[str]) -> list[int]:
        """文書の番号（0始まり）を、質問との関連が高い順に返す。"""


class Mouth(Protocol):
    def speak(self, text: str) -> Iterator[bytes]:
        """文章を読み上げた音声を、できた分から順に返す。"""


class Speaker(Protocol):
    def play(self, sound: Iterable[bytes]) -> None:
        """届いた分から順に鳴らす。"""


class Telemetry(Protocol):
    def step(self, name: str, **facts: Any) -> ContextManager[dict[str, Any]]:
        """1つの処理を計る。with の中で、返された dict に事実を足せる。"""
