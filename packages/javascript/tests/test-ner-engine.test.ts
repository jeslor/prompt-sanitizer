/**
 * NER layer: the OpenAI Privacy Filter decoder and engine.
 *
 * The decoder is checked against spec/ner.json (shared with Python and Ruby).
 * The engine runs against a mocked @huggingface/transformers, so no model is
 * downloaded. Set PROMPT_SANITIZER_TEST_MODEL=1 to also run the real model.
 */
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import { EntityType } from "../src/entities.js";
import { Mode } from "../src/modes.js";
import * as pf from "../src/engines/privacy-filter.js";

// ── Mock @huggingface/transformers ────────────────────────────────────────────
//
// Tokenizer: one token per whitespace-separated piece (with its leading
// space). The vocabulary is fixed when the engine loads, so each test seeds
// the pieces of its text first.
// Model: tags runs of capitalised tokens as private_person.

const mockState = vi.hoisted(() => {
  const vocab: string[] = [];
  const split = (text: string) => text.match(/\s*\S+|\s+/g) ?? [];
  return {
    vocab,
    split,
    seed: (...texts: string[]) => {
      for (const t of texts) for (const p of split(t)) if (!vocab.includes(p)) vocab.push(p);
    },
    calls: [] as number[],
    real: process.env.PROMPT_SANITIZER_TEST_MODEL === "1",
  };
});

vi.mock("@huggingface/transformers", async (importOriginal) => {
  if (mockState.real) return importOriginal();

  class Tensor {
    constructor(public type: string, public data: ArrayLike<unknown>, public dims: number[]) {}
  }
  // byte-level form of a piece: each UTF-8 byte as its printable stand-in
  const table = new Map([...pf.byteDecoder()].map(([ch, b]) => [b, ch]));
  const byteLevel = (p: string) => Array.from(new TextEncoder().encode(p), (b) => table.get(b)!).join("");
  const tokenizer = Object.assign(
    (text: string) => ({
      input_ids: { data: BigInt64Array.from(mockState.split(text), (p) => BigInt(mockState.vocab.indexOf(p))) },
    }),
    { get_vocab: () => new Map(mockState.vocab.map((p, i) => [byteLevel(p), i])) },
  );
  const model = Object.assign(
    async ({ input_ids }: { input_ids: Tensor }) => {
      const ids = Array.from(input_ids.data as BigInt64Array, Number);
      mockState.calls.push(ids.length);
      const data = new Float32Array(ids.length * 33).fill(-10);
      const caps = ids.map((id) => /^[A-Z]/.test(mockState.vocab[id]!.trim()));
      const [b, i, e, s] = ["B", "I", "E", "S"].map((t) => pf.LABELS.indexOf(`${t}-private_person`));
      caps.forEach((cap, n) => {
        const prev = n > 0 && caps[n - 1];
        const next = n + 1 < caps.length && caps[n + 1];
        const label = !cap ? 0 : !prev && !next ? s! : !prev ? b! : next ? i! : e!;
        data[n * 33 + label] = 5;
      });
      return { logits: { data, dims: [1, ids.length, 33] } };
    },
    { dispose: vi.fn() },
  );
  return {
    Tensor,
    AutoTokenizer: { from_pretrained: vi.fn(async () => tokenizer) },
    AutoModelForTokenClassification: { from_pretrained: vi.fn(async () => model) },
  };
});

import { NerEngine, DEFAULT_NER_MODEL } from "../src/engines/ner-engine.js";
import { Sanitizer } from "../src/sanitizer.js";
import * as transformers from "@huggingface/transformers";

// ── Shared spec ───────────────────────────────────────────────────────────────

const SPEC_FILE = join(dirname(fileURLToPath(import.meta.url)), "../../../spec/ner.json");
const spec = existsSync(SPEC_FILE) ? JSON.parse(readFileSync(SPEC_FILE, "utf8")) : null;

type TokenScores = Record<string, number>;

function emissions(tokens: TokenScores[]): number[][] {
  return tokens.map((tok) => {
    const row = new Array<number>(pf.NUM_LABELS).fill(spec.decoder.defaultScore);
    for (const [label, v] of Object.entries(tok)) row[pf.LABELS.indexOf(label)] = v;
    return row;
  });
}

describe.skipIf(!spec)("Privacy Filter decoder — spec/ner.json", () => {
  it("constants match the spec", () => {
    expect(pf.LABELS).toEqual(spec.labels);
    expect(pf.ENTITY_MAP).toEqual(spec.entityMap);
    expect(pf.MODEL_REPO).toBe(spec.model.repo);
    expect(pf.MODEL_REVISION).toBe(spec.model.revision);
    expect(pf.DEFAULT_DTYPE).toBe(spec.model.defaultDtype);
    expect(pf.DTYPE_FILES).toEqual(spec.model.files);
    expect(pf.CONFIDENCE_SCALE).toBe(spec.confidenceScale);
    expect([pf.WINDOW_CORE, pf.WINDOW_CONTEXT]).toEqual([spec.window.core, spec.window.context]);
  });

  it.each((spec?.decoder.cases ?? []).map((c: { name: string }) => [c.name, c]))(
    "decodes %s",
    (_name, c: { tokens: TokenScores[]; labels: string[]; spans: unknown[] }) => {
      const lp = emissions(c.tokens);
      const labels = pf.viterbi(lp);
      expect(labels.map((i) => pf.LABELS[i])).toEqual(c.labels);
      const spans = pf.labelsToSpans(labels).map(([cat, a, z]) => [cat, a, z, pf.spanConfidence(lp, labels, a, z)]);
      expect(spans).toEqual(c.spans);
    },
  );

  it.each((spec?.spans.cases ?? []).map((c: { name: string }) => [c.name, c]))(
    "builds spans for %s",
    (_name, c: { labels: string[]; spans: unknown[] }) => {
      expect(pf.labelsToSpans(c.labels.map((l) => pf.LABELS.indexOf(l)))).toEqual(c.spans);
    },
  );

  it("maps token bytes to UTF-16 ranges", () => {
    const off = spec.offsets;
    const lengths = (off.tokenBytes as string[]).map((h) => h.length / 2);
    const { starts, ends } = pf.tokenCharRanges(lengths, off.text);
    const got = pf.charSpans(off.tokenSpans, starts, ends, off.text).map(([c, a, z]) => [c, a, z]);
    expect(got).toEqual(off.utf16);
  });
});

describe("Privacy Filter decoder — properties", () => {
  it("matches a dense Viterbi on random scores", () => {
    const legal = (i: number, j: number) =>
      i === 0 || (i - 1) % 4 >= 2
        ? j === 0 || (j - 1) % 4 === 0 || (j - 1) % 4 === 3
        : Math.floor((j - 1) / 4) === Math.floor((i - 1) / 4) && ((j - 1) % 4 === 1 || (j - 1) % 4 === 2);
    const dense = (lp: number[][]): number[] => {
      const K = pf.NUM_LABELS, NEG = -1e9;
      const startOk = (j: number) => j === 0 || (j - 1) % 4 === 0 || (j - 1) % 4 === 3;
      const endOk = (j: number) => j === 0 || (j - 1) % 4 >= 2;
      let score = lp[0]!.map((v, j) => v + (startOk(j) ? 0 : NEG));
      const back: number[][] = [];
      for (let t = 1; t < lp.length; t++) {
        const ptr: number[] = [], next: number[] = [];
        for (let j = 0; j < K; j++) {
          let best = 0, bestV = -Infinity;
          for (let i = 0; i < K; i++) {
            const v = score[i]! + (legal(i, j) ? 0 : NEG);
            if (v > bestV) { best = i; bestV = v; }
          }
          ptr.push(best);
          next.push(bestV + lp[t]![j]!);
        }
        back.push(ptr);
        score = next;
      }
      let last = 0, lastV = -Infinity;
      score.forEach((v, j) => { const w = v + (endOk(j) ? 0 : NEG); if (w > lastV) { last = j; lastV = w; } });
      const path = [last];
      for (let t = back.length - 1; t >= 0; t--) { last = back[t]![last]!; path.push(last); }
      return path.reverse();
    };
    let seed = 7;
    const rand = () => ((seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31);
    const choices = [-0.1, -1, -3, -8];
    expect(pf.viterbi([])).toEqual([]);
    for (let r = 0; r < 40; r++) {
      const n = 1 + Math.floor(rand() * 11);
      const lp = Array.from({ length: n }, () =>
        Array.from({ length: pf.NUM_LABELS }, () => choices[Math.floor(rand() * 4)]!),
      );
      expect(pf.viterbi(lp)).toEqual(dense(lp));
    }
  });

  it("windows cover every token once", () => {
    for (const n of [1, 511, 512, 513, 1500, 4096]) {
      const seen: number[] = [];
      for (const [lo, a, z, hi] of pf.windows(n)) {
        expect(lo <= a && a < z && z <= hi && hi <= n).toBe(true);
        expect(a - lo).toBeLessThanOrEqual(pf.WINDOW_CONTEXT);
        expect(hi - z).toBeLessThanOrEqual(pf.WINDOW_CONTEXT);
        for (let t = a; t < z; t++) seen.push(t);
      }
      expect(seen).toEqual(Array.from({ length: n }, (_, i) => i));
    }
  });

  it("byte decoder inverts the byte-level table", () => {
    const d = pf.byteDecoder();
    expect(d.size).toBe(256);
    expect(new Set(d.values()).size).toBe(256);
    expect(d.get("A")).toBe(65);
    expect(d.get("Ġ")).toBe(32);
    expect(pf.tokenByteLength("ĠÃ", d)).toBe(2);
    expect(pf.tokenByteLength("<|endoftext|>", d)).toBe(13);
  });
});

// ── Engine with a mocked model ────────────────────────────────────────────────

describe.skipIf(mockState.real)("NerEngine (mocked model)", () => {
  afterEach(() => {
    mockState.calls = [];
    vi.clearAllMocks();
  });

  it("defaults to the pinned Privacy Filter revision and q4", async () => {
    mockState.seed("hello");
    const engine = new NerEngine();
    expect(engine.modelId).toBe(DEFAULT_NER_MODEL);
    expect(DEFAULT_NER_MODEL).toBe("openai/privacy-filter");
    expect(engine.dtype).toBe("q4");
    await engine.detect("hello");
    expect(transformers.AutoModelForTokenClassification.from_pretrained).toHaveBeenCalledWith(
      "openai/privacy-filter",
      { revision: pf.MODEL_REVISION, dtype: "q4" },
    );
  });

  it("does not pin a revision for a custom model", async () => {
    mockState.seed("x");
    await new NerEngine({ model: "me/fine-tuned-filter", dtype: "fp16", device: "webgpu" }).detect("x");
    expect(transformers.AutoModelForTokenClassification.from_pretrained).toHaveBeenCalledWith(
      "me/fine-tuned-filter",
      { dtype: "fp16", device: "webgpu" },
    );
  });

  it("rejects an unknown dtype", () => {
    expect(() => new NerEngine({ dtype: "int3" as never })).toThrow(/Unknown NER dtype/);
  });

  it("reports spans with UTF-16 offsets", async () => {
    const text = "😀 email  Ada Lovelace about it";
    mockState.seed(text);
    const [ent, ...rest] = await new NerEngine().detect(text);
    expect(rest).toEqual([]);
    expect(ent).toMatchObject({ entityType: EntityType.PERSON, value: "Ada Lovelace", layer: "ner" });
    expect(text.slice(ent!.start, ent!.end)).toBe("Ada Lovelace");
    expect(ent!.confidence).toBeGreaterThan(0.85);
    expect(ent!.confidence).toBeLessThanOrEqual(pf.CONFIDENCE_SCALE);
  });

  it("windows long text", async () => {
    const text = [...Array(1200).fill("word"), "Grace", "Hopper", ...Array(10).fill("word")].join(" ");
    mockState.seed(text);
    const ents = await new NerEngine().detect(text);
    expect(ents.map((e) => e.value)).toEqual(["Grace Hopper"]);
    expect(mockState.calls).toEqual([640, 768, 316]);
  });

  it("returns [] for empty text and loads the model once", async () => {
    mockState.seed("a", "b");
    const engine = new NerEngine();
    expect(await engine.detect("")).toEqual([]);
    await engine.detect("a");
    await engine.detect("b");
    expect(transformers.AutoModelForTokenClassification.from_pretrained).toHaveBeenCalledTimes(1);
  });

  it("dispose() releases the model", async () => {
    mockState.seed("a", "b");
    const engine = new NerEngine();
    await engine.detect("a");
    await engine.dispose();
    await engine.detect("b");
    expect(transformers.AutoModelForTokenClassification.from_pretrained).toHaveBeenCalledTimes(2);
  });
});

describe.skipIf(mockState.real)("Sanitizer — SMART mode with NER", () => {
  it("exposes .ner in SMART and FULL, not FAST", () => {
    expect(new Sanitizer({ mode: Mode.SMART }).ner).toBeInstanceOf(NerEngine);
    expect(new Sanitizer({ mode: Mode.FULL }).ner).toBeInstanceOf(NerEngine);
    expect(new Sanitizer({ mode: Mode.FAST }).ner).toBeNull();
  });

  it("merges NER and pattern results", async () => {
    mockState.seed("ask Alan Turing for alan@example.com");
    const s = new Sanitizer({ mode: Mode.SMART });
    const r = await s.sanitize("ask Alan Turing for alan@example.com");
    expect(r.text).toBe("ask [PERSON_1] for [EMAIL_1]");
  });

  it("shares a given engine and accepts engine options", () => {
    const engine = new NerEngine();
    expect(new Sanitizer({ mode: Mode.SMART, ner: engine }).ner).toBe(engine);
    expect(new Sanitizer({ mode: Mode.SMART, ner: { dtype: "q4f16" } }).ner?.dtype).toBe("q4f16");
    expect(new Sanitizer({ mode: Mode.SMART, nerModel: "me/x" }).ner?.modelId).toBe("me/x");
  });
});

// ── Real model (opt-in) ───────────────────────────────────────────────────────

describe.skipIf(!mockState.real)("NerEngine (real model)", () => {
  it("finds a name and an address", { timeout: 900_000 }, async () => {
    const text = "Hi, I'm Alice Walker and I live at 221B Baker Street, London NW1 6XE.";
    const found = (await new NerEngine().detect(text)).map((e) => [e.entityType, e.value]);
    expect(found).toContainEqual([EntityType.PERSON, "Alice Walker"]);
    expect(found).toContainEqual([EntityType.ADDRESS, "221B Baker Street, London NW1 6XE"]);
  });
});
