"""Broadcast zones: speech on a microphone tile reaches whole areas."""

from __future__ import annotations

import dataclasses
from datetime import datetime

import pytest

from sarashina_ss.simulation.gm_components import (
    SpatialEventResolution,
    SpatialMakeObservation,
)
from sarashina_ss.simulation.runner import SimulationRunner
from sarashina_ss.simulation.world_state import WorldState
from sarashina_ss.world.grid import TileGrid
from sarashina_ss.world.perception import hears
from sarashina_ss.world.schema import (
    DEFAULT_LEGEND,
    Area,
    BroadcastZone,
    Rect,
    WorldDefinition,
)
from sarashina_ss.world.zones import Zones

# A 20-wide hall (with a pillar) and a lobby behind a wall with a door.
ROWS = [
    "#####################",
    "#...................#",
    "#.........#.........#",
    "#...................#",
    "##########+##########",
    "#...................#",
    "#####################",
]


def _world(**zone) -> WorldDefinition:
    return WorldDefinition(
        name="hall",
        width=21,
        height=7,
        legend=dict(DEFAULT_LEGEND),
        rows=ROWS,
        areas=[
            Area(name="hall", rect=Rect(x=1, y=1, w=19, h=3)),
            Area(name="lobby", rect=Rect(x=1, y=5, w=19, h=1)),
        ],
        broadcast_zones=[
            BroadcastZone(name="podium", rect=Rect(x=1, y=1, w=2, h=1), **zone)
        ],
    )


def _state(world: WorldDefinition) -> WorldState:
    grid = TileGrid(world)
    ws = WorldState(grid, Zones(world, grid), datetime(2045, 1, 1, 9), 10)
    ws.add_agent("Presenter", (1, 1))  # on the podium
    ws.add_agent("Near", (4, 2))  # within speech_radius of the podium
    ws.add_agent("Far", (19, 2))  # far end of the hall, behind the pillar
    ws.add_agent("Lobby", (2, 5))  # close, but behind the wall
    return ws


def test_zone_areas_default_to_the_areas_it_overlaps():
    world = _world()
    assert world.broadcast_areas(world.broadcast_zones[0]) == ["hall"]
    grid = TileGrid(world)
    assert grid.broadcast_areas_at((1, 1)) == ("hall",)
    assert grid.broadcast_areas_at((3, 1)) == ()
    explicit = _world(areas=["hall", "lobby"])
    assert TileGrid(explicit).broadcast_areas_at((2, 1)) == ("hall", "lobby")


@pytest.mark.parametrize(
    ("rect", "areas", "error"),
    [
        (Rect(x=19, y=1, w=5, h=1), [], "out of bounds"),
        (Rect(x=1, y=1, w=1, h=1), ["attic"], "unknown areas"),
        (Rect(x=0, y=0, w=1, h=1), [], "lies in no area"),
    ],
)
def test_bad_zones_are_rejected(rect, areas, error):
    data = _world().model_dump()
    data["broadcast_zones"] = [{"rect": rect.model_dump(), "areas": areas}]
    with pytest.raises(ValueError, match=error):
        WorldDefinition.model_validate(data)


def test_hears_adds_the_broadcast_areas_to_earshot():
    grid = TileGrid(_world())
    origin, far, lobby = (1, 1), (19, 2), (2, 5)
    assert not hears(origin, far, 6, grid)
    assert hears(origin, far, 6, grid, ("hall",))
    assert not hears(origin, lobby, 6, grid, ("hall",))  # wall, other area
    # Without a world the areas are unknown: earshot only.
    assert not hears(origin, far, 6, None, ("hall",))


def test_speech_on_the_podium_is_heard_across_the_hall_only():
    ws = _state(_world())
    resolution = SpatialEventResolution(ws, broadcast_speech=True)
    resolution.resolve("Presenter", 'say "Welcome, everyone."')
    assert ws.recent_events[-1].broadcast == ("hall",)

    obs = SpatialMakeObservation(ws, speech_radius=6)
    # Close enough to talk: the usual line.
    near = obs._make_observation("Near")
    assert 'Near heard: Presenter said: "Welcome, everyone."' in near
    assert "loudspeakers" not in near
    # Only through the loudspeakers: says so, and that a talk needs closing in.
    far = obs._make_observation("Far")
    assert (
        'Far heard through the loudspeakers: Presenter said: "Welcome, everyone."'
        " (Presenter is too far away to talk with directly)"
    ) in far
    assert "heard" not in obs._make_observation("Lobby")

    # Off the podium it is ordinary speech again.
    ws.agents["Presenter"].position = (4, 1)
    resolution.resolve("Presenter", 'say "Any questions?"')
    assert ws.recent_events[-1].broadcast == ()
    assert "Any questions?" not in obs._make_observation("Far")


def test_broadcast_needs_the_run_option():
    ws = _state(_world())
    SpatialEventResolution(ws).resolve("Presenter", 'say "Hello."')
    assert ws.recent_events[-1].broadcast == ()
    assert "heard" not in SpatialMakeObservation(ws)._make_observation("Far")


def test_event_line_carries_the_broadcast_field():
    world = _world()
    ws = _state(world)
    SpatialEventResolution(ws, broadcast_speech=True).resolve(
        "Presenter", 'say "Welcome."'
    )
    event = SimulationRunner._event_to_dict(ws.recent_events[-1])
    assert event["broadcast"] == ["hall"]
    # Ordinary speech keeps the plain event shape.
    assert "broadcast" not in SimulationRunner._event_to_dict(
        dataclasses.replace(ws.recent_events[-1], broadcast=())
    )


def test_a_visible_podium_is_described_and_can_be_walked_to():
    world = _world()
    ws = _state(world)
    on = SpatialMakeObservation(ws, broadcast_speech=True)
    line = (
        "The podium is nearby: a microphone; anything said at the podium is "
        "heard through loudspeakers throughout the hall."
    )
    assert line in on._make_observation("Near")
    assert "podium" not in on._make_observation("Far")  # out of vision radius
    assert "podium" not in on._make_observation("Lobby")  # behind the wall
    # Event-mode observations list it among the perceived events.
    events = SpatialMakeObservation(ws, broadcast_speech=True, event_bandwidth=3)
    assert line in events._make_observation("Near")
    # Not shown when broadcasting is off for the run.
    assert "podium" not in SpatialMakeObservation(ws)._make_observation("Near")
    # A custom description replaces the default.
    custom = _world(description="the speaker's lectern with a microphone.")
    ws = _state(custom)
    assert (
        "The podium is nearby: the speaker's lectern with a microphone."
        in SpatialMakeObservation(ws, broadcast_speech=True)._make_observation("Near")
    )

    assert "podium" in ws.zones.all_targets()
    assert ws.zones.resolve_target("podium") == [(1, 1), (2, 1)]
    ws.agents["Presenter"].position = (6, 3)
    SpatialEventResolution(ws, tiles_per_turn=10).resolve("Presenter", "go to podium")
    assert ws.agents["Presenter"].position in {(1, 1), (2, 1)}
