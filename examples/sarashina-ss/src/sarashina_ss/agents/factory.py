"""Spatial entity prefab: Concordia 'basic' agent + spatial components.

Replicates ``concordia.prefabs.entity.basic`` and additionally wires in:
  * ``SpatialState`` — position / in-progress path / status.
  * ``SpatialActComponent`` — walking turns short-circuit the LLM.
  * the optional Generative-Agents-style components (daily plan, memory
    scoring + retrieval, reflection) and the thinking summary,
    selected by the run's ``SimulationConfig``.

Params: ``name``, ``goal``, ``identity`` (persona text), ``spawn`` ([x, y]),
``world_state`` (the shared WorldState), ``simulation`` (the run's
SimulationConfig) and ``premise`` (the run's premise).
"""

from __future__ import annotations

import dataclasses
from collections.abc import Mapping
from typing import Any

from concordia.agents import entity_agent_with_logging
from concordia.associative_memory import basic_associative_memory
from concordia.components import agent as agent_components
from concordia.language_model import language_model
from concordia.typing import prefab as prefab_lib

from sarashina_ss.agents import thinking_prompts
from sarashina_ss.agents.components.act import SpatialActComponent
from sarashina_ss.agents.components.event_memory import EventObservationToMemory
from sarashina_ss.agents.components.memory_meta import MemoryMeta
from sarashina_ss.agents.components.plan import DailyPlan
from sarashina_ss.agents.components.reflection import Reflection
from sarashina_ss.agents.components.relevant_memories import RelevantMemories
from sarashina_ss.agents.components.spatial import SpatialState
from sarashina_ss.agents.components.thinking import CurrentThinking, ThinkingNotes
from sarashina_ss.config import SimulationConfig
from sarashina_ss.simulation.world_state import WorldState


@dataclasses.dataclass
class SpatialEntity(prefab_lib.Prefab):
    """A 'basic' reasoning agent grounded in the 2D world."""

    description: str = (
        "A spatially grounded entity that decides actions with an LLM and "
        "moves on a 2D tile map."
    )
    params: Mapping[str, Any] = dataclasses.field(default_factory=dict)

    def build(
        self,
        model: language_model.LanguageModel,
        memory_bank: basic_associative_memory.AssociativeMemoryBank,
    ) -> entity_agent_with_logging.EntityAgentWithLogging:
        name: str = self.params["name"]
        goal: str = self.params.get("goal", "")
        identity: str = self.params.get("identity", "")
        world_state: WorldState = self.params["world_state"]
        sim: SimulationConfig = self.params.get("simulation") or SimulationConfig()
        spawn = self.params.get("spawn", [1, 1])

        observation_key = agent_components.observation.DEFAULT_OBSERVATION_COMPONENT_KEY
        if sim.observation_memory == "event":
            observation_to_memory = EventObservationToMemory(
                retention=sim.event_retention
            )
        else:
            observation_to_memory = agent_components.observation.ObservationToMemory()

        # Components shown in the prompt, in this order: who the
        # agent is, the optional blocks, the recent observations, then where
        # the agent is now.
        components: dict[str, Any] = {
            "Instructions": agent_components.instructions.Instructions(
                agent_name=name, pre_act_label="\nInstructions"
            ),
        }
        if identity:
            components["Identity"] = agent_components.constant.Constant(
                state=identity, pre_act_label="\nWho you are"
            )
        if goal:
            components["Goal"] = agent_components.constant.Constant(
                state=goal, pre_act_label="\nGoal"
            )
        if sim.thinking_notes:
            components[ThinkingNotes.KEY] = ThinkingNotes(sim.note_queue_length)
        components["Observation"] = observation_to_memory
        if sim.planned_architecture:
            components[DailyPlan.KEY] = DailyPlan(
                model=model,
                world_state=world_state,
                identity=identity,
                goal=goal,
                premise=self.params.get("premise", "") if sim.plan_premise else "",
                decompose_hourly=sim.plan_decompose_hourly,
                use_memories=sim.memory_retrieval,
            )
        if sim.agent_reflection:
            components[Reflection.KEY] = Reflection(
                model=model,
                world_state=world_state,
                importance_threshold=sim.reflection_importance_threshold,
                check_interval_steps=sim.reflection_check_interval_steps,
                shown_insights=sim.reflection_shown_insights,
            )
        if sim.memory_retrieval:
            components[RelevantMemories.KEY] = RelevantMemories(
                k=sim.memory_retrieval_k,
                observation_window=sim.observation_history_length,
            )
        if sim.thinking_summary:
            components[CurrentThinking.KEY] = CurrentThinking()
        components[observation_key] = agent_components.observation.LastNObservations(
            history_length=sim.observation_history_length,
            pre_act_label="\nRecent observations (oldest to newest)",
        )
        components[SpatialState.KEY] = SpatialState(
            world_state,
            birdseye_view=sim.birdseye_view,
            speech_radius=sim.speech_radius,
        )
        components[agent_components.memory.DEFAULT_MEMORY_COMPONENT_KEY] = (
            agent_components.memory.AssociativeMemory(memory_bank=memory_bank)
        )
        component_order = list(components)

        if sim.agent_reflection or sim.memory_retrieval:
            # Importance scores, last access and scored retrieval; not shown
            # in the prompt itself, so it stays out of component_order.
            components[MemoryMeta.KEY] = MemoryMeta(
                model=model,
                world_state=world_state,
                check_interval_steps=sim.reflection_check_interval_steps,
                identity=identity,
            )

        act_component = SpatialActComponent(
            model=world_state.act_model or model,
            max_tokens=world_state.max_tokens["act"],
            system_prompt=(
                thinking_prompts.system_prompt(name, sim.thinking_summary_words)
                if sim.thinking_summary
                else ""
            ),
            component_order=component_order,
            randomize_choices=True,
            prefix_entity_name=True,
        )

        agent = entity_agent_with_logging.EntityAgentWithLogging(
            agent_name=name,
            act_component=act_component,
            context_components=components,
        )

        # Register the agent in the shared world state (a later checkpoint
        # load via SpatialState.set_state overrides this).
        world_state.add_agent(name, (int(spawn[0]), int(spawn[1])))
        return agent
