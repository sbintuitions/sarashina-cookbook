"""LLM and embedder clients for an OpenAI-compatible endpoint."""

from __future__ import annotations

import hashlib
import logging
import sys
import time
from collections.abc import Callable, Collection, Mapping, Sequence

import numpy as np
from concordia.language_model import language_model
from openai import APIConnectionError, APIStatusError, OpenAI

from sarashina_ss.config import LLMConfig
from sarashina_ss.llm import activity

logger = logging.getLogger(__name__)

_RETRIES = 3
_RETRY_BACKOFF_SECONDS = 2.0
_EMBED_RETRIES = 5
# Embedding inputs are cut to this many characters (memories are short; a
# degenerate generation must not reach the embedder), and halved on a
# "context length" 400 until they fit.
_EMBED_MAX_CHARS = 4000
_EMBED_MIN_CHARS = 100


class _DegenerateOutput(Exception):
    """A truncated generation that is a repetition loop (``㎾㎾㎾...``)."""


def _is_degenerate(text: str, window: int = 200) -> bool:
    """Whether the tail of ``text`` is a repetition loop: a long window with
    very few distinct characters."""
    tail = text[-window:]
    return len(tail) >= window and len(set(tail)) <= 4


def _strip_degenerate_tail(text: str, window: int = 200) -> str:
    """``text`` without its trailing repetition loop."""
    if not _is_degenerate(text, window):
        return text
    loop_chars = set(text[-window:])
    end = len(text)
    while end > 0 and text[end - 1] in loop_chars:
        end -= 1
    return text[:end].rstrip()


def _is_context_length_error(e: Exception) -> bool:
    return (
        isinstance(e, APIStatusError)
        and e.status_code == 400
        and "context length" in str(e).lower()
    )


def _is_transient(e: Exception) -> bool:
    """429 (rate limit) or 5xx or connection errors are worth retrying."""
    if isinstance(e, APIConnectionError | _DegenerateOutput):
        return True
    if isinstance(e, APIStatusError):
        return e.status_code == 429 or e.status_code >= 500
    return False


def _retry_after(e: Exception) -> float | None:
    """Retry-After hint (seconds) from a rate-limit response, if any."""
    response = getattr(e, "response", None)
    if response is None:
        return None
    try:
        value = response.headers.get("retry-after")
        return float(value) if value is not None else None
    except ValueError, TypeError, AttributeError:
        return None


def _with_retries[T](
    call: Callable[[], T], what: str, attempts: int, track: activity.Call
) -> T:
    """``call()`` retried on transient errors with a growing backoff (or the
    server's Retry-After hint)."""
    last_error: Exception | None = None
    for attempt in range(attempts):
        try:
            return call()
        except Exception as e:  # noqa: BLE001 - filtered below
            last_error = e
            if not _is_transient(e) or attempt == attempts - 1:
                break
            wait = _RETRY_BACKOFF_SECONDS * (attempt + 1)
            if retry_after := _retry_after(e):
                wait = max(wait, retry_after)
            logger.warning(
                "%s failed (%s); retry %d/%d in %.0fs",
                what,
                e,
                attempt + 1,
                attempts,
                wait,
            )
            track.note = f"retry {attempt + 2}/{attempts} after {type(e).__name__}"
            time.sleep(wait)
    raise language_model.InvalidResponseError(
        f"{what} failed after {attempts} attempts: {last_error}"
    )


_PLUMBING_MODULES = frozenset(
    {
        __name__,
        "sarashina_ss.llm.llm_json",
        "concordia.document.interactive_document",
    }
)


def _caller() -> str:
    """``module:Class.method`` of the first frame outside the LLM plumbing;
    says which component made a call (in log messages)."""
    frame = sys._getframe(1)
    while frame is not None:
        module = frame.f_globals.get("__name__", "?")
        if module not in _PLUMBING_MODULES:
            return f"{module}:{frame.f_code.co_qualname}"
        frame = frame.f_back
    return "unknown"


class OpenAICompatibleModel(language_model.LanguageModel):
    """Concordia LanguageModel backed by an OpenAI-compatible endpoint."""

    def __init__(self, config: LLMConfig):
        self._config = config
        self._client = OpenAI(
            base_url=config.base_url,
            api_key=config.api_key,
            timeout=config.timeout,
        )

    def _chat(
        self,
        prompt: str,
        *,
        max_tokens: int,
        terminators: Collection[str] = (),
        system: str | None = None,
    ) -> str:
        messages = [{"role": "user", "content": prompt}]
        if system:
            messages.insert(0, {"role": "system", "content": system})
        caller = _caller()
        kwargs: dict = {}
        if self._config.reasoning_effort:
            # Not in every server's schema; sent in the body.
            kwargs["extra_body"] = {"reasoning_effort": self._config.reasoning_effort}

        degenerate_fallback = ""

        def call() -> str:
            nonlocal degenerate_fallback
            response = self._client.chat.completions.create(
                model=self._config.chat_model,
                messages=messages,
                max_tokens=max_tokens,
                stop=list(terminators) or None,
                **kwargs,
            )
            choice = response.choices[0]
            content = choice.message.content or ""
            if choice.finish_reason == "length":
                logger.warning(
                    "llm response truncated at max_tokens=%d (caller=%s, ...%s)",
                    max_tokens,
                    caller,
                    content[-80:],
                )
                if _is_degenerate(content):
                    # A repetition loop: resampling usually avoids it.
                    degenerate_fallback = _strip_degenerate_tail(content)
                    raise _DegenerateOutput(
                        f"degenerate repetition (...{content[-20:]!r})"
                    )
            return content

        with activity.tracker.track("chat") as track:
            try:
                return _with_retries(call, f"llm request ({caller})", _RETRIES, track)
            except language_model.InvalidResponseError:
                if not degenerate_fallback:
                    raise
                # Every attempt looped: use what came before the loop rather
                # than the garbage (or crashing the run).
                logger.warning(
                    "llm output stayed degenerate (caller=%s); using the part "
                    "before the loop (%d chars)",
                    caller,
                    len(degenerate_fallback),
                )
                return degenerate_fallback

    def sample_text(
        self,
        prompt: str,
        *,
        max_tokens: int | None = None,
        terminators: Collection[str] = (),
        system: str | None = None,
        **_unused,
    ) -> str:
        # Concordia also passes temperature/top_p/seed/timeout; the server's
        # defaults are used instead.
        return self._chat(
            prompt,
            max_tokens=int(max_tokens or self._config.max_tokens),
            terminators=terminators,
            system=system,
        )

    def sample_choice(
        self,
        prompt: str,
        responses: Sequence[str],
        *,
        seed: int | None = None,
    ) -> tuple[int, str, Mapping[str, object]]:
        options = "\n".join(f"{i + 1}. {r}" for i, r in enumerate(responses))
        choice_prompt = (
            f"{prompt}\n\nRespond with ONLY the exact text of one option:\n"
            f"{options}\n\nAnswer:"
        )
        answer = (
            self._chat(choice_prompt, max_tokens=256, terminators=("\n",))
            .strip()
            .strip('"')
            .strip(".")
        )
        normalized = answer.lower()
        for i, r in enumerate(responses):
            if normalized == r.lower():
                return i, r, {}
        for i, r in enumerate(responses):
            if normalized.startswith(r.lower()) or r.lower() in normalized:
                return i, r, {}
        if answer.isdigit() and 1 <= int(answer) <= len(responses):
            idx = int(answer) - 1
            return idx, responses[idx], {}
        raise language_model.InvalidResponseError(
            f"Choice {answer!r} not in {list(responses)!r}"
        )


class SystemPromptModel(language_model.LanguageModel):
    """Sends ``system`` as the system message of every ``sample_text``.

    Only ``OpenAICompatibleModel`` has system messages; other models (test
    doubles, Concordia's mocks) get it prepended to the prompt instead.
    """

    def __init__(self, model: language_model.LanguageModel, system: str):
        self._model = model
        self._system = system

    def sample_text(self, prompt: str, **kwargs) -> str:
        if isinstance(self._model, OpenAICompatibleModel):
            return self._model.sample_text(prompt, system=self._system, **kwargs)
        return self._model.sample_text(f"{self._system}\n\n{prompt}", **kwargs)

    def sample_choice(
        self, prompt: str, responses: Sequence[str], **kwargs
    ) -> tuple[int, str, Mapping[str, object]]:
        return self._model.sample_choice(prompt, responses, **kwargs)


class OpenAICompatibleEmbedder:
    """Callable[[str], np.ndarray] embedder over the same endpoint.

    Calling it embeds a memory (document); ``embed_query`` embeds a retrieval
    query. They differ only with ``llm.embedding_task_type``, which sends the
    matching ``task_type`` (see ``CompactMemoryBank.retrieve_associative``).
    """

    def __init__(self, config: LLMConfig):
        if not config.embedding_model:
            raise ValueError("llm.embedding_model is required")
        self._model = config.embedding_model
        self._task_type = config.embedding_task_type
        self._client = OpenAI(
            base_url=config.base_url,
            api_key=config.api_key,
            timeout=config.timeout,
        )

    def __call__(self, text: str) -> np.ndarray:
        return self._embed(text, "RETRIEVAL_DOCUMENT")

    def embed_query(self, text: str) -> np.ndarray:
        return self._embed(text, "RETRIEVAL_QUERY")

    def _embed(self, text: str, task_type: str) -> np.ndarray:
        extra_body = {"task_type": task_type} if self._task_type else None
        limit = _EMBED_MAX_CHARS

        def call() -> np.ndarray:
            nonlocal limit
            while True:
                try:
                    response = self._client.embeddings.create(
                        model=self._model, input=text[:limit], extra_body=extra_body
                    )
                    return np.asarray(response.data[0].embedding, dtype=np.float32)
                except APIStatusError as e:
                    if not _is_context_length_error(e) or limit <= _EMBED_MIN_CHARS:
                        raise
                    limit = max(limit // 2, _EMBED_MIN_CHARS)
                    logger.warning(
                        "embedding input too long; retrying with %d chars", limit
                    )

        # Embeddings come in bursts (seed memories, every observation), so
        # rate limits are common.
        with activity.tracker.track("embedding") as track:
            return _with_retries(call, "embedding request", _EMBED_RETRIES, track)


class HashEmbedder:
    """Deterministic embedder for tests/offline use.

    Retrieval quality is poor (random projection of token hashes); use a real
    embedding model for actual simulations.
    """

    def __init__(self, dim: int = 128):
        self._dim = dim

    def __call__(self, text: str) -> np.ndarray:
        vec = np.zeros(self._dim, dtype=np.float32)
        for token in text.lower().split():
            digest = hashlib.md5(token.encode()).digest()
            idx = int.from_bytes(digest[:4], "little") % self._dim
            sign = 1.0 if digest[4] % 2 == 0 else -1.0
            vec[idx] += sign
        norm = np.linalg.norm(vec)
        return vec / norm if norm > 0 else vec


def create_model(config: LLMConfig) -> language_model.LanguageModel:
    return OpenAICompatibleModel(config)


def create_embedder(config: LLMConfig):
    if config.embedding_model:
        return OpenAICompatibleEmbedder(config)
    logger.warning(
        "llm.embedding_model is not set: using the hashing embedder "
        "(poor memory retrieval)"
    )
    return HashEmbedder()
