"""Hierarchical spatial addressing: world:area[:object].

Provides the semantic layer over the raw tile grid: which area a tile belongs
to, where named locations (areas or objects) are, and fuzzy target resolution
for actions like "go to the kitchen".
"""

from __future__ import annotations

from sarashina_ss.world.grid import TileGrid
from sarashina_ss.world.schema import Area, WorldDefinition


def normalize(text: str) -> str:
    return " ".join(text.lower().strip().split())


# Object icons a persona can sit on; spawning fills these tiles first.
SEAT_ICONS = frozenset({"chair", "sofa"})


class Zones:
    def __init__(self, world: WorldDefinition, grid: TileGrid):
        self.world = world
        self.grid = grid
        self._area_by_name = {normalize(a.name): a for a in world.areas}
        self._objects_by_name: dict[str, list[tuple[int, int]]] = {}
        for obj in world.objects:
            key = normalize(obj.name)
            self._objects_by_name.setdefault(key, []).append((obj.x, obj.y))
        # Named broadcast zones (a podium) are places to go to as well.
        self._zone_tiles: dict[str, list[tuple[int, int]]] = {}
        for zone in world.broadcast_zones:
            tiles = [t for t in zone.rect.tiles() if grid.is_walkable(*t)]
            if zone.name and tiles:
                self._zone_tiles[normalize(zone.name)] = tiles

    def area_at(self, x: int, y: int) -> Area | None:
        for area in self.world.areas:
            if area.rect.contains(x, y):
                return area
        return None

    def area_name_at(self, x: int, y: int) -> str | None:
        area = self.area_at(x, y)
        return area.name if area else None

    def address_at(self, x: int, y: int) -> str:
        """Semantic address of a tile, e.g. 'office:kitchen:coffee machine'."""
        parts = [self.world.name]
        area = self.area_at(x, y)
        if area:
            parts.append(area.name)
            objects = self.grid.objects_at(x, y)
            if objects:
                parts.append(objects[0].name)
        return ":".join(parts)

    def all_targets(self) -> list[str]:
        """All named navigation targets (areas and objects)."""
        return (
            [a.name for a in self.world.areas]
            + [o.name for o in self.world.objects]
            + [z.name for z in self.world.broadcast_zones if z.name]
        )

    def go_targets(self) -> list[str]:
        """Navigation targets an agent can actually stand on: names with at
        least one walkable tile (an object on a wall/blocked tile is not)."""
        return [n for n in self.all_targets() if self.resolve_go_target(n)]

    def resolve_go_target(self, query: str) -> list[tuple[int, int]] | None:
        """Like ``resolve_target`` but only walkable tiles; None if there are
        none (unknown name, or every tile of the target is blocked).

        If the best match is entirely blocked, other (substring) matches are
        not tried: the name is simply not a valid destination.
        """
        tiles = self.resolve_target(query)
        if not tiles:
            return None
        walkable = [t for t in tiles if self.grid.is_walkable(*t)]
        return walkable or None

    def _object_match(self, query: str) -> list[tuple[int, int]] | None:
        """The object tiles ``resolve_target`` returns for ``query``, or None
        when it resolves to an area / zone (or nothing)."""
        q = normalize(query)
        if q in self._objects_by_name:
            return list(self._objects_by_name[q])
        if q in self._area_by_name or q in self._zone_tiles:
            return None
        for key, tiles in self._objects_by_name.items():
            if q in key or key in q:
                return list(tiles)
        return None

    def spawn_tiles(self, query: str) -> list[tuple[int, int]] | None:
        """Walkable tiles a persona whose ``spawn_area`` is ``query`` may start
        on: None if nothing matches, [] if it matches but none is walkable.

        An area (or zone) gives its walkable tiles, as ``resolve_target``. An
        object (e.g. a table) gives its tile plus the 8 tiles around it that
        are walkable, in the object's area and in sight of it, so a group can
        start around one table.
        """
        tiles = self.resolve_target(query)
        if tiles is None:
            return None
        objects = self._object_match(query)
        if objects is None:
            return [t for t in tiles if self.grid.is_walkable(*t)]
        found: set[tuple[int, int]] = set()
        for ox, oy in objects:
            area = self.area_at(ox, oy)
            for dy in (-1, 0, 1):
                for dx in (-1, 0, 1):
                    t = (ox + dx, oy + dy)
                    if (
                        self.grid.is_walkable(*t)
                        and self.area_at(*t) is area
                        and self.grid.has_line_of_sight((ox, oy), t)
                    ):
                        found.add(t)
        return sorted(found, key=lambda t: (t[1], t[0]))

    def is_seat(self, x: int, y: int) -> bool:
        """True if an object one can sit on (``SEAT_ICONS``) is on the tile."""
        return any(o.icon in SEAT_ICONS for o in self.grid.objects_at(x, y))

    def resolve_target(self, query: str) -> list[tuple[int, int]] | None:
        """Resolve a target name to a set of tiles (object tile or area floor).

        Case-insensitive; matches exact names first, then substring matches.
        Returns None if nothing matches.
        """
        q = normalize(query)
        # Exact object match.
        if q in self._objects_by_name:
            return list(self._objects_by_name[q])
        # Exact area match: return its walkable tiles.
        if q in self._area_by_name:
            area = self._area_by_name[q]
            tiles = [t for t in area.rect.tiles() if self.grid.is_walkable(*t)]
            return tiles or None
        # Exact broadcast zone match: its walkable tiles.
        if q in self._zone_tiles:
            return list(self._zone_tiles[q])
        # Substring matches.
        for key, tiles in self._objects_by_name.items():
            if q in key or key in q:
                return list(tiles)
        for key, area in self._area_by_name.items():
            if q in key or key in q:
                tiles = [t for t in area.rect.tiles() if self.grid.is_walkable(*t)]
                if tiles:
                    return tiles
        for key, tiles in self._zone_tiles.items():
            if q in key or key in q:
                return list(tiles)
        return None

    def describe(self, x: int, y: int) -> str:
        """Human-readable description of a tile for prompts/observations."""
        area = self.area_at(x, y)
        place = area.name if area else "an open area"
        objects = self.grid.objects_at(x, y)
        if objects:
            names = ", ".join(o.name for o in objects)
            return f"in the {place}, at the {names}"
        return f"in the {place}"
