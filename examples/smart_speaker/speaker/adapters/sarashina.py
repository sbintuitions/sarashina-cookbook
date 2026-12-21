"""Sarashina API（https://docs.sarashina.ai/）: 耳・頭・目・口・目利きを、1つの接続で担う。"""
from __future__ import annotations

import base64
import json
import time
from typing import Any, Callable, Iterator, Sequence

import requests

from ..core.attention import NAMES
from ..core.ports import Reply
from .replies import to_reply

ASR_MODEL = "sarashina3.2-asr"
CHAT_MODEL = "sarashina3.2-mini-thinking"
VISION_MODEL = "sarashina3.2v-nano-thinking"
TTS_MODEL = "sarashina3.2-tts"
RERANK_MODEL = "sarashina3-rerank"
VOICE = "ja_f_2"
SPEECH_RATE = 24_000         # 音声合成が返す PCM: 24kHz・モノラル・16bit
SPEECH_CHUNK_BYTES = 4_800   # 0.1 秒ぶんずつ受け取る


class SarashinaError(RuntimeError):
    pass


class Sarashina:
    def __init__(self, api_key: str, reasoning_effort: str = "low",
                 base_url: str = "https://api.sarashina.ai/v1", session: Any = None,
                 sleep: Callable[[float], None] = time.sleep) -> None:
        self._reasoning_effort = reasoning_effort  # 頭の考える量
        self._base_url = base_url
        self._sleep = sleep
        self._http = session or requests.Session()  # 接続を使い回して往復を速くする
        self._http.headers["Authorization"] = f"Bearer {api_key}"

    # ---- 耳 ----
    def transcribe(self, wav: bytes) -> str:
        """16kHz・モノラル・16bit の WAV を文字にする。呼び名は、聞き取りやすいよう伝えておく。"""
        form = {"model": ASR_MODEL, "response_format": "json",
                "keywords": json.dumps(NAMES[:1], ensure_ascii=False)}
        response = self._post("/audio/transcriptions", data=form,
                              files={"file": ("speech.wav", wav, "audio/wav")})
        return response.json().get("text", "").strip()

    # ---- 頭 ----
    def chat(self, messages: list[dict[str, Any]], tools: list[dict[str, Any]],
             may_use_tools: bool) -> Reply:
        body: dict[str, Any] = {"model": CHAT_MODEL, "messages": messages,
                                "reasoning_effort": self._reasoning_effort}
        if tools:
            body.update(tools=tools, tool_choice="auto" if may_use_tools else "none")
        return to_reply(self._post("/chat/completions", json=body).json())

    # ---- 目 ----
    def describe(self, jpeg: bytes, instruction: str) -> str:
        """JPEG 1枚を見て、指示に答える。"""
        image = {"url": "data:image/jpeg;base64," + base64.b64encode(jpeg).decode("ascii")}
        content = [{"type": "text", "text": instruction}, {"type": "image_url", "image_url": image}]
        body = {"model": VISION_MODEL, "reasoning_effort": "low",
                "messages": [{"role": "user", "content": content}]}
        reply = self._post("/chat/completions", json=body).json()
        return (reply["choices"][0]["message"].get("content") or "").strip()

    # ---- 口 ----
    def speak(self, text: str) -> Iterator[bytes]:
        """文章を読み上げた PCM を、できた分から順に返す。全部できるのを待たないので、すぐ鳴らし始められる。"""
        body = {"model": TTS_MODEL, "input": text, "voice": VOICE,
                "response_format": "pcm", "stream_format": "audio"}
        response = self._post("/audio/speech", json=body, stream=True)
        return response.iter_content(chunk_size=SPEECH_CHUNK_BYTES)

    # ---- 目利き ----
    def rank(self, query: str, documents: Sequence[str]) -> list[int]:
        """文書の番号を、質問との関連が高い順に返す。"""
        body = {"model": RERANK_MODEL, "query": query, "documents": list(documents),
                "task_type": "GENERAL_QA"}
        result = self._post("/rerank", json=body).json()["data"][0]["result"]
        return [item["document_id"] for item in result]

    def _post(self, path: str, retries: int = 2, **kwargs: Any) -> Any:
        """レート制限（429）のときは、指示された秒数だけ待って送り直す。"""
        for attempt in range(retries + 1):
            response = self._http.post(self._base_url + path, timeout=180, **kwargs)
            if response.status_code != 429 or attempt == retries:
                break
            try:
                wait = float(response.headers.get("Retry-After", 5))
            except ValueError:
                wait = 5.0
            self._sleep(wait)
        if response.status_code >= 400:
            raise SarashinaError(f"{path} → {response.status_code}: {response.text[:200]}")
        return response
