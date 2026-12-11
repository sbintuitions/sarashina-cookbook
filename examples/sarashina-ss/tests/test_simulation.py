"""End-to-end tests of the simulation stack with a scripted LLM."""

from __future__ import annotations

import json

import numpy as np
import pytest
from concordia.typing import entity as entity_lib

from sarashina_ss.config import SimulationConfig
from sarashina_ss.simulation.gm_components import NextActingShuffled
from sarashina_ss.simulation.runner import SimulationRunner
from sarashina_ss.storage.models import RunStatus
from tests.helpers import (
    ALICE,
    BOB,
    ScriptedModel,
    find_key,
    make_runner,
    memory_runner,
)

TWO = [ALICE, BOB]
SCRIPT = ["go to lounge", "wait", 'say "hello there"', "wait"]


def _checkpoint_state(storage, run_id, key, agent="Alice"):
    _step, checkpoint = storage.latest_checkpoint(run_id)
    return next(v for k, v in find_key(checkpoint, key) if agent in k)


def test_run_completes_and_logs_events(tmp_path, tiny_world):
    storage, runner, _model, run_id = make_runner(tmp_path, tiny_world, SCRIPT, TWO)
    lines: list[dict] = []
    meta = runner.run(run_id, steps=6, on_step=lines.append)

    assert meta.status == RunStatus.FINISHED
    assert meta.step == 6
    log = storage.read_events(run_id)
    assert log == lines and len(log) == 6
    # Every step line carries the full positions and statuses for replay.
    assert all({"Alice", "Bob"} <= set(line["positions"]) for line in log)
    assert all({"Alice", "Bob"} <= set(line["statuses"]) for line in log)
    kinds = {e["kind"] for line in log for e in line["events"]}
    assert {"move", "say"} <= kinds
    # Positions change as agents walk; the clock advances per step.
    assert len({tuple(line["positions"]["Alice"]) for line in log}) > 1
    assert log[0]["time"] == "2045-01-01T09:00:10"
    # The run directory holds its config and persona snapshots.
    run_dir = storage.run_dir(run_id)
    assert (run_dir / "config.toml").exists()
    assert [p.name for p in storage.get_run_personas(run_id)] == ["Alice", "Bob"]


def test_checkpoints_and_resume(tmp_path, tiny_world):
    storage, runner, _model, run_id = make_runner(tmp_path, tiny_world, SCRIPT, TWO)
    runner.run(run_id, steps=4)
    assert storage.latest_checkpoint(run_id)[0] == 4
    meta = runner.run(run_id, steps=3)
    assert meta.status == RunStatus.FINISHED and meta.step == 7
    assert [line["step"] for line in storage.read_events(run_id)] == list(range(1, 8))


def test_resume_with_another_embedding_dim_fails_kindly(tmp_path, tiny_world):
    storage, runner, _model, run_id = make_runner(tmp_path, tiny_world)
    runner.run(run_id, steps=4)
    bad = SimulationRunner(
        storage,
        runner.config,
        model=ScriptedModel(["wait"]),
        embedder=lambda t: np.ones(32, dtype=np.float32),
    )
    events = len(storage.read_events(run_id))
    with pytest.raises(ValueError, match="64-dim.*32-dim"):
        bad.run(run_id, steps=1)
    assert len(storage.read_events(run_id)) == events


def test_settings_come_from_the_run_snapshot(tmp_path, tiny_world):
    _storage, runner, model, run_id = make_runner(tmp_path, tiny_world)
    # Changing the current config does not change an existing run.
    runner.config.simulation.planned_architecture = True
    runner.config.simulation.thinking_summary = True
    runner.run(run_id, steps=3)
    assert not any("plan for the rest of today" in p for p in model.prompts)
    assert not any("Your current thinking" in p for p in model.acts())


def test_agent_io_recorded_per_action(tmp_path, tiny_world):
    storage, runner, _model, run_id = make_runner(tmp_path, tiny_world, SCRIPT, TWO)
    lines: list[dict] = []
    runner.run(run_id, steps=4, on_step=lines.append)
    io_log = storage.open_agent_io(run_id, create=False)
    try:
        recorded = [c for ln in lines for c in io_log.read(ln["step"], ln["acting"])]
        assert recorded and all(c["response"] for c in recorded)
    finally:
        io_log.close()

    storage, runner, _model, run_id = make_runner(
        tmp_path / "off", tiny_world, log_agent_io=False
    )
    runner.run(run_id, steps=2)
    assert storage.open_agent_io(run_id, create=False) is None


def test_start_time_defaults_to_the_worlds(tmp_path, tiny_world):
    _storage, runner, _model, _run_id = make_runner(tmp_path, tiny_world)
    meta = runner.create_run(tiny_world.name, [ALICE])
    assert meta.start_time == tiny_world.default_start_time


def test_daily_plan(tmp_path, tiny_world):
    storage, runner, model, run_id = make_runner(
        tmp_path, tiny_world, planned_architecture=True, seconds_per_step=1800
    )
    runner.run(run_id, steps=5)  # 9:30 .. 11:30 sim time
    agendas = [p for p in model.prompts if "plan for the rest of today" in p]
    hours = [p for p in model.prompts if "Roughly break down what" in p]
    assert len(agendas) == 1 and len(hours) >= 2
    # The premise is shown in the agenda prompt only.
    assert "A quiet day." in agendas[0]
    assert not any("A quiet day." in p for p in model.acts())
    assert any("Today's plan" in p for p in model.acts())
    plan = _checkpoint_state(storage, run_id, "__daily_plan__")
    assert "write report" in plan["agenda"]


def test_no_plan_calls_without_the_plan(tmp_path, tiny_world):
    _storage, runner, model, run_id = make_runner(tmp_path, tiny_world)
    runner.run(run_id, steps=4)
    assert not any("plan for the rest of today" in p for p in model.prompts)
    assert not any("likely poignancy" in p for p in model.prompts)


def test_reflection_writes_insights_with_evidence(tmp_path, tiny_world):
    storage, runner, model, run_id = memory_runner(
        tmp_path, tiny_world, agent_reflection=True
    )
    runner.run(run_id, steps=6)
    assert any("salient high-level" in p for p in model.prompts)
    assert any("Alice values quiet focus." in p for p in model.acts())
    state = _checkpoint_state(storage, run_id, "__reflection__")
    insights = state["insights"]
    assert insights and all(i["evidence"] and i["depth"] >= 1 for i in insights)
    # The out-of-range citation (99) is dropped.
    assert all(n < 99 for i in insights for n in i["evidence"])
    meta_state = _checkpoint_state(storage, run_id, "__memory_meta__")
    assert state["counted"] == len(meta_state["scores"]) > 0
    _step, checkpoint = storage.latest_checkpoint(run_id)
    assert "[reflection] Alice should talk to Bob." in json.dumps(checkpoint)


def test_shown_insights_zero_keeps_insights_out_of_the_prompt(tmp_path, tiny_world):
    _storage, runner, model, run_id = memory_runner(
        tmp_path, tiny_world, agent_reflection=True, reflection_shown_insights=0
    )
    runner.run(run_id, steps=6)
    assert any("high-level insights" in p for p in model.prompts)
    assert not any("Your reflections" in p for p in model.acts())


def test_memory_retrieval(tmp_path, tiny_world):
    _storage, runner, model, run_id = memory_runner(
        tmp_path,
        tiny_world,
        memory_retrieval=True,
        observation_history_length=2,
        planned_architecture=True,
    )
    runner.run(run_id, steps=8)
    assert any("Relevant memories" in p for p in model.acts())
    assert not any("Your reflections" in p for p in model.acts())
    # Seed memories are rated; the persona description is not a memory.
    rated = [p.split("Events:")[1] for p in model.prompts if "likely poignancy" in p]
    assert any("Alice likes quiet places." in e for e in rated)
    assert not any(ALICE.identity_summary() in e for e in rated)
    agendas = [p for p in model.prompts if "plan for the rest of today" in p]
    assert "Memories that may matter for today's plan" in agendas[0]


def test_thinking_summary_is_carried_to_the_next_decision(tmp_path, tiny_world):
    answers = [
        json.dumps({"action": "wait", "thinking": f"thought number {i}"})
        for i in range(10)
    ]
    storage, runner, model, run_id = make_runner(
        tmp_path, tiny_world, answers, thinking_summary=True
    )
    runner.run(run_id, steps=3)
    acts = model.acts()
    # The system prompt reaches the test double prepended to the prompt.
    assert acts[0].startswith("You are Alice.")
    assert "Your current thinking" not in acts[0]
    assert "Your current thinking:\nthought number 0" in acts[1]
    log = storage.read_events(run_id)
    assert log[0]["thoughts"] == {"Alice": "thought number 0"}
    # The note is checkpointed and restored on resume.
    runner.run(run_id, steps=1)
    assert "thought number 2" in model.acts()[-1]


def test_thinking_notes_are_kept_in_a_sliding_window(tmp_path, tiny_world):
    notes = ["met Bob", None, "Bob likes tea", "met Bob", "null", "promised Bob a walk"]
    answers = [
        json.dumps({"action": "wait", "thinking": f"thought {i}", "note": n})
        for i, n in enumerate(notes)
    ] + [json.dumps({"action": "wait", "thinking": "later"})] * 4
    storage, runner, model, run_id = make_runner(
        tmp_path,
        tiny_world,
        answers,
        thinking_summary=True,
        thinking_notes=True,
        note_queue_length=2,
    )
    runner.run(run_id, steps=3)
    acts = model.acts()
    assert "only your latest 2 notes" in acts[0]
    assert "Your notes" not in acts[0]
    assert "] met Bob\n" in acts[1]
    log = storage.read_events(run_id)
    assert [n["text"] for n in log[0]["notes"]["Alice"]] == ["met Bob"]
    assert "notes" not in log[1]  # a null note changes nothing
    assert [n["text"] for n in log[2]["notes"]["Alice"]] == ["met Bob", "Bob likes tea"]
    # Resumed from the checkpoint; a repeated note and "null" add nothing,
    # and the oldest note is forgotten past the queue length.
    runner.run(run_id, steps=3)
    log = storage.read_events(run_id)
    assert "notes" not in log[3] and "notes" not in log[4]
    assert [n["text"] for n in log[5]["notes"]["Alice"]] == [
        "Bob likes tea",
        "promised Bob a walk",
    ]
    assert "] Bob likes tea\n" in model.acts()[-1]


def test_thinking_notes_need_the_summary():
    with pytest.raises(ValueError, match="thinking_summary"):
        SimulationConfig(thinking_notes=True)


def test_shuffled_turn_order_is_reproducible():
    names = ["A", "B", "C", "D", "E"]
    spec = entity_lib.ActionSpec(
        call_to_action="",
        output_type=entity_lib.OutputType.NEXT_ACTING,
        options=tuple(names),
    )
    comp = NextActingShuffled(names, seed=7)
    picks = [comp.pre_act(spec) for _ in range(30)]
    rounds = [picks[i : i + 5] for i in range(0, 30, 5)]
    assert all(sorted(r) == names for r in rounds)
    assert len({tuple(r) for r in rounds}) > 1
    replay = NextActingShuffled(names, seed=7)
    for _ in range(12):
        replay.pre_act(spec)
    restored = NextActingShuffled(names, seed=7)
    restored.set_state(json.loads(json.dumps(replay.get_state())))
    assert [restored.pre_act(spec) for _ in range(18)] == picks[12:]


@pytest.mark.parametrize("birdseye", [False, True])
def test_birdseye_view_lists_everyone_with_the_speech_range(
    tmp_path, tiny_world, birdseye
):
    _, runner, model, run_id = make_runner(
        tmp_path,
        tiny_world,
        personas=[ALICE, BOB],
        birdseye_view=birdseye,
        speech_radius=4,
    )
    runner.run(run_id, steps=1)
    prompt = model.acts()[0]
    if not birdseye:
        assert "Everyone's location" not in prompt
        return
    assert "Everyone's location" in prompt
    assert "- Alice (you): " in prompt and "- Bob: " in prompt
    assert "tile (" not in prompt and "tiles from you" not in prompt
    assert "within 4 tiles" in prompt
