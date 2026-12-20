# TRD：技术口径

这份文件管实现口径：形状、分层、装配、契约。需求与判据在 `PRD.md`。

代码里不引用本文件。

**任何人禁止改本文件。** 没有仓主本人的许可，任何人不得增删改本文件一个字。

**代码与本文件冲突时，一律是代码错。** 不存在「文档过期了」这种情形。

---

## 1. 设计原则

### 1.1 单根上下文（Single-Root Context）

全仓只有一个上下文对象 `App`，它持有全部域入口与跨域动作。模块通过类型声明自己依赖什么，然后在运行时沿根的路径自己取。

四条：

1. 单根：`App` 是唯一上下文，没有第二个装配根，也没有「服务容器」。
2. 声明靠类型：模块写一个只列所需组件的类型（`Pick<App, …>`），字段只能是组件，不能是算法或算好的结果。
3. 自取：装配时把根对象本身传进去（`new Sessions(app)`），模块内部写 `this.app.xxx.get(id)`，只能取到声明过的那几格。
4. 唯一注入点在根：`AppDeps` 只放外部世界与可替换后端——存储、字节通道、配置读写、时钟、随机源、日志、网络。

禁止三件事：禁止中途变形（不为自己这层好接而把 A 揉成 B 递过去）、禁止闭包转手（不把根上的一段能力包成函数借给别人）、禁止替别人算好（业务结果不预先算成一份交下去）。

判据：一处依赖若只能靠闭包或端口表达、写不进类型，那它不是依赖，是别人替它算好的结果。sdk 里任何一处要用的东西都必须能 `app.xxx.xxx` 链到；链不到就是根缺一格，补根，不补端口。

唯一的例外是进程边界：过 WebSocket 的那一份形状属于线上契约，不是人为变形。

### 1.2 其余原则

设计口径里这三条在实现上最常撞：

- 奥卡姆：不留没被用到的东西。恒等函数、零使用的类型、零调用的方法、没有消费者的钩子、没人要的缓存，都删。
- 一个事实一份形状：被持有两份的状态要合；派生值当场算，不落库、不搬层。
- 逻辑自洽：每件事只有一处实现。同一动作写两遍（例如「建会话」在宿主 API 与 agent 工具各有一份）就是两处会漂的判据。

---

### 1.3 历史不可篡改（前缀缓存）

一段会话**已经发出去的那一份** —— 请求里的 `messages` 与 `tools` 定义 —— 是**历史**：**一个字节都不许改**。
外部怎么变（定义改了、装配刷新了、文件改了、宿主重启了）都不许回头改它。要告知变化，只能**往后追加**
（`messages` 尾部一条新消息）；`tools` 那一格在会话开始那一刻定下来之后不再变。

为什么：§7 的前缀缓存要的是「同一 `(资产, 端点)` 的请求体逐字节相同」；改在**靠前或中间**的位置 = 从那一处往后全部作废 = 用户为同一段上下文重复付钱
（仓主 2026-12-17：「篡改已发出去的历史就是恶意损害用户的钱包」）。`prd/00-frame.md` 的硬规矩 9 是同一句话的需求侧。

**划界**：**从尾部截断**（撤回那一条）不在此列 —— 撤回之处的前半段消息照样命中缓存，删尾不动前缀；
这一条要防的是**在消息已经很长的时候动靠前或中间的那一处**（头部那几条 system、`tools` 那一格），让整段上下文重新计费。

这条落在两处待办上：`TODO` 第 12 条（系统提示现读 → 落进历史）与第 11 条（`tools` 冻结 ＋ 变化用一条新消息追加）。
**违背这一条的改动一律打倒。**

**别与内核那条特性混为一谈**（仓主 2026-12-17）：内核那一份 `messages` 是**保持引用不变的 mutable 数组**（外部可以直接改那个数组来操作上下文）——
那是内核的特性（§11：记忆是唯一真相、它是 mutable 数组），说的是驱动那一层怎么拿到上下文；**它不是业务层可以改历史的许可**。
本条约束的是**业务层**（宿主 / sdk 里任何一处为「让模型看到最新状态」而回头改已发出去的那一份）。

---

## 2. 分层与依赖方向

```
core        内核：一个 agent 的全部行为。不认识文件、存储、权限、配置
sdk         全部业务：域对象、行与活物、能力装配、插件、连接面
host        产品：数据根、端口、插件清单、命令行、信号
客户端       独立仓，经 `@ai-zen/agents-sdk/server-client` 的 `connectHostApi` 与宿主说话（没有客户端包）
```

依赖方向单向：`core` ← `sdk` ← `host`。`core` 只认自己那份契约（`Agent`、`Model`、`Tool`、`AgentHooks`、`AgentNS`）。

**旧版的 `AgentPlugin` 改名为 `AgentHooks`。** 那个名字不再使用，全仓只叫 `AgentHooks`。

`AgentHooks` 与 `§6` 的 `Plugin` 是两件事：前者是 core 的钩子表（`Agent.use(hooks)` 收的它），后者是 sdk 的装配单位（`install(app)`）。

**没有 `agents-logger` 这个包。** 日志由 `sdk` 导出。

`sdk/src/modules/<域>/` 一域一目录（`asset` / `config` / `credential` / `definition` / `form` / `models` / `notice` / `search` / `session` / `settings` / `translator` / `workspace`）；**非域的壳与出口留在 `src/` 顶层**（`app` / `host` / `server` / `server-client` / `acp` / `store` / `factory` / `link` / `plugin` / `plugins`）。没有 `infra/`、没有 service 层与 DTO 层。可选能力不进域目录，进 `plugins/<名字>/`，每个包是「一个插件入口 + 它全部配套代码」，离开它产品仍能起来。

---

## 3. 根

### 3.1 `App` 上有什么

| 组 | 内容 |
|---|---|
| 域 | `workspaces`、`sessions`、`notices`、`forms`、`assets`、`credentials`、`search`、`definitions`、`settings`、`translator` |
| 登记表 | `plugins`、`pipelines`、`events`、`modules`、`routes`、`sources` |
| 生命周期 | `start()` / `stop()` |

跨域动作（建会话、跑一次、交接、阈值、自动起名）属于各自的活物或模块，`App` 上不挂匿名订阅、不做跨域编排。

### 3.2 `AppDeps`

只放外部世界与可替换后端：`store`、`blobs`、`settings`、`clock`、`ids`、`log`、`fetch`、`serve`。业务算法一概不进。

`fetch` 在上一轮没有落地：三处仍直接调全局 `fetch`（素材上传、`download_file`、`messages` 方言）。要落它就得同时改这三处，在那之前不要把它当成已经存在的格。

### 3.3 模块的依赖声明

```ts
import type { App } from "../app/App.js";

export type SessionsDeps = Pick<App, "store" | "config" | "definitions" | "workspaces">;

export class Sessions {
  constructor(private readonly app: SessionsDeps) {}
}
```

约定三条：类型名一律 `<类名>Deps`；内容一律是对 `App` 的类型体操，不手写第二份清单；挑不到的格说明根缺一格，往根上补。

`App` 的域成员因此必须是公开只读入口；`Pick` 挑不出私有成员，这条约定本身就是「根关没关门」的检查。

---

## 4. 行与活物

### 4.1 两张表，结构平行

```
Workspaces        rows: workspaceId → WorkspaceRow（必有）
                  live: workspaceId → Promise<Workspace>（有人在用才有）
    Workspace     活物：发现来源、装配工具、持有连接

Sessions          rows: sessionId → SessionRow（必有）
                  live: sessionId → Promise<Session>（有 agent 才有）
    Session       活物：行 + agent
        agent     Agent（core 的执行体；可缺）
```

两个访问口，每对一个：`row(id)` 拿行（永远在），`get(id)` 拿活物（可能不在）。非对称就体现在这里，不体现在「两个不同的类」上。

`live` 表存 promise，防止两处同时造出两份。活物的生命周期由谁造、谁拆决定：`Sessions.wake(id)` 造，`Session.kill()` 把 agent 摘掉、把 `live` 清空，行与历史留着。

`Session` 不持有 `Workspace` 指针，按 id 现取。`Session` 与 `agent` 之间可以持有——那是一条 1:1 关系上唯一允许的强引用。

记忆的权威份只有一条：有活物时读内存那一份（`agent.messages`，它是真身），没有活物了才读库（那时库就是它的全部）。库里那一份是账：可能滞后，也可能压根没有。`Session` 收尾时写回行的是账，不把行抬成第二份权威。

### 4.2 行形状与视图

行形状一律 `<X>Row`（只有字段，没有方法）：`WorkspaceRow`、`SessionRow`、`MessageRow`、`InboxRow`、`NoticeRow`、`AssetRow`、`CredentialRow`。

行分核心字段与扩展字段。`SessionRow` 的核心是身份与会话自身的事实（`id`、`workspaceId`、`name`、`nameSource`、`pinned`、`agentId`、`modelId`、`thinkingLevel`、`lineage`、时间）；扩展字段由模块声明——防护阈值与交接阈值、自动交接开关。`AgentDefinition` 同理，两条阈值属于扩展。不装哪个模块，它那几格就不存在。

域对象是裸名（`Workspace`、`Session`、`Notice`、`Asset`），有方法。

线上的视图不重抄行：`SessionView = sessionRowSchema.extend({ alive: z.boolean() })`，其余同理。视图只在「行 + 一两个运行时格」的范围内派生，不另写一份字段清单。

### 4.3 存储契约

`Store` 按「要回答哪些问题」分组：`workspaces`、`sessions`、`messages`、`inbox`、`notices`、`assets`、`credentials`、`search`，外加 `batch(work)` 与 `close()`。三个实现（内存 / sqlite / 文件）物理形状各不相同，没有一个漏到调用方。

三种实现各自带来的东西不一样，这也是它们要并存的原因：内存那一份答不出“字节在磁盘上的哪个路径”（`BlobStore.pathOf` 对它恒为 `undefined`），文件那一份用目录当边界，sqlite 那一份用真列与生成列。拿 `SqliteStore(":memory:")` 顶替内存实现是不行的：它仍会落一个临时文件，答得出路径，而那几处“图就在本地”的判据靠的正是“答不出路径”。

模块需要自己的行时，注册一组：`app.store.extend("handoff", handoffRows)`——这一格先不建，今天没有任何模块需要自己的表（交接换的是 `sessions` / `messages` 的行，MCP 用配置文件，升级用 pin 文件，崩溃写文件）。

会话行与定义的扩展字段不另建表：`sessions` 加一列 `ext TEXT`（JSON），模块的格都在里面；核心格仍是真列。三个实现都要支持这一列，扩展格不进索引。

模块注册「认领哪些键 + 怎么归一」有两份底子：定义那一份人可编辑文件（`agents/<id>.json`）由模块认领它那几格的键与归一（`app/Rows.ts` 的 `claim("definition", …)`），类型由模块自己导出；偏好那一份（`settings.json`）由模块登记它那几格（键、类型、默认、取值集合、一句人话，`app.settings.register`，见 §18）。两处都是：核心只认这张注册表，不 import 任何模块的类型。未知的东西两处同一口径：不删、点名一句——定义那一份不认得的格丢在一边并留一句，设置那一份的未知键留着不动并说一句（§18.3）。

素材与端点的关联不另开一组：它落在 `assets` 组的两格上（`putFile(assetId, endpointId, fileId)` 与 `fileIdOf(assetId, endpointId)`），唯一键是那一对。

字节走另一条按内容寻址的通道（`Blobs`）：一份字节一份文件，键由业务算（内容摘要）。

---

## 5. 能力的发现与装配

### 5.1 来源

```ts
interface Source {
  readonly id: string;
  discover(cwd: string): Promise<void>;
  candidates(ctx: { cwd: string; model: ModelDeclaration }): Candidates;
  instantiate(ctx: {
    cwd: string;
    model: ModelDeclaration;
    allowed: Permissions;          // 求交之后的三维放行名单
    names: readonly string[];
  }): Tool[];
}
```

三个特点：`id` 唯一（同名即重复）；没有依赖声明（依赖只在插件级）；候选阶段不问权限，所以没有「问候选期间一律放行」这种重入开关。

来源登记在根上：`app.sources.register(source)`，按注册顺序，不排序。

### 5.2 三道筛，顺序固定

```
候选（各来源报）
 → 可用性：这台宿主、这个模型，它能不能真的工作
 → 权限：这一份 AgentDefinition 准不准用（tools / skills / mcps 三维；`subagents` 那一维 2026-12-18 随 subagent-as-tool 摘了）
 → 形态：这个 agent 的形态不该有它（一次性 agent 摘掉那六把；agent 建出来的会话那一支今天一条都不摘 —— 2026-12-19 起子会话也能开子会话）
 → 实例化：只把过了三道筛的名字交给来源
```

可用性判据由工具自己声明：`requires`（根上有没有那个域，例如素材服务）与 `requiresModelInput`（这个模型收不收那类输入）。

形态来自装配路径或会话行：`workspace.assembly(definition, model, shape)`，`shape = "human" | "child" | "one-shot"`。`child` 指的是由另一段会话开出来的会话（看会话行的 `lineage`）——**它手上的工具与人类建的那一段一样**（2026-12-19 起不再摘 `create_session`：子会话也能开子会话，不设层级上限）；血缘用于两件事：回音找**直接上级**、展示「由会话 X 创建」。

权限判据只有一处实现：定义上的 `{ allow }` 或 `{ deny }` 二选一，两列同现是错文档，缺席等于一个都不放行。技能与 MCP 的参数表里那个枚举读的就是求交结果，被拒的名字既不列出也点不到。

先筛后造：没放行的来源不去连、不去求值。

### 5.3 装配结果

```ts
interface Assembly {
  readonly tools: readonly Tool[];
  readonly allowed: Permissions;
  readonly report: readonly Rejection[];
}

type Rejection =
  | { name: string; why: "missing-domain"; domain: string }
  | { name: string; why: "model-input"; needs: "image" | "file" }
  | { name: string; why: "not-allowed" | "denied"; dimension: Dimension }
  | { name: string; why: "excluded"; by: "one-shot" | "child-session" };
```

`excluded.by` 那两个值留在契约里（线上枚举不许删）：`one-shot` 是今天唯一会出现的，`child-session` 在 2026-12-19 之后不再出现（`child` 那一支一条都不摘）。

装配是每次唤醒现算的一个值：不缓存、不持有、不跨会话共用。`allowed` 与 `tools` 同一趟算出，所以「放行了却没装上」在结构上不可能。

`report` 回答那个至今答不出的问题：目录里明明有这个技能，为什么模型看不见。它同时写一条日志，并对外成一条按需查询（`host.diagnostics(sessionId)`）；不塞进打开会话时那份快照。

### 5.4 发现与刷新

发现按目录一次，粒度是 `workspace`。时机两条阶段：`workspace.open` 与 `workspace.refresh`。

刷新之后重装活着的会话是核心行为，不是插件：否则 `reload` 只对「下一次唤醒」有效，而那一次可能永远不来。「什么时候自动刷新」才归插件。

（**2026-12-20 加**）配置重读之后活着的会话把模型重新解析一份：`workspace.reload` 里 `config.reload()` 读成了就调 `Sessions.refreshModels()`（按同一段会话行上的模型 id 与档位重新解析，换 `agent.model` 与 `agent.params`，不重建会话、不动队列 / 历史 / 闸），排在 `reassemble` 之前；`models.*` 写完库也走同一手（§18.6）。换哪一台模型（换 id）仍归 `setModel`。

模块接口变化、配置文件改动之后的刷新时机由产品决定。

---

## 6. 插件模型

本文件里的名词、接口名与目录约定是裁定：要改先问人。代码与本文件不一致时，默认动作是改代码或请人重新裁定，不是把文档改成代码的样子。

两个词先定义清楚：**插件**是装配单位，一颗就是一个 `install(app)`；**模块**是插件挂到根上的那个具名服务，读作 `app.<name>`；**插件包**是模块的载体，指的是 `plugins/<name>/` 里那一颗。

**`Plugin` 不是 `AgentHooks`**：前者是装配单位，后者是钩子表（见 §2）。

### 6.1 契约

```ts
interface Plugin {
  readonly id: string;
  readonly requires?: readonly string[];
  install(app: App): void;             // 同步；异步准备交给来源的 discover
}
```

插件就是一个 `install(app)`：下面四样各有各的口，都在它里面注册。`Plugin` 只声明 `id`、`requires`、`install` 三格，不再有别的形状。

| 口 | 作用 | 用在哪 |
|---|---|---|
| `app.pipeline(stage).use(mw)` | 干预：可改入参、可拒、可短路、可包裹前后 | 有缝的动作 |
| `app.on(event, handler)` | 观察：一件已经发生的事 | 只需要知道 |
| `app.provide(name, factory)` | 贡献：给根挂一个模块 `app.<name>` | 可选能力 |
| `app.routes.register(table)` | 贡献：给服务器挂一组过程 | 可选能力的接口 |

`requires` 是插件之间的依赖，装之前就核；缺依赖或成环在装配期报错，不留到运行期。

### 6.2 中间件

- 同一阶段多个中间件按注册顺序，洋葱模型：`next()` 之前是进入，之后是退出。
- 返回结果且不调 `next()` 即短路，该阶段到此结束（守卫用这个）。
- 返回「拒绝」形状表示这一步没有发生，core 报一条事实，不当作失败。
- 抛错交给该阶段的调用方。
- 中间件列表在安装期定下，运行期不变。

### 6.3 阶段目录

阶段名就是 core 的钩子名去掉 `on`，不另立一张表：注册表的 channel 从 `keyof AgentHooks` 派生，`AgentHooks` 里有多少档，阶段就有多少档。

按对象分命名空间：核心用 `workspace.*` / `session.*` / `agent.*`，模块开自己的（`handoff.trip`）。

只有内循环与外循环，没有「轮」「批」这类人造单位：外循环是取件与收口（`outerLoopStart` / `outerLoopEnd`），内循环是一次请求与它带来的工具（`innerLoopStart` / `innerLoopEnd`）。

### 6.4 事件

事件是「已经发生」，载荷是可以用 `JSON.stringify` 还原的值。同一件事只有一个名字——观察不另立钩子。

分隔符一律用 `.`；主体用真正的名字：活物叫 `agent`（不是 `resident`），容器叫 `workspace`（不是 `scope`）。

```
agent.created      agent.removed     agent.state     agent.paused
agent.failed
workspace.created  workspace.refreshed  workspace.removed
session.created    session.changed   session.removed
message.created    message.changed   message.delta   message.finished   message.removed
inbox.changed      notice.changed    notice.cleared
form.requested     form.answered     request.blocked
definitions.changed
```

名字按语义各用其名，不为了整齐把 `message.finished` 改成 `changed`（它说的不是「变了」，是「定稿」）。

订阅是快照加变化：订阅之后先拿一次快照，再收变化；事实不重放。

### 6.5 什么不该做成插件

核心路径（不装就坏的，例如出网前的素材解析）与没有消费者的「将来可能有用」。前者属于 core 或根，后者等到有真实用例再长。

### 6.6 用户插件：从哪儿发现、怎么启停

用户插件只有一层：`pathsFor` 的 `generationDir` 下的 `plugins/<id>/`（`<数据根>/v2/plugins/<id>/`）。一个目录就是一颗插件，目录名就是它的 `id`。目录里一份 `plugin.json` 声明入口（`entry`，相对该目录的路径，必填）与 `requires`（可选）；入口是 Node 能加载的模块，导出同步的 `install(app)`。清单里不再声明 `id`：写了且与目录名不同，这一颗不装。

发现只在宿主启动那一趟（`App.start()` 读设置与定义之前）：扫这个目录一次，按 `requires` 次序装启用的那几颗；`workspace.reload` 那一趟不重扫（那一趟的粒度是项目的能力来源）。用户插件在出厂清单之后装，是叠加；用户目录里与出厂同 `id` 的那一颗不装。启停重启宿主后生效。

启停状态在 `generationDir` 下的 `plugins.json`（宿主所有，一份数据根一份表，只记被停用的 `id`；不在表里的与刚发现的一颗默认启用）。停用就是**不 `install`**：它不 `provide` 模块、不登记过程、不挂中间件、不订阅事件、不认领行格、不登记设置、不登记来源 —— 与这台宿主没装这一颗是同一句话。停用不是删除：目录与它写在 `settings.json` 里的值都还在，再启用回来照旧。启停读写在核心表的两条过程上（`plugins.list` / `plugins.setEnabled`）；`host.initialize` 不快照插件清单，它报的 `modules` 与 `procedures` 已经说明了启用的插件贡献了什么。

信任边界：插件与宿主同进程，拿到整个根与宿主这个系统用户的权限；一个数据根一台宿主，它影响这一台上的所有会话与客户端。没有沙箱、没有按插件的权限、没有远程安装。

一颗坏插件（清单、入口、加载、`install` 抛、缺依赖或成环、登记撞名）只让它自己不装：其余插件与出厂照跑，宿主照常起来；坏的那一颗被点名，装到一半的登记回滚掉。出厂插件装失败仍是装配错，不适用这一条。

---

## 7. 模型与出网

三个族（chat-completions / responses / messages）× 七个方言名，配置里只写族名这一个形状知识。`ModelDeclaration` 是一名模型的事实（窗口、单次输出上限、能收哪些模态、会不会发工具调用、思考档位、思考以什么形式回来）。

三级解析只有一处：会话级覆盖 > Agent 定义 > 全局默认。

`AgentNS` 与模型无关：产出侧（工具、粘贴、附件）只交 `{ type: "image", assetId, mime?, width?, height?, label? }`，不判模型。

素材与端点的关联是一张表：`(assetId, endpointId) → fileId`。产出侧顺手把这份字节上传到当前端点时记一行，同一对已有结论就跳过；上传只是省请求体的优化，不是必经之路。

请求体的形状由方言自己转换，没有「出网副本」这个类型：方言是同步的，它不做 IO。图片段进历史时只带本机素材引用（`assetId`）与尺寸、名字；把它变成厂商要的形状，是方言结合素材域的内存缓存做的——查到 `fileId` 就发 `file` 块，查不到就从字节缓存拼 base64；模型收不了图就换成一句文本。支持 Files API 的端点同样收 base64，所以这一步永远有解：不补传、不判断端点认不认 Files API、也没有降级路径。

这两份状态都在素材域的内存里：字节按 `assetId`，`fileId` 按 `(assetId, endpointId)`。写入口两处：产出侧（字节与上传结论本来就在手上）与唤醒（把历史里引用到的素材一并载入）。出网路上因此一次 IO 都没有。

前缀缓存依赖两件事：同一 `(资产, 端点)` 的请求体逐字节相同；消息出网前按字段白名单重建，内部的本地字段一个都不出去。

---

## 8. 工具

工具是无状态单例：一个类一份实例，没有按目录实例化。

- 目录从调用上下文取（`ToolCallContext`），不从构造参数取。
- 其余依赖从根取（`app.assets`、`app.images`、`app.config`、`app.log`）。
- 可用性由工具自己声明两项：那格域在不在、模型收不收那类输入。
- 结果交 `AgentNS` 段，不判模型、不判方言。

**不在工具清单里的名字也可能被模型调起**（内核按「工具在不在」二选一，走 `onUnknownTool`；`mcp__server__method` 别名那一档就建在这上面）。
这一格成立与否**分两层**，2026-12-17 实测（OpenCode Go，5+1 个模型、三族请求面、28 次请求，报告在 `.ai-zen/pm-reports/unknown-tool-probe.md`）：

- **API 那一层不设卡**：清单外的名字（`mcp__demo__ping`）真发出来之后，端点回 200、名字原样交回、`finish_reason: tool_calls` / `stop_reason: tool_use`；
  回填那一轮（历史里带着清单外的 `tool_call_id`）也是 200。**没有一家 400 拒，也没有一家静默丢弃。**
- **卡在模型那一层，而且很硬**：直接命令 / 半提示 / 清单里有 `call_mcp_tool` 的拐弯，三档 **15 格无一发出**（模型要么说「这个名字不在我的工具里」然后停，
  要么转去调清单里真有的 `call_mcp_tool`）。**只有把「清单里没有的名字也照发」写进 `system` 那一档才 2/6 发得出来**（`qwen3.8-max`、`claude-haiku-5-5`），
  另四家（DeepSeek / Zhipu / OpenAI 那两个）连那一档也转去调手边有的工具。

所以**依赖它的机制有两个** —— 已经上线的别名那一档（模型写 `mcp__<server>__<method>`），与「会话中途工具变了，把 `tools` 那一格保持旧的一份、
用一条新消息说清」那一条（前缀缓存，待做）—— 而它们**共用同一个前提，且这个前提在模型侧只对少数模型、且要先有一句持久授权才成立**。
那句**授权**现在落在 `call_mcp_tool` 的描述里（2026-12-17：`The same tool can be called directly as "mcp__<server>__<tool>"…`）—— 模型看得见它，这条路才可能被走到。

**`tools` 那一格在会话开始那一刻定下**（§1.3 历史不可篡改）：中途工具变了**不改那一格**，改由**往后追加一条 `role: "user"` 的 hidden 消息**说清
（来源 `{ kind: "system", label: "工具变更" }`；正文是一段紧凑 JSON：`added` 全量定义 / `replaced` 全量新定义 / `removed` 只给名字）。
**为什么是 `user` 不是 `system`**：`messages` 那一面（`MessagesModel.formatMessages`）会把中途的 `system` 抬到顶层 `system` 字符串里 —— 那就等于改了头部。
能派发的那一份（`agent.tools`）照旧随刷新换，所以新工具当趟就能调、删掉的走 `onUnknownTool`。
授权句在**出厂定义那条 `system`** 里（窄：只对「本次会话稍后出现的那条工具变更消息里列出的名字」），它随之落进历史，所以**只有新会话带**。

**会话工具定义账目**（`modules/session/tools.ts` 的 `SessionTools`）—— 一段会话两份工具定义，就记上面这件事：

| 那一份 | 是什么 |
|---|---|
| `sent` | **冻结份**：会话开头那一刻装配出来的那一份，此后每一趟请求照发（§1.3：`tools` 那一格会话开始定下之后不再变） |
| `told` | **已告知份**：模型**已经被说过**的最新一份（游标） |

**两份之差**就是那条工具变更消息的内容：`added` / `replaced` 给全量定义、`removed` 只给名字；**差为零就不追加**。
**为什么非要两份**：`sent` 不许动（动它就是改历史），`told` 必须往前走（不然每次重装都要把同一件事再说一遍）。
**落点与时机**：存 `store.sessionTools`（表 `session_tools`，按 `sessionId` 取、**不上线** —— 放会话行的话它会跟着 `session.list` 过线上，那边是整份行，这两份约 18 KB）；
第一次 `bootstrap` 冻结 `sent`，`reassemble` 之后比一次、有差就 `agent.append` 那条消息并前移 `told`；随会话删除一块删（`Sessions.delete`）。

### 8.4 扫盘闸（`scan-guard` 插件）

`exec` / `async_exec` / `spawn` 三把工具的 `command` 在**执行前**过一遍 `scanVerdictOf(name, args, cwd)`
（`packages/sdk/src/plugins/scan-guard/verdict.ts`，判据只有这一处）；挂在 `app.pipelines.use("toolStart", …)`
那一档中间件上，拒绝 = 返回一句说明（它成为那条 tool 消息的正文，模型看得到）。两条判据：

- **A 扫全盘**：目标路径是 `/`、`~`（`~/子目录` 放行）、本会话目录的祖先（含 `..`）、或系统目录
  （`/usr` `/var` `/etc` `/bin` `/lib` `/opt` `/proc` `/sys`）→ 拒。**没有逃生窗口**。
- **B 递归扫描没排除 `node_modules`**：`find` / `grep -r`/`-R` / `du` / `ls -R` / `tree` / `fd` 各自要有它
  自己的排除写法（`-name node_modules -prune`、`--exclude-dir=node_modules`、`--exclude=node_modules`、
  `--ignore=node_modules`、`-I node_modules`、`--exclude node_modules`）；`rg` 默认尊重 `.gitignore` → 放行，
  带 `-u` / `-uu` / `--no-ignore` 拒。**逃生窗口**：命令字面量里写了 `ALLOW_NODE_MODULES` 就放行（A 那条不放）。
- 解析不出目标、或看不出有没有排除（带 `$`、反引号）的扫描段 → 拒并说清要写成明确写法；不递归的
  （`find -maxdepth 1`、无 `-R` 的 `ls`）只受 A 管；`read` / `inspect_file` / `write` 不拦。

---

## 9. 模块

模块是挂在根上的具名服务（`app.<name>`），插件包是它的载体。没装它的宿主里，这个名字与它那组路由都不存在。

| 模块 | 提供 | 路由组 | 自带 |
|---|---|---|---|
| `handoff` | `app.handoff` | `host.handoff.*`、设置交接线那一条 | 自己的存储组；会话行与定义上的扩展字段（交接线、自动交接开关） |
| `guard` | `app.guard` | 设置防护线与两条阈值那一条 | 会话行与定义上的扩展字段（防护线）；内循环开始那一档的守卫中间件 |
| `mcp` | `app.mcp` | `mcp.*` | 连接表、任务表、能力来源 |
| `upgrades` | `app.upgrades` | `host.upgrade` | 版本 pin、registry 询问、退出码 |
| `trpc` | `app.trpc` | —（不登记过程：ws 出口放出去的就是过程表本身） | 监听口与 `host.shutdown` 那一格实现；发现文件、本机令牌、启动五行（都在 `TrpcServe.start()` 里，`App.start()` 的最后一步叫它） |
| `acp` | `app.acp` | —（`acp.attach` / `acp.frame` 在核心表上，见 §10） | 这台 App 上开着的那些 ACP 连接（`AcpExit.attach` 按条开，`close()` 收） |
| `crash` | — | — | 订阅 `agent.failed`，写现场并推通知 |
| `auto-refresh` | — | — | 设置里「刷新的时机」那一格（`app.settings.register`，§18） |

不装某个模块，`app.<name>` 与它那一组路由就真的不存在，核心代码里不出现它的名字。

`trpc` 与 `acp` 这两颗也走 `app.provide`，与那六个模块同一个容器，但它们是**产品装的两颗出口**而不是可选模块：`packages/host/src/index.ts` 的 `assemble` 一律 `app.install(acpExit())` 与 `app.install(trpcServe({ host, port, relay, requestShutdown }))` —— 监听地址、端口、中转与「请这个进程退」那一格只有启动这台 App 的那一侧说得出来，所以那几格是工厂的选项。**`exit` 只选门那一档已删**：装配不因出口而变，`upgrades` 也不再按出口分岔（它只收一格 `requestExit`，`plugins/upgrades/index.ts`）。

贡献设置只有一个口：`app.settings.register(entry)`（§18）。今天只有 `auto-refresh` 这一颗贡献——那一条登记就是刷新的时机。不装那一颗，那一格就不在设置对象里。

挂模块只有一个口：`app.provide(name, factory)`。模块的类型由模块自己导出，核心只认这个容器，不 import 任何模块的类型。

---

## 10. 线上契约

`HostApi` 的形状声明成 zod schema，类型从 schema 推出来。线上的名字、入参、出参只写在过程表里；tRPC 路由器与客户端那一侧的 `connectHostApi` 都从表派生，各自不写任何一个过程的名字。

客户端那一侧的实现是 **`@ai-zen/agents-sdk` 的 `server-client` 子路径导出**（`connectHostApi`、`ClientError`、发现文件与拉起宿主那一套）。**没有 `packages/agents-client` 这个包**，也不许再长一个：同一件事在 SDK 里只有一份。

两张表：核心表（必装，静态类型可核）与模块表（按模块注册，运行期并进路由器）。交接与防护那四条过程（`startHandoff` / `cancelHandoff` / `setAutoHandoff` / `setThresholds`）在模块表里，不在核心表。客户端靠一条快照知道装了哪些模块与过程组。

三层分工：**客户端**里这套功能一直在（它对接的永远是装过的宿主）；**`packages/host`** 只是预装（出厂清单里有它）；**`sdk`** 用户选装。所以不装模块时，模块那组过程就不在线上，核心表里没有任何模块名。

过线那一刻的校验只有一处：入参与出参的 schema。形状属于别的层时用 `borrowedSchema<T>()`（只判「是一个对象」，字段判据留在拥有它的那一层）。

错误两套：域错误带 `reason`（给分支用），跨线折成 `HostError`（码 + 成品句子 + 可选的 details），客户端折成 `ClientError`。线上那一帧里 `code` 是 tRPC 的码，业务码在 `hostCode`。

**投递是 keyed 的**：`session.push` 收一个可选的 `idempotencyKey`，交回那条用户消息的 `messageId`。同一个键在「那条消息还在」的期间必须一直认得——重投不新增行、不新增队列条目、模型也不会多跑一次；同一个键换了内容报 `invalid-params` / `idempotency-key-mismatch`。键跟着消息那一行活，不是永久键。

**契约冻结与「只许加名字」**：核心表在 v4 冻结了一批（当时 19 条过程 + 一条订阅 + 五个变体），此后新域只许往表上加名字，不许改已有名字的入参与出参形状。现在核心表上是 68 条过程（43 条改、22 条查、3 条订阅：`session.update` / `session.watch` / `acp.attach`）+ 六个变体（新增的两个变体以 `_` 开头，那是 ACP 给实现自定义留的位置）；2026-12-18 添的两条是 `acp.attach`（订阅，App → 编辑器）与 `acp.frame`（改，编辑器 → App）：编辑器那一头在另一个进程里时，`agents-host acp` 靠它们把那一对 stdio 架到这台 App 已开着的那扇门上（§17.1）；一个名字两用被否掉 —— 订阅是单向的，上行只能另占一格。可选格的加法算加名字那一档，但要仓主点头、`contract-freeze.json` 跟一行（例：`host.initialize` 出参上那一格可选 `launcher`，见 9.12）—— 设置那一期已把 14 条 `config.*` 摘掉，换进 `settings.*` 两条与 `models.*` 那一组十四只；用户插件那一域再添两条（`plugins.list` / `plugins.setEnabled`，§6.6）。

**设置那一域的两条过程**（§18.4）：读一条 `settings.get`，写一条 `settings.set`（`{ key, value }`；`value` 给 `null` 就是恢复默认）。配置面今天那 14 条 `config.*` 一一有去处：`config.get` 由 `settings.get` 取代；`config.update` 与 `config.defaults.update` 由 `settings.set` 取代——那十格都是登记里的键，走同一笔（2026-12-19 追加 `viewMode`，见 §18.2）；`config.endpoints.*` / `config.models.*` / `config.imageModels.*` 三条支线随模型那一份数据搬出配置域，进 `models.*` 那一组（§18.6）。契约冻结那一条管的是已有名字的入参与出参形状：这 14 个名字是整条退场，`settings.*` / `models.*` 是新增的名字。

**模型那一域的过程**（§18.6）：端点 / 文本模型 / 图片模型各一组 —— `models.endpoints.*` / `models.text.*` /
`models.image.*`（每组一条列表读口、加上增改删；文本模型与图片模型另有 `reset`，就是「恢复出厂」：把库里
那条覆盖行删掉）。三条列表读口交的是**合成**的那一份：出厂在代码里（按那一次注入的清单）、用户在库里的
跟在后头，合并只认 id；出厂那几条删不掉（它们没有库里的那一行）。

---

## 11. 内核（core）

`Agent` 是执行体：外循环取件、内循环请求与工具、两道闸、寿命、事件。

**驱动原理是这三样，别的都可以改**：外循环（取件与收口）、内循环（一次请求与它带来的工具）、收信箱（队列是事件源，`for await` 挂在它上面等）。

`Agent` 常驻：`start()` 之后不返回，外循环挂在收信箱上等（队列空时它在等事件，不是等谁调它）；投递是往收信箱推一条并叫醒，`close()` 关掉收信箱、循环自然收尾，中止是另一条事件（掐在途，循环继续）；状态是循环位置的派生；一次性执行体只是「start + 等空闲 + stop」的外壳。

这三样之外——名字、事件、钩子的形状、给外面用的读写口（例如恢复历史、撤回、换模型、清队列）——都可以加、可以改。**「把循环搬出去、由外面一拍一拍驱动」不是改动，是换掉了驱动原理**：那样它就成了一个被调用的函数，生命周期归调用方，闲下来要有人空转，多客户端要各驱动一份。

- 状态三格：`working` / `pending` / `idle`。`pending` 是「还有输入没被取走」，与「暂停取件」是两件事，各有自己的事件。

core 的四格改动都是被外面牵连的，不是新功能：`use(plugin)` 从旧版改名 `use(hooks)`；`DENIABLE_HOOKS` 从私有变成导出（注册表读它）；`AgentState` 的第三格从旧版的 `queued` 改名 `pending`；`prepared` 从 `AgentNS` 里移出、`ChatRequest.messages` 仍是 `AgentNS.Message[]`（没有出网副本）。
- 流式期间发的是增量原件（`AgentNS.Delta`），整条由 `message.changed` / `message.finished` 兜；拼装规则只有一份（`applyChunk`），core 与客户端共用，所以界面上的字与存下来的消息不会对不上。
- 钩子分两类：能拒的（`onInnerLoopStart` / `onToolStart` / `onUnknownTool`）与不能拒的。这一格事实由 core 导出，注册表读它，不复制。`onStart` 不能拒：钩子跑到那里时本批已从队列取出，拒绝会让这批无人执行。
- 队列在内存里，库里那一组是它的账：入队写一行、取件删一行、清空删一段，变化当场落库。
- 中断之后「已吐出的半截」与「开了头的工具轮」怎么处置由配置给，中间不再有一层缺省。

---

## 12. 宿主（host）

只做产品决定：数据根、端口、插件清单、默认值、七个子命令（`serve` / `stop` / `acp` / `send` / `token` / `version` / `--help`，外加一个内部子命令 `app`）、信号。装配根 `new App` 之后把其余交给 SDK。

`agents-host <cmd>` 是**启动器 + 客户端**：`serve` / `acp` / `send` / `stop` 都先确保这份数据根上的 App 在跑（`stop` 例外：不在跑就说一句退 0，不为了停而先起一台），App 本体是内部子命令 `app`（`packages/host/src/cli.ts` 的 `runApp`）—— 它自己开 ws 那个口子、写发现文件、交令牌、打启动五行，一直服务到一次中断信号或有人叫它关（`host.shutdown`）。`serve` **不再前台常驻**。这里说的**插件清单是出厂清单**（`PRODUCT_PLUGINS` 那几颗）：产品决定哪几颗在代码里；用户装进来的插件按 §6.6 从数据根发现，不归产品清单。

出厂清单（端点、模型、图片模型、出厂定义、恢复出厂）作为**默认实现**放在 sdk，但与业务代码隔离：只能在构造时注入给 `App`，不得直接引用。

---

## 13. 用例预算

用例只证明「人会做错、且错了没人发现」的事。每域 0~2 条，不设覆盖率门槛；装配与连接那两处放宽。

不写三类：断言接线、断言校验会抛错、断言规则本身。

必须有的是跨进程真流程：起宿主、连上、发一句话、收到流。

---

## 14. 实施顺序

两条硬规则：

1. **没有总账不许开工。** 账的形状是「`ledger/ACCEPTANCE.md` 每一行 → 新实现位置，或者判词」；每搬一块登记一次。答不出「还剩多少」的进度不是进度。
2. **不许把绿灯当进度。** 进度看两样：结构（抽象消失了没有、每件事是否一处实现、依赖是否单向）与行为守恒登记率。测试只有一个合法用途：搬完某一块之后证明这一块行为没变，一次一份文件。

七步：

1. v4.5 从发版点 `abd92164` 起。`packages/core` 从旧版原样搬过来，只做减法（删 `ModelEvent` 那条中间信封与裁定要删的那几格），驱动原理那三样不许改，其余随便改（见 §11）；`sdk` 与 `host` 用 v4 那一轮已经写好、正在适配旧内核的实现。
2. 立骨架。**判据是形状，不是编译**：`App` 上有四组登记表（`pipelines` / `events` / `modules` / `routes`）与域入口；`Workspaces` / `Sessions` 各有 `rows` 与 `live` 两张表的签名；`Store` 八组契约齐；**里面没有一行业务**。`build` 只要求「红的原因里没有一条来自这一笔新增的文件」。
3. 一条纵切：起 `agents-host serve`，经 ws 调一条过程拿回空表，发一句话收到一条流。跑不通就写清卡在哪一段，不换一个更小的目标交差。
4. 冻结契约，然后按域搬行为，一块一笔提交，块完成即合主线。
5. 每搬一块在总账上登记一次（`ledger/ACCEPTANCE.md` 行 → 新实现位置或判词）。
6. 契约冻结之后，`cli` 仓当轮接上，接完再跑一次纵切。
7. 全部搬完再谈用例整理、文档收口、发布。

**哪些红是预期的。** 迁移期出现这几类红不必修：包 `package.json` 指着的入口还没写、`tsconfig` 里 include 的目录是空的、`dist/` 里躺着上一轮产物、`cli` 那边还没接新契约——修它们等于给空锅刷漆。要修的是另一类：类型定义没装、依赖缺失、配置语法错，它们会让后面每一步都踩空。

**「跑通」证明的是链路，不是功能。** 起个宿主、连上、说一句话，只能说明这条线通；一条纵切通了之后接着问的是：这一块的行为在总账上落到哪一行了。

后搬进来的每一块，都从那一条纵切上看得出还在不在：它从「能跑」变成「不能跑」，就是那一块的问题。

文档与代码不一致时，默认动作是改代码或请人重新裁定，不是把文档改成代码的样子。

---

## 15. 待定

- 素材内存缓存的上界与淘汰：按活着的会话引用集合算，还是一律不淘汰。

---

## 16. 非目标

- 不为「将来可能有用」预留结构。
- 不做多装配根、服务容器、依赖注入容器。
- 不在核心代码里出现任何模块的名字。
- 不在代码注释里立规矩：注释只写这里会出什么错。

---

## 17. ACP 入口

第三方编辑器（Zed 那一类）接进来走的是另一条协议，不是我们的 tRPC。这一节记它的形态与边界。

### 17.1 形态

ACP 是这台 App 的**第二套控制器**：它与 tRPC/ws 那一颗出口并列，也由 App 持有（`app.acp`，`acp/AcpExit.ts`），**不经过程表** —— 那一层调的是域自己那几格服务（`acp/services.ts` 的 `AcpServices`）：`Sessions` 的 `createIn` / `resume` / `pushInto` / `historyOf` / `listViews` / `rename` / `cancel` / `close` / `delete` / `setModel` / `watch`，`Workspaces` 的 `list` / `ensure`，素材那两件事（`modules/asset/upload.ts` 的 `uploadAsset` / `assetBytesOf`），`Forms.answer`，以及文本模型清单（`modules/models/catalog.ts` 的 `listModels`）。tRPC 那几条过程调的是同一份方法（`modules/session/procedures.ts` 的 handler 只剩一行调它），因此两个出口交回的是同一句话、同一个码。ACP 这一层不 import 任何一个出口的控制器文件，也不持过程表（`acp/` 里 `coreProcedures` / `coreHandlers` / `hostDispatchOf` 零命中）。

**一条连接一套 `AcpAgent`**：连接里的状态（初始化前后、`sessionId` 直通 —— 我们的行 id 就是 ACP 的 sessionId、不另造映射表 —— 这一条连接上挂着哪几条订阅、问出去的表单、每个工具调用上一次发到哪一档、上一次发出去的会话元数据与配置表、这条连接自己关掉 / 删掉的那几段、重放期间扣住的片）跟着**这一条连接**走，随它收场清；共享的只有 App 上那几个域。所以两个编辑器接进同一份数据根时，是同一台 App 上的**两条** `attach`（`AcpExit.attach`），一条收场只拆它自己；`App.stop()` 的最后一步把还开着的那几条拆掉（`AcpExit.close`）。会话、消息、执行这三样都不在 ACP 这一层，在域里。

**`agents-host acp` 只是启动器 + 客户端**（`packages/host/src/acp/pipe.ts` 的 `pipeAcp`）：先确保这份数据根上的 App 在跑（`packages/host/src/app/ensure.ts` 的 `ensureApp`），再把这一根 stdio 上的 ACP 帧原样接到那台 App 已经开着的那扇门上 —— 下行走 `acp.attach`（订阅，App → 编辑器），上行走 `acp.frame`（改，编辑器 → App），两条凭同一串 `connectionId` 认作一条连接（`acp/procedures.ts`；实现在 `AcpExit.openRemote` / `deliverRemote`）。这一层不解析 ACP，也不把 ACP 的方法折成过程表上别的名字。编辑器关掉 stdin 是这一条连接正常收场；启动器被 Ctrl-C 或 `kill -9` 只带走这一根管子，App 与别的连接照旧在。

**一个数据根只有一台 App**：`App` 构造时抢 `<数据根>/v2/run/app.lock`（`app/AppLock.ts` 的 `takeAppLock`：先写一份临时文件、再 `link` 到那个名字，那一步是原子的），收尾最后一格放开（`App.ts` 的 `settle()` 的 `finally`）；第二台当场拒开，句子里点名占着的那个 pid 与数据根。启动器判活读的就是这份锁（`app/ensure.ts` 的 `runningApp`：锁里那一格 pid 加 `isProcessAlive`，再等 `<数据根>/v2/run/host.json` 出现）；**陈旧锁留给下一个起来的 App 接管**，启动器不碰它。不在跑就 `spawn(process.execPath, [argv[1], "app", "--ai-zen-dir", …, …flags], { detached: true, stdio: ["ignore", sink, sink] })`（`app` 是内部子命令，App 本体），日志落 `<数据根>/v2/logs/app.log`（`appLogFile`），等发现文件的上界是 20 秒。

两条 stdio 纪律：**`stdout` 只有 ACP 帧**（日志一律 `stderr`）；客户端那一侧实现纯 stdio 时**不许继承宿主的 stdout**，否则两种输出会混进同一条流。

### 17.2 做与不做

判据只有一条：**每一格能一对一映射到已有的域动作；有对应物的就接，没有对应物的明说没有 —— 不假装支持**。
（旧判据是「第三方客户端完整跑一轮对话所需的最小集」，2026-12-17 仓主否掉：那是把「先做哪几条」写成了自阉的许可证 ——
内核有的东西，适配层不许自己扔掉。那一版因此把工具调用、图片、表单、历史重放、删除、改名、换模型全扔在了门外。）

做的：

- 基线那一组（广告 `capabilities.session = {}` 就够）：`initialize` / `session/new` / `session/prompt` / `session/cancel` /
  `session/update`（通知）/ `session/list` / `session/resume` / `session/close`；
- 超出基线的四条，各要广告它自己那一格：`session/delete`（`session.delete`）、`session/set_title`（`session.title`）、
  `session/set_config_option` 与 `session/new` / `session/resume` 答复里的 `configOptions`（按会话给的两个下拉：
  `model` / `thinking`，「跟随定义」那一格的值是 `default`）、`systemPrompt`（`session.systemPrompt`，**只 `append`**）；
- `session/prompt` 收 `text` / `resource_link` / `image`（广告 `session.prompt.image`：图经 `asset.upload` 落成宿主素材）；
- 出站：本机素材块折成真 `ImageContent`（字节按 `asset.get` 现取，取不到退一句文字占位）；工具活动折成标准
  `tool_call_update`（四档状态、只进不退）；`_notice` / `_session` 折成标准 `notice` / `session_info_update`；
- `usage_update`：一轮结束（宿主在批尾发的那一片 `state_update`：`state: "idle"` 且带 `stopReason`）时报一次；
  `used` 是那一轮最后一次请求的 `prompt_tokens`（`AgentNS.Usage` 那一格，原样：不扣缓存、不拿 `total_tokens` 顶）、
  `size` 是这一段模型声明的 `contextWindow`（模型那一行没写那一格就不发 `size`）；`cost` 不发（这一侧没有价目
  那个事实 —— ACP 的省掉是「保持上次」，不是零）。两轮之间 `used` 与 `size` 都没动就不重发同一份。
  落点：`packages/sdk/src/acp/usage.ts`（`UsageStates` / `promptTokensIn` / `turnEndedIn` / `contextWindowOf`）+
  `acp/agent.ts` 的 `announceUsage`。
- `subagent_update`：这一段的**子会话**（`lineage === 这一段会话 id` 的那些会话行）出现、变了、被删时各报一条。
  `sessionId` 是子会话自己的行 id（我们的行 id 就是 ACP 的 sessionId，不另造映射表）、`title` 是那一行的 `name`、
  `cwd` 是它那个项目的目录（`WorkspaceRow.cwd`，认不出来就不带）、`state` 是它此刻那一档（活物在：`working` →
  `running`、`idle` → `idle`、`pending` → `_pending`；没有活物报 `unknown`；行被删报 `state: null`，即撤掉当前
  那份报告）。逐格与上一次相同不重发。只报「在跑 / 闲着 / 看不到了」—— 子会话内部的活动这一层看不到，不拿父
  会话的 `tool_call_update` 去冒充它。落点 `packages/sdk/src/acp/subagents.ts`（`SubagentStates` /
  `subagentUpdateOf` / `subagentGoneOf`）+ `acp/agent.ts` 的 `rowChanged` / `reportChildren` / `reportChild`。
- 表单走 `elicitation/create`（客户端广告 `capabilities.elicitation.form` 时；没广告的由这一层自己答 `cancel` ——
  「没有能填表的人」与 `plugins/mcp/McpElicitation.ts` 那一句是同一句话）；
- `session/resume` 的 `replayFrom` 做历史重放：只认 `{ type: "start" }`（其他游标 MUST 拒 `-32602`），重放期间扣住实时片，
  末尾**恰好一片** `replay_complete`（空重放也发）排在答复之前；`replayFrom` 不给时不许发那一片；
- `session/new` / `session/resume` 的 `systemPrompt` 按**模型那一面**判：chat 面与 responses 面把 system 留在数组原位（收，
  追加到历史尾部），messages 面把它提到顶层 `system` 字符串（不收，且不建会话）。事实写在 `EndpointModel.systemMessages`，
  判据只在宿主一处（`Sessions.create` 与 `Sessions.ensureSystemPrompt`）；写入路径是 `Sessions.createIn` /
  `Sessions.resume` 那两个方法（`modules/session/Sessions.ts`）。**这两格不在过程表上**：2026-12-18 撤了（`session.create` /
  `session.resume` 的入参里没有 `systemPrompt`，`contract-freeze.json` 那两行随之收回），因为它是 ACP 那一层要用的
  那一格、tRPC 那一侧没有人传它；服务层留着这项能力。

不做的（被叫一律 `-32601` 没实现 / `-32602` 值不支持）：`auth/*`（本机回环、单用户，没有登录这回事）、`terminal/*`、
`tool_call/cancel`（单工具取消我们没有这个概念）、`session/request_permission`（本仓只有按 `tools` / `mcps` 两维的
**静态准入**，执行期没有停下来问人的那一档）、plan、slash command 广告、压缩、`mcpServers` 与 `additionalDirectories`
（一段会话只属于一个项目目录）、自定义重放游标、`systemPrompt` 的 `override` 模式。

**「接了却不看」是不许的**：要么真做，要么明拒。旧版把 `additionalDirectories` 与 `session/resume` 的 `mcpServers`
接了就扔（客户端以为生效了），2026-12-17 改成明拒。

### 17.3 用官方 SDK，不手写协议

协议那一侧用 `@agentclientprotocol/sdk`（`experimental/v2` 入口，v2 的 schema）：帧、坏帧、批量、`id` 类型、未知方法、初始化先后的两道闸、版本协商都归它。留在这层的只有方法映射、三个版本号、分类到 ACP 码的映射、`-32601`/`-32600` 那两条、以及 `session.list` 的 cwd join。

**错误句子分两类，不许记成一件**：宿主来的失败过线时是我们的成品句子（`HostError.message`，只借 SDK 的码数）；「请求本身不成立」那几类（`-32601` 找不到方法、`-32600` 初始化前后、`-32602` 的 schema 拒绝）由 SDK 的英文原句接管——它们不经过我们的翻译层。

三件 SDK 里没有对应物的：`session/resume` 要求 `cwd`（v2 schema 必填，比我们原来的口头协议严）；协议层句子是英文原句（见上）；
**折算要现取素材字节（async）**，所以转发排成**一条按连接的串行链** —— 帧的先后只由那条链决定（`session/resume` 的答复
也排在那条链末尾之后），不是 SDK 的通知派发顺序。

### 17.4 不动的两条线

ACP 不改 tRPC 那张表：它调的是域自己那几格服务（§17.1），**过程表上没有一条只为 ACP 存在的入参格** —— 2026-12-18 把为它加过的两格（`session.create` / `session.resume` 的 `systemPrompt`）撤了，服务层留着能力。表上多出来那两条（`acp.attach` / `acp.frame`）不是给 ACP 这一层调的：编辑器那一头在另一个进程里时，`agents-host acp` 靠它们把那一对 stdio 架到线上（§17.1）。也不拿 ACP 那条通道给命令行客户端下发提示——`session/prompt` 的响应会混进答案流。

---

## 18. 设置

这一域是「用户能改的偏好」那一份：一份内置设置对象、一张登记表、一份文件、一条写口。需求在 `prd/14-settings.md`；这一节只说它怎么落。

### 18.1 那一份设置对象

域入口 `app.settings`，域对象 `Settings`（今天的 `app.config` 让位，见 §18.7）。它持一份**内置设置对象**：登记里每一格都在里面，带一个确定的值与一个确定的类型；读一格是 `app.settings.read<T>(key)`，`T` 就是登记时给的那个类型。

三条：

- 默认值写在登记那一处（代码里），不在用户文件里。文件里只可能有用户改过的值。
- 读到的永远是覆盖后的值：文件里有那一格就用它，没有就用登记里的默认。缺省只在 `Settings` 这处补一次——读的地方不再写「这一格可能没有，读不到就兜一个默认」（今天 `modules/config/Config.ts` 里那些 `document.xxx ?? 默认` 的读法全部拆掉）。
- 没有「这一格可能没有」的读法：问一个没人登记过的键是装配错，当场抛（那一格要么有人登记，要么它不存在）。

核心自己那几格（语言、自动起名开关、工具输出上限、中断策略三项、五个默认项）仍是 `Settings` 上的具名读口，改的只是它们从那一份对象取、缺省不再各自补。

### 18.2 登记

一格设置由它的主人登记，五样全部由主人给：

```ts
interface SettingEntry<T = unknown> {
  readonly key: string;                 // settings.json 的顶层键，也是过程入参里那个键
  readonly type: "boolean" | "number" | "string";
  readonly values?: readonly string[];  // 取值集合：有它就不是自由输入（界面按它出下拉或开关）
  readonly range?: { readonly min?: number; readonly max?: number };  // 数字那一类的范围（最小 / 最大，不给那一头就是不限）
  readonly choices?: "agents" | "models" | "imageModels";  // 这一格的候选从哪一张清单来（默认项那五格）
  readonly default: T;                  // 默认值写在这一处，不落用户文件
  readonly label: string;               // 一句人话：界面那一行的说明
}
```

口只有一个：`app.settings.register(entry)`。它是装配期的一个动作（与 `app.rows.claim`、`app.provide` 同形的一步），不是挂在模块对象上的一份描述符。核心自己那几格在 `App` 构造那一刻登记，模块在 `install(app)` 里登记自己那几格。重键在装配期抛（一个键只有一个主人）。

不装那一颗，它登记的设置就不在那一份对象里：读不到（问它就是装配错）、界面上没有那一行、文件里写了那个键也按未知键处置（§18.3）。这与 §4.2 那句「不装哪个模块，它那几格就不存在」是同一句话的两种底子——行上那几格住在库里，设置这几格住在一份人可编辑的文件里。

上一笔给认领表加的 `"config"` 那一种行（`RowCells` 的 `fileKey` 与 `checkFile`）在这里长成一条登记：多出来的是类型、默认、取值集合与一句人话。`Rows` 那张表回到它本来的两种（会话行、定义行）。

> **2026-12-19 追加（`viewMode`）**：核心登记里多一格 `viewMode`（`"detailed"` / `"brief"`，缺省 `"detailed"`，默认值也从注入的 `FactoryConfigDocument.viewMode` 取）—— 终端 TUI 的简洁 / 详细显示档位。此前写的「核心十格」「十二格里除自动刷新那一格之外的十格」是旧账，保留原样；这一格使核心登记变成十一格。

### 18.3 文件

**两份**：一份数据根一份 `settings.json`（`paths.settingsFile`），加上**每个项目**一份 `<项目>/.ai-zen/settings.json`（与 MCP 的 `workspaceAiZen` 同一个目录）。**按格合并、项目赢**：项目那一份有某格用它，否则数据根那一份，否则登记的默认值；**每一格都能被项目覆盖**（不做白名单）。没有第三层。**只写用户改过的值**：默认值不落盘，出厂也不往用户文件里写满一份；一份全新的数据根没有这个文件，那一份设置对象仍然是完整的。「出厂清单写满用户文件、每次启动对齐」那一套（`modules/config/normalize.ts` 与 `modules/config/bootstrap.ts` 的托管同步 —— 两样今天都已不在：前者整份删，后者不再读也不写 `config.json`）随之消失。

**未知键：不认它、不动它，但说一句**。文件里那一格可能是别人写的、可能是上一版留下的，这一域不认识它就一个字都不动它（不删、不改写）；不认它不等于可以一声不响——宿主那一句点名是哪一格（`Cannot read <键> of "<文件>": unknown field, ignored`），同一个键只说一次（重读挂在每一笔写入的尾巴上，一句刷满屏就等于没有）。

为什么不学编辑器那样一声不响：那一侧在编辑器里就拦住了错——文件有 schema、键名拼错当场红线加补全，用户不会把一个拼错的键交给应用；这一域没有那份 schema，宿主这一句是用户唯一能得到的告知。

**两份文件各是一份**（「未知键点名一次」按文件算；项目那份读不出来 → **那一层的值全不生效**、照数据根那份跑、点名哪个文件错在哪、对该层写口拒写 —— 与下面 §18.5 同一套）。

**语法是 JSONC**（允许注释与尾逗号）。读与写共用一棵**保留字节位置的树**：注释、空白与键的次序都在树上，不是解析完就丢掉的。三条由此而来：

- 写口只改那一格：换掉的是那个值在原文里的那一段字节，缩进、注释、键序、尾逗号、别的键一个字不动。文件里还没有那一格时，按那份文件自己的缩进在末尾插一行。
- 恢复默认是从文件里删掉那一格（那一行连同它自己的逗号），不是往文件里写一个默认值。
- 写回走临时文件 + rename（与今天同一个口径），一份文件不留半份。

端口交的是**那份文本**：`SettingsFile`（今天叫 `ConfigFile`）只负责读字节与落盘，JSONC 的解析与「只改一格」的写回都在这一域里。今天 `AppDeps.config` 交的是 `JSON.parse` 好的对象（`packages/host` 的 `configFileAt` 自己解析）——那样一轮写回就重排了用户的文件，注释与排版在那一刻就没了。文件不在与文件读不出来是两件事：前者 `read()` 交空串（一份全新的数据根没有这个文件，不是坏文件），后者走 §18.5。

读盘只有两处：`App.start()` 那一趟读一次（与今天 `config.reload()` 同一个位置），以及写口写完之后的这一次重读。盘上被手改的那一份不自己进来，要到下一次启动或下一次写入。

### 18.4 写口与过程

写口只有一处：`Settings.write(key, value)` 写一格、`Settings.reset(key)` 删一格。一笔走完四步：按登记校验 → 只把这一格写进文件 → 重读 → 交回整份。

校验在宿主这一侧（与今天同一条用户决策）：值的类型与取值集合由登记定，不合格就拒（`invalid-params`），不写盘。

**引用校验**：「这一格指的东西在不在」不是这一格的性质，是这一次写入的处境。默认项那五格（`defaultAgent` / `defaultModel` / `defaultImageModel` / `defaultMigrationModel` / 取名模型）**算设置**：它们是偏好，指向的实体在别处，改它不该经过那个实体的 CRUD；写口在按登记校验之后问一句（助手定义那一域、模型那一组），指不到就拒。

过程两条，入参与出参都过 schema：

| 过程 | 入参 | 出参 | 做什么 |
|---|---|---|---|
| `settings.get` | `{ workspaceId? }` | `{ settings: SettingRow[] }` | 登记表加每一格现在的值；给了 `workspaceId` 就按那一层的合成结果，每行的 `layer` 说这一格是哪来的（`workspace` / `user` / `default`） |
| `settings.set` | `{ key, value, layer?, workspaceId? }` | `{ settings: SettingRow[] }` | 校验、写那一格、重读、交回整份；`value` 给 `null` 就是恢复默认（从**目标那一层**的文件里删掉那一格）；`layer` 缺省 `user`（数据根那份），`workspace` 时 `workspaceId` 必给 |

```ts
interface SettingRow {
  readonly key: string;
  readonly type: "boolean" | "number" | "string";
  readonly values?: readonly string[];
  readonly range?: { readonly min?: number; readonly max?: number };
  readonly choices?: "agents" | "models" | "imageModels";  // 这一格的候选从哪一张清单来（默认项那五格有）
  readonly default: unknown;
  readonly label: string;
  readonly value: unknown;  // 覆盖后的值
}
```

界面照登记表长出来（类型→控件、取值集合→下拉或开关、一句人话→说明、默认值→「恢复默认」那一格），客户端不为某一格手写一行。改完即生效，没有「保存」键。

### 18.5 坏文件

坏文件**不动它，也不恢复出厂**（2026-12-16 裁定）。两条路各一句：

- 语法不成立（JSONC 都不成立）：这一次启动按内置默认跑（默认值在代码里，产品照常起得来），日志与界面各点名哪个文件、错在哪里；文件一个字节不改。写口在这一种处境下拒（`invalid-params`）：要往一份结构不成立的文件里插字节，就是替它猜结构；句子与启动那一句同一条（同一个文件、同一个错），先修文件。
- 语法成立、某一格的值不合法：那一格按登记里的默认生效，点名是哪一格；文件也不改（用户下一次改别的格时，不替他顺手改这一格）；那一格在写对之前一直按默认算。

不恢复出厂的理由：新形状下这一域从不整份重写这个文件，而一份读不出来的文件里有人手写的键与注释——「恢复出厂」等于把它们抹掉，那不是修，是数据丢失。

### 18.6 不进设置的东西

- **模型、端点、图片模型不进 `settings.json`**：它们有 id、有 CRUD、有出厂目录、互相有引用（模型指着端点），是实体不是文本。它们进 `Store` 的三组（`endpoints` / `models` / `imageModels`），过程是 `models.*` 那一组（§10）。**出厂目录是数据、不是设置的默认值**：出厂那一份留在代码里（`packages/sdk/src/factory/` 的清单，按 §12 只能在构造时注入），库里只放用户自建的那几条，两份在列表读口合成一份——出厂那几条在前（按代码里的次序），用户自建的在后面，合并只认 id。出厂那几条在库里没有行，所以用户建不了同 id 的一条（按 id 撞出厂目录就拒）；今天那个归属标记 `custom: true` 随之消失。这一条替掉今天的托管同步：不再每次启动去对齐用户文件，因为出厂那一份根本没写进库。**2026-12-20 追加**：写完库就重读 —— `writeCatalog` 写完库调 `app.config.reload()`（内存里那份 `Config` 只在启动与显式 `reload()` 时读库，不接这一下的话改完的密钥 / 地址 / 默认参数要到重启或下一次 `/reload` 才生效）并调 `app.sessions.refreshModels()`，于是已经醒着的会话也跟着换上新解析的那一台（同一个模型 id；换 id 仍归 `setModel`）。写库那一步抛了就到不了这两句（没写成的不算改过）。
- **凭证不进设置**：端点密钥那一类走凭据那一组（`app.credentials`）。`settings.json` 里不出现任何密钥，它是一份可以贴到别处去的文本。
- **助手定义不进设置**：`agents/<id>.json` 照旧是它自己的文件，它那几格的键与归一是认领（§4.2、§4.3 那一侧）。
- **会话上那几格不进设置**：换模型、思考档是会话自身的字段（§4.2 的行），不是第三层。设置只有**两层**（数据根那份 + 每个项目一份，项目覆盖、按格合并，2026-12-17 改口）；登记仍**不留作用域那一格** —— 作用域在**哪一份文件**上，不在登记里：活儿是照「这一次的处境有没有项目」判，不是靠格上写一个 scope。

### 18.7 名字

文件 `settings.json`、域 `app.settings`、过程 `settings.get` / `settings.set`：一件事一个名字，不叫 `config.*`。理由：这一域留在手里的是**偏好**（改了就生效，不改变什么实体），而 `config.*` 那 14 条过程里有一多半是模型、端点、图片模型的 CRUD（它们搬走，§18.6）；其中 `config.update` 与 `config.defaults.update` 已随 §18.4 退场（2c 之后一条不剩）。留着 `config` 这个名字，「配置」就继续指一份混着实体与偏好的东西——那正是这一刀要分开的。

名字的去处：`config.get` → `settings.get`；`config.update` 与 `config.defaults.update` → `settings.set`（那十格都是登记里的键，走同一笔；2026-12-19 追加 `viewMode`，见 §18.2）；`config.endpoints.*` → `models.endpoints.*`、`config.models.*` → `models.text.*`、`config.imageModels.*` → `models.image.*`。

---

## 19. 中转（relay）

公网那一跳：宿主**主动连出**到一台中转，客户端连中转给它的地址。本机直连那一条照旧并存，不是把本机那条换成远程。

### 19.1 形态

**盲管道**：中转不理解 tRPC、不落任何东西（不落消息、不落令牌、不落库）、不排队不缓冲 —— 断线期间那几次请求就是失败，队列在宿主的 inbox 里。
**连接拓扑**：宿主一条**控制连接**（登记 `hostId`、心跳、收 `attach`）；中转通知「有客户端 x」之后，宿主为 x 另连一条出站 ws，中转把这一对缝起来，之后**双向透传字节、零帧头**。
**客户端**只换地址：`wss://<relay>/h/<hostId>`（`cli` 那一边一行不改 —— 地址本来就是一个 URL）。

### 19.2 路径与报文

`/c` 控制连接、`/a` 数据连接（attach）、`/h/<hostId>` 客户端、`/healthz` 健康检查（`packages/relay/src/protocol.ts` 的常量）。
控制连接上的报文：`hello`（宿主报 `hostId` 与密钥、登记）→ `registered{ replaced }`（中转答，含「这一条顶掉了谁」）→ `attach{ attachId }`（中转叫宿主为某个客户端连一条）；数据连接第一帧 `attached`（缝线）。
**形状只有一处**：`packages/relay/src/protocol.ts`（zod，中转与宿主共用），**不进 `HostApi`** —— 它不是 tRPC 过程，契约快照一格不碰。
客户端连上先 **pause 到配对完成**，免得它的第一帧 `connectionParams` 在缝线之前丢掉。

### 19.3 谁认谁

- **宿主 → 中转**：预共享的 `hostKey`。密钥是**人放的那份文件** `<数据根>/v2/run/relay.key`（`chmod 600`，宿主只读、从不生成；或 `--relay-key` 给）、最短 32 位。没有或不对的连接立刻关掉。
- **路由键** `hostId`：`--relay-id` 给；不给就宿主首次连中转时生成一个 24 位 hex 存在 `<数据根>/v2/run/relay-id`。
- **同一 `hostId` 同时只一条宿主连接，新连接顶掉旧连接**（旧控制 `4001`、旧 epoch 的每条数据连接一并收掉；旧宿主收 `4001` 停拨，防乒乓）。控制连接没了，这一 epoch 的全关、在线表摘掉。
- **客户端 → 宿主**：照旧 —— 握手帧 `connectionParams.token`，宿主每条调用问一次 `app.credentials.verify()`（§10）。**中转不验客户端**。
- 两个文件都**不进 `settings.json`**（§18.6：凭证不进设置）。
- **`wss` 规则**：公网那一跳只走 `wss://`（中转由反代终止 TLS，或自带）；**只有回环（`127.0.0.1` / `::1` / `localhost`）允许 `ws://`** —— 同机反代与自测那一格。

### 19.4 那几个数（常量在 `protocol.ts` 旁边）

缺省端口 **8787**；控制连接心跳 **5 s**、等 pong **3 s**（超了判半开）；`hello` 超时 5 s；待配对表 ≤ **10 s**（配不上就丢掉）；重连退避 250 ms 起、上限 5 s；`hostKey` 最短 32 位；顶号关闭码 **4001**。

### 19.5 不做的三件（写明，不含糊）

**连接数上限、端到端加密、多路复用** 都不做。信任边界照实写：**TLS 到中转、中转再连宿主 → 中转看得到全部明文**，它是这台部署里的**可信环节**。

### 19.6 宿主那一层怎么接住一条不是监听来的连接

`server/ws.ts` 用 `@trpc/server/adapters/ws` 的 `getWSConnectionHandler` **建一次处理器**（`applyWSSHandler` 只是 `wss.on("connection")` 的壳）；
本地端口与新增的 `Serving.accept(socket)`（§10 的 `Serve` 那一格）**共用同一个门** —— 冻结的东西只加不改。`accept` 进来的 socket 另入集合才收得掉。
验收：`packages/sdk/test/e2e-relay.test.ts` 两条（一轮真对话；中转 `SIGKILL` → 判 `connection_lost` → 同端口重启 → 同一宿主自己回来 → 同一段会话再跑一轮），进默认套件（要 `packages/relay` 与 `packages/host` 的 `dist` 先 build，根 `pnpm test` 的次序是 `build-relay → build-sdk → build-host → 各包用例`）。

---

## 20. 用户级记忆

一份数据根一份：`pathsFor` 的 `memoryFile`（`<这一代>/memory/memory.md`）。**不是偏好，不进 `settings.json`**（§18.6）。

**注入只发生两处、只给人开的会话**：`Sessions.create` 那一刻（`lineage === null` 才注）与交接换手那一趟（`plugins/handoff/Swap.ts`，排在那条断点之后）。
注入的是一条 `role: "system"`、`hidden`、来源 `{ kind: "system", label: MEMORY_SOURCE_LABEL }` 的消息（`modules/session/memory.ts` 的 `MEMORY_SOURCE_LABEL = "记忆"`）——
那两格是「不许被数进用户说的话」用的（§4.2 的来源三档）。**落库**：此后唤醒 / 重启 / 重开都不再注，改文件只对之后新开的会话生效。

读文件、`MEMORY_MAX_CHARS = 4096` 的截断与那句用法说明都在 `modules/session/memory.ts`；**文件不在不创建**（正文为空，用法说明照给）。
**不注入的两类**：`child` / `one-shot`（判据是形态，不是血缘）。不从会话历史蒸馏。

---

## 附录 A：文风与文案

宗旨只有一条：可读性。下面是它的推论。

### A.1 散文

管所有给人读的文字：文档、注释、界面文案、命令行提示、脚本输出、提交信息、错误句子。

- 写完整句子：主语、动作、对象都在，离开上下文也成立。
- 语气专业：陈述事实与做法，交代完就停。不口语、不拟人、不比喻；不设问、不感叹、不攀谈、不自嘲，也不替读者表态。冷淡同样不算专业——判据是对方看完知道该做什么。
- 一句话一个语境：要么说行为，要么说依据。
- 第三人称陈述，不用「你」「我们」。
- 不用代词指东西：要指会话就写「会话」，要指消息里的内容就写「内容」，要指一次请求就写「这一轮请求」，要指一次发现就写「这一轮发现」——「这一轮」不许单写，必须带上是哪一件事。
- 不用加粗强调：需要强调，说明句子没写清。

### A.2 注释

- 0 行是合法结果。注释密度不是指标，是诊断信号：它高的时候，问题通常在旁边那部分代码的结构里。
- 文档头写用途与概念：为什么存在、什么时候返回、保证什么、从不做什么。不写步骤表。
- 行内注释只写两种：不明显的陷阱与前提；为什么不那么做。
- 不写：复述代码、分节符、加粗标语、文档坐标（会过期）、注释引用注释。
- 判据：删掉这一行，读者会不会做错一个决定？能被改名、改结构或加类型替代的，改代码。

### A.3 三类文本

| 类 | 谁读 | 写什么 |
|---|---|---|
| 用户可见的文案 | 用户 | 按当前语言渲染好的一句成品 |
| 宿主的错误与日志 | 开发者、日志聚合 | 英文 |
| 命令行输出 | 运维 | 英文 |

文案在产生处本地化：字面量外面包一次 `t(...)`，之后一路是 `string`。键就是那句中文原文，不另维护键清单；缺译文时回落成原文并记一条日志，不抛。语言在调用那一刻从配置现读。

### A.4 英文措辞

- 完整句，`Cannot` / `does not`，不用缩写形式；大写开头，句末不加句号。
- 结构固定为 `<事实>: <上下文>`：先说发生了什么，再给判断所需的细节。
- 不写零信息量的词（`failed`、`error`、`boom`）。
- 值用双引号，路径原样；保留 `cause`，不吞原始错误。

### A.5 失败

- 跨 wire：`HostError(code, message, details?)`。码给客户端做分支、给日志分类，不用于匹配文案；句子是按当前语言渲染好的成品；`details` 只在客户端确实据此分支时才进协议。
- 宿主的运行事故（启动、文件、磁盘）：英文 `Error` + `cause`，只进日志。
- 日志不记用户那句话，只记 `code` + `details`。

### A.6 函数拆分

- 只有一个调用点的函数默认内联。例外三种：名字本身承载了调用处要读的信息；语法要求边界（回调、`try`、递归、生成器）；跨文件。
- 边界不自然的信号：提取出来的函数要的参数，是原函数局部变量的大半。
- 读代码的成本是跳转次数，不是行数。

---

## 附录 B：失败码

（原 `TRD.md`，2026-12-10 并入）

一次调用失败时，宿主回给客户端的是「码 + 参数 + 成品句子」。客户端按码分支，不读句子：句子要按消费方
自己的语言渲染，同一个码在命令行与桌面端是两句不同的话。

这张表是协议的一部分，代码里只在两处声明：`packages/sdk/src/link/errors.ts` 的 `HOST_ERROR_CODES`
与 `BOUNDARY_CODES`。出网那一层（`sdk/src/server/trpc.ts`）按它翻译，消费侧
（`sdk/src/server-client/errors.ts`）按它交出 `ClientError.code`。本文件是那两处的文字版，改码表时
两处一起看。

## 一、八个业务码

名字与旧版宿主（`reference/agents@abd92164` 的 `infra/errors.ts` 里那个 `ErrorCode`）逐字相同。已经按
这些名字写分支的客户端在别的进程里跑着，改一个名字，那边静默地换了一条判据，而两边都不会报错。

| 码 | 什么时候是它 | 客户端据此做什么 | `details` 的键 |
|---|---|---|---|
| `not_found` | 点名的那一样东西不存在：会话、消息、代理、定义、端点，或者 MCP 的某一层里没有那一条服务器 | 重读那一段、重开那一段，或者换一个 id | `entity`、`sessionId`、`messageId`、`workspaceId`、`agentId`、`endpointId`、`name`、`layer` |
| `invalid_params` | 交上来的值本身不成立：不是一个思考档位、阈值不是正整数、密钥是空串、不是一个具体版本号 | 改那个字段再发一次 | `entity`、`sessionId`、`field`、`value`、`version`、`level` |
| `conflict` | 有人先动了一步，这一份状态已经不是调用方以为的那一份 | 重读之后再决定 | `entity`、`sessionId`、`cwd` |
| `busy` | 那一段会话正跑着，或者还压着没跑的消息，此刻改不了它的记忆 | 等它停下来，或者先清排队区 | `entity`、`sessionId`、`reason`（`working` / `queued`） |
| `unsupported` | 这个宿主没有那一面：字节通道、定义层、交接服务、升级服务、目录扫描规则，或者那一层 MCP 文件不由宿主写 | 界面上把那条路关掉，或者换一层 | `entity`、`layer`、`path` |
| `config_invalid` | 盘上那份配置读不懂，或者要写的那一份不是完整形状 | 让人去修那个文件，或者别写 | `entity`、`path` |
| `not_available` | 这一版拿不到：磁盘上不是这一版，registry 那边也没有答复说「有」 | 换一个版本再挑 | `version` |
| `unauthorized` | 令牌不对 | 重新取一次令牌 | 不带 |

`details` 里只放客户端真要用来决定下一步的字段。拼句子用的东西留在宿主那一侧的文案里，不进协议。

## 二、四个边界码

这四个不是哪一处 `throw` 出来的，是出网那一层按失败的来源认出来的。它们各自对应一种下一步动作，
混成一个「内部出错」之后，客户端与读日志的人只能对着同一句话猜。

| 码 | 认出来的依据 | 客户端据此做什么 |
|---|---|---|
| `input_invalid` | tRPC 在入参边界上回了 `BAD_REQUEST` | 改客户端或改这一次调用 |
| `output_invalid` | tRPC 在 `.output()` 那一层拒掉了宿主自己的数据 | 修宿主的数据或它声明的契约 |
| `downstream` | 错误来自一次外部回应：core 的 `AgentError`，或者身上挂着数字 `status` | 去看模型端点或 MCP 服务器 |
| `internal` | 以上都不是：宿主自己的代码在跑的时候炸了 | 报一个 bug |

认不出来的失败落到 `internal`，原文（`original`）跟着出网。认不出是哪一类不等于事实没有。

## 二之二、出厂那两条的码（设置那一期之后）

上面那两张表记的是旧版那十二个码；`link/errors.ts` 的 `HOST_ERROR_CODES` 今天是一批 kebab 名的码
（`model-on-catalog-endpoint`、`endpoint-in-use` 这一批），按那一份表读。与出厂那几条相关的两个各一行，
分类都是 `invalid-params`：

| 码 | 什么时候是它 |
|---|---|
| `endpoint-factory-managed` | 要删一条出厂带的端点（它在代码里，库里没有它那一行） |
| `image-model-factory-managed` | 同一条，图片模型：出厂带的那一条不许删（改它一下就是用户的一份，那时才谈得上别的；要回去走 `reset` 那一条（恢复出厂）） |

（文本模型那一条沿用 `model-on-catalog-endpoint`：出厂端点上的模型由代码给事实，增改删都不许。）

**旧口径作废**：`prd/03-legacy.md` 3.4 的「端点只补缺、不覆盖」那一段写着「删掉一个出厂端点，下次启动它会
回来」—— 那一句说的是旧形状（出厂那几条写在同一份 `config.json` 里，删了靠托管同步补回来）。新形状里
出厂那几条住在代码里、库里没有它们那一行，于是**删不掉**（拒，上面那个码），没有「删一次、它回来」这回事。

## 三、线上那一帧

`message` 是成品句子，`data` 里那几格：

| 字段 | 内容 |
|---|---|
| `hostCode` | 上面十二个之一。客户端分支用的是它 |
| `code` | tRPC 自己的那个码（`NOT_FOUND`、`CONFLICT` …）。八个业务码落到七个 tRPC 码上：`busy` 与 `conflict` 都在 `CONFLICT`，`not_available` 与 `not_found` 都在 `NOT_FOUND` |
| `path` | 哪一条 procedure 抛的 |
| `details` | 业务码带的那几格。该码不带 `details` 时整个字段不出现 |
| `original` | 认不出的失败上，原始那句话（压成一行，最多 300 字） |
| `errorName` | 原错误的类名（`TypeError`、`ZodError` …） |
| `issues` | zod 的 issues，`路径: 那句话` 的样子，最多 5 条 |

栈不出网：它说的是宿主的实现，不是「发生了什么」，客户端后面要给用户看的是后者。

## 四、客户端看到的那一格

折这一帧的地方是 `connectHostApi`：一条连接上每一次调用失败，交给调用方的都是 `ClientError`。折在那一层
而不是留给调用方，因为 `HostApi` 上每一条方法都可能失败，每个消费者自己认 `data.hostCode` 的话，命令行与
桌面端各写一遍，口径迟早就不好。

| 字段 | 内容 |
|---|---|
| `code` | 服务端给了认得出的 `hostCode` 就是它；否则是 tRPC 那个码；都不是就是 `connection_lost` |
| `params.reason` | 服务端那一句成品句子 |
| `params.original` | 认不出的失败上的原文，作为一格参数交出去，调用方能写进自己的日志 |
| `details` | `data.details` 原样 |
| `cause` | 折过来之前那个 `TRPCClientError`，原文与栈都在它身上 |

`detail`（单数）是另一回事：那是码认不出时留下来的原件附注，只供排障。

收工时还在飞的请求按 `connection_lost` 结束，不混进业务码：那一次调用没有得到答复，宿主的业务没有对
它表过态。
