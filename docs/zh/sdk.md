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
  SkillsPlugin,
  TrpcPlugin,
  pathsFor,
} from "@ai-zen/agents-sdk";

// 预装插件（十一个域加存储与字节）由 App 默认带上：起完就有会话、工作区、设置、模型目录。
const app = new App({ paths: pathsFor("./demo-data") });

app.use(new BuiltinToolsPlugin());
app.use(new SkillsPlugin());
app.use(new TrpcPlugin({ host: "127.0.0.1", port: 8790 }));

await app.start();
const { token } = app.credentials.create("demo");
console.log(token);
```

`node host.mjs` 印出一个令牌并留在这个进程里（开着的 socket 撑着它，`Ctrl+C` 结束）；想干净退场就 `await app.stop()`。

## 装配的次序

`new App({ paths, … })` 只造壳（路径、时钟、id 发生器、日志、`fetch`、版本、事件总线、`rows` / `pipelines` / `sources` / `translator`），再把**预装插件**登记上——所以 `new App({ paths })` 直接 `app.start()` 就能用：

| 档 | 插件 |
|---|---|
| 预装（`App` 默认就装，`builtinPlugins()`） | `SqliteStorePlugin`、`FileBlobsPlugin`、`SettingsPlugin`、`ConfigPlugin`、`DefinitionsPlugin`、`SearchPlugin`、`CredentialsPlugin`、`AssetPlugin`、`FormPlugin`、`ModelsPlugin`、`NoticePlugin`、`SessionPlugin`、`WorkspacePlugin` |
| 可选（显式 `app.use`） | 能力来源：`BuiltinToolsPlugin`、`SkillsPlugin`、`UserToolsPlugin`、`McpPlugin`、`AsyncTasksPlugin`、`PeerSessionsPlugin`；行为：`HandoffPlugin`、`GuardPlugin`、`AutoRefreshPlugin`、`ScanGuardPlugin`、`UnknownToolHintPlugin`、`CrashPlugin`；出口与进程：`TrpcPlugin`、`AcpPlugin`、`UpgradesPlugin`；数据根：`UserPluginsPlugin`（装上才有 `<数据根>/v2/plugins/` 的发现、加载与 `plugins.*` 路由） |
| 换存储（不预装） | `MemoryStorePlugin`、`MemoryBlobsPlugin` |

换存储就把预装的两颗拒掉，再自己 `app.use`：

```ts
const app = new App({ paths, without: ["sqlite-store", "file-blobs"] });
app.use(new MemoryStorePlugin(new MemoryStore()));
app.use(new MemoryBlobsPlugin(new MemoryBlobs()));
```

`AppDeps.without` 列的是预装插件的 id；这些插件不会被登记，同名 id 也不占位。

`App` 依赖的参数（`AppDeps`）都可以不给：`seed` 缺省是 `factoryDocuments()`（出厂那份端点、模型、默认助手、MCP 清单），`clock` / `ids` / `log` / `fetch` 缺省用真实实现，`versions` 缺省是 `{ host: "unknown", sdk, core }`，`launcher` 缺省 `false`。`log` 有三档 `info` / `warn` / `error`（都写 stderr，启动播报走 `info`），每条日志的前缀是方括号式的 `[component]`；需要新 id 的地方走 `app.ids.next()`。

`app.start()` 依次做这些事：

1. 抢 `app.lock`（一个数据根只能有一台 App）；
2. `bootstrapDataRoot`：建目录，把默认助手定义与用户级 `mcp.json` 播下去（已有就同步或留着）；
3. 按 `requires` 与登记顺序安装已登记的插件（预装在前，每个 `install` 里连挂带起）；插件在 `needs` 里写明 `install` 要用的服务，那些服务还没装上就先搁着，每当又装上一颗再试一遍；
4. 两条启动通知（配置已归档 / 数据库已归档）等插件的 `notices` 就位之后再推。

`app.start()` 不扫描 `<数据根>/v2/plugins/`：那件事归可选插件 `UserPluginsPlugin`（id `user-plugins`），它 `install` 里扫目录、装用户插件、推 `plugins.*` 三张路由；不装它就一行都不扫，`app.plugins` 是 `undefined`。

`app.stop()` 相反：关掉所有活着的会话（没装 `SessionPlugin` 就跳过），按安装的逆序调每个插件的 `uninstall`，放锁。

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

`install` 里起 `TrpcServe`：先（回环地址时）经 `app.credentials` 把本机令牌写进 `run/token`，再起 WebSocket 监听，把自己的地址写进 `run/host.json`，并把这条日志打进 `logs`。"先令牌后端口"这个顺序是为了写不出令牌就不占端口。`TrpcPlugin` 写了 `requires: ["credentials"]`：令牌闸与本机令牌都归 `credentials` 插件，没登记它 `start()` 就不装 `trpc`。

- 路由表按每条连接重建：tRPC 自己的那张表（`hostRoutesOf(app)` 带的 `hostRoutes`）加 `app.routes`（各插件在 `install` 里推的域路由，`pluginsRoutes` 由 `UserPluginsPlugin` 推），所以运行期装上来的用户插件只要往 `app.routes` 推了表，下一次连接就有。
- 连上来的客户端在握手时带 `token`，每一条 `hostProcedure` 都过令牌闸：没有令牌、令牌不是本机的、或者已被撤销，都回 `unauthorized`。
- 起完之后 `app.trpc.url` 与 `app.trpc.port` 给出实际绑定的地址与端口；`app.trpc.procedure` 就是宿主自己用的那个 `hostProcedure`。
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

失败就是 tRPC 的 `TRPCClientError`：`message` 是宿主给的那句话，宿主归的类与码挂在 `error.data.hostCategory` / `error.data.hostCode` 上，细节点在 `hostDetails` 上。断线重连、挂着的调用与订阅的续跑都由 tRPC `createWSClient` 自己管，SDK 不再包一层。`./server-client` 把 `TRPCClientError`、`isTRPCClientError`、`getUntypedClient` 与类型 `TRPCClient` / `TRPCWebSocketClient` 从 SDK 自己那份 `@trpc/client` 上转了出来：认类（`instanceof`）与拆无类型客户端认的是模块实例，装出两份时要认 SDK 自己这一份。

每条路由的回话形状按同一套规则：读多条回 `{ <资源复数>: [...] }`（`session.list` 的 `sessions`、`workspace.list` 的 `workspaces`、`search.messages` 的 `messages`），读单条与变更一个资源回 `{ <单数>: row }`（`session.continue` / `session.gates` 的 `session`、`workspace.ensure` 的 `workspace`、`form.answer` 的 `form`），本来就有明确具名字段的复合对象照旧（`session.open` 的 `{ session, messages, inbox }`、`workspace.files` 的 `{ state, files }`）；没有裸数组，也没有裸的行或裸的视图。

## 导出面

以 `@ai-zen/agents-sdk` 根入口为准，常用的这些：

| 组 | 导出 |
|---|---|
| App 与装配 | `App`（类型 `AppDeps`、`Paths`、`Versions`、`ServiceMap`、`ServiceName`）、`builtinPlugins`、`SERVICE_NAMES`、`pathsFor`、`resolveDataRoot`、`factoryDocuments`、`SDK_VERSION`、`coreIds`、`systemClock`、`stderrLog`、`globalFetch` |
| 插件类 | `SqliteStorePlugin`、`MemoryStorePlugin`、`FileBlobsPlugin`、`MemoryBlobsPlugin`、`SettingsPlugin`、`ConfigPlugin`、`DefinitionsPlugin`、`SearchPlugin`、`CredentialsPlugin`、`AssetPlugin`、`FormPlugin`、`ModelsPlugin`、`NoticePlugin`、`SessionPlugin`、`WorkspacePlugin`、`BuiltinToolsPlugin`、`AsyncTasksPlugin`、`UserToolsPlugin`、`SkillsPlugin`、`McpPlugin`、`PeerSessionsPlugin`、`HandoffPlugin`、`GuardPlugin`、`AutoRefreshPlugin`、`ScanGuardPlugin`、`UnknownToolHintPlugin`、`CrashPlugin`、`AcpPlugin`、`TrpcPlugin`、`UpgradesPlugin`、`UserPluginsPlugin`；类型 `Plugin` |
| 存储实现 | `SqliteStore`、`MemoryStore`、`FileBlobs`、`MemoryBlobs` |
| 域服务 | `Sessions`、`Session`、`Workspaces`、`Workspace`、`Definitions`、`Models`、`Config`、`Settings`、`Assets`、`Notices`、`Forms`、`Translations`、`Mcp`、`McpConfig`、`McpConnections`、`Handoff`、`AsyncTasks`、`Search`、`Credentials`（除 `Translations` 留在壳里，其余都归插件） |
| 行与结果 | `Rows`、`foldRowCells`、`Pipelines`、`Sources`、`assemble`、`Events`、`sessionRowSchema`、`sessionViewSchema`、`sessionUpdateFrameSchema`、`sessionWatchFrameSchema`、`workspaceRowSchema`、`assetRowSchema`、`formRequestSchema`、`formAnswerSchema`、`settingRowSchema`、`endpointRowSchema`、`modelRowSchema`、`imageModelRowSchema` |
| 模型 | `resolveModel`、`modelById`、`ChatCompletionsModel`、`familyNames`、`mergedEndpoints`、`mergedModels`、`mergedImageModels` |
| 连接面（服务端） | `TrpcServe`（类型 `TrpcServeDeps`）、`TrpcPlugin`、`LOOPBACK_ADDRESS`、`hostProcedure`、`hostStream`、`borrowedSchema`、`createHostApiRouter`、`hostRoutesOf`、`routeNames`、`builtinRoutes`、各域的路由表（`sessionRoutes`、`workspaceRoutes`、`settingsRoutes`、`modelsRoutes`、`definitionRoutes`、`pluginsRoutes`、`hostRoutes`、`assetRoutes`、`noticeRoutes`、`formRoutes`、`searchRoutes`、`oneShotRoutes`、`acpRoutes`、`mcpRoutes`、`handoffRoutes`、`guardRoutes`、`upgradesRoutes`） |
| 连接面（客户端） | 根入口：`hostApiRouter`、类型 `HostRouter`；`./server-client` 有 `connectHost`、`ensureHost`、`hostApiRouter`、`readHostFile`、`isProcessAlive`、`localToken`，转出 tRPC 的 `TRPCClientError`、`isTRPCClientError`、`getUntypedClient`，以及类型 `HostRouter`、`TRPCClient`、`TRPCWebSocketClient`、`EnsureHostOptions`、`HostAt`、`HostLaunchStage`、`HostFileInfo` |
| 宿主文件与令牌 | `writeHostFile`、`readHostFile`、`clearHostFile`、`isProcessAlive`、`ensureLocalToken`、`localToken`、`Credentials` |
| 升级与错误 | `readVersionPin`、`writeVersionPin`、`clearVersionPin`、`HostError`、`internalError`、`HOST_ERROR_CODES` |
| 阈值与常量 | `DEFAULT_HANDOFF_LINE`、`DEFAULT_GUARD_LINE`、`thresholdsOf`、`hardLineOf`、`autoHandoffHooks`、`handoffCellsOf`、`DENY_ALL`、`dimensionSchema`、`verdictOf`、`MCP_LAYERS`、`MCP_WRITABLE_LAYERS`、`LOAD_MCP_TOOL`、`CALL_MCP_TOOL`、`READ_MCP_RESOURCE_TOOL`、`CREATE_SESSION_TOOL`、`POST_MESSAGE_TOOL`、`READ_SESSION_STATUS_TOOL`、`WAKE_SESSION_TOOL` |

`HostRouter` 是 SDK 随包全部路由（`builtinRoutes`：十一个域加 `hostRoutes`、`pluginsRoutes`、`oneShotRoutes`、`acpRoutes`、`handoffRoutes`、`guardRoutes`、`mcpRoutes`、`searchRoutes`、`upgradesRoutes`）的类型，`hostApiRouter` 是同一份的静态值，`createHostApiRouter()` 的默认参也是它：`createTRPCClient<HostRouter>({ links: [wsLink({ client: socket })] })` 推得出嵌套代理。（`trpcRoutes` 只剩 `hostRoutes` 一张；`pluginsRoutes` 不再铜在里面，装上 `UserPluginsPlugin` 才进 `app.routes`，在 `builtinRoutes` 里照旧有。）自己再加带类型的路由就用 tRPC 自己的 `mergeRouters(hostApiRouter, 你的 router)`，拿它的类型当 `HostRouter` 用；运行期那一边把表推给 `app.routes` 就过线可调。`host.initialize` 的应答里 `procedures` 就是 `routeNames(hostRoutesOf(app))` —— 表里有什么名字，客户端就看得见什么名字。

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

把存储与字节换成内存那一对插件，就没有文件、没有库、没有端口：

```ts
const app = new App({ paths, seed, without: ["sqlite-store", "file-blobs"] });
app.use(new MemoryStorePlugin(new MemoryStore()));
app.use(new MemoryBlobsPlugin(new MemoryBlobs()));
```

其余预装的域服务都在（`app.sessions`、`app.workspaces`、`app.settings`、`app.config` …）；`app.credentials` 也在其中，`app.credentials.create(note)` 造一条令牌。用 `without` 把某颗预装插件落下之后，那个服务字段就是 `undefined`（`app.hasService("credentials")` 为 `false`）；要在同一台 App 上装回来就 `app.install(new CredentialsPlugin())`，或者另组装一台在 `start()` 之前 `app.use(new CredentialsPlugin())` 的宿主。`new App({ paths, seed })` 里的 `seed` 也可以自己传一份（缺省是 `factoryDocuments()`），改了端点、模型或默认值之后拿它起测试用的 App 很顺手。
