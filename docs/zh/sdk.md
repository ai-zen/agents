# SDK

`@ai-zen/agents-sdk` 是宿主那一侧的全部业务：域服务、插件、连接面。`agents-host` 就是用它装出来的一个可执行文件，你也可以用它装自己的东西 —— 一个脚本、一个测试、一台没有命令行的宿主。

```bash
npm i @ai-zen/agents-sdk
```

包是 ESM、跑在 Node.js 上；`@ai-zen/agents-core` 是它的依赖，一起装上。

## 一个文件里的宿主

```ts
import {
  App,
  BuiltinToolsPlugin,
  ConfigPlugin,
  CredentialsPlugin,
  DefinitionsPlugin,
  FileBlobsPlugin,
  SettingsPlugin,
  SkillsPlugin,
  SqliteStorePlugin,
  TrpcPlugin,
  pathsFor,
} from "@ai-zen/agents-sdk";

const app = new App({ paths: pathsFor("./demo-data") });

app.use(new SqliteStorePlugin());
app.use(new FileBlobsPlugin());
app.use(new SettingsPlugin());
app.use(new ConfigPlugin());
app.use(new DefinitionsPlugin());
app.use(new CredentialsPlugin());
app.use(new BuiltinToolsPlugin());
app.use(new SkillsPlugin());
app.use(new TrpcPlugin({ host: "127.0.0.1", port: 8790 }));

await app.start();
const { token } = app.credentials.create("demo");
console.log(token);
```

`node host.mjs` 印出一个令牌并留在这个进程里（开着的 socket 撑着它，`Ctrl+C` 结束）；想干净退场就 `await app.stop()`。

## 装配的次序

`new App({ paths, … })` 只造壳：路径、时钟、id 发生器、日志、`fetch`、版本、事件总线、域服务、以及那些空的插件字段。它**不装任何插件**，于是也不自带存储、设置或目录。你的代码按这个顺序把东西放上去：

| 层 | 插件 |
|---|---|
| 存储 | `SqliteStorePlugin`（落库）或 `MemoryStorePlugin`（内存） |
| 字节 | `FileBlobsPlugin`（落盘）或 `MemoryBlobsPlugin`（内存） |
| 设置与目录 | `SettingsPlugin`、`ConfigPlugin`、`DefinitionsPlugin` |
| 搜索与令牌 | `SearchPlugin`（`search.*` 路由）、`CredentialsPlugin`（令牌闸与 `run/token` 靠它，`TrpcPlugin` 依赖它） |
| 能力来源 | `BuiltinToolsPlugin`、`SkillsPlugin`、`UserToolsPlugin`、`McpPlugin`、`AsyncTasksPlugin`、`PeerSessionsPlugin` |
| 行为 | `HandoffPlugin`、`GuardPlugin`、`AutoRefreshPlugin`、`ScanGuardPlugin`、`UnknownToolHintPlugin`、`CrashPlugin` |
| 出口与进程 | `TrpcPlugin`、`AcpPlugin`、`UpgradesPlugin` |

`App` 依赖的参数（`AppDeps`）都可以不给：`seed` 缺省是 `factoryDocuments()`（出厂那份端点、模型、默认助手、MCP 清单），`clock` / `ids` / `log` / `fetch` 缺省用真实实现，`versions` 缺省是 `{ host: "unknown", sdk, core }`，`launcher` 缺省 `false`。`log` 有三档 `info` / `warn` / `error`（都写 stderr，启动播报走 `info`），每条日志的前缀是方括号式的 `[component]`；需要新 id 的地方走 `app.ids.next()`。

`app.start()` 依次做这些事：

1. 抢 `app.lock`（一个数据根只能有一台 App）；
2. `bootstrapDataRoot`：建目录，把默认助手定义与用户级 `mcp.json` 播下去（已有就同步或留着）；
3. 按 `requires` 顺序安装已登记的插件（每个 `install` 里连挂带起）；
4. 扫 `<数据根>/v2/plugins/`，装上用户插件。

`app.stop()` 相反：关掉所有活着的会话，按安装的逆序调每个插件的 `uninstall`，放锁。

## 路径

`pathsFor(dataRoot)` 摆出 `<数据根>/v2/` 下的每一格，`resolveDataRoot()` 按 `AI_ZEN_DIR` → `~/.ai-zen` 决定数据根。`Paths` 的字段：`dataRoot`、`generationDir`、`databaseFile`、`blobDir`、`settingsFile`、`memoryFile`、`pluginsDir`、`pluginsFile`、`agentsDir`、`homeDir`、`logs`、`hostFile`、`tokenFile`、`appLockFile`、`versionPinFile`、`relayIdFile`、`relayKeyFile`。

## 开一扇门：`TrpcPlugin`

```ts
new TrpcPlugin({
  host: "127.0.0.1",          // 监听地址
  port: 8790,                  // 0 让系统挑
  relay: undefined,            // 可选：中继拨号器
  requestShutdown: () => {},   // 可选：接上 host.shutdown 与升级退出
});
```

`install` 里起 `TrpcServe`：先（回环地址时）经 `serviceOf(app, "credentials")` 把本机令牌写进 `run/token`，再起 WebSocket 监听，把自己的地址写进 `run/host.json`，并把这条日志打进 `logs`。"先令牌后端口"这个顺序是为了写不出令牌就不占端口。`TrpcPlugin` 写了 `requires: ["credentials"]`：令牌闸与本机令牌都归 `credentials` 插件，没登记它 `start()` 就不装 `trpc`。

- 路由表按每条连接重建：`builtinRoutes` 加 `app.routes`，所以运行期装上来的用户插件只要往 `app.routes` 推了表，下一次连接就有。
- 连上来的客户端在握手时带 `token`，每一条 `hostProcedure` 都过令牌闸：没有令牌、令牌不是本机的、或者已被撤销，都回 `unauthorized`。
- 起完之后 `app.trpc?.url` 与 `app.trpc?.port` 给出实际绑定的地址与端口；`app.trpc?.procedure` 就是宿主自己用的那个 `hostProcedure`。
- 不传 `requestShutdown` 时，`host.shutdown` 与 `host.upgrade` 的退出那一步会回 `lifecycle-missing`（这种 App 的生死由召唤它的人管）。

不装 `TrpcPlugin` 也能用 SDK 做很多事 —— `app.sessions`、`app.workspaces`、`app.settings` 都是本进程里的对象，只是没有对外的门。

## 作为客户端连上去

`@ai-zen/agents-sdk/server-client` 只包 tRPC 自己不管的那几件本机活（拉起宿主、读发现文件、令牌）：`connectHost(url, { token })` 交回的 `client` 就是 tRPC 自己的 `TRPCClient<HostRouter>`，`socket` 是它底下的 `TRPCWebSocketClient`。路由按段嵌套，每条过程只挂它那一个动词：

```ts
import { connectHost } from "@ai-zen/agents-sdk/server-client";

const { client, socket } = await connectHost("ws://127.0.0.1:8790", { token });

const hello = await client.host.initialize.query();
console.log(hello.procedures.includes("plugins.list"));
console.log((await client.plugins.list.query()).plugins.map((one) => one.id));

await socket.close();
```

订阅是 tRPC 自己的两种写法（无入参的流给 `undefined`，那条路由的入参是 `z.void()`）：

```ts
// observer：拿回 { unsubscribe() }
const subscription = client.session.update.subscribe(
  { sessionId },
  {
    onData: (frame) => console.log(frame.sessionId, frame.update.sessionUpdate),
    onError: (error) => console.log("stream failed", error),
    onComplete: () => console.log("stream ended"),
  },
);
subscription.unsubscribe();

// for await：break / return() 就停
for await (const frame of client.session.update.subscribe({ sessionId })) {
  console.log(frame.sessionId, frame.update.sessionUpdate);
}
```

失败就是 tRPC 的 `TRPCClientError`：`message` 是宿主那一句，宿主归的类与码挂在 `error.data.hostCategory` / `error.data.hostCode` 上，细节点在 `hostDetails` 上。断线重连、挂着的调用与订阅的续跑都由 tRPC `createWSClient` 自己管，SDK 不再包一层。`./server-client` 把 `TRPCClientError`、`isTRPCClientError`、`getUntypedClient` 与类型 `TRPCClient` / `TRPCWebSocketClient` 从 SDK 自己那份 `@trpc/client` 上转了出来：认类（`instanceof`）与拆无类型客户端认的是模块实例，装出两份时要认这一份。

每条路由的回话形状按同一套规则：读多条回 `{ <资源复数>: [...] }`（`session.list` 的 `sessions`、`workspace.list` 的 `workspaces`、`search.messages` 的 `messages`），读单条与变更一个资源回 `{ <单数>: row }`（`session.continue` / `session.gates` 的 `session`、`workspace.ensure` 的 `workspace`、`form.answer` 的 `form`），本来就有明确具名字段的复合对象照旧（`session.open` 的 `{ session, messages, inbox }`、`workspace.files` 的 `{ state, files }`）；没有裸数组，也没有裸的行或裸的视图。

## 导出面

以 `@ai-zen/agents-sdk` 根入口为准，常用的这些：

| 组 | 导出 |
|---|---|
| App 与装配 | `App`（类型 `AppDeps`、`Paths`、`Versions`）、`serviceOf`、`pathsFor`、`resolveDataRoot`、`factoryDocuments`、`SDK_VERSION`、`coreIds`、`systemClock`、`stderrLog`、`globalFetch` |
| 插件类 | `SqliteStorePlugin`、`MemoryStorePlugin`、`FileBlobsPlugin`、`MemoryBlobsPlugin`、`SettingsPlugin`、`ConfigPlugin`、`DefinitionsPlugin`、`SearchPlugin`、`CredentialsPlugin`、`BuiltinToolsPlugin`、`AsyncTasksPlugin`、`UserToolsPlugin`、`SkillsPlugin`、`McpPlugin`、`PeerSessionsPlugin`、`HandoffPlugin`、`GuardPlugin`、`AutoRefreshPlugin`、`ScanGuardPlugin`、`UnknownToolHintPlugin`、`CrashPlugin`、`AcpPlugin`、`TrpcPlugin`、`UpgradesPlugin`；类型 `Plugin` |
| 存储实现 | `SqliteStore`、`MemoryStore`、`FileBlobs`、`MemoryBlobs` |
| 域服务 | `Sessions`、`Session`、`Workspaces`、`Workspace`、`Definitions`、`Models`、`Config`、`Settings`、`Assets`、`Notices`、`Forms`、`Translations`、`Mcp`、`McpConfig`、`McpConnections`、`Handoff`、`AsyncTasks`（`Search`、`Credentials` 是插件服务，见上一行） |
| 行与结果 | `Rows`、`foldRowCells`、`Pipelines`、`Sources`、`assemble`、`Events`、`sessionRowSchema`、`sessionViewSchema`、`sessionUpdateFrameSchema`、`sessionWatchFrameSchema`、`workspaceRowSchema`、`assetRowSchema`、`formRequestSchema`、`formAnswerSchema`、`settingRowSchema`、`endpointRowSchema`、`modelRowSchema`、`imageModelRowSchema` |
| 模型 | `resolveModel`、`modelById`、`ChatCompletionsModel`、`familyNames`、`mergedEndpoints`、`mergedModels`、`mergedImageModels` |
| 连接面（服务端） | `TrpcServe`（类型 `TrpcServeDeps`）、`TrpcPlugin`、`LOOPBACK_ADDRESS`、`hostProcedure`、`hostStream`、`borrowedSchema`、`createHostApiRouter`、`hostRoutesOf`、`routeNames`、`builtinRoutes`、各域的路由表（`sessionRoutes`、`workspaceRoutes`、`settingsRoutes`、`modelsRoutes`、`definitionRoutes`、`pluginsRoutes`、`hostRoutes`、`assetRoutes`、`noticeRoutes`、`formRoutes`、`searchRoutes`、`oneShotRoutes`、`acpRoutes`、`mcpRoutes`、`handoffRoutes`、`guardRoutes`、`upgradesRoutes`） |
| 连接面（客户端） | 根入口：`hostApiRouter`、类型 `HostRouter`；`./server-client` 有 `connectHost`、`ensureHost`、`hostApiRouter`、`readHostFile`、`isProcessAlive`、`localToken`，转出 tRPC 的 `TRPCClientError`、`isTRPCClientError`、`getUntypedClient`，以及类型 `HostRouter`、`TRPCClient`、`TRPCWebSocketClient`、`EnsureHostOptions`、`HostAt`、`HostLaunchStage`、`HostFileInfo` |
| 宿主文件与令牌 | `writeHostFile`、`readHostFile`、`clearHostFile`、`isProcessAlive`、`ensureLocalToken`、`localToken`、`Credentials` |
| 升级与错误 | `readVersionPin`、`writeVersionPin`、`clearVersionPin`、`HostError`、`internalError`、`HOST_ERROR_CODES` |
| 阈值与常量 | `DEFAULT_HANDOFF_LINE`、`DEFAULT_GUARD_LINE`、`thresholdsOf`、`hardLineOf`、`autoHandoffHooks`、`handoffCellsOf`、`DENY_ALL`、`dimensionSchema`、`verdictOf`、`MCP_LAYERS`、`MCP_WRITABLE_LAYERS`、`LOAD_MCP_TOOL`、`CALL_MCP_TOOL`、`READ_MCP_RESOURCE_TOOL`、`CREATE_SESSION_TOOL`、`POST_MESSAGE_TOOL`、`READ_SESSION_STATUS_TOOL`、`WAKE_SESSION_TOOL` |

`HostRouter` 是内置全部路由（`builtinRoutes` 加 `handoffRoutes`、`guardRoutes`、`mcpRoutes`、`searchRoutes`、`upgradesRoutes`）的类型，`hostApiRouter` 是同一份的静态值：`createTRPCClient<HostRouter>({ links: [wsLink({ client: socket })] })` 推得出嵌套代理。自己再加带类型的路由就用 tRPC 自己的 `mergeRouters(hostApiRouter, 你的 router)`，拿它的类型当 `HostRouter` 用；运行期那一边把表推给 `app.routes` 就过线可调。`host.initialize` 的应答里 `procedures` 就是 `routeNames(hostRoutesOf(app))` —— 表里有什么名字，客户端就看得见什么名字。

## 加自己的路由与插件

`hostProcedure` 已经是带令牌闸与统一错误形的过程基座：

```ts
import { z } from "zod";
import { hostProcedure } from "@ai-zen/agents-sdk";

const routes = {
  "hello.say": hostProcedure
    .input(z.object({ name: z.string() }))
    .output(z.object({ text: z.string() }))
    .query(({ input }) => ({ text: `hi ${input.name}` })),
};
```

插件怎么写、`requires` 与类型怎么约束、盘上的用户插件长什么样，见[插件](plugins.md)。

## 用 SDK 测自己的东西

把存储与字节换成内存那对，就没有文件、没有库、没有端口：

```ts
app.use(new MemoryStorePlugin());
app.use(new MemoryBlobsPlugin());
```

`app.sessions`、`app.workspaces` 照样能用；`app.credentials` 要装 `CredentialsPlugin` 才有（`app.use(new CredentialsPlugin())`），装上之后 `app.credentials.create(note)` 造一条令牌。`new App({ paths, seed })` 里的 `seed` 也可以自己传一份（缺省是 `factoryDocuments()`），改了端点、模型或默认值之后拿它起测试用的 App 很顺手。
