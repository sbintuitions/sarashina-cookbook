"""Robust JSON extraction from LLM responses."""

from __future__ import annotations

import json
from collections.abc import Callable
from typing import Any


class LLMOutputError(Exception):
    """Raised when an LLM response cannot be parsed into the expected shape."""


def extract_json(text: str) -> object:
    """Extract the first JSON object/array from an LLM response.

    Tolerates markdown fences and surrounding prose.
    """
    stripped = text.strip()
    # Strip markdown code fences if present.
    if stripped.startswith("```"):
        lines = stripped.split("\n")
        lines = lines[1:]
        if lines and lines[-1].strip().startswith("```"):
            lines = lines[:-1]
        stripped = "\n".join(lines).strip()
    # Direct parse.
    try:
        return json.loads(stripped)
    except json.JSONDecodeError:
        pass
    # Scan for the outermost JSON structure.
    for opener, closer in (("[", "]"), ("{", "}")):
        start = text.find(opener)
        end = text.rfind(closer)
        if start != -1 and end > start:
            try:
                return json.loads(text[start : end + 1])
            except json.JSONDecodeError:
                continue
    raise LLMOutputError(f"no JSON found in LLM response: {text[:200]!r}")


def ask_json[T](
    model: Any,
    prompt: str,
    parse: Callable[[Any], T],
    max_tokens: int,
    attempts: int = 3,
) -> T | None:
    """Sample until ``parse`` accepts the JSON answer (it raises ValueError or
    TypeError to reject); None after ``attempts`` failures."""
    return ask_text(
        model, prompt, lambda text: parse(extract_json(text)), max_tokens, attempts
    )


def ask_text[T](
    model: Any,
    prompt: str,
    parse: Callable[[str], T],
    max_tokens: int,
    attempts: int = 3,
) -> T | None:
    """Like ``ask_json`` for answers in a plain-text format: ``parse`` gets the
    raw response."""
    for _ in range(attempts):
        try:
            return parse(model.sample_text(prompt, max_tokens=max_tokens))
        except LLMOutputError, ValueError, TypeError:
            pass
    return None
