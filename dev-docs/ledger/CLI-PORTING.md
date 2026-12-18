# 客户端适配工作账：`cli` 仓接本仓宿主

> **2026-12-18：subagent-as-tool 已从项目里摘掉**（`agents` `fd936b1a`、`cli` `51295f7`）—— 本文里点到
> `subagent` / `sub-agents` / 子代理工具 / `subagents` 那一维权限的条目**均已随之作废**，不再逐条回改；
> 委派只剩一条路：`create_session` 开出来的**子会话**（会话行上的 `lineage`）。

这一册记一件事：`CONTRACT-GAPS.md` 里那 49 条差异与附表 15 行，逐条落在 `reference/cli@1b45505` 的哪一处代码，那一处今天是怎么写的，接上本仓之后会怎样，以及按什么次序动。

比对的两侧是固定的：本仓 `HEAD`（2026-12-13，`df8adb88`）与 `reference/cli@1b45505`。客户端位置写的是文件与行号；行号是那一刻的读数，客户端改过之后按名字找比按行号找稳。本仓 `session/` 那一支当天一直在动（`session.watch` 与工具结果落库都是这一轮加的），所以第一列只写「那一册的节 + 那一行的话」，不写 `CONTRACT-GAPS` 的行号 —— 那一册加一行，行号就整体漂一次。

判定三档，只有这三种：

- 必改：不改就跑不起来，或者跑起来之后行为错。
- 可延后：跑得起来，缺的是功能。
- 不用改：那一处客户端今天本来就没用到，或者现在的线上形状正好是它读的那一份。

主表 64 行（`CONTRACT-GAPS` 主表 49 行加附表 15 行），第一列是那一册里的节与一句话。批次一列写 `批 A` 至 `批 E`，`不用改` 的行不排批次。

## 主表

| `CONTRACT-GAPS` | 客户端位置（`reference/cli`） | 判定 | 症状或收益 | 批次 |
|---|---|---|---|---|
| §一 八个 snake_case 码换成七类分类加业务码两格（外层三格跟分类走） | `src/failure.ts:84-102`（`frameOf` 先读 `data.hostCode`，读不到再读 `data.code`）；`src/failure.ts:58-72`（`/error` 那一屏）；`src/i18n/zh.ts:153`（「分类：{code}」） | 可延后 | 句子照旧能上屏（宿主给的是成品句）。`hostCategory` 一处都没读，七档分派没有落点；`/error` 把业务码印在「分类：」后面。现在 `data.code` 是 tRPC 的码名，若要按它判「有没有这一段」，读 `data.hostCategory` 或那一格 | 批 E |
| §一 `conflict` 落进 `invalid-params` 加业务码 | `src/failure.ts:74-82`（只把码印在句子开头，不按码分支） | 不用改 | 客户端今天没有一处按冲突处置分支 | — |
| §一 `config_invalid` 落进 `invalid-params` 加四个业务码 | `src/failure.ts:84-102` | 不用改 | 同一处，客户端只印句子 | — |
| §一 `not_available` 换成 `not-found` 加 `version-not-available` | `src/commands/handlers.ts:951-999`（升级那一趟只读 npm tags 与宿主版本，失败就印句子） | 不用改 | 「换一个版本再挑」那一句由宿主给出，客户端不按码分 | — |
| §一 `data.code` 现在是 tRPC 的码名，`data.httpStatus` 跟分类走 | `src/failure.ts:90-92` | 不用改 | 读的顺序是 `hostCode` 优先，`data.code` 只当退路；没有一处拿它分支。按码分支的地方今天要读 `hostCategory`（那一格是新的，见上一行） | — |
| §二 `session.list` / `notice.list` 出参从数组变对象 | `src/commands/handlers.ts:139-155`、`:170-175`、`:190-200`、`:238-247`、`:352`、`:1172`；`src/tui/screens/use-wizard-host.ts:66-69`；`src/pending-notices.ts:11-14`；`src/tui/screens/chat.tsx:633-660` | 必改 | `sessions.map is not a function`；通知面板的「清空全部 N 条」印出 `undefined`，清空那一趟按 `all.length` 判，一处都不成立 | 批 B |
| §二 `state` 的第三格从 `queued` 改叫 `pending` | `src/session/types.ts:41`；`src/commands/handlers.ts:293`；`src/tui/components.tsx:174-179` | 可延后 | 状态栏与会话列表里「待取」那一档不再出现，另外两档照旧。条数那一格是另一件事（见「排队条目」那一行） | 批 B |
| §二 图片块：`image_url` 加 `__asset_id` 换成 `image` 加 `assetId`（线上不再收窄） | `src/user-content.ts:11-30`（发出去的那一段）、`:13`；`src/tui/screens/message-images.ts:5-20`、`:41-46`、`:71-88`；`src/tui/screens/messages-view.ts:20-32`；`src/tui/chat-history.ts:5`、`:31-41`；`src/session.ts:847-857`（`assetIdsOfContent`，撤回回填也读这个键）；`src/commands/handlers.ts:110-124`；`src/stdio.ts:58-62`；`src/server-client/mirror.ts:235-247` | 必改 | 发出去的图是一段 `image_url` 且 `url` 是空串（宿主原样收下，模型拿到一张空图）；历史里的图印成 `[Image: ]`，取不回字节，`/open` 找不到可打开的那一张；撤回之后回填输入框时图片 id 也取不到 | 批 B |
| §二 一条全局流换成按会话的一条流（14 个变体） | `src/connection.ts:60-110`（每个 sessionId 一份镜像、一条全局订阅）；`src/server-client/mirror.ts:112-153`（分派表）；`src/session.ts:440-490`；`src/sessions-registry.ts:92-95` | 必改 | 订阅 `events` 收到 `procedure-missing`，一个字节都到不了；`src/session.ts:492-505` 把它当断线，连报五次「重连仍未成功」。今天表上是 14 个变体（`updates.ts:150-404`） | 批 C |
| §二 `session.push` 不收 `messageId` | `src/session.ts:277-284`、`:837-840`；`src/stdio.ts:198-204` | 可延后 | 投递照旧成立（多出来的那一格被 schema 丢掉）；客户端给的 id 不再进库，幂等键也没用上，重投会多出一条 | 批 D |
| §二 `session.autoTitle` 换成 `session.retitle` | `src/commands/handlers.ts:529-534` | 必改 | `/title` 收到 `procedure-missing`；即使改名，回执里也不再带会话行，「起成了没有」那一支要按 `{ name }` 与 `{ name: null, why }` 重写 | 批 E |
| §二 排队条目：`id` 改名 `messageId`、时间是毫秒、正文与内核三态来源都在 | `src/server-client/mirror.ts:221-236`（`inboxItemOf`）、`:238-247`（`previewOf`）；`src/session/types.ts:43-50`；`src/session.ts:236-241`；`src/commands/handlers.ts:295`；`src/sessions-registry.ts:167` | 可延后 | 条数回来了（上一版每一条都因为「没有正文」被丢掉，恒为 0）。还差两处小事：`previewOf` 只认 `image_url`，本机素材图会印成 `[文件]`；`InboxItem.createdAt` 的类型是 ISO 串，线上现在是毫秒数（界面上不显示它） | 批 C |
| §二 交接态与撤回换成两个带下划线的变体，撤回按跨度 | `src/session.ts:478-480`；`src/server-client/mirror.ts:124-126`（按单条摘）、`:146-148` | 必改 | 交接期间界面不进入交接态（输入不锁、阶段行不换）；交接收口后不重拉历史，换过的记忆在界面上还是旧那几行；跨度撤回只摘了头一条，剩下的要等下一次重拉才消失 | 批 C |
| §二 `search.*` 回裸数组而 `session.list` 回对象 | 客户端没有 `search.*` 调用点 | 不用改 | 两套写法并存与客户端无关 | — |
| §二 `session.history` 有活物读内存、没活物读库（两条路条数可以不同） | `src/session.ts` 的 `resync`/`scheduleCatchUp`（重开会话时整格换掉 `messages`） | 不用改 | 客户端从不数条数、也不用 `after`；关掉再打开少几行（工具结果那几条）是宿主侧那一笔账，见「已知缺口」第十二条 | — |
| §二 `agent_message` 同一条消息一轮里会来多帧 | `src/server-client/mirror.ts:120-123`（`putMessage`：按 id 整份替换） | 不用改 | 它今天的读法正好是唯一正确的那个（按 `id` 覆盖）；要改成「按到达次序追加」才是错的 | — |
| §二 交接态挪到会话视图顶格 `handingOff` | `src/server-client/mirror.ts:12-22`（`SessionOpenView.live`）、`:99-110`（`applyOpen`） | 必改 | 按 `view.live?.handingOff` 读，新形状没有 `live` 这一层，于是恒为 `false`：交接期间输入不禁用，发出去的话被吞 | 批 B |
| §三 停机与杀死那一格开关挪到 `kill({ keepQueue })` | `src/session.ts:421-426`（清队列）；`src/commands/handlers.ts:1160`（关） | 不用改 | 那一册写明不用适配：`session.close` 的语义没变，客户端看不到这一格 | — |
| §五 七条 `runtime.agent.*` 换成 `session.*` 七条 | `src/session.ts:251-298`（投递）、`:300-303`（叫醒）、`:305-317`（两道闸）、`:329-333`（中断）、`:421-426`（清队列）；`src/stdio.ts:197-204`；`src/commands/handlers.ts:1160` | 必改 | 六处调用全部 `procedure-missing`：说出去的话进不了宿主，中断按不下去，关也关不掉。界面按钮面最集中的一块 | 批 D |
| §五 换模型与换档位合成 `session.setModel` | `src/session.ts:347-359`、`:373-380`；调用点 `src/commands/handlers.ts:737`、`:833` | 必改 | `/model` 与 `/think` 两条都 `procedure-missing`。档位那一格两个名字都收，改档位不必再带 `modelId`。`modelId: null`（回到定义那一档）在新过程里仍没有对应格 | 批 D |
| §五 `host.version` 换成 `host.initialize` | `src/connection.ts:175-215`（`readHostStatus` 探活）；`src/commands/handlers.ts:957-973`（升级读当前版本）、`:1035-1049`（`/version`） | 必改 | `ai --server-status` 永远回 `running: false` 并以 1 退出；`/version` 三个版本号全印「未知」；升级那一趟读不到当前版本，比较退化成「目标就是最新」 | 批 A |
| §五 `notice.deleteAll` 换成 `notice.clear` | `src/pending-notices.ts:32-37`；调用点 `src/tui/screens/chat.tsx:486-490`、`:623-631`、`:633-660` | 必改 | 清通知三处（Ctrl+X、Ctrl+G、发送时清）都 `procedure-missing`，通知留着不散 | 批 E |
| §五 `workspace.create` / `.delete` 换成 `.ensure` / `.remove` | `src/workspace.ts:53-63`；`src/commands/handlers.ts:352-396` | 必改 | 在一个新目录里进项目（`/ws new`、stdio 第一次进入）建不出项目行，随后 `session.create` 撞 `workspace-missing`；删项目 `procedure-missing`，连带删掉的会话 id 拿不到 | 批 E |
| §五 `session.create` 的 `agentId` 变可选 | `src/session.ts:753-757`；`src/stdio.ts:191-195`；`src/sessions-registry.ts:132-137` | 不用改 | 三处调用点都显式给了 `agentId` | — |
| §五 `session.list` 的 `workspaceId` 变可选 | `src/commands/handlers.ts:144`、`:172`、`:195`、`:240`、`:352`、`:1172`；`src/tui/screens/use-wizard-host.ts:68` | 不用改 | 这些调用点按项目分别列，本来就要给 | — |
| §五 `session.pin` 的 `pinned` 变可选 | `src/commands/handlers.ts:471-488`；`src/session.ts:367-371` | 可延后 | 不带参数时不必先读一遍当前行再传反值，那一次「读当前行」可以删掉（它在「`session.open` 回来」那一行本来也要改） | 批 D |
| §六 素材行多一格 `size` | `src/user-content.ts:85-93`（上传回执只读 id、宽、高、名） | 不用改 | 多一格对读的一侧无害，客户端今天也不显示大小 | — |
| §六 `asset.list` 的计数把活物身上那份也数进来 | 客户端没有 `asset.list` 调用点 | 不用改 | 那个读数客户端不取 | — |
| §六 定义的 `permissions` 两种写法都认 | `src/config-editor.ts:233-295`；`src/agents-store.ts:6-11` | 不用改 | 客户端按四维各一格读写，两种宿主都认；读到顶层一列的定义会显示成「未设置」，不会拒 | — |
| §七 `session.open` 回来了（一次答完三样，不叫醒） | `src/connection.ts:66-93`（`openMirror` 与那份镜像表）；`src/server-client/mirror.ts:12-22`、`:99-110`（`applyOpen`）；`src/commands/handlers.ts:479`、`:1093`、`:1218` | 必改 | 打开任何一段会话都收到 `not-found` / `procedure-missing`：进入会话、置顶取反、删除前计数、停止前问活物这四处一起失效。改用 `session.open` 之后，那四处可以合成一次往返，且不会再误唤醒（旧代码里那几步走的是 `session.resume`）；`live === null` 那一支改读 `session.alive === false` | 批 B |
| §七 `session.history` 每条是整条消息（另有 `after`） | `src/server-client/mirror.ts:24-27`（`toCoreMessages` 直接转型）、`:99-110`；`src/tui/screens/messages-view.ts:36-56`、`:70-83`、`:105-113`；`src/session-phase.ts:14-46`；`src/session.ts:549-563`、`:602-639`、`:691-700`；`src/server-client/mirror.ts:193-217` | 不用改 | 工具调用那几行、推理段、阶段行、token 计数、子代理名字现在都有数据来源了：客户端读的正是内核原样那一份，那几处读法一个字不必改（上一版它们判的是「必改」，因为线上没有那几格）。唯一要记得的是 `hidden` 的消息得自己筛（`messageToLines` 第一行已经是这个判据） | — |
| §七 `agent_message` 带整条消息（定稿片不再缺 status / usage / tool_calls；改判也发帧） | `src/session.ts:469-477`（速率采样与失败上报）、`:602-610`；`src/tui/screens/messages-view.ts:105-113`（行缓存签名） | 不用改 | `sampleRate(event.message)`、`reportProblem(event.message)` 拿到的就是整条，`usage`、`error`、`status` 都在；改判定稿之后那一行也会被整份替换。变体名那一笔在附表 `message.changed` 那一行 | — |
| §七 `_subagent` 带整条消息 | `src/server-client/mirror.ts:127-129`、`:183-191`、`:193-217` | 不用改 | 形状回到旧版（`event.message` 是整条），`putSubAgentMessage` 与 `rosterOf` 的读法照旧；名字那一格读父消息的 `tool_calls`，现在父消息也整条到了。变体名那一笔在附表 `subagent.message` 那一行 | — |
| §七 `session.rewind` 的 `content` 回内核原样 | `src/session.ts:382-390`（回执解构与回填）、`:847-857`（`assetIdsOfContent` 读 `__asset_id`） | 必改 | 正文本身照旧能用（一句话或一组段），但素材段现在是 `image` + `assetId`，`assetIdsOfContent` 取不到 id，撤回之后回填输入框会丢图。改点与「图片块」那一行是同一处代码，两行同一批落地 | 批 B |
| §七 推理有了单独的流式变体 `agent_thought_chunk` | `src/tui/screens/messages-view.ts:62-68`（推理段的画法，今天只在整条消息上拿得到） | 可延后 | 不接也不缺东西（整条 `agent_message` 的 `reasoning` 照样到）；接上才有「正在想」的实时依据，阶段行那一支（`src/session-phase.ts:28-42`）才走得通 | 批 C |
| §七 `workspace.files` 同形 | `src/session.ts:402-419` | 不用改 | `scanning` 与 `ready` 两档照旧处理 | — |
| §七 `runtime.scope.reload` 换成 `workspace.reload` | `src/session.ts:339-345`；`src/session/types.ts:96-100`（回执三格）；`src/commands/handlers.ts:901-916`（`/reload` 的回执文案）；`src/tui/screens/chat.tsx:241-247` | 必改 | `/reload` 收到 `procedure-missing`；名字与入参都变（要一个 `workspaceId`），回执从三个数换成一串字段，`reloadReceipt` 那三格全部落空 | 批 D |
| §七 `search.*` 同形 | 客户端没有调用点 | 不用改 | 名字与形状照旧，与客户端无关 | — |
| §七 `host.upgrade` / `host.shutdown` 同形 | `src/commands/handlers.ts:951-999`（升级）、`:1222-1237`（关宿主） | 不用改 | 名字与回执照旧；升级之后这条连接会断，客户端已经按「回连接页」收场 | — |
| §七 pin、退出码 75、按 pin 重拉 | 拉起那一侧整段在旧客户端包里（`src/connection.ts:134-146` 调 `ensureHost`），本仓那一侧是 `packages/sdk/src/server-client/ensureHost.ts` | 不用改 | 契约那一格与旧版同形。本仓给的那一份是 ACP 那一侧的，形状不同（见「已知缺口」第一、二条） | — |
| §七 `runtime.agent.runOnce` 同形 | `src/stdio.ts:162-167` | 不用改 | 入参三格（`cwd`、`agentId`、`content`）与出参照旧 | — |
| §七 `runOnce` 的取消 | `src/stdio.ts:160-170`；`src/connection.ts:112-118`（`close`） | 不用改 | 客户端本来就靠断开连接停下这一次 | — |
| §七 会话行上三格与 `ext` | `src/server-client/mirror.ts:32-51`（类型里有那三格，今天没有读点） | 不用改 | 客户端不读 `ext`，也不按那三格分支 | — |
| §七 `handoff.start` / `.cancel` 加 `handoff.status` | `src/session.ts:392-400`（每一处都显式给 `kind`）；取消走中断：`src/tui/screens/chat.tsx:883-888` | 不用改 | `kind` 的缺省与旧版同（`swap`），客户端每一处本来也显式给。`handoff.cancel` 与 `handoff.status` 今天没有调用点（见「已知缺口」第十条） | — |
| §七 `session.close` 的回执 `{ sessionId }` | `src/commands/handlers.ts:1160`（不读回执） | 不用改 | 与旧版同形，读的一方本来就没读 | — |
| §七 `asset.get` / `notice.delete` / `workspace.rename` 同形 | `src/tui/screens/chat.tsx:674-690`（取字节）、`src/pending-notices.ts:24-30`（逐条删通知） | 不用改 | 形状同形。`workspace.rename` 没有调用点 | — |
| §七 `config.*` 那二十三条同形 | `src/commands/handlers.ts:635-941`；`src/tui/config-wizard/engine.ts:129-311`；`src/tui/screens/use-wizard-host.ts:57-69` | 不用改 | 名字、入参、出参照旧版逐格同形。类型上出参是 `Record<string, unknown>`，客户端那份类型要自己带（见「已知缺口」第九条） | — |
| §七 `form.list` / `form.answer` | `src/session.ts:658-671`（开一段会话读一次）、`:512-531`（作答）；出表那一路在 `src/session.ts:453-464` | 可延后 | 打开会话时的读与作答照旧可用；会话中途新出的一张表收不到（旧版走 `form.requested` 那条事件，本仓换成 `_form` 那一片），面板要等下一次重开会话。答一张不存在的表改由宿主给一句话（`not-found` 加 `form-missing`） | 批 C |
| §七 新增 `session.watch`：整张表的快照、变了、没了 | `src/sessions-registry.ts:92-95`（`session.changed` 那两格）；`src/commands/handlers.ts:1103-1122`（删掉的那一条从列表里摘） | 可延后 | 不接也跑得起来：列表页仍按 `session.list` 轮询。接上之后别的客户端改名、删除、新建当场可见，而且第一片就是整份快照（不必先问列表再订阅）。要读 `alive` / `queued` 就别读这一条流：那两格在这一条上是「只讲行」的形状（`alive: false`、`queued: 0`），真话在每一段自己的 `session.update` 上 | 批 E |
| 附表 `message.added` 换成 `user_message` | `src/server-client/mirror.ts:120-123`（`putMessage`）；`src/session.ts:472-477` | 必改 | 变体名不同，分派表里那一条永不命中：投出去的话在会话里不出现，要重开才看得见。载荷现在是整条消息（`update.message`），不是 `{ messageId, content }` | 批 C |
| 附表 `message.changed` 换成三条（正文增量 / 推理增量 / 整条） | `src/server-client/mirror.ts:120-123`；`src/session.ts:475`（速率采样）；`src/tui/screens/messages-view.ts:105-113`（行缓存签名） | 必改 | 同一条：流式那几个字到不了屏上。三条新变体分别对应 `agent_message_chunk`、`agent_thought_chunk`、`agent_message` | 批 C |
| 附表 `message.removed` 换成 `_message_removed`（带跨度） | `src/server-client/mirror.ts:124-126` | 必改 | 撤回一片说一段，客户端按一条摘：撤回点往后那几条会留在屏上 | 批 C |
| 附表 `agent.status` 换成 `state_update` | `src/server-client/mirror.ts:130-132`；`src/session.ts:469-471`（`idle` 触发重拉） | 必改 | 状态栏不换档；那一轮收工之后的自动重拉不发生，历史与用量靠的就是这一次重拉。取值多一档 `unknown`（「这条路上看不到它了」），不要当成第三态画 | 批 C |
| 附表 `notice` 换成 `_notice` | `src/session.ts:442-446` | 必改 | 会话内的通知（交接、失败、日志转发）不上屏，只剩打开会话那一次 `notice.list` 的存量 | 批 C |
| 附表 `notice.cleared` 没有对应帧 | `src/session.ts:447-452` | 可延后 | 别的客户端清掉通知时，这一侧的面板不跟着清，要等下一次读 | 批 E |
| 附表 `agent.request-open` 换成 `_request_open` | `src/session.ts:481-483`；`src/session-phase.ts:44-46` | 必改 | 阶段行分不出「还在建连」与「已受理等第一个字」，一直写「正在连接」 | 批 C |
| 附表 `agent.paused` | `src/server-client/mirror.ts:133-136` | 可延后 | 今天有 `_paused`（`updates.ts:336-341`）。不接它，闸翻了要等下一次 `session.list` 或重开才更新：用户点了发送，界面仍画着能发 | 批 C |
| 附表 `agent.alive` | `src/server-client/mirror.ts:137-139`；`src/session.ts:265-273`（`alive` 不是 true 就先叫醒） | 可延后 | 别的客户端关掉这一段之后，这一侧的 `alive` 仍是 true，投递撞 `not-found`（`session.push` 不复活会话）。替代帧有两个：`_session` 收尾那一片（`alive: false` 的整行）与 `session.watch` 的 `changed` 片 | 批 E |
| 附表 `agent.inbox` | `src/server-client/mirror.ts:140-142` | 可延后 | 今天有 `_inbox`（整份排队区，`updates.ts:315-319`）。不接它只能轮询 `session.inbox`，而客户端今天连那一条也没有调用点 | 批 C |
| 附表 `session.changed` | `src/server-client/mirror.ts:143-145` | 可延后 | 今天有两个替代：`session.watch` 的 `changed` 片（整张表，列表页用）与那一段自己的 `_session`（订了这一段的人用）。不接它，别的客户端改名、置顶、换模型之后这一侧的标题要等下一次刷新 | 批 E |
| 附表 `session.removed` | `src/sessions-registry.ts:92-95`；`src/commands/handlers.ts:1103-1122` | 可延后 | 今天有 `session.watch` 的 `removed` 片（只带 id），以及 `_session` 那一片的 `session: null`。不接它，后台那一段被删掉时条目留在列表里，点进去才收到 `not-found` | 批 E |
| 附表 `session.handoff` 换成 `_handoff` | `src/session.ts:478-480`；`src/server-client/mirror.ts:146-148` | 必改 | 交接期间界面不进入交接态：输入不锁（发出去的话在交接中被吞），Esc 那一条提示语也不出现 | 批 C |
| 附表 `subagent.message` 换成 `_subagent` | `src/server-client/mirror.ts:127-129`、`:183-191`、`:193-217` | 必改 | 子代理分栏整片收不到。载荷现在是整条消息加 `done`（不再有三格身份），名字那一格读父消息的 `tool_calls`，父消息也整条到了 | 批 C |
| 附表 `form.requested` / `form.answered` 换成 `_form` | `src/session.ts:453-464` | 可延后 | 与 `form.list` / `form.answer` 那一行同一处：会话中途新挂的表收不到；答完那一条靠本地删除仍然成立 | 批 C |

判定分布：必改 22 条，可延后 15 条，不用改 27 条。批次分布：批 A 一条，批 B 六条，批 C 十六条，批 D 五条，批 E 九条。

## 分批与顺序

五批。每一批是一次「改完之后客户端多能做什么」，批次之间的依赖写在每批末尾。

批 A（接上）：让 `ai` 认得出这台宿主、过握手、挂上那一条流。这一批的正文只有一条差异（`host.initialize`），但真正的活在前置：`run/host.json` 的形状与旧客户端读的那三格对不上，`@ai-zen/agents-client` 那一整包在本仓不存在，这两件事不在 `CONTRACT-GAPS` 上，记在「已知缺口」第一、二条。做完这一批，`--server-status` 与连接本身才成立，后面每一批才有落点。

批 B（打开一段会话）：让进入会话、看历史、看列表、看排队条数这四件事重新有据可依。六条是同一次改动：`session.open` 回来、`live` 那几格平铺到视图上（含 `handingOff`）、列表与通知列表的外层键、历史每行那整条消息与图片块、撤回回填的素材 id 都由 `src/server-client/mirror.ts` 那一个镜像层解出来，分两次改动等于把 `applyOpen` 写两遍；`state` 改名落在同一批是因为它读的正是镜像上那一格。依赖批 A。

批 C（收流）：让流式回话、阶段行、子代理分栏、交接、撤回、排队区、表单在界面上活过来。按会话那一条流与附表那十一个「到帧」的行是同一次改动：分派表是一张，切一半进去等于两张表并存。可延后的五条（推理增量、排队条目、`_paused`、`_inbox`、`_form`）也在这一批，因为它们落在同一张分派表上。依赖批 B（镜像层要先能开起来）。

批 D（动手）：让投递、叫醒、两道闸、中断、关会话、清队列、换模型与档位、重扫项目、置顶翻转这些动作落到新过程上。它们改的是 `src/session.ts` 上那一排方法，用户按下去的按钮与它们一一对应。依赖批 B（会话要先打得开）。

批 E（改名与其余）：把清通知、项目建删、自动起名、错误那一层这几处补上，并把 `agent.alive`、`session.changed`、`session.removed`、`notice.cleared` 这四件今天有替代帧的事接上（`session.watch` 一次把前三件里的整表那一路都解决了）。做完这一批，界面上不再有报旧名字的地方。与批 B 之后任意时点并行。

## 已知缺口（客户端会撞到但今天给不出）

一、那个旧客户端包**不做、也不要搬**。`cli` 的 `package.json` 仍以 `link:../agents/packages/client` 依赖 `@ai-zen/agents-client`，而本仓 `packages/` 下没有它 —— 这一格该改的是**依赖本身**，不是把那个包补回来：`TRD.md` §10 的口径是「线上的名字、入参、出参只写在过程表里；客户端那一侧的 `connectHostApi` 从表派生，不写任何一个过程的名字」。所以客户端仓要做的是两件小事：① 从 `@ai-zen/agents-sdk` 取过程表派生的类型与 `hostApiOf(transport)`（`packages/sdk/src/api/` 那一份），调用口按名字索引、入参与出参由表校验；② 那一层的实现按设计归 **SDK 的 `packages/sdk/src/server-client/`**（ws 传输 + 读发现文件 + 拉起宿主 + 认退出码 75 重拉 + 断线重连 + `ClientError` 折帧），客户端仓只依赖它，不再自己写一遍传输。旧包供的那几样（带类型的 `api.*` 代理、`connect` / `ensureHost`、`reconnectUntilConnected`、设置读写、`uploadAssets`）今天分别落在：前一样归 SDK 的表派生，其余四样归 SDK 的 `server-client` —— `uploadAssets` 只剩「逐份调 `asset.upload`、把失败收成 warnings」这一步，没有别的东西要封。

二、发现文件的形状对不上。本仓写 `{ pid, url, version, dataRoot, startedAt }`（`packages/sdk/src/server/HostFile.ts:14-20`），旧客户端按 `{ pid, host, port }` 判（`reference/agents/packages/client/src/connection.ts:268-285`：`host` 或 `port` 缺一个就交回 null，等同于「这台机器上没有宿主」）。照旧读的后果是每一次连接都按「没有宿主」去拉起一台，拉起那一趟等不到新的发现文件。`url` 那一格已经是一个完整的 `ws://` 地址（`packages/sdk/src/server/trpc.ts:97`（已删））。

三、凭证文件今天没有写入者。本仓只有路径（`packages/sdk/src/host/paths.ts:16-18`、`:44`），`packages/host/src/cli.ts:251-260` 的 `token` 子命令直接说没实现，过线那一层也不校验令牌（`packages/sdk/src/server/trpc.ts:85-95`（已删） 的 `createContext` 只交根与信号）。旧客户端连本机时会把 `readLocalToken` 的结果当令牌发；空串在今天的宿主上不会被拒。

四、工具调用与推理**已经**在线上（这一条上一版记的是本仓的缺口，`2c399334` 之后不成立了）。`agent_message` 与 `user_message` 的载荷是内核那一条整消息，`tool_calls` / `tool_call_id` / `reasoning` / `status` / `usage` 都在（`packages/sdk/src/modules/session/updates.ts:157-160`、`:188-191`），推理另有一条 `agent_thought_chunk`（`:175-179`）。客户端那三处读法（工具调用行、阶段行、子代理名字）照旧写，对应的工作账在「附表 `message.changed`」与「§七 `agent_message` 带整条消息」两行。

五、逐条消息的状态**已经**在线上（上一版与第四条同一处丢的）。`status` / `omit` / `hidden` 随整条消息过线，`repair()` 的改判也发帧（`packages/sdk/src/modules/session/updates.ts:738-745`）。客户端三处判据恢复成立：被中断那一条划线（读 `status === "abort"`）、`hasReply`（读 `status === "writing"`）、`message.error` 的失败原文。

六、排队条目**带回正文了**（上一版是本仓的选择）。五格：`messageId` / `createdAt`（毫秒）/ `priority` / `source`（内核三态对象） / `content`（`packages/sdk/src/modules/session/updates.ts:68-79`）。旧客户端那 120 字预览（`reference/cli/src/server-client/mirror.ts:238-247`）照旧自己截；要改的只有段名（本机素材图现在是 `image`，见「图片块」那一行）。

七、「看一眼这一段」有单独一条读口了。`session.open`（`packages/sdk/src/modules/session/procedures.ts:359-367`）一次答完 `{ session, messages, inbox }` 且不叫醒（走 `liveOf`，`:56-58`）。`session.gates` 仍是写口（两格都不给是错请求），`session.resume` 仍会叫醒 —— 但打开会话不再需要它们。

八、`runOnce` 的取消只有断连接一条路（`packages/sdk/src/link/Procedures.ts:55-59`、`packages/sdk/src/server/trpc.ts:85-95`（已删）），没有单独的取消过程。`reference/cli/src/stdio.ts:160-170` 那条路今天要中途停下只能断开。

九、结果的类型要客户端自己声明。`config.*` 与 `config.agents.*` 的出参在过程表上是 `Record<string, unknown>`（`packages/sdk/src/modules/config/procedures.ts:53`（已删）、`packages/sdk/src/modules/definition/procedures.ts:37`），`config.get` 交回的那份文件形状声明在 `packages/sdk/src/modules/config/Config.ts` 与 `packages/sdk/src/factory/index.ts` 的文档类型里。旧版的 `AppConfig`、`acceptsImages`、`declarationOf` 在本仓 `@ai-zen/agents-sdk` 的出口里都没有（`reference/cli/src/session.ts:3` 现在从那里取，`:174-227` 用它算模型名、能不能收图、有几档）。那三样客户端要自己写一份。

十、交接的取消有专门一条过程（`handoff.cancel`），客户端今天是用中断取消交接的（`reference/cli/src/tui/screens/chat.tsx:883-888` 调 `abort()`，落到 `session.cancel`）。本仓的取消判据也认 `AbortError` 与 `APIUserAbortError`（`packages/sdk/src/plugins/handoff/Document.ts:714-720`），所以按停之后仍会落进「取消」那一支；用不上的是 `handoff.cancel` 回执里的 `cancelled` 与 `handoff.status` 那一格。

十一、通知行的 `sessionId` 两档「没有」写法不同。本仓写「这一格不出现」（`packages/sdk/src/modules/notice/records.ts:22-27`），客户端按 `!== null` 判全局（`reference/cli/src/pending-notices.ts:19`）。全局通知因此在显示之后被逐条删掉，而旧版留着。

十二、`54db98e6` 之前关掉过的会话，历史里没有工具结果。那一笔之前宿主只把 assistant 行写进库（账见 `dev-docs/ledger/PROBLEMS.md` 的「已结的」最后一节），所以那些会话的库里本来就缺工具结果那几条：重新打开会看见「调用了工具、没有回执」。这一笔之后新写的会话不受影响；旧的那几段没有回填，客户端这一侧没有解法。

十三、模型「回到定义那一档」没有入口。`session.setModel` 的 `modelId` 是可选字符串，没有 `null` 那一档（`packages/sdk/src/modules/session/procedures.ts:198-214`），档位那一格有（`thinkingLevel: null` 表示跟随定义）。客户端今天在 `reference/cli/src/session.ts:347-352` 自己抛一句「宿主这一版没有这个入口」，换到新过程之后这句话仍然成立。
