"""Shared test doubles: scripted LLMs, a fake embedder and run builders."""

from __future__ import annotations

import json
import re
from collections.abc import Mapping, Sequence
from datetime import datetime
from typing import Any

import numpy as np
from concordia.language_model import language_model

from sarashina_ss.config import Config, SimulationConfig, StorageConfig
from sarashina_ss.persona import PersonaProfile
from sarashina_ss.simulation.runner import SimulationRunner
from sarashina_ss.storage.backend import Storage


class ScriptedModel(language_model.LanguageModel):
    """Cycles through canned decision texts and records every prompt;
    answers plan, rating and reflection prompts with canned answers."""

    def __init__(self, script: list[str]):
        self.script = script
        self.calls = 0
        self.prompts: list[str] = []

    def sample_text(self, prompt: str, **kwargs) -> str:
        self.prompts.append(prompt)
        if "plan for the rest of today" in prompt:
            return "9:00 am: write report\n1:00 pm: lunch in the lounge"
        if "Roughly break down what" in prompt:
            return "9:00 am: open the report draft"
        if "likely poignancy" in prompt:
            n = sum(1 for ln in prompt.splitlines() if re.match(r"\d+\. ", ln))
            return json.dumps([9] * n)
        if "salient high-level" in prompt:
            return "What does Alice value?\nWho should Alice talk to?"
        if "high-level insights" in prompt:
            return json.dumps(
                [
                    {"insight": "Alice values quiet focus.", "evidence": [1, 2]},
                    {"insight": "Alice should talk to Bob.", "evidence": [1, 99]},
                ]
            )
        response = self.script[self.calls % len(self.script)]
        self.calls += 1
        return response

    def sample_choice(
        self, prompt: str, responses: Sequence[str], *, seed: int | None = None
    ) -> tuple[int, str, Mapping[str, object]]:
        return 0, responses[0], {}

    def acts(self, name: str = "Alice") -> list[str]:
        return [p for p in self.prompts if f"What does {name} do next?" in p]


def fake_embedder(text: str) -> np.ndarray:
    return np.random.default_rng(abs(hash(text)) % (2**32)).random(64)


ALICE = PersonaProfile(
    name="Alice",
    occupation="designer",
    goal="finish the report",
    seed_memories=["Alice likes quiet places."],
    spawn_area="office",
)
BOB = PersonaProfile(
    name="Bob",
    occupation="engineer",
    seed_memories=["Bob talks a lot."],
    spawn_area="lounge",
)


def make_runner(
    tmp_path,
    world,
    script: list[str] | None = None,
    personas: list[PersonaProfile] | None = None,
    **simulation: Any,
) -> tuple[Storage, SimulationRunner, ScriptedModel, str]:
    """A runner on ``world`` with a scripted model and one created run."""
    from tests.conftest import save_world

    config = Config(
        storage=StorageConfig(root=tmp_path / "data"),
        simulation=SimulationConfig(
            **{"checkpoint_interval": 3, "seconds_per_step": 10, **simulation}
        ),
    )
    storage = Storage(config.storage)
    save_world(storage, world)
    model = ScriptedModel(script or ["wait"])
    runner = SimulationRunner(storage, config, model=model, embedder=fake_embedder)
    meta = runner.create_run(
        world_name=world.name,
        personas=personas if personas is not None else [ALICE],
        premise="A quiet day.",
        start_time=datetime(2045, 1, 1, 9, 0),
    )
    return storage, runner, model, meta.run_id


def memory_runner(tmp_path, world, script=None, **simulation):
    """``make_runner`` with Alice alone and quick rating/reflection."""
    defaults = {
        "reflection_check_interval_steps": 1,
        "reflection_importance_threshold": 10,
    }
    return make_runner(tmp_path, world, script, **{**defaults, **simulation})


def find_key(node: Any, key: str, path: str = "") -> list[tuple[str, Any]]:
    """(path, value) of every ``key`` nested in ``node``."""
    found = []
    if isinstance(node, dict):
        for k, v in node.items():
            here = f"{path}/{k}"
            if k == key:
                found.append((here, v))
            found += find_key(v, key, here)
    return found
