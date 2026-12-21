"""頭: 質問に答える。必要なら道具を使い、答えが出るまで考え直す。"""
from __future__ import annotations

import json
from typing import Any, Callable, Sequence

from .ports import Llm, Telemetry, Tool, ToolCall

SORRY = "すみません、うまく答えられませんでした。"
TRUNCATED = "すみません、考えがまとまりませんでした。もう一度お願いします。"
MAX_TOOL_ROUNDS = 4  # 道具を使えるのはここまで。次の1回は道具なしで、必ず答えさせる


class Brain:
    def __init__(self, llm: Llm, tools: Sequence[Tool], telemetry: Telemetry,
                 persona: Callable[[], str]) -> None:
        self._llm = llm
        self._tools = {tool.name: tool for tool in tools}
        self._telemetry = telemetry
        self._persona = persona

    def answer(self, question: str, situation: str = "") -> str:
        """situation（いま見えているもの）は、あれば質問に添える。"""
        asked = question + (f"\n\n（いまの様子: {situation}）" if situation else "")
        messages: list[dict[str, Any]] = [{"role": "system", "content": self._persona()},
                                          {"role": "user", "content": asked}]
        schemas = [tool.schema for tool in self._tools.values()]
        for round_no in range(1, MAX_TOOL_ROUNDS + 2):
            with self._telemetry.step("llm", round=round_no) as facts:
                reply = self._llm.chat(messages, schemas, may_use_tools=round_no <= MAX_TOOL_ROUNDS)
                facts.update(completion_tokens=reply.completion_tokens,
                             tool_calls=len(reply.tool_calls))
            if reply.truncated:
                return TRUNCATED
            if not reply.tool_calls:
                return reply.text or SORRY
            messages.append(reply.message)
            messages.extend(self._use(call) for call in reply.tool_calls)
        return SORRY

    def _use(self, call: ToolCall) -> dict[str, Any]:
        arguments = json.dumps(call.arguments, ensure_ascii=False)
        with self._telemetry.step("tool", tool=call.name, arguments=arguments) as facts:
            try:
                result = self._tools[call.name].run(**call.arguments)
            except Exception as error:  # 失敗は頭に伝え、言い直す機会を与える
                facts["error"] = repr(error)
                result = json.dumps({"error": str(error)}, ensure_ascii=False)
        return {"role": "tool", "tool_call_id": call.id, "content": result}
