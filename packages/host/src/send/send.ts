import type { SessionView } from "@ai-zen/agents-sdk";
import { describe, localHostProblemOf, refused } from "../failure.js";
import { pathsFor, translatorFor } from "@ai-zen/agents-sdk";
import { connectHost, isTRPCClientError, localHostOf } from "@ai-zen/agents-sdk/server-client";

type Connected = Awaited<ReturnType<typeof connectHost>>;

export interface SendOptions {
  readonly dataRoot: string;

  readonly session: string;

  readonly content: string;

  readonly priority?: "high" | "low";

  readonly idempotency_key?: string;

  readonly source?: string;
}

export type SendOutcome =
  | { readonly ok: true; readonly session_id: string; readonly message_id: string }
  | { readonly ok: false; readonly sentence: string };

export async function sendToSession(options: SendOptions): Promise<SendOutcome> {
  const paths = pathsFor(options.dataRoot);

  const found = localHostOf(paths);
  if (!found.ok) {
    const problem = localHostProblemOf(found);
    if (problem.kind === "unreadable") {
      return refused<SendOutcome>(
        `Cannot read the discovery file ${paths.hostFile}: ${problem.why}`,
      );
    }
    if (problem.kind === "missing") {
      return refused<SendOutcome>(`Cannot reach a host: no discovery file at ${paths.hostFile}`);
    }
    if (problem.kind === "dead") {
      return refused<SendOutcome>(
        `Cannot reach the host at ${problem.url}: process ${String(problem.pid)} is not running (${paths.hostFile})`,
      );
    }
    return refused<SendOutcome>(`Cannot present a host token: "${paths.tokenFile}" holds none`);
  }
  const url = found.info.url;
  const token = found.token;

  let connected: Connected;
  try {
    connected = await connectHost(url, { token, t: translatorFor("en") });
  } catch (cause) {
    return refused<SendOutcome>(`Cannot connect to the host at ${url}: ${describe(cause)}`);
  }
  try {
    let sessions: readonly SessionView[];
    try {
      ({ sessions } = await connected.client.session.list.query({}));
    } catch (cause) {
      return refused<SendOutcome>(
        `Cannot read the sessions of the host at ${url}: ${describe(cause)}`,
      );
    }

    const pick = pickSession(sessions, options.session);
    if (pick === undefined) {
      return refused<SendOutcome>(
        `Cannot find the session "${options.session}": the host at ${url} has no session with that id or name`,
      );
    }
    if (pick.kind === "shared") {
      return refused<SendOutcome>(
        `Cannot tell which session "${options.session}" is meant: ${String(pick.session_ids.length)} sessions share that name (${pick.session_ids.join(", ")})`,
      );
    }
    if (!pick.view.alive) {
      return refused<SendOutcome>(
        `Cannot deliver to session "${pick.view.id}": no agent is running it, wake it first`,
      );
    }

    try {
      const receipt = await connected.client.session.push.mutate({
        session_id: pick.view.id,
        content: options.content,
        ...(options.priority === undefined ? {} : { priority: options.priority }),
        ...(options.idempotency_key === undefined
          ? {}
          : { idempotency_key: options.idempotency_key }),
        ...(options.source === undefined ? {} : { source: options.source }),
      });
      return { ok: true, session_id: receipt.session_id, message_id: receipt.message_id };
    } catch (cause) {
      return refused<SendOutcome>(pushSentenceOf(cause, pick.view.id));
    }
  } finally {
    await connected.socket.close();
  }
}

type Pick =
  | { readonly kind: "found"; readonly view: SessionView }
  | { readonly kind: "shared"; readonly session_ids: readonly string[] };

function pickSession(rows: readonly SessionView[], asked: string): Pick | undefined {
  const byId = rows.find((row) => row.id === asked);
  if (byId !== undefined) return { kind: "found", view: byId };
  const named = rows.filter((row) => row.name === asked);
  if (named.length === 1) return { kind: "found", view: named[0] };
  if (named.length > 1) return { kind: "shared", session_ids: named.map((row) => row.id) };
  return undefined;
}

function pushSentenceOf(cause: unknown, session_id: string): string {
  if (!isTRPCClientError(cause)) return describe(cause);
  const code = hostCodeOf(cause.data);
  if (code === "input-paused") {
    return `Cannot deliver to session "${session_id}": the input gate is closed, it does not take new messages`;
  }

  if (code === "session-missing") {
    return `Cannot deliver to session "${session_id}": no agent is running it, wake it first`;
  }
  return cause.message;
}

function hostCodeOf(data: unknown): string | undefined {
  if (typeof data !== "object" || data === null) return undefined;
  const code = (data as { hostCode?: unknown }).hostCode;
  return typeof code === "string" ? code : undefined;
}
