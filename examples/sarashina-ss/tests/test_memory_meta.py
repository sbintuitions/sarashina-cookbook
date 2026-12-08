"""MemoryMeta: scored retrieval (relevance + importance + recency)."""

from __future__ import annotations

from types import SimpleNamespace

from sarashina_ss.agents.components.memory_meta import MemoryMeta


class _StubMemory:
    """Concordia memory stand-in: the associative order is the list order."""

    def __init__(self, texts: list[str]):
        self.texts = texts

    def get_all_memories_as_text(self):
        return list(self.texts)

    def retrieve_associative(self, query: str, limit: int):
        return self.texts[:limit]


def _meta(scores=(), last_access=(), step=10) -> MemoryMeta:
    meta = MemoryMeta(
        model=None,
        world_state=SimpleNamespace(step=step, rating_model=None),
    )
    memory = _StubMemory(["a", "b", "c", "d"])
    meta._memory = lambda: memory  # type: ignore[method-assign]
    meta._scores = list(scores)
    meta._last_access = list(last_access)
    return meta


def test_relevant_and_important_memories_come_first():
    meta = _meta(scores=[10, 10, 1, 1], last_access=[1, 1, 1, 1])
    assert {t for _, t in meta.retrieve("q", 2)} == {"a", "b"}


def test_importance_promotes_important_memories():
    meta = _meta(scores=[1, 1, 10, 1], last_access=[1, 1, 1, 1])
    assert meta.retrieve("q", 1) == [(2, "c")]


def test_recent_and_important_beats_most_relevant():
    meta = _meta(scores=[1, 1, 1, 10], last_access=[1, 1, 1, 9])
    # k=2 fetches enough associative candidates (3 per memory) to reach d.
    assert meta.retrieve("q", 2)[0] == (3, "d")


def test_recently_accessed_orders_by_last_access():
    meta = _meta(last_access=[3, 9, 5, 5])
    assert meta.recently_accessed(3) == ["c", "d", "b"]
    assert meta.recently_accessed(0) == []


def test_retrieval_refreshes_last_access():
    meta = _meta(scores=[1, 1, 10, 1], last_access=[1, 1, 1, 1])
    meta.retrieve("q", 1)
    assert meta._last_access == [1, 1, 10, 1]


def test_exclude_skips_memories_and_unrated_ones_default():
    meta = _meta()  # nothing rated yet: must not fail
    texts = [t for _, t in meta.retrieve("q", 4, exclude={"a", "c"})]
    assert set(texts) == {"b", "d"}


def test_new_memories_start_tracked_at_the_current_step():
    meta = _meta(last_access=[1, 1], step=7)
    assert meta.texts() == ["a", "b", "c", "d"]
    assert meta._last_access == [1, 1, 7, 7]
