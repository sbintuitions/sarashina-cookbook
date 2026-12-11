"""Scenario files: what a run is made of, in one TOML file.

name = "izakaya"
world = "Izakaya"                     # data/worlds/Izakaya.json
personas = "izakaya-personas.jsonl"   # relative to this file
premise = "金曜日の夜20時。..."         # the shared situation
start_time = "2026-10-02T20:00:00"    # optional (default: the world's)
memo = ""                             # optional note on the run
"""

from __future__ import annotations

import tomllib
from datetime import datetime
from pathlib import Path

from pydantic import BaseModel

from sarashina_ss.persona import PersonaProfile, read_personas_jsonl


class Scenario(BaseModel):
    name: str
    world: str
    personas: Path
    premise: str = ""
    start_time: datetime | None = None
    memo: str = ""

    def load_personas(self) -> list[PersonaProfile]:
        return read_personas_jsonl(self.personas)


def load_scenario(path: str | Path) -> Scenario:
    path = Path(path)
    with open(path, "rb") as f:
        data = tomllib.load(f)
    scenario = Scenario.model_validate(data)
    if not scenario.personas.is_absolute():
        scenario.personas = path.parent / scenario.personas
    return scenario
