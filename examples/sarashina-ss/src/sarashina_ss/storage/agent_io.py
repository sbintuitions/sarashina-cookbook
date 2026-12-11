"""Per-run log of what each agent was shown and answered at every LLM decision.

Stored in its own SQLite file (``runs/<id>/agent_io.db``), separate from the
checkpoint DB: it is optional debugging data that can grow large, and can be
deleted or skipped without affecting resume/fork. Prompts are
zlib-compressed per row. ``step`` matches the ``"step"`` value of the event
line produced by the same action (the world step *after* it resolved).
"""

from __future__ import annotations

import sqlite3
import threading
import zlib
from pathlib import Path
from typing import Any

_DDL = """
CREATE TABLE IF NOT EXISTS agent_io (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    step INTEGER NOT NULL,
    agent TEXT NOT NULL,
    tag TEXT NOT NULL DEFAULT '',
    prompt BLOB NOT NULL,
    response TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS agent_io_step_agent ON agent_io (step, agent);
"""


class AgentIOLog:
    """Thread-safe writer/reader (agents decide in parallel threads)."""

    def __init__(self, path: Path):
        self._path = path
        self._lock = threading.Lock()
        self._conn = sqlite3.connect(path, check_same_thread=False)
        self._conn.execute("PRAGMA journal_mode=WAL;")
        self._conn.executescript(_DDL)

    def close(self) -> None:
        with self._lock:
            self._conn.close()

    def append(
        self,
        step: int,
        agent: str,
        prompt: str,
        response: str,
        tag: str = "",
    ) -> None:
        blob = zlib.compress(prompt.encode("utf-8"))
        with self._lock, self._conn:
            self._conn.execute(
                "INSERT INTO agent_io (step, agent, tag, prompt, response)"
                " VALUES (?, ?, ?, ?, ?)",
                (step, agent, tag, blob, response),
            )

    def read(self, step: int, agent: str) -> list[dict[str, Any]]:
        """All LLM calls ``agent`` made for the action logged at ``step``."""
        with self._lock:
            rows = self._conn.execute(
                "SELECT tag, prompt, response FROM agent_io"
                " WHERE step = ? AND agent = ? ORDER BY id",
                (step, agent),
            ).fetchall()
        return [
            {
                "step": step,
                "agent": agent,
                "tag": tag,
                "prompt": zlib.decompress(prompt).decode("utf-8"),
                "response": response,
            }
            for tag, prompt, response in rows
        ]

    def steps_for(self, agent: str) -> list[int]:
        with self._lock:
            rows = self._conn.execute(
                "SELECT DISTINCT step FROM agent_io WHERE agent = ? ORDER BY step",
                (agent,),
            ).fetchall()
        return [r[0] for r in rows]

    def truncate_to(self, step: int) -> None:
        """Drop rows with step > ``step`` (they will be regenerated)."""
        with self._lock, self._conn:
            self._conn.execute("DELETE FROM agent_io WHERE step > ?", (step,))
