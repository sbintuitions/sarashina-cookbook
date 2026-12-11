"""Generative-Agents-style hierarchical plan for the planned architecture.

Once per simulated day the agent writes a broad agenda for the rest of the
day (one LLM call); at the start of each simulated hour it expands that
hour into short concrete steps (one more call, optional). The current
agenda and hour plan are injected into the act prompt as context, so the
agent's normal one-action decision follows the plan unless observations
give it a reason to deviate (reactive re-decision happens every action,
as without the plan).

LLM calls here are amortized over many steps (a day is thousands of 10 s
steps), so cost stays close to the unplanned agent.
"""

from __future__ import annotations

from datetime import timedelta
from typing import override

from concordia.language_model import language_model
from concordia.typing import entity as entity_lib
from concordia.typing import entity_component

from sarashina_ss.agents.components.memory_meta import MemoryMeta, display_text
from sarashina_ss.simulation.actions import ACTION_TAG
from sarashina_ss.simulation.world_state import WorldState

_AGENDA_PROMPT = """\
{identity}
Goal: {goal}
{premise}{yesterday}{memories}{situation}
It is {now}. Write {name}'s plan for the rest of today (until midnight) as a \
short hour-by-hour agenda, one line per entry, formatted "H:MM am/pm: activity". \
Keep it rough, like the plan an ordinary person makes for a day, under 12 lines. \
Write it in the language of {name}'s description above.
Plan:"""

# The run's premise (``[simulation] plan_premise``): the shared situation of
# the run, e.g. a workshop schedule, so the agenda fits the closed world
# (no "go home" in a seminar house). Only the agenda sees it.
_PREMISE = """\
The situation (shared by everyone here): {premise}
"""

# First simulated day only: the simulation starts mid-day, so the agenda must
# fit the moment and place the agent is already in (no earlier entries, no
# teleporting to a plan made for a day that began hours ago).
_START_SITUATION = """
The day is already under way. Right now it is {now} and {name} is {place}. \
The agenda must start from this moment and place: do not schedule anything \
before {now}, and make the first entry what {name} is doing right now, \
consistent with being {place}.
"""

_HOUR_PROMPT = """\
{identity}
{name}'s agenda for today:
{agenda}

It is now {now}. Roughly break down what {name} is going to do during this \
hour (until {hour_end}) into 2-3 loose steps of about 20-30 minutes each, one \
per line, formatted "H:MM am/pm: step". Stay consistent with the agenda, in \
the same language.
Steps:"""


def _clock(dt) -> str:
    return dt.strftime("%-I:%M %p").lower()


class DailyPlan(entity_component.ContextComponent):
    KEY = "__daily_plan__"

    def __init__(
        self,
        model: language_model.LanguageModel,
        world_state: WorldState,
        identity: str = "",
        goal: str = "",
        premise: str = "",
        decompose_hourly: bool = True,
        use_memories: bool = False,
    ):
        super().__init__()
        self._model = model
        self._world_state = world_state
        self._identity = identity
        self._goal = goal
        self._premise = premise.strip()
        self._decompose = decompose_hourly
        self._use_memories = use_memories
        self._day: str | None = None
        self._agenda = ""
        self._yesterday = ""
        self._hour: str | None = None
        self._hour_plan = ""

    def _recalled(self, name: str, now) -> str:
        """Memories relevant to planning the day (cf. Generative Agents'
        ``revise_identity``); "" unless ``use_memories``."""
        if not self._use_memories:
            return ""
        meta = self.get_entity().get_component(MemoryMeta.KEY, type_=MemoryMeta)
        meta.rate_pending()
        found: dict[int, str] = {}
        for query in (
            f"{name}'s plan for {now:%A %B %d}",
            f"Important recent events for {name}'s life",
        ):
            found.update(meta.retrieve(query, 5))
        if not found:
            return ""
        lines = "\n".join(f"- {display_text(t)}" for t in found.values())
        return f"Memories that may matter for today's plan:\n{lines}\n"

    def _start_situation(self, name: str, day: str, now) -> str:
        """Where and when the agent is, on the first simulated day only."""
        ws = self._world_state
        runtime = ws.agents.get(name)
        if day != ws.start_time.date().isoformat() or runtime is None:
            return ""
        x, y = runtime.position
        return _START_SITUATION.format(
            now=_clock(now), name=name, place=ws.zones.describe(x, y)
        )

    def _ensure_plan(self) -> None:
        now = self._world_state.current_time
        name = self.get_entity().name
        day = now.date().isoformat()
        if day != self._day:
            self._yesterday = self._agenda
            yesterday = (
                f"Yesterday's agenda was:\n{self._yesterday}\n"
                if self._yesterday
                else ""
            )
            self._agenda = (
                (self._world_state.plan_agenda_model or self._model)
                .sample_text(
                    _AGENDA_PROMPT.format(
                        identity=self._identity,
                        goal=self._goal or "(none)",
                        premise=(
                            _PREMISE.format(premise=self._premise)
                            if self._premise
                            else ""
                        ),
                        yesterday=yesterday,
                        memories=self._recalled(name, now),
                        situation=self._start_situation(name, day, now),
                        now=f"{now:%A} {_clock(now)}",
                        name=name,
                    ),
                    max_tokens=self._world_state.max_tokens["plan_agenda"],
                )
                .strip()
            )
            self._day = day
            self._hour, self._hour_plan = None, ""
        hour = now.strftime("%Y-%m-%dT%H")
        if self._decompose and hour != self._hour:
            hour_end = now.replace(minute=0, second=0, microsecond=0) + timedelta(
                hours=1
            )
            self._hour_plan = (
                (self._world_state.plan_hour_model or self._model)
                .sample_text(
                    _HOUR_PROMPT.format(
                        identity=self._identity,
                        name=name,
                        agenda=self._agenda,
                        now=_clock(now),
                        hour_end=_clock(hour_end),
                    ),
                    max_tokens=self._world_state.max_tokens["plan_hour"],
                )
                .strip()
            )
            self._hour = hour

    @override
    def pre_act(self, action_spec: entity_lib.ActionSpec) -> str:
        if action_spec.tag != ACTION_TAG:
            return ""
        self._ensure_plan()
        out = [
            (
                "\nToday's plan (follow it loosely, but feel free to change it "
                f"in response to what you observe):\n{self._agenda}"
            )
        ]
        if self._hour_plan:
            out.append(f"\nPlan for the current hour:\n{self._hour_plan}")
        return "\n".join(out)

    @override
    def get_state(self) -> entity_component.ComponentState:
        return {
            "day": self._day,
            "agenda": self._agenda,
            "yesterday": self._yesterday,
            "hour": self._hour,
            "hour_plan": self._hour_plan,
        }

    @override
    def set_state(self, state: entity_component.ComponentState) -> None:
        self._day = state.get("day")
        self._agenda = state.get("agenda", "")
        self._yesterday = state.get("yesterday", "")
        self._hour = state.get("hour")
        self._hour_plan = state.get("hour_plan", "")
