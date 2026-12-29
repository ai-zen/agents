import { describe } from "../../app/document.js";
import { resolve } from "node:path";

import type { Translator } from "../../app/translator/index.js";

import type { Log } from "../../app/ports.js";
import { assetSectionOf } from "../asset/records.js";
import { HostError, internalError } from "../../app/errors.js";
import {
  agent,
  methods,
  PROTOCOL_VERSION,
  RequestError,
  type AgentApp,
  type AgentConnection,
  type CancelSessionNotification,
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
import { acpFrameUpdatesOf, type AcpUpdate, type AssetBytesOf } from "./dialect.js";
import { failureOfCategory, invalidParams } from "./failures.js";
import {
  elicitationFormAdvertised,
  formAnswerOf,
  formFrameOf,
  formRouteOf,
  FormAsks,
} from "./forms.js";
import type { FormAnswer, FormRequest } from "../form/types.js";

import { promptText, type UploadImage } from "./promptText.js";
import type { SessionView } from "../session/records.js";
import type { AcpServices, Versions } from "./services.js";
import { SessionInfos } from "./notices.js";
import { HeldFrames, replayCompleteFrame, replayCursorOf, replayUpdatesOf } from "./replay.js";
import { ToolCallStates, type AcpToolStatus } from "./tools.js";
import { contextWindowOf, turnEndedIn, UsageStates } from "./usage.js";
import {
  SubagentStates,
  subagentGoneOf,
  subagentUpdateOf,
  type AcpSubagentUpdate,
} from "./subagents.js";
import type { RowChange } from "../session/Sessions.js";

const AGENT_NAME = "ai-zen";

type VersionedInfo = Implementation & { versions: Versions };

type StreamOutcome =
  { readonly kind: "lost"; readonly cause: unknown } | { readonly kind: "completed" };

interface FrameStream {
  readonly settled: Promise<void>;

  readonly ended: boolean;
  stop(): void;
}

function readFrames(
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

interface FirstFrame {
  readonly firstFrame: Promise<void>;
}

export class AcpAgent {
  private readonly streams = new Map<string, FrameStream>();

  private connection: AgentConnection | undefined;

  private elicitationForm = false;

  private readonly formAsks = new FormAsks();

  private readonly toolCallStates = new ToolCallStates();

  private readonly heldFrames = new HeldFrames();

  private readonly sessionInfos = new SessionInfos();

  private readonly configOptionStates = new ConfigOptionStates();

  private readonly usage = new UsageStates();

  private readonly subagents = new SubagentStates();

  private offRows: (() => void) | undefined;

  private sending: Promise<void> = Promise.resolve();

  private readonly pending = new Set<Promise<unknown>>();

  private readonly torn = new Set<string>();

  constructor(private readonly services: AcpServices) {}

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

    this.offRows = this.services.sessions.watchRows((change) => this.rowChanged(change));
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

    this.formAsks.clear();
    this.toolCallStates.clear();
    this.heldFrames.clear();
    this.sessionInfos.clear();
    this.configOptionStates.clear();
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
    this.elicitationForm = elicitationFormAdvertised(params.capabilities);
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
    const workspace = this.services.workspaces.ensure(cwd);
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

    const spaces = this.services.workspaces.list();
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
      const first = await this.attach(session_id);
      await this.sendStateBeforeReply(first);
      return configOptions === undefined ? {} : { configOptions };
    }

    this.heldFrames.hold(session_id);
    let first: FirstFrame | undefined;
    try {
      first = await this.attach(session_id);
      await this.replay(session_id);
    } finally {
      for (const frame of this.heldFrames.release(session_id)) this.forward(frame);
    }

    await this.sendStateBeforeReply(first);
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
    const spaces = this.services.workspaces.list();
    const home = spaces.find((space) => space.id === row.workspace_id)?.cwd;

    if (home === undefined || home === wanted) return row;
    throw invalidParams(
      this.t("无法继续会话「{session_id}」：它属于 {home}，不属于 {wanted}", {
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

  private async cancel(params: CancelSessionNotification): Promise<void> {
    const session_id = params.sessionId;
    try {
      await this.services.sessions.cancel(session_id);
    } catch (cause) {
      this.services.log.warn(
        this.t("[acp] 取消会话「{session_id}」失败：{why}", { session_id, why: describe(cause) }),
      );
    }
  }

  private async attach(session_id: string): Promise<FirstFrame | undefined> {
    this.torn.delete(session_id);
    const attached = this.streams.get(session_id);
    if (attached !== undefined && !attached.ended) {
      await attached.settled;
      return undefined;
    }

    this.streams.delete(session_id);

    let alive = false;
    let outcome: StreamOutcome | undefined;

    let firstFrameArrived: () => void = () => {};
    const firstFrame = new Promise<void>((resolve) => {
      firstFrameArrived = resolve;
    });

    const frames = this.services.sessions.updatesOf(session_id);
    const stream = readFrames(
      frames,
      (frame) => {
        this.forward(frame);
        firstFrameArrived();
      },
      (end) => {
        outcome = end;

        firstFrameArrived();
        this.streamEnded(session_id, end, alive);
      },
    );
    this.streams.set(session_id, stream);
    await stream.settled;
    alive = !stream.ended;
    if (!alive) throw attachFailure(session_id, outcome, this.t);

    this.reportChildren(session_id);
    return { firstFrame };
  }

  private async sendStateBeforeReply(first: FirstFrame | undefined): Promise<void> {
    if (first !== undefined) await first.firstFrame;
    await this.sending;
  }

  private async closeUnattached(session_id: string): Promise<void> {
    try {
      await this.services.sessions.close(session_id);
    } catch (cause) {
      this.services.log.warn(
        this.t("[acp] 关闭会话「{session_id}」（它从未挂上过）失败：{why}", {
          session_id,
          why: describe(cause),
        }),
      );
    }
  }

  private streamEnded(session_id: string, end: StreamOutcome, alive: boolean): void {
    const attached = this.streams.get(session_id);

    if (attached !== undefined && attached.ended) this.streams.delete(session_id);
    this.forgetSession(session_id);
    this.services.log.warn(
      end.kind === "completed"
        ? this.t(
            "[acp] 会话「{session_id}」的更新流断了（已结束）：宿主结束了它，在 session/resume 之前不会再有更新",
            { session_id },
          )
        : this.t("[acp] 会话「{session_id}」的更新流断了（出错）：{why}", {
            session_id,
            why: describe(end.cause),
          }),
    );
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
    this.formAsks.forget(session_id);
    this.toolCallStates.forget(session_id);
    this.sessionInfos.forget(session_id);
    this.configOptionStates.forget(session_id);
    this.usage.forget(session_id);

    this.subagents.forgetParent(session_id);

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
      )) {
        if (this.tornDown(session_id)) return;
        if (session_id !== undefined && !this.keeps(session_id, notification)) continue;
        await client.notify(methods.client.session.update, notification);
      }

      if (session_id !== undefined) await this.announceConfigOptions(client, session_id, frame);

      if (session_id !== undefined) await this.announceUsage(client, session_id, frame);
    } catch (cause) {
      this.services.log.warn(this.t("[acp] 发送更新失败：{why}", { why: describe(cause) }));
    }
    this.routeForms(client, frame);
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

  private rowChanged(change: RowChange): void {
    if (change.row === null) {
      const parentId = this.subagents.parentOf(change.session_id);
      if (parentId === undefined || !this.streams.has(parentId)) return;
      this.subagents.forgetChild(change.session_id);
      this.forward({ session_id: parentId, update: subagentGoneOf(change.session_id) });
      return;
    }
    const parentId = change.row.lineage;
    if (parentId === null || !this.streams.has(parentId)) return;
    this.reportChild(parentId, change.session_id);
  }

  private reportChildren(parentId: string): void {
    this.sending = this.sending.then(async () => {
      try {
        if (!this.streams.has(parentId)) return;
        for (const view of await this.services.sessions.listViews()) {
          if (view.lineage === parentId) this.sendSubagent(parentId, view);
        }
      } catch (cause) {
        this.services.log.warn(
          this.t("[acp] 上报「{parentId}」的子会话失败：{why}", {
            parentId,
            why: describe(cause),
          }),
        );
      }
    });
  }

  private reportChild(parentId: string, childId: string): void {
    this.sending = this.sending.then(async () => {
      try {
        if (!this.streams.has(parentId)) return;
        this.sendSubagent(parentId, await this.services.sessions.viewOf(childId));
      } catch (cause) {
        if (cause instanceof HostError && cause.category === "not-found") {
          if (this.subagents.parentOf(childId) === undefined) return;
          this.subagents.forgetChild(childId);
          this.forward({ session_id: parentId, update: subagentGoneOf(childId) });
          return;
        }
        this.services.log.warn(
          this.t("未能上报会话的子会话「{childId}」（父会话「{parentId}」）：{why}", {
            childId,
            parentId,
            why: describe(cause),
          }),
        );
      }
    });
  }

  private sendSubagent(parentId: string, view: SessionView): void {
    const cwd = this.services.workspaces.list().find((one) => one.id === view.workspace_id)?.cwd;
    const update: AcpSubagentUpdate = subagentUpdateOf(view, cwd);
    if (!this.subagents.advance(parentId, update)) return;
    this.forward({ session_id: parentId, update });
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
    const update = (notification as { update?: unknown }).update;
    if (typeof update !== "object" || update === null) return true;
    const record = update as Record<string, unknown>;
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
        this.services.log.warn(
          this.t("[acp] 读取素材「{asset_id}」的字节失败：{why}", {
            asset_id,
            why: describe(cause),
          }),
        );
      }
      return undefined;
    }
  }

  private routeForms(client: AgentConnection["client"], frame: unknown): void {
    const shown = formFrameOf(frame);
    if (shown.kind === "other") return;
    if (shown.kind === "broken") {
      this.services.log.warn(
        this.t("[acp] 无法从一次更新中读出表单：{why}", { why: this.t(shown.why) }),
      );
      return;
    }
    this.formAsks.retain(
      shown.session_id,
      shown.forms.map((form) => form.id),
    );
    for (const form of shown.forms) {
      const controller = this.formAsks.claim(shown.session_id, form.id);

      if (controller === undefined) continue;
      this.askForm(client, form, controller);
    }
  }

  private askForm(
    client: AgentConnection["client"],
    form: FormRequest,
    controller: AbortController,
  ): void {
    const route = formRouteOf(form, this.elicitationForm, this.t);
    if (route.kind === "cancel") {
      this.services.log.warn(
        this.t("[acp] 客户端的请求表单「{form_id}」按取消处理：{why}", {
          form_id: form.id,
          why: route.reason,
        }),
      );
      this.track(this.answerForm(form.id, { action: "cancel" }));
      return;
    }
    this.track(
      client
        .request(methods.client.elicitation.create, route.params, {
          cancellationSignal: controller.signal,
          stopWaitingOnCancel: true,
        })
        .then(
          (response) => {
            const answer = formAnswerOf(response);
            if (answer === undefined) {
              this.services.log.warn(
                this.t("[acp] 表单「{form_id}」的答复里有一个无法交还宿主的取值", {
                  form_id: form.id,
                }),
              );
              this.track(this.answerForm(form.id, { action: "cancel" }));
              return;
            }
            this.track(this.answerForm(form.id, answer));
          },
          (cause: unknown) => {
            if (controller.signal.aborted) return;
            this.services.log.warn(
              this.t("[acp] 向客户端请求表单「{form_id}」失败：{why}", {
                form_id: form.id,
                why: describe(cause),
              }),
            );
            this.track(this.answerForm(form.id, { action: "cancel" }));
          },
        ),
    );
  }

  private async answerForm(form_id: string, answer: FormAnswer): Promise<void> {
    try {
      await this.services.forms.answer(form_id, answer);
    } catch (cause) {
      this.services.log.warn(
        this.t("[acp] 答复表单「{form_id}」失败：{why}", { form_id, why: describe(cause) }),
      );
    }
  }
}

async function translated(
  frame: unknown,
  bytesOf: AssetBytesOf,
  t: Translator,
  log: Log,
): Promise<UpdateSessionNotification[]> {
  const update = updateIn(frame);
  if (update === undefined) return [acpFrameOf(frame)];
  let folded: AcpUpdate[] | undefined;
  try {
    folded = await acpFrameUpdatesOf(update, bytesOf, t, log);
  } catch (cause) {
    log.warn(t("[acp] 翻译一次更新失败：{why}", { why: describe(cause) }));
    return [acpFrameOf(frame)];
  }

  if (folded === undefined) return [acpFrameOf(frame)];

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

function refuseUnsupportedInputs(
  params: {
    readonly mcpServers?: readonly unknown[] | null;
    readonly additionalDirectories?: readonly unknown[] | null;
  },
  what: "create" | "resume",
  t: Translator,
): void {
  const which = what === "create" ? t("创建会话") : t("继续会话");
  const servers = params.mcpServers ?? [];
  if (servers.length > 0) {
    throw invalidParams(
      t("无法{what}：本宿主不连接任何 MCP 服务器，无法接受传入的 {count} 个", {
        what: which,
        count: servers.length,
      }),
    );
  }
  const dirs = params.additionalDirectories ?? [];
  if (dirs.length > 0) {
    throw invalidParams(
      t(
        "无法{what}：本宿主没有额外的工作区根目录，一个会话只属于它创建时所在的那个目录（传入的是 {count} 个 additionalDirectories）",
        { what: which, count: dirs.length },
      ),
    );
  }
}

async function systemPromptTextOf(
  system_prompt: unknown,
  what: "create" | "resume",
  t: Translator,
): Promise<string | undefined> {
  const which = what === "create" ? t("创建会话") : t("继续会话");
  if (system_prompt === undefined || system_prompt === null) return undefined;
  if (typeof system_prompt !== "object" || Array.isArray(system_prompt)) {
    throw invalidParams(t("无法{what}：system_prompt 必须是对象", { what: which }));
  }
  const { mode, content } = system_prompt as { mode?: unknown; content?: unknown };
  if (mode !== "append") {
    throw invalidParams(
      t("无法{what}：本 agent 只接受「append」模式的 system_prompt，不接受 {mode}", {
        what: which,
        mode: JSON.stringify(mode),
      }),
    );
  }
  if (!Array.isArray(content) || content.length === 0) {
    throw invalidParams(
      t("无法{what}：system_prompt.content 是空的，它至少需要一个文本块", { what: which }),
    );
  }
  for (const block of content) {
    const type =
      typeof block === "object" && block !== null ? (block as { type?: unknown }).type : undefined;
    if (type !== "text") {
      throw invalidParams(
        t("无法{what}：本 agent 的 system_prompt.content 只接受文本块，不接受 {kind}", {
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
        t("无法{what}：本 agent 的 system_prompt.content 只接受文本块", { what: which }),
      );
    },
    t,
  );

  if (typeof folded !== "string") {
    throw invalidParams(t("无法{what}：system_prompt.content 没有归并成单一文本", { what: which }));
  }
  return folded;
}

function updateIn(frame: unknown): unknown {
  if (typeof frame !== "object" || frame === null) return undefined;
  return (frame as Record<string, unknown>)["update"];
}

function attachFailure(
  session_id: string,
  outcome: StreamOutcome | undefined,
  t: Translator,
): unknown {
  const why = outcome?.kind === "lost" ? describe(outcome.cause) : t("它在输出任何数据前已关闭");
  return new Error(t("无法连接会话「{session_id}」的更新流：{why}", { session_id, why }));
}

function failureOf(cause: unknown, params: unknown): RequestError {
  if (cause instanceof RequestError) return cause;
  if (!(cause instanceof HostError)) {
    return failureOfCategory(undefined, describe(cause), undefined);
  }
  const session_id = sessionIdIn(params, "sessionId") ?? sessionIdIn(cause.details, "session_id");
  return failureOfCategory(cause.code, cause.message, session_id);
}

function sessionIdIn(value: unknown, key: "sessionId" | "session_id"): string | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const session_id = (value as Record<string, unknown>)[key];
  return typeof session_id === "string" && session_id !== "" ? session_id : undefined;
}
