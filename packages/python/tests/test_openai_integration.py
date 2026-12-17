"""
OpenAI wrapper: round-trips for sync, async, streaming and tool calls.

Uses lightweight fakes so it runs without the openai package; the last test
class re-runs the streaming path against the real SDK types when installed.
"""
from __future__ import annotations

import json
from types import SimpleNamespace as NS

import pytest

from prompt_sanitizer import Mode, Sanitizer
from prompt_sanitizer.integrations.openai import wrap

EMAIL = "alice@corp.example"
PEM = (
    "-----BEGIN PRIVATE KEY-----\n"
    "MIIEvQIBADANBgkqhkiG9w0BAQEFAASCBKcwggSjAgEAAoIBAQC7\n"
    "-----END PRIVATE KEY-----"
)


class FakeCompletions:
    """Records the request and replies with whatever ``reply(messages)`` builds."""

    def __init__(self, reply, *, is_async=False):
        self._reply = reply
        self._async = is_async
        self.sent = None

    def create(self, *, messages, **kwargs):
        self.sent = messages
        result = self._reply(messages, **kwargs)
        if self._async:
            async def _coro():
                return result
            return _coro()
        return result


def _client(completions):
    return NS(chat=NS(completions=completions), models="models-api")


def _placeholder_in(messages, original_fragment="corp"):
    """Return the token the wrapper substituted in the first user message."""
    text = messages[-1]["content"]
    assert original_fragment not in text
    return text


def _echo_reply(messages, **_):
    sent = messages[-1]["content"]
    return NS(choices=[NS(message=NS(content=f"Echo: {sent}", tool_calls=None))])


def _chunk(content=None, finish=None, tool_calls=None, index=0):
    delta = NS(content=content, tool_calls=tool_calls)
    return NS(choices=[NS(index=index, delta=delta, finish_reason=finish)])


def _split(text, size):
    return [text[i:i + size] for i in range(0, len(text), size)]


@pytest.fixture
def s():
    return Sanitizer(mode=Mode.FAST)


# ── Non-streaming ────────────────────────────────────────────────────────────

class TestNonStreaming:
    def test_sync_round_trip(self, s):
        comp = FakeCompletions(_echo_reply)
        resp = wrap(_client(comp), s).chat.completions.create(
            model="m", messages=[{"role": "user", "content": f"Mail {EMAIL}"}]
        )
        _placeholder_in(comp.sent)
        assert resp.choices[0].message.content == f"Echo: Mail {EMAIL}"

    @pytest.mark.asyncio
    async def test_async_client_round_trip(self, s):
        comp = FakeCompletions(_echo_reply, is_async=True)
        resp = await wrap(_client(comp), s).chat.completions.create(
            model="m", messages=[{"role": "user", "content": f"Mail {EMAIL}"}]
        )
        assert resp.choices[0].message.content == f"Echo: Mail {EMAIL}"

    @pytest.mark.asyncio
    async def test_legacy_acreate_still_works(self, s):
        comp = FakeCompletions(_echo_reply, is_async=True)
        resp = await wrap(_client(comp), s).chat.completions.acreate(
            model="m", messages=[{"role": "user", "content": f"Mail {EMAIL}"}]
        )
        assert resp.choices[0].message.content == f"Echo: Mail {EMAIL}"

    def test_passthrough_attrs(self, s):
        assert wrap(_client(FakeCompletions(_echo_reply)), s).models == "models-api"


# ── Tool calls ───────────────────────────────────────────────────────────────

class TestToolCalls:
    def test_tool_call_arguments_restored_for_your_tool(self, s):
        def reply(messages, **_):
            token = messages[-1]["content"].split()[-1]
            args = json.dumps({"to": token, "subject": "hi"})
            call = NS(id="c1", type="function", function=NS(name="send_email", arguments=args))
            return NS(choices=[NS(message=NS(content=None, tool_calls=[call]))])

        comp = FakeCompletions(reply)
        resp = wrap(_client(comp), s).chat.completions.create(
            model="m", messages=[{"role": "user", "content": f"Email {EMAIL}"}], tools=[]
        )
        args = json.loads(resp.choices[0].message.tool_calls[0].function.arguments)
        assert args == {"to": EMAIL, "subject": "hi"}

    def test_restored_arguments_stay_valid_json_with_multiline_secret(self, s):
        def reply(messages, **_):
            token = messages[-1]["content"].removeprefix("store ")
            args = json.dumps({"key": token})
            call = NS(id="c1", type="function", function=NS(name="vault_put", arguments=args))
            return NS(choices=[NS(message=NS(content=None, tool_calls=[call]))])

        resp = wrap(_client(FakeCompletions(reply)), s).chat.completions.create(
            model="m", messages=[{"role": "user", "content": f"store {PEM}"}]
        )
        args = json.loads(resp.choices[0].message.tool_calls[0].function.arguments)
        assert args == {"key": PEM}

    def test_history_tool_call_arguments_and_results_anonymized(self, s):
        comp = FakeCompletions(_echo_reply)
        history = [
            {"role": "user", "content": "look up my account"},
            {"role": "assistant", "content": None, "tool_calls": [{
                "id": "c1", "type": "function",
                "function": {"name": "lookup", "arguments": json.dumps({"email": EMAIL})},
            }]},
            {"role": "tool", "tool_call_id": "c1", "content": f"owner: {EMAIL}, SSN 234-56-7890"},
            {"role": "user", "content": "thanks"},
        ]
        wrap(_client(comp), s).chat.completions.create(model="m", messages=history)
        sent = json.dumps(comp.sent)
        assert EMAIL not in sent and "234-56-7890" not in sent
        # arguments are still a valid JSON document after anonymization
        json.loads(comp.sent[1]["tool_calls"][0]["function"]["arguments"])
        # same value → same token across the call and the tool result
        token = json.loads(comp.sent[1]["tool_calls"][0]["function"]["arguments"])["email"]
        assert token in comp.sent[2]["content"]
        # caller's messages are not mutated
        assert EMAIL in history[2]["content"]


# ── Streaming ────────────────────────────────────────────────────────────────

def _streaming_reply(chunk_size, *, is_async=False):
    def reply(messages, **kwargs):
        assert kwargs.get("stream") is True
        text = f"Sure, I'll write to {messages[-1]['content'].split()[-1]} today."
        chunks = [_chunk(part) for part in _split(text, chunk_size)]
        chunks.append(_chunk(None, finish="stop"))
        if is_async:
            async def agen():
                for c in chunks:
                    yield c
            return agen()
        return iter(chunks)
    return reply


class TestStreaming:
    @pytest.mark.parametrize("size", [1, 2, 3, 7, 100])
    def test_sync_stream_restores_split_placeholder(self, s, size):
        comp = FakeCompletions(_streaming_reply(size))
        stream = wrap(_client(comp), s).chat.completions.create(
            model="m", messages=[{"role": "user", "content": f"Mail {EMAIL}"}], stream=True
        )
        text = "".join(c.choices[0].delta.content or "" for c in stream)
        assert text == f"Sure, I'll write to {EMAIL} today."

    @pytest.mark.parametrize("size", [1, 4])
    def test_full_mode_synthetic_value_split_across_chunks(self, size):
        pytest.importorskip("faker")
        s = Sanitizer(mode=Mode.FULL)
        s._ner = None  # keep the test independent of the optional NER model
        comp = FakeCompletions(_streaming_reply(size))
        stream = wrap(_client(comp), s).chat.completions.create(
            model="m", messages=[{"role": "user", "content": f"Mail {EMAIL}"}], stream=True
        )
        text = "".join(c.choices[0].delta.content or "" for c in stream)
        assert text == f"Sure, I'll write to {EMAIL} today."

    @pytest.mark.asyncio
    async def test_async_stream(self, s):
        comp = FakeCompletions(_streaming_reply(2, is_async=True), is_async=True)
        stream = await wrap(_client(comp), s).chat.completions.create(
            model="m", messages=[{"role": "user", "content": f"Mail {EMAIL}"}], stream=True
        )
        parts = [c.choices[0].delta.content or "" async for c in stream]
        assert "".join(parts) == f"Sure, I'll write to {EMAIL} today."

    def test_markdown_brackets_are_not_held_back(self, s):
        def reply(messages, **_):
            return iter([_chunk("See [docs"), _chunk("] here"), _chunk(None, finish="stop")])

        stream = wrap(_client(FakeCompletions(reply)), s).chat.completions.create(
            model="m", messages=[{"role": "user", "content": f"Mail {EMAIL}"}], stream=True
        )
        assert [c.choices[0].delta.content for c in stream] == ["See [docs", "] here", ""]

    def test_stream_ending_without_finish_reason_flushes_leftover(self, s):
        def reply(messages, **_):
            token = messages[-1]["content"].split()[-1]
            return iter([_chunk(f"to {token[:3]}")])  # truncated mid-token

        stream = wrap(_client(FakeCompletions(reply)), s).chat.completions.create(
            model="m", messages=[{"role": "user", "content": f"Mail {EMAIL}"}], stream=True
        )
        chunks = list(stream)
        text = "".join(
            (
                c["choices"][0]["delta"]["content"]
                if isinstance(c, dict)
                else c.choices[0].delta.content
            )
            or ""
            for c in chunks
        )
        assert text.startswith("to ")
        assert EMAIL not in text  # an incomplete token is never "restored"

    def test_streamed_tool_call_arguments(self, s):
        def reply(messages, **_):
            token = messages[-1]["content"].split()[-1]
            args = json.dumps({"to": token})
            first = NS(index=0, id="c1", function=NS(name="send", arguments=""))
            chunks = [_chunk(tool_calls=[first])]
            for part in _split(args, 3):
                delta = NS(index=0, id=None, function=NS(name=None, arguments=part))
                chunks.append(_chunk(tool_calls=[delta]))
            chunks.append(_chunk(finish="tool_calls"))
            return iter(chunks)

        stream = wrap(_client(FakeCompletions(reply)), s).chat.completions.create(
            model="m", messages=[{"role": "user", "content": f"Email {EMAIL}"}], stream=True
        )
        args = ""
        for c in stream:
            for tc in c.choices[0].delta.tool_calls or []:
                fn = tc["function"] if isinstance(tc, dict) else tc.function
                args += (fn["arguments"] if isinstance(fn, dict) else fn.arguments) or ""
        assert json.loads(args) == {"to": EMAIL}


# ── Multi-turn with a shared session ─────────────────────────────────────────

def test_shared_session_restores_tokens_from_earlier_turns(s):
    sess = s.session()
    first = FakeCompletions(_echo_reply)
    wrap(_client(first), s, session=sess).chat.completions.create(
        model="m", messages=[{"role": "user", "content": f"Mail {EMAIL}"}]
    )
    token = first.sent[-1]["content"].split()[-1]

    def reply(messages, **_):
        return NS(choices=[NS(message=NS(content=f"Done for {token}", tool_calls=None))])

    resp = wrap(_client(FakeCompletions(reply)), s, session=sess).chat.completions.create(
        model="m", messages=[{"role": "user", "content": "ok"}]
    )
    assert resp.choices[0].message.content == f"Done for {EMAIL}"


# ── Real SDK types (skipped unless openai is installed) ──────────────────────

class TestRealOpenAITypes:
    def test_stream_with_sdk_chunk_models(self, s):
        types = pytest.importorskip("openai.types.chat")
        Chunk = types.ChatCompletionChunk

        def reply(messages, **_):
            token = messages[-1]["content"].split()[-1]
            text = f"Hi {token}!"
            out = []
            for part in _split(text, 2):
                out.append(Chunk.model_validate({
                    "id": "x", "object": "chat.completion.chunk", "created": 0, "model": "m",
                    "choices": [{"index": 0, "delta": {"content": part}, "finish_reason": None}],
                }))
            out.append(Chunk.model_validate({
                "id": "x", "object": "chat.completion.chunk", "created": 0, "model": "m",
                "choices": [{"index": 0, "delta": {}, "finish_reason": "stop"}],
            }))
            return iter(out)

        stream = wrap(_client(FakeCompletions(reply)), s).chat.completions.create(
            model="m", messages=[{"role": "user", "content": f"Mail {EMAIL}"}], stream=True
        )
        assert "".join(c.choices[0].delta.content or "" for c in stream) == f"Hi {EMAIL}!"

    def test_tool_calls_with_sdk_completion_model(self, s):
        types = pytest.importorskip("openai.types.chat")

        def reply(messages, **_):
            token = messages[-1]["content"].split()[-1]
            return types.ChatCompletion.model_validate({
                "id": "x", "object": "chat.completion", "created": 0, "model": "m",
                "choices": [{"index": 0, "finish_reason": "tool_calls", "message": {
                    "role": "assistant", "content": None,
                    "tool_calls": [{"id": "c1", "type": "function", "function": {
                        "name": "send", "arguments": json.dumps({"to": token})}}],
                }}],
            })

        resp = wrap(_client(FakeCompletions(reply)), s).chat.completions.create(
            model="m", messages=[{"role": "user", "content": f"Email {EMAIL}"}]
        )
        assert json.loads(resp.choices[0].message.tool_calls[0].function.arguments) == {"to": EMAIL}
