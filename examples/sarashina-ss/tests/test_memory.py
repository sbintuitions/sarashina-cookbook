"""Compact memory-bank checkpoint format."""

from __future__ import annotations

import json
from typing import ClassVar

import numpy as np

from sarashina_ss.memory import CompactMemoryBank, decode_bank_state


def _embed(text: str) -> np.ndarray:
    return np.random.default_rng(sum(map(ord, text))).random(16)


def _fill(bank, n: int = 6) -> None:
    for i in range(n):
        bank.add(f"memory number {i}")


def test_round_trip_preserves_texts_embeddings_and_retrieval():
    src = CompactMemoryBank(sentence_embedder=_embed)
    _fill(src)
    state = json.loads(json.dumps(src.get_state()))  # must be JSON-safe

    dst = CompactMemoryBank(sentence_embedder=_embed)
    dst.set_state(state)

    assert dst.retrieve_associative("memory number 3", k=3) == (
        src.retrieve_associative("memory number 3", k=3)
    )
    texts, emb = decode_bank_state(state)
    assert texts == [f"memory number {i}" for i in range(6)]
    assert emb.shape == (6, 16)
    # Duplicates stay rejected after restore.
    dst.add("memory number 2")
    assert len(dst.get_data_frame()) == 6


def test_empty_bank_round_trip():
    src = CompactMemoryBank(sentence_embedder=_embed)
    state = json.loads(json.dumps(src.get_state()))
    dst = CompactMemoryBank(sentence_embedder=_embed)
    dst.set_state(state)
    assert decode_bank_state(state)[0] == []
    assert dst.get_data_frame().empty


class _AsymmetricEmbedder:
    """Documents and queries land on different one-hot axes per keyword."""

    KEYS: ClassVar[list[str]] = ["apple", "beer", "cat"]

    def _vec(self, text: str, offset: int) -> np.ndarray:
        vec = np.zeros(2 * len(self.KEYS))
        for i, key in enumerate(self.KEYS):
            if key in text:
                vec[offset + i] = 1.0
        return vec

    def __call__(self, text: str) -> np.ndarray:
        return self._vec(text, 0) + self._vec(text, len(self.KEYS))

    def embed_query(self, text: str) -> np.ndarray:
        self.queries = getattr(self, "queries", []) + [text]
        return self._vec(text, len(self.KEYS))


def test_retrieval_embeds_queries_with_embed_query():
    embedder = _AsymmetricEmbedder()
    bank = CompactMemoryBank(sentence_embedder=embedder)
    bank.extend(["I ate an apple", "We had a beer", "The cat slept"])
    assert bank.retrieve_associative("beer please", k=1) == ["We had a beer"]
    assert embedder.queries == ["beer please"]
