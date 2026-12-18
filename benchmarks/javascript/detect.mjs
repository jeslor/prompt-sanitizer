/**
 * Prints what prompt-sanitizer (JavaScript) would mask in each text.
 *
 *   node detect.mjs <fast|smart> <samples.json> <out.json>
 *
 * samples.json: [{ "id", "text" }, ...]
 * out.json:     [{ "spans": [[start, end], ...], "ms": number }, ...]  (UTF-16 offsets)
 *
 * Used by ../python/run_accuracy.py (tools js-fast, js-smart), which scores
 * the spans. Imports the built package: run `npm run build` in
 * packages/javascript first (and install @huggingface/transformers there for
 * smart mode).
 */
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { performance } from "node:perf_hooks";

const here = dirname(fileURLToPath(import.meta.url));
const [mode, input, output] = process.argv.slice(2);
if (!["fast", "smart"].includes(mode) || !input || !output) {
  console.error("usage: node detect.mjs <fast|smart> <samples.json> <out.json>");
  process.exit(2);
}

const { Sanitizer, Mode } = await import(resolve(here, "../../packages/javascript/dist/index.js"));
const sanitizer = new Sanitizer({ mode: mode === "smart" ? Mode.SMART : Mode.FAST, onDetect: "warn", nerSilent: false });
await sanitizer.sanitize("warm-up: Ada Lovelace, ada@example.com"); // loads the model in smart mode

const samples = JSON.parse(readFileSync(input, "utf8"));
const out = [];
for (const { text } of samples) {
  const t = performance.now();
  const result = await sanitizer.sanitize(text);
  const ms = performance.now() - t;
  out.push({ spans: result.entities.map((e) => [e.start, e.end]), ms });
}
writeFileSync(output, JSON.stringify(out));
