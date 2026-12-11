"""Shared runtime state of a spatial simulation.

A single ``WorldState`` instance is shared by the game master's components
and every agent's spatial component. It holds the ground truth about agent
positions, in-progress paths, the simulation clock, and the recent public
events (speech, visible actions) used for perception.

Note on copying: Concordia's generic Simulation deep-copies prefabs (and
their params) when instantiating entities. ``WorldState`` therefore defines
``__deepcopy__`` as identity so all prefab copies keep pointing at the same
runtime state.
"""

from __future__ import annotations

from collections import deque
from collections.abc import Callable
from dataclasses import dataclass, field
from datetime import datetime, timedelta
from typing import Any

from sarashina_ss.config import TASK_MAX_TOKENS
from sarashina_ss.world.grid import TileGrid
from sarashina_ss.world.zones import Zones


@dataclass
class AgentRuntime:
    name: str
    position: tuple[int, int]
    planned_path: list[tuple[int, int]] = field(default_factory=list)
    destination: str | None = None
    # Short human-readable status, shown in the UI.
    status: str = "idle"


@dataclass
class PublicEvent:
    """A resolved event observable by agents within range."""

    step: int
    kind: str  # "say" | "move" | "use" | "action"
    agent: str
    text: str
    position: tuple[int, int]
    time: str  # ISO format sim time
    # Areas a "say" made in a broadcast zone reaches (empty = earshot only).
    broadcast: tuple[str, ...] = ()


class WorldState:
    def __init__(
        self,
        grid: TileGrid,
        zones: Zones,
        start_time: datetime,
        seconds_per_step: int = 10,
    ):
        self.grid = grid
        self.zones = zones
        self.start_time = start_time
        self.seconds_per_step = seconds_per_step
        self.step = 0
        self.agents: dict[str, AgentRuntime] = {}
        self.recent_events: deque[PublicEvent] = deque(maxlen=200)
        # Optional sink for agent prompts/responses (set by the runner):
        # callable(step, agent, prompt, response, tag).
        self.agent_io_sink: Callable[[int, str, str, str, str], None] | None = None
        # Optional per-task models ([llm.<task>] in the config); None = the
        # agent's own model.
        self.act_model: Any | None = None
        self.plan_agenda_model: Any | None = None
        self.plan_hour_model: Any | None = None
        self.rating_model: Any | None = None
        self.reflection_model: Any | None = None
        # Token budget of each task's calls (the runner sets them from the
        # current config: a ceiling, not behaviour, so not per run).
        self.max_tokens: dict[str, int] = dict(TASK_MAX_TOKENS)
        # Thinking notes written by this step's decisions (thinking_summary);
        # the runner moves them into the step line's "thoughts" and clears
        # them. Not checkpointed: the note itself is, in CurrentThinking.
        self.thoughts: dict[str, str] = {}
        # Agents whose kept notes changed this step (thinking_notes), with
        # all their kept notes; the runner moves them into the step line's
        # "notes" like ``thoughts``. Checkpointed in ThinkingNotes.
        self.notes: dict[str, list[dict[str, Any]]] = {}

    # Concordia's Simulation deep-copies prefab params; keep identity.
    def __deepcopy__(self, memo: dict) -> WorldState:
        return self

    # ------------------------------------------------------------------
    # Clock
    # ------------------------------------------------------------------
    @property
    def current_time(self) -> datetime:
        return self.start_time + timedelta(seconds=self.step * self.seconds_per_step)

    def advance_step(self) -> None:
        self.step += 1

    # ------------------------------------------------------------------
    # Agents
    # ------------------------------------------------------------------
    def add_agent(self, name: str, position: tuple[int, int]) -> None:
        self.agents[name] = AgentRuntime(name=name, position=position)

    def positions(self) -> dict[str, tuple[int, int]]:
        return {name: a.position for name, a in self.agents.items()}

    # ------------------------------------------------------------------
    # Events
    # ------------------------------------------------------------------
    def record_event(self, event: PublicEvent) -> None:
        self.recent_events.append(event)
