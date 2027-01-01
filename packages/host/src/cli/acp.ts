import { writeStderr } from "@ai-zen/agents-relay";
import { pipeAcp } from "../acp/pipe.js";
import { ensureLocalHost, SPAWN_FLAGS } from "./local.js";

export async function runAcp(dataRoot: string): Promise<number> {
  const app = await ensureLocalHost(dataRoot, SPAWN_FLAGS);
  const outcome = await pipeAcp({ dataRoot, url: app.info.url });
  if (!outcome.ok) {
    writeStderr(outcome.sentence);
    return 1;
  }
  return 0;
}
