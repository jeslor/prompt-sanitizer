/**
 * Decoding for the OpenAI Privacy Filter model (no dependencies).
 *
 * The model tags each token with one of 33 BIOES classes. This module turns
 * per-token log-probabilities into character spans the same way OpenAI's
 * reference implementation does (`opf/_core/decoding.py` and `spans.py` in
 * github.com/openai/privacy-filter):
 *
 * 1. constrained Viterbi decoding over the legal BIOES transitions,
 * 2. token labels -> token spans,
 * 3. token byte ranges -> character ranges (UTF-16 units), trimmed of whitespace.
 *
 * Constants and conformance cases are shared with the Python and Ruby
 * packages through `spec/ner.json` at the repository root.
 */

import { EntityType } from "../entities.js";

export const MODEL_REPO = "openai/privacy-filter";
export const MODEL_REVISION = "7ffa9a043d54d1be65afb281eddf0ffbe629385b";

/** Weight formats published in the model repository's `onnx/` folder. */
export type PrivacyFilterDtype = "q4" | "q4f16" | "quantized" | "fp16" | "fp32";
export const DEFAULT_DTYPE: PrivacyFilterDtype = "q4";

export const DTYPE_FILES: Record<PrivacyFilterDtype, readonly string[]> = {
  q4: ["onnx/model_q4.onnx", "onnx/model_q4.onnx_data"],
  q4f16: ["onnx/model_q4f16.onnx", "onnx/model_q4f16.onnx_data"],
  quantized: ["onnx/model_quantized.onnx", "onnx/model_quantized.onnx_data"],
  fp16: ["onnx/model_fp16.onnx", "onnx/model_fp16.onnx_data", "onnx/model_fp16.onnx_data_1"],
  fp32: ["onnx/model.onnx", "onnx/model.onnx_data", "onnx/model.onnx_data_1", "onnx/model.onnx_data_2"],
};

export const CATEGORIES = [
  "account_number",
  "private_address",
  "private_date",
  "private_email",
  "private_person",
  "private_phone",
  "private_url",
  "secret",
] as const;
export type PrivacyFilterCategory = (typeof CATEGORIES)[number];

/** Class index -> label, in the model's output order: O, then B/I/E/S per category. */
export const LABELS: readonly string[] = [
  "O",
  ...CATEGORIES.flatMap((c) => ["B", "I", "E", "S"].map((t) => `${t}-${c}`)),
];
export const NUM_LABELS = LABELS.length;

export const ENTITY_MAP: Record<PrivacyFilterCategory, EntityType> = {
  account_number: EntityType.BANK_ACCOUNT,
  private_address: EntityType.ADDRESS,
  private_date: EntityType.DATE,
  private_email: EntityType.EMAIL,
  private_person: EntityType.PERSON,
  private_phone: EntityType.PHONE,
  private_url: EntityType.URL,
  secret: EntityType.SECRET,
};

/**
 * Span confidence is this times the geometric-mean token probability, so a
 * model span never outranks a validated pattern (0.95-0.99) on overlap.
 */
export const CONFIDENCE_SCALE = 0.9;

/** Long inputs run in windows of WINDOW_CORE tokens plus WINDOW_CONTEXT on each side. */
export const WINDOW_CORE = 512;
export const WINDOW_CONTEXT = 128;

// Viterbi transition biases from the published viterbi_calibration.json
// ("default" operating point). All zero in the current release.
const BIAS_BACKGROUND_STAY = 0;
const BIAS_BACKGROUND_TO_START = 0;
const BIAS_INSIDE_TO_CONTINUE = 0;
const BIAS_INSIDE_TO_END = 0;
const BIAS_END_TO_BACKGROUND = 0;
const BIAS_END_TO_START = 0;

const NEG = -1e9;
const NUM_CATS = CATEGORIES.length;
/** E- and S- class indices, ascending. */
const END_LIKE: number[] = Array.from({ length: NUM_CATS }, (_, k) => [3 + 4 * k, 4 + 4 * k]).flat();

/** A token's log-probabilities, indexable by class. */
export type ScoreRow = ArrayLike<number>;

/**
 * Best legal BIOES label path for `logprobs` (`[tokens][NUM_LABELS]`).
 *
 * Equivalent to the reference's dense CRF Viterbi (0 for legal moves, -1e9
 * otherwise; ties go to the lowest class index), computed in
 * O(tokens x labels): O, B-x and S-x may follow O or any E-/S- label;
 * I-x and E-x may follow only B-x or I-x.
 */
export function viterbi(logprobs: readonly ScoreRow[]): number[] {
  const n = logprobs.length;
  if (n === 0) return [];
  const first = logprobs[0]!;
  let score = new Float64Array(NUM_LABELS);
  for (let j = 0; j < NUM_LABELS; j++) {
    const startOk = j === 0 || (j - 1) % 4 === 0 || (j - 1) % 4 === 3;
    score[j] = first[j]! + (startOk ? 0 : NEG);
  }
  const back: Int32Array[] = [];
  for (let t = 1; t < n; t++) {
    const row = logprobs[t]!;
    let bestEnd = END_LIKE[0]!;
    for (let m = 1; m < END_LIKE.length; m++) {
      const i = END_LIKE[m]!;
      if (score[i]! > score[bestEnd]!) bestEnd = i;
    }
    const ptr = new Int32Array(NUM_LABELS);
    const next = new Float64Array(NUM_LABELS);

    let a = score[0]! + BIAS_BACKGROUND_STAY;
    let b = score[bestEnd]! + BIAS_END_TO_BACKGROUND;
    if (a >= b) { ptr[0] = 0; next[0] = a; } else { ptr[0] = bestEnd; next[0] = b; }

    a = score[0]! + BIAS_BACKGROUND_TO_START;
    b = score[bestEnd]! + BIAS_END_TO_START;
    const startPtr = a >= b ? 0 : bestEnd;
    const startVal = a >= b ? a : b;
    for (let k = 0; k < NUM_CATS; k++) {
      const bi = 1 + 4 * k, ii = bi + 1, ei = bi + 2, si = bi + 3;
      ptr[bi] = ptr[si] = startPtr;
      next[bi] = next[si] = startVal;
      const src = score[bi]! >= score[ii]! ? bi : ii;
      ptr[ii] = ptr[ei] = src;
      next[ii] = score[src]! + BIAS_INSIDE_TO_CONTINUE;
      next[ei] = score[src]! + BIAS_INSIDE_TO_END;
    }
    for (let j = 0; j < NUM_LABELS; j++) next[j]! += row[j]!;
    back.push(ptr);
    score = next;
  }

  if (!score.some((s) => Number.isFinite(s))) {
    return logprobs.map((r) => {
      let best = 0;
      for (let j = 1; j < NUM_LABELS; j++) if (r[j]! > r[best]!) best = j;
      return best;
    });
  }

  let last = 0;
  let lastVal = -Infinity;
  for (let j = 0; j < NUM_LABELS; j++) {
    const endOk = j === 0 || (j - 1) % 4 === 2 || (j - 1) % 4 === 3;
    const v = score[j]! + (endOk ? 0 : NEG);
    if (j === 0 || v > lastVal) { last = j; lastVal = v; }
  }
  const path = new Array<number>(n);
  path[n - 1] = last;
  for (let t = n - 2; t >= 0; t--) {
    last = back[t]![last]!;
    path[t] = last;
  }
  return path;
}

/** `[category, tokenStart, tokenEnd]` */
export type TokenSpan = [PrivacyFilterCategory, number, number];

/** Token label ids -> token spans. */
export function labelsToSpans(labels: readonly number[]): TokenSpan[] {
  const spans: TokenSpan[] = [];
  let current: PrivacyFilterCategory | null = null;
  let start = 0;
  labels.forEach((label, i) => {
    if (label === 0) {
      if (current !== null) spans.push([current, start, i]);
      current = null;
      return;
    }
    const tag = "BIES"[(label - 1) % 4];
    const cat = CATEGORIES[Math.floor((label - 1) / 4)]!;
    if (tag === "S") {
      if (current !== null) spans.push([current, start, i]);
      spans.push([cat, i, i + 1]);
      current = null;
    } else if (tag === "B") {
      if (current !== null) spans.push([current, start, i]);
      current = cat;
      start = i;
    } else if (tag === "I") {
      if (current !== cat) {
        if (current !== null) spans.push([current, start, i]);
        current = cat;
        start = i;
      }
    } else {
      if (current !== cat) {
        if (current !== null) spans.push([current, start, i]);
        spans.push([cat, i, i + 1]);
      } else {
        spans.push([cat, start, i + 1]);
      }
      current = null;
    }
  });
  if (current !== null) spans.push([current, start, labels.length]);
  return spans;
}

function utf8Length(cp: number): number {
  return cp < 0x80 ? 1 : cp < 0x800 ? 2 : cp < 0x10000 ? 3 : 4;
}

/** Index of the first element > x (`bisect_right`). */
function bisectRight(arr: readonly number[], x: number): number {
  let lo = 0, hi = arr.length;
  while (lo < hi) { const mid = (lo + hi) >> 1; if (arr[mid]! <= x) lo = mid + 1; else hi = mid; }
  return lo;
}

/** Index of the first element >= x (`bisect_left`). */
function bisectLeft(arr: readonly number[], x: number): number {
  let lo = 0, hi = arr.length;
  while (lo < hi) { const mid = (lo + hi) >> 1; if (arr[mid]! < x) lo = mid + 1; else hi = mid; }
  return lo;
}

/**
 * UTF-16 range of each token in `text`, from the tokens' UTF-8 byte lengths.
 * A token covering only part of a character is widened to the whole character.
 */
export function tokenCharRanges(
  tokenByteLengths: readonly number[],
  text: string,
): { starts: number[]; ends: number[] } {
  const byteStarts: number[] = [];
  const byteEnds: number[] = [];
  const unitStarts: number[] = [];
  let bytes = 0;
  let unit = 0;
  for (const ch of text) {
    const cp = ch.codePointAt(0)!;
    byteStarts.push(bytes);
    bytes += utf8Length(cp);
    byteEnds.push(bytes);
    unitStarts.push(unit);
    unit += ch.length;
  }
  unitStarts.push(unit);
  const starts: number[] = [];
  const ends: number[] = [];
  let cursor = 0;
  for (const len of tokenByteLengths) {
    const lo = cursor, hi = cursor + len;
    cursor = hi;
    const a = bisectRight(byteEnds, lo);
    const z = Math.max(a, bisectLeft(byteStarts, hi));
    starts.push(unitStarts[a]!);
    ends.push(unitStarts[z]!);
  }
  return { starts, ends };
}

/** Same set as Python's `str.isspace()` for the characters that matter here. */
function isSpace(ch: string): boolean {
  return /[\s\u001c-\u001f\u0085]/u.test(ch);
}

/** `[category, charStart, charEnd, tokenStart, tokenEnd]` */
export type CharSpan = [PrivacyFilterCategory, number, number, number, number];

/** Token spans -> character spans trimmed of surrounding whitespace; empty spans are dropped. */
export function charSpans(
  spans: readonly TokenSpan[],
  starts: readonly number[],
  ends: readonly number[],
  text: string,
): CharSpan[] {
  const out: CharSpan[] = [];
  for (const [cat, ts, te] of spans) {
    let a = starts[ts]!;
    let z = ends[te - 1]!;
    while (a < z && isSpace(text[a]!)) a++;
    while (z > a && isSpace(text[z - 1]!)) z--;
    if (z > a) out.push([cat, a, z, ts, te]);
  }
  return out;
}

/** `CONFIDENCE_SCALE` x geometric-mean probability of the span's labels. */
export function spanConfidence(
  logprobs: readonly ScoreRow[],
  labels: readonly number[],
  start: number,
  end: number,
): number {
  let sum = 0;
  for (let t = start; t < end; t++) sum += logprobs[t]![labels[t]!]!;
  return roundTo(CONFIDENCE_SCALE * Math.exp(sum / (end - start)), 4);
}

/**
 * Round to `digits` decimals from the double's exact decimal value, which is
 * what Python's `round()` does (exact ties cannot occur for these values).
 */
function roundTo(x: number, digits: number): number {
  return Number(x.toFixed(digits));
}

/** `[lo, coreStart, coreEnd, hi]`: run the model on `lo:hi`, keep rows `coreStart:coreEnd`. */
export function* windows(nTokens: number): Generator<[number, number, number, number]> {
  for (let a = 0; a < nTokens; a += WINDOW_CORE) {
    const z = Math.min(nTokens, a + WINDOW_CORE);
    yield [Math.max(0, a - WINDOW_CONTEXT), a, z, Math.min(nTokens, z + WINDOW_CONTEXT)];
  }
}

/** Printable character -> byte, the inverse of GPT-2's byte-level BPE table. */
export function byteDecoder(): Map<string, number> {
  const bs: number[] = [];
  for (let b = 0x21; b <= 0x7e; b++) bs.push(b);
  for (let b = 0xa1; b <= 0xac; b++) bs.push(b);
  for (let b = 0xae; b <= 0xff; b++) bs.push(b);
  const cs = [...bs];
  let n = 0;
  for (let b = 0; b < 256; b++) {
    if (!bs.includes(b)) { bs.push(b); cs.push(256 + n); n++; }
  }
  const map = new Map<string, number>();
  bs.forEach((b, i) => map.set(String.fromCodePoint(cs[i]!), b));
  return map;
}

/** UTF-8 byte length of a byte-level vocabulary token (special tokens are plain text). */
export function tokenByteLength(token: string, decoder: Map<string, number>): number {
  let n = 0;
  for (const ch of token) {
    n += decoder.has(ch) ? 1 : utf8Length(ch.codePointAt(0)!);
  }
  return n;
}
