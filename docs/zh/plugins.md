# 插件

`App` 本身只有壳：路径、时钟、事件总线、`rows` / `pipelines` / `sources` / `translator`。**装插件才是把东西挂上去** —— 所以 `App` 构造时先登记一批**预装插件**（十一个域加 `sqlite-store` / `file-blobs`，`builtinPlugins()` 那份清单），`new App({ paths })` 直接 `app.start()` 就有存储、设置、会话、工作区、模型目录与基础路由；可选那批能力（工具、MCP、交接、出口……）由你自己 `app.use`。

## 一个插件是什么

```ts
interface Plugin {
  readonly id: string;
  readonly requires?: readonly string[];
  readonly needs?: readonly ServiceName[];
  install(app: App): void | Promise<void>;
  uninstall?(app: App): void | Promise<void>;
}
```

- `app.use(plugin)` 只**登记**；登记之后、`app.start()` 之前才能再改主意。`start()` 之后再 `app.use` 会被拒；同一个 id 登记两次会被拒（想换预装的存储或字节插件，用 `AppDeps.without`：`new App({ paths, without: ["sqlite-store", "file-blobs"] })`，再 `app.use(new MemoryStorePlugin(store))`）。
- `app.start()` 按 `requires` 排一遍（被依赖的先装；没写依赖的按登记顺序），逐个 `await install(app)`；插件在 `needs` 里写明 `install` 要用的服务，那些服务还没装上就先搁着，每当又装上一颗再试一遍，队列走完还缺服务才报错。`requires` 指到没登记的插件、或者依赖成环，都在 `start()` 时失败并点名。
- 一个插件的 `install` 既挂东西也起东西（`McpPlugin` / `TrpcPlugin` / `UpgradesPlugin` 在 `install` 里就把自己的服务起起来，`AcpPlugin` 挂上 `app.acp`）。`install` 中途抛错，它这一轮登记过的（路由、来源、设置键、管线、服务字段、行扩展）全部回滚。
- `app.unuse(id)` 调这个插件的 `uninstall(app)`，再撤掉它登记过的一切。还有别的插件 `requires` 着它时不许卸（`plugin-in-use`，会点名是谁）。
- `app.stop()` 关掉所有会话，再按安装的逆序逐个调 `uninstall(app)`（某一个抛错就记日志、继续下一个），最后放掉 `app.lock`。

`install` 里拿到的就是宿主自己用的那个 `App`：

| 你能做的 | 说明 |
|---|---|
| 赋服务字段 | 自己起的服务挂到 `app` 上（例如 `app.greeting = service`）；要用别的插件加的服务，就把参数类型收窄：`install(app: App & { greeting: Greeting })`。内置插件的服务在 `App` 上已经带好类型，所以 `app.handoff` 只需写 `requires: ["handoff"]` |
| `app.routes.push(table)` | 加一张 tRPC 路由表；`hostProcedure` 自带令牌闸与统一错误形，`hostStream(schema)` 声明订阅每帧的形状 |
| `app.settings.register(entry)` | 声明一格设置（`key`、`type`、`values`/`range`/`choices`、`default`、`label`） |
| `app.sources.register(source)` | 加一个按目录报候选（工具 / 技能 / MCP）的来源 |
| `app.pipeline(stage, middleware)` | 挂到 agent 循环的某个关口上；`middleware` 回字符串就表示拦住这一步并把这个字符串当原因 |
| `app.on(event, handler)` | 订阅事件 |
| `app.rows.claim("session" \| "definition", cells)` | 给会话行或定义行加一格扩展字段 |

可挂的关口（`StageName`，由各 `on…` 钩子名首字母小写而来）：`init`、`start`、`inboxOutputPaused`、`inboxOutputResumed`、`inboxInputPaused`、`inboxInputResumed`、`abort`、`idle`、`stop`、`kill`、`outerLoopStart`、`outerLoopEnd`、`innerLoopStart`、`innerLoopEnd`、`toolStart`、`unknownTool`、`toolEnd`。

二十一个服务（`store`、`blobs`、`assets`、`settings`、`config`、`definitions`、`forms`、`models`、`notices`、`sessions`、`workspaces`、`credentials`、`search`、`handoff`、`guard`、`mcp`、`upgrades`、`acp`、`trpc`、`tasks` 与 `plugins`）是 `App` 上的普通可选字段：服务名到服务类型的映射就是 `ServiceMap`，`App` 的类型是壳加上这张表，所以 `app.credentials` 的类型就是 `Credentials`、直接读 `app.sessions` / `app.mcp` 都带类型。插件在 `install` 里直接赋值，字段清除由插件安装的快照/回滚负责；没装时运行期字段就是 `undefined`，读它不抛错。要判断某个服务在不在用 `app.hasService(name)`，`app.serviceNames` 列出此刻在的服务名（握手的 `modules` 就是它）。`app.images` 不是这二十一个之一：它读出 `Images | undefined`（配置里有图片模型时才算可用）。`ServiceMap`、`SERVICE_NAMES` 与 `ServiceName` 从包根入口导出。

## 内置插件清单

| 导出 | id | 挂上什么 |
|---|---|---|
| `SqliteStorePlugin` | `sqlite-store` | `app.store`：`<数据根>/v2/ai-zen.db` 上的 SQLite；`uninstall` 时关库 |
| `MemoryStorePlugin` | `memory-store` | `app.store`：内存库（测试用） |
| `FileBlobsPlugin` | `file-blobs` | `app.blobs`：字节落在 `<数据根>/v2/assets/` |
| `MemoryBlobsPlugin` | `memory-blobs` | `app.blobs`：内存（测试用） |
| `SettingsPlugin` | `settings` | `app.settings`：两份 JSONC 上的设置登记表，`install` 时登记核心那几格并读盘 |
| `ConfigPlugin` | `config` | `app.config`：合并后的端点 / 模型 / 图片模型目录 |
| `DefinitionsPlugin` | `definitions` | `app.definitions`：`agents/*.json` |
| `SearchPlugin` | `search` | `app.search`：消息与会话的 FTS 搜索，推 `search.messages` / `search.sessions` 两条路由 |
| `CredentialsPlugin` | `credentials` | `app.credentials`：访问令牌的创建、列表、吊销与校验 |
| `AssetPlugin` | `asset` | `app.assets`（素材）与 `app.images`（图片模型视图），推 `asset.*` 路由 |
| `FormPlugin` | `form` | `app.forms`：表单提问与应答，推 `form.*` 路由 |
| `ModelsPlugin` | `models` | `app.models`：模型目录的解析与写口，推 `models.*` 路由 |
| `NoticePlugin` | `notice` | `app.notices`：会话与宿主通知，推 `notice.*` 路由 |
| `SessionPlugin` | `session` | `app.sessions`：会话行与活会话，推 `session.*` 与 `runtime.agent.runOnce` |
| `WorkspacePlugin` | `workspace` | `app.workspaces`：工作目录、来源与装配，推 `workspace.*` 路由 |
| `BuiltinToolsPlugin` | `builtin-tools` | 十把内置工具的来源 |
| `AsyncTasksPlugin` | `async-tasks` | 后台任务：`async_exec`、`async_timeout` 与结果回投 |
| `UserToolsPlugin` | `user-tools` | 盘上 `.js` / `.mjs` 用户工具 |
| `SkillsPlugin` | `skills` | 技能与 `load_skill` |
| `McpPlugin` | `mcp` | MCP 配置、连接、`load_mcp` / `call_mcp_tool` / `read_mcp_resource` / 任务两把工具、`config.mcp.*` 路由 |
| `PeerSessionsPlugin` | `peer-sessions` | `create_session`、`post_message`、`read_session_status`、`wake_session` |
| `HandoffPlugin` | `handoff` | `app.handoff`、交接文档与换手、阈值、自动交接、交接路由（`handoff.start` / `handoff.cancel` / `handoff.status` / `session.updateAutoHandoff`） |
| `GuardPlugin` | `guard` | `app.guard`、防护线拦截、`session.updateThresholds`（依赖 `handoff`） |
| `ScanGuardPlugin` | `scan-guard` | 在 `toolStart` 上拦住全盘 / 递归 `node_modules` 扫描 |
| `UnknownToolHintPlugin` | `unknown-tool-hint` | 给不认识的工具名回一句（含 `mcp__<server>__<tool>` 别名代理） |
| `CrashPlugin` | `crash` | 崩了写一份 dump 到 `logs/crash/`，并发一条通知 |
| `AutoRefreshPlugin` | `auto-refresh` | 登记 `autoRefreshTools` 并按它的档位重扫工作区 |
| `AcpPlugin` | `acp` | `app.acp`：ACP 服务 |
| `TrpcPlugin` | `trpc` | `app.trpc`：WebSocket 监听、`host.json`、本机令牌、中继（依赖 `credentials`） |
| `UpgradesPlugin` | `upgrades` | `app.upgrades`：版本 pin 与升级退出、`host.upgrade` |
| `UserPluginsPlugin` | `user-plugins` | `app.plugins`：扫 `<数据根>/v2/plugins/`、读清单、导入入口代码、把用户插件 `app.install` 上，`plugins.json` 的启停状态与 `plugins.list` / `plugins.setEnabled` / `plugins.reload` 三张路由也归它 |

`agents-host` 装配的插件清单：预装那 13 颗由 `App` 带上，host 只 `app.use` 可选那批——`builtin-tools`、`async-tasks`、`user-tools`、`skills`、`mcp`、`peer-sessions`、`handoff`、`guard`、`scan-guard`、`unknown-tool-hint`、`crash`、`auto-refresh`，再 `acp`、`trpc`、`upgrades`，最后 `user-plugins`（用户插件可能 `requires` 前面那些，所以它排最后）。预装与这些的 `origin` 都是 `factory`，不能停用。

## 盘上的用户插件

这些都由可选插件 `UserPluginsPlugin`（id `user-plugins`）做：装上它才有对 `<数据根>/v2/plugins/` 的发现与加载，不装就一行都不扫——`app.plugins` 是 `undefined`，`plugins.*` 三张路由也不在 `app.routes` 里。

一个插件一个目录，放在 `<数据根>/v2/plugins/<id>/`：

```
<数据根>/v2/plugins/greeting/
├── plugin.json
└── index.mjs
```

`plugin.json`：

```json
{ "entry": "index.mjs", "requires": ["settings"] }
```

- `entry` 必填：相对路径，解析之后必须还落在这个插件目录里（绝对路径、越出目录都不认）。
- `requires` 可选，缺省 `[]`；它遇到的是**已安装的插件 id**（可以指出厂插件，例如 `trpc`、`settings`）。
- 可以写 `id`，但写了就必须与目录名一致。
- 入口的默认导出是一个函数（`install(app)`，同步或异步都行），或者一个带 `install`（以及可选 `uninstall`）方法的对象。入口按 ESM 动态导入，每次重载带一个新的查询参数，所以模块级状态每次都从头来。

状态记在 `<数据根>/v2/plugins.json`（停用了哪些 id）。`UserPluginsPlugin` 的 `install` 里扫描这个目录，按依赖顺序安装；每个插件都有一行状态：

| 字段 | 取值 |
|---|---|
| `origin` | `factory` / `user` |
| `enabled` | 你希望它开着没有（出厂一律 `true`） |
| `state` | `installed` / `disabled` / `failed` |
| `reason` | 失败或停用的原因（`manifest-missing`、`entry-unloadable`、`install-threw`、`requires-missing`、`id-is-factory` 等，翻成一句话） |

管理走这三条过程（`UserPluginsPlugin` 推的三张路由），都在运行中的 App 上即时生效：

| 过程 | 做什么 |
|---|---|
| `plugins.list` | 列出所有行（`{ plugins: [...], stateError? }`） |
| `plugins.setEnabled { id, enabled }` | 停用：卸掉它并记进 `plugins.json`；启用：从盘上读出来装上。出厂插件报 `plugin-not-toggleable`，用户插件依赖没装齐时报 `requires-missing` |
| `plugins.reload` | 把已装的用户插件全部卸掉，重扫目录、重读文件、重新安装 |

`plugins.reload` 之后模块是重新导入的，改了文件不用重启宿主。某个用户插件还依赖着另一个时，被依赖的那个卸不掉，那一行会停在原状态并在 `reason` 里说清。`app.unuse("user-plugins")` 会把它加载过的用户插件一并卸掉。

## 写一个最小插件

**作为 TS 模块**（例如自己装配 SDK 时）：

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
      // 设置项 label 也是中文源串；英文在 install 里用 app.translator.register 登记（见本节末尾）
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

`requires: ["settings"]` 是因为 `install` 里用了 `app.settings.register(...)`；若还要用 `app.trpc.procedure` 或者指望自己的路由被服务出去，把 `"trpc"` 也写上。内置插件的服务在 `App` 上已经带好类型，把插件 id 写进 `requires` 就够了；要用别的插件加的服务，就把参数类型收窄成 `App & { greeting: Greeting }`，并把对方的 id 写进 `requires`。

**作为盘上的用户插件**：把同样的 `install` 写成默认导出，加一份 `plugin.json`：

```js
// <数据根>/v2/plugins/hello/index.mjs
export default {
  install(app) {
    app.pipeline("unknownTool", async (ctx, next) => {
      if (ctx.toolCall.function?.name === "hello") return "hello（这个工具不存在，请直接用可用工具完成工作）";
      return await next();
    });
  },
  uninstall(app) {
    // 这里撤掉 install 里挂的东西；路由/来源/设置键/管线会被自动撤掉
  },
};
```

```json
{ "entry": "index.mjs", "requires": [] }
```

放进 `<数据根>/v2/plugins/hello/` 之后，`plugins.reload`（或重启宿主，前提是装了 `UserPluginsPlugin`）就装上；`plugins.list` 里能看到一行 `{ id: "hello", origin: "user", state: "installed" }`。盘上的入口按 ESM 直接导入，不做转译；要写带类型注解的插件，先编译成 `.mjs`。

## 插件自己的文案（i18n）

SDK 的文案以**中文源串当键**，包内自带一份英文字典（`en`）。插件自己新写的句子要跟着宿主语言走，在 `install` 里登记译文：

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

- 键就是中文源串本身，`zh` 不必登记（源串直接显示）；要换一种中文说法或给别的语言登记，照样写进 `register` 的那张表。
- `t` 的查表顺序：已登记的各语言表 → 内置 `en`（语言为 `en` 时）→ 源串（缺译时 warn 一次）。
- 登记记在插件的作用域里（`app.record`），`uninstall` 时自动撤回，不用自己撤。
- 设置项 `label` 也写中文源串：翻译在宿主侧做，`settings.get` 发出去的就是当前语言的 label，客户端不用自己猜。
- 会话上下文里的文案用 `app.translator.at({ workspaceId })`：语言取自该工作区的 `settings.language`。
