# @ai-zen/agents-core

AI-Zen Agents 的内核：一个 `Agent` 从输入队列接收投递，将每次请求交给 `Model` 适配器，执行模型请求的工具，并将每一步作为事件报告。内核不涉及文件、存储、权限、配置，也不包含面向用户的文案，且不内置厂商协议适配（只提供一个包装 OpenAI 兼容客户端的 `fromOpenAI`）。

[English](README.md) | 中文

[![npm](https://img.shields.io/npm/v/@ai-zen/agents-core.svg)](https://www.npmjs.com/package/@ai-zen/agents-core) ![ESM only](https://img.shields.io/badge/module-ESM-blue.svg) [![license](https://img.shields.io/badge/license-MIT-blue.svg)](https://github.com/ai-zen/agents/blob/main/LICENSE)

## 安装

```bash
npm i @ai-zen/agents-core
```

该包仅支持 ESM。除 `version.ts` 中的版本查询通过 `node:fs` 读取本包的 `package.json` 外，内核不导入任何 `node:` 模块。

## 最小 Agent 示例

调用方唯一必须提供的是 `Model` 适配器：`id`、`declaration`，以及将请求转换为消息形状增量流（`AgentNS.Delta`）的实现。下面的适配器不发起网络请求。

```ts
import { Agent, AgentError, AgentNS, Message, Model } from "@ai-zen/agents-core";
import type { ChatRequest, ModelDeclaration } from "@ai-zen/agents-core";

class PingModel extends Model {
  readonly id = "ping";
  readonly declaration: ModelDeclaration = { input: ["text"], tools: false };
  protected formatBody(request: ChatRequest) { return request; }
  protected async post(): Promise<AsyncIterable<unknown>> { return (async function* () {})(); }
  protected async *formatStream(): AsyncIterable<AgentNS.Delta> {
    yield { content: "pong" };
  }
  protected formatError(error: unknown) { return new AgentError("request-failed", String(error)); }
}

const agent = new Agent({
  model: new PingModel(),
  messages: [Message.System("Answer in one word.")],
  lifetime: "one-shot",
});

const messages = await agent.runOnce("ping");
console.log(messages.at(-1)?.content);
```

```console
$ node ping.mjs
pong
```

`runOnce()` 接收一次投递，等待该批次完成，关闭 Agent 并返回消息。它仅适用于 `lifetime` 为 `"one-shot"` 的 Agent。该生命周期描述的是一种能力差异，而非持续时间：一次性 Agent 没有接收后续工具结果的通道，因此不能用作常驻会话。

常驻 Agent 是省略 `lifetime` 的同一对象（默认值为 `"resident"`）：`start()` 启动并等待投递，`send()` 可随时向队列添加条目，`stop()` 排空队列后结束，`idle` 事件报告一批处理完成。从文件装配 Agent 以及常驻运行时属于 [`@ai-zen/agents-sdk`](https://github.com/ai-zen/agents/tree/main/packages/sdk)。

## 用 OpenAI 客户端作为模型

`fromOpenAI` 把官方 `openai` 客户端（或任何具有 `chat.completions.create` 的客户端）包成 `Model`，不需要自己实现适配器：

```ts
import OpenAI from "openai";
import { Agent, Message, fromOpenAI } from "@ai-zen/agents-core";

const model = fromOpenAI(new OpenAI({ apiKey: process.env.OPENAI_API_KEY }), {
  model: "gpt-4.1-mini",
});
const agent = new Agent({
  model,
  messages: [Message.System("Answer in one word.")],
  lifetime: "one-shot",
});
console.log((await agent.runOnce("ping")).at(-1)?.content);
```

## 循环结构

队列同时是收件箱与唤醒信号：队列为空时，循环等待其自身通知，不会有其他信号。

```text
start() → outer loop
  for await (batch of inbox.asTakeAll())
      state = working
      repair history            ← 唯一回看消息的步骤
      land the batch            ← 带正文的条目各落成一条 user 消息
      emit inbox-taken
      inner loop                ← 响应请求了工具时继续循环
      queue empty → state = idle
```

批与批之间不取走消息。批次运行期间到达的条目等待下一个边界，优先级为 `high` 的条目除外：它在当前批次的工具执行间隙被取用。

状态与闸相互独立，因此「暂停」只有一种含义：

| 层面 | 成员 | 含义 |
|---|---|---|
| 对外状态 | `agent.state` | `working`（批次正在处理）、`pending`（没有批次在运行，条目正在等待）、`idle`（无待处理内容） |
| 输入闸 | `isInboxInputPaused` | 为 `true` 时 `send()` 会被拒绝 |
| 输出闸 | `isInboxOutputPaused` | 为 `true` 时从下一批起不取用条目 |

作用于这些状态与闸字段（且仅作用于这些字段）的操作有 `start()`、`stop()`（排空后结束）、`kill()`（立即结束并作废队列）、`pauseInboxInput()` / `resumeInboxInput()`、`pauseInboxOutput()` / `resumeInboxOutput()`，以及 `abort()`：取消在途请求与工具，并暂停输出闸。

## 事件与钩子

`on(event, handler)` 用于观察：循环的每一步都是一个事件，每个事件都携带 `agent`、单调递增的 `seq` 与 `at`。事件是事实，无法被阻止。处理函数抛出错误时会被捕获，并以 `observer-failed` 报告，不影响循环运行。

`use(hooks)` 参与决策：钩子是循环中的位置。`onInnerLoopStart`、`onToolStart` 与 `onUnknownTool` 可以拒绝，且采用 fail-closed 行为：钩子抛出错误也按拒绝处理，并报告为 `failed`。其余钩子不能拒绝；其中抛出的错误会报告为 `failed`，步骤继续执行。拒绝会发出 `denied`，被拒绝的步骤不会执行；对于工具钩子，拒绝文本会作为工具结果。请求失败会发出 `failed`，并留下一条 `status: "error"` 的消息。全部事件与钩子名称见 `dist/index.d.ts`。

## 设计原则

- 消息数组即为全部状态：没有影子副本、快照或 diff。下一批开头的修复步骤会修正半截消息或未配对的工具结果。
- 中断是数据而非回滚：`abortedStrategy` 决定被中断的回合保留（`keep`：回答留下模型已说的内容，缺结果的工具调用补一条 `status: "abort"`、正文为 `abortedReason` 的结果）还是删除（`drop`）。两者均为构造选项。工具结果消息的 `status` 就是它的结局（`completed` / `error` / `abort`），修复与恢复都不改写它，被中断的消息照常进入下一轮请求。
- 错误保留在失败对象上：`AgentError` 携带以下错误码之一（`request-failed`、`stream-failed`、`closed`、`input-paused`、`asset-unsupported`）；同一实例既是 `failed` 事件的载荷，也是消息的 `error`，因此可通过 `AgentError.fromJSON()` 从存储中重建。
- 观察与干预分离：`on()` 报告，`use()` 决策，只有上文列出的可拒绝钩子拥有否决权。

## 职责范围

| 不在此包内 | 所在位置 |
|---|---|
| 模型适配器。具体方言（OpenAI chat 与 Responses、DeepSeek、智谱、Anthropic Messages、opencode-go）位于 SDK 的模型登记表 | `@ai-zen/agents-sdk` |
| 重试、退避、可重试错误分类，以及将 401 映射为密钥错误提示 | Agent 外层的封装；内核只报告失败，并等待下一个条目 |
| 持久化、会话、配置文件与能力发现 | 装配由 `@ai-zen/agents-sdk` 负责，记录由宿主负责 |
| 翻译与面向用户的文案。内核不包含翻译层 | 面向用户渲染的层 |
| 空闲回收、引用计数与定时器。Agent 会一直存活，直到 `stop()` 或 `kill()` 将其结束 | 调用方的登记表 |

## 入口

| 成员 | 行为 |
|---|---|
| `send(input?)` | 向队列添加一个条目后返回；在已关闭的 Agent 上抛出 `closed`，输入闸关闭时抛出 `input-paused`；未提供 input 时，条目不含正文，仅用于唤醒循环 |
| `sendAndWait(input?, { signal })` | 必要时启动，发送，等待至空闲并返回消息；仅限一次性 Agent |
| `runOnce(input?, { signal })` | 启动、发送、关闭，等待 Agent 结束并返回消息；仅限一次性 Agent，且仅在 Agent 尚未启动时可用 |
| `restore(entries)` | 将存储的条目原样放回：`createdAt` 不变、不补默认值、不发出 `inbox-added`。一次性 Agent、已关闭的 Agent 或格式不完整的条目会被拒绝 |
| `clearInbox()` | 清空队列并返回被清除的条目 |
| `rewind(messageId)` | 丢弃该消息及其后的全部消息，并返回被丢弃的消息 |
| `inboxPending` / `inboxSize` | 读取队列而不取走任何内容 |

其余导出内容（`Model`、`Message`、`Tool`、`CallbackTool`、`ToolCallContext`、`applyChunk`、`AgentError`、`AgentNS` 命名空间、`CORE_VERSION` 等）的类型定义见 `dist/index.d.ts`。设计说明见 [`dev-docs/TRD.md`](https://github.com/ai-zen/agents/blob/main/dev-docs/TRD.md)。

## 测试

```bash
cd packages/core
npm test
```

测试套件不需要网络与 API 密钥。问题与缺陷可在 [issue 跟踪](https://github.com/ai-zen/agents/issues) 中提交。

## 许可

MIT，见 [`LICENSE`](LICENSE)。
