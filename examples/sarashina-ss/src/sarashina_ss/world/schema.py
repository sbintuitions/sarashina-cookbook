"""Serializable world definition schema.

A ``WorldDefinition`` fully describes a 2D map: the tile grid (as ASCII rows
plus a legend), semantic areas (rooms/zones), interactive objects, and spawn
points. It is the output of the space generator and the input to the
simulation and the frontend renderer.
"""

from __future__ import annotations

from collections import Counter
from datetime import datetime

from pydantic import BaseModel, Field, model_validator


class TileDef(BaseModel):
    name: str
    blocked: bool = False
    # Blocks line of sight (and hearing). Unset = same as ``blocked``, so
    # stored worlds without the field keep opaque walls; a fence is
    # blocked but not opaque.
    opaque: bool | None = None
    # Rendering hint for the frontend (tileset index or CSS color name).
    sprite: str = "floor"

    @model_validator(mode="after")
    def _default_opaque(self) -> TileDef:
        if self.opaque is None:
            self.opaque = self.blocked
        return self


class Legend:
    """Built-in legend helpers."""

    WALL = TileDef(name="wall", blocked=True, sprite="wall")
    FLOOR = TileDef(name="floor", blocked=False, sprite="floor")
    DOOR = TileDef(name="door", blocked=False, sprite="door")
    # Blocks walking but not sight/speech (counters, railings, low fences).
    FENCE = TileDef(name="fence", blocked=True, opaque=False, sprite="fence")


DEFAULT_LEGEND: dict[str, TileDef] = {
    "#": Legend.WALL,
    ".": Legend.FLOOR,
    "+": Legend.DOOR,
    "|": Legend.FENCE,
    "-": Legend.FENCE,
}


class Rect(BaseModel):
    x: int
    y: int
    w: int
    h: int

    def contains(self, px: int, py: int) -> bool:
        return self.x <= px < self.x + self.w and self.y <= py < self.y + self.h

    def tiles(self) -> list[tuple[int, int]]:
        return [
            (px, py)
            for py in range(self.y, self.y + self.h)
            for px in range(self.x, self.x + self.w)
        ]


class Area(BaseModel):
    """A named semantic zone (e.g. a room) covering a rectangle of tiles."""

    name: str
    rect: Rect
    description: str = ""


class BroadcastZone(BaseModel):
    """Tiles where speech is amplified (a microphone, a podium).

    A ``say`` made on one of them is heard by everyone in ``areas``, whatever
    the distance or line of sight, on top of normal earshot. Empty ``areas``
    = every area the zone overlaps (see ``WorldDefinition.broadcast_areas``).
    A named zone is also a navigation target (``go to podium``). Agents that
    see it are told ``description`` (empty = ``default_description``).
    """

    name: str = ""
    rect: Rect
    areas: list[str] = Field(default_factory=list)
    description: str = ""

    @property
    def label(self) -> str:
        return self.name or "microphone spot"

    def default_description(self, areas: list[str]) -> str:
        where = " and the ".join(areas)
        return (
            f"a microphone; anything said at the {self.label} is heard "
            f"through loudspeakers throughout the {where}."
        )


# Controlled icon vocabulary for world objects. Each name maps to a sprite
# in the frontend atlas (frontend/public/assets/frames.json); "generic" is
# the fallback. Generators must pick from this list.
ICON_VOCABULARY: list[str] = [
    "coffee",
    "desk",
    "table",
    "chair",
    "sofa",
    "whiteboard",
    "microwave",
    "shelf",
    "plant",
    "phone",
    "crate",
    "generic",
]


class WorldObject(BaseModel):
    """A named, interactive entity placed on a tile inside an area."""

    name: str
    area: str
    x: int
    y: int
    description: str = ""
    # Map icon; must be one of ICON_VOCABULARY.
    icon: str = "generic"

    @model_validator(mode="after")
    def _check_icon(self) -> WorldObject:
        if self.icon not in ICON_VOCABULARY:
            raise ValueError(f"unknown icon {self.icon!r}; valid: {ICON_VOCABULARY}")
        return self


DEFAULT_START_TIME = datetime(2026, 10, 19, 10, 0, 0)


class WorldDefinition(BaseModel):
    name: str
    description: str = ""
    # Simulated clock at step 0 of runs in this world when `--start-time` is
    # not given. Never the wall-clock time (runs must be reproducible); worlds
    # without the field get DEFAULT_START_TIME.
    default_start_time: datetime = DEFAULT_START_TIME
    width: int = Field(gt=0)
    height: int = Field(gt=0)
    legend: dict[str, TileDef] = Field(default_factory=lambda: dict(DEFAULT_LEGEND))
    rows: list[str]
    areas: list[Area] = Field(default_factory=list)
    objects: list[WorldObject] = Field(default_factory=list)
    # Candidate spawn points for agents; if empty, any non-blocked tile works.
    spawns: list[tuple[int, int]] = Field(default_factory=list)
    broadcast_zones: list[BroadcastZone] = Field(default_factory=list)

    def broadcast_areas(self, zone: BroadcastZone) -> list[str]:
        """Names of the areas that hear speech from ``zone``."""
        if zone.areas:
            return list(zone.areas)
        tiles = zone.rect.tiles()
        return [a.name for a in self.areas if any(a.rect.contains(*t) for t in tiles)]

    @model_validator(mode="after")
    def _validate(self) -> WorldDefinition:
        if len(self.rows) != self.height:
            raise ValueError(
                f"rows has {len(self.rows)} entries, expected height={self.height}"
            )
        for y, row in enumerate(self.rows):
            if len(row) != self.width:
                raise ValueError(f"row {y} has width {len(row)}, expected {self.width}")
            unknown = set(row) - set(self.legend)
            if unknown:
                raise ValueError(f"row {y} uses tiles not in the legend: {unknown}")
        area_names = Counter(a.name for a in self.areas)
        dupes = [n for n, c in area_names.items() if c > 1]
        if dupes:
            raise ValueError(f"duplicate area names: {dupes}")
        for area in self.areas:
            if (
                area.rect.x < 0
                or area.rect.y < 0
                or area.rect.x + area.rect.w > self.width
                or area.rect.y + area.rect.h > self.height
            ):
                raise ValueError(f"area {area.name!r} rect is out of bounds")
        for obj in self.objects:
            if obj.area not in area_names:
                raise ValueError(
                    f"object {obj.name!r} references unknown area {obj.area!r}"
                )
            if not (0 <= obj.x < self.width and 0 <= obj.y < self.height):
                raise ValueError(f"object {obj.name!r} position out of bounds")
            obj_area = next(a for a in self.areas if a.name == obj.area)
            if not obj_area.rect.contains(obj.x, obj.y):
                raise ValueError(
                    f"object {obj.name!r} at ({obj.x}, {obj.y}) is outside "
                    f"its area {obj.area!r}"
                )
        for i, zone in enumerate(self.broadcast_zones):
            label = repr(zone.name) if zone.name else f"#{i}"
            r = zone.rect
            if (
                r.w <= 0
                or r.h <= 0
                or r.x < 0
                or r.y < 0
                or r.x + r.w > self.width
                or r.y + r.h > self.height
            ):
                raise ValueError(f"broadcast zone {label} rect is out of bounds")
            unknown_areas = [a for a in zone.areas if a not in area_names]
            if unknown_areas:
                raise ValueError(
                    f"broadcast zone {label} references unknown areas {unknown_areas}"
                )
            if not self.broadcast_areas(zone):
                raise ValueError(
                    f"broadcast zone {label} lies in no area; set its `areas`"
                )
        for sx, sy in self.spawns:
            if not (0 <= sx < self.width and 0 <= sy < self.height):
                raise ValueError(f"spawn ({sx}, {sy}) is out of bounds")
        return self
