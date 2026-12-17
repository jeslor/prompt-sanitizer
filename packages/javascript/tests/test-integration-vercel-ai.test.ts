/**
 * Tests for the Vercel AI SDK integration.
 * All LLM calls are mocked — no real API keys needed.
 */
import { describe, it, expect, vi } from "vitest";
import { Sanitizer } from "../src/sanitizer.js";
import { wrapGenerate, wrapStream } from "../src/integrations/vercel-ai.js";
import type {
  GenerateTextParams,
  GenerateTextResult,
  StreamTextParams,
  StreamTextResult,
  StreamTextChunk,
} from "../src/integrations/vercel-ai.js";

// ── Mock helpers ──────────────────────────────────────────────────────────

function makeMockGenerateFn(response: string) {
  return vi.fn(async (_params: GenerateTextParams): Promise<GenerateTextResult> => ({
    text: response,
  }));
}

async function* makeChunkStream(chunks: string[]): AsyncGenerator<StreamTextChunk> {
  for (const textDelta of chunks) {
    yield { type: "text-delta", textDelta };
  }
}

function makeMockStreamFn(chunks: string[]) {
  return vi.fn(async (_params: StreamTextParams): Promise<StreamTextResult> => ({
    fullStream: makeChunkStream(chunks),
  }));
}

// ── wrapGenerate ──────────────────────────────────────────────────────────

describe("wrapGenerate", () => {
  it("sanitizes the prompt before calling generateFn", async () => {
    const sanitizer = new Sanitizer();
    const mockGenerate = makeMockGenerateFn("Sure, I can help!");
    const safeGenerate = wrapGenerate(sanitizer, mockGenerate);

    await safeGenerate({ prompt: "My email is alice@example.com, help me." });

    const calledWith = mockGenerate.mock.calls[0][0] as GenerateTextParams;
    expect(calledWith.prompt).not.toContain("alice@example.com");
  });

  it("deanonymizes the response text", async () => {
    const sanitizer = new Sanitizer();
    // The mock echoes the sanitized prompt back — the wrapper will deanonymize it
    const mockGenerate = vi.fn(async (params: GenerateTextParams): Promise<GenerateTextResult> => ({
      text: `I will send an email to ${params.prompt} right away.`,
    }));
    const safeGenerate = wrapGenerate(sanitizer, mockGenerate);
    const result = await safeGenerate({ prompt: "alice@example.com" });
    expect(result.text).toContain("alice@example.com");
  });

  it("sanitizes messages array", async () => {
    const sanitizer = new Sanitizer();
    const mockGenerate = makeMockGenerateFn("OK");
    const safeGenerate = wrapGenerate(sanitizer, mockGenerate);

    await safeGenerate({
      messages: [
        { role: "user", content: "My SSN is 123-45-6789" },
        { role: "system", content: "You are helpful" },
      ],
    });

    const calledWith = mockGenerate.mock.calls[0][0] as GenerateTextParams;
    const userMsg = (calledWith.messages as any[])[0];
    expect(userMsg.content).not.toContain("123-45-6789");
  });

  it("sanitizes the system prompt", async () => {
    const sanitizer = new Sanitizer();
    const mockGenerate = makeMockGenerateFn("OK");
    const safeGenerate = wrapGenerate(sanitizer, mockGenerate);

    await safeGenerate({
      system: "Contact us at support@company.com",
      prompt: "Hello",
    });

    const calledWith = mockGenerate.mock.calls[0][0] as GenerateTextParams;
    expect(calledWith.system).not.toContain("support@company.com");
  });

  it("passes through clean text unchanged (no false positives)", async () => {
    const sanitizer = new Sanitizer();
    const mockGenerate = makeMockGenerateFn("Sure!");
    const safeGenerate = wrapGenerate(sanitizer, mockGenerate);

    await safeGenerate({ prompt: "What is the capital of France?" });

    const calledWith = mockGenerate.mock.calls[0][0] as GenerateTextParams;
    expect(calledWith.prompt).toBe("What is the capital of France?");
  });
});

// ── wrapStream ────────────────────────────────────────────────────────────

describe("wrapStream", () => {
  it("sanitizes the prompt before streaming", async () => {
    const sanitizer = new Sanitizer();
    const mockStream = makeMockStreamFn(["Hello!"]);
    const safeStream = wrapStream(sanitizer, mockStream);

    await safeStream({ prompt: "My email is bob@test.com, help." });

    const calledWith = mockStream.mock.calls[0][0] as StreamTextParams;
    expect(calledWith.prompt).not.toContain("bob@test.com");
  });

  it("yields deanonymized text-delta chunks", async () => {
    const sanitizer = new Sanitizer();

    // The mock captures the sanitized prompt and echoes its content back as stream chunks
    const mockStream = vi.fn(async (params: StreamTextParams): Promise<StreamTextResult> => {
      const sanitizedPrompt = params.prompt as string;
      return { fullStream: makeChunkStream([`I can email `, sanitizedPrompt, ` for you.`]) };
    });
    const safeStream = wrapStream(sanitizer, mockStream);

    const result = await safeStream({ prompt: "alice@example.com" });
    const chunks: StreamTextChunk[] = [];
    for await (const chunk of result.fullStream) {
      chunks.push(chunk);
    }

    const fullText = chunks
      .filter((c) => c.type === "text-delta")
      .map((c) => c.textDelta)
      .join("");
    expect(fullText).toContain("alice@example.com");
  });

  it("passes through non-text-delta chunks unchanged", async () => {
    const sanitizer = new Sanitizer();

    async function* mixedStream(): AsyncGenerator<StreamTextChunk> {
      yield { type: "step-start" };
      yield { type: "text-delta", textDelta: "Hello!" };
      yield { type: "finish", finishReason: "stop" };
    }

    const mockStream = vi.fn(async (): Promise<StreamTextResult> => ({
      fullStream: mixedStream(),
    }));

    const safeStream = wrapStream(sanitizer, mockStream as any);
    const result = await safeStream({ prompt: "Say hello" });

    const chunks: StreamTextChunk[] = [];
    for await (const chunk of result.fullStream) {
      chunks.push(chunk);
    }

    expect(chunks.some((c) => c.type === "step-start")).toBe(true);
    expect(chunks.some((c) => c.type === "finish")).toBe(true);
  });

  it("flushes remaining buffer after stream ends", async () => {
    const sanitizer = new Sanitizer();

    // Simulate a stream that ends with a partial token in the buffer
    // by having a very simple complete token arrive in a single chunk
    const mockStream = makeMockStreamFn(["The answer is 42."]);
    const safeStream = wrapStream(sanitizer, mockStream);
    const result = await safeStream({ prompt: "What is 6 times 7?" });

    const chunks: StreamTextChunk[] = [];
    for await (const chunk of result.fullStream) {
      chunks.push(chunk);
    }

    const text = chunks
      .filter((c) => c.type === "text-delta")
      .map((c) => c.textDelta)
      .join("");
    expect(text).toBe("The answer is 42.");
  });
});

// ── AI SDK v5–v7 shapes ───────────────────────────────────────────────────────

describe("Vercel AI SDK v5+ shapes", () => {
  const EMAIL = "alice@corp.example";
  async function* parts<T>(items: T[]) {
    for (const i of items) yield i;
  }

  /** Mimics the SDK: fields are prototype getters, so `{...result}` loses them. */
  class FakeStreamResult {
    constructor(private readonly _text: string) {}
    private _chunks() {
      return this._text.match(/.{1,3}/gs) ?? [];
    }
    get stream() {
      return parts([
        { type: "text-start", id: "t1" },
        ...this._chunks().map((text) => ({ type: "text-delta", id: "t1", text })),
        { type: "text-end", id: "t1" },
        { type: "finish" },
      ]);
    }
    get fullStream() {
      return this.stream;
    }
    get textStream() {
      return parts(this._chunks());
    }
    get text() {
      return Promise.resolve(this._text);
    }
    toUIMessageStreamResponse() {
      return "untouched";
    }
  }

  const sentText = (params: any) => params.prompt as string;

  it("restores `stream`, `textStream` and `text` on a getter-based result", async () => {
    const s = new Sanitizer();
    const safe = wrapStream(s, (params: any) => new FakeStreamResult(`Writing to ${sentText(params).split(" ").at(-1)} now`));
    const result: any = await safe({ prompt: `Email ${EMAIL}` });

    let fromStream = "";
    for await (const p of result.stream) if (p.type === "text-delta") fromStream += p.text;
    let fromText = "";
    for await (const t of result.textStream) fromText += t;

    expect(fromStream).toBe(`Writing to ${EMAIL} now`);
    expect(fromText).toBe(`Writing to ${EMAIL} now`);
    expect(await result.text).toBe(`Writing to ${EMAIL} now`);
    expect(result.toUIMessageStreamResponse()).toBe("untouched");
  });

  it("toTextStreamResponse() streams restored text", async () => {
    const s = new Sanitizer();
    const safe = wrapStream(s, (params: any) => new FakeStreamResult(`Hi ${sentText(params).split(" ").at(-1)}`));
    const result: any = await safe({ prompt: `Email ${EMAIL}` });
    const res: Response = result.toTextStreamResponse();
    expect(res.headers.get("content-type")).toContain("text/plain");
    expect(await res.text()).toBe(`Hi ${EMAIL}`);
  });

  it("tool execute receives real values; its output is anonymized for the model", async () => {
    const s = new Sanitizer();
    let toolSaw: unknown;
    let modelSawResult: unknown;
    const generate = async (params: any) => {
      const token = (params.prompt as string).split(" ").at(-1);
      // the model calls the tool with the placeholder it was given
      modelSawResult = await params.tools.lookup.execute({ email: token }, {});
      return { text: `Found ${token}`, toolCalls: [{ type: "tool-call", toolName: "lookup", input: { email: token } }] };
    };
    const safe = wrapGenerate(s, generate);
    const result: any = await safe({
      prompt: `Look up ${EMAIL}`,
      tools: {
        lookup: {
          description: "find a user",
          execute: async (input: { email: string }) => {
            toolSaw = input;
            return { owner: input.email, ssn: "234-56-7890" };
          },
        },
      },
    });
    expect(toolSaw).toEqual({ email: EMAIL });
    expect(JSON.stringify(modelSawResult)).not.toContain(EMAIL);
    expect(JSON.stringify(modelSawResult)).not.toContain("234-56-7890");
    expect(result.text).toBe(`Found ${EMAIL}`);
    expect(result.toolCalls[0].input).toEqual({ email: EMAIL });
  });

  it("anonymizes tool-call input and tool-result output in message history", async () => {
    const s = new Sanitizer();
    let sent: any;
    const safe = wrapGenerate(s, async (params: any) => {
      sent = params.messages;
      return { text: "ok" };
    });
    await safe({
      messages: [
        { role: "assistant", content: [{ type: "tool-call", toolCallId: "1", toolName: "lookup", input: { email: EMAIL } }] },
        { role: "tool", content: [{ type: "tool-result", toolCallId: "1", toolName: "lookup", output: { type: "json", value: { ssn: "234-56-7890" } } }] },
      ] as any,
    });
    expect(JSON.stringify(sent)).not.toContain(EMAIL);
    expect(JSON.stringify(sent)).not.toContain("234-56-7890");
    expect(sent[1].content[0].output.type).toBe("json");
  });
});
