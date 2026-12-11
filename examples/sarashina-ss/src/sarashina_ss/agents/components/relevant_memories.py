"""Decision-time memory retrieval, as in Generative Agents.

Before every new action decision the agent retrieves the memories that best
match its latest observations (relevance + importance + recency, via
``MemoryMeta``) and sees them next to the recent observations. Memories the
agent already sees in its recent-observation window are skipped, so what is
added is the *older* knowledge that window no longer holds. Walking ticks
(no LLM decision) skip the retrieval.
"""

from __future__ import annotations

from typing import override

from concordia.components.agent import memory as memory_component
from concordia.components.agent import observation as observation_component
from concordia.typing import entity as entity_lib
from concordia.typing import entity_component

from sarashina_ss.agents.components.memory_meta import MemoryMeta, display_text
from sarashina_ss.agents.components.spatial import SpatialState
from sarashina_ss.simulation.actions import ACTION_TAG

_QUERY_OBSERVATIONS = 3  # latest observations that form the retrieval query


class RelevantMemories(entity_component.ContextComponent):
    KEY = "__relevant_memories__"

    def __init__(self, k: int = 8, observation_window: int = 100):
        super().__init__()
        self._k = k
        self._window = observation_window

    @override
    def pre_act(self, action_spec: entity_lib.ActionSpec) -> str:
        if action_spec.tag != ACTION_TAG:
            return ""
        entity = self.get_entity()
        if entity.get_component(SpatialState.KEY, type_=SpatialState).has_active_path():
            return ""
        meta = entity.get_component(MemoryMeta.KEY, type_=MemoryMeta)
        memory = entity.get_component(
            memory_component.DEFAULT_MEMORY_COMPONENT_KEY,
            type_=memory_component.Memory,
        )
        recent = list(memory.retrieve_recent(limit=max(self._window, 1)))
        observed = [
            t for t in recent if observation_component.OBSERVATION_TAG in t
        ] or recent
        if not observed:
            return ""
        meta.rate_pending()
        hits = meta.retrieve(
            " ".join(observed[-_QUERY_OBSERVATIONS:]), self._k, exclude=set(recent)
        )
        if not hits:
            return ""
        lines = [f"- {display_text(text)}" for _, text in hits]
        return "\nRelevant memories:\n" + "\n".join(lines)

    @override
    def get_state(self) -> entity_component.ComponentState:
        return {}

    @override
    def set_state(self, state: entity_component.ComponentState) -> None:
        pass
