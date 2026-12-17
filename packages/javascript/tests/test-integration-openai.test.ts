import { describe, it, expect } from "vitest";
import { Sanitizer } from "../src/sanitizer.js";
import { wrap } from "../src/integrations/openai.js";

const EMAIL = "alice@corp.example";
const PEM =
  "-----BEGIN PRIVATE KEY-----\nMIIEvQIBADANBgkqhkiG9w0BAQEFAASCBKcwggSjAgEAAoIBAQC7\n-----END PRIVATE KEY-----";

type Msg = { role: string; content?: any; tool_calls?: any[]; [k: string]: unknown };
type Reply = (messages: Msg[], params: Record<string, unknown>) => unknown;

function fakeClient(reply: Reply) {
  const calls: Msg[][] = [];
  const client = {
    models: "models-api",
    chat: {
      completions: {
        create: async (params: Record<string, unknown>) => {
          calls.push(params.messages as Msg[]);
          return reply(params.messages as Msg[], params);
        },
      },
    },
  };
  return { client, calls };
}

const lastWord = (messages: Msg[]) => (messages.at(-1)!.content as string).split(" ").at(-1)!;
const chunk = (delta: Record<string, unknown>, finish: string | null = null) => ({
  choices: [{ index: 0, delta, finish_reason: finish }],
});
const split = (s: string, n: number) => Array.from({ length: Math.ceil(s.length / n) }, (_, i) => s.slice(i * n, i * n + n));
async function* gen<T>(items: T[]) {
  for (const i of items) yield i;
}
async function collect(stream: AsyncIterable<any>) {
  const out: any[] = [];
  for await (const c of stream) out.push(c);
  return out;
}

describe("OpenAI wrap — non-streaming", () => {
  it("anonymizes the request and restores the reply", async () => {
    const { client, calls } = fakeClient((m) => ({ choices: [{ message: { content: `Echo: ${m.at(-1)!.content}` } }] }));
    const res: any = await wrap(client, new Sanitizer()).chat.completions.create({
      model: "m",
      messages: [{ role: "user", content: `Mail ${EMAIL}` }],
    });
    expect(calls[0]![0]!.content).not.toContain(EMAIL);
    expect(res.choices[0].message.content).toBe(`Echo: Mail ${EMAIL}`);
  });

  it("passes other client attributes through", () => {
    const { client } = fakeClient(() => ({}));
    expect((wrap(client, new Sanitizer()) as any).models).toBe("models-api");
  });
});

describe("OpenAI wrap — tool calls", () => {
  it("restores tool-call arguments so your tool gets real values", async () => {
    const { client } = fakeClient((m) => ({
      choices: [{ message: { content: null, tool_calls: [{ id: "c1", type: "function", function: { name: "send", arguments: JSON.stringify({ to: lastWord(m) }) } }] } }],
    }));
    const res: any = await wrap(client, new Sanitizer()).chat.completions.create({
      model: "m",
      messages: [{ role: "user", content: `Email ${EMAIL}` }],
    });
    expect(JSON.parse(res.choices[0].message.tool_calls[0].function.arguments)).toEqual({ to: EMAIL });
  });

  it("keeps arguments valid JSON when the restored value has newlines", async () => {
    const { client } = fakeClient((m) => {
      const token = (m.at(-1)!.content as string).replace(/^store /, "");
      return { choices: [{ message: { tool_calls: [{ function: { name: "put", arguments: JSON.stringify({ key: token }) } }] } }] };
    });
    const res: any = await wrap(client, new Sanitizer()).chat.completions.create({
      model: "m",
      messages: [{ role: "user", content: `store ${PEM}` }],
    });
    expect(JSON.parse(res.choices[0].message.tool_calls[0].function.arguments)).toEqual({ key: PEM });
  });

  it("anonymizes tool-call arguments and tool results in history", async () => {
    const { client, calls } = fakeClient(() => ({ choices: [{ message: { content: "ok" } }] }));
    const history: Msg[] = [
      { role: "user", content: "look me up" },
      { role: "assistant", content: null, tool_calls: [{ id: "c1", type: "function", function: { name: "lookup", arguments: JSON.stringify({ email: EMAIL }) } }] },
      { role: "tool", tool_call_id: "c1", content: `owner: ${EMAIL}, SSN 234-56-7890` },
    ];
    await wrap(client, new Sanitizer()).chat.completions.create({ model: "m", messages: history });
    const sent = calls[0]!;
    expect(JSON.stringify(sent)).not.toContain(EMAIL);
    expect(JSON.stringify(sent)).not.toContain("234-56-7890");
    const token = JSON.parse(sent[1]!.tool_calls![0].function.arguments).email;
    expect(sent[2]!.content).toContain(token);
    expect(history[2]!.content).toContain(EMAIL); // caller's messages untouched
  });
});

describe("OpenAI wrap — streaming", () => {
  const streamReply = (size: number): Reply => (m) => {
    const text = `Sure, I'll write to ${lastWord(m)} today.`;
    return gen([...split(text, size).map((p) => chunk({ content: p })), chunk({}, "stop")]);
  };

  it.each([1, 2, 3, 7, 100])("restores values split across chunks (size %i)", async (size) => {
    const { client } = fakeClient(streamReply(size));
    const stream: any = await wrap(client, new Sanitizer()).chat.completions.create({
      model: "m",
      stream: true,
      messages: [{ role: "user", content: `Mail ${EMAIL}` }],
    });
    const text = (await collect(stream)).map((c) => c.choices[0].delta.content ?? "").join("");
    expect(text).toBe(`Sure, I'll write to ${EMAIL} today.`);
  });

  it("does not hold back ordinary brackets", async () => {
    const { client } = fakeClient(() => gen([chunk({ content: "See [docs" }), chunk({ content: "] here" }), chunk({}, "stop")]));
    const stream: any = await wrap(client, new Sanitizer()).chat.completions.create({
      model: "m",
      stream: true,
      messages: [{ role: "user", content: `Mail ${EMAIL}` }],
    });
    expect((await collect(stream)).map((c) => c.choices[0].delta.content)).toEqual(["See [docs", "] here", ""]);
  });

  it("restores streamed tool-call arguments", async () => {
    const { client } = fakeClient((m) => {
      const args = JSON.stringify({ to: lastWord(m) });
      return gen([
        chunk({ tool_calls: [{ index: 0, id: "c1", function: { name: "send", arguments: "" } }] }),
        ...split(args, 3).map((a) => chunk({ tool_calls: [{ index: 0, function: { arguments: a } }] })),
        chunk({}, "tool_calls"),
      ]);
    });
    const stream: any = await wrap(client, new Sanitizer()).chat.completions.create({
      model: "m",
      stream: true,
      messages: [{ role: "user", content: `Email ${EMAIL}` }],
    });
    const args = (await collect(stream))
      .flatMap((c) => c.choices[0].delta.tool_calls ?? [])
      .map((tc: any) => tc.function.arguments ?? "")
      .join("");
    expect(JSON.parse(args)).toEqual({ to: EMAIL });
  });

  it("flushes held text in a final chunk when the stream ends early", async () => {
    const { client } = fakeClient((m) => gen([chunk({ content: `to ${lastWord(m).slice(0, 3)}` })]));
    const stream: any = await wrap(client, new Sanitizer()).chat.completions.create({
      model: "m",
      stream: true,
      messages: [{ role: "user", content: `Mail ${EMAIL}` }],
    });
    const text = (await collect(stream)).map((c) => c.choices[0].delta.content ?? "").join("");
    expect(text.startsWith("to ")).toBe(true);
    expect(text).not.toContain(EMAIL);
  });
});

describe("OpenAI wrap — shared session", () => {
  it("restores tokens from an earlier turn", async () => {
    const s = new Sanitizer();
    const session = s.session();
    const first = fakeClient((m) => ({ choices: [{ message: { content: `Echo ${m.at(-1)!.content}` } }] }));
    await wrap(first.client, s, { session }).chat.completions.create({ model: "m", messages: [{ role: "user", content: `Mail ${EMAIL}` }] });
    const token = lastWord(first.calls[0]!);
    const second = fakeClient(() => ({ choices: [{ message: { content: `Done for ${token}` } }] }));
    const res: any = await wrap(second.client, s, { session }).chat.completions.create({ model: "m", messages: [{ role: "user", content: "ok" }] });
    expect(res.choices[0].message.content).toBe(`Done for ${EMAIL}`);
  });
});
