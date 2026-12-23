# SDK

`@ai-zen/agents-sdk` 提供宿主侧的全部业务能力：域服务、插件与连接接口。`agents-host` 即是使用该 SDK 装配出的可执行程序，您也可以用它在自有项目中装配脚本、测试或没有命令行的宿主。

```bash
npm i @ai-zen/agents-sdk
```

该包为 ESM，运行于 Node.js；`@ai-zen/agents-core` 是其依赖，会一并安装。

本页说明嵌入宿主的基本方式；客户端连接、导出内容与测试请参阅[客户端与扩展](client.md)，插件编写请参阅[插件](../plugins/index.md)。

## 最小示例：一个文件中的宿主

```ts
import {
  App,
  BuiltinToolsPlugin,
  SkillsPlugin,
  TrpcPlugin,
  pathsFor,
} from "@ai-zen/agents-sdk";

// 预装插件（各域插件以及存储与字节插件）由 App 默认提供：启动后即有会话、工作区、设置与模型目录。
const app = new App({ paths: pathsFor("./demo-data") });

app.use(new BuiltinToolsPlugin());
app.use(new SkillsPlugin());
app.use(new TrpcPlugin({ host: "127.0.0.1", port: 8790 }));

await app.start();
const { token } = app.credentials.create("demo");
console.log(token);
```

执行 `node host.mjs` 会输出一个令牌并保持进程运行（打开的 socket 维持进程存活，`Ctrl+C` 可结束）；如需正常停止，请调用 `await app.stop()`。

## 装配顺序

`new App({ paths, … })` 仅创建基础结构（路径、时钟、id 生成器、日志、`fetch`、版本、事件总线、`rows` / `pipelines` / `sources` / `translator`），并登记**预装插件**，因此 `new App({ paths })` 直接 `app.start()` 即可使用：

| 分类 | 插件 |
|---|---|
| 预装（`App` 默认安装，`builtinPlugins()`） | `SqliteStorePlugin`、`FileBlobsPlugin`、`SettingsPlugin`、`ConfigPlugin`、`DefinitionsPlugin`、`SearchPlugin`、`CredentialsPlugin`、`AssetPlugin`、`FormPlugin`、`ModelsPlugin`、`NoticePlugin`、`SessionPlugin`、`WorkspacePlugin` |
| 可选（需显式 `app.use`） | 能力来源：`BuiltinToolsPlugin`、`SkillsPlugin`、`UserToolsPlugin`、`McpPlugin`、`AsyncTasksPlugin`、`PeerSessionsPlugin`；行为：`HandoffPlugin`、`GuardPlugin`、`AutoRefreshPlugin`、`ScanGuardPlugin`、`UnknownToolHintPlugin`、`CrashPlugin`；对外接口与进程：`TrpcPlugin`、`AcpPlugin`、`UpgradesPlugin`；数据根：`UserPluginsPlugin`（安装后才发现并加载 `<数据根>/v2/plugins/`，并提供 `plugins.*` 路由） |
| 替换存储 | `MemoryStorePlugin`、`MemoryBlobsPlugin` |

如需替换存储，请排除预装的两个插件，再自行 `app.use`：

```ts
const app = new App({ paths, without: ["sqlite-store", "file-blobs"] });
app.use(new MemoryStorePlugin(new MemoryStore()));
app.use(new MemoryBlobsPlugin(new MemoryBlobs()));
```

`AppDeps.without` 列出的是预装插件的 id；被排除的插件不会被登记，也不会占用同名 id。

`App` 的参数（`AppDeps`）均可省略：`seed` 默认为 `factoryDocuments()`（出厂的端点、模型、默认助手与 MCP 清单），`clock` / `ids` / `log` / `fetch` 默认使用真实实现，`versions` 默认为 `{ host: "unknown", sdk, core }`，`launcher` 默认为 `false`。`log` 有 `info` / `warn` / `error` 三档（均写入 stderr，启动信息使用 `info`），每条日志带有方括号形式的前缀 `[component]`；需要新 id 的位置使用 `app.ids.next()`。

`app.start()` 依次执行以下步骤：

1. 获取 `app.lock`（每个数据根只能运行一个 App）；
2. 执行 `bootstrapDataRoot`：创建目录，写入默认助手定义与用户级 `mcp.json`（已存在时同步或保留）；
3. 按 `requires` 与登记顺序安装已登记的插件（预装在前，各插件的 `install` 同时完成挂载与启动）；插件在 `needs` 中声明的服务尚未安装时暂缓安装，每安装一个插件后重试暂缓队列；
4. 等待插件的 `notices` 就绪后，推送启动通知（配置已归档 / 数据库已归档）。

`app.start()` 不会扫描 `<数据根>/v2/plugins/`：该功能由可选插件 `UserPluginsPlugin`（id `user-plugins`）提供，它在 `install` 中扫描目录、安装用户插件并提供 `plugins.*` 路由；未安装时不扫描任何内容，`app.plugins` 为 `undefined`。

`app.stop()` 执行相反流程：关闭所有运行中的会话（未安装 `SessionPlugin` 时跳过），按安装的逆序调用各插件的 `uninstall`，最后释放锁。

## 路径

`pathsFor(dataRoot)` 生成 `<数据根>/v2/` 下的全部路径；`resolveDataRoot()` 按 `AI_ZEN_DIR` → `~/.ai-zen` 的顺序确定数据根。`Paths` 的字段：`dataRoot`、`generationDir`、`databaseFile`、`blobDir`、`settingsFile`、`memoryFile`、`pluginsDir`、`pluginsFile`、`agentsDir`、`homeDir`、`logs`、`hostFile`、`tokenFile`、`appLockFile`、`versionPinFile`、`relayIdFile`、`relayKeyFile`。

## 对外服务：`TrpcPlugin`

```ts
new TrpcPlugin({
  host: "127.0.0.1",          // 监听地址
  port: 8790,                  // 0 表示由系统分配
  relay: undefined,            // 可选：中继拨号器
  requestShutdown: () => {},   // 可选：接入 host.shutdown
});
```

`install` 中会启动 `TrpcServe`：先在回环地址下经 `app.credentials` 将本机令牌写入 `run/token`，再启动 WebSocket 监听，将地址写入 `run/host.json`，并将启动日志写入 `logs`。「先令牌后端口」的顺序确保在无法写入令牌时不会占用端口。`TrpcPlugin` 声明了 `requires: ["credentials"]`：令牌校验与本机令牌均归属 `credentials` 插件，未登记该插件时 `start()` 不会安装 `trpc`。

- 路由表按每条连接重建：包含 tRPC 自身的路由表（`hostRoutesOf(app)` 中的 `hostRoutes`）与 `app.routes`（各插件在 `install` 中提供的域路由，`pluginsRoutes` 由 `UserPluginsPlugin` 提供），因此运行期安装的用户插件只需向 `app.routes` 添加路由表，下一次连接即可使用。
- 客户端在握手时携带 `token`，每条 `hostProcedure` 都会校验令牌：缺少令牌、令牌不属于本机或已撤销时均返回 `unauthorized`。
- 启动后可通过 `app.trpc.url` 与 `app.trpc.port` 获取实际绑定的地址与端口；`app.trpc.procedure` 即宿主自身使用的 `hostProcedure`。
- 未传入 `requestShutdown` 时，`host.shutdown` 的退出步骤会返回 `lifecycle-missing`（此类 App 的生命周期由调用方管理）。

不安装 `TrpcPlugin` 也可以使用 SDK 的大部分功能：`app.sessions`、`app.workspaces`、`app.settings` 都是本进程内的对象，只是不对外开放接口。
