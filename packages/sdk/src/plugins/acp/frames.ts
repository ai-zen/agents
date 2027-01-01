import { describe } from "../../app/document.js";

import type { Log } from "../../app/ports.js";
import type { Translator } from "../../app/translator/index.js";
import { HostError, internalError } from "../../app/errors.js";
import {
  RequestError,
  type UpdateSessionNotification,
} from "@agentclientprotocol/sdk/experimental/v2";

import { acpFrameUpdatesOf, type AcpUpdate, type AssetBytesOf } from "./dialect.js";
import { failureOfCategory, invalidParams } from "./failures.js";
import { promptText } from "./promptText.js";
import type { AsyncTerminals } from "./terminals.js";

export type StreamOutcome =
  { readonly kind: "lost"; readonly cause: unknown } | { readonly kind: "completed" };

export interface FrameStream {
  readonly settled: Promise<void>;

  readonly ended: boolean;
  stop(): void;
}

export function readFrames(
  frames: AsyncIterable<unknown>,
  onFrame: (frame: unknown) => void,
  onEnd: (outcome: StreamOutcome) => void,
): FrameStream {
  const iterator = frames[Symbol.asyncIterator]();

  let ended = false;
  let settle: () => void = () => {};
  const settled = new Promise<void>((resolve) => {
    settle = resolve;
  });

  const finish = (outcome: StreamOutcome | undefined): void => {
    if (ended) return;
    ended = true;
    settle();
    if (outcome !== undefined) onEnd(outcome);
  };

  void (async () => {
    try {
      for (;;) {
        const step = await iterator.next();

        if (ended) return;
        if (step.done === true) {
          finish({ kind: "completed" });
          return;
        }
        onFrame(step.value);
        settle();
      }
    } catch (cause) {
      finish({ kind: "lost", cause: cause instanceof HostError ? cause : internalError(cause) });
    }
  })();

  return {
    settled,
    get ended(): boolean {
      return ended;
    },
    stop(): void {
      finish(undefined);
      const closing = iterator.return?.();
      if (closing !== undefined) void Promise.resolve(closing).catch(() => {});
    },
  };
}

export async function translated(
  frame: unknown,
  bytesOf: AssetBytesOf,
  t: Translator,
  log: Log,
  terminals: AsyncTerminals,
): Promise<UpdateSessionNotification[]> {
  const update = updateIn(frame);
  if (update === undefined) return [acpFrameOf(frame)];
  const session_id = sessionIdIn(frame, "session_id");
  let folded: AcpUpdate[] | undefined;
  try {
    folded = await acpFrameUpdatesOf(
      update,
      bytesOf,
      t,
      log,
      session_id === undefined ? undefined : { session_id, terminals },
    );
  } catch (cause) {
    log.warn(t("[acp] cannot translate an update: {why}", { why: describe(cause) }));
    return [acpFrameOf(frame)];
  }

  if (folded === undefined) return [];

  return folded.map((one) => acpFrameOf(frame, one));
}

// 帧在宿主侧是 { session_id, update }，发给 ACP 客户端时字段名要回到协议规定的 sessionId
function acpFrameOf(frame: unknown, update?: AcpUpdate): UpdateSessionNotification {
  const record = frame as Record<string, unknown>;
  return {
    sessionId: record["session_id"],
    update: update ?? record["update"],
  } as unknown as UpdateSessionNotification;
}

function whichOf(what: "create" | "resume", t: Translator): string {
  return what === "create" ? t("create a session") : t("resume a session");
}

export function refuseUnsupportedInputs(
  params: {
    readonly mcpServers?: readonly unknown[] | null;
    readonly additionalDirectories?: readonly unknown[] | null;
  },
  what: "create" | "resume",
  t: Translator,
): void {
  const which = whichOf(what, t);
  const servers = params.mcpServers ?? [];
  if (servers.length > 0) {
    throw invalidParams(
      t(
        "Cannot {what}: this host connects to no MCP servers, it cannot take the {count} it was given",
        {
          what: which,
          count: servers.length,
        },
      ),
    );
  }
  const dirs = params.additionalDirectories ?? [];
  if (dirs.length > 0) {
    throw invalidParams(
      t(
        "Cannot {what}: this host has no extra workspace roots, a session belongs to the one directory it was made in (it was given {count} additionalDirectories)",
        { what: which, count: dirs.length },
      ),
    );
  }
}

export async function systemPromptTextOf(
  system_prompt: unknown,
  what: "create" | "resume",
  t: Translator,
): Promise<string | undefined> {
  const which = whichOf(what, t);
  if (system_prompt === undefined || system_prompt === null) return undefined;
  if (typeof system_prompt !== "object" || Array.isArray(system_prompt)) {
    throw invalidParams(t("Cannot {what}: system_prompt has to be an object", { what: which }));
  }
  const { mode, content } = system_prompt as { mode?: unknown; content?: unknown };
  if (mode !== "append") {
    throw invalidParams(
      t('Cannot {what}: this agent takes system_prompt in "append" mode only, not {mode}', {
        what: which,
        mode: JSON.stringify(mode),
      }),
    );
  }
  if (!Array.isArray(content) || content.length === 0) {
    throw invalidParams(
      t("Cannot {what}: system_prompt.content is empty — it needs at least one text block", {
        what: which,
      }),
    );
  }
  for (const block of content) {
    const type =
      typeof block === "object" && block !== null ? (block as { type?: unknown }).type : undefined;
    if (type !== "text") {
      throw invalidParams(
        t("Cannot {what}: this agent takes text blocks in system_prompt.content only, not {kind}", {
          what: which,
          kind: JSON.stringify(type),
        }),
      );
    }
  }
  const folded = await promptText(
    content,
    () => {
      throw invalidParams(
        t("Cannot {what}: this agent takes text blocks in system_prompt.content only", {
          what: which,
        }),
      );
    },
    t,
  );

  if (typeof folded !== "string") {
    throw invalidParams(
      t("Cannot {what}: system_prompt.content did not fold into a single text", { what: which }),
    );
  }
  return folded;
}

export function updateIn(frame: unknown): unknown {
  if (typeof frame !== "object" || frame === null) return undefined;
  return (frame as Record<string, unknown>)["update"];
}

export function attachFailure(
  session_id: string,
  outcome: StreamOutcome | undefined,
  t: Translator,
): unknown {
  const why =
    outcome?.kind === "lost" ? describe(outcome.cause) : t("it closed before outputting any data");
  return new Error(
    t('Cannot attach to the update stream of session "{session_id}": {why}', { session_id, why }),
  );
}

export function failureOf(cause: unknown, params: unknown): RequestError {
  if (cause instanceof RequestError) return cause;
  if (!(cause instanceof HostError)) {
    return failureOfCategory(undefined, describe(cause), undefined);
  }
  const session_id = sessionIdIn(params, "sessionId") ?? sessionIdIn(cause.details, "session_id");
  return failureOfCategory(cause.code, cause.message, session_id);
}

export function sessionIdIn(value: unknown, key: "sessionId" | "session_id"): string | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const session_id = (value as Record<string, unknown>)[key];
  return typeof session_id === "string" && session_id !== "" ? session_id : undefined;
}
