"""Compact checkpoint format for Concordia's associative memory banks.

Concordia's ``AssociativeMemoryBank.get_state`` serializes the whole pandas
DataFrame with ``to_json``, writing every embedding float as decimal text
(~20 bytes each) while holding the bank lock. ``CompactMemoryBank`` keeps the
same DataFrame, retrieval and hashing, and only changes the checkpoint
encoding: texts as a JSON list and embeddings as one base64 float32 matrix
(~5 bytes per float). Always decode a bank state through
``decode_bank_state``. Retrieval queries are embedded with the embedder's
``embed_query`` when it has one (asymmetric query/document embeddings).
"""

from __future__ import annotations

from collections.abc import Sequence
from types import SimpleNamespace
from typing import Any

import numpy as np
import pandas as pd
import pybase64
from concordia.associative_memory import basic_associative_memory
from concordia.typing import entity_component

FORMAT = "f32-v1"


def encode_bank(texts: list[str], embeddings: list[Any]) -> dict[str, Any]:
    matrix = (
        np.asarray(embeddings, dtype=np.float32)
        if len(embeddings)
        else np.zeros((0, 0), dtype=np.float32)
    )
    return {
        "format": FORMAT,
        "texts": texts,
        "shape": list(matrix.shape),
        "embeddings": pybase64.b64encode(matrix.tobytes()).decode("ascii"),
    }


def decode_bank_state(bank_state: dict) -> tuple[list[str], np.ndarray]:
    """(texts, embeddings[n, dim]) from a bank state."""
    payload = bank_state["memory_bank"]
    if not (isinstance(payload, dict) and payload.get("format") == FORMAT):
        raise ValueError("unknown memory bank format")
    shape = tuple(payload["shape"])
    matrix = np.frombuffer(
        pybase64.b64decode(payload["embeddings"]), dtype=np.float32
    ).reshape(shape)
    return list(payload["texts"]), matrix


def find_bank_state(node: Any) -> dict | None:
    """The memory bank state nested somewhere in an entity's checkpoint."""
    if isinstance(node, dict):
        if "memory_bank" in node and "stored_hashes" in node:
            return node
        for value in node.values():
            found = find_bank_state(value)
            if found is not None:
                return found
    return None


class CompactMemoryBank(basic_associative_memory.AssociativeMemoryBank):
    """AssociativeMemoryBank with a fast, compact checkpoint encoding."""

    def get_state(self) -> entity_component.ComponentState:
        with self._memory_bank_lock:
            self._flush_pending()
            texts = self._memory_bank["text"].tolist()
            embeddings = self._memory_bank["embedding"].tolist()
            hashes = list(self._stored_hashes)
        # Encoding happens outside the lock so agent threads aren't blocked.
        return {"stored_hashes": hashes, "memory_bank": encode_bank(texts, embeddings)}

    def retrieve_associative(self, query: str, k: int = 1) -> Sequence[str]:
        embed_query = getattr(self._embedder, "embed_query", None)
        if embed_query is None:
            return super().retrieve_associative(query, k)
        if k <= 0:
            raise ValueError("Limit must be positive.")
        return self._pd_to_text(self._get_top_k_cosine(embed_query(query), k))

    def set_state(self, state: entity_component.ComponentState) -> None:
        texts, matrix = decode_bank_state(state)
        frame = pd.DataFrame({"text": texts, "embedding": list(matrix)})
        with self._memory_bank_lock:
            self._stored_hashes = set(state["stored_hashes"])
            self._memory_bank = frame
            self._pending_memories.clear()


# Concordia's generic Simulation builds banks via
# ``associative_memory.AssociativeMemoryBank``; this stand-in module object is
# swapped in for that name (see sarashina_ss.simulation.runner).
associative_memory_shim = SimpleNamespace(AssociativeMemoryBank=CompactMemoryBank)
