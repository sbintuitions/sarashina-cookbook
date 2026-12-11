import pytest

from sarashina_ss.world.schema import (
    DEFAULT_LEGEND,
    Area,
    Rect,
    WorldDefinition,
    WorldObject,
)


def tiny_world_rows() -> list[str]:
    # 10x8 world: two rooms (office, lounge) separated by a wall with a door.
    return [
        "##########",
        "#....#...#",
        "#....#...#",
        "#....+...#",
        "#....#...#",
        "#....#...#",
        "#....#...#",
        "##########",
    ]


@pytest.fixture
def tiny_world() -> WorldDefinition:
    rows = tiny_world_rows()
    return WorldDefinition(
        name="tiny",
        width=10,
        height=8,
        legend=dict(DEFAULT_LEGEND),
        rows=rows,
        areas=[
            Area(name="office", rect=Rect(x=1, y=1, w=5, h=6)),
            Area(name="lounge", rect=Rect(x=6, y=1, w=3, h=6)),
        ],
        objects=[
            WorldObject(name="desk", area="office", x=2, y=2),
            WorldObject(name="sofa", area="lounge", x=7, y=5, icon="sofa"),
        ],
        spawns=[(1, 1), (8, 6)],
    )


def save_world(storage, world: WorldDefinition) -> None:
    """Put ``world`` into ``storage``'s worlds directory."""
    path = storage.root / "worlds" / f"{world.name}.json"
    path.write_text(world.model_dump_json(indent=2), encoding="utf-8")
