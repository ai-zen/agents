# 符合性账：TRD 每一条规范句，代码在哪儿

> **2026-12-18：subagent-as-tool 已从项目里摘掉**（`agents` `fd936b1a`、`cli` `51295f7`）—— 本文里点到
> `subagent` / `sub-agents` / 子代理工具 / `subagents` 那一维权限的条目**均已随之作废**，不再逐条回改；
> 委派只剩一条路：`create_session` 开出来的**子会话**（会话行上的 `lineage`）。

这一册只回答一件事：**`dev-docs/TRD.md` 说过的每一条规范句，代码里落在哪一处、差什么。** 一行一条规范句（不是一行一节），五列：条款、要求什么、代码落点、状态、差什么。判据是 `TRD.md` 开头那句裁定：代码与本文件不一致时，默认动作是改代码或请人重新裁定，不是把文档改成代码的样子 —— 所以这一册只记「代码还没照做」，不替文档改口。

这一版按**现本** `dev-docs/TRD.md`（604 行，只读）逐节重做。上一版读的是回退前那一份（748 行、附录 B 另算），其中 §3.1 的九格域、§6.1 的四个口、§9 的五个模块、§10 的两张表、§12 的插件清单那几行已经不是今天的代码，这一版全部重判；那一版里「写手正在改」的格子一律作废，改成对 `HEAD` 的读数。

盘点那一刻的树：分支 `v4.6`，代码那一侧读到 `c7c5d26a`（给 crash 补一条用例）。这一册读了三遍：`973a0ad9`（交接三条进模块表）→ `15e8348f` → 这一遍，中间落的 `8a46acbc`（防护成插件）、`64a84e5c`（后台任务那颗插件）、`d0121ea7`（通知两档接上发点）、`920fdb0b`（两颗新插件进清单）、`ef09b020` + `d203c65d`（凭证域与 `token` 三条子命令、`app.credentials` 挂根）、`caf4623e`（补齐剩下十九个发点）、`6d759acb`（`crash` 模块）、`53459dbd`（交接模板）、`3cc71339`（删定义顺手清默认项走配置同一处写口）、`c7c5d26a`（crash 用例）逐笔把这些行翻掉了，主表按 `c7c5d26a` 记。工作区里另有一个会话正在把交接整颗搬进 `plugins/handoff`（未提交的那一片改动就在 `handoff/` / `plugins/handoff/` / `session/` 与 `api/coreProcedures.ts` 上，逐笔会变，不在这里抄目录）；那一堆**没落库**，不算账 —— 落库之后 §2-7 / §3.1-5 / §6.5 / §9-3 / §9-5 / §9-6 / §10-4 / §16-3 这八行要重判（门与自动交接从 `Sessions.bootstrap` 搬进 `plugins/handoff`，`session.updateAutoHandoff` 跟着进模块表）。除此之外只有 `.ai-zen/` 下的临时脚本。这一趟**不跑** `pnpm -r build` / `pnpm test` / 三套尺子，只读代码、`grep -rn`、必要时 `node -e` 数数；行号按这棵树，符号比行号稳 —— 册里的 `文件:行号` 是最后一次核对时的读数，几笔补丁之间漂过 1~8 行的地方按符号 `grep -n` 找。

状态五档：**符合**（TRD 那一句在代码里成立）、**部分**（一半在，差的那一半写在第五列）、**不符**（代码做的是另一件事）、**未实现**（那一句要的东西一样都没有）、**已作废**（TRD 自己押后或已被后一条裁定取代，不算缺口）。

今天的读数：主表 166 行 —— 符合 114、部分 36、不符 15、未实现 1、已作废 0。

与另外几册的分工：

- [`ACCEPTANCE.md`](ACCEPTANCE.md) 记**行为账**：旧版用户看得见的行为落到哪一行；
- [`PROBLEMS.md`](PROBLEMS.md) 记**认账**（本仓写错了或漏写了）、[`DEFENSIVE.md`](DEFENSIVE.md) 记**过度防御**、[`CONTRACT-GAPS.md`](CONTRACT-GAPS.md) 记**线上差异**、[`LESSONS.md`](LESSONS.md) 记教训、[`TODO.md`](TODO.md) 记待办、[`CLI-PORTING.md`](CLI-PORTING.md) 记客户端那一半；
- 这一册只回答「**有没有按 TRD 做**」。

---

## 一、主表

### §1 设计原则（9 条）

| TRD 条款 | 要求什么 | 代码落点 | 状态 | 差什么 |
|---|---|---|---|---|
| §1.1-1 单根 | 全仓只有一个上下文对象 `App`，没有第二个装配根、没有服务容器 | `packages/sdk/src/app/App.ts` 的 `App`：构造器把根自己递给各域（`new McpConnections(this)`、`new Assets(this)`、`new Sessions(this)`…），`host` 只 `new` 这一台 | 符合 | — |
| §1.1-2 声明靠类型 | 模块写一个只列所需组件的 `Pick<App, …>`，字段只能是组件 | 29 处 `export type <类名>Deps = Pick<App, …>`；例外两处：`skills/SkillSource.ts:44` 的 `SkillDeps = App`、`subagents/SubAgentSource.ts:40` 的 `SubAgentDeps = App` | 部分 | 那两处直接拿整根（文件头写了理由：只有真造的时候才知道要不要用）；「只列所需组件」在那两处不成立 |
| §1.1-3 自取 | 装配时把根递进去，模块内部 `this.app.xxx` 现取 | 各 `*Deps` 都存成 `app`：`modules/session/Sessions.ts` 的 `this.app.store` / `this.app.config`、`handoff/thresholds.ts` 的 `app.rows.row(...)` | 符合 | — |
| §1.1-4 唯一注入点在根 | `AppDeps` 只放外部世界与可替换后端：`store` / `blobs` / `config` / `clock` / `ids` / `log` / `fetch` / `serve` | `packages/sdk/src/app/App.ts:75-90`：`store` / `blobs` / `config` / `paths` 四格必填，`versions` / `model` 两格可选 | 不符 | 那五格（`clock` / `ids` / `log` / `fetch` / `serve`）一个都没有；多出来的是 `paths`（数据根）与 `model`（装配时的兜底模型），两格都不是「外部世界或可替换后端」 |
| §1.1-5 判据：链不到就是根缺一格 | sdk 里任何一处要用的东西都要能 `app.xxx.xxx` 链到 | 反例在明面上：全局 `fetch` 六处、`Date.now()`、`generateMessageId()`、`process.stderr` 各用各的 | 部分 | 这一条与 §3.2「没有那几格」互相否掉（见第四节第 1 条） |
| §1.1-6 禁止三件事 | 禁止中途变形、禁止闭包转手、禁止替别人算好 | 没找到「把 A 揉成 B 递下去」的实例；端口那一侧是函数而不是格：`HostLifecycleDeps` 的 `stopListening` / `closeStore` / `exit` / `registryHas` 四格（`packages/sdk/src/host/lifecycle.ts:45-62`（已删）—— 那一份 `HostLifecycleDeps` 今天已不在，宿主那一层的能力全由模块 `install(app)` 拿到的根提供）—— 四格都是进程边界（放端口、关库、交退出码、问 registry），§1.1 那一节明写「唯一的例外是进程边界：过 WebSocket 的那一份形状属于线上契约，不是人为变形」 | 符合 | — |
| §1.2-1 奥卡姆 | 零使用的类型、方法、钩子、缓存都删 | `app.on(` 这一轮长出第一个消费者（`plugins/crash/index.ts` 订阅 `agent.failed`）；`app.modules` 这一轮才第一次非空，今天三个名字（`handoff` / `guard` / `tasks`） | 部分 | 四张登记表都有消费者了，但 `events` 的消费者只有一颗（`crash`），发点却有二十六处（十九处走 `emitFact`、七处裸 `emit`） —— 「先立在根上」（§6.1）与「零使用就删」（§1.2）在这张表上仍没有调停 |
| §1.2-2 一个事实一份形状 | 被持有两份的要合，派生值当场算、不落库 | `modules/session/records.ts` 的 `sessionViewOf()` 是视图唯一拼法；`queued` 现读 `agent.inboxSize`；两条阈值只走 `handoff/thresholds.ts` 的 `thresholdsOf()`；用量只走 `modules/session/usage.ts` 的 `lastPromptTokens()` | 符合 | — |
| §1.2-3 逻辑自洽 | 每件事只有一处实现 | 上名一处 `modules/session/title.ts`、撤回一处 `Sessions.rewind()`、视图一处 `sessionViewOf()`、删会话一处 `Sessions.delete()`、删素材一处 `Assets.forget()`、撞线那句话一处 `shared/hardLine.ts` | 符合 | — |

### §2 分层与依赖方向（7 条）

| TRD 条款 | 要求什么 | 代码落点 | 状态 | 差什么 |
|---|---|---|---|---|
| §2-1 依赖单向 | `core` ← `sdk` ← `host` | `grep -rn "@ai-zen/agents-sdk\|@ai-zen/agents-host" packages/core/src` 零命中；`packages/host/src/index.ts` 从 `@ai-zen/agents-sdk` 取；sdk 里唯一一处 host 字样是包名常量 `HOST_PACKAGE`（`packages/sdk/src/plugins/upgrades/Upgrades.ts:36`） | 符合 | — |
| §2-2 core 只认自己那份契约 | `Agent` / `Model` / `Tool` / `AgentHooks` / `AgentNS` | `packages/core/src/index.ts` 的导出面是这一份的超集（另有 `applyChunk` / `Inbox` / `AgentError` / `ToolCallContext` / `Usage` …） | 符合 | 清单不全不算差；照 TRD 那五项判「core 认几样」会少数 |
| §2-3 `AgentPlugin` 改名 `AgentHooks` | 全仓只叫 `AgentHooks` | `packages/core/src/Agent.ts:730` 的 `use(hooks: AgentHooks)`；`app/Pipelines.ts` 通篇 `AgentHooks`；`grep -rn "AgentPlugin" packages/*/src` 零命中 | 符合 | — |
| §2-4 `Plugin` 与 `AgentHooks` 是两件事 | 前者是 sdk 的装配单位 `install(app)`，后者是 core 的钩子表 | `packages/sdk/src/app/Plugin.ts` 的 `Plugin`（三格）；`packages/core/src/Agent.ts` 的 `AgentHooks` + `use(hooks)`；`plugins/unknown-tool-hint/index.ts` 装的那一侧与它用的阶段是两回事 | 符合 | — |
| §2-5 没有 `agents-logger` 这个包，日志由 sdk 导出 | 一个包，一处导出 | `ls packages/` 只有 `core` / `sdk` / `host`，没有 logger 包；但**没有一处导出日志口**：各处自己 `process.stderr.write`（`modules/definition/fields.ts` 的 `warn`、`mcp/discover.ts` 的 `warn`、`host/cli.ts` 的 `writeStderr`） | 部分 | 「由 sdk 导出」那半没有落点；这与 §3.2 的 `log` 那一格是同一笔账（见第四节第 1 条） |
| §2-6 一域一目录 | `sdk/src/modules/<域>/` 一域一目录（`asset` `config` `credential` `definition` `form` `models` `notice` `search` `session` `settings` `translator` `workspace`），非域的壳与出口留在 `src/` 顶层；没有 `infra/`、没有 service 层与 DTO 层 | `ls packages/sdk/src`：`modules/` 十二个域目录；顶层 `app/` `host/` `server/` `server-client/` `acp/` `store/` `factory/` `link/` `plugin/` `plugins/` 是非域目录（壳与出口、跨域），TRD 禁的那两类一个都没有 | 符合 | — |
| §2-7 可选能力进 `plugins/<名字>/` | 一颗插件包 = 一个插件入口 + 它全部配套代码，离开它产品仍能起来 | `packages/sdk/src/plugins/` 十二颗（十二个目录），`PRODUCT_PLUGINS`（`packages/host/src/index.ts:79-98`）是十三项 —— `plugins/mcp/` 那一颗拆成 `mcp` 模块与 `mcpServers` 来源两项。按口分：七项来源（`builtin-tools` / `async-tasks` / `user-tools` / `skills` / `mcp` 那一颗里的 `mcpServers` / `subagents` / `peer-sessions`）；四颗 `provide` 模块（`async-tasks` 的 `tasks` / `mcp` / `handoff` / `guard`）；`unknown-tool-hint` 与 `auto-refresh` 只挂中间件；`crash` 只订阅 | 符合 | 备注：素材出网 `assetTransportHooks` 仍是核心路径（`Sessions.ts:1517` 直接 `agent.use`，§6.5 的「不装就坏」那一档），不进插件包不算差；另有一处按字面差半格 —— `handoff` 的配套代码一半在 `src/handoff/`（`Document` / `Swap` / `Auto` / `Ask` / `thresholds.ts` / `cells.ts`），`plugins/handoff/` 下只有入口与服务 |

### §3 根（12 条）

| TRD 条款 | 要求什么 | 代码落点 | 状态 | 差什么 |
|---|---|---|---|---|
| §3.1-1 域表十格 | `workspaces` / `sessions` / `notices` / `forms` / `assets` / `credentials` / `search` / `definitions` / `config` / `translator` | `packages/sdk/src/app/App.ts`：`config`（`:102`）/ `definitions`（`:103`）/ `assets`（`:105`）/ `credentials`（`:110`）/ `notices`（`:123`）/ `forms`（`:129`）/ `workspaces`（`:131`）/ `sessions`（`:132`）八格；`app.mcp` 不再是根上的域，它是 `mcp` 那一模块的服务（`app.provide("mcp")`，`plugins/mcp/index.ts:36`）；另有 `images`（getter）、`versions`、`model` | 不符 | `search` / `translator` 两个域仍不存在（`search/` 只有 `procedures.ts` / `records.ts` / `text.ts`，读的是 `app.store.search`，没有域对象）；`mcp` / `mcpConnections` 那两格这一轮已经搬进模块，根上不再是它们 |
| §3.1-2 登记表六格 | `plugins` / `pipelines` / `events` / `modules` / `routes` / `sources` | `App.ts:148-160`：`events` / `pipelines` / `modules` / `routes` / `sources` 五个公开只读（`:148-153`），`rows` 在 `:158`，`plugins` 是私有 `Map`（`:160`） | 部分 | `plugins` 不在公开面上（只能 `installed()` 读名字）；多出来一格 `rows`（插件第五个口，TRD 这一节的表里还没有它） |
| §3.1-3 生命周期 | `start()` / `stop()` | `App.start()`（读配置、定义、MCP）；`App.stop()` 走 `settle()`（`App.ts:292-296`，`settle()` 本体在 `:306-309`：先 `sessions.closeAll()` 再 `mcpConnections.disconnectAll()`），`stopping` 那一格保证第二次拿到同一句 promise | 符合 | — |
| §3.1-4 不挂匿名订阅、不做跨域编排 | 跨域动作属于各自的活物或模块 | 全仓 `app.on(` / `events.on(` 零调用；但 `App.settle()` 直接编排会话域与 MCP 两个域 | 部分 | 停机那一处的次序是一次跨域编排：要么认它属于生命周期（次序有理由，写在同一处注释），要么把它搬进一个模块 |
| §3.2-1 `AppDeps` 只放外部世界 | 六格白名单 | 见 §1.1-4 | 不符 | 同 §1.1-4 |
| §3.2-2 `fetch` 今天三处直接调 | 素材上传、`download_file`、`messages` 方言 | 六个调用点四个文件：`modules/models/EndpointModel.ts:202`（流那一趟）与 `:225`（一问一答）、`builtin/GenerateImageTool.ts:162` 与 `:235`、`builtin/DownloadFileTool.ts:83`、`plugins/upgrades/Upgrades.ts:174` | 部分 | 数比 TRD 多（升级问 registry 那一处、图片工具的第二处）；「素材上传」那一处回来了（`modules/asset/filesApi.ts` 的 `uploadFile` 走 `app.fetch`，由 `Assets.put` 在产生素材那一刻调 —— 与 `§7` 那句的冲突见第五节之二第 12 条），性质不变：要落 `fetch` 就得同时改这几处
| §3.3-1 类型名一律 `<类名>Deps` | 名字与类名一一对上 | 29 处 `Pick<App, …>` 都叫 `<类名>Deps`；两个例外 `SkillDeps`（类叫 `SkillSource`）、`SubAgentDeps`（类叫 `SubAgentSource`） | 部分 | 名字与类名对不上的是那两处 |
| §3.3-2 内容一律是对 `App` 的类型体操 | 不手写第二份清单 | 同 §1.1-2：29 处 `Pick<App, …>`，2 处整根 | 部分 | 那两处不是类型体操，是整根；「根缺不缺格」在那两处从类型上看不出来 |
| §3.3-3 域成员是公开只读入口 | `Pick` 挑不出的私有成员说明根关门了 | 域成员都是 `readonly`；`App.provide()`（`App.ts:338-343`）往根上挂新格时写的是 `(this as unknown as Record<string, unknown>)[name] = value` | 部分 | `app.handoff` 这一格在类型上不存在（`Pick<App, "handoff">` 挑不到），读它只能靠 `as` —— 模块挂上去之后类型链不上，这正是 §3.3 那句要防的情形 |
| §3.3-4 模块的依赖声明 | 三条约定（`<类名>Deps`、对 `App` 的体操、挑不到就往根上补） | 见上三行 | 部分 | 差什么同上三行，不重复 |
| §3.1-5 跨域动作归活物或模块 | 建会话、跑一次、交接、阈值、自动起名 | 建会话 `modules/session/Sessions.ts` 的 `create()`；跑一次 `modules/session/oneShot.ts`；交接 `plugins/handoff/`（服务 `Handoff.ts`、过程 `handoff/procedures.ts`）；阈值 `plugins/guard/`（`Guard.judge` + `innerLoopStart` 那一档）；起名 `modules/session/title.ts`，由活物那一拍叫起来（`Session.ts:529` → `Sessions.titleInBackground` → `autoTitle`） | 符合 | 起名挂在活物上、实现只有 `title.ts` 一处，于是不再算「没人管的跨域动作」；备一句：`handoff` 的配套代码仍在 `src/handoff/`（与 §2-7 那条备注是同一件事） |
| §3.1-6 `app.log` 不存在 | （TRD §8 与 §3.1 都提到日志在根上） | `grep -rn "app\.log\b" packages/` 零命中 | 不符 | TRD 指的那一格在根上没有；日志今天各处自己写 stderr（与 §2-5 同一笔账） |

### §4 行与活物（23 条）

| TRD 条款 | 要求什么 | 代码落点 | 状态 | 差什么 |
|---|---|---|---|---|
| §4.1-1 两张表结构平行 | 每对都有一张必有的 `rows` 与一张有活物才有的 `live` | `packages/sdk/src/modules/session/Sessions.ts` 的 `live = new Map<string, Promise<Session>>()`；`modules/workspace/Workspaces.ts` 同形；行在 `store` 的那两组里 | 符合 | — |
| §4.1-2 两个访问口 | `row(id)` 拿行（永远在）、`get(id)` 拿活物（可能不在） | `Sessions.row()` / `mustRow()` / `get()` / `wake()`；`Workspaces.row()` / `get()` / `open()` | 符合 | — |
| §4.1-3 `live` 存 promise | 防止两处同时造出两份 | 两张 live 表都是 `Map<string, Promise<…>>` | 符合 | — |
| §4.1-4 活物生命周期 | `Sessions.wake(id)` 造；`Session.kill()` 摘 agent、清 live、留行与历史 | `packages/sdk/src/modules/session/Sessions.ts:1106` 的 `wake()`；`Session.ts` 的 `kill()`（`:516` 一带）之后 `Sessions.forget()`（`Sessions.ts:386`）把这一段从活物表里摘掉 | 符合 | — |
| §4.1-5 `Session` 不持有 `Workspace` 指针 | 按 id 现取 | `Session.ts` 的 `workspaceCwd()`：现读 `store.workspaces.get(row.workspaceId)` | 符合 | — |
| §4.1-6 `Session` ↔ `agent` 可强引用 | 1:1 上唯一允许的强引用 | `Session` 上那一格 agent | 符合 | — |
| §4.1-7 记忆权威份只有一条 | 有活物读内存 `agent.messages`，没有活物读库 | `modules/session/procedures.ts` 的 `historyOf` 两支；`session.open` 走同一个口 | 符合 | — |
| §4.1-8 哪几类进账由一处定 | `landsInLedger`，定稿与改判同一个判据，工具结果也落库 | `Session.ts:400`（定稿）与 `:416` 一带（改判）都问 `landsInLedger()` | 符合 | — |
| §4.1-9 收尾写回行的是账 | 不把行抬成第二份权威 | `Session.ts` 收尾那一段只写 `updatedAt` 与行上那几格（`Sessions.touch()` / `patch()`） | 符合 | — |
| §4.2-1 行形状一律 `<X>Row`（七个名字） | `WorkspaceRow` / `SessionRow` / `MessageRow` / `InboxRow` / `NoticeRow` / `AssetRow` / `CredentialRow` | 六个在：`modules/workspace/records.ts`、`modules/session/records.ts:16`（`sessionRowSchema`）、`store/Store.ts:40`、`modules/notice/records.ts`、`modules/asset/records.ts`、`modules/credential/records.ts:25`（`CredentialRow`） | 部分 | 收件箱那一行叫 `InboxEntry`（`store/Store.ts:58`），不是 `InboxRow`；其余六个名字都对得上 |
| §4.2-2 行分核心字段与扩展字段 | `SessionRow` 的核心是身份与会话自身的事实 | `modules/session/records.ts` 的 `sessionRowSchema`：核心十一格 + `ext: z.record(z.string(), z.unknown())` | 符合 | — |
| §4.2-3 扩展字段由模块声明 | 两条阈值与自动交接开关属扩展；「不装哪个模块，它那几格就不存在」 | 两边都成立。会话行：`app/Rows.ts` 的 `claim("session", …)` + `handoff/cells.ts` 的 `handoffRowCells`，`modules/session/records.ts` 的 `sessionViewOf()` 按 `app.rows.claims("session")` 把 `ext` 折到顶格。定义行：`claim("definition", …)` + `handoff/cells.ts` 的 `handoffDefinitionCells` 与 `guard/cells.ts` 的 `guardDefinitionCells`，`modules/definition/records.ts` 的 `agentDefinitionWireRowOf()` 那一折；`modules/definition/Definitions.ts` 的 `readOne` 走 `definitionExtOf` 按认领读文件 | 符合 | — |
| §4.2-4 域对象是裸名、有方法 | `Workspace` / `Session` / `Notice` / `Asset` | `modules/workspace/Workspace.ts`、`modules/session/Session.ts`、`modules/notice/Notices.ts`、`modules/asset/Assets.ts` | 符合 | — |
| §4.2-5 线上视图不重抄行 | `SessionView = sessionRowSchema.extend({ alive })`，只在「行 + 一两个运行时格」内派生 | `modules/session/records.ts`：`sessionRowSchema` 是唯一那一份，`sessionWireRowSchema` 用 `z.custom` 包它，`viewShape` 在它上面 `extend` 了七格，`sessionViewOf()` 一处拼 | 部分 | 抬格走的是 `foldRowCells` 而不是把模块 schema 并进来（认领发生在装配期，schema 在模块求值时已定型 —— 理由成立，但写法与 TRD 那句不同）；派生格是七个不是一两个：`sessionId` / `alive` / `state` / `queued` / `inputPaused` / `outputPaused` / `handingOff` |
| §4.2-6 拼视图只有一处 | `session.list` / `open` / `gates` / `continue` 与 `session.update` 的 `_session` 都读它 | `grep -rn "sessionViewOf" packages/sdk/src`：`records.ts` 定义、`modules/session/procedures.ts` 四条过程、`modules/session/updates.ts:819` 那一片、`modules/session/watch.ts` | 符合 | — |
| §4.3-1 `Store` 八组 + `batch` + `close` | `workspaces` / `sessions` / `messages` / `inbox` / `notices` / `assets` / `credentials` / `search` | `store/Store.ts:196-203` 八组齐（`credentials` 那一组今天有契约：`put` / `get` / `byDigest` / `list`，`:171-179`）、`:213` 的 `batch<T>(work)`、`:214` 的 `close()` | 符合 | — |
| §4.3-2 三个实现（内存 / sqlite / 文件） | 三份物理形状，没有一个漏到调用方 | `store/MemoryStore.ts`、`store/SqliteStore.ts` 两份 `Store`；文件那一份只有字节侧（`FileBlobs`） | 部分 | 第三个 `Store` 实现不存在；两份并存，「三份各有所长」那一段论证今天只有两份支撑 |
| §4.3-3 内存那份答不出 `pathOf` | `BlobStore.pathOf` 对内存恒 `undefined` | `store/Store.ts` 的 `Blobs.pathOf`；`MemoryBlobs` 交 `undefined`、`FileBlobs` 交路径 | 符合 | — |
| §4.3-4 `app.store.extend(...)` 这一格先不建 | TRD 自己押后（「今天没有任何模块需要自己的表」） | 无（`grep -rn "extend(" packages/sdk/src/store` 零命中） | 符合 | 这一格是 TRD 自己押后的，不算缺口 |
| §4.3-5 `sessions` 加一列 `ext TEXT`，核心格仍是真列 | 三个实现都支持这一列，扩展格不进索引 | `store/SqliteStore.ts:71-79`：`id` + `payload TEXT` + 四条 `GENERATED … json_extract(payload, …)`（`workspaceId` / `pinned` / `updatedAt` / `createdAt`） | 不符 | 没有独立的 `ext` 列（`ext` 留在 payload 里）；核心格是 payload 上的生成列，不是写入的真列。「扩展格不进索引」那半成立 |
| §4.3-6 模块注册「认领哪些键 + 怎么归一」 | 两份人可编辑文件的键由模块认领，核心只认注册表 | 两份都在。**定义那一份**：`app/Rows.ts` 的 `RowCells`（`fileKey` / `fromFile` / `checkFile`）+ `modules/definition/records.ts` 的 `definitionExtOf`，认领方 `plugins/handoff/cells.ts`、`plugins/guard/cells.ts`。**设置那一份**（`TRD.md` §18，2026-12-16）：`app.settings.register(entry)` 登记（键 / 类型 / 取值集合 / 默认 / 一句人话 / 范围），核心十格在 `modules/settings/core.ts`（2026-12-19 追加 `viewMode`：核心十一格）、`auto-refresh` 那一格在 `plugins/auto-refresh/cells.ts`；一份 `settings.json`（JSONC、只写用户改过的格、未知键点名一次）；`settings.get` / `settings.set` 两条过程；`config.update` / `config.defaults.update` 已退场（`agents` `cd4f8a7e` … `d679d93d`，`cli` `ba12048` 改调 `settings.*`） | 符合 | 第二期（`agents` `19ccaa75` … `682327e1`、`cli` `051fbca`）与第三期（`ef0bb996` … `c3efe995`、`cli` `e9be6b3`）都收了：模型 / 端点 / 图片模型进 `Store` 三组、出厂清单在 `sdk/src/factory/`、列表读口合成一份、`models.*` 十四只、12 条 `config.*` 与 `config.get` 退场；`modules/config/normalize.ts` 整份删，`bootstrap.ts` 不再播种 / 恢复 / 同步 `config.json`，`Config` 不再读它（`document` / `read()` / `reportUnknownFields()` / `CORE_CONFIG_FIELDS` / `refuseForeign` 一并退场）。**那两笔尾巴 2026-12-17 都收了**：未知格那一半（`agents` `672ea6cb` 把 `models` / `imageModels` 条目内与 `agents/<id>.json` 的未知格点名、`c7d89a56` 接上 `sub-agents/*.json`，同一格只说一次）、`paths.configFile` 那一格删了（`agents` `8010c37b` / `cli` `9d985f7`） |
| §4.3-7 素材与端点两格 | `putFile(assetId, endpointId, fileId)` / `fileIdOf(...)` | `store/Store.ts` 的 `AssetsStore`，两份实现在 `MemoryStore` / `SqliteStore` | 符合 | — |
| §4.3-8 字节走 `Blobs`，键由业务算 | 一份字节一份文件，内容摘要当键 | `store/Store.ts` 的 `Blobs`；`modules/asset/Assets.ts` 的 `put()` 用 sha256 当键（`:54`、`:73`） | 符合 | — |

### §5 能力的发现与装配（18 条）

| TRD 条款 | 要求什么 | 代码落点 | 状态 | 差什么 |
|---|---|---|---|---|
| §5.1-1 `Source` 四件套 | `id` / `discover` / `candidates` / `instantiate` | `packages/sdk/src/modules/workspace/Sources.ts` 的 `Source`；比 TRD 多一格可选 `forget?(cwd)`（`:35-47`） | 符合 | 仓主 2026-12-14 裁定「以实际需要为主」：`forget` 是 `workspace.reload` 要的那一格，按实际需要留着，TRD 清单少记一格（第四节第 5 条） |
| §5.1-2 `id` 唯一 | 同名即重复，注册那一刻就抛 | `Sources.register()`：重名当场抛 | 符合 | — |
| §5.1-3 候选阶段不问权限 | 没有「问候选期间一律放行」的重入开关 | `Source.candidates()` 只交 `name` / `dimension` / `tool` / `requires` / `requiresModelInput`，没有权限入参 | 符合 | — |
| §5.1-4 来源登记在根上，按注册顺序不排序 | `app.sources.register(source)` | 七颗插件的 `install` 各自登记一个来源（`builtin-tools` / `async-tasks` / `user-tools` / `skills` / `mcp` / `subagents` / `peer-sessions`），另四颗（`handoff` / `guard` / `unknown-tool-hint` / `crash`）不登记来源；次序由 `packages/host/src/index.ts:70-84` 的 `PRODUCT_PLUGINS` 定；`Sources.list()` 原样返回 | 符合 | — |
| §5.2-1 三道筛顺序固定 | 候选 → 可用性 → 权限 → 形态 → 实例化 | `modules/workspace/Assembly.ts` 的 `assemble()`（文件头写着次序，函数体逐段照做） | 符合 | — |
| §5.2-2 可用性由工具自己声明 | `requires` 与 `requiresModelInput` | `packages/core/src/Tool.ts` 两格；`Assembly.availabilityOf()` 从候选或工具身上读 | 符合 | — |
| §5.2-3 权限判据只有一处 | `{ allow }` 或 `{ deny }` 二选一，两列同现是错文档，缺席等于一个都不放行 | `modules/definition/Permissions.ts` 的 `permissionsIn()` / `verdictOf()` / `DENY_ALL`；`modules/definition/edits.ts` 写盘时校验颠倒与同现 | 符合 | — |
| §5.2-4 形态来自装配路径或会话行 | 四个值；`child` 看 `lineage`，它手上没有 `create_session`（**2026-12-19 仓主改口**：子会话也能开子会话 —— `child` 这一支一条都不摘） | `Sessions.ts:1548` 的 `shape: row.lineage === null ? "human" : "child"`；`Assembly.ts` 的 `EXCLUDED.child = []`（2026-12-19 之前是 `[CREATE_SESSION_TOOL]`） | 符合 | — |
| §5.2-5 形态那几张名单 | 一次性摘六把、subagent 摘自己、child 摘 `create_session`（**2026-12-19 改口**：`child` 一条都不摘 —— 子会话也能开子会话） | `Assembly.ts` 的 `EXCLUDED` 三支都在（`human: []` / `child: []` / `one-shot: ONE_SHOT_EXCLUDED`）；一次性那六把里的两个后台工具名字从 `plugins/async-tasks/names.ts` 借（`Assembly.ts:22`），与登记共用同一个字面量 | 符合 | — （原判「部分」的那条尾巴 2026-12-19 随 `Assembly.ts` 文件头一起改了；`subagent` 那一支已随 subagent-as-tool 撤掉） |
| §5.2-6 先筛后造 | 没放行的来源不去连、不去求值 | `assemble()` 最后一段才 `source.instantiate({ names })` | 符合 | — |
| §5.2-7 被拒的名字既不列出也点不到 | 技能与 MCP 的参数枚举读求交结果 | `mcp/mcpTools.ts` 的 `loadParameters(servers)` 只列 `mcps` 维放行过的那几台；`skills/LoadSkillTool.ts` 的候选同一条路 | 符合 | — |
| §5.3-1 `Assembly` 三格 | `tools` / `allowed` / `report`，`allowed` 与 `tools` 同一趟算出 | `Assembly.ts` 的 `Assembly` 接口与 `assemble()` 末尾那一处 | 符合 | — |
| §5.3-2 每次唤醒现算，不缓存 | 不持有、不跨会话共用 | `Sessions.bootstrap()` 每次 `workspace.assembly(...)`；`Workspace` 只转发给 `assemble` | 符合 | — |
| §5.3-3 `report` 四种拒因 + 同时写一条日志 + `host.diagnostics` | 四种变体、一条日志、一条按需查询 | 四种变体在 `Assembly.ts` 的 `Rejection`；日志那一半在 `assemble()` 算完 `report` 之后那五行（一条拒因一行 `app.log.warn`，空报告一行不写）；按需查询是 `link/coreProcedures.ts:112` / `:180` 的 `host.diagnostics` → `Sessions.diagnostics()`（`:1658`）。用例：`modules/workspace/Assembly.test.ts` 两条（被权限拒那一条日志里有名字与那一维；空报告一行不写） | 符合 | — |
| §5.4-1 发现按目录一次，两个时机 | `workspace.open` 与 `workspace.refresh` | `Workspace.discover()`（`modules/workspace/Workspace.ts:49`，由 `Workspaces.open` 在 `Workspaces.ts:116` 调）、`modules/workspace/reload.ts` 的 `reloadWorkspace()`、`modules/session/oneShot.ts` 的 `discoverSources()` | 部分 | 时机是三个不是两个（多一次性会话那一条）；`workspace.refresh` 这个名字今天叫 `workspace.reload` |
| §5.4-2 刷新之后重装活着的会话是核心行为 | 否则 `reload` 只对下一次唤醒有效，而那一次可能永远不来 | `modules/session/Sessions.ts:1338` 的 `reassemble(workspaceId?)`：遍历 `live`，跳过行没了的、别的项目的、装配不上的，按执行体上正握着那台模型现算一次装配，再 `session.agent.tools.splice(0, len, ...assembly.tools)` 原地换掉那一格数组（不换执行体、不碰历史 / 队列 / 两道闸、不换模型）；`modules/workspace/reload.ts:239` 在读数之后调它，重装段数进 `workspace.refreshed` 的 `seated` 一格（回执里不多一格：那张回执只有核心自己那两份的账，§9 末句） | 符合 | —（**2026-12-20 补**：重装工具这一手仍旧不换模型；但配置重读之后活着的会话按同一个模型 id 重新解析一份模型 —— `Sessions.refreshModels()`，`reloadWorkspace` 在 `config.reload()` 读成之后先调它、再 `reassemble`；`models.*` 写完库也走同一手：`writeCatalog` → `config.reload()` → `sessions.refreshModels()`。判据 `modules/session/modelRefresh.test.ts` 六条） |
| §5.4-3 「什么时候自动刷新」归插件 | 自动刷新是插件的事 | `plugins/auto-refresh/index.ts` 的 `autoRefresh`：`innerLoopStart` 与 `outerLoopStart` 两条中间件，档位每趟现读 `config.json` 的 `autoRefreshTools`（`inner-loop-start` 出厂 / `outer-loop-start` / `off`），缺省与写坏都按出厂档（写坏另写一行 stderr、同一个坏值只说一次），按 `workspaceId` 去重（同一项目同时只刷一趟）；它自己不写发现逻辑，只叫 `reloadWorkspace`；装在 `PRODUCT_PLUGINS` 末尾（`packages/host/src/index.ts:97`）；用例 `plugins/auto-refresh/autoRefresh.test.ts` 五条 | 符合 | 备注（行为等价、形状不等价）：`off` 档不是「一行都不挂」—— 两条中间件都挂着，档位在派发那一刻现读。理由是时序：`install(app)` 跑在 `App.start()` 之前，那一刻 `config.read()` 还是一张空表，按字面在 `install` 里定档等于让用户写的档永不生效。TRD 那一句说的是「归插件」，所以这一行按行为判符合；形状（安装期定档 vs 派发期现读）留在这一格里 |
| §5.4-4 模块接口变化、配置改动之后的刷新时机由产品决定 | 产品那一层说了算 | 两处落点：装不装这一颗是产品决定（`packages/host/src/index.ts:97` 的 `PRODUCT_PLUGINS` 里有 `autoRefresh`）；出厂档也是产品写进盘上的（`modules/config/factory.ts:335` 的 `autoRefreshTools: "inner-loop-start"`），之后由人在 `config.json` 里改，档位每趟现读、改完不必重启（`plugins/auto-refresh/index.ts` 的 `tierReader`）。一处事实：`config.update` 的入参是冻结形状、里面没有这一格，所以这一格今天只能手改文件（同一颗的文件头写着） | 符合 | — |

### §6 插件模型（20 条）

| TRD 条款 | 要求什么 | 代码落点 | 状态 | 差什么 |
|---|---|---|---|---|
| §6-1 三个词各有落点 | 插件 = 装配单位、模块 = `app.<name>`、插件包 = `plugins/<name>/` | `app/Plugin.ts` 的 `Plugin`；`app/Modules.ts` 的 `Modules` + `App.provide()`；`plugins/` 下十一颗 | 符合 | — |
| §6.1-1 `Plugin { id, requires?, install(app) }` | 只有这三格 | `packages/sdk/src/app/Plugin.ts`；`App.install()`（`App.ts:215`）核重名与 `requires` | 符合 | — |
| §6.1-2 口一 `app.pipeline(stage).use(mw)` | 干预 | `App.pipeline()`（`App.ts:328-330`）→ `Pipelines.use()`；折成钩子的是 `Pipelines.hooks()`，交执行体在 `Sessions.bootstrap`（`Sessions.ts:1458`） | 符合 | 消费者两处：`plugins/unknown-tool-hint/index.ts:36`（`unknownTool` 那一档）与上面那一折 |
| §6.1-3 口二 `app.on(event, handler)` | 观察 | `App.on()` → `Events.on()`（`packages/sdk/src/app/events.ts`）；第一个真消费者是 `packages/sdk/src/plugins/crash/index.ts`（`app.on("agent.failed", …)`：把那一刻的消息写到 `<数据根>/v2/logs/crash/` 下，再推一条 `crash_dump` 永久通知） | 符合 | 口与消费者都齐了。一句备注：TRD §6.4 的「订阅之后先拿一次快照」那一半没有实现 —— `Events` 只有 `on()` / `emit()`，今天这颗消费者按「已经发生」那一条读，不需要快照，本轮裁定不做 |
| §6.1-4 口三 `app.provide(name, factory)` | 贡献一个模块 `app.<name>` | `App.provide()`（`App.ts:338-343`，重名即抛，挂进 `modules` 与 `this` 两处）；消费者五颗：`handoff`（`plugins/handoff/index.ts:51`）、`guard`（`plugins/guard/index.ts:39`）、`mcp`（`plugins/mcp/index.ts:36`）、`upgrades`（`plugins/upgrades/index.ts:62`）、`async-tasks`（`plugins/async-tasks/index.ts:32` 的 `app.provide("tasks", …)`） | 符合 | — |
| §6.1-5 口四 `app.routes.register(table)` | 贡献一组过程 | `app/Routes.ts` 的 `register(table, handlers)`（这一轮把「表 + 实现」收在同一次调用里，少登记一半会在路由器那一处核不上）；读者是 `server/trpc.ts:127` 的 `mergeProcedures` 与 `api/coreProcedures.ts` 的 `procedureNames()` | 符合 | 长期零消费者，这一轮才接上第一个真消费者（`plugins/handoff/index.ts:57` 登记那三条）；用例里那颗 `probe` 也在用（`app/Plugin.test.ts:59`） |
| §6.1-6 第五个口 `app.rows.claim(entity, cells)` | （§4.2 要的那条语义：行扩展格由模块认领） | `app/Rows.ts` 的 `claim()` / `claims()` / `foldRowCells()`；第一个消费者 `plugins/handoff/index.ts:53` | 部分 | 口与消费者都在，TRD §6.1 那张口表上还没有这一行（第四节第 3 条） |
| §6.1-7 `requires` 装之前就核 | 缺依赖或成环在装配期报错 | `App.install()`：重名抛、`requires` 缺一颗就抛、`install` 自己抛的原样上抛；`app/Plugin.test.ts` 盯着这三件 | 符合 | 缺依赖与成环用同一句话，分不出是哪一种 |
| §6.2-1 洋葱模型 | 同一阶段按注册顺序，`next()` 前进入、后退出 | `app/Pipelines.ts` 的 `hooks()` / `runChain()` | 符合 | — |
| §6.2-2 短路 | 返回结果且不调 `next()` 即结束该阶段 | 同 `runChain()` | 符合 | — |
| §6.2-3 「拒绝」形状 | 返回拒绝形状＝这一步没发生，core 报一条事实、不当失败 | 中间件返回字符串 → 回到 `dispatchHook` 是一次拒绝；`DENIABLE_HOOKS` 那四档报 `denied`（`packages/core/src/Agent.ts:503`、`:752`） | 符合 | 拒绝形状仍是内核那个 `string`，中间件没有自己的形状（TRD 也没规定要有） |
| §6.2-4 抛错交给该阶段调用方 | 中间件不自己吞 | `Pipelines.hooks()` 里没有 `try`，注释写明再包一层就成了两套处置 | 符合 | — |
| §6.2-5 中间件列表安装期定、运行期不变 | 安装之后不许增删 | `Pipelines` 只有 `use()` 与 `of()`（快照），没有删改清口 | 符合 | — |
| §6.3-1 阶段名从 `keyof AgentHooks` 派生 | 挂钩子名去掉 `on` | `app/Pipelines.ts` 的 `StageName` 映射类型与 `StageContext` | 符合 | — |
| §6.3-2 按对象分命名空间 | 核心 `workspace.*` / `session.*` / `agent.*`，模块开自己的（`handoff.trip`） | 阶段名是裸钩子名：`init` / `start` / `outerLoopStart` / `innerLoopStart` / `toolStart` / `unknownTool` / `idle` … | 不符 | 一个命名空间前缀都没有；`grep -rn "handoff.trip" packages` 零命中，模块写不进自己的阶段（编译不过） |
| §6.3-3 只有内循环与外循环 | 没有「轮」「批」这类人造单位 | 阶段表里只有那两对；`packages/core/src/Agent.ts:1503` 的私有方法仍叫 `runTurn`，注释里仍用「本批」 | 部分 | 阶段表这半成立；词汇那一半没有跟上 |
| §6.4-1 事件表 25 个名字 | 分隔符一律 `.`，主体叫 `agent` / `workspace` | `packages/sdk/src/app/events.ts` 的 `AppEventName` 联合：25 个名字（`agent.*` 6 + `workspace.*` 3 + `session.*` 3 + `message.*` 5 + `inbox.changed` 1 + `notice.*` 2 + `form.*` 2 + `request.blocked` 1 + `config.changed` 1 + `definitions.changed` 1），逐条与 TRD 的表对得上 | 符合 | 名字数以 `events.ts` 的 `AppEventName` 联合为准，不数线上那几条流（`session.update` / `session.watch` 是流，不是总线上的名字） |
| §6.4-2 事件是「已经发生」，载荷能 `JSON.stringify` 还原 | 观察不另立钩子；一件已经发生的事 | `events.ts` 的 `AppEvent` / `EventHandler` / `Events.emit()`；25 个名字今天**全部有发点**，发点共 26 处，两种写法：**19 处**走 `emitFact()`（`events.ts:74`：`try` 住 `emit`，订阅者抛错只记一行 stderr、不改已发生的事实）—— `modules/session/Session.ts` 13 处（`attach()` 那条订阅侧一大半）、`modules/session/Sessions.ts` 3 处（`create` / `patch` / `delete`）、`modules/workspace/Workspaces.ts` 2 处（`ensure` / `remove`）、`modules/config/procedures.ts` 1 处（写配置）；**7 处**直接写 `app.events.emit(` —— `modules/workspace/reload.ts:235`（`workspace.refreshed`）、`modules/definition/reload.ts:92`（`definitions.changed`，`announce()` 自己抄了一份 `try`）、`modules/form/registry.ts:134`（`form.answered`）与 `:197`（`form.requested`）、`modules/notice/Notices.ts:62`（`notice.changed`）与 `:88` / `:104`（`notice.cleared` 的两个粒度：一片、一条） | 符合 | 注：那七处是裸 `emit`，与 `events.ts` 文件头那条「隔离只写在一处、发点只写『哪一刻、哪几格』」相反 —— 六处没有隔离（订阅者抛错穿到发点那一层调用栈），`modules/definition/reload.ts` 那一处自己又写了一遍同样的 `try`（同一件事两处实现）。TRD §6.4 要的两条（已经发生、载荷能 `JSON.stringify` 还原）不受影响 |
| §6.4-3 订阅是快照加变化，事实不重放 | 订阅之后先拿一次快照，再收变化 | 两条会话流有快照：`session.watch` 的第一片是 `snapshot`（`modules/session/watch.ts:24`、`:38`），`session.update` 挂上先发一片 `state_update`；`Events` 这一层本身没有快照，只有 `on()` 与 `emit()`（`events.ts`） | 部分 | 「订阅之后先拿一次快照」在总线上没有实现：今天唯一的订阅者（`plugins/crash` 订阅 `agent.failed`）不需要快照，本轮裁定不做。事实不重放那一半成立（没发出去的就是没发生） |
| §6.5 什么不该做成插件 | 核心路径与「将来可能有用」都不做 | 素材出网 `assetTransportHooks` 在 `Sessions.bootstrap` 直接 `agent.use`（`Sessions.ts:1509-1511` 的注释引 §6.5「不装就坏的那一档」，那一句在 `:1517`）；插件那一折排在核心那几颗**之后**（`Sessions.ts:1527` 的 `agent.use(this.app.pipelines.hooks())`）；反过来硬线是 `plugins/guard` 的 `innerLoopStart` 中间件（`plugins/guard/index.ts:40`）、自动交接是 `plugins/handoff` 的 `idle` 中间件（`plugins/handoff/index.ts:59`） | 符合 | 没有一处机制能拦住「有人把核心路径做成插件」，这一条靠读判据 —— 次序那一处注释就是那条判据的落点 |

### §7 模型与出网（8 条）

| TRD 条款 | 要求什么 | 代码落点 | 状态 | 差什么 |
|---|---|---|---|---|
| §7-1 三族 × 七个方言名，配置只写族名 | 一个形状知识：族名 | `packages/sdk/src/modules/models/registry.ts:45-52` 的 `MODEL_FAMILIES`：**八个键** —— `chat-completions`（基础族）/ `openai-chat` / `deepseek-chat` / `zhipu-chat` / `openai-responses` / `opencode-go-chat` / `opencode-go-responses` / `anthropic-messages`；`familyOf()`（`:56-58`）空串落缺省族，「配置只写族名」那一半成立 | 不符 | TRD 写「三个族 × 七个方言名」；代码 8 个键，两种读法（「七个别名 + 三个族名」/「一共七个键」）都凑不出 8。按「与 TRD 冲突一律是代码错」，要么删一个键、要么请仓主裁定 TRD 那个数是旧数 —— 差的那一个是谁、要不要删，**待仓主裁定（2026-12-14 提出）**（第四节第 7 条） |
| §7-2 `ModelDeclaration` 是一名模型的事实 | 窗口、输出上限、模态、发不发工具调用、思考档位与回来形式 | `packages/core/src/Model.ts` 的 `ModelDeclaration` | 符合 | — |
| §7-3 三级解析只有一处 | 会话级覆盖 > 定义 > 全局默认 | `modules/models/resolveModel.ts` 的 `resolveModel()` | 符合 | — |
| §7-4 `AgentNS` 与模型无关 | 产出侧只交 `{ type: "image", assetId, … }` | `packages/core/src/AgentNS.ts` 的 `AssetImageSection`：六格 `type` / `assetId` / `mimeType?` / `width?` / `height?` / `label?`（`TRD §7` 那一串逐格对得上；后三格这一轮才补，之前只有前四格）；builtin 工具与 MCP 那一路交 `AgentNS` 段，不判模型；从一行素材摆出那一段只一处（`modules/asset/records.ts` 的 `imageSectionOf`，生成图 / MCP / `view_image` 三条产出路都走它），量不出来的宽高与没有的名字就不给那两格 | 符合 | — |
| §7-5 素材与端点一张表 | `(assetId, endpointId) → fileId`；有结论就跳过 | `modules/asset/Assets.ts` 的 `fileIds`（按 `(资产, 端点)` 的内存表）与 `fileIdOf()` 读口（**只读内存**，出网零 IO）；`put()` 在产出那一刻传一次、`putFileId()` 写两行（内存 + `store.assets.putFile`）；`remember()` 唤醒时只把库里已有的结论载进内存（不补传）；库里那一半是 `store/Store.ts` 的 `AssetsStore` 两格（`putFile` / `fileIdOf`），两个实现 `MemoryStore` / `SqliteStore` | 符合 | 写入端 2026-12-15 按需求恢复（`TRD.md §7` 那句「不判断端点认不认 Files API」与本条冲突，按需求做 —— 见第五节之二第 12 条）：判据 `packages/sdk/src/modules/asset/upload.test.ts` 八条（同一步传且 `fileIdOf` 有值 / 同一对已有结论就跳过、请求体是 `file_id` / 不支持就内联 / 换端点内联且不补传 / 不给 `sessionId` 与 `sessionId` 认不出都不传不记 / 给 `sessionId` 落地即传 / 上传失败不影响素材）；「同一对已有结论就跳过」在 `Assets.put` 里那两行（`&& this.fileIdOf(row.id, endpoint.id) === undefined`）
| §7-6 请求体由方言转换，没有「出网副本」这个类型 | 方言是同步的，不做 IO | `modules/models/dialects.ts`：只有 `formatParams` / `formatReasoningLevel` 两个覆盖点，没有 `await` | 符合 | — |
| §7-7 出网那一刻零 IO | 查到 `fileId` 发 `file` 块，查不到拼 base64；模型收不了图换成文本；不补传、不降级 | `modules/asset/transport.ts` 的 `deps.assets.fileIdOf(...)`（只读内存，同步）+ `onInnerLoopStart` 里就地替换那几段；上传在产出那一刻（`Assets.put`），出网不发请求；判据 `packages/sdk/src/modules/asset/upload.test.ts` 第二～四条（复用那一条：请求体里是 `file_id`、`/files` 一次都未再调；不支持与换端点那两条：请求体里是 base64 的 `image_url`、`/files` 零调用） | 符合 | — |
| §7-8 前缀缓存两件事 | 同一 (资产, 端点) 请求体逐字节相同；消息按字段白名单重建 | 白名单在三个族的出网建体那一处（`ChatCompletionsModel.wireSection` / `ResponsesModel.formatContent` / `MessagesModel.wireSection`，本地的消息 id、时间、用量不出去）；图片段上的三格本地字段（`width` / `height` / `label`）同此 —— 一段都是现摆的新对象，不摊原段，三个族各自那一处都写着为什么不（`modules/asset/transport.ts` 的文档头也是同一句），守卫是 `packages/sdk/src/modules/asset/sections.test.ts` 第二条（三个族各发一次真请求、递归扫请求体的键） | 部分 | 白名单仍没有一处共用的「出网字段」表，三个族各自建体（改一处漏两处）；这一轮把那一块补成「三个族都被一条用例扫住」，结构没变 |

### §8 工具（5 条）

| TRD 条款 | 要求什么 | 代码落点 | 状态 | 差什么 |
|---|---|---|---|---|
| §8-1 工具是无状态单例 | 一个类一份实例，没有按目录实例化 | `builtin/BuiltinSource.ts:100` 的 `this.instances ??= TOOL_CLASSES.map((Cls) => new Cls(this.app))`（一台宿主一份） | 符合 | 出厂那份名单今天 20 把（`TOOL_CLASSES:38-59`）；账上那 22 把里剩下的两把（`async_exec` / `async_timeout`）在另一颗来源（`plugins/async-tasks/AsyncTaskSource.ts`），两处合起来才是 22 |
| §8-2 目录从调用上下文取 | `ToolCallContext`，不从构造参数取 | 工具里读 `ctx.cwd`（`builtin/CwdTool.ts`、`ReadTool.ts` 等）；`packages/core/src/Tool.ts` 的 `ToolCallContext` | 符合 | — |
| §8-3 其余依赖从根取 | `app.assets` / `app.images` / `app.config` / `app.log` | `builtin/BuiltinSource.ts:32` 的 `ToolDeps = Pick<App, "config" \| "assets" \| "images">` | 不符 | 根上没有 `log`（`grep -rn "app\.log\b" packages/` 零命中）；`images` 有（`App.images` 是 getter，配了图片模型才在）。TRD 这一句里最后一格指错门 |
| §8-4 可用性由工具自己声明两项 | 那格域在不在、模型收不收那类输入 | `packages/core/src/Tool.ts` 的 `requires` / `requiresModelInput`；`Assembly.availabilityOf()` | 符合 | — |
| §8-5 结果交 `AgentNS` 段 | 不判模型、不判方言 | `Tool.call` 交 `AgentNS.ToolResult` | 符合 | — |

### §9 模块（6 条）

| TRD 条款 | 要求什么 | 代码落点 | 状态 | 差什么 |
|---|---|---|---|---|
| §9-1 模块是挂在根上的具名服务 | 插件包是它的载体；没装它的宿主里这个名字不存在 | `app/Modules.ts` + `App.provide()`；今天五个模块：`tasks`（`plugins/async-tasks/index.ts:32`，表外的新名字）、`mcp`（`plugins/mcp/index.ts:36`）、`handoff`（`plugins/handoff/index.ts:51`）、`guard`（`plugins/guard/index.ts:39`）、`upgrades`（`plugins/upgrades/index.ts:62`）；`crash` 不 `provide`（§9 那张表本来就是「提供：—」） | 符合 | — |
| §9-2 表里五个模块 | `handoff` / `guard` / `mcp` / `upgrades` / `crash` | `app.modules.names()` 今天五个名字 `["tasks", "mcp", "handoff", "guard", "upgrades"]`（装序：`async-tasks` → `mcp` → `handoff` → `guard` → `upgrades`）：表里那五个都在 —— `handoff`（`app.handoff`：行上三格 + 门那一本账 + 四条过程进模块表）、`guard`（`app.guard` + `innerLoopStart` 中间件 + 一条过程，`requires: ["handoff"]`）、`mcp`（`app.mcp` + `config.mcp.*` 三条进模块表）、`upgrades`（`app.upgrades`：pin / registry 询问 / 退出码，`host.upgrade` 进模块表）、`crash`（按 §9 表「提供：—」，只订阅 `agent.failed`）；表外多一个 `tasks` | 符合 | 备注：`tasks` 不在 TRD §9 那张表上（按 §10「只许加名字」处理，待仓主确认 —— 第三节第 15 条）；这一个是表外加法，不是表里那一行没落实 |
| §9-3 `app.handoff` 的提供面 | 交接模块提供 `app.handoff` | `plugins/handoff/index.ts:51` 的 `app.provide("handoff", …)` 交出 `Handoff` 那一份服务，八格都在它身上：`cellsOf`（`Handoff.ts:63`）/ `withCells`（`:68`）/ `updateAutoHandoff`（`:82`）/ `arm`（`:95`）/ `disarm`（`:103`）/ `gateAt`（`:113`）/ `forget`（`:124`）/ `forgetAgent`（`:135`）；四条过程进模块表（`plugins/handoff/index.ts:126`）；交接那一趟取门走服务（`handoff/Document.ts:558` 的 `gatesOf(app)`），写行也走服务（`handoff/procedures.ts:122` 的 `Handoff.of(app).updateAutoHandoff`） | 符合 | 备注（不是缺口）：模块内部 `Swap.ts:72` / `Auto.ts:122` / `thresholds.ts:60` 仍直接调 `cells.ts` 那一对纯函数 —— 那是同一颗的配套代码，不走服务面 |
| §9-4 模块的路由组 | `host.handoff.*`、`mcp.*`、`host.upgrade`、设置阈值那一条 | 模块表四组：交接 4（`handoff.start` / `handoff.cancel` / `handoff.status` / `session.updateAutoHandoff`，`plugins/handoff/index.ts:126`）、防护 1（`session.updateThresholds`，`plugins/guard/index.ts:48`）、MCP 3（`config.mcp.list` / `config.mcp.update` / `config.mcp.delete`，`plugins/mcp/index.ts:38`）、升级 1（`host.upgrade`，`plugins/upgrades/procedures.ts:28` 与 `:43`）；`host.upgrade` 已不在核心表（`api/coreProcedures.ts` 的头一段写着它归 `upgrades` 那一颗） | 符合 | — |
| §9-5 挂模块只有一个口 `app.provide` | 核心只认容器，不 import 任何模块的类型 | `App.provide()`（`App.ts:338`）；`packages/sdk/src/modules/session/` 与 `packages/sdk/src/api/` 里对 `../handoff/` / `../guard/` / `../plugins/` 的 import 零命中；行上那三格由 `app.rows.claim` 认领、`modules/session/records.ts` 按 `app.rows.claims("session")` 折；`Session.handoffGate` 那一格这一轮摘掉了，门按会话记在模块服务上（`plugins/handoff/Handoff.ts` 的 `gates`）；`modules/workspace/reload.ts` 里对 `../plugins/` 的 import 也一条不剩（原先那一处是 `app.module<Mcp>(MCP_MODULE)`，2026-12-15 摸成了「模块订阅 `workspace.refreshed` 自己重读自己那几份」：`plugins/mcp/index.ts` 的 `app.on("workspace.refreshed", …)` → `Mcp.refresh(cwd)`） | 符合 | — |
| §9-6 不装某个模块，核心代码里不出现它的名字 | 核心不出现模块名 | 袋子那一半清了：`SessionPatch` 上那一格收成了通用的 `ext?: { key, changes }`（`modules/session/Sessions.ts:124-134`，核心不再知道袋名），`Session.handoffGate` 那一格也摘了、门按会话记在 `plugins/handoff/Handoff.ts` 的 `gates` 上；`packages/sdk/src/modules/session/` 与 `packages/sdk/src/api/` 里对 `../handoff/` / `../guard/` / `../plugins/` 的 import 一条不剩；`modules/workspace/reload.ts` 与 `modules/workspace/procedures.ts` 里也零命中：`grep -n "mcp\|MCP\|Mcp"` 两处都是零，回执里 `reread` 只剩核心自己那两份、`errors[].stage` 与它同一套名字、`sources`/`available`/`before` 按权限四维记（`dimensionSchema`）、`disconnected` 删了（实例：`plugins/mcp/index.ts` 的 `app.on("workspace.refreshed", …)` 自己重读清单，`McpSource.discover` 里断掉的那几条记一行日志） | 部分 | 交接态本身还在会话域：`modules/session/Sessions.ts:332` 的 `beginHandoff`、`:351` 的 `endHandoff`、`:361` 的 `cancelHandoff`（`:1831` 调它）与那一条拒因码 `handoff-in-progress`（`:336`、`:338`），`modules/session/updates.ts:259` 的 `_handoff` 那一片 —— 这几个是会话域自己的状态机与线上片名，不是注释 |

### §10 线上契约（10 条）

| TRD 条款 | 要求什么 | 代码落点 | 状态 | 差什么 |
|---|---|---|---|---|
| §10-1 形状声明成 zod，类型从 schema 推 | `HostApi` 那一份 | `api/Procedures.ts` 的 `procedure({ kind, input, output })` + `HandlersOf<T>` 从表推出 | 符合 | — |
| §10-2 线上名字、入参、出参只写在过程表里 | 路由器与 `connectHostApi` 都从表派生，不各写一遍名字 | `server/trpc.ts` 的 `mergeProcedures`；`server-client/hostApi.ts` 的 `hostApiOf` | 符合 | — |
| §10-3 客户端是 `server-client` 子路径，没有 `packages/agents-client` | — | `packages/sdk/src/server-client/`（`connectHostApi` / `ClientError` / `ensureHost`）；`ls packages/` 只有三个包 | 符合 | — |
| §10-4 两张表（核心表 / 模块表） | 交接与防护那四条在模块表里，客户端靠快照知道装了哪些 | 模块表：`app/Routes.ts` 的 `register(table, handlers)` + `server/trpc.ts:127` 的 `mergeProcedures`，今天 5 + 3 条 —— 交接 4（`handoff.start` / `handoff.cancel` / `handoff.status` / `session.updateAutoHandoff`，`plugins/handoff/index.ts:126`）、防护 1（`session.updateThresholds`，`plugins/guard/index.ts:48`）、MCP 3（`config.mcp.list` / `config.mcp.update` / `config.mcp.delete`，`plugins/mcp/index.ts:38`）；核心表 66 条（`asset` 3 / `config` 6（`config.agents.*`）/ `form` 2 / `host` 3 / `models` 14 / `notice` 3 / `plugins` 2 / `runtime` 1 / `search` 2 / `session` 22 / `settings` 2 / `workspace` 6），里面一条 `handoff.*`、`session.updateThresholds`、`session.updateAutoHandoff`、`config.mcp.*` 都没有（那三条的说明已从核心表挪走，`api/coreProcedures.ts:21-23`）；快照：`host.initialize` 报 `procedureNames()`（核心表键 + 每张登记表键，`api/coreProcedures.ts:162-167`）与 `app.modules.names()`。**四张模块表都从 SDK 出口转出**（`packages/sdk/src/index.ts`）：`handoffProcedures` / `guardProcedures` / `mcpProcedures` / `upgradesProcedures`，各连它那组 `*Handlers` 一起（与那两处原本的写法同一份）；客户端靠 `connectHostApi(url, options, [那一张])` 把表交给调用口，所以转不出去的表等于「装了也调不到」（上一版只转了交接与升级两张，防护那 1 条与 MCP 那 3 条就是这种情况） | 符合 | — |
| §10-5 核心表的条数 | 66 条过程 + 一条订阅 + 六个变体（`TRD.md` §10，2026-12-16 的读数） | 核心表 66 条过程（`asset` 3 / `config` 6（`config.agents.*`）/ `form` 2 / `host` 3 / `models` 14 / `notice` 3 / `plugins` 2 / `runtime` 1 / `search` 2 / `session` 22 / `settings` 2 / `workspace` 6）；模块表 5 + 3 + 1 条（交接 4：`handoff.start` / `handoff.cancel` / `handoff.status` / `session.updateAutoHandoff`；防护 1：`session.updateThresholds`；MCP 3：`config.mcp.list` / `config.mcp.update` / `config.mcp.delete`；升级 1：`host.upgrade`）；订阅两条（`session.update` / `session.watch`，`modules/session/procedures.ts:326` 与 `:343`）；`_` 变体九个 | 部分 | 过程那一格对上了（66 对 66：设置那一期摘掉 14 条 `config.*`，换进 `settings.*` 两条与 `models.*` 十四只；用户插件那一域再添 `plugins.list` / `plugins.setEnabled`）；还差两样：订阅 2 对 1、变体 9 对 6（第三节第 4 条） |
| §10-6 三层分工 | 客户端一直在、`packages/host` 只是预装、`sdk` 用户选装 | `packages/host/src/index.ts:79-98` 的 `PRODUCT_PLUGINS` 是十二颗插件包（十三项装配 —— `plugins/mcp/` 那一颗拆成 `mcp` 模块与 `mcpServers` 来源），`:117` 那个 `for` 循环逐颗 `app.install`；`App` 自己一个插件都不装。第十三颗 `upgrades` 不在清单里，由 `runHostCli` 在装配现场装（`packages/host/src/cli.ts:394` 的 `app.install(upgrades({ requestExit: … }))`）—— 它要的是**这个进程**的退出能力（`process.exit`），那一样东西不是「这一份产品预装什么」那条决定，只在装配现场拿得到 | 符合 | — |
| §10-7 过线那一刻的校验只有一处 | 入参与出参的 schema；形状属于别的层时用 `borrowedSchema<T>()` | `api/Procedures.ts` 的 `borrowedSchema`；`mcp/procedures.ts`、`modules/session/procedures.ts` 都用它放行内核那份形状 | 符合 | — |
| §10-8 错误两套 | 域错误带 `reason`、跨线折成 `HostError`、客户端折成 `ClientError` | `link/hostError.ts` 的 `HostError(category, code, message, details?)`；`server/trpc.ts` 的 `errorFormatter` 与「每一条过程都挂」的 `gate`；`server-client/errors.ts` 的 `ClientError` | 部分 | 分层这三段都在；分类只有七个（`invalid-params` / `not-found` / `unsupported` / `cancelled` / `auth` / `busy` / `internal`），TRD 附录 B 那八个里还剩三个不在（见附录 B-2）；`auth` 这一分类现在有来路了（`unauthorized`，见 B-2） |
| §10-9 投递是 keyed 的 | `idempotencyKey`；同键重投不新增行、不新增队列条目、不多跑一次；换内容报 `idempotency-key-mismatch`；键跟着消息那一行活 | `modules/session/procedures.ts:270` 与 `:644-652`（长度 1..`IDEMPOTENCY_KEY_MAX`）；`modules/session/Session.ts:600-612` 的判重与 `idempotency-key-mismatch`；`link/errors.ts:57` | 符合 | — |
| §10-10 契约冻结与「只许加名字」 | 19 条起、只许加名字、不许改已有形状 | 机器判据：指纹算法一处（`packages/sdk/src/link/contractFreeze.ts` 的 `fingerprintNode` 与 `contractDiff`，三样判据 `removed` / `shape` / `added`），快照 `packages/sdk/test/contract-freeze.json`（今天五张表 71 条名字：核心 62、交接 4、防护 1、MCP 3、升级 1）；两条尺子共用那一份算法：`packages/sdk/src/link/contractFreeze.test.ts`（`pnpm test` 里那一条，读 `src`，改完形状不必先构建就红）与 `scripts/contract-freeze.mjs`（读 `dist`；`node scripts/contract-freeze.mjs`，根 `package.json` 的 `check:contract` 就是这一句）；生成只一条命令 `node scripts/contract-freeze.mjs --write`，且只收「只加了名字」那一档 —— 有删名或改形状就拒，要先把快照里那一条删掉再跑（那一次删除在 `git diff` 里看得见） | 符合 | 尺子量不到的三样写在 `contractFreeze.ts` 的文件头：`borrowedSchema<T>()` 那一格只记 `borrowed`（`T` 在运行期已经抹掉，「同一个位置上换一份借来的形状」抓不到）、`.refine()` / `.transform()` 的判据不进指纹、`z.lazy` 后面不展开。另：`host.initialize` 的出参加那一格可选 `launcher` 已经落库（`12d99a4c`），落的时候按流程先删快照里那一条再 `--write`，那块尺子现在绿 |

### §11 内核（10 条）

| TRD 条款 | 要求什么 | 代码落点 | 状态 | 差什么 |
|---|---|---|---|---|
| §11-1 驱动原理三样 | 外循环、内循环、收信箱 | `packages/core/src/Agent.ts` 的 `for await (const entries of this.inbox.asTakeAll())`（`:1377` 一带）、`runTurn()`（`:1503`）、`Inbox` | 符合 | — |
| §11-2 `Agent` 常驻 | `start()` 之后不返回；投递是推一条并叫醒；`close()` 关收信箱 | `Agent.start()` / `Agent.runOnce()`（`:1221` 那一带是「start + 等空闲 + stop」的外壳） | 符合 | — |
| §11-3 状态三格 | `working` / `pending` / `idle`；`pending` 是「还有输入没被取走」 | `AgentNS.AgentState`；内核那一格是「队列空不空 / 这一批在不在跑」的派生，四条路都调 `Agent.ts` 的 `refreshStateFromInbox`（进了一条 `send()`、放回旧条目 `restore()`、排着的被作废 `clearInbox()`），外循环头尾两处照旧（`:1383` 批头 `working`、`:1411` 批尾 `idle` 或 `pending`）；`modules/session/records.ts` 的 `state` 三档；`modules/session/updates.ts` 的 `state_update` 三档（取值域这一笔补上 `pending`；报的是内核 `agent.state` 那一格，由内核 `working` / `pending` / `idle` 三条事件与订阅快照取，**不是**拿排队条数现折；`sendState` 那一处去重）；过 ACP 时 `pending` 折成 `_pending`（`acp/dialect.ts` 的 `acpStateUpdateOf`：ACP 的 `state_update` 只有 `running` / `idle` / `requires_action` / `unknown`，不带 `_` 的未知值是它留给将来变体的位子；那一折的守卫是 `acp/dialect.test.ts`，取值域从本仓 schema 上读） | 符合 | — （「还有输入没被取走」在输出闸一开始就关着、一趟都没跑过的那一种情形上也不再靠批边界：投进来那一刻内核就落到 `pending`，开闸被取走才是 `working`，跑完队列空了才回 `idle`；清空排队区反过来对——一条不剩了不该还停在 `pending` 上。两处用例：`modules/session/updates.test.ts` 第二条（闸关着 + 队列里一条 → `pending`；开闸跑完 → `idle`）、`vslice` 17.2 / 17.3 / 23.7（闸关着投两句，行与流上报的是 `pending`） |
| §11-4 core 的四格改动 | `use(hooks)`、`DENIABLE_HOOKS` 导出、`AgentState` 第三格 `pending`、`prepared` 移出 `AgentNS` | `Agent.ts:730` 的 `use(hooks: AgentHooks)`；`:503` 的 `export const DENIABLE_HOOKS`；`pending` 见上一条；`AgentNS` 里没有 `prepared` | 符合 | 四格全在，是 TRD 里唯一一处按清单点过并已全清的段落 |
| §11-5 流式发增量原件，拼装只有一份 | `AgentNS.Delta`；整条由 `message.changed` / `message.finished` 兜 | `packages/core/src/applyChunk.ts:34` 的 `applyChunk(receiver, delta)`；core 与客户端共用这一处 | 符合 | — |
| §11-6 钩子分两类 | 能拒的四档：`onInnerLoopStart` / `onToolStart` / `onUnknownTool` / `onSubAgentStart` | `Agent.ts:503` 的 `DENIABLE_HOOKS`（四档）；`dispatchHook` 读它（`:752`） | 符合 | — |
| §11-7 `onStart` 不能拒 | 钩子跑到那里时本批已从队列取出 | `DENIABLE_HOOKS` 里没有 `onStart`；`dispatchHook` 按它分派 | 符合 | — |
| §11-8 队列在内存，库里那一组是账 | 入队写一行、取件删一行、清空删一段 | `store/Store.ts` 的 `SessionInboxStore`；`modules/session/Session.ts` 的 `push()` 一个事务里写 messages + inbox | 符合 | — |
| §11-9 中断之后半截怎么处置由配置给 | 中间不再有一层缺省 | `modules/config/Config.ts` 的 `interruptStrategies()`；`Sessions.bootstrap` 与 `modules/session/oneShot.ts` 都从它取三项 | 符合 | — |
| §11-10 读写口可加可改 | 恢复历史、撤回、换模型、清队列 | `Agent.restore()`、`Agent.rewind()`、`Agent.clearInbox()`、`Agent.waitForState()` | 符合 | — |

### §12 宿主（4 条）

| TRD 条款 | 要求什么 | 代码落点 | 状态 | 差什么 |
|---|---|---|---|---|
| §12-1 host 只做产品决定 | 数据根、端口、插件清单、默认值、信号 | `packages/host/src/index.ts`（装配根 + `PRODUCT_PLUGINS` + `modelFromEnv`）；子命令、数据根、端口解析、信号、收尾、升级、ACP 都在 `packages/host/src/cli.ts`。2026-12-15：`serve` 多一格 `--launcher`（启动方式声明「这台机器上有人能在装完包之后把它重新拉起来」），它经 `AssembleAt.launcher` → `AppDeps.launcher` → `host.initialize.launcher`（可选布尔，加法）报到线上 | 符合 | — |
| §12-2 四个子命令 | `serve` / `token` / `version` / `--help` | `packages/host/src/cli.ts:38-42`：`serve` / `acp` / `token` / `version` / `--help` 五个；`token` 这一支今天真跑得起来（`parseTokenCommand` `:152`、`runToken` `:221`、分派 `:479`） | 不符 | 多一个 `acp`（§17 就是它，TRD 这一节忘了记） |
| §12-3 插件清单是产品决定 | 清单在 `packages/host` | `packages/host/src/index.ts:79-98` 的 `PRODUCT_PLUGINS` + `:117` 的安装循环；另有一颗 `upgrades` 不在清单里 —— 由 `runHostCli` 在装配现场装（`sdk/host/cli.ts:394`），因为它要的是这一个进程的退出能力，不是「产品预装什么」那条决定 | 符合 | 这一轮把清单从 `App` 的构造器搬到了 host；`App` 里只剩 `install` 的定义，一个插件都不装 |
| §12-4 出厂清单属于产品，不进 sdk | 端点、模型、图片模型、出厂定义、恢复出厂 | `packages/sdk/src/factory/index.ts`（端点与模型）、`packages/sdk/src/factory/opencode-go.ts`、出厂定义（`factory/index.ts` 那一份文档）；`config.*.reset` 已随设置那一期退场，恢复出厂今天是 `models.*.reset` 与 `modules/definition/edits.ts` | 不符 | 全套出厂数据都在 sdk 的 `config/` 里；「产品」那一层没有第二份数据，也没有一个包属于「产品数据」（第四节第 8 条） |

### §13 用例预算（4 条）

| TRD 条款 | 要求什么 | 代码落点 | 状态 | 差什么 |
|---|---|---|---|---|
| §13-1 每域 0~2 条 | 用例只证明「人会做错、且错了没人发现」 | 20 个 `*.test.ts`、90 条 `it(`；`mcp` 一个域五个文件（`McpConfig` / `McpConnections` / `McpTaskBridge` / `mcpTools` / `procedures`）、`server-client` 五个文件 | 不符 | 预算不成立：`mcp` 与 `server-client` 各自远超 2 条（第四节第 9 条） |
| §13-2 不设覆盖率门槛 | — | 没有任何覆盖率配置（`grep -rn coverage package.json packages/*/package.json` 零命中） | 符合 | — |
| §13-3 抽样｜不写三类断言 | 不写接线、不写「校验会抛错」、不写规则本身 | 抽样到的三处反例：`app/Plugin.test.ts` 三条盯的是接线（`install` / `pipeline` / `routes` / `provide` 都通）；`link/errors.test.ts` 断的是规则本身（码表与源码的对应）；全仓 `toThrow` 九处 | 不符 | 三类今天都在写（这一行是抽样结论，没有逐条读 90 条用例） |
| §13-4 必须有跨进程真流程 | 起宿主、连上、发一句话、收到流 | 用例里没有起真宿主的：`server/trpc.test.ts` 用内存 transport；跨进程那套在 `scripts/` 的尺子（`vslice.mjs` / `acp-smoke.mjs`（原来那一支 `core-tools.mjs` 2026-12-17 删了））里 | 不符 | 真流程在尺子里，不在这 90 条用例里 |

### §14 实施顺序（4 条）

| TRD 条款 | 要求什么 | 代码落点 | 状态 | 差什么 |
|---|---|---|---|---|
| §14-1 没有总账不许开工 | 账的形状是「`ACCEPTANCE.md` 每一行 → 新实现位置，或者判词」 | `dev-docs/ledger/ACCEPTANCE.md`（238 行，2026-12-14 填齐；按今天的读数：166 行本仓已有、48 行客户端、0 行真缺、24 行判词） | 符合 | — |
| §14-2 不许把绿灯当进度 | 进度看结构与行为守恒登记率 | 这一册（结构）与 `ACCEPTANCE.md`（行为）就是那两样读数 | 符合 | — |
| §14-3 第二步骨架的四样 | 四组登记表（`pipelines` / `events` / `modules` / `routes`）、两张表的 `rows`/`live` 签名、`Store` 八组、里面没有业务 | `App` 上有六格登记表（多 `sources` 与 `rows`）；`Workspaces` / `Sessions` 各有 rows 与 live；`Store` 八组齐（`credentials` 那一组有 `put` / `get` / `byDigest` / `list`） | 部分 | `credentials` 那一组没有契约；登记表是六格不是四格（TRD 这一节写四组） |
| §14-4 用例整理、文档收口排在最后 | 全部搬完再谈 | 账在搬的过程中一直写（`dev-docs/ledger/` 八份），用例也在涨（§13-1） | 部分 | 这一条与「每搬一块登记一次」本来就冲突：前者要等，后者要边搬边写；今天按后者办 |

### §15 待定（1 条）

| TRD 条款 | 要求什么 | 代码落点 | 状态 | 差什么 |
|---|---|---|---|---|
| §15 素材内存缓存的上界与淘汰 | 按活着的会话引用集合算，还是一律不淘汰 —— 待定 | `modules/asset/Assets.ts` 的 `bytes`（按 `assetId`）那一处缓存，只有 `forget()` 那一处清 | 未实现 | 上界与淘汰策略都还没定；今天取的是「一律不淘汰」，重启之后靠唤醒时的 `remember()` 填 |

### §16 非目标（4 条）

| TRD 条款 | 要求什么 | 代码落点 | 状态 | 差什么 |
|---|---|---|---|---|
| §16-1 不为「将来可能有用」预留结构 | 等到有真实用例再长 | 反例一处：`modules/form/types.ts` 的 `blocking` 那一格今天没有消费者（注释自己写着「今天没有任何一处按它按住投递」）。`events` 那一张这一轮长出了第一个订阅者（`plugins/crash`），不再是反例 | 部分 | 剩下那一处是「留着等以后」，与 §1.2 的奥卡姆是同一笔账 |
| §16-2 不做多装配根、服务容器、DI 容器 | — | 全仓只有一个 `App`；`Modules` 只是名字到值的 Map（`app/Modules.ts`），模块自己 `new`，没有容器在接管构造 | 符合 | — |
| §16-3 不在核心代码里出现任何模块的名字 | — | 同 §9-6：袋子那一格已收成通用的 `ext: { key, changes }`，import 一条不剩，`Session.handoffGate` 已摘 | 部分 | 同 §9-6：交接态还在会话域 —— `beginHandoff` / `endHandoff` / `cancelHandoff`（`modules/session/Sessions.ts:332` / `:351` / `:361`）、`handoff-in-progress` 那条拒因码（`:336`）与 `modules/session/updates.ts:259` 的 `_handoff` 那一片 |
| §16-4 不在代码注释里立规矩 | 注释只写这里会出什么错 | 到处是规矩：`app/Pipelines.ts` 文件头「五条语义都在下面这一折里」、`app/Rows.ts`「认领是一个动作，不是一份声明」、`handoff/Document.ts`「四条口径」、`mcp/McpConnections.ts` 文件头三条决定 | 部分 | 判据（「删掉这一行，读者会不会做错一个决定」）没有落下；成篇的规矩是常态 |

### §17 ACP 入口（9 条）

| TRD 条款 | 要求什么 | 代码落点 | 状态 | 差什么 |
|---|---|---|---|---|
| §17.1-1 翻译进程，不持业务状态 | 对外 stdio 上 ACP，对内是宿主的一个 ws 客户端 | `packages/sdk/src/acp/`（`agent.ts` 只 `host.query` / `host.subscribe`；`acp.ts` 管 stdio 帧）；`host/cli.ts` 的 `acp` 子命令 | 符合 | — |
| §17.1-2 发现与拉起 | 读 `<数据根>/run/host.json` 再 `kill(pid, 0)` 探活；不活就后台拉起一台 `serve`，`stdout` 与 `stderr` 一起重定向到 `<数据根>/v2/logs/acp-spawn.log` | `packages/sdk/src/server-client/ensureHost.ts`；路径在 `host/paths.ts`（`logs`、`hostFile`）。2026-12-15：「拉哪一份」多一格版本范围（`EnsureHostOptions.range`，客户端交的是 `AGENTS_HOST_RANGE`）：pin 优先，其次本地那一份，两样都给不出时才走 `npx -y @ai-zen/agents-host@<range>`（发布安装里宿主没随包带的那一支因此走得通） | 部分 | 名字与 TRD 相同（`run/host.json`），**位置多一层**：这一代的落点全在 `<数据根>/v2/` 下（`host/paths.ts` 的 `pathsFor`；隔离的做法与理由见 `ACCEPTANCE.md` 9.22 与第四节第 10 条） |
| §17.1-3 两条 stdio 纪律 | `stdout` 只有 ACP 帧、日志一律 `stderr`；客户端纯 stdio 不许继承宿主 `stdout` | `acp/acp.ts`（帧走 `stdout`、诊断走 `stderr`）；`server-client` 纯 stdio 那一侧自己写 `stdout` | 符合 | — |
| §17.2-1 做的七条 | `initialize` / `session/new` / `session/prompt` / `session/cancel` / `session/update` / `session/list` / `session/resume` / `session/close` | `acp/agent.ts:89-113`：`initialize`、`session.new`、`session.prompt`、`session.list`、`session.resume`、`session.close` 六条入口 + `session.cancel` 通知；`session/update` 是服务端发出的通知（同一处派发） | 符合 | 七条切不开那一组齐了 |
| §17.2-2 不做的那些 | `auth/*`、`terminal/*`、`tool_call/cancel`、`session/delete`、`set_title`、`set_config_option`、plan、slash command 广告、subagent 分栏、压缩、`session/resume` 的历史重放 | 都没注册（`acp/agent.ts` 只注册上面那七条）；被叫由 SDK 回 `-32601` / `-32602` | 符合 | — |
| §17.3-1 用官方 SDK，不手写协议 | `@agentclientprotocol/sdk`（`experimental/v2`） | `acp/*.ts` 从包里取方法与类型；帧、坏帧、批量、`id` 类型、初始化两道闸、版本协商都不在 `acp/` 里 | 符合 | — |
| §17.3-2 错误句子分两类 | 宿主来的过线是成品句子；`-32601` / `-32600` / `-32602` 由 SDK 的英文原句接管 | `acp/failures.ts`（分类到 ACP 码的映射） | 符合 | — |
| §17.4-1 ACP 不改 tRPC 那张表 | 适配层直接从表里取，不经过路由器 | `acp/agent.ts:170` 一带从 `coreProcedures["host.initialize"]` 取 `output.parse`，直接 `host.query` | 符合 | — |
| §17.4-2 不拿 ACP 通道给命令行客户端下发提示 | `session/prompt` 的响应只装答案 | `acp/agent.ts` 的 prompt 那一段只交答案流，提示走通知 | 符合 | — |

### 附录 A 文风与文案（4 条）

| TRD 条款 | 要求什么 | 代码落点 | 状态 | 差什么 |
|---|---|---|---|---|
| A.1 抽样｜散文 | 完整句子、第三人称、不用代词指东西、不设问不感叹 | 抽样：用户文案都是完整句（`notices.t(...)` 收的是中文成品句）；错误句子按 `<事实>: <上下文>` 写（`shared/hardLine.ts`、`host/lifecycle.ts`） | 部分 | 这一册不逐句判（全仓几千句文案，判据是人读）；抽到的都是完整句，但「不用代词指东西」有反例（`notices.ts` 里「它」出现得不少） |
| A.2 抽样｜注释 | 0 行是合法结果；只写陷阱与「为什么不那么做」 | 文件头成篇（`handoff/Document.ts`、`mcp/McpConnections.ts`、`app/Rows.ts`） | 部分 | 密度远高于「0 行合法」，且不少是「分节符 + 规矩」而不是「这里会出什么错」 |
| A.3 抽样｜三类文本 | 用户可见文案按语言渲染成品；宿主错误与日志英文；命令行输出英文 | 文案在产生处本地化：`Notice.t` / `blockedSentence(t, …)` / `App.t`；`mcp/discover.ts` 与 `modules/definition/fields.ts` 的 `warn` 是英文；`host/cli.ts` 的 `writeStderr` 是英文 | 符合 | — |
| A.4 抽样｜英文措辞 | 完整句、`Cannot` / `does not`、大写开头、句末不加句号、值用双引号、保留 `cause` | `Cannot read MCP directory "…": …`（`mcp/discover.ts`）、`Cannot announce … to the watchers`（`modules/session/Sessions.ts`）都是这个形状 | 部分 | 交回模型的那几处带符号与中文口味：`mcp/mcpTools.ts` 的 `❌ MCP server "x" is not configured`、`Tool "x" does not exist.`（`plugins/unknown-tool-hint`）；同一类句子两种标点 |

### 附录 B 失败码（8 条）

| TRD 条款 | 要求什么 | 代码落点 | 状态 | 差什么 |
|---|---|---|---|---|
| B-1 码表只在两处声明 | `link/errors.ts` 的 `HOST_ERROR_CODES` 与 `BOUNDARY_CODES`；出网与消费两侧按它翻译 | `packages/sdk/src/link/errors.ts:33`（`HOST_ERROR_CODES`）、`:187`（`BOUNDARY_CODES`）；`server/trpc.ts` 的 `errorFormatter`、`server-client/errors.ts` 的 `ClientError` | 符合 | — |
| B-2 八个业务码 | `not_found` / `invalid_params` / `conflict` / `busy` / `unsupported` / `config_invalid` / `not_available` / `unauthorized` | `packages/sdk/src/link/errors.ts` 的 `HOST_ERROR_CODES`（今天 72 个键，按分类分组）；分类七个见 `packages/sdk/src/link/hostError.ts` 的 `HostErrorCategory`：`invalid-params` / `not-found` / `unsupported` / `cancelled` / `auth` / `busy` / `internal`。`unauthorized` 这一档这一版已经有了：`HOST_ERROR_CODES.unauthorized` → `auth`，抛点只有一处 —— `packages/sdk/src/server/trpc.ts` 的 `gate`（每一档过程都挂它） | 不符 | 还剩三格不在（`conflict` / `config_invalid` / `not_available`），多一格 `cancelled`；写法也不同（kebab 对 snake）。「八个」这个数今天不成立；`unauthorized` 那一格已按附录 B 补上了（令牌不对 → 重新取一次令牌 → 不带 details，线上帧的 `data.hostCode` / `hostCategory` 就是这两格） |
| B-3 四个边界码 | `input_invalid` / `output_invalid` / `downstream` / `internal` | `link/errors.ts:180-183` 的 `BOUNDARY_CODES` 只有两条（`procedure-missing` → `not-found`、`input-invalid` → `invalid-params`）；另两类由 `internalError()`（`shared/hostError.ts:42` 一带）与 `server/trpc.ts` 的映射认 | 部分 | 四个变成「两条声明 + 两条由层认出来」，名字也不同（kebab 对 snake） |
| B-4 线上那一帧 | `hostCode` / `code` / `path` / `details` / `original` / `errorName` / `issues` | `server/trpc.ts` 的 `errorFormatter` 与 `internalError()` | 符合 | — |
| B-5 栈不出网 | 栈说的是实现，不是「发生了什么」 | `internalError()` 只交分类与码；`errorFormatter` 里没有 `stack` | 符合 | — |
| B-6 客户端看到的那一格 | `ClientError`：`code` / `params.reason` / `params.original` / `details` / `cause` | `server-client/errors.ts`；`server-client/hostClient.ts` 每一次调用失败都折在那一层 | 符合 | — |
| B-7 收工时还在飞的请求按 `connection_lost` 结束 | 不混进业务码 | `server-client/errors.ts` 的 `CONNECTION_LOST`；`hostClient.ts` 的断开处理 | 符合 | — |
| B-8 八个业务码落到七个 tRPC 码 | `busy` 与 `conflict` 都在 `CONFLICT`，`not_available` 与 `not_found` 都在 `NOT_FOUND` | `server/trpc.ts:93-103` 的映射（`busy: CONFLICT`、`unsupported: METHOD_NOT_SUPPORTED`、`internal: INTERNAL_SERVER_ERROR` …） | 部分 | 映射在；「八个落到七个」这件事不存在，因为今天只有七个分类，`conflict` 与 `not_available` 没有来路 |

---

## 二、这一轮实测：不符与未实现逐条

按影响排。今天的十五条「不符」与一条「未实现」都在这里；有几条标着「已落」的是这一轮刚翻掉的，留着对走向：

1. **§9-2 五个模块全挂上了 —— 已落（原先判的是「部分」）。** `app.modules.names()` 是 `["tasks", "mcp", "handoff", "guard", "upgrades"]`；`crash` 按 §9 的表本来就「提供：—」；`tasks` 是表外的新名字（第三节第 15 条）。
2. **§10-5 条数与 TRD 差两样 —— 部分（2026-12-16 重判）。** 核心表 **66** 条过程（设置那一期摘掉 14 条 `config.*`、换进 `settings.*` 两条与 `models.*` 十四只；用户插件那一域再添 `plugins.list` / `plugins.setEnabled` 两条，`TRD.md` §10 那个读数已同步成 66）；模块表 5 + 3 + 1 条（交接 4 + 防护 1 + MCP 3 + 升级 1）；仍差两样：两条订阅对一条、九个 `_` 变体对六个。
3. **§10-4 / §9-4 模块表四组 —— 已落。** 交接 4 + 防护 1 + MCP 3 + 升级 1 = 9 条，核心表里一条模块过程都不剩；`host.upgrade` 也跟着搬进去了。
4. **§9-6 / §16-3 核心代码里出现模块名 —— 部分。** 袋子那一半清了：`SessionPatch` 上那一格收成通用的 `ext?: { key, changes }`（`modules/session/Sessions.ts:124-134`），核心不再知道袋名；`Session.handoffGate` 与那四个 import 也都没了。剩下的在会话域的状态机上：`beginHandoff` / `endHandoff` / `cancelHandoff`（`:332` / `:351` / `:361`）、`handoff-in-progress` 那条拒因码（`:336`）与 `modules/session/updates.ts:259` 的 `_handoff` 那一片。
5. **§3.1-1 域表两格不存在 —— 不符。** `search` / `translator` 没有域对象（`credentials` 已有）；`mcp` / `mcpConnections` 那一半这一轮已经搬进模块，不再是差。
6. **§1.1-4 / §3.2-1 `AppDeps` 与 TRD 的六格白名单不符 —— 不符。** 缺 `clock` / `ids` / `log` / `fetch` / `serve`，多 `paths` / `model`。
7. **§3.1-6 / §8-3 `app.log` 不存在 —— 不符。** 全仓零命中；TRD 正文一处指它（§8）一处不认它（§3.2）。
8. **§6.3-2 阶段名没有命名空间 —— 不符。** 裸钩子名，模块开不了自己的阶段。
9. **§4.3-5 `sessions` 的 `ext` 列与「核心格是真列」 —— 不符。** `id` + `payload` + 四条生成列。
10. **§5.4-3 自动刷新 —— 已落（原来判的是「未实现」）。** 三档在 `plugins/auto-refresh/index.ts`（`innerLoopStart` / `outerLoopStart` 两条中间件，档位派发那一刻现读 `config.json` 的 `autoRefreshTools`）；重装那一半在 `modules/session/Sessions.ts` 的 `reassemble()` 与 `modules/workspace/reload.ts:239`。形状上的一处偏差（`off` 档两档中间件仍挂着、不是「一行都不挂」）记在 §5.4-3 那一行的第五格，不写成「符合 TRD 的字面」。
11. **§10-10 契约冻结有了机器判据 —— 已落（原先判的是「未实现」）。** 两块尺子共用 `link/contractFreeze.ts` 那一份指纹（`packages/sdk/src/link/contractFreeze.test.ts` 在 `pnpm test` 里、`scripts/contract-freeze.mjs` 一条命令）：少名字、改形状、多名字三样都红；`--write` 只收「只加了名字」那一档，改形状要先把快照里那一条删掉。它已经当着人红过一次：给 `host.initialize` 的出参加那一格可选 `launcher` 时（后落库于 `12d99a4c`），尺子报的是 `shape core/host.initialize`，快照删了那一条再 `--write` 才收下。
12. **§12-2 子命令五个对四个 —— 不符。** 多 `acp`；`token` 这一支今天三支都真跑（`create` / `list` / `revoke`，`host/cli.ts:221` 的 `runToken`）。
13. **§12-4 出厂清单在 sdk —— 不符。** 端点、模型、图片模型、出厂定义、重置全在 `sdk/src/modules/config/`。
14. **§13-1 / §13-3 / §13-4 用例预算与写法 —— 不符。** 90 条、`mcp` 与 `server-client` 各五个文件；三类断言都在写；跨进程真流程只在 `scripts/` 的尺子里。
15. **§15 素材缓存上界 —— 未实现（TRD 自己标待定）。**
16. **附录 B-2 / B-3 / B-8 码表 —— 不符与部分。** 七类对八码，两条边界码对四条。
17. **§7-1 方言名八个对 TRD 的七个 —— 不符。** 名字逐个列在那一行，多出来的那一个待仓主裁定（2026-12-14 提出），不是写手能删的。

---

## 三、TRD 自己与代码对不上的地方

这一节只记录、不改 TRD：TRD 是裁定，改它要人点头。每条写「TRD 说的 / 今天的事实」。

1. **§1.1 的判据与 §3.2 互斥。** §1.1 说「链不到就是根缺一格」；§3.2 说「没有 `clock`、`ids`、`log`、`fetch`、`serve` 这几格」。两句同时成立不了：要么把那六处 `fetch`、各处的 `Date.now()` 与 `generateMessageId()` 收成根上的格，要么「必须能链到」要收窄。
2. **§1.2 的奥卡姆与 §6.1 / §14 第二步互斥。** 五个口里 `provide` 接上三颗（`handoff` / `guard` / `tasks`）、`routes.register` 一个产品消费者（`handoff` 那三条）、`events` 一个订阅者（`crash`）。「一个消费者算不算有人用」按 §1.2 该删、按 §6.1 该留。
3. **§6.1 那张口表少一行 `rows.claim`。** 代码里今天有五个口（`pipeline` / `on` / `provide` / `routes.register` / `rows.claim`，`app/Rows.ts:4-7` 自己写着「插件第五个口」），TRD §6.1 的表是四行；`Rows` 那一格也不在 §3.1 的登记表六格里。
4. **§10「66 条过程 + 一条订阅 + 六个变体」（2026-12-16 起 TRD 的读数）。** 今天核心表 66 条过程（`asset` 3 / `config` 6（`config.agents.*`）/ `form` 2 / `host` 3 / `models` 14 / `notice` 3 / `plugins` 2 / `runtime` 1 / `search` 2 / `session` 22 / `settings` 2 / `workspace` 6）、模块表 9 条（交接 4 + 防护 1 + MCP 3 + 升级 1）、两条订阅（`session.update` / `session.watch`）、九个 `_` 变体（`_message_removed` / `_notice` / `_handoff` / `_request_open` / `_subagent` / `_inbox` / `_paused` / `_session` / `_form`）。过程那一格对上了；订阅与变体仍是两对一、九对六。TRD 后一句「新增的两个变体以 `_` 开头」也已经不是两个。
5. **§5.1 的 `Source` 接口清单少一格。** TRD 列四格；代码有第五格可选 `forget?(cwd)`（`modules/workspace/Sources.ts:35-47`），而 §5.4 正文又要求「先 `forget` 再 `discover`」。仓主 2026-12-14 已裁定「以实际需要为主」，这一格按实际需要留着 —— 这一条按裁定判符合，这里只记清单少一格。
6. **§4.2 的 `InboxRow` / `CredentialRow`。** 收件箱那一行叫 `InboxEntry`（`store/Store.ts:58`），`InboxRow` 这个名字不存在；`CredentialRow` 在（`modules/credential/records.ts:25`），那一组也有契约了（`put` / `get` / `byDigest` / `list`，`store/Store.ts:171-179`）。
7. **§7「三个族 × 七个方言名」。** 代码是八个键（`modules/models/registry.ts:45-52`：`chat-completions` / `openai-chat` / `deepseek-chat` / `zhipu-chat` / `openai-responses` / `opencode-go-chat` / `opencode-go-responses` / `anthropic-messages`），其中 `opencode-go-chat` 与 `opencode-go-responses` 复用同一对构造器。两种读法（「七个别名 + 三个族名」/「一共七个键」）都凑不出 8 —— 差的那一个是谁、要不要删，**待仓主裁定（2026-12-14 提出）**，不由写手判。
8. **§12「出厂清单属于产品，不进 sdk」。** 那套数据今天在 `packages/sdk/src/factory/`（`index.ts` 与 `opencode-go.ts`），是 §12 那一档的**默认实现** —— 由装配方显式交进 `new App({ seed })`；「产品」那一层没有第二个包。
9. **§13「每域 0~2 条」。** `mcp` 五个文件、`server-client` 五个文件；TRD 自己给的放宽只有「装配与连接那两处」，盖不住 `mcp` 自己的配置面与工具面。
10. **§17.1 的发现文件位置（2026-12-15 起）。** TRD 写 `<数据根>/run/host.json`；今天在 **`<数据根>/v2/run/host.json`**（`host/paths.ts` 的 `pathsFor`）：**名字回到 `host.json`（与 TRD 相同），位置多一层 `v2/`**。那一层是隔离（旧版在同一层写同名的 `run/host.json` / `run/token` / `run/next-version.json`，见 `ACCEPTANCE.md` 9.22）—— 一套规则：**一代一层目录、目录里用本名、文件内 `version` 说自己的形状；两者都是 sdk 主版本**。第四节第 3 条那一行（`paths.ts` 的四份 `.v2`）作废。
11. **§6.3「模块开自己的（`handoff.trip`）」。** `grep -rn "handoff.trip" packages` 零命中；阶段名今天只有裸钩子名这一种形状。
12. **§10「客户端靠一条快照知道装了哪些模块与过程组」。** `host.initialize` 报的是 `app.modules.names()` 与 `procedureNames()`（`api/coreProcedures.ts:162-167`），两份都从登记表派生 —— 那一半成立；不成立的是「模块」那一栏今天三个名字（`handoff` / `guard` / `tasks`，§9-2），客户端按名字开关入口的那一套仍没有可开关的对象。
13. **附录 B 的码名。** TRD 写 snake（`not_found`），代码是 kebab（`not-found`）；TRD 的八个业务码里有四个在代码里没有对应的分类（见 B-2）。哪一边改，要人点头（改码名等于改线上协议）。
14. **§11「core 的四格改动」。** 这一条对得上（`use(hooks)`、`DENIABLE_HOOKS` 导出、第三格 `pending`、`prepared` 移出）。列在这里是因为它是 TRD 里唯一一处「按清单点过并已全清」的段落，其余各节的清单都没这么走过。
15. **§9 那张模块表里没有 `tasks` 这一行。** 今天 `app.modules.names()` 是 `["handoff", "guard", "tasks"]`，第三个是 `plugins/async-tasks` 用 `app.provide("tasks", …)` 挂的（`plugins/async-tasks/index.ts:30`），§9 的表上只有那五个名字。按 §10「新域只许往表上加名字」这一条，它算一次加法，该补进 §9 的表里 —— 但表往哪一行、`tasks` 该叫什么，要仓主确认；在那之前这一格不写成「TRD 要求」。
16. **§6.4「订阅是快照加变化」与今天的 `Events`。** 总线只有 `on()` 与 `emit()`，没有「订阅之后先拿一次快照」那一格；唯一订阅者（`plugins/crash`）按「已经发生」那一条读，不需要快照，本轮裁定不做。这一句要么写进 §6.4 的边界，要么留在这一册当已裁定项。
17. **§12 的四个子命令。** `acp` 那一支（§17 写全了）在 §12 里没有名字，`token` 这一轮才真跑起来。这一节要么补 `acp`，要么改成「五个」。

---

## 四、扫了哪些节、每节几条

从现本 `dev-docs/TRD.md`（604 行，17 节 + 附录 A + 附录 B）逐节读，把「要……」「不许……」「只有一处……」「一律……」这类句子挑出来，一行一条：

| 节 | 规范句（行） | 主要内容 |
|---|---|---|
| §1 设计原则 | 9 | 单根 / 声明靠类型 / 自取 / 唯一注入点 / 链到 / 禁止三件事 / 奥卡姆 / 一份形状 / 一处实现 |
| §2 分层 | 7 | 单向 / core 契约 / `AgentHooks` 改名 / `Plugin` 与钩子表 / 没有 logger 包 / 一域一目录 / `plugins/` |
| §3 根 | 12 | 十格域 / 六格登记表 / 生命周期 / 不做跨域编排 / `AppDeps` 白名单 / `fetch` 几处 / `<类名>Deps` / 类型体操 / 只读入口 / 跨域动作归属 / `app.log` |
| §4 行与活物 | 23 | 两张表 / 两个访问口 / live 存 promise / 生命周期 / 不持指针 / 强引用 / 记忆权威 / 进账一处 / 七个行名 / 核心与扩展 / 扩展认领 / 裸名对象 / 视图不重抄 / 视图一处 / `Store` 八组 / 三实现 / `pathOf` / `extend` 押后 / `ext` 列 / 认领注册表 / 素材两格 / `Blobs` |
| §5 发现与装配 | 18 | `Source` 四件套 / `id` 唯一 / 候选不问权限 / 登记次序 / 三道筛 / 可用性两项 / 权限一处 / 形态四值 / 形态名单 / 先筛后造 / 被拒不可见 / `Assembly` 三格 / 现算 / `report` 与日志 / 发现时机 / 刷新重装 / 自动刷新归插件 / 刷新时机归产品 |
| §6 插件模型 | 20 | 三个词 / `Plugin` 三格 / 五个口 / `requires` / 中间件五条 / 阶段名派生 / 命名空间 / 只有内外循环 / 事件表 / 载荷 / 快照加变化 / 不该做成插件 |
| §7 模型与出网 | 8 | 族与方言名 / `ModelDeclaration` / 三级解析 / `AgentNS` 无关 / 素材端点表 / 方言同步 / 零 IO / 前缀缓存 |
| §8 工具 | 5 | 单例 / 目录从上下文 / 依赖从根 / 可用性两项 / 结果交 `AgentNS` |
| §9 模块 | 6 | 具名服务 / 五个模块 / `app.handoff` / 路由组 / 一个口 / 核心不出现模块名 |
| §10 线上契约 | 10 | schema 起家 / 名字只在表里 / `server-client` / 两张表 / 条数 / 三层分工 / 一处校验 / 错误两套 / keyed 投递 / 契约冻结 |
| §11 内核 | 10 | 驱动三样 / 常驻 / 状态三格 / 四格改动 / 增量与 `applyChunk` / 钩子两类 / `onStart` 不能拒 / 队列的账 / 中断处置 / 读写口 |
| §12 宿主 | 4 | 只做产品决定 / 四个子命令 / 插件清单在 host / 出厂清单不进 sdk |
| §13 用例预算 | 4 | 每域 0~2 条 / 不设门槛 / 不写三类 / 跨进程真流程 |
| §14 实施顺序 | 4 | 总账 / 不看绿灯 / 第二步四样 / 用例与文档排最后 |
| §15 待定 | 1 | 素材缓存上界 |
| §16 非目标 | 4 | 不预留 / 不多根 / 核心不出现模块名 / 注释不立规矩 |
| §17 ACP | 9 | 翻译进程 / 发现与拉起 / 两条 stdio 纪律 / 七条方法 / 不做那些 / 官方 SDK / 错误两类 / 不改 tRPC 表 / 不下发提示 |
| 附录 A 文风 | 4 | 散文 / 注释 / 三类文本 / 英文措辞 |
| 附录 B 失败码 | 8 | 两处声明 / 八个业务码 / 四个边界码 / 线上那一帧 / 栈不出网 / 客户端那一格 / `connection_lost` / 八落七 |
| **合计** | **166** | — |

核事实的手法：`grep -rn` 找落点与零命中，`sed -n` 读关键段落，`node -e` 数条数（`procedure({` 的处数、`it(` 的条数、`*Deps` 的个数）。找不到落点的行给的是这一趟真跑过的 `grep -rn "<关键词>" packages/*/src`。

---

## 五、要人裁定的

1. **§1.1 判据与 §3.2 谁让路**（见第三节第 1 条）。
2. **§1.2 与 §6.1 / §14 的登记表**：`events` 一个订阅者（`crash`）、`routes.register` 一个产品消费者（`handoff` 那三条）、`provide` 三颗 —— 一个够不够算「有人在用」，删还是留。
3. **§10 的条数怎么记**：把「核心表」这个词收窄到那 27 条（域那几张表算别处），还是把 TRD 的数改掉 —— 改数要人点头。**2026-12-16：TRD 那个数已跟着设置那一期改成 64**（`682327e1`）、又跟着用户插件那一域改成 **66**（`0961b0ce`），核心表现 66 条、模块表 9 条；订阅与变体那两样仍未对齐。
4. **附录 B 的码名与码数**：kebab 与 snake 哪一边改；`conflict` / `config_invalid` / `not_available` 三格补回代码还是从 TRD 删掉。（`unauthorized` 那一格已按附录 B 补上了：`HOST_ERROR_CODES.unauthorized` → `auth`，同轮把服务端校验接上了 —— `server/trpc.ts` 的 `gate` 每一次调用都问 `app.credentials.verify()`，客户端的 `server-client/hostClient.ts` 与 `hostLink.ts` 在握手帧里交令牌。）
5. **§7 的八个族名**：多出来的那一个删不删。
6. **§12 的四个子命令**：`acp` 要不要写进这一节（§17 已经把它写全了）。
7. **§4.2-3 定义上两条阈值要不要挪进 `ext`**：挪就是改用户盘上 `agents/*.json` 的形状（要迁移、要兼容读），不挪就是 §4.2 那一句在定义这一侧作废。**已裁定、已改完（2026-12-15）**：挪的是行上那一袋归谁，文件形状一个字不动（老文件读的时候归到 `ext` 那一格）—— 见第五节之二第 10 条。
8. **§6.3 的命名空间**：今天 `app.pipeline(...)` 的产品消费者只有一个（`unknown-tool-hint`），是改名最便宜的时刻；过了这一刻就要带着全部插件一起改。
9. **§5.4-2「刷新之后重装活着的会话」**：今天靠「下一次唤醒现算」绕过去了。这一句要么改成那样写，要么补一条真的重装路。
10. **§13 的预算是不是上限**：`mcp` 与 `server-client` 各五个文件。若「连接那一处放宽」覆盖这两处，§13-1 那一行该改成符合；否则要砍用例。
11. **§11-3 那半句「还有输入没被取走」与内核的判据对不上一种情形**（见 §11-3 那一行）—— **已裁定、已改完（2026-12-15）**：仓主裁「改内核的派生，不改口径」——`pending` 是「还有输入没被取走」（TRD 那半句本来就写清了），「暂停取件」是另一件事、有它自己的事件，两件事分开是本来的设计；状态是循环位置的派生（§11），派生算错了就改派生。内核因此多了第四条置位路（`Agent.ts` 的 `refreshStateFromInbox`：`send()` / `restore()` / `clearInbox()` 三处调，算式只有一条——队列空不空 / 这一批在不在跑），外循环 / 内循环 / 收信箱一样没动。用例：`packages/sdk/src/modules/session/updates.test.ts` 第二条（闸关着 + 队列里一条 → `pending`；开闸跑完 → `idle`），`vslice` 17.2 / 17.3 / 23.7 的判词跟到事实。

---

## 五之二、本轮按「不用等签字、怎么正确怎么来」裁掉的（2026-12-15）

仓主在这一轮末尾给了这条授权。下面每一条都只**判了口径**，除非写明，不动代码；判据一律是同一条：**代码与 `TRD.md` 冲突时是代码错**，而 `TRD.md` 里那些「冻结时刻的读数」不是口径，是记录。

1. **§7 八个族名（原第 5 条）**：`modules/models/registry.ts` 的八个键里 `chat-completions` 是**族名**（`DEFAULT_FAMILY`，§7 那句「配置里只写族名」指的是它），去掉它剩下**正好七个方言名**（`openai-chat` / `deepseek-chat` / `zhipu-chat` / `opencode-go-chat` / `opencode-go-responses` / `openai-responses` / `anthropic-messages`）。代码与 §7 一致，**不改**；`familyNames()` 交出八个是同一件事的另一种数法（族名 + 七个方言）。
2. **§10 的条数（原第 3 条）**：§10 那句「现在表上是 27 条过程」是**冻结那一刻的读数**，而同一节写着「此后新域只许往表上加名字」。今天 67 条是加法的累积，不是改形状；**不改代码**，也不动文档（它是历史读数，不是判据）。
3. **附录 B 的码名与码数（原第 4 条）**：**保持今天的分档，不再改**。判据是附录 B 自己写的那条理由已经消失：「已经按这些名字写分支的客户端在别的进程里跑着」——今天没有别的客户端（旧客户端是 `reference/` 只读副本）。换成 kebab 细分码之后，一个业务码只属于一个分类、分类与 ACP 的码一一对应（`link/hostError.ts` 文档头），客户端按分类分支、按码处置更细的事；「码表只在两处声明」这条结构要求仍成立（`HOST_ERROR_CODES` + `BOUNDARY_CODES`）。`conflict` / `config_invalid` / `not_available` 三格不补：它们各自的事今天落在 `busy` / `invalid-params` 与更细的码上（`agent-exists`、`config-unreadable`、`version-not-available`），补回去是给同一件事加第二个名字。
4. **§12 的四个子命令（原第 6 条）**：`acp` 不写进 §12。§12 管的是**产品层**那四个（`serve` / `token` / `version` / `--help`），ACP 是另一条入口、§17 已经写全。不改。
5. **§6.3 的命名空间（原第 8 条）**：阶段名从 `keyof AgentHooks` 派生这条今天成立（`app/Pipelines.ts`），§6.3 那句要的是「阶段名就是钩子名去掉 `on`」，达到了。**不做改名**：收益只是整齐，代价是把三个插件与全部中间件一起改，而今天没有第二个消费者能证明新名字更好。
6. **§13 的预算（原第 10 条）**：`mcp` 与 `server-client` 各五个用例文件，落在 §13 那句「装配与连接那两处放宽」的覆盖范围里，**判不砍**（§13 明确写了不设覆盖率门槛，那个数字是描述不是上限）。
7. **§1.2 与 §6.1 / §14 的登记表（原第 2 条）**：**一个有真消费者就算有人在用** —— `events` 的 `crash`、`routes.register` 的交接那三条、`provide` 的五颗都留着；§6.5 要删的是「没有消费者的将来可能有用」，不是「只有一个消费者的」。
8. **`workspace.reload` 回执里那三处模块名（本轮新裁）**：仓主一句「reload 的其实有没有回执根本不重要」定了方向 —— **不为回执设计任何东西**。做法是让 MCP 自己订阅 `workspace.refreshed`（§6.1 的 `on` 口）重读自己那几份，`reload.ts` 不再按名字取模块、回执里 `reread.mcp` / `disconnected` / `errors[].stage` 的 `mcp` 那一档一并去掉，客户端那两句文案跟着删。判据不是回执长什么样，而是**核心不再认识模块名**，且刷新之后 MCP 清单照样重读、连接表照样对账。
9. **§1.1 与 §3.2 的互斥（原第 1 条）**：**今天不互斥了，代码即答案** —— §3.2 那五格（`clock` / `ids` / `log` / `fetch` / `serve`）都在 `AppDeps` 上（可选 + 各自的默认实现在 `app/ports.ts`），调用点全走根（三个工具、`plugins/upgrades` 拿的都是注入的那一份）。§3.2 那句「`fetch` 在上一轮没有落地」是**冻结时刻的记录**：落它要改的三处那时确实还在直接调全局，今天改完了。全局调用只剩一处：`server-client/hostClient.ts` 的 `const now = options.now ?? Date.now` —— 那是一个**默认实现**、不是兜底：客户端不持 `App`、拿不到 `AppDeps`，钟只能由调用方注入；2026-12-16 起整条客户端路都收得住（`HostClientOptions.now` / `HostLinkOptions.now` / `cli` 的 `OpenHostOptions.now`，`agents` `35121cd5` / `cli` `5155983`），用例台面也各发了一格（`sdk/test/bed.ts` 的 `bedClock`、`cli/src/test-support/clock.ts` 的 `benchClock`）。
10. **§4.2 定义上两条阈值（原第 7 条）**：**已改（2026-12-15）**。原判是「该改，但不在本轮动」—— 那一轮的价值落在「插件机制按 TRD 做出来 + 客户端全链路打通」上，再改用户盘上的形状会把收尾搅浑；这一轮仓主发话「该补就补、该调整就调整」，改完了。落点：`modules/definition/records.ts`（`AgentDefinitionRow` 带 `ext`、`agentDefinitionWireRowOf` 按认领抬格、`definitionExtOf` 按认领读文件）；`app/Rows.ts` 的 `RowCells` 多三格（`fileKey` / `fromFile` / `checkFile`）；`plugins/handoff/cells.ts` 的 `handoffDefinitionCells`（`ext.handoff`、读文件里 `tokenThresholds.handoff`、缺省 400_000 是它的）与 `plugins/guard/cells.ts` 的 `guardDefinitionCells`（`ext.guard`、`tokenThresholds.guard`、缺省 800_000 是它的；两条线的大小关系也归它 —— 它 `requires: ["handoff"]`，两格都在它手上）；`modules/definition/edits.ts` 那两道必填校验改成逐格跑认领方的 `checkFile`（装了哪一颗才要求哪一格）；`modules/definition/fields.ts` 的 `TokenThresholds` / `DEFAULT_THRESHOLDS` / `thresholdsOf` / `lineOf` 搬走；`cli` 那两屏（`config.ts` 的形状与配置向导那两格）不再按必填补另一条。**文件形状没动**：`agents/*.json` 里 `tokenThresholds` 还在原地，读的时候按认领归到 `ext` 那一格，盘上老文件一个字不用改。结构判据：`grep -rn "tokenThresholds" packages/sdk/src --include=*.ts | grep -v test` 只剩 `plugins/{handoff,guard}` 与出厂定义那一层（`app/seed.ts` / `factory/index.ts`），`modules/definition/fields.ts` / `Definitions.ts` 的读法 / `edits.ts` 的校验零命中。
11. **`plugins/unknown-tool-hint` 不进 §9 那张表**：它是**插件不是模块** —— 只挂 `app.pipeline("unknownTool")`，不 `provide`、不 `routes.register`、不 `on`，根上没有 `app.<名字>` 这一格，而 §9 收的是具名服务。它算不算存量也不由那张表说了算：旧版真跑过（`reference/agents/packages/sdk/src/agent-plugins/UnknownToolHintPlugin.ts:1-53`），按 `prd/00-frame.md` 硬规矩 1 是存量行为，出处已经补进行为账（`ACCEPTANCE.md` 5.24），代码一行未动。
12. **`TRD.md §7` 那句「不判断端点认不认 Files API、也没有降级路径」与需求冲突（本轮新裁，代码按需求做）**：仓主 2026-12-15 定了两句 —— 「Files API 是明确要做的需求」「上传是在产生 assetId 同时完成的」。于是那一句的前半截不再成立：`capabilities.filesApi` 那一格回来了（`modules/config/Config.ts` / `modules/config/normalize.ts` / `app/seed.ts` / `factory/index.ts` 的 deepseek 一处 `true` / `cli/src/config.ts`），上传那一支也回来了（`modules/asset/filesApi.ts`），但**落点在产生 assetId 那一步**（`Assets.put`）：传一次、拿到 `fileId` 写两行（内存与库），没传成 / 端点不认 / 此刻不知道端点都不写那两格、不影响素材本身、日志留一句；`§7` 那句的其余三半照旧成立 —— **不补传**（唤醒只把已有结论载进内存）、**出网只查表零 IO**（`modules/asset/transport.ts` 与三个族的 `wireAsset` 一处没动）、**换端点就内联**（那一对没记过就是 base64，出网不替它补传）。所以那句原文只在这两条（需求）定下来之前算数：下一轮不许再拿它把这一路删一遍（它上一次就是被 `65ed6493` 按那句删的）。判据 `packages/sdk/src/modules/asset/upload.test.ts` 六条，行为账记在 `ACCEPTANCE.md` 7.9 与 501 行（ViewImage）。
13. **`asset.upload` 入参加一格可选的 `sessionId`（本轮新裁；一次形状加法）**：仓主 2026-12-15 第二轮定了「粘贴/上传的图也要能复用 —— `asset.upload` 加一格可选 `sessionId`，连 `cli` 那一侧一起」。它是对冻结表的一次**形状加法**（不是新名字），所以按流程走：`packages/sdk/test/contract-freeze.json` 里先把 `core/asset.upload` 那一条删掉，再 `node scripts/contract-freeze.mjs --write` 重生成 —— `git diff` 上只看得到入参指纹多了 `sessionId?:string` 那一格，出参与其余 70 条一字未动。老客户端不给这一格，行为与加它之前一模一样（不知道端点 → 不传、不记）；给了就按那一段会话的模型解出端点（判据与三处产出侧同一处：`modules/config/Config.ts` 的 `endpointOf`；醒着读 `agent.model.endpointId`、还没醒走一次 `resolveModel`）。判据 `packages/sdk/src/modules/asset/upload.test.ts` 那两条（给 / 不给 `sessionId`）。
14. **`workspace.reload` 的回执删四格、补一格（本轮新裁，2026-12-15）**：删 `before` / `contents` / `changed` / `changes` 四格（需求零命中：`grep -rn "变了什么"` 在 `prd/`、`ACCEPTANCE.md`、`TRD.md` 三处零命中），连那次「刷新前后各扫一遍盘」（`readingsOf` 现在只调一次）、`snapshot()` 的 `JSON.stringify` 全文比对、`describeChanges()` 拼的英文句子（`"tools 3 → 4"` / `"config changed"`，经 `cli` 原样上屏，撞 `prd/11-text.md` 的 2026-12-13 重定与 TRD 附录 A.3）一起删。补一格 `notRefreshed[]`（`{ workspaceId, cwd, live }`）：这一趟没刷到的别的项目 —— 只读 `app.workspaces` 的行，不问 sources，`live` 说它有没有活物（有活物的那几条就是仍按旧配置跑的）。契约快照按流程重生成：先删快照里 `core/workspace.reload` 那一条，再 `--write`（`§10`「只许加名字」被仓主明确豁免这一条）。判据 `packages/sdk/src/modules/workspace/reload.test.ts` 两条。**判词（这一半不答）**：`prd/05-control.md` 那三样里的「一共有几份能力清单」不答 —— 一份清单的粒度长在 `Source.discover(cwd)` 那一层，要答准得让 sources 那一层把发现粒度交代出来，为一句没人在读的话动契约，不值（仓主：回执可以留，但不许为了它增加任何机制）。
15. **上一轮删掉的「上行自动汇报」按 `00-frame.md` 硬规矩 1 恢复（本轮新裁，2026-12-15 仓主发话）**：`a610df0a` 把「子会话答完一轮 → 那一轮的回答投给创建它的那段会话」整条链（`Sessions.reportAnswer` / 去重账 / `post()` 回执的 `owned` / 四把工具的文案）删了，判据是「`prd/`、`ACCEPTANCE.md`、`TRD.md` 三处零命中」。**那个判据少了一处**：`dev-docs/prd/00-frame.md` 硬规矩 1 写着「判『旧版需求』只认两件事：**代码里真跑**，或 `docs/zh/*.md` 明写」—— 三处文档零命中不等于没有需求，旧版源码里真跑过同样是出处；旧版那一段一字不差地在 `reference/agents/packages/sdk/src/runtime/AgentRuntime.ts:453`（`reportAnswer`，挂在同文件 `:290` 的 `if (fact.type === "idle") this.reportAnswer(fact.sessionId)` 上，文档头写着四种不上报的情形）。**教训（写给下一轮判「这是我们自己发明的」的人）：先查 `reference/` 里有没有真跑过 —— 只 grep `prd/` / `ACCEPTANCE.md` / `TRD.md` 三处会漏。** 恢复的落点：`packages/sdk/src/modules/session/Sessions.ts` 的 `reported`（去重账）+ `Sessions.reportAnswer()`（`bootstrap()` 第 ⑤ 步那句 `session.agent.on("idle", …)` 挂上它，投不出去只记一行 warn、不抛）+ `Sessions.post()` 回执的 `owned` 一格 + `modules/session/excerpt.ts` 的 `lastAssistantAnswer()` + `plugins/peer-sessions/peerSessionTools.ts` 四把工具的 description 与回执文案分两支；行为账记在 `ACCEPTANCE.md` 5.25，用例是 `packages/sdk/src/plugins/peer-sessions/peerSessions.test.ts` 六条。**去重键是那一条回答自己的 id**（`Set<string>`，不是「会话 → 最近一条」）：判据只能是「这一次回答报过没有」，按正文去重会把同一段正文的第二句吞掉；而按会话记「最近一条」在子会话被 `rewind()` 撤到更早、再回到 `idle` 时会把上一条已经投过的回答再投一遍。`prd/06-peer.md` 那四句与这条自动回话并不冲突（`:14` 的「禁止等待」管的是投递方不许等、不许轮询 —— 自动回话是被动到达的一条消息，不是「等」；`:17` 与 `TRD.md` §5.2-4 末句的「血缘只用于展示」管的是血缘不当**权限**也不当**路由表** —— `post()` 照旧谁都能给谁投、不挡谁、不发通行证；`:15` 的「双向」管方向）；**唯一过时的是「只用 `post_message` 回话」那半句**：今天回话有两条路 —— 把消息投过去（`post_message`），或我开的会话答完之后那条答话自己送到我这里（旧版有：`reference/agents/packages/sdk/src/runtime/AgentRuntime.ts:453` 的 `reportAnswer`、`:290` 的 `idle` 那一拍；本轮恢复。仓主 2026-12-15 裁定：这一条以旧版代码为准）。**文档一个字不改**（PRD / TRD 都不是我们能动的）。**教训**：判「这是我们自己发明的机制」之前，先查 `reference/` 里真跑没跑；并且把那几句需求**读准 —— 它们到底管哪一件事**（本轮的两次误读：把「禁止等待」读成禁止被动到达；把「靠对方回话」读成禁止自动回话）。

---

## 五之三、设置域三期收口（2026-12-16，PM 收口）

三期施工单与每期判据在 `.ai-zen/pm-reports/phase-plan.md`，会话回报在 `phase1a` / `phase1b` / `phase2a` / `phase2b` / `phase3`。
这一册按那一刀重判了五行：`§4.3-6`、`§10-4`、`§10-5`（主表）、第二节第 2 条、第三节第 4 条；另在第五节第 3 条记了 TRD 那个数的去向。

这一次收口的三条裁定：

1. **老数据根 `config.json` 不迁移。** 依据 `prd/01-decisions.md` 1.9 的用户决策「兼容旧版前端、旧接口保底、迁移或识别旧数据」不做（锁定）。上一版施工单与 `TODO.md` 里那条迁移项作废。代价写明：那一份里用户自建过的端点 / 模型此后产品看不见（第二期之后就已经不读了），文件留在盘上、我们不碰它；新数据根不再产生这个文件。判据：空数据根起真宿主之后 `v2/` 下没有 `config.json`（只有两份定义、`mcp.json`、`ai-zen.db`、`run/{host.json,token}`）。
2. **`TRD.md` §6.4 摘掉 `config.changed`。** 2c 把发射点删了（删前全仓 `grep`，一处听的都没有），`app/events.ts` 那一行同轮删；配置那一域第三期整条退场，名字跟着走。仓主 2026-12-16 当场点头，PM 改、提交 `1423032a`。
3. **`paths.configFile` 留着。** 这一期 `Config` 不再读 `config.json`（`AppDeps.config` / `ConfigFile` / `Config.document` / `read()` / `reportUnknownFields()` / `CORE_CONFIG_FIELDS` / `refuseForeign` 一并退场），唯一还在取它的是 `cli` 四份用例台面（拿 `dirname(...)` 当「`v2` 那一层」的简写）。它记在 `TODO.md` 当待收，等改那四份台面时一起收。

这一期不碰过程名与契约形状：`node scripts/contract-freeze.mjs` 报五张表逐条相同（core 64 / guard 1 / handoff 4 / mcp 3 / upgrades 1）。
`cli` 仓只跟改了一处测试桩（`e9be6b3`，`handlers-upgrade-remote.test.ts` 里已退场的 `config` 那一格与它上面那句注释，`+0/-2`）。

---

## 五之四、用户插件（发现 / 启停）收口（2026-12-16，PM 收口）

规格：`TODO.md` 第一节第 10 条（当日立、当日收、已删）＋ 设计 `.ai-zen/pm-reports/plugins-design.md`；裁定与施工单 `plugin-plan.md`；回报 `plugin-impl.md`。

**TRD 新增一节**：§6.6（用户插件从哪儿发现、怎么启停、信任边界、坏插件那条线），§12 补一句消歧（那里说的「插件清单」指出厂清单）。

**落点**（`agents` 仓，`packages/sdk/src/`）：`host/paths.ts` 的 `pathsFor` 多两格（`pluginsDir` / `pluginsFile`，都在 `generationDir` 那一层）；新域 `plugin/`（`state.ts` 读写的 `plugins.json`、`manifest.ts` ＋ `discover.ts` 扫 `<数据根>/v2/plugins/<id>/` 读 `plugin.json`、`load.ts` 异步 `import()` 取同步 `install`、`Plugins` 按 `requires` 拓扑装、`procedures.ts` 两条过程）；七张登记表加**安装作用域的撤销**（`app/Pipelines.ts` / `Events` / `App.provide` / `Routes.register` / `Rows.claim` / `modules/settings/Settings.ts` / `Sources.register`，装一颗插件的那一趟抛了按反序撤干净）；`provide` 与 `routes.register` 在登记那一刻核名（不再等 `listen` 的 `mergeProcedures`）；`App.start()` 在 `bootstrapDataRoot()` 之后、`settings.load()` 之前加一步。提交：`dae1c060` / `f9a7d26e` / `3566a18e` / `c17299c0` / `2cb7133b`。

**口径（仓主 2026-12-16 定三条 ＋ PM 裁十条，全部进 `plugin-plan.md`）**：发现只有一层 `<数据根>/v2/plugins/<id>/`、一个插件一个目录、目录名就是 `id`；启停状态在宿主所有的 `<数据根>/v2/plugins.json`（只记被停用的 id、新发现默认开、坏文件 fail-closed 且写口拒写、不认识的 id 保留）；**停用＝不 `install`**（它登记的模块 / 过程 / 中间件 / 订阅 / 行格 / 设置 / 来源全不存在），停用 ≠ 删除；启停重启宿主后生效（不做热启停、`workspace.reload` 不重扫）；**出厂插件不可停用**；信任边界＝同进程、整个根、宿主系统用户（不做沙箱、不做受限 `app` 外观）；用户插件的装配期失败只让它自己不装（点名 ＋ 登记回滚），出厂失败仍上抛。

**线上契约**：核心表 64 → **66**（`plugins.list` / `plugins.setEnabled` 两条，只加名字）；`host.initialize` 出参不改（它报的 `modules` / `procedures` 已反映启用的插件贡献了什么）。这一册的 §10-4 / §10-5 与第二节第 2 条、第三节第 4 条、第五节第 3 条的读数都跟着改成 66。

**客户端那一屏同轮收口**（`cli` `c3e1a5a`，13 个文件 `+654`）：配置中心新增「插件」项 ＋ `PluginsScreen`（`src/tui/screens/plugins.tsx`、`src/tui/config-wizard/step-plugins.tsx`），类型从 `HostHandles["api"]` 派生（`src/plugins.ts`）；出厂行只读、用户行带开关，`enabled` 与 `state` 分开显示并按两个方向提示「重启宿主后生效」，`reason` / `stateError` 原样上屏；词条 14 条；用例 13 条（`plugins.test.tsx` 9 ＋ `config-wizard.test.tsx` 4），`cli` 总用例 1366 → 1379，`pnpm test:all` 退出 0。PM 裁的两条：三种错不另养分类文案；`stateError` 时不锁开关（让宿主那一句原话出面说）。

---

## 五之五、内置工具面收窄收口（2026-12-16，PM 收口）

规格：`TODO.md` 第一节第 8 条（当日立、当日做完、已删）；调研 `.ai-zen/pm-reports/tools-audit.md`（三平台矩阵在 §3）；施工单 `tools-plan.md`；回报 `tools-impl.md`。

**新文书**：`prd/15-tools.md`（第四部分第 11 册「工具面」）—— 判据「在 Linux / macOS / Windows 三平台上能被系统命令等价代替的就不再做工具」、删掉的 10 把与留下的 12 把、两条新口径（Windows 上 `exec`/`spawn` 走 PowerShell；工具描述只说「什么时候用 / 怎么用 / 边界」，**不立字符上限** —— 2026-12-17 仓主否掉了原先那个「≤ 300 字符」的数）、以及这一刀自己说清的代价。`prd/03-legacy.md` 3.1 顶部加一行指路（旧口径原样留着当出处）。

**落点**（`agents` 仓）：`plugins/builtin-tools/BuiltinSource.ts` 的 `TOOL_CLASSES` 22 → 10（留下的内置 10 把 ＋ `async_exec` / `async_timeout` ＝ 12）；删掉那 10 把的文件；`commandRun.ts` 的按平台选 shell（Windows → PowerShell、`$LASTEXITCODE` 交回退出码）；`factory/index.ts` 系统提示补「Windows 上是 PowerShell」；12 把 description 收过一遍、设计理由搬回注释（原按「≤ 300 字符」收的，2026-12-17 那条数作废、钉它的用例一并删）。提交 `4d8766e4` / `edc42c2b` / `a16b2518` / `84b56d95` / `86f2290a`；收尾一笔 `726da32a`：「`InspectFileTool` 超限那句」与「`ViewImageTool` 那句话」不再点名已删的工具（改成说 `exec`），`ExecTool.ts` 的头注释补了 PowerShell cmdlet 失败不设 `$LASTEXITCODE` 那一段。

**读数**：`ChatRequest.tools` 15824 → 10058（删完）→ **9122 字符**（描述收过一遍之后，省 42.4%）；`pnpm test` 退出 0（sdk 49 文件 244 条）；契约快照五张表逐条相同；`cli` 那一仓没动。

**判词**：`ACCEPTANCE.md` 第六节 14 行加了「⚠️已改口」（6.1、6.10–6.19 里受影响的那几行、6.23、6.30/6.31）。**记两条代价**：`permissions.tools` 少了 10 格；`rm` 的显式递归闸与 `download_file` 的「失败不动原字节」不再由宿主兜。**另纠一条**：`rm` 从来没有过路径守卫（旧 TODO 那句话是空的），这一刀不补。

**没做完**：Windows 上没真跑过（换 shell 的四件里，退出码与系统提示落在代码里，编码与「杀整组」照旧、未修）；PowerShell 自己的 cmdlet 失败不置退出码这一格记着不改。

---

## 五之六、用户级记忆收口（2026-12-17，PM 收口）

规格 `TODO.md` 第一节第 5 条（当日立、当日收、已删）；施工单 `.ai-zen/pm-reports/memory-plan.md`；回报 `memory-impl.md`。

**文书**：新增 `prd/16-memory.md`（第四部分第 12 册「用户级记忆」）与 `TRD.md` §20（`memoryFile` 那一格、注入两处与「只给人开的会话」、那一条消息的三格、4096 与「文件不在不创建」、不注入的三类、不蒸馏）。

**落点**：`packages/sdk/src/modules/session/memory.ts`（`MEMORY_SOURCE_LABEL` / `MEMORY_MAX_CHARS` / 读文件与截断）、`Sessions.ts` 建会话那一刻（`lineage === null`）、`plugins/handoff/Swap.ts`（交接再注一次，排在断点之后）、`host/paths.ts` 的 `memoryFile`。提交 `agents` `f99fc7a8`、`cli` `c3c8c13`（三条期望跟改：系统消息那一句现在落库）。

**判据**：`pnpm test` 退出 0（sdk 含新写 8 条）；`cli` `pnpm test:all` 退出 0（76 文件 1379 条）；契约快照五张表逐条相同。

**记着的瑕疵**：交接那一条用例是直接调 `commitSwap`，没跑完整趟换手编排（sdk 里今天没有一条用例真跑过换手编排）。

---

## 五之七、`core-tools` 那一支尺子撤掉（2026-12-17，PM 收口）

`scripts/core-tools.mjs`（内核工具轮自验，67 条判据的脚手架，2262 行）**删了**（`8a1e3541`；四处注释里的引用 `f841af00` 跟着清）。
**根因是脚本过时、产品无缺陷**：它数会话历史写死 `messages.length === 4`，而 `fd616b83`（系统提示词落进历史）之后一轮工具跑完是 5 条（头部多了那条 `system`）→ 等 15 秒超时；只把三处条数跟上就 **68 条全绿**，其余差异全来自头部那条 `system`。**`834006f1` 当时跟上了 `vslice` 的四条、漏了这一支** —— 「过时」的直接依据。

**账跟着改**：`ACCEPTANCE.md` 末尾一节写明 **29 处「判据 `core-tools` N」作废**（行为没变，接着钉的是 `pnpm test` 里 sdk 那批用例与 `vslice` / `acp-smoke`）；本条 §13-4 那一行的尺子清单也摘了它。**看那个编号按「该判据表已撤」读，不按「未验」读。**

**记一个 flake（未修，供后人）**：`node scripts/acp-smoke.mjs` 在机器忙时偶发停在 `nothing met "the cancelled turn to end" within 20000ms`（`vslice` 刚跑完那一下；四次里三次过、随后连续三次全过，残留进程与临时目录都查过是干净的）—— 20 秒等待的时序 flake，与哪一笔改动无关。

---

## 五之八、2026-12-16–17 这一轮的收口记录（从 `TODO.md` 卷首搬来，2026-12-17）

**2026-12-17：第 13 条（自动 reload 刷新：留开关还是收成一律自动）做完删。** 仓主裁：**做成一个可配置的开关** —— 就是今天那三档（`inner-loop-start` 出厂 / `outer-loop-start` / `off`），**不**收成一档一律自动。理由：工具定义中途变了也不再破前缀缓存（第 11 条），这一格的取舍只剩扫盘与重新装配的代价 —— 各项目不一样，该由人选档。**提交** `agents` `fde3f77d`：新增 `plugins/auto-refresh/autoRefreshCache.test.ts`（`+361`，**三条**、走 auto-refresh 的真路 —— 真 App ＋ 真来源 ＋ 真 `<cwd>/.agents/tools/*.mjs` ＋ 进程内替身模型记每趟请求）：① 出厂档：内循环开头那一刷换了工具，**两次请求的 `tools` 逐字节相同**、`sent` 没动、`told` 前移、历史多一条 hidden 的 `user`（`{kind:"system",label:"工具变更"}`，差额 `added`）；② `outer-loop-start`：同样只追加、`tools` 不动、同一件事只说一次；③ `off`：三次请求 `tools` 全同、没有新工具、没有那条消息、`{sent,told}` 整格没动。**反向验证**：把 `core/src/Agent.ts:1561` 的 `sentTools.map` 换成 `tools.map` → 新三条里 2 条变红（`off` 那条照旧绿，它本来就没有变化可发）。读数：`pnpm test` 退出 0（sdk 56 文件 286 条）、契约五张表逐条相同、`vslice`/`acp-smoke` 各连跑两次全绿、`cli` `pnpm test:all` 退出 0。**记一条时序事实**：`inner-loop-start` 那一刷挂在 `onInnerLoopStart`，而这一趟的 `messages`/`tools` 在派发钩子之前就拼好了 —— 所以差额消息是**下一趟**请求才带上（两档的 `tools` 都逐字节不动）。文书：`prd/14-settings.md` 表下加「2026-12-17 复裁：这一格留着」一段。另把两笔小账在册（未做）：`paths.configFile` 待收（第二节）、按项目说语言、删实体清各层默认项。

**2026-12-17：第 14 条（项目级 `settings.json`）做完删。** 仓主拍：**项目设置覆盖全局设置**；其余六格由 PM 定（施工单 `.ai-zen/pm-reports/project-settings-plan.md`）。**落点**：`<项目>/.ai-zen/settings.json`（与 MCP 的 `workspaceAiZen` 同目录）＋ 数据根 `<数据根>/v2/settings.json` **两层**，按格合并、**项目赢**、每一格都能被项目覆盖；两份各按 §18.5 处置（未知键**按文件各点名一次**；项目层坏文件 → 那一层全不生效、照数据根跑、点名、对该层写口拒写）；写口只碰目标那一层。**过程形状加法**（仓主授权 PM）：`settings.get` 入参多可选 `workspaceId`、出参每行多一格 `layer`（`workspace`/`user`/`default`）；`settings.set` 入参多可选 `layer`（缺省 `user`＝数据根）与 `workspaceId`（`workspace` 时必给）。**生效时机**：带项目的那一处读项目那份，没有项目语境（启动那一趟全局读）读数据根那份 —— 逐处点清见回报。**提交** `agents` `64c3b732`（28 文件 `+1179/−233`，含 `settings/project-settings.test.ts` 八条）。**读数**：`pnpm test` 退出 0（sdk 55 文件 283 条）；契约 snapshot 只多那两处（4 行 diff，其余 65 条未动）；`cli` `pnpm test:all` 退出 0、`vslice` 24 条、`acp-smoke` 11 阶、`send-smoke` 全绿。**文书改口**（PM）：`prd/14-settings.md`「只有一层」那一节改写为「两层：项目那一份覆盖数据根那一份」＋ 写明旧的；`TRD` §18.3 / §18.4 两处与 §18.6 那一句跟着改。**留几笔小账（PM 已裁）**：① `language` 可以被项目覆盖、但 `app.translator` 没有项目语境仍读数据根 → 「按项目说语言」另立一条；② 删实体时**不清项目那一份的**默认项（`defaultModel`/`defaultAgent` 留悬空引用）→ **不破「写口只碰目标那一层」那条边界**，另立一条「删实体时把各层里指着它的默认项清掉／改指」；③ `scripts/core-tools.mjs` 在 `b947a141` 上本来就红（那条 `the run did not finish`，stash 验过）→ 另立一条，不在这一笔；④ SDK 那两处类型拆分（`UnaryHand` 入参可选、`SettingRow` / `SettingRowWithLayer`）**维持现状**（线上 `layer` 必给、`cli` 一行没动），不为整齐再让 `cli` 跟一笔；⑤ 顺手加的 `Settings.forgetProject`（`Workspaces.remove` 调）**留着**，有用。

**2026-12-17 凌晨：第 2 条（宿主侧用命令行向具名会话投递消息）做完删。** 命令形状 `agents-host send --session <id|名字[--priority high] [--source <标签>] [--idempotency-key <键>] -- <正文>`；落点 `packages/sdk/src/send/`（新子路径导出 `@ai-zen/agents-sdk/send`）＋ `packages/host/src/cli.ts` 的 `send` 分支。三种投不进去的情形分开判：先调一次 `session.list`（行不在＝**会话不在**；行在但 `alive: false`＝**没有活 agent**），**输入闸关着**由宿主在投递那一刻拒（`input-paused`）；按名字先匹配 id 再精确匹配名字，同名多个报错并点名那几个 id；宿主不在（无发现文件 / pid 不活 / 无令牌 / 连不上）就报错退出、**不拉起**。**`session.push` 的 `source` 从 `enum(session|background)` 放宽成自由标签**（契约快照只那一格变，其余 65 条一字不动；`sourceOf` 与那两档特殊值退场 —— PM 裁，依据本条目原文的 `--source cron`）。尺子 `scripts/send-smoke.mjs` 48 条；顺手两笔：`scripts/vslice.mjs` 不再写已无人读的 `config.json`、`packages/host/README.md` 命令清单更到六个子命令。文书：`TRD.md` §12「四个子命令」→「五个（补 `send`）」（`c2be0c27`）。提交 `agents` `562bb0c8` / `6f27c255` / `c9051606` / `30864ba9` / `38264d75` / `cf41799c`、`cli` `bcb44c6`（跟改两行：`src/session.ts` 的 `source` 放宽成 `string` ＋ 那条期望）。回报 `.ai-zen/pm-reports/host-send.md`。

**2026-12-17 凌晨：第 11 条（会话中途工具变了：冻结 `tools` ＋ 一条追加消息）做完删。** 施工单 `.ai-zen/pm-reports/tools-frozen-plan.md`、回报 `tools-frozen-impl.md`；提交 `agents` `3d2e1989`（内核多一格 `sentTools`，请求的 `tools` 从它取、派发仍按名字现查 `agent.tools`）／`697e8037`（`modules/session/tools.ts` ＋ `store.sessionTools` 一组及两个实现、`Sessions` 侧 `sessionToolsOf` / `tellToolChanges`）／`110e9477`（出厂定义那条 `system` 加一句窄授权）／`a72273b8`（用例六条 ＋ 第⑦条钉 `owesRound` 那一档）。
**落点**：`sent`/`told` 两层存 `store.sessionTools`（sqlite 新表 `session_tools`，**不进会话行** —— 行的 `ext` 与顶格都过线上，约 18 KB 乘 N）；第一次 `bootstrap` 冻结、`reassemble` 之后有差就往后追加一条 **`role: "user"` 的 hidden 消息**（来源「工具变更」，JSON `added`/`replaced`/`removed`）——**用 `user` 不用 `system`**，因为 messages 面会把中途的 `system` 抬到顶层 `system` 字符串里（＝改头部）；授权句在出厂定义那条 `system` 里，随它落进历史 → **只对新会话带**；**不分族**（一律冻结）。
`Session.owesRound` 多一档：隐藏的 `user` 消息不算欠一轮（判据用 `hidden` 不用来源标签 —— 换手后那句「接着干」也是 `system`）。已知边界：handoff 窗口内的差额消息会被 `reassign` 搬进存档会话（未补）；四家不发清单外名字的模型照旧要等新会话。

**2026-12-17 凌晨：第 12 条（缺陷：系统提示词现读）修完删。** 提交 `agents` `efa568a8`（`messages` 改挂加 `keep`：换手时头部那几条留在原会话）＋ `fd616b83`（系统提示词落进会话历史）、`cli` `fcf6db9`（两条期望跟改）。**落点**：`modules/session/prompt.ts`（`promptMessages` / `isPromptRow` / `promptHeadCountOf` / `promptCopyOf`，来源标签「助手定义」）；`Sessions.create` 那一刻把 `definitions.promptOf()` 那几条逐条落库、**再**写用户级记忆那条（模板在前、记忆在后）；`Session` 的 `template` 参数与 `templateCount` 退场，头部一律从 `restoreHistory()` 读；`bootstrap` 不再用 `refresh()` 交回的提示词铺记忆（`refresh()` 留着只为权限与 `modelId`）；`modules/definition/reload.ts` 头注改口、通知句加「新的提示词只对之后新开的会话生效，这一段的提示词不变」（中英各两条）；`handoff/Swap.commitSwap` 用 `reassign(…, { keep })` 留头部、给存档会话写一份头部拷贝。**判据**（`modules/session/prompt.test.ts` 三条）：① 改定义前后整段历史逐字节相同、请求体开头照旧；② 真 sqlite 换 `App` 重启且盘上定义已改新句、头部逐字节相同；③ 新会话拿新定义。反向验证（去掉注入）三条全红。读数：`pnpm test` 退出 0（sdk 53 文件 269 条）、契约快照五张表逐条相同、`cli` `pnpm test:all` 退出 0。

**留给后面的一格（已裁，不做）**：老数据根里那三段的会话（4 / 883 / 1493 条消息）**账上没有头部行** → 唤醒后没有 system 提示词。**不补迁移** —— 往前插几条 system 就是篡改已发出去的历史（硬规矩 9），也与 `prd/01-decisions.md` 1.9「不迁移旧数据」同向。要它们有提示词，正路是**交接一次**或**新开一段**。

**2026-12-17 凌晨：第 5 条（用户级记忆）做完删。** 提交 `agents` `f99fc7a8`（`modules/session/memory.ts` 新 ＋ `Sessions.ts` / `handoff/Swap.ts` / `host/paths.ts` / `app/App.ts`）、`cli` `c3c8c13`（三条期望跟改：那一句现在**落库**）。**口径**（`.ai-zen/pm-reports/memory-plan.md`）：`<数据根>/v2/memory/memory.md` 一份、只有一层；**只在新会话注入一次**（`Sessions.create` 那一刻、`lineage === null`）与**交接那一趟再注一次**；那一条是 `role: system` / `hidden` / 来源 `{kind:"system", label:"记忆"}`；**不注入 `child` / `one-shot` / `subagent`**（仓主：子会话对主会话负责、任务目标本就明确，硬注入反而干扰执行）；4096 在注入那一刻判并明说截断；文件不在也注入用法说明（不创建文件）；子文件只给路径；不从历史蒸馏。文书：`prd/16-memory.md`（第四部分第 12 册）＋ `TRD.md` §20。**没做完**：交接那一条用例是直接调 `commitSwap`，没有跑完整趟换手编排（sdk 里今天没有一条用例真跑过换手编排）。

**2026-12-17 凌晨：第 3 条（中转服务器）做完删。** 设计 `.ai-zen/pm-reports/relay-design.md`、施工单 `relay-plan.md`、回报 `relay-impl.md`；提交 `agents` `7feb0603`（24 文件 `+2124/−32`，含新包 `packages/relay`）。**形态**：盲管道（不解析 tRPC、不落任何东西、不排不缓冲）＋ 宿主主动连出 ＋ 一条控制连接与每客户端一条数据连接（按需回拨、数据面零帧头）；客户端只换地址 `wss://<relay>/h/<hostId>`，**`cli` 一行不改**。**谁认谁**：宿主→中转预共享 `hostKey`（人放 `<数据根>/v2/run/relay.key`，最短 32 位）；路由键 `hostId`（`--relay-id` 或首次连出生成 `v2/run/relay-id`）；同 `hostId` 新连接顶旧连接（`4001`）；客户端→宿主照旧用令牌，**中转不验客户端**；两个文件都不进 `settings.json`。**wss 规则**：公网只 `wss://`，只有回环允许 `ws://`。**那几个数**：端口 8787、心跳 5 s／判死 3 s、`hello` 超时 5 s、待配对 10 s、重连 250 ms→5 s、顶号码 4001（常量在 `packages/relay/src/protocol.ts` 旁）。**不做**：连接数上限、端到端加密、多路复用；**信任边界照实写**：中转看得到全部明文，是可信环节。**宿主那一层**：`server/ws.ts` 用 `getWSConnectionHandler` 建一次处理器，本地端口与新增 `Serving.accept(socket)` 共用同一个门（冻结的东西只加不改）。**验收** `packages/sdk/test/e2e-relay.test.ts` 两条（一轮真对话；中转 `SIGKILL` → `connection_lost` → 同端口重启 → 同一宿主自己回来 → 同一段会话再跑一轮），进默认套件，根 `pnpm test` 次序加了 `build-relay`。文书：`TRD.md` 新增 **§19 中转**（`fc012a6a`）。

**2026-12-17 凌晨：第 6 条（`mcp__server__method` 别名调用）做完删。** 拦在 `onUnknownTool`（`app.pipeline("unknownTool")`），并进 `plugins/unknown-tool-hint` 那一颗（不新建插件），**工具定义一个字没动**（`tool-definitions.json` 那份 19 把工具的快照与「清单里无 `mcp__` 名字」的断言钉着）。解析：已知服务器名**最长前缀匹配**（前缀必须到 `__` 为止），剩下整段算方法名（可再含 `__`）。**权限与 `call_mcp_tool` 共用一套、两维一起判**（`tools` 维看 `availableTools` 里有没有 `call_mcp_tool`、`mcps` 维用定义上的 `verdictOf`；取不到按 `DENY_ALL`）。调用交回装配出来的那一把 `call_mcp_tool`，参数原样递（不本地校验）—— 结果 / 媒体 / 输出保护 / 任务桥 / elicitation 都走它那条路，所以「与 `call_mcp_tool` 一致」是构造上的。三句错分开说 ＋ 另加两句（连不上服务器带 cause；结果带媒体块走不了别名、回头用 `call_mcp_tool`）。**已知两处记着不改**：`abort()` 打不断已发出的那次 MCP 请求（`UnknownToolContext` 没有 `signal`，补它要改 core）；`mcps` 维读的是定义当下的权限（窗口只在「定义改了、会话还没重装」那一瞬）。提交 `agents` `ae5e37ad`；用例 11 条；回报 `.ai-zen/pm-reports/mcp-alias-impl.md`。**2026-12-17 补：那一句持久授权落在 `call_mcp_tool` 的描述里**（`bf2137f7`：`The same tool can be called directly as "mcp__<server>__<tool>"…`）—— 探针量出API 侧不设卡、卡在模型侧（生产形状三档 0/15，只有把「清单外也照发」写进 `system` 才 2/6 发得出来），而生产里原先没一句话告诉模型这条路存在；同轮按仓主的话**撤掉「描述 ≤ 300 字符」那条断言与那条规矩**。

**这一档建在一个前提上**：厂商 API 要放行「模型调一把**不在工具清单里**的工具」那一帧 —— 它可能交回调用方 / 400 拒 / 静默丢掉，已知 DeepSeek 放行（仓主 2026-12-16 实测）；三族各挑一家要量。**这与第 11 条是同一个前提**（见第 11 条「前提」那一段），量一次管两处。

> **2026-12-16：旧第 7 条（用户级 / 项目级插件）作废已删；新立的第 10 条（用户插件：发现、启用与停用）当日做完也删。** 落点：`TRD.md` §6.6 ＋ §12 消歧（PM，`33ce2121`）、核心表读数 66（`0961b0ce`）；实现 `agents` `dae1c060`（七张登记表安装作用域撤销）/ `f9a7d26e`（`sdk/src/plugin/` 一域 ＋ 两条核心过程 `plugins.list` / `plugins.setEnabled`）/ `3566a18e`、`c17299c0`、`2cb7133b`（验收三条、三种坏法加撞名、`reason` 与 `stateError` 现渲染的用例）；口径：发现只有一层 `<数据根>/v2/plugins/<id>/`（一个插件一个目录）、启停状态 `<数据根>/v2/plugins.json`（只记停用的 id、默认开、坏文件 fail-closed）、重启生效、出厂插件不可停用、信任边界＝同进程全根（不做沙箱）。设计与裁定：`.ai-zen/pm-reports/plugins-design.md` ＋ `plugin-plan.md` ＋ `plugin-impl.md`。客户端那一屏当日也收了（`cli` `c3e1a5a`：配置中心的「插件」项 ＋ `PluginsScreen`，见第二节）。
>
> **2026-12-16 晚些：第 8 条（删掉能用系统命令代替的那部分工具）做完也删。** 12 把逐把经仓主拍：**删 10 把**（`exist` `ls` `mkdir` `rm` `rename` `copy` `glob` `find_text` `sleep` `download_file`）、**留 2 把**（`cwd`、`inspect_file`），工具面 22 → **12 把**；同轮两条新口径：**Windows 上 `exec`/`spawn` 走 PowerShell**、**工具描述只说「什么时候用 / 怎么用 / 边界」**（当时还立过一个「≤ 300 字符」的数，**2026-12-17 仓主否掉**：不立字符上限这种规矩）。落点：`agents` `4d8766e4` / `edc42c2b` / `a16b2518` / `84b56d95` / `86f2290a` ＋ PM 的文书 `prd/15-tools.md`（第四部分第 11 册）；清单 15824 → 10058 → **9122 字符**（省 42.4%）。调研 `.ai-zen/pm-reports/tools-audit.md`、施工单 `tools-plan.md`、回报 `tools-impl.md`。**顺带纠一条**：第 8 条原文说「`rm` 的路径守卫」，代码里从来没有过（`prd/15-tools.md` 记了）；**不补**。

---

## 五之九、三笔杂事收口（2026-12-17，PM 收口）

`TODO.md` 第一节 **15 / 16 / 17** 三条，提交 `agents` `672ea6cb` / `cab56449` / `4c5be1ab`（`cli` 零改动）：

- **15 · 未知格那一半**：`models` / `imageModels` 条目内与 `agents/<id>.json` 里的未知格也点名一次（`Cannot read models[1].smokeNote of "mine": unknown field, ignored`；同一格只说一次；端点那一处原来每趟都说的，一并收进同一个 `reportUnknown`）。
- **16 · 按项目说语言**：`app.translator.at(where)`（`t` 就是 `at({})`）—— 九处会读 `language` 的地方按「这一次的处境」读（定义重装通知、撞线拒因、崩溃、交接三句、问答、一次性执行体、子代理、表单答复错误句）；插件表、启动那两条、`missing` 仍读数据根那一份。
- **17 · 删实体清各层默认项**：删模型 / 图片模型 / 助手定义时，**项目那几份 `settings.json`** 里指着被删实体的默认项也按同一份规则清掉或改指（只写本来就写着那一格的那一层；坏文件不动）。

**读数**：`pnpm test` 退出 0（sdk 57 文件 291 条，起点 56/286）；契约五张表逐条相同；`vslice` 二十四段、`acp-smoke` 十一阶、`cli` `pnpm test:all` 全过；三条都做了反向验证。

**两笔跟补**（同日）：`c7d89a56` —— **`sub-agents/*.json` 里谁也不认的格也点名一次**（与助手定义同一句话、同一张认领表；读法从 `Definitions.ts` 搬进 `modules/definition/fields.ts` 两处共用，`scanSubAgentDir` 多一格 `unknownSaid`，每层各自持一份、`reload` 之后重扫不重复说；用例第三条 ＋ 反向验证）；`7887c993` —— 删掉两个用例台面里没人读的 `models[].tools` 字面值（`resolveModel.ts:394` 写着 `tools` 一律 true，`models/` / `config/` / `factory/` 里没有代码读它，那两行 stderr 噪声随之没了）。之后 sdk **57 文件 292 条**。

**记一条已知的代价**（§4.3-6 那一行再补）：**没装 `handoff` / `guard` 的宿主会点名 `agents/default.json` 里的 `tokenThresholds`** —— 那是「不装那一颗就没有它那一格」（§18.2 / §4.2）的正当代价，真宿主装了那两颗所以不响。**不改代码**。

---

## 六、这一趟没做什么


没改代码、没改 `TRD.md`、没改别的册子（只写了 `ACCEPTANCE.md` 的第五列与这一册）；没跑 `pnpm -r build` / `pnpm test` / `core-tools.mjs` / `vslice.mjs` / `acp-smoke.mjs`。核事实只靠读代码、`grep` 与 `node -e` 数数。

工作区里不在这一册账上的：一个会话正在搬交接（见卷首那一段，没落库），其余是 `.ai-zen/` 下的临时脚本。凭证域那一包（`ef09b020` + `d203c65d`）已经落库，`ACCEPTANCE.md` 的 9.3 / 9.7–9.10 与这一册的 §3.1-1、§4.3-1、§4.2-1、§12-2 都已按新树改过。附录 B 的码表后来只动了一格：`unauthorized`（分类 `auth`）补进 `HOST_ERROR_CODES`，同轮接上服务端鉴权（`server/trpc.ts` 的 `gate`）与客户端交令牌（`server-client/hostClient.ts` / `hostLink.ts`），所以 B-2 那行从「四格不在」变成「三格不在」，其余三格（`conflict` / `config_invalid` / `not_available`）仍未落。
