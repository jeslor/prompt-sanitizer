"""
OpenAI SDK integration for prompt-sanitizer.

Wraps an ``openai.OpenAI`` or ``openai.AsyncOpenAI`` client (or any
compatible client, e.g. Azure OpenAI or OpenAI-compatible gateways) so that
every ``chat.completions.create`` call automatically:

1. Anonymizes the request: message ``content`` (strings and text parts),
   assistant ``tool_calls[].function.arguments`` and legacy
   ``function_call.arguments`` from earlier turns.
2. Restores originals in the response: message ``content`` and the
   arguments of any tool calls the model makes — so your tools receive the
   real values while OpenAI only ever saw placeholders.
3. Does the same for streaming responses (``stream=True``), restoring
   placeholders and synthetic values even when they are split across chunks.

Usage::

    import openai
    from prompt_sanitizer import Sanitizer
    from prompt_sanitizer.integrations.openai import wrap

    client = wrap(openai.OpenAI(), Sanitizer())
    response = client.chat.completions.create(
        model="gpt-5.5",
        messages=[{"role": "user", "content": "My email is john@example.com"}],
    )
    print(response.choices[0].message.content)  # real email restored

    # Async + streaming work the same way:
    aclient = wrap(openai.AsyncOpenAI(), Sanitizer())
    stream = await aclient.chat.completions.create(..., stream=True)
    async for chunk in stream:
        print(chunk.choices[0].delta.content or "", end="")

Multi-turn conversations: by default each ``create`` call uses a fresh
session. Pass ``session=`` to :func:`wrap` to share one vault across turns,
so a placeholder in an earlier assistant message still restores later.

Requires::

    pip install openai
"""
from __future__ import annotations

import copy
import inspect
import json
from typing import TYPE_CHECKING, Any, AsyncIterator, Iterator, Optional

from ..streaming import StreamDeanonymizer, json_string_escape

if TYPE_CHECKING:
    from ..sanitizer import Sanitizer
    from ..session import Session


# ── Field helpers (work with dicts and SDK/pydantic objects) ─────────────────

def _get(obj: Any, name: str, default: Any = None) -> Any:
    if isinstance(obj, dict):
        return obj.get(name, default)
    return getattr(obj, name, default)


def _set(obj: Any, name: str, value: Any) -> None:
    if isinstance(obj, dict):
        obj[name] = value
        return
    try:
        setattr(obj, name, value)
    except (AttributeError, TypeError, ValueError):
        object.__setattr__(obj, name, value)


# ── Request side ─────────────────────────────────────────────────────────────

def _anonymize_json_leaves(value: Any, session: "Session") -> Any:
    if isinstance(value, str):
        return session.anonymize(value)
    if isinstance(value, list):
        return [_anonymize_json_leaves(v, session) for v in value]
    if isinstance(value, dict):
        return {k: _anonymize_json_leaves(v, session) for k, v in value.items()}
    return value


def _anonymize_arguments(arguments: str, session: "Session") -> str:
    """Anonymize string values inside a JSON arguments document."""
    try:
        parsed = json.loads(arguments)
    except (TypeError, ValueError):
        return session.anonymize(arguments)
    return json.dumps(_anonymize_json_leaves(parsed, session), ensure_ascii=False)


def _sanitize_function(fn: dict, session: "Session") -> dict:
    fn = dict(fn)
    if isinstance(fn.get("arguments"), str):
        fn["arguments"] = _anonymize_arguments(fn["arguments"], session)
    return fn


def _sanitize_messages(messages: list[dict], session: "Session") -> list[dict]:
    """Return a copy of *messages* with content and tool-call arguments anonymized."""
    sanitized = []
    for msg in messages:
        m = dict(msg)
        content = m.get("content")
        if isinstance(content, str):
            m["content"] = session.anonymize(content)
        elif isinstance(content, list):
            parts = []
            for part in content:
                p = dict(part)
                if p.get("type") == "text" and isinstance(p.get("text"), str):
                    p["text"] = session.anonymize(p["text"])
                parts.append(p)
            m["content"] = parts
        if isinstance(m.get("tool_calls"), list):
            m["tool_calls"] = [
                {**tc, "function": _sanitize_function(tc["function"], session)}
                if isinstance(tc, dict) and isinstance(tc.get("function"), dict)
                else tc
                for tc in m["tool_calls"]
            ]
        if isinstance(m.get("function_call"), dict):
            m["function_call"] = _sanitize_function(m["function_call"], session)
        sanitized.append(m)
    return sanitized


# ── Response side ────────────────────────────────────────────────────────────

def _restore_arguments(arguments: str, session: "Session") -> str:
    # Placeholders sit inside JSON string literals, so originals are
    # JSON-escaped on insertion — a restored value containing quotes or
    # newlines (e.g. a PEM key) cannot break the arguments document.
    return session.vault.restore(arguments, json_string_escape)


def _deanonymize_message(msg: Any, session: "Session") -> None:
    content = _get(msg, "content")
    if isinstance(content, str):
        _set(msg, "content", session.deanonymize(content))
    for tc in _get(msg, "tool_calls") or []:
        fn = _get(tc, "function")
        args = _get(fn, "arguments") if fn is not None else None
        if isinstance(args, str):
            _set(fn, "arguments", _restore_arguments(args, session))
    fc = _get(msg, "function_call")
    if fc is not None and isinstance(_get(fc, "arguments"), str):
        _set(fc, "arguments", _restore_arguments(_get(fc, "arguments"), session))


def _deanonymize_response(response: Any, session: "Session") -> Any:
    """Restore originals in every choice's content and tool-call arguments."""
    for choice in _get(response, "choices") or []:
        msg = _get(choice, "message")
        if msg is not None:
            _deanonymize_message(msg, session)
    return response


class _ChunkRestorer:
    """Per-stream state: one restorer per choice's content and per tool call."""

    def __init__(self, session: "Session") -> None:
        self._session = session
        self._content: dict[int, StreamDeanonymizer] = {}
        self._args: dict[tuple[int, int], StreamDeanonymizer] = {}
        self._last_chunk: Any = None

    def process(self, chunk: Any) -> Any:
        self._last_chunk = chunk
        for pos, choice in enumerate(_get(chunk, "choices") or []):
            ci = _get(choice, "index", pos)
            delta = _get(choice, "delta")
            finished = _get(choice, "finish_reason") is not None
            if delta is None:
                continue

            content = _get(delta, "content")
            if isinstance(content, str) or (finished and ci in self._content):
                r = self._content.setdefault(ci, StreamDeanonymizer(self._session))
                out = r.feed(content or "")
                if finished:
                    out += r.flush()
                _set(delta, "content", out)

            for tpos, tc in enumerate(_get(delta, "tool_calls") or []):
                ti = _get(tc, "index", tpos)
                fn = _get(tc, "function")
                args = _get(fn, "arguments") if fn is not None else None
                if isinstance(args, str):
                    r = self._args.setdefault(
                        (ci, ti), StreamDeanonymizer(self._session, json_string_escape)
                    )
                    _set(fn, "arguments", r.feed(args))

            if finished:
                self._flush_tool_args_into(delta, ci)
        return chunk

    def _flush_tool_args_into(self, delta: Any, ci: int) -> None:
        pending = [(ti, r.flush()) for (c, ti), r in self._args.items() if c == ci]
        pending = [(ti, text) for ti, text in pending if text]
        if not pending:
            return
        calls = list(_get(delta, "tool_calls") or [])
        for ti, text in pending:
            calls.append({"index": ti, "function": {"arguments": text}})
        _set(delta, "tool_calls", calls)

    def leftover_chunk(self) -> Optional[Any]:
        """A final chunk carrying text still buffered when the stream ended early."""
        content = {ci: r.flush() for ci, r in self._content.items()}
        args = {key: r.flush() for key, r in self._args.items()}
        if not any(content.values()) and not any(args.values()):
            return None
        choices = []
        for ci in sorted(set(content) | {c for c, _ in args}):
            delta: dict[str, Any] = {"content": content.get(ci) or None}
            calls = [
                {"index": ti, "function": {"arguments": text}}
                for (c, ti), text in args.items() if c == ci and text
            ]
            if calls:
                delta["tool_calls"] = calls
            choices.append({"index": ci, "delta": delta, "finish_reason": None})
        if self._last_chunk is not None and isinstance(self._last_chunk, dict):
            chunk = copy.copy(self._last_chunk)
            chunk["choices"] = choices
            return chunk
        return {"object": "chat.completion.chunk", "choices": choices}


class _RestoredStream:
    """Iterator over a sync stream that restores originals chunk by chunk."""

    def __init__(self, stream: Any, session: "Session") -> None:
        self._stream = stream
        self._restorer = _ChunkRestorer(session)

    def __iter__(self) -> Iterator[Any]:
        for chunk in self._stream:
            yield self._restorer.process(chunk)
        leftover = self._restorer.leftover_chunk()
        if leftover is not None:
            yield leftover

    def __enter__(self) -> "_RestoredStream":
        return self

    def __exit__(self, *exc: Any) -> None:
        self.close()

    def close(self) -> None:
        close = getattr(self._stream, "close", None)
        if callable(close):
            close()

    def __getattr__(self, name: str) -> Any:  # e.g. .response on SDK streams
        return getattr(self._stream, name)


class _AsyncRestoredStream:
    """Async iterator over an async stream that restores originals chunk by chunk."""

    def __init__(self, stream: Any, session: "Session") -> None:
        self._stream = stream
        self._restorer = _ChunkRestorer(session)

    async def _iterate(self) -> AsyncIterator[Any]:
        async for chunk in self._stream:
            yield self._restorer.process(chunk)
        leftover = self._restorer.leftover_chunk()
        if leftover is not None:
            yield leftover

    def __aiter__(self) -> AsyncIterator[Any]:
        return self._iterate()

    async def __aenter__(self) -> "_AsyncRestoredStream":
        return self

    async def __aexit__(self, *exc: Any) -> None:
        await self.close()

    async def close(self) -> None:
        close = getattr(self._stream, "close", None)
        if callable(close):
            result = close()
            if inspect.isawaitable(result):
                await result

    def __getattr__(self, name: str) -> Any:
        return getattr(self._stream, name)


def _finish(result: Any, session: "Session", stream: bool) -> Any:
    if stream:
        return _RestoredStream(result, session)
    return _deanonymize_response(result, session)


async def _afinish(awaitable: Any, session: "Session", stream: bool) -> Any:
    result = await awaitable
    if stream:
        return _AsyncRestoredStream(result, session)
    return _deanonymize_response(result, session)


# ── Proxies ──────────────────────────────────────────────────────────────────

class _SanitizedCompletions:
    """Proxy for ``client.chat.completions`` that sanitizes in/out."""

    def __init__(
        self, completions: Any, sanitizer: "Sanitizer", session: Optional["Session"]
    ) -> None:
        self._completions = completions
        self._sanitizer = sanitizer
        self._session = session

    def create(self, *, messages: list[dict], **kwargs: Any) -> Any:
        """
        Sanitize and forward to the underlying ``create``.

        Works for sync and async clients: with ``AsyncOpenAI`` this returns an
        awaitable, exactly like the SDK.
        """
        session = self._session if self._session is not None else self._sanitizer.session()
        clean_messages = _sanitize_messages(messages, session)
        result = self._completions.create(messages=clean_messages, **kwargs)
        stream = bool(kwargs.get("stream"))
        if inspect.isawaitable(result):
            return _afinish(result, session, stream)
        return _finish(result, session, stream)

    async def acreate(self, *, messages: list[dict], **kwargs: Any) -> Any:
        """Async variant kept for backward compatibility; prefer ``await create(...)``."""
        result = self.create(messages=messages, **kwargs)
        return await result if inspect.isawaitable(result) else result

    def __getattr__(self, name: str) -> Any:
        return getattr(self._completions, name)


class _SanitizedChat:
    def __init__(
        self, chat: Any, sanitizer: "Sanitizer", session: Optional["Session"]
    ) -> None:
        self._chat = chat
        self.completions = _SanitizedCompletions(chat.completions, sanitizer, session)

    def __getattr__(self, name: str) -> Any:
        return getattr(self._chat, name)


class _SanitizedClient:
    """
    Proxy wrapping an openai client with automatic PII sanitization.

    All other attributes (``models``, ``embeddings``, etc.) are passed through
    transparently to the underlying client.
    """

    def __init__(
        self, client: Any, sanitizer: "Sanitizer", session: Optional["Session"] = None
    ) -> None:
        self._client = client
        self.chat = _SanitizedChat(client.chat, sanitizer, session)

    def __getattr__(self, name: str) -> Any:
        return getattr(self._client, name)


def wrap(
    client: Any, sanitizer: "Sanitizer", session: Optional["Session"] = None
) -> _SanitizedClient:
    """
    Wrap an ``openai.OpenAI`` or ``openai.AsyncOpenAI`` client.

    Parameters
    ----------
    client:
        An instantiated OpenAI (or compatible) client.
    sanitizer:
        A :class:`~prompt_sanitizer.Sanitizer` instance.
    session:
        Optional :class:`~prompt_sanitizer.session.Session` shared by every
        call, for multi-turn conversations. When omitted, each call gets its
        own fresh session.

    Returns
    -------
    _SanitizedClient
        A drop-in replacement that sanitizes all ``chat.completions.create``
        calls (sync, async and streaming) transparently.
    """
    return _SanitizedClient(client, sanitizer, session)
