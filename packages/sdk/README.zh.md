# @ai-zen/agents-sdk

`@ai-zen/agents-sdk` 是 AI-Zen Agents 的宿主侧运行时。它以 [`@ai-zen/agents-core`](https://github.com/ai-zen/agents/tree/main/packages/core) 为基础，提供宿主所需的业务能力：工作区中的会话、从模型目录解析得到的模型、工具、技能、MCP 服务器与权限，以及设置、素材、表单、通知、检索、凭据、交接、后台任务和面向编辑器的 ACP 端点。终端与桌面客户端通过一条 WebSocket 连接它。该包是库而非命令行工具：[`@ai-zen/agents-host`](https://github.com/ai-zen/agents/tree/main/packages/host) 将其装配为 `agents-host` 可执行文件，您也可以按同样方式装配自己的宿主。

[English](README.md) | 中文

[![npm](https://img.shields.io/npm/v/@ai-zen/agents-sdk.svg)](https://www.npmjs.com/package/@ai-zen/agents-sdk) ![ESM only](https://img.shields.io/badge/module-ESM-blue.svg) [![license](https://img.shields.io/badge/license-MIT-blue.svg)](https://github.com/ai-zen/agents/blob/main/LICENSE)

## 安装

```bash
npm i @ai-zen/agents-sdk
```

该包仅支持 ESM，运行于 Node.js。`@ai-zen/agents-core` 是其依赖，随包一同安装。

## 单文件宿主示例

`host.mjs`：

```ts
import {
  App,
  BuiltinToolsPlugin,
  SkillsPlugin,
  TrpcPlugin,
  UserPluginsPlugin,
  pathsFor,
} from "@ai-zen/agents-sdk";

// 预装插件（各域插件以及存储与字节插件）由 App 默认提供。
const app = new App({ paths: pathsFor("./demo-data") });

app.use(new BuiltinToolsPlugin());
app.use(new SkillsPlugin());
app.use(new TrpcPlugin({ host: "127.0.0.1", port: 8790 }));
// 可选：未安装时不会扫描 `<数据根>/v2/plugins/` 下的内容。
app.use(new UserPluginsPlugin());

await app.start();
const { token } = app.credentials.create("demo");
console.log(token);
```

`node host.mjs` 会输出一个令牌并继续提供服务：打开的 socket 维持进程存活，`Ctrl+C` 可结束进程。如需正常停止，请调用 `await app.stop()`。

## 单文件客户端示例

`client.mjs`：

```ts
import { connectHost } from "@ai-zen/agents-sdk/server-client";

const { client, socket } = await connectHost("ws://127.0.0.1:8790", { token: process.argv[2] });

const hello = await client.host.initialize.query();
console.log(hello.procedures.includes("userPlugins.list"));
console.log((await client.userPlugins.list.query()).plugins.map((one) => one.id));

await socket.close();
```

```console
$ node client.mjs <令牌>
true
[
  'sqlite-store', 'file-blobs', 'settings', 'config', 'agents', 'search',
  'credentials', 'asset', 'form', 'models', 'notice', 'session', 'workspace',
  'builtin-tools', 'skills', 'trpc', 'user-plugins'
]
```

`client` 即 tRPC 原生的 `TRPCClient<HostRouter>`：路由按路径段嵌套，订阅可使用 tRPC 的 observer 或 `for await`，失败时抛出 tRPC 的 `TRPCClientError`，宿主分类与错误码位于 `error.data.hostCategory` 与 `error.data.hostCode`。

## 文档

| 页面 | 内容 |
|---|---|
| [SDK](https://github.com/ai-zen/agents/blob/main/docs/zh/sdk/index.md) | 嵌入宿主：`App` 装配、预装与可选插件、路径、对外服务 |
| [客户端与扩展](https://github.com/ai-zen/agents/blob/main/docs/zh/sdk/client.md) | 连接宿主、SDK 导出内容、自定义路由、使用 SDK 测试 |
| [插件](https://github.com/ai-zen/agents/blob/main/docs/zh/plugins/index.md) | `App` 上的插件、内置插件清单、磁盘上的用户插件、最小示例、插件文案 |
| [宿主](https://github.com/ai-zen/agents/blob/main/docs/zh/host/index.md) | `agents-host` 的子命令与退出码、运行环境、中继与升级 |
| [TRD](https://github.com/ai-zen/agents/blob/main/dev-docs/TRD.md) | 设计与数据布局，面向开发者 |
| [DEVELOPING](https://github.com/ai-zen/agents/blob/main/dev-docs/DEVELOPING.md) | 本仓库的构建与测试方法 |

## 许可

MIT，见 [`LICENSE`](https://github.com/ai-zen/agents/blob/main/LICENSE)。
