/**
 * OpenAI SDK integration for prompt-sanitizer (JavaScript/TypeScript).
 *
 * Wraps an `OpenAI`, `AzureOpenAI` or compatible client so that every
 * `chat.completions.create` call automatically:
 *
 * 1. Anonymizes the request: message `content` (strings and text parts),
 *    assistant `tool_calls[].function.arguments` and legacy
 *    `function_call.arguments` from earlier turns, and `tool` results.
 * 2. Restores originals in the response: message `content` and the
 *    arguments of tool calls the model makes — your tools receive the real
 *    values while OpenAI only ever saw placeholders.
 * 3. Does the same for streams (`stream: true`), restoring placeholders and
 *    synthetic values even when they are split across chunks.
 *
 * @example
 * ```ts
 * import OpenAI from "openai";
 * import { Sanitizer } from "prompt-sanitizer";
 * import { wrap } from "prompt-sanitizer/integrations/openai";
 *
 * const client = wrap(new OpenAI(), new Sanitizer());
 * const response = await client.chat.completions.create({
 *   model: "gpt-5.5",
 *   messages: [{ role: "user", content: "My email is alice@example.com" }],
 * });
 * console.log(response.choices[0].message.content); // real email restored
 *
 * const stream = await client.chat.completions.create({ ...params, stream: true });
 * for await (const chunk of stream) process.stdout.write(chunk.choices[0]?.delta?.content ?? "");
 * ```
 *
 * Multi-turn: each call uses a fresh session unless you pass
 * `{ session }` to {@link wrap}, which shares one vault across calls.
 */

import type { Sanitizer } from "../sanitizer.js";
import type { Session } from "../session.js";
import {
  StreamDeanonymizer,
  anonymizeDeep,
  jsonStringEscape,
} from "../streaming.js";

type AnyOpenAIClient = {
  chat: {
    completions: {
      create(params: Record<string, unknown>): unknown;
    };
  };
  [key: string]: unknown;
};

type Obj = Record<string, unknown>;

type OpenAIMessage = {
  role: string;
  content?: string | Array<{ type: string; text?: string; [key: string]: unknown }> | null;
  tool_calls?: Array<{ function?: { arguments?: string; [key: string]: unknown }; [key: string]: unknown }>;
  function_call?: { arguments?: string; [key: string]: unknown };
  [key: string]: unknown;
};

export interface WrapOptions {
  /** Share one session (vault) across calls, for multi-turn conversations. */
  session?: Session;
}

const isObj = (v: unknown): v is Obj => typeof v === "object" && v !== null;

// ── Request side ──────────────────────────────────────────────────────────────

async function anonymizeArguments(args: string, session: Session): Promise<string> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(args);
  } catch {
    return session.anonymize(args);
  }
  return JSON.stringify(await anonymizeDeep(parsed, session));
}

async function sanitizeFunction<T extends { arguments?: string }>(fn: T, session: Session): Promise<T> {
  if (typeof fn.arguments !== "string") return fn;
  return { ...fn, arguments: await anonymizeArguments(fn.arguments, session) };
}

/** @internal exported for tests */
export async function sanitizeMessages(
  messages: OpenAIMessage[],
  session: Session,
): Promise<OpenAIMessage[]> {
  const result: OpenAIMessage[] = [];
  for (const msg of messages) {
    const m: OpenAIMessage = { ...msg };
    if (typeof m.content === "string") {
      m.content = await session.anonymize(m.content);
    } else if (Array.isArray(m.content)) {
      const parts = [];
      for (const part of m.content) {
        parts.push(
          part.type === "text" && typeof part.text === "string"
            ? { ...part, text: await session.anonymize(part.text) }
            : part,
        );
      }
      m.content = parts;
    }
    if (Array.isArray(m.tool_calls)) {
      const calls = [];
      for (const tc of m.tool_calls) {
        calls.push(tc.function ? { ...tc, function: await sanitizeFunction(tc.function, session) } : tc);
      }
      m.tool_calls = calls;
    }
    if (m.function_call) m.function_call = await sanitizeFunction(m.function_call, session);
    result.push(m);
  }
  return result;
}

// ── Response side ─────────────────────────────────────────────────────────────

// Placeholders sit inside JSON string literals, so originals are JSON-escaped
// on insertion — a restored value with quotes/newlines keeps the JSON valid.
const restoreArguments = (args: string, session: Session): string =>
  session.vault.restore(args, jsonStringEscape);

function deanonymizeMessage(msg: Obj, session: Session): void {
  if (typeof msg.content === "string") msg.content = session.deanonymize(msg.content);
  if (Array.isArray(msg.tool_calls)) {
    for (const tc of msg.tool_calls) {
      const fn = isObj(tc) ? tc.function : undefined;
      if (isObj(fn) && typeof fn.arguments === "string") {
        fn.arguments = restoreArguments(fn.arguments, session);
      }
    }
  }
  const fc = msg.function_call;
  if (isObj(fc) && typeof fc.arguments === "string") {
    fc.arguments = restoreArguments(fc.arguments, session);
  }
}

function deanonymizeResponse<T>(response: T, session: Session): T {
  const choices = isObj(response) && Array.isArray(response.choices) ? response.choices : [];
  for (const choice of choices) {
    if (isObj(choice) && isObj(choice.message)) deanonymizeMessage(choice.message, session);
  }
  return response;
}

/** Per-stream state: one restorer per choice's content and per tool call. */
class ChunkRestorer {
  private readonly _content = new Map<number, StreamDeanonymizer>();
  private readonly _args = new Map<string, StreamDeanonymizer>();

  constructor(private readonly _session: Session) {}

  process(chunk: Obj): Obj {
    const choices = Array.isArray(chunk.choices) ? chunk.choices : [];
    choices.forEach((choice: unknown, pos: number) => {
      if (!isObj(choice) || !isObj(choice.delta)) return;
      const ci = typeof choice.index === "number" ? choice.index : pos;
      const delta = choice.delta;
      const finished = choice.finish_reason != null;

      if (typeof delta.content === "string" || (finished && this._content.has(ci))) {
        let r = this._content.get(ci);
        if (!r) this._content.set(ci, (r = new StreamDeanonymizer(this._session)));
        let out = r.feed(typeof delta.content === "string" ? delta.content : "");
        if (finished) out += r.flush();
        delta.content = out;
      }

      if (Array.isArray(delta.tool_calls)) {
        delta.tool_calls.forEach((tc: unknown, tpos: number) => {
          if (!isObj(tc) || !isObj(tc.function) || typeof tc.function.arguments !== "string") return;
          const key = `${ci}:${typeof tc.index === "number" ? tc.index : tpos}`;
          let r = this._args.get(key);
          if (!r) this._args.set(key, (r = new StreamDeanonymizer(this._session, jsonStringEscape)));
          tc.function.arguments = r.feed(tc.function.arguments);
        });
      }

      if (finished) {
        const extra = this._flushArgs(ci);
        if (extra.length) delta.tool_calls = [...(Array.isArray(delta.tool_calls) ? delta.tool_calls : []), ...extra];
      }
    });
    return chunk;
  }

  private _flushArgs(ci: number): Obj[] {
    const out: Obj[] = [];
    for (const [key, r] of this._args) {
      const [c, ti] = key.split(":").map(Number);
      if (c !== ci) continue;
      const text = r.flush();
      if (text) out.push({ index: ti, function: { arguments: text } });
    }
    return out;
  }

  /** A final chunk carrying text still buffered when the stream ended early. */
  leftover(): Obj | null {
    const choices = new Map<number, Obj>();
    const deltaFor = (ci: number): Obj => {
      if (!choices.has(ci)) choices.set(ci, { index: ci, delta: {}, finish_reason: null });
      return choices.get(ci)!.delta as Obj;
    };
    for (const [ci, r] of this._content) {
      const text = r.flush();
      if (text) deltaFor(ci).content = text;
    }
    for (const ci of new Set([...this._args.keys()].map((k) => Number(k.split(":")[0])))) {
      const extra = this._flushArgs(ci);
      if (extra.length) deltaFor(ci).tool_calls = extra;
    }
    return choices.size ? { object: "chat.completion.chunk", choices: [...choices.values()] } : null;
  }
}

async function* restoreStream(stream: AsyncIterable<Obj>, session: Session): AsyncGenerator<Obj> {
  const restorer = new ChunkRestorer(session);
  for await (const chunk of stream) yield restorer.process(chunk);
  const last = restorer.leftover();
  if (last) yield last;
}

// ── Proxies ───────────────────────────────────────────────────────────────────

class SanitizedCompletions {
  constructor(
    private readonly _completions: AnyOpenAIClient["chat"]["completions"],
    private readonly _sanitizer: Sanitizer,
    private readonly _session: Session | undefined,
  ) {}

  async create(params: Record<string, unknown>): Promise<unknown> {
    const session = this._session ?? this._sanitizer.session();
    const messages = (params.messages ?? []) as OpenAIMessage[];
    const callParams = { ...params, messages: await sanitizeMessages(messages, session) };
    const result = await this._completions.create(callParams);

    if (params.stream) {
      const stream = result as AsyncIterable<Obj> & Obj;
      const restored = restoreStream(stream, session);
      // Keep the SDK's abort handle reachable (`stream.controller.abort()`).
      if ("controller" in stream) Object.assign(restored, { controller: stream.controller });
      return restored;
    }
    return deanonymizeResponse(result, session);
  }
}

function createProxy(client: AnyOpenAIClient, sanitizer: Sanitizer, options: WrapOptions): AnyOpenAIClient {
  const completions = new SanitizedCompletions(client.chat.completions, sanitizer, options.session);
  const completionsProxy = new Proxy(completions, {
    get(target, prop) {
      if (prop === "create") return target.create.bind(target);
      return (client.chat.completions as unknown as Obj)[prop as string];
    },
  });
  const chatProxy = new Proxy(client.chat, {
    get(target, prop) {
      if (prop === "completions") return completionsProxy;
      return (target as unknown as Obj)[prop as string];
    },
  });
  return new Proxy(client, {
    get(target, prop) {
      if (prop === "chat") return chatProxy;
      return target[prop as string];
    },
  });
}

// ── Public API ────────────────────────────────────────────────────────────────

/**
 * Wrap an OpenAI SDK client with automatic PII sanitization.
 *
 * @param client - An instantiated `OpenAI`, `AzureOpenAI`, or compatible client.
 * @param sanitizer - A `Sanitizer` instance.
 * @param options - `{ session }` to share one vault across calls.
 * @returns A proxy client that sanitizes all `chat.completions.create` calls,
 *   including streaming and tool calls; everything else passes through.
 */
export function wrap<T extends AnyOpenAIClient>(
  client: T,
  sanitizer: Sanitizer,
  options: WrapOptions = {},
): T {
  return createProxy(client, sanitizer, options) as T;
}
