import { describe, it, expect } from "vitest";
import { StreamDeanonymizer, jsonStringEscape } from "../src/streaming.js";
import { Vault } from "../src/vault.js";
import { Sanitizer } from "../src/sanitizer.js";

function makeVault(): Vault {
  const v = new Vault();
  v.add("Alice Smith", "Maria Lopez"); // synthetic value
  v.add("alice@corp.example", "[EMAIL_1]");
  v.add("bob@corp.example", "[EMAIL_10]");
  return v;
}

function run(v: Vault, text: string, size: number, transform?: (s: string) => string): string {
  const r = new StreamDeanonymizer(v, transform);
  let out = "";
  for (let i = 0; i < text.length; i += size) out += r.feed(text.slice(i, i + size));
  return out + r.flush();
}

describe("StreamDeanonymizer", () => {
  it.each(Array.from({ length: 11 }, (_, i) => i + 1))("round-trips at chunk size %i", (size) => {
    const text = "Maria Lopez wrote [EMAIL_1] and [EMAIL_10]; Maria Lopez again.";
    expect(run(makeVault(), text, size)).toBe(
      "Alice Smith wrote alice@corp.example and bob@corp.example; Alice Smith again.",
    );
  });

  it("holds back only possible prefixes", () => {
    const r = new StreamDeanonymizer(makeVault());
    expect(r.feed("Hello Ma")).toBe("Hello ");
    expect(r.pending).toBe("Ma");
    expect(r.feed("x")).toBe("Max");
    expect(r.feed(" [see")).toBe(" [see");
    expect(r.feed(" [EMAIL_1")).toBe(" ");
    expect(r.feed("]")).toBe("alice@corp.example");
  });

  it("never restores an incomplete token on flush", () => {
    const r = new StreamDeanonymizer(makeVault());
    r.feed("to [EMAI");
    expect(r.flush()).toBe("[EMAI");
  });

  it("JSON-escapes restored values when asked", () => {
    const v = new Vault();
    v.add('line1\n"quoted"', "[SECRET_1]");
    expect(run(v, '{"k": "[SECRET_1]"}', 3, jsonStringEscape)).toBe('{"k": "line1\\n\\"quoted\\""}');
  });

  it("accepts a Session", async () => {
    const sess = new Sanitizer().session();
    const clean = await sess.anonymize("mail alice@corp.example");
    const r = new StreamDeanonymizer(sess);
    expect(r.feed(`re: ${clean}`) + r.flush()).toBe("re: mail alice@corp.example");
  });
});
