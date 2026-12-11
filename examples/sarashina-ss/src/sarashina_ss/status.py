"""Terminal status indicator: shows what a running simulation waits for.

On a TTY it keeps a single live line on stderr (spinner, step, the oldest
in-flight LLM call and how long it has been waiting). When stderr is not a
terminal (or ``live=False``) it instead prints a plain line every
``warn_interval`` seconds, and only while an LLM call has been waiting for
``warn_after`` seconds or more, so logs stay quiet during normal operation.
"""

from __future__ import annotations

import sys
import threading
import time
from typing import Self, TextIO

from sarashina_ss.llm.activity import ActivityTracker
from sarashina_ss.llm.activity import tracker as default_tracker

_SPINNER = "|/-\\"


def fmt_duration(seconds: float) -> str:
    s = int(seconds)
    return f"{s // 3600:02d}:{s % 3600 // 60:02d}:{s % 60:02d}"


class StatusReporter:
    def __init__(
        self,
        stream: TextIO | None = None,
        *,
        live: bool | None = None,
        interval: float = 1.0,
        warn_after: float = 30.0,
        warn_interval: float = 30.0,
        activity: ActivityTracker = default_tracker,
    ) -> None:
        self._stream = stream or sys.stderr
        self._live = self._stream.isatty() if live is None else live
        self._interval = interval
        self._warn_after = warn_after
        self._warn_interval = warn_interval
        self._activity = activity
        self._progress = ""
        self._lock = threading.Lock()
        self._stop = threading.Event()
        self._thread = threading.Thread(target=self._run, daemon=True, name="status")
        self._line_len = 0
        self._tick = 0
        self._last_warn = 0.0

    # -- lifecycle ------------------------------------------------------
    def __enter__(self) -> Self:
        self._thread.start()
        return self

    def __exit__(self, *exc) -> None:
        self._stop.set()
        self._thread.join(timeout=2)
        with self._lock:
            self._clear()

    # -- API for the main thread ------------------------------------------
    def note_progress(self, text: str) -> None:
        """Record that the run advanced (shown at the start of the line)."""
        with self._lock:
            self._progress = text

    def write(self, text: str) -> None:
        """Print to stdout without garbling the live status line."""
        with self._lock:
            self._clear()
            print(text, flush=True)

    # -- rendering --------------------------------------------------------
    def describe(self) -> str:
        parts = [self._progress] if self._progress else []
        calls = self._activity.in_flight()
        if calls:
            oldest = calls[0]
            text = f"waiting for LLM {oldest.kind} {fmt_duration(oldest.age)}"
            if oldest.note:
                text += f" ({oldest.note})"
            if len(calls) > 1:
                text += f" +{len(calls) - 1} more in flight"
            parts.append(text)
        else:
            parts.append("computing")
        last = self._activity.last_completed
        if last is not None:
            parts.append(f"last LLM reply {fmt_duration(time.monotonic() - last)} ago")
        return " | ".join(parts)

    def _stalled(self) -> bool:
        calls = self._activity.in_flight()
        return bool(calls) and calls[0].age >= self._warn_after

    def _clear(self) -> None:
        if self._live and self._line_len:
            self._stream.write("\r" + " " * self._line_len + "\r")
            self._stream.flush()
            self._line_len = 0

    def _run(self) -> None:
        while not self._stop.wait(self._interval):
            with self._lock:
                if self._live:
                    self._tick += 1
                    line = f"{_SPINNER[self._tick % len(_SPINNER)]} {self.describe()}"
                    cols = shutil_columns()
                    line = line[: cols - 1]
                    pad = max(0, self._line_len - len(line))
                    self._stream.write("\r" + line + " " * pad)
                    self._stream.flush()
                    self._line_len = len(line)
                elif self._stalled():
                    now = time.monotonic()
                    if now - self._last_warn >= self._warn_interval:
                        self._last_warn = now
                        self._stream.write(f"[status] {self.describe()}\n")
                        self._stream.flush()


def shutil_columns() -> int:
    import shutil

    return shutil.get_terminal_size((100, 20)).columns
