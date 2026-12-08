"""Generative-Agents-style reflection, built on Concordia's memory component.

Reflection is independent of the plan component and optional. Every
``check_interval_steps`` engine steps the importance of the new memories
(rated by ``MemoryMeta``) is added up. When the importance accumulated since
the last reflection reaches ``importance_threshold`` the agent reflects, as in
the Generative Agents code (``reverie``'s ``reflect.py``):

  1. asks itself the 3 most salient high-level questions (focal points)
     about its N most recently accessed memories, N being the number of
     memories added since the last reflection (one call),
  2. for each question retrieves the 30 best memories through ``MemoryMeta``
     (relevance + importance + recency) and derives 5 insights from them,
     each citing the numbered memories it rests on (one call each),
  3. stores each insight back into its memory (so later retrieval can
     surface it) and keeps the latest ones to show in the decision prompt.

The prompts are the original ones asking for answers that can be validated
(one question per line; insights as JSON), parsed and retried through
``llm_json``.

Reflections are rated like any memory but only non-reflection memories count
toward the trigger, so reflections cannot trigger further reflection. An
insight records the indices of its evidence memories and its ``depth`` (1 +
the deepest cited insight), forming the reflection tree.
"""

from __future__ import annotations

import logging
from typing import Any, override

from concordia.components.agent import memory as memory_component
from concordia.language_model import language_model
from concordia.typing import entity as entity_lib
from concordia.typing import entity_component

from sarashina_ss.agents.components.memory_meta import (
    REFLECTION_TAG,
    MemoryMeta,
    display_text,
)
from sarashina_ss.llm.llm_json import ask_json
from sarashina_ss.simulation.actions import ACTION_TAG
from sarashina_ss.simulation.world_state import WorldState

logger = logging.getLogger(__name__)

# The released Generative Agents code: generate_focal_points(persona, 3),
# generate_insights_and_evidence(..., 5) and new_retrieve(..., n_count=30).
NUM_QUESTIONS = 3
NUM_INSIGHTS = 5
RETRIEVAL_K = 30

_QUESTIONS_PROMPT = """\
{statements}

Given only the information above, what are {k} most salient high-level \
questions we can answer about the subjects in the statements? One question \
per line, no numbering."""

_INSIGHTS_PROMPT = """\
Input:
{statements}

What {k} high-level insights can you infer from the above statements? \
Answer with ONLY a JSON array of objects like \
{{"insight": "<insight>", "evidence": [<numbers of the statements it rests on>]}}."""


def _lines(text: str) -> list[str]:
    return [ln.strip(" -*\t") for ln in text.splitlines() if ln.strip(" -*\t")]


def _statements(texts: list[str], numbered: bool) -> str:
    """Memories as the original's statement list (one per line, numbered
    from 0 for insights), without bookkeeping tags."""
    if numbered:
        return "".join(f"{n}. {display_text(t)}\n" for n, t in enumerate(texts))
    return "".join(f"{display_text(t)}\n" for t in texts)


def _parse_insights(data: Any) -> list[tuple[str, list[int]]]:
    out: list[tuple[str, list[int]]] = []
    for item in data if isinstance(data, list) else []:
        text = item.get("insight") if isinstance(item, dict) else None
        if not isinstance(text, str) or not text.strip():
            continue
        cited = item.get("evidence")
        out.append(
            (
                text.strip(),
                [
                    n
                    for n in (cited if isinstance(cited, list) else [])
                    if isinstance(n, int) and not isinstance(n, bool)
                ],
            )
        )
    if not out:
        raise ValueError("no insights")
    return out[:NUM_INSIGHTS]


class Reflection(entity_component.ContextComponent):
    KEY = "__reflection__"

    def __init__(
        self,
        model: language_model.LanguageModel,
        world_state: WorldState,
        importance_threshold: int = 150,
        check_interval_steps: int = 30,
        shown_insights: int = 5,
    ):
        super().__init__()
        self._model = model
        self._world_state = world_state
        self._threshold = importance_threshold
        self._interval = max(1, check_interval_steps)
        self._shown = shown_insights  # latest insights always shown; 0 = none
        # Checkpointed state.
        self._counted = 0  # memories whose importance was already added up
        self._importance = 0  # accumulated since the last reflection
        self._new_memories = 0  # non-reflection memories counted since then
        self._last_check_step = 0
        # Every insight: {"text", "evidence": [memory indices], "depth", "step"}.
        self._insights: list[dict[str, Any]] = []
        self._reflection_count = 0

    # ------------------------------------------------------------------
    def _meta(self) -> MemoryMeta:
        return self.get_entity().get_component(MemoryMeta.KEY, type_=MemoryMeta)

    def _memory(self) -> memory_component.Memory:
        return self.get_entity().get_component(
            memory_component.DEFAULT_MEMORY_COMPONENT_KEY,
            type_=memory_component.Memory,
        )

    def _llm(self) -> Any:
        return self._world_state.reflection_model or self._model

    def _questions(self, statements: str) -> list[str]:
        prompt = _QUESTIONS_PROMPT.format(statements=statements, k=NUM_QUESTIONS)
        text = self._llm().sample_text(
            prompt.strip(), max_tokens=self._world_state.max_tokens["reflection"]
        )
        return _lines(text)[:NUM_QUESTIONS]

    def _derive(self, question: str) -> list[tuple[str, list[tuple[int, str]]]]:
        """(insight, [(index, text) of its evidence]) pairs for ``question``."""
        name = self.get_entity().name
        evidence = self._meta().retrieve(question, RETRIEVAL_K)
        if not evidence:
            logger.warning("%s: no memories retrieved for question %r", name, question)
            return []
        prompt = _INSIGHTS_PROMPT.format(
            statements=_statements([t for _, t in evidence], numbered=True),
            k=NUM_INSIGHTS,
        )
        insights = ask_json(
            self._llm(),
            prompt,
            _parse_insights,
            max_tokens=self._world_state.max_tokens["reflection"],
        )
        if insights is None:
            logger.warning("%s: no valid insights for question %r", name, question)
            return []
        # Statements are numbered from 0; invalid citations are dropped.
        return [
            (
                text,
                [evidence[n] for n in sorted(set(cited)) if 0 <= n < len(evidence)],
            )
            for text, cited in insights
        ]

    def _reflect(self, new_memories: int) -> None:
        name = self.get_entity().name
        recent = self._meta().recently_accessed(new_memories)
        questions = self._questions(_statements(recent, numbered=False))
        if not questions:
            logger.warning("%s: reflection produced no questions", name)
        memory = self._memory()
        depth_of = {f"{REFLECTION_TAG} {r['text']}": r["depth"] for r in self._insights}
        step = self._world_state.step
        for question in questions:
            for insight, evidence in self._derive(question):
                depth = 1 + max((depth_of.get(t, 0) for _, t in evidence), default=0)
                # Buffered by Concordia, committed in its UPDATE phase.
                memory.add(f"{REFLECTION_TAG} {insight}")
                self._insights.append(
                    {
                        "text": insight,
                        "evidence": [i for i, _ in evidence],
                        "depth": depth,
                        "step": step,
                    }
                )
        self._reflection_count += 1

    def _maybe_reflect(self) -> None:
        step = self._world_state.step
        if step - self._last_check_step < self._interval:
            return
        self._last_check_step = step
        meta = self._meta()
        meta.rate_pending()
        texts, scores = meta.texts(), meta.scores
        new = [
            i
            for i in range(self._counted, len(scores))
            if REFLECTION_TAG not in texts[i]
        ]
        self._importance += sum(scores[i] for i in new)
        self._new_memories += len(new)
        self._counted = len(scores)
        if self._importance >= self._threshold:
            new_memories = self._new_memories
            self._importance, self._new_memories = 0, 0
            self._reflect(new_memories)

    # ------------------------------------------------------------------
    @override
    def pre_act(self, action_spec: entity_lib.ActionSpec) -> str:
        if action_spec.tag != ACTION_TAG:
            return ""
        self._maybe_reflect()
        shown = self._insights[-self._shown :] if self._shown > 0 else []
        if not shown:
            return ""
        return "\nYour reflections on recent events:\n" + "\n".join(
            f"- {i['text']}" for i in shown
        )

    @override
    def get_state(self) -> entity_component.ComponentState:
        return {
            "counted": self._counted,
            "importance": self._importance,
            "new_memories": self._new_memories,
            "last_check_step": self._last_check_step,
            "insights": [dict(i) for i in self._insights],
            "reflection_count": self._reflection_count,
        }

    @override
    def set_state(self, state: entity_component.ComponentState) -> None:
        self._counted = state.get("counted", 0)
        self._importance = state.get("importance", 0)
        self._new_memories = state.get("new_memories", 0)
        self._last_check_step = state.get("last_check_step", 0)
        self._insights = [dict(i) for i in state.get("insights", [])]
        self._reflection_count = state.get("reflection_count", 0)
