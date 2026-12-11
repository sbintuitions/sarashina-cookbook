"""Run metadata model."""

from __future__ import annotations

from datetime import datetime
from enum import StrEnum

from pydantic import BaseModel, Field


class RunStatus(StrEnum):
    CREATED = "created"
    RUNNING = "running"
    FINISHED = "finished"
    FAILED = "failed"
    # The run was stopped (Ctrl-C) before reaching its step count. It can be
    # resumed from its latest checkpoint.
    INTERRUPTED = "interrupted"


class RunMeta(BaseModel):
    run_id: str
    world_name: str
    persona_names: list[str] = Field(default_factory=list)
    # Name of the scenario file the run was created from, if any.
    scenario: str | None = None
    premise: str = ""
    # Free-form note on why this run exists (experiment intention); never
    # shown to agents, unlike ``premise``.
    memo: str = ""
    start_time: datetime | None = None
    created_at: datetime = Field(default_factory=datetime.now)
    status: RunStatus = RunStatus.CREATED
    step: int = 0
    # Real-world time the run reached finished/failed/interrupted.
    finished_at: datetime | None = None
    # Effective config the run was created with (API keys redacted); its
    # [simulation] table is used whenever the run is resumed.
    config_snapshot: dict = Field(default_factory=dict)
