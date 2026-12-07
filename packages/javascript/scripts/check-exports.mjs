// Fails if any file referenced by package.json "exports" is missing from dist/.
import { existsSync, readFileSync } from "node:fs";

const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));

/** Collect every string target from a (possibly nested) conditional export. */
function targets(node) {
  return typeof node === "string" ? [node] : Object.values(node).flatMap(targets);
}

const missing = [];
for (const [subpath, node] of Object.entries(pkg.exports)) {
  for (const target of targets(node)) {
    if (!existsSync(new URL(`../${target}`, import.meta.url))) missing.push(`${subpath} -> ${target}`);
  }
}
if (missing.length) {
  console.error("Missing build outputs for package exports:\n  " + missing.join("\n  "));
  process.exit(1);
}
console.log(`All ${Object.keys(pkg.exports).length} export subpaths present in dist/.`);
