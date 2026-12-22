# @ai-zen/agents-sdk

`@ai-zen/agents-sdk` 是 AI-Zen Agents 的宿主侧运行时。它从 [`@ai-zen/agents-core`](https://github.com/ai-zen/agents/tree/main/packages/core) 取来单个 agent，再补上真正可用的助手所需的一切：工作目录里的会话、从模型目录解析出的模型、工具、技能、MCP 服务器与权限，以及设置、素材、表单、通知、搜索、凭据、交接、后台任务与面向编辑器的 ACP 端点。终端与桌面客户端通过一条 WebSocket 连上它。它是库而不是命令行工具：[`@ai-zen/agents-host`](https://github.com/ai-zen/agents/tree/main/packages/host) 把这些部件装配成 `agents-host` 可执行文件，你也可以照同样的方式装配自己的宿主。

[English](README.md) | 中文

[![npm](https://img.shields.io/npm/v/@ai-zen/agents-sdk.svg)](https://www.npmjs.com/package/@ai-zen/agents-sdk) ![ESM only](https://img.shields.io/badge/module-ESM-blue.svg) [![license](https://img.shields.io/badge/license-MIT-blue.svg)](https://github.com/ai-zen/agents/blob/main/LICENSE)

## 安装

```bash
npm i @ai-zen/agents-sdk
```

这一包只支持 ESM，运行在 Node.js 上。`@ai-zen/agents-core` 是它的依赖，随它一起装上。

## 一个文件起一台宿主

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

// 预装插件（十一个域加存储与字节）由 App 默认带上。
const app = new App({ paths: pathsFor("./demo-data") });

app.use(new BuiltinToolsPlugin());
app.use(new SkillsPlugin());
app.use(new TrpcPlugin({ host: "127.0.0.1", port: 8790 }));
// 可选：不装它，数据根里的 `<数据根>/v2/plugins/` 一行都不扫。
app.use(new UserPluginsPlugin());

await app.start();
const { token } = app.credentials.create("demo");
console.log(token);
```

`node host.mjs` 印出一串令牌后继续服务（开着的 socket 撑着进程，`Ctrl+C` 结束）。

## 一个文件连上它

`client.mjs`：

```ts
import { connectHost } from "@ai-zen/agents-sdk/server-client";

const { client, socket } = await connectHost("ws://127.0.0.1:8790", { token: process.argv[2] });

const hello = await client.host.initialize.query();
console.log(hello.procedures.includes("plugins.list"));
console.log((await client.plugins.list.query()).plugins.map((one) => one.id));

await socket.close();
```

```console
$ node client.mjs <令牌>
true
[
  'sqlite-store', 'file-blobs', 'settings', 'config', 'definitions', 'search',
  'credentials', 'asset', 'form', 'models', 'notice', 'session', 'workspace',
  'builtin-tools', 'skills', 'trpc', 'user-plugins'
]
```

`client` 就是 tRPC 自己的 `TRPCClient<HostRouter>`：路由按段嵌套，订阅走 tRPC 自己的 observer 或 `for await`，失败是 tRPC 的 `TRPCClientError`，宿主归的类与码挂在 `error.data.hostCategory` / `error.data.hostCode` 上。

## 文档

| 页 | 讲什么 |
|---|---|
| [SDK](https://github.com/ai-zen/agents/blob/main/docs/zh/sdk.md) | 装配、预装与可选插件、换存储、客户端、导出面、连接面的形状 |
| [插件](https://github.com/ai-zen/agents/blob/main/docs/zh/plugins.md) | 插件在 `App` 上是什么、内置插件清单、盘上的用户插件、最小示例、插件自己的文案 |
| [宿主](https://github.com/ai-zen/agents/blob/main/docs/zh/host.md) | `agents-host` 的每个子命令与选项、数据根、凭证、升级、中继 |
| [TRD](https://github.com/ai-zen/agents/blob/main/dev-docs/TRD.md) | 设计与数据布局，给开发者 |
| [DEVELOPING](https://github.com/ai-zen/agents/blob/main/dev-docs/DEVELOPING.md) | 怎么搭、怎么测这一仓 |

## 许可

MIT，见 [`LICENSE`](https://github.com/ai-zen/agents/blob/main/LICENSE)。
