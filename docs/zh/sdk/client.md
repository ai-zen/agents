# 客户端与扩展

本页说明如何通过 SDK 连接宿主、SDK 的导出内容、如何添加自定义路由，以及如何使用 SDK 编写测试。

## 作为客户端连接

`@ai-zen/agents-sdk/server-client` 只封装 tRPC 未覆盖的本机功能（启动宿主、读取发现文件、令牌）：`connectHost(url, { token })` 返回的 `client` 即 tRPC 的 `TRPCClient<HostRouter>`，`socket` 是其底层的 `TRPCWebSocketClient`。路由按段嵌套，每条过程只挂载对应的动词：

```ts
import { connectHost } from "@ai-zen/agents-sdk/server-client";

const { client, socket } = await connectHost("ws://127.0.0.1:8790", { token });

const hello = await client.host.initialize.query();
console.log(hello.procedures.includes("plugins.list"));
console.log((await client.plugins.list.query()).plugins.map((one) => one.id));

await socket.close();
```

订阅使用 tRPC 的 observer 与 `for await` 两种写法（无参数流传入 `undefined`，对应路由的入参为 `z.void()`）：

```ts
// observer：返回 { unsubscribe() }
const subscription = client.session.update.subscribe(
  { sessionId },
  {
    onData: (frame) => console.log(frame.sessionId, frame.update.sessionUpdate),
    onError: (error) => console.log("stream failed", error),
    onComplete: () => console.log("stream ended"),
  },
);
subscription.unsubscribe();

// for await：break 或 return() 即停止
for await (const frame of client.session.update.subscribe({ sessionId })) {
  console.log(frame.sessionId, frame.update.sessionUpdate);
}
```

失败时抛出 tRPC 的 `TRPCClientError`：`message` 为宿主提供的信息，宿主分类与错误码位于 `error.data.hostCategory` / `error.data.hostCode`，详细信息位于 `hostDetails`。断线重连、挂起调用与订阅续跑均由 tRPC 的 `createWSClient` 负责，SDK 不再额外封装。`./server-client` 转出了 SDK 自身依赖的 `@trpc/client` 中的 `TRPCClientError`、`isTRPCClientError`、`getUntypedClient` 以及类型 `TRPCClient` / `TRPCWebSocketClient`：`instanceof` 判断与无类型客户端拆包均依赖模块实例，若安装了两份 `@trpc/client`，请使用 SDK 转出的模块。

各路由的返回结构遵循统一规则：读取多条返回 `{ <资源复数>: [...] }`（如 `session.list` 的 `sessions`、`workspace.list` 的 `workspaces`、`search.messages` 的 `messages`）；读取单条或变更单个资源返回 `{ <单数>: row }`（如 `session.continue` / `session.gates` 的 `session`、`workspace.ensure` 的 `workspace`、`form.answer` 的 `form`）；本身具有明确命名字段的复合对象保持不变（如 `session.open` 的 `{ session, messages, inbox }`、`workspace.files` 的 `{ state, files }`）。不存在裸数组，也不存在裸记录或裸视图。

## 导出内容

以 `@ai-zen/agents-sdk` 根入口为准，常用导出如下：

| 组 | 导出 |
|---|---|
| App 与装配 | `App`（类型 `AppDeps`、`Paths`、`Versions`、`ServiceMap`、`ServiceName`）、`builtinPlugins`、`SERVICE_NAMES`、`pathsFor`、`resolveDataRoot`、`factoryDocuments`、`SDK_VERSION`、`coreIds`、`systemClock`、`stderrLog`、`globalFetch` |
| 插件类 | `SqliteStorePlugin`、`MemoryStorePlugin`、`FileBlobsPlugin`、`MemoryBlobsPlugin`、`SettingsPlugin`、`ConfigPlugin`、`DefinitionsPlugin`、`SearchPlugin`、`CredentialsPlugin`、`AssetPlugin`、`FormPlugin`、`ModelsPlugin`、`NoticePlugin`、`SessionPlugin`、`WorkspacePlugin`、`BuiltinToolsPlugin`、`AsyncTasksPlugin`、`UserToolsPlugin`、`SkillsPlugin`、`McpPlugin`、`PeerSessionsPlugin`、`HandoffPlugin`、`GuardPlugin`、`AutoRefreshPlugin`、`ScanGuardPlugin`、`UnknownToolHintPlugin`、`CrashPlugin`、`AcpPlugin`、`TrpcPlugin`、`UpgradesPlugin`、`UserPluginsPlugin`；类型 `Plugin` |
| 存储实现 | `SqliteStore`、`MemoryStore`、`FileBlobs`、`MemoryBlobs` |
| 域服务 | `Sessions`、`Session`、`Workspaces`、`Workspace`、`Definitions`、`Models`、`Config`、`Settings`、`Assets`、`Notices`、`Forms`、`Translations`、`Mcp`、`McpConfig`、`McpConnections`、`Handoff`、`AsyncTasks`、`Search`、`Credentials`（除 `Translations` 保留在基础结构中外，其余均归属插件） |
| 记录与结果 | `Rows`、`foldRowCells`、`Pipelines`、`Sources`、`assemble`、`Events`、`sessionRowSchema`、`sessionViewSchema`、`sessionUpdateFrameSchema`、`sessionWatchFrameSchema`、`workspaceRowSchema`、`assetRowSchema`、`formRequestSchema`、`formAnswerSchema`、`settingRowSchema`、`endpointRowSchema`、`modelRowSchema`、`imageModelRowSchema` |
| 模型 | `resolveModel`、`modelById`、`ChatCompletionsModel`、`familyNames`、`mergedEndpoints`、`mergedModels`、`mergedImageModels` |
| 连接接口（服务端） | `TrpcServe`（类型 `TrpcServeDeps`）、`TrpcPlugin`、`LOOPBACK_ADDRESS`、`hostProcedure`、`hostStream`、`borrowedSchema`、`createHostApiRouter`、`hostRoutesOf`、`routeNames`、`builtinRoutes`、各域路由表（`sessionRoutes`、`workspaceRoutes`、`settingsRoutes`、`modelsRoutes`、`definitionRoutes`、`pluginsRoutes`、`hostRoutes`、`assetRoutes`、`noticeRoutes`、`formRoutes`、`searchRoutes`、`oneShotRoutes`、`acpRoutes`、`mcpRoutes`、`handoffRoutes`、`guardRoutes`、`upgradesRoutes`） |
| 连接接口（客户端） | 根入口：`hostApiRouter`、类型 `HostRouter`；`./server-client`：`connectHost`、`ensureHost`、`hostApiRouter`、`readHostFile`、`isProcessAlive`、`localToken`，以及转出的 `TRPCClientError`、`isTRPCClientError`、`getUntypedClient` 与类型 `HostRouter`、`TRPCClient`、`TRPCWebSocketClient`、`EnsureHostOptions`、`HostAt`、`HostLaunchStage`、`HostFileInfo` |
| 宿主文件与令牌 | `writeHostFile`、`readHostFile`、`clearHostFile`、`isProcessAlive`、`ensureLocalToken`、`localToken`、`Credentials` |
| 升级与错误 | `readVersionPin`、`writeVersionPin`、`clearVersionPin`、`HostError`、`internalError`、`HOST_ERROR_CODES` |
| 阈值与常量 | `DEFAULT_HANDOFF_LINE`、`DEFAULT_GUARD_LINE`、`thresholdsOf`、`hardLineOf`、`autoHandoffHooks`、`handoffCellsOf`、`DENY_ALL`、`dimensionSchema`、`verdictOf`、`MCP_LAYERS`、`MCP_WRITABLE_LAYERS`、`LOAD_MCP_TOOL`、`CALL_MCP_TOOL`、`READ_MCP_RESOURCE_TOOL`、`CREATE_SESSION_TOOL`、`POST_MESSAGE_TOOL`、`READ_SESSION_STATUS_TOOL`、`WAKE_SESSION_TOOL` |

`HostRouter` 是 SDK 随包提供的全部路由（`builtinRoutes`：各域路由以及 `hostRoutes`、`pluginsRoutes`、`oneShotRoutes`、`acpRoutes`、`handoffRoutes`、`guardRoutes`、`mcpRoutes`、`searchRoutes`、`upgradesRoutes`）的类型，`hostApiRouter` 是同一份路由的静态值，`createHostApiRouter()` 的默认参数也是它，因此 `createTRPCClient<HostRouter>({ links: [wsLink({ client: socket })] })` 可以推导出嵌套代理类型。（`trpcRoutes` 目前只保留 `hostRoutes` 一张路由表；`pluginsRoutes` 不再内置于其中，安装 `UserPluginsPlugin` 后才进入 `app.routes`，但仍包含在 `builtinRoutes` 中。）如需自行添加带类型的路由，请使用 tRPC 的 `mergeRouters(hostApiRouter, 您的 router)`，并将其类型作为 `HostRouter` 使用；运行期只需将路由表推送到 `app.routes` 即可通过连接调用。`host.initialize` 应答中的 `procedures` 即 `routeNames(hostRoutesOf(app))`——路由表中有哪些名称，客户端就能看到哪些名称。

## 添加自定义路由

`hostProcedure` 已是带令牌校验与统一错误格式的过程基座：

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

插件编写方法、`requires` 与类型约束、磁盘上的用户插件格式，请参阅[插件](../plugins/index.md)与[用户插件](../plugins/user-plugins.md)。

## 使用 SDK 测试

将存储与字节插件替换为内存实现，即可做到无文件、无数据库、无端口：

```ts
const app = new App({ paths, seed, without: ["sqlite-store", "file-blobs"] });
app.use(new MemoryStorePlugin(new MemoryStore()));
app.use(new MemoryBlobsPlugin(new MemoryBlobs()));
```

其余预装域服务均可用（`app.sessions`、`app.workspaces`、`app.settings`、`app.config` 等）；`app.credentials` 也在其中，可通过 `app.credentials.create(note)` 创建令牌。使用 `without` 排除某个预装插件后，对应服务字段为 `undefined`（`app.hasService("credentials")` 为 `false`）；如需在同一 App 上重新安装，可调用 `app.install(new CredentialsPlugin())`，或在 `start()` 之前另行登记 `app.use(new CredentialsPlugin())`。`new App({ paths, seed })` 的 `seed` 也可自行提供（默认是 `factoryDocuments()`），在修改端点、模型或默认值后用于启动测试 App。
