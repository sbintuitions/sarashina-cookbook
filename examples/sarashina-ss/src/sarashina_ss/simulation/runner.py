"""Simulation runner: assembles and drives a spatial simulation run.

The runner owns the lifecycle of a run: creation, stepping (via Concordia's
sequential engine), event persistence (JSONL log + run metadata), periodic
checkpoints (SQLite) and resume. A run always uses the simulation settings
it was created with (``RunMeta.config_snapshot``), so a resumed run behaves
exactly like the original one; LLM endpoints come from the current config.
"""

from __future__ import annotations

import concurrent.futures
import logging
import random
import time
import uuid
from collections.abc import Callable
from datetime import datetime
from typing import Any

from concordia.environment.engines import sequential as sequential_engine
from concordia.prefabs.simulation import generic as generic_simulation
from concordia.typing import prefab as prefab_lib

from sarashina_ss.agents.factory import SpatialEntity
from sarashina_ss.config import Config, SimulationConfig, dump_toml, snapshot_config
from sarashina_ss.llm.factory import create_embedder, create_model
from sarashina_ss.memory import (
    associative_memory_shim,
    decode_bank_state,
    find_bank_state,
)
from sarashina_ss.persona import PersonaProfile
from sarashina_ss.simulation.gamemaster import SpatialGameMaster
from sarashina_ss.simulation.gm_components import ACTION_SPEC_MARKER, OBSERVE_MARKER
from sarashina_ss.simulation.world_state import PublicEvent, WorldState
from sarashina_ss.storage.backend import Storage
from sarashina_ss.storage.models import RunMeta, RunStatus
from sarashina_ss.world.grid import TileGrid
from sarashina_ss.world.zones import Zones

logger = logging.getLogger(__name__)

# Concordia's generic Simulation builds memory banks through this module-level
# name; swap in the compact-checkpoint bank (see sarashina_ss.memory).
generic_simulation.associative_memory = associative_memory_shim

ENTITY_PREFAB_KEY = "spatial_agent"
GM_PREFAB_KEY = "spatial_gm"


class QuietSimulation(generic_simulation.Simulation):
    """Simulation without the engine's verbose stdout printing.

    Concordia's generic Simulation hardcodes ``verbose=True`` when calling
    the engine's run_loop and builds a (heavy, unused) HTML log; this
    subclass replicates ``play`` without both.
    """

    def make_checkpoint_data(self) -> dict[str, Any]:
        """Checkpoint without Concordia's raw log (every prompt/response of
        the run, unbounded and never read back: events.jsonl is the replay
        source of truth)."""
        full_log, self._raw_log = self._raw_log, []
        try:
            return super().make_checkpoint_data()
        finally:
            self._raw_log = full_log

    def play(
        self,
        premise: str = "",
        max_steps: int = 100,
        step_callback: Callable | None = None,
    ) -> None:
        initializers = [
            gm
            for gm in self.game_masters
            if self._entity_to_prefab_config[gm.name].role
            == prefab_lib.Role.INITIALIZER
        ]
        other_gms = [
            gm
            for gm in self.game_masters
            if self._entity_to_prefab_config[gm.name].role
            == prefab_lib.Role.GAME_MASTER
        ]
        self._engine.run_loop(
            game_masters=initializers + other_gms,
            entities=self.entities,
            premise=premise,
            max_steps=max_steps,
            verbose=False,
            log=self._raw_log,
            step_callback=step_callback,
        )


class SimulationRunner:
    def __init__(self, storage: Storage, config: Config, model=None, embedder=None):
        self.storage = storage
        self.config = config
        # Real LLM clients are built lazily (tests pass doubles and never
        # touch the network).
        self._model = model
        self._embedder = embedder
        self._task_models: dict[str, Any] = {}
        # Checkpoint encoding + SQLite writes run here, off the step loop.
        self._checkpoint_pool = concurrent.futures.ThreadPoolExecutor(
            max_workers=1, thread_name_prefix="checkpoint"
        )
        self._pending_checkpoint: concurrent.futures.Future | None = None

    # ------------------------------------------------------------------
    @property
    def model(self):
        if self._model is None:
            self._model = create_model(self.config.llm)
        return self._model

    def task_model(self, task: str):
        """The model of ``task`` when [llm.<task>] sets one, else None (the
        task uses the agent model)."""
        if not self.config.llm.has_profile(task):  # type: ignore[arg-type]
            return None
        if task not in self._task_models:
            profile = self.config.llm.profile_for(task)  # type: ignore[arg-type]
            self._task_models[task] = create_model(profile)
        return self._task_models[task]

    @property
    def embedder(self):
        if self._embedder is None:
            self._embedder = create_embedder(self.config.llm)
        return self._embedder

    # ------------------------------------------------------------------
    # Run creation
    # ------------------------------------------------------------------
    def create_run(
        self,
        world_name: str,
        personas: list[PersonaProfile],
        premise: str = "",
        start_time: datetime | None = None,
        *,
        scenario: str | None = None,
        run_id: str | None = None,
        memo: str = "",
    ) -> RunMeta:
        if not personas:
            raise ValueError("a run needs at least one persona")
        world = self.storage.get_world(world_name)  # KeyError if missing
        snapshot = snapshot_config(self.config)
        meta = RunMeta(
            run_id=run_id or uuid.uuid4().hex[:12],
            world_name=world_name,
            persona_names=[p.name for p in personas],
            scenario=scenario,
            premise=premise,
            memo=memo,
            start_time=start_time or world.default_start_time,
            config_snapshot=snapshot,
        )
        return self.storage.create_run(meta, personas, dump_toml(snapshot), world)

    # ------------------------------------------------------------------
    # Simulation assembly
    # ------------------------------------------------------------------
    def _assign_spawns(
        self, zones: Zones, grid: TileGrid, personas: list[PersonaProfile]
    ) -> dict[str, tuple[int, int]]:
        """Assign each persona a free spawn tile.

        A persona's ``spawn_area`` is a hard preference: tiles are drawn from
        it alone (an area's tiles, or an object's tile and the tiles around
        it, see ``Zones.spawn_tiles``). Within it, free seats (a chair or
        sofa) are taken first. The world's ``spawns`` (then any walkable
        tile) are used only when the area is unknown or has no free tile.
        """
        rnd = random.Random(42)
        taken: set[tuple[int, int]] = set()
        spawns: dict[str, tuple[int, int]] = {}
        default_spawns = list(zones.world.spawns) or grid.walkable_tiles()
        for persona in personas:
            free: list[tuple[int, int]] = []
            if persona.spawn_area:
                tiles = zones.spawn_tiles(persona.spawn_area)
                if tiles is None:
                    logger.warning(
                        "%s: spawn_area %r matches no area/object; using world spawns",
                        persona.name,
                        persona.spawn_area,
                    )
                else:
                    free = [t for t in tiles if t not in taken and grid.is_walkable(*t)]
                    free = [t for t in free if zones.is_seat(*t)] or free
                    if not free:
                        logger.warning(
                            "%s: spawn_area %r has no free walkable tile; "
                            "using world spawns",
                            persona.name,
                            persona.spawn_area,
                        )
            if not free:
                free = [
                    t for t in default_spawns if t not in taken and grid.is_walkable(*t)
                ]
            if not free:
                free = [t for t in grid.walkable_tiles() if t not in taken]
            if not free:
                raise ValueError(f"no free spawn tile for {persona.name!r}")
            spawn = rnd.choice(free)
            spawns[persona.name] = spawn
            taken.add(spawn)
        return spawns

    def build_simulation(
        self, meta: RunMeta, fresh: bool
    ) -> tuple[QuietSimulation, WorldState]:
        world_def = self.storage.get_run_world(meta.run_id)
        grid = TileGrid(world_def)
        zones = Zones(world_def, grid)
        sim_cfg = SimulationConfig.model_validate(
            meta.config_snapshot.get("simulation", {})
        )
        ws = WorldState(
            grid=grid,
            zones=zones,
            start_time=meta.start_time or world_def.default_start_time,
            seconds_per_step=sim_cfg.seconds_per_step,
        )
        for task in ("act", "plan_agenda", "plan_hour", "rating", "reflection"):
            setattr(ws, f"{task}_model", self.task_model(task))
            ws.max_tokens[task] = self.config.llm.task_max_tokens(task)  # type: ignore[arg-type]

        personas = self.storage.get_run_personas(meta.run_id)
        spawns = self._assign_spawns(zones, grid, personas)
        instances = [
            prefab_lib.InstanceConfig(
                prefab=ENTITY_PREFAB_KEY,
                role=prefab_lib.Role.ENTITY,
                params={
                    "name": persona.name,
                    "goal": persona.goal,
                    "identity": persona.identity_summary(),
                    "spawn": list(spawns[persona.name]),
                    "world_state": ws,
                    "simulation": sim_cfg,
                    "premise": meta.premise,
                },
            )
            for persona in personas
        ]
        instances.append(
            prefab_lib.InstanceConfig(
                prefab=GM_PREFAB_KEY,
                role=prefab_lib.Role.GAME_MASTER,
                params={
                    "name": "spatial rules",
                    "world_state": ws,
                    "vision_radius": sim_cfg.vision_radius,
                    "speech_radius": sim_cfg.speech_radius,
                    "tiles_per_turn": sim_cfg.tiles_per_turn,
                    "turn_order": sim_cfg.turn_order,
                    "turn_order_seed": sim_cfg.turn_order_seed,
                    "broadcast_speech": sim_cfg.broadcast_speech,
                    # None = one step summary per observation.
                    "event_bandwidth": (
                        sim_cfg.event_bandwidth
                        if sim_cfg.observation_memory == "event"
                        else None
                    ),
                },
            )
        )
        config = prefab_lib.Config(
            prefabs={
                ENTITY_PREFAB_KEY: SpatialEntity(),
                GM_PREFAB_KEY: SpatialGameMaster(),
            },
            instances=instances,
            default_premise=meta.premise,
            default_max_steps=100,  # overridden per play() call anyway
        )
        engine = sequential_engine.Sequential(
            call_to_make_observation=f"{OBSERVE_MARKER}{{name}}",
            call_to_next_action_spec=f"{ACTION_SPEC_MARKER}{{name}}",
        )
        sim = QuietSimulation(
            config=config, model=self.model, embedder=self.embedder, engine=engine
        )

        if fresh:
            # Seed persona memories. The persona description itself is not a
            # memory: it is always shown under "Who you are".
            agents_by_name = {e.name: e for e in sim.get_entities()}
            for persona in personas:
                entity = agents_by_name[persona.name]
                seeds = list(persona.seed_memories)
                for other, relation in persona.relationships.items():
                    seeds.append(
                        f"{persona.name}'s relationship with {other}: {relation}."
                    )
                for text in seeds:
                    if text.strip():
                        entity.observe(text)
        return sim, ws

    # ------------------------------------------------------------------
    # Running
    # ------------------------------------------------------------------
    def run(self, run_id: str, steps: int, on_step=None) -> RunMeta:
        """Run (or resume) a simulation for ``steps`` more engine steps."""
        meta = self.storage.get_run(run_id)
        checkpoint = self.storage.latest_checkpoint(run_id, at_or_before=meta.step)
        if checkpoint is None and meta.step > 0:
            raise ValueError(
                f"run {run_id!r} is at step {meta.step} but has no checkpoint; "
                "agent cognition cannot be reconstructed from the event log"
            )
        sim, ws = self.build_simulation(meta, fresh=checkpoint is None)
        if checkpoint is not None:
            ckpt_step, ckpt_data = checkpoint
            sim.load_from_checkpoint(ckpt_data)
            self._check_embedding_compat(run_id, ckpt_data)
            # The clock and agent states now reflect ckpt_step; drop what was
            # logged after it (it will be regenerated).
            self.storage.event_log(run_id).truncate_to(ckpt_step)
            if (io_log := self.storage.open_agent_io(run_id, create=False)) is not None:
                io_log.truncate_to(ckpt_step)
                io_log.close()
            meta.step = ckpt_step
            logger.info("resuming run %s from step %d", run_id, ckpt_step)

        meta.status = RunStatus.RUNNING
        meta.finished_at = None
        self.storage.update_run_meta(meta)
        sim_cfg = SimulationConfig.model_validate(
            meta.config_snapshot.get("simulation", {})
        )
        io_log = self.storage.open_agent_io(run_id) if sim_cfg.log_agent_io else None
        if io_log is not None:
            ws.agent_io_sink = io_log.append

        last_logged_step = ws.step

        def step_callback(step_data) -> None:
            nonlocal last_logged_step
            events = [
                self._event_to_dict(e)
                for e in ws.recent_events
                if e.step >= last_logged_step
            ]
            last_logged_step = ws.step
            line: dict[str, Any] = {
                "type": "step",
                "step": ws.step,
                "time": ws.current_time.isoformat(),
                "acting": step_data.acting_entity,
                "positions": {n: list(p) for n, p in ws.positions().items()},
                "statuses": {n: a.status for n, a in ws.agents.items()},
                "events": events,
            }
            if ws.thoughts:
                # Private: shown in the UI, never an event other agents see.
                line["thoughts"] = dict(ws.thoughts)
                ws.thoughts.clear()
            if ws.notes:
                # Private as well: each changed agent's notes, all of them.
                line["notes"] = dict(ws.notes)
                ws.notes.clear()
            self.storage.append_events(run_id, [line])
            meta.step = ws.step
            self.storage.update_run_meta(meta)
            if on_step is not None:
                on_step(line)
            if ws.step % sim_cfg.checkpoint_interval == 0:
                self._checkpoint(sim, run_id, ws.step)

        status = RunStatus.FINISHED
        try:
            sim.play(
                premise=meta.premise if checkpoint is None else "",
                max_steps=steps,
                step_callback=step_callback,
            )
        except KeyboardInterrupt:
            status = RunStatus.INTERRUPTED
            raise
        except Exception:
            status = RunStatus.FAILED
            raise
        finally:
            ws.agent_io_sink = None
            if io_log is not None:
                io_log.close()
            self._wait_checkpoint()
            final = self.storage.latest_checkpoint(run_id)
            if final is None or final[0] < ws.step:
                self._checkpoint(sim, run_id, ws.step, wait=True)
            meta.status = status
            meta.finished_at = datetime.now()
            self.storage.update_run_meta(meta)
        return meta

    def _check_embedding_compat(self, run_id: str, checkpoint: dict) -> None:
        """Fail fast when the checkpoint's memory embeddings don't match the
        configured embedder (a mixed-dimension memory bank would break
        retrieval deep inside Concordia)."""
        current = len(self.embedder("dimension probe"))
        for name, state in checkpoint.get("entities", {}).items():
            bank = find_bank_state(state.get("components", {}))
            if bank is None:
                continue
            _, embeddings = decode_bank_state(bank)
            if len(embeddings) and embeddings.shape[1] != current:
                raise ValueError(
                    f"cannot resume run {run_id!r}: {name}'s memories are "
                    f"{embeddings.shape[1]}-dim embeddings but the configured "
                    f"embedder produces {current}-dim vectors; use the "
                    "embedding model the run was created with"
                )

    def _checkpoint(self, sim, run_id: str, step: int, wait: bool = False) -> None:
        """Collect the state now; encode + write it on a background thread.

        Only ``make_checkpoint_data`` needs the simulation to be quiescent (it
        runs here, between steps). The JSON dump and SQLite write operate on
        the resulting plain dict, so they overlap with the next steps.
        """
        t0 = time.monotonic()
        data = sim.make_checkpoint_data()
        state_s = time.monotonic() - t0
        self._wait_checkpoint()  # one in flight at a time; surfaces its errors

        def write() -> None:
            t1 = time.monotonic()
            size = self.storage.save_checkpoint(run_id, step, data)
            logger.info(
                "checkpointed run %s at step %d: state %.2fs, save %.2fs, %.1f MB",
                run_id,
                step,
                state_s,
                time.monotonic() - t1,
                size / 1e6,
            )

        self._pending_checkpoint = self._checkpoint_pool.submit(write)
        if wait:
            self._wait_checkpoint()

    def _wait_checkpoint(self) -> None:
        pending, self._pending_checkpoint = self._pending_checkpoint, None
        if pending is not None:
            pending.result()

    @staticmethod
    def _event_to_dict(event: PublicEvent) -> dict[str, Any]:
        out: dict[str, Any] = {
            "step": event.step,
            "kind": event.kind,
            "agent": event.agent,
            "text": event.text,
            "position": list(event.position),
        }
        if event.broadcast:
            out["broadcast"] = list(event.broadcast)
        return out
