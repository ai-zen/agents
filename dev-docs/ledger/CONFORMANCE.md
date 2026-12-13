# 符合性账：TRD 每一条规范句，代码在哪儿

这一册只回答一件事：**`TRD.md` 说过的每一条规范句，代码里落在哪一处、差什么。** 一行一条规范句（不是一行一节），五列：条款、要求什么、代码落点、状态、差什么。判据是 `TRD.md` 开头那句裁定：代码与本文件不一致时，默认动作是改代码或请人重新裁定，不是把文档改成代码的样子 —— 所以这一册只记「代码还没照做」，不替文档改口。

与另外四册的分工：

- [`PROBLEMS.md`](PROBLEMS.md) 记**认账**：本仓「写错了或者少写了」的地方；
- [`DEFENSIVE.md`](DEFENSIVE.md) 记**过度防御**：把该报的错瞒成别的东西；
- [`CONTRACT-GAPS.md`](CONTRACT-GAPS.md) 记**线上差异**：本仓线上契约与旧版之间仍然不一样的地方；
- [`ACCEPTANCE.md`](ACCEPTANCE.md) 记**行为账**：旧版用户看得见的行为落到哪一行；
- 这一册只回答「**有没有按 TRD 做**」。同一条缺陷可能在这里留一行、在别处没有对应的账 —— 那几册问「缺了什么、说了什么、旧版怎样」，这一册问「TRD 要的那句话说没说到位」。

盘点那一刻的树：`HEAD` = `630ff2a0`（2026-12-13 18:21 UTC，`v4.5`）。这一册读了两遍，两遍之间写手把那几笔提交了：

- 第一遍（`0da1bd91`，18:06 UTC）：看到的是 `4f387a2f` 刚落地的 `AgentPlugin` → `AgentHooks` 改名，而 `Plugin` 类型、`plugins/` 目录、中间件的消费者都还没有；
- 第二遍（18:20 UTC 前后，工作区里还是改动；到 18:21 已经提交成 `80da5c85` / `85202e3e` / `1f070e32` / `630ff2a0` 四笔）：`Plugin` 与 `App.install` 在（`80da5c85`）、`Pipelines.hooks()` 折成 `AgentHooks` 并挂到执行体上（`85202e3e`）、`routes` 真合并进路由器（`1f070e32`）、`app/Plugin.test.ts` 与 `ACCEPTANCE` 那四行（`630ff2a0`）。

主表按**第二遍**记（写作那一刻的现状）；下面凡是写「写手正在改，见卷首那三笔」的格子，指的就是 `80da5c85` / `85202e3e` / `1f070e32` 这三笔 —— 我读的时候它们还在工作区里，没跑过构建与用例（这一册也没跑）。行号一律按第二遍那一刻；符号比行号稳。

**§6 那一节的数要按「我读到哪一刻」念**：这三笔把 §6 的「未实现」从 6 行降到 0 行，§2 与 §9 各降 1 行。

这一趟**不跑** `pnpm -r build` / `pnpm test` / 三套尺子（那棵树正在被改），只读代码、`grep`、必要时 `node -e` 数数。

---

## 二、主表

### §1 设计原则（8 条）

| TRD 条款 | 要求什么 | 代码落点 | 状态 | 差什么 |
|---|---|---|---|---|
| §1.1-1 单根 | 全仓只有一个上下文对象 `App`，没有第二个装配根、没有服务容器 | `packages/sdk/src/app/App.ts` 的 `App`（构造里 `new Sessions(this)` / `new Workspaces(this)` / `new Assets(this)` 都收根本身） | 符合 | — |
| §1.1-2 声明靠类型 | 模块写一个只列所需组件的 `Pick<App, …>`，字段只能是组件 | 31 个 `*Deps` 里 29 个是 `Pick<App, …>`；例外两处：`skills/SkillSource.ts:44` 的 `SkillDeps = App`、`subagents/SubAgentSource.ts:40` 的 `SubAgentDeps = App` | 部分 | 两处直接拿整根（文件头写了理由：只有真造的时候才知道要不要用）。「只列所需组件」那一半在这两处不成立 |
| §1.1-3 自取 | 装配时把根递进去，模块内部写 `this.app.xxx` | `Sessions` / `Session` / `Assets` / `McpConnections` 等的构造函数都把 deps 存成 `app`，用时 `this.app.<域>` 现取 | 符合 | — |
| §1.1-4 唯一注入点在根 | `AppDeps` 只放外部世界与可替换后端 | `App.ts` 的 `AppDeps`：`store` / `blobs` / `config` / `paths` + 两格可选 `versions` / `model` | 符合 | — |
| §1.1-5 判据：链不到就是根缺一格 | 「sdk 里任何一处要用的东西都必须能 `app.xxx.xxx` 链到」 | 反例在明面上：全局 `fetch`（5 文件 6 处）、`Date.now()`、`generateMessageId()`、`process.stderr` 各用各的 | 部分 | 这条判据与 §3.2「没有 clock/ids/log/fetch 这几格，各用各的」互相否掉；两条都在 TRD 里，见第四节第 19 条 |
| §1.2-1 奥卡姆 | 零使用的类型、方法、钩子、登记表都删 | `App.ts:135-138` 的 `events` / `pipelines` / `modules` / `routes` 四张登记表：`pipelines` 今天有消费者（`Sessions.ts:1450` 的 `session.agent.use(this.app.pipelines.hooks())`），`routes` 也有（`server/trpc.ts` 的 `mergeProcedures` 与 `server-client/hostApi.ts`）；`events` 零订阅者（`events.on(` 零调用），`modules` 零提供者（`provide(` 零调用） | 部分 | 四张表里两张已经长出消费者（写手正在改，见卷首那三笔）；`events` 与 `modules` 仍只有形状。「零使用就删」这一半在两张表上还不成立，它与 §6.1/§14 第二步「先在」的冲突见第四节第 20 条 |
| §1.2-2 一个事实一份形状；派生当场算 | 被持有两份的要合，派生值不落库 | `session/records.ts` 的 `sessionViewOf` 是视图唯一拼法；`queued` 现读 `agent.inboxSize`；两条阈值统一走 `handoff/thresholds.ts` 的 `thresholdsOf` | 符合 | — |
| §1.2-3 逻辑自洽 | 每件事只有一处实现 | 上名一处 `session/title.ts`、撤回一处 `Sessions.rewind`、进账一处 `Session.landsInLedger`、视图一处 `sessionViewOf`；没找到「同一动作两处实现」 | 符合 | — |

### §2 分层与依赖方向（4 条）

| TRD 条款 | 要求什么 | 代码落点 | 状态 | 差什么 |
|---|---|---|---|---|
| §2-1 依赖方向 | `core` ← `sdk` ← `host` 单向 | `grep -rn "@ai-zen/agents-host" packages/sdk/src` 只命中 `host/lifecycle.ts:33` 一个字符串常量 `HOST_PACKAGE`；`grep -rn "@ai-zen/agents-sdk\|@ai-zen/agents-host" packages/core/src` 零命中；`packages/host/src/index.ts` 从 sdk 取 | 符合 | — |
| §2-2 core 只认自己那份契约 | core 只认 `Agent` / `Model` / `Tool` / `AgentHooks` / `AgentNS` | `packages/core/src/index.ts` 的导出面：`AgentNS` / `Agent` / `Model` / `Tool` / `ToolCallContext` / `Message` / `Inbox` / `AgentError` / `applyChunk` / `Usage` / `AgentContext` / `AbortedToolRounds` / `AbortedMessages` / `Common` / `Tools/*` | 符合 | TRD 列的五项是这一份的子集（清单不全，见第四节第 24 条）；core 里没有 sdk/host 的符号 |
| §2-3 一域一目录 | `sdk/src/<域>/`，没有 `infra/`、没有 `modules/`、没有 service 层与 DTO 层 | `ls packages/sdk/src`：无 `infra/`、无 `modules/`（另有 `app/` `store/` `shared/` `link/` `server/` `server-client/` `acp/` `host/` 这几处非域目录，TRD 只禁那三类） | 符合 | — |
| §2-4 可选能力进 `plugins/<名字>/` | 可选能力不进域目录，一个插件包 = 一个插件入口 + 它全部配套代码，离开它产品仍能起来 | 第一颗在位：`packages/sdk/src/plugins/builtin-tools/index.ts`（`export const builtinTools: Plugin`，`install` 里登记出厂工具来源），`App` 构造里 `this.install(builtinTools)`；`guard/`、`handoff/`、`mcp/`、`skills/`、`subagents/`、`usertools/` 六处仍在域目录里 | 部分 | 写手正在改（见卷首那三笔）：旧版 14 颗里只搬成 1 颗插件包，另外六处可选能力还是域目录 + 工厂函数（`guardHooks` / `autoHandoffHooks` / `assetTransportHooks` / `hardLineOf`）。`plugins/` 今天只有 `builtin-tools/` 一个子目录 |

### §3 根（11 条）

| TRD 条款 | 要求什么 | 代码落点 | 状态 | 差什么 |
|---|---|---|---|---|
| §3.1-1 域九格 | `config` / `definitions` / `workspaces` / `sessions` / `notices` / `forms` / `assets` + 两个 MCP 口 | `App.ts:100-133`：九格全在，`mcp`（按目录现读）与 `mcpConnections`（按目录与服务器名记账）分开两格 | 符合 | — |
| §3.1-2 登记表五格 | `pipelines` / `events` / `modules` / `routes` / `sources` | `App.ts:135-140` | 符合 | — |
| §3.1-3 生命周期 | `start()` / `stop()` | `App.start()`（播种 → 读配置/定义/MCP）与 `App.stop()`（幂等，`settle()` 里先收会话再断 MCP） | 符合 | — |
| §3.1-4 不挂匿名订阅、不做跨域编排 | 跨域动作属于各自的活物或模块 | 没有匿名订阅（全仓 `app.on(` / `events.on(` 零处调用）；但 `App.stop()/settle()` 直接编排 `sessions.closeAll()` 与 `mcpConnections.disconnectAll()` 两个域 | 部分 | 「不做跨域编排」那一半在停机这一处不成立（次序有它的理由，写在同一处注释里；要么认它属于生命周期，要么把次序搬进一个模块） |
| §3.1-5 跨域动作归活物/模块 | 建会话、跑一次、交接、阈值、自动起名挂在活物或模块上 | `session/Sessions.ts`、`session/oneShot.ts`、`handoff/`（`Document` / `Swap` / `Auto` / `thresholds.ts`）、`guard/`、`session/title.ts` | 符合 | — |
| §3.2-1 `AppDeps` 只放外部世界 | `store` / `blobs` / `config` / `paths` + 可选 `versions` / `model` | `App.ts` 的 `AppDeps`，逐格对齐 | 符合 | — |
| §3.2-2 没有那几格 | 没有 `clock` / `ids` / `log` / `fetch` / `serve` | `AppDeps` 上确实没有这五格 | 符合 | — |
| §3.2-3 全局 `fetch` 今天四处 | `asset/filesApi.ts`、`models/EndpointModel.ts`、`builtin/GenerateImageTool.ts`、`builtin/DownloadFileTool.ts` | 今天 5 个文件 6 处：`asset/filesApi.ts:60`、`models/EndpointModel.ts:213`、`builtin/GenerateImageTool.ts:153` 与 `:221`、`builtin/DownloadFileTool.ts:75`、`host/lifecycle.ts:259` | 部分 | 数少了一处文件（`host/lifecycle.ts` 升 registry 询问），`GenerateImageTool` 是两处。性质不变：换个根格之前先改调用点 |
| §3.3-1 类型名一律 `<类名>Deps` | `<类名>Deps` | 31 个 `*Deps`；不合两处：`SkillDeps`（类叫 `SkillSource`）、`SubAgentDeps`（类叫 `SubAgentSource`） | 部分 | 名字与类名对不上的是那两处；其余 29 处逐字对上 |
| §3.3-2 内容一律是对 `App` 的类型体操 | 不手写第二份清单；挑不到的格说明根缺一格 | 同 §1.1-2：29 处 `Pick<App, …>`，2 处 `= App` | 部分 | 那 2 处不是「对 `App` 的类型体操」，是整根；结论（根缺不缺格）在那两处没法从类型上看出来 |
| §3.3-4 域成员是公开只读入口 | `Pick` 挑不出的私有成员说明根关门了 | 九格域成员都是 `readonly`；但 `App.provide()` 用 `(this as unknown as Record<string, unknown>)[name] = value` 往根上挂新格 | 部分 | `app.<name>` 那一格在类型上不存在（`Pick<App, "handoff">` 挑不到），读它只能靠 `as`；这就是「模块挂上去之后类型链不上」的现状 |

### §4 行与活物（21 条）

| TRD 条款 | 要求什么 | 代码落点 | 状态 | 差什么 |
|---|---|---|---|---|
| §4.1-1 两张表结构平行 | 每对都有一张必有的 rows 与一张有活物才有的 live | `Sessions.ts:169` 的 `live = new Map<string, Promise<Session>>()`；`Workspaces.ts:30` 同形；行在 `store` 那两组里 | 符合 | — |
| §4.1-2 两个访问口 | `row(id)` 拿行永远在，`get(id)` 拿活物可能不在 | `Sessions.row()` / `Sessions.mustRow()` + `Sessions.get()` / `wake()`；`Workspaces.get()` / `open()` | 符合 | — |
| §4.1-3 live 存 promise | 防止两处同时造两份 | 两张 live 表都是 `Map<string, Promise<…>>` | 符合 | — |
| §4.1-4 活物生命周期 | `Sessions.wake(id)` 造；`Session.kill()` 摘 agent、清 live、留行与历史 | `Sessions.ts:1097` 的 `wake()`；`Session.ts:201` 的 `app.sessions.forget(this.id)` | 符合 | — |
| §4.1-5 `Session` 不持有 `Workspace` 指针 | 按 id 现取 | `Session.ts:820` 的 `workspaceCwd()`：现读 `store.workspaces.get(row.workspaceId)` | 符合 | — |
| §4.1-6 `Session` ↔ `agent` 1:1 可强引用 | 唯一允许的强引用 | `Session` 上那一格 agent | 符合 | — |
| §4.1-7 记忆权威份一条 | 有活物读内存，没有活物读库 | `session/procedures.ts` 的 `historyOf` 两支（读库 / 读内存），`session.open` 同一个口 | 符合 | — |
| §4.1-8 哪几类进账由一处定 | `Session.ts` 的 `landsInLedger`，定稿与改判同一个判据；工具结果也落库 | `Session.ts:400`（定稿那一拍）与 `:435`（改判那一拍）都问 `landsInLedger`；`assistant` + `tool` / `function` 放行 | 符合 | — |
| §4.2-1 行形状一律 `<X>Row`（七个名字） | `WorkspaceRow` / `SessionRow` / `MessageRow` / `InboxRow` / `NoticeRow` / `AssetRow` / `CredentialRow` | 五个在：`workspace/records.ts:14`、`session/records.ts:132`、`store/Store.ts:40`、`notice/records.ts:33`、`asset/records.ts:38` | 部分 | `InboxRow` 叫 `InboxEntry`（`store/Store.ts:58`）；`CredentialRow` 没有 —— `CredentialsStore` 是空接口（`Store.ts:163`）。`grep -rn "InboxRow\|CredentialRow" packages/sdk/src` 零命中 |
| §4.2-2 行分核心字段与扩展字段 | `SessionRow` 核心是身份与会话自身的事实，扩展由模块声明 | `session/records.ts` 的 `sessionRowSchema`：核心十一格 + `ext: z.record(...)` | 符合 | — |
| §4.2-3 `AgentDefinition` 两条阈值属扩展 | 「不装哪个模块，它那几格就不存在」 | `definition/Definitions.ts:75` 的 `tokenThresholds` 是 `AgentDefinition` 的核心字段，一直存在 | 不符 | 会话行那三格已经进了 `ext`（`handoff/cells.ts`），定义上那两条还在核心字段上；「不装 guard 模块，定义上就没有阈值」今天做不到 |
| §4.2-4 线上视图不重抄行 | `sessionWireRowSchema = sessionRowSchema.extend(handoffCellsSchema.shape)`、`sessionViewSchema = …` | `session/records.ts`：两份 schema 逐字对上，交接三格由 `sessionWireRowOf` 从 `ext` 抬到顶格 | 符合 | — |
| §4.2-5 拼视图只有 `sessionViewOf` 一处 | `session.list` / `open` / `gates` / `continue` 与 `session.update` 的 `_session` 都读它 | `grep -rn "sessionViewOf" packages/sdk/src`：`records.ts` 定义、`procedures.ts`（四条）、`updates.ts:816`、`watch.ts:73`（两条 watch 片）全走它，没有第二处拼法 | 符合 | — |
| §4.3-1 `Store` 八组 + `batch` + `close` | `workspaces` / `sessions` / `messages` / `inbox` / `notices` / `assets` / `credentials` / `search` | `store/Store.ts:195-214`：八组 + `batch(work)` + `close()` 齐 | 部分 | `credentials` 那一组是空接口（`store/Store.ts:163` 的 `CredentialsStore {}`）：组在、契约不在 |
| §4.3-2 三个实现（内存 / sqlite / 文件） | 三份物理形状，没有一个漏到调用方 | `store/MemoryStore.ts`、`store/SqliteStore.ts` 两份 `Store` | 部分 | 「文件」那一份 `Store` 不存在（`FileBlobs` 是字节那一侧的 `Blobs` 实现）。两份并存，第三个实现缺 |
| §4.3-3 内存那份答不出 `pathOf` | `BlobStore.pathOf` 对内存恒 `undefined`；`SqliteStore(":memory:")` 顶不了它 | `store/Store.ts:228` 的 `pathOf`；`MemoryBlobs.ts:20` 交 `undefined`，`FileBlobs.ts:35` 交路径 | 符合 | — |
| §4.3-4 `app.store.extend("handoff", …)` 这一格先不建 | TRD 自己说「今天没有任何模块需要自己的表」 | 无（`grep -rn "extend(" packages/sdk/src/store` 零命中），与「先不建」一致 | TRD 已作废或待定 | 这一格是 TRD 自己押后的，不算差；将来交接要自己的表时再建 |
| §4.3-5 `sessions` 加一列 `ext TEXT`，核心格仍是真列 | 三个实现都支持这一列，扩展格不进索引 | `store/SqliteStore.ts:72-79`：`sessions` 是 `id` + `payload TEXT` + 四条 `GENERATED … json_extract(payload, …)`；`ext` 留在 payload 里，没有独立的 `ext` 列 | 不符 | 两处与 TRD 说的不是一件事：没有 `ext` 列；核心格是 payload 的生成列，不是写入的真列。「扩展格不进索引」那一半成立 |
| §4.3-6 模块注册「认领哪些键 + 怎么归一」 | `AppConfig` 与 `AgentDefinition` 两份人可编辑文件的键由模块认领，核心只认注册表 | 只有交接一处认领，硬写在 `handoff/cells.ts`（`HANDOFF_EXT_KEY = "handoff"` + `handoffCellsOf` + `DEFAULT_HANDOFF_CELLS`） | 部分 | 认领的**做法**在（会话行 `ext` 那一袋），**注册表**没有：没有 `app.modules` 之外的登记处，`AppConfig` 一侧根本没有认领机制 |
| §4.3-7 素材与端点关联落在 `assets` 组两格 | `putFile(assetId, endpointId, fileId)` / `fileIdOf(assetId, endpointId)`，唯一键是那一对 | `store/Store.ts:157-160`，实现在两份 `AssetsStore` 里（`MemoryStore` / `SqliteStore`） | 符合 | — |
| §4.3-8 字节走 `Blobs`，键由业务算 | 一份字节一份文件，内容摘要当键 | `store/Store.ts:220` 的 `Blobs`；`FileBlobs` / `MemoryBlobs` | 符合 | — |

### §5 能力的发现与装配（18 条）

| TRD 条款 | 要求什么 | 代码落点 | 状态 | 差什么 |
|---|---|---|---|---|
| §5.1-1 `Source` 三件事 | `discover` / `candidates` / `instantiate` + `id` | `workspace/Sources.ts` 的 `Source`（比 TRD 多一格可选 `forget`，见第四节第 17 条） | 符合 | — |
| §5.1-2 `id` 唯一 | 同名即重复，注册那一刻就抛 | `Sources.register()`：`注册名重名` 当场抛 | 符合 | — |
| §5.1-3 候选阶段不问权限 | 没有「问候选期间一律放行」的重入开关 | `Source.candidates()` 只交 `name` / `dimension` / `tool`（+ 两项可用性声明），没有权限入参 | 符合 | — |
| §5.1-4 来源登记在根上，按注册顺序不排序 | `app.sources.register(source)` | `App` 构造里那次序：一颗插件（`this.install(builtinTools)`）+ 六次 `register`（用户工具 → 技能 → MCP → 子代理 → 对等会话），`Sources.list()` 原样返回 | 符合 | — |
| §5.2-1 三道筛顺序固定 | 候选 → 可用性 → 权限 → 形态 → 实例化 | `workspace/Assembly.ts` 的 `assemble()`：文件头写着这次序，函数体逐段照做 | 符合 | — |
| §5.2-2 可用性由工具自己声明 | `requires` 与 `requiresModelInput` | `core/Tool.ts` 两格；`Assembly.availabilityOf()` 从候选或工具身上读 | 符合 | — |
| §5.2-3 权限判据只有一处 | 定义上 `{ allow }` 或 `{ deny }` 二选一，两列同现是错文档 | `definition/Permissions.ts` 的 `permissionsIn` / `verdictOf`，装配与 `Definitions` 两侧都走它 | 符合 | — |
| §5.2-4 形态来自装配路径或会话行 | `child` 看会话行的 `lineage`，它手上没有 `create_session` | `Sessions.ts:1527` 的 `shape: row.lineage === null ? "human" : "child"`；`Assembly.ts` 的 `EXCLUDED.child = [CREATE_SESSION_TOOL]` | 符合 | — |
| §5.2-5 形态那几张名单 | 一次性摘六把、subagent 摘自己、child 摘 `create_session` | `Assembly.ts` 的 `EXCLUDED` 四支都在（`ONE_SHOT_EXCLUDED` 六把；subagent 那把由 `SubAgentTool.ts` 自己摘） | 部分 | 代码齐了，说明没跟上：`Assembly.ts:31` 的文件头仍写「这一笔只实现 `human` 与 `one-shot` 两支的名单，`child` / `subagent` 的形状在这儿，名单随后补」 |
| §5.2-6 先筛后造 | 没放行的来源不去连、不去求值 | `assemble()` 最后一段才调 `source.instantiate({ names })`；候选只问一次 | 符合 | — |
| §5.3-1 `Assembly` 三格 | `tools` / `allowed` / `report`，`allowed` 与 `tools` 同一趟算出 | `Assembly.ts` 的 `Assembly`：`allowed` 由同一趟的 `allowed` 累加器交回（`perDimension` 也是它拼的） | 符合 | — |
| §5.3-2 每次唤醒现算，不缓存 | 不持有、不跨会话共用 | `Sessions.bootstrap()` 每次 `workspace.assembly(...)`；`Workspace.assembly` 只转发给 `assemble` | 符合 | — |
| §5.3-3 `report` 四种拒因 + 写一条日志 | 四种变体，同时写一条日志，对外成 `host.diagnostics` | 四种变体在 `Assembly.ts` 的 `Rejection`；`coreProcedures.ts` 的 `rejectionSchema` 与它同形 | 部分 | 「同时写一条日志」那一半不在：拒因本身不落 stderr（只有「同名被后注册者顶掉」与「来源报候选抛错」两处写 stderr） |
| §5.3-4 「目录里有、模型看不见」按需查 | `host.diagnostics(sessionId)`，不塞进打开会话的快照 | `api/coreProcedures.ts:104` 的 `host.diagnostics` → `Sessions.diagnostics()`（`Sessions.ts:1536`，同一段会话重装一遍取拒因） | 符合 | — |
| §5.4-1 发现按目录一次，三处触发 | 项目第一次被用到、一次性会话、显式刷新 | `Workspace.discover()`（`Workspaces.open` 里 `:116-118`）、`session/oneShot.ts:206`、`workspace/reload.ts:201` | 符合 | — |
| §5.4-2 刷新不重建活着的会话 | 装配是每次唤醒现算的值 | `reload.ts` 只重读盘 + `forget`/`discover`，整份文件不碰活物 | 符合 | — |
| §5.4-3 `workspace.reload` 做三件事 | 重读三份 → 先忘再发现 → 交回看见了什么；不重建、不中断、不叫醒 | `workspace/reload.ts` 的 `reloadWorkspace()`；回执由 `workspace/procedures.ts:205` 交出去 | 符合 | — |
| §5.4-4 「什么时候自动刷新」没有自动那一路 | 只有调用方显式发一次 | 只有 `workspace.reload` 一条过程，没有定时器/监视器 | 符合 | — |

### §6 插件模型（21 条，写手正在改这一节）

| TRD 条款 | 要求什么 | 代码落点 | 状态 | 差什么 |
|---|---|---|---|---|
| §6-1 三个词各有落点 | 插件 = 装配单位，模块 = `app.<name>`，插件包 = `plugins/<name>/` | 三个词今天都有落点：「插件」= `app/Plugin.ts` 的 `Plugin`，「模块」= `app/Modules.ts` 与 `App.provide`，「插件包」= `plugins/builtin-tools/` | 部分 | 写手正在改（见卷首那三笔）：词都落地了，但插件包只有一颗，「模块」那一档仍无提供者。另外 `AgentPlugin` 这个名字在 `4f387a2f` 前一小时还当着内核钩子集合，此刻已改名 `AgentHooks` |
| §6.1-1 `Plugin { id, requires?, install(app) }` | 契约就是这三格，不再有别的形状 | `packages/sdk/src/app/Plugin.ts:13` 的 `Plugin`：`id` / `requires?` / `install(app): void` 三格；`install` 为什么是同步的写在文件头 | 符合 | 写手正在改：这一格是这一趟里看着它从「无」变成「有」的（见卷首那三笔）；此刻 `install` 的调用方只有 `App.install` 与 `plugins/builtin-tools` |
| §6.1-2 口一 `app.pipeline(stage).use(mw)` | 干预 | `App.ts:324` 的 `pipeline()` → `Pipelines.use()`；折成钩子交执行体的是 `Pipelines.hooks()` | 符合 | 消费者刚长出来：`Sessions.ts:1450` 的 `session.agent.use(this.app.pipelines.hooks())`（写手正在改，见卷首那三笔） |
| §6.1-3 口二 `app.on(event, handler)` | 观察 | `App.ts:329` 的 `on()` → `Events.on()` | 符合 | 今天零订阅者，与 §6.4「两条流不从总线出去」自述一致 |
| §6.1-4 口三 `app.provide(name, factory)` | 贡献一个模块 `app.<name>` | `App.ts:334` 的 `provide()`（重名即抛，挂到 `modules` 与 `this` 两处） | 部分 | 口在，`grep -rn "\.provide(" packages/*/src` 零调用者；挂上去的那一格在类型上链不到（见 §3.3-4） |
| §6.1-5 口四 `app.routes.register(table)` | 贡献一组过程 | `app/Routes.ts` 的 `register()`（表形状改用 `api/Procedures.ts` 的 `ProcedureTable`）；读者两处：握手 `coreProcedures.ts:167` 的 `procedureNames()`、路由器 `server/trpc.ts` 的 `mergeProcedures`（`listen()` 传 `app.routes.list()`） | 部分 | 零注册者：口、合并、客户端那一侧（`hostApiOf(transport, routes)`）都在，今天没有一颗插件往里登记 |
| §6.1-6 `requires` 装之前就核 | 缺依赖或成环在装配期报错，不留到运行期 | `App.ts` 的 `install()`：重名抛、`requires` 里缺一颗就抛、`install` 自己抛的原样上抛；`app/Plugin.test.ts` 盯着这三件 | 符合 | 写手正在改（见卷首那三笔）；成环与缺依赖用同一句话（TRD 那一句成立，只是分不出是哪一种） |
| §6.2-1 洋葱模型 | 同一阶段按注册顺序，`next()` 前进入、后退出 | `app/Pipelines.ts` 的 `hooks()` + `runChain()`：链按登记顺序串起，`next()` 就是下一道；消费者 `Sessions.ts:1450` | 符合 | 写手正在改（见卷首那三笔）：我读的是代码与它的注释，`app/Plugin.test.ts` 有 3 条盯它，这一趟没跑 |
| §6.2-2 短路 | 返回结果且不调 `next()` 即结束该阶段 | 同一个 `runChain()`：中间件不调 `next()` 就返回，链到此为止，返回值就是这一阶段的返回值 | 符合 | 同 §6.2-1（未提交、未跑用例） |
| §6.2-3 「拒绝」形状 | 返回拒绝形状表示这一步没发生，core 报一条事实、不当失败 | 中间件返回字符串 → 回到 `dispatchHook` 就是一次拒绝（`DENIABLE_HOOKS` 那四档报 `denied` 事实，不当失败）；理由写在 `Pipelines.hooks()` 的注释里 | 符合 | 同 §6.2-1；「拒绝形状」仍是内核那个 `string`，中间件没有自己的形状 |
| §6.2-4 抛错交给该阶段调用方 | 中间件不自己吞 | `hooks()` 里没有 `try`：抛错直接交回内核（按钩子那一层处置），注释写明「在这里再包一层就成了两套处置」 | 符合 | 同 §6.2-1 |
| §6.2-5 列表安装期定、运行期不变 | 安装之后不许增删 | `Pipelines` 只有 `use`，没有删/改/清口；`of()` 交快照 | 符合 | — |
| §6.3-1 阶段名从 `keyof AgentHooks` 派生 | 注册表 channel 从钩子表派生，钩子有多少档阶段就有多少档 | `app/Pipelines.ts:10-12` 的映射类型 `{[K in keyof AgentHooks]: K extends \`on${infer Rest}\` ? Uncapitalize<Rest> : K}[keyof AgentHooks]` | 符合 | 写手正在改：`4f387a2f` 之前源类型叫 `AgentPlugin`，派生机制一直在，名字刚对上 |
| §6.3-2 按对象分命名空间 | 核心用 `workspace.*` / `session.*` / `agent.*`，模块开自己的（`handoff.trip`） | 阶段名是裸钩子名：`init` / `start` / `outerLoopStart` / `innerLoopStart` / `toolStart` / `toolEnd` / `idle` …（`Pipelines.ts` 的 `StageName`） | 不符 | 一个命名空间前缀都没有；`grep -rn "handoff.trip" packages/*/src` 零命中，模块没法在自己的命名空间下开阶段 |
| §6.3-3 只有内循环与外循环，没有「轮」「批」 | 外循环取件与收口，内循环一次请求与它的工具 | 阶段里只有 `outerLoopStart` / `outerLoopEnd` / `innerLoopStart` / `innerLoopEnd` | 部分 | 阶段表这一半成立；`Agent.ts` 里仍用「本批」这套词，私有方法叫 `runTurn`（`:1563`），「轮」这个单位还在代码的词汇里 |
| §6.4-1 事件名表留着，分隔符 `.`，主体叫 `agent` / `workspace` | 25 个名字 | `events.ts` 的 `AppEventName`：25 个名字，逐条与 TRD 名字表对上 | 符合 | — |
| §6.4-2 每个名字今天落在哪一片 | 表里 25 行各有一句落点 | 24 行对得上（`session/updates.ts` 的 14 变体 + `session/watch.ts` 三片 + `Sessions.announce` 那一处行通报） | 部分 | 线上多两片 TRD 的名字表里没有对应行：`_handoff`（`updates.ts:257`）、`_request_open`（`:270`）。见第四节第 14 条 |
| §6.4-3 状态灯只有一套口径 | 灯读视图三档（`working` / `pending` / `idle`，带「压着没跑」），`state_update` 只读轮边界与 `stopReason`（外加 ACP 的 `unknown`） | `session/records.ts` 的 `sessionViewSchema.state`；`updates.ts:505` 发 `running`、`:525/:528` 发 `idle` + `stopReason`；`state_update` 的取值域是 `running` / `idle` / `unknown` | 符合 | `399a1188` 刚把这一处收口 |
| §6.4-4 总线今天只有四个名字有发者 | `workspace.refreshed`、`form.requested`、`form.answered`、`definitions.changed` | `workspace/reload.ts:239`、`form/registry.ts:134` 与 `:197`、`definition/reload.ts:93`；其余 21 个名字 `emit` 零命中 | 符合 | — |
| §6.4-5 订阅是快照加变化 | 先说一次快照，再收变化，事实不重放 | `session.update` 挂上先发一片 `state_update`（不带 `stopReason`）；`session.watch` 第一片是 `snapshot`（次序照 `session.list`） | 符合 | — |
| §6.5 什么不该做成插件 | 核心路径与「将来可能有用」都不做成插件 | 判据今天落在装配次序上：`App` 构造里 `this.install(builtinTools)` 装在最前（内置最弱），`Sessions.ts:1450` 把插件中间件排在核心那几颗钩子**之后**（注释引 §6.5：核心路径不许被插件绕过） | 部分 | 判据在代码里有一处落点，但没有一处能拦住「有人把核心路径做成插件」；可选能力仍是域目录里的钩子工厂（`guardHooks` / `autoHandoffHooks` / `assetTransportHooks` / `hardLineOf`） |

### §7 模型与出网（8 条）

| TRD 条款 | 要求什么 | 代码落点 | 状态 | 差什么 |
|---|---|---|---|---|
| §7-1 三族 × 七个方言名，配置只写族名 | 一个形状知识：族名 | `models/registry.ts` 的 `MODEL_FAMILIES`：**8 个键** —— `chat-completions` / `openai-chat` / `deepseek-chat` / `zhipu-chat` / `opencode-go-chat` / `openai-responses` / `opencode-go-responses` / `anthropic-messages` | 部分 | 名字比 TRD 多一个（见第四节第 9 条）；「配置只写族名」那一半成立（`familyOf` 空串落缺省族） |
| §7-2 `ModelDeclaration` 是一名模型的事实 | 窗口、输出上限、能收哪些模态、会不会发工具调用、思考档位、思考以什么形式回来 | `core/Model.ts` 的 `ModelDeclaration` | 符合 | — |
| §7-3 三级解析只有一处 | 会话级覆盖 > Agent 定义 > 全局默认 | `models/resolveModel.ts` 的 `resolveModel()`：`sessionModelId` → `definition.modelId` → `config.defaultModel`，三支一处 | 符合 | — |
| §7-4 `AgentNS` 与模型无关 | 产出侧只交 `{ type: "image", assetId, … }` | `core/AgentNS.ts` 的 `AssetImageSection`；builtin 工具交 `AgentNS` 段，不判模型 | 符合 | — |
| §7-5 素材与端点一张表 | `(assetId, endpointId) → fileId`；有结论就跳过 | `asset/Assets.ts` 的 `fileIdOf` / `putFileId` / `uploadMissing` | 符合 | — |
| §7-6 请求体由方言转换，没有出网副本 | 方言是同步的，它不做 IO | `models/dialects.ts`：只有 `formatParams` / `formatReasoningLevel` 两个覆盖点，没有 `await` | 符合 | — |
| §7-7 出网那一刻零 IO | 先查表发 `file` 块，查不到拼 base64；没有 `file_id` 也发得出 | `asset/transport.ts:146` 的 `deps.assets.fileIdOf(...)`（只读内存），`AssetTransportDeps = Pick<App, "assets">` | 符合 | — |
| §7-8 前缀缓存两件事 | 同一 (资产, 端点) 请求体逐字节相同；消息按字段白名单重建 | 白名单在 `models/ChatCompletionsModel.ts:126`（「本地的消息 id、时间、用量一概不出去」） | 部分 | 那一份白名单只在 chat 面；`ResponsesModel` / `MessagesModel` 各自建体，没有一处共用的「出网字段」表 —— 三族各有各的一份，改一处漏两处没人报 |

### §8 工具（5 条）

| TRD 条款 | 要求什么 | 代码落点 | 状态 | 差什么 |
|---|---|---|---|---|
| §8-1 无状态单例 | 一个类一份实例，没有按目录实例化 | `builtin/BuiltinSource.ts` 的 `list` getter：`this.instances ??= TOOL_CLASSES.map(...)`，一台宿主一份，跨项目共用 | 符合 | — |
| §8-2 目录从调用上下文取 | `ToolCallContext`，不从构造参数取 | `core/ToolCallContext.ts` 的 `cwd` / `sessionId`；工具里读 `ctx.cwd` | 符合 | — |
| §8-3 其余依赖从根取 | `app.assets`、`app.images`、`app.config`、`app.log` | `builtin/BuiltinSource.ts` 的 `ToolDeps = Pick<App, "config" \| "assets">` | 不符 | 根上没有 `images`，也没有 `log`：`grep -rn "app\.images\|app\.log\b" packages/sdk/src` 零命中（会话里 `app.logical` 不算）。工具实际拿的只有 `config` 与 `assets` |
| §8-4 可用性由工具自己声明两项 | 那格域在不在、模型收不收那类输入 | `core/Tool.ts` 的 `requires` / `requiresModelInput`；`Assembly.availabilityOf()` 读它 | 符合 | — |
| §8-5 结果交 `AgentNS` 段 | 不判模型、不判方言 | `Tool.call` 交 `AgentNS.ToolResult` | 符合 | — |

### §9 模块（6 条）

| TRD 条款 | 要求什么 | 代码落点 | 状态 | 差什么 |
|---|---|---|---|---|
| §9-1 模块是挂在根上的具名服务，插件包是载体 | `app.<name>`，由 `plugins/<name>/` 那一颗装上 | 形状齐：`app/Modules.ts` 的 `Modules`、`app/Plugin.ts` 的 `Plugin`、`plugins/builtin-tools/` 那一颗 | 部分 | 写手正在改（见卷首那三笔）：载体只有一颗，而它一次都不 `provide`（`builtin-tools` 走的是「来源」那一格）；`handoff` / `guard` / `mcp` / `upgrades` / `crash` 五颗插件包一个都还没有 |
| §9-2 两个登记表在根上，读者是握手 | `app.modules` / `app.routes` 报给客户端 | `api/coreProcedures.ts:167-176`：`procedureNames()` 读 `app.routes.list()`，`host.initialize` 读 `app.modules.names()` | 部分 | 「唯一读者是握手」今天不成立：`server/trpc.ts` 的 `mergeProcedures` 与 `server-client/hostApi.ts` 也读 `routes`（写手正在改，见卷首那三笔） |
| §9-3 「`buildRouter` 不读 `routes`」 | TRD 说路由器不读登记表 | 反过来了：`server/trpc.ts` 的 `createHostApiRouter` 用 `mergeProcedures` 合并 `options.routes`，`listen()` 传 `app.routes.list()`；那个函数也不再叫 `buildRouter` | 不符 | 这与 §6.1 第四个口（「贡献：给服务器挂一组过程」）冲突：TRD 在 §6.1 与 §9 两处都写「路由器不读它」，写手按 §6.1 实现。要人裁定这两句改成什么（第四节第 16 条） |
| §9-4 表里五个模块今天一个都没挂 | `handoff` / `guard` / `mcp` / `upgrades` / `crash`（TRD 自述「是要长成的样子，不是现状」） | `app.modules.names()` 恒为空（`provide` 零调用者） | 未实现 | 握手那一栏恒为空，客户端按模块名开关入口的那一套没有可开关的东西；五个模块里四个的代码在（`handoff/` `guard/` `mcp/` `host/lifecycle.ts`），crash 没有 |
| §9-5 挂模块只有一个口 `app.provide` | 核心只认容器，不 import 任何模块的类型 | `App.ts:334` 的 `provide()` 在；但核心路径直接 import 了交接：`session/records.ts` `import { handoffCellsSchema, … } from "../handoff/cells.js"` | 不符 | 交接不是「挂上去的模块」，是硬接线：会话行的扩展格、`_handoff` 那一片、`Sessions` 的三格写口都直连 `handoff/` |
| §9-6 不装某个模块，核心代码里不出现它的名字 | 核心不出现模块名 | `handoff` 出现在 `session/records.ts`（`handoffCellsSchema`）、`Sessions.ts`（三格写口）、`Session.ts`（`_handoff` 订阅） | 不符 | 交接卸不掉：用户拿到的每一个会话行上都有那三格、每一条流上都有 `_handoff`，与「不装就没有」相反 |

### §10 线上契约（9 条）

| TRD 条款 | 要求什么 | 代码落点 | 状态 | 差什么 |
|---|---|---|---|---|
| §10-1 只有一张表，71 条 | `coreProcedures`，分节 23/24/6/4/3/3/3/2/1/2 | `api/coreProcedures.ts` 汇总 12 张域表；现数 **71**：`config` 23（14 + `config.agents.*` 6 + `config.mcp.*` 3）、`session` 24、`workspace` 6、`host` 4、`handoff` 3、`notice` 3、`asset` 3、`search` 2、`runtime` 1、`form` 2 | 符合 | — |
| §10-2 两条订阅 | `session.update` 14 个变体；`session.watch` 三片 | `session/updates.ts:150-404` 十四个 `sessionUpdate` literal；`session/watch.ts:35-43` 三片 | 符合 | — |
| §10-3 路由器与客户端都从表派生 | 自己不写任何一个过程名 | `server/trpc.ts` 的 `createHostApiRouter` 遍历 `procedures`；`server-client/hostApi.ts:98` 遍历 `coreProcedures` | 符合 | — |
| §10-4 三层分工 | host 只有一个入口与打包配置，其余全在 SDK | `packages/host/src/index.ts` 一次 `new App` + `runHostCli`；子命令/信号/收尾在 `sdk/src/host/cli.ts` | 符合 | — |
| §10-5 过线校验只有一处 | 入参与出参的 schema；借形状用 `borrowedSchema<T>()` | `server/trpc.ts`：`.input(spec.input)` / `.output(spec.output)`，订阅逐片 `output.parse`；`coreProcedures.ts` 的 `borrowedSchema<AgentNS.Message>()` | 符合 | — |
| §10-6 错误两套，分类七档由类型强制 | 域 `HostError` → 线上帧 → `ClientError` | `sdk/shared/hostError.ts` 的 `HostError`；`sdk/server/trpc.ts:95` 的 `Record<HostErrorCategory, TRPC_ERROR_CODE_KEY>`（七档缺一编译不过）；`sdk/server-client/errors.ts` 的 `clientErrorOf` | 符合 | 位置与 TRD 写的不一样（TRD 指 `packages/host/src/api/router.ts`），见第四节第 2 条 |
| §10-7 投递是 keyed 的 | `idempotencyKey`；重投不新增行、不加队列、不多跑一次；换内容报 `idempotency-key-mismatch` | `session/Session.ts` 的 `push()`：`:600-614` 查键、同内容就直接交回原 `messageId`、不同内容抛 `invalid-params` / `idempotency-key-mismatch` | 符合 | — |
| §10-8 契约两条规矩 | 形状回到内核原样优先于「只许加名字」；不许改窄、不许改名 | `updates.ts` 的 `user_message` / `agent_message` / `_subagent` 载荷是 `borrowedSchema<AgentNS.Message>()`；`session.history` 与 `session.open` 的 `messages` 都是整条 | 符合 | — |
| §10-9 客户端从握手拿过程名与模块名 | `host.initialize`；模块那一栏今天恒为空 | `coreProcedures.ts:167-176` | 符合 | 模块那一栏空着的原因是 §9-4，不是这一条 |

### §11 内核（10 条）

| TRD 条款 | 要求什么 | 代码落点 | 状态 | 差什么 |
|---|---|---|---|---|
| §11-1 驱动三样 | 外循环、内循环、收信箱 | `core/Agent.ts`：`start()` 的外循环挂在收信箱上 `for await`，内循环 `:1503` 的 `runTurn`，`Inbox` 是事件源 | 符合 | — |
| §11-2 `Agent` 常驻 | `start()` 不返回；`close()` 收尾；中止是另一条事件 | `Agent.start` / `stop` / `kill` / `abort`；状态是循环位置的派生 | 符合 | — |
| §11-3 状态三格 | `working` / `pending` / `idle`；`pending` 与「暂停取件」是两件事 | `core/AgentNS.ts:276` 的 `AgentState`；`isInboxInputPaused` / `isInboxOutputPaused` 另两格 | 符合 | — |
| §11-4 `use(plugin)` 改名 `use(hooks)` | — | `Agent.ts:730` 的 `use(hooks: AgentHooks)` | 符合 | 写手刚改：`4f387a2f` |
| §11-5 `DENIABLE_HOOKS` 导出，注册表读它 | 从私有变导出，不复制那一份事实 | `Agent.ts:503` 导出 `DENIABLE_HOOKS`（四档） | 部分 | 导出那一半在；「注册表读它」那一半不在：`app/Pipelines.ts` 不读它（今天也没有注册表读它的地方） |
| §11-6 `prepared` 移出，`ChatRequest.messages` 是内核那一条 | 没有出网副本 | `grep -rn "prepared" packages/core/src` 零命中；`core/Model.ts:60-64` 的 `ChatRequest.messages: readonly AgentNS.Message[]` | 符合 | — |
| §11-7 流式发增量原件，拼装只有一份 | `AgentNS.Delta` + `applyChunk` | `core/applyChunk.ts:34` 导出；`Agent.ts:1605` 与 sdk 侧注释都用它作唯一判据 | 符合 | — |
| §11-8 钩子分两类，那一格事实由 core 导出 | 注册表读它、不复制 | 同 §11-5 | 部分 | 与 §11-5 同一条缺口：`DENIABLE_HOOKS` 导出之后没有读者 |
| §11-9 队列在内存，库是它的账 | 入队写一行、取件删一行、清空删一段 | `Session.push` 的 `store.inbox.insert`（`:646`）、取件 `store.inbox.delete`（`:359`）、清空 `store.inbox.clear`（`:678`） | 符合 | — |
| §11-10 中断之后怎么处置由配置给 | 半截消息与开了头的工具轮各一条策略，中间不再有一层缺省 | `config/Config.ts:446-463` 的 `abortedMessageStrategy` / `abortedToolRoundStrategy` / `abortedToolRoundReason` | 符合 | — |

### §12 宿主（3 条）

| TRD 条款 | 要求什么 | 代码落点 | 状态 | 差什么 |
|---|---|---|---|---|
| §12-1 只留一个 `new App`，其余全是打包 | — | `packages/host/src/index.ts`：一次 `new App({...})`，其余交 `runHostCli` | 符合 | — |
| §12-2 子命令/信号/生命周期/发现文件/ACP/客户端连接一行都不在 host | 分别落在 `sdk/src/host/`、`server/`、`server-client/`、`acp/` | `find packages/host/src -type f` 只有 `index.ts`；对应目录都在 sdk 里 | 符合 | — |
| §12-3 出厂清单属于产品，不进 sdk 的业务层 | 端点、模型、图片模型、出厂定义、恢复出厂 | `packages/sdk/src/config/factory.ts`（端点/文本模型/图片模型/默认定义/默认 sub-agent/默认 mcp 六样）+ `config/opencode-go.ts`（19 条模型） | 不符 | 全套出厂清单在 sdk 的业务层里；「属于产品」指哪一个包，今天没有那个包 |

### §13 用例预算（4 条）

| TRD 条款 | 要求什么 | 代码落点 | 状态 | 差什么 |
|---|---|---|---|---|
| §13-1 每域 0~2 条，装配与连接两处放宽 | 预算而不是覆盖率 | 17 个 `*.test.ts`、85 条用例：`mcp/` 5 文件 41 条、`server-client/` 5 文件 24 条、`link/errors.test.ts` 6 条、`store/SqliteStore.test.ts` 4 条、`server/trpc.test.ts` 3 条、`i18n/dict-guard.test.ts` 2 条、两个 `version.test.ts` 各 1 条、写手新加的 `app/Plugin.test.ts` 3 条 | 不符 | `mcp` 一个域 41 条，是「0~2 条」的二十倍；「连接那一处放宽」只解释得了 `server-client`，解释不了 `mcp`（那是 MCP 域自己的配置、工具、任务桥、过程） |
| §13-2 不设覆盖率门槛 | — | 没有覆盖率配置（`vitest.config.ts` 里无 threshold） | 符合 | — |
| §13-3 不写三类（断言接线 / 断言校验会抛错 / 断言规则本身） | 只写「人会做错、且错了没人发现」的事 | `link/errors.test.ts` 6 条扫「码表与源码里的抛点一致」；`server/trpc.test.ts` 3 条是接线的两个方向 | 部分 | 前两类的等价物在：`errors.test.ts` 断言的是规则本身（表 vs 源码）、`trpc.test.ts` 断言的是接线（表上有名字实现表要跟上） |
| §13-4 必须有跨进程真流程 | 起宿主、连上、发一句话、收到流 | `scripts/vslice.mjs`（纵切，`agents-host serve` + ws + 一句话一条流）；`scripts/acp-smoke.mjs` | 符合 | 它在脚本里，不在 vitest 里 —— TRD 没要求跑在哪，只要求「必须有」 |

### §14 实施顺序（7 条）

| TRD 条款 | 要求什么 | 代码落点 | 状态 | 差什么 |
|---|---|---|---|---|
| §14-1 没有总账不许开工 | 账的形状是 `ACCEPTANCE.md` 每一行 → 新实现位置或判词 | `dev-docs/ledger/ACCEPTANCE.md`（640 行，主表 379 行） | 符合 | — |
| §14-2 答不出「还剩多少」的进度不是进度 | 每搬一块登记一次 | `ACCEPTANCE.md` 主表 379 行里 **158 行**的落点仍写着「待落点」 | 部分 | 账在，但四成的行还没有新实现位置；「还剩多少」今天答得出的是「158 行没落」（这一册写作时是 162 行 —— 另一条会话正在改那册，数会动） |
| §14-4 第二步立骨架 | `App` 四组登记表 + 域入口；`Workspaces`/`Sessions` 各有 rows/live（这次是 live 表加行表）；`Store` 八组齐；里面没有一行业务 | `App.ts` 的四组登记表与九格域；`Sessions.ts:169`/`Workspaces.ts:30` 的 live；`store/Store.ts` 八组；但 `App` 构造里已经有七次 `sources.register(...)` 的业务次序 | 部分 | 骨架在，`credentials` 那一组是空的；「里面没有一行业务」在 `App` 构造那一处不成立（登记次序就是产品次序，注释里也这么说） |
| §14-5 第三步一条纵切 | 起 `agents-host serve`、经 ws 调一条过程、发一句话收到一条流 | `scripts/vslice.mjs` | 符合 | — |
| §14-6 第五步每搬一块登记一次 | 块完成即登记 | 同 §14-2 | 部分 | 158 行未落点（写作时 162） |
| §14-7 第六步 cli 仓当轮接上 | 契约冻结之后接上，接完再跑一次纵切 | 本工作区里没有 `reference/cli`，本仓只有 `ledger/CLI-PORTING.md` 的准备 | 未实现 | 客户端仓不在这里：接没接、接完跑没跑，本仓答不出来。这一条是「本仓之外」的一条，记在这里只是为了让账完整 |
| §14-8 第七步全部搬完再谈用例整理 | 用例整理排在搬运之后 | 用例已经在写（85 条、17 个文件），搬运未完成（ACCEPTANCE 主表 158 行的落点还写着「待落点」） | 部分 | 次序反了：用例先于搬运 |

### §15 待定 / §16 非目标（5 条）

| TRD 条款 | 要求什么 | 代码落点 | 状态 | 差什么 |
|---|---|---|---|---|
| §15 素材内存缓存的上界与淘汰待定 | 等用户拍板 | `asset/Assets.ts:32`：「上界与淘汰这一笔不做：一律不淘汰」，只有引用归零那一条删除路径 | TRD 已作废或待定 | 与「待定」一致，不算差；判它是「一律不淘汰」还是「按活着的会话引用集合算」需要人拍 |
| §16-1 不为「将来可能有用」预留结构 | — | `pipelines` 与 `routes` 今天都有消费者（`Sessions.ts:1450`、`server/trpc.ts`）；`events` 零订阅者、`modules` 零提供者 | 部分 | 两张表已经不是预留结构了（写手正在改，见卷首那三笔）；`events` 与 `modules` 仍是。三条要求（§1.2 奥卡姆 / §6.1 / §14 第二步）在 TRD 里互相否掉，见第四节第 20 条 |
| §16-2 不做多装配根、服务容器、DI 容器 | — | 只有 `App` 一个根；`Modules` 是具名服务表，不是 DI 容器 | 符合 | — |
| §16-3 不在核心代码里出现任何模块的名字 | — | `grep -rni "handoff\|guard\|mcp\|notice\|workspace" packages/core/src`：只有 `AgentContext.ts:17` 一处注释举了 `call_mcp_tool` 当工具名例子 | 符合 | 那一处是注释里的工具名，不是模块 |
| §16-4 不在代码注释里立规矩 | 注释只写这里会出什么错 | 全仓注释用的是同一档写法（「这里会出什么错：…」就是陷阱与前提） | 符合 | — |

### §17 ACP 入口（8 条）

| TRD 条款 | 要求什么 | 代码落点 | 状态 | 差什么 |
|---|---|---|---|---|
| §17-1 翻译进程，不持业务状态 | 只留 ACP 连接状态、`sessionId` 直通、「本连接上哪些会话活跃」 | `packages/sdk/src/acp/`（`agent.ts` 564 行 + `dialect.ts` + `failures.ts` + `promptText.ts`） | 符合 | — |
| §17-2 发现与拉起 | 先读发现文件再 `kill(pid, 0)` 探活；没有或不活就自己后台拉起，stdout+stderr 进 `acp-spawn.log` | `server-client/ensureHost.ts`（`SPAWN_LOG = "acp-spawn.log"`、`process.kill(-pid, "SIGTERM")`）、`hostLink.ts`、`server/HostFile.ts` | 符合 | 发现文件名不是 TRD 写的 `run/host.json`，是 `run/host.v2.json`（见第四节第 15 条） |
| §17-3 两条 stdio 纪律 | `stdout` 只有 ACP 帧；日志一律 `stderr` | `acp/acp.ts:4` 用 `ndJsonStream`（`@agentclientprotocol/sdk/experimental/v2`）；日志走 `process.stderr` | 符合 | — |
| §17-4 七条会话方法齐 | `initialize` / `session/new` / `session/prompt` / `session/cancel` / `session/update` / `session/list` / `session/resume` / `session/close`（切不开） | `acp/agent.ts`（含 `session/resume` 的重挂与 `streamEnded` 的 `unknown`） | 符合 | — |
| §17-5 不做的一律 `-32601` / `-32602` | 不假装支持 | `acp/failures.ts`（`CODE_OF_CATEGORY` 七档、`invalidParams`） | 符合 | 那一份是 `Record<string, number>`，不是 TRD §10 那种七档类型强制；取值上七档齐全 |
| §17-6 不广告 `configOptions` | 一广告 `set_config_option` 就成必须实现 | `acp/agent.ts:148` 的注释与能力声明：只有 `session: {}` 那一格 | 符合 | — |
| §17-7 用官方 SDK，不手写协议 | `@agentclientprotocol/sdk` 的 `experimental/v2` | `acp/acp.ts:4`、`acp/agent.ts:34`、`acp/failures.ts:7` 都从那个入口取 | 符合 | — |
| §17-8 错误句子分两类 | 宿主来的用我们的成品句（只借 SDK 的码数）；请求本身不成立那几类由 SDK 英文原句接管 | `acp/failures.ts` 的 `fromHostError`（只借 `CODE_OF_CATEGORY` 的码数与 `message`）+ `invalidParams` | 符合 | — |

### 附录 A 文风与文案（3 条）

| TRD 条款 | 要求什么 | 代码落点 | 状态 | 差什么 |
|---|---|---|---|---|
| §A.1 散文 | 完整句子、第三人称、不用「你」「我们」、不用加粗强调 | 跨线句子是成品句（`HostError` 的中文）；进程日志是 `<事实>: <上下文>` 的英文整句 | 部分 | 代码注释里有 5 处用「你」（`Sessions.ts:1335`、`skills/SkillSource.ts:124`、`mcp/McpSource.ts:156`、`mcp/McpTaskNotice.ts:59`、`mcp/mcpTools.ts:9`）；`grep -rn "你" packages/sdk/src packages/core/src` 共 10 处 |
| §A.3 三类文本 | 用户可见文案按当前语言渲染、跨 wire 成品句是中文；进程日志英文；命令行英文 | `i18n/` 的 `t()`（键就是中文原文）+ `shared/hostError.ts` 的中文成品句；`process.stderr.write` 的英文日志 | 符合 | — |
| §A.4 措辞 | `<事实>: <上下文>`，值用双引号，保留 `cause` | 例：`Cannot resolve the workspace directory of session "…": …`（`Session.ts:825`）；`shared/document.ts` 的 `describe(cause)` 保留原始错误 | 符合 | — |

### 附录 B 失败码（10 条）

| TRD 条款 | 要求什么 | 代码落点 | 状态 | 差什么 |
|---|---|---|---|---|
| §B-1 声明只有一处 | `HostError(category, code, message, details?)` 与 `internalError(cause)` | `packages/sdk/src/shared/hostError.ts` 的 `HostError` 与 `internalError` | 符合 | — |
| §B-2 过线那一层三样 | `foldFailure` / `CODE_OF_CATEGORY` / `errorFormatter` | 三样都在，但在 `packages/sdk/src/server/trpc.ts`（`:69` / `:95` / `:147`），不在 TRD 写的 `packages/host/src/api/router.ts` | 部分 | 内容对得上，位置对不上：`packages/host/src/api/` 整个目录不存在（与 §12「host 只留一个入口」一致，TRD 没跟上） |
| §B-3 码表只有一处声明 | `link/errors.ts` 的 `HOST_ERROR_CODES` / `BOUNDARY_CODES` | `packages/sdk/src/link/errors.ts`（186 行）：`HOST_ERROR_CODES` 71 行 + `SECOND_CATEGORY_OF` 2 行 + `BORROWED_CODES` 6 个 + `BOUNDARY_CODES` 2 条 | 符合 | — |
| §B-4 「这三处今天还没写」 | TRD 那段说三处都还没写，只是「设计」 | 三处都已写并在跑：`link/errors.ts`、`server/trpc.ts`、`server-client/errors.ts` | TRD 已作废或待定 | TRD 那一段是 2026-12-11 的现场记录，今天不再成立，见第四节第 6 条 |
| §B-5 七个分类折成 ACP 码一处 | `packages/host/src/acp/failures.ts` 的 `CODE_OF_CATEGORY` | `packages/sdk/src/acp/failures.ts:23-31`，七档齐全 | 符合 | 位置从 host 搬到 sdk（第四节第 3 条） |
| §B-6 业务码 67 个 / 69 组合 | `invalid-params` 43 / `not-found` 17 / `unsupported` 3 / `busy` 5 | 现数 `HOST_ERROR_CODES` 71 行：`invalid-params` 40 / `not-found` 16 / `unsupported` 3 / `busy` 5 / `internal` 7（其中 6 个借来的 + `model-not-completable`） | 部分 | 差额正好两条：`input-invalid` 与 `procedure-missing` 今天单列在 `BOUNDARY_CODES`（来路是 tRPC 边界，不是谁的抛点）。43+17 与 40+16 说的是同一批码，分栏不同；合计仍对得上 67 |
| §B-7 认不出来的失败落到 `internal` | — | `server/trpc.ts` 的 `foldFailure` 末尾 `internalError(cause)` | 符合 | — |
| §B-8 `internalError` 沿用 `AgentError.code` | 五个码 + 字符串 `internal` | `BORROWED_CODES`（`internal` / `request-failed` / `stream-failed` / `closed` / `input_paused` / `asset-unsupported`） | 符合 | — |
| §B-10 线上那一帧的字段表 | `message` / `code` / `data.code` / `data.path` / `data.httpStatus` / `data.hostCategory` / `data.hostCode` / `data.hostDetails` / `data.stack` | `server/trpc.ts:147-165`：`code`、`message`、`data.code`、`httpStatus`、`hostCode`、`hostCategory`、`hostDetails`（无细节时整格不出现） | 符合 | — |
| §B-11 客户端那一格 | `ClientError`（分类 + 业务码 + 成品句 + `connection_lost`） | `server-client/errors.ts`：`ClientError`、`clientErrorOf`、`CONNECTION_LOST_CODE` / `CONNECTION_LOST_CATEGORY` | 符合 | TRD 第五节说「这一处今天还没写」，已经写了（与 §B-4 同一条） |

---

## 三、按状态汇总

主表 **161 行**（TRD 17 节 + 两个附录，逐条规范句）：

| 状态 | 行数 |
|---|---|
| 符合 | 111 |
| 部分 | 36 |
| 不符 | 9 |
| 未实现 | 2 |
| TRD 自己已作废或待定 | 3 |
| 合计 | 161 |

按节：§1 8（符合 5 / 部分 3）、§2 4（符合 3 / 部分 1）、§3 11（符合 6 / 部分 5）、§4 21（符合 14 / 部分 4 / 不符 2 / 待定 1）、§5 18（符合 16 / 部分 2）、§6 21（符合 14 / 部分 6 / 不符 1）、§7 8（符合 6 / 部分 2）、§8 5（符合 4 / 不符 1）、§9 6（部分 2 / 不符 3 / 未实现 1）、§10 9（符合 9）、§11 10（符合 8 / 部分 2）、§12 3（符合 2 / 不符 1）、§13 4（符合 2 / 部分 1 / 不符 1）、§14 7（符合 2 / 部分 4 / 未实现 1）、§15 1（待定 1）、§16 4（符合 3 / 部分 1）、§17 8（符合 8）、附录 A 3（符合 2 / 部分 1）、附录 B 10（符合 7 / 部分 2 / 作废 1）。

§6 那一节的数要按「我读到哪一刻」念：写手在半小时里把 `Plugin` 类型、`App.install`（重名 / 缺依赖 / `install` 抛错）、`plugins/builtin-tools/` 第一颗插件包、`Pipelines.hooks()` 与 `runChain`（中间件五条语义）、`mergeProcedures`（路由器与客户端合并 `app.routes.list()`）都写了出来。主表按最终快照记（见卷首那三笔），所以 §6 的「未实现」从 6 行降到 0 行，§2 与 §9 各降 1 行 —— 这几处的「差什么」里都写了「写手正在改，见卷首那三笔」。

### 未实现 + 不符 共 11 行，按「会不会让用户看见」排序

排在前面的，是「今天就有一个人在界面上看得见」的；排在后面，是「要等到某件还没发生的事」才看得见。判据只有一条：**今天打开客户端，这个人会不会撞上它。**

1. **§14-7 第六步 `cli` 仓当轮接上 —— 未实现。** 差什么：客户端仓不在这个工作区，本仓答不出「接没接」；今天没有任何客户端能确认连得上这台宿主。
2. **§9-4 五个模块一个都没挂 —— 未实现。** 差什么：`app.modules.names()` 恒为空（`provide` 零调用者），握手报给客户端的模块栏是空数组，客户端按模块名开关的那些入口今天没有可开关的东西。
3. **§9-6 不装某个模块，核心代码里不出现它的名字 —— 不符。** 差什么：交接是硬接线（`session/records.ts` 直连 `handoff/cells.ts`），卸不卸得掉这件事不由装没装模块决定；用户拿到的每一行会话、每一条流上都带着交接那三格与 `_handoff`。
4. **§9-5 挂模块只有一个口 `app.provide` —— 不符。** 差什么：口在（`App.ts` 的 `provide()`），但核心路径绕过它直连交接；「核心只认容器」今天对交接不成立。
5. **§9-3「路由器不读 `routes`」—— 不符。** 差什么：写手按 §6.1 的第四个口把 `app.routes.list()` 合并进了路由器（`mergeProcedures`）与客户端（`hostApiOf`），TRD §6.1 与 §9 那两句「路由器不读它」现在是反的。
6. **§4.2-3 `AgentDefinition` 两条阈值属扩展 —— 不符。** 差什么：`Definitions.ts:75` 的 `tokenThresholds` 是核心字段，不装防护模块那两格也在；「不装就没有」在定义这一侧做不到，用户看到的防护线永远有一份。
7. **§6.3-2 按对象分命名空间 —— 不符。** 差什么：阶段名是裸钩子名（`init` / `toolStart` / `outerLoopStart`），`handoff.trip` 这类模块自开的阶段写不进去（编译不过）；模块想干预只能挤内核那几档。今天零消费者，是最便宜的时刻。
8. **§8-3 工具依赖从根取（`app.images` / `app.log`）—— 不符。** 差什么：根上没有这两格（`grep -rn "app\.images\|app\.log\b"` 零命中），工具实际拿的是 `Pick<App, "config" | "assets">`；这一条是文档指错门，改文档要人点头。
9. **§12-3 出厂清单属于产品，不进 sdk —— 不符。** 差什么：端点、19 条模型、图片模型、出厂定义、默认 MCP 全套都在 `sdk/src/config/factory.ts` 与 `opencode-go.ts`；「产品」那个包今天不存在。
10. **§13-1 每域 0~2 条用例 —— 不符。** 差什么：今天 85 条、17 个文件（含写手新加的 `app/Plugin.test.ts` 3 条），`mcp` 一个域 41 条；「连接那一处放宽」只解释得了 `server-client` 那 24 条。

第 11 条不进前十条：**§4.3-5 `sessions` 的 `ext` 列与核心格的真列** —— 不符，但那是存储实现的细节（`payload` + 生成列），用户在界面上看不见。

其余 36 行「部分」是「一半在」的，不列在这里 —— 每行的「差什么」就是缺的那一半。

---

## 四、TRD 自己与代码对不上的地方

这一节只记录、不改 TRD：TRD 是裁定，改它要人点头。每条写「TRD 说的位置 / 今天的事实」。

1. **`AgentHooks` 这个名字。** TRD §2、§6.3、§11 全篇用 `AgentHooks`；到 2026-12-13 18:06（`4f387a2f`）之前代码里叫 `AgentPlugin`。今天已一致 —— 记在这里是因为这一册 §6.3 那一行是「写手正在改」的结果，不是一开始就对。
2. **`packages/host/src/api/router.ts` 不存在。** 附录 B 开头、第一节、第三节都指它（`foldFailure:45-55`、`CODE_OF_CATEGORY:65-73`、`errorFormatter:105-122`）。今天的这三样在 `packages/sdk/src/server/trpc.ts:69` / `:95` / `:147`。
3. **`packages/host/src/acp/failures.ts` 不存在。** 附录 B 第一节指它（`CODE_OF_CATEGORY:26-34`）。今天在 `packages/sdk/src/acp/failures.ts:23-31`。
4. **`packages/host/src/acp/hostClient.ts` 不存在。** 附录 B 第五节指它（`:136-145`、`:482-503`）。今天在 `packages/sdk/src/server-client/hostClient.ts`。
5. **`packages/host/src/lifecycle.ts` 不存在。** 附录 B 第二节两处指它（`version-invalid:166-172`、`version-not-available:178-184`）。今天在 `packages/sdk/src/host/lifecycle.ts`。
6. **附录 B 开头那段「设计，不是现状」。** 它说 `link/errors.ts` / `server/trpc.ts` / `server-client/errors.ts` 三处「今天还没写」，并说「2026-12-11 有一条改动把『这四个路径一个都不存在』写成『设计作废』，那一步是错的」。今天三处都写了（`link/errors.ts` 186 行、`server/trpc.ts` 331 行、`server-client/errors.ts` 157 行），这一段已经过期；它当年防的那件事（把「没搬回来」读成「不要」）今天换成另一种风险：读者会按「还没写」去找不存在的缺口。
7. **§3.2「全局 `fetch` 今天直接调的地方有四处」。** 今天 5 个文件 6 处：`asset/filesApi.ts:60`、`models/EndpointModel.ts:213`、`builtin/GenerateImageTool.ts:153` 与 `:221`、`builtin/DownloadFileTool.ts:75`、`host/lifecycle.ts:259`。多出来的是升级询问那一条，以及 `GenerateImageTool` 的第二处（拉生成出来的图）。
8. **§8「其余依赖从根取（`app.assets`、`app.images`、`app.config`、`app.log`）」。** 根上没有 `images` 这一格（没有图片域），也没有 `log` 这一格（§3.2 明说日志不在根上）。工具今天拿的是 `Pick<App, "config" | "assets">`。
9. **§7「三个族 × 七个方言名」。** `MODEL_FAMILIES` 今天 8 个键：`chat-completions` / `openai-chat` / `deepseek-chat` / `zhipu-chat` / `opencode-go-chat` / `openai-responses` / `opencode-go-responses` / `anthropic-messages`。多出来的那一个要么 TRD 少数了，要么有一个该删 —— 这要人裁。
10. **§4.2 行名 `InboxRow` / `CredentialRow`。** 今天没有这两个类型：收件箱那一行叫 `InboxEntry`（`store/Store.ts:58`），凭据只有空接口 `CredentialsStore`（`:163`），没有行类型。
11. **§4.3「三个实现（内存 / sqlite / 文件）」。** 今天两份 `Store`：`MemoryStore` 与 `SqliteStore`。文件那一份只有字节侧（`FileBlobs`），没有 `FileStore`。
12. **§4.3「`sessions` 加一列 `ext TEXT`（JSON）……核心格仍是真列」。** 今天 `sessions` 是 `id` + `payload TEXT` + 四条 `GENERATED … json_extract(payload, …)`（`SqliteStore.ts:72-79`）：`ext` 在 payload 里、没有独立列，核心格是生成列而不是写入的真列。
13. **§6.3「模块开自己的（`handoff.trip`）」。** `grep -rn "handoff.trip" packages` 零命中：阶段名今天没有命名空间这一层，`handoff.trip` 是一个还不存在的形状。
14. **§6.4 名字表 25 行 vs 线上 14 个变体。** 有 25 个名字要落，线上只有 14 片；其中 `_handoff`（`updates.ts:257`）与 `_request_open`（`:270`）两片在名字表里没有对应行（名字表里也没有 `handoff` 这个名字）。TRD 自己说「带 `_` 前缀的变体是 ACP 给实现自留的位置」，但没记这两片是谁落的。
15. **§17.1「先读 `<数据根>/run/host.json`」。** 这一版读的是 `run/host.v2.json`（`sdk/src/host/paths.ts:16`、`server/HostFile.ts:4` 写着「旧版那一份 `host.json` 不碰」）。同一个目录下还有 `token.v2`、`next-version.v2.json`。
16. **§9「`buildRouter` 也不读 `routes`」与 §6.1「路由器不读它」。** 两句话说的都是「路由器不读登记表」。今天反过来了：`server/trpc.ts` 的 `createHostApiRouter` 用 `mergeProcedures` 合并 `app.routes.list()`，`listen()` 把它传进去，客户端 `hostApiOf(transport, routes)` 同样合并（写手正在改，见卷首那三笔）。函数名也对不上：今天是 `createHostApiRouter`，不是 `buildRouter`。行号那一处也漂了一行：TRD 写 `App.ts:136-137`，今天 `:137` 是 `modules`、`:138` 是 `routes`（写手插入改动之后整体下移）。
17. **§5.1 的 `Source` 接口没有 `forget`。** 接口清单是四格（`id` / `discover` / `candidates` / `instantiate`），代码多一格可选 `forget?`（`Sources.ts`）；§5.4 正文又要「先 `forget` 再 `discover`」。清单少了一格。
18. **§5.4 的行号漂了。** `oneShot.ts:181` 今天是 `:206`；`reload.ts:201` 命中（`await source.discover(cwd)`）；`Workspaces.ts:118` 命中。行号会漂这条册子照旧按符号找。
19. **§1.1 的判据与 §3.2 互斥。** §1.1 说「sdk 里任何一处要用的东西都必须能 `app.xxx.xxx` 链到；链不到就是根缺一格」；§3.2 说「没有 `clock`、`ids`、`log`、`fetch`、`serve` 这几格：时间、消息 id、日志、出网在代码里各用各的」。这两句同时成立不了：要么 `fetch` 那五处收成根上一格，要么「必须能链到」这句话要收窄。
20. **§1.2 的奥卡姆与 §6.1/§14 第二步互斥。** §1.2 说「没有消费者的钩子、没人要的缓存都删」；§6.1 与 §14 第二步要求 `pipelines` / `events` / `modules` / `routes` 四张表先立在根上。四张表到本文写作时两张已有消费者（`pipelines` / `routes`）、两张仍是空的（`events` / `modules`）—— 空的那两张按 §1.2 该删，按 §6.1 该留。§6.5 又补一刀：「没有消费者的『将来可能有用』……等到有真实用例再长」。
21. **§6.1 那三句「今天没有一处注册中间件」「今天没有一处订阅」「今天没有注册者，路由器不读它」。** 前两句仍成立（`pipeline` 零注册者、`events` 零订阅者），第三句已经不成立（见第 16 条）。同一节里这三句是「现状」、§6.2 那五条是「语义」；今天 §6.2 的五条已经实现（`Pipelines.hooks()` / `runChain`），而 §6.1 那两句还没变 —— 读者会把两者一起当成「还没做」，或者反过来。
22. **§13 与今天的用例数。** 见主表 §13-1：TRD 说「每域 0~2 条」，今天 85 条、`mcp` 一个域 41 条。这不是 TRD 指错门，是那条预算今天不成立。
23. **§11「core 的四格改动都是被外面牵连的」。** 四格今天都落地了（`use(hooks)`、`DENIABLE_HOOKS` 导出、`AgentState` 第三格 `pending`、`prepared` 移出）。这一条对得上 —— 列在这里是因为它是 TRD 里唯一一处「按清单点过并已全清」的段落。
24. **§2「core 只认自己那份契约（`Agent`、`Model`、`Tool`、`AgentHooks`、`AgentNS`）」。** 今天 core 的导出面比这五项大：`AgentError`、`applyChunk`、`Inbox`、`AgentContext`、`AbortedToolRounds`、`AbortedMessages`、`Message`、`ToolCallContext`、`Usage`、`Common`、`Tools/*`。清单不全，不是错，但按它判「core 认几样」会少数。

---

## 五、这一趟扫了哪些节、每节挑出几条规范句

从 `dev-docs/TRD.md`（748 行，17 节 + 附录 A + 附录 B）逐节读，把「要……」「不许……」「只有一处……」「应当……」「一律……」这类句子挑出来，再去找代码落点。每节的规范句数与主表行数一一对应：

| 节 | 规范句（行） | 主要内容 |
|---|---|---|
| §1 设计原则 | 8 | 单根 / 声明靠类型 / 自取 / 唯一注入点 / 奥卡姆 / 一份形状 / 一处实现 |
| §2 分层与依赖方向 | 4 | 依赖单向 / core 的契约面 / 一域一目录 / 可选能力进 `plugins/` |
| §3 根 | 11 | 九格域 / 五张登记表 / 生命周期 / `AppDeps` 白名单 / `<类名>Deps` / 只读入口 |
| §4 行与活物 | 21 | 两张表 / 两个访问口 / 记忆权威份 / `landsInLedger` / 行名 / 扩展格 / 视图两处 schema / `sessionViewOf` / `Store` 八组 / 三个实现 / `ext` 列 / 认领注册表 / 素材两格 / `Blobs` |
| §5 发现与装配 | 18 | `Source` 三件事 / 顺序 / 三道筛 / 权限一处 / 形态名单 / 先筛后造 / `Assembly` 三格 / `report` / `diagnostics` / 发现三处 / 刷新的三件事 |
| §6 插件模型 | 21 | 三个词 / `Plugin` 三格 / 四个口 / `requires` / 中间件五条 / 阶段名派生 / 命名空间 / 内外循环 / 事件名表与落点 / 状态灯 / 总线发者 / 快照加变化 / 不该做成插件 |
| §7 模型与出网 | 8 | 三族与方言名 / `ModelDeclaration` / 三级解析 / `AgentNS` 与模型无关 / 素材端点表 / 方言同步 / 出网零 IO / 前缀缓存 |
| §8 工具 | 5 | 单例 / 目录从上下文 / 依赖从根 / 可用性两项 / 结果交 `AgentNS` |
| §9 模块 | 6 | 具名服务 / 两张表的读者（握手与路由器） / 五个模块 / `provide` 一个口 / 核心不出现模块名 |
| §10 线上契约 | 9 | 71 条 / 两条订阅 / 从表派生 / 三层分工 / 一处校验 / 错误两套 / keyed 投递 / 两条规矩 / 握手 |
| §11 内核 | 10 | 驱动三样 / 常驻 / 状态三格 / `use(hooks)` / `DENIABLE_HOOKS` / `prepared` / `applyChunk` / 钩子两类 / 队列的账 / 中断处置 |
| §12 宿主 | 3 | 一个 `new App` / 什么不在 host / 出厂清单 |
| §13 用例预算 | 4 | 每域 0~2 条 / 不设门槛 / 不写三类 / 必须有跨进程真流程 |
| §14 实施顺序 | 7 | 总账 / 还剩多少 / 第二步骨架 / 第三步纵切 / 每块登记 / 第六步接客户端 / 用例整理排最后 |
| §15 待定 | 1 | 素材缓存上界与淘汰 |
| §16 非目标 | 4 | 不为将来预留 / 不多根 / 核心不出现模块名 / 注释不立规矩 |
| §17 ACP | 8 | 翻译进程 / 发现与拉起 / 两条纪律 / 七条方法 / `-32601` / 不广告 `configOptions` / 官方 SDK / 错误两类 |
| 附录 A 文风与文案 | 3 | 散文 / 三类文本 / 措辞 |
| 附录 B 失败码 | 10 | 声明一处 / 过线三样 / 码表一处 / 三个路径 / ACP 折法 / 67 个码 / 兜底 / 借来的码 / 线上那一帧 / 客户端那一格 |
| **合计** | **161** | — |

扫的手法是 `grep` 为主、读文件为辅，主要几条写的命令都在「差什么」那一列里；找不到落点的行给的是这一趟真跑过的 `grep -rn "<关键词>" packages/*/src`。

---

## 六、判定不了、要人裁定的

下面这些我不硬判，列出来请人点头：

1. **附录 B 第三节「旧码 → 本仓码」的 7 行。** `reference/` 不在这个工作区（`ls` 只有 `packages` / `dev-docs` / `scripts` 等），`reference/agents@abd92164` 与 `reference/cli@1b45505` 那几处出处核不到。本仓这一头（`link/errors.ts` 的码表）对得上。要人给判词：这一节留、重写，还是标成「等 reference 回来再核」。
2. **§1.1 判据与 §3.2 谁让路。** 把 `fetch`（5 文件 6 处）、`Date.now()`、`generateMessageId()`、`process.stderr` 收成根上的格，是「补根」还是「§3.2 那句话要收窄」？两条都是 TRD 的裁定，我不猜。
3. **§1.2 奥卡姆 与 §6.1/§14 的登记表。** `events` 与 `modules` 今天零消费者（`pipelines` 与 `routes` 刚长出消费者）。删这两张等于删掉 §6.1 的两个口；留它们就是违反奥卡姆。裁定 §6 与 §14 谁让路。
4. **§12 出厂清单属于哪个包。** `sdk/src/config/factory.ts` 与 `opencode-go.ts` 里是端点、19 条模型、图片模型、出厂定义、默认 MCP 全套。「属于产品」今天没有那个包（`packages/host` 被清成只剩入口）。要么新建一个包，要么把这句话读成「sdk 里可以有一份数据不叫业务」。
5. **§4.2-3 定义上两条阈值要不要挪进 `ext`。** 挪就是改**用户盘上** `agents/*.json` 的形状（要迁移、要兼容读），不挪就是 TRD 那一句作废。这是改线上/盘上行为，得人点头。
6. **§6.3 阶段名的命名空间。** 今天是裸钩子名（`toolStart` / `innerLoopStart`），TRD 要 `agent.toolStart` 这种。今天 `app.pipeline(…).use(…)` 零调用点（阶段名只在 `Pipelines.hooks()` 折成钩子时被读），是改名最便宜的时刻；过了这一刻就要带着全部插件一起改。
7. **§15 素材缓存上界。** 「一律不淘汰」（今天）还是「按活着的会话引用集合算」（TRD 给的另一个方向）—— 仍在待定，没拍。
8. **§17.3「通知派发是一条一个事件循环任务、不 await，顺序不由我们保证」。** 这一条我在 `acp/agent.ts` 的派发那一处没读出来（要读 sdk 的 `ndJsonStream` 与通知发送点两处才能判），不硬判。
9. **§13-1「每域 0~2 条」是预算还是上限。** `mcp` 41 条、`server-client` 24 条。若「连接那一处放宽」覆盖 `server-client` 与 `mcp` 的连接部分，那 `mcp` 自己的配置/工具/任务桥那 20 几条仍然超；若那条预算是软口径，这一行就该从「不符」改成「符合」。这是判据问题，不是数字问题。
10. **`Assembly.ts:31` 那句过期说明。** 「这一笔只实现 `human` 与 `one-shot` 两支的名单，`child` / `subagent` 的形状在这儿，名单随后补」—— 代码四支都在。那是代码注释，不在我这一册能改的范围内（只写一个文件），记在这里供写手顺手改。

---

## 七、这一趟没做什么

没改代码、没改别的文档（`LEDGER.md` 索引留给仓主）、没跑 `pnpm -r build` / `pnpm test` / `core-tools.mjs` / `vslice.mjs` / `acp-smoke.mjs` —— 那棵树正在被另一个写手改（`packages/sdk/src` 的插件模型），跑构建与三套尺子会撞上它。核事实只靠读代码、`grep` 与 `node -e` 数数。这一册新建的唯一文件是 `dev-docs/ledger/CONFORMANCE.md`。
