"""Configuration.

Loaded from a TOML file (``config.toml`` in the working directory by
default, see ``config.example.toml``), then the ``--override`` TOML files or
strings (see ``read_override``), then a few environment variable overrides
(prefix ``SARASHINA_SS_``).
"""

from __future__ import annotations

import difflib
import json
import logging
import os
import tomllib
from collections.abc import Sequence
from pathlib import Path
from typing import Annotated, Literal

from pydantic import (
    BaseModel,
    Field,
    TypeAdapter,
    ValidationError,
    model_validator,
)

logger = logging.getLogger(__name__)

DEFAULT_CONFIG_PATH = Path("config.toml")

# Built-in token budget of each LLM task (a ceiling on every call of the
# task: reasoning models spend it thinking, so too low a value truncates the
# answer). Override with the task profile's ``max_tokens``, e.g.
# [llm.act] max_tokens = 8000.
#   act:         an agent's action decision.
#   rating:      importance rating (one JSON array per batch of memories); a
#                truncated rating falls back to the default score.
#   reflection:  questions and insights (truncated insights are dropped).
#   plan_agenda / plan_hour: the daily plan; a truncated plan is used as is.
TASK_MAX_TOKENS = {
    "act": 2200,
    "rating": 300,
    "reflection": 2000,
    "plan_agenda": 600,
    "plan_hour": 400,
}
LLMTask = Literal["act", "rating", "reflection", "plan_agenda", "plan_hour"]


class LLMProfile(BaseModel):
    """Optional per-task overrides of the base [llm] settings, e.g. a
    cheaper model for the importance rating:

        [llm.rating]
        chat_model = "small-fast-model"

    Unset fields inherit the base value, except ``max_tokens``.
    """

    base_url: str | None = None
    api_key: str | None = None
    chat_model: str | None = None
    reasoning_effort: str | None = None
    # Token budget of this task's calls, replacing the built-in limit in
    # TASK_MAX_TOKENS; never inherited from [llm]. A profile that sets only
    # this keeps using the agent model.
    max_tokens: int | None = Field(default=None, ge=1)


class LLMConfig(BaseModel):
    """An OpenAI-compatible endpoint (``/v1/chat/completions`` and
    ``/v1/embeddings``)."""

    base_url: str = "http://localhost:8000/v1"
    api_key: str = "EMPTY"
    chat_model: str = "gpt-4o-mini"
    # Embedding model served by the same endpoint. Unset = a deterministic
    # hashing embedder (no API calls, poor memory retrieval; for tests and
    # demos only).
    embedding_model: str | None = None
    # Send ``task_type`` with embedding requests: "RETRIEVAL_DOCUMENT" for
    # stored memories, "RETRIEVAL_QUERY" for retrieval queries. Required by
    # api.sarashina.ai; other OpenAI-compatible servers may reject the field.
    embedding_task_type: bool = False
    # How much the model may think before answering, sent as the request's
    # ``reasoning_effort`` (e.g. "low", "medium", "high"; which values work
    # depends on the server and model). Unset = not sent.
    reasoning_effort: str | None = None
    # Completion budget of calls that state none (Concordia's own
    # components); the tasks below have their own budgets.
    max_tokens: int = Field(4096, ge=1)
    # Seconds before an HTTP request to the endpoint gives up.
    timeout: float = Field(120.0, gt=0)
    # Task profiles, layered on the base settings above.
    act: LLMProfile = Field(default_factory=LLMProfile)
    plan_agenda: LLMProfile = Field(default_factory=LLMProfile)
    plan_hour: LLMProfile = Field(default_factory=LLMProfile)
    rating: LLMProfile = Field(default_factory=LLMProfile)
    reflection: LLMProfile = Field(default_factory=LLMProfile)

    def profile_for(self, task: LLMTask) -> LLMConfig:
        """Base settings with the task's overrides applied."""
        data = self.model_dump(exclude=set(TASK_MAX_TOKENS))
        data.update(
            getattr(self, task).model_dump(exclude_none=True, exclude={"max_tokens"})
        )
        return LLMConfig(**data)

    def has_profile(self, task: LLMTask) -> bool:
        """Whether [llm.<task>] changes the model or its requests (else the
        task uses the agent model; ``max_tokens`` alone doesn't count)."""
        profile = getattr(self, task)
        return bool(profile.model_dump(exclude_none=True, exclude={"max_tokens"}))

    def task_max_tokens(self, task: LLMTask) -> int:
        """Token budget of ``task``: its profile's ``max_tokens``, else the
        built-in limit."""
        return getattr(self, task).max_tokens or TASK_MAX_TOKENS[task]


class StorageConfig(BaseModel):
    # Root directory of worlds and runs; absolute or relative to the working
    # directory. Layout:
    #   <root>/worlds/<name>.json
    #   <root>/runs/<run_id>/{meta.json,config.toml,personas.jsonl,
    #                         events.jsonl,run.db,agent_io.db}
    root: Path = Path("data")


class SimulationConfig(BaseModel):
    """Simulation settings. A run stores the values it was created with
    (``config_snapshot``) and always resumes with those, never with the
    current config."""

    seconds_per_step: int = Field(10, ge=1)
    vision_radius: int = Field(8, ge=1)
    speech_radius: int = Field(6, ge=1)
    # Speech made on a world's `broadcast_zones` tile (a microphone, a podium)
    # is heard everywhere in the zone's areas, on top of speech_radius. No
    # effect in worlds without zones.
    broadcast_speech: bool = True
    # Show every agent's tile position (and distance) at each decision,
    # with a note that speech reaches only speech_radius tiles. Off: agents
    # know only what they perceive within vision_radius.
    birdseye_view: bool = False
    # Tiles an agent walks per one of its turns while a path is in progress.
    tiles_per_turn: int = Field(1, ge=1)
    # Turn order of the game master:
    #   fixed:    round-robin in persona order.
    #   shuffled: every persona acts once per round, in an order reshuffled
    #             each round from turn_order_seed (reproducible on resume).
    turn_order: Literal["fixed", "shuffled"] = "fixed"
    turn_order_seed: int = 0
    # Save a full checkpoint (agent memories included) every N steps.
    checkpoint_interval: int = Field(20, ge=1)
    # Generative-Agents-style daily plan. Off: one LLM decision per action.
    # On: a daily agenda (+ hourly breakdown) is shown at every decision.
    planned_architecture: bool = False
    # planned_architecture only: also break each simulated hour into steps.
    plan_decompose_hourly: bool = True
    # planned_architecture only: show the run's premise (the shared
    # situation) in the daily agenda prompt, and nowhere else.
    plan_premise: bool = True
    # Generative-Agents-style reflection (importance-triggered insights
    # written back to memory), with the original's counts: 3 questions, 5
    # insights per question, 30 evidence memories.
    agent_reflection: bool = False
    # Accumulated 1-10 importance ratings (since the last reflection) that
    # trigger a reflection (150 is the Generative Agents default).
    reflection_importance_threshold: int = Field(150, ge=1)
    # How many of the latest insights are always shown at each decision
    # (0 = none: insights then surface only through memory_retrieval).
    reflection_shown_insights: int = Field(5, ge=0)
    # Rate the importance of new memories (and consider reflecting) every N
    # engine steps.
    reflection_check_interval_steps: int = Field(30, ge=1)
    # How many of the latest memories the agent sees as "recent
    # observations" at each decision. Lower it (e.g. 10-20) together with
    # memory_retrieval so older memories reach the agent by relevance.
    observation_history_length: int = Field(100, ge=1)
    # What one observation memory is:
    #   step:  everything perceived in a step, as one memory.
    #   event: Generative-Agents-style, one memory per perceived event: the
    #          event_bandwidth closest seen ones plus everything heard; an
    #          event is not stored again while it is among the latest
    #          event_retention stored.
    observation_memory: Literal["step", "event"] = "step"
    event_retention: int = Field(5, ge=1)
    event_bandwidth: int = Field(3, ge=1)
    # Generative-Agents-style retrieval at decision time: the agent also sees
    # the memories most relevant to its latest observations, scored by
    # relevance + importance + recency (equal weights, as in the paper).
    # Also lets the daily plan draw on memories.
    memory_retrieval: bool = False
    memory_retrieval_k: int = Field(8, ge=1)
    # Each decision also writes a short first-person summary of the agent's
    # thinking, which replaces the previous one and is shown at the next
    # decision.
    thinking_summary: bool = False
    # The most words of that summary (stated in the prompt, not enforced).
    thinking_summary_words: int = Field(160, ge=20, le=1000)
    # thinking_summary only: each decision may also write a note (what the
    # agent learned, wants to keep in mind for long, or a new relationship).
    # Notes are shown at every decision; only the latest note_queue_length
    # are kept (a sliding window, the oldest forgotten first).
    thinking_notes: bool = False
    note_queue_length: int = Field(10, ge=1)
    # Record every agent's LLM prompt/response per decision in
    # runs/<id>/agent_io.db (shown in the UI; can grow large).
    log_agent_io: bool = True

    @model_validator(mode="after")
    def _notes_need_summary(self) -> SimulationConfig:
        if self.thinking_notes and not self.thinking_summary:
            raise ValueError("thinking_notes requires thinking_summary")
        return self


class Config(BaseModel):
    llm: LLMConfig = Field(default_factory=LLMConfig)
    storage: StorageConfig = Field(default_factory=StorageConfig)
    simulation: SimulationConfig = Field(default_factory=SimulationConfig)


_ENV_OVERRIDES = {
    "SARASHINA_SS_LLM_API_KEY": ("llm", "api_key"),
    "SARASHINA_SS_LLM_BASE_URL": ("llm", "base_url"),
    "SARASHINA_SS_LLM_CHAT_MODEL": ("llm", "chat_model"),
    "SARASHINA_SS_LLM_EMBEDDING_MODEL": ("llm", "embedding_model"),
    "SARASHINA_SS_STORAGE_ROOT": ("storage", "root"),
}


def unknown_config_keys(data: dict, model: type[BaseModel] = Config) -> list[str]:
    """Dotted names of keys in ``data`` that ``model`` has no field for, each
    with a close field name as a hint. Pydantic ignores them silently, so a
    typo in config.toml would otherwise pass unnoticed."""
    fields = model.model_fields
    found: list[str] = []
    for key, value in data.items():
        if key not in fields:
            hint = difflib.get_close_matches(key, fields, n=1)
            found.append(key + (f" (did you mean {hint[0]}?)" if hint else ""))
        elif isinstance(value, dict):
            sub = fields[key].annotation
            if isinstance(sub, type) and issubclass(sub, BaseModel):
                found += [f"{key}.{k}" for k in unknown_config_keys(value, sub)]
    return found


class ConfigError(ValueError):
    """A config override that cannot be applied."""


def _value_errors(data: dict, model: type[BaseModel], prefix: str = "") -> list[str]:
    """Type/range errors of each value in ``data`` (known keys only), checked
    field by field: a partial override cannot pass the models' cross-field
    checks on its own; those run on the merged config."""
    errors: list[str] = []
    for key, value in data.items():
        field = model.model_fields.get(key)
        if field is None:
            continue
        sub = field.annotation
        if (
            isinstance(sub, type)
            and issubclass(sub, BaseModel)
            and isinstance(value, dict)
        ):
            errors += _value_errors(value, sub, f"{prefix}{key}.")
            continue
        kind = field.annotation
        if field.metadata:  # constraints such as ge=1
            kind = Annotated[kind, *field.metadata]
        try:
            TypeAdapter(kind).validate_python(value)
        except ValidationError as e:
            errors.append(f"{prefix}{key}: {e.errors()[0]['msg']}")
    return errors


def _is_inline_override(source: str | Path) -> bool:
    """A TOML string such as ``simulation.birdseye_view = true`` rather than
    a file path (a key/value pair always has ``=``, a file name hardly
    ever)."""
    return isinstance(source, str) and "=" in source


def read_override(source: str | Path) -> dict:
    """An override's table, validated on its own before any merge: every key
    must be a config key (no typos) and every value must fit its field.
    ``source`` is a TOML file or an inline TOML string (dotted keys, e.g.
    ``simulation.turn_order = "shuffled"``). Raises ConfigError listing every
    problem."""
    inline = _is_inline_override(source)
    label = f"config override {source!r}" if inline else f"config override {source}"
    try:
        if inline:
            data = tomllib.loads(str(source))
        else:
            with open(source, "rb") as f:
                data = tomllib.load(f)
    except (OSError, tomllib.TOMLDecodeError) as e:
        raise ConfigError(f"{label}: {e}") from e
    problems = [
        f"unknown key {key}" for key in unknown_config_keys(data)
    ] + _value_errors(data, Config)
    if problems:
        raise ConfigError(f"{label} is invalid:\n  " + "\n  ".join(problems))
    return data


def merge_config_data(base: dict, override: dict) -> dict:
    """``override`` on top of ``base``: tables merge key by key, any other
    value (arrays included) replaces the base value."""
    merged = dict(base)
    for key, value in override.items():
        if isinstance(value, dict) and isinstance(merged.get(key), dict):
            merged[key] = merge_config_data(merged[key], value)
        else:
            merged[key] = value
    return merged


def load_config(
    path: str | Path | None = None, overrides: Sequence[str | Path] = ()
) -> Config:
    """Load the TOML config (``config.toml`` if present when ``path`` is
    None), then each override in order (see ``read_override``; later ones
    win), then the environment variable overrides."""
    data: dict = {}
    config_path = Path(path) if path is not None else DEFAULT_CONFIG_PATH
    if path is not None or config_path.exists():
        with open(config_path, "rb") as f:
            data = tomllib.load(f)
        for key in unknown_config_keys(data):
            logger.warning("%s: unknown config key %s (ignored)", config_path, key)
    for override in overrides:
        data = merge_config_data(data, read_override(override))
    try:
        cfg = Config.model_validate(data)
    except ValidationError as e:
        if not overrides:
            raise
        names = ", ".join(str(o) for o in overrides)
        raise ConfigError(f"config with overrides {names} is invalid:\n{e}") from e
    for env_var, (section, field_name) in _ENV_OVERRIDES.items():
        value = os.environ.get(env_var)
        if value is not None:
            setattr(getattr(cfg, section), field_name, value)
    cfg.storage.root = Path(cfg.storage.root)
    return cfg


def snapshot_config(config: Config) -> dict:
    """Effective config with secrets redacted."""

    def redact(node):
        if isinstance(node, dict):
            return {
                k: "<redacted>" if k == "api_key" and v else redact(v)
                for k, v in node.items()
            }
        return node

    return redact(config.model_dump(mode="json"))


def dump_toml(data: dict) -> str:
    """Minimal TOML writer for config snapshots (nested tables of scalars).

    ``None`` values are omitted (TOML has no null); they mean "unset".
    """

    def scalar(v) -> str:
        if isinstance(v, bool):
            return "true" if v else "false"
        if isinstance(v, int | float):
            return repr(v)
        if isinstance(v, list):
            return "[" + ", ".join(scalar(x) for x in v) + "]"
        return json.dumps(str(v), ensure_ascii=False)  # JSON strings are valid TOML

    lines: list[str] = []

    def emit(table: dict, path: tuple[str, ...]) -> None:
        scalars = {k: v for k, v in table.items() if v is not None}
        plain = {k: v for k, v in scalars.items() if not isinstance(v, dict)}
        if path and plain:
            lines.append(f"[{'.'.join(path)}]")
        for k, v in plain.items():
            lines.append(f"{k} = {scalar(v)}")
        if plain:
            lines.append("")
        for k, v in scalars.items():
            if isinstance(v, dict):
                emit(v, (*path, k))

    emit(data, ())
    return "\n".join(lines).rstrip() + "\n"
