// Standalone GitHub Pages build.
//
// The Muse space build (client/build.mjs via @hatch/space-sdk) publishes
// the space; this script produces the same client bundle as plain static
// files in pages-dist/ for GitHub Pages, where the profile runs on the
// localStorage fallback in client/src/api.ts. Same Bun.build shape as the
// SDK config: HTML entry, minified, production React, assets/ naming.

import { rm } from "node:fs/promises";
import { basename } from "node:path";
import tailwindPlugin from "bun-plugin-tailwind";

const OUTDIR = "./pages-dist";

await rm(OUTDIR, { force: true, recursive: true });

const result = await Bun.build({
  entrypoints: ["./client/index.html"],
  outdir: OUTDIR,
  minify: true,
  define: {
    "process.env.NODE_ENV": JSON.stringify("production"),
    __HATCH_SPACE_PLATFORM_VERSION__: "0",
  },
  naming: {
    asset: "assets/[name]-[hash].[ext]",
    chunk: "assets/[name]-[hash].[ext]",
    entry: "[name].[ext]",
  },
  plugins: [tailwindPlugin],
});

if (!result.success) {
  for (const log of result.logs) console.error(log);
  throw new Error("Pages build failed; see logged diagnostics");
}

// Bun emits imported-asset URLs bare (`./<name>-<hash>.<ext>`) while writing
// the files under assets/. Re-prefix so they resolve on a static host.
const assetFiles = result.outputs
  .filter((output) => output.kind === "asset")
  .map((output) => basename(output.path));
for (const output of result.outputs) {
  if (!/\.(js|css|html)$/.test(output.path)) continue;
  let text = await output.text();
  let changed = false;
  for (const name of assetFiles) {
    const bare = `./${name}`;
    if (text.includes(bare)) {
      text = text.split(bare).join(`./assets/${name}`);
      changed = true;
    }
  }
  if (changed) await Bun.write(output.path, text);
}

// GitHub Pages: skip Jekyll processing of the bundle.
await Bun.write(`${OUTDIR}/.nojekyll`, "");

console.log(`Pages build OK: ${result.outputs.length} outputs in ${OUTDIR}`);
for (const output of result.outputs) console.log(`  ${output.path} (${output.size} bytes)`);
