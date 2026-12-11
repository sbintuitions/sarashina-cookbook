"""Per-agent spatial state component.

Holds the agent's ground-truth position, in-progress movement path and
current status. This is the state check-pointed for resume; it mirrors into
the shared ``WorldState`` so the game master's components can read every
agent's location.

With ``birdseye_view``, each decision also lists every agent's area and
object (names only, no coordinates) and whether they are within earshot
(``speech_radius`` tiles with a clear line of sight).
"""

from __future__ import annotations

from concordia.typing import entity as entity_lib
from concordia.typing import entity_component

from sarashina_ss.simulation.actions import ACTION_TAG
from sarashina_ss.simulation.world_state import WorldState
from sarashina_ss.world.perception import distance, hears

BIRDSEYE_LABEL = "\nEveryone's location (area, object)"
BIRDSEYE_SPEECH_NOTE = (
    'Only people marked "can talk" (within {radius} tiles, nothing blocking) '
    "hear you; go to someone else first to talk with them."
)


class SpatialState(entity_component.ContextComponent):
    KEY = "__spatial__"

    def __init__(
        self,
        world_state: WorldState,
        birdseye_view: bool = False,
        speech_radius: int = 6,
    ):
        super().__init__()
        self._world_state = world_state
        self._birdseye_view = birdseye_view
        self._speech_radius = speech_radius

    @property
    def world_state(self) -> WorldState:
        return self._world_state

    def _agent_name(self) -> str:
        return self.get_entity().name

    # ------------------------------------------------------------------
    # Runtime accessors (delegated to the shared WorldState)
    # ------------------------------------------------------------------
    @property
    def _runtime(self):
        return self._world_state.agents[self._agent_name()]

    @property
    def position(self) -> tuple[int, int]:
        return self._runtime.position

    @property
    def status(self) -> str:
        return self._runtime.status

    @property
    def destination(self) -> str | None:
        return self._runtime.destination

    def has_active_path(self) -> bool:
        rt = self._runtime
        return bool(rt.planned_path) and rt.destination is not None

    # ------------------------------------------------------------------
    # Concordia component hooks
    # ------------------------------------------------------------------
    def pre_act(self, action_spec: entity_lib.ActionSpec) -> str:
        if action_spec.tag != ACTION_TAG:
            return ""
        rt = self._runtime
        where = self._world_state.zones.describe(*rt.position)
        lines = [
            f"\nCurrent location: {rt.name} is {where}.",
            f"Current status: {rt.status}.",
        ]
        if rt.destination:
            lines.append(f"Currently heading to: {rt.destination}.")
        if self._birdseye_view:
            lines.append(self._birdseye())
        return "\n".join(lines)

    def _birdseye(self) -> str:
        """Every agent's area, object and whether they are within earshot of
        this agent (closest first), then the speech range note."""
        ws = self._world_state
        me = self._runtime
        grid = ws.zones.grid

        def place(pos: tuple[int, int]) -> str:
            area = ws.zones.area_name_at(*pos) or "open area"
            objects = ", ".join(o.name for o in grid.objects_at(*pos))
            return f"{area}, {objects}" if objects else area

        lines = [f"{BIRDSEYE_LABEL}:", f"- {me.name} (you): {place(me.position)}"]
        others = sorted(
            (distance(me.position, rt.position), name, rt.position)
            for name, rt in ws.agents.items()
            if name != me.name
        )
        for _, name, pos in others:
            talk = hears(me.position, pos, self._speech_radius, grid)
            lines.append(f"- {name}: {place(pos)}{' [can talk]' if talk else ''}")
        lines.append(BIRDSEYE_SPEECH_NOTE.format(radius=self._speech_radius))
        return "\n".join(lines)

    def get_state(self) -> entity_component.ComponentState:
        rt = self._runtime
        return {
            "position": list(rt.position),
            "planned_path": [list(t) for t in rt.planned_path],
            "destination": rt.destination,
            "status": rt.status,
        }

    def set_state(self, state: entity_component.ComponentState) -> None:
        name = self._agent_name()
        if name not in self._world_state.agents:
            self._world_state.add_agent(name, tuple(state["position"]))
        rt = self._world_state.agents[name]
        rt.position = tuple(state["position"])
        rt.planned_path = [tuple(t) for t in state.get("planned_path", [])]
        rt.destination = state.get("destination")
        rt.status = state.get("status", "idle")
