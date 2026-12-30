---
title: 快速开始
description: "启动 agents-host 宿主、连接宿主、填写模型密钥并完成第一次对话"
locale: zh
---

# 快速开始

本页讲的是宿主一侧的最短路径：启动宿主、连接宿主、填写模型密钥、发送第一条消息。若只用终端客户端，不必先执行下面的 `serve` 命令 —— `ai` 的连接界面选「本机」时，客户端会自己下载并以后台方式启动宿主。完成后可按[文档首页](index.md)的导航继续阅读。

## 启动宿主

需要自己部署宿主时（远端客户端、或让多个客户端共用一台宿主），宿主以命令行程序发布，无需预先全局安装：

```console
$ npx -y @ai-zen/agents-host@alpha serve --port 8790
serving at ws://127.0.0.1:8790 (pid 41822, data root /home/you/.ai-zen)
logs: /home/you/.ai-zen/v2/logs/app.log
```

`serve` 确保该数据根上的后台 App 正在运行，随后以退出码 0 结束；实际提供服务的是该后台进程，日志写入上述 `logs/app.log`。重复执行是安全的：App 已在运行时输出 `already serving at ws://127.0.0.1:8790 (pid 41822, data root: /home/you/.ai-zen): nothing to do`。停止宿主使用 `agents-host stop`。

数据根依次取 `--ai-zen-dir <path>`、环境变量 `AI_ZEN_DIR`、`~/.ai-zen`。本版本写入的内容均位于 `<数据根>/v2/` 下（`ai-zen.db`、`settings.json`、`agents/`、`memory/memory.md`、`run/` 等），完整布局见 [agents-host 参考](host/reference.md)。

## 连接宿主

终端客户端位于另一个仓库，指定地址即可连接：

```console
$ npm i -g @ai-zen/cli@alpha
$ ai --server ws://127.0.0.1:8790
```

不指定地址时，客户端先进入连接界面：「本机」会在本机确保宿主运行并读取本机令牌，「远程」需要填写地址与令牌。本机令牌仅当宿主监听 `127.0.0.1` 时自动生成，保存在 `<数据根>/v2/run/token`（权限 `0600`）；其他设备使用的令牌通过 `agents-host token create --note <名称>` 创建，明文只输出一次。详见[agents-host 部署与运维](host/guide/index.md)。

在自有程序中连接，使用 SDK 的客户端入口：

```ts
import { pathsFor, resolveDataRoot } from "@ai-zen/agents-sdk";
import { connectHost, localToken } from "@ai-zen/agents-sdk/server-client";

const paths = pathsFor(resolveDataRoot());
const { client, socket } = await connectHost("ws://127.0.0.1:8790", {
  token: localToken(paths.tokenFile),
});
console.log((await client.host.initialize.query()).versions.host);
```

`client` 是 tRPC 客户端，路由按路径段嵌套（例如 `client.session.list.query({})`）。连接、订阅与错误读取见 [agents-sdk 使用文档](sdk/guide.md)。

## 配置模型密钥

模型目录保存在 `<数据根>/v2/models.json`（JSONC，可写注释），不是设置文件里的文本。出厂端点已提供地址与模型，只缺密钥：OpenAI（`openai`）、Anthropic（`anthropic`）、Google Gemini（`google`，OpenAI 兼容接口）、智谱（`bigmodelcn`）、DeepSeek（`deepseek`）、Moonshot Kimi（`moonshot`）、阿里云百炼通义千问（`dashscope`）、MiniMax（`minimax`）、xAI（`xai`）、OpenRouter（`openrouter`）与 OpenCode Go（`opencode-go`）。填写 `api_key` 可在终端客户端中使用 `/key`，或由任何已连接的客户端调用 `models.endpoints.update`，入参为 `{ endpoint_id, change: { api_key } }`。

填写密钥时若 `default_model` 尚未设置，宿主会把该端点中标记为 `primary` 的模型设为 `default_model`。如需指定其他模型，用 `settings.set` 写入 `default_model`，取值必须是目录中的 id。

会话使用的模型按「会话 → 助手定义 → `default_model`」三级解析，三级都取不到时返回 `model-missing`，不会静默选择其他模型。端点、模型与默认值的完整说明见[设置、助手定义与模型目录](host/guide/settings.md)。

## 发送第一条消息

在终端客户端中直接输入内容即可发送。通过 SDK 发送时（接上文的 `client` 与 `socket`），会话需要先唤醒：当前没有运行中的 Agent 时投递会被拒绝。

```ts
const { workspace } = await client.workspace.ensure.mutate({ cwd: process.cwd() });
const { session } = await client.session.create.mutate({ workspace_id: workspace.id });
await client.session.wake.mutate({ session_id: session.id });
await client.session.push.mutate({ session_id: session.id, content: "请将这段错误日志归类" });
await socket.close();
```

不打开界面也可以投递一条消息：

```console
$ npx -y @ai-zen/agents-host@alpha send --session <id或名称> -- "请将这段错误日志归类"
{"session_id":"...","message_id":"..."}
```

`send` 会在需要时拉起该数据根上的 App，`--priority` 默认为 `high`，`--session` 接受会话 id 或名称唯一匹配的会话。会话操作与交接见[会话](host/guide/sessions.md)，命令选项全表见 [agents-host 参考](host/reference.md)。

## 后续阅读

| 您想做的事 | 请阅读 |
|---|---|
| 部署、停止、升级宿主，开放给其他设备 | [agents-host 部署与运维](host/guide/index.md) |
| 管理会话、模型、记忆与自动交接 | [会话](host/guide/sessions.md) |
| 添加工具、技能、MCP，或限制 Agent 权限 | [能力概览与权限](host/guide/capabilities.md) |
| 修改设置、助手定义与模型目录 | [设置、助手定义与模型目录](host/guide/settings.md) |
| 在支持 ACP 的编辑器中接入宿主 | [编辑器接入（ACP）](host/guide/acp.md) |
| 在自有程序中运行单个 Agent | [agents-core 使用文档](core/guide.md) |
| 嵌入宿主、编写插件、连接宿主 | [agents-sdk 使用文档](sdk/guide.md) |
| 让远端客户端通过中继接入 | [agents-relay 使用文档](relay/guide.md) |
