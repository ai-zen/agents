# 防御账：哪些地方把一个该报的错瞒成了别的东西

这一册只记一件事：**代码里那些「本来该报错，却拿一个缺省值／空结果／一句 stderr 接着跑」的地方**，一条一行，供问责与逐条删改用。

与另外两册的分工：

- [`PROBLEMS.md`](PROBLEMS.md) 记**认账**：本仓「写错了或者少写了」的地方，清掉的不留正文；
- [`CONTRACT-GAPS.md`](CONTRACT-GAPS.md) 记**差异**：本仓线上契约与旧版之间仍然不一样的地方；
- 这一册记**行为方向**：代码在「该说」与「该报」之间的选择。同一条缺陷可能在这里留一行，在 `PROBLEMS.md` 里没有对应的账 —— 那边问「缺了什么」，这边问「缺了之后它说了什么」。

它不是优化建议。每一行都要能被一个人拿去删：删掉之后那一段要么抛错、要么进通知域，没有第三种去处。

**一个前提写在这里**：这一册是审计的产物，不是判决书。仓主原话是「该报错的地方就应该报错，不要刻意隐瞒错误」；下面每一行都按这句话判，判不了的（取决于产品决定的）收在末尾那一节，不硬判。

---

## 一、判据

**进账（过度防御）**：

1. **兜底代替报错**：必需的东西缺了，拿一个缺省值接着跑（缺模型→猜一台、缺端口→猜一个、缺路径→拼一个、缺配置项→当默认值）。
2. **把失败折成「没有」**：`stat(...).catch(() => null)`、`readdir().catch(() => [])`、`?? null`、`|| ""`、用 `return undefined` 表示「出错了」。
3. **吞掉错**：`catch {}`、`catch` 里只写一行 stderr（用户看不见）、`.catch(() => "")`、`void p.then(ok, () => undefined)`。
4. **双形状兼容**：同一份文件／同一帧数据同时认两种形状、两个名字，其中一种是「怕旧的那种还在」—— 不是协议要求，是怕。
5. **可选被滥用**：本来必需的东西写成 `?:` / `| undefined` / 带缺省值，「没给」与「给了空」在类型上分不开。
6. **猜测式默认**：猜编码、猜时区、猜 mime、猜「用户大概想要」。
7. **重试到底**：重试／退避到最后返回 `undefined` 或空结果，失败被磨成「没什么」。
8. **过宽的 try**：一处 `try` 罩住几十行，里面任何一步出错都变成同一句「操作失败」。
9. **用 `unknown`/`any`/`as` 掩盖真实形状**（尤其为了绕过一个其实能收紧的地方）。
10. **同一件事两端各校验**，而其中一端不是契约要求、只是「防御」。

**不进账（合法的防御，见第三节）**：进程边界上的输入校验；三方与 node 的原话要接住并翻译；观察者隔离（内核事件派发栈）**当且仅当**接住之后有可观测出口；本来就可以没有的可选配置项。

**判一条是否进账的办法只有一个**：能不能填出「瞒住了什么错」那一格。填不出来的不是账，只是丑。

---

## 二、主表

五列：`位置`（文件 + 符号，行号按这一册写作那一刻的工作区数）/ `今天的行为` / `瞒住了什么错` / `该怎么做` / `严重度`。
严重度：**高** = 用户会因此以为成功；**中** = 排查时被误导；**低** = 只是丑。按严重度排序，高的在前。

### 高

| # | 位置 | 今天的行为 | 瞒住了什么错 | 该怎么做 | 严重度 |
|---|---|---|---|---|---|
| 1 | `packages/sdk/src/modules/session/Sessions.ts:845-863` `agentOf` | 配置里没有 `defaultAgent`、或者配的那个 id 在定义表里找不到时，**造一个占位 id**（新生成的 messageId）写进会话行，接着建会话；只在 stderr 说一句 | 这一段会话没有一个可用的助手：它唤醒之后提示词是空的、权限是 `DENY_ALL`。用户看到的是「建好了」，做下去什么都没有 | 抛 `invalid-params` / `agent-missing`：「这一段会话建不了：配置里没有 `defaultAgent`（或者它指向的「X」不在定义表里），先在设置里选一个助手再建」。`session.create` 显式给 `agentId` 的那一条路已经这么报（`modules/models/resolveModel.ts:79-92`），两处对齐 | 高 |
| 2 | `packages/sdk/src/modules/session/Session.ts:440-456` `message-changed` 的 `upsert` catch | 定稿那一拍（工具回执、最终回话、状态）改写库里的消息行失败时，只写一行 stderr | 库里那一行还是改写前的样子（半截正文、`pending` 状态）。重启之后历史长得跟用户在屏幕上看到的不一样，而屏幕上没有任何提示 | 进通知域：码 `ledger-write-failed`，句「这一段有一条消息没写进库：重启之后它会是上一次的样子（会话 {sessionId}，消息 {messageId}）」，永久 | 高 |
| 3 | `packages/sdk/src/modules/session/Session.ts:813-833` `workspaceCwd` | 会话行指着的那条项目行在库里找不到时，退回 `process.cwd()`，只写一行 stderr | 这一段会话的**每一个工具**都在宿主进程自己的当前目录里读盘、写盘。界面上这一段的目录是用户的项目，实际不是 | 在造执行体那一步就抛 `not-found` / `workspace-missing`：「这一段会话挂的项目「{workspaceId}」在库里没有那一行，工具不知道该在哪个目录里干活」，让 `wake` 上抛；不许带着一个别人的目录跑 | 高 |
| 4 | `packages/sdk/src/modules/workspace/mentions.ts:144-148` `listIn(...).catch(() => undefined)` | `@` 那一份清单的后台扫描失败（读盘、权限、遍历中途抛）时把错误整个吞掉，`inFlight` 照旧摘掉 | 客户端此后每一秒问一次都拿到 `{state:"scanning"}`，问到上限之后拿一份**空清单**。用户以为这个项目里没有文件，实际是扫描根本没成 | 把失败存进那一格缓存，下一次 `listMentionFiles` 直接抛 `internal` / `mentions-scan-failed`：「读不完这个项目的文件清单：{reason}；`@` 这一次说不出有哪些文件」。文件开头那段注释写的正是这条判据，实现没有照它做 | 高 |
| 5 | `packages/sdk/src/modules/session/Sessions.ts:1001-1006` `openPeerSession` | 会话建成了、`post` 那一句没投出去（`sent.ok === false`）时只写一行 stderr，回执仍然是 `{ ok: true, sessionId }` | `create_session` 这把工具说「建了并给了它一句话」，后半截没成：那一段会话在等一句永远不会到的话 | 抛（`busy` / `input-paused`，或 `internal` / `peer-prompt-undelivered`）：「会话建出来了（{sessionId}），但这一句没投进去：{reason}」。`post_message` 那条路已经是这么报的 | 高 |

### 中

| # | 位置 | 今天的行为 | 瞒住了什么错 | 该怎么做 | 严重度 |
|---|---|---|---|---|---|
| 6 | `packages/sdk/src/server/HostFile.ts:30-45` `readHostFile` | 发现文件解析不出来、或者形状不对，一律当「没有谁在服务」交 `undefined`（只有 `ENOENT` 才是真的不在） | 盘上那份发现文件是**坏的**。`ensureHost` 据此认为这台机器上没有宿主，于是再拉起一台，两台抢同一个数据根与库 | 分成两档：不在 → `undefined`；坏了 → 抛 `internal` / `hostfile-unreadable`（「「{path}」读不出来：它不是一份发现文件；删掉它再启动一次」）。顺带一句通知域，因为拉起第二台这件事发生过就收不回去了 | 中 |
| 7 | `packages/sdk/src/host/versionPin.ts:24-43` `readVersionPin` | pin 文件解析不出来、形状不对 → 当「没有 pin」，一句都不说 | 那一次升级（用户点的「换到 X 版」）静默失效：启动方式读不到 pin，照旧起本地那一份 | 进通知域：码 `version-pin-unreadable`，句「「{path}」读不出来，这一次升级没有生效；再点一次换版本」 | 中 |
| 8 | `packages/sdk/src/host/lifecycle.ts:249-264`（已删） `registryHasVersion` | `fetch` 失败（网不通、DNS、代理）与 404 一样都折成 `false` | 上层的 `upgrade` 于是报「registry 上没有它，磁盘上也不是这一版」—— 用户去核版本号，而那一步其实连不上网 | 交回三态（`has` / `absent` / `unreachable`）：`unreachable` 抛 `internal` / `registry-unreachable`（「升不了「{version}」：连不上 registry（{reason}），过一会儿再试」） | 中 |
| 9 | `packages/sdk/src/modules/models/resolveModel.ts:270-290` `paramsOf` | 会话行上的思考档不在内核那张封闭表里时跳过这一格、只写 stderr | 界面按行上那一格画「max」，而这一次请求没有带 reasoningLevel。用户以为自己在用那个档 | 进通知域：码 `thinking-level-dropped`，句「这一段会话的思考档「{level}」内核不认（它只认 {list}），这一次请求没有带它」。写行那一半（`Sessions.checkedLevel`）已经严格拒了，读回来这一半也要有出口 | 中 |
| 10 | `packages/sdk/src/modules/models/resolveModel.ts:325-345` `defaultsOf` / `ignoredParam` | 模型那一行的 `defaultParams` 里表外的键、类型不对的值一律跳过，只写 stderr | 「我明明配了 `temperature`，为什么没生效」在界面上查不出来 | 进通知域：码 `param-ignored`，逐格点名是哪一条模型的哪一格、写了什么、内核认哪几格 | 中 |
| 11 | `packages/sdk/src/modules/config/Config.ts:475-482` `model()`（配合 `modules/models/resolveModel.ts:152-158` 那句「或者」） | 「配置里没有这条模型」与「这条模型挂的端点没有 `baseUrl`」都交 `undefined`，句子用「或者」盖住两件事 | 用户看到「配置里没有 id 为「X」的模型，或者它所在的端点没有 baseUrl」，得自己猜该去补模型还是补端点 | 分成两个码：`model-missing`（没有那一条）与 `endpoint-incomplete`（「模型「{modelId}」挂在端点「{endpointId}」上，而那个端点没有 baseUrl」） | 中 |
| 12 | `packages/sdk/src/modules/config/Config.ts:527-546, 585-600, 601-613, 626-634, 641-647` `visibilityOf` / `endpointHeadersOf` / `endpointSessionHeaderOf` / `defaultParamsOf` / `strategyOf` | 配置里某一格写坏了（值的类型不对、认不出的名字）→ 当没写，只写 stderr | 「配了却不生效」这一整类问题在界面上没有任何痕迹；`strategyOf` 还多一级「出厂值也写坏了就落到取值表第一档」的二次兜底 | 收成一类：进通知域，码 `config-cell-ignored`，逐格点名；`strategyOf` 第三级兜底改成抛（出厂值是构建期常量，写坏了是这一版构建的错，不该在运行期猜） | 中 |
| 13 | `packages/sdk/src/modules/config/bootstrap.ts:283-292` `seedDefinition` 的 `readdir(dir).catch(() => [])` | 定义目录读不出来（权限、坏挂载）→ 当空目录 → 往用户目录里写一条出厂定义 | 「这个目录读不了」被读成「这个目录里什么都没有」，用户自己整理过的定义目录会被塞进一条出厂助手 | 这处不许 catch：`ENOENT` 单独认（首启正常），其余上抛 `internal` / `data-root-unreadable`（「读不了「{dir}」这个目录：{reason}」），启动那一步就报 | 中 |
| 14 | `packages/sdk/src/modules/definition/Definitions.ts:322-340` `readOne` | 一份定义读不出来 / 不是 JSON 对象 / 自称 id 与文件名不一致 → 记一句 warn、跳过 | 用户的助手从 `agents/list` 里消失了，只在 stderr 有一句话。`diagnostics` 那份 `Rejection` 里也没有它 | 进通知域：码 `agent-definition-unreadable`，逐份点名「agents/{id}.json 读不出来：{reason}」；同时在 `diagnostics` 里落一条，别让「少了一条」只能从进程日志里查 | 中 |
| 15 | `packages/sdk/src/plugins/mcp/discover.ts:96-125` 五个层的 `mcp.json` 读法 | 某一层读不出来 / 解析不了 / 不是对象 → warn 一句，那一层「贡献零个服务器」 | 项目里那份 `.mcp.json` 坏了，这一层的服务器与它们的工具全都不在清单里，界面上只是「少了几个工具」 | 进通知域：码 `mcp-layer-unreadable`，点名是哪一层的哪一个文件；`~/.claude.json` 那种用户层也一样点名 | 中 |
| 16 | `packages/sdk/src/plugins/mcp/McpConnections.ts:344-358` `connectAll` | 一台服务器连不上 → `warn` 一句、跳过那一台 | 这一次发现里少了那一台的全部工具。用户看到的是「工具就是这几个」，不知道有一个来源整个没连上 | 进通知域：码 `mcp-server-skipped`，句「MCP 服务器「{id}」没连上：{reason}；它那几个工具这一次不在清单里」 | 中 |
| 17 | `packages/sdk/src/plugins/mcp/McpConnections.ts:454, 470, 497` 清单三问（tools / resources / skills） | 问不到 → 各 `warn` 一句，那一类条目为空 | 「连上了、它没有工具」与「连上了、问清单被它拒了」在界面上分不开 | 同上一条：进通知域，点名是哪一台、哪一类清单被拒、为什么 | 中 |
| 18 | `packages/sdk/src/plugins/mcp/McpConnections.ts:249-261` `taskBridgeOf` | 建任务桥失败 → `undefined` + warn | 这台服务器上本来声明了 `taskSupport` 的工具，悄悄按「不支持任务」跑 | 进通知域：码 `mcp-task-unsupported`，句「「{server}」这一次接不了任务（{reason}）；这几个工具按同步调用跑」 | 中 |
| 19 | `packages/sdk/src/modules/workspace/Workspace.ts:52-58`、`modules/workspace/Assembly.ts:136-146`、`modules/workspace/reload.ts:283-291`、`modules/session/oneShot.ts:205-213` | 一个来源 `discover()` / `candidates()` 抛错 → 跳过它，只写 stderr | 这一段会话少了那一整个来源（技能、用户工具、MCP）的能力，而 `diagnostics` 那份 `Rejection` 里一条都没有 —— 「我放的技能为什么看不见」查不到答案 | 把失败折成 `Rejection`（`why` 加一格是契约变更，先按通知域一条 `source-skipped`：码 + 「来源「{id}」这一次没装上：{reason}」）；四处同一个出口，别各写各的 | 中 |
| 20 | `packages/sdk/src/plugins/skills/discover.ts:85-93` `skillDirsIn` | 技能目录 `readdir` 失败 → `[]` | 技能目录读不出来（权限、坏链接）被读成「这一层没有技能」 | 只 `ENOENT` 才是空；其余上抛，或者进通知域（码 `skills-unreadable`，点名是哪个根） | 中 |
| 21 | `packages/sdk/src/plugins/skills/discover.ts:101-108` `readSkill` | `SKILL.md` 读不出来 → `undefined`，**连 warn 都没有**（同文件 `:110-116` 的校验失败反而每格记一句） | 目录在那儿、技能不在：用户「我明明建了这个技能」 | 与校验失败同一条出口：warn 至少点名那个目录与原因；更好的去处是通知域（码 `skill-unreadable`） | 中 |
| 22 | `packages/sdk/src/plugins/user-tools/discover.ts:97-105` `toolFilesIn`、`:144-146` `loadToolFile` | 工具目录 `readdir` 失败 → `[]`；单个文件加载失败 → warn + `undefined` | 用户自己写的工具整批／单个消失，界面上是一份「少了几个」的清单 | 目录那一处只认 `ENOENT`，其余上抛；文件那一处已经有 warn，改成通知域（码 `user-tool-failed`，点名是哪个文件） | 中 |
| 23 | `packages/sdk/src/modules/session/Sessions.ts:517-535` `announceToWatchers` | 看整张表的听众抛错 → 只写 stderr | 列表页此后与库不一致（那一段的名字／模型／置顶停在上一拍），没人知道 | 内核那一档有 `observer-failed`（`core/Agent.ts:666-676`），这一档没有：走同一条出口（`events.emit` 一条 + 通知域），不是 stderr | 中 |
| 24 | `packages/sdk/src/modules/definition/reload.ts:90-102` `announce` | `definitions.changed` 的订阅者抛错 → 只写 stderr | 同一个毛病：这件事报给谁、谁没收到，只有进程日志知道 | 同 23：一个 `observer-threw` 之类的事件 + 通知域 | 中 |
| 25 | `packages/sdk/src/modules/session/Sessions.ts:349-362` `liveIfAssembled` | 装配失败（活物那个 promise 已经 reject）→ 交 `undefined` + 一行 stderr | `setModel` / `applyInterruptStrategies` 照旧回成功：行改了、活物没换上，调用方以为生效了 | `setModel` 那一格抛 `internal` / `session-not-assembled`（「这一段会话没装起来（{reason}）；行已经改了，下一次唤醒按新模型起」）；`applyInterruptStrategies` 那一条是「走过整张表」的，可以留跳过，但要把它折进回执的计数里说明 | 中 |
| 26 | `packages/sdk/src/modules/session/Sessions.ts:1592-1619` `reportAnswer` | 下级会话的回答投不出去（`sent.ok === false`）或投递本身抛错 → stderr | 父会话永远等不到那个子任务的结论，而子会话那边看起来一切正常 | 进通知域：码 `peer-answer-undelivered`，句「会话「{child}」的回答没送到「{owner}」：{reason}」 | 中 |
| 27 | `packages/sdk/src/modules/session/Session.ts:355-370` `inbox-taken` 的销账 catch | 取件之后删库里那几行排队账失败 → stderr | 库里那几行还是「没被取走」的样子：下一次装载把它们放回队列，同一句话再跑一遍（副作用、钱、写盘都再来一次） | 进通知域：码 `inbox-drop-failed`，句「这一段有 {n} 条已经取走的排队账没销掉：重启之后它们可能再跑一遍」 | 中 |
| 28 | `packages/sdk/src/modules/session/Session.ts:465-480` `message-removed` 的删行 catch | 删库失败 → stderr + 返回（这一片也不发） | 记忆、库、界面三处此后对不上；这一段下一次装载会把一条已经作废的工具结果装回来 | 进通知域：码 `ledger-delete-failed`；这一片仍然不该发（注释里那一句是对的），但「库里多一行」得有人说出来 | 中 |
| 29 | `packages/sdk/src/modules/session/title.ts:52-66` `autoTitle` | 起名没成（`outcome.why` 那两档）或抛错 → 只写 stderr | 一次起名没成，名字还是旧的；用户不知道「自动起名」这一格到底跑没跑 | `retitle` 已经把两档折进 `TitleOutcome` —— 后台这一层不该再把它压成 stderr：进通知域（码 `title-failed`），或者由调用方读 `outcome` | 中 |
| 30 | `packages/sdk/src/acp/agent.ts:168-177` `versionsOfHost` | 问 `host.initialize` 失败（查询抛、出参解析不过）→ 答 `{host, sdk:"unknown", core:"unknown"}` | 「这个宿主答不了初始化」与「这个宿主没报这两格」被合成同一个答复；老宿主那一档是正常的，连接断／宿主换手那一档不是 | 分成两档：出参解析不过（老宿主）→ `unknown`；查询本身抛 → 原样上抛，让 `initialize` 这一条失败（对端要的是「这个宿主答不了」） | 中 |
| 31 | `packages/sdk/src/acp/agent.ts:485-493` `forward` | `client.notify` 失败 → stderr | 这一片更新对端永远收不到，而这一条流还挂着；对端看到的是「这一段不再更新了」，没有任何原因 | 收场这一条流（同 `streamEnded` 那条路）＋把原因说出来（`state_update` 或一帧失败），不是 stderr | 中 |
| 32 | `packages/sdk/src/acp/agent.ts:352-360` `cancel` | `session.cancel` 失败 → stderr；`cancel` 是通知，协议上没有回执 | 用户按了停，模型还在跑，而对端一个字节都收不到 | 通知域（`_notice` 一条 + `state_update`）：「这一次停没生效：{reason}」。协议没有回执不等于没有出口 | 中 |
| 33 | `packages/sdk/src/acp/failures.ts:44-51` `failureOfCategory`（+ `acp/agent.ts:542-549`） | 分类不在表里（宿主版本比这一侧新，或者根本没分类）→ `-32603` | 宿主说了一个这一版没有的分类，对端收到的是「宿主自己炸了」 | 码只能是最近的 `-32603`，但要把原名带出去（`data.hostCategory`），并让它落一行日志；这一档属于「折码不可避免，信息不该丢」 | 中 |
| 34 | `packages/sdk/src/server-client/hostLink.ts:181-190` `startRedial` | 判死之后那次重新发现失败（读盘、拉起、收旧）→ `log(...)`，而 `log` 的缺省是一句都不落的空函数 | 宿主没了、重新发现也没成：这条链此后每一次调用只表现为 `connection_lost`，界面上没有「重新发现失败」这件事 | 进通知域：码 `host-redial-failed`（「数据根「{root}」上找不到也起不来宿主：{reason}；这条链停在旧地址上重连」）。**注意**：这一份文件此刻正被另一条会话改，行号按写作那一刻 | 中 |
| 35 | `packages/sdk/src/modules/models/MessagesModel.ts:626-644` `parseArguments` | 工具参数串解析不出来 → 给一个**空对象**，那一条调用照旧发出去 | 历史里那一条调用带的是半截 JSON；模型/端点看到的是「这个工具被无参调用」 | 折成一次明确的失败（`stream-failed`）太重；把解析失败作为一格交出去（`{ "__unparsed": "…" }` 或工具的 `parseError` 那一格），让模型看见「参数坏了」而不是「没给参数」 | 中 |
| 36 | `packages/sdk/src/builtin/searchBase.ts:11-16`（已删） `checkBaseDirectory` | `stat` 的任何失败都折成「Path does not exist」 | `EACCES`、`ELOOP`、坏挂载全都被说成「路径不存在」，模型据此得出「这些文件不存在」的结论并去别处找 | 只 `ENOENT` 才是「不存在」；其余把原话接上：「读不了这个目录：{reason}」 | 中 |
| 37 | `packages/sdk/src/plugins/builtin-tools/ViewImageTool.ts:69-72` | `stat` 失败 → 「Local image not found」 | 同上：权限／坏链接被说成「没有这个文件」 | 同 36 | 中 |

### 低

| # | 位置 | 今天的行为 | 瞒住了什么错 | 该怎么做 | 严重度 |
|---|---|---|---|---|---|
| 38 | `packages/sdk/src/modules/asset/Assets.ts` 的 `uploadOne()`（配 `modules/asset/filesApi.ts` 的 `uploadFile()`） | 上传失败（端点 4xx/5xx、连不上、读不出 `file id`）→ `app.log.warn` 一行 + 那两格不写，出网退回 base64 | **它不是把小错瞒成成功** —— 那一张图照旧发得出去（内联），而「这一份没省下来」有那一行日志（点名素材、端点、状态码） | **不算过度防御**（见下面那一段注）。留：上传是省请求体的优化，优化失败不该变成用户可见的错误（支持 Files API 的端点同样收 base64）；失败只记一行、不重试、不报错 | 低 |
| 39 | `packages/sdk/src/builtin/ExistTool.ts:26-31`（已删） | `access()` 失败 → `"false"` | 路径存在但某一层没有搜索权限时，答「不存在」 | 只 `ENOENT` 答 `false`，其余把原因说出来（这一格是工具的答案，不是异常） | 低 |
| 40 | `packages/sdk/src/builtin/DownloadFileTool.ts:59`（已删） | `stat(outputPath)` 失败 → 当成「给的是一个文件路径」 | 目标其实是个目录但没有权限看，于是往里写一个同名文件时失败在别的地方 | 只 `ENOENT` 才当文件路径，其余报「看不了这个路径：{reason}」 | 低 |
| 41 | `packages/sdk/src/plugins/skills/LoadSkillTool.ts:100-111` `fileList` | 列目录失败 → 交空串 | 技能说明里少了一份「目录里有什么」的清单；正文还在，所以只是帮忙那一格缺了 | 可以留（注释里那条判据成立），但把失败写进返回的正文一句：「目录列不出来」 | 低 |
| 42 | `packages/sdk/src/modules/asset/probe.ts:14-29` | 解析图片尺寸失败 → `undefined`（行上没有那两格） | mime 由调用方给，尺寸只是「有就有」—— 这一格确实不是错 | 留（见第三节），只是别把「字节不够」与「格式认不出」当同一件事 | 低 |
| 43 | `packages/sdk/src/plugins/handoff/Document.ts:747`、`Swap.ts:314` | `unlink(...).catch(() => undefined)` | 半截 .md 没删掉：盘上多一份不该在的文件 | 可以留（清残骸是尽力而为），但失败该有一行 warn，并说明「{path} 没删掉」 | 低 |
| 44 | `packages/sdk/src/plugins/handoff/Document.ts:806-814` `startDocument` 的 `runDocument(...).catch` | `runDocument` 收口那几步（开闸、出交接态、投「接着干」）失败 → stderr | 这一趟的正文失败与取消在 `runDocument` 内部已经各推一条通知（`:944-961`），只有收口那几步漏在 stderr 里 | 收口那几步各自接住并进通知域；这一层只留「这一趟的收尾没做完」一条 | 低 |
| 45 | `packages/sdk/src/plugins/handoff/Document.ts:1116-1130` `pushResumeInstruction` | 投「接着干」那一句失败 → stderr | 记忆已经换了，新记忆的第一句没投进去：这一段此后不知道自己为什么在干活 | 进通知域（码 `handoff-resume-undelivered`）；注释里说「不算这一趟失败」是对的，不算失败不等于不说 | 低 |
| 46 | `packages/sdk/src/acp/agent.ts:502-514` `translated` | 折算失手 → 把手上那一帧原样发出去 + stderr | 对端收到的是一帧不是 ACP 形状的东西 | 帧本身坏不在这里抛（注释里那条判据成立），但「折算认漏了一档」该让这一层的错自己显形（通知/日志通道），而不是混在「原样发出」里 | 低 |
| 47 | `packages/sdk/src/store/SqliteStore.ts:207-215` `hasBytes` | `statSync` 失败 → `false`（= 这一份库「没有内容」） | 一份有内容的库在 `stat` 失败时被当成空的，走到 `removeDatabaseFiles` 那一支 | 只 `ENOENT` 才是空；其余上抛（这一处决定的是一份库删不删） | 低 |
| 48 | `packages/sdk/src/modules/session/updates.ts:810-828` `endingFrame` | 读库失败 → 这一片不发 + stderr | 客户端拿不到收口那一帧 `_session`，此后按旧快照显示这一段 | 注释里说「抛出去会把一次正常收口变成失败」是对的；换个做法：这一片用「没有活物那一份」（`alive:false`）照发，失败另走通知 | 低 |

> 第 38 条（上传失败只记一行、退回 base64）：`65ed6493` 曾随 Files API 那一路一起作废（那一趟按
> `TRD.md §7` 不做）；**2026-12-15 按需求恢复**（`ebf90696` 补回写入端 —— 上传落在产生 assetId 那
> 一步，`capabilities.filesApi` 那一格与 `modules/asset/filesApi.ts` 一起回来；与 `§7` 那句的冲突记在
> `CONFORMANCE.md` 第五节之二第 12 条），编号填回原来那个空号。**判词：它不算过度防御** —— 过度
> 防御是把不该容的容了，而这一处容下来的是「一次省请求体的优化没成」：那一张图照旧发得出去
> （支持 Files API 的端点同样收 base64），失败不该变成用户可见的错误；而「这一份没省下来」不是
> 静静吞掉的 —— `app.log.warn` 那一行点名了哪一份素材、哪台端点、端点回了什么（含状态码）。
>
> 第 26 条（`reportAnswer` 投不出去只写 stderr）：今日（2026-12-15）随「上行自动汇报」整条链被当成
> 我们自己发明的机制作废过一次（`a610df0a`），**同日按需求恢复并填回原来那个空号** —— 旧版真跑过
> （`reference/agents/packages/sdk/src/runtime/AgentRuntime.ts:453`，入口是同文件 `:290` 的 `idle` 那一拍），
> 按 `dev-docs/prd/00-frame.md` 硬规矩 1「代码里真跑也算旧需求的出处」是存量行为（与第 38 条同一处置）。
> 行号跟到今天的树（`Sessions.reportAnswer`，代码在 `Sessions.ts:1592-1619`），判词不变：投不出去仍然
> 只落 stderr、没有出口；而「上级不在是唯一允许丢一条回答的情形」是旧版就有的边界，**不因此改成抛**。
> 与这一条冲突的那两句（`TRD.md` §5.2-4 末句与 `prd/06-peer.md:17` 的「血缘只用于展示」）记在
> `CONFORMANCE.md` 第五节之二第 15 条，要仓主裁。

---

## 三、不是账：合法的防御

这几类在仓里长得像账，逐条写明为什么不算。

1. **过程边界上的 schema 解析**：`packages/sdk/src/link/Procedures.ts` 那一张表与 `server/trpc.ts` 的 `.input()` / `.output()`、`acp/agent.ts` 里每一处 `coreProcedures[...].output.parse(...)`。入参出参按过程表校验是**契约本身**，不是防御 —— 它报的是 `invalid-params`，走的是线上失败那一套。
2. **三方与 node 的原话**：`ensureHost.ts:236-253` `kill()` 里那两个 `catch {}`（组已经不在了）、`hostClient.ts:560-575` `connected()` 里 `state.error` 的接住与 `describe`、`errors.ts:128-146` `fromFrame` 把不认识的码原样交出去。这些是「接住并翻译成我们的句子」，不是吞。
3. **观察者隔离**：`packages/core/src/Agent.ts:666-676` 的 `on()` 与 `:756-772` 的 `dispatchHook`。订阅者／插件抛错会打断内核的派发栈，**必须**接住 —— 而且这两处都接住之后走了可观测出口（`observer-failed` 事件、`failed` 事件、可拒钩子按拒绝处理）。这是这一册唯一明确认可的「catch 之后不抛」。
4. **本来就可以没有的可选配置项**：`language`（语言标签）、`autoTitle`、`maxToolOutput`、两条交接阈值线、`session.create` 的 `agentId?`、`session.pin` 的 `pinned?`（不传就是翻转）、`session.gates` 的两格（不传那一道闸不动）。它们是**patch 语义或两态可推**，不是「怕旧的那种还在」。
5. **旧客户端的形状兼容**：`session.setModel` 同时收 `thinkingLevel` 与 `level`（`modules/session/procedures.ts:190-200`）、入参 id 那几格用裸 `z.string()` 而不是 `min(1)`（同文件 `:126-136` 那段注释）。这是**线上契约**（旧版客户端还这么发），不是防御；反过来把它收紧一次会把旧版能发的东西拒在边界上。
6. **`writtenBytes(...).catch(() => undefined)`**（调用点 `handoff/Document.ts:579`，判据本体 `:745-755`）：那一格 catch 之后的结论是「以盘为准」，并且立刻分三条路给出结果（`notWrittenError` 上抛 / `noteDisagreement` 记一次不一致 / 认定写成了）。它不是把失败折成没有，它是**判据本身**。
7. **`ensureHost` 的 `--port 0`**（`ensureHost.ts:167-171`）：端口不是用户在这里做的决定，读地址只认发现文件。这是「不猜」的正面样本 —— 同一条线上任何一个「猜一个端口」都会是账，这里没有。
8. **判死／重连放弃时给的是说得清的错**：`hostClient.ts` 断满 `HOST_GONE_AFTER_MS` 交 `HostGoneError`（带 url 与 `waitedMs`），`hostLink.ts` 第一次连不上让 `dialOnce` 上抛，`ensureHost` 两次都起不来抛带日志路径的句子。**没有一处返回 `undefined`**。这是这一册的对照组。
9. **`Forms.forget` 里那一次 `settle?.(undefined)`**（`modules/form/registry.ts:157-165`，一张表就一个等待者）：调用它的是「这一段会话被删掉了」那一处，等答复的那一方已经没有可报的对象（旧版同一句）。产品上这是「这一段没了」而不是「这一次没答」。
10. **`.catch(() => undefined)` 出现在 `liveSessionOf` / `liveOf` 这一类「收口不许抛」的地方**（`handoff/Document.ts:1157`、`Swap.ts:321`）：它们要的是「这一段此刻有没有活物」，而「装不起来」与「没有」在这两件事上确实是同一件事 —— 并且失败的那一次已经被 `wake()` 那个 `catch` 报给调用方了。

---

## 四、一条规矩

**新增代码里出现「兜底」时，先在注释里回答一句「缺的是什么、为什么允许它缺」。答不出来就是错。**

要写清的五件事，一句话一条：

1. 缺的那一样东西**叫什么**（模型 id、端口、路径、配置项、来源名）；
2. 它**为什么可以缺**（首启正常 / 可选来源 / 旧客户端契约 / 三方没给）；
3. 缺了之后**谁**（用户、客户端、模型、下一次启动）会看到什么；
4. 那个「谁」看到的**是不是真话** —— 不是真话就别兜底，抛或者进通知域；
5. 有没有**出口**：抛（分类 + 业务码 + 一句中文成品句）或者通知域（码 + 永久／有时限）。**只落 stderr 不算出口**：stderr 是给开终端跑它的人看的，用户在编辑器里看不到。

---

## 附：这一册怎么扫出来的（现场）

- 写作那一刻：`v4.5`，`HEAD` = `399a1188`；工作区里 `packages/sdk/src/server-client/*` 与 `acp/*` **正被另一条会话改**（`git status` 里八个文件），这几处的行号按写作那一刻的工作区数，符号对得上、行号会漂。其余文件与 `HEAD` 一致。
- 规模：`packages/sdk/src` 三万四千余行、`packages/core/src` 三千七、`packages/host/src` 五十六。
- 三套尺子与 `pnpm -r build` / `pnpm test` **一趟都没跑**：树在动，跑了也是假红假绿。核事实只靠读代码与 `grep`。
- 没有改任何代码，也没有改别的文档（只新建本文件，并在 `dev-docs/LEDGER.md` 的索引里加一行）。
