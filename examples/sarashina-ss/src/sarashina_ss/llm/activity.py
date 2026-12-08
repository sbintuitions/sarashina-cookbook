"""Process-wide registry of in-flight LLM/embedding calls.

Lets a status indicator answer "what is the simulation waiting for?": the
LLM clients register each call (including its retry state) while it runs,
and the reporter reads a snapshot from another thread.
"""

from __future__ import annotations

import itertools
import threading
import time
from collections.abc import Iterator
from contextlib import contextmanager
from dataclasses import dataclass, field


@dataclass
class Call:
    kind: str  # e.g. "chat", "embedding"
    started: float = field(default_factory=time.monotonic)
    note: str = ""  # free-form state, e.g. "retry 2/5 after ReadTimeout"

    @property
    def age(self) -> float:
        return time.monotonic() - self.started


class ActivityTracker:
    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._calls: dict[int, Call] = {}
        self._ids = itertools.count()
        self.last_completed: float | None = None  # time.monotonic()
        self.completed = 0

    @contextmanager
    def track(self, kind: str) -> Iterator[Call]:
        call = Call(kind)
        key = next(self._ids)
        with self._lock:
            self._calls[key] = call
        try:
            yield call
        finally:
            with self._lock:
                del self._calls[key]
                self.last_completed = time.monotonic()
                self.completed += 1

    def in_flight(self) -> list[Call]:
        """In-flight calls, oldest first."""
        with self._lock:
            return sorted(self._calls.values(), key=lambda c: c.started)


tracker = ActivityTracker()
