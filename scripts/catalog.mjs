import { mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

import { SqliteStore } from "../packages/sdk/dist/index.js";
import { pathsFor } from "../packages/sdk/dist/host/paths.js";

export function writeCatalog(dataRoot, spec) {
  const paths = pathsFor(dataRoot);
  const store = new SqliteStore(paths.databaseFile);
  try {
    store.endpoints.put(spec.endpoint);
    for (const model of spec.models) store.models.put(model);
  } finally {
    store.close();
  }
  mkdirSync(dirname(paths.settingsFile), { recursive: true });
  writeFileSync(
    paths.settingsFile,
    `${JSON.stringify({ language: "zh", ...spec.settings }, null, 2)}\n`,
    "utf8",
  );
}
