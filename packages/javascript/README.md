# prompt sanitizer

TypeScript-first PII sanitization for LLM pipelines in Node.js.

- **npm:** `prompt-sanitizer`
- **Node:** `>= 22`
- **Required deps:** none in `Mode.FAST`
- **Optional extras:** `@huggingface/transformers` for NER, `@faker-js/faker` for realistic synthetic replacements
- **Formats:** ESM + CJS + bundled `.d.ts`
- **Exports:** main entrypoint + integration sub-paths

## What's new in the next release

- **SMART mode now uses [OpenAI Privacy Filter](https://huggingface.co/openai/privacy-filter)**
  through transformers.js 4.
  - It finds names, addresses, emails, phone numbers, URLs, dates, account numbers
    and other secrets.
  - It gives exactly the same results as the Python package.
  - See [NER](#ner--modesmart).
- **Entity names and patterns match Python and Ruby.** They come from one shared
  spec. There are new detections (passwords, more card types and API keys) and
  fewer false positives.
- **`withSanitizer()` for Next.js route handlers.** This replaces the old
  middleware, which looped on itself.
- **Vercel AI SDK v5 to v7, and tool calls** in both the Vercel and OpenAI
  wrappers.
- **Node.js 22 or later.**

Some of these changes are breaking:
- Install `@huggingface/transformers` 4.2+ yourself.
- SMART no longer reports `ORGANIZATION` or `LOCATION`.
- The old entity names are deprecated aliases.

Details are in the [changelog](https://github.com/jeslor/prompt-sanitizer/blob/main/packages/javascript/CHANGELOG.md).

## Install

Base install:

```bash
npm install prompt-sanitizer
```

Optional NER for `Mode.SMART` / `Mode.FULL` (transformers.js 4.2 or later):

```bash
npm install prompt-sanitizer @huggingface/transformers
```

Optional realistic synthetic replacements:

```bash
npm install prompt-sanitizer @faker-js/faker
```

Everything:

```bash
npm install prompt-sanitizer @huggingface/transformers @faker-js/faker
```

## Quick start

```ts
import { Mode, Sanitizer } from "prompt-sanitizer";
const sanitizer = new Sanitizer({ mode: Mode.FAST });
const result = await sanitizer.sanitize(
  "Contact alice@example.com or 555-123-4567",
);
console.log(result.text);
console.log(result.tokens);
console.log(result.entities.length > 0); // has PII?
console.log(result.score); // 0.0 - 1.0
```

## Why this package

- **LLM-native:** sanitize before the model, restore after the model
- **Tiered modes:** FAST, SMART, FULL
- **Zero required dependencies:** safe default install path
- **TypeScript-first:** typed public API with ESM and CJS support
- **Framework-ready:** Vercel AI, Express, Next.js, LangChain.js, LlamaIndex.TS

## Export map

```txt
.
./integrations/openai
./integrations/vercel-ai
./integrations/express
./integrations/nextjs
./integrations/langchain
./integrations/llamaindex
```

## Modes

| Mode         | Use case                          | Extra install               | Detection stack              |
| ------------ | --------------------------------- | --------------------------- | ---------------------------- |
| `Mode.FAST`  | fastest path, serverless defaults | none                        | regex + secrets              |
| `Mode.SMART` | stronger unstructured detection   | `@huggingface/transformers` | FAST + NER                   |
| `Mode.FULL`  | NER + audit logging               | `@huggingface/transformers` | SMART + automatic `AuditLog` |

### `Mode.FAST`

```ts
import { Mode, Sanitizer } from "prompt-sanitizer";
const sanitizer = new Sanitizer({ mode: Mode.FAST, onDetect: "redact" });
const result = await sanitizer.sanitize(
  "Card 4111 1111 1111 1111, token sk-test-123456",
);
console.log(result.text);
console.log(result.entities.map((e) => e.entityType));
```

### `Mode.SMART`

```ts
import { Mode, Sanitizer } from "prompt-sanitizer";
const sanitizer = new Sanitizer({ mode: Mode.SMART });
const result = await sanitizer.sanitize(
  "Hi, I'm Alice Walker and I live at 221B Baker Street, London NW1 6XE.",
);
console.log(result.text);
// Hi, I'm [PERSON_1] and I live at [ADDRESS_1].
```

### `Mode.FULL`

```ts
import { AuditLog, Mode, Sanitizer } from "prompt-sanitizer";
const audit = new AuditLog();
const sanitizer = new Sanitizer({ mode: Mode.FULL, auditLog: audit });
await sanitizer.sanitize("Email ceo@example.com and notify Acme Corp.");
console.log(audit.events());
console.log(audit.export({ format: "csv" }));
```

In `Mode.FULL`, if `@faker-js/faker` is installed, replacements are realistic fake values. FAST and SMART, and FULL without Faker, use placeholder tokens such as `[EMAIL_1]`.

## NER / `Mode.SMART`

SMART adds [OpenAI Privacy Filter](https://huggingface.co/openai/privacy-filter)
(Apache-2.0), a token classifier for PII, run in-process by transformers.js
on ONNX Runtime (Node.js or the browser). It finds what patterns cannot:
names, street addresses, private dates, account numbers and secrets written
in prose, plus emails, phone numbers and URLs. Where a pattern and the model
both match, the validated pattern wins (model confidences are capped at 0.9).

- **Download:** the q4 weights (about 0.9 GB) are fetched on first use, at a
  pinned revision, into transformers.js's cache (`env.cacheDir`; by default
  `node_modules/@huggingface/transformers/.cache`). Set `env.cacheDir` to keep
  them somewhere that survives reinstalls, or `env.localModelPath` with
  `env.allowRemoteModels = false` to load a local copy.
- **Speed:** roughly 50–150 ms for a short prompt on a laptop CPU with
  transformers.js 4.3 (older 4.x releases bundle a slower ONNX Runtime); long
  inputs run in 512-token windows.
- **Scope:** the model does not tag organizations or public places, so
  `ORGANIZATION` and `LOCATION` are not reported. It is trained mainly on
  English.
- **Missing dependency:** with `nerSilent: true` (the default) SMART warns once
  and runs as FAST; `nerSilent: false` throws instead.

Options, or a shared engine so the model loads once:

```ts
import { Mode, NerEngine, Sanitizer } from "prompt-sanitizer";

const ner = new NerEngine({
  dtype: "q4",        // "q4" (default), "q4f16", "quantized", "fp16", "fp32"
  device: "webgpu",   // optional; passed to transformers.js
  // model: "me/fine-tuned-privacy-filter",  // a compatible checkpoint
});
const a = new Sanitizer({ mode: Mode.SMART, ner });
const b = new Sanitizer({ mode: Mode.FULL, ner });

// or inline options:
const c = new Sanitizer({ mode: Mode.SMART, ner: { dtype: "q4f16" } });
```

Free model memory:

```ts
await sanitizer.dispose();
```

## Sessions: anonymize now, deanonymize later

Sessions keep a stable mapping so the same PII becomes the same replacement across a conversation.

```ts
import { Sanitizer } from "prompt-sanitizer";
const sanitizer = new Sanitizer();
const session = sanitizer.session("chat-42");
const clean = await session.anonymize(
  "Alice's email is alice@example.com. Draft a reply.",
);
const llmReply = `I will contact ${clean} today.`;
const finalReply = session.deanonymize(llmReply);
console.log(clean);
console.log(finalReply);
```

Useful members: `anonymize()`, `anonymizeWithResult()`, `deanonymize()`, `reset()`, `size`, `mapping`, `sessionId`.

### Persisting sessions across restarts

By default a session's vault lives only in process memory. Pass a `VaultStore` to reattach to the same mapping later by `sessionId` — e.g. after a worker restart or serverless cold start:

```ts
import { FileVaultStore } from "prompt-sanitizer";

const store = new FileVaultStore("./vault-data");
const session = await sanitizer.session("chat-42", { store }); // async: loads any existing snapshot first
const clean = await session.anonymize("Alice's email is alice@example.com");
await session.persist();

// ...later, possibly in a new process:
const resumed = await sanitizer.session("chat-42", { store });
const finalReply = resumed.deanonymize(llmReply);
```

`InMemoryVaultStore` is the zero-dependency, same-process reference store; `FileVaultStore` persists to disk (Node builtins only). Pass `{ store, autoPersist: true }` to persist automatically after every `anonymize()` call instead of calling `persist()` yourself. No store is active unless you pass one.

## `guard()`

Wrap a function so all string arguments are sanitized before invocation.

```ts
import { Sanitizer } from "prompt-sanitizer";
const sanitizer = new Sanitizer();
const safeCall = sanitizer.guard(
  async (prompt: string) => `Model saw: ${prompt}`,
  "redact",
);
console.log(await safeCall("Reach me at jane@example.com"));
```

`onDetect` values: `"redact"`, `"warn"`, `"block"`.

## Custom entities

Use `addEntity()` for domain-specific identifiers.

```ts
import { Sanitizer } from "prompt-sanitizer";
const sanitizer = new Sanitizer();
sanitizer.addEntity("EMPLOYEE_ID", /EMP-\d{6}/g, {
  confidence: 0.98,
  validator: (match) => match.startsWith("EMP-"),
});
const result = await sanitizer.sanitize(
  "Reviewer EMP-123456 approved the request.",
);
console.log(result.text);
console.log(result.entities);
```

## Audit logging

`AuditLog` records detection events without storing raw PII.

```ts
import { AuditLog, Mode, Sanitizer } from "prompt-sanitizer";
const audit = new AuditLog();
const sanitizer = new Sanitizer({ mode: Mode.FULL, auditLog: audit });
await sanitizer.sanitize("alice@example.com logged in from 203.0.113.10");
console.log(audit.events());
console.log(audit.export({ format: "json" }));
console.log(audit.export({ format: "csv", since: "1h" }));
```

Recorded fields include timestamp, entity type, confidence, detection layer, redaction method, hashed value fingerprint, and optional session ID.

## Vercel AI SDK

Works with AI SDK v4 through v7.

```ts
import { openai } from "@ai-sdk/openai";
import { generateText, streamText, tool } from "ai";
import { Sanitizer } from "prompt-sanitizer";
import { wrapGenerate, wrapStream } from "prompt-sanitizer/integrations/vercel-ai";

const sanitizer = new Sanitizer();
const safeStreamText = wrapStream(sanitizer, streamText);

const result = await safeStreamText({
  model: openai("gpt-5.5"),
  prompt: "Email Alice at alice@example.com and summarize the request.",
});
for await (const text of result.textStream) process.stdout.write(text);
// or: result.stream, await result.text, result.toTextStreamResponse()
```

What gets sanitized and restored:

- **In:** `prompt`, `system`, `messages` — including tool-call inputs and
  tool results already in the history.
- **Tools:** each tool's `execute` receives the **real** values (the model's
  placeholders are restored first), and its output is anonymized before it
  goes back to the model.
- **Out:** `text`, `toolCalls`, `toolResults`, and for streams `stream` /
  `fullStream`, `textStream` and `toTextStreamResponse()`. Values split across
  stream chunks are restored correctly.
- **Not restored:** UI-message helpers such as `toUIMessageStreamResponse()`
  pass through and show placeholders. In Next.js, wrap the route with
  [`withSanitizer`](#nextjs), which restores the HTTP response instead.

Pass `{ session }` as the third argument to share one vault across turns.

## OpenAI SDK

```ts
import OpenAI from "openai";
import { Sanitizer } from "prompt-sanitizer";
import { wrap } from "prompt-sanitizer/integrations/openai";

const client = wrap(new OpenAI(), new Sanitizer());
const res = await client.chat.completions.create({
  model: "gpt-5.5",
  messages: [{ role: "user", content: "Email alice@example.com about the refund" }],
  tools,
});
// res.choices[0].message.content and tool_calls[].function.arguments
// contain the real email; OpenAI only saw a placeholder.
```

Covers message content, tool-call arguments (both directions, kept valid
JSON) and tool results, with or without `stream: true`. Pass
`wrap(client, sanitizer, { session })` for multi-turn conversations.

## Streams from any other SDK

```ts
import { StreamDeanonymizer } from "prompt-sanitizer";

const restorer = new StreamDeanonymizer(session);
for await (const piece of myStream) process.stdout.write(restorer.feed(piece));
process.stdout.write(restorer.flush());
```

## Express.js

```ts
import express from "express";
import { Mode, Sanitizer } from "prompt-sanitizer";
import { createExpressMiddleware } from "prompt-sanitizer/integrations/express";
const app = express();
const sanitizer = new Sanitizer({ mode: Mode.SMART });
app.use(express.json());
app.use(
  createExpressMiddleware(sanitizer, {
    routes: ["/api/chat"],
    fields: ["prompt", "message"],
  }),
);
```

The middleware sanitizes configured request fields and restores values in JSON or string responses.

## Next.js

Wrap App Router route handlers with `withSanitizer`. The handler receives the request with its JSON body anonymized; its response is restored before it reaches the client. JSON responses are restored value by value; text responses and event streams (including AI SDK `toUIMessageStreamResponse()`) are restored chunk by chunk as they stream.

```ts
// app/api/chat/route.ts
import { Sanitizer } from "prompt-sanitizer";
import { withSanitizer } from "prompt-sanitizer/integrations/nextjs";
import { streamText, convertToModelMessages } from "ai";

const sanitizer = new Sanitizer();

export const POST = withSanitizer(sanitizer, async (req) => {
  const { messages } = await req.json(); // PII already replaced
  const result = streamText({ model, messages: convertToModelMessages(messages) });
  return result.toUIMessageStreamResponse(); // restored on the way out
});
```

Options: `fields` (top-level body fields to anonymize; default `prompt`, `messages`, `input`, `query`, `content`, `text`) and `getSession(request)` to reuse a persisted session across turns. Message arrays are handled whether each message has `content` (a string or text parts) or `parts` (AI SDK UI messages).

`createNextjsMiddleware` is deprecated. Next.js middleware (`proxy.ts` in Next.js 16) cannot rewrite request bodies, so it forwards the rewritten request with `fetch()`, an extra round trip. Before 1.2 it also forwarded requests it did not handle, which sent them back through the middleware in an endless loop; upgrade or switch to `withSanitizer`.

## LangChain.js

```ts
import {
  PromptSanitizerRunnable,
  SanitizedChain,
  SanitizedLLM,
} from "prompt-sanitizer/integrations/langchain";
```

Runnable example:

```ts
const sanitizeStep = new PromptSanitizerRunnable(sanitizer);
const cleanPrompt = await sanitizeStep.invoke("My email is alice@example.com");
```

LLM wrapper example:

```ts
import { ChatOpenAI } from "@langchain/openai";
import { SanitizedLLM } from "prompt-sanitizer/integrations/langchain";
const llm = new ChatOpenAI({ model: "gpt-5.5" });
const safeLLM = new SanitizedLLM(llm, sanitizer);
const reply = await safeLLM.invoke(
  "Contact alice@example.com with the summary.",
);
console.log(reply);
```

## LlamaIndex.TS

```ts
import {
  PromptSanitizerNodePostprocessor,
  PromptSanitizerQueryTransform,
} from "prompt-sanitizer/integrations/llamaindex";
const transform = new PromptSanitizerQueryTransform(sanitizer);
const cleanQuery = await transform.transform(
  "Find records mentioning alice@example.com",
);
const postprocessor = new PromptSanitizerNodePostprocessor(sanitizer, {
  preserveOriginal: true,
});
const nodes = await postprocessor.postprocessNodes([
  {
    node: { text: "Alice (alice@example.com) approved the request." },
    score: 0.92,
  },
]);
console.log(nodes[0].node.text);
console.log(nodes[0].node.metadata?.__original_text);
```

## TypeScript API

### `Sanitizer`

```ts
new Sanitizer(options?: SanitizerOptions)
```

```ts
interface SanitizerOptions {
  mode?: Mode;
  locale?: string;
  entities?: EntityType[];
  onDetect?: "redact" | "warn" | "block";
  auditLog?: AuditLog | boolean;
  ner?: NerEngine | NerEngineOptions; // { model, revision, dtype, device, silent }
  nerModel?: string;
  nerSilent?: boolean;
}
```

Key members:

- `sanitize(text: string): Promise<SanitizeResult>`
- `sanitizeBatch(texts: string[]): Promise<SanitizeResult[]>`
- `session(sessionId?: string): Session`
- `addEntity(name: string, pattern: RegExp, options?: AddEntityOptions): void`
- `guard(fn, onDetect?): wrappedFn`
- `audit: AuditLog | null`
- `ner: NerEngine | null`
- `dispose(): Promise<void>`

### `SanitizeResult`

```ts
interface SanitizeResult {
  text: string;
  original: string;
  entities: DetectedEntity[];
  tokens: Record<string, string>;
  score: number;
}
```

Use `result.entities.length > 0` as your `hasPii` check.

### `DetectedEntity`

```ts
interface DetectedEntity {
  entityType: EntityType;
  value: string;
  start: number;
  end: number;
  confidence: number;
  layer: string;
  replacement?: string;
}
```

### `Session`

```ts
class Session {
  anonymize(text: string): Promise<string>;
  anonymizeWithResult(text: string): Promise<SanitizeResult>;
  deanonymize(text: string): string;
  reset(): void;
  readonly size: number;
  readonly mapping: Record<string, string>;
  readonly sessionId?: string;
}
```

### `Vault`

```ts
class Vault {
  add(original: string, replacement: string): string;
  getReplacement(original: string): string | undefined;
  getOriginal(replacement: string): string | undefined;
  restore(text: string): string;
  clear(): void;
  readonly size: number;
  snapshot(): Record<string, string>;
}
```

### `AuditLog`

```ts
class AuditLog {
  record(event: AuditEvent): void;
  events(since?: string | Date): AuditEvent[];
  export(options?: ExportOptions): string;
  clear(): void;
  readonly size: number;
}
```

### `Mode`

```ts
enum Mode {
  FAST = "fast",
  SMART = "smart",
  FULL = "full",
}
```

### `EntityType`

Common built-in values:

The names are the same in the Python, JavaScript and Ruby packages; the canonical list is [`spec/entities.json`](https://github.com/jeslor/prompt-sanitizer/blob/main/spec/entities.json).

| Detected by                  | Entities |
| ---------------------------- | -------- |
| patterns (every mode)         | `EMAIL`, `PHONE`, `SSN`, `CREDIT_CARD`, `IBAN`, `CRYPTO_ADDRESS`, `IP_ADDRESS`, `MAC_ADDRESS`, `URL`, `DATE_OF_BIRTH`, `PASSPORT`, `ZIP_CODE` |
| secret patterns (every mode)  | `API_KEY`, `JWT`, `BEARER_TOKEN`, `AWS_ACCESS_KEY`, `AWS_SECRET_KEY`, `PRIVATE_KEY`, `DB_CONNECTION`, `PASSWORD` |
| local NER (SMART, FULL)       | `PERSON`, `ADDRESS`, `BANK_ACCOUNT`, `DATE`, `SECRET`, and also `EMAIL`, `PHONE`, `URL` |
| your own patterns             | `CUSTOM`, reported under your `label` (`addEntity`) |

Secrets are always replaced with placeholders (`[API_KEY_1]`), never with fake values. Fake values are used in FULL mode only; FAST and SMART use `[TYPE_N]` placeholders.

The patterns do not detect `DATE`: ordinary dates, order numbers and ticket IDs are left alone, because rewriting them changes what the model is reasoning about. In SMART and FULL mode the NER model reports dates it reads as personal (appointments, visits, unlabelled dates of birth) as `DATE`. It sometimes also catches dates that are not personal, such as a card expiry or "Q3 2026". To keep every plain date, pass an `entities` list that leaves `DATE` out. Register a pattern if you want every date redacted:

```ts
sanitizer.addEntity("DATE", /\b\d{4}-\d{2}-\d{2}\b/);
```

The 1.1 names `PERSON_NAME`, `JWT_TOKEN`, `DATABASE_URL`, `AWS_KEY`, `OAUTH_TOKEN` and `SECRET_KEY` are deprecated aliases with the canonical values (`EntityType.PERSON_NAME === EntityType.PERSON`). `GENDER`, `NATIONALITY` and `RELIGION` were never detected and will be removed in 2.0.


## Notes

- FAST is the best default for latency-sensitive paths
- SMART and FULL lazy-load the NER model on first use (a one-time ~0.9 GB download)
- `await sanitizer.dispose()` releases NER model memory
- missing `@faker-js/faker` does not break sanitization
- session-based flows are the safest way to preserve meaning across model calls

## License

MIT
