"""StreamDeanonymizer: restoring replacements split across stream chunks."""
import pytest

from prompt_sanitizer.streaming import StreamDeanonymizer, json_string_escape
from prompt_sanitizer.vault import Vault


def _run(vault, text, size, **kw):
    r = StreamDeanonymizer(vault, **kw)
    parts = [r.feed(text[i:i + size]) for i in range(0, len(text), size)]
    return "".join(parts) + r.flush(), parts


@pytest.fixture
def vault():
    v = Vault()
    v.add("Alice Smith", "Maria Lopez")           # synthetic value
    v.add("alice@corp.example", "[EMAIL_1]")
    v.add("bob@corp.example", "[EMAIL_10]")
    return v


@pytest.mark.parametrize("size", range(1, 12))
def test_every_chunk_size_round_trips(vault, size):
    text = "Maria Lopez wrote [EMAIL_1] and [EMAIL_10]; Maria Lopez again."
    out, _ = _run(vault, text, size)
    assert out == "Alice Smith wrote alice@corp.example and bob@corp.example; Alice Smith again."


def test_only_possible_prefixes_are_held(vault):
    r = StreamDeanonymizer(vault)
    assert r.feed("Hello Ma") == "Hello "     # "Ma" could become "Maria Lopez"
    assert r.pending == "Ma"
    assert r.feed("x") == "Max"               # it didn't — released immediately
    assert r.feed(" [see") == " [see"         # "[s" is not a prefix of any token
    assert r.feed(" [EMAIL_1") == " "         # could still be [EMAIL_1] or [EMAIL_10]
    assert r.feed("]") == "alice@corp.example"


def test_incomplete_token_is_not_restored_on_flush(vault):
    r = StreamDeanonymizer(vault)
    r.feed("to [EMAI")
    assert r.flush() == "[EMAI"


def test_json_escape_transform():
    v = Vault()
    v.add('line1\n"quoted"', "[SECRET_1]")
    out, _ = _run(v, '{"k": "[SECRET_1]"}', 3, transform=json_string_escape)
    assert out == '{"k": "line1\\n\\"quoted\\""}'


def test_accepts_session(vault):
    from prompt_sanitizer import Sanitizer
    sess = Sanitizer().session()
    clean = sess.anonymize("mail alice@corp.example")
    out, _ = _run(sess, f"re: {clean}", 2)
    assert out == "re: mail alice@corp.example"
