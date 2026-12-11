"""Radius-based perception over the world state.

Euclidean distance only; vision governs agents/objects, speech governs
utterances. Callers that have a ``TileGrid`` additionally require
``TileGrid.has_line_of_sight`` (opaque tiles block, fences do not).
Whether speech is heard is decided by :func:`hearing` / :func:`hears`,
shared by the game master and the event-log analyses so both agree on every
audience.
"""

from __future__ import annotations

from collections.abc import Iterable, Sequence
from typing import TYPE_CHECKING

if TYPE_CHECKING:
    from sarashina_ss.world.grid import TileGrid


def distance(a: tuple[int, int], b: tuple[int, int]) -> float:
    return ((a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2) ** 0.5


DIRECT = "direct"
BROADCAST = "broadcast"


def hearing(
    origin: tuple[int, int],
    listener: tuple[int, int],
    speech_radius: float,
    grid: TileGrid | None = None,
    broadcast: Sequence[str] = (),
) -> str | None:
    """How speech made at ``origin`` reaches ``listener``: ``DIRECT``
    (earshot), ``BROADCAST`` (only through a broadcast zone) or None.

    Earshot is ``speech_radius`` plus line of sight (when a grid is given).
    ``broadcast`` (the event's ``broadcast`` field: areas reached through a
    broadcast zone) adds everyone standing in those areas; it needs the grid
    to know where the areas are.
    """
    if distance(origin, listener) <= speech_radius and (
        grid is None or grid.has_line_of_sight(origin, listener)
    ):
        return DIRECT
    if broadcast and grid is not None and grid.in_areas(listener, broadcast):
        return BROADCAST
    return None


def hears(
    origin: tuple[int, int],
    listener: tuple[int, int],
    speech_radius: float,
    grid: TileGrid | None = None,
    broadcast: Sequence[str] = (),
) -> bool:
    """Whether speech made at ``origin`` reaches ``listener`` (see
    :func:`hearing`)."""
    return hearing(origin, listener, speech_radius, grid, broadcast) is not None


class VisibleAgent:
    def __init__(self, name: str, pos: tuple[int, int], status: str = ""):
        self.name = name
        self.pos = pos
        self.status = status


def visible_agents(
    viewer: tuple[int, int],
    agents: Iterable[VisibleAgent],
    vision_radius: int,
) -> list[VisibleAgent]:
    return [
        a
        for a in agents
        if a.pos != viewer and distance(viewer, a.pos) <= vision_radius
    ]
