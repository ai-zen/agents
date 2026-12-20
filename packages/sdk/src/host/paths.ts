import { homedir } from "node:os";
import { join } from "node:path";

import type { Paths } from "../app/App.js";

const GENERATION_DIR = "v2";

export function resolveDataRoot(): string {
  const fromEnv = process.env.AI_ZEN_DIR;
  if (fromEnv === undefined || fromEnv === "") return join(homedir(), ".ai-zen");
  return fromEnv;
}

export interface HostPaths extends Paths {

  readonly logs: string;

  readonly cliDir: string;
  readonly hostFile: string;
  readonly tokenFile: string;

  readonly versionPinFile: string;

  readonly relayIdFile: string;

  readonly relayKeyFile: string;
}

export function pathsFor(dataRoot: string): HostPaths {
  const mine = join(dataRoot, GENERATION_DIR);
  const run = join(mine, "run");
  return {
    dataRoot,
    generationDir: mine,
    databaseFile: join(mine, "ai-zen.db"),
    blobDir: join(mine, "assets"),
    settingsFile: join(mine, "settings.json"),

    memoryFile: join(mine, "memory", "memory.md"),

    pluginsDir: join(mine, "plugins"),
    pluginsFile: join(mine, "plugins.json"),
    agentsDir: join(mine, "agents"),

    homeDir: homedir(),
    logs: join(mine, "logs"),
    cliDir: join(mine, "cli"),
    hostFile: join(run, "host.json"),
    appLockFile: join(run, "app.lock"),
    tokenFile: join(run, "token"),
    versionPinFile: join(run, "next-version.json"),
    relayIdFile: join(run, "relay-id"),
    relayKeyFile: join(run, "relay.key"),
  };
}
