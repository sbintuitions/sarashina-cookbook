"""Extract a run's dialogue as JSONL, one record per conversation, in a
``conversations`` format. Run from the repo root:

    uv run python scripts/extract_dialogue.py <run_id> -o out.jsonl [options]

Each record has ``turns`` ({step, time, name, text}); group mode adds a
``group`` field. Two ways to split the talk into conversations:

Proximity mode (the default). Utterances are read in step order. An
utterance joins an existing conversation if

    every other person who spoke in it during the last --max-gap steps is
    within the run's speech_radius of the speaker (with line of sight) at the
    time of the utterance;

otherwise it starts a new conversation. If several conversations qualify,
it joins the one the speaker last spoke in, else the most recently active.
So if A-B and B-C are close but A-C are not, A and C never share a
conversation; a conversation silent for more than --max-gap steps is over.

--llm-split: people standing together may still be having separate
conversations, which distance alone can't tell. With this flag, each
proximity conversation with three or more speakers is sent to an LLM, which
labels every line with a conversation number; the conversation is then split
by those labels. The LLM can only split, never merge, so the earshot rule
above still holds. If its answer is unusable (after retries), the
conversation is kept as is. The endpoint comes from [llm] in --config
(default config.toml); --model, --max-tokens and --reasoning-effort override
llm.chat_model, llm.max_tokens and llm.reasoning_effort (a thinking model
needs a large budget, or a lower effort, or its answer gets cut off).
Answers are cached in --cache-dir by model and prompt, so re-runs give the
same output.

Group mode (--group / --groups). Each user-defined group becomes one
dialogue: everything its members say, in step order, regardless of distance.
--split-gap N also splits a group's dialogue after N silent steps.

    --group NAME=A,B,C    repeatable
    --groups FILE.toml    [groups] table: NAME = ["A", "B", ...]

Common options: --from-step / --to-step (inclusive), --root (storage root,
default data).
"""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import re
import sys
import tomllib
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass, field
from pathlib import Path

from sarashina_ss.config import LLMConfig, StorageConfig, load_config
from sarashina_ss.llm.factory import create_model
from sarashina_ss.llm.llm_json import ask_json
from sarashina_ss.storage.backend import Storage
from sarashina_ss.world.grid import TileGrid
from sarashina_ss.world.perception import distance
from sarashina_ss.world.schema import WorldDefinition

_QUOTED_RE = re.compile(r'^.*?:\s*"(?P<text>.*)"\s*$', re.DOTALL)


@dataclass
class Utterance:
    step: int
    time: str
    name: str
    text: str
    # everyone within speech_radius (and line of sight) of the speaker
    near: set[str] = field(default_factory=set)


@dataclass
class Conversation:
    utterances: list[Utterance] = field(default_factory=list)
    group: str | None = None


def extract_utterances(
    events: list[dict], world: WorldDefinition | None, speech_radius: float
) -> list[Utterance]:
    grid = TileGrid(world) if world else None
    out = []
    for line in events:
        if line.get("type") != "step":
            continue
        positions = {n: tuple(p) for n, p in line.get("positions", {}).items()}
        for event in line.get("events", []):
            if event.get("kind") != "say":
                continue
            m = _QUOTED_RE.match(event.get("text", ""))
            if not m:
                continue
            speaker = event.get("agent", "")
            origin = tuple(event.get("position") or positions.get(speaker, (0, 0)))
            near = {
                other
                for other, pos in positions.items()
                if other != speaker
                and distance(origin, pos) <= speech_radius
                and (grid is None or grid.has_line_of_sight(origin, pos))
            }
            out.append(
                Utterance(
                    step=int(line.get("step", event.get("step", 0))),
                    time=line.get("time", ""),
                    name=speaker,
                    text=m.group("text").strip(),
                    near=near,
                )
            )
    return out


def segment_proximity(utterances: list[Utterance], max_gap: int) -> list[Conversation]:
    conversations: list[Conversation] = []
    for u in utterances:
        candidates = []
        for conv in conversations:
            recent = [r for r in conv.utterances if u.step - r.step <= max_gap]
            if recent and all(r.name == u.name or r.name in u.near for r in recent):
                candidates.append(conv)
        mine = [c for c in candidates if any(r.name == u.name for r in c.utterances)]
        pool = mine or candidates
        if pool:
            conv = max(pool, key=lambda c: c.utterances[-1].step)
        else:
            conv = Conversation()
            conversations.append(conv)
        conv.utterances.append(u)
    return conversations


_SPLIT_PROMPT = """\
The lines below were spoken in a simulation by people standing close enough
to hear each other. Several separate conversations may be going on at the
same time among them. Decide which lines belong to the same conversation:
who is talking to whom, who is answering whom, and when someone turns to a
new partner. A line nobody responds to may be a conversation of its own.

{lines}

Answer with only JSON: {{"conversations": [...]}}, a list of exactly {n}
integers, one per line in the order above, where lines of the same
conversation share the same integer."""


def _llm_labels(model, max_tokens: int, conv: Conversation) -> list[int] | None:
    lines = "\n".join(
        f"{i + 1}. [step {u.step}] {u.name}: {u.text}"
        for i, u in enumerate(conv.utterances)
    )
    n = len(conv.utterances)

    def parse(data) -> list[int]:
        labels = data["conversations"] if isinstance(data, dict) else data
        if len(labels) != n or not all(isinstance(x, int) for x in labels):
            raise ValueError("wrong labels")
        return labels

    return ask_json(model, _SPLIT_PROMPT.format(lines=lines, n=n), parse, max_tokens)


class LLMSplitter:
    """Splits conversations by LLM labels, caching answers on disk."""

    def __init__(self, config: LLMConfig, cache_dir: Path, jobs: int):
        self.model = create_model(config)
        self.name = config.chat_model
        self.max_tokens = config.max_tokens
        self.cache_dir = cache_dir
        self.jobs = jobs

    def _labels(self, conv: Conversation) -> list[int] | None:
        key = json.dumps(
            [self.name, [(u.step, u.name, u.text) for u in conv.utterances]],
            ensure_ascii=False,
        )
        path = self.cache_dir / (hashlib.sha256(key.encode()).hexdigest() + ".json")
        if path.exists():
            return json.loads(path.read_text())
        labels = _llm_labels(self.model, self.max_tokens, conv)
        if labels is None:
            steps = f"{conv.utterances[0].step}-{conv.utterances[-1].step}"
            print(f"warning: no usable LLM answer for steps {steps}", file=sys.stderr)
            return None
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(json.dumps(labels))
        return labels

    def split(self, convs: list[Conversation]) -> list[Conversation]:
        todo = [c for c in convs if len({u.name for u in c.utterances}) >= 3]
        print(f"asking {self.name} to split {len(todo)} conversations", file=sys.stderr)
        with ThreadPoolExecutor(self.jobs) as pool:
            answers = dict(zip(map(id, todo), pool.map(self._labels, todo)))
        out = []
        for c in convs:
            labels = answers.get(id(c))
            if labels is None:
                out.append(c)
                continue
            parts: dict[int, Conversation] = {}
            for u, label in zip(c.utterances, labels):
                parts.setdefault(label, Conversation()).utterances.append(u)
            out.extend(parts.values())
        out.sort(key=lambda c: c.utterances[0].step)
        return out


def segment_groups(
    utterances: list[Utterance], groups: dict[str, list[str]], split_gap: int
) -> list[Conversation]:
    out = []
    for name, members in groups.items():
        convs: list[Conversation] = []
        for u in utterances:
            if u.name not in members:
                continue
            if not convs or (
                split_gap > 0 and u.step - convs[-1].utterances[-1].step > split_gap
            ):
                convs.append(Conversation(group=name))
            convs[-1].utterances.append(u)
        if not convs:
            print(f"note: group {name!r} said nothing", file=sys.stderr)
        out.extend(convs)
    return out


def load_groups(args, names: set[str]) -> dict[str, list[str]] | None:
    if args.groups and args.group:
        raise ValueError("give only one of --groups, --group")
    if args.groups:
        data = tomllib.loads(Path(args.groups).read_text(encoding="utf-8"))
        groups = data.get("groups")
        if not isinstance(groups, dict) or not groups:
            raise ValueError(f"{args.groups}: needs a non-empty [groups] table")
    elif args.group:
        groups = {}
        for spec in args.group:
            name, sep, listed = spec.partition("=")
            if not sep or not name.strip():
                raise ValueError(f"--group {spec!r}: expected NAME=A,B,C")
            groups[name.strip()] = [m.strip() for m in listed.split(",") if m.strip()]
    else:
        return None
    for name, members in groups.items():
        if not isinstance(members, list) or not all(
            isinstance(m, str) for m in members
        ):
            raise ValueError(f"group {name!r}: expected a list of names")
        unknown = [m for m in members if m not in names]
        if unknown:
            raise ValueError(f"group {name!r}: not in the run: {', '.join(unknown)}")
    return groups


def main(argv: list[str] | None = None) -> int:
    p = argparse.ArgumentParser(
        description=__doc__.split("\n\n")[0],
        formatter_class=argparse.RawDescriptionHelpFormatter,
        epilog="See the top of this script for details.",
    )
    p.add_argument("run_id")
    p.add_argument("-o", "--output", help="write here instead of stdout")
    p.add_argument("--root", default="data", help="storage root (default: data)")
    p.add_argument("--from-step", type=int, default=0)
    p.add_argument("--to-step", type=int, default=None)
    p.add_argument(
        "--max-gap",
        type=int,
        default=20,
        help="proximity mode: steps a conversation stays open (default: 20)",
    )
    p.add_argument(
        "--llm-split",
        action="store_true",
        help="proximity mode: let an LLM split conversations of 3+ speakers",
    )
    p.add_argument("--model", help="LLM for --llm-split (default: llm.chat_model)")
    p.add_argument(
        "--max-tokens",
        type=int,
        help="token budget per --llm-split call, thinking included "
        "(default: llm.max_tokens)",
    )
    p.add_argument(
        "--reasoning-effort",
        help="reasoning_effort sent with --llm-split calls, e.g. low "
        "(default: llm.reasoning_effort)",
    )
    p.add_argument("--config", help="config with the [llm] endpoint (config.toml)")
    p.add_argument(
        "--cache-dir",
        default=os.path.join(
            os.environ.get("XDG_CACHE_HOME", os.path.expanduser("~/.cache")),
            "sarashina-ss",
            "llm-split",
        ),
        help="where --llm-split answers are cached (default: %(default)s)",
    )
    p.add_argument("--jobs", type=int, default=8, help="parallel LLM calls (8)")
    p.add_argument("--group", action="append", help="NAME=A,B,C (repeatable)")
    p.add_argument("--groups", help="TOML file with a [groups] table")
    p.add_argument(
        "--split-gap",
        type=int,
        default=0,
        help="group mode: split after N silent steps (default: never)",
    )
    args = p.parse_args(argv)

    root = Path(args.root)
    if not (root / "runs" / args.run_id / "meta.json").exists():
        print(f"error: run {args.run_id!r} not found in {root}/runs", file=sys.stderr)
        return 2
    storage = Storage(StorageConfig(root=root))
    try:
        meta = storage.get_run(args.run_id)
        names = {p.name for p in storage.get_run_personas(args.run_id)}
        groups = load_groups(args, names)
        if groups is not None and args.llm_split:
            raise ValueError("--llm-split works in proximity mode only")
        splitter = None
        if args.llm_split:
            llm = load_config(args.config).llm
            update = {
                "chat_model": args.model,
                "max_tokens": args.max_tokens,
                "reasoning_effort": args.reasoning_effort,
            }
            llm = llm.model_copy(
                update={k: v for k, v in update.items() if v is not None}
            )
            splitter = LLMSplitter(llm, Path(args.cache_dir), args.jobs)
        try:
            world = storage.get_run_world(args.run_id)
        except KeyError:
            world = None
            print("note: world not found; ignoring walls", file=sys.stderr)
    except (OSError, ValueError, KeyError, tomllib.TOMLDecodeError) as e:
        print(f"error: {e}", file=sys.stderr)
        return 2

    radius = meta.config_snapshot.get("simulation", {}).get("speech_radius", 6)
    utterances = extract_utterances(storage.read_events(args.run_id), world, radius)

    # Segment the whole run first, then apply the step range.
    if groups is not None:
        convs = segment_groups(utterances, groups, args.split_gap)
    else:
        convs = segment_proximity(utterances, args.max_gap)
        if splitter is not None:
            convs = splitter.split(convs)
    kept = []
    for c in convs:
        us = [
            u
            for u in c.utterances
            if u.step >= args.from_step
            and (args.to_step is None or u.step <= args.to_step)
        ]
        if us:
            kept.append(Conversation(us, c.group))

    lines = []
    for cid, c in enumerate(kept):
        rec = {
            "run_id": args.run_id,
            "conversation_id": cid,
            "start_step": c.utterances[0].step,
            "end_step": c.utterances[-1].step,
            "participants": list(dict.fromkeys(u.name for u in c.utterances)),
            "turns": [
                {"step": u.step, "time": u.time, "name": u.name, "text": u.text}
                for u in c.utterances
            ],
        }
        if c.group is not None:
            rec = {"group": c.group, **rec}
        lines.append(json.dumps(rec, ensure_ascii=False) + "\n")
    text = "".join(lines)
    n = sum(len(c.utterances) for c in kept)
    if args.output:
        Path(args.output).write_text(text, encoding="utf-8")
        print(
            f"wrote {len(kept)} conversations ({n} utterances) to {args.output}",
            file=sys.stderr,
        )
    else:
        sys.stdout.write(text)
    return 0


if __name__ == "__main__":
    sys.exit(main())
