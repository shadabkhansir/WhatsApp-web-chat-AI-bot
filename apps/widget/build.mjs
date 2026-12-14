import { build } from "esbuild";
import { statSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const here = dirname(fileURLToPath(import.meta.url));
const outfile = join(here, "dist/widget.js");

await build({
  entryPoints: [join(here, "src/widget.ts")],
  outfile,
  bundle: true,
  minify: true,
  format: "iife",
  target: "es2020",
  legalComments: "none",
});

const bytes = statSync(outfile).size;
console.log(`dist/widget.js ${(bytes / 1024).toFixed(1)} KB`);
if (bytes > 30 * 1024) {
  console.error("widget.js is over the 30 KB budget");
  process.exit(1);
}
