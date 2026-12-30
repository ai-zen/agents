import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { defineConfig } from "rolldown";

const corePkg = JSON.parse(readFileSync(new URL("../core/package.json", import.meta.url), "utf-8"));
const sdkPkg = JSON.parse(readFileSync(new URL("../sdk/package.json", import.meta.url), "utf-8"));

const define = {
  __SDK_VERSION__: JSON.stringify(sdkPkg.version),
  __CORE_VERSION__: JSON.stringify(corePkg.version),
};

const output = {
  dir: "dist",
  format: "esm",
  entryFileNames: "[name].js",
  sourcemap: true,
};

export default defineConfig([
  {
    input: { cli: "src/index.ts" },
    platform: "node",
    transform: { define },
    output,
  },
  {
    input: {
      worker: fileURLToPath(new URL("../sdk/dist/plugins/sqlite-store/worker.js", import.meta.url)),
    },
    platform: "node",
    transform: { define },
    output,
  },
]);
