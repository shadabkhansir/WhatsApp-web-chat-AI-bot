import { build } from "esbuild";
import { copyFileSync, mkdirSync, statSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const here = dirname(fileURLToPath(import.meta.url));
const dist = join(here, "dist");
mkdirSync(dist, { recursive: true });

await build({
  entryPoints: [join(here, "src/main.ts"), join(here, "src/styles.css")],
  outdir: dist,
  entryNames: "[name]",
  bundle: true,
  minify: true,
  format: "esm",
  target: "es2020",
  legalComments: "none",
});

for (const f of ["index.html", "manifest.webmanifest", "icon.svg", "sw.js"]) copyFileSync(join(here, f), join(dist, f));
for (const f of ["main.js", "styles.css"]) console.log(`dist/${f} ${(statSync(join(dist, f)).size / 1024).toFixed(1)} KB`);
