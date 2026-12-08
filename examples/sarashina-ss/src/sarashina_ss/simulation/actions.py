"""The action space: parsing agent action text into structured actions.

Agents answer in a constrained natural-language format (see
``CALL_TO_ACTION_TEMPLATE``). The game master's resolution component parses
the text deterministically; unparseable output becomes a no-op action.
"""

from __future__ import annotations

import re
from dataclasses import dataclass
from enum import StrEnum

from sarashina_ss.world.zones import Zones

ACTION_TAG = "spatial_action"

CALL_TO_ACTION_TEMPLATE = """\
What does {name} do next? Answer in EXACTLY one of these formats, on a \
single line, with nothing else:
  go to <place>        -- start walking to one of: {targets}
  say "<message>"      -- say something out loud
  use <object>         -- interact with a nearby object
  wait                 -- stay where you are and do nothing
Examples:
  go to kitchen
  say "Good morning, how did you sleep?"
  use coffee machine
  wait
{name} decides to:"""


class ActionKind(StrEnum):
    GO = "go"
    SAY = "say"
    USE = "use"
    WAIT = "wait"
    CONTINUE = "continue"  # keep walking along an in-progress path
    UNKNOWN = "unknown"


@dataclass
class ParsedAction:
    kind: ActionKind
    target: str | None = None  # raw target text for go/use/continue
    text: str | None = None  # utterance (say) or description (unknown)
    raw: str = ""


_GO_RE = re.compile(r"\bgo(?:es)?\s+to\s+(?P<target>.+)", re.IGNORECASE)
_SAY_RE = re.compile(
    r'\bsay(?:s|ing)?\s*[::]?\s*["“](?P<text>[^"”]+)["”]', re.IGNORECASE
)
_SAY_BARE_RE = re.compile(r"\bsay\s+(?P<text>.+)", re.IGNORECASE)
_USE_RE = re.compile(r"\buse(?:s|ing)?\s+(?:the\s+)?(?P<target>[\w ]+)", re.IGNORECASE)
_WAIT_RE = re.compile(r"\b(wait|idle|stay|do nothing)\b", re.IGNORECASE)
_CONTINUE_PREFIX = "continues heading to "


def strip_name_prefix(name: str, text: str) -> str:
    """Remove a leading '<name>' or '<name>:' from an action string."""
    text = text.strip()
    for prefix in (f"{name} ", f"{name}: ", f"{name} -- "):
        if text.startswith(prefix):
            return text[len(prefix) :].strip()
    return text


def parse_action(name: str, raw: str, zones: Zones | None = None) -> ParsedAction:
    text = strip_name_prefix(name, raw).strip()
    if not text:
        return ParsedAction(ActionKind.WAIT, raw=raw)

    lowered = text.lower()
    if lowered.startswith(_CONTINUE_PREFIX):
        return ParsedAction(
            ActionKind.CONTINUE, target=text[len(_CONTINUE_PREFIX) :], raw=raw
        )

    if m := _SAY_RE.search(text):
        return ParsedAction(ActionKind.SAY, text=m.group("text").strip(), raw=raw)
    if m := _GO_RE.match(text):
        target = m.group("target").strip().strip(".")
        # Trim trailing purpose clauses: "go to the kitchen to make coffee".
        for sep in (" to ", " in order to ", " because ", " so that "):
            idx = target.lower().find(sep)
            if idx > 0 and zones is not None:
                head = target[:idx]
                if zones.resolve_target(head) is not None:
                    target = head
                    break
        return ParsedAction(ActionKind.GO, target=target, raw=raw)
    if m := _USE_RE.match(text):
        return ParsedAction(ActionKind.USE, target=m.group("target").strip(), raw=raw)
    if m := _SAY_BARE_RE.search(text):
        return ParsedAction(ActionKind.SAY, text=m.group("text").strip(' "'), raw=raw)
    if _WAIT_RE.search(text):
        return ParsedAction(ActionKind.WAIT, raw=raw)

    return ParsedAction(ActionKind.UNKNOWN, text=text, raw=raw)


def movement_continuation_text(name: str, destination: str) -> str:
    """Canned action text emitted while an agent walks an in-progress path."""
    return f"{name} {_CONTINUE_PREFIX}{destination}"
