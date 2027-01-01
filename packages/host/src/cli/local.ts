import { pathsFor, translatorFor } from "@ai-zen/agents-sdk";
import { ensureHost, type HostAt } from "@ai-zen/agents-sdk/server-client";

export const SPAWN_FLAGS: readonly string[] = ["--port", "0"];

export async function ensureLocalHost(dataRoot: string, flags: readonly string[]): Promise<HostAt> {
  const entry = process.argv[1];
  if (entry === undefined) {
    throw new Error("Cannot start the app: this process has no argv[1] to run again");
  }
  const at = await ensureHost(pathsFor(dataRoot), {
    entry,
    flags,
    t: translatorFor("en"),
  });
  at.spawned?.unref();
  return at;
}
