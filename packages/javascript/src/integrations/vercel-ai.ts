/**
 * Vercel AI SDK integration for prompt-sanitizer.
 *
 * `wrapGenerate` / `wrapStream` wrap `generateText` / `streamText` so that:
 *
 * - `prompt`, `system` and `messages` are anonymized before the model sees
 *   them — including tool-call inputs and tool results in the history;
 * - every tool's `execute` receives the **real** values (placeholders in the
 *   model's tool input are restored first) and its output is anonymized
 *   before it goes back to the model;
 * - the result is restored: `text`, `toolCalls`, `toolResults`, and for
 *   streams `stream` / `fullStream`, `textStream` and `toTextStreamResponse()`
 *   — chunk-safe, so values split across deltas are restored correctly.
 *
 * Works with AI SDK v4 (`textDelta`, `args`, `result`) and v5–v7 (`text`,
 * `input`, `output`, `stream`). Structural types only — `ai` is not a
 * dependency.
 *
 * @example
 * ```ts
 * import { generateText, streamText } from "ai";
 * import { Sanitizer } from "prompt-sanitizer";
 * import { wrapGenerate, wrapStream } from "prompt-sanitizer/integrations/vercel-ai";
 *
 * const sanitizer = new Sanitizer();
 * const safeGenerate = wrapGenerate(sanitizer, generateText);
 * const { text } = await safeGenerate({ model, prompt: "Email alice@example.com" });
 *
 * const safeStream = wrapStream(sanitizer, streamText);
 * const result = await safeStream({ model, prompt: "Email alice@example.com" });
 * for await (const t of result.textStream) process.stdout.write(t);
 * ```
 *
 * Not restored: UI-message helpers such as `toUIMessageStreamResponse()`
 * pass through unchanged and show placeholders. In Next.js, wrap the route
 * with `withSanitizer` from `prompt-sanitizer/integrations/nextjs`, which
 * restores the HTTP response instead.
 */

import type { Sanitizer } from "../sanitizer.js";
import type { Session } from "../session.js";
import {
  StreamDeanonymizer,
  anonymizeDeep,
  deanonymizeDeep,
  jsonStringEscape,
} from "../streaming.js";

// ── Minimal structural types ──────────────────────────────────────────────────

type Obj = Record<string, unknown>;

export interface CoreMessage {
  role: "system" | "user" | "assistant" | "tool";
  content: string | Array<{ type: string; text?: string; [key: string]: unknown }>;
  [key: string]: unknown;
}

export interface ToolLike {
  execute?: (input: any, options?: any) => unknown;
  [key: string]: unknown;
}

export interface GenerateTextParams {
  messages?: CoreMessage[];
  prompt?: string | CoreMessage[];
  system?: string;
  tools?: Record<string, ToolLike>;
  [key: string]: unknown;
}

export interface GenerateTextResult {
  text: string;
  [key: string]: unknown;
}

export interface StreamTextParams extends GenerateTextParams {}

export interface StreamTextChunk {
  type: string;
  /** v5+ */
  text?: string;
  /** v4 */
  textDelta?: string;
  [key: string]: unknown;
}

export interface StreamTextResult {
  fullStream?: AsyncIterable<StreamTextChunk>;
  stream?: AsyncIterable<StreamTextChunk>;
  textStream?: AsyncIterable<string>;
  [key: string]: unknown;
}

export interface WrapOptions {
  /** Share one session (vault) across calls, for multi-turn conversations. */
  session?: Session;
}

type GenerateFn<P, R> = (params: P) => PromiseLike<R>;
type StreamFn<P, R> = (params: P) => R | PromiseLike<R>;

const isObj = (v: unknown): v is Obj => typeof v === "object" && v !== null;
const isPromiseLike = (v: unknown): v is PromiseLike<unknown> =>
  isObj(v) && typeof (v as { then?: unknown }).then === "function";
const isAsyncIterable = (v: unknown): v is AsyncIterable<unknown> =>
  isObj(v) && typeof (v as { [Symbol.asyncIterator]?: unknown })[Symbol.asyncIterator] === "function";

// ── Request side ──────────────────────────────────────────────────────────────

async function sanitizePart(part: Obj, session: Session): Promise<Obj> {
  const p = { ...part };
  if (p.type === "text" && typeof p.text === "string") p.text = await session.anonymize(p.text);
  if (p.type === "tool-call") {
    if ("input" in p) p.input = await anonymizeDeep(p.input, session); // v5+
    if ("args" in p) p.args = await anonymizeDeep(p.args, session); // v4
  }
  if (p.type === "tool-result") {
    const out = p.output; // v5+: { type: "text" | "json" | ..., value }
    if (isObj(out) && "value" in out) p.output = { ...out, value: await anonymizeDeep(out.value, session) };
    if ("result" in p) p.result = await anonymizeDeep(p.result, session); // v4
  }
  return p;
}

async function sanitizeMessages(session: Session, messages: CoreMessage[]): Promise<CoreMessage[]> {
  const out: CoreMessage[] = [];
  for (const msg of messages) {
    if (typeof msg.content === "string") {
      out.push({ ...msg, content: await session.anonymize(msg.content) });
    } else if (Array.isArray(msg.content)) {
      const parts = [];
      for (const part of msg.content) parts.push(await sanitizePart(part as Obj, session));
      out.push({ ...msg, content: parts as CoreMessage["content"] });
    } else {
      out.push(msg);
    }
  }
  return out;
}

function wrapTools(tools: Record<string, ToolLike>, session: Session): Record<string, ToolLike> {
  const wrapped: Record<string, ToolLike> = {};
  for (const [name, tool] of Object.entries(tools)) {
    const execute = tool.execute;
    if (typeof execute !== "function") {
      wrapped[name] = tool;
      continue;
    }
    wrapped[name] = {
      ...tool,
      // The model writes placeholders; the tool needs the real values.
      // Its output goes back to the model, so it is anonymized again.
      execute: (input: unknown, options?: unknown) => {
        const result = execute.call(tool, deanonymizeDeep(input, session), options);
        if (isAsyncIterable(result)) {
          return (async function* () {
            for await (const item of result) yield await anonymizeDeep(item, session);
          })();
        }
        return Promise.resolve(result).then((value) => anonymizeDeep(value, session));
      },
    };
  }
  return wrapped;
}

async function sanitizeParams<P extends GenerateTextParams>(session: Session, params: P): Promise<P> {
  const result: P = { ...params };
  if (typeof params.prompt === "string") result.prompt = await session.anonymize(params.prompt);
  else if (Array.isArray(params.prompt)) result.prompt = await sanitizeMessages(session, params.prompt);
  if (typeof params.system === "string") result.system = await session.anonymize(params.system);
  if (params.messages) result.messages = await sanitizeMessages(session, params.messages);
  if (params.tools) result.tools = wrapTools(params.tools, session);
  return result;
}

// ── Response side ─────────────────────────────────────────────────────────────

/** Restore a value that may be a plain value or a promise of one. */
function restoreValue(value: unknown, session: Session): unknown {
  if (isPromiseLike(value)) return Promise.resolve(value).then((v) => restoreValue(v, session));
  if (typeof value === "string") return session.deanonymize(value);
  if (Array.isArray(value)) return value.map((v) => (isObj(v) ? restorePart(v, session) : deanonymizeDeep(v, session)));
  return value;
}

/** Restore a tool call / tool result / content part. */
function restorePart(part: Obj, session: Session): Obj {
  const p = { ...part };
  for (const key of ["text", "textDelta"]) {
    if (typeof p[key] === "string") p[key] = session.deanonymize(p[key] as string);
  }
  for (const key of ["input", "args", "output", "result"]) {
    if (key in p) p[key] = deanonymizeDeep(p[key], session);
  }
  return p;
}

const RESTORED_FIELDS = new Set(["text", "toolCalls", "toolResults", "staticToolCalls", "dynamicToolCalls", "content"]);

function restoreResult<R extends object>(result: R, session: Session, extra: (prop: string) => unknown = () => undefined): R {
  // A Proxy, not `{ ...result }`: SDK results expose fields as prototype getters.
  return new Proxy(result, {
    get(target, prop, receiver) {
      if (typeof prop === "string") {
        const special = extra(prop);
        if (special !== undefined) return special;
        if (RESTORED_FIELDS.has(prop)) return restoreValue(Reflect.get(target, prop, target), session);
      }
      const value = Reflect.get(target, prop, target);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
}

/** Restore a full stream of parts (text deltas, tool calls, tool results...). */
async function* restoreParts(session: Session, stream: AsyncIterable<StreamTextChunk>): AsyncGenerator<StreamTextChunk> {
  const text = new Map<string, { r: StreamDeanonymizer; field: "text" | "textDelta" }>();
  const toolInput = new Map<string, StreamDeanonymizer>();

  const flushText = function* (only?: string): Generator<StreamTextChunk> {
    for (const [key, { r, field }] of text) {
      if (only !== undefined && key !== only) continue;
      const rest = r.flush();
      if (!rest) continue;
      yield key === "" ? { type: "text-delta", [field]: rest } : { type: "text-delta", id: key, [field]: rest };
    }
  };
  const flushToolInput = function* (id: string): Generator<StreamTextChunk> {
    const rest = toolInput.get(id)?.flush();
    if (rest) yield { type: "tool-input-delta", id, delta: rest };
  };

  for await (const part of stream) {
    switch (part.type) {
      case "text-delta": {
        const field = typeof part.text === "string" ? "text" : "textDelta";
        const delta = part[field];
        if (typeof delta !== "string") {
          yield part;
          break;
        }
        const key = typeof part.id === "string" ? part.id : "";
        let entry = text.get(key);
        if (!entry) text.set(key, (entry = { r: new StreamDeanonymizer(session), field }));
        const out = entry.r.feed(delta);
        if (out) yield { ...part, [field]: out };
        break;
      }
      case "text-end":
        yield* flushText(typeof part.id === "string" ? part.id : "");
        yield part;
        break;
      case "tool-input-delta": {
        const id = String(part.id ?? "");
        let r = toolInput.get(id);
        if (!r) toolInput.set(id, (r = new StreamDeanonymizer(session, jsonStringEscape)));
        const out = typeof part.delta === "string" ? r.feed(part.delta) : "";
        if (out) yield { ...part, delta: out };
        break;
      }
      case "tool-input-end":
        yield* flushToolInput(String(part.id ?? ""));
        yield part;
        break;
      case "tool-call":
      case "tool-result":
        yield restorePart(part, session) as StreamTextChunk;
        break;
      case "finish":
      case "finish-step":
      case "step-finish":
        yield* flushText();
        yield part;
        break;
      default:
        yield part;
    }
  }
  yield* flushText();
  for (const id of toolInput.keys()) yield* flushToolInput(id);
}

async function* restoreTextStream(session: Session, stream: AsyncIterable<string>): AsyncGenerator<string> {
  const r = new StreamDeanonymizer(session);
  for await (const piece of stream) {
    const out = r.feed(piece);
    if (out) yield out;
  }
  const rest = r.flush();
  if (rest) yield rest;
}

function textResponse(stream: AsyncIterable<string>, init?: ResponseInit): Response {
  const encoder = new TextEncoder();
  const iterator = stream[Symbol.asyncIterator]();
  const body = new ReadableStream<Uint8Array>({
    async pull(controller) {
      const { value, done } = await iterator.next();
      if (done) controller.close();
      else controller.enqueue(encoder.encode(value));
    },
    async cancel() {
      await iterator.return?.();
    },
  });
  const headers = new Headers(init?.headers);
  if (!headers.has("content-type")) headers.set("content-type", "text/plain; charset=utf-8");
  return new Response(body, { ...init, status: init?.status ?? 200, headers });
}

// ── wrapGenerate ──────────────────────────────────────────────────────────────

/**
 * Wrap `generateText` with automatic PII sanitization (see module docs).
 *
 * @param sanitizer - A configured {@link Sanitizer} instance.
 * @param generateFn - The `generateText` function from the `ai` package.
 * @param options - `{ session }` to share one vault across calls.
 */
export function wrapGenerate<P extends GenerateTextParams, R extends object>(
  sanitizer: Sanitizer,
  generateFn: GenerateFn<P, R>,
  options: WrapOptions = {},
): (params: P) => Promise<R> {
  return async (params: P): Promise<R> => {
    const session = options.session ?? sanitizer.session();
    const result = await generateFn(await sanitizeParams(session, params));
    return restoreResult(result, session);
  };
}

// ── wrapStream ────────────────────────────────────────────────────────────────

/**
 * Wrap `streamText` with automatic PII sanitization (see module docs).
 *
 * The wrapped function is async (the prompt is sanitized first), so
 * `await` it: `const result = await safeStream(params)`.
 *
 * @param sanitizer - A configured {@link Sanitizer} instance.
 * @param streamFn - The `streamText` function from the `ai` package.
 * @param options - `{ session }` to share one vault across calls.
 */
export function wrapStream<P extends StreamTextParams, R extends object>(
  sanitizer: Sanitizer,
  streamFn: StreamFn<P, R>,
  options: WrapOptions = {},
): (params: P) => Promise<R> {
  return async (params: P): Promise<R> => {
    const session = options.session ?? sanitizer.session();
    const result = await streamFn(await sanitizeParams(session, params));
    const read = (prop: string): unknown => Reflect.get(result, prop, result);

    return restoreResult(result, session, (prop) => {
      if (prop === "stream" || prop === "fullStream") {
        const original = read(prop);
        return isAsyncIterable(original)
          ? restoreParts(session, original as AsyncIterable<StreamTextChunk>)
          : undefined;
      }
      if (prop === "textStream") {
        const original = read("textStream");
        return isAsyncIterable(original) ? restoreTextStream(session, original as AsyncIterable<string>) : undefined;
      }
      if (prop === "toTextStreamResponse") {
        return (init?: ResponseInit) =>
          textResponse(restoreTextStream(session, read("textStream") as AsyncIterable<string>), init);
      }
      return undefined;
    });
  };
}

// ── Convenience re-export ─────────────────────────────────────────────────────

export { type Sanitizer, type Session };
