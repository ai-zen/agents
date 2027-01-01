import { describe } from "../../app/document.js";
import { resolve } from "node:path";

import type { Translator } from "../../app/translator/index.js";

import { assetSectionOf } from "../asset/records.js";
import { HostError } from "../../app/errors.js";
import {
  agent,
  methods,
  PROTOCOL_VERSION,
  type AgentApp,
  type AgentConnection,
  type CloseSessionRequest,
  type CloseSessionResponse,
  type DeleteSessionRequest,
  type DeleteSessionResponse,
  type Implementation,
  type InitializeRequest,
  type InitializeResponse,
  type ListSessionsRequest,
  type ListSessionsResponse,
  type NewSessionRequest,
  type NewSessionResponse,
  type PromptRequest,
  type PromptResponse,
  type ResumeSessionRequest,
  type ResumeSessionResponse,
  type SessionConfigOption,
  type SetSessionConfigOptionRequest,
  type SetSessionTitleRequest,
  type SetSessionTitleResponse,
  type Stream,
  type UpdateSessionNotification,
} from "@agentclientprotocol/sdk/experimental/v2";

import {
  configChoiceOf,
  configFactsOf,
  configOptionsOf,
  ConfigOptionStates,
  sessionConfigFactsOf,
  type SessionConfigFacts,
} from "./configOptions.js";
import type { AssetBytesOf } from "./dialect.js";
import { AsyncTerminals } from "./terminals.js";
import { invalidParams } from "./failures.js";
import { FormBridge } from "./formBridge.js";
import {
  attachFailure,
  failureOf,
  readFrames,
  refuseUnsupportedInputs,
  sessionIdIn,
  systemPromptTextOf,
  translated,
  updateIn,
  type FrameStream,
  type StreamOutcome,
} from "./frames.js";
import { promptText, type UploadImage } from "./promptText.js";
import { recordOf } from "./record.js";
import type { SessionView } from "../session/records.js";
import type { AcpServices, Versions } from "./services.js";
import { SessionInfos } from "./notices.js";
import { HeldFrames, replayCompleteFrame, replayCursorOf, replayUpdatesOf } from "./replay.js";
import { ToolCallStates, type AcpToolStatus } from "./tools.js";
import { contextWindowOf, turnEndedIn, UsageStates } from "./usage.js";
import { SubagentBridge } from "./subagentBridge.js";

const AGENT_NAME = "ai-zen";

type VersionedInfo = Implementation & { versions: Versions };

export class AcpAgent {
  private readonly streams = new Map<string, FrameStream>();

  private connection: AgentConnection | undefined;

  private readonly forms: FormBridge;

  private readonly toolCallStates = new ToolCallStates();

  private readonly heldFrames = new HeldFrames();

  private readonly sessionInfos = new SessionInfos();

  private readonly configOptionStates = new ConfigOptionStates();

  private readonly usage = new UsageStates();

  private readonly subagents: SubagentBridge;
  private readonly terminals = new AsyncTerminals();

  private offRows: (() => void) | undefined;

  private sending: Promise<void> = Promise.resolve();

  private readonly pending = new Set<Promise<unknown>>();

  private readonly torn = new Set<string>();

  constructor(private readonly services: AcpServices) {
    this.forms = new FormBridge({
      forms: services.forms,
      log: services.log,
      t: services.translator,
      track: (task) => this.track(task),
    });
    this.subagents = new SubagentBridge({
      services,
      hasStream: (session_id) => this.streams.has(session_id),
      forward: (frame) => this.forward(frame),
      enqueue: (task) => {
        this.sending = this.sending.then(task);
      },
    });
  }

  private get t(): Translator {
    return this.services.translator;
  }

  async serve(stream: Stream): Promise<void> {
    const app: AgentApp = agent({ name: AGENT_NAME })
      .onRequest(
        methods.agent.initialize,
        this.handled((params: InitializeRequest) => this.initialize(params)),
      )
      .onRequest(
        methods.agent.session.new,
        this.handled((params: NewSessionRequest) => this.newSession(params)),
      )
      .onRequest(
        methods.agent.session.prompt,
        this.handled((params: PromptRequest) => this.prompt(params)),
      )
      .onRequest(
        methods.agent.session.list,
        this.handled((params: ListSessionsRequest) => this.list(params)),
      )
      .onRequest(
        methods.agent.session.resume,
        this.handled((params: ResumeSessionRequest) => this.resume(params)),
      )
      .onRequest(
        methods.agent.session.close,
        this.handled((params: CloseSessionRequest) => this.closeSession(params)),
      )
      .onRequest(
        methods.agent.session.delete,
        this.handled((params: DeleteSessionRequest) => this.deleteSession(params)),
      )
      .onRequest(
        methods.agent.session.setTitle,
        this.handled((params: SetSessionTitleRequest) => this.setTitle(params)),
      )
      .onRequest(
        methods.agent.session.setConfigOption,
        this.handled((params: SetSessionConfigOptionRequest) => this.setConfigOption(params)),
      )

      .onNotification(methods.agent.session.cancel, ({ params }) => this.cancel(params));

    const connection = app.connect(stream);
    this.connection = connection;

    this.offRows = this.services.sessions.watchRows((change) => this.subagents.rowChanged(change));
    await connection.closed;
    this.close();

    for (;;) {
      await Promise.allSettled([this.sending, ...this.pending]);
      if (this.pending.size === 0) break;
    }
  }

  shutdown(): void {
    this.connection?.close();
  }

  close(): void {
    for (const stream of this.streams.values()) stream.stop();
    this.streams.clear();

    this.forms.clear();
    this.toolCallStates.clear();
    this.heldFrames.clear();
    this.sessionInfos.clear();
    this.configOptionStates.clear();
    this.terminals.clear();
    this.usage.clear();
    this.subagents.clear();
    this.offRows?.();
    this.offRows = undefined;
    this.torn.clear();
  }

  private handled<Params, Response>(
    handler: (params: Params) => Promise<Response>,
  ): (context: { params: Params }) => Promise<Response> {
    return async ({ params }) => {
      try {
        return await handler(params);
      } catch (cause) {
        throw failureOf(cause, params);
      }
    };
  }

  private async initialize(params: InitializeRequest): Promise<InitializeResponse> {
    this.forms.advertise(params.capabilities);
    const info: VersionedInfo = {
      name: AGENT_NAME,
      version: this.services.versions.host,
      versions: this.services.versions,
    };
    return {
      protocolVersion: PROTOCOL_VERSION,
      capabilities: {
        session: { prompt: { image: {} }, delete: {}, title: {}, systemPrompt: {} },
      },
      info,
    };
  }

  private async newSession(params: NewSessionRequest): Promise<NewSessionResponse> {
    refuseUnsupportedInputs(params, "create", this.t);
    const system_prompt = await systemPromptTextOf(params.systemPrompt, "create", this.t);

    const cwd = params.cwd;
    const workspace = await this.services.workspaces.ensure(cwd);
    const created = await this.services.sessions.createIn(
      workspace.id,
      system_prompt === undefined ? {} : { system_prompt },
    );
    const session_id = created.id;

    const facts = configFactsOf(created);
    const configOptions = await this.configOptionsFor(facts);
    this.configOptionStates.advance(session_id, facts, configOptions);

    await this.services.sessions.wake(session_id);
    try {
      await this.attach(session_id);
    } catch (cause) {
      await this.closeUnattached(session_id);
      throw cause;
    }
    return { sessionId: session_id, configOptions };
  }

  private async prompt(params: PromptRequest): Promise<PromptResponse> {
    const session_id = params.sessionId;
    const content = await promptText(params.prompt, this.uploadImageIn(session_id), this.t);
    const key = params.idempotencyKey;
    const pushed = await this.services.sessions.pushInto(session_id, {
      content,
      ...(typeof key === "string" ? { idempotency_key: key } : {}),
    });
    return { messageId: pushed.message_id };
  }

  private uploadImageIn(session_id: string): UploadImage {
    return async ({ base64, mime }) => {
      const uploaded = await this.services.assets.upload({ base64, mime, session_id });
      return assetSectionOf(uploaded);
    };
  }

  private async list(params: ListSessionsRequest): Promise<ListSessionsResponse> {
    const wanted = typeof params.cwd === "string" ? resolve(params.cwd) : undefined;

    const spaces = await this.services.workspaces.list();
    const workspace_id =
      wanted === undefined ? undefined : spaces.find((row) => row.cwd === wanted)?.id;

    if (wanted !== undefined && workspace_id === undefined) return { sessions: [] };

    const listed = await this.services.sessions.listViews(workspace_id);
    const cwdOf = new Map(spaces.map((row) => [row.id, row.cwd]));

    const sessions = listed.flatMap((row) => {
      const rowCwd = cwdOf.get(row.workspace_id);

      if (rowCwd === undefined) return [];
      return [
        {
          sessionId: row.id,
          cwd: rowCwd,
          title: row.name,

          updatedAt: new Date(row.updated_at).toISOString(),
        },
      ];
    });
    return { sessions };
  }

  private async resume(params: ResumeSessionRequest): Promise<ResumeSessionResponse> {
    refuseUnsupportedInputs(params, "resume", this.t);
    const session_id = params.sessionId;
    const replay = replayCursorOf(params.replayFrom, this.t);
    const system_prompt = await systemPromptTextOf(params.systemPrompt, "resume", this.t);

    const row = await this.assertCwd(session_id, params.cwd);
    await this.services.sessions.resume(session_id, system_prompt);

    const facts = row === undefined ? undefined : configFactsOf(row);
    const configOptions = facts === undefined ? undefined : await this.configOptionsFor(facts);
    if (facts !== undefined && configOptions !== undefined) {
      this.configOptionStates.advance(session_id, facts, configOptions);
    }
    if (replay === undefined) {
      await this.attach(session_id);
      await this.sendStateBeforeReply();
      return configOptions === undefined ? {} : { configOptions };
    }

    this.heldFrames.hold(session_id);
    try {
      await this.attach(session_id);
      await this.replay(session_id);
    } finally {
      for (const frame of this.heldFrames.release(session_id)) this.forward(frame);
    }

    await this.sendStateBeforeReply();
    return configOptions === undefined ? {} : { configOptions };
  }

  private async replay(session_id: string): Promise<void> {
    const client = this.connection?.client;

    if (client === undefined) return;
    const history = await this.services.sessions.historyOf(session_id);
    const updates = await replayUpdatesOf(
      history,
      (asset_id) => this.assetBytesOf(asset_id),
      this.t,
      this.services.log,
    );
    const frames = updates.map(
      (one) => ({ sessionId: session_id, update: one }) as unknown as UpdateSessionNotification,
    );
    frames.push(replayCompleteFrame(session_id) as unknown as UpdateSessionNotification);
    this.toolCallStates.forget(session_id);
    const task = this.sending.then(() => this.sendReplay(client, session_id, frames));

    this.sending = task.then(
      () => undefined,
      () => undefined,
    );
    await task;
  }

  private async sendReplay(
    client: AgentConnection["client"],
    session_id: string,
    frames: readonly UpdateSessionNotification[],
  ): Promise<void> {
    for (const frame of frames) {
      if (!this.keeps(session_id, frame)) continue;
      await client.notify(methods.client.session.update, frame);
    }
  }

  private async assertCwd(session_id: string, cwd: string): Promise<SessionView | undefined> {
    const wanted = resolve(cwd);
    const listed = await this.services.sessions.listViews();
    const row = listed.find((session) => session.id === session_id);
    if (row === undefined) return undefined;
    const spaces = await this.services.workspaces.list();
    const home = spaces.find((space) => space.id === row.workspace_id)?.cwd;

    if (home === undefined || home === wanted) return row;
    throw invalidParams(
      this.t('Cannot resume session "{session_id}": it belongs to {home}, not {wanted}', {
        session_id,
        home,
        wanted,
      }),
    );
  }

  private async closeSession(params: CloseSessionRequest): Promise<CloseSessionResponse> {
    const session_id = params.sessionId;
    this.detach(session_id);
    await this.services.sessions.close(session_id);
    return {};
  }

  private async deleteSession(params: DeleteSessionRequest): Promise<DeleteSessionResponse> {
    const session_id = params.sessionId;
    this.detach(session_id);
    await this.services.sessions.delete(session_id);
    return {};
  }

  private async setTitle(params: SetSessionTitleRequest): Promise<SetSessionTitleResponse> {
    const renamed = await this.services.sessions.rename(params.sessionId, params.title);
    return { title: renamed.name };
  }

  private async cancel(params: { readonly sessionId: string }): Promise<void> {
    const session_id = params.sessionId;
    try {
      await this.services.sessions.cancel(session_id);
    } catch (cause) {
      this.warn('[acp] cannot cancel session "{session_id}": {why}', {
        session_id,
        why: describe(cause),
      });
    }
  }

  private async attach(session_id: string): Promise<void> {
    this.torn.delete(session_id);
    const attached = this.streams.get(session_id);
    if (attached !== undefined && !attached.ended) {
      await attached.settled;
      return;
    }

    this.streams.delete(session_id);

    let alive = false;
    let outcome: StreamOutcome | undefined;

    const frames = this.services.sessions.updatesOf(session_id);
    const stream = readFrames(
      frames,
      (frame) => {
        this.forward(frame);
      },
      (end) => {
        outcome = end;

        this.streamEnded(session_id, end, alive);
      },
    );
    this.streams.set(session_id, stream);
    await stream.settled;
    alive = !stream.ended;
    if (!alive) throw attachFailure(session_id, outcome, this.t);

    this.subagents.reportChildren(session_id);
  }

  private async sendStateBeforeReply(): Promise<void> {
    await this.sending;
  }

  private async closeUnattached(session_id: string): Promise<void> {
    try {
      await this.services.sessions.close(session_id);
    } catch (cause) {
      this.warn('[acp] cannot close session "{session_id}" it never attached: {why}', {
        session_id,
        why: describe(cause),
      });
    }
  }

  private streamEnded(session_id: string, end: StreamOutcome, alive: boolean): void {
    const attached = this.streams.get(session_id);

    if (attached !== undefined && attached.ended) this.streams.delete(session_id);
    this.forgetSession(session_id);
    if (end.kind === "completed") {
      this.warn(
        '[acp] session "{session_id}" lost its update stream (ended): the host finished it, no more updates until session/resume',
        { session_id },
      );
    } else {
      this.warn('[acp] session "{session_id}" lost its update stream (broke): {why}', {
        session_id,
        why: describe(end.cause),
      });
    }
    if (!alive) return;
    this.forward({
      session_id,
      update: { sessionUpdate: "state_update", state: "unknown" },
    });
  }

  private detach(session_id: string): void {
    this.streams.get(session_id)?.stop();
    this.streams.delete(session_id);

    this.torn.add(session_id);
    this.forgetSession(session_id);
  }

  private forgetSession(session_id: string): void {
    this.forms.forgetSession(session_id);
    this.toolCallStates.forget(session_id);
    this.terminals.forget(session_id);
    this.sessionInfos.forget(session_id);
    this.configOptionStates.forget(session_id);
    this.usage.forget(session_id);

    this.subagents.forgetSession(session_id);

    this.heldFrames.release(session_id);
  }

  private track(task: Promise<unknown>): void {
    this.pending.add(task);
    void task.then(
      () => this.pending.delete(task),
      () => this.pending.delete(task),
    );
  }

  private forward(frame: unknown): void {
    const client = this.connection?.client;
    if (client === undefined) return;

    const session_id = sessionIdIn(frame, "session_id");
    if (session_id !== undefined && this.heldFrames.take(session_id, frame)) return;
    this.sending = this.sending.then(() => this.sendFrame(client, frame));
  }

  private async sendFrame(client: AgentConnection["client"], frame: unknown): Promise<void> {
    const session_id = sessionIdIn(frame, "session_id");

    if (this.tornDown(session_id)) return;
    try {
      if (session_id !== undefined) this.usage.note(session_id, frame);
      for (const notification of await translated(
        frame,
        (asset_id) => this.assetBytesOf(asset_id),
        this.t,
        this.services.log,
        this.terminals,
      )) {
        if (this.tornDown(session_id)) return;
        if (session_id !== undefined && !this.keeps(session_id, notification)) continue;
        await client.notify(methods.client.session.update, notification);
      }

      if (session_id !== undefined) await this.announceConfigOptions(client, session_id, frame);

      if (session_id !== undefined) await this.announceUsage(client, session_id, frame);
    } catch (cause) {
      this.warn("[acp] cannot send an update: {why}", { why: describe(cause) });
    }
    this.forms.routeForms(client, frame);
  }

  private async announceUsage(
    client: AgentConnection["client"],
    session_id: string,
    frame: unknown,
  ): Promise<void> {
    if (!turnEndedIn(frame)) return;
    const update = this.usage.take(session_id, this.contextWindowOf(session_id));
    if (update === undefined) return;
    await client.notify(methods.client.session.update, {
      session_id,
      update,
    } as unknown as UpdateSessionNotification);
  }

  private contextWindowOf(session_id: string): number | undefined {
    const facts = this.configOptionStates.factsOf(session_id);
    if (facts === undefined || facts.model_id === null) return undefined;
    return contextWindowOf(facts.model_id, this.services.text_models());
  }

  private tornDown(session_id: string | undefined): boolean {
    return session_id !== undefined && this.torn.has(session_id);
  }

  private async configOptionsFor(facts: SessionConfigFacts): Promise<SessionConfigOption[]> {
    return configOptionsOf(facts, this.services.text_models(), this.t);
  }

  private async announceConfigOptions(
    client: AgentConnection["client"],
    session_id: string,
    frame: unknown,
  ): Promise<void> {
    const update = updateIn(frame);
    const facts = sessionConfigFactsOf(update);
    if (facts === undefined) return;
    if (this.configOptionStates.unchanged(session_id, facts)) return;
    const configOptions = await this.configOptionsFor(facts);
    if (!this.configOptionStates.advance(session_id, facts, configOptions)) return;
    await client.notify(methods.client.session.update, {
      session_id,
      update: { sessionUpdate: "config_option_update", configOptions },
    } as unknown as UpdateSessionNotification);
  }

  private async setConfigOption(
    params: SetSessionConfigOptionRequest,
  ): Promise<{ configOptions: SessionConfigOption[] }> {
    const session_id = params.sessionId;
    const choice = configChoiceOf(params, this.t);
    const changed = await this.services.sessions.setModel(session_id, choice);
    const facts = configFactsOf(changed);
    const configOptions = await this.configOptionsFor(facts);
    this.configOptionStates.advance(session_id, facts, configOptions);
    return { configOptions };
  }

  private keeps(session_id: string, notification: UpdateSessionNotification): boolean {
    const record = recordOf((notification as { update?: unknown }).update);
    if (record === undefined) return true;
    if (record["sessionUpdate"] === "session_info_update") {
      const title = record["title"];
      const updatedAt = record["updatedAt"];
      return this.sessionInfos.advance(session_id, {
        ...(typeof title === "string" ? { title } : {}),
        ...(typeof updatedAt === "string" ? { updatedAt } : {}),
      });
    }
    if (record["sessionUpdate"] !== "tool_call_update") return true;
    const toolCallId = record["toolCallId"];
    const status = record["status"];
    if (typeof toolCallId !== "string" || typeof status !== "string") return true;
    return this.toolCallStates.advance(session_id, toolCallId, status as AcpToolStatus);
  }

  private async assetBytesOf(
    asset_id: string,
  ): Promise<{ mime: string; base64: string } | undefined> {
    try {
      return await this.services.assets.bytesOf(asset_id);
    } catch (cause) {
      const deleted = cause instanceof HostError && cause.category === "not-found";
      if (!deleted) {
        this.warn('[acp] cannot read the bytes of asset "{asset_id}": {why}', {
          asset_id,
          why: describe(cause),
        });
      }
      return undefined;
    }
  }

  private warn(text: string, params?: Record<string, string | number>): void {
    this.services.log.warn(this.t(text, params));
  }
}
