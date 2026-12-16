"""
Incremental deanonymization for streamed LLM output.

LLM responses arrive in arbitrary chunks, so a replacement such as
``[EMAIL_1]`` — or, in FULL mode, a synthetic value such as
``"Maria Lopez"`` — can be split across two or more chunks.
:class:`StreamDeanonymizer` holds back only the shortest tail of the buffer
that could still grow into a known replacement, restores everything before
it, and releases the rest on :meth:`flush`.

Unlike a placeholder-shaped regex, this works for every value in the vault
(placeholders *and* synthetic replacements) and never holds back text that
cannot become a replacement — e.g. an ordinary ``[`` in Markdown.
"""
from __future__ import annotations

import json
from typing import TYPE_CHECKING, Callable, Optional, Union

if TYPE_CHECKING:
    from .session import Session
    from .vault import Vault


def json_string_escape(value: str) -> str:
    """Escape *value* for insertion inside an existing JSON string literal."""
    return json.dumps(value, ensure_ascii=False)[1:-1]


class StreamDeanonymizer:
    """
    Restore vault replacements in a stream of text fragments.

    Usage::

        restorer = StreamDeanonymizer(session)
        for fragment in llm_stream:
            out = restorer.feed(fragment)
            if out:
                print(out, end="")
        print(restorer.flush())

    Parameters
    ----------
    source:
        A :class:`~prompt_sanitizer.session.Session` or
        :class:`~prompt_sanitizer.vault.Vault` holding the mapping.
    transform:
        Optional function applied to each original value before insertion
        (use :func:`json_string_escape` for streamed tool-call arguments).
    """

    def __init__(
        self,
        source: Union["Session", "Vault"],
        transform: Optional[Callable[[str], str]] = None,
    ) -> None:
        self._vault: Vault = getattr(source, "vault", source)  # Session exposes .vault
        self._transform = transform
        self._buffer = ""

    def feed(self, fragment: str) -> str:
        """Add *fragment*; return the text that is now safe to emit (may be ``""``)."""
        if not fragment:
            return ""
        self._buffer += fragment
        hold = self._held_suffix_length(self._buffer)
        ready, self._buffer = self._buffer[: len(self._buffer) - hold], self._buffer[len(self._buffer) - hold:]
        return self._vault.restore(ready, self._transform) if ready else ""

    def flush(self) -> str:
        """Return all remaining buffered text, restored. Call once at end of stream."""
        ready, self._buffer = self._buffer, ""
        return self._vault.restore(ready, self._transform) if ready else ""

    @property
    def pending(self) -> str:
        """Text currently held back (not yet emitted)."""
        return self._buffer

    def _held_suffix_length(self, buf: str) -> int:
        """Length of the longest suffix of *buf* that is a proper prefix of a replacement."""
        hold = 0
        for replacement in self._vault.replacements():
            if len(replacement) < 2:
                continue
            first = replacement[0]
            # A suffix longer than len(replacement) - 1 cannot be a *proper* prefix.
            idx = buf.find(first, max(0, len(buf) - len(replacement) + 1))
            while idx != -1:
                if replacement.startswith(buf[idx:]):
                    hold = max(hold, len(buf) - idx)
                    break  # earliest match is the longest suffix for this replacement
                idx = buf.find(first, idx + 1)
        return hold
