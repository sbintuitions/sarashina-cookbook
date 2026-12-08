"""The viewer API and the command line."""

from __future__ import annotations

import json
from pathlib import Path

from fastapi.testclient import TestClient

from sarashina_ss.api.server import create_app
from sarashina_ss.cli import main
from sarashina_ss.config import load_config
from sarashina_ss.scenario import load_scenario
from sarashina_ss.storage.backend import Storage
from tests.helpers import BOB, make_runner


def _client(storage, runner) -> TestClient:
    return TestClient(create_app(runner.config))


def test_api_serves_runs_events_and_agent_state(tmp_path, tiny_world):
    answers = [json.dumps({"action": "go to lounge", "thinking": "let's move"})]
    storage, runner, _model, run_id = make_runner(
        tmp_path,
        tiny_world,
        answers,
        planned_architecture=True,
        thinking_summary=True,
    )
    runner.run(run_id, steps=4)
    client = _client(storage, runner)

    (run,) = client.get("/api/runs").json()["runs"]
    assert run["run_id"] == run_id and run["status"] == "finished"
    assert run["step"] == 4 and run["persona_names"] == ["Alice"]
    assert run["sprites"] == {}  # Alice names no sprite
    assert client.get(f"/api/runs/{run_id}/world").json()["name"] == "tiny"
    (persona,) = client.get(f"/api/runs/{run_id}/personas").json()["personas"]
    assert persona["name"] == "Alice" and "group" not in persona
    events = client.get(f"/api/runs/{run_id}/events").json()["events"]
    assert [e["step"] for e in events] == [1, 2, 3, 4]
    assert events[0]["thoughts"] == {"Alice": "let's move"}

    plan = client.get(f"/api/runs/{run_id}/agents/Alice/plan").json()
    assert plan["checkpoint_step"] == 4 and "write report" in plan["plan"]["agenda"]
    reflection = client.get(f"/api/runs/{run_id}/agents/Alice/reflection").json()
    assert reflection["reflection"] is None  # reflection is off
    steps = client.get(f"/api/runs/{run_id}/agents/Alice/io").json()["steps"]
    assert steps
    calls = client.get(f"/api/runs/{run_id}/agents/Alice/io?step={steps[0]}").json()
    assert calls["calls"][0]["prompt"]

    assert client.get("/api/runs/nope").status_code == 404


def test_websocket_sends_history_then_new_lines(tmp_path, tiny_world):
    storage, runner, _model, run_id = make_runner(tmp_path, tiny_world)
    runner.run(run_id, steps=2)
    client = _client(storage, runner)
    with client.websocket_connect(f"/ws/runs/{run_id}?from_step=2") as ws:
        assert ws.receive_json()["type"] == "meta"
        assert ws.receive_json()["type"] == "world"
        assert ws.receive_json()["step"] == 2
        # A run continued by another process shows up through the tail.
        runner.run(run_id, steps=1)
        line = ws.receive_json()
        while line["type"] != "step":
            line = ws.receive_json()
        assert line["step"] == 3


def test_reflection_endpoint_resolves_evidence(tmp_path, tiny_world):
    storage, runner, _model, run_id = make_runner(
        tmp_path,
        tiny_world,
        agent_reflection=True,
        reflection_check_interval_steps=1,
        reflection_importance_threshold=10,
    )
    runner.run(run_id, steps=6)
    view = (
        _client(storage, runner)
        .get(f"/api/runs/{run_id}/agents/Alice/reflection")
        .json()["reflection"]
    )
    assert view["reflection_count"] >= 1
    assert all(e["text"] for i in view["insights"] for e in i["evidence"])


def test_cli_runs_and_resumes_the_shipped_scenario(tmp_path, capsys):
    config = tmp_path / "config.toml"
    root = tmp_path / "data"
    (root / "worlds").mkdir(parents=True)
    (root / "worlds" / "Izakaya.json").write_text(
        Path("data/worlds/Izakaya.json").read_text(encoding="utf-8"), encoding="utf-8"
    )
    config.write_text(f'[storage]\nroot = "{root}"\n', encoding="utf-8")
    scenario = load_scenario("data/izakaya.toml")
    assert len(scenario.load_personas()) == 10
    person = scenario.load_personas()[0].name

    args = ["--config", str(config), "run", "--scenario", "data/izakaya.toml"]
    assert main([*args, "--persona", person, "--steps", "3", "--mock-llm"]) == 0
    out = capsys.readouterr().out
    run_id = out.split("created run ")[1].split()[0]
    assert (
        main(
            [
                "--config",
                str(config),
                "run",
                "--resume",
                run_id,
                "--steps",
                "2",
                "--mock-llm",
            ]
        )
        == 0
    )
    from sarashina_ss.storage.backend import Storage

    meta = Storage(load_config(config).storage).get_run(run_id)
    assert meta.step == 5 and meta.premise == scenario.premise
    assert meta.persona_names == [person] and meta.scenario == "izakaya"


def test_cli_rejects_unknown_personas(tmp_path, capsys, tiny_world):
    storage, _runner, _model, _run_id = make_runner(tmp_path, tiny_world)
    personas = tmp_path / "p.jsonl"
    personas.write_text(BOB.model_dump_json() + "\n", encoding="utf-8")
    config = tmp_path / "config.toml"
    config.write_text(f'[storage]\nroot = "{storage.root}"\n', encoding="utf-8")
    code = main(
        [
            "--config",
            str(config),
            "run",
            "--world",
            "tiny",
            "--personas",
            str(personas),
            "--persona",
            "Zed",
            "--mock-llm",
        ]
    )
    assert code == 2 and "unknown personas" in capsys.readouterr().err


def test_shipped_personas_name_known_sprites():
    catalogue = Path("frontend/src/render/characters.ts").read_text(encoding="utf-8")
    known = {
        json.loads(line.strip().rstrip(","))["id"]
        for line in catalogue.splitlines()
        if line.strip().startswith('{"id"')
    }
    scenario = load_scenario("data/izakaya.toml")
    personas = [
        json.loads(line)
        for line in scenario.personas.read_text(encoding="utf-8").splitlines()
    ]
    assert len(known) > 50
    assert all(p.get("sprite") in known for p in personas)


def test_run_keeps_its_world_when_the_library_world_goes(tmp_path, tiny_world):
    storage, runner, _model, run_id = make_runner(tmp_path, tiny_world)
    runner.run(run_id, steps=1)
    (storage.root / "worlds" / "tiny.json").unlink()  # renamed or deleted

    client = _client(storage, runner)
    assert client.get(f"/api/runs/{run_id}/world").json()["name"] == "tiny"
    with client.websocket_connect(f"/ws/runs/{run_id}") as ws:
        assert ws.receive_json()["type"] == "meta"
        assert ws.receive_json()["type"] == "world"
    runner.run(run_id, steps=1)  # resume reads the snapshot too
    assert storage.get_run(run_id).step == 2


def test_missing_world_is_reported_to_the_viewer(tmp_path, tiny_world):
    storage, runner, _model, run_id = make_runner(tmp_path, tiny_world)
    (storage.run_dir(run_id) / "world.json").unlink()  # a run from before
    (storage.root / "worlds" / "tiny.json").unlink()

    client = _client(storage, runner)
    assert client.get(f"/api/runs/{run_id}/world").status_code == 404
    with client.websocket_connect(f"/ws/runs/{run_id}") as ws:
        assert ws.receive_json()["type"] == "meta"
        msg = ws.receive_json()
        assert msg["type"] == "error" and "tiny" in msg["message"]


def test_delete_run(tmp_path, tiny_world):
    storage, runner, _model, run_id = make_runner(tmp_path, tiny_world)
    runner.run(run_id, steps=1)
    client = _client(storage, runner)
    assert client.delete("/api/runs/nope").status_code == 404
    assert client.delete(f"/api/runs/{run_id}").status_code == 204
    assert client.get("/api/runs").json()["runs"] == []
    assert not storage.run_dir(run_id).exists()


def test_cli_override_reaches_the_run(tmp_path, capsys, tiny_world):
    storage, _runner, _model, _run_id = make_runner(tmp_path, tiny_world)
    personas = tmp_path / "p.jsonl"
    personas.write_text(BOB.model_dump_json() + "\n", encoding="utf-8")
    config = tmp_path / "config.toml"
    config.write_text(f'[storage]\nroot = "{storage.root}"\n', encoding="utf-8")
    common = ["--config", str(config)]
    run = ["run", "--world", "tiny", "--personas", str(personas), "--steps", "1"]
    code = main(
        [
            *common,
            "--override",
            "simulation.birdseye_view = true",
            *run,
            "--override",
            'simulation.turn_order = "shuffled"',
            "--mock-llm",
        ]
    )
    assert code == 0
    run_id = capsys.readouterr().out.split("created run ")[1].split()[0]
    sim = (
        Storage(load_config(config).storage)
        .get_run(run_id)
        .config_snapshot["simulation"]
    )
    assert sim["birdseye_view"] is True and sim["turn_order"] == "shuffled"

    assert main([*common, *run, "--override", "simulation.nope = 1"]) == 2
    assert "unknown key simulation.nope" in capsys.readouterr().err
