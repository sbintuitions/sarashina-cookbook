"""Runtime tile grid built from a WorldDefinition."""

from __future__ import annotations

from collections.abc import Iterable

from sarashina_ss.world.schema import WorldDefinition, WorldObject


class TileGrid:
    """Static world geometry: blocked tiles, areas, objects.

    Dynamic agent occupancy lives in the simulation state, not here.
    """

    def __init__(self, world: WorldDefinition):
        self.world = world
        self.width = world.width
        self.height = world.height
        self._blocked: list[list[bool]] = [
            [world.legend[ch].blocked for ch in row] for row in world.rows
        ]
        self._opaque: list[list[bool]] = [
            [bool(world.legend[ch].opaque) for ch in row] for row in world.rows
        ]
        self._objects_at: dict[tuple[int, int], list[WorldObject]] = {}
        for obj in world.objects:
            self._objects_at.setdefault((obj.x, obj.y), []).append(obj)
        # Broadcast zones: tile -> areas its speech reaches; area -> rect.
        self._broadcast_at: dict[tuple[int, int], tuple[str, ...]] = {}
        for zone in world.broadcast_zones:
            reach = tuple(world.broadcast_areas(zone))
            for tile in zone.rect.tiles():
                merged = self._broadcast_at.get(tile, ()) + reach
                self._broadcast_at[tile] = tuple(dict.fromkeys(merged))
        self._area_rects = {a.name: a.rect for a in world.areas}

    def in_bounds(self, x: int, y: int) -> bool:
        return 0 <= x < self.width and 0 <= y < self.height

    def is_blocked(self, x: int, y: int) -> bool:
        if not self.in_bounds(x, y):
            return True
        return self._blocked[y][x]

    def is_walkable(self, x: int, y: int) -> bool:
        return self.in_bounds(x, y) and not self._blocked[y][x]

    def is_opaque(self, x: int, y: int) -> bool:
        if not self.in_bounds(x, y):
            return True
        return self._opaque[y][x]

    def has_line_of_sight(self, a: tuple[int, int], b: tuple[int, int]) -> bool:
        """True if no opaque tile lies strictly between ``a`` and ``b``.

        Bresenham line over tile centers; the endpoints themselves never
        block (someone standing in a doorway or against a wall can still see
        out). Symmetric: the endpoints are ordered before tracing. A diagonal
        step between two opaque tiles is treated as blocked, so walls meeting
        at corners do not leak.
        """
        (x0, y0), (x1, y1) = sorted((a, b))
        dx, dy = abs(x1 - x0), abs(y1 - y0)
        sx = 1 if x1 > x0 else -1
        sy = 1 if y1 > y0 else -1
        err = dx - dy
        x, y = x0, y0
        while (x, y) != (x1, y1):
            px, py = x, y
            e2 = 2 * err
            if e2 > -dy:
                err -= dy
                x += sx
            if e2 < dx:
                err += dx
                y += sy
            if x != px and y != py and self.is_opaque(x, py) and self.is_opaque(px, y):
                return False
            if (x, y) == (x1, y1):
                break
            if self.is_opaque(x, y):
                return False
        return True

    def broadcast_areas_at(self, pos: tuple[int, int]) -> tuple[str, ...]:
        """Areas that hear speech made on ``pos`` (empty: not a broadcast
        zone tile)."""
        return self._broadcast_at.get(pos, ())

    def in_areas(self, pos: tuple[int, int], names: Iterable[str]) -> bool:
        """True if ``pos`` lies in any of the named areas."""
        return any(
            (rect := self._area_rects.get(n)) is not None and rect.contains(*pos)
            for n in names
        )

    def objects_at(self, x: int, y: int) -> list[WorldObject]:
        return self._objects_at.get((x, y), [])

    def walkable_tiles(self) -> list[tuple[int, int]]:
        return [
            (x, y)
            for y in range(self.height)
            for x in range(self.width)
            if self.is_walkable(x, y)
        ]

    def neighbors(self, x: int, y: int) -> list[tuple[int, int]]:
        """4-directional walkable neighbors."""
        out = []
        for dx, dy in ((0, -1), (0, 1), (-1, 0), (1, 0)):
            nx, ny = x + dx, y + dy
            if self.is_walkable(nx, ny):
                out.append((nx, ny))
        return out
