"""Per-memory metadata and scored retrieval, shared by the agent's components.

Concordia's memory bank is append-only text + embedding. Generative Agents
also scores every memory, so this component keeps, indexed like the bank:

  * ``scores``: 1-10 importance ("poignancy"), rated every
    ``check_interval_steps`` (by the ``[llm.rating]`` model when configured)
    with the original poignancy prompt, which describes the persona first;
    up to 50 memories are rated per call, with a JSON answer;
  * ``last_access``: the step a memory was created or last retrieved.

``retrieve`` ranks Concordia's associative candidates by
relevance + importance + recency (each min-max normalized, equal weights as
in the Generative Agents paper) and refreshes the last access of what it
returns. Reflection (evidence for insights), ``RelevantMemories``
(decision-time context) and ``DailyPlan`` (next-day agenda) all retrieve
through it. Components run ``pre_act`` in parallel threads, hence the lock.
"""

from __future__ import annotations

import logging
import threading
from collections.abc import Collection
from typing import Any, override

import numpy as np
from concordia.components.agent import memory as memory_component
from concordia.components.agent import observation as observation_component
from concordia.language_model import language_model
from concordia.typing import entity as entity_lib
from concordia.typing import entity_component

from sarashina_ss.llm.llm_json import ask_json
from sarashina_ss.simulation.world_state import WorldState

logger = logging.getLogger(__name__)

REFLECTION_TAG = "[reflection]"

# The Generative Agents poignancy prompt, batched, JSON answer.
_RATE_PROMPT = """\
Here is a brief description of {name}.
{identity}

On the scale of 1 to 10, where 1 is purely mundane (e.g., brushing teeth, \
making bed) and 10 is extremely poignant (e.g., a break up, college \
acceptance), rate the likely poignancy of each of the following events for \
{name}.

Events:
{numbered}
Answer with ONLY a JSON array of {n} integers, one per event, in order."""

DEFAULT_RATING = 4  # the original's fail-safe; unrated memories too
_RATING_BATCH = 50
_RECENCY_DECAY = 0.99  # per rank of staleness, as in Generative Agents
_CANDIDATE_FACTOR = 3  # associative candidates fetched per memory kept


def display_text(text: str) -> str:
    """A memory without its bookkeeping tags, for showing to the agent."""
    return (
        text.replace(REFLECTION_TAG, "")
        .replace(observation_component.OBSERVATION_TAG, "")
        .strip()
    )


def _minmax(values: list[float]) -> list[float]:
    lo, hi = min(values), max(values)
    if hi == lo:
        return [0.5] * len(values)
    return [(v - lo) / (hi - lo) for v in values]


class MemoryMeta(entity_component.ContextComponent):
    KEY = "__memory_meta__"

    def __init__(
        self,
        model: language_model.LanguageModel,
        world_state: WorldState,
        check_interval_steps: int = 30,
        identity: str = "",
    ):
        super().__init__()
        self._model = model
        self._world_state = world_state
        self._identity = identity  # stands in for the original's "iss"
        self._interval = max(1, check_interval_steps)
        self._lock = threading.RLock()
        # Checkpointed state.
        self._scores: list[int] = []  # the rated prefix of the bank
        self._last_access: list[int] = []  # the tracked prefix of the bank
        self._last_rating_step = 0

    # ------------------------------------------------------------------
    def _memory(self) -> memory_component.Memory:
        return self.get_entity().get_component(
            memory_component.DEFAULT_MEMORY_COMPONENT_KEY,
            type_=memory_component.Memory,
        )

    @property
    def scores(self) -> list[int]:
        with self._lock:
            return list(self._scores)

    def texts(self) -> list[str]:
        """Every memory text; memories added since the last call start being
        tracked with the current step as their last access."""
        with self._lock:
            texts = list(self._memory().get_all_memories_as_text())
            missing = len(texts) - len(self._last_access)
            self._last_access += [self._world_state.step] * max(0, missing)
            return texts

    # ------------------------------------------------------------------
    def _rate(self, texts: list[str]) -> list[int]:
        name = self.get_entity().name
        n = len(texts)

        def parse(data: Any) -> list[int]:
            if not isinstance(data, list):
                raise TypeError(f"expected a JSON array, got {type(data).__name__}")
            if len(data) != n:
                raise ValueError(f"expected {n} ratings, got {len(data)}")
            if not all(isinstance(v, int | float) and 1 <= v <= 10 for v in data):
                raise ValueError("ratings must be numbers between 1 and 10")
            return [int(v) for v in data]

        # The persona description, ending like the original's identity
        # stable set with the current date.
        date = f"Current Date: {self._world_state.current_time:%A %B %d}\n"
        prompt = _RATE_PROMPT.format(
            name=name,
            identity=f"{self._identity}\n{date}" if self._identity else date,
            n=n,
            numbered="\n".join(
                f"{i}. {display_text(t)}" for i, t in enumerate(texts, 1)
            ),
        )
        rater = self._world_state.rating_model or self._model
        budget = self._world_state.max_tokens["rating"]
        ratings = ask_json(rater, prompt, parse, max_tokens=budget)
        if ratings is None:
            logger.warning("%s: importance rating failed; using default", name)
            return [DEFAULT_RATING] * n
        return ratings

    def rate_pending(self) -> None:
        """Rate memories not rated yet, at most once per check interval."""
        with self._lock:
            step = self._world_state.step
            if step - self._last_rating_step < self._interval:
                return
            self._last_rating_step = step
            pending = self.texts()[len(self._scores) :]
            for start in range(0, len(pending), _RATING_BATCH):
                self._scores += self._rate(pending[start : start + _RATING_BATCH])

    # ------------------------------------------------------------------
    def _staleness_ranks(self) -> np.ndarray:
        """Rank of each memory by last access: 0 = most recently accessed
        (ties: the later memory counts as more recent)."""
        n = len(self._last_access)
        oldest_first = np.lexsort((np.arange(n), np.asarray(self._last_access)))
        ranks = np.empty(n, dtype=np.int64)
        ranks[oldest_first] = n - 1 - np.arange(n)
        return ranks

    def recently_accessed(self, n: int) -> list[str]:
        """The ``n`` most recently accessed (created or retrieved) memories,
        least recent first."""
        with self._lock:
            texts = self.texts()
            if n <= 0 or not texts:
                return []
            ranks = self._staleness_ranks()
            oldest_first = sorted(range(len(texts)), key=lambda i: -ranks[i])
            return [texts[i] for i in oldest_first[-n:]]

    def retrieve(
        self, query: str, k: int, exclude: Collection[str] = ()
    ) -> list[tuple[int, str]]:
        """The best ``k`` (index, text) memories for ``query``, best first.

        Relevance is the rank among Concordia's associative candidates
        (it returns text without similarity scores). Memories whose text is
        in ``exclude`` are skipped. The returned ones count as accessed now.
        """
        with self._lock:
            texts = self.texts()
            if not texts:
                return []
            found = self._memory().retrieve_associative(
                query, limit=_CANDIDATE_FACTOR * k + len(exclude)
            )
            by_text = {t: i for i, t in enumerate(texts)}
            cands = [
                i
                for i in dict.fromkeys(by_text[t] for t in found if t in by_text)
                if texts[i] not in exclude
            ]
            if not cands:
                return []
            relevance = [1 - r / max(1, len(cands) - 1) for r in range(len(cands))]
            importance = _minmax(
                [
                    self._scores[i] if i < len(self._scores) else DEFAULT_RATING
                    for i in cands
                ]
            )
            ranks = self._staleness_ranks()
            recency = _minmax([_RECENCY_DECAY ** int(ranks[i]) for i in cands])
            order = sorted(
                range(len(cands)),
                key=lambda j: -(relevance[j] + importance[j] + recency[j]),
            )
            best = [cands[j] for j in order[:k]]
            for i in best:
                self._last_access[i] = self._world_state.step
            return [(i, texts[i]) for i in best]

    # ------------------------------------------------------------------
    @override
    def pre_act(self, action_spec: entity_lib.ActionSpec) -> str:
        return ""

    @override
    def get_state(self) -> entity_component.ComponentState:
        with self._lock:
            return {
                "scores": list(self._scores),
                "last_access": list(self._last_access),
                "last_rating_step": self._last_rating_step,
            }

    @override
    def set_state(self, state: entity_component.ComponentState) -> None:
        with self._lock:
            self._scores = list(state.get("scores", []))
            self._last_access = list(state.get("last_access", []))
            self._last_rating_step = state.get("last_rating_step", 0)
