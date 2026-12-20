import { readFileSync } from "node:fs";

import { defineConfig } from "rolldown";

const pkg = JSON.parse(readFileSync(new URL("./package.json", import.meta.url), "utf-8"));

const corePkg = JSON.parse(readFileSync(new URL("../core/package.json", import.meta.url), "utf-8"));
const sdkPkg = JSON.parse(readFileSync(new URL("../sdk/package.json", import.meta.url), "utf-8"));

const define = {
  __HOST_VERSION__: JSON.stringify(pkg.version),
  __SDK_VERSION__: JSON.stringify(sdkPkg.version),
  __CORE_VERSION__: JSON.stringify(corePkg.version),
};

export default defineConfig({

  input: { cli: "src/index.ts" },
  platform: "node",
  transform: { define },
  output: {
    dir: "dist",
    format: "esm",
    entryFileNames: "[name].js",
    chunkFileNames: "chunks/[name]-[hash].js",
    sourcemap: true,
  },
});
