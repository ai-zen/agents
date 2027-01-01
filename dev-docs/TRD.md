# TRD

技术结构说明：分层、根上有什么、数据放哪儿、过程和出口怎么接。面向刚接手这一仓的人；产品行为见 [`PRD.md`](PRD.md)。

## 一、分层

```
@ai-zen/agents-core   ←   @ai-zen/agents-sdk   ←   @ai-zen/agents-host
@ai-zen/agents-relay  （独立：中继服务器）
```

- **core**（`packages/core/src`）：一个 `Agent` 的全部行为。不认识文件、存储、权限、配置；运行期不 import 任何 `node:` 模块（只有取版本的 `version.ts` 读一次本包的 `package.json`）。
- **sdk**（`packages/sdk/src`）：一切业务。代码只有两档：`app/` 是壳（`App`、`Events`、`Rows`、`Pipelines`、`errors`、`paths`、`ports`、`AppLock`、`seed`、`generation`、`document`、`legacy`、`scope`、`services.ts`、`bootstrap.ts`、`Plugin.ts` 与 `translator/`），`plugins/<域>/` 是插件（十个域全部是插件：实现与插件同目录，`index.ts` 出 `<Xxx>Plugin`），另有 `store/`、`factory/`、`server-client/`、`presets.ts`（在 `src` 根上，不在 `app/` 里）、`index.ts`；tRPC 路由与 `acp` 也在 `plugins/` 里（`plugins/trpc/`、`plugins/acp/`）。`exports` 只有 `./server-client` 一个子路径。
- **host**（`packages/host/src`）：命令行（`cli.ts` 入口与 `src/cli/` 下的选项解析与子命令：`options.ts`、`local.ts`、`serve.ts`、`send.ts`、`token.ts`、`acp.ts`、`stop.ts`；共用校验与信号处理来自 relay 的 `cliSupport.ts`）、产品装配（`index.ts`）、`send`（`send/send.ts`）、ACP stdio 桥（`acp/pipe.ts`）、中继拨号与身份（`relay/dial.ts`、`relay/identity.ts`、`relay/RelayLink.ts`）、版本（`version.ts`）；原 `usage.ts` 已删（`UsageError` 在 relay `cliSupport.ts`）。后台 App 的拉起与判定不在这里：`ensureHost` / `runningHost` / `localHost.ts` 都在 sdk 的 `server-client/`。
- **relay**（`packages/relay/src`）：`wss://` 中继（`Relay.ts`），回环才允许 `ws://`；自带命令行（`cli.ts`，默认端口 8787，需要预共享密钥 `--key` / `--key-file`），命令行共用件在 `cliSupport.ts`（`UsageError`、`writeStderr`、`waitForSignal` 与 `--host` / `--port` / `--public` 校验），控制连接心跳在 `heartbeat.ts`（供 `Relay` 与 host `RelayLink` 共用）。协议见 `protocol.ts`（控制路径 `/c`、attach `/a`、客户端 `/h/<hostId>`、健康检查 `/healthz`），在线状态见 `Online.ts`。

## 二、core：Agent

- **两重循环**：外循环从 inbox 取一批条目（`asTakeAll`），落成消息，再进内循环；内循环发请求（`Model.run`）、执行工具调用、再发请求，直到模型不再要工具。队列空且这批条目做完 → `idle`。
- **消息数组就是全部状态**：没有影子状态。每批开始前 `reconcileAborted` 收摊被中断的回合：`keep` 保留原状态并给缺结果的 `tool_calls` 补一条 `abort` 结果，`drop` 整块丢掉；策略（`keep` / `drop`）与理由由构造参数传入。工具结果的 `status` 就是它的结局（`completed` / `error` / `abort`），修复与恢复都不改写它。
- **状态**：`working` / `pending` / `idle`；另有两个独立开关 `pauseInboxInput` / `pauseInboxOutput`；`abort()` 掐在途并关输出闸，`stop()` 排空后结束，`kill()` 立即结束并作废队列。
- **工具**：`Tool` 是个接口（`name`、`description`、`parameters`、`call`），`CallbackTool` 用回调造一把；`agent.tools` 里放的就是这些对象。请求体里的 `tools` 来自 `AgentContext.sent_tools`（`ToolDeclaration`，不带 `call`，缺省为 `tools`），宿主可冻结它来保住前缀缓存。
- **钩子与事件**：`use(plugin)` 挂钩子（`AgentHooks`）；`on()` 订阅事件（带 `agent` / `seq` / `at`）。三个钩子可以拒绝并 fail-closed：`onInnerLoopStart`、`onToolStart`、`onUnknownTool`。事件由内部 `dispatch` 统一发出。
- **`Model`**：适配器基类（`declaration`、`formatBody`、`post`、`formatStream`、`formatError`）。具体方言在 sdk 的 `plugins/models/`。
- **`AgentError`**：五码（`request-failed`、`stream-failed`、`closed`、`input-paused`、`asset-unsupported`），可 `toJSON` / `fromJSON`，挂在消息的 `error` 上。
- **`lifetime: "one-shot"`**：不常驻，`runOnce` / `sendAndWait` 只对它开放；它没有接收后续工具结果的通道。

## 三、sdk：App 与装配

- **`App`**（`app/App.ts`）由一个 `AppDeps` 构造：`paths`、可选 `seed`（缺省 `factoryDocuments()`）、`clock`、`ids`、`log`、`fetch`、可选 `versions`（缺省 `{ host: "unknown", sdk: SDK_VERSION, core: CORE_VERSION }`）、`launcher`、可选 `without`（不装的预装插件 id）。构造只建外壳（`events`、`rows`、`pipelines`、`sources`、`translator`）并把预装插件登记进 `registeredPlugins`（走 `app.use`）；域服务一个都不在这里 new。`Translations` 用时取 settings，不在构造期就要；图片模型视图已并入 `Models`（`image_models()` / `pickImageModel()`）。读 `process.env`、`Date.now`、`fetch`、`stderr` 的地方都走注入的那几格（用例可替换）。
- **两档插件**：预装由 `src/presets.ts` 的 `builtinPlugins()` 交（每次调用给新实例，根入口同名导出）；`app/App.ts` 只从 presets 取它，不再 import 各插件类。
  - **预装**（`App` 构造时自动 `app.use`，不用逐个装）：`sqlite-store`、`file-blobs`、`settings`、`agents`、`search`、`credentials`、`asset`、`form`、`models`、`notice`、`session`、`workspace`。
  - **可选**（显式 `app.use`）：`acp`、`mcp`、`handoff`、`guard`、`skills`、`builtin-tools`、`user-tools`、`peer-sessions`、`async-tasks`、`schedules`、`crash`、`auto-refresh`、`scan-guard`、`unknown-tool-hint`、`upgrades`、`trpc`、`user-plugins`。`memory-store` / `memory-blobs` 是替换存储与字节用的，不预装。
  - **`AppDeps.without`** 列要跳过的预装插件 id：换内存存储就 `new App({ paths, without: ["sqlite-store", "file-blobs"] })`，再 `app.use(new MemoryStorePlugin(store))`、`app.use(new MemoryBlobsPlugin())`（用例都这么起）。`app.use` 撞上已登记的 id 仍报「插件 id 重复」。
- **`app.<域>` 服务字段与 `ServiceMap`**（`app/services.ts`）：二十一个服务（`store` / `blobs` / `assets` / `settings` / `agents` / `forms` / `models` / `notices` / `schedules` / `sessions` / `workspaces` / `credentials` / `search` / `handoff` / `guard` / `mcp` / `upgrades` / `acp` / `trpc` / `asyncTasks` / `userPlugins`）的类型收在一张 `ServiceMap`（服务名 → 服务类型，全部 `import type` 自各插件 / `store/Store.ts`），`ServiceName = keyof ServiceMap`。`App` 是核心类与这张表的交叉：`type App = AppCore & ServiceMap`，`const App: new (deps: AppDeps) => App = AppCore as unknown as new (deps: AppDeps) => App`——`new App({ paths })` 的类型是 `App`，`app.sessions`、`app.credentials`、`app.mcp` 直接是服务类型（不带 `?` 也不带 `| undefined`）。`AppCore` 的服务字段类型由 `ServiceMap` 映射出的可选字段（`type ServiceFields = { [K in ServiceName]?: ServiceMap[K] }`，接口合并 `interface AppCore extends ServiceFields`），不在类里逐个声明；没装时实例上没有这一格、运行期读为 `undefined`、不抛错，没有手写 getter/setter、没有 `MissingServiceError`；插件在 `install` 里直接赋值（`app.credentials = new Credentials(app)`），字段清除由 `App.install` 的字段快照/undo 负责（`uninstall` 里不写 `= undefined`）。`ServiceMap`、`SERVICE_NAMES` 与 `ServiceName` 都在 `app/services.ts`，根入口一并导出。
- **服务名与在不在**（`app/services.ts`）：`SERVICE_NAMES` 列全部二十一个服务名（`satisfies readonly ServiceName[]`，并有编译期检查保证不漏列每个 `ServiceName`），`app.serviceNames` 报出此刻在的那些（握手 `host.initialize.modules` 就是它；`SERVICE_NAMES.filter(hasService)`），`app.hasService(name)` 就是看实例上那一格是不是 `undefined`；`app.has(domain)`（能力装配用的 `assets` / `sessions` / `asyncTasks` / `schedules`）走 `hasService`；`generate_image` 的「有图片模型」条件由装配查 `app.models.image_models()` 非空（候选带 `requiresImageModels` 标记），不再有假的 `images` 域。服务缺失不再有 `serviceOf`、`MissingServiceError` 与统一的 `<名字>-missing` 码：真正需要判在不在的调用点（`start()` 的 `notices` / `store`、`unknown-tool-hint` 的 `mcp`、`Sessions` 对 `forms` / `assets` 的 `forget`）自己用 `hasService`；`TrpcServe.requestShutdown` 先 `hasService("trpc")`，缺了抛 `lifecycle-missing`。
- **翻译器留壳里**：`translator`（`app/translator/`：`Translations.ts`、`zh.ts`、`index.ts`）不做插件——`App` 起锁、铺数据根、写日志时就要用它，跟 `Events` / `Rows` / `Pipelines` 同层；`Translations.configuredLanguage` 用 `hasService("settings")` 判设置表在不在，读设置只在那之后。缺译与未知语言标签的 `warnOnce` 去重集合 `reported` 归 `Translations` 实例（`createTranslator` / `languageOf` 可注入同一份集合），不挂 App 的 `createTranslator` / `translatorFor` / `languageOf` 仍共用模块级默认集合。
- **插件生命周期**（`app/Plugin.ts`）：`{ id, requires?, needs?, install(app), uninstall?(app) }`，`install` 可同步可异步；`needs` 列 `install` 要用的服务名。`app.use(plugin)` 只登记（查 id 重复、记登记顺序）；`app.start()` 先拿 `appLock` 并 `bootstrapDataRoot`（建目录、写种子）——插件 `install` 里就起服务，trpc 会立刻写 `run/host.json`，发现文件不能先于数据根——再按 `requires` 拓扑排序逐颗 `await app.install(plugin)`（`pluginOrder()` 深度优先展开 `requires`：无依赖的保持登记顺序，依赖未登记就报错，成环也报错）；某颗在 `needs` 里声明的服务还没挂上来（例如换内存存储时 `MemoryStorePlugin` 登记在预装插件之后，而某颗待装插件一装就要读存储）就先搁着，每当又装上一颗就把它再试一遍，队列走完还缺服务就抛错并点名——在安装作用域里执行 `install(app)`（挂服务/路由/设置格/管线与起服务一次做完），登记的行扩展（`rows.claim`）、管线中间件、设置格、通知码与路由表记在安装作用域里；`app` 上插件赋的字段另做快照（排除 `paths` / `clock` / `sources` / `routes` / `installedPlugins` 等内部字段，只覆盖服务字段与插件自定义字段），失败与卸载时一并恢复或删除；`scope` 是栈：`install` 可以嵌套（插件在自己的 `install` 里 `app.install` 装别的插件，`UserPluginsPlugin` 就这么装用户插件），每层 `install` push 自己的 scope、`finally` pop 自己那层（catch 里只回滚自己那层），`record(undo)` 记到最内层——两条启动通知（`config-recovered` 与 `database-archived`，`bootstrap` 的结果和 `store.archivedDatabase` 先留着，在插件的 `notices` 就位之后才推）；`start()` 之后就不要再 `app.use`（报错）。`App.start()` **不**扫 `<数据根>/v2/plugins/`：发现并加载用户插件是可选插件 `user-plugins` 的事（它 `install` 里扫目录、读 `plugins.json`、导入入口代码、逐颗 `app.install`，并推 `userPlugins.*` 三张路由），不装它就一行都不扫、`app.userPlugins` 是 `undefined`。预装插件在 `App` 构造时已登记，之后不必再 `app.use`。设置 / 模型目录 / 定义也在各自插件的 `install` 里建好并读一次（`app.start()` 不再单独调）。`app.unuse(id)`：未装过的报错（只登记未装的只从登记表删）；还被别的已装插件 `requires` 的点名就报 `plugin-in-use`；否则先调 `uninstall?.(app)`（抛错中止卸载并在 listing/错误里报 `plugin-uninstall-failed`），再把它的 `scope` 逆序撤掉、字段恢复并移出已装表。`app.unuseAll(ids)` 按安装逆序卸（依赖方先走）。`app.stop()` 按安装逆序调各颗的 `uninstall?.(app)`（先把自己的登记从已装表里摘掉，前一颗的 `uninstall` 已经卸掉的就跳过；服务字段的清除走 `install` 留存的 undo，`uninstall` 只关自己起的资源），单颗抛错只记日志、不挡其余与 `appLock.release()`；收尾那句 `sessions.closeAll()` 容忍没装（`without` 掉 `session` 时）。`app.installed()` 列出已安装的插件 id（安装顺序）。
- **`routes`**：插件在 `install` 里往 `app.routes` 里推自己那份路由表（一张表 = `{ 路由名 → tRPC procedure }`）；没有登记类、没有撞名规矩，合并就是 tRPC 自己那套（拼一个对象，同名后写的顶前面的）；装到一半抛了就按长度截回去。
- **`rows`**：会话行与定义行上的可扩展格，插件认领自己的键（如 handoff 的扩展格），同名认领抛错；`foldRowCells` 把认领的格折进行视图。
- **`Pipelines`**：按阶段挂中间件（如 `unknownTool` 管线）。
- **插件清单**（由 host 装配）：预装那 12 颗由 `App` 带上（`sqlite-store`、`file-blobs` 先装，后面才轮到要它们的域）；host 只 `app.use` 那批可选的：`builtin-tools`、`async-tasks`、`user-tools`、`skills`、`mcp`、`peer-sessions`、`schedules`、`handoff`、`guard`、`scan-guard`、`unknown-tool-hint`、`crash`、`auto-refresh`，之后是 `acp`、`trpc`、`upgrades`，最后 `user-plugins`（用户插件可能 `requires` 前面那些，排最后它们才都已就位）。无 `requires` 时按登记序安装（`guard` 写了 `requires: ["handoff"]`、`trpc` 写了 `requires: ["credentials"]`）；存储、blobs 排在预装表最前面，后面的插件要有 store 才读得到盘上的东西：`auto-refresh` 写 `needs: ["settings"]`、`schedules` 写 `needs: ["sessions", "workspaces", "agents", "settings"]`，队列走完仍缺就报错并点名。
- **日志**：`Log`（`app/ports.ts`）三档 `info(line)` / `warn(line)` / `error(line)`，三个都写 stderr，区别只在语义：启动播报（监听地址、版本、发现文件、日志目录、令牌）走 `info`，留心的事走 `warn`，失败走 `error`；每条日志的前缀是方括号式的 `[component]`（`[acp]`、`[mcp]`、`[config]`、`[usertools]`、`[skills]`、`[i18n]`），前缀写在英文源串里跟着 `t` 一起翻。组件一律用注入的 `log`：不直接 `process.stderr.write`，也不自己 `stderrLog.warn`（`app/translator/index.ts` 与 `plugins/sqlite-store` 的默认参数是给单例与测试留的）。

## 四、数据布局

- **数据根**：`--ai-zen-dir` → `AI_ZEN_DIR` → `~/.ai-zen`（`app/paths.ts` 的 `resolveDataRoot`）。
- **本代目录** `<数据根>/v2/`（目录名由 `generation.ts` 的 `DATA_GENERATION = 2` 算出来，与 SQLite `PRAGMA user_version = 2`、agent 文件里的 `"version": 2` 是同一个数）：`ai-zen.db`、`models.json`、`settings.json`、`mcp.json`、`memory/memory.md`、`agents/`、`skills/`（出厂技能 `ai-zen` 由 bootstrap 种入这里）、`tools/`、`plugins/`（每颗一个 `<id>/plugin.json` 加它的入口模块）、`plugins.json`、`assets/`（blob 目录，内容寻址文件）、`logs/`（`app.log`、`crash/`、`store.log`）、`run/{host.json,token,app.lock,next-version.json,relay-id,relay.key}`；数据库旁边另有迁移标记 `<db>.migrating`。
- **不读第一层**：旧版本写在数据根第一层的文件不读、不迁、不动。
- **`pathsFor(dataRoot)`**（`app/paths.ts`）算全部运行期路径。
- **Store**（契约在 `store/Store.ts`，实现在 `plugins/sqlite-store/`）：表有 `workspaces`、`sessions`、`session_tools`、`session_messages`（外加 FTS5 trigram 索引 `session_messages_fts` 与三个触发器）、`session_inbox`、`assets`（sha256 唯一索引）、`asset_files`、`notices`、`schedules`、`credentials`、`meta`，以及查询索引（`sessions_workspace`、`session_messages_session_seq`、`session_inbox_session_seq`、`schedules_next_run` 等）。行表都是 `id + payload(JSON) + 若干生成列`（`GENERATED ALWAYS AS (json_extract(...)) STORED`）。`MemoryStore`（`plugins/memory-store/`）是测试用内存实现。
- **存储是单线程 worker**（`plugins/sqlite-store/`）：`SqliteStore` 在 `node:worker_threads` 里起一个 worker 跑 `SqliteCore`（`worker.ts` + `protocol.ts` 的请求/应答协议），主线程只等 Promise；批量（`store.batch`）在 worker 里 begin / commit / rollback，主线程用 `AsyncLocalStorage` 判定 batch 边界。worker 里没有 translator：打开数据库要用的四条提示在主线程翻好再传过去（`openMessages.ts`）。跨线程错误以 `WireError` 回传，附加字段清单收在 `protocol.ts` 的 `ERROR_EXTRA_KEYS`，worker 序列化与主线程还原共用这一份。测试直接跑 TypeScript 源码时用一段注入的引导脚本做 `.js → .ts` 的类型剥离解析（字符串在 `workerBootstrap.ts` 的 `SOURCE_WORKER_BOOTSTRAP`，由 `SqliteStore.ts` 引用）。
- **打开与迁移**（`open.ts` 的 `openSchema` + `schema.ts` 的建表 SQL / 版本常量 + `migrate.ts`）：建表 SQL 与 `SCHEMA_VERSION` / `SCHEMA_VERSION_KEY` 常量在 `schema.ts`，打开/归档/迁移决策在 `open.ts`，逐级迁移与事务帮手 `inTransaction` 在 `migrate.ts`。两个版本各管一层——`PRAGMA user_version`（数据代 `DATA_GENERATION = 2`）不符就拒绝打开（不归档、不重建）；`meta` 表里的 `schema_version`（当前 `SCHEMA_VERSION = 11`）不符则看情况：7–10 可迁移（`MIGRATABLE_SCHEMA_VERSIONS`，逐级 7→8→9→10→11，迁移时把旧字段名改成新字段名，`app/legacy.ts` 保管那张改名表），迁移失败或版本不在可迁之列就把旧库整份归档（`store/archived.ts`）后新建空库。打开过程中把每一步写进 `<数据根>/v2/logs/store.log`；迁移期间写 `<db>.migrating` 标记（带 pid），`ensureHost` 靠它在等待时把「正在迁移」当作业态。库以 WAL 模式打开（`synchronous = NORMAL`，外键开）。

## 五、服务与路由

- **两层**：服务归插件（各域都是插件：`Sessions` / `Settings` / `Models` / `Workspaces` / `Assets` / `Agents` / `Notices` / `Forms` / `Search` / `Credentials`；`UserPlugins` 也是插件 `user-plugins` 装的；`translator` 留壳），路由只是 tRPC 那一层接线（`plugins/trpc/`）。
- **时间戳**：数据行、内存与线上的时间字段一律 `*At`（`created_at` / `updated_at` / `revoked_at` / `swapped_at` / `scannedAt`），值是 epoch 毫秒；写文件的元数据（`run/host.json` 的 `started_at`、`run/app.lock`、crash dump、`run/next-version.json`、`bootstrap` 迁移记录）一律 ISO 字符串。两类名字各管一边，不互换。
- **业务在服务里**：拿参数、调服务、返结果；有分支、有编排、好几步的都在服务那边（比如 `Sessions.open` / `Sessions.setGates`、`writeSetting`、`Models.createEndpoint`、`Agents.create`、`Mcp.saveServer`、`AcpServe.remoteFrames`）。服务里不为了路由方便塞奇怪的东西。
- **一条路由**就是一条 tRPC procedure：`hostProcedure.input(zod).output(zod).query / .mutation / .subscription`（`plugins/trpc/t.ts` 里的 `hostProcedure` 已经接好了鉴权中间件），处理函数就地调 `ctx.app` 上的服务。订阅的出参逐片校验挂不到 `.output()` 上，让 `hostStream(frames)` 把它记在 `.meta({ frames })`。没有入参的路由一律 `.input(z.void())`。
- **线上形状**（返回）：读多条回 `{ <资源复数>: [...] }`（`sessions`、`workspaces`、`assets`、`forms`、`agents`、`notices`、`plugins`、`messages`…）；读单条与变更一个资源回 `{ <单数>: row }`，或者本来就有明确具名字段的复合对象（`session.open` 的 `{ session, messages, inbox }`、`workspace.files` 的 `{ state, files }`、`workspace.remove` 的 `{ sessions, messages, inbox }`、`session.cost` 的 `{ messages, assets }` 这类复合对象）；会话的单条读与单条写统一回 `{ session }`（`SessionView`；`session.retitle` 未起成时另带 `why`）；删除回 `{ changed }`；清空类回 `{ cleared }`（`notice.clear` / `session.clearInbox`）；`credentials.create` 回 `{ credential, token }`。不得有裸数组、裸的行、裸的视图；路由名（单复数与动词）不因形状改。
- **会话路由共用件**（`plugins/trpc/routes/session.ts`）：`session_id` 输入收成 `sessionId` / `requiredSessionId` 两份 schema，保留原有的 `.string()` 与 `.string().min(1)` 宽严差异；动作后回 `{ session }` 的模板收成 `afterAction`；路由名、入参/出参语义与错误码不变。
- **出参 schema 只有一份**：行与出参的 zod schema 写在 `plugins/<域>/records.ts`（或在域文件里导出，如 `plugins/settings/types.ts` 的 `settingRowSchema`（由 `plugins/settings/Settings.ts` 转出）、`plugins/user-plugins/UserPlugins.ts` 的 `pluginRowSchema` / `userPluginsListingSchema`），类型一律 `z.infer` 出来，路由 import 那一份——不在 `plugins/trpc/routes/*.ts` 里手抄第二遍。外加的格子用 `z.looseObject`（端点与模型的行只钉住 `id`，其余字段照原样过线）。
- **会话视图的 id**只有 `id` 一格（没有同值的第二个 `session_id`）；`session.update` / `session.watch` 帧上的 `session_id` 是帧自己的字段，与视图无关。搜索的定位字段叫 `within`（`{ session_id }` / `{ workspace_id }`），不叫 `scope` —— 层名那一档的名字已经被设置占了。
- **服务不在根上**：二十一个服务是 `App` 上的普通字段，没装时读就是 `undefined`；判断在不在用 `app.hasService(name)`（见「服务名与在不在」）。不再有 `serviceOf` / `MissingServiceError`；`HOST_ERROR_CODES` 里同步删掉了由它引出的各 `<名字>-missing` 码（`lifecycle-missing` 仍由 `TrpcServe.requestShutdown` 抛，`acp` 路由由 `AcpPlugin` 推、没装时调用回 `procedure-missing`）。`Sessions` 里对 `forms.forget` / `assets.forget` 两处先看 `hasService`，拆成插件之后 `without` 掉它们也不拦着删会话。
- **构造收它真读的那几格**：服务与出口的构造参数写 `Pick<App, …>`，名字叫 `XxxDeps`（`TrpcServeDeps`、`AcpServeDeps`、`UserPluginsDeps`、`SearchDeps`…），不收整个 `App`；例外是 `TrpcServe` 的 tRPC 连接上下文要整个 `App`（路由处理函数的 `ctx.app.<服务>`），那一处由 deps 下转。需要新 id 的地方走 `app.ids.next()`，不直接 `randomUUID()`。
- **路由表**按域一份，在 `plugins/trpc/routes/<域>.ts`，但**不在** `builtinRoutes` 里：各域插件在 `install` 里 `app.routes.push(<域>Routes)`（`settings` `agents` `asset` `form` `models` `notice` `session` `workspace` `search`），`handoff` / `guard` / `mcp` / `schedules` / `upgrades` 同样由各自插件推，`acp.*` 由 `AcpPlugin` 推（`plugins/acp/controller.ts`）；`host.*` 是 tRPC 自己的一张表（`trpcRoutes`，`routes/index.ts`，就 `[hostRoutes]` 一张），不进 `app.routes`，`hostRoutesOf` 一直带着它；`userPlugins.*` 不钉在 `trpcRoutes` 里，由 `UserPluginsPlugin` 推进 `app.routes`（不装它就没这三张）。域目录与插件目录里没有自己的 `controller.ts`（acp 除外）；JS 用户插件用 `app.trpc.procedure` 建自己的 procedure。
- **拼路由器**（`plugins/trpc/router.ts`）：`hostRoutesOf(app)` = `trpcRoutes`（仅 `hostRoutes`）+ `app.routes`（路由表按连接重建，后推的盖前面的），`createHostApiRouter(routes)` 把平的点串表按 `.` 嵌成分段对象再交给 `hostTrpc.router`（线路上的路径不变，客户端的 `client.session.history` 就是这么来的）；`builtinRoutes`（`routes/index.ts`）是 SDK 随包的路由表全集（十域 + `host` + `userPlugins` + `acp` + `handoff` + `guard` + `mcp` + `upgrades` + `schedule`），`hostApiRouter` 是它的静态那一颗、类型是 `HostRouter`，`createHostApiRouter()` 的默认参也是它——客户端类型不随运行时装了哪几颗插件变。`TrpcServe.start()`（`plugins/trpc/TrpcServe.ts`，由 `TrpcPlugin` 装进 `app.trpc`）在 `start()` 里监听，发现文件写到 `app.paths.hostFile`。`errorFormatter` 把 `HostError` 的分类映到 tRPC 的码，并把 `hostCode` / `hostCategory` / 可选 `hostDetails` 挂在 `data` 上。鉴权是每条调用的中间件：查 `app.credentials.verify(token)`（`TrpcPlugin` 声明 `requires: ["credentials"]`，处理器跑到时它一定在）。
- **握手** `host.initialize`：返回 `protocolVersion`（1）、`procedures`（全部路由名，`routeNames(hostRoutesOf(app))`）、`modules`（已装服务名，`app.serviceNames`：二十一粒服务名里此刻在的那些）、`versions`（host / sdk / core）与 `launcher`。
- **客户端调用口**：就是 tRPC 自己的客户端，SDK 不另造一层——`client.session.history.query(...)`、`client.session.push.mutate(...)`、`client.session.update.subscribe(...)`（observer 得 `{ unsubscribe() }`，或 `for await`）；类型由 `createTRPCClient<HostRouter>` 推出来。用户要加自己带类型的路由就用 tRPC 的 `mergeRouters(hostApiRouter, 自己的 router)`。
- **连接**：`connectHost(url, { token })`（`server-client/hostClient.ts`）起 tRPC 的 `createWSClient` 并等第一次连上（连不上就关掉它再报一句带地址的话），交回 `{ client, socket }`；重连、挂着的调用与订阅的续跑都由 `createWSClient` 自己管。错误就是 `TRPCClientError`，宿主归的类与码在 `error.data.hostCategory` / `hostCode` 上。`ensureHost` 负责在需要时拉起宿主。重连退避与关闭等待用命名常量（`hostClient.ts` 的 `RECONNECT_BASE_MS` / `RECONNECT_MAX_MS` / `CLOSE_TIMEOUT_MS`，host `RelayLink.ts` 的 `CLOSE_WAIT_MS`）。
- **错误**（`app/errors.ts`）：唯一码表 `HOST_ERROR_CODES`（码 → 分类）收齐宿主码、边界码（`procedure-missing` / `input-invalid`）与 core 的码（`request-failed` / `stream-failed` / `closed` / `asset-unsupported`；`input-paused` 归在 `busy`）。分类固定六个：`invalid-params`、`not-found`、`unsupported`、`unauthorized`、`busy`、`internal`。`HostError(code, message, details?)` 只收码，分类由码表派生；`internalError(cause)` 用 `AgentError` 的码（否则 `internal`）。码一律小写 kebab-case、`<主体>-<情形>`，分类词不作码（`session-busy` 替代 `busy`，`internal` 是唯一兜底码）。tRPC 与 ACP 各有一张 `Record<HostErrorCategory, …>` 映射；线上 `data.hostCode` / `hostCategory` / 可选 `hostDetails` 与 ACP 的 `data.code` 都是宿主码，会话更新流的 `error.code` 也是同一套码（`AgentError` 码或 `internal`）。

## 六、会话运行时

- **`Sessions`**（`plugins/session/Sessions.ts` 门面）：行（store）与活物（每个会话一个 `Session`）两张表；门面保留公共方法，实现按内聚拆到 `attendance.ts`（值守）、`handoffTicket.ts`（交接票据）、`peers.ts`（对等会话）、`runtime.ts`（活物注册表与唤醒/重启/回收/关闭/装配）、`queries.ts`（查询/视图/历史/cost）、`deletion.ts`（删除与素材回收）。创建会话时解析模型并落库行；唤醒时装配能力、起 `Agent`。查询的会话解析走 `plugins/session/resolve.ts` 的 `resolveSession(reader, session_id)`，`reader` 收 `Pick<Sessions, "row" | "get" | "liveIfAssembled">`（不再有单独的 `SessionReader` 接口）。
- **`Session`**（`plugins/session/Session.ts`）：持有一个活的 `Agent`，接投递、暂停 / 恢复 / 中止 / 杀死、换模型、刷新工具；`attach()` 把 agent 事件按 `attachLedger`（账本写入）、`attachActivity`（活跃时间）、`attachLifecycle`（运行态 / 轮次 / 关闭）、`attachTelemetry`（事实事件）四组汇拢，同一事件只订阅一次并按固定顺序调用各 action（新增同事件 handler 需按这条顺序约定插入）；把 agent 事件翻成会话更新流（`plugins/session/updates.ts`；帧型见 `sessionUpdateSchema`：`user_message`、`agent_message_chunk`、`agent_thought_chunk`、`agent_message`、`state_update` 与 `_` 前缀的内部帧——`_message_removed`、`_notice`、`_handoff`、`_request_open`、`_inbox`、`_paused`、`_session`、`_form`、`_async_tasks`）。
- **推送会话更新**（`plugins/session/push.ts`）：`pushSessionUpdate` 统一「取活会话 → `liveIfAssembled`（或直接等待）/ 失败 warn → `emitUpdate`」样板，`form`、`notice`、`async-tasks` 三处内部更新帧共用它。
- **实时流**：`session.update`（单会话事件）与 `session.watch`（列表快照 + 变更 / 移除）。两者都用 `@ai-zen/async-queue` 的 `AsyncQueue` 取代手写队列；`updates.ts` 拆出 `UpdatePublisher`（事件 → 帧队列）与 `sessionUpdates` generator，订阅 / 退订统一由 `SubscriptionBag` 收集；`watch.ts` 的队列同步复用。
- **值守与回收**：`session.attend` 挂一个连接信号当值守（断线自动摘掉）；`attend_silences_reply` 决定值守中的子会话要不要回话。`Sessions` 里有一枚每分钟一次的定时器按 `child_reclaim_minutes` 回收空闲的叶子子会话（只停 agent，行与历史保留；值守中、正在交接或不在 `idle` 的跳过）；`session.gc` 立即回收一轮（不看空闲时长）。
- **`refreshModels(workspace_id?)`**：写完 `models.json` 改端点 / 模型后，按同一套解析把活会话的 `agent.model` / `agent.params` 换成新对象（同模型 id，不重建会话）；解析失败跳过。模型写入后调 `models.reload()` 与 `sessions.refreshModels()`；`workspace.reload` 重读模型目录（`models` 阶段）后也先刷新模型再重装工具。
- **防护线判定**（`guard/hardLine.ts`、`guard/Guard.ts`）：`reachedGuard(agent, guard)` 统一读 `lastPromptTokens` 并判是否撞线，`guardVerdictOf(agent, guard, t)` 把撞线转成拦截句子；`hardLineOf`（一次性调用）与 `Guard.judge`（正常会话，负责阈值解析与通知去重落库）共用这套判定。阈值解析 `thresholdsOf` 直接收 `Pick<App, "sessions" | "agents">`（`ThresholdsDeps`），经 `app.sessions.row` 读会话行，不再拼 `SessionRowReader` 适配对象。
- **`runOnce`**（`Sessions.runOnce`，`plugins/session/Sessions.ts`；路由 `session.runOnce`）：走一次性 agent，不建会话行。
- **交接文档**（`plugins/handoff/Document.ts` 门面）：拆出 `text.ts`（模板 / 指令 / 文件名 / 消息序列化 / 交接目录 / 错误类）、`write.ts`（计划 / 自写与摘要两路写文档 / 结果判定）、`run.ts`（启动校验 / 单趟编排 / 闸门开关 / 继续指令推送），`Document.ts` 只保留对外再导出。`DocumentRequest` 只留 `session_id` / `mode` / `ticket` / `minHandoffBytes`（`HandoffStart` 同；`now`、`handoffPath` 已删，`keepTurn` 由 `run.ts` 以 `writeDocument` 内部参数传入）。
- **自动交接与提问状态**（`plugins/handoff/Ask.ts`、`Auto.ts`、`Handoff.ts`）：`Handoff` 服务持有 `HandoffAsk` 实例，提问去重与「不交接」记忆归它（`forget(session_id)` 清理），对外转发 `hasDeclinedHandoff(session_id)` / `askThenHandoff(target)`；`autoHandoffHooks(app)` 闭包持有该钩子的失败报告去重集合，不再有模块级 `WeakMap` / `WeakSet`。
- **记忆与会话 id**：`memory/memory.md` 在**根会话**创建时读一次（`created.lineage === null` 才写）、根会话交接时再读一次，写成隐藏系统消息（`memory.ts`，超过 4096 字符截断并注明）；会话 id 也写成一条隐藏系统消息；客户端给的 `system_prompt`（会话建立参数）另写一条。这些都在创建时落成消息行，发给模型的历史里都带。

## 七、模型

- **解析**（`plugins/models/resolveModel.ts`）：会话行上的模型 → 助手定义的模型 → 全局兜底（设置 `default_model`）。输入类型（文本 / 图片）、推理档位也在这一层定。模型请求的素材来源是 `ModelAssetSource`（`fileIdOf` / `get` / `bytesOf`，`get` 与 `Assets.get` 对齐），`resolveModel` 直接传 `app.assets`，不再包一层 `rowOf` 适配；`ChatCompletionsModel` 不再重复再导出 `ModelAssetSource`。
- **目录**（`plugins/models/catalog.ts`、`MessagesModel.ts`、`EndpointModel.ts`、`ChatCompletionsModel.ts`、`ResponsesModel.ts`）：三方言共用的参数映射在 `EndpointModel.commonParams`（各协议字段名与 reasoning 映射仍留在各自模型），流分片前导抽 `EndpointModel.streamPayloads`（`parseJsonChunk` / `clipText` 共用）；出厂目录在 `factory/`（端点与文本/图片模型数据在 `factory/catalog.ts` 的 `FACTORY_MODELS`，助手定义、设置默认与 MCP 默认在 `factory/index.ts`；代码里的数据：十一个端点——`openai`、`bigmodelcn`、`deepseek`、`anthropic`、`google`、`moonshot`、`dashscope`、`minimax`、`xai`、`openrouter`，外加 `factory/opencode-go.ts` 的 `opencode-go`（OpenCode Go 订阅端点，OpenAI 兼容，经 `OPENCODE_GO_ENDPOINT` 并入清单）——其下一百一十五条文本模型（`FACTORY_TEXT_MODELS` 里字面写的八十四条加 `...OPENCODE_GO_MODELS` 展开的三十一条，与 `seed.test.ts` 的断言 11 / 115 / 4 对齐）、四条图片模型），用户条目在 `<数据根>/v2/models.json`，列表读口按 id 合并。方言（OpenAI chat / Responses、Anthropic、DeepSeek、智谱、OpenCode Go 等）在 `MODEL_FAMILIES`（`plugins/models/registry.ts`，共八种，缺省 `chat-completions`）。
- **文件读写**（`plugins/models/file.ts`、`read.ts`、`ir.ts`）：`models.json` 用 JSONC 解析（`settings/jsonc.ts` 的 `parseJsonc`），写回带原子替换与 `0600` 权限；读的时候认 `ENDPOINT_FIELDS` / `TEXT_MODEL_FIELDS` / `IMAGE_MODEL_FIELDS` 三组字段（含 `reasoning_visibility`），旧字段名在 `app/legacy.ts` 的改名表里迁成新名，未认识的键点名一次。
- **写口**（`plugins/models/endpointWrites.ts`、`plugins/models/modelWrites.ts`、`plugins/models/writeHelpers.ts`）：端点与文本 / 图片模型的创建、更新、删除、reset，带校验（端点存在、出厂条目不可删等）；通用行读取 / 查找 / 替换 helper 收在 `writeHelpers.ts`，目录合并共用 `catalog.merged`。

## 八、能力装配

- **来源**（`plugins/workspace/Sources.ts`、`plugins/*/` 里的 source）：工具 / 技能 / MCP / 定时任务 / 会话检索 / 后台任务的来源在这里登记，按工作目录发现。技能的目录有四层：`<项目>/.ai-zen/skills`、`<项目>/.agents/skills`、`<数据根>/v2/skills`、`~/.agents/skills`；用户工具有两层：`<项目>/.agents/tools`、`<数据根>/v2/tools`；MCP 的配置层有五层：`<项目>/.mcp.json`、`<项目>/.ai-zen/mcp.json`、`<项目>/.agents/mcp.json`、`<数据根>/v2/mcp.json`、`~/.agents/mcp.json`（写只落到用户层）。
- **装配**（`plugins/workspace/Assembly.ts`）：来源候选（`Candidate`）携带全部可用性元数据（`requires` / `requiresModelInput` / `requiresImageModels`），是唯一来源；core `Tool` 接口不带这些字段，装配不再回退读工具实例。流程为来源 → 域 / 模型输入 / 图片模型可用性过滤 → 权限过滤（`tools` / `skills` / `mcps` 三维，allow / deny）→ 形态过滤（一次性会话摘掉需要回调的工具；子会话不摘 `create_session`）→ 得到可用工具集与拒绝报告（`host.diagnostics` 给出）。
- **刷新**（`plugins/workspace/reload.ts`）：`workspace.reload` 重发现来源、刷新活会话工具、重读模型目录与助手定义（`reread` 的 `models` / `agents` 两阶段）、刷新模型，回报哪些工作目录没刷新。`Workspaces.reload` 按步骤拆出 `liveWorkspaceOf` / `notRefreshedOf` / `rereadOf` / `discoverSourcesOf` 私有方法（顺序与行为不变）。`auto-refresh` 插件按 `autoRefreshTools` 设置决定何时调它（`inner-loop-start` / `outer-loop-start` / `off`）。
- **工具原地更换**：会话保留发出去的 `sent_tools`，刷新只换 `agent.tools`，差额写成一条隐藏 user 消息（`session_tools` 表）。

## 九、设置与定义

- **设置**（`plugins/settings/`）：`Settings.ts` 保留门面（`Settings` / `SettingsScope`）；`types.ts` 收类型、`settingRowSchema` 与 `SettingsReads`；`layer.ts` 管单层文件的 JSONC 加载、旧键迁移与坏值/未知键告警（`Layer.cwd` 直接供 `whereOf` 使用，不回查项目表）；`validate.ts` 收 `accepts` / `requirementOf` / `rangeOf` / `shown`。`Settings.viewOf` 已删，`rowsOf` / `writeSetting` 直接按 `workspace_id` 选 `this` 或 `forWorkspace(...)` 视图。注册表（键、类型、取值、默认、标签）；两层文件（数据根 `settings.json` 与 `<项目>/.ai-zen/settings.json`，JSONC，项目覆盖）；`settings.get` 每行带 `layer`，`settings.set` 写一格；未知键点名一次；坏文件按默认跑不改写。核心格在 `plugins/settings/core.ts`（十三格，出厂默认见 `factory/index.ts` 的 `FACTORY_SETTINGS`），插件格用 `settings.register` 登记（如 `auto-refresh` 的 `autoRefreshTools`、`schedules` 的 `keep_awake`）。
- **出厂默认**来自 `factory/`（`factoryDocuments()`）注入到 App，sdk 不内置一份。
- **定义**（`plugins/agents/Agents.ts`）：`<数据根>/v2/agents/*.json` 里的助手定义（模型、模型参数、工具 / 技能 / MCP 权限、消息正文；交接阈值 `token_thresholds.handoff` 是行扩展格 `handoff` 的一格）。加载与读取（`readDir` / `readOne` / `modelParamsOf` / `permissionsOf` / `reportUnknownFields`）拆在 `plugins/agents/loader.ts`；`Agents.validated()` 拆成 `assertAgentId` / `assertSystemMessage` / `assertPermissions` / `assertModelParams` / `assertModelExists` 断言。写口（`Agents.create` / `update` / `remove` / `reset` / `write`）校验引用；改完由 `plugins/agents/reload.ts` 重启该定义下的活会话、推一条 `agent-reloaded` 通知，并发出 `agents.changed` 事件（`AgentsDeps` 去掉未用的 `store`）。行扩展格与未知键点名都在读的时候（`get` / `list` / `refresh`）按 `rows.claims("agent")` 当刻的认领现折、认领集变了就重折，`load()` 只读文件——产品装序里 `agents` 先于 `handoff` / `guard` 装，拿 `load()` 那刻的认领折会漏格、还会把 `token_thresholds` 误报成未知键。

## 十、插件一览

十个域全是插件（`plugins/<域>/`，`index.ts` 出 `<Xxx>Plugin`）；带 ⭐ 的是预装（`builtinPlugins()`），其余显式 `app.use`。

| 插件 | 做什么 |
|---|---|
| ⭐ `sqlite-store` | `app.store`：`SqliteStore`（`paths.databaseFile`）——单线程 worker 里跑 `SqliteCore`，`uninstall` 时 `app.store.close()` |
| ⭐ `file-blobs` | `app.blobs`：`FileBlobs`（`paths.blobDir`，内容寻址文件） |
| ⭐ `settings` | `app.settings`：`Settings`（`paths.settingsFile`）+ `registerCoreSettings`，`install` 里 `load()`（核心格的登记记在同一份 scope 里，卸插件时一起撤；字段清除走 undo，不写 `uninstall`）；推 `settingsRoutes` |
| ⭐ `agents` | `app.agents`：`Agents(app)`，`install` 里 `load()`；推 `agentsRoutes` |
| ⭐ `search` | `app.search`（消息与会话的 FTS 搜索），推 `searchRoutes`（`search.messages` / `search.sessions`），并给出 `find_session_content` / `read_session_content` 两把会话检索工具（只在本会话与它的交接血统里）；参数与范围解析收在 `sessionSearchTools.ts` 的 `parseFindArgs` / `findWithin` |
| ⭐ `credentials` | `app.credentials`：`Credentials`（访问令牌，库里只存 SHA-256 摘要）；`trpc` 依赖它；推 `credentialsRoutes` |
| ⭐ `asset` | `app.assets`（`Assets`），推 `assetRoutes` |
| ⭐ `form` | `app.forms`（`Forms`），推 `formRoutes` |
| ⭐ `models` | `app.models`（`Models`：读 `<数据根>/v2/models.json` 与出厂条目合并目录、解析、各种方言、写口与 records），`install` 里 `reload()`，推 `modelsRoutes` |
| ⭐ `notice` | `app.notices`（`Notices`），推 `noticeRoutes`；启动那两条通知也靠它 |
| ⭐ `session` | `app.sessions`（`Sessions` / `Session` / updates / title / watch / memory / prompt / peers / attend / reclaim），推 `sessionRoutes` |
| ⭐ `workspace` | `app.workspaces`（`Workspaces` / `Workspace` / `Sources` / `Assembly` / records），推 `workspaceRoutes` |
| `builtin-tools` | 十把内置工具与来源（`cwd`、`read`、`inspect_file`、`write`、`edit`、`batch_edit`、`exec`、`spawn`、`view_image`、`generate_image`）；工具参数基座与公共 helper（`json` / `nonEmptyString` / `nullableString` / `requireCaller`）在 `plugins/builtin-tools/args.ts`，`schedules` / `peer-sessions` / `search` 的工具复用；`read` 工具描述与超限错误里的 `300 KiB` 由 `READ_LIMIT / 1024` 推导 |
| `async-tasks` | `app.asyncTasks`：`async_exec` / `async_cancel` 这两把工具、任务表与结果回投（见「十一、后台任务与定时」） |
| `user-tools` | 项目目录里的用户工具（`<项目>/.agents/tools` 与 `<数据根>/v2/tools` 的 `.js` / `.mjs` 脚本）发现 |
| `skills` | `load_skill`，从四层技能目录发现（见「八、能力装配」）；校验限值用命名常量 `SKILL_NAME_MAX_CHARS` / `SKILL_DESCRIPTION_MAX_CHARS` / `SKILL_COMPATIBILITY_MAX_CHARS`（`skills/discover.ts`） |
| `mcp` | `app.mcp`：MCP 服务器五层配置与连接、`load_mcp` / `call_mcp_tool` / `read_mcp_resource` / 任务工具、elicitation 表单；媒体与输出保护在 `mcpMedia.ts`，`ConnectedMcpTool` 的 `ready` / `clientFor` / `bridgeFor` / `connections` 收拢工具入口校验，`discover.ts` 的 `readMcpDocument` 统一层文件读取，`McpConnections.doConnect` 拆出 `collectManifest` / `attempt` / `attachTransportHandlers`；`McpElicitation` 的会话栈 `inFlight` 收在实例上（`withSession` / `currentSession`），`McpConnections.withElicitationSession` 转发给工具层；`McpConfig.save` 走内部 helper `saveMcpServer`（返回 `{ result, server }`）而公开 `save()` 仍回 `McpWriteResult`，`layerEntries` 已删，`Mcp.saveServer` 直接返回保存后的服务器、不再回读磁盘 |
| `peer-sessions` | `create_session` / `post_message` / `read_session_status` / `wake_session` / `update_session` 与子会话回音；提示词与工具描述构造在 `plugins/peer-sessions/hints.ts` |
| `schedules` | `app.schedules`：`schedule.*` 路由、`schedule_create` / `schedule_list` / `schedule_update` / `schedule_delete` 与进程内定时触发；`install` 里登记 `keep_awake` 设置并用 `KeepAwake` 挡系统睡眠；工具规则参数 schema 由 `scheduleTools.ts` 的 `ruleProperties` 共用，拒绝回包由 `invalidRule` 收拢 |
| `handoff` | `app.handoff`：交接（`Document` 写文档、`Swap` 换会话、`Ask` 提问、`Gate`、`Auto`、`cells` 扩展格、`session.updateAutoHandoff`）；`Ask` 状态归 `Handoff` 持有的 `HandoffAsk` 实例，转发 `hasDeclinedHandoff` / `askThenHandoff` |
| `guard` | `app.guard`：硬线防护，输入用量撞线时拦下请求并发通知（阈值是定义行上的扩展格，`session.updateThresholds` 一起改两条；`requires: ["handoff"]`） |
| `scan-guard` | 拒掉扫全盘 / 扫 `node_modules` 的命令（`exec` / `async_exec` / `spawn`，动词 `find` / `grep` / `rg` / `du` / `ls` / `tree` / `fd`） |
| `unknown-tool-hint` | 未知工具提示与 `mcp__<server>__<method>` 别名 |
| `crash` | `session.agentFailed` 时把消息写到 `logs/crash/` 并发通知（同会话只留最新一条） |
| `auto-refresh` | 按 `autoRefreshTools` 调 `workspaces.reload` |
| `acp` | ACP 服务：`AcpServe`（`app.acp`，插件类 `AcpPlugin`），推 `acpRoutes` |
| `trpc` | tRPC/ws 出口：`TrpcServe`（`app.trpc`），监听、发现文件、本机令牌、启动日志、可选中继（`requires: ["credentials"]`） |
| `upgrades` | `app.upgrades`：`upgrades.upgrade`：验版本、写 pin、请示退出（宿主接上生命周期端口）；`UpgradesDeps.translator` 必填（类型 `Translator`），插件传 `app.translator.t` |
| `user-plugins` | `app.userPlugins`：发现并加载 `<数据根>/v2/plugins/` 里的用户插件（扫目录、读清单、导入入口、逐颗 `app.install`），`plugins.json` 的启停状态与 `userPlugins.list` / `userPlugins.setEnabled` / `userPlugins.reload` 三张路由；`factory` 名单是装它那一刻 `app.installed()` 加它自己；`uninstall` 把加载过的用户插件一并卸掉 |
| `memory-store` / `memory-blobs` | 测试用的内存替身，与 `sqlite-store` / `file-blobs` 对位（`without: ["sqlite-store", "file-blobs"]` 后自己 `app.use`）；不预装，host 也不装它们 |

- **服务起停归插件**：`McpPlugin` / `SchedulesPlugin` / `TrpcPlugin` / `UpgradesPlugin` 的 `install(app)` 里起自己那颗服务（`mcp.start()`（即重读 MCP 表）/ `schedules.start()` / `trpc.start()` / `upgrades.start()`），`uninstall(app)` 里关（`mcp.close()` / `schedules.dispose()` / `trpc.close()` / `acp.close()` / `upgrades.close()` / `app.store.close()`）；`App` 自己不点名任何内置插件。`TrpcServe.start()` 在回环地址上经 `app.credentials` 把本机令牌写进 `run/token`（写不出就不占端口）；`t.ts` 的令牌闸同样读 `ctx.app.credentials`（`TrpcPlugin` 的 `requires: ["credentials"]` 保证它先在）。`TrpcServe.start` 的 tRPC 路由表按连接重建（`wsListen` 收 `routerOf`）——用户插件在 trpc 之后才装，推入 `app.routes` 的路由照样过线调得到。存储与 blobs 插件、`SettingsPlugin` / `AgentsPlugin` / `ModelsPlugin` 都是预装（`builtinPlugins()` 里排在最前面），所以后面起服务的可选插件要用 `app.store` / `app.blobs` / `app.settings` / `app.agents` / `app.models` 时已经在了。`app.settings.register` 允许发生在 `load()` 之后（插件晚于 `SettingsPlugin` 装）：登记新格时拿已读的文件原文重填，值照样生效；文件里那格若当时还没认领不报未知，行表第一次被读（`rows()` / `rowsOf()`）时才把仍然无主的键点名一次。
- **用户插件的运行时管理**（`plugins/user-plugins/UserPlugins.ts`，服务由 `UserPluginsPlugin` 装进 `app.userPlugins`）：`userPlugins.setEnabled(id, enabled)` 写盘后立即生效——停用先校验依赖（被依赖报 `plugin-in-use`、不改盘）再 `app.unuse(id)`，启用从盘上重读（`loadPlugin` 用 `?v=N` 让 ESM 不拿旧模块）并 `await app.install`（`install` 已含起服务）；失败（含 `install` 同步/异步抛错）记进该行的 `state` / `reason`，不抛半截。`userPlugins.reload`（路由 `userPlugins.reload`，mutation，无入参，返回 `UserPluginsListing`）先按依赖逆序 `app.unuseAll` 卸掉当前已装的用户插件，再重新 `discoverPlugins` + 读状态 + 加载安装（新增装上、改过重装、删掉卸下、坏入口只让自己 `failed`）。用户插件入口默认导出 `install(app)` 函数（同步或异步）或带 `install` / `uninstall` 方法的对象。

## 十一、后台任务与定时

- **`AsyncTasks`**（`plugins/async-tasks/AsyncTasks.ts`）：`exec` 直接用 builtin-tools 的 `runCommand`（与 `exec` 工具同一套）把命令甩出去，立刻回一个任务 id（`async_exec-<序号>`）；任务表只在内存（`inflight`）。结果回来后按 `max_tool_output` 截断、包一层 JSON 信封（task、task_id、command、timeout、一句结果说明），以 `high` 优先级投回会话；投不回去（会话没了 agent）就丢弃并记日志。`cancel` 只取消本会话名下的在途任务：摘掉在途条目并 `AbortController.abort()`，回一句「还在不在跑」；中止后的输出照旧投回，说明里写「在结束前被中止」。会话 `stop` / `kill` 时把名下的在途任务全部取消（`supervise` 钩在 agent 的 `stop` / `kill` 事件上）。任务清单的增删即时公布成 `_async_tasks` 会话更新帧。
- **`Schedules`**（`plugins/schedules/Schedules.ts`）：任务行落库（`schedules` 表，`next_run_at` 有索引），进程内一枚分钟级定时器扫描（临近 ≤ 60 s 的档期另 arm 一个精确短定时器）；每轮把到点的任务按序触发：目标会话直接 `wake` + `push`（`high`，`idempotency_key: schedule:<id>:<scheduled>`），目标工作区则先 `createIn` 新建会话。`processDue` 拆成 `skippedRow` / `claimedRow` / `recordOutcome` 三个 helper（写入顺序与字段不变）。`missed` 档（`once` / `skip`）管错过的档期：迟到超过 5 分钟宽限（`MISSED_GRACE_MS`）且非恢复轮，或标了 `skip`，就记 `last_status: "skipped"`；宿主刚启动或检测到系统从挂起恢复（墙钟比单调钟多走了 ≥ 10 s）后的一轮算恢复轮，超宽限的 `once` 档期补跑一次。触发失败且目标已删（`schedule-target-missing`）则停用该任务。每次增删改触发都发 `schedule.changed` 事件并重排定时器；`KeepAwake`（`plugins/schedules/KeepAwake.ts`）按 `keep_awake` 设置在有启用任务时挡系统睡眠（Linux `systemd-inhibit`、macOS `caffeinate -i -w`、Windows `SetThreadExecutionState`）。

## 十二、ACP

`plugins/acp/AcpServe.ts` 持有 ACP 连接（`app.acp`），`plugins/acp/agent.ts` 是会话侧的 ACP agent 门面（`@agentclientprotocol/sdk` 的 experimental v2，ndJSON 流），`plugins/acp/services.ts` 把域服务（`Sessions`、`Workspaces`、素材、表单、模型清单）接给 ACP，`plugins/acp/controller.ts` 是 `acp.attach` / `acp.frame` 那两条路由，`acp/pipe.ts`（在 host）把 stdio 经那两条路由架到已开的 App 上。会话侧支持列表 / 建立 / 恢复 / 关闭 / 删除 / 改标题、配置选项（模型与思考档位，`configOptions.ts`）、系统提示与图片（`promptText.ts`）、表单 elicitation（`forms.ts`）、工具调用与用量帧（`dialect.ts` / `tools.ts` / `usage.ts`）、终端（`terminals.ts`）与子会话（`subagents.ts`）两类更新、失败映射（`failures.ts`）。`agent.ts` 的帧流读取与翻译、协议帧字段转换、拒绝入参与系统提示校验、失败映射拆在 `frames.ts`；表单征询/答复桥在 `formBridge.ts`；子会话上报与消失桥在 `subagentBridge.ts`；8 个状态类统一继承 `scoped.ts` 的 `SessionScoped<T>`（按会话 Map + forget + clear），可选对象守卫收在 `record.ts` 的 `recordOf`，`AcpAgent` 的 `warn()` / `whichOf()` 收拢日志与「创建会话 / 继续会话」文案工厂。`AcpServe` 还能经 tRPC 开远程连接：`openRemote` / `deliverRemote` / `remoteFrames`（`Remote.ts`）。

## 十三、宿主（host）

- `agents-host` 的命令（`cli.ts` 入口与 `cli/options.ts` 的解析，子命令实现在 `cli/`）：`app`（装配产品并常驻）、`serve`、`stop`、`send`、`acp`、`token create|list|revoke`、`version`。
- **`ensureHost`**（sdk `server-client/ensureHost.ts`）：`serve` / `send` / `acp` 都经它。它检查 `<数据根>/v2/run/host.json` 的存活，看 `run/app.lock` 里有没有活着的持锁进程（有就等它写发现文件，不另起一颗），否则拉起：有版本 pin（`run/next-version.json`）就 `npx -y @ai-zen/agents-host@<pin> app --ai-zen-dir <数据根> [flags]`，没有就用本进程入口再跑一次 `app`；宿主以退出码 75（`UPGRADE_EXIT_CODE`）退出表示要求换版，`ensureHost` 会再拉一次。App 的输出统一追加写 `logs/app.log`；等待发现文件写出来有 20 秒时限，迁移标记可续期。`send` / `acp` 给 App 的旗标是 `--port 0`（端口由系统挑，写进 `host.json`）；`serve` 把用户给的旗标原样交给 `app`（`--port` 没给就是 8790）。
- **`app` 子命令**（`index.ts` + `cli/serve.ts` 的 `runApp`）：装配产品（装哪些插件、给什么端口 / 中继 / `--launcher`）并保持运行，收到停止请求（`host.shutdown` → `requestShutdown`）时先 `app.stop()` 再退出。监听地址三选：`--host <address>`、`--public`（`0.0.0.0`）、缺省回环；中继三件套 `--relay <url> --relay-id <id> --relay-key <key>`（缺省读 `run/relay-id` 与 `run/relay.key`，id 没有就现铸一枚）。升级路径上 `upgrades.upgrade` 写 `run/next-version.json` 并以退出码 75 退出（`requestExit`）。
- `agents-host stop`：读发现文件与本机令牌，连上后调 `host.shutdown`；没有 App 在跑不算错。
- `agents-host send`：确保这台数据根上的 App 在跑（不在就拉起），再投一句话（`--session` 按 id 或唯一的名字、`--priority`、`--source`、`--idempotency-key`，正文在 `--` 之后）。
- `agents-host acp`：确保 App 在跑，然后在 stdio 上说 ACP。
- `agents-host token create / list / revoke`：只开库操作凭证，不启动 App；`create` 打印的令牌只显示一次，库里只留 SHA-256。

## 十四、测试

`vitest`。`packages/sdk/test/bed.ts` 起一台内存 store 的真 `App`（`without: ["sqlite-store", "file-blobs"]` 换内存存储，只 `app.use` 可选插件；预装的不必手装）；`e2e-relay.test.ts` 与 `e2e-acp.test.ts` 要 `relay` / `host` 已构建。基线数字见 [`DEVELOPING.md`](DEVELOPING.md)。

## 十五、i18n

**原生语言是英语。** 用户可见的文案（日志、通知、抛给调用方的错误、设置项 `title` / `label`、ACP 客户端文案）以英文为源串写，经 `t(...)` 出：有 `app` 的地方用 `app.translator.t`，会话上下文用 `app.translator.at(where)`（语言取自该 scope 的 `settings.language`，每次调用现读，不是快照）；纯函数接一个 `t: Translator = passThrough` 参数（缺省返回英文源串并按参数填占位符），由调用方把自己手上的 `t` 传下来。中文译文在 `app/translator/zh.ts`（`Record<英文源串, 中文译文>`）；查表顺序是已登记的各语言表 →（`language` 为 `zh` 时）`zh.ts` → 英文源串；英文源串缺中文译文时 warn 一次并回落英文源串。`languageOf` 对未知语言标签警告一次并回落 `en`（空标签静默回落 `en`；语言标签按首段判断，如 `en-US` 记作 `en`）。`translator` 自己的 `[i18n] …` 诊断行固定英文，它不走 `t` 也不可能走。没有过渡表：调用点一律写英文源串。

**护栏。** `app/translator/i18nGuard.test.ts`（`pnpm --filter @ai-zen/agents-sdk run guard:i18n`）守三件事：生产源码里没有裸中文（显式跳过两处：`zh.ts` 本身与 `app/legacyLabels.ts` 那张旧中文 source label 的读取兼容表）；`zh.ts` 的键是英文源串、中文译文互不重复、占位符与源串一致；字面量 `t(...)` 的源串在 `zh.ts` 里必须有译文且占位符一致。没有基线文件：新增裸中文或漏译直接红。

**模型侧文案固定英文，不走 translator。** 工具描述、工具回给模型的结果与错误、隐藏消息的 source label、提示词模板、工具结果包装（`[output of ...]`）、`Session.ts` 的丢失工具结果原因、`scan-guard` 的拦截理由、`factory/` 里的端点与模型描述一律英文，不随 `settings.language` 切换。旧会话已持久化的中文 source label 由 `app/legacyLabels.ts` 的 `canonicalSourceLabel` 在读取侧认回现在的英文标签（`session/prompt.ts` 的 `isPromptRow` 判等与 `models/ir.ts` 的注入都走它），新写入一律英文常量。

**插件登记自己的文案。** 扩展点是 `app.translator.register(table)`：

```ts
app.translator.register({
  zh: { "English source": "中文译文" },
  en: { "English source": "Another English" },
});
```

键就是英文源串（所以英文不必登记，`en` 只在要覆盖源串时才写）。旧插件按中文源串登记时，`Translations.register` 用 `zh.ts` 的反向表把中文键映射到英文源串，并把同一份译文同时写到映射后的英文源与旧中文键上（映射不到的中文键原样保留），旧插件的覆盖仍能命中；面向插件作者的兼容说明在[插件文案](../docs/zh/sdk/plugins/i18n.md)里。查表顺序：已登记的各语言表 → 内置 `zh` 表（语言为 `zh` 时）→ 英文源串。登记在 `install` 里做，记进插件的作用域（`app.record`），`uninstall` 时撤回；`Translations` 的 deps 因此是 `Pick<App, "settings" | "hasService" | "log" | "record" | "seed">`，App 构造处直接把 `this` 传进去。

**设置项 `label` 在宿主侧翻。** `Settings.register` 的 `title` / `label` 写英文源串，`Settings.rowsIn` 按该层所在语言翻（`Settings` 收一个 `translatorAt(where)`，`SettingsPlugin` 传 `app.translator.at`），所以 `settings.get` / `settings.set` 发给客户端的 `label` 已经是当前语言，客户端不用猜。

**CLI：dotted 键。** `cli/src/i18n/{en,zh}.ts` 用稳定的键名（`session.notVisible`、`cmd.upgrade.remoteHost`、`stdio.savedSession`），界面文案一律 `t("key", params)`；`SUPPORTED_LOCALES` 为 `["en", "zh"]`、`DEFAULT_LOCALE` 为 `en`，当前语言缺 key 时先回落 `en` 词典，两本都没有才返回 key 本身。`stdio` 那一档与 TUI 一样先按偏好 / 系统语言定语言。`src/i18n/dict-guard.test.ts` 守中英词典一一对应、字面量 `t()` 的键在词典里、占位符一致与没有取不到的死键；`i18n-guard.test.ts` + `i18n-baseline.json` 守生产源码不许新增裸中文（P2 清理硬编码后清零基线）。两套机制不做强合：SDK 用源串当键是为了插件能就地登记自己新写的句子（源码即文案），CLI 用 dotted 键是因为那是它自家的界面、键名要稳。

**测试隔离。** SDK 的 translator 每次调用现读 `settings.language`：用例切语言就改设置文件，不靠模块级开关。CLI 是模块级 `currentLocale`，用例改过语言必须 `afterEach(() => setLocale(DEFAULT_LOCALE))` 复位；裸中文扫描都跳过 `*.test.ts(x)` 与 `test-support/`。

## 十六、命名与字段

- 实体字段（内存对象、持久化行与 payload、写盘 JSON、tRPC 投影、工具参数 schema、设置 key）一律 snake_case；函数、方法、本地变量、类型名、事件名保持 camelCase / PascalCase。协议字段（OpenAI / Anthropic / ACP / MCP）保持源协议拼写，只在各自适配器边界出现。
- 标识符 `<实体>_id`，行主键 `id`；时间用 `*_at`，行、内存、线上为 epoch 毫秒，写盘文件元数据为 ISO 字符串；错误码与拒绝原因 kebab-case；数量字段 `*_count`。
- 数据库结构版本现为 11（`meta.schema_version`；7 → 8 换 FTS 与行表结构并按 `app/legacy.ts` 的改名表迁旧字段，8 → 9 把 `auto_handoff` 布尔档改成 `off` / `on` / `smart` 三档，9 → 10 补建 `schedules` 表，10 → 11 补建会话/消息/收件箱查询索引）。数据代（`PRAGMA user_version`，现 2）不符的库拒绝打开、不归档不重建；结构版本不符的按「四、数据布局」的迁移或归档规则处理。
- 分层：core 只留与协议无关的纯判据（内容、工具调用配对与补位）；sdk 是规则、默认值、类型、schema 与映射的唯一来源；host 只做命令行、进程与装配，不再自带宿主守护与连接判据；cli 只做表现层，解析规则、设置默认与 DTO 类型从 sdk / core 引入。
