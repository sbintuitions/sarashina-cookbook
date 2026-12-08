"""The agent's current thinking, carried between decisions.

``[simulation] thinking_summary``: each action decision answers with the
action *and* a short first-person summary of the agent's thinking, which
replaces the previous one (a state of fixed size, not a log). It is
shown at the next decision; walking ticks make no decision and leave it
unchanged. ``SpatialActComponent`` asks for and parses the answer; all prompt
texts are in ``sarashina_ss.agents.thinking_prompts``. It is
checkpointed here, so resume stays exact.

``[simulation] thinking_notes`` adds ``ThinkingNotes``: notes the agent
writes for itself in the same answer, kept in a sliding window.
"""

from __future__ import annotations

from datetime import datetime
from typing import override

from concordia.typing import entity as entity_lib
from concordia.typing import entity_component

from sarashina_ss.agents import thinking_prompts
from sarashina_ss.agents.components.spatial import SpatialState
from sarashina_ss.simulation.actions import ACTION_TAG


class CurrentThinking(entity_component.ContextComponent):
    """The thinking, shown under ``LABEL`` at each new decision (not while
    walking)."""

    KEY = "__thinking__"
    LABEL = thinking_prompts.CONTEXT_LABEL

    def __init__(self):
        super().__init__()
        self._note = ""

    @property
    def note(self) -> str:
        return self._note

    @override
    def pre_act(self, action_spec: entity_lib.ActionSpec) -> str:
        if action_spec.tag != ACTION_TAG or not self._note:
            return ""
        entity = self.get_entity()
        if entity.get_component(SpatialState.KEY, type_=SpatialState).has_active_path():
            return ""
        return f"{self.LABEL}:\n{self._note}"

    @override
    def get_state(self) -> entity_component.ComponentState:
        return {"note": self._note}

    @override
    def set_state(self, state: entity_component.ComponentState) -> None:
        self._note = str(state.get("note", ""))

    def set_note(self, note: str) -> None:
        """Replace the thinking; called by the act component after a decision
        (all ``pre_act``s of the step have finished by then)."""
        self._note = note.strip()


class ThinkingNotes(entity_component.ContextComponent):
    """``[simulation] thinking_notes``: notes the agent writes for itself
    (``"note"`` of a decision answer, ``thinking_prompts.NOTES_RESPONSE_FORMAT``),
    shown under ``thinking_prompts.NOTES_LABEL`` at each new decision (not
    while walking). Only the latest ``queue_length`` are kept, the oldest
    forgotten first, so the state never grows with the run. Each note keeps
    the step line it was written in (``step``) and the decision's time.
    ``SpatialActComponent`` adds a decision's note with ``add`` after all
    ``pre_act``s. Checkpointed here, so resume stays exact."""

    KEY = "__notes__"

    def __init__(self, queue_length: int = 10):
        super().__init__()
        self._queue_length = queue_length
        self._notes: list[dict[str, object]] = []

    @property
    def queue_length(self) -> int:
        return self._queue_length

    @property
    def notes(self) -> list[dict[str, object]]:
        """The kept notes, oldest first: ``{"step", "time", "text"}``."""
        return [dict(n) for n in self._notes]

    def add(self, text: str, step: int, time: datetime) -> bool:
        """Add a note written at ``time`` (shown in the step line ``step``);
        False (nothing changes) for an empty note or one the agent already
        has."""
        text = text.strip()
        if not text or any(n["text"] == text for n in self._notes):
            return False
        self._notes.append({"step": step, "time": time.isoformat(), "text": text})
        del self._notes[: -self._queue_length]
        return True

    @override
    def pre_act(self, action_spec: entity_lib.ActionSpec) -> str:
        if action_spec.tag != ACTION_TAG or not self._notes:
            return ""
        entity = self.get_entity()
        if entity.get_component(SpatialState.KEY, type_=SpatialState).has_active_path():
            return ""
        return thinking_prompts.notes_context(
            [(_clock(str(n["time"])), str(n["text"])) for n in self._notes]
        )

    @override
    def get_state(self) -> entity_component.ComponentState:
        return {"notes": self.notes}

    @override
    def set_state(self, state: entity_component.ComponentState) -> None:
        notes = state.get("notes", [])
        self._notes = [
            {"step": int(n["step"]), "time": str(n["time"]), "text": str(n["text"])}  # type: ignore[index]
            for n in notes  # type: ignore[union-attr]
        ][-self._queue_length :]


def _clock(iso: str) -> str:
    """``"HH:MM"`` of an ISO time (empty if it is not one)."""
    try:
        return datetime.fromisoformat(iso).strftime("%H:%M")
    except ValueError:
        return ""
