"""Prompts of the thinking summary (``[simulation] thinking_summary``).

Every text the thinking summary adds to an action decision lives here:

* ``REASONING_SYSTEM_PROMPT`` guides how the model reasons before it answers.
* ``SUMMARY_SYSTEM_PROMPT`` says what the carried-over thinking should be;
  its length limit is ``[simulation] thinking_summary_words``. When the limit
  leaves room (``PASSING_THOUGHTS_MIN_WORDS``), ``PASSING_THOUGHTS`` is
  appended.

Both form the system message of the decision call (``system_prompt``); the
user message is the usual decision prompt, with the previous thinking under
``CONTEXT_LABEL`` and ``RESPONSE_FORMAT`` after the call to action.

With ``[simulation] thinking_notes``, ``notes_response_format`` replaces
``RESPONSE_FORMAT`` (the answer may also add a note) and ``notes_context`` is
the block that shows the kept notes in every decision prompt.
"""

from __future__ import annotations

REASONING_SYSTEM_PROMPT = """\
You are {name}. Before you answer, think it through the way {name} would in \
the moment: in the first person, about what you notice, what you feel, what \
you want and what you remember, not about the instructions or the answer \
format."""

SUMMARY_SYSTEM_PROMPT = """\
After you decide, write down your current thinking: a short first-person \
inner monologue (at most {max_words} words) of what is on your mind now, what \
you intend and what is still unresolved. It is all you will remember of this \
moment's thoughts at your next decision, so rewrite it as a whole from your \
previous thinking."""

# Appended to SUMMARY_SYSTEM_PROMPT when the limit is at least
# PASSING_THOUGHTS_MIN_WORDS: the extra room keeps some of the stray thoughts
# behind the decision, closer to what reasoning tokens hold than a tidy
# summary is.
PASSING_THOUGHTS_MIN_WORDS = 120
PASSING_THOUGHTS = """\
If there is room, also keep some of the passing thoughts you had on the way \
to this decision, as they came to you: side remarks, associations, memories \
or doubts that crossed your mind, even ones that did not change what you \
did."""

# Heading of the previous thinking in the decision prompt.
CONTEXT_LABEL = "\nYour current thinking"

# Appended after the call to action (which asks for a bare action line).
RESPONSE_FORMAT = """\
Instead of the bare line, answer with a JSON object and nothing else:
{"action": "<the action, exactly in one of the formats above>", \
"thinking": "<your current thinking>"}"""


# thinking_notes: notes the agent writes for itself, kept across decisions in
# a sliding window (only the latest ``queue_length``). A null note costs
# nothing, so most answers add none.
NOTES_RESPONSE_FORMAT = """\
Instead of the bare line, answer with a JSON object and nothing else:
{{"action": "<the action, exactly in one of the formats above>", \
"thinking": "<your current thinking>", "note": null}}
Important: "note" is how you remember things for a long time. Unlike your \
thinking, a note stays with you over many decisions. Write a short note (a \
sentence or two) when you have learned something or when you have a new \
relationship with someone that you want to remember (who they are and what \
they are to you). Write notes only occasionally, and leave it null when \
there is nothing new worth keeping. You keep only your latest {queue_length} \
notes: the oldest is forgotten when a new one is written."""

NOTES_LABEL = "\nYour notes (oldest to newest)"


def notes_response_format(queue_length: int) -> str:
    """The answer format of decisions with ``thinking_notes``."""
    return NOTES_RESPONSE_FORMAT.format(queue_length=queue_length)


def notes_context(notes: list[tuple[str, str]]) -> str:
    """The notes block of a decision prompt, from ``(when, text)`` pairs
    (``when`` is a time like ``"14:05"``, or empty); empty without notes."""
    if not notes:
        return ""
    return f"{NOTES_LABEL}:\n" + "".join(
        f"- [{when}] {text}\n" if when else f"- {text}\n" for when, text in notes
    )


def summary_prompt(max_words: int) -> str:
    """``SUMMARY_SYSTEM_PROMPT`` for a limit of ``max_words`` words."""
    prompt = SUMMARY_SYSTEM_PROMPT.format(max_words=max_words)
    if max_words >= PASSING_THOUGHTS_MIN_WORDS:
        prompt += " " + PASSING_THOUGHTS
    return prompt


def system_prompt(name: str, max_words: int) -> str:
    """The system message of ``name``'s action decisions, with a summary of
    at most ``max_words`` words."""
    return (
        REASONING_SYSTEM_PROMPT.format(name=name) + "\n\n" + summary_prompt(max_words)
    )
