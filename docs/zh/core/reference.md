---
title: agents-core API 参考
description: "@ai-zen/agents-core 的导出面、Agent 构造与生命周期、Model 适配器约定、工具调用、事件与中止策略"
locale: zh
---

# agents-core API 参考

本页按符号列出 `@ai-zen/agents-core` 的导出面、`Agent` 与 `Model` 的参数与返回值、事件与钩子名称、工具调用约定和错误类型。内核的设计说明与完整示例请参阅[使用文档](./guide.md)，宿主侧业务能力见 [`@ai-zen/agents-sdk`](../sdk/reference.md)。

## 安装与运行环境

```bash
npm i @ai-zen/agents-core
```

该包仅支持 ESM（`"type": "module"`），入口 `dist/index.js`，类型 `dist/index.d.ts`，依赖 `@ai-zen/async-queue` 与 `@ai-zen/event-bus`。内核不导入任何 `node:` 模块，唯一例外是 `version.ts` 读取本包 `package.json` 取得版本号。

## 导出面

`packages/core/src/index.ts` 的全部导出：

| 类别 | 导出 |
|---|---|
| 版本与常量 | `CORE_VERSION`、`DENIABLE_HOOKS`、`REASONING_LEVELS`、`DEFAULT_ABORTED_REASON` |
| 类 | `Agent`、`AgentContext`、`Message`、`Model`、`ToolCallContext`、`CallbackTool`、`AgentError` |
| 函数 | `generateMessageId`、`applyChunk`、`inboxEntryContent`、`inboxEntryMessage`、`addUsage`、`isSendable`、`isSendableCall`、`hasContent`、`keepsAbortedAnswer`、`reconcileAborted` |
| 命名空间与常量对象 | `AgentNS`（`Role`、`MessageStatus`、`FinishReason` 枚举，消息、条目、增量等类型）、`ZERO_USAGE` |
| 类型 | `AgentErrorCode`、`HookResult`、`HookContext`、`AgentHooks`、`AgentEvents`、`LifecycleContext`、`OuterLoopContext`、`InnerLoopContext`、`ToolHookContext`、`UnknownToolContext`、`EventBase` 起的各 `*Event`、`DeltaSource`、`ChatParams`、`ChatRequest`、`ModelDeclaration`、`ReasoningLevel`、`Tool`、`ToolDeclaration`、`AbortedStrategy`（`"drop" \| "keep"`）、`PickRequired<T, K>` |

## Agent 构造参数

`new Agent(options)` 的入参类型为 `PickRequired<AgentContext, "model">`：`model` 必填，其余可选，且同名可读（`agent.cwd`、`agent.lifetime` 等）。

| 字段 | 类型 | 默认值 | 说明 |
|---|---|---|---|
| `model` | `Model` | 必填 | 模型适配器；缺失时抛出 `AgentContext must have a model` |
| `id` / `session_id` | `string` | `new_message_id()` / `undefined` | `session_id` 透传到 `ToolCallContext.session_id` |
| `cwd` | `string` | `process.cwd()` | 透传到 `ToolCallContext.cwd` |
| `params` | `ChatParams` | `{}` | 每次请求的 `params` 来源：`max_output_tokens`、`reasoning_level`、`temperature`、`stop` |
| `messages` | `AgentNS.Message[]` | `[]` | 消息数组即全部状态，没有影子副本 |
| `tools` | `Tool[]` | `[]` | 可执行的工具实现 |
| `sent_tools` | `ToolDeclaration[]` | 等于 `tools` | 请求中声明给模型的工具，可与 `tools` 分开 |
| `lifetime` | `"resident" \| "one-shot"` | `"resident"` | 见下文生命周期差异 |
| `new_message_id` | `() => string` | `generateMessageId` | 消息 id 生成器 |
| `aborted_strategy` | `"drop" \| "keep"` | `"keep"` | 被中断的回合在下一批开头的修复步骤中整块丢掉，还是保留进请求（缺的工具结果补一条 `abort` 结果，正文为 `aborted_reason`） |
| `aborted_reason` | `string` | `用户中断了会话` | `keep` 时写入空 `abort` 工具结果与补出来的结果的文本 |

## 入口方法

| 成员 | 返回 | 说明 |
|---|---|---|
| `start()` | `Promise<void>` | 启动外层循环；重复调用返回同一 promise |
| `send(input?)` | `void` | 向队列添加条目。`one-shot` 的第二次投递抛出 `closed`；输入闸关闭时抛出 `input-paused`；不传 `input` 时条目没有正文，仅用于唤醒循环 |
| `sendAndWait(input?, { signal }?)` | `Promise<AgentNS.Message[]>` | 启动、发送、等待至空闲并返回 `messages`；仅限 `one-shot` |
| `runOnce(input?, { signal }?)` | `Promise<AgentNS.Message[]>` | 启动、发送、等待、关闭，结束后返回 `messages`；仅限 `one-shot` 且尚未启动的实例 |
| `stop()` | `void` | 关闭输入闸、恢复输出闸、结束队列；已启动的实例排空后自行结束 |
| `kill()` | `void` | 立即结束：关闭输入闸、清空队列、结束队列、中止在途请求与工具 |
| `abort()` | `void` | 中止在途请求与工具并暂停输出闸；队列已结束时不做任何事 |
| `pauseInboxInput()` / `resumeInboxInput()`、`pauseInboxOutput()` / `resumeInboxOutput()` | `void` | 开关输入闸与输出闸；`resumeInboxInput` 在队列已结束或输入闸未关闭时、`pauseInboxOutput` 在队列已结束或输出闸已暂停时不做任何事 |
| `restore(entries)` | `void` | 将存储的条目原样放回队列：`created_at` 不变、不补默认值、不发出 `inbox-added` |
| `clearInbox()` | `AgentNS.InboxEntry[]` | 清空队列并返回被清除的条目 |
| `rewind(message_id)` | `AgentNS.Message[]` | 丢弃该消息及其后的全部消息并返回；找不到该 id 时返回空数组 |
| `append(message)` | `AgentNS.Message` | 追加消息并发出 `message-added` |
| `on(type, handler)` | `() => void` | 订阅事件，返回取消订阅的函数 |
| `emit(type, payload)` | `void` | 发出事件；Agent 结束后不再发出 |
| `use(hooks)` | `void` | 注册一组钩子 |
| `init()` / `dispatchHook(hook, ctx?)` | `Promise<void>` / `Promise<string \| undefined>` | 执行 `onInit` 钩子；执行一组钩子并返回拒绝原因 |
| `state` | `"working" \| "pending" \| "idle"` | 对外状态 |
| `started`、`inboxSize`、`inboxPending`、`isInboxInputPaused`、`isInboxOutputPaused` | `boolean` / `number` / `readonly AgentNS.InboxEntry[]` | 只读状态与队列快照（不取走条目） |

### 生命周期差异

| 能力 | `lifetime: "one-shot"` | `lifetime: "resident"`（默认） |
|---|---|---|
| 投递 | 仅接受第一次投递，第二次抛出 `AgentError("closed", ...)` | 可随时 `send()` |
| 等待一轮结束 | `sendAndWait()`、`runOnce()` 可用 | 不可用，只有 `send()` 与事件 |
| `restore()` | 抛出 `restore() cannot be used on one-shot agent(<id>): its lifetime lives on the call stack, there is no "wait again after a restart"` | 可用 |
| 后续工具结果 | 没有接收通道；`runOnce()` 结束时 Agent 已关闭 | 模型请求工具时内层循环继续 |

`runOnce()` 在已启动的实例上抛出 `runOnce() only works on an agent that has not been started yet: it closes that agent`，`lifetime` 不符时抛出 `runOnce() only works on an agent whose lifetime is "one-shot": it closes that agent`。成功路径调用 `stop()` 后等待结束，失败路径调用 `kill()` 后重新抛出，`signal` 中止时调用 `abort()` 与 `stop()`。`sendAndWait()` 在没有任何正文来源且 `messages` 为空时抛出 `sendAndWait() was called with no messages: there is no fuel, turning the key would only send an empty request`。

## 循环结构与队列

外层循环每取走一批条目依次执行：状态置 `working` → `repair()`（唯一回看消息的步骤）→ 带正文的条目各落成一条 `user` 消息 → `inbox-taken` → 外层循环钩子与事件 → 内层循环 → 状态置 `idle` 或 `pending`。内层循环每轮新增一条 `status: "pending"` 的 `assistant` 消息（`onInnerLoopStart` 未拒绝时），发出 `request-ready`、`request-open`、`delta`、`response-finished`，随后按 `tool_calls` 执行工具；该轮请求了工具时取用队列中的 `high` 条目并继续循环，否则返回。队列结束时发出 `stop` 或 `kill`，此后不再发出事件。

批次运行时到达的条目等待下一个批边界，`priority: "high"` 的条目除外（在工具执行间隙被取用，`inbox-taken` 再次发出）；批与批之间不取走消息。`send(input)` 接受的 `AgentNS.InboxInput`：

| 输入形式 | 形成的条目 |
|---|---|
| `string` 或 `MessageContentSection[]` | `priority: "high"`、`source: { kind: "user" }`、新 `message_id` |
| `{ content, priority, source, message_id? }` | 按给出的字段，`message_id` 缺省时新建 |
| `{ content: undefined }` 或省略 `input` | `priority: "low"` 的唤醒条目，没有正文，不落成消息 |

条目落成消息时，`source.kind` 不是 `"user"` 的正文前加一行 `// 这条消息来自 <label> 自动推送（<created_at>）`，数组正文则以文本段插入开头。`restore(entries)` 要求 `created_at` 为有限的 epoch 毫秒数、`priority` 为 `high` 或 `low`、带 `content` 的条目带 `source`。

## 事件

`on(type, handler)` 的载荷都带 `agent`、单调递增的 `seq` 与 `at`（ISO 时间）。处理函数抛出错误时以 `observer-failed`（`{ event, error }`）报告，循环继续。

| 事件 | 附加载荷 |
|---|---|
| `start` / `stop` / `kill` / `abort`、`inbox-input-paused` / `inbox-input-resumed`、`inbox-output-paused` / `inbox-output-resumed` | — |
| `working` / `pending` / `idle` | `from`（事件名即新状态） |
| `outer-loop-start` / `outer-loop-end` | `entries` |
| `inner-loop-start` / `inner-loop-end`、`request-open`、`response-finished`、`message-added` / `message-changed` / `message-removed` / `message-finished` | `message` |
| `request-ready` | `request`（`params`、`messages`、`tools`） |
| `delta` | `chunk`、`source: { message }` |
| `tool-start` / `tool-end` | `tool_call`；`tool-end` 另带 `result` |
| `unknown-tool` | `tool_call` |
| `inbox-added` / `inbox-taken` / `inbox-cleared` | `entry` / `entries` / `entries` |
| `denied` | `hook`、`reason`、`detail?` |
| `failed` | `error`、`message?` |
| `observer-failed` | `event`、`error` |

## 钩子

`use(hooks)` 注册的对象字段均可选，返回值为 `string | void` 或对应 Promise。

| 钩子 | 上下文 | 可拒绝 |
|---|---|---|
| `onInit()` | 无 | 否 |
| `onStart`、`onStop`、`onKill`、`onAbort`、`onIdle`、`onInboxInputPaused`、`onInboxInputResumed`、`onInboxOutputPaused`、`onInboxOutputResumed` | `LifecycleContext`（`{ agent }`） | 否 |
| `onOuterLoopStart`、`onOuterLoopEnd` | `OuterLoopContext`（`{ agent, entries }`） | 否 |
| `onInnerLoopStart`、`onInnerLoopEnd` | `InnerLoopContext`（`{ agent, request }`） | 仅 `onInnerLoopStart` |
| `onToolStart`、`onToolEnd` | `ToolHookContext`（`{ agent, tool_call }`） | 仅 `onToolStart` |
| `onUnknownTool` | `UnknownToolContext`（`{ agent, tool_call, available_tools }`） | 是 |

可拒绝的钩子即 `DENIABLE_HOOKS`（`onInnerLoopStart`、`onToolStart`、`onUnknownTool`），采用 fail-closed：抛出错误按拒绝处理，拒绝文本为 `插件 <hook> 抛错：<message>`，并发出 `failed`。其余钩子抛错只报告为 `failed`，步骤继续。拒绝发出 `denied`，`onToolStart` 的 `detail` 为 `{ tool_call: tool_call.tool_call }`，`onUnknownTool` 的 `detail` 为 `{ tool_call }`。

## 消息

`Message` 实现 `AgentNS.Message`，构造参数为 `PickRequired<Message | "role">`：`role` 必填，`id` 缺省用 `generateMessageId()`（优先 `crypto.randomUUID()`），`created_at` 缺省为 `Date.now()`。字段：`id`、`created_at`、`role`、`content`、`name`、`function_call`、`tool_call_id`、`tool_calls`、`model_id`、`reasoning`（`{ text?, receipts? }`）、`status`、`finish_reason`、`usage`、`hidden`、`omit`、`source`、`error`。`isSendable(message)` 判断消息进不进下一轮请求：`omit !== true` 且 `status` 为 `undefined`、`completed` 或 `abort`，外加 `role` 为 `tool` / `function` 的 `error` 消息（失败的请求与 `error` 助手消息不进请求）。

静态工厂：`Message.System(content = "")` 与 `Message.User(content, source?)` 为 `completed`；`Message.Assistant(content = "")`、`Message.Tool(tool_call, result = "")`（取 `tool_call.id` 与函数名）、`Message.Function(function_call, result = "")` 为 `pending`。

枚举：`AgentNS.Role` 取 `unknown`、`system`、`user`、`assistant`、`function`、`tool`；`AgentNS.MessageStatus` 取 `unknown`、`pending`、`completed`、`error`、`abort`、`writing`（中止状态的字符串值为 `"abort"`）；`AgentNS.FinishReason` 取 `unknown`、`stop`、`length`、`content_filter`、`function_call`、`tool_calls`。

## Model 适配器

`Model<Init = object>` 的抽象成员与约定：

| 成员 | 签名 | 作用 |
|---|---|---|
| `id` | `abstract readonly id: string` | 写入 `assistant` 消息的 `model_id` |
| `declaration` | `abstract readonly declaration: ModelDeclaration` | 能力声明：`input`（`"text" \| "image" \| "file"`）、`tools`，可选 `context_window`、`max_output_tokens`、`reasoning: { levels }`、`reasoning_visibility: "text" \| "summary" \| "encrypted"` |
| `formatBody` | `protected abstract formatBody(request: ChatRequest): unknown \| Promise<unknown>` | 请求体转换 |
| `post` | `protected abstract post(body: unknown, init?: Init): Promise<AsyncIterable<unknown>>` | 发送请求并返回原始流 |
| `formatStream` | `protected abstract formatStream(stream: AsyncIterable<unknown>): AsyncIterable<AgentNS.Delta>` | 原始流转增量流 |
| `formatError` | `protected abstract formatError(error: unknown, code: "request-failed"): AgentError` | 请求错误转 `AgentError` |

可选字段 `endpoint_id?: string`。已实现的 `run(request, init?)` 依次调用 `post(await formatBody(request), init)` 与 `formatStream(...)`。`ChatRequest` 的字段为 `params`、`messages`（只读）与 `tools`（只读，形如 `{ type: "function", function: { name, description, parameters } }`）。Agent 调用 `model.run(request, { signal, onopen })`：`signal` 为当轮中止信号，`onopen` 未调用时 Agent 在首个增量到达后仍把消息置为 `"writing"` 并发出 `request-open`。

`AgentNS.Delta` 字段均可选：`content`（字符串或带 `index` 的 `MessageContentSection[]`）、`tool_calls`、`function_call`、`tool_call_id`、`name`、`role`、`status`、`finish_reason`、`reasoning`、`hidden`、`omit`、`usage`。`applyChunk(receiver, delta)` 的累加规则：字符串 `content` 追加；数组 `content` 按 `index` 合并（`text` 与 `image_url.url` 累加，`detail` 覆盖）；`tool_calls` 按 `index` 合并，`id` 与函数名覆盖，`arguments` 在「增量以已累积内容开头」时整体替换、否则追加；`function_call.name` 覆盖、`arguments` 追加；`reasoning.text` 追加，`receipts` 按 `id` 覆盖或追加；`usage` 与 `finish_reason` 直接赋值。

错误约定：首个增量之前抛出的错误由 Agent 包装为 `AgentError("request-failed", message, { cause })`，流读取过程中抛出的错误包装为 `stream-failed`；已是 `AgentError` 的实例原样保留；当轮被中止时抛出的是中止本身，消息记为 `abort`。

## 工具调用约定

```ts
interface Tool {
  readonly name: string;
  readonly description: string;
  readonly parameters: AgentNS.ToolParameters;   // JSON Schema 形式的对象
  readonly requires?: string;
  readonly requiresModelInput?: "image" | "file";
  call(input: unknown, ctx: ToolCallContext): Promise<AgentNS.ToolResult>;
}
```

`AgentNS.ToolResult` 为 `string | readonly MessageContentSection[]`。`CallbackTool` 是回调实现：`new CallbackTool({ function: FunctionDefine, callback })`，`callback` 返回字符串或数组时原样作为结果，其余返回 `JSON.stringify(result) ?? ""`。

一次工具调用的处理顺序：

1. 为每个 `type: "function"` 的 `tool_call` 追加一条 `Message.Tool(call)`（`status: "pending"`），同一轮的全部工具并发执行；
2. 按函数名在 `tools` 中查找实现；找不到时发出 `unknown-tool` 并进入 `onUnknownTool` 钩子；
3. 构造 `ToolCallContext`：`agent`、`cwd`、`session_id`、`tool_call`、`tool`、`result_message`、`signal`；`function.arguments` 存在时 `JSON.parse` 到 `parsed_args`，失败时 `parse_error` 记录错误消息；
4. 决定结果文本：钩子的拒绝文本；未匹配且未拒绝时为 `未知工具: <name>，没有找到对应的工具实现。`；`parse_error` 存在时为 `参数解析错误: <parse_error>` 加一行 `请检查你提供的参数格式，确保是合法的 JSON。`；其余情况调用 `tool.call(ctx.parsed_args ?? {}, ctx)`，字符串直接写入、数组复制后写入，抛错时写为 `执行工具 <name> 时出错: <message>`；
5. 结果消息的 `status` 就是该调用的结局：工具返回了结果是 `completed`，抛错或 `parse_error` 是 `error`，回合被中止而没拿到结果是 `abort`（正文写 `aborted_reason`，拿到的半截输出原样保留）；匹配到实现且未被拒绝时再执行 `onToolEnd` 并发出 `tool-end`。

## 中止策略

工具结果消息的 `status` 就是它的结局，修复与恢复都不改写它：`completed` 是返回了结果，`error` 是执行过程出错，`abort` 是发起了调用但没拿到结果，没有对应的结果消息则是模型没有发起该调用。

`aborted_strategy` 决定被中断的回合怎么办：`drop` 整块丢掉，`keep`（默认）原样保留进下一轮请求。`repair()` 在每批开始时调用 `reconcileAborted(messages, strategy, reason)`，返回被移除的消息数组（Agent 据此发出 `message-removed`；修复中新添的消息发出 `message-added`）：

- 不能发送的 `tool_call`（没有 `id` 或没有 `function.name`）从 `tool_calls` 里剔掉，半截 JSON 的 `arguments` 改成 `{}`；对不上剩余调用的结果消息当作孤儿删掉；
- 每个可发送的 `tool_call` 都要有结果：缺的补一条 `status: "abort"`、正文为 `reason` 的结果，`pending` / `writing` 的结果改成 `abort`，`abort` 且正文为空的结果写上 `reason`；`assistant` 与已有结果的 `status` 不动；
- `assistant` 为 `abort`，或它的某个结果为 `abort` 的回合算被中断：`drop` 移除该 `assistant` 消息与它的全部结果，`keep` 保留；
- 没有工具调用的被中断回答：有正文或 `reasoning.text` 就保留为 `abort`，什么都没有则丢掉（两种策略都一样）；
- `keepsAbortedAnswer(message, strategy)` 单独判断一条被中断的 `assistant` 消息会不会被保留（`keep` 下且有正文、`reasoning.text` 或可发送的调用）。

## AgentError

`AgentError extends Error`，字段 `readonly code: AgentErrorCode`，构造签名 `(code, message, options?: { cause?: unknown })`，`name` 为 `AgentError`，并提供 `toJSON(): { code, message }` 与静态 `fromJSON(value)`。同一实例既是 `failed` 事件的载荷，也是失败消息的 `error`。错误码为 `request-failed`、`stream-failed`、`closed`、`input-paused`、`asset-unsupported`：`closed` 用于向已关闭的 Agent 投递、一次性 Agent 的重复投递与关闭后 `restore`；`input-paused` 用于输入闸关闭时投递；前两者之外的 `request-failed` / `stream-failed` 来自模型请求与流读取；`asset-unsupported` 表示素材的字节无法发送（例如未加载）。

## 最小示例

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

## 命名约定

- 字段一律 snake_case：`AgentNS` 的消息、条目、增量、内容段，`Message` 与各上下文对象的字段，以及它们进入 SDK 后的行、视图与 tRPC 投影。函数、方法、本地变量与类型名保持 camelCase / PascalCase。
- 协议字段保持源协议拼写，不改大小写：OpenAI Chat Completions 的 `function_call`、`tool_calls`、`tool_call_id`、`finish_reason`、`image_url`、`file_id` / `file_data` / `filename`、`usage` 的 `prompt_tokens` / `completion_tokens` / `total_tokens`；OpenAI Responses 的 `call_id`、`output_index`、`incomplete_details`、`input_tokens` / `output_tokens`、`encrypted_content`；Anthropic Messages 的 `tool_use_id`、`input_schema`、`stop_reason`、`media_type`、`cache_*`；ACP 的 camelCase 字段（`sessionId`、`toolCallId`、`configId`、`currentValue`、`stopReason`、`updatedAt`、`_meta`）。`AssetImageSection` 的 `asset_id`、`mime_type`、`width`、`height`、`label` 是本地字段。
- 标识符用 `<实体>_id`（`message_id`、`session_id`、`model_id`、`asset_id`），行自己的主键叫 `id`。
- 时间：数据行、内存与线上用 epoch 毫秒，字段名 `*_at`；写盘的文件元数据用 ISO 字符串。
- 错误码与拒绝原因用 kebab-case（`request-failed`、`agent-missing`）。
- 事件名：`AgentEvents` 用 kebab-case（单词不加连字符，如 `start`、`abort`；复合加，如 `tool-start`）。
- 中止状态：消息状态值为 `abort`，对外的 `stopReason` 为 `cancelled`；`AgentState` 与会话更新帧上的 `state_update.state` 同为 `working` / `pending` / `idle`（`AGENT_STATES`）；ACP 出站时由 ACP 适配层折成外部协议词（`running` / `_pending` / `idle`，`unknown` 仅用于 ACP 出站的失联标记）。
