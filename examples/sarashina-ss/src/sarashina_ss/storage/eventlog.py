"""Append-only JSONL event log.

Every simulation step appends structured events (moves, utterances, actions).
The log is the source of truth for replay and analysis; checkpoints in the
SQLite DB are for resuming agent cognition.
"""

from __future__ import annotations

import json
import os
from collections.abc import Iterable, Iterator
from pathlib import Path


class EventLog:
    def __init__(self, path: Path):
        self._path = path
        self._path.parent.mkdir(parents=True, exist_ok=True)
        self._path.touch(exist_ok=True)

    @property
    def path(self) -> Path:
        return self._path

    def append(self, events: Iterable[dict]) -> None:
        events = list(events)
        if not events:
            return
        # Write to a temp buffer then flush atomically enough for our
        # single-writer use case (the simulation is the only writer).
        with open(self._path, "a", encoding="utf-8") as f:
            f.writelines(
                json.dumps(event, ensure_ascii=False) + "\n" for event in events
            )
            f.flush()
            os.fsync(f.fileno())

    def read(self, from_step: int = 0, to_step: int | None = None) -> Iterator[dict]:
        with open(self._path, encoding="utf-8") as f:
            for line in f:
                line = line.strip()
                if not line:
                    continue
                event = json.loads(line)
                step = event.get("step", 0)
                if step < from_step:
                    continue
                if to_step is not None and step > to_step:
                    break
                yield event

    def read_new(self, offset: int) -> tuple[list[dict], int]:
        """Complete lines written after byte ``offset`` and the offset after
        them (for tailing the log of a run in progress). A log shorter than
        ``offset`` was truncated (a resumed run): read it from the start."""
        try:
            if self._path.stat().st_size < offset:
                offset = 0
            with open(self._path, "rb") as f:
                f.seek(offset)
                data = f.read()
        except OSError:
            return [], offset
        end = data.rfind(b"\n") + 1  # a partly written last line waits
        lines = [json.loads(ln) for ln in data[:end].splitlines() if ln.strip()]
        return lines, offset + end

    def read_all(self) -> list[dict]:
        return list(self.read())

    def truncate_to(self, to_step: int) -> None:
        """Drop all events with step > to_step (in place)."""
        kept = [e for e in self.read_all() if e.get("step", 0) <= to_step]
        tmp = self._path.with_suffix(".jsonl.tmp")
        with open(tmp, "w", encoding="utf-8") as f:
            f.writelines(json.dumps(event, ensure_ascii=False) + "\n" for event in kept)
        os.replace(tmp, self._path)

    def first_last_times(self) -> tuple[str | None, str | None]:
        """First and last event "time" strings without parsing every line."""
        first = last = None
        try:
            size = self._path.stat().st_size
            if size == 0:
                return None, None
            with open(self._path, "rb") as f:
                first = json.loads(f.readline()).get("time")
                # Tail-scan for the last non-empty line.
                f.seek(0, 2)
                pos = size - 1
                while pos >= 0:
                    f.seek(pos)
                    if pos == 0 or f.read(1) == b"\n":
                        line = f.readline().strip()
                        if line:
                            last = json.loads(line).get("time")
                            break
                    pos -= 1
        except OSError, json.JSONDecodeError:
            return None, None
        return first, last
