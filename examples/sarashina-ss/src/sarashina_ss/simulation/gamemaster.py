"""Spatial game master prefab.

Composes a Concordia game master whose observation / turn order / action
spec / event resolution are all deterministic and grounded in the 2D world.
The GM itself never calls the LLM; agents do, when choosing new actions.
"""

from __future__ import annotations

import dataclasses
from collections.abc import Mapping, Sequence
from typing import Any

from concordia.agents import entity_agent_with_logging
from concordia.associative_memory import basic_associative_memory
from concordia.components import agent as agent_components
from concordia.components import game_master as gm_components
from concordia.language_model import language_model
from concordia.typing import prefab as prefab_lib

from sarashina_ss.simulation.gm_components import (
    FixedNextActionSpec,
    SimClock,
    SpatialEventResolution,
    SpatialMakeObservation,
    make_next_acting,
)
from sarashina_ss.simulation.world_state import WorldState


@dataclasses.dataclass
class SpatialGameMaster(prefab_lib.Prefab):
    """Game master enforcing spatial constraints on a 2D tile map."""

    description: str = "A game master for simulations on a 2D tile map."
    params: Mapping[str, Any] = dataclasses.field(
        default_factory=lambda: {
            "name": "spatial rules",
            "world_state": None,
            "vision_radius": 8,
            "speech_radius": 6,
            "tiles_per_turn": 1,
            "turn_order": "fixed",
            "turn_order_seed": 0,
        }
    )
    entities: Sequence[entity_agent_with_logging.EntityAgentWithLogging] = ()

    def build(
        self,
        model: language_model.LanguageModel,
        memory_bank: basic_associative_memory.AssociativeMemoryBank,
    ) -> entity_agent_with_logging.EntityAgentWithLogging:
        name = self.params.get("name", "spatial rules")
        world_state: WorldState = self.params["world_state"]
        assert world_state is not None, "SpatialGameMaster requires world_state"
        assert isinstance(name, str)

        player_names = [entity.name for entity in self.entities]

        memory_key = agent_components.memory.DEFAULT_MEMORY_COMPONENT_KEY
        memory = agent_components.memory.AssociativeMemory(memory_bank=memory_bank)

        instructions_key = "instructions"
        instructions = gm_components.instructions.Instructions()

        player_characters_key = "player_characters"
        player_characters = gm_components.instructions.PlayerCharacters(
            player_characters=player_names
        )

        observation_to_memory_key = "observation_to_memory"
        observation_to_memory = agent_components.observation.ObservationToMemory()

        observation_key = agent_components.observation.DEFAULT_OBSERVATION_COMPONENT_KEY
        observation = agent_components.observation.LastNObservations(
            history_length=1000
        )

        clock_key = SimClock.KEY
        clock = SimClock(world_state)

        make_observation_key = SpatialMakeObservation.KEY
        make_observation = SpatialMakeObservation(
            world_state,
            vision_radius=int(self.params.get("vision_radius", 8)),
            speech_radius=int(self.params.get("speech_radius", 6)),
            event_bandwidth=self.params.get("event_bandwidth"),
            broadcast_speech=bool(self.params.get("broadcast_speech", False)),
        )

        next_acting_key = gm_components.next_acting.DEFAULT_NEXT_ACTING_COMPONENT_KEY
        next_acting = make_next_acting(
            str(self.params.get("turn_order", "fixed")),
            player_names,
            seed=int(self.params.get("turn_order_seed", 0)),
        )

        next_action_spec_key = FixedNextActionSpec.KEY
        next_action_spec = FixedNextActionSpec(world_state)

        resolution_key = SpatialEventResolution.KEY
        resolution = SpatialEventResolution(
            world_state,
            tiles_per_turn=int(self.params.get("tiles_per_turn", 1)),
            broadcast_speech=bool(self.params.get("broadcast_speech", False)),
            next_acting_component_key=next_acting_key,
        )

        terminate_key = gm_components.terminate.DEFAULT_TERMINATE_COMPONENT_KEY
        terminate = gm_components.terminate.NeverTerminate()

        components_of_gm = {
            instructions_key: instructions,
            player_characters_key: player_characters,
            observation_to_memory_key: observation_to_memory,
            observation_key: observation,
            clock_key: clock,
            memory_key: memory,
            make_observation_key: make_observation,
            next_acting_key: next_acting,
            next_action_spec_key: next_action_spec,
            resolution_key: resolution,
            terminate_key: terminate,
        }
        component_order = list(components_of_gm.keys())

        act_component = gm_components.switch_act.SwitchAct(
            model=model,
            entity_names=player_names,
            component_order=component_order,
        )

        return entity_agent_with_logging.EntityAgentWithLogging(
            agent_name=name,
            act_component=act_component,
            context_components=components_of_gm,
            measurements=self.params.get("measurements"),
        )
