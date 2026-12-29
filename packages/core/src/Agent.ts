import AsyncQueue, { QueueInputPausedError } from "@ai-zen/async-queue";
import EventBus from "@ai-zen/event-bus";
import { AgentNS } from "./AgentNS.js";
import type { ChatRequest } from "./Model.js";
import { AgentContext } from "./AgentContext.js";
import type { UnknownToolContext } from "./AgentContext.js";
import { AgentError } from "./AgentError.js";
import { ToolCallContext } from "./ToolCallContext.js";
import { Message } from "./Message.js";
import { inboxEntryMessage } from "./Inbox.js";
import { hasContent, isSendable, isSendableCall, reconcileAborted } from "./Aborted.js";
import { applyChunk } from "./applyChunk.js";

export type HookResult = string | void | Promise<string | void>;

export interface OuterLoopContext {
  agent: Agent;

  entries: AgentNS.InboxEntry[];
}

export interface InnerLoopContext {
  agent: Agent;

  request: ChatRequest & { messages: AgentNS.Message[] };
}

export interface LifecycleContext {
  agent: Agent;
}

export interface ToolHookContext {
  agent: Agent;
  tool_call: ToolCallContext;
}

export interface AgentHooks {
  onStart?(ctx: LifecycleContext): HookResult;

  onInboxOutputPaused?(ctx: LifecycleContext): HookResult;

  onInboxOutputResumed?(ctx: LifecycleContext): HookResult;

  onInboxInputPaused?(ctx: LifecycleContext): HookResult;

  onInboxInputResumed?(ctx: LifecycleContext): HookResult;

  onAbort?(ctx: LifecycleContext): HookResult;
  onIdle?(ctx: LifecycleContext): HookResult;
  onStop?(ctx: LifecycleContext): HookResult;
  onKill?(ctx: LifecycleContext): HookResult;
  onOuterLoopStart?(ctx: OuterLoopContext): HookResult;
  onOuterLoopEnd?(ctx: OuterLoopContext): HookResult;
  onInnerLoopStart?(ctx: InnerLoopContext): HookResult;
  onInnerLoopEnd?(ctx: InnerLoopContext): HookResult;
  onToolStart?(ctx: ToolHookContext): HookResult;

  onUnknownTool?(ctx: UnknownToolContext): HookResult;

  onToolEnd?(ctx: ToolHookContext): HookResult;
}

export interface Stamp {
  seq: number;
  at: string;
}

export interface EventBase extends Stamp {
  agent: Agent;
}

export interface StateEvent extends EventBase {
  from: AgentNS.AgentState;
}

export interface MessageEvent extends EventBase {
  message: AgentNS.Message;
}

export interface EntriesEvent extends EventBase {
  entries: AgentNS.InboxEntry[];
}

export interface InboxAddedEvent extends EventBase {
  entry: AgentNS.InboxEntry;
}

export interface RequestReadyEvent extends EventBase {
  request: ChatRequest & { messages: AgentNS.Message[] };
}

export interface RequestFailedEvent extends EventBase {
  message: AgentNS.Message;
  error: Error;
}

export interface DeltaEvent extends EventBase {
  chunk: unknown;
  source: { message: AgentNS.Message };
}

export interface DeniedEvent extends EventBase {
  hook: string;
  reason: string;
  detail?: unknown;
}

export interface FailedEvent extends EventBase {
  error: AgentError | Error;
  message?: AgentNS.Message;
}

export interface ObserverFailedEvent extends EventBase {
  event: keyof AgentEvents;
  error: Error;
}

export interface AgentEvents {
  start: LifecycleContext & Stamp;
  stop: LifecycleContext & Stamp;
  kill: LifecycleContext & Stamp;
  abort: LifecycleContext & Stamp;
  idle: StateEvent;
  pending: StateEvent;
  working: StateEvent;
  "inbox-output-paused": LifecycleContext & Stamp;
  "inbox-output-resumed": LifecycleContext & Stamp;
  "inbox-input-paused": LifecycleContext & Stamp;
  "inbox-input-resumed": LifecycleContext & Stamp;
  "outer-loop-start": OuterLoopContext & Stamp;
  "outer-loop-end": OuterLoopContext & Stamp;
  "inner-loop-start": InnerLoopContext & { message: AgentNS.Message } & Stamp;
  "inner-loop-end": InnerLoopContext & { message: AgentNS.Message } & Stamp;
  "tool-start": ToolHookContext & Stamp;
  "tool-end": ToolHookContext & Stamp;
  "unknown-tool": UnknownToolContext & Stamp;
  "inbox-added": InboxAddedEvent;
  "inbox-taken": EntriesEvent;
  "inbox-cleared": EntriesEvent;
  "message-added": MessageEvent;
  "message-changed": MessageEvent;
  "message-removed": MessageEvent;
  "message-finished": MessageEvent;
  delta: DeltaEvent;
  "request-ready": RequestReadyEvent;
  "request-open": MessageEvent;
  "request-failed": RequestFailedEvent;
  "response-finished": MessageEvent;
  denied: DeniedEvent;
  failed: FailedEvent;
  "observer-failed": ObserverFailedEvent;
}

type HookContext =
  LifecycleContext | OuterLoopContext | InnerLoopContext | ToolHookContext | UnknownToolContext;

export class Agent extends AgentContext {
  private _state: AgentNS.AgentState = "idle";

  get state(): AgentNS.AgentState {
    return this._state;
  }

  private _hooks: AgentHooks[] = [];
  private bus = new EventBus();

  private inbox = new AsyncQueue<AgentNS.InboxEntry>();

  private killed = false;

  private stopRequested = false;

  private deathSaid = false;

  private gone = false;

  private fed = false;

  private reportingObserverFailure = false;

  private readonly settled = new WeakSet<AgentNS.Message>();

  private seq = 0;

  private runPromise?: Promise<void>;

  private controller?: AbortController;

  on<K extends keyof AgentEvents>(type: K, handler: (payload: AgentEvents[K]) => void): () => void {
    const wrapped = (payload: AgentEvents[K]) => {
      try {
        handler(payload);
      } catch (thrown) {
        if (this.reportingObserverFailure) return;
        this.reportingObserverFailure = true;
        try {
          const error = thrown instanceof Error ? thrown : new Error(String(thrown));
          this.emit("observer-failed", { agent: this, event: type, error });
        } finally {
          this.reportingObserverFailure = false;
        }
      }
    };
    const subscription = this.bus.on(type as string, wrapped as (...args: any[]) => any);
    return () => subscription.dispose();
  }

  emit<K extends keyof AgentEvents>(type: K, payload: Omit<AgentEvents[K], "seq" | "at">): void {
    if (this.gone) return;
    this.bus.emit(type as string, {
      ...payload,
      seq: ++this.seq,
      at: new Date().toISOString(),
    });
  }

  use(hooks: AgentHooks): void {
    this._hooks.push(hooks);
  }

  private async dispatchHook(
    hook: keyof AgentHooks,
    ctx?: HookContext,
  ): Promise<string | undefined> {
    const deniable =
      hook === "onInnerLoopStart" || hook === "onToolStart" || hook === "onUnknownTool";

    for (const hooks of this._hooks) {
      const fn = (hooks as Record<string, unknown>)[hook as string];
      if (typeof fn !== "function") continue;

      try {
        const r = await (fn as (ctx?: unknown) => HookResult).call(hooks, ctx);

        if (deniable && r !== undefined) return r;
      } catch (error) {
        const wrapped = error instanceof Error ? error : new Error(String(error));
        this.emit("failed", { agent: this, error: wrapped });

        if (deniable) return `插件 ${String(hook)} 抛错：${wrapped.message}`;
      }
    }
    return undefined;
  }

  private async dispatch(hook: keyof AgentHooks, ctx: HookContext): Promise<string | undefined> {
    const denied = await this.dispatchHook(hook, ctx);
    if (denied !== undefined) {
      this.emit("denied", {
        agent: this,
        hook,
        reason: denied,
        ...(hook === "onToolStart"
          ? { detail: { tool_call: (ctx as ToolHookContext).tool_call.tool_call } }
          : hook === "onUnknownTool"
            ? { detail: { tool_call: (ctx as UnknownToolContext).tool_call } }
            : {}),
      });
      return denied;
    }
    const name = hook
      .slice(2)
      .replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`)
      .replace(/^-/, "");
    this.emit(name as never, ctx as never);
    return undefined;
  }

  start(): Promise<void> {
    if (this.runPromise) return this.runPromise;

    this.runPromise = this.outerLoop().catch((error: unknown) => {
      this.emit("failed", { agent: this, error: error as Error });
    });

    void this.dispatch("onStart", { agent: this });
    return this.runPromise;
  }

  private async outerLoop(): Promise<void> {
    for await (const entries of this.inbox.asTakeAll()) {
      this.setState("working");

      const before = new Map(this.messages.map((m) => [m, m.status]));
      const removed = reconcileAborted(this.messages, this.aborted_strategy, this.aborted_reason);
      for (const message of removed) this.emit("message-removed", { agent: this, message });
      for (const message of this.messages) {
        if (!before.has(message)) this.emit("message-added", { agent: this, message });
      }
      for (const message of this.messages) {
        if (before.get(message) !== undefined && before.get(message) !== message.status) {
          this.touch(message);
        }
      }
      for (const message of this.messages) this.settle(message);

      for (const entry of entries) {
        const message = inboxEntryMessage(entry);
        if (message) this.append(message);
      }

      this.emit("inbox-taken", { agent: this, entries });

      const ctx: OuterLoopContext = { agent: this, entries };
      await this.dispatch("onOuterLoopStart", ctx);
      await this.innerLoops();
      await this.dispatch("onOuterLoopEnd", ctx);

      if (!this.inbox.isDone) {
        this.setState(this.inbox.size === 0 ? "idle" : "pending");
      }
    }

    this.markDead();
  }

  private async innerLoops(): Promise<void> {
    while (true) {
      if (this.killed) return;

      const request: ChatRequest & { messages: AgentNS.Message[] } = {
        params: { ...this.params },
        messages: this.messages.filter(isSendable).map((message) => ({
          ...message,
          content: Array.isArray(message.content) ? [...message.content] : message.content,
        })),
        tools: this.sent_tools.map((tool) => ({
          type: "function" as const,
          function: {
            name: tool.name,
            description: tool.description,
            parameters: tool.parameters,
          },
        })),
      };
      const innerCtx: InnerLoopContext & { message?: AgentNS.Message } = { agent: this, request };

      const message = new Message({
        id: this.new_message_id(),
        role: AgentNS.Role.Assistant,
        status: AgentNS.MessageStatus.Pending,
        model_id: this.model.id,
      });
      innerCtx.message = message;
      if ((await this.dispatch("onInnerLoopStart", innerCtx)) !== undefined) return;
      this.append(message);
      if (this.killed) return;

      let hadTools = false;
      turn: {
        const controller = new AbortController();
        const abortRx = new Promise<void>((resolve) => {
          controller.signal.addEventListener("abort", () => resolve(), { once: true });
        });
        this.controller = controller;

        try {
          this.emit("request-ready", { agent: this, request: innerCtx.request });

          const open = (): void => {
            message.status = AgentNS.MessageStatus.Writing;
            this.emit("request-open", { agent: this, message });
          };

          try {
            for await (const delta of this.model.run(innerCtx.request, {
              signal: controller.signal,
              onopen: open,
              onerror: (cause: unknown) => {
                this.emit("request-failed", {
                  agent: this,
                  message,
                  error: cause instanceof Error ? cause : new Error(String(cause)),
                });
              },
            })) {
              this.emit("delta", { agent: this, chunk: delta, source: { message } });
              applyChunk(message, delta);
            }
          } catch (error) {
            throw this.toAgentError(error, "stream-failed", controller);
          }

          if (controller.signal.aborted) {
            message.status = AgentNS.MessageStatus.Aborted;
            this.settle(message);
            break turn;
          }

          message.status = AgentNS.MessageStatus.Completed;
          this.emit("response-finished", { agent: this, message });
          this.settle(message);

          const calls = (message.tool_calls ?? []).filter(isSendableCall);
          if (calls.length > 0) {
            const jobs = calls.map((call) => ({
              call,
              result: this.append(Message.Tool(call)),
            }));
            await Promise.all(
              jobs.map(async ({ call, result }) => {
                const matched = this.tools.find((tool) => tool.name === call.function?.name);

                const toolCtx = new ToolCallContext({
                  agent: this,
                  cwd: this.cwd,
                  session_id: this.session_id,
                  tool_call: call,
                  tool: matched,
                  result_message: result,
                  signal: controller.signal,
                });

                const failedContent = (error: unknown): string => {
                  const text =
                    (error as { message?: string } | undefined)?.message ?? String(error);
                  return `执行工具 ${call.function?.name} 时出错: ${text}`;
                };

                let toolDenied: string | undefined;
                let toolStatus: AgentNS.MessageStatus = AgentNS.MessageStatus.Error;
                try {
                  toolDenied = matched
                    ? await this.dispatch("onToolStart", { agent: this, tool_call: toolCtx })
                    : await this.dispatch("onUnknownTool", {
                        agent: this,
                        tool_call: call,
                        available_tools: this.tools,
                      });
                  if (toolDenied !== undefined) {
                    result.content = toolDenied;
                    toolStatus = AgentNS.MessageStatus.Completed;
                  } else if (!matched) {
                    result.content = `未知工具: ${call.function?.name}，没有找到对应的工具实现。`;
                    toolStatus = AgentNS.MessageStatus.Completed;
                  } else if (toolCtx.parse_error) {
                    result.content = `参数解析错误: ${toolCtx.parse_error}\n请检查你提供的参数格式，确保是合法的 JSON。`;
                    toolStatus = AgentNS.MessageStatus.Error;
                  } else {
                    const running = matched.call(toolCtx.parsed_args ?? {}, toolCtx).then(
                      (value) => ({ value }),
                      (error: unknown) => ({ error }),
                    );
                    const first = await Promise.race([running, abortRx.then(() => undefined)]);

                    const settled =
                      first ??
                      (await Promise.race([
                        running,
                        new Promise<undefined>((resolve) => setImmediate(() => resolve(undefined))),
                      ]));
                    if (settled === undefined) {
                      toolStatus = AgentNS.MessageStatus.Aborted;
                    } else if ("error" in settled) {
                      result.content = failedContent(settled.error);
                      toolStatus =
                        first === undefined
                          ? AgentNS.MessageStatus.Aborted
                          : AgentNS.MessageStatus.Error;
                    } else {
                      if (settled.value !== undefined) {
                        result.content =
                          typeof settled.value === "string" ? settled.value : [...settled.value];
                      }
                      toolStatus =
                        first === undefined
                          ? AgentNS.MessageStatus.Aborted
                          : AgentNS.MessageStatus.Completed;
                    }
                  }
                } catch (error: any) {
                  result.content = failedContent(error);
                  toolStatus = AgentNS.MessageStatus.Error;
                } finally {
                  if (toolStatus === AgentNS.MessageStatus.Aborted && !hasContent(result)) {
                    result.content = this.aborted_reason;
                  }
                  result.status = toolStatus;
                  this.touch(result);
                  this.settle(result);
                }

                if (matched && toolDenied === undefined) {
                  await this.dispatch("onToolEnd", { agent: this, tool_call: toolCtx });
                }
              }),
            );
            hadTools = true;
          }

          if (controller.signal.aborted) hadTools = false;
          break turn;
        } catch (error) {
          if (controller.signal.aborted) {
            message.status = AgentNS.MessageStatus.Aborted;
            this.touch(message);
            this.settle(message);
            break turn;
          }

          const agentError =
            error instanceof AgentError ? error : new AgentError("stream-failed", String(error));
          message.status = AgentNS.MessageStatus.Error;

          message.error = agentError;
          this.touch(message);
          this.emit("failed", { agent: this, error: agentError, message });
          this.settle(message);
          break turn;
        } finally {
          this.controller = undefined;
        }
      }

      await this.dispatch("onInnerLoopEnd", innerCtx);

      if (!hadTools) return;

      const landed = this.inbox.takeAll((entry) => entry.priority === "high");
      if (landed.length > 0) {
        for (const entry of landed) {
          const incoming = inboxEntryMessage(entry);
          if (incoming) this.append(incoming);
        }

        this.emit("inbox-taken", { agent: this, entries: landed });
      }
    }
  }

  stop(): void {
    if (this.stopRequested) return;
    this.stopRequested = true;
    this.pauseInboxInput();
    this.inbox.resumeOutput();
    this.inbox.done();

    void this.dispatchHook("onStop", { agent: this });
    if (!this.started) this.markDead();
  }

  kill(): void {
    if (this.killed) return;
    this.killed = true;
    this.pauseInboxInput();
    this.inbox.resumeOutput();
    this.clearInbox();
    this.inbox.done();
    this.abortTurn();

    void this.dispatchHook("onKill", { agent: this });
    if (!this.started) this.markDead();
  }

  get isInboxInputPaused(): boolean {
    return this.inbox.isInputPaused;
  }

  pauseInboxInput(): void {
    if (this.inbox.isInputPaused) return;
    this.inbox.pauseInput();
    void this.dispatch("onInboxInputPaused", { agent: this });
  }

  resumeInboxInput(): void {
    if (this.inbox.isDone || !this.inbox.isInputPaused) return;
    this.inbox.resumeInput();
    void this.dispatch("onInboxInputResumed", { agent: this });
  }

  get isInboxOutputPaused(): boolean {
    return this.inbox.isOutputPaused;
  }

  pauseInboxOutput(): void {
    if (this.inbox.isDone || this.inbox.isOutputPaused) return;
    this.inbox.pauseOutput();
    void this.dispatch("onInboxOutputPaused", { agent: this });
  }

  abort(): void {
    if (this.inbox.isDone) return;

    this.abortTurn();
    this.pauseInboxOutput();
    void this.dispatch("onAbort", { agent: this });
  }

  resumeInboxOutput(): void {
    if (!this.inbox.isOutputPaused) return;
    this.inbox.resumeOutput();
    void this.dispatch("onInboxOutputResumed", { agent: this });
  }

  send(input?: AgentNS.InboxInput): void {
    if (this.lifetime === "one-shot") {
      if (this.fed) {
        throw new AgentError("closed", `one-shot agent(${this.id}) takes only its first delivery`);
      }
      this.fed = true;
    }

    const created_at = Date.now();
    const entry: AgentNS.InboxEntry =
      typeof input === "string" || Array.isArray(input)
        ? {
            message_id: this.new_message_id(),
            created_at,
            priority: "high",
            source: { kind: "user" },
            content: input,
          }
        : input === undefined || input.content === undefined
          ? { created_at, priority: "low", content: undefined }
          : {
              message_id: input.message_id ?? this.new_message_id(),
              created_at,
              priority: input.priority,
              source: input.source,
              content: input.content,
            };

    try {
      this.inbox.push(entry);
    } catch (error) {
      if (error instanceof QueueInputPausedError) {
        if (this.inbox.isDone) {
          throw new AgentError("closed", `agent(${this.id}): delivering after it was closed`);
        }
        throw new AgentError("input-paused", `agent(${this.id}): the input gate is closed`);
      }
      throw error;
    }

    this.refreshStateFromInbox();

    this.emit("inbox-added", { agent: this, entry });
  }

  restore(entries: readonly AgentNS.InboxEntry[]): void {
    if (this.lifetime === "one-shot") {
      throw new Error(
        `restore() cannot be used on one-shot agent(${this.id}): its lifetime lives on the call stack, there is no "wait again after a restart"`,
      );
    }
    if (this.inbox.isDone) {
      throw new AgentError(
        "closed",
        `agent(${this.id}): restoring inbox entries after it was closed`,
      );
    }

    for (const entry of entries) {
      if (typeof entry.created_at !== "number" || !Number.isFinite(entry.created_at)) {
        throw new Error(
          "restore() received a malformed InboxEntry: created_at must be the stored timestamp number",
        );
      }
      if (entry.priority !== "high" && entry.priority !== "low") {
        throw new Error("restore() received a malformed InboxEntry: priority must be high or low");
      }
      if (entry.content !== undefined && entry.source === undefined) {
        throw new Error(
          "restore() received a malformed InboxEntry: an entry carrying content must also carry source",
        );
      }
    }
    if (entries.length === 0) return;

    const restored: AgentNS.InboxEntry[] = entries.map((entry) =>
      entry.content === undefined
        ? { created_at: entry.created_at, priority: "low", content: undefined }
        : {
            message_id: entry.message_id,
            created_at: entry.created_at,
            priority: entry.priority,
            source: entry.source,
            content: entry.content,
          },
    );
    try {
      this.inbox.push(...restored);
    } catch (error) {
      if (error instanceof QueueInputPausedError) {
        throw new AgentError("input-paused", `agent(${this.id}): the input gate is closed`);
      }
      throw error;
    }

    this.refreshStateFromInbox();
  }

  async sendAndWait(
    input?: AgentNS.InboxInput,
    options?: { signal?: AbortSignal },
  ): Promise<AgentNS.Message[]> {
    if (this.lifetime !== "one-shot") {
      throw new Error(
        `sendAndWait() only works on an agent whose lifetime is "one-shot": a resident session has no "wait until the round is done", it only has send()`,
      );
    }

    const hasContent =
      typeof input === "string" || Array.isArray(input) || input?.content !== undefined;
    if (!hasContent && this.messages.length === 0) {
      throw new Error(
        "sendAndWait() was called with no messages: there is no fuel, turning the key would only send an empty request",
      );
    }

    this.start();
    this.send(input);
    if (this.state !== "idle") {
      const signal = options?.signal;
      const aborted = new Promise<void>((resolve) => {
        if (signal?.aborted) resolve();
        else signal?.addEventListener("abort", () => resolve(), { once: true });
      });
      await Promise.race([
        this.bus.promise("idle"),
        this.bus.promise("stop"),
        this.bus.promise("kill"),
        aborted,
      ]);
    }
    return this.messages;
  }

  async runOnce(
    input?: AgentNS.InboxInput,
    options?: { signal?: AbortSignal },
  ): Promise<AgentNS.Message[]> {
    if (this.lifetime !== "one-shot") {
      throw new Error(
        'runOnce() only works on an agent whose lifetime is "one-shot": it closes that agent',
      );
    }
    if (this.runPromise) {
      throw new Error(
        "runOnce() only works on an agent that has not been started yet: it closes that agent",
      );
    }

    const death = this.start();

    const onAbort = () => {
      this.abort();
      this.stop();
    };
    options?.signal?.addEventListener("abort", onAbort, { once: true });

    try {
      await this.sendAndWait(input, options);
      this.stop();
      await death;
      return this.messages;
    } catch (error) {
      this.kill();
      await death;
      throw error;
    } finally {
      options?.signal?.removeEventListener("abort", onAbort);
    }
  }

  clearInbox(): AgentNS.InboxEntry[] {
    const entries = this.inbox.clear();
    if (entries.length) {
      if (!this.killed) this.refreshStateFromInbox();
      this.emit("inbox-cleared", { agent: this, entries });
    }
    return entries;
  }

  rewind(message_id: string): AgentNS.Message[] {
    const at = this.messages.findIndex((message) => message.id === message_id);
    if (at < 0) return [];

    const removed = this.messages.splice(at);
    for (const message of removed) this.emit("message-removed", { agent: this, message });
    return removed;
  }

  get started(): boolean {
    return this.runPromise !== undefined;
  }

  get inboxSize(): number {
    return this.inbox.size;
  }

  private toAgentError(
    error: unknown,
    code: "request-failed" | "stream-failed",
    controller: AbortController,
  ): unknown {
    if (controller.signal.aborted) return error;
    if (error instanceof AgentError) return error;
    const message = error instanceof Error ? error.message : String(error);
    return new AgentError(code, message, { cause: error });
  }

  private abortTurn(): void {
    this.controller?.abort();
  }

  private refreshStateFromInbox(): void {
    if (this.state === "working") return;
    this.setState(this.inbox.size === 0 ? "idle" : "pending");
  }

  private setState(next: AgentNS.AgentState): void {
    const from = this.state;
    if (from === next) return;
    this._state = next;

    this.emit(next, { agent: this, from });
    if (next === "idle") void this.dispatchHook("onIdle", { agent: this });
  }

  private markDead(): void {
    this._state = "idle";
    if (this.deathSaid) return;
    this.deathSaid = true;
    this.emit(this.killed ? "kill" : "stop", { agent: this });

    this.gone = true;
  }

  private settle(message: AgentNS.Message): void {
    if (
      message.status !== AgentNS.MessageStatus.Completed &&
      message.status !== AgentNS.MessageStatus.Error &&
      message.status !== AgentNS.MessageStatus.Aborted
    ) {
      return;
    }
    if (this.settled.has(message)) return;
    this.settled.add(message);
    this.emit("message-finished", { agent: this, message });
  }

  append(message: AgentNS.Message): AgentNS.Message {
    const appended = super.append(message);
    this.emit("message-added", { agent: this, message: appended });

    this.settle(appended);
    return appended;
  }

  private touch(message: AgentNS.Message): void {
    this.emit("message-changed", { agent: this, message });
  }
}
