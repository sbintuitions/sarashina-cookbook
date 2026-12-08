"""Acting component that short-circuits movement ticks without an LLM call.

While an agent has an in-progress path, its turn is spent walking: the act
component returns a canned "continues heading to X" action which the game
master resolves deterministically. The LLM is only consulted when the agent
must choose a new action.

With the thinking summary (``CurrentThinking``), a decision is a JSON answer
holding the action and the agent's updated thinking; only the action reaches
the game master. With ``ThinkingNotes`` (``thinking_notes``), the answer may
also carry a ``"note"`` (null = none), added to the agent's kept notes."""

from __future__ import annotations

import json
import logging
from collections.abc import Mapping, Sequence
from typing import override

from concordia.components.agent import concat_act_component
from concordia.document import interactive_document
from concordia.language_model import language_model
from concordia.typing import entity as entity_lib
from concordia.typing import entity_component

from sarashina_ss.agents import thinking_prompts
from sarashina_ss.agents.components.spatial import SpatialState
from sarashina_ss.agents.components.thinking import CurrentThinking, ThinkingNotes
from sarashina_ss.llm import llm_json
from sarashina_ss.llm.factory import SystemPromptModel
from sarashina_ss.simulation.actions import (
    ACTION_TAG,
    movement_continuation_text,
    strip_name_prefix,
)
from sarashina_ss.simulation.world_state import WorldState

logger = logging.getLogger(__name__)


class _MaxTokensModel(language_model.LanguageModel):
    """Replaces the ``max_tokens`` of every ``sample_text``: Concordia's
    ``ConcatActComponent`` hardcodes 2200 for the action decision, and this
    model is only used for decisions."""

    def __init__(self, model: language_model.LanguageModel, max_tokens: int):
        self._model = model
        self._max_tokens = max_tokens

    @override
    def sample_text(self, prompt: str, **kwargs) -> str:
        kwargs["max_tokens"] = self._max_tokens
        return self._model.sample_text(prompt, **kwargs)

    @override
    def sample_choice(
        self, prompt: str, responses: Sequence[str], **kwargs
    ) -> tuple[int, str, Mapping[str, object]]:
        return self._model.sample_choice(prompt, responses, **kwargs)


def _parse_note(value: object) -> str:
    """The ``"note"`` of a decision answer; empty for none (null, absent or
    a "null" string). A list of strings (several notes at once) is joined."""
    if value is None:
        return ""
    if isinstance(value, list) and all(isinstance(v, str) for v in value):
        value = " ".join(v.strip() for v in value if v.strip())
    if not isinstance(value, str):
        raise TypeError("note must be a string or null")
    value = value.strip()
    return "" if value.lower() in ("null", "none") else value


class SpatialActComponent(concat_act_component.ConcatActComponent):
    _current_tag: str = ""

    def __init__(
        self,
        model: language_model.LanguageModel,
        max_tokens: int = 2200,
        system_prompt: str = "",
        **kwargs,
    ):
        """``max_tokens``: budget of each decision call. ``system_prompt``:
        system message of every decision (empty = none, set with the thinking
        summary)."""
        self._system_prompt = system_prompt
        if system_prompt:
            model = SystemPromptModel(model, system_prompt)
        super().__init__(model=_MaxTokensModel(model, max_tokens), **kwargs)

    @override
    def get_action_attempt(
        self,
        contexts: entity_component.ComponentContextMapping,
        action_spec: entity_lib.ActionSpec,
    ) -> str:
        if action_spec.tag == ACTION_TAG:
            spatial = self.get_entity().get_component(
                SpatialState.KEY, type_=SpatialState
            )
            if spatial.has_active_path():
                return movement_continuation_text(
                    self.get_entity().name, spatial.destination or ""
                )
        self._current_tag = str(action_spec.tag or "")
        if action_spec.tag == ACTION_TAG:
            thinking = (
                self.get_entity().get_all_context_components().get(CurrentThinking.KEY)
            )
            if isinstance(thinking, CurrentThinking):
                return self._think_and_act(contexts, action_spec, thinking)
        return super().get_action_attempt(contexts, action_spec)

    def _think_and_act(
        self,
        contexts: entity_component.ComponentContextMapping,
        action_spec: entity_lib.ActionSpec,
        thinking: CurrentThinking,
    ) -> str:
        name = self.get_entity().name
        call_to_action = action_spec.call_to_action.replace("{name}", name)
        notes = self.get_entity().get_all_context_components().get(ThinkingNotes.KEY)
        if not isinstance(notes, ThinkingNotes):
            notes = None
        response_format = (
            thinking_prompts.notes_response_format(notes.queue_length)
            if notes is not None
            else thinking_prompts.RESPONSE_FORMAT
        )
        prompt = (
            f"{self._context_for_action(contexts)}\n\n"
            f"Exercise: {call_to_action}\n{response_format}\n"
        )

        def parse(data: object) -> tuple[str, str, str, str]:
            if not isinstance(data, dict):
                raise TypeError("expected a JSON object")
            action = str(data.get("action") or "").strip()
            thought = str(data.get("thinking") or "").strip()
            if not action or not thought:
                raise ValueError("action and thinking are required")
            action = strip_name_prefix(name, action.splitlines()[0])
            note = _parse_note(data.get("note")) if notes is not None else ""
            return action, thought, note, json.dumps(data, ensure_ascii=False)

        # max_tokens is replaced by _MaxTokensModel.
        answer = llm_json.ask_json(self._model, prompt, parse, max_tokens=2200)
        ws = self._world_state()
        if answer is None:
            # Keep the previous thinking; an unusable answer is a no-op turn.
            logger.warning("%s: no valid action+thinking answer; waiting", name)
            action, raw = "wait", "(no valid answer)"
        else:
            action, thought, note, raw = answer
            # All pre_acts of the step are done, so the states can change.
            thinking.set_note(thought)
            ws.thoughts[name] = thinking.note
            # The step line for this decision carries the post-resolve step.
            if notes is not None and notes.add(note, ws.step + 1, ws.current_time):
                ws.notes[name] = notes.notes
        output = f"{name} {action}" if self._prefix_entity_name else action
        self._logging_channel(
            {
                "Summary": f"Action: {output}",
                "Value": output,
                "Prompt": prompt.splitlines(),
            }
        )
        # The thinking is private: logged with the answer, never an event.
        self._record_io(f"{self._system_prompt}\n\n{prompt}", raw)
        return output

    @override
    def _log(self, result: str, prompt: interactive_document.InteractiveDocument):
        super()._log(result, prompt)
        self._record_io(prompt.view().text(), result)

    def _world_state(self) -> WorldState:
        return (
            self.get_entity()
            .get_component(SpatialState.KEY, type_=SpatialState)
            .world_state
        )

    def _record_io(self, prompt: str, result: str) -> None:
        ws = self._world_state()
        if ws.agent_io_sink is not None:
            # The step line for this action carries the post-resolve step.
            ws.agent_io_sink(
                ws.step + 1, self.get_entity().name, prompt, result, self._current_tag
            )
