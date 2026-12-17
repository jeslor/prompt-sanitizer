/**
 * NER Engine — Layer 2 of prompt-sanitizer (Mode.SMART / Mode.FULL).
 *
 * Runs the OpenAI Privacy Filter model (`openai/privacy-filter`, Apache-2.0)
 * in-process with @huggingface/transformers (v4.2+) on ONNX Runtime: no
 * Python, no server. Works in Node.js and the browser.
 *
 * - Detects people, addresses, emails, phone numbers, URLs, private dates,
 *   account numbers and secrets in context.
 * - The q4 weights (~0.9 GB) are downloaded on first use, at a pinned
 *   revision, into transformers.js's cache (`env.cacheDir`).
 *
 * Requires: npm install @huggingface/transformers  (optional peer dependency)
 */

import type { DetectedEntity } from "../result.js";
import {
  DEFAULT_DTYPE,
  DTYPE_FILES,
  ENTITY_MAP,
  MODEL_REPO,
  MODEL_REVISION,
  NUM_LABELS,
  byteDecoder,
  charSpans,
  labelsToSpans,
  spanConfidence,
  tokenByteLength,
  tokenCharRanges,
  viterbi,
  windows,
  type PrivacyFilterDtype,
} from "./privacy-filter.js";

export const DEFAULT_NER_MODEL = MODEL_REPO;

export interface NerEngineOptions {
  /**
   * Hugging Face model id or local path of a Privacy Filter checkpoint
   * (e.g. a fine-tuned copy). Default: "openai/privacy-filter".
   */
  model?: string;
  /** Hub revision. Default: the revision this release was tested with (only for the default model). */
  revision?: string;
  /** Weight format: "q4" (default, ~0.9 GB), "q4f16", "quantized", "fp16" or "fp32". */
  dtype?: PrivacyFilterDtype;
  /** Execution device passed to transformers.js, e.g. "cpu" or "webgpu". */
  device?: string;
  /** If true, warn and return no entities when @huggingface/transformers is missing, instead of throwing. */
  silent?: boolean;
}

/* eslint-disable @typescript-eslint/no-explicit-any */
interface Loaded {
  tokenizer: any;
  model: any;
  Tensor: any;
  byteLengths: Map<number, number>;
}
/* eslint-enable @typescript-eslint/no-explicit-any */

export class NerEngine {
  private readonly _model: string;
  private readonly _revision: string | undefined;
  private readonly _dtype: PrivacyFilterDtype;
  private readonly _device: string | undefined;
  private readonly _silent: boolean;
  private _loaded: Loaded | null = null;
  private _loading: Promise<Loaded | null> | null = null;
  private _unavailable = false;

  constructor(options: NerEngineOptions = {}) {
    const dtype = options.dtype ?? DEFAULT_DTYPE;
    if (!(dtype in DTYPE_FILES)) {
      throw new Error(
        `[prompt-sanitizer] Unknown NER dtype "${dtype}"; expected one of ${Object.keys(DTYPE_FILES).join(", ")}`,
      );
    }
    this._model = options.model ?? DEFAULT_NER_MODEL;
    this._revision =
      options.revision ?? (this._model === MODEL_REPO ? MODEL_REVISION : undefined);
    this._dtype = dtype;
    this._device = options.device;
    this._silent = options.silent ?? false;
  }

  get modelId(): string {
    return this._model;
  }

  get dtype(): PrivacyFilterDtype {
    return this._dtype;
  }

  /** Lazy-load tokenizer and model on first call. */
  private async _load(): Promise<Loaded | null> {
    if (this._unavailable) return null;
    if (this._loaded) return this._loaded;
    if (this._loading) return this._loading;

    this._loading = (async () => {
      let lib: typeof import("@huggingface/transformers");
      try {
        lib = await import("@huggingface/transformers");
      } catch (err) {
        this._unavailable = true;
        this._loading = null;
        const msg =
          `[prompt-sanitizer] NER (Mode.SMART) requires @huggingface/transformers 4.2 or later:\n` +
          `  npm install @huggingface/transformers\n` +
          `Falling back to pattern-only detection.\n` +
          `Original error: ${(err as Error).message}`;
        if (this._silent) {
          (globalThis as { console?: { warn: (...a: unknown[]) => void } }).console?.warn(msg);
          return null;
        }
        throw new Error(msg);
      }

      try {
        const common = {
          ...(this._revision !== undefined ? { revision: this._revision } : {}),
        };
        const tokenizer = await lib.AutoTokenizer.from_pretrained(this._model, common);
        const model = await lib.AutoModelForTokenClassification.from_pretrained(this._model, {
          ...common,
          dtype: this._dtype,
          ...(this._device !== undefined ? { device: this._device } : {}),
        } as Parameters<typeof lib.AutoModelForTokenClassification.from_pretrained>[1]);

        const decoder = byteDecoder();
        const byteLengths = new Map<number, number>();
        for (const [token, id] of tokenizer.get_vocab() as Map<string, number>) {
          byteLengths.set(id, tokenByteLength(token, decoder));
        }
        this._loaded = { tokenizer, model, Tensor: lib.Tensor, byteLengths };
        return this._loaded;
      } catch (err) {
        this._loading = null;
        throw err;
      }
    })();

    return this._loading;
  }

  /**
   * Run the model on `text` and return the detected entities. Returns an
   * empty array if @huggingface/transformers is missing and `silent: true`.
   */
  async detect(text: string): Promise<DetectedEntity[]> {
    const loaded = await this._load();
    if (!loaded || text.length === 0) return [];
    const { tokenizer, model, Tensor, byteLengths } = loaded;

    const encoded = tokenizer(text, { add_special_tokens: false });
    const ids = Array.from(encoded.input_ids.data as ArrayLike<bigint | number>, Number);
    if (ids.length === 0) return [];

    const logprobs: Float64Array[] = [];
    for (const [lo, a, z, hi] of windows(ids.length)) {
      const n = hi - lo;
      const input = BigInt64Array.from(ids.slice(lo, hi), (x) => BigInt(x));
      const mask = new BigInt64Array(n).fill(1n);
      const out = await model({
        input_ids: new Tensor("int64", input, [1, n]),
        attention_mask: new Tensor("int64", mask, [1, n]),
      });
      const data = out.logits.data as Float32Array;
      for (let t = a - lo; t < z - lo; t++) {
        logprobs.push(logSoftmax(data.subarray(t * NUM_LABELS, (t + 1) * NUM_LABELS)));
      }
    }

    const labels = viterbi(logprobs);
    const lengths = ids.map((id) => {
      const len = byteLengths.get(id);
      if (len === undefined) throw new Error(`[prompt-sanitizer] NER: unknown token id ${id}`);
      return len;
    });
    const { starts, ends } = tokenCharRanges(lengths, text);

    return charSpans(labelsToSpans(labels), starts, ends, text).map(([cat, s, e, ts, te]) => ({
      entityType: ENTITY_MAP[cat],
      value: text.slice(s, e),
      start: s,
      end: e,
      confidence: spanConfidence(logprobs, labels, ts, te),
      layer: "ner" as const,
    }));
  }

  /** Release the model from memory. */
  async dispose(): Promise<void> {
    await this._loaded?.model?.dispose?.();
    this._loaded = null;
    this._loading = null;
  }
}

function logSoftmax(row: Float32Array): Float64Array {
  let max = -Infinity;
  for (const v of row) if (v > max) max = v;
  let sum = 0;
  for (const v of row) sum += Math.exp(v - max);
  const lse = max + Math.log(sum);
  const out = new Float64Array(row.length);
  for (let i = 0; i < row.length; i++) out[i] = row[i]! - lse;
  return out;
}
