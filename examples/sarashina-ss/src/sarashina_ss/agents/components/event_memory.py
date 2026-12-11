"""Generative-Agents-style event memories (``observation_memory = "event"``).

Replaces Concordia's ``ObservationToMemory``, which stores each observation
as one memory. In event mode the game master writes one perceived event per
line after the timestamp line (``SpatialMakeObservation``); this component
stores every event as its own memory, prefixed with that timestamp, unless
the same event is among the latest ``retention`` events stored, as in the
original's ``perceive.py`` (``retention`` = 5 there). A repeat after a gap is
stored again.

The comparison is on the event text (the original compares
subject/predicate/object triples). The window is checkpointed so resume and
fork stay exact. Concordia's memory bank also drops exact duplicate texts,
but the timestamp keeps a re-stored event distinct.
"""

from __future__ import annotations

from collections import deque
from typing import override

from concordia.components.agent import action_spec_ignored
from concordia.components.agent import memory as memory_component
from concordia.components.agent import observation as observation_component
from concordia.typing import entity_component


class EventObservationToMemory(action_spec_ignored.ActionSpecIgnored):
    def __init__(self, retention: int = 5):
        super().__init__("")
        self._retention = max(1, retention)
        # Checkpointed: the latest events stored, oldest first.
        self._recent: deque[str] = deque(maxlen=self._retention)

    @override
    def pre_observe(self, observation: str) -> str:
        lines = [ln.strip() for ln in observation.splitlines() if ln.strip()]
        stamp = ""
        if lines and lines[0].startswith("//") and lines[0].endswith("//"):
            stamp = lines.pop(0) + " "
        memory = self.get_entity().get_component(
            memory_component.DEFAULT_MEMORY_COMPONENT_KEY,
            type_=memory_component.Memory,
        )
        for event in lines:
            if event in self._recent:
                continue
            memory.add(f"{observation_component.OBSERVATION_TAG} {stamp}{event}")
            self._recent.append(event)
        return ""

    @override
    def _make_pre_act_value(self) -> str:
        return ""

    @override
    def get_state(self) -> entity_component.ComponentState:
        return {"recent": list(self._recent)}

    @override
    def set_state(self, state: entity_component.ComponentState) -> None:
        self._recent = deque(state.get("recent", []), maxlen=self._retention)
