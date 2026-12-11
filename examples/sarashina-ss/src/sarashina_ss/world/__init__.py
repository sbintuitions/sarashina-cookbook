"""2D spatial world: grid, zones, pathfinding and perception.

Coordinate convention (used consistently everywhere): positions are ``(x, y)``
tuples where ``x`` is the column and ``y`` is the row, i.e. ``rows[y][x]``.
"""

from sarashina_ss.world.grid import TileGrid
from sarashina_ss.world.pathfinding import astar
from sarashina_ss.world.schema import (
    Area,
    BroadcastZone,
    Rect,
    TileDef,
    WorldDefinition,
    WorldObject,
)
from sarashina_ss.world.zones import Zones

__all__ = [
    "Area",
    "BroadcastZone",
    "Rect",
    "TileDef",
    "TileGrid",
    "WorldDefinition",
    "WorldObject",
    "Zones",
    "astar",
]
