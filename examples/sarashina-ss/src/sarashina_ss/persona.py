"""Persona profile schema: the identity of a simulated agent.

Personas live in JSONL files, one ``PersonaProfile`` per line (e.g.
``data/izakaya-personas.jsonl``); a run uses every persona of its file, or
the ones selected by name.
"""

from __future__ import annotations

import json
from pathlib import Path

from pydantic import BaseModel, Field


class PersonaProfile(BaseModel):
    name: str
    age: int | None = None
    occupation: str = ""
    traits: list[str] = Field(default_factory=list)
    backstory: str = ""
    # Optional detail (empty = absent): free text on disposition and how they
    # come across in conversation (traits are the short tags).
    personality: str = ""
    # Worries, enduring fears and unresolved situations they may bring up.
    concerns: list[str] = Field(default_factory=list)
    # topic -> stance, so agents have something to agree or disagree on.
    opinions: dict[str, str] = Field(default_factory=dict)
    # Persistent goal shown at every decision.
    goal: str = ""
    # other persona name -> relationship description
    relationships: dict[str, str] = Field(default_factory=dict)
    # Facts seeded into the agent's associative memory at run start.
    seed_memories: list[str] = Field(default_factory=list)
    # Preferred starting area or object (name) in the world.
    spawn_area: str | None = None
    # Viewer only, never shown to agents: id of the character sprite
    # (frontend/src/render/characters.ts); unset = picked by name hash.
    sprite: str | None = None

    def identity_summary(self) -> str:
        parts = [f"{self.name}"]
        if self.age:
            parts.append(f"age {self.age}")
        if self.occupation:
            parts.append(self.occupation)
        summary = ", ".join(parts) + "."
        if self.traits:
            summary += " Traits: " + ", ".join(self.traits) + "."
        if self.backstory:
            summary += " " + self.backstory
        if self.personality:
            summary += " Personality: " + self.personality.rstrip(". ") + "."
        if self.concerns:
            summary += " Concerns: " + "; ".join(self.concerns) + "."
        if self.opinions:
            summary += (
                " Opinions: "
                + "; ".join(
                    f"{topic}: {stance}" for topic, stance in self.opinions.items()
                )
                + "."
            )
        return summary


def read_personas_jsonl(path: str | Path) -> list[PersonaProfile]:
    """Load personas from a JSONL file (one PersonaProfile JSON per line)."""
    personas = []
    with open(path, encoding="utf-8") as f:
        for lineno, line in enumerate(f, start=1):
            line = line.strip()
            if not line:
                continue
            try:
                personas.append(PersonaProfile.model_validate_json(line))
            except ValueError as e:
                raise ValueError(f"{path}:{lineno}: invalid persona: {e}") from e
    names = [p.name for p in personas]
    if len(set(names)) != len(names):
        raise ValueError(f"{path}: duplicate persona names: {names}")
    return personas


def write_personas_jsonl(path: str | Path, personas: list[PersonaProfile]) -> None:
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    with open(path, "w", encoding="utf-8") as f:
        f.writelines(
            json.dumps(p.model_dump(mode="json"), ensure_ascii=False) + "\n"
            for p in personas
        )
