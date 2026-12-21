"""Sarashina の対話 API の返事を、core の Reply に読み替える。"""
from __future__ import annotations

import json
from typing import Any

from ..core.ports import Reply, ToolCall


def to_reply(payload: dict[str, Any]) -> Reply:
    choice = payload["choices"][0]
    message = choice["message"]  # 暗号化された思考（reasoning）ごと、手を加えずに持ち回る
    return Reply(
        message=message,
        text=message.get("content") or "",
        tool_calls=tuple(_to_tool_call(raw) for raw in message.get("tool_calls") or ()),
        truncated=choice.get("finish_reason") == "length",
        completion_tokens=(payload.get("usage") or {}).get("completion_tokens"),
    )


def _to_tool_call(raw: dict[str, Any]) -> ToolCall:
    function = raw["function"]
    try:
        arguments = json.loads(function.get("arguments") or "{}")
    except json.JSONDecodeError:
        arguments = {}
    return ToolCall(id=raw.get("id", ""), name=function["name"], arguments=arguments)
