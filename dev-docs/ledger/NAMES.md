# 命名与结构：裁定台账

> **这份装什么、不装什么。** 只装两样：**真人拍过的裁定**（名字、形状、机制）与**旧版的事实**（哪个文件、哪一行）。
> 不装 AI 的操作习惯——「每笔步末必须全绿」「清空 `packages/*/src`」这类不是裁定，是一轮 AI 的工作方式；
> 它们一旦被下一个人当成规矩，就会把真人的规矩一起推翻（2026-12-10 那一轮就是这么把内核清掉重写的）。

一条一行，裁定过的不重开。没裁的不写进来。理由只写一句，长理由在 `TRD.md`；这一份是账，不是说明书。

> **路径列的读法**：第一节「位置」与第五节「名字表」里的路径是上一轮（v3）的落点，v4 已经清空实现，那些文件今天一个都不存在。裁定本身仍然有效（哪些名字要删、哪些不改），**路径一律待定**，等骨架立起来再回填。

## 一、名字

| 名字 | 位置 | 裁定 | 一句理由 |
|---|---|---|---|
| `Face` | `link/` | 改 `HostApi` | 旧版自造词，业界这一层叫 API surface / port |
| `AutoMigrate*` / `onMigrated` / `defaultMigrationModel` | sdk 与 cli | 改 `AutoHandoff*` / `onHandedOff` / `defaultHandoffModel` | 同一件事两个英文名，而配置键是用户可编辑的 |
| `Capabilities` | `runtime/Scope.ts` | **删**（不是改名） | 持有工具实例没有换来任何私有性；缓存没有接收方还带缺陷；重入开关是它还的利息 |
| `ModelDeclaration` | `core/Model.ts` | 不改 | 它的格子是模型的事实表，与 `definition` 并排会绕口但不构成错 |
| `ScopeHooks` | `runtime/Scope.ts` | 不改 | 它是扩展点；插件是可选件，两件事 |
| `RuntimeFact` / `facts.ts` / `FactListener` | `runtime/` | 改 `RuntimeEvent` / `events.ts` / `EventListener` | core 那边一律叫 Event，同一个仓不该两个词 |
| `ProjectedFact` / `project()` / `FactEnvelope` | `runtime/facts.ts` | **删** | 纯别名、零调用的恒等函数、零使用的接口 |
| `WakeMaterials` | `runtime/Runtime.ts` | **删** | 跨层递材料的产物；改由 `Sessions` 自己读库与配置 |
| `prepared` / `FileContentPrepared` / `InlineContentPrepared` | `core/AgentNS.ts` | **删** | 出网细节住在核心语言里；方言同步读素材域的内存即可 |
| `preparedImageSection` / `prepare.ts` | `image/` | **删** | 备料不是给段补一格，是装配时把素材载入缓存 |
| `Assets.settle` / `EndpointDelivery` | `asset/` | **删** | 改成 `(assetId, endpointId) → fileId` 关联表的两格 |
| `PeerPort` / `PeerSessionPort` | `peer/`、`app/` | **删** | 同一件事写了两份；四把工具直接调根上的活物 |
| `MessageSearchScope` | `search/` | 改 `SearchRange` | 与按目录那个 `Scope` 撞名；线上字段与形参一起改 |
| `McpTaskBridge` | `mcp/` | 改 `McpTasks` | 不是 GoF 的 Bridge，它就是任务的登记与取结果 |
| `SdkAgent` | `runtime/` | **删** | 透传子类，`Agent` 的构造已经表达了同一件事 |
| `AutoRefreshPlugin` / `UnknownToolHintPlugin` | `plugin/` | **删** | 两版都没装配过；中途刷新与未知工具提示暂时不做 |
| ↳ 执行情况 | | **未执行**（2026-12-10 核对） | 这两颗在上一轮结束时仍在 `sdk/src/agent-plugins/`，且仍从 `sdk/src/index.ts` 导出。下一轮开局第一件事就删，连同 `sdk/src/index.ts` 那行 |
| `AssetsPlugin` | `plugin/` | **删** | 备料不是可选能力，不该做成插件 |
| `use(plugin)` / `_plugins` | `core/Agent.ts` | 改 `use(hooks)` / `_hooks` | 插件只指可选件；`Scope.use(...hooks)` 早就是这么写的 |
| `AgentState` 第三格 | `core/AgentNS.ts` | `queued` → `pending` | 它是「还有输入没被取走」，不是「排队」 |
| `resident:*` / `scope:*` 事件主体 | `runtime/events.ts` | 改 `agent.*` / `workspace.*` | 活物叫 agent、容器叫 workspace，`resident` 是登记项的内部叫法 |
| `hidden` / `omit` | `core/AgentNS.ts` | 不改 | 旧版原名，语义由 `Agent.ts` 那处判据解释 |
| `AgentNS` | `core/AgentNS.ts` | 不改 | 仓内方言名，111 个文件引用，改的收益低于成本 |
| `__asset_id` | 文档与一条用例 | 删 | 代码早就是 `assetId`；文档与用例没跟上 |
| `migrate` / `cmdMigrate` / `cmd.migrate.*` | cli | 改 `handoff` | 同一件事三套叫法，SDK 已经叫 handoff |

目录：`ability/` 与 `plugin/` 两个目录都消失——能力来源变插件包，`defaults.ts` 进 `app/`，共用件回基础域。

## 二、结构

| 裁定 | 一句理由 |
|---|---|
| **单根上下文**：一个 `App`，模块靠签名声明依赖（`XxxDeps = Pick<App, …>`），自己沿根取 | 依赖什么与自取不冲突；透明度来自类型，不来自谁 new 了它 |
| 禁止中途变形、禁止闭包转手、禁止替别人算好 | 三者是人造复杂度的全部来源 |
| 插件 = 一组注册动作，四个口：`pipeline`（干预）、`on`（观察）、`provide` + `routes`（贡献）、`requires`（依赖） | 用扩展点不等于做成插件 |
| 不是可选能力不做插件 | 备料这种核心路径属于根，不属于插件 |
| 三层分工：客户端一直有、`packages/host` 预装、`sdk` 用户选装 | 可选的只有 sdk；产品靠出厂清单拿到它 |
| 会话行与 `AgentDefinition` 分核心字段与扩展字段；扩储存 `ext` 一列 JSON | 不装模块就没有那几格；核心查询列仍是真列 |
| 模块注册"认领哪些键 + 怎么归一"，类型由模块自己导出 | 与今天逐格归一同构，核心零模块依赖，未知格照旧丢掉并留一句 |
| 模块自己的行组（`store.extend`）先不建 | 今天没有任何模块需要自己的表 |
| 素材：`(assetId, endpointId) → fileId` 一张关联表；查不到就 base64 | 支持 Files API 的端点同样收 base64，不补传、不降级 |
| 素材域持内存状态（字节按 `assetId`、`fileId` 按对），唤醒时把历史引用的素材一并载入 | 方言是同步的，出网路上不许有 IO |
| 没有"出网副本"这个类型；请求体形状由方言自己转换 | `ChatRequest.messages` 仍是 `AgentNS.Message[]` |
| 工具是无状态单例；`cwd` 从调用上下文取、其余从根取 | `ToolEnv` 把四类东西压在一个形状里，造成按目录实例化一整条链 |
| 阶段名 = core 的钩子名去掉 `on`，不另立表 | `AgentHooks` 有几档，阶段就有几档 |
| 事件名按语义各用其名；分隔符一律 `.` | 不为了整齐把 `message.finished` 改成 `changed` |
| 装配的拒绝报告对外成一条按需查询（`host.diagnostics`） | 它回答"我放了技能为什么看不见"，但快照不该被撑大 |
| 事件动词与 `session.created`：补一条 `session.created` | 客户端不必靠"这个 id 没见过"猜 |
| 库名 `ai-zen.v2.db`；旧库不碰、不迁移 | 旧版只有用户自己，没有别人 |

## 三、已核过、不用动

`Agent`、`Session`、`Message`、`Workspace`、`Store`、`Tool`、`Model`、`Notice`、`Config`、`Credentials`、`Asset`、`Handoff`、`inbox`、`InboxEntry`、`HostError`、`Port`（`PeerSessionPort` 用的就是 Ports & Adapters 那个 port，随接口一起删）、`Plugin`、`abort` / `kill`、`subagent`、`SessionView` 这一类视图形状、`resident` / `one-shot`、`asTakeAll()`（在别的仓）。

## 四、口径

文件数一律 `grep -rl` 数出来；`*Row` 是行形状、裸名是域对象或活物；`XxxDeps` 一律是对 `App` 的类型体操，不手写第二份清单。

## 五、名字表

（原 `GLOSSARY.md`，2026-12-10 并入：每个名字对应哪段代码、一句话含义）

> 本表是上一轮（v3）的落点快照：里面的类名与路径描述的是那一轮的代码。v4 骨架未立，**不要拿它当「这些名字已经存在」的依据**；一个名字能不能用、落在哪，以 `TRD.md` 与本册第一节的裁定为准。

本文件只记一件事：代码里的名字，对应哪一段代码、是什么意思。

没有「不许叫」这一列。中文怎么叫都行：`Asset` 叫「素材」、`Notice` 叫「通知」、
`PeerSessionPort` 叫「平级会话」、`Config` 叫「设置」、`push` 叫「投递」、`send` 叫「发送」
—— 都是正常中文，不构成违规，也不必换成标识符。

第一列只写代码里的原文（类型、方法、字段）。第二列是代码里的位置，路径都能在仓库里打开；
还没搬过来的那几个名字在表后单独列一节。第三列是它的一句话含义。指一样东西时用这里的名字
或它的中文，不用代词 —— 唯一一条用户立过的规矩在表后。

| 名字 | 代码里的位置 | 一句话含义 |
|---|---|---|
| `App` | `packages/sdk/src/app/App.ts` | 全仓唯一的上下文：域入口、三张登记表、事件总线与生命周期；模块用 `Pick<App, …>` 声明自己依赖哪几格 |
| `AppDeps` | `packages/sdk/src/app/App.ts` | 根的外部依赖：存储、字节通道、配置文件、路径、时钟、随机源、日志 |
| `ConfigFile` | `packages/sdk/src/app/App.ts` | 配置文件那一份读写口：启动读一次，之后显式读与写 |
| `Paths` | `packages/sdk/src/app/App.ts` | 数据根下那几个固定位置 |
| `Workspaces` | `packages/sdk/src/workspace/Workspaces.ts` | 项目那一对表：行永远在，活物有人在用才有；一个目录只有一份 |
| `Workspace` | `packages/sdk/src/workspace/Workspace.ts` | 一个目录的活物：装配引擎加它持有的那些连接 |
| `WorkspaceRow` | `packages/sdk/src/workspace/records.ts` | 一行项目：目录、名字、时间 |
| `Sessions` | `packages/sdk/src/session/Sessions.ts` | 会话那一对表，加上唤醒、杀死、上行通道与观察 |
| `Session` | `packages/sdk/src/session/Session.ts` | 一段会话的活物：id、目录、血缘与它身上那个 `agent`；行每次现取，不存第二份 |
| `SessionRow` | `packages/sdk/src/session/records.ts` | 一行会话：身份、名字、置顶、模型与思考档位、血缘、时间，加上模块的扩展格 |
| `PeerSessions` | `packages/sdk/src/session/PeerSessions.ts` | 平级会话那一路：开、查、投、唤醒 |
| `Scope` | `packages/sdk/src/scope/Scope.ts` | 装配引擎：按插件发现、交候选、按名字实例化；暂留，等工具面那一步 |
| `ScopePlugin` | `packages/sdk/src/scope/ScopePlugin.ts` | 能力插件的契约：发现、交候选、按名字交实例、收连接 |
| `Sources` | `packages/sdk/src/workspace/Sources.ts` | 根上的能力来源登记表：按注册顺序给某个目录贡献插件 |
| `AbilitySource` | `packages/sdk/src/workspace/Sources.ts` | 一个能力来源：一个 `id` 加「这个目录上装哪些插件」 |
| `Assets` | `packages/sdk/src/asset/Assets.ts` | 素材：库里的行加字节通道上的字节，按内容摘要去重 |
| `AssetRow` | `packages/sdk/src/asset/records.ts` | 一行素材：摘要、类型、名字、尺寸 |
| `Notices` | `packages/sdk/src/notice/Notices.ts` | 通知：落库、有寿命 |
| `NoticeRow` | `packages/sdk/src/notice/records.ts` | 一行通知 |
| `Forms` | `packages/sdk/src/form/Forms.ts` | 宿主向用户发来的一张表，等一个三态答复；不落库 |
| `Credentials` | `packages/sdk/src/credential/Credentials.ts` | 宿主访问令牌：落库、带摘要、可吊销 |
| `CredentialRow` | `packages/sdk/src/credential/records.ts` | 一行令牌 |
| `Search` | `packages/sdk/src/search/Search.ts` | 搜索两件事：命中关键词的消息、命中名字的会话 |
| `Definitions` | `packages/sdk/src/definition/Definitions.ts` | 用户配置里的模板：模型、参数、系统提示 |
| `Config` | `packages/sdk/src/config/Config.ts` | 内存里那一份活着的配置；磁盘是它的持久化，磁盘上的改动要显式 `reload()` 引进来 |
| `ConfigManager` | `packages/sdk/src/config/ConfigManager.ts` | 配置文件的归一与出厂恢复 |
| `AppConfig` | `packages/sdk/src/types/index.ts` | 那份可编辑文档的形状 |
| `Translator` | `packages/sdk/src/i18n/index.ts` | 取译文的那一个函数：键是那句中文原文 |
| `Store` | `packages/sdk/src/store/Store.ts` | 八个问题组加 `batch` 与 `close`；物理形状不出口 |
| `Blobs` | `packages/sdk/src/store/Store.ts` | 按内容寻址的字节通道：键由业务算，存储不猜 |
| `FileBlobs` | `packages/sdk/src/store/FileBlobs.ts` | 落在磁盘上的那一份 `Blobs` |
| `SqliteStore` | `packages/sdk/src/store/SqliteStore.ts` | 今天唯一的一份 `Store` 实现 |
| `Plugins` | `packages/sdk/src/plugin/Plugins.ts` | 一段会话装哪些 `AgentPlugin` 的登记表 |
| `PluginProvider` | `packages/sdk/src/plugin/Plugins.ts` | 插件提供方：给一段会话交它要装的那几颗插件 |
| `AgentPlugin` | `packages/core/src/Agent.ts` | 内核那一侧的插件：一组钩子 |
| `AppEvent` | `packages/sdk/src/events.ts` | 根上发的那一条事实；`agent.created`、`workspace.refreshed`、`session.changed` 这些名字都在这张表里 |
| `Agent` | `packages/core/src/Agent.ts` | 执行体：外循环取件、内循环请求与工具、两道闸、寿命、事件 |
| `Agent.push()` | `packages/core/src/Agent.ts` | 投递就返回，不唤醒也不等它跑；常驻会话只有这一个投递口 |
| `Agent.send()` | `packages/core/src/Agent.ts` | 投递 + 等到空闲、不关门；只对一次性 `Agent` 有效 |
| `Agent.runOnce()` | `packages/core/src/Agent.ts` | `send()` 外面套一层收尾：跑完就关，交回消息；只对一次性 `Agent` 有效 |
| `inbox` | `packages/core/src/Agent.ts`（`this.inbox`） | `Agent` 一条一条取走的队列；每次变化落库（`Store` 的 `inbox` 组） |
| `InboxEntry` | `packages/core/src/AgentNS.ts` | 队列里的一条：带正文的，或者只是一把钥匙（`InboxKey`） |
| `AgentState` | `packages/core/src/AgentNS.ts` | 对外报的那一格：`working` / `pending` / `idle`（`pending` 是「还有输入没被取走」） |
| `AgentLifetime` | `packages/core/src/AgentNS.ts` | 常驻（`resident`）还是只用一次（`one-shot`） |
| `pauseInboxOutput()` / `pauseInboxInput()` | `packages/core/src/Agent.ts` | 关掉取件 / 关掉收投递，不中止进行中的请求 |
| `abort()` | `packages/core/src/Agent.ts` | 中止进行中的请求并关掉取件，不销毁 `Agent` |
| `kill()` | `packages/core/src/Agent.ts` | 销毁 `Agent`，没消费的排队条目随之作废；`Session` 的行与历史保留 |
| `Message` | `packages/core/src/Message.ts`（形状是 `AgentNS.Message`，在 `packages/core/src/AgentNS.ts`） | 一段会话里的一条内容；整条存在 `messages` 表 |
| `Model` | `packages/core/src/Model.ts` | 模型适配的契约：`id`、`declaration`、`run` |
| `ModelDeclaration` | `packages/core/src/Model.ts` | 一名模型的事实：窗口、单次输出上限、能收哪些模态、会不会发工具调用、思考档位 |
| `Tool` | `packages/core/src/Tool.ts` | 工具那一侧的契约：`call()` 与它自己的可用性声明 |
| `ToolCallContext` | `packages/core/src/ToolCallContext.ts` | 一次工具调用的现场：`cwd`、取消信号、进度 |
| `applyChunk` | `packages/core/src/applyChunk.ts` | 增量拼进整条消息的唯一一份规则，core 与客户端共用 |
| `HandoffService` | `packages/sdk/src/runtime/HandoffService.ts` | 上下文装不下时换取新记忆的那一套动作 |
| `HostError` | `packages/sdk/src/shared/hostError.ts` | 跨 wire 的失败：码、成品句子、可选的 `details` |
| `PeerSessionPort` | `packages/sdk/src/scope/plugins/peers/peerSessionTools.ts` | 平级会话的四件事：开、查、投、唤醒 |

## 还没搬到 v3 上的

线上那一层（TRD §14 第 7 步）还没重建，下面这三个名字在今天的代码里打不开。名字与含义照旧有效，
落点等那一层重建之后再补进上表。

| 名字 | 代码里的位置 | 一句话含义 |
|---|---|---|
| `HostApi` | 未落地（等线上那一层重建） | 宿主对客户端的那一组方法：行、活物、事实 |
| `LocalHostApi` | 未落地（等线上那一层重建） | 同进程的 `HostApi` 实现 |
| `connectHostApi` | 未落地（等线上那一层重建） | 把一条连接拼成 `HostApi` 的那一份 |

## 用户说过的一条规矩

**不许用「这一段」「那一段」「这东西」这类没有指名任何东西的代词指东西。**（用户说的）

要指会话就写「会话」，要指消息里的内容就写「内容」，要指一次请求就写「这一次请求」。代词只用来
连接句子，不用来承担名字：读者得从上下文猜它是什么，而写下它的人早就不在了。

其余关于中文的规矩都不存在：中文词照用，不必换成标识符，也没有哪几个中文词因为「不够精确」
而被禁。

## 六、线上的名字（冻结）

v4 冻结的那一批：名字与形状此后只许加、不许改。新域往表上加名字；改已有名字的入参与出参形状要先问人。

**27 条过程**

```
host.initialize      host.diagnostics
workspace.list       workspace.ensure   workspace.remove
session.create       session.rename     session.pin      session.setModel
session.retitle      session.rewind     session.cost     session.delete
session.wake         session.resume     session.list     session.push
session.inbox        session.clearInbox session.cancel   session.continue
session.gates        session.close      session.history
notice.list          notice.clear
```

**一条订阅**

```
session.update
```

**六个变体**（`sessionUpdate` 那一格的值）

| 值 | 说什么 |
|---|---|
| `user_message` | 用户那一句落地，带 `messageId` 与内容块 |
| `agent_message_chunk` | 回话的一片增量 |
| `agent_message` | 回话定稿（按 `messageId` 建或改） |
| `state_update` | 前台状态快照：`running` / `idle`，`idle` 带 `stopReason`，失败带 `error` |
| `_message_removed` | 撤回删掉的那几条（`_` 前缀是 ACP 给实现自定义留的位置） |
| `_notice` | 会话级通知的那一条 |

**视图与行**：`SessionView = sessionRowSchema.extend({ alive, state?, queued, inputPaused?, outputPaused? })`——视图只派生，不重抄字段清单。

**错误过线**：一律 `HostError`（分类 + 业务码 + 成品句子 + 可选 `details`），帧里落 `hostCode` / `hostCategory` / `hostDetails`。

---

## 注意区分（不是禁令）

下面这些是**两个不同的东西**，区分它们是因为它们真的不同，不是因为哪个词不准：

- `Credentials` 与 `apiKey`：前者是宿主访问令牌（落库、带摘要、可吊销）；后者是模型端点的密钥，
  在 `EndpointDefinition.apiKey` 上。两件东西，两个生命周期。
- `Asset` 与「图片」：`Asset` 是任意一份上传或生成的字节；图片只是其中一种（`mime` 以 `image/`
  开头的那些）。
- `Scope` 与「上下文」「沙箱」：本项目的 `Scope` 是按目录装配能力的那一个引擎；模型上下文与
  进程沙箱都不是它。
- `Workspaces` 与 `Workspace`：前者是目录到活物的那张表，后者是一个目录上的那一个容器。一张表与
  一个活物。
- `Store` 与 `Blobs`：前者管行，后者管字节。字节不进数据库层。
- `Sources` 与 `Plugins`：前者回答「这个目录装哪些能力插件」，后者回答「这一段会话装哪些钩子」。
  两者都挂在根上，注册顺序都有意义。
- `push` 与 `send`：前者投递就返回，后者投递之后等到空闲。用错一个，语义就反了。
- `Session` 与 `PeerSessions`：一段会话本身，与「从它这里开另一段会话、投话过去、唤醒它」那一组
  动作。
