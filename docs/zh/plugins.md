# 插件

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
| `app.settings.register(entry)` | 登记一个设置字段（`key`、`type`、`values`/`range`/`choices`、`default`、`label`） |
| `app.sources.register(source)` | 添加一个按目录提供候选（工具 / 技能 / MCP）的来源 |
| `app.pipeline(stage, middleware)` | 挂接到 Agent 循环的某个阶段；`middleware` 返回字符串表示拦截该步骤，并将该字符串作为原因 |
| `app.on(event, handler)` | 订阅事件 |
| `app.rows.claim("session" \| "definition", cells)` | 为会话记录或定义记录添加一个扩展字段 |

可挂接的阶段（`StageName`，由各 `on…` 钩子名首字母小写得到）：`init`、`start`、`inboxOutputPaused`、`inboxOutputResumed`、`inboxInputPaused`、`inboxInputResumed`、`abort`、`idle`、`stop`、`kill`、`outerLoopStart`、`outerLoopEnd`、`innerLoopStart`、`innerLoopEnd`、`toolStart`、`unknownTool`、`toolEnd`。

以下服务（`store`、`blobs`、`assets`、`settings`、`config`、`definitions`、`forms`、`models`、`notices`、`sessions`、`workspaces`、`credentials`、`search`、`handoff`、`guard`、`mcp`、`upgrades`、`acp`、`trpc`、`tasks` 与 `plugins`）是 `App` 上的普通可选字段：服务名到服务类型的映射即 `ServiceMap`，`App` 的类型为外壳与该映射的组合，因此 `app.credentials` 的类型为 `Credentials`，直接读取 `app.sessions` / `app.mcp` 均有类型。插件在 `install` 中直接赋值，字段的清除由安装快照与回滚负责；未安装时运行期该字段为 `undefined`，读取不会抛错。判断某个服务是否存在请使用 `app.hasService(name)`；`app.serviceNames` 列出当前存在的服务名（握手的 `modules` 即为该列表）。`app.images` 不在上述服务之列：它返回 `Images | undefined`（配置中存在图片模型时才可用）。`ServiceMap`、`SERVICE_NAMES` 与 `ServiceName` 从包根入口导出。

## 内置插件清单

| 导出 | id | 提供内容 |
|---|---|---|
| `SqliteStorePlugin` | `sqlite-store` | `app.store`：`<数据根>/v2/ai-zen.db` 上的 SQLite；`uninstall` 时关闭数据库 |
| `MemoryStorePlugin` | `memory-store` | `app.store`：内存存储（测试用） |
| `FileBlobsPlugin` | `file-blobs` | `app.blobs`：字节内容存放于 `<数据根>/v2/assets/` |
| `MemoryBlobsPlugin` | `memory-blobs` | `app.blobs`：内存存储（测试用） |
| `SettingsPlugin` | `settings` | `app.settings`：两份 JSONC 上的设置登记表，`install` 时登记核心字段并读取文件 |
| `ConfigPlugin` | `config` | `app.config`：合并后的端点 / 模型 / 图片模型目录 |
| `DefinitionsPlugin` | `definitions` | `app.definitions`：`agents/*.json` |
| `SearchPlugin` | `search` | `app.search`：消息与会话的全文搜索，提供 `search.messages` / `search.sessions` 路由 |
| `CredentialsPlugin` | `credentials` | `app.credentials`：访问令牌的创建、列表、吊销与校验 |
| `AssetPlugin` | `asset` | `app.assets`（素材）与 `app.images`（图片模型视图），提供 `asset.*` 路由 |
| `FormPlugin` | `form` | `app.forms`：表单提问与应答，提供 `form.*` 路由 |
| `ModelsPlugin` | `models` | `app.models`：模型目录的解析与写入接口，提供 `models.*` 路由 |
| `NoticePlugin` | `notice` | `app.notices`：会话与宿主通知，提供 `notice.*` 路由 |
| `SessionPlugin` | `session` | `app.sessions`：会话记录与运行中会话，提供 `session.*` 与 `runtime.agent.runOnce` |
| `WorkspacePlugin` | `workspace` | `app.workspaces`：工作目录、来源与装配，提供 `workspace.*` 路由 |
| `BuiltinToolsPlugin` | `builtin-tools` | 内置工具的来源 |
| `AsyncTasksPlugin` | `async-tasks` | 后台任务：`async_exec`、`async_timeout` 与结果回投 |
| `UserToolsPlugin` | `user-tools` | 磁盘上的 `.js` / `.mjs` 用户工具 |
| `SkillsPlugin` | `skills` | 技能与 `load_skill` |
| `McpPlugin` | `mcp` | MCP 配置、连接、`load_mcp` / `call_mcp_tool` / `read_mcp_resource` 与两个任务工具、`config.mcp.*` 路由 |
| `PeerSessionsPlugin` | `peer-sessions` | `create_session`、`post_message`、`read_session_status`、`wake_session` |
| `HandoffPlugin` | `handoff` | `app.handoff`、交接文档与换手、阈值、自动交接、交接路由（`handoff.start` / `handoff.cancel` / `handoff.status` / `session.updateAutoHandoff`） |
| `GuardPlugin` | `guard` | `app.guard`、防护线拦截、`session.updateThresholds`（依赖 `handoff`） |
| `ScanGuardPlugin` | `scan-guard` | 在 `toolStart` 阶段拦截全盘扫描或递归扫描 `node_modules` |
| `UnknownToolHintPlugin` | `unknown-tool-hint` | 对无法识别的工具名返回提示（含 `mcp__<server>__<tool>` 别名代理） |
| `CrashPlugin` | `crash` | 崩溃时向 `logs/crash/` 写入转储文件，并发送一条通知 |
| `AutoRefreshPlugin` | `auto-refresh` | 登记 `autoRefreshTools` 并按档位重新扫描工作区 |
| `AcpPlugin` | `acp` | `app.acp`：ACP 服务 |
| `TrpcPlugin` | `trpc` | `app.trpc`：WebSocket 监听、`host.json`、本机令牌、中继（依赖 `credentials`） |
| `UpgradesPlugin` | `upgrades` | `app.upgrades`：版本锁定与升级退出、`host.upgrade` |
| `UserPluginsPlugin` | `user-plugins` | `app.plugins`：扫描 `<数据根>/v2/plugins/`、读取清单、导入入口代码、安装用户插件；`plugins.json` 的启停状态与 `plugins.list` / `plugins.setEnabled` / `plugins.reload` 路由也由它提供 |

`agents-host` 装配的插件清单：预装插件由 `App` 提供，宿主仅 `app.use` 可选插件——`builtin-tools`、`async-tasks`、`user-tools`、`skills`、`mcp`、`peer-sessions`、`handoff`、`guard`、`scan-guard`、`unknown-tool-hint`、`crash`、`auto-refresh`，以及 `acp`、`trpc`、`upgrades`，最后为 `user-plugins`（用户插件可能 `requires` 前面的插件，因此排在最后）。预装插件与上述插件的 `origin` 均为 `factory`，不可停用。

## 磁盘上的用户插件

以下功能全部由可选插件 `UserPluginsPlugin`（id `user-plugins`）提供：安装该插件后才会发现并加载 `<数据根>/v2/plugins/` 中的插件；未安装时不会扫描任何内容——`app.plugins` 为 `undefined`，`plugins.*` 路由也不在 `app.routes` 中。

每个插件占用一个目录，位于 `<数据根>/v2/plugins/<id>/`：

```
<数据根>/v2/plugins/greeting/
├── plugin.json
└── index.mjs
```

`plugin.json`：

```json
{ "entry": "index.mjs", "requires": ["settings"] }
```

- `entry` 必填：相对路径，解析后必须仍位于该插件目录内（绝对路径或越出目录均无效）。
- `requires` 可选，默认为 `[]`；其中填写的是**已安装插件的 id**（可引用出厂插件，例如 `trpc`、`settings`）。
- 可以填写 `id`，但填写时必须与目录名一致。
- 入口的默认导出为一个函数（`install(app)`，同步或异步均可），或一个包含 `install`（以及可选 `uninstall`）方法的对象。入口以 ESM 动态导入，每次重载会附带新的查询参数，因此模块级状态每次都会重新初始化。

状态记录在 `<数据根>/v2/plugins.json`（记录停用了哪些 id）。`UserPluginsPlugin` 的 `install` 会扫描该目录，按依赖顺序安装；每个插件对应一行状态：

| 字段 | 取值 |
|---|---|
| `origin` | `factory` / `user` |
| `enabled` | 期望的启用状态（出厂插件一律为 `true`） |
| `state` | `installed` / `disabled` / `failed` |
| `reason` | 失败或停用的原因（`manifest-missing`、`entry-unloadable`、`install-threw`、`requires-missing`、`id-is-factory` 等，会转换为可读文案） |

管理通过以下过程完成（由 `UserPluginsPlugin` 提供），均在运行中的 App 上即时生效：

| 过程 | 作用 |
|---|---|
| `plugins.list` | 列出全部记录（`{ plugins: [...], stateError? }`） |
| `plugins.setEnabled { id, enabled }` | 停用：卸载插件并记录到 `plugins.json`；启用：从磁盘读取并安装。出厂插件返回 `plugin-not-toggleable`；用户插件依赖未安装齐时不报错，该行停留在 `state: "failed"`，并在 `reason` 中指出缺少的插件 |
| `plugins.reload` | 卸载全部已安装的用户插件，重新扫描目录、读取文件并安装 |

`plugins.reload` 会重新导入模块，修改文件无需重启宿主。若某个用户插件仍被另一插件依赖，则该插件无法卸载，对应记录保持原状态并在 `reason` 中说明原因。`app.unuse("user-plugins")` 会同时卸载它加载过的用户插件。

## 最小插件示例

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
      // 设置项 label 同样使用中文源串；英文在 install 中通过 app.translator.register 登记（见下文）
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

**以磁盘上的用户插件形式**：将同样的 `install` 写成默认导出，并添加一份 `plugin.json`：

```js
// <数据根>/v2/plugins/hello/index.mjs
export default {
  install(app) {
    app.pipeline("unknownTool", async (ctx, next) => {
      if (ctx.toolCall.function?.name === "hello") return "hello（该工具不存在，请使用可用工具完成工作）";
      return await next();
    });
  },
  uninstall(app) {
    // 在此撤销 install 中挂载的内容；路由、来源、设置键与管线会自动撤销
  },
};
```

```json
{ "entry": "index.mjs", "requires": [] }
```

放入 `<数据根>/v2/plugins/hello/` 后，执行 `plugins.reload`（或重启宿主，前提是已安装 `UserPluginsPlugin`）即可安装；`plugins.list` 中会出现一行 `{ id: "hello", origin: "user", state: "installed" }`。磁盘上的入口按 ESM 直接导入，不做转译；如需使用带类型注解的插件，请先编译为 `.mjs`。

## 插件文案（国际化）

SDK 的文案以**中文源串作为键**，包内自带一份英文字典（`en`）。插件新增的文案如要跟随宿主语言显示，请在 `install` 中登记译文：

```ts
install(app: App): void {
  app.translator.register({
    en: {
      "问候工具的回答方式": "How the greeting tool answers",
      "你好，{name}！": "Hello, {name}!",
    },
  });

  app.settings.register({
    key: "greetingStyle",
    type: "string",
    values: ["plain", "loud"],
    default: "plain",
    label: "问候工具的回答方式",
  });

  const t = app.translator.t;
  app.log.warn(t("你好，{name}！", { name: "world" }));
}
```

- 键即中文源串本身，`zh` 无需登记（源串直接显示）；如需更换中文说法或登记其他语言，同样写入 `register` 的表。
- `t` 的查表顺序：已登记的各语言表 → 内置 `en`（语言为 `en` 时）→ 源串（缺少译文时告警一次）。
- 译文登记记录在插件作用域内（`app.record`），`uninstall` 时自动撤回，无需手动处理。
- 设置项 `label` 同样使用中文源串：翻译在宿主侧完成，`settings.get` 返回的是当前语言的 `label`，客户端无需自行猜测。
- 会话上下文中的文案使用 `app.translator.at({ workspaceId })`：语言取自该工作区的 `settings.language`。
