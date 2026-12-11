"""Storage: JSON/JSONL files under the storage root, plus one SQLite file per
run for cognitive checkpoints.

Layout under the configured storage root:

    <root>/
      worlds/<name>.json      world definitions
      runs/<run_id>/
        meta.json             run metadata (RunMeta)
        config.toml           effective config of the run (API keys redacted)
        personas.jsonl        the personas the run uses (snapshot)
        world.json            the world the run uses (snapshot; runs created
                              before it read worlds/<world_name>.json)
        events.jsonl          append-only event log (replay source of truth)
        run.db                SQLite: checkpoints (agent memories etc.)
        agent_io.db           SQLite: LLM prompts/responses (optional)
"""

from __future__ import annotations

import json
import shutil
import sqlite3
from collections.abc import Iterable
from datetime import datetime
from pathlib import Path

from filelock import FileLock

from sarashina_ss.config import StorageConfig
from sarashina_ss.persona import (
    PersonaProfile,
    read_personas_jsonl,
    write_personas_jsonl,
)
from sarashina_ss.storage.agent_io import AgentIOLog
from sarashina_ss.storage.eventlog import EventLog
from sarashina_ss.storage.models import RunMeta
from sarashina_ss.world.schema import WorldDefinition

_CHECKPOINTS_DDL = """
CREATE TABLE IF NOT EXISTS checkpoints (
    step INTEGER PRIMARY KEY,
    created_at TEXT NOT NULL,
    data_json TEXT NOT NULL
);
"""


class Storage:
    def __init__(self, config: StorageConfig):
        self.root = Path(config.root)
        (self.root / "worlds").mkdir(parents=True, exist_ok=True)
        (self.root / "runs").mkdir(exist_ok=True)

    # ------------------------------------------------------------------
    # Worlds
    # ------------------------------------------------------------------
    def get_world(self, name: str) -> WorldDefinition:
        path = self.root / "worlds" / f"{name}.json"
        if not path.exists():
            raise KeyError(f"world {name!r} not found in {path.parent}")
        return WorldDefinition.model_validate_json(path.read_text(encoding="utf-8"))

    def list_worlds(self) -> list[str]:
        return sorted(p.stem for p in (self.root / "worlds").glob("*.json"))

    # ------------------------------------------------------------------
    # Runs
    # ------------------------------------------------------------------
    def run_dir(self, run_id: str) -> Path:
        return self.root / "runs" / run_id

    def _meta_path(self, run_id: str) -> Path:
        return self.run_dir(run_id) / "meta.json"

    def _meta_lock(self, run_id: str) -> FileLock:
        """Lock held while reading/writing meta.json: the runner rewrites it
        every step while the server (another process) reads it."""
        return FileLock(self.run_dir(run_id) / "meta.json.lock")

    def create_run(
        self,
        meta: RunMeta,
        personas: list[PersonaProfile],
        config_toml: str,
        world: WorldDefinition | None = None,
    ) -> RunMeta:
        run_dir = self.run_dir(meta.run_id)
        if run_dir.exists():
            raise ValueError(f"run {meta.run_id!r} already exists")
        run_dir.mkdir(parents=True)
        EventLog(run_dir / "events.jsonl")
        with self._connect(meta.run_id) as conn:
            conn.executescript(_CHECKPOINTS_DDL)
        write_personas_jsonl(run_dir / "personas.jsonl", personas)
        (run_dir / "config.toml").write_text(config_toml, encoding="utf-8")
        if world is not None:
            (run_dir / "world.json").write_text(
                world.model_dump_json(indent=2), encoding="utf-8"
            )
        self.update_run_meta(meta)
        return meta

    def get_run(self, run_id: str) -> RunMeta:
        path = self._meta_path(run_id)
        if not path.exists():
            raise KeyError(f"run {run_id!r} not found")
        with self._meta_lock(run_id):
            return RunMeta.model_validate_json(path.read_text(encoding="utf-8"))

    def update_run_meta(self, meta: RunMeta) -> None:
        with self._meta_lock(meta.run_id):
            self._meta_path(meta.run_id).write_text(
                meta.model_dump_json(indent=2), encoding="utf-8"
            )

    def list_runs(self) -> list[RunMeta]:
        runs = []
        for d in (self.root / "runs").iterdir():
            if (d / "meta.json").exists():
                runs.append(self.get_run(d.name))
        return sorted(runs, key=lambda m: m.created_at)

    def delete_run(self, run_id: str) -> None:
        """Remove a run and all its files."""
        self.get_run(run_id)  # KeyError if missing (also rejects odd ids)
        with self._meta_lock(run_id):
            shutil.rmtree(self.run_dir(run_id))

    def get_run_world(self, run_id: str) -> WorldDefinition:
        """The run's world snapshot, else (older runs) the library world of
        its name. KeyError if neither exists."""
        path = self.run_dir(run_id) / "world.json"
        if path.exists():
            return WorldDefinition.model_validate_json(path.read_text(encoding="utf-8"))
        return self.get_world(self.get_run(run_id).world_name)

    def get_run_personas(self, run_id: str) -> list[PersonaProfile]:
        return read_personas_jsonl(self.run_dir(run_id) / "personas.jsonl")

    # ------------------------------------------------------------------
    # Event log
    # ------------------------------------------------------------------
    def event_log(self, run_id: str) -> EventLog:
        return EventLog(self.run_dir(run_id) / "events.jsonl")

    def append_events(self, run_id: str, events: Iterable[dict]) -> None:
        self.event_log(run_id).append(events)

    def read_events(
        self, run_id: str, from_step: int = 0, to_step: int | None = None
    ) -> list[dict]:
        return list(self.event_log(run_id).read(from_step, to_step))

    # ------------------------------------------------------------------
    # Agent I/O log (optional; separate SQLite file)
    # ------------------------------------------------------------------
    def open_agent_io(self, run_id: str, create: bool = True) -> AgentIOLog | None:
        """Open the run's agent I/O log; None if absent and not ``create``."""
        path = self.run_dir(run_id) / "agent_io.db"
        if not create and not path.exists():
            return None
        return AgentIOLog(path)

    # ------------------------------------------------------------------
    # Checkpoints (SQLite)
    # ------------------------------------------------------------------
    def _connect(self, run_id: str) -> sqlite3.Connection:
        conn = sqlite3.connect(self.run_dir(run_id) / "run.db")
        conn.execute("PRAGMA journal_mode=WAL;")
        return conn

    def save_checkpoint(self, run_id: str, step: int, data: dict) -> int:
        """Persist a checkpoint; returns the stored JSON size in bytes."""
        payload = json.dumps(data)
        with self._connect(run_id) as conn:
            conn.execute(
                "INSERT OR REPLACE INTO checkpoints (step, created_at, data_json)"
                " VALUES (?, ?, ?)",
                (step, datetime.now().isoformat(), payload),
            )
        return len(payload)

    def latest_checkpoint(
        self, run_id: str, at_or_before: int | None = None
    ) -> tuple[int, dict] | None:
        query = "SELECT step, data_json FROM checkpoints"
        params: tuple = ()
        if at_or_before is not None:
            query += " WHERE step <= ?"
            params = (at_or_before,)
        with self._connect(run_id) as conn:
            row = conn.execute(query + " ORDER BY step DESC LIMIT 1", params).fetchone()
        if row is None:
            return None
        return row[0], json.loads(row[1])
