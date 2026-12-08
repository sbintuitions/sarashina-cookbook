from __future__ import annotations

import logging
from types import SimpleNamespace

from sarashina_ss.persona import PersonaProfile
from sarashina_ss.simulation.runner import SimulationRunner
from sarashina_ss.world.grid import TileGrid
from sarashina_ss.world.schema import WorldObject
from sarashina_ss.world.zones import Zones


def _persona(name: str, spawn_area: str | None) -> PersonaProfile:
    return PersonaProfile(name=name, spawn_area=spawn_area)


def _assign(world, personas):
    grid = TileGrid(world)
    return SimulationRunner._assign_spawns(
        SimpleNamespace(), Zones(world, grid), grid, personas
    )


def test_spawn_area_is_hard_preference(tiny_world):
    # World spawn (1, 1) is in the office; a lounge persona must never get it.
    tiny_world.spawns = [(1, 1)]
    personas = [_persona(f"p{i}", "lounge") for i in range(6)]
    for spawn in _assign(tiny_world, personas).values():
        assert 6 <= spawn[0] <= 8


def test_unknown_spawn_area_warns_and_falls_back(tiny_world, caplog):
    with caplog.at_level(logging.WARNING):
        spawns = _assign(tiny_world, [_persona("a", "nowhere")])
    assert spawns["a"] in tiny_world.spawns
    assert "nowhere" in caplog.text


def test_full_area_warns_and_falls_back(tiny_world, caplog):
    tiny_world.spawns = [(1, 1)]
    lounge = 3 * 6  # lounge is 3x6 walkable tiles
    personas = [_persona(f"p{i}", "lounge") for i in range(lounge + 1)]
    with caplog.at_level(logging.WARNING):
        spawns = _assign(tiny_world, personas)
    assert spawns[f"p{lounge}"] == (1, 1)
    assert "no free walkable tile" in caplog.text


def test_more_personas_than_world_spawns_use_any_walkable_tile(tiny_world):
    tiny_world.spawns = [(1, 1)]
    personas = [_persona(f"p{i}", "nowhere") for i in range(3)]
    spawns = _assign(tiny_world, personas)
    assert len(set(spawns.values())) == 3
    assert (1, 1) in spawns.values()


def test_object_spawn_area_seats_a_group_around_it(tiny_world):
    # desk at (2, 2) in the office: its tile + 8 neighbours, all office floor.
    personas = [_persona(f"p{i}", "desk") for i in range(9)]
    spawns = _assign(tiny_world, personas)
    assert sorted(spawns.values()) == sorted(
        (2 + dx, 2 + dy) for dx in (-1, 0, 1) for dy in (-1, 0, 1)
    )


def test_object_spawn_tiles_stay_in_the_objects_area(tiny_world):
    from sarashina_ss.world.zones import Zones

    # A lamp next to the door: tiles beyond the wall / in the office are out.
    tiny_world.objects.append(WorldObject(name="lamp", area="lounge", x=6, y=3))
    zones = Zones(tiny_world, TileGrid(tiny_world))
    tiles = zones.spawn_tiles("lamp")
    assert tiles and all(6 <= x <= 8 for x, _ in tiles)
    assert (5, 3) not in tiles  # the door tile is in the office rect
    assert zones.spawn_tiles("lounge") == zones.resolve_target("lounge")
    assert zones.spawn_tiles("nowhere") is None


def test_spawning_takes_free_seats_first(tiny_world):
    tiny_world.objects += [
        WorldObject(name="desk chair", area="office", x=2, y=1, icon="chair"),
        WorldObject(name="desk stool", area="office", x=1, y=2, icon="chair"),
    ]
    personas = [_persona(f"p{i}", "desk") for i in range(3)]
    spawns = _assign(tiny_world, personas)
    assert {spawns["p0"], spawns["p1"]} == {(2, 1), (1, 2)}
    assert spawns["p2"] not in {(2, 1), (1, 2)}
    # An area spawn prefers its seats too (the lounge sofa).
    assert _assign(tiny_world, [_persona("a", "lounge")])["a"] == (7, 5)
