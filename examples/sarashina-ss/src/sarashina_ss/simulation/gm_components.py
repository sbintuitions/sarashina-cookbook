"""Game master components implementing the spatial constraint manager.

These replace Concordia's LLM-driven observation / next-acting /
action-spec / resolution components with deterministic, map-grounded
versions. The LLM is only used by the agents when they decide on a new
action; everything the world enforces (movement, earshot,
clock) is computed here.
"""

from __future__ import annotations

import json
import random
from collections.abc import Sequence

from concordia.components.agent import memory as memory_component
from concordia.components.game_master import event_resolution as event_resolution_lib
from concordia.components.game_master import next_acting as next_acting_lib
from concordia.typing import entity as entity_lib
from concordia.typing import entity_component

from sarashina_ss.simulation.actions import (
    ACTION_TAG,
    CALL_TO_ACTION_TEMPLATE,
    ActionKind,
    parse_action,
)
from sarashina_ss.simulation.world_state import PublicEvent, WorldState
from sarashina_ss.world.pathfinding import astar
from sarashina_ss.world.perception import BROADCAST, distance, hearing

# Markers used to extract the entity name from engine call_to_action strings.
OBSERVE_MARKER = "SS_OBSERVE::"
ACTION_SPEC_MARKER = "SS_ACTION_SPEC::"
# Speech within earshot keeps the plain "heard:" line. Speech that only
# arrives through a broadcast zone's loudspeakers says so, and that the
# speaker is too far away to talk with.
HEARD = "{name} heard: {text}"
HEARD_BROADCAST = (
    "{name} heard through the loudspeakers: {text} "
    "({speaker} is too far away to talk with directly)"
)
# A broadcast zone in sight (the zone's description, or its default).
ZONE_NEARBY = "The {label} is nearby: {description}"


def _name_from_call(call_to_action: str, marker: str) -> str:
    if marker in call_to_action:
        return call_to_action.split(marker, 1)[1].strip()
    return call_to_action.strip()


class SimClock(entity_component.ContextComponent):
    """Deterministic clock: step * seconds_per_step from the start time."""

    KEY = "sim_clock"

    def __init__(self, world_state: WorldState):
        super().__init__()
        self._ws = world_state

    def pre_act(self, action_spec: entity_lib.ActionSpec) -> str:
        return f"\nCurrent time: {self._ws.current_time:%Y-%m-%d %H:%M:%S}"

    def get_state(self) -> entity_component.ComponentState:
        return {"step": self._ws.step}

    def set_state(self, state: entity_component.ComponentState) -> None:
        self._ws.step = int(state["step"])


class SpatialMakeObservation(entity_component.ContextComponent):
    """Deterministic, range-limited observations for each agent."""

    KEY = "__make_observation__"

    def __init__(
        self,
        world_state: WorldState,
        vision_radius: int = 8,
        speech_radius: int = 6,
        max_events: int = 5,
        max_nearby: int = 5,
        event_bandwidth: int | None = None,
        broadcast_speech: bool = False,
    ):
        super().__init__()
        self._ws = world_state
        self._vision_radius = vision_radius
        self._speech_radius = speech_radius
        # Describe broadcast zones in sight (only when they work in this run).
        self._broadcast_speech = broadcast_speech
        # None: one step summary (agents/objects nearby on one line each).
        # N: one event per line, only the N closest seen ones (the original's
        # att_bandwidth); speech is always included.
        self._event_bandwidth = event_bandwidth
        self._max_events = max_events
        self._max_nearby = max_nearby
        self._last_observed_step: dict[str, int] = {}

    def pre_act(self, action_spec: entity_lib.ActionSpec) -> str:
        if action_spec.output_type != entity_lib.OutputType.MAKE_OBSERVATION:
            return ""
        name = _name_from_call(action_spec.call_to_action, OBSERVE_MARKER)
        return self._make_observation(name)

    def _make_observation(self, name: str) -> str:
        ws = self._ws
        rt = ws.agents.get(name)
        if rt is None:
            return ""
        px, py = rt.position
        here = ws.zones.describe(px, py)

        # Nearby agents.
        nearby = []
        for other_name, other in ws.agents.items():
            if other_name == name:
                continue
            d = distance(rt.position, other.position)
            if d <= self._vision_radius and ws.grid.has_line_of_sight(
                rt.position, other.position
            ):
                nearby.append((d, other_name, ws.zones.describe(*other.position)))
        nearby.sort(key=lambda t: t[0])
        nearby = nearby[: self._max_nearby]

        # Nearby objects.
        objects = [
            (distance(rt.position, (o.x, o.y)), o)
            for o in ws.grid.world.objects
            if distance(rt.position, (o.x, o.y)) <= self._vision_radius
            and ws.grid.has_line_of_sight(rt.position, (o.x, o.y))
        ]
        objects.sort(key=lambda t: t[0])
        objects = objects[: self._max_nearby]
        zones = self._visible_zones(rt.position)

        # New public events since the agent's last observation.
        last = self._last_observed_step.get(name, 0)
        heard: list[str] = []
        seen: list[tuple[float, str]] = []
        for event in ws.recent_events:
            if event.step < last or event.agent == name:
                continue
            if event.kind == "say":
                how = hearing(
                    event.position,
                    rt.position,
                    self._speech_radius,
                    ws.grid,
                    event.broadcast,
                )
                if how is not None:
                    template = HEARD_BROADCAST if how == BROADCAST else HEARD
                    heard.append(
                        template.format(name=name, text=event.text, speaker=event.agent)
                    )
                continue
            d = distance(rt.position, event.position)
            if d <= self._vision_radius and ws.grid.has_line_of_sight(
                rt.position, event.position
            ):
                seen.append((d, event.text))
        heard = heard[-self._max_events :]
        seen = seen[-self._max_events :]

        lines = [f"// {ws.current_time:%Y-%m-%d %H:%M:%S} //"]
        if self._event_bandwidth is None:
            lines.append(f"{name} is {here} (tile {px}, {py}).")
            if nearby:
                listed = "; ".join(f"{n} ({desc})" for _, n, desc in nearby)
                lines.append(f"Agents nearby: {listed}.")
            if objects:
                names = ", ".join(o.name for _, o in objects)
                lines.append(f"Objects nearby: {names}.")
            lines += [text for _, text in zones]
            lines += heard
            lines += [f"{name} saw: {text}" for _, text in seen]
        else:
            # One event per line, the closest first (the agent's own
            # whereabouts at distance 0); no tile, so an unchanged event
            # reads the same next step and can be recognised as a repeat.
            perceived = sorted(
                [(0.0, f"{name} is {here}.")]
                + [(d, f"{n} is {desc}.") for d, n, desc in nearby]
                + [(d, f"{o.name} is nearby.") for d, o in objects]
                + zones
                + [(d, f"{name} saw: {text}") for d, text in seen],
                key=lambda t: t[0],
            )
            lines += [text for _, text in perceived[: self._event_bandwidth]]
            lines += heard

        self._last_observed_step[name] = ws.step
        return "\n".join(lines)

    def _visible_zones(self, pos: tuple[int, int]) -> list[tuple[float, str]]:
        """(distance, line) for each broadcast zone with a tile in sight."""
        if not self._broadcast_speech:
            return []
        world = self._ws.grid.world
        out = []
        for zone in world.broadcast_zones:
            dists = [
                distance(pos, t)
                for t in zone.rect.tiles()
                if distance(pos, t) <= self._vision_radius
                and self._ws.grid.has_line_of_sight(pos, t)
            ]
            if not dists:
                continue
            description = zone.description or zone.default_description(
                world.broadcast_areas(zone)
            )
            out.append(
                (
                    min(dists),
                    ZONE_NEARBY.format(label=zone.label, description=description),
                )
            )
        return sorted(out, key=lambda t: t[0])

    def get_state(self) -> entity_component.ComponentState:
        return {"last_observed_step": dict(self._last_observed_step)}

    def set_state(self, state: entity_component.ComponentState) -> None:
        self._last_observed_step = {
            k: int(v) for k, v in state.get("last_observed_step", {}).items()
        }


class FixedNextActionSpec(entity_component.ContextComponent):
    """Always returns the constrained spatial action spec (no LLM)."""

    KEY = "__next_action_spec__"

    def __init__(self, world_state: WorldState):
        super().__init__()
        self._ws = world_state
        self._template = CALL_TO_ACTION_TEMPLATE

    def _spec_string(self, name: str) -> str:
        targets = ", ".join(self._ws.zones.go_targets())
        call = self._template.replace("{name}", name).replace("{targets}", targets)
        return json.dumps(
            {
                "call_to_action": call,
                "output_type": "free",
                "options": [],
                "tag": ACTION_TAG,
            }
        )

    def pre_act(self, action_spec: entity_lib.ActionSpec) -> str:
        if action_spec.output_type != entity_lib.OutputType.NEXT_ACTION_SPEC:
            return ""
        name = _name_from_call(action_spec.call_to_action, ACTION_SPEC_MARKER)
        return self._spec_string(name)

    def get_state(self) -> entity_component.ComponentState:
        return {}

    def set_state(self, state: entity_component.ComponentState) -> None:
        pass


class NextActingShuffled(entity_component.ContextComponent):
    """Each round, every player acts once, in a freshly shuffled order.

    The order of round ``r`` is a pure function of ``(seed, r)``, so the
    state is just a round index and position: resume/fork reproduce the
    exact order without storing RNG state.
    """

    def __init__(self, player_names: Sequence[str], seed: int = 0):
        super().__init__()
        self._players = list(player_names)
        self._seed = seed
        self._round = 0
        self._pos: int | None = None  # index into the current round's order

    def _order(self, round_idx: int) -> list[str]:
        order = list(self._players)
        random.Random(f"{self._seed}:{round_idx}").shuffle(order)
        return order

    def pre_act(self, action_spec: entity_lib.ActionSpec) -> str:
        if action_spec.output_type != entity_lib.OutputType.NEXT_ACTING:
            return ""
        if self._pos is None:
            self._pos = 0
        elif self._pos + 1 < len(self._players):
            self._pos += 1
        else:
            self._round += 1
            self._pos = 0
        return self._order(self._round)[self._pos]

    def get_currently_active_player(self) -> str | None:
        if self._pos is None:
            return None
        return self._order(self._round)[self._pos]

    def get_state(self) -> entity_component.ComponentState:
        return {"round": self._round, "pos": self._pos}

    def set_state(self, state: entity_component.ComponentState) -> None:
        self._round = int(state["round"])  # type: ignore[arg-type]
        pos = state["pos"]
        self._pos = None if pos is None else int(pos)  # type: ignore[arg-type]


def make_next_acting(
    turn_order: str, player_names: Sequence[str], seed: int = 0
) -> entity_component.ContextComponent:
    """The next-acting component for ``[simulation] turn_order``."""
    if turn_order == "fixed":
        return next_acting_lib.NextActingInFixedOrder(player_names)
    if turn_order == "shuffled":
        return NextActingShuffled(player_names, seed=seed)
    raise ValueError(f"unknown turn_order: {turn_order!r}")


class SpatialEventResolution(entity_component.ContextComponent):
    """Parses the putative action and applies it to the world (no LLM)."""

    KEY = "__resolution__"

    def __init__(
        self,
        world_state: WorldState,
        tiles_per_turn: int = 1,
        broadcast_speech: bool = False,
        next_acting_component_key: str = next_acting_lib.DEFAULT_NEXT_ACTING_COMPONENT_KEY,
        memory_component_key: str = memory_component.DEFAULT_MEMORY_COMPONENT_KEY,
    ):
        super().__init__()
        self._ws = world_state
        self._tiles_per_turn = tiles_per_turn
        # Speech made in a world's broadcast zone reaches its whole area(s).
        self._broadcast_speech = broadcast_speech
        self._next_acting_key = next_acting_component_key
        self._memory_key = memory_component_key

    # ------------------------------------------------------------------
    def _extract_putative_action(self) -> str:
        memory = self.get_entity().get_component(
            self._memory_key, type_=memory_component.Memory
        )
        entries = memory.scan(
            selector_fn=lambda x: event_resolution_lib.PUTATIVE_EVENT_TAG in x
        )
        if not entries:
            return ""
        latest = entries[-1]
        tag_idx = latest.find(event_resolution_lib.PUTATIVE_EVENT_TAG)
        return latest[tag_idx + len(event_resolution_lib.PUTATIVE_EVENT_TAG) :].strip()

    def _active_player(self) -> str:
        next_acting = self.get_entity().get_component(self._next_acting_key)
        player = next_acting.get_currently_active_player()  # type: ignore[attr-defined]
        assert player is not None, "resolution called before next_acting"
        return player

    # ------------------------------------------------------------------
    def pre_act(self, action_spec: entity_lib.ActionSpec) -> str:
        if action_spec.output_type != entity_lib.OutputType.RESOLVE:
            return ""
        return self.resolve(self._active_player(), self._extract_putative_action())

    def resolve(self, name: str, putative: str) -> str:
        """Apply ``name``'s putative action, record its public event and
        advance the clock; returns the event text."""
        action = parse_action(name, putative, self._ws.zones)
        event_text, kind = self._apply(name, action)
        rt = self._ws.agents[name]
        broadcast = (
            self._ws.grid.broadcast_areas_at(rt.position)
            if kind == "say" and self._broadcast_speech
            else ()
        )
        self._ws.record_event(
            PublicEvent(
                step=self._ws.step,
                kind=kind,
                agent=name,
                text=event_text,
                position=rt.position,
                time=self._ws.current_time.isoformat(),
                broadcast=broadcast,
            )
        )
        self._ws.advance_step()
        return event_text

    # ------------------------------------------------------------------
    # Effect application
    # ------------------------------------------------------------------
    def _apply(self, name: str, action) -> tuple[str, str]:
        rt = self._ws.agents[name]
        if action.kind == ActionKind.SAY:
            text = action.text or "..."
            rt.status = f'saying "{text}"'
            return f'{name} said: "{text}"', "say"
        if action.kind == ActionKind.GO:
            return self._start_go(name, action.target or ""), "move"
        if action.kind == ActionKind.CONTINUE:
            return self._continue_walk(name), "move"
        if action.kind == ActionKind.USE:
            return self._use(name, action.target or ""), "use"
        if action.kind == ActionKind.WAIT:
            rt.status = "idle"
            return f"{name} waits.", "action"
        # UNKNOWN: free-form action without spatial effect.
        desc = action.text or "does something"
        rt.status = desc[:80]
        return f"{name} {desc}", "action"

    def _start_go(self, name: str, target: str) -> str:
        ws = self._ws
        rt = ws.agents[name]
        if not ws.zones.resolve_target(target):
            rt.status = "idle"
            return f"{name} tries to go to {target}, but there is no such place."
        tiles = ws.zones.resolve_go_target(target)
        if not tiles:
            rt.status = "idle"
            return (
                f"{name} tries to go to {target}, but cannot stand there "
                "(it is blocked)."
            )
        path = self._find_path(name, tiles)
        if path is None:
            rt.status = "idle"
            return f"{name} tries to go to {target}, but cannot find a way there."
        rt.destination = target
        rt.planned_path = path
        rt.status = f"heading to {target}"
        return self._walk(name, f"{name} starts heading to {target}.")

    def _continue_walk(self, name: str) -> str:
        rt = self._ws.agents[name]
        if not rt.planned_path:
            rt.destination = None
            rt.status = "idle"
            return f"{name} stops walking."
        return self._walk(name, f"{name} continues heading to {rt.destination}.")

    def _walk(self, name: str, prefix: str) -> str:
        ws = self._ws
        rt = ws.agents[name]
        # Agents may share a tile: other agents never block movement.
        moved = 0
        while rt.planned_path and moved < self._tiles_per_turn:
            rt.position = rt.planned_path.pop(0)
            moved += 1
        if not rt.planned_path:
            dest = rt.destination
            rt.destination = None
            rt.status = ws.zones.describe(*rt.position)
            return f"{name} arrives at {dest} ({ws.zones.describe(*rt.position)})."
        return f"{prefix} {name} walks to tile ({rt.position[0]}, {rt.position[1]})."

    def _find_path(
        self, name: str, tiles: list[tuple[int, int]]
    ) -> list[tuple[int, int]] | None:
        """Shortest path to the closest reachable target tile (path excludes
        the current tile)."""
        ws = self._ws
        rt = ws.agents[name]
        candidates = sorted(
            tiles, key=lambda t: abs(t[0] - rt.position[0]) + abs(t[1] - rt.position[1])
        )[:8]
        best: list[tuple[int, int]] | None = None
        for tile in candidates:
            if tile == rt.position:
                return []
            path = astar(ws.grid, rt.position, tile)
            if path is not None and (best is None or len(path) < len(best)):
                best = path
        if best is None:
            return None
        return best[1:]  # exclude current tile

    def _use(self, name: str, target: str) -> str:
        ws = self._ws
        rt = ws.agents[name]
        tiles = ws.zones.resolve_target(target)
        if not tiles:
            rt.status = "idle"
            return f"{name} tries to use the {target}, but there is no such thing."
        d = min(distance(rt.position, t) for t in tiles)
        if d > 1.5:
            rt.status = f"too far from the {target}"
            return (
                f"{name} tries to use the {target}, but it is too far away "
                f"({ws.zones.describe(*rt.position)})."
            )
        rt.status = f"using the {target}"
        return f"{name} uses the {target}."

    def get_state(self) -> entity_component.ComponentState:
        return {}

    def set_state(self, state: entity_component.ComponentState) -> None:
        pass
