/**
 * End-to-end check against the real Vercel AI SDK (`ai`, dev dependency) with
 * its MockLanguageModelV4 — catches SDK shape changes that structural tests miss.
 */
import { describe, it, expect } from "vitest";
import { generateText, streamText, tool, jsonSchema, simulateReadableStream, isStepCount } from "ai";
import { MockLanguageModelV4 } from "ai/test";
import { Sanitizer } from "../src/sanitizer.js";
import { wrapGenerate, wrapStream } from "../src/integrations/vercel-ai.js";

const EMAIL = "alice@corp.example";
const usage = {
  inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 },
  outputTokens: { total: 1, text: 1, reasoning: 0 },
};
const stop = { unified: "stop", raw: "stop" } as const;

function lastUserText(prompt: any[]): string {
  const user = [...prompt].reverse().find((m) => m.role === "user");
  return user.content.map((p: any) => p.text ?? "").join("");
}

describe("Vercel AI SDK end-to-end (ai@7)", () => {
  it("streamText: textStream, stream, text and toTextStreamResponse are restored", async () => {
    const seen: string[] = [];
    // The model echoes the token it received, split into 2-char deltas.
    const model = new MockLanguageModelV4({
      doStream: async ({ prompt }) => {
        const text = `Writing to ${lastUserText(prompt).split(" ").at(-1)} now.`;
        seen.push(text);
        const deltas = text.match(/.{1,2}/gs)!.map((delta) => ({ type: "text-delta" as const, id: "t", delta }));
        return {
          stream: simulateReadableStream({
            chunks: [
              { type: "text-start" as const, id: "t" },
              ...deltas,
              { type: "text-end" as const, id: "t" },
              { type: "finish" as const, finishReason: stop, usage },
            ],
          }),
        };
      },
    });
    const safeStream = wrapStream(new Sanitizer(), streamText);
    const call = () => safeStream({ model, prompt: `Email ${EMAIL}` });

    let viaText = "";
    for await (const t of (await call()).textStream) viaText += t;
    let viaStream = "";
    for await (const p of (await call()).stream) if (p.type === "text-delta") viaStream += p.text;
    const viaPromise = await (await call()).text;
    const viaResponse = await (await call()).toTextStreamResponse().text();

    expect(seen.some((t) => t.includes(EMAIL))).toBe(false);
    for (const out of [viaText, viaStream, viaPromise, viaResponse]) expect(out).toBe(`Writing to ${EMAIL} now.`);
  });

  it("generateText: tools get real input, model gets anonymized tool output", async () => {
    const seen: string[] = [];
    let toolInput: unknown;
    let step = 0;
    // Step 1: the model calls the tool with the placeholder it was given.
    // Step 2: it answers using the (anonymized) tool output.
    const model = new MockLanguageModelV4({
      doGenerate: async ({ prompt }) => {
        step++;
        if (step === 1) {
          const token = lastUserText(prompt).split(" ").at(-1);
          return {
            content: [{ type: "tool-call", toolCallId: "c1", toolName: "lookup", input: JSON.stringify({ email: token }) }],
            finishReason: { unified: "tool-calls", raw: "tool_calls" },
            usage,
            warnings: [],
          };
        }
        const toolMsg: any = prompt.find((m) => m.role === "tool");
        seen.push(JSON.stringify(toolMsg));
        return {
          content: [{ type: "text", text: `Owner is ${toolMsg.content[0].output.value.owner}` }],
          finishReason: stop,
          usage,
          warnings: [],
        };
      },
    });
    const safeGenerate = wrapGenerate(new Sanitizer(), generateText);
    const result = await safeGenerate({
      model,
      prompt: `Look up ${EMAIL}`,
      stopWhen: isStepCount(3),
      tools: {
        lookup: tool({
          inputSchema: jsonSchema<{ email: string }>({
            type: "object",
            properties: { email: { type: "string" } },
            required: ["email"],
          }),
          execute: async (input) => {
            toolInput = input;
            return { owner: input.email, ssn: "234-56-7890" };
          },
        }),
      },
    } as any);

    expect(toolInput).toEqual({ email: EMAIL });
    expect(seen.at(-1)).not.toContain(EMAIL);
    expect(seen.at(-1)).not.toContain("234-56-7890");
    expect(result.text).toBe(`Owner is ${EMAIL}`);
  });
});
