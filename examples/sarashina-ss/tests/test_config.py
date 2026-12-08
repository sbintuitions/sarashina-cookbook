"""LLM settings: task profiles, token budgets, reasoning effort."""

from __future__ import annotations

import logging
from types import SimpleNamespace

import pytest

from sarashina_ss.config import TASK_MAX_TOKENS, ConfigError, load_config
from sarashina_ss.llm.factory import OpenAICompatibleModel
from tests.helpers import make_runner

FULL_LLM_CONFIG = """
[llm]
base_url = "http://example.invalid/v1"
chat_model = "big"
max_tokens = 1000
timeout = 30
reasoning_effort = "medium"

[llm.act]
max_tokens = 8000

[llm.plan_agenda]
reasoning_effort = "low"
max_tokens = 900

[llm.rating]
chat_model = "small"
max_tokens = 50
"""


def test_full_llm_settings_load_without_warnings(tmp_path, caplog):
    path = tmp_path / "config.toml"
    path.write_text(FULL_LLM_CONFIG, encoding="utf-8")
    with caplog.at_level(logging.WARNING):
        llm = load_config(path).llm
    assert "unknown config key" not in caplog.text
    assert (llm.max_tokens, llm.timeout, llm.reasoning_effort) == (1000, 30, "medium")
    # Budgets: the profile's own, else the built-in one (never [llm]'s).
    assert llm.task_max_tokens("act") == 8000
    assert llm.task_max_tokens("reflection") == TASK_MAX_TOKENS["reflection"]
    # A budget alone builds no extra model; anything else does.
    assert not llm.has_profile("act")
    assert llm.has_profile("plan_agenda") and llm.has_profile("rating")
    agenda = llm.profile_for("plan_agenda")
    assert (agenda.reasoning_effort, agenda.chat_model) == ("low", "big")
    assert llm.profile_for("rating").reasoning_effort == "medium"


def test_task_budgets_reach_the_calls(tmp_path, tiny_world):
    _storage, runner, model, run_id = make_runner(
        tmp_path, tiny_world, planned_architecture=True
    )
    runner.config.llm.act.max_tokens = 1234
    runner.config.llm.plan_agenda.max_tokens = 77
    seen: list[tuple[str, int]] = []
    original = model.sample_text

    def record(prompt, **kwargs):
        seen.append((prompt, kwargs.get("max_tokens")))
        return original(prompt, **kwargs)

    model.sample_text = record  # type: ignore[method-assign]
    runner.run(run_id, steps=2)
    assert any(m == 77 for p, m in seen if "plan for the rest of today" in p)
    assert any(m == 1234 for p, m in seen if "What does Alice do next?" in p)


def test_reasoning_effort_is_sent_in_the_request(tmp_path):
    path = tmp_path / "config.toml"
    path.write_text(FULL_LLM_CONFIG, encoding="utf-8")
    llm = load_config(path).llm
    model = OpenAICompatibleModel(llm.profile_for("plan_agenda"))
    sent = {}

    def create(**kwargs):
        sent.update(kwargs)
        message = SimpleNamespace(content="ok")
        choice = SimpleNamespace(message=message, finish_reason="stop")
        return SimpleNamespace(choices=[choice])

    model._client = SimpleNamespace(
        chat=SimpleNamespace(completions=SimpleNamespace(create=create))
    )
    assert model.sample_text("hi") == "ok"
    assert sent["extra_body"] == {"reasoning_effort": "low"}
    assert sent["max_tokens"] == 1000  # [llm] max_tokens: no budget stated


def test_embedder_sends_task_type_only_when_enabled():
    from types import SimpleNamespace

    from sarashina_ss.config import LLMConfig
    from sarashina_ss.llm.factory import OpenAICompatibleEmbedder

    def make(enabled: bool):
        emb = OpenAICompatibleEmbedder(
            LLMConfig(embedding_model="m", embedding_task_type=enabled)
        )
        calls = []

        def create(**kwargs):
            calls.append(kwargs.get("extra_body"))
            return SimpleNamespace(data=[SimpleNamespace(embedding=[1.0, 0.0])])

        emb._client = SimpleNamespace(embeddings=SimpleNamespace(create=create))
        return emb, calls

    emb, calls = make(True)
    emb("a memory")
    emb.embed_query("a query")
    assert calls == [
        {"task_type": "RETRIEVAL_DOCUMENT"},
        {"task_type": "RETRIEVAL_QUERY"},
    ]
    emb, calls = make(False)
    emb("a memory")
    emb.embed_query("a query")
    assert calls == [None, None]


def test_overrides_merge_in_order(tmp_path):
    base = tmp_path / "config.toml"
    base.write_text(
        '[llm]\nchat_model = "base"\n[simulation]\nspeech_radius = 3\n',
        encoding="utf-8",
    )
    exp = tmp_path / "exp.toml"
    exp.write_text(
        "[simulation]\nbirdseye_view = true\nspeech_radius = 4\n", encoding="utf-8"
    )
    cfg = load_config(base, [exp, "simulation.speech_radius = 5"])
    assert cfg.simulation.birdseye_view is True
    assert cfg.simulation.speech_radius == 5  # later overrides win
    assert cfg.llm.chat_model == "base"  # tables merge key by key


@pytest.mark.parametrize(
    ("override", "message"),
    [
        ("simulation.birdseye_veiw = true", "did you mean birdseye_view"),
        ("simulation.speech_radius = 0", "speech_radius"),
        ('simulation.turn_order = "random"', "turn_order"),
        ("simulation.thinking_notes = true", "thinking_summary"),  # merged check
        ("missing.toml", "missing.toml"),
    ],
)
def test_bad_overrides_are_errors(tmp_path, override, message):
    base = tmp_path / "config.toml"
    base.write_text("", encoding="utf-8")
    with pytest.raises(ConfigError, match=message):
        load_config(base, [override])
