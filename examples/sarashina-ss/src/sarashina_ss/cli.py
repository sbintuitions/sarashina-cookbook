"""sarashina-ss command line interface: ``run`` and ``serve``."""

from __future__ import annotations

import argparse
import logging
import sys
from datetime import datetime
from pathlib import Path

from sarashina_ss.config import ConfigError, load_config
from sarashina_ss.storage.backend import Storage


def _build_runner(args, config, storage):
    from sarashina_ss.simulation.runner import SimulationRunner

    if args.mock_llm:
        import numpy as np
        from concordia.testing import mock_model

        return SimulationRunner(
            storage,
            config,
            model=mock_model.MockModel(),
            embedder=lambda s: np.random.default_rng(abs(hash(s)) % (2**32)).random(64),
        )
    return SimulationRunner(storage, config)


def _run_with_status(runner, run_id: str, steps: int, start_step: int, no_status):
    """Run ``steps`` more steps of ``run_id``, printing events and progress."""
    from sarashina_ss.status import StatusReporter

    status = StatusReporter(live=False if no_status else None)

    def on_step(line):
        for event in line.get("events", []):
            status.write(f"[step {line['step']:4d}] {event['text']}")
        status.note_progress(
            f"step {line['step']}/{start_step + steps} ({line['time']})"
        )

    status.note_progress(f"step {start_step}/{start_step + steps}")
    try:
        with status:
            meta = runner.run(run_id, steps=steps, on_step=on_step)
    except KeyboardInterrupt:
        print(f"\nrun {run_id} interrupted; resume it with --resume {run_id}")
        return 130
    print(f"run {meta.run_id} finished at step {meta.step} (status={meta.status})")
    return 0


def _load_config(args):
    """The --config file with every --override applied (global ones first)."""
    overrides = [
        *(getattr(args, "override", None) or []),
        *(getattr(args, "run_override", None) or []),
    ]
    return load_config(args.config, overrides)


def cmd_run(args) -> int:
    from sarashina_ss.persona import read_personas_jsonl
    from sarashina_ss.scenario import load_scenario

    config = _load_config(args)
    storage = Storage(config.storage)

    if args.resume:
        if args.scenario or args.world or args.personas:
            print("error: --resume takes no scenario/world/personas", file=sys.stderr)
            return 2
        try:
            meta = storage.get_run(args.resume)
        except KeyError as e:
            print(f"error: {e}", file=sys.stderr)
            return 2
        runner = _build_runner(args, config, storage)
        return _run_with_status(
            runner, meta.run_id, args.steps, meta.step, args.no_status
        )

    scenario_name = None
    world, personas_file = args.world, args.personas
    premise, start_time, memo = args.premise, args.start_time, args.memo
    if args.scenario:
        scenario = load_scenario(args.scenario)
        scenario_name = scenario.name
        world = world or scenario.world
        personas_file = personas_file or scenario.personas
        premise = premise if premise is not None else scenario.premise
        start_time = start_time or scenario.start_time
        memo = memo if memo is not None else scenario.memo
    if not world or not personas_file:
        print("error: give --scenario, or --world and --personas", file=sys.stderr)
        return 2
    try:
        personas = read_personas_jsonl(personas_file)
    except (OSError, ValueError) as e:
        print(f"error: cannot read personas: {e}", file=sys.stderr)
        return 2
    if args.persona:
        known = {p.name for p in personas}
        missing = [n for n in args.persona if n not in known]
        if missing:
            print(
                f"error: unknown personas {missing} in {personas_file}", file=sys.stderr
            )
            return 2
        personas = [p for p in personas if p.name in args.persona]
    if isinstance(start_time, str):
        start_time = datetime.fromisoformat(start_time)

    runner = _build_runner(args, config, storage)
    try:
        meta = runner.create_run(
            world_name=world,
            personas=personas,
            premise=premise or "",
            start_time=start_time,
            scenario=scenario_name,
            run_id=args.run_id,
            memo=memo or "",
        )
    except (KeyError, ValueError) as e:
        print(f"error: {e}", file=sys.stderr)
        return 2
    print(
        f"created run {meta.run_id} (world={world}, "
        f"personas={', '.join(meta.persona_names)})"
    )
    return _run_with_status(runner, meta.run_id, args.steps, 0, args.no_status)


def cmd_serve(args) -> int:
    import uvicorn

    from sarashina_ss.api.server import create_app

    app = create_app(_load_config(args))
    uvicorn.run(app, host=args.host, port=args.port)
    return 0


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="sarashina-ss")
    parser.add_argument(
        "--config", default=None, help="config file (default: ./config.toml)"
    )
    parser.add_argument(
        "--override",
        action="append",
        default=None,
        metavar="TOML",
        help="settings to change on top of --config: a TOML string such as "
        "'simulation.birdseye_view = true' (anything with '=') or a TOML file "
        "(tables merge key by key); repeatable, later ones win. Checked "
        "before merging: unknown keys and bad values are errors",
    )
    parser.add_argument("-v", "--verbose", action="store_true", help="debug logs")
    sub = parser.add_subparsers(dest="command", required=True)

    p_run = sub.add_parser("run", help="run (or resume) a simulation")
    # Own dest: a subparser would otherwise replace the global --override list.
    p_run.add_argument(
        "--override",
        dest="run_override",
        action="append",
        default=None,
        metavar="TOML",
        help="same as the global --override (applied after those). A run "
        "keeps the [simulation] values it was created with, so [simulation] "
        "overrides have no effect with --resume",
    )
    src = p_run.add_argument_group("what to run")
    src.add_argument(
        "--scenario",
        type=Path,
        help="scenario TOML (world, personas file, premise, start time)",
    )
    src.add_argument("--world", help="world name (<storage root>/worlds/<name>.json)")
    src.add_argument("--personas", type=Path, help="personas JSONL file")
    src.add_argument(
        "--persona",
        action="append",
        help="use only this persona of the file (repeatable)",
    )
    src.add_argument("--premise", help="the shared situation (overrides the scenario)")
    src.add_argument("--start-time", help="ISO datetime, e.g. 2026-10-02T20:00")
    src.add_argument(
        "--memo", help="note on the intention of this run (not shown to agents)"
    )
    src.add_argument("--run-id", help="id of the new run (default: random)")
    src.add_argument("--resume", metavar="RUN_ID", help="continue an existing run")
    p_run.add_argument("--steps", type=int, default=50, help="engine steps to run")
    p_run.add_argument(
        "--no-status", action="store_true", help="no live status line on the terminal"
    )
    p_run.add_argument(
        "--mock-llm", action="store_true", help="use a mock LLM (offline smoke test)"
    )
    p_run.set_defaults(func=cmd_run)

    p_serve = sub.add_parser("serve", help="start the viewer (API + UI)")
    p_serve.add_argument("--host", default="127.0.0.1")
    p_serve.add_argument("--port", type=int, default=8731)
    p_serve.set_defaults(func=cmd_serve)

    args = parser.parse_args(argv)
    logging.basicConfig(
        level=logging.DEBUG if args.verbose else logging.WARNING,
        format="%(levelname)s %(name)s: %(message)s",
    )
    try:
        return args.func(args)
    except ConfigError as e:
        print(f"error: {e}", file=sys.stderr)
        return 2


if __name__ == "__main__":
    sys.exit(main())
