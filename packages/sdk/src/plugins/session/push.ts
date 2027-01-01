import { describe } from "../../app/document.js";
import type { Log } from "../../app/ports.js";
import type { Sessions } from "./Sessions.js";
import type { SessionUpdate } from "./updates.js";

export interface SessionPushInput {
  readonly session_id: string;

  readonly update: () => SessionUpdate;

  readonly what?: string;

  readonly fail: (session_id: string, why: string) => string;
}

export function pushSessionUpdate(
  sessions: Pick<Sessions, "get" | "liveIfAssembled">,
  log: Log,
  input: SessionPushInput,
): void {
  const live = sessions.get(input.session_id);
  if (live === undefined) return;

  void (async () => {
    try {
      const session =
        input.what === undefined
          ? await live
          : await sessions.liveIfAssembled(input.session_id, live, input.what);
      if (session === undefined) return;
      session.emitUpdate(input.update());
    } catch (cause) {
      log.warn(input.fail(input.session_id, describe(cause)));
    }
  })();
}
