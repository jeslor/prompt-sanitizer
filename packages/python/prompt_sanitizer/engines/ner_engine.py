"""
NER Engine — Layer 2 of prompt-sanitizer (optional, Mode.SMART / Mode.FULL).

Runs the OpenAI Privacy Filter model (``openai/privacy-filter``, Apache-2.0)
on CPU with ONNX Runtime. No PyTorch.

* Detects people, addresses, emails, phone numbers, URLs, private dates,
  account numbers and secrets in context.
* The model files (q4 weights by default, about 0.9 GB) are downloaded from
  the Hugging Face Hub on first use, at a pinned revision, into the normal
  Hugging Face cache (``HF_HOME``). Pass ``model_dir`` to load a local copy
  instead (for example on an air-gapped machine).

Requires: pip install ai-prompt-sanitizer[nlp]
"""
from __future__ import annotations

import json
import threading
import warnings
from pathlib import Path
from typing import Any

from ..exceptions import MissingDependencyError
from ..result import DetectedEntity
from . import _privacy_filter as pf


class NEREngine:
    """
    Context-aware PII detection with the OpenAI Privacy Filter model.

    The model is loaded lazily on the first :meth:`detect` call, then shared:
    ``detect`` is safe to call from several threads.

    Parameters
    ----------
    dtype:
        Weight format: ``"q4"`` (default, ~0.9 GB), ``"q4f16"``,
        ``"quantized"`` (int8), ``"fp16"`` or ``"fp32"``.
    model_dir:
        A local directory laid out like the model repository (``tokenizer.json``
        and ``onnx/…``). Skips the download.
    revision:
        Hub revision to download. Defaults to the revision this release was
        tested with.
    cache_dir:
        Hugging Face cache directory override.
    threads:
        ONNX Runtime intra-op threads (default: ONNX Runtime's choice).
    """

    def __init__(
        self,
        *,
        dtype: str = pf.DEFAULT_DTYPE,
        model_dir: str | Path | None = None,
        revision: str = pf.MODEL_REVISION,
        cache_dir: str | Path | None = None,
        threads: int | None = None,
    ) -> None:
        if dtype not in pf.DTYPE_FILES:
            raise ValueError(
                f"Unknown dtype {dtype!r}; expected one of {sorted(pf.DTYPE_FILES)}"
            )
        self.dtype = dtype
        self.model_dir = Path(model_dir) if model_dir is not None else None
        self.revision = revision
        self.cache_dir = cache_dir
        self.threads = threads
        self._session: Any = None
        self._encoding: Any = None
        self._np: Any = None
        self._lock = threading.Lock()
        self._warned = False

    # ── Loading ─────────────────────────────────────────────────────────────

    def _file(self, name: str) -> str:
        if self.model_dir is not None:
            path = self.model_dir / name
            if not path.is_file():
                raise FileNotFoundError(f"Privacy Filter file not found: {path}")
            return str(path)
        try:
            from huggingface_hub import hf_hub_download
        except ImportError as err:
            raise MissingDependencyError("huggingface_hub", "nlp") from err
        return hf_hub_download(
            pf.MODEL_REPO,
            name,
            revision=self.revision,
            cache_dir=str(self.cache_dir) if self.cache_dir is not None else None,
        )

    def _ensure_loaded(self) -> None:
        if self._session is not None:
            return
        with self._lock:
            if self._session is not None:
                return
            try:
                import numpy as np
                import onnxruntime as ort
                import tiktoken
            except ImportError as err:
                raise MissingDependencyError(err.name or "onnxruntime", "nlp") from err

            encoding = _load_encoding(tiktoken, self._file(pf.TOKENIZER_FILE))
            graph, *data = pf.DTYPE_FILES[self.dtype]
            graph_path = self._file(graph)
            for name in data:  # external weights must sit next to the graph
                self._file(name)

            options = ort.SessionOptions()
            if self.threads is not None:
                options.intra_op_num_threads = self.threads
            session = ort.InferenceSession(
                graph_path, options, providers=["CPUExecutionProvider"]
            )
            self._np = np
            self._encoding = encoding
            self._session = session

    # ── Detection ───────────────────────────────────────────────────────────

    def detect(self, text: str) -> list[DetectedEntity]:
        """
        Run the model on *text* and return the detected entities.

        Returns an empty list, with a one-time warning, when the ``[nlp]``
        extra is not installed.
        """
        try:
            self._ensure_loaded()
        except MissingDependencyError as err:
            if not self._warned:
                self._warned = True
                warnings.warn(
                    f"NER layer skipped: {err}",
                    stacklevel=3,
                )
            return []

        ids: list[int] = self._encoding.encode(text, allowed_special="all")
        if not ids:
            return []
        logprobs = self._logprobs(ids)
        labels = pf.viterbi(logprobs)
        token_bytes = [self._encoding.decode_single_token_bytes(i) for i in ids]
        starts, ends = pf.token_char_ranges(token_bytes, text)

        entities: list[DetectedEntity] = []
        for cat, a, z, ts, te in pf.char_spans(pf.labels_to_spans(labels), starts, ends, text):
            entities.append(
                DetectedEntity(
                    entity_type=pf.ENTITY_MAP[cat],
                    original=text[a:z],
                    start=a,
                    end=z,
                    confidence=pf.span_confidence(logprobs, labels, ts, te),
                    layer="ner",
                )
            )
        return entities

    def _logprobs(self, ids: list[int]) -> list[list[float]]:
        """Per-token log-softmax scores, computed window by window."""
        np = self._np
        rows: list[list[float]] = []
        for lo, a, z, hi in pf.windows(len(ids)):
            x = np.asarray([ids[lo:hi]], dtype=np.int64)
            (logits,) = self._session.run(
                ["logits"], {"input_ids": x, "attention_mask": np.ones_like(x)}
            )
            core = logits[0, a - lo : z - lo].astype(np.float64)
            core = core - core.max(axis=-1, keepdims=True)
            core = core - np.log(np.exp(core).sum(axis=-1, keepdims=True))
            rows.extend(core.tolist())
        return rows


def _load_encoding(tiktoken: Any, tokenizer_json: str) -> Any:
    """
    Build the model's o200k tokenizer from its ``tokenizer.json``.

    Same ids as ``tiktoken.get_encoding("o200k_base")``, without tiktoken's
    separate download: the vocabulary ships with the model.
    """
    with open(tokenizer_json, encoding="utf-8") as fh:
        spec = json.load(fh)
    byte_of = {ch: b for b, ch in pf.bytes_to_unicode().items()}
    ranks = {
        bytes(byte_of[ch] for ch in token): rank
        for token, rank in spec["model"]["vocab"].items()
    }
    special = {t["content"]: t["id"] for t in spec.get("added_tokens", [])}
    pattern = next(
        p["pattern"]["Regex"]
        for p in spec["pre_tokenizer"]["pretokenizers"]
        if p.get("type") == "Split"
    )
    return tiktoken.Encoding(
        name="privacy-filter-o200k",
        pat_str=pattern,
        mergeable_ranks=ranks,
        special_tokens=special,
    )
