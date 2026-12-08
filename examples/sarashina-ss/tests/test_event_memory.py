"""Generative-Agents-style event memories (``observation_memory = "event"``)."""

from __future__ import annotations

import json
from types import SimpleNamespace

from sarashina_ss.agents.components.event_memory import EventObservationToMemory
from sarashina_ss.simulation.gm_components import SpatialMakeObservation
from sarashina_ss.simulation.world_state import PublicEvent
from tests.helpers import find_key, memory_runner
from tests.test_world import _walk_world


def _observe(event_bandwidth):
    ws, _ = _walk_world()
    ws.add_agent("Alice", (1, 1))
    ws.add_agent("Bob", (4, 4))
    ws.recent_events.append(PublicEvent(0, "say", "Bob", 'Bob said: "hi"', (4, 4), "t"))
    ws.recent_events.append(
        PublicEvent(0, "use", "Bob", "Bob uses the desk.", (2, 2), "t")
    )
    obs = SpatialMakeObservation(ws, event_bandwidth=event_bandwidth)
    return obs._make_observation("Alice").splitlines()


def test_step_observation_is_unchanged():
    assert _observe(None) == [
        "// 2045-01-01 09:00:00 //",
        "Alice is in the office (tile 1, 1).",
        "Agents nearby: Bob (in the office).",
        "Objects nearby: desk.",
        'Alice heard: Bob said: "hi"',
        "Alice saw: Bob uses the desk.",
    ]


def test_event_observation_keeps_the_closest_events_and_all_speech():
    # Own whereabouts (0), then desk and Bob's use of it (both ~1.4); Bob
    # himself (4.2) is beyond the bandwidth. Speech is always heard.
    assert _observe(3) == [
        "// 2045-01-01 09:00:00 //",
        "Alice is in the office.",
        "desk is nearby.",
        "Alice saw: Bob uses the desk.",
        'Alice heard: Bob said: "hi"',
    ]
    assert "Bob is in the office." in _observe(4)


class _Memory:
    def __init__(self):
        self.added: list[str] = []

    def add(self, text):
        self.added.append(text)


def _component(retention=3):
    memory = _Memory()
    comp = EventObservationToMemory(retention=retention)
    comp.set_entity(SimpleNamespace(get_component=lambda *a, **k: memory))
    return comp, memory


def test_repeated_events_are_skipped_while_recent():
    comp, memory = _component(retention=3)
    comp.pre_observe("// t1 //\nA is here.\ndesk is nearby.")
    comp.pre_observe("// t2 //\nA is here.\ndesk is nearby.\nB waves.")
    assert memory.added == [
        "[observation] // t1 // A is here.",
        "[observation] // t1 // desk is nearby.",
        "[observation] // t2 // B waves.",
    ]
    # Two new events push "A is here." out of the window: stored again.
    comp.pre_observe("// t3 //\nC waves.\nD waves.")
    comp.pre_observe("// t4 //\nA is here.")
    assert memory.added[-1] == "[observation] // t4 // A is here."


def test_window_survives_a_checkpoint():
    comp, _ = _component()
    comp.pre_observe("// t1 //\nA is here.")
    restored, memory = _component()
    restored.set_state(json.loads(json.dumps(comp.get_state())))
    restored.pre_observe("// t2 //\nA is here.\nB waves.")
    assert memory.added == ["[observation] // t2 // B waves."]


def test_event_run_stores_one_memory_per_new_event(tmp_path, tiny_world):
    storage, runner, model, run_id = memory_runner(
        tmp_path, tiny_world, observation_memory="event"
    )
    runner.run(run_id, steps=6)
    _step, checkpoint = storage.latest_checkpoint(run_id)
    dumped = json.dumps(checkpoint)
    # The window is checkpointed, and no step summaries were stored.
    window = next(v for k, v in find_key(checkpoint, "Observation") if "Alice" in k)
    assert window["recent"]
    assert "Objects nearby:" not in dumped and "Agents nearby:" not in dumped
    # Alice stays put: her whereabouts are remembered once, not every step.
    acts = [p for p in model.prompts if "What does Alice do next?" in p]
    assert acts[-1].count("// Alice is in the office.") == 1
