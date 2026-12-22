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

`host.mjs`：

```ts
import {
  App,
  BuiltinToolsPlugin,
  SkillsPlugin,
  TrpcPlugin,
  pathsFor,
} from "@ai-zen/agents-sdk";

// 预装插件（十二个域加存储与字节）由 App 默认带上。
const app = new App({ paths: pathsFor("./demo-data") });

app.use(new BuiltinToolsPlugin());
app.use(new SkillsPlugin());
app.use(new TrpcPlugin({ host: "127.0.0.1", port: 8790 }));

await app.start();
const { token } = app.credentials.create("demo");
console.log(token);
```

`node host.mjs` 打印一串令牌后继续服务（打开的端口撑着进程，`Ctrl+C` 结束）。`pathsFor` 铺开 `<数据根>/v2` 目录；`SqliteStorePlugin` / `FileBlobsPlugin` 提供存储（实现是 `SqliteStore` / `FileBlobs`；测试用内存的一对是 `MemoryStorePlugin` / `MemoryBlobsPlugin`），`SettingsPlugin` / `ConfigPlugin` / `DefinitionsPlugin` 把设置表、合并后的端点/模型目录与助手定义挂上 `App`。`factoryDocuments()` 是出厂目录（端点、模型、默认助手、MCP 服务器）。`App` 只建外壳（`AppDeps` 只有路径与选项），并登记预装插件（`builtinPlugins()`：`SqliteStorePlugin`、`FileBlobsPlugin`、`SettingsPlugin`、`ConfigPlugin`、`DefinitionsPlugin`、`SearchPlugin`、`CredentialsPlugin`、`AssetPlugin`、`FormPlugin`、`ModelsPlugin`、`NoticePlugin`、`SessionPlugin`、`WorkspacePlugin`）；`app.use` 登记可选插件，`app.start()` 按登记顺序（依赖先）安装它们（每颗的 `install` 连同起自己的服务一起做完；读别家服务的插件把服务名写进 `needs`，等它挂上才装）。`TrpcPlugin` 挂上内置路由与插件推进 `app.routes` 的每一张表，并写出发现文件。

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
[ 'sqlite-store', 'file-blobs', 'settings', 'config', 'definitions', 'search', 'credentials', 'asset', 'form', 'models', 'notice', 'session', 'workspace', 'builtin-tools', 'skills', 'trpc' ]
```

`client` 就是 tRPC 自己的 `TRPCClient<HostRouter>`：路由按段嵌套，每条过程只挂它那一个动词（`query`、`mutate` 或 `subscribe`），订阅走 tRPC 自己的 observer 或 `for await`。失败是 tRPC 的 `TRPCClientError`，宿主归的类与码挂在 `error.data.hostCategory` / `error.data.hostCode` 上。

## 里面有什么

源码分两档：壳在 `app/`（`App`、`Events`、`Rows`、`Pipelines`、`errors`、`paths`、`ports`、`AppLock`、`seed`、`generation`、`document`、`scope`、`services.ts`、`presets.ts`、`Plugin.ts` 与 `translator/`），其余在 `plugins/<域或插件>/`——十二个域全是插件，实现与插件同目录、`index.ts` 出 `<Xxx>Plugin`——另有 `store`、`factory`、`plugin`、`server-client` 与 `index.ts`；`modules/` 已经撤掉。tRPC 路由按域一份放在 `plugins/trpc/routes/*.ts`，由各域插件在 `install` 里推进 `app.routes`（`routes/index.ts` 里是 `builtinRoutes` 那份全集，加 tRPC 自己的两张表）；ACP 路由在 `plugins/acp/controller.ts`。

`translator` 留在壳里（`app/translator/`）：`App` 起锁、铺数据根、写日志时就要用它，所以与 `Events` / `Rows` / `Pipelines` 同层。

**预装**（`builtinPlugins()`，`App` 构造时自动登记，不用逐个 `app.use`）：

- `sqlite-store` / `file-blobs` — 存储（`SqliteStore` 落在 `paths.databaseFile`）与字节（`FileBlobs` 落在 `paths.blobDir`）。
- `settings` / `config` / `definitions` — 跨两层 JSONC 的设置登记表、合并后的端点与模型目录、`agents/*.json` 里的助手定义。
- `search` / `credentials` — 消息与会话的 FTS 搜索，以及访问令牌。
- `asset` / `form` / `models` / `notice` / `session` / `workspace` — `Sessions` 存会话行并为每个打开的会话持有一个活的 `Session`（inbox、流式更新、标题、记忆注入、平级会话与 `runOneShot`）；`Workspaces` 把目录绑定到 id，`assemble` 按权限与会话形态过滤候选；`Models` 解析目录并带着各方言的适配（`chat-completions`、`openai-responses`、`anthropic-messages`、DeepSeek 与智谱变体、OpenCode Go）；`Assets` 是按内容寻址的素材存储（含 Files API 上传与图片模型选择）；`Forms` 是只在内存里的用户提问；`Notices` 管会话通知。数据根初始化也归 `config`。

要换掉预装插件就用 `AppDeps.without`（`new App({ paths, without: ["sqlite-store", "file-blobs"] })`）——测试就是用它换成内存那对。

**可选**（`plugins/<插件>`，实现 `Plugin` 的类，用 `app.use(new X())` 登记）：

| 导出                    | 加什么                                                                           |
| ----------------------- | -------------------------------------------------------------------------------- |
| `SqliteStorePlugin`     | `app.store`：建在 `paths.databaseFile` 上的 SQLite 存储，`uninstall` 时关掉      |
| `FileBlobsPlugin`       | `app.blobs`：`paths.blobDir` 下的块文件                                          |
| `SettingsPlugin`        | `app.settings`：跨 JSONC 两层的设置表，`install` 里登记核心几格并读取；推 `settings.*` |
| `ConfigPlugin`          | `app.config`：合并后的端点、模型与图片模型目录，`install` 里读一次               |
| `DefinitionsPlugin`     | `app.definitions`：`agents/*.json` 里的助手定义，`install` 里读一次；推 `definition.*` |
| `SearchPlugin`          | `app.search`：消息与会话的 FTS 搜索；推 `search.messages` / `search.sessions`    |
| `CredentialsPlugin`     | `app.credentials`：访问令牌（库里只留哈希，每次调用都校验）                      |
| `AssetPlugin`           | `app.assets` 与 `app.images`；推 `asset.*` 路由                                  |
| `FormPlugin`            | `app.forms`；推 `form.*` 路由                                                    |
| `ModelsPlugin`          | `app.models`；推 `models.*` 路由                                                 |
| `NoticePlugin`          | `app.notices`；推 `notice.*` 路由                                                |
| `SessionPlugin`         | `app.sessions`；推 `session.*` 路由与 `runtime.agent.runOnce`                    |
| `WorkspacePlugin`       | `app.workspaces`；推 `workspace.*` 路由                                          |
| `MemoryStorePlugin`     | `app.store`：内存存储（测试用，不预装）                                          |
| `MemoryBlobsPlugin`     | `app.blobs`：内存块存储（测试用，不预装）                                        |
| `BuiltinToolsPlugin`    | 文件、编辑、exec、spawn 与图片工具                                               |
| `SkillsPlugin`          | 在技能目录上提供 `load_skill`                                                    |
| `McpPlugin`             | MCP 服务器配置与连接，`load_mcp`、`call_mcp_tool`、`read_mcp_resource`、任务工具 |
| `HandoffPlugin`         | 交接文档、会话切换、阈值与提示                                                   |
| `GuardPlugin`           | 令牌用量上的硬线防护                                                             |
| `AsyncTasksPlugin`      | 后台 `async_exec` / `async_timeout` 与结果回投                                   |
| `UserToolsPlugin`       | 来自 `.agents/tools` 与 `<数据根>/v2/tools` 的 JS 工具                           |
| `PeerSessionsPlugin`    | `create_session`、`post_message`、`read_session_status`、`wake_session`          |
| `AutoRefreshPlugin`     | 按 `autoRefreshTools` 约定的时机重装工作区工具                                   |
| `CrashPlugin`           | 出错时写 `logs/crash/` 并留一条通知                                              |
| `ScanGuardPlugin`       | 拦下全盘扫描与递归扫描 `node_modules` 的命令                                     |
| `UnknownToolHintPlugin` | 对未知工具给出提示，包括 `mcp__<server>__<method>` 别名                          |
| `TrpcPlugin`            | WebSocket 监听、发现文件、本机令牌、可选的中继（依赖 `credentials`）            |
| `AcpPlugin`             | Agent Client Protocol 连接与路由                                                 |
| `UpgradesPlugin`        | `host.upgrade`：写版本 pin 并退出，交给启动器换版本                              |

## 扩展

插件是 `{ id, requires?, needs?, install(app), uninstall?(app) }` 对象。`app.use(plugin)` 只登记；`app.start()` 按 `requires` 顺序逐颗 `await install(app)` 安装已登记的插件（依赖先装，其余保持登记顺序）——`install` 一次做完挂接与起服务——之后再 `app.use` 会被拒。`needs` 列出 `install` 要用的服务名：对应的服务还没挂上就先搁着，每当又装上一颗再试一遍，队列走完还缺服务才报错。`requires` 指向未登记的插件或成环会让 `start()` 报错；`install`（同步或异步）抛错时，那颗插件登记过的东西会一起撤回。二十个服务（`store`、`blobs`、`assets`、`settings`、`config`、`definitions`、`forms`、`models`、`notices`、`sessions`、`workspaces`、`credentials`、`search`、`handoff`、`guard`、`mcp`、`upgrades`、`acp`、`trpc` 与 `tasks`）是 `App` 上的普通可选字段，名字到类型的映射写在 `ServiceMap`（`app/services.ts`），`App` 类型是 `AppCore & ServiceMap`，所以 `app.credentials` 的类型就是 `Credentials`，直接读 `app.sessions` / `app.mcp` 都带类型。插件在 `install` 里直接赋值（`app.credentials = new Credentials(app)`），字段清除由 `App.install` 的快照/undo 负责，`uninstall` 里不写 `= undefined`。没装时运行期字段就是 `undefined`（读不抛错）：要判断在不在用 `app.hasService(name)`，`app.serviceNames` 列出此刻在的服务名。`app.images` 不是这二十个之一：它读出 `Images | undefined`（配置里有图片模型时才算可用）。

插件自己建的东西归它管：`app.unuse(id)` 先调那颗的 `uninstall(app)`（若别的已装插件的 `requires` 点名它则拒绝），再把 `install` 期间记下的登记物逆序撤掉；`app.stop()` 按安装逆序调每颗已装插件的 `uninstall(app)`，某颗抛错不影响其余。内置插件就在这一对钩子里起停自己的服务——`McpPlugin` / `TrpcPlugin` / `UpgradesPlugin` 在 `install` 里起服务、`uninstall` 里关，`AcpPlugin` 关 `app.acp`，`SqliteStorePlugin` 负责关存储。

```ts
import { z } from "zod";
import { hostProcedure } from "@ai-zen/agents-sdk";
import type { App, Plugin } from "@ai-zen/agents-sdk";

interface Greeting {
  greet(name: string): string;
}

type GreetingApp = App & { greeting?: Greeting };

export const greeting: Plugin = {
  id: "greeting",
  requires: ["settings"],
  install(app: GreetingApp): void {
    const service: Greeting = { greet: (name) => `Hello, ${name}!` };
    app.greeting = service;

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
        .query(({ input }) => ({ text: service.greet(input.name) })),
    });
  },
};
```

`greeting` 写了 `requires: ["settings"]`，因为它调了 `app.settings.register(...)`；若插件还用 `app.trpc.procedure` 或要靠 `trpc` 把它的路由服务出去，再加上 `"trpc"`。

`install` 拿到的 `app` 就是宿主用的那个对象：

- `App` 上的服务是普通字段，类型由 `ServiceMap` 给出：`app.trpc`、`app.handoff`、`app.guard`、`app.mcp`、`app.upgrades`、`app.acp`、`app.tasks` 及其余全部都是各自的服务类型；插件没装时运行期是 `undefined`，用 `app.hasService(name)` 判在不在。插件自己加的服务直接赋值（`app.greeting = service`）；要用别的插件加的服务，把参数类型收窄，例如 `install(app: App & { greeting: Greeting }): void`。把插件 id 写进 `requires` 才能保证它的服务先挂上来；`install` 里就读取某项服务时，把那项服务名写进 `needs`，`start()` 会等它挂上再装。
- `routes.push(table)` 加一张 tRPC 路由表。`hostProcedure` 已经带好令牌校验；`hostStream(schema)` 给订阅标明每一帧的 schema。宿主加载的用户插件里，`app.trpc.procedure` 就是同一个基础 procedure。
- `settings.register(entry)` 登记一格设置；`sources.register(source)` 加一个按目录发现工具、技能或 MCP 服务器的来源。
- `pipeline(stage, middleware)` 在 agent 循环的某个关口挂中间件（`toolStart`、`unknownTool`、`innerLoopStart`、`idle`……），返回字符串就用那句话拒绝这一步。`on(event, handler)` 订阅 `AppEvent`，`rows.claim("session" | "definition", cells)` 给会话行或定义行加字段。

磁盘上的插件是 `<数据根>/v2/plugins/<id>/` 目录，里面放 `plugin.json` 和入口模块：

```json
{ "entry": "index.mjs", "requires": [] }
```

入口默认导出 `install(app)`（同步或异步），或导出带 `install`（以及可选 `uninstall`）方法的对象。`app.start()` 会发现并安装它们；运行期通过 `plugins.list`、`plugins.setEnabled` 与 `plugins.reload` 管理——启用、停用、重载立刻在当前 App 上生效（停用即卸载，启用从盘上加载并安装，重载重读文件并重装；因被依赖或入口坏掉没卸成/没装上的那颗会记在 listing 的 `state` / `reason` 里）。

## 接线

`TrpcPlugin` 用 tRPC 自己的两张表（`hostRoutes` / `pluginsRoutes`）与 `app.routes` 拼出路由器，随 `app.start()` 监听并写出发现文件；绑定的地址从 `app.trpc.url` 与 `app.trpc.port` 取。路由表写的是点串键（`"session.history"`），交给 tRPC 之前按段嵌好，所以客户端那边是 `client.session.history.query(...)`，而线路上还是同一条路径。`hostApiRouter` 是那颗路由器的值，`HostRouter` 是它的类型——两者都盖 SDK 随包的全部路由表（`builtinRoutes`），客户端类型不随运行时装了哪几颗插件变；`@ai-zen/agents-sdk/server-client` 的 `connectHost(url, { token })` 交回 `{ client, socket }`——底下是 tRPC 自己的 `createWSClient`，断线重连与挂着的调用、订阅的续跑都由它管。订阅走 observer（`{ onData, onError, onComplete }`，回 `{ unsubscribe() }`）或 `for await`。失败是 `TRPCClientError`：`message` 是宿主那一句，宿主归的类、码与细节挂在 `error.data.hostCategory`、`hostCode` 与 `hostDetails` 上。自己再加带类型的路由就用 tRPC 的 `mergeRouters(hostApiRouter, 你的 router)`。`host.initialize` 是握手：协议版本、全部路由名、已装服务名与版本。

## 数据与配置

`pathsFor(dataRoot)` 把东西都摆在 `<数据根>/v2/` 下：`ai-zen.db`（SQLite）、`settings.json`、`mcp.json`、`agents/`、`skills/`、`tools/`、`plugins/`、`plugins.json`、`assets/`、`memory/memory.md`、`logs/`，以及 `run/`（`host.json`、`token`、`app.lock`、版本 pin、中继文件）。`resolveDataRoot()` 取 `AI_ZEN_DIR`，否则用 `~/.ai-zen`。设置是两层 JSONC——`<数据根>/v2/settings.json`，再到 `<项目>/.ai-zen/settings.json`；端点、模型与图片模型由出厂种子与 SQLite 合并；MCP 服务器读项目里的 `.mcp.json`、`.ai-zen/mcp.json`、`.agents/mcp.json`，以及 `<数据根>/v2/mcp.json` 和 `~/.agents/mcp.json`。

## 更多

- 设计与数据布局：[`dev-docs/TRD.md`](../../dev-docs/TRD.md)
- 产品行为：[`dev-docs/PRD.md`](../../dev-docs/PRD.md)
- 开发：[`dev-docs/DEVELOPING.md`](../../dev-docs/DEVELOPING.md)
- 许可：MIT，见 [`LICENSE`](../../LICENSE)
