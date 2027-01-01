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

type AgentLifecycle = "fresh" | "running" | "stopping" | "stopped" | "killed";

export interface OuterLoopContext {
  agent: Agent;

  entries: AgentNS.InboxEntry[];
}

export interface InnerLoopContext {
  agent: Agent;

  request: ChatRequest & { messages: AgentNS.Message[] };

  answer: AgentNS.Message;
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

export interface EventBase {
  agent: Agent;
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

export interface AnswerEvent extends EventBase {
  answer: AgentNS.Message;
}

export interface RequestReadyEvent extends EventBase {
  request: ChatRequest & { messages: AgentNS.Message[] };
}

export interface RequestErrorEvent extends EventBase {
  answer: AgentNS.Message;
  error: Error;
}

export interface DeltaEvent extends EventBase {
  chunk: unknown;
  answer: AgentNS.Message;
}

export interface DeniedEvent extends EventBase {
  hook: string;
  reason: string;
}

export interface FailedEvent extends EventBase {
  error: AgentError | Error;
  answer?: AgentNS.Message;
}

export interface AgentEvents {
  start: LifecycleContext;
  stop: LifecycleContext;
  kill: LifecycleContext;
  abort: LifecycleContext;
  idle: EventBase;
  pending: EventBase;
  working: EventBase;
  "inbox-output-paused": LifecycleContext;
  "inbox-output-resumed": LifecycleContext;
  "inbox-input-paused": LifecycleContext;
  "inbox-input-resumed": LifecycleContext;
  "outer-loop-start": OuterLoopContext;
  "outer-loop-end": OuterLoopContext;
  "inner-loop-start": InnerLoopContext;
  "inner-loop-end": InnerLoopContext;
  "tool-start": ToolHookContext;
  "tool-end": ToolHookContext;
  "unknown-tool": UnknownToolContext;
  "inbox-added": InboxAddedEvent;
  "inbox-taken": EntriesEvent;
  "inbox-cleared": EntriesEvent;
  "message-added": MessageEvent;
  "message-changed": MessageEvent;
  "message-removed": MessageEvent;
  delta: DeltaEvent;
  "request-ready": RequestReadyEvent;
  "request-open": AnswerEvent;
  "request-error": RequestErrorEvent;
  "response-finished": AnswerEvent;
  denied: DeniedEvent;
  failed: FailedEvent;
}

type HookContext =
  LifecycleContext | OuterLoopContext | InnerLoopContext | ToolHookContext | UnknownToolContext;

type DispatchedHook =
  | "onStart"
  | "onAbort"
  | "onInboxOutputPaused"
  | "onInboxOutputResumed"
  | "onInboxInputPaused"
  | "onInboxInputResumed"
  | "onOuterLoopStart"
  | "onOuterLoopEnd"
  | "onInnerLoopStart"
  | "onInnerLoopEnd"
  | "onToolStart"
  | "onUnknownTool"
  | "onToolEnd";

const HOOK_EVENTS: Readonly<Record<DispatchedHook, keyof AgentEvents>> = {
  onStart: "start",
  onAbort: "abort",
  onInboxOutputPaused: "inbox-output-paused",
  onInboxOutputResumed: "inbox-output-resumed",
  onInboxInputPaused: "inbox-input-paused",
  onInboxInputResumed: "inbox-input-resumed",
  onOuterLoopStart: "outer-loop-start",
  onOuterLoopEnd: "outer-loop-end",
  onInnerLoopStart: "inner-loop-start",
  onInnerLoopEnd: "inner-loop-end",
  onToolStart: "tool-start",
  onUnknownTool: "unknown-tool",
  onToolEnd: "tool-end",
};

export class Agent extends AgentContext {
  private _state: AgentNS.AgentState = "idle";

  get state(): AgentNS.AgentState {
    return this._state;
  }

  private _hooks: AgentHooks[] = [];
  private bus = new EventBus();

  private inbox = new AsyncQueue<AgentNS.InboxEntry>();

  private lifecycle: AgentLifecycle = "fresh";

  private get dead(): boolean {
    return this.lifecycle === "killed";
  }

  private controller?: AbortController;

  on<K extends keyof AgentEvents>(type: K, handler: (payload: AgentEvents[K]) => void): () => void {
    return this.bus.on(type as string, (payload: AgentEvents[K]) => {
      try {
        handler(payload);
      } catch (error) {
        console.error(error);
      }
    }).dispose;
  }

  emit<K extends keyof AgentEvents>(type: K, payload: AgentEvents[K]): void {
    this.bus.emit(type as string, payload);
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

        if (deniable) return `plugin ${String(hook)} threw: ${wrapped.message}`;
      }
    }
    return undefined;
  }

  private async dispatch(hook: DispatchedHook, ctx: HookContext): Promise<string | undefined> {
    const denied = await this.dispatchHook(hook, ctx);
    if (denied !== undefined) {
      this.emit("denied", { agent: this, hook, reason: denied });
      return denied;
    }
    this.emit(HOOK_EVENTS[hook], ctx as never);
    return undefined;
  }

  start(): Promise<void> {
    if (this.lifecycle !== "fresh") return Promise.resolve();
    this.lifecycle = "running";

    void this.dispatch("onStart", { agent: this });
    return this.outerLoop().catch((error: unknown) => {
      this.emit("failed", { agent: this, error: error as Error });
    });
  }

  private async outerLoop(): Promise<void> {
    for await (const entries of this.inbox.asTakeAll()) {
      this.setState("working");

      const before = new Map(this.messages.map((m) => [m, m.status]));
      const removed = reconcileAborted(this.messages, this.aborted_strategy, this.aborted_reason);
      for (const message of removed) this.emit("message-removed", { agent: this, message });
      for (const message of this.messages) {
        if (!before.has(message)) {
          this.emit("message-added", { agent: this, message });
        } else if (before.get(message) !== message.status) {
          this.emit("message-changed", { agent: this, message });
        }
      }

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

    this._state = "idle";
    this.emit(this.dead ? "kill" : "stop", { agent: this });
    if (!this.dead) this.lifecycle = "stopped";
  }

  private initialContext(): InnerLoopContext {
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
    const answer = new Message({
      id: this.new_message_id(),
      role: AgentNS.Role.Assistant,
      status: AgentNS.MessageStatus.Pending,
      model_id: this.model.id,
    });
    return { agent: this, request, answer };
  }

  private async innerLoops(): Promise<void> {
    while (true) {
      if (this.dead) return;

      const innerCtx = this.initialContext();
      if ((await this.dispatch("onInnerLoopStart", innerCtx)) !== undefined) return;
      this.append(innerCtx.answer);
      if (this.dead) return;

      const hadTools = await this.runTurn(innerCtx);
      await this.dispatch("onInnerLoopEnd", innerCtx);

      if (!hadTools) return;
      this.absorbHighPriorityEntries();
    }
  }

  private async runTurn(innerCtx: InnerLoopContext): Promise<boolean> {
    const { answer } = innerCtx;
    const controller = new AbortController();
    const abortRx = new Promise<void>((resolve) => {
      controller.signal.addEventListener("abort", () => resolve(), { once: true });
    });
    this.controller = controller;

    let hadTools = false;
    try {
      this.emit("request-ready", { agent: this, request: innerCtx.request });

      const onopen = (): void => {
        answer.status = AgentNS.MessageStatus.Writing;
        this.emit("request-open", { agent: this, answer });
      };
      const onerror = (cause: unknown): void => {
        this.emit("request-error", {
          agent: this,
          answer,
          error: cause instanceof Error ? cause : new Error(String(cause)),
        });
      };

      try {
        for await (const delta of this.model.run(innerCtx.request, {
          signal: controller.signal,
          onopen,
          onerror,
        })) {
          this.emit("delta", { agent: this, chunk: delta, answer });
          applyChunk(answer, delta);
        }
      } catch (error) {
        if (controller.signal.aborted) throw error;
        throw error instanceof AgentError
          ? error
          : new AgentError(
              "stream-failed",
              error instanceof Error ? error.message : String(error),
              { cause: error },
            );
      }

      if (controller.signal.aborted) {
        this.markAborted(answer);
        return false;
      }

      answer.status = AgentNS.MessageStatus.Completed;
      this.emit("message-changed", { agent: this, message: answer });
      this.emit("response-finished", { agent: this, answer });

      const calls = (answer.tool_calls ?? []).filter(isSendableCall);
      if (calls.length > 0) {
        await this.runToolCalls(answer, calls, controller, abortRx);
        hadTools = true;
      }

      if (controller.signal.aborted) hadTools = false;
      return hadTools;
    } catch (error) {
      if (controller.signal.aborted) {
        this.markAborted(answer);
        return false;
      }

      const agentError =
        error instanceof AgentError ? error : new AgentError("stream-failed", String(error));
      answer.status = AgentNS.MessageStatus.Error;

      answer.error = agentError;
      this.emit("message-changed", { agent: this, message: answer });
      this.emit("failed", { agent: this, error: agentError, answer });
      return hadTools;
    } finally {
      this.controller = undefined;
    }
  }

  private async runToolCalls(
    answer: AgentNS.Message,
    calls: AgentNS.ToolCall[],
    controller: AbortController,
    abortRx: Promise<void>,
  ): Promise<void> {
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

        let toolDenied: string | undefined;
        let toolStatus: AgentNS.MessageStatus = AgentNS.MessageStatus.Error;
        try {
          toolDenied = matched
            ? await this.dispatch("onToolStart", { agent: this, tool_call: toolCtx })
            : await this.dispatch("onUnknownTool", {
                agent: this,
                tool_call: call,
                available_tools: this.tools,
                signal: controller.signal,
              });
          if (toolDenied !== undefined) {
            result.content = toolDenied;
            toolStatus = AgentNS.MessageStatus.Completed;
          } else if (!matched) {
            result.content = `unknown tool: ${call.function?.name}, no matching tool implementation was found`;
            toolStatus = AgentNS.MessageStatus.Completed;
          } else if (toolCtx.parse_error) {
            result.content = `argument parse error: ${toolCtx.parse_error}\ncheck the argument format you provided and make sure it is valid JSON`;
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
              result.content = failedToolContent(call, settled.error);
              toolStatus =
                first === undefined ? AgentNS.MessageStatus.Aborted : AgentNS.MessageStatus.Error;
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
        } catch (error) {
          result.content = failedToolContent(call, error);
          toolStatus = AgentNS.MessageStatus.Error;
        } finally {
          if (toolStatus === AgentNS.MessageStatus.Aborted && !hasContent(result)) {
            result.content = this.aborted_reason;
          }
          result.status = toolStatus;
          this.emit("message-changed", { agent: this, message: result });
        }

        if (matched && toolDenied === undefined) {
          await this.dispatch("onToolEnd", { agent: this, tool_call: toolCtx });
        }
      }),
    );
  }

  private markAborted(answer: AgentNS.Message): void {
    answer.status = AgentNS.MessageStatus.Aborted;
    this.emit("message-changed", { agent: this, message: answer });
  }

  private absorbHighPriorityEntries(): void {
    const landed = this.inbox.takeAll((entry) => entry.priority === "high");
    if (landed.length === 0) return;
    for (const entry of landed) {
      const incoming = inboxEntryMessage(entry);
      if (incoming) this.append(incoming);
    }
    this.emit("inbox-taken", { agent: this, entries: landed });
  }

  stop(): void {
    if (this.lifecycle !== "fresh" && this.lifecycle !== "running") return;
    const running = this.lifecycle === "running";
    this.lifecycle = running ? "stopping" : "stopped";
    this.pauseInboxInput();
    this.inbox.resumeOutput();
    this.inbox.done();

    void this.dispatchHook("onStop", { agent: this });
    if (!running) {
      this._state = "idle";
      this.emit("stop", { agent: this });
    }
  }

  kill(): void {
    if (this.dead) return;
    const running = this.lifecycle === "running" || this.lifecycle === "stopping";
    this.lifecycle = "killed";
    this.pauseInboxInput();
    this.inbox.resumeOutput();
    this.clearInbox();
    this.inbox.done();
    this.controller?.abort();

    void this.dispatchHook("onKill", { agent: this });
    if (!running) {
      this._state = "idle";
      this.emit("kill", { agent: this });
    }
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

    this.controller?.abort();
    this.pauseInboxOutput();
    void this.dispatch("onAbort", { agent: this });
  }

  resumeInboxOutput(): void {
    if (!this.inbox.isOutputPaused) return;
    this.inbox.resumeOutput();
    void this.dispatch("onInboxOutputResumed", { agent: this });
  }

  send(input?: AgentNS.InboxInput): void {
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
        : entry,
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

    const hasInput =
      typeof input === "string" || Array.isArray(input) || input?.content !== undefined;
    if (!hasInput && this.messages.length === 0) {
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
    if (this.lifecycle !== "fresh") {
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
      if (!this.dead) this.refreshStateFromInbox();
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

  get inboxSize(): number {
    return this.inbox.size;
  }

  private refreshStateFromInbox(): void {
    if (this.state === "working") return;
    this.setState(this.inbox.size === 0 ? "idle" : "pending");
  }

  private setState(next: AgentNS.AgentState): void {
    if (this.state === next) return;
    this._state = next;

    this.emit(next, { agent: this });
    if (next === "idle") void this.dispatchHook("onIdle", { agent: this });
  }

  append(message: AgentNS.Message): AgentNS.Message {
    const appended = super.append(message);
    this.emit("message-added", { agent: this, message: appended });
    return appended;
  }
}

function failedToolContent(call: AgentNS.ToolCall, error: unknown): string {
  const text = (error as { message?: string } | undefined)?.message ?? String(error);
  return `tool ${call.function?.name} failed: ${text}`;
}
