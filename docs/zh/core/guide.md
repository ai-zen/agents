---
title: agents-core 使用文档
description: "在自有程序中直接使用 @ai-zen/agents-core：最小 Agent、由调用方提供模型与工具、一次性与常驻的生命周期差异"
locale: zh
---

# agents-core 使用文档

本页说明何时直接使用 `@ai-zen/agents-core`、如何用几行代码运行一个 Agent、模型与工具由谁提供，以及一次性与常驻两种生命周期的差别。接口、字段与错误码的完整清单见 [agents-core API 参考](./reference.md)。

## 适用范围

内核是一个 Agent 循环：从队列接收投递，把每次请求交给 `Model` 适配器，执行模型请求的工具，并把每一步作为事件报告。它不读写文件、不持久化、不读取配置，也不包含面向用户的文案。

| 需求 | 建议 |
|---|---|
| 在脚本或测试中运行一次对话，自行提供模型实现 | 直接使用本包 |
| 需要会话持久化、工作区、模型目录、工具发现、权限 | 使用 [`@ai-zen/agents-sdk`](../sdk/guide.md) |
| 需要后台宿主、多客户端接入、编辑器 ACP | 使用 [`@ai-zen/agents-host`](../host/guide/index.md) |

## 安装与最小 Agent

```bash
npm i @ai-zen/agents-core
```

该包仅支持 ESM。调用方唯一必须提供的是 `Model` 适配器：`id`、`declaration`，以及把请求转成增量流的实现。以下适配器不发起网络请求：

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

## 用 OpenAI 客户端作为模型

如果使用官方 `openai` 客户端（或具有相同 `chat.completions.create` 形状的兼容客户端），可直接用 `fromOpenAI` 得到 `Model`，无需实现适配器类：

```ts
import OpenAI from "openai";
import { Agent, Message, fromOpenAI } from "@ai-zen/agents-core";

const model = fromOpenAI(
  new OpenAI({ apiKey: process.env.OPENAI_API_KEY, baseURL: process.env.OPENAI_BASE_URL }),
  { model: "gpt-4.1-mini" },
);

const agent = new Agent({
  model,
  messages: [Message.System("Answer in one word.")],
  lifetime: "one-shot",
});
console.log((await agent.runOnce("ping")).at(-1)?.content);
```

- `fromOpenAI(client, { model, id?, declaration? })`：`id` 默认取 `model`，`declaration` 默认为 `{ input: ["text"], tools: true }`。
- 请求体固定为流式并带上 `stream_options: { include_usage: true }`；`params` 的 `maxOutputTokens`、`temperature`、`stop` 分别对应 `max_tokens`、`temperature`、`stop`，`reasoningLevel` 对应 `reasoning_effort`（`off` 时不发送）。
- 流增量由函数转换：正文、工具调用、`reasoning_content`、`finish_reason` 与用量均映射为 `AgentNS.Delta`。
- 消息中的 `text`、`image_url`、`file` 内容块原样转换；`image` 类型的素材块缺少 URL，会抛出 `asset-unsupported`。需要发送素材图片时，请改用 SDK 的模型适配器。

## 模型与工具的提供方式

- **模型**：实现 `Model` 的四个受保护方法即可。`formatBody` 转换请求体，`post` 发送并返回原始流，`formatStream` 把原始流转成 `AgentNS.Delta` 增量流，`formatError` 把异常转成 `AgentError`。`declaration` 声明输入类型（`text` / `image` / `file`）、是否支持工具，以及可选的上下文与思考档位；内核原样传递消息，不读取该声明，它供调用方（例如 SDK 的工具与模型能力判定）使用。若只需对接 OpenAI 兼容的 Chat Completions 接口，用 `fromOpenAI` 包装客户端即可（见上节）；其它方言（OpenAI Responses、DeepSeek、智谱、Anthropic Messages、opencode-go）的适配器位于 SDK。
- **工具**：把实现了 `name`、`description`、`parameters` 与 `call` 的对象放入 `tools` 数组即可；`CallbackTool` 用回调实现同一接口。`requires` 与 `requiresModelInput` 由使用方判定，内核只负责在模型请求工具时按名称查找并并发执行。
- **消息**：构造时传入 `messages` 作为历史开头；此后消息数组就是全部状态，下一批开始时由修复步骤纠正半截消息与未配对的工具结果。
- **图片与文件**：在用户消息中放入 `image_url`（`url` 可以是 http(s) 地址或 `data:` URL）或 `file`（`file_id` / `file_data` / `filename`）内容块；`fromOpenAI` 会把它们原样放进 `content` 数组。`type: "image"` 的素材块属于 SDK 的素材存储，core 中没有对应的解析器（`fromOpenAI` 遇到它抛出 `asset-unsupported`）。
  ```ts
  const model = fromOpenAI(client, { model: "gpt-4.1-mini", declaration: { input: ["text", "image"], tools: true } });
  const agent = new Agent({ model, messages: [Message.System("Describe the image.")], lifetime: "one-shot" });
  const image = await readFile("photo.png");
  const messages = await agent.runOnce([
    { type: "text", text: "What is in this image?" },
    { type: "image_url", image_url: { url: `data:image/png;base64,${image.toString("base64")}` } },
  ]);
  ```
- **请求参数**：`params` 提供 `maxOutputTokens`、`reasoningLevel`、`temperature` 与 `stop`，每次请求原样交给模型适配器。

## 一次性与常驻

两种生命周期描述的是能力差异，而不是持续时间：

| 能力 | `lifetime: "one-shot"` | `lifetime: "resident"`（默认） |
|---|---|---|
| 投递 | 只接受第一次投递 | 可随时 `send()` |
| 等待一轮结束 | `runOnce()`、`sendAndWait()` 可用 | 只有 `send()` 与事件 |
| 后续工具结果 | 没有接收通道，`runOnce()` 结束时 Agent 已关闭 | 模型请求工具时内层循环继续 |
| `restore()` | 不可用 | 可用 |

`runOnce()` 启动、投递、关闭并返回消息，只在尚未启动的一次性实例上可用；`restore()` 还把存储中的条目原样放回队列，供常驻场景恢复历史。状态（`working` / `pending` / `idle`）与输入闸、输出闸彼此独立，`start()`、`stop()`、`kill()`、`abort()`、`pauseInboxInput()`、`pauseInboxOutput()` 只作用于这些字段。

## 观察与干预

`on(event, handler)` 用于观察：循环的每一步都是一个事件，事件是事实，无法被阻止，处理函数抛出错误不会影响循环。`use(hooks)` 参与决策：只有 `onInnerLoopStart`、`onToolStart` 与 `onUnknownTool` 可以拒绝，且采用 fail-closed——钩子抛出错误也按拒绝处理。事件与钩子的名称见 [agents-core API 参考](./reference.md)。

## 与 SDK 的分工

内核之外的事务由上层负责：持久化、会话、配置文件与能力发现属于 SDK 的装配；重试、退避与密钥错误提示属于 Agent 外层的封装；空闲回收与定时器属于调用方的登记表。需要这些能力时，请改用 [agents-sdk](../sdk/guide.md)；需要后台宿主与多客户端接入时，使用 [`agents-host`](../host/guide/index.md)。
