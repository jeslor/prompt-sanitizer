import { defineConfig } from "tsup";

/**
 * Every public subpath in package.json "exports" must have an entry here,
 * otherwise it is missing from the published tarball.
 * `npm run check:exports` (scripts/check-exports.mjs) verifies this after build.
 */
export default defineConfig({
  entry: {
    index: "src/index.ts",
    "integrations/openai": "src/integrations/openai.ts",
    "integrations/vercel-ai": "src/integrations/vercel-ai.ts",
    "integrations/express": "src/integrations/express.ts",
    "integrations/nextjs": "src/integrations/nextjs.ts",
    "integrations/langchain": "src/integrations/langchain.ts",
    "integrations/llamaindex": "src/integrations/llamaindex.ts",
  },
  format: ["esm", "cjs"],
  dts: true,
  clean: true,
  sourcemap: false,
  target: "es2022",
  external: ["@huggingface/transformers", "@faker-js/faker"],
});
