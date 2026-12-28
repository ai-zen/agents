---
title: agents-core API reference
description: "Exports, Agent options and lifetime, the Model adapter contract, tool calls, events and abort strategies of @ai-zen/agents-core"
locale: en
---

# agents-core API reference

This page lists, symbol by symbol, the exports of `@ai-zen/agents-core`, the options and return values of `Agent` and `Model`, the event and hook names, the conventions of a tool call and the error types. For the design of the kernel and complete examples, see the [guide](./guide.md); for host-side business capability, see [`@ai-zen/agents-sdk`](../sdk/reference.md).

## Installation and runtime environment

```bash
npm i @ai-zen/agents-core
```

The package is ESM only (`"type": "module"`), with the entry `dist/index.js` and the types `dist/index.d.ts`, and it depends on `@ai-zen/async-queue` and `@ai-zen/event-bus`. The kernel imports no `node:` module; the single exception is `version.ts`, which reads this package's `package.json` to obtain the version number.

## Exports

Every export of `packages/core/src/index.ts`:

| Kind | Exports |
|---|---|
| Version and constants | `CORE_VERSION`, `DENIABLE_HOOKS`, `REASONING_LEVELS`, `DEFAULT_ABORTED_REASON` |
| Classes | `Agent`, `AgentContext`, `Message`, `Model`, `ToolCallContext`, `CallbackTool`, `AgentError` |
| Functions | `generateMessageId`, `applyChunk`, `inboxEntryContent`, `inboxEntryMessage`, `addUsage`, `isSendable`, `isSendableCall`, `hasContent`, `keepsAbortedAnswer`, `reconcileAborted` |
| Namespaces and constant objects | `AgentNS` (the `Role`, `MessageStatus` and `FinishReason` enums, and the types for messages, entries, deltas and so on), `ZERO_USAGE` |
| Types | `AgentErrorCode`, `HookResult`, `HookContext`, `AgentHooks`, `AgentEvents`, `LifecycleContext`, `OuterLoopContext`, `InnerLoopContext`, `ToolHookContext`, `UnknownToolContext`, every `*Event` type from `EventBase` onwards, `DeltaSource`, `ChatParams`, `ChatRequest`, `ModelDeclaration`, `ReasoningLevel`, `Tool`, `ToolDeclaration`, `AbortedStrategy` (`"drop" \| "keep"`), `PickRequired<T, K>` |

## Agent options

`new Agent(options)` takes `PickRequired<AgentContext, "model">`: `model` is required, everything else is optional, and each field is readable under the same name (`agent.cwd`, `agent.lifetime` and so on).

| Field | Type | Default | Notes |
|---|---|---|---|
| `model` | `Model` | required | The model adapter; when it is missing, `AgentContext must have a model` is thrown |
| `id` / `session_id` | `string` | `new_message_id()` / `undefined` | `session_id` is passed through to `ToolCallContext.session_id` |
| `cwd` | `string` | `process.cwd()` | Passed through to `ToolCallContext.cwd` |
| `params` | `ChatParams` | `{}` | Source of the `params` of every request: `max_output_tokens`, `reasoning_level`, `temperature`, `stop` |
| `messages` | `AgentNS.Message[]` | `[]` | The message array is the whole state; there is no shadow copy |
| `tools` | `Tool[]` | `[]` | The tool implementations that can run |
| `sent_tools` | `ToolDeclaration[]` | equal to `tools` | The tools declared to the model in a request; may differ from `tools` |
| `lifetime` | `"resident" \| "one-shot"` | `"resident"` | See the lifetime differences below |
| `new_message_id` | `() => string` | `generateMessageId` | The message id generator |
| `aborted_strategy` | `"drop" \| "keep"` | `"keep"` | Whether an interrupted round is dropped whole by the repair step at the start of the next batch, or kept in the request (a missing tool result is supplied as an `abort` result carrying `aborted_reason`) |
| `aborted_reason` | `string` | `用户中断了会话` (`DEFAULT_ABORTED_REASON`) | The text written under `keep` into an empty `abort` tool result and into a result that had to be made; a Chinese source string |

## Entry methods

| Member | Returns | Notes |
|---|---|---|
| `start()` | `Promise<void>` | Starts the outer loop; a second call returns the same promise |
| `send(input?)` | `void` | Adds an entry to the queue. A second delivery to a `one-shot` agent throws `closed`; delivery while the input gate is closed throws `input-paused`; without `input` the entry carries no body and only wakes the loop |
| `sendAndWait(input?, { signal }?)` | `Promise<AgentNS.Message[]>` | Starts, sends, waits until idle and returns `messages`; `one-shot` only |
| `runOnce(input?, { signal }?)` | `Promise<AgentNS.Message[]>` | Starts, sends, waits, closes and returns `messages`; `one-shot` only, and only on an instance that has not been started yet |
| `stop()` | `void` | Closes the input gate, resumes the output gate and ends the queue; a started instance finishes by draining |
| `kill()` | `void` | Ends at once: closes the input gate, empties the queue, ends the queue and aborts the request and the tools in flight |
| `abort()` | `void` | Aborts the request and the tools in flight and pauses the output gate; does nothing when the queue has already ended |
| `pauseInboxInput()` / `resumeInboxInput()`, `pauseInboxOutput()` / `resumeInboxOutput()` | `void` | Switch the input and output gates; `resumeInboxInput` does nothing when the queue has ended or the input gate is not closed, `pauseInboxOutput` does nothing when the queue has ended or the output gate is already paused |
| `restore(entries)` | `void` | Puts stored entries back into the queue as they are: `created_at` is kept, no default is filled in, and no `inbox-added` is emitted |
| `clearInbox()` | `AgentNS.InboxEntry[]` | Empties the queue and returns the entries it held |
| `rewind(message_id)` | `AgentNS.Message[]` | Discards that message and every later one and returns them; an id that is not found returns an empty array |
| `append(message)` | `AgentNS.Message` | Appends a message and emits `message-added` |
| `on(type, handler)` | `() => void` | Subscribes to an event and returns the unsubscribe function |
| `emit(type, payload)` | `void` | Emits an event; a finished agent emits no more |
| `use(hooks)` | `void` | Registers a set of hooks |
| `init()` / `dispatchHook(hook, ctx?)` | `Promise<void>` / `Promise<string \| undefined>` | Runs the `onInit` hooks; runs one set of hooks and returns the rejection reason |
| `state` | `"working" \| "pending" \| "idle"` | The outward state |
| `started`, `inboxSize`, `inboxPending`, `isInboxInputPaused`, `isInboxOutputPaused` | `boolean` / `number` / `readonly AgentNS.InboxEntry[]` | Read-only state and a snapshot of the queue (the entries are not taken) |

### Lifetime differences

| Capability | `lifetime: "one-shot"` | `lifetime: "resident"` (default) |
|---|---|---|
| Delivery | Accepts the first delivery only; a second one throws `AgentError("closed", ...)` | `send()` works at any time |
| Waiting for a round to finish | `sendAndWait()` and `runOnce()` are usable | Not available; only `send()` and events |
| `restore()` | Throws `restore() cannot be used on one-shot agent(<id>): its lifetime lives on the call stack, there is no "wait again after a restart"` | Usable |
| Later tool results | There is no channel to receive them; the agent is already closed when `runOnce()` returns | When the model asks for tools, the inner loop continues |

On an instance that has already started, `runOnce()` throws `runOnce() only works on an agent that has not been started yet: it closes that agent`, and with a different `lifetime` it throws `runOnce() only works on an agent whose lifetime is "one-shot": it closes that agent`. The success path calls `stop()` and waits for the end; the failure path calls `kill()` and rethrows; when `signal` aborts, `abort()` and `stop()` are called. When there is no body to send and `messages` is empty, `sendAndWait()` throws `sendAndWait() was called with no messages: there is no fuel, turning the key would only send an empty request`.

## Loop structure and the queue

For each batch of entries it takes, the outer loop sets the state to `working`, runs `repair()` (the only step that looks back at the messages), turns every entry that carries a body into one `user` message, emits `inbox-taken`, runs the outer-loop hooks and events, runs the inner loop, and sets the state to `idle` or `pending`. Each inner-loop round adds one `assistant` message with `status: "pending"` (unless `onInnerLoopStart` rejects it), emits `request-ready`, `request-open`, `delta` and `response-finished`, and then runs the tools named in `tool_calls`; a round that asked for tools takes the `high` entries from the queue and continues, otherwise it returns. When the queue ends, `stop` or `kill` is emitted and no further event is emitted.

Entries that arrive while a batch runs wait for the next batch boundary, except entries with `priority: "high"`, which are taken between tool executions and make `inbox-taken` fire again; no message is taken between batches. `send(input)` accepts an `AgentNS.InboxInput`:

| Input form | Entry it forms |
|---|---|
| `string` or `MessageContentSection[]` | `priority: "high"`, `source: { kind: "user" }`, a new `message_id` |
| `{ content, priority, source, message_id? }` | As given; `message_id` is minted when absent |
| `{ content: undefined }` or no `input` | A wake-up entry with `priority: "low"`, no body, and no message |

When an entry becomes a message, a body whose `source.kind` is not `"user"` is prefixed with the line `// 这条消息来自 <label> 自动推送（<created_at>）` (a Chinese source string), and an array body gets that text as a section inserted at the front. `restore(entries)` requires `created_at` to be a finite epoch-millisecond number, `priority` to be `high` or `low`, and an entry that carries `content` to carry `source`.

The delivery errors carry the agent id: `one-shot agent(<id>) takes only its first delivery`, `agent(<id>): delivering after it was closed` and `agent(<id>): the input gate is closed`. `restore()` on a closed agent throws `AgentError("closed", ...)` with `agent(<id>): restoring inbox entries after it was closed`, and a malformed entry throws `restore() received a malformed InboxEntry: ` followed by `created_at must be the stored timestamp string`, `priority must be high or low` or `an entry carrying content must also carry source`.

## Events

Every payload of `on(type, handler)` carries `agent`, a monotonically increasing `seq` and `at` (an ISO time). When a handler throws, the failure is reported as `observer-failed` (`{ event, error }`) and the loop continues.

| Event | Additional payload |
|---|---|
| `start` / `stop` / `kill` / `abort`, `inbox-input-paused` / `inbox-input-resumed`, `inbox-output-paused` / `inbox-output-resumed` | — |
| `working` / `pending` / `idle` | `from` (the event name is the new state) |
| `outer-loop-start` / `outer-loop-end` | `entries` |
| `inner-loop-start` / `inner-loop-end`, `request-open`, `response-finished`, `message-added` / `message-changed` / `message-removed` / `message-finished` | `message` |
| `request-ready` | `request` (`params`, `messages`, `tools`) |
| `delta` | `chunk`, `source: { message }` |
| `tool-start` / `tool-end` | `tool_call`; `tool-end` also carries `result` |
| `unknown-tool` | `tool_call` |
| `inbox-added` / `inbox-taken` / `inbox-cleared` | `entry` / `entries` / `entries` |
| `denied` | `hook`, `reason`, `detail?` |
| `failed` | `error`, `message?` |
| `observer-failed` | `event`, `error` |

## Hooks

Every field of the object passed to `use(hooks)` is optional, and a hook returns `string | void` or the matching promise.

| Hook | Context | Can reject |
|---|---|---|
| `onInit()` | none | No |
| `onStart`, `onStop`, `onKill`, `onAbort`, `onIdle`, `onInboxInputPaused`, `onInboxInputResumed`, `onInboxOutputPaused`, `onInboxOutputResumed` | `LifecycleContext` (`{ agent }`) | No |
| `onOuterLoopStart`, `onOuterLoopEnd` | `OuterLoopContext` (`{ agent, entries }`) | No |
| `onInnerLoopStart`, `onInnerLoopEnd` | `InnerLoopContext` (`{ agent, request }`) | `onInnerLoopStart` only |
| `onToolStart`, `onToolEnd` | `ToolHookContext` (`{ agent, tool_call }`) | `onToolStart` only |
| `onUnknownTool` | `UnknownToolContext` (`{ agent, tool_call, available_tools }`) | Yes |

The hooks that can reject are exactly `DENIABLE_HOOKS` (`onInnerLoopStart`, `onToolStart`, `onUnknownTool`). They are fail-closed: a thrown error counts as a rejection, the rejection text is `插件 <hook> 抛错：<message>` (a Chinese source string), and `failed` is emitted. A throwing hook among the others is only reported as `failed` and the step continues. A rejection emits `denied`; the `detail` of `onToolStart` is `{ tool_call: tool_call.tool_call }` and that of `onUnknownTool` is `{ tool_call }`.

## Messages

`Message` implements `AgentNS.Message`; its constructor takes `PickRequired<Message | "role">`: `role` is required (a missing role throws `Message must have a role`), `id` defaults to `generateMessageId()` (which prefers `crypto.randomUUID()`), and `created_at` defaults to `Date.now()`. Fields: `id`, `created_at`, `role`, `content`, `name`, `function_call`, `tool_call_id`, `tool_calls`, `model_id`, `reasoning` (`{ text?, receipts? }`), `status`, `finish_reason`, `usage`, `hidden`, `omit`, `source`, `error`. `isSendable(message)` decides what goes into the next request: `omit !== true` with a `status` of `undefined`, `completed` or `abort`, plus `error` messages whose role is `tool` or `function` (a failed request and an `error` assistant message stay out of requests).

Static factories: `Message.System(content = "")` and `Message.User(content, source?)` are `completed`; `Message.Assistant(content = "")`, `Message.Tool(tool_call, result = "")` (which takes `tool_call.id` and the function name) and `Message.Function(function_call, result = "")` are `pending`.

Enums: `AgentNS.Role` takes `unknown`, `system`, `user`, `assistant`, `function`, `tool`; `AgentNS.MessageStatus` takes `unknown`, `pending`, `completed`, `error`, `abort`, `writing` (the string value of the aborted status is `"abort"`); `AgentNS.FinishReason` takes `unknown`, `stop`, `length`, `content_filter`, `function_call`, `tool_calls`.

## Model adapter

The abstract members and the contract of `Model<Init = object>`:

| Member | Signature | Role |
|---|---|---|
| `id` | `abstract readonly id: string` | Written into `model_id` of the `assistant` message |
| `declaration` | `abstract readonly declaration: ModelDeclaration` | Capability declaration: `input` (`"text" \| "image" \| "file"`), `tools`, and optionally `context_window`, `max_output_tokens`, `reasoning: { levels }`, `reasoning_visibility: "text" \| "summary" \| "encrypted"` |
| `formatBody` | `protected abstract formatBody(request: ChatRequest): unknown \| Promise<unknown>` | Request body conversion |
| `post` | `protected abstract post(body: unknown, init?: Init): Promise<AsyncIterable<unknown>>` | Sends the request and returns the raw stream |
| `formatStream` | `protected abstract formatStream(stream: AsyncIterable<unknown>): AsyncIterable<AgentNS.Delta>` | Turns the raw stream into a delta stream |
| `formatError` | `protected abstract formatError(error: unknown, code: "request-failed"): AgentError` | Turns a request error into an `AgentError` |

The optional field is `endpoint_id?: string`. The implemented `run(request, init?)` calls `post(await formatBody(request), init)` and then `formatStream(...)`. `ChatRequest` has the fields `params`, `messages` (read-only) and `tools` (read-only, shaped `{ type: "function", function: { name, description, parameters } }`). The agent calls `model.run(request, { signal, onopen })`: `signal` is the abort signal of that round, and when `onopen` is never called the agent still sets the message to `"writing"` and emits `request-open` as soon as the first delta arrives.

Every field of `AgentNS.Delta` is optional: `content` (a string or a `MessageContentSection[]` whose sections carry `index`), `tool_calls`, `function_call`, `tool_call_id`, `name`, `role`, `status`, `finish_reason`, `reasoning`, `hidden`, `omit`, `usage`. The accumulation rules of `applyChunk(receiver, delta)`: a string `content` is appended; an array `content` is merged by `index` (`text` and `image_url.url` are appended, `detail` overwrites); `tool_calls` are merged by `index`, `id` and the function name overwrite, and `arguments` replace the accumulated value as a whole when the delta already starts with what was accumulated and are appended otherwise; `function_call.name` overwrites while `arguments` is appended; `reasoning.text` is appended and `receipts` overwrite or append by `id`; `usage` and `finish_reason` are assigned as they are.

Error contract: an error thrown before the first delta is wrapped by the agent as `AgentError("request-failed", message, { cause })`, and an error thrown while the stream is read is wrapped as `stream-failed`; an instance that already is an `AgentError` is kept as it is; when the round was aborted, the abort itself is thrown and the message is recorded as `abort`.

## Tool calling contract

```ts
interface Tool {
  readonly name: string;
  readonly description: string;
  readonly parameters: AgentNS.ToolParameters;   // a JSON Schema object
  readonly requires?: string;
  readonly requiresModelInput?: "image" | "file";
  call(input: unknown, ctx: ToolCallContext): Promise<AgentNS.ToolResult>;
}
```

`AgentNS.ToolResult` is `string | readonly MessageContentSection[]`. `CallbackTool` is the callback implementation: `new CallbackTool({ function: FunctionDefine, callback })`; when `callback` returns a string or an array, that is the result as it is, and every other return value becomes `JSON.stringify(result) ?? ""`.

The order in which one tool call is handled:

1. Append one `Message.Tool(call)` (`status: "pending"`) per `tool_call` of `type: "function"`; all tools of a round run concurrently;
2. Look up the implementation by function name in `tools`; when there is none, `unknown-tool` is emitted and the `onUnknownTool` hook runs;
3. Build the `ToolCallContext`: `agent`, `cwd`, `session_id`, `tool_call`, `tool`, `result_message`, `signal`; when `function.arguments` is present it is parsed with `JSON.parse` into `parsed_args`, and on failure the error message is recorded in `parse_error`;
4. Decide the result text: the rejection text of the hook; when nothing matched and nothing rejected, `未知工具: <name>，没有找到对应的工具实现。`; when `parse_error` is present, `参数解析错误: <parse_error>` plus a line `请检查你提供的参数格式，确保是合法的 JSON。`; otherwise `tool.call(ctx.parsed_args ?? {}, ctx)` runs, a string is written as it is and an array is copied first, and a thrown error is written as `执行工具 <name> 时出错: <message>` (all four are Chinese source strings);
5. The `status` of the result message is the outcome of that call: `completed` when the tool returned a result, `error` when it threw or `parse_error` was set, `abort` when the round was aborted before a result came back (the body carries `aborted_reason`, any partial output is kept); when an implementation was matched and nothing rejected, `onToolEnd` runs and `tool-end` is emitted.

## Abort strategy

The `status` of a tool result message is its outcome, and neither repair nor restore rewrites it: `completed` means a result came back, `error` means execution failed, `abort` means the call was made but no result came back, and a call without a result message was never made by the model.

`aborted_strategy` decides what happens to an interrupted round: `drop` throws it away whole, `keep` (the default) leaves it in the next request as it was. At the start of every batch, `repair()` calls `reconcileAborted(messages, strategy, reason)`, which returns the array of messages it removed (the agent emits `message-removed` for each; a message the repair added emits `message-added`):

- A `tool_call` that can never be sent (no `id` or no `function.name`) is taken out of `tool_calls`, and `arguments` that are half a JSON document become `{}`; a result message that matches no remaining call is removed as an orphan;
- Every sendable `tool_call` ends up with a result: a missing one is supplied as an `abort` result carrying `reason`, a `pending` or `writing` result becomes `abort`, and an `abort` result with an empty body gets `reason`; the `status` of the `assistant` and of existing results is left alone;
- A round whose `assistant` is `abort`, or one of whose results is `abort`, counts as interrupted: `drop` removes that `assistant` message and all of its results, `keep` keeps them;
- An interrupted answer with no tool calls is kept as `abort` when it has a body or a `reasoning.text`, and dropped when it has neither (both ways);
- `keepsAbortedAnswer(message, strategy)` decides on its own whether an interrupted `assistant` message would be kept (under `keep`, with a body, a `reasoning.text` or a sendable call).

## AgentError

`AgentError extends Error`, its field `readonly code: AgentErrorCode`, its constructor `(code, message, options?: { cause?: unknown })`, its `name` is `AgentError`, and it provides `toJSON(): { code, message }` together with the static `fromJSON(value)`. The same instance is both the payload of the `failed` event and the `error` of the failed message. The error codes are `request-failed`, `stream-failed`, `closed`, `input-paused` and `asset-unsupported`: `closed` is used for delivery to a closed agent, for a repeated delivery to a one-shot agent and for `restore` after the close; `input-paused` is used for delivery while the input gate is closed; `request-failed` and `stream-failed` come from the model request and from reading the stream; `asset-unsupported` means the bytes of an asset cannot be sent (because they are not loaded, for example).

## Minimal example

```ts
import { Agent, AgentError, AgentNS, Message, Model } from "@ai-zen/agents-core";
import type { ChatRequest, ModelDeclaration } from "@ai-zen/agents-core";

class PingModel extends Model {
  readonly id = "ping";
  readonly declaration: ModelDeclaration = { input: ["text"], tools: false };
  protected formatBody(request: ChatRequest) { return request; }
  protected async post(): Promise<AsyncIterable<unknown>> { return (async function* () {})(); }
  protected async *formatStream(): AsyncIterable<AgentNS.Delta> { yield { content: "pong" }; }
  protected formatError(error: unknown) { return new AgentError("request-failed", String(error)); }
}

const agent = new Agent({
  model: new PingModel(),
  messages: [Message.System("Answer in one word.")],
  lifetime: "one-shot",
});

const messages = await agent.runOnce("ping");
console.log(messages.at(-1)?.content);   // pong
```

## Naming conventions

- Fields are snake_case everywhere: `AgentNS` messages, entries, deltas and content sections, `Message` and the context objects, and the rows, views and tRPC projections they become in the SDK. Functions, methods, local variables and type names stay camelCase / PascalCase.
- Protocol fields keep the spelling of the source protocol: OpenAI Chat Completions `function_call`, `tool_calls`, `tool_call_id`, `finish_reason`, `image_url`, `file_id` / `file_data` / `filename`, and `usage`'s `prompt_tokens` / `completion_tokens` / `total_tokens`; OpenAI Responses `call_id`, `output_index`, `incomplete_details`, `input_tokens` / `output_tokens`, `encrypted_content`; Anthropic Messages `tool_use_id`, `input_schema`, `stop_reason`, `media_type`, `cache_*`; ACP's camelCase fields (`sessionId`, `toolCallId`, `configId`, `currentValue`, `stopReason`, `updatedAt`, `_meta`). `asset_id`, `mime_type`, `width`, `height` and `label` on `AssetImageSection` are local fields.
- Identifiers use `<entity>_id` (`message_id`, `session_id`, `model_id`, `asset_id`); a row's own key is `id`.
- Time: rows, memory and the wire use epoch milliseconds with `*_at` names; file metadata written to disk uses ISO strings.
- Error codes and reject reasons are kebab-case (`request-failed`, `agent-missing`).
- Event names: `AgentEvents` are kebab-case (a single word has no hyphen, such as `start` or `abort`; compounds do, such as `tool-start`).
- Abort: the message status value is `abort`, the outward `stopReason` is `cancelled`; `AgentState` and `state_update.state` on the session update stream are both `working` / `pending` / `idle` (`AGENT_STATES`); on the ACP outbound boundary the ACP adapter folds them into the external protocol words (`running` / `_pending` / `idle`, with `unknown` only used as the ACP outbound not-visible marker).
