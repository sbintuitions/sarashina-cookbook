import pytest

from sarashina_ss.world.grid import TileGrid
from sarashina_ss.world.pathfinding import astar, astar_to_adjacent
from sarashina_ss.world.schema import Area, Rect, WorldDefinition
from sarashina_ss.world.zones import Zones


def test_schema_validation_rejects_bad_rows(tiny_world):
    data = tiny_world.model_dump()
    data["rows"] = data["rows"][:-1]
    with pytest.raises(ValueError):
        WorldDefinition.model_validate(data)


def test_schema_validation_rejects_object_outside_area(tiny_world):
    from sarashina_ss.world.schema import WorldObject

    data = tiny_world.model_dump()
    data["objects"].append(WorldObject(name="tv", area="lounge", x=1, y=1).model_dump())
    with pytest.raises(ValueError):
        WorldDefinition.model_validate(data)


def test_grid_blocked_and_walkable(tiny_world):
    grid = TileGrid(tiny_world)
    assert grid.is_blocked(0, 0)  # wall
    assert grid.is_walkable(1, 1)  # office floor
    assert grid.is_blocked(99, 99)  # out of bounds
    assert grid.is_walkable(5, 3)  # door tile '+'


def test_zones_address_and_targets(tiny_world):
    grid = TileGrid(tiny_world)
    zones = Zones(tiny_world, grid)
    assert zones.address_at(2, 2) == "tiny:office:desk"
    assert zones.address_at(4, 4) == "tiny:office"
    assert zones.area_name_at(7, 5) == "lounge"
    assert zones.resolve_target("desk") == [(2, 2)]
    lounge_tiles = zones.resolve_target("lounge")
    assert lounge_tiles and (8, 3) in lounge_tiles
    assert zones.resolve_target("nonexistent") is None
    assert zones.describe(2, 2) == "in the office, at the desk"


def test_pathfinding_routes_through_door(tiny_world):
    grid = TileGrid(tiny_world)
    path = astar(grid, (1, 1), (8, 6))
    assert path is not None
    assert path[0] == (1, 1) and path[-1] == (8, 6)
    assert (5, 3) in path  # must pass through the door tile
    # No wall tiles on the path.
    for x, y in path:
        assert grid.is_walkable(x, y)


def test_pathfinding_unreachable_returns_none():
    # Enclosed 1-tile room with no door.
    rows = [
        "#####",
        "#...#",
        "#####",
    ]
    world = WorldDefinition(
        name="sealed",
        width=5,
        height=3,
        rows=rows,
        areas=[Area(name="cell", rect=Rect(x=1, y=1, w=3, h=1))],
    )
    grid = TileGrid(world)
    assert astar(grid, (1, 1), (0, 0)) is None  # goal is a wall
    # astar_to_adjacent should find a tile next to the wall.
    path = astar_to_adjacent(grid, (1, 1), (0, 0))
    assert path is None  # neighbors of a corner wall tile are walls too

    path = astar_to_adjacent(grid, (1, 1), (2, 0))  # wall just above (2,1)
    assert path is not None and path[-1] == (2, 1)


def test_pathfinding_respects_blocked_extra(tiny_world):
    grid = TileGrid(tiny_world)
    # Block the only door: no path between the two rooms.
    path = astar(grid, (1, 1), (8, 6), blocked_extra={(5, 3)})
    assert path is None


def _walk_world(tiles_per_turn: int = 4):
    from datetime import datetime

    from sarashina_ss.simulation.gm_components import SpatialEventResolution
    from sarashina_ss.simulation.world_state import WorldState
    from sarashina_ss.world.grid import TileGrid
    from sarashina_ss.world.schema import Area, Rect, WorldDefinition, WorldObject
    from sarashina_ss.world.zones import Zones
    from tests.conftest import DEFAULT_LEGEND, tiny_world_rows

    world = WorldDefinition(
        name="tiny",
        width=10,
        height=8,
        legend=dict(DEFAULT_LEGEND),
        rows=tiny_world_rows(),
        areas=[Area(name="office", rect=Rect(x=1, y=1, w=5, h=6))],
        objects=[WorldObject(name="desk", area="office", x=2, y=2)],
        spawns=[(1, 1)],
    )
    grid = TileGrid(world)
    ws = WorldState(grid, Zones(world, grid), datetime(2045, 1, 1, 9), 10)
    return ws, SpatialEventResolution(ws, tiles_per_turn=tiles_per_turn)


class _Hang(Exception):
    pass


def _with_deadline(fn, seconds: int = 3):
    """Run fn, failing (instead of hanging the suite) on an endless loop."""
    import signal

    def on_alarm(*_):
        raise _Hang("walk did not terminate")

    old = signal.signal(signal.SIGALRM, on_alarm)
    signal.alarm(seconds)
    try:
        return fn()
    finally:
        signal.alarm(0)
        signal.signal(signal.SIGALRM, old)


def test_agents_can_share_a_tile():
    ws, gm = _walk_world(tiles_per_turn=10)
    ws.add_agent("Alice", (4, 5))
    ws.add_agent("Bob", (2, 2))  # standing on the desk
    _with_deadline(lambda: gm._start_go("Alice", "desk"))
    assert ws.agents["Alice"].position == (2, 2)  # walked onto Bob's tile


def _grid(rows):
    from sarashina_ss.world.grid import TileGrid
    from sarashina_ss.world.schema import DEFAULT_LEGEND, WorldDefinition

    return TileGrid(
        WorldDefinition(
            name="t",
            width=len(rows[0]),
            height=len(rows),
            legend=dict(DEFAULT_LEGEND),
            rows=rows,
        )
    )


def test_fence_blocks_walking_but_not_sight():
    grid = _grid(
        [
            "#######",
            "#..-..#",
            "#..-..#",
            "#..-..#",
            "#######",
        ]
    )
    assert grid.is_blocked(3, 2) and not grid.is_opaque(3, 2)
    assert grid.has_line_of_sight((1, 2), (5, 2))
    assert astar(grid, (1, 2), (5, 2)) is None


def test_wall_blocks_line_of_sight():
    grid = _grid(
        [
            "#######",
            "#..#..#",
            "#..#..#",
            "#..#..#",
            "#######",
        ]
    )
    assert grid.is_opaque(3, 2)
    assert not grid.has_line_of_sight((1, 2), (5, 2))
    # Symmetric, and endpoints never block (standing against a wall).
    assert not grid.has_line_of_sight((5, 2), (1, 2))
    assert grid.has_line_of_sight((2, 2), (3, 2))
    assert grid.has_line_of_sight((1, 1), (2, 3))


def test_line_of_sight_does_not_leak_through_wall_corners():
    grid = _grid(
        [
            "#####",
            "#.#.#",
            "##..#",
            "#...#",
            "#####",
        ]
    )
    # Diagonal between two opaque tiles ((2,1) and (1,2)) is sealed.
    assert not grid.has_line_of_sight((1, 1), (2, 2))


def test_legacy_tiledef_without_opaque_stays_opaque():
    from sarashina_ss.world.schema import TileDef

    assert TileDef(name="wall", blocked=True).opaque is True
    assert TileDef(name="floor").opaque is False


def _observer_world(mid: str):
    """Two agents 4 tiles apart with `mid` (a wall or a fence) between them."""
    from datetime import datetime

    from sarashina_ss.simulation.gm_components import SpatialMakeObservation
    from sarashina_ss.simulation.world_state import PublicEvent, WorldState
    from sarashina_ss.world.schema import DEFAULT_LEGEND

    rows = ["#######", f"#..{mid}..#", f"#..{mid}..#", f"#..{mid}..#", "#######"]
    world = WorldDefinition(
        name="t", width=7, height=5, legend=dict(DEFAULT_LEGEND), rows=rows
    )
    grid = TileGrid(world)
    ws = WorldState(grid, Zones(world, grid), datetime(2045, 1, 1, 9), 10)
    ws.add_agent("Alice", (1, 2))
    ws.add_agent("Bob", (5, 2))
    ws.recent_events.append(
        PublicEvent(
            step=0, kind="say", agent="Bob", text="hello", position=(5, 2), time=""
        )
    )
    return SpatialMakeObservation(ws)._make_observation("Alice")


def test_agents_talk_over_a_fence_but_not_through_a_wall():
    over_fence = _observer_world("-")
    assert "Bob" in over_fence and "heard: hello" in over_fence
    through_wall = _observer_world("#")
    assert "Bob" not in through_wall and "heard" not in through_wall


def test_nearby_agents_use_vision_radius_not_the_list_cap():
    from datetime import datetime

    from sarashina_ss.simulation.gm_components import SpatialMakeObservation
    from sarashina_ss.simulation.world_state import WorldState
    from sarashina_ss.world.schema import DEFAULT_LEGEND

    rows = ["#" * 12, "#" + "." * 10 + "#", "#" * 12]
    world = WorldDefinition(
        name="t", width=12, height=3, legend=dict(DEFAULT_LEGEND), rows=rows
    )
    grid = TileGrid(world)
    ws = WorldState(grid, Zones(world, grid), datetime(2045, 1, 1, 9), 10)
    ws.add_agent("Alice", (1, 1))
    ws.add_agent("Far", (8, 1))  # 7 tiles: > max_nearby (5), <= vision (8)
    ws.add_agent("Near", (3, 1))
    ws.add_agent("Out", (10, 1))  # 9 tiles: beyond vision
    line = next(
        ln
        for ln in SpatialMakeObservation(ws, vision_radius=8)
        ._make_observation("Alice")
        .splitlines()
        if ln.startswith("Agents nearby")
    )
    assert line.index("Near") < line.index("Far")  # nearest first
    assert "Out" not in line


def test_go_targets_exclude_blocked_objects(tiny_world):
    from sarashina_ss.world.schema import WorldObject

    tiny_world.objects.append(WorldObject(name="pillar", area="office", x=0, y=0))
    zones = Zones(tiny_world, TileGrid(tiny_world))
    assert "pillar" in zones.all_targets()
    assert "pillar" not in zones.go_targets()
    assert "desk" in zones.go_targets()
    assert zones.resolve_go_target("pillar") is None
    assert zones.resolve_go_target("desk") == [(2, 2)]
