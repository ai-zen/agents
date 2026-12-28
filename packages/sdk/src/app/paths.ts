import { homedir } from "node:os";
import { join } from "node:path";

import type { Paths } from "./App.js";
import { DATA_GENERATION } from "./generation.js";

const GENERATION_DIR = `v${DATA_GENERATION}`;

export function resolveDataRoot(env: NodeJS.ProcessEnv = process.env): string {
  const fromEnv = env.AI_ZEN_DIR;
  if (fromEnv !== undefined && fromEnv !== "") return fromEnv;
  return join(env.HOME || env.USERPROFILE || homedir(), ".ai-zen");
}

export function pathsFor(dataRoot: string): Paths {
  const mine = join(dataRoot, GENERATION_DIR);
  const run = join(mine, "run");
  return {
    dataRoot,
    generationDir: mine,
    databaseFile: join(mine, "ai-zen.db"),
    blobDir: join(mine, "assets"),
    settingsFile: join(mine, "settings.json"),
    modelsFile: join(mine, "models.json"),

    memoryFile: join(mine, "memory", "memory.md"),

    pluginsDir: join(mine, "plugins"),
    pluginsFile: join(mine, "plugins.json"),
    agentsDir: join(mine, "agents"),

    homeDir: homedir(),
    logs: join(mine, "logs"),
    hostFile: join(run, "host.json"),
    appLockFile: join(run, "app.lock"),
    tokenFile: join(run, "token"),
    versionPinFile: join(run, "next-version.json"),
    relayIdFile: join(run, "relay-id"),
    relayKeyFile: join(run, "relay.key"),
  };
}

export function migratingMarkerFile(databaseFile: string): string {
  return `${databaseFile}.migrating`;
}
