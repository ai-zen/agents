import type { SessionView } from "@ai-zen/agents-sdk";
import { pathsFor, translatorFor } from "@ai-zen/agents-sdk";
import {
  connectHost,
  isProcessAlive,
  isTRPCClientError,
  localToken,
  readHostFile,
} from "@ai-zen/agents-sdk/server-client";

type Connected = Awaited<ReturnType<typeof connectHost>>;

export interface SendOptions {
  readonly dataRoot: string;

  readonly session: string;

  readonly content: string;

  readonly priority?: "high" | "low";

  readonly idempotencyKey?: string;

  readonly source?: string;
}

export type SendOutcome =
  | { readonly ok: true; readonly sessionId: string; readonly messageId: string }
  | { readonly ok: false; readonly sentence: string };

export async function sendToSession(options: SendOptions): Promise<SendOutcome> {
  const paths = pathsFor(options.dataRoot);

  let found: ReturnType<typeof readHostFile>;
  try {
    found = readHostFile(paths.hostFile);
  } catch (cause) {
    return refused(`Cannot read the discovery file ${paths.hostFile}: ${describe(cause)}`);
  }
  if (found === undefined) {
    return refused(`Cannot reach a host: no discovery file at ${paths.hostFile}`);
  }

  if (!isProcessAlive(found.pid)) {
    return refused(
      `Cannot reach the host at ${found.url}: process ${String(found.pid)} is not running (${paths.hostFile})`,
    );
  }
  const token = localToken(paths.tokenFile);
  if (token === "") {
    return refused(`Cannot present a host token: "${paths.tokenFile}" holds none`);
  }

  let connected: Connected;
  try {
    connected = await connectHost(found.url, { token, t: translatorFor("en") });
  } catch (cause) {
    return refused(`Cannot connect to the host at ${found.url}: ${describe(cause)}`);
  }
  try {
    let sessions: readonly SessionView[];
    try {
      ({ sessions } = await connected.client.session.list.query({}));
    } catch (cause) {
      return refused(`Cannot read the sessions of the host at ${found.url}: ${describe(cause)}`);
    }

    const pick = pickSession(sessions, options.session);
    if (pick === undefined) {
      return refused(
        `Cannot find the session "${options.session}": the host at ${found.url} has no session with that id or name`,
      );
    }
    if (pick.kind === "shared") {
      return refused(
        `Cannot tell which session "${options.session}" is meant: ${String(pick.sessionIds.length)} sessions share that name (${pick.sessionIds.join(", ")})`,
      );
    }
    if (!pick.view.alive) {
      return refused(
        `Cannot deliver to session "${pick.view.id}": no agent is running it, wake it first`,
      );
    }

    try {
      const receipt = await connected.client.session.push.mutate({
        sessionId: pick.view.id,
        content: options.content,
        ...(options.priority === undefined ? {} : { priority: options.priority }),
        ...(options.idempotencyKey === undefined ? {} : { idempotencyKey: options.idempotencyKey }),
        ...(options.source === undefined ? {} : { source: options.source }),
      });
      return { ok: true, sessionId: receipt.sessionId, messageId: receipt.messageId };
    } catch (cause) {
      return refused(pushSentenceOf(cause, pick.view.id));
    }
  } finally {
    await connected.socket.close();
  }
}

type Pick =
  | { readonly kind: "found"; readonly view: SessionView }
  | { readonly kind: "shared"; readonly sessionIds: readonly string[] };

function pickSession(rows: readonly SessionView[], asked: string): Pick | undefined {
  const byId = rows.find((row) => row.id === asked);
  if (byId !== undefined) return { kind: "found", view: byId };
  const named = rows.filter((row) => row.name === asked);
  if (named.length === 1) return { kind: "found", view: named[0] };
  if (named.length > 1) return { kind: "shared", sessionIds: named.map((row) => row.id) };
  return undefined;
}

function pushSentenceOf(cause: unknown, sessionId: string): string {
  if (!isTRPCClientError(cause)) return describe(cause);
  const code = hostCodeOf(cause.data);
  if (code === "input-paused") {
    return `Cannot deliver to session "${sessionId}": the input gate is closed, it does not take new messages`;
  }

  if (code === "session-missing") {
    return `Cannot deliver to session "${sessionId}": no agent is running it, wake it first`;
  }
  return cause.message;
}

function hostCodeOf(data: unknown): string | undefined {
  if (typeof data !== "object" || data === null) return undefined;
  const code = (data as { hostCode?: unknown }).hostCode;
  return typeof code === "string" ? code : undefined;
}

function refused(sentence: string): SendOutcome {
  return { ok: false, sentence };
}

function describe(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}
