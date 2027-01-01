import { writeStderr } from "@ai-zen/agents-relay";
import { sendToSession } from "../send/send.js";
import { ensureLocalHost, SPAWN_FLAGS } from "./local.js";
import type { SendCommand } from "./options.js";

export async function runSend(command: SendCommand): Promise<number> {
  await ensureLocalHost(command.dataRoot, SPAWN_FLAGS);
  const outcome = await sendToSession(command);
  if (!outcome.ok) {
    writeStderr(outcome.sentence);
    return 1;
  }
  process.stdout.write(
    `${JSON.stringify({ session_id: outcome.session_id, message_id: outcome.message_id })}\n`,
  );
  return 0;
}
