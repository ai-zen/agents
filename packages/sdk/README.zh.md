# @ai-zen/agents-sdk

`@ai-zen/agents-sdk` 是 AI-Zen Agents 的宿主侧运行时。它从 [`@ai-zen/agents-core`](https://github.com/ai-zen/agents/tree/main/packages/core) 取来单个 agent，再补上真正可用的助手所需的一切：会话与工作目录、从模型目录解析出的模型、工具、技能、MCP 服务器与权限，以及设置、素材、表单、通知、搜索、凭据、交接、后台任务和面向编辑器的 ACP 端点。终端与桌面客户端通过一条 WebSocket API 连上它。它是库而不是命令行工具：[`@ai-zen/agents-host`](https://github.com/ai-zen/agents/tree/main/packages/host) 把这些部件装配成 `agents-host` 可执行文件，你也可以照同样的方式装配自己的宿主。

[English](README.md) | 中文

[![npm](https://img.shields.io/npm/v/@ai-zen/agents-sdk.svg)](https://www.npmjs.com/package/@ai-zen/agents-sdk) ![ESM only](https://img.shields.io/badge/module-ESM-blue.svg) [![license](https://img.shields.io/badge/license-MIT-blue.svg)](https://github.com/ai-zen/agents/blob/main/LICENSE)

## 安装

```bash
npm i @ai-zen/agents-sdk
```

这一包只支持 ESM，运行在 Node.js 上。`@ai-zen/agents-core` 是它的依赖，随它一起装上；SDK 在 core 的 agent 循环之外加上会话、持久化、能力装配和接线层。

## 一个文件起一台宿主

```ts
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  App,
  FileBlobs,
  SqliteStore,
  builtinTools,
  factoryDocuments,
  skills,
  wsServe,
} from "@ai-zen/agents-sdk";
import { pathsFor } from "@ai-zen/agents-sdk/host";
import { listen } from "@ai-zen/agents-sdk/server";
import { connectHostApi } from "@ai-zen/agents-sdk/server-client";

const dataRoot = await mkdtemp(join(tmpdir(), "agents-demo-"));
const paths = pathsFor(dataRoot);
const store = new SqliteStore(paths.databaseFile);
const app = new App({
  store,
  blobs: new FileBlobs(paths.blobDir),
  paths,
  seed: factoryDocuments(),
  serve: wsServe(),
});

app.install(builtinTools);
app.install(skills);
await app.start();

const listening = await listen({
  app,
  host: "127.0.0.1",
  port: 0,
  discoveryFile: paths.hostFile,
  version: app.versions.host,
  dataRoot,
});

const { token } = app.credentials.create("demo");
const client = await connectHostApi(listening.url, { token });

const hello = await client.api["host.initialize"].query();
console.log(hello.procedures.includes("plugins.list"));
console.log((await client.api["plugins.list"].query()).plugins.map((one) => one.id));

await client.close();
await listening.close();
await app.stop();
store.close();
await rm(dataRoot, { recursive: true, force: true });
```

```console
$ node demo.mjs
true
[ 'builtin-tools', 'skills' ]
```

`pathsFor` 铺开 `<数据根>/v2` 目录；`SqliteStore` 与 `FileBlobs` 提供存储；`factoryDocuments()` 是出厂目录（端点、模型、默认助手、MCP 服务器）。`App` 依据 `AppDeps` 建出各域服务，`app.install` 装上插件，`app.start()` 写入出厂默认、读取设置与定义并启动模块。`listen` 挂上内置路由与插件推进 `app.routes` 的每一张表，并写出发现文件。客户端随后凭令牌连上，调用带类型的路由。

## 里面有什么

源码分三层：`modules/<域>` 里的域服务，`plugins/<插件>` 里的可选能力，以及外壳（`app`、`store`、`server`、`server-client`、`host`、`factory`、`plugin`）。tRPC 路由按域一份放在 `plugins/trpc/routes/*.ts`，内置的几份由 `routes/index.ts` 收拢；ACP 路由在 `plugins/acp/controller.ts`。

**模块**（`modules/<域>`，每个都是 `App` 上的一个服务）：

- `session` — `Sessions` 存会话行，并为每个打开的会话持有一个活的 `Session`，各自驱动一个 core 的 `Agent`：排队区（inbox）、流式更新、标题、记忆注入、平级会话与 `runOneShot`。
- `workspace` — `Workspaces` 把目录绑定到一个 id；`Sources` 收集工具、技能与 MCP 候选；`assemble` 按权限与会话形态过滤；`reloadWorkspace` 刷新它们。
- `definition` — `agents/*.json` 里的助手定义、按维度（`tools` / `skills` / `mcps`）的权限、写入与重读。
- `models` — 合并后的目录、模型解析，以及各模型方言的适配（`chat-completions`、`openai-responses`、`anthropic-messages`、DeepSeek 与智谱变体、OpenCode Go）。
- `config` — 端点、模型与图片模型配置，以及数据根的初始化。
- `settings` — 建在两层 JSONC 文件（用户与项目）上的带类型设置登记表。
- `asset` — 按内容寻址的素材存储、向支持 Files API 的端点上送文件、图片模型选择。
- `notice`、`form`、`search`、`credential`、`translator` — 会话通知、只在内存里的用户提问、消息与会话的 FTS 搜索、哈希保存的访问令牌，以及按宿主语言渲染消息。

**插件**（`plugins/<插件>`，用 `app.install` 装上）：

| 导出              | 加什么                                                                           |
| ----------------- | -------------------------------------------------------------------------------- |
| `builtinTools`    | 文件、编辑、exec、spawn 与图片工具                                               |
| `skills`          | 在技能目录上提供 `load_skill`                                                    |
| `mcp`             | MCP 服务器配置与连接，`load_mcp`、`call_mcp_tool`、`read_mcp_resource`、任务工具 |
| `handoff`         | 交接文档、会话切换、阈值与提示                                                   |
| `guard`           | 令牌用量上的硬线防护                                                             |
| `asyncTasks`      | 后台 `async_exec` / `async_timeout` 与结果回投                                   |
| `userTools`       | 来自 `.agents/tools` 与 `<数据根>/v2/tools` 的 JS 工具                           |
| `peerSessions`    | `create_session`、`post_message`、`read_session_status`                          |
| `autoRefresh`     | 按 `autoRefreshTools` 约定的时机重装工作区工具                                   |
| `crash`           | 出错时写 `logs/crash/` 并留一条通知                                              |
| `scanGuard`       | 拦下全盘扫描与递归扫描 `node_modules` 的命令                                     |
| `unknownToolHint` | 对未知工具给出提示，包括 `mcp__<server>__<method>` 别名                          |
| `trpcServe()`     | WebSocket 监听、发现文件、本机令牌、可选的中继                                   |
| `acpServe()`      | Agent Client Protocol 连接与路由                                                 |
| `upgrades()`      | `host.upgrade`：写版本 pin 并退出，交给启动器换版本                              |

## 扩展

插件是 `{ id, requires?, install(app) }` 对象，在 `app.start()` 之前装上；`install` 抛错时，它登记过的东西会一起撤回。

```ts
import { z } from "zod";
import { hostProcedure } from "@ai-zen/agents-sdk";
import type { App, Plugin } from "@ai-zen/agents-sdk";

export const greeting: Plugin = {
  id: "greeting",
  install(app: App): void {
    app.provide("greeting", () => ({ greet: (name: string) => `Hello, ${name}!` }));

    app.settings.register({
      key: "greetingStyle",
      type: "string",
      values: ["plain", "loud"],
      default: "plain",
      label: "How the greeting tool answers",
    });

    app.routes.push({
      "greeting.hello": hostProcedure
        .input(z.object({ name: z.string().min(1) }))
        .output(z.object({ text: z.string() }))
        .query(({ input, ctx }) => ({
          text: ctx.app.module<{ greet(name: string): string }>("greeting")!.greet(input.name),
        })),
    });
  },
};
```

`install` 拿到的 `app` 就是宿主用的那个对象：

- `provide(name, factory)` 挂一个服务，之后用 `app.module<T>(name)` 或在路由里用 `ctx.app` 取回。
- `routes.push(table)` 加一张 tRPC 路由表。`hostProcedure` 已经带好令牌校验；`hostStream(schema)` 给订阅标明每一帧的 schema。宿主加载的用户插件里，`app.trpc.procedure` 就是同一个基础 procedure。
- `settings.register(entry)` 登记一格设置；`sources.register(source)` 加一个按目录发现工具、技能或 MCP 服务器的来源。
- `pipeline(stage).use(middleware)` 在 agent 循环的某个关口挂中间件（`toolStart`、`unknownTool`、`innerLoopStart`、`idle`……），返回字符串就用那句话拒绝这一步。`on(event, handler)` 订阅 `AppEvent`，`rows.claim("session" | "definition", cells)` 给会话行或定义行加字段。

磁盘上的插件是 `<数据根>/v2/plugins/<id>/` 目录，里面放 `plugin.json` 和入口模块：

```json
{ "entry": "index.mjs", "requires": [] }
```

入口默认导出 `install(app)`，或导出带 `install` 方法的对象。`app.start()` 会发现并安装它们；运行期通过 `plugins.list` 与 `plugins.setEnabled` 管理。

## 接线

`listen({ app, host, port, discoveryFile, version, dataRoot })`（从 `@ai-zen/agents-sdk/server` 导出）用 `builtinRoutes` 与 `app.routes` 拼出路由器，交给 `AppDeps.serve`；`trpcServe` 在 `app.start()` 里做同样的事。客户端调用 `@ai-zen/agents-sdk/server-client` 的 `connectHostApi(url, { token }, routes?)`，拿到带类型的 `api`——每条路由对应 `query`、`mutate` 或 `subscribe`，入参与出参双向校验。`hostApiOf` 与 `HostApiOf<typeof routes>` 类型不连连接也能给出同样的形状。`host.initialize` 是握手：协议版本、全部路由名、已装模块名与版本。

## 数据与配置

`pathsFor(dataRoot)` 把东西都摆在 `<数据根>/v2/` 下：`ai-zen.db`（SQLite）、`settings.json`、`agents/`、`skills/`、`tools/`、`plugins/`、`assets/`、`memory/memory.md`、`logs/`，以及 `run/`（`host.json`、`token`、`app.lock`、版本 pin、中继文件）。`resolveDataRoot()` 取 `AI_ZEN_DIR`，否则用 `~/.ai-zen`。设置是两层 JSONC——`<数据根>/v2/settings.json`，再到 `<项目>/.ai-zen/settings.json`；端点、模型与图片模型由出厂种子与 SQLite 合并；MCP 服务器读项目里的 `.mcp.json`、`.ai-zen/mcp.json`、`.agents/mcp.json`，以及 `<数据根>/v2/mcp.json` 和 `~/.agents/mcp.json`。

## 更多

- 设计与数据布局：[`dev-docs/TRD.md`](../../dev-docs/TRD.md)
- 产品行为：[`dev-docs/PRD.md`](../../dev-docs/PRD.md)
- 开发：[`dev-docs/DEVELOPING.md`](../../dev-docs/DEVELOPING.md)
- 许可：MIT，见 [`LICENSE`](../../LICENSE)
