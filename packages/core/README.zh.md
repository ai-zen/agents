# @ai-zen/agents-core

AI-Zen Agents 的内核：一个 `Agent` 从输入队列里取投递，把每次请求交给一个 `Model` 适配器，跑模型点名的工具，并把每一步都作为事件报出来。它没有文件、没有存储、没有权限、没有配置、也没有面向人的文案，并且不知道是谁在回答。

[English](README.md) | 中文

[![npm](https://img.shields.io/npm/v/@ai-zen/agents-core.svg)](https://www.npmjs.com/package/@ai-zen/agents-core) ![ESM only](https://img.shields.io/badge/module-ESM-blue.svg) [![license](https://img.shields.io/badge/license-MIT-blue.svg)](https://github.com/ai-zen/agents/blob/main/LICENSE)

## 安装

```bash
npm i @ai-zen/agents-core
```

这一包只支持 ESM。内核里没有任何一处 import `node:` 模块（只有取版本的 `version.ts` 读一次本包的 `package.json`），所以只要有 JavaScript 引擎和一个 `Model`，它就能跑。

## 最小的一个 Agent

调用方唯一必须给的是一个 `Model` 适配器：`id`、`declaration`，以及一个把请求变成一串消息形状增量（`AgentNS.Delta`）的实现。下面这个不发网络请求。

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

`runOnce()` 取一次投递，等这一批做完，关掉 agent，把消息交回来。它只长在 `lifetime: "one-shot"` 的 agent 上，而这个寿命说的是本事上的差别，不是活多久：一次性 agent 手上没有留着接后续工具结果的通道，所以它长不出这个本事。

常驻 agent 是同一个对象去掉 `lifetime`：`start()` 起来等投递，`send()` 随时往队列里放一条，`stop()` 排空后结束，`idle` 事件报告一批做完了。从文件装配出一个 agent、以及常驻运行时，属于 `@ai-zen/agents-sdk`。

## 它是怎么拼出来的

队列既是收件箱也是唤醒信号：队列空着的时候循环就挂在自己的通知上，除此之外没有任何东西被 signal。

```text
start() → outer loop
  for await (batch of inbox.asTakeAll())
      state = working
      repair history            ← 唯一回头看消息的地方
      land the batch            ← 带正文的条目各落成一条 user 消息
      emit inbox-taken
      inner loop                ← 刚才那次响应要了工具就再转一圈
      queue empty → state = idle
```

批与批之间不取走。一批在跑时到达的条目等下一个边界，只有优先级 `high` 的那一档例外：它在当前批的工具执行之间就被取走。

三个各自独立的答案，「暂停」因此不必同时意味着五件事：

| 位置 | 成员 | 说的是 |
|---|---|---|
| 对外状态 | `agent.state` | `working`（手上有批）、`pending`（没在跑，队列里有东西）、`idle`（都不欠） |
| 输入开关 | `isInboxInputPaused` | `true` 时 `send()` 被拒 |
| 输出开关 | `isInboxOutputPaused` | `true` 时从下一批起不取走 |

动这三处的动作，也只动这三处：`start()`、`stop()`（排空，然后结束）、`kill()`（立刻结束并作废队列）、`pauseInboxInput()` / `resumeInboxInput()`、`pauseInboxOutput()` / `resumeInboxOutput()`，以及 `abort()`——它掐掉在途请求与工具，并把输出开关翻上。

## 事件与钩子

事件是事实，拦不住：`start`、`stop`、`kill`、`abort`、`working`、`pending`、`idle`、`inbox-added`、`inbox-taken`、`inbox-cleared`、`message-added`、`message-changed`、`message-removed`、`message-finished`、`delta`、`request-ready`、`request-open`、`response-finished`、`outer-loop-start`、`outer-loop-end`、`inner-loop-start`、`inner-loop-end`、`tool-start`、`tool-end`、`unknown-tool`、`inbox-input-paused`、`inbox-input-resumed`、`inbox-output-paused`、`inbox-output-resumed`、`denied`、`failed`、`observer-failed`。每条都带 `agent`、一个只增的 `seq` 和 `at`。订阅者是旁路：抛了就被接住、报成 `observer-failed`，不打扰循环。

钩子是循环里的位置，用 `use(plugin)` 挂。三个位置可以拒绝，并且 fail-closed：`onInnerLoopStart`、`onToolStart`、`onUnknownTool`。其余位置拒不了；钩子抛错时是放行而不是拦下。拒绝会发出 `denied`，且那一轮不跑；失败会发出 `failed`，并留下一条 `status: "error"` 的半截消息。

## 为什么用它

- 消息数组就是全部状态：没有影子副本、没有快照、没有 diff。下一批开头那次修复把半截消息或没配对的工具结果收拾掉。
- 中断是数据，不是回滚：`abortedMessageStrategy` 决定半截回答留（`keep`）还是删（`drop`），`abortedToolRoundStrategy` 决定被中断的工具轮补原因（`fill`）还是整轮出列（`drop`）。两者都是构造选项。
- 失败挂在该失败的东西上：`AgentError` 带五个码之一（`request-failed`、`stream-failed`、`closed`、`input_paused`、`asset-unsupported`），同一个实例既是 `failed` 的载荷、又是那条消息的 `error`，所以能用 `AgentError.fromJSON()` 从存储里把它重建出来。
- 观察与干预分开：`on()` 只是报告，`use()` 参与决定，而真正能否决的只有上面那三个钩子。

## 它不做什么

| 不在这儿 | 去哪儿找 |
|---|---|
| 模型适配器。具体方言（OpenAI chat 与 Responses、DeepSeek、智谱、Anthropic Messages、opencode-go）在 SDK 的模型登记表里 | `@ai-zen/agents-sdk` |
| 重试、退避、判断一个错误能不能重试、把 401 翻成「密钥错了」 | agent 外面包一层；内核只报失败，然后等下一个条目 |
| 持久化、会话、配置文件、能力发现 | 装配找 `@ai-zen/agents-sdk`，行找宿主 |
| 翻译或面向人的文案。引擎的文字是英文 | 渲染给人看的那一层 |
| 空闲回收、引用计数、定时器。agent 活到 `stop()` 或 `kill()` 把它结束 | 调用方自己的登记表 |

## 入口

| 成员 | 做什么 |
|---|---|
| `send(input?)` | 往队列里放一个条目就返回；已关门的 agent 上抛 `closed`；不给 input 只拧一下钥匙 |
| `sendAndWait(input?, { signal })` | 需要就先起，递进去，等到闲，交回消息；只有一次性 agent 有 |
| `runOnce(input?, { signal })` | 起、递、关、等到死透，交回消息；只有一次性 agent 有，且不能是已经起来的 |
| `restore(entries)` | 把存下的条目原样放回去：`createdAt` 不变、不补默认值、不发 `inbox-added`。一次性 agent、已关门或形状不全的条目都拒 |
| `clearInbox()` | 作废队列，交回被作废的条目 |
| `rewind(messageId)` | 把那条消息以及它之后的都丢掉，交回丢掉的那些 |
| `inboxPending` / `inboxSize` | 不取走，只读队列 |

## 导出

| 导出 | 是什么 |
|---|---|
| `Agent` | 上面这个对象；`use()` 挂钩子、`on()` 订事件 |
| `AgentContext` | `Agent` 的父类：`model`、`messages`、`tools`、`sentTools`、`cwd`、`sessionId`、`params`、`lifetime` 与两项中断策略都在这里，构造时给 |
| `Model` | 适配器基类：`declaration` 与 `formatBody` / `post` / `formatStream` / `formatError` |
| `Message` | 消息类；`Message.System()` / `Assistant()` / `User()` / `Tool()` 造一条，`id` 与 `createdAt` 由构造函数补 |
| `Tool` | 工具的形状：`name`、`description`、`parameters`、`call(input, ctx)`，可选 `requires` 与 `requiresModelInput` |
| `CallbackTool` | 用一个回调而不是一个类来交出一把工具 |
| `ToolCallContext` | 工具收到的东西：`agent`、`tool_call`、`parsedArgs`、`parseError`、`resultMessage`、`signal` |
| `applyChunk` | 一片流增量就地攒进一条消息——这件事唯一的实现 |
| `reconcileAbortedMessages` / `reconcileAbortedToolRounds` | 每批开头那两项修复，策略由调用方给 |
| `ZERO_USAGE` / `addUsage` | 空的用量，以及把两份用量加在一起 |
| `AgentError` | 五个码的失败，可 `toJSON()` / `fromJSON()` |
| `AgentNS` | 消息、工具调用、内容块、用量这些线上形状都在这个命名空间里 |
| `CORE_VERSION` | 本包的版本号 |

工具停不下循环：它交回什么，就是一条交回模型的工具消息。能停的两种办法是钩子拒绝和 `abort()`。

## 测试

```bash
cd packages/core
npm test
```

用例不需要网络，也不需要密钥：模型是传进来的，用例自己给一个。

## 许可

MIT，见 [`LICENSE`](LICENSE)。缺陷与问题提到 [issue 跟踪](https://github.com/ai-zen/agents/issues)。
