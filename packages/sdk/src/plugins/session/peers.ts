import { resolve } from "node:path";

import { AgentError } from "@ai-zen/agents-core";

import type { App } from "../../app/App.js";
import { HostError } from "../../app/errors.js";
import type { Translator } from "../../app/translator/index.js";
import type { SessionRow } from "./records.js";
import type { SessionPatch } from "./Sessions.js";
import type { Session } from "./Session.js";
import { lastAssistantExcerpt } from "./excerpt.js";
import type {
  PeerSessionCreated,
  PeerSessionPosted,
  PeerSessionSendRejectReason,
  PeerSessionStatus,
  PeerSessionUpdated,
  PeerSessionUpdateRejectReason,
  PeerSessionWoken,
} from "./peers/names.js";

export type PeerApp = Pick<
  App,
  "settings" | "agents" | "workspaces" | "store" | "log" | "translator"
>;

export interface PeerHost {
  row(id: string): Promise<SessionRow | undefined>;
  create(input: {
    workspace_id: string;
    agent_id?: string;
    model_id?: string;
    lineage?: string | null;
    system_prompt?: string;
  }): Promise<SessionRow>;
  patch(id: string, changes: SessionPatch): Promise<SessionRow>;
  wake(id: string): Promise<Session>;
  get(id: string): Promise<Session> | undefined;
  liveIfAssembled(id: string, live: Promise<Session>, what?: string): Promise<Session | undefined>;
}

export class PeerSessions {
  constructor(
    private readonly app: PeerApp,
    private readonly host: PeerHost,
  ) {}

  async open(input: {
    from: string;
    prompt: string;
    agent_id?: string;
    label?: string;
    cwd?: string;
  }): Promise<PeerSessionCreated> {
    const opener = await this.host.row(input.from);

    if (opener === undefined) return { ok: false, reason: "no-caller" };
    if (input.agent_id !== undefined && this.app.agents.get(input.agent_id) === undefined) {
      return { ok: false, reason: "agent-missing" };
    }

    const workspace_id =
      input.cwd === undefined
        ? opener.workspace_id
        : await this.peerWorkspaceOf(opener.workspace_id, input.cwd);
    if (workspace_id === undefined) return { ok: false, reason: "workspace-missing" };

    const agent_id =
      input.agent_id ??
      (this.app.agents.get(opener.agent_id) === undefined ? undefined : opener.agent_id);

    let row: SessionRow;

    await this.app.settings.forWorkspace(workspace_id);
    try {
      row = await this.host.create({
        workspace_id,
        ...(agent_id === undefined ? {} : { agent_id }),
        lineage: input.from,
      });
    } catch (cause) {
      const rejected = unresolvedModel(cause);
      if (rejected === undefined) throw cause;
      return { ok: false, reason: rejected };
    }

    const named =
      input.label === undefined
        ? row
        : await this.host.patch(row.id, { name: input.label, name_source: "user" });

    await this.host.wake(row.id);
    const sent = await this.post({ from: input.from, to: row.id, content: input.prompt });
    if (!sent.ok) {
      this.app.log.warn(
        this.app.translator.t(
          'Peer session "{id}" was created but its prompt was not delivered: {why}',
          {
            id: row.id,
            why: rejectWhyOf(sent.reason, this.app.translator.t),
          },
        ),
      );
    }

    return { ok: true, session_id: row.id, label: named.name };
  }

  private async peerWorkspaceOf(
    openerWorkspaceId: string,
    cwd: string,
  ): Promise<string | undefined> {
    const base = (await this.app.workspaces.row(openerWorkspaceId))?.cwd;
    try {
      const row = await this.app.workspaces.ensure(
        base === undefined ? resolve(cwd) : resolve(base, cwd),
      );
      return row.id;
    } catch (cause) {
      if (cause instanceof HostError && cause.code === "cwd-not-directory") return undefined;
      throw cause;
    }
  }

  async post(input: { from: string; to: string; content: string }): Promise<PeerSessionPosted> {
    if ((await this.host.row(input.to)) === undefined) return { ok: false, reason: "gone" };
    const live = this.host.get(input.to);
    if (live === undefined) return { ok: false, reason: "dead" };

    const session = await this.host.liveIfAssembled(input.to, live);
    if (session === undefined) return { ok: false, reason: "dead" };

    const label = (await this.host.row(input.from))?.name ?? input.from;
    try {
      await session.push({
        content: input.content,
        priority: "high",
        source: { kind: "agent", label },
      });
    } catch (cause) {
      const refused = refusalOf(cause);
      if (refused === undefined) throw cause;
      return { ok: false, reason: refused };
    }

    return { ok: true, owned: (await this.host.row(input.to))?.lineage === input.from };
  }

  async update(input: {
    session_id: string;
    name?: string;
    lineage?: string | null;
  }): Promise<PeerSessionUpdated> {
    const row = await this.host.row(input.session_id);
    if (row === undefined) return { found: false };
    if (input.name === undefined && input.lineage === undefined) {
      return { found: true, ok: false, reason: "nothing-to-update" };
    }
    const lineage = input.lineage;
    if (lineage !== undefined && lineage !== null) {
      const refused = await this.refusedLineage(input.session_id, lineage);
      if (refused !== undefined) return { found: true, ok: false, reason: refused };
    }
    const patched = await this.host.patch(input.session_id, {
      ...(input.name === undefined ? {} : { name: input.name, name_source: "user" }),
      ...(input.lineage === undefined ? {} : { lineage: input.lineage }),
    });
    return {
      found: true,
      ok: true,
      session_id: patched.id,
      name: patched.name,
      lineage: patched.lineage,
    };
  }

  private async refusedLineage(
    session_id: string,
    lineage: string,
  ): Promise<PeerSessionUpdateRejectReason | undefined> {
    if (lineage === session_id) return "lineage-self";
    if ((await this.host.row(lineage)) === undefined) return "lineage-missing";
    const seen = new Set<string>();
    let current: string | null = lineage;
    while (current !== null && !seen.has(current)) {
      if (current === session_id) return "lineage-cycle";
      seen.add(current);
      current = (await this.host.row(current))?.lineage ?? null;
    }
    return undefined;
  }

  async statusOf(id: string): Promise<PeerSessionStatus> {
    const row = await this.host.row(id);
    if (row === undefined) return { found: false, status: null };

    const live = this.host.get(id);
    if (live === undefined) return await this.storedStatus(row);

    const session = await this.host.liveIfAssembled(id, live);
    if (session === undefined) return await this.storedStatus(row);

    return {
      found: true,

      status: session.agent.state,
      alive: true,
      label: row.name,
      lastMessage: lastAssistantExcerpt(session.agent.messages),
    };
  }

  private async storedStatus(row: SessionRow): Promise<PeerSessionStatus> {
    return {
      found: true,
      status: null,
      alive: false,
      label: row.name,
      lastMessage: lastAssistantExcerpt(await this.app.store.sessionMessages.listBySession(row.id)),
    };
  }

  async wakeFor(input: {
    from: string;
    session_id: string;
    message?: string;
  }): Promise<PeerSessionWoken> {
    const row = await this.host.row(input.session_id);
    if (row === undefined) return { found: false };
    try {
      await this.host.wake(input.session_id);
    } catch (cause) {
      const rejected = unresolvedModel(cause);
      if (rejected === undefined) throw cause;
      return { found: true, label: row.name, delivered: false, reason: rejected };
    }

    const label = (await this.host.row(input.session_id))?.name ?? input.session_id;
    const delivered =
      input.message === undefined
        ? false
        : (await this.post({ from: input.from, to: input.session_id, content: input.message })).ok;
    return { found: true, label, delivered };
  }
}

function unresolvedModel(cause: unknown): "model-unresolved" | undefined {
  if (!(cause instanceof HostError)) return undefined;
  return cause.code === "model-missing" || cause.code === "agent-missing"
    ? "model-unresolved"
    : undefined;
}

function refusalOf(cause: unknown): PeerSessionSendRejectReason | undefined {
  if (!(cause instanceof HostError) && !(cause instanceof AgentError)) return undefined;
  if (cause.code === "input-paused") return "paused";
  if (cause.code === "closed") return "dead";
  return undefined;
}

export function rejectWhyOf(reason: PeerSessionSendRejectReason, t: Translator): string {
  if (reason === "gone") return t("that session is gone");
  if (reason === "paused") return t("that session is not taking new messages right now");
  return t("that session cannot take the message at this moment");
}
