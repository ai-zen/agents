# 插件

本页说明插件在宿主中的作用、`Plugin` 接口与装配顺序、内置插件清单，以及 `agents-host` 装配的插件清单。磁盘上的用户插件请参阅[用户插件](user-plugins.md)，插件自己的文案译文请参阅[插件文案](i18n.md)，在自有项目中嵌入宿主请参阅 [SDK](../reference.md)。

`App` 本身只提供基础结构：路径、时钟、事件总线以及 `rows` / `pipelines` / `sources` / `translator`。**各项功能均通过插件装配**。因此 `App` 在构造时会先登记一批**预装插件**（各域插件以及 `sqlite-store` / `file-blobs`，即 `builtinPlugins()` 清单），直接执行 `new App({ paths })` 与 `app.start()` 即可使用存储、设置、会话、工作区、模型目录与基础路由；可选能力（工具、MCP、交接、对外接口等）由您自行通过 `app.use` 添加。

## 插件接口

```ts
interface Plugin {
  readonly id: string;
  readonly requires?: readonly string[];
  readonly needs?: readonly ServiceName[];
  install(app: App): void | Promise<void>;
  uninstall?(app: App): void | Promise<void>;
}
```

- `app.use(plugin)` 仅**登记**插件，在登记之后、`app.start()` 之前仍可调整。`start()` 之后再调用 `app.use` 会被拒绝；同一 id 登记两次也会被拒绝（如需替换预装的存储或字节插件，请使用 `AppDeps.without`：`new App({ paths, without: ["sqlite-store", "file-blobs"] })`，再 `app.use(new MemoryStorePlugin(store))`）。
- `app.start()` 按 `requires` 排序（被依赖者优先安装；未声明依赖的按登记顺序），依次 `await install(app)`。若插件在 `needs` 中声明了 `install` 所需的服务，而这些服务尚未安装，则该插件暂缓安装；每安装一个插件后会重试暂缓队列，队列处理完毕仍缺少服务时才报错。`requires` 指向未登记的插件，或依赖关系形成环，都会在 `start()` 时失败并指明原因。
- 插件的 `install` 既负责挂载也负责启动（`McpPlugin` / `TrpcPlugin` / `UpgradesPlugin` 在 `install` 中即启动各自服务，`AcpPlugin` 挂载 `app.acp`）。`install` 中途抛出错误时，本次安装中登记的路由、来源、设置键、管线、服务字段与行扩展会全部回滚。
- `app.unuse(id)` 调用该插件的 `uninstall(app)`，随后移除它登记的全部内容。若有其他插件通过 `requires` 依赖该插件，则不允许卸载（`plugin-in-use`，并指明依赖方）。
- `app.stop()` 关闭所有会话，再按安装的逆序逐个调用 `uninstall(app)`（某个插件出错时记录日志并继续处理下一个），最后释放 `app.lock`。

`install` 中获得的即宿主自身使用的 `App`：

| 可用操作 | 说明 |
|---|---|
| 赋值服务字段 | 将自建服务挂到 `app` 上（例如 `app.greeting = service`）；使用其他插件提供的服务时，可收窄参数类型：`install(app: App & { greeting: Greeting })`。内置插件的服务在 `App` 上已带有类型，因此使用 `app.handoff` 只需声明 `requires: ["handoff"]` |
| `app.routes.push(table)` | 添加一张 tRPC 路由表；`hostProcedure` 自带令牌校验与统一错误格式，`hostStream(schema)` 声明订阅每帧的结构 |
| `app.settings.register(entry)` | 登记一个设置字段（`key`、`type`、`values`/`range`/`choices`、`default`、可选的 `title`、`label`） |
| `app.sources.register(source)` | 添加一个按目录提供候选（工具 / 技能 / MCP）的来源 |
| `app.pipeline(stage, middleware)` | 挂接到 Agent 循环的某个阶段；`middleware` 返回字符串表示拦截该步骤，并将该字符串作为原因 |
| `app.on(event, handler)` | 订阅事件 |
| `app.rows.claim("session" \| "agent", cells)` | 为会话记录或助手记录添加一个扩展字段 |

可挂接的阶段（`StageName`，由各 `on…` 钩子名首字母小写得到）：`init`、`start`、`inboxOutputPaused`、`inboxOutputResumed`、`inboxInputPaused`、`inboxInputResumed`、`abort`、`idle`、`stop`、`kill`、`outerLoopStart`、`outerLoopEnd`、`innerLoopStart`、`innerLoopEnd`、`toolStart`、`unknownTool`、`toolEnd`。

以下服务（`store`、`blobs`、`assets`、`settings`、`agents`、`forms`、`models`、`notices`、`schedules`、`sessions`、`workspaces`、`credentials`、`search`、`handoff`、`guard`、`mcp`、`upgrades`、`acp`、`trpc`、`asyncTasks` 与 `userPlugins`）是 `App` 上的普通可选字段：服务名到服务类型的映射即 `ServiceMap`，`App` 的类型为外壳与该映射的组合，因此 `app.credentials` 的类型为 `Credentials`，直接读取 `app.sessions` / `app.mcp` 均有类型。插件在 `install` 中直接赋值，字段的清除由安装快照与回滚负责；未安装时运行期该字段为 `undefined`，读取不会抛错。判断某个服务是否存在请使用 `app.hasService(name)`；`app.serviceNames` 列出当前存在的服务名（握手的 `modules` 即为该列表）。图片模型视图属于 `app.models`：读取 `app.models.image_models()`，按设置挑选用 `app.models.pickImageModel()`。`ServiceMap`、`SERVICE_NAMES` 与 `ServiceName` 从包根入口导出。

## 内置插件清单

| 导出 | id | 提供内容 |
|---|---|---|
| `SqliteStorePlugin` | [`sqlite-store`](sqlite-store.md) | `app.store`：`<数据根>/v2/ai-zen.db` 上的 SQLite（专用 worker 执行）；`uninstall` 时异步关闭数据库与 worker |
| `MemoryStorePlugin` | [`memory-store`](memory-store.md) | `app.store`：内存存储（测试用） |
| `FileBlobsPlugin` | [`file-blobs`](file-blobs.md) | `app.blobs`：字节内容存放于 `<数据根>/v2/assets/` |
| `MemoryBlobsPlugin` | [`memory-blobs`](memory-blobs.md) | `app.blobs`：内存存储（测试用） |
| `SettingsPlugin` | [`settings`](settings.md) | `app.settings`：两份 JSONC 上的设置登记表，`install` 时登记核心字段并读取文件 |
| `AgentsPlugin` | [`agents`](agents.md) | `app.agents`：`agents/*.json`，提供 `agents.*` 路由 |
| `SearchPlugin` | [`search`](search.md) | `app.search`：消息与会话的全文搜索，提供 `search.messages` / `search.sessions` 路由，以及来源 `session-search`（`find_session_content` / `read_session_content`） |
| `CredentialsPlugin` | [`credentials`](credentials.md) | `app.credentials` 与 `credentials.*` 路由：访问令牌的创建、列表、吊销与校验 |
| `AssetPlugin` | [`asset`](asset.md) | `app.assets`（素材），提供 `asset.*` 路由 |
| `FormPlugin` | [`form`](form.md) | `app.forms`：表单提问与应答，提供 `form.*` 路由 |
| `ModelsPlugin` | [`models`](models.md) | `app.models`：模型目录文件 `models.json` 的读取、解析、写入与 `models.*` 路由 |
| `NoticePlugin` | [`notice`](notice.md) | `app.notices`：会话与宿主通知，提供 `notice.*` 路由 |
| `SessionPlugin` | [`session`](session.md) | `app.sessions`：会话记录与运行中会话，提供 `session.*` 路由 |
| `WorkspacePlugin` | [`workspace`](workspace.md) | `app.workspaces`：工作目录、来源与装配，提供 `workspace.*` 路由 |
| `BuiltinToolsPlugin` | [`builtin-tools`](builtin-tools.md) | 内置工具的来源 |
| `AsyncTasksPlugin` | [`async-tasks`](async-tasks.md) | 后台任务：`async_exec`、`async_cancel` 与结果回投 |
| `SchedulesPlugin` | [`schedules`](schedules.md) | 定时任务：`app.schedules`、`schedule.*` 路由与 `schedule_create` / `schedule_list` / `schedule_update` / `schedule_delete` |
| `UserToolsPlugin` | [`user-tools`](user-tools.md) | 磁盘上的 `.js` / `.mjs` 用户工具 |
| `SkillsPlugin` | [`skills`](skills.md) | 技能与 `load_skill` |
| `McpPlugin` | [`mcp`](mcp.md) | MCP 配置、连接、`load_mcp` / `call_mcp_tool` / `read_mcp_resource` 与两个任务工具、`mcp.servers.*` 路由 |
| `PeerSessionsPlugin` | [`peer-sessions`](peer-sessions.md) | `create_session`、`post_message`、`read_session_status`、`wake_session` |
| `HandoffPlugin` | [`handoff`](handoff.md) | `app.handoff`、交接文档与换手、阈值、自动交接、交接路由（`handoff.start` / `handoff.cancel` / `handoff.status` / `session.updateAutoHandoff`） |
| `GuardPlugin` | [`guard`](guard.md) | `app.guard`、防护线拦截、`session.updateThresholds`（依赖 `handoff`） |
| `ScanGuardPlugin` | [`scan-guard`](scan-guard.md) | 在 `toolStart` 阶段拦截全盘扫描或递归扫描 `node_modules` |
| `UnknownToolHintPlugin` | [`unknown-tool-hint`](unknown-tool-hint.md) | 对无法识别的工具名返回提示（含 `mcp__<server>__<tool>` 别名代理） |
| `CrashPlugin` | [`crash`](crash.md) | 崩溃时向 `logs/crash/` 写入转储文件，并发送一条通知 |
| `AutoRefreshPlugin` | [`auto-refresh`](auto-refresh.md) | 登记 `autoRefreshTools` 并按档位重新扫描工作区 |
| `AcpPlugin` | [`acp`](acp.md) | `app.acp`：ACP 服务 |
| `TrpcPlugin` | [`trpc`](trpc.md) | `app.trpc`：WebSocket 监听、`host.json`、本机令牌、中继（依赖 `credentials`） |
| `UpgradesPlugin` | [`upgrades`](upgrades.md) | `app.upgrades`：版本锁定与升级退出、`upgrades.upgrade` |
| `UserPluginsPlugin` | [`user-plugins`](user-plugins.md) | `app.userPlugins`：扫描 `<数据根>/v2/plugins/`、读取清单、导入入口代码、安装用户插件；`plugins.json` 的启停状态与 `userPlugins.list` / `userPlugins.setEnabled` / `userPlugins.reload` 路由也由它提供 |

## 宿主装配的插件清单

`agents-host` 装配的插件清单：预装插件由 `App` 提供，宿主仅 `app.use` 可选插件——`builtin-tools`、`async-tasks`、`user-tools`、`skills`、`mcp`、`peer-sessions`、`schedules`、`handoff`、`guard`、`scan-guard`、`unknown-tool-hint`、`crash`、`auto-refresh`，以及 `acp`、`trpc`、`upgrades`，最后为 `user-plugins`（用户插件可能 `requires` 前面的插件，因此排在最后）。预装插件与上述插件的 `origin` 均为 `factory`，不可停用。

## 最小插件示例

以下示例以 TS 模块形式展示插件的编写方式；同一示例作为磁盘上的用户插件时的写法见[用户插件](user-plugins.md)。

**以 TS 模块形式**（例如自行装配 SDK 时）：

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
      // 设置项 label 同样使用中文源串；英文在 install 中通过 app.translator.register 登记（见插件文案页）
      label: "问候工具的回答方式",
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

`requires: ["settings"]` 是因为 `install` 中使用了 `app.settings.register(...)`；若还需使用 `app.trpc.procedure` 或期望自有路由被对外服务，请同时加入 `"trpc"`。内置插件的服务在 `App` 上已带有类型，只需将插件 id 写入 `requires`；使用其他插件添加的服务时，请将参数类型收窄为 `App & { greeting: Greeting }`，并将对方的 id 写入 `requires`。
