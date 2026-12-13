# 验收清单：旧版用户在界面上看得见的行为

这是旧版实现里用户看得见的行为清单：一行一条行为，每一行带证据与 PRD 落点。重构期间拿它当尺子 —— 一条行为要么在新实现里仍然成立，要么有明确的判词说它不该在（标了 `⚠️已改口` 的那几行）。

证据只认两个基线，路径都相对 `/home/ubuntu/projects/ai-zen`（两个基线是那里面的只读克隆，不在本仓树里）：

- `reference/agents@abd92164`（`agents` 仓 `main` 的发布点），下文写作 `reference/agents/...`
- `reference/cli@1b45505`（`cli` 仓 `main` 的发布点），下文写作 `reference/cli/...`

只报用户看得见的行为。内部类名、表结构、方法签名不进这张表；「怎么实现」在 `TRD.md`。

第三列是 PRD 落点（第几册第几节），不是代码路径。重构期间每搬完一块，在这一行末尾追加「新落点」。全表 238 行在 2026-12-14 这一轮填齐，第五格只有四种写法，四档按 A / B / C / D 记：

- **A 本仓已有**：写文件与函数（`packages/sdk/src/...ts` 的 `xxx`），要能手点到；判据落在哪一套尺子上写得下的，补一句。
- **B 客户端**：写「由 `cli` 仓承担：本仓给 `<过程名>` 或 `<流上的那一片>`」。过程名必须是本仓真有的那一条（`packages/sdk/src/**/procedures.ts`），流上的片必须是 `session/updates.ts` 里真发的那一片。
- **C 本仓真缺**：写「缺；要补：<缺什么>」，并指出同一件事在账上还有哪几行 —— 一条缺口不许在两处各说一半。
- **D 判词**：写「判词：<为什么不该在 / 已由谁裁定>」；标了 `⚠️已改口` 的那几行写「已改口，不许搬回」。

纯终端与纯命令面的行（按键、输入框、`rc` 文件、退出码）没有本仓过程可指，一律走判词，不编一个落点出来。

行号 `1.3` 指本册第一域第三条，与 PRD 的册号无关；PRD 的册号只出现在第三列。

盘点日期 2026-12-09。本册报出的缺口已按 `PRD-GAPS.md` 的 `G` 编号登记，那一份是账，这一份是尺子。

第五格（新落点）是按 `v4.6` 的 `74eb27ba` 那一棵树核的（代码那一侧读到 `c7c5d26a`）；树再往前走，指到被搬走那几处代码的行要跟着改。工作区里另有一个会话正在把交接的门与自动交接搬进 `plugins/handoff`（没落库）：落库之后指到交接那几处代码（`handoff/Gate.ts` / `Auto.ts` / `Document.ts` / `Sessions.bootstrap`）的那几行（2.22、3.16、4.17、4.20、4.21）要复核。

第三列写的是**盘点当时**的 PRD 落点。同一轮盘点之后，这 31 条缺口已经逐条写进 PRD：编号见 `PRD-GAPS.md`，新盘的从 `G32` 起，另 6 条并进了旧条目，写进了哪一册哪一节也记在那里。下面各节的「盘点时的 PRD 缺口」是当时的读数，不是 PRD 的现状。

| 节 | 行数 | 其中 `⚠️已改口` | 盘点时的 PRD 缺口 |
|---|---|---|---|
| 一、会话 | 23 | 0 | 8 |
| 二、agent | 25 | 2 | 2 |
| 三、两条阈值 | 17 | 1 | 0 |
| 四、交接 | 28 | 1 | 2 |
| 五、能力 | 23 | 0 | 2 |
| 六、内置工具 | 35 | 0 | 5 |
| 七、附件 | 17 | 1 | 1 |
| 八、客户端 | 29 | 0 | 2 |
| 九、宿主运维 | 21 | 0 | 5 |
| 十、stdio 与钩子 | 20 | 0 | 4 |
| 合计 | 238 | 5 | 31 |

## 一、会话：建立、命名、置顶、撤回、删除、重启后的样子

| 编号 | 行为 | 证据 | PRD 落点 | 新落点 |
|---|---|---|---|---|
| 1.1 | 用户在某个项目里新建一段会话，这段会话立刻出现在列表里，名字暂时是创建那一刻的时刻串，界面把它显示成「新会话 · 时刻」而不是把库里的 ISO 串直接上屏。 | `reference/agents/packages/host/src/modules/session/create.ts:57`（`name: new Date().toISOString()`）、`:58-59`（`nameSource: "default"`，注释写「客户端显示成『新会话 · 时刻』」）；`reference/cli/src/i18n/zh.ts:218`（`cmd.sessions.untitled` = 「新会话 {time}」） | 1.5（「名字一开始是创建时间」）；显示形状落在 4.5「会话列表里给哪几格」 | `packages/sdk/src/session/Sessions.ts:789-790`（`create()` 里 `name: new Date(at).toISOString()`、`nameSource: "default"`）；三格过线在 `packages/sdk/src/session/records.ts` 的 `sessionRowSchema`。显示成「新会话 · 时刻」那一半在客户端 |
| 1.2 | 新建会话时模型就已经定下来了：那一刻解析不出模型（助手没绑、全局也没兜底）就直接报错，不会落一行「指不到模型」的半成品会话。 | `reference/agents/packages/host/src/modules/session/create.ts:40-53` | 缺，建议进 4.2（三级解析的落点与失败方式）；4.5 只写了列表里怎么显示「没有可用模型」 | `packages/sdk/src/models/resolveModel.ts`（三级解析只此一处：会话覆盖 > 定义 > 全局默认，每一级都核「id 在不在、端点登记没有、端点有没有地址」）、`packages/sdk/src/session/Sessions.ts`（`create` 先解析后 `put`，解析不出就一行不落）、`packages/sdk/src/config/Config.ts` + `packages/sdk/src/definition/Definitions.ts`（两份人可编辑文档的读法）。判据见 `scripts/vslice.mjs` 第十段 10.1–10.4 |
| 1.3 | 第一段回答答完之后，宿主自己给会话起个短名字换掉那个时刻串，用户什么都不用做。 | `reference/agents/packages/host/src/modules/session/auto-name.ts:81-86`（挂 `idle` 那一拍）、`:103-129`（`rename`：判据 + 写回） | 1.5（「第一次答完后自动起名」） | `packages/sdk/src/session/title.ts`（`autoTitle`：一轮正常收工之后触发，起名占一台一次性执行体）、`packages/sdk/src/session/Session.ts`（泵里一轮收工那一拍）、`packages/sdk/src/session/Sessions.ts`（`titleInBackground` 与 `titleTarget`）。判据见 `scripts/vslice.mjs` 12.1/12.2。同一段 `:116` 那个开关（`read().autoTitle === false` 时一次请求都不发）落在 `Config.autoTitle`，读它的地方是 `title.ts` 的 `due()`；尺子上没有这一条，端到端另跑过一份探针（关掉时假端点 0 个起名请求、名字仍是时刻串） |
| 1.4 | 自动起名的取数口径是：只把最近 2000 字符的正文交给模型、名字上限 60 字、最多 6 词、不带引号不带句末标点、用用户说话的那种语言。 | `reference/agents/packages/host/src/modules/session/auto-name.ts:15`（`PROMPT_CHARS = 2000`）、`:18`（`NAME_CHARS = 60`）、`:23-26`（起名指令：at most 6 words / in the language the user wrote in）、`:187-191`（`promptFor` 取正文） | 缺（PRD 只说「第一次答完后自动起名」，四个数一个都没有）；建议进 4.5 会话命名一节 | `packages/sdk/src/session/title.ts`：取数（最近 2000 字符）、清洗（折叠空白 → 去引号 → 按词截 6 → 去句末标点 → 按码位截 60 → 再去一次句末标点）。判据见 `scripts/vslice.mjs` 12.1 |
| 1.5 | 自动起名只在「用户本人说的话恰好一条」时发生；用户说了第二句之后就不再自动改名，所以对话进行中名字不会一直变。 | `reference/agents/packages/host/src/modules/session/auto-name.ts:108-112`（`fromUser.length !== 1` 就返回）、`:65-67`（注释：第二句之后不再进来） | 1.5（「第一次答完后自动起名」）；「只起一次」这条判据缺 | `packages/sdk/src/session/title.ts`：`role === "user"` 的消息恰好一条才起名（宿主注入的隐藏消息进来之后这条判据要跟着改）。判据见 `scripts/vslice.mjs` 12.3 |
| 1.6 | 用户自己改过名字之后，自动起名永远不再碰这个名字。 | `reference/agents/packages/host/src/modules/session/auto-name.ts:54-55`、`:106`、`:126-127`（写回前按库里现读值再判一次）；`reference/agents/packages/host/src/modules/session/types.ts:14-16`（`user` =「此后不再自动改」） | 1.5（「用户改过就不再动它」） | `packages/sdk/src/session/title.ts`（写回之前按库里现读的 `nameSource` 再判一次，与开始时读到的那一格相同才覆盖）、`packages/sdk/src/session/Sessions.ts` 的 `patch()`。判据见 `scripts/vslice.mjs` 12.4 |
| 1.7 | 用户可以用 `/rename <名称>` 亲手改名，改完立刻回一句「已重命名为『…』」。 | `reference/cli/src/commands/handlers.ts:519-527`；`reference/cli/src/commands/registry.ts:18`；`reference/cli/src/i18n/zh.ts:117-119` | 1.5（用户能改名字）；命令面本身缺（PRD 只讲字段可改性，没讲客户端怎么改） | 线上那一半：`packages/sdk/src/session/procedures.ts` 的 `session.rename`（交回改完的整行）、`packages/sdk/src/session/Sessions.ts` 的 `patch()`（写回只有这一处，`nameSource` 随改名为 `user`）。回执那句话在客户端，等 `cli` 接。判据见 `scripts/vslice.mjs` 11.1/11.9 |
| 1.8 | 用户可以用 `/title` 点名让模型「重新读一遍再起一个名字」；模型没给出能用的名字时名字原样留着，界面说「模型没给出可用的名字」。 | `reference/cli/src/commands/handlers.ts:529-534`；`reference/agents/packages/host/src/modules/session/auto-name.ts:146-174`；`reference/cli/src/i18n/zh.ts:120-121` | 3.11（「自动命名…之后还能点名让模型重起一个」）；命令面缺，建议进 4.5 | `packages/sdk/src/session/procedures.ts` 的 `session.retitle` + `packages/sdk/src/session/title.ts` 的 `retitle`：模型没给出可用名字时回 `{ name: null, why: "model-gave-nothing" }`，名字原样留着。判据见 `scripts/vslice.mjs` 12.5/12.6 |
| 1.9 | 名字有四种来源，界面按来源决定怎么显示：占位名显示成「新会话 · 时刻」、自动起名的原样显示、用户写的不许再改、交接存档那一行标「（存档）」而不是把展示文字烘进名字。 | `reference/agents/packages/host/src/modules/session/types.ts:1-18`；`reference/cli/src/i18n/zh.ts:218-219`（`cmd.sessions.untitled` / `cmd.sessions.archived`） | 缺（PRD 提到 `nameSource` 只在 4.4 讲存档那一格）；四种来源各自怎么显示建议进 4.5 | `packages/sdk/src/session/records.ts:6`（`sessionNameSourceSchema`：`default` / `auto` / `user` / `handoff` 四档）；交接那一档的生产者是 `packages/sdk/src/handoff/Swap.ts:63`（名字沿用原名、`nameSource: "handoff"`）。四种来源各自怎么显示在客户端 |
| 1.10 | 用户用 `/pin` 把一段会话置顶或取消置顶，不带参数时按当前状态翻转，回一句「已置顶『…』」或「已取消置顶『…』」。 | `reference/cli/src/commands/handlers.ts:471-487`；`reference/cli/src/i18n/zh.ts:249-251`；`reference/agents/packages/host/src/modules/session/types.ts:29`（`pinned`） | 1.7（「侧栏创建时间倒序 + 手动置顶」）、4.5（列表里给「是否置顶」那一格） | 线上那一半：`session.pin`（不给 `pinned` 就按当前状态翻转）、`Sessions.patch()`、`session.list` 的次序（置顶优先、再按 `updatedAt`）。回执那两句在客户端，等 `cli` 接。判据见 `scripts/vslice.mjs` 11.2/11.3 |
| 1.11 | 用户用 `/back` 撤回到自己说过的某一条之前：被选中的那条和它之后的全部消息硬删，界面上不留「已撤回」的空壳；被撤那条的正文（连图）回填到输入框，可以直接改完重发。 | `reference/agents/packages/host/src/modules/session/rewind.ts:27-31`（语义：删历史本身、不改成别的东西、不留空壳）、`:122-144`（硬删 + 正文原样交回）；`reference/cli/src/commands/handlers.ts:489-517`；`reference/cli/src/i18n/zh.ts:248` | 1.5（「撤到某条自己说过的话之前，其后硬删（不留占位），内容回填输入框」） | `packages/sdk/src/session/Sessions.ts` 的 `rewind()`（硬删内存历史与库里那一段、交回被撤那条的正文块）、`packages/core/src/Agent.ts` 的 `rewind()`（`:1294`）、`packages/sdk/src/session/Session.ts` 的 `attach()` 里那条 `message-removed` 订阅（`:286-291`，逐条 `store.messages.delete`）、`packages/sdk/src/store/Store.ts` 的 `messages.delete(id)` 与 `messages.deleteBySession(sessionId)`（那段一段的接口 `deleteFrom` 已在 `a35beeb7` 摘掉，删一条只走 `delete`）。回填输入框那一半在客户端。判据见 `scripts/vslice.mjs` 13.2 / 13.4 |
| 1.12 | 撤回点只能落在用户自己说的那句话上：助手回答、工具结果、宿主注入的话都不能当撤回点，点上去会被拒并说清原因。 | `reference/agents/packages/host/src/modules/session/rewind.ts:81-91`；`reference/cli/src/commands/handlers.ts:490`（候选只列 `role === User`） | 1.5（只说「自己说过的话」）；被拒的那一句缺，建议进 4.1 | `packages/sdk/src/session/Sessions.ts` 的 `rewind()`：目标不是 `role === "user"` 就 `invalid-params`，句子说清只能落在用户自己说过的话上；目标不在历史里是 `not-found` / `message-missing`。判据见 `scripts/vslice.mjs` 13.5 / 13.6 |
| 1.13 | 这一段还在跑、或者排队区还压着没取走的输入时，撤回被拒，两种情形分开报（「等它停下来」/「等它们跑完或清掉排队区」）。 | `reference/agents/packages/host/src/modules/session/rewind.ts:93-114` | 4.1（「没在跑的时候可以直接改它，跑起来的时候不许从外面改」）；两种拒因分别怎么说是缺 | `packages/sdk/src/session/Sessions.ts` 的 `rewind()`：`busy` + `details.reason`（`working` / `pending`，内核第三格叫 `pending` 不叫 `queued`）。判据见 `scripts/vslice.mjs` 13.8 / 13.9 |
| 1.14 | 撤回之后每一段被删掉的消息都会让界面把那几行去掉（不是留着变灰），因为客户端收到的是一条「这条没了」的事实。 | `reference/agents/packages/host/src/modules/session/rewind.ts:137-140` | 1.5 + 4.7（消息「消失」要有观测点） | `packages/sdk/src/session/updates.ts` 的新变体 `_message_removed`（`messageId` + `removed`，下划线前缀是 ACP 留给实现自定义的位置）与 `Session` 的 `emitUpdate()`。把那几行去掉那一半在客户端。判据见 `scripts/vslice.mjs` 13.3 |
| 1.15 | 用户用 `/delete` 删会话之前，界面先把代价说清：这一段含几条消息、引用几份素材、这条会话的通知也会一起没、删了无法恢复；用户确认才真删。 | `reference/cli/src/commands/handlers.ts:1084-1107`；`reference/cli/src/i18n/zh.ts:265-270` | 1.2（「删会话＝硬删，删前警告并把代价说清（消息数、素材数）」） | `packages/sdk/src/session/Sessions.ts` 的 `cost()`（消息条数读库里那一份账；素材数是 `referencedAssets()` 数出来的去重份数：图片块通常落在一条工具结果上，所以活物在时把它内存那一份也算进来，光看库那一份永远是 0）+ 过程 `session.cost`；「说清代价」那句话与二次确认在客户端 |
| 1.16 | 删会话是硬删：Agent 先被杀掉，这段会话的排队区、消息、素材引用、通知随行一起没；素材只在引用归零之后才连磁盘文件一起删。 | `reference/agents/packages/host/src/modules/session/remove.ts:51-83`；`reference/agents/packages/host/src/modules/asset/service.ts:119-129`（`sweepUnreferenced` 引用为零才删字节） | 1.2（删会话＝硬删）+ 4.1（「删会话按会话↔素材关系清引用，没有引用了才删素材」） | `packages/sdk/src/session/Sessions.ts` 的 `delete()`：杀活物 → 清排队账 → 删消息账 → 删行，行最后删（中途失败时那一段还能被列出来重试）；幂等。素材那一半也接上了：同一条路末尾调 `releaseAssets()`——扫所有会话现读还引用了哪些，归零的才交给 `Assets.forget()`（它删素材行、删字节 `blobs.delete(row.sha256)`、清两处内存），删完交回真删掉了几份；全仓只有这一条删除路径。判据见 `scripts/vslice.mjs` 14.3/14.4 |
| 1.17 | 删一个项目会连带删掉它名下的会话，删前把「其下几段会话将一并删除、目录内容不受影响」说清；磁盘上的目录永远不碰。 | `reference/cli/src/i18n/zh.ts:235-241`；`reference/agents/packages/host/src/modules/session/remove.ts:68-76` | 1.5（「删项目＝连带删它名下的会话；目录本身永不碰」） | `packages/sdk/src/workspace/Workspaces.ts` 的 `remove()`：逐段走 `Sessions.delete`（删除只有那一份实现），再删项目行；磁盘上的目录一个字节都不碰。判据见 `scripts/vslice.mjs` 14.5–14.7 |
| 1.18 | 关掉宿主再打开，会话的记忆和还没被取走的排队条目都还在，打开就是上次的样子，那几句话仍然在等被处理。 | `reference/agents/packages/host/src/modules/agent/materials.ts:124-131`（把库里未消化的条目交回队列）、`:145`（`waiting` 一起装回去） | 4.1「关掉再打开」 | `packages/sdk/src/session/Session.ts`（`restore()` 载历史与队列账、`push()` 一个事务里写 messages+inbox 之后才进内存）、`packages/core/src/Agent.ts`（`Agent.restore(history, pending)`）、`packages/sdk/src/session/Sessions.ts`（`wake` 造活物→装→登记 live）。停机那一条路不再清排队账：`App.stop()` → `Sessions.closeAll()` → `killAndWait({ keepQueue: true })`（`packages/sdk/src/app/App.ts:232-249`、`packages/sdk/src/session/Sessions.ts:925-939`、`packages/sdk/src/session/Session.ts:151-156`）—— 这一格在 `c98e3407` 之前不成立（停机走的是 `kill()` 的默认语义，库里那几行会被删掉）。判据见 `scripts/vslice.mjs` 第八段 8.1–8.10：换个进程起来，压在队列里那一句自己接着跑完，历史里没有重复的 user 消息（8.2 的数里含停机那一刻在途那一轮落成的 `abort`） |
| 1.19 | 宿主重启之后所有会话都是死的：没有任何自动唤醒，只有人说话（客户端点发送时先判死活、先唤醒再投递）才会让它重新跑起来。 | `reference/cli/src/session.ts:265-273`（`alive !== true` 时先 `wake()` 再 `send`）；`reference/agents/packages/host/src/modules/api/agent.ts:88-98`（投到没有 Agent 的会话直接 `not_found`） | 4.1「生死」（「重启之后所有会话都是死的，只有人的话能重新开始」） | 换形状：叫醒是显式的 `session.wake` 一条过程（`packages/sdk/src/session/procedures.ts`），投递不再顺手复活；宿主重启后没有自动唤醒（`App.start()` 不叫任何会话，`live` 只由 `wake` 写）。`alive` 视图与 `session.list` 已在（`packages/sdk/src/session/records.ts` 的 `SessionView`、`procedures.ts` 的 `session.list`），`session.update` 挂上来先给一条状态快照；判据见 `vslice` 3.3/4.1/4.2 与 9.1/9.3/9.12 |
| 1.20 | 往一段没有 Agent 的会话投话会被拒，理由是「先运行它再投递」——投递本身不创建、不复活会话。 | `reference/agents/packages/host/src/modules/api/agent.ts:76-98` | 4.1（「任何消息投递都不创建会话、也不复活会话」） | `packages/sdk/src/session/procedures.ts`（`session.push` 只投递，活物不在回 `not-found`/`session-missing`）；`packages/sdk/src/session/Sessions.ts`（`wake` 自己判行在不在）。判据见 `scripts/vslice.mjs` 3.1/3.2/3.3 |
| 1.21 | 「上次打开的是哪段会话」由客户端按项目分别记住，下次启动自动续接那段；续接失败时明说「这次开一段新的」。 | `reference/cli/src/session.ts:809-818`（`<数据根>/cli/last-session.json`，按 `workspaceId` 存）、`:742-753`（续接失败记一行并新开） | 3.10（关掉再打开）+ 4.5（「客户端记住上次」） | 由 `cli` 仓承担：本仓给 `session.list` 与 `session.open`（`packages/sdk/src/session/procedures.ts`），客户端按 `workspaceId` 自己记 `<数据根>/cli/last-session.json`、续接失败记一句并新开 |
| 1.22 | 会话列表每一行能一眼看出：这段会话现在什么状态、排队几条、用哪个模型（指不到就写「无可用模型」）、什么时候更新的、是否置顶、是否存档、属于哪个项目。 | `reference/cli/src/i18n/zh.ts:209-221`（`cmd.sessions.*` 七格文案）；`reference/cli/src/commands/handlers.ts:222-287`（`cmdSessions` 组装列表、`sessionHint` 拼七格） | 4.5「会话列表里给哪几格」（整节，含「同一个东西只有一个名字」） | `session.list` 一行给全七格：`pinned`、`queued`、`modelId`（空则「无可用模型」）、`updatedAt`、`nameSource`（存档那一格现在有生产者：交接换手时把它写成 `handoff`，`handoff/Swap.ts`）、`workspaceId`、`state`（`working`/`pending`/`idle`，没活物时这一格不出现）。判据 `vslice` 11.7 / 16.2 / 16.5。排队条目的内容这一笔补齐了：`session.inbox`、`session.open` 的 `inbox` 与 `session.update` 上 `_inbox` 那一片是同一份形状（`packages/sdk/src/session/updates.ts` 的 `inboxEntrySchema`），每条带 `content`（投递那一刻的正文原样：一句话或一组段）与内核三态 `source`（`{ kind: "user" }` / `{ kind: "agent", label }` / `{ kind: "system", label }`）；「最多两条 + 另有 N 条」那个摆法仍在客户端 |
| 1.23 | 会话这一行的身份是不可改的：项目与助手创建即定，改它等于新开一段；能改的只有名字、自动交接开关、两条阈值（不用重建）与模型、思考深度（要重建）。 | `reference/agents/packages/host/src/modules/session/types.ts:23-42`（行上哪几格是可写的）；`reference/agents/packages/host/src/modules/api/session.ts:198-241`（换模型就地对齐，改行不改 id） | 1.4（三种可改性那张表）+ 4.2（有上游默认、会话可覆盖） | `packages/sdk/src/session/Sessions.ts:119-127`（`SessionPatch` 只收 `name` / `nameSource` / `pinned` / `modelId` / `thinkingLevel` 与交接那三格，身份四格一个都进不来）、`:596` 的 `setModel()`（模型与档位就地换、不重建）；过程 `session.setModel` / `session.updateAutoHandoff`，阈值那一条 `session.updateThresholds` 今天在模块表：表与实现在 `packages/sdk/src/plugins/guard/procedures.ts`，写行为 `Guard.updateThresholds`（`packages/sdk/src/plugins/guard/Guard.ts:149`），不再在 `session/procedures.ts`。这一行括号里「思考深度（要重建）」与账 2.20 及 `setModel()` 相反，按 2.20 与代码为准（就地换） |

本节 23 行；`⚠️已改口` 0 行（本节没有与今天新口径冲突的旧行为）；盘点时的 PRD 缺口 8 行 —— 其中 3 行完全没有落点（1.2 建行时就定模型、1.4 起名的四个数、1.9 四种名字来源各自怎么显示），5 行有落点但正文没写清（1.5「只起一次」、1.7 `/rename` 命令面、1.8 `/title` 命令面、1.12 撤回被拒的那句、1.13 两种拒因分别怎么说）。

## 二、agent：闲忙、两道闸、四件事的差别、inbox 回显、换模型与重建

| 编号 | 行为 | 证据 | PRD 落点 | 新落点 |
|---|---|---|---|---|
| 2.1 | 状态栏一眼看出这段会话此刻是「处理中」「待取」还是「空闲」，这一格是只读的观测值，用户改不了它。 | `reference/agents/packages/core/src/Agent.ts:561-569`（`state` 只由循环位置决定）；`reference/cli/src/i18n/zh.ts:11-13`；`reference/cli/src/tui/components.tsx:170-179` | 4.1「状态是四件事，不是四格」（闲 / 忙 / 待处理只读） | 三处落点都在，错的是值不是形状：`packages/core/src/Agent.ts` 的 `state`（`:567` 那个只读格读的是私有字段 `_state`，写它只有一条路 `:1814` 的 `setState()`；置位处在 `:1377` 外循环头写 `working`、外循环尾写 `pending` / `idle`，另加终结那一处 `markDead()` 直接置 `idle`），只在上一次发出去的值变了才通知；视图那一格见 `packages/sdk/src/session/records.ts` 的 `sessionViewSchema`，过程见 `session.list`，流见 `session.update` 的快照与边界。判据 `vslice` 16.1–16.6 |
| 2.2 | 两个闸各显示成「开」或「停」，界面上分别写作「收信 开/停」与「受理 开/停」，一眼分得开哪道闸关了。 | `reference/cli/src/tui/components.tsx:180-197`；`reference/cli/src/i18n/zh.ts:14-18` | 4.1（「这四件事用户都要看得见」＋「『闲』与『输出闸关』必须分得开」） | `packages/core/src/Agent.ts` 的 `isInboxInputPaused` / `isInboxOutputPaused` 两个只读格（`:958`、`:1007`，读的是队列自己的两个开关）与四个写入口 `pauseInboxInput()`（`:968`）/ `resumeInboxInput()`（`:986`）/ `pauseInboxOutput()`（`:1018`）/ `resumeInboxOutput()`（`:1062`）；`packages/sdk/src/session/records.ts` 的 `sessionViewSchema` 加两格可选（与 `state` 同一处置：没有活物就不出现）；过程 `session.gates`。判据 `vslice` 17.1–17.4 |
| 2.3 | 这段会话没有 agent 时状态栏单独写「已终止」，不是把它显示成「空闲」。 | `reference/cli/src/tui/components.tsx:194`；`reference/cli/src/i18n/zh.ts:19` | 4.1（死活是第四维：「死」= 没有 agent 实例） | `packages/sdk/src/session/records.ts` 的 `sessionViewOf()`：没有活物时 `alive: false` 且 `state` 这一格不出现（`sessionViewSchema` 上它是可选的），活物在才有三档；过程 `session.list` 一行一行交出去，客户端据此写「已终止」 |
| 2.4 | 用户按中断之后，在途的请求被掐断、输出闸关上，界面落成「闲 + 受理停」，压着的输入一条没丢，按继续还能接着跑。 | `reference/agents/packages/core/src/Agent.ts:1041-1054`（`abort()` = 中断在途 + 翻上不取走开关）；`reference/agents/packages/host/src/modules/api/agent.ts:125-132` | 4.1「暂停与中断是两件事，中断不是杀死」（中断完落在「输出闸关」，还能继续） | `packages/core/src/Agent.ts` 的 `abort()`（`:1039`）= 掐在途（`abortTurn()`）+ 关输出闸（`pauseInboxOutput()`，`:1018`，关闸只有这一处）；`state` 不因它变（`:1804-1812` 的注释：`pauseInboxOutput` / `resumeInboxOutput` / `abort` 一格都不置），关闸之后本批跑完照 `setState()` 报 `idle` / `pending`，取的人停在队列的输出闸上。过程 `session.cancel` 只调 `abort()`，不再自己关一次闸。判据 `vslice` 17.6 |
| 2.5 | 输出闸关着时按继续，压着的那几条按原顺序接着被取走，界面不用重发任何东西。 | `reference/agents/packages/core/src/Agent.ts:1064-1074`（只翻开关、不替消费者取走）；`reference/agents/packages/host/src/modules/api/agent.ts:117-123`；`reference/cli/src/tui/screens/chat.tsx:757-764` | 4.1（「继续＝开输出闸（压着的按原顺序接着跑）」） | `packages/core/src/Agent.ts` 的外循环 `for await (const entries of this.inbox.asTakeAll())`（`:1377`）：闸关着时它就停在队列的输出闸上，一件不取、不退出，`resumeInboxOutput()`（`:1062`）只翻开关、一次放行全部、按原顺序接着取；`runOnce()` 那边等空闲走 `waitForState()`（`:1869`，换格与终结才重判）；过程 `session.continue` 开输出闸，压着的按原顺序接着取。判据 `vslice` 17.5 |
| 2.6 | 界面上没有「优雅暂停」这个按钮：给的是「继续 ⇄ 中断」一个互切键加发送键，要停就是中断。 | `reference/cli/src/tui/screens/chat.tsx:741-748`（生成中 Ctrl+C 直接 `abort()`）、`:757-764`（Ctrl+R 只在已暂停时恢复）；`reference/cli/src/i18n/zh.ts:4-5`（提示行只列「Ctrl+R 继续受理」「Esc 中断」） | 4.1（「界面上给的是『继续 ⇄ 中断』一个互切按钮加一个发送按钮，不提供优雅暂停」） | 由 `cli` 仓承担：本仓给 `session.cancel`（中断）与 `session.continue`（开输出闸，`packages/sdk/src/session/procedures.ts`），没有「优雅暂停」那一条过程 —— 这一格本来就只有两道闸；互切键与发送键在客户端 |
| 2.7 | 暂停只是从此不取新活：已经取在手上的那一批照常跑完，它不打断任何正在跑的东西。 | `reference/agents/packages/core/src/Agent.ts:1013-1032`（注释与实现：只翻队列的输出开关，`state` 一个字节都不变） | 4.1（「暂停只是关输出闸：手上这批照常跑完，从下一批起不再取」） | `packages/core/src/Agent.ts`：闸不改 `state`（关闸之后队列非空不叫「待取」），关上时投两句 → 假端点 0 请求、`state` 仍是 `idle`、`queued` 是 2。判据 `vslice` 17.2 / 17.3 |
| 2.8 | 用户按杀死之后，这段会话没有 agent 了，只能靠再发一句话把它叫起来；会话行与历史一个字都没动。 | `reference/agents/packages/core/src/Agent.ts:926-951`；`reference/agents/packages/host/src/modules/api/agent.ts:134-141`；`reference/cli/src/commands/handlers.ts:1131-1213`（`cmdKill`：选目标、二次确认、调 `kill`） | 4.1「中断不是杀死」那张表（杀死后「只剩发话能叫起来」） | `packages/sdk/src/session/procedures.ts:32-45`（`session.push` 在活物不在时回 `not-found` + `session-missing`，句子说清「先叫醒它」）、`session.wake` 是唯一造活物的口；`packages/sdk/src/session/Session.ts` 的 `kill()` 只摘执行体，行与历史一个字节不动 |
| 2.9 | 按杀死之前，界面先把代价说清：排队区里还有几条会作废、进行中的请求会被中断。 | `reference/cli/src/i18n/zh.ts:256`（`cmd.kill.title`：收信箱里 {pending} 条会作废，进行中的请求会被中断） | 1.2（「只有按杀死会让用户没注意到的东西（没消费的条目）悄悄消失」）；代价文案本身缺，建议进 4.5 | 宿主侧那两样数由 `session.list` 那一行答（`alive` / `state` / `queued`，只有 `viewOf()` 一处算它们）；**没有另开一条只挑几格的读**——同一件事的第二个实现迟早与列表对不上。「关闭前先问一句」这个交互在客户端。判据 `vslice` 21.5 / 21.6 |
| 2.10 | 中断与杀死最要紧的差别：中断之后排队区一条不少，杀死之后没被消费的条目作废、库里那几行也删掉。 | `reference/agents/packages/core/src/Agent.ts:940-951`（`kill()` 里 `clearInbox()`）对比 `:1041-1054`（`abort()` 不碰队列内容） | 4.1「中断不是杀死」那张表（「没消费的条目：中断留着 / 杀死作废（库里也删）」） | 两半都成立：中断（`session.cancel` → `Agent.abort`）不动队列，压着的条目一条不少；杀死（`session.close` → `Session.kill`）把没被取走的那几句作废——内存队列随执行体丢、库里那几行排队由 `store.inbox.clear` 删掉（`packages/sdk/src/session/Session.ts` 的 `kill()`）。与停机区分：停机不走这条 —— 停机那一路交 `kill({ keepQueue: true })`，排队账一条不删（见 1.18）。判据见 `scripts/vslice.mjs` 第九段 9.5/9.6/9.11–9.15 |
| 2.11 | 用户用 `/free` 清掉这段会话还没被取走的条目，清完回一句「已清空 N 条」；`/clear` 只清屏，两件事不合成一条命令。 | `reference/cli/src/commands/handlers.ts:596-603`；`reference/cli/src/commands/registry.ts:22-23`；`reference/cli/src/i18n/zh.ts:123,125` | 4.4（「`/free` 清排队区…`/clear` 只管清屏，两件事不合成一条命令」） | `packages/core/src/Agent.ts` 的 `clearInbox()` + `packages/sdk/src/session/Session.ts` 的 `clearInbox()`（内存队列与库一起清）+ 过程 `session.clearInbox`，交回清掉的条数。**不能用 `close()` 顶**：关掉之后这一段再也投不进话。判据 `vslice` 20.3 |
| 2.12 | 这段会话已经死了的时候 `/free` 也真清得掉：库里那几行排队条目就是用户看到的排队区，清完界面收到一条空队列。 | `reference/agents/packages/host/src/modules/api/agent.ts:143-179`（有 agent 走队列、没有 agent 直接删库行并自己推一条空队列） | 4.1（inbox 要持久化并回显；死会话上「用户看到的排队区就是库里那几行」） | `packages/core/src/Agent.ts` 的 `clearInbox()` + `packages/sdk/src/session/Session.ts` 的 `clearInbox()`（内存队列与库一起清）+ 过程 `session.clearInbox`：没有活物时直接划库里的账并数一遍，交回同样的条数。判据 `vslice` 20.5 |
| 2.13 | 用户自己说的话也是一条投递：它进 inbox、以「高」优先级入队，正文原样，不加任何来源前缀。 | `reference/agents/packages/host/src/modules/api/agent.ts:193-220`（`priority: "high"`、`source: { kind: "user" }`）；`reference/agents/packages/core/src/Inbox.ts:22`（用户来源原样返回） | 4.1（「用户说的话也是一条投递，永远经过 inbox」） | `packages/core/src/AgentNS.ts` 的 `InboxEntry`（`id`/`messageId`/`priority`/`source?`/`content`/`createdAt`）+ `packages/core/src/Inbox.ts` 的 `textEntry`（一句话造一条投递）+ `Session.push` 的两个可选格。判据 `core-tools` 66 / `vslice` 20.1 |
| 2.14 | 别人投进来的话落到记忆里时，正文顶上带一行注释写清是谁推的、什么时候推的；用户自己说的话不带这行。 | `reference/agents/packages/core/src/Inbox.ts:21-30`（`// 这条消息来自 <label> 自动推送（<createdAt>）`） | 4.1（「别人投进来的话，在记忆里正文最上面带一行来源注释」） | `packages/core/src/Inbox.ts` 的 `inboxMessage()`：投递变成消息的唯一一处，别人推的在正文顶上插一段来源注释（谁寄来的、什么时候），用户自己说的不带；注释在**落地那一刻**加，所以重装一遍不会叠两次。判据 `core-tools` 66 |
| 2.15 | 投递分急缓两档：急的能在两次请求之间的工具空档就被取走，缓的等手上这批跑完才被看见。 | `reference/agents/packages/core/src/Agent.ts:1913-1923`（`landHigh()` 是内循环唯一的取走点，只取 `priority === "high"`） | 4.1（「投递分急缓两档」） | `packages/core/src/Agent.ts` 的 `landHigh()`：一次请求与它的工具跑完之后、下一次请求之前取一次急档（一次取走全部，顺序即入队次序）；`landHigh` 不看输出闸——闸管外循环取件，这一拍属于已经取在手上的那一批。判据 `core-tools` 67 / `vslice` 20.2 |
| 2.16 | 后台命令与定时器的结果投回来时走「急」那一档，所以一串 `sleep` 堵不住它；投不回去时只记一行日志，不重试。 | `reference/agents/packages/sdk/src/scope/plugins/builtin/asyncTasks.ts:110-133`（`agent.send({ priority: "high" })`，失败只 `log.warn`） | 4.1（急档的来源就是「别的会话寄来的话、后台任务回来的结果」） |`packages/sdk/src/plugins/async-tasks/index.ts`（`app.provide("tasks", …)` 交出 `app.tasks`、`app.sources.register(asyncTaskSource(tasks))` 交出两把工具）+ `packages/sdk/src/plugins/async-tasks/AsyncTasks.ts:195` 的 `deliver()`：结果走 `session.push({ priority: "high", … })`（`:212`），投不回去只 `warn` 一行、不重试（`:206`、`:215`）。对应账 6.24–6.26 |
| 2.17 | 排队区在界面上看得见：每条前面写「排队中」（用户说的）或那条来源的标签，最多显示两条，多出来的折成「另有 N 条」。 | `reference/cli/src/tui/components.tsx:336-376`；`reference/cli/src/i18n/zh.ts:49-50` | 4.1（「inbox 里剩什么，要回显到客户端界面上」）；「只显示两条 + 另有 N 条」这个摆法缺，建议进 4.5 | 宿主侧：`session.inbox`（query）交回库里那几行排队条目，带 `priority` 与 `source`；死会话也读得到。界面那半（「最多两条 + 另有 N 条」）在客户端。判据 `vslice` 20.1/20.4 |
| 2.18 | 换模型是就地刷新：会话 id、会话行、排队区都不动，一段正在跑的回答也不会因此被杀掉。 | `reference/agents/packages/host/src/modules/api/session.ts:198-241`（注释写明「就地刷新，不杀 Agent」）；`reference/agents/packages/host/src/modules/session/service.ts:89-91` | 4.2（「换模型不是杀死…inbox 里的东西一句不丢」） | `packages/sdk/src/session/Sessions.ts:596` 的 `setModel()`：行落一次，活物在就把 `agent.model` / `agent.params` 换掉，队列、历史、闸位、id 一个字不动，不重建执行体 |
| 2.19 | 换模型时思考档位被清空（回到跟随模型默认），因为把一家的思考参数带到另一家会被直接拒。 | `reference/agents/packages/host/src/modules/session/service.ts:89-91`（`setModel` 同时写 `thinkingLevel: null`）；`reference/agents/packages/host/src/modules/api/session.ts:226-228` | 4.2（「思考深度…换模型时它被清空」） | `packages/sdk/src/session/Sessions.ts` 的 `setModel()`：换模型而没在同一次里给档位 → 那一格写 `null`（旧档位是上一台模型的事实，不带到新模型上）；只改档位时按给的值写，`null` 是显式的「清掉」。判据 `vslice` 21.4 |
| 2.20 | 换思考档位同样就地刷新，不重建 agent；模型没有那一档时当场拒掉并列出可选档位。 | `reference/agents/packages/host/src/modules/api/session.ts:244-273`、`:340-366`（两种拒因各一句） | 4.2（思考深度「要重建」那一格 + 4.1 的「改的是不是构造参数」判据） | `packages/sdk/src/session/Sessions.ts` 的 `checkedLevel()`：核的是**改完之后的那台模型**的 `reasoningLevels`；不在表里是 `invalid-params` / `thinking-level-invalid`（句子列出可选那几档），模型根本没声明档位是 `thinking-level-unavailable`（一律拒，不静默收下）。细节里带 `levels` 数组。判据 `vslice` 21.1–21.3 |
| 2.21 | 改助手定义引起的那一次重装，界面上要提前说清代价：正在写的那一段内容会断。 | `reference/agents/packages/host/src/modules/agent/reload.ts:39-40`（注释：重装会中止在途写入，「正在写的内容会断」是给用户看的代价） | 4.2（「全局改…把代价说清（正在写的内容会断）」） | 由 `cli` 仓承担：本仓给 `config.agents.update` 与 `definition.changed`；重装无条件发生在 `packages/sdk/src/definition/reload.ts:68` 的 `Sessions.restart()`，「正在写的那一段会断」这句代价在客户端说 |
| 2.22 | 重装之后输出闸保持原样：重装前关着，重装后还是关着（闸是用户的决定，不属于执行体）。 | `reference/agents/packages/host/src/modules/agent/reload.ts:42-44`、`:63-80`（杀之前读、装好之后关回去） | 4.2（「重建之后暂停保留」） | `packages/sdk/src/session/Sessions.ts:1165` 的 `restart()`：拆之前先读两道闸（`:57` 的 `SessionGates`），交给 `wake()` 的 `gates`，由 `bootstrap()` 在起跑之前关回去（`:1100`、`:1334`） |
| 2.23 | 输入闸关门只发生在终结那一刻（停止 / 杀死），此后往这段会话投话会直接报「已关门」，不是排队等。 | `reference/agents/packages/core/src/Agent.ts:953-980`（`isInboxInputPaused` 唯一生产者是 `stop` / `kill`）；`reference/agents/packages/core/src/Agent.ts:988-998`（关门后不再打开） | 4.1（输入闸「外面的话收不收」开 / 关；死活与两个闸是分开的维） | `packages/sdk/src/session/Session.ts:516` 一带（`kill()` / `stop()` 关门先关输入闸）+ `packages/core/src/Agent.ts` 的 `pauseInboxInput()`（输入闸唯一写入口）；关掉之后再投话，`session.push` 在活物不在时回 `not-found` + `session-missing`，不是排队 |
| 2.24 | ⚠️已改口 旧版在 agent 跑着的时候把 `/model`、`/think`、`/back`、`/handoff`、`/migrate` 一律直接拒掉，提示「处理中不可用」。 | `reference/cli/src/commands/registry.ts:17,25-26,33-34`（`needsIdle` 五条）；`reference/cli/src/commands/handlers.ts:1274-1281`；`reference/cli/src/i18n/zh.ts:127-129` | 判词在 4.2「有上游默认、会话可覆盖」那张表：模型与思考深度改成「它忙时二次确认；闲/暂停直接换」，并见 4.5「二次确认要能先给代价、再真做」。不是要搬回去的行为 | 判词：这条旧行为已改口 —— 4.2 那张表把模型与思考深度改成「它忙时二次确认；闲/暂停直接换」，4.5 管二次确认怎么先给代价。已改口，不许搬回 |
| 2.25 | ⚠️已改口 旧版对外那三格的第三格叫「待取」（`queued`），显示在状态栏与 `/sessions` 列表里。 | `reference/cli/src/i18n/zh.ts:12,210`；`reference/agents/packages/core/src/AgentNS.ts:246`（`type AgentState = "working" \| "queued" \| "idle"`） | 判词在 第三格改叫 `pending`（「还有输入没被取走」） 与 `TRD.md` §11（对外三格 `working` / `pending` / `idle`，含义是「还有输入没被取走」）。名字要换，含义不变 | 判词：第三格已改名 `pending`（`packages/core/src/Agent.ts:1411` 的 `setState(... "pending")`、`packages/sdk/src/session/records.ts` 的 `state` 三档），名字换了、含义不变（还有输入没被取走）。已改口，不许搬回 |

本节 25 行；`⚠️已改口` 2 行（2.24 忙时拒绝、2.25 `queued` 改名）；盘点时的 PRD 缺口 2 行（2.9 杀死代价文案、2.17 排队区「两条 + 另有 N 条」的摆法）。

## 三、两条阈值：软线交接、硬线防护

| 编号 | 行为 | 证据 | PRD 落点 | 新落点 |
|---|---|---|---|---|
| 3.1 | 量的东西是「这一次请求将要带上去的输入用量」（上一次回答回来的 `prompt_tokens`），不是记忆有多长、也不是百分比。 | `reference/agents/packages/sdk/src/runtime/lastPromptTokens.ts`（全仓唯一读法：最近一条带用量的回答）；`reference/agents/packages/sdk/src/agent-plugins/ContextGuardPlugin.ts:61-64`；`reference/agents/packages/sdk/src/agent-plugins/AutoMigratePlugin.ts:124-126` | 4.2「两条线的口径」（「量的都是请求前的输入用量（绝对值）」） | `packages/sdk/src/session/usage.ts` 的 `lastPromptTokens(messages)`：倒着找最近一条带 `usage` 的 assistant，交回 `prompt_tokens`；历史里没有就 `undefined`（不是 0）。**不另存计数**——同一条事实一个读法。判据 `core-tools` 57/58 |
| 3.2 | 软线（交接阈值）到了就触发交接：这一段自己接着往下走，用户不用敲任何命令。 | `reference/agents/packages/sdk/src/agent-plugins/AutoMigratePlugin.ts:124-143`（`promptTokens > handoffTokens` → `service.migrate(...)`） | 4.2（「到了怎么办：触发交接 —— 原地交接，接着往下走」） | `packages/sdk/src/handoff/Auto.ts`（`autoHandoffHooks()` 的 `onIdle`：用量越过软线就起一趟换手，用户不用敲任何命令） |
| 3.3 | 硬线（防护阈值）到了就不发这一次请求：请求压根没出去，历史里一个字都不多。 | `reference/agents/packages/sdk/src/agent-plugins/ContextGuardPlugin.ts:56-71`（返回字符串＝拒，注释写明「这一次请求压根没发出去」） | 4.2（「到了怎么办：这次请求不发，中断」） | `packages/sdk/src/plugins/guard/Guard.ts` 的 `Guard.judge()`（`packages/sdk/src/plugins/guard/index.ts` 的 `install` 把它挂成 `innerLoopStart` 那一档的中间件，返回字符串＝拒绝）：现读 `lastPromptTokens(agent.messages)`，`used >= guard` 就交回那一句，这一次请求压根不出去（判据 `core-tools` 61 / `vslice` 19.1：假端点 0 请求） |
| 3.4 | 出厂的两个数是上下文窗口的 40%（交接线）与 80%（防护线），落到具体模型上是绝对值，写多少就是多少，不做倍数换算。 | `reference/agents/packages/sdk/src/config/constants.ts:20-21`（主 agent：`{ handoff: 400_000, guard: 800_000 }`）、`:47-48`（subagent 同口径）；`reference/agents/docs/zh/handoff.md:14`（「出厂口径是窗口的 40% 与 80%…不做倍数换算」）；`reference/cli/docs/zh/configuration.md:57` | 4.2（「出厂值：窗口的 40%（交接线）与 80%（防护线）—— 这一对的比例是 2」） | `packages/sdk/src/config/factory.ts:351`、`:395`（`{ handoff: 400_000, guard: 800_000 }`）；`packages/sdk/src/handoff/thresholds.ts` 的 `thresholdsOf()` 只拿绝对值判线，没有倍数换算 |
| 3.5 | 自定阈值时的建议是硬线明显大于软线（文档口径 ≈ 1.5 倍），两个数各自可设，不是硬绑。 | `reference/agents/packages/sdk/src/agent-plugins/ContextGuardPlugin.ts:24-27`（「两条线都是绝对值，`guard` 应当明显大于 `handoff`，交接回合的额外请求才有余量」） | 4.2（「建议硬线 ≈ 软线 × 1.5；两个数各自可设，不是硬绑」） | 判词：这一句是给写文档的人的**建议**，不是代码行为。代码只保证「两个数各自可设」（`session.updateThresholds` 两格都收 `number` 或 `null`，也不校验硬线必须大于软线；表与实现在 `packages/sdk/src/plugins/guard/procedures.ts`，写行为 `Guard.updateThresholds`），「≈1.5 倍」不该由代码判 |
| 3.6 | 撞上硬线时用户不是只看到「它没动」：界面上留一条会话内通知，把用掉的量与那条线的值写成两个数字，并说清接下来可以做什么。 | `reference/agents/packages/host/src/modules/agent/guard-notice.ts:82-92`（`guard_blocked` 通知，正文含「输入用了 {used} tokens，超过了防护阈值 {guard}」与「换模型、调高防护阈值或者新开一段会话之后可以接着试」） | 4.2（「撞线的原因要说给人听…把用掉的量与那条线的值写成两个数字」） | `packages/sdk/src/plugins/guard/Guard.ts` 的 `Guard.judge()` + `packages/sdk/src/notice/Notices.ts`：撞线写一条**会话级、永久**的通知（`code: "guard_blocked"`、`durationMs: null`），正文带两个数（这一次要带上去的输入用量、防护线是多少）与三条出路（换模型 / 交接 / 清历史，句子在 `packages/sdk/src/shared/hardLine.ts` 的 `blockedSentence()`）。判据 `vslice` 19.1/19.2 |
| 3.7 | 连着撞同一对数字只留一条通知；护栏放行过一次之后重新算，下次再撞说新的一条。 | `reference/agents/packages/host/src/modules/agent/guard-notice.ts:33-39`（注释）、`:55-65`（放行即清掉上一对）、`:75-76`（数与阈值都没变就不再说） | 4.2（「连着撞同一对数字只说一条…护栏放行过一次之后重新算」） | `packages/sdk/src/plugins/guard/Guard.ts` 的 `Guard.books`（按 `sessionId` 记的簿子，`Book.reported` 那一格，`:49-53`、`:80`）：同一对（用量, 线）不再写第二条；**线变了算新的一对**会写新的；放行一次（`used < line`）就忘掉上一条（`book.reported = undefined`）。判据 `core-tools` 62 |
| 3.8 | 那条撞线通知是永久的，留到用户自己清：不改阈值、不换模型，下一句话还是被拒，这条得有机会读到。 | `reference/agents/packages/host/src/modules/agent/guard-notice.ts:86-87`（`durationMs: null`，注释说明理由） | 4.5（通知「带持续时间：给秒数就到点自己消失，不给就是永久、只能手动清」） | `packages/sdk/src/plugins/guard/Guard.ts` 的 `Guard.judge()`：那条通知写 `durationMs: null`（永久，留到用户自己清） |
| 3.9 | 硬线是「直接报错」，不做任何兜底：不发出去让厂商回错，也不是警告之后放行。 | `reference/agents/packages/sdk/src/agent-plugins/ContextGuardPlugin.ts:41-50`（为什么是「返回字符串」而不是抛错：抛错会把整个循环弄死）、`:66-70` | 4.2（「撞上硬线 = 直接报错…不做任何兜底」）；4.5（「硬线不提问」） | `packages/sdk/src/plugins/guard/Guard.ts`：拒绝的形状是一句字符串（`Guard.judge()` 的返回值，`plugins/guard/index.ts` 原样交给那一档），不是抛错、不是降级——可观察判据是「端点 0 请求 + 一条通知」，不是一次 HTTP 错误。判据 `core-tools` 61 |
| 3.10 | ⚠️已改口 旧口径曾写「交接那一次请求，硬线让路（谁设的限谁让路）」。 | 实现在 `reference/agents/packages/sdk/src/runtime/HandoffService.ts:802-805`（「上下文上限检查在交接回合同样生效，不放宽」）；`reference/agents/packages/sdk/src/agent-plugins/ContextGuardPlugin.ts:35-39`（明写「这里没有、也不该有『交接回合让行』的开关」）、`:58-59` | 判词在 4.2「两条线的口径」：「交接那一次请求也不让路 —— 硬线照旧拦，要避免撞线就把阈值配得够宽」，并见 1.4 末段（「此前写的『谁设的限谁让路』是旧版的读法，已作废」）。reference 本身就是不让路，别按旧口径搬 | 判词：旧口径「交接那一次请求硬线让路」已作废 —— `plugins/guard/Guard.ts` 的 `Guard.judge()` 每次 `innerLoopStart` 照判（`plugins/guard/index.ts` 把它挂成那一档中间件），`handoff/Auto.ts` 第 ④ 条明写撞硬线时连问都不问，代码里没有让路开关。已改口，不许搬回 |
| 3.11 | 这道线罩住所有层级的委派：subagent 身上装的是同一颗护栏、同一个阈值，subagent 再往下派（孙级）同样被罩住。 | `reference/agents/packages/sdk/src/agent-plugins/SubAgentGuardInstallerPlugin.ts:48-65`（`onSubAgentStart` 里给 subagent 装 `ContextGuardPlugin`，并把自身递归装上去） | 3.7（「这道线要罩住所有层级的委派（subagent、孙 Agent），只护主会话等于没护」） | `packages/sdk/src/subagents/SubAgentTool.ts:68`（每个子执行体都 `child.use(hardLineOf(sub.tokenThresholds.guard, app.notices.t))`）；它自己也按 `subagent` 形态装配，孙级同理；那一颗护栏的唯一实现在 `packages/sdk/src/shared/hardLine.ts` |
| 3.12 | 被拦下的那一层是软停：越界的那个死掉，用户正在用的这段会话继续，界面照常可用。 | `reference/agents/packages/sdk/src/agent-plugins/SubAgentGuardInstallerPlugin.ts:24-33`（拒绝是「这一次请求没发出去」，委派工具照常收尾、父 agent 拿到子 agent 已装好的历史） | 3.7（「被拦下的那一层是软停：越界的那个死掉，用户的会话继续」） | `packages/sdk/src/subagents/SubAgentTool.ts:68`（每个子执行体都 `child.use(hardLineOf(sub.tokenThresholds.guard, app.notices.t))`）+ `packages/sdk/src/shared/hardLine.ts`：拒的是那一次请求，子执行体照常收尾、父那一段接着跑 |
| 3.13 | 除了这两条用量线，别的上限一个都不设：不设「最多跑多久」，不设「最多调几次工具」。 | `reference/agents/packages/sdk/src/agent-plugins/SubAgentGuardInstallerPlugin.ts:22`（「不设循环次数上限，不设工具调用次数上限」）；`reference/agents/packages/sdk/src/agent-plugins/ContextGuardPlugin.ts:8-11`（语义只有一条，没有倍数、没有放宽档） | 3.7 末条、4.2 末条（「除了这两条用量线，别的上限一个都不设」） | 判词：这一条是「不设」，代码里没有可点的落点。判据是全仓零命中（`maxIterations` / `maxTurns` / `maxToolCalls` / `maxSteps` 四个词在 `packages/core/src` 与 `packages/sdk/src` 里一处都没有），判定只走 `plugins/guard/Guard.ts` 与 `handoff/thresholds.ts` 这一对用量线 |
| 3.14 | 改阈值不用重建 agent：每次判定现读，用户刚调到线下的那一次立刻按新值算。 | `reference/agents/packages/sdk/src/agent-plugins/ContextGuardPlugin.ts:11-15`（`guardTokens` 可以是 getter，每次判定现读）、`:53-59`；`reference/agents/packages/host/src/modules/agent/guard-notice.ts:72-73`（阈值现读，通知里不写旧数字） | 4.2（「交接阈值 / 防护阈值：不用重建，不问」） | `packages/sdk/src/plugins/guard/Guard.ts:105-109` 的 `Guard.judge()`：判线那一刻现取一次 `thresholdsOf`（三层折：会话行 > 定义 > 出厂，`handoff/thresholds.ts`），不在挂上去那一刻算成数；`await definitions.load()` 之后同一段执行体下一轮按新值算（执行体没重建）。判据 `core-tools` 63 |
| 3.15 | 软线是在「这一段彻底闲下来」那一拍才动手，不是「这一批跑完」那一拍：队列里还压着东西时不交接。 | `reference/agents/packages/sdk/src/agent-plugins/AutoMigratePlugin.ts:79-96`（为什么落 `onIdle`：内循环可能还要跑工具、队列里可能还压着别的投递）、`:115-122` | 4.4（「交接不按住正在跑的东西，只在它闲着的时候发起」＋ 四条判据） | `packages/sdk/src/handoff/Auto.ts` 的 `onIdle`（只挂这一档：这一段彻底停下来、队列也空了那一拍才动手，队列里压着东西时它不会闲） |
| 3.16 | 交接这一趟本身不会再触发一次交接（否则会交接触发交接、无限递归）。 | `reference/agents/packages/sdk/src/agent-plugins/AutoMigratePlugin.ts:87-91,121-122`（`service.handingOff` 为真就让行） | 3.6（「不递归：交接本身不触发另一次交接」） | `packages/sdk/src/handoff/Auto.ts` 第 ① 条（`app.sessions.isHandingOff(target.sessionId)` 为真就 `return undefined` 让行 —— 交接那一趟自己也会让这一段闲一次，不挡就是无穷递归） |
| 3.17 | 硬线拦下之后「用户拒绝交接、继续聊」的含义是：聊到撞硬线为止；撞了之后要么交接、要么换模型、要么新开一段。 | `reference/agents/packages/sdk/src/agent-plugins/ContextGuardPlugin.ts:66-70`（撞线即拒，没有别的出口）；`reference/agents/packages/host/src/modules/agent/guard-notice.ts:88-91`（给用户的三条出路） | 4.2（「所以『用户拒绝交接后继续聊』要读成：聊到撞硬线为止」） | 判词：这一句是 3.6 与 3.9 的解释（撞线之后只剩三条出路），不是独立行为；三条出路就在 `packages/sdk/src/shared/hardLine.ts` 的 `blockedSentence()` 那句话里，没有第二处实现要搬 |

本节 17 行；`⚠️已改口` 1 行（3.10 交接那次请求「让路」的旧口径）；盘点时的 PRD 缺口 0 行 —— 17 条在今天的 PRD 里都有落点（本节是本轮 PRD 补得最齐的一节）。

## 四、交接：执行者、三选一、输入往哪走、取消与提交点、存档会话

| 编号 | 行为 | 证据 | PRD 落点 | 新落点 |
|---|---|---|---|---|
| 4.1 | 写这份交接文档有两种执行者：自交接（该会话自己的 agent 停手后接着写，默认，上下文完整、能用工具核实真实状态）与独立摘要（另起一次调用，喂进去序列化后的历史，便宜、确定、保真度低）。 | `reference/agents/packages/sdk/src/runtime/HandoffService.ts:283`（`defaultMode = mode ?? "self"`）、`:656-667`（两条分支）、`:421-430`（`serializeMessages`，只有摘要那一路用） | 3.6「两种执行者」表；4.4「谁写这份文档，两种写法」表 | `packages/sdk/src/handoff/Document.ts` 的 `HandoffMode`（`self` / `summary`）与 `:791` 的缺省 `self`；`summary` 那一档走 `summarize()`（另起一次不带工具的调用、喂序列化历史） |
| 4.2 | 申请哪个执行者就跑哪个，不做任何降级：自交接写不出来就是这一趟失败（开闸、退出交接状态、告诉用户失败），不会偷偷换成摘要继续。 | `reference/agents/packages/sdk/src/runtime/HandoffService.ts:651-653`（「这里不更换执行者」）、`:837-840`（没写出可用文档就抛错）；`reference/agents/packages/host/src/modules/handoff/service.ts:372-382`（收口没有降级支） | 3.6（「不做任何降级」）；4.5（「选『自交接』而它写不出来时：这一趟就是失败」） | `packages/sdk/src/handoff/Document.ts:501`（`self` 那一路没有写文件那把手就不接着跑，注释写明「不退化成 `summary`」）+ `runDocument()` 的三档收场：写不出来就是这一趟失败 |
| 4.3 | 装不下时（撞软线）用户看到一张三选一的表：自交接 / 独立交接 / 不交接，默认高亮自交接；没有「跳过」「关掉」「这次不答」这类旁路——不做某个动作本身就是「不交接」那一项。 | `reference/agents/packages/host/src/modules/handoff/service.ts:588-631`（一格枚举，`enum: ["self","summary","no"]` 与三条文案）、`:573-587`（注释：没有旁路）；`reference/agents/packages/host/src/modules/form/types.ts:11-14`（三态作答，Esc 关掉＝`cancel`） | 4.5「三道选项，没有『不答』」 | `packages/sdk/src/form/`（`types.ts` 一张表的形状、`registry.ts` 的登记表、`procedures.ts` 的 `form.list` / `form.answer`）；出表那一处是 `packages/sdk/src/handoff/Ask.ts` 的 `handoffModeSchema`（一格枚举 `self` / `summary` / `no` + 三条 `enumNames`，`blocking: false`、`buttons: []`），触发在 `packages/sdk/src/handoff/Auto.ts` 的 `onIdle`。没有旁路：只有 `accept` 带数据，`decline` 与 `cancel` 都由 `Ask.ts` 的 `choiceOf` 折成「不交接」。**三套尺子还没有这一域**（`scripts/` 这一轮不动），要落判据另记在 [`TODO.md`](TODO.md) |
| 4.4 | 同一段会话上同时只挂一张这样的表：撞线可能连着来，用户没答时后来的人等的是同一张，不会摞两张一模一样的。 | `reference/agents/packages/host/src/modules/handoff/service.ts:579-580`（注释）、`:588-628`（`asking` 复用同一个 promise） | 缺（PRD 只说「问一次」，没写「同时只挂一张」）；建议进 4.5 | 「一段一张」落在登记表上，不落在交接那一侧：`packages/sdk/src/form/registry.ts` 的 `hanging` 那一格与 `create` 里那句「这一段已经挂着一张就把那一张交回去」，撞两次线 `form.list` 仍只有一张、id 不变。「两趟 `onIdle` 只开一趟交接」落在 `packages/sdk/src/handoff/Ask.ts` 的 `running` 那一格 |
| 4.5 | 答「不交接」之后，这一段不再问第二次：选择被记成这段的处理策略（自动交接开关关掉），继续聊到撞硬线为止。 | `reference/agents/packages/host/src/modules/handoff/service.ts:556-571`（`declined` + `update({ autoHandoff: false })`）、`:198`（`declined` 只在内存里） | 4.4（「用户选了不交接 → 把选择记成该会话的处理策略…目前答案不持久化，所以会话复活后照样还会问」） | `packages/sdk/src/handoff/Ask.ts`：`declined` 是按根记的内存格（`noteDeclined` 写进去），同一拍把行上的 `autoHandoff` 写成 `false`（`Sessions.patch`，与旧版 `update({ autoHandoff: false })` 同一笔）。答案不落库，重启之后照样会问一次（与旧版同一句） |
| 4.6 | 命令里可以直接点名执行者（`/handoff self`、`/migrate summary` 这类），点了就不再弹那道题；给了不认识的值就回一句列出可选项。 | `reference/cli/src/commands/handlers.ts:1005-1021`；`reference/cli/src/i18n/zh.ts:289`（`cmd.handoff.unknownMode`：可选 self / summary）；`reference/agents/packages/host/src/modules/handoff/service.ts:261-266`（显式给了 mode 就不问） | 4.4（「触发交接的那两条命令都可以直接点名执行者」） | 由 `cli` 仓承担：本仓给 `handoff.start`（入参 `{ sessionId, mode?, kind? }`，`packages/sdk/src/handoff/procedures.ts`）；命令里怎么点名执行者、给了不认识的值怎么列可选项，在客户端 |
| 4.7 | 交接期间只关输出闸、不关输入闸：别人投进来的话照常进 inbox 排着，这一任在写文档、不取，交接一完成就开闸按原顺序接着跑。 | `reference/agents/packages/host/src/modules/handoff/service.ts:386-391`（收口时 `resumeInboxOutput()`）、`:372-382`（开闸只能在收口这一处）；`reference/agents/packages/sdk/src/runtime/HandoffGuardPlugin.ts:48-50`（指令被取走那一拍关输出开关） | 4.4「交接期间，输入往哪走」；4.1「与旧版的不同」第一行 | `packages/sdk/src/handoff/Document.ts` 的 `closeGateForTrip()`（交接这一趟只关输出闸，输入闸一个字节不碰）+ `Sessions.beginHandoff()`：期间投进来的话照常进队列排着 |
| 4.8 | 交接期间界面拦住人：输入框不能打字、没有发送按钮、只留一个中断；硬要发的话回一句「正在交接，该消息未发送。Esc 放弃交接并恢复到交接前状态」。 | `reference/cli/src/tui/screens/chat.tsx:387`（`typeIntoDraft` 在交接中变成空操作）、`:495-496`（发送被拦 + 那条提示）、`:885-889`（Esc 放弃交接）；`reference/cli/src/i18n/zh.ts:63-64` | 4.4（「交接期间不干扰交接执行，界面上唯一的按钮是中断；没有发送按钮，输入框不给打字」） | 由 `cli` 仓承担：本仓给 `handoff.status`（`handingOff`）与 `session.update` 流上 `_handoff` 那一片；输入框不给打字、没有发送按钮、那句「正在交接，该消息未发送」在客户端 |
| 4.9 | 交接期间界面要直说「正在交接」，阶段行写的就是这四个字。 | `reference/cli/src/session-phase.ts:12-13`；`reference/cli/src/i18n/zh.ts:47` | 4.4（「界面上要直说『正在交接』，并说明你的话会交给下一段」）。reference 里只有前一句，没有"你的话会交给下一段" —— 这是实现待补，归 `TODO.md`，不是需求缺口 | 由 `cli` 仓承担：本仓给 `handoff.status` 与 `session.update` 流上 `_handoff { handingOff }` 那一片；阶段行那四个字在客户端 |
| 4.10 | 用户按中断就是放弃交接：记忆回到交接前那一份、不多出存档会话、新 agent 没有起来，写了一半的文档删掉，界面说「交接已中断，已退回交接前的状态」。 | `reference/agents/packages/sdk/src/runtime/HandoffService.ts:687-694`（取消统一回退）、`:696-712`（截消息）、`:606-613`（删未写完的文档）；`reference/agents/packages/host/src/modules/handoff/service.ts:449-456`；`reference/cli/src/i18n/zh.ts:64` | 4.4（「中断 = 回滚到交接前」）；3.6（「取消必须真的回到交接前」） | `packages/sdk/src/handoff/Document.ts` 的 `runDocument()` 取消那一档（`rollbackSwap()` 截掉这一趟多出来的消息、连那份写了一半的文档一起丢）+ 过程 `handoff.cancel`；通知码 `handoff_cancelled` |
| 4.11 | 中断回滚之后这一段停在暂停状态（输出闸关着）——不替用户按「继续」。 | `reference/agents/packages/host/src/modules/handoff/service.ts:435-452`（`cancel()` 显式 `pauseInboxOutput()`，注释写「开开关等于替用户按了继续」） | 4.4（「中断回滚后保持暂停状态（输出闸关着）」） | **判词（2026-12-14 仓主裁定）**：回滚一定是用户行为（只有人按中断才会回滚），所以回滚之后输出闸**保持关着** —— 不许因为别的事件接着跑，那才是真 BUG。代码今天在 `packages/sdk/src/handoff/Document.ts:882-890` 反过来做（「这一趟关过的闸，收口照它开回来」），要改：取消 → 停在暂停；成功 → 开闸（4.25）；失败 → 开闸（按 4.25「只有中断回滚才停在暂停」） |
| 4.12 | 交接成功后新一代不用等人说话就开工：宿主投一条「去读那份文档接着干」的指令给它，这条指令的来源标签与交接指令本身分开标。 | `reference/agents/packages/sdk/src/runtime/HandoffService.ts:384-400`（指令正文）、`:863-877`（`priority: "high"`，`source.label = "handoff-resume"`）、`:47` | 4.4（「交接完成之后，新一代不用等人说话就开工」） | `packages/sdk/src/handoff/Document.ts` 的 `pushResumeInstruction()`（换手成功之后往新记忆里投那条「接着干」）+ `packages/sdk/src/handoff/Swap.ts:110` 的 `HANDOFF_RESUME_SOURCE_LABEL`：与交接指令自己的 `HANDOFF_SOURCE_LABEL`（`Document.ts:96`）分开标 |
| 4.13 | 新一代看到的断点消息只带文档路径、不带正文，而且它是隐藏的（不进用户看的转录，但照常进上下文）。 | `reference/agents/packages/sdk/src/runtime/HandoffService.ts:402-419`（`role: system` + `hidden: true`，正文就是路径） | 3.6（「接手的那一代收到的断点消息只带路径」）；4.4（「断点消息的形状」） | `packages/sdk/src/handoff/Swap.ts:91-96` 的 `breakpointMessage()`：正文只有那份文档的路径，`hidden: true`（不画给用户看、照常进上下文） |
| 4.14 | 文档落在项目里：`<项目>/.ai-zen/handoffs/<YYYYMMDD-HHmmss>.md`，名字只到秒、不带会话 id。 | `reference/agents/packages/host/src/modules/handoff/service.ts:689-700`（`join(workspace.cwd, ".ai-zen", "handoffs")`）；`reference/agents/packages/sdk/src/runtime/HandoffService.ts:327-339`（文件名格式） | 3.6（「落在项目里…名字只到秒、不带会话 id」） | `packages/sdk/src/handoff/Document.ts:260` 的 `handoffDir()`（`join(workspace.cwd, ".ai-zen", "handoffs")`）+ `handoffPlan()`（`:350-369`，文件名由 `createHandoffFileName(now())` 给到秒、不带会话 id） |
| 4.15 | 文档的结构由模板定，模板放在 `handoff` 这个技能文件里；读不到那份技能时用内置的最小兜底模板，交接照样能跑。 | `reference/agents/packages/sdk/src/runtime/HandoffService.ts:997-1006`（先读 `handoff` 技能，读不到回落）；`reference/agents/packages/sdk/src/config/factory-skills.ts:2,9-26`（兜底模板全文与九个小节） | 3.6（「结构由模板定，模板在 Skill 文件里，不在代码里…读不到模板时有内置的最小兜底」） | 技能里那一份模板优先：`packages/sdk/src/handoff/Document.ts` 的 `handoffTemplateOf()` 按四层目录（`skills/SkillSource.ts` 的 `skillDirs`，近层优先）读 `handoff` 那个技能的 `SKILL.md`，读不到才用 `FALLBACK_HANDOFF_TEMPLATE`（同一文件，注释里写明它是兜底那一份）。两处调用（`summarize` 与 `writeBySelf`）都走它；不缓存，改完技能下一次交接就生效 |
| 4.16 | 写出来的文档不到 400 字节，算「没写出来」：这一趟失败，不会把一份半截文档当成交接读进去。 | `reference/agents/packages/sdk/src/runtime/HandoffService.ts:285-286`（`minHandoffBytes = 400`）、`:831-840`（判文件是否就绪） | 4.4（「文档够不够长（不到 400 字节算没写出来）」） | `packages/sdk/src/handoff/Document.ts:90` 的 `MIN_HANDOFF_BYTES = 400` + `writtenBytes()`（`:737-757`：不到下限就把那份半截文件删掉再报「没写出可用的文档」） |
| 4.17 | 交接那一回合只放行「写这份文档」这一个写动作：`edit` / `batch_edit` / `rm` / `rename` / `mkdir` / `copy` 被软拒，原因作为工具结果回给模型，它自己转回正题；`exec` 挡不住，这不是沙箱。 | `reference/agents/packages/sdk/src/runtime/HandoffGuardPlugin.ts:33-58`（门与边界，含「挡不住 exec」）、`:60-69`（被拒的六个写工具） | 3.6（「交接回合只放行写这份文档」全段，含「拒绝是软的」「挡不住 exec，不是沙箱」） | `packages/sdk/src/handoff/Gate.ts`（`onToolStart` 只放行写那份文档的 `write`；`edit` / `batch_edit` / `rm` / `rename` / `mkdir` / `copy` 一律软拒并回一句引导）；`exec` 挡不住，文件头「边界（这不是安全边界）」写着 |
| 4.18 | 交接失败时记忆回滚到交接前、不多出存档会话；交接期间 inbox 收到什么就是什么（不退回、不作废、顺序不变），界面留一条永久的失败通知说清原因。 | `reference/agents/packages/host/src/modules/handoff/service.ts:400-411`（`handoff_failed`，`durationMs: null`，原因原样带上） | 4.4（「交接失败 = messages 回滚到交接前…inbox 收到什么就是什么。告诉用户就行」） | `packages/sdk/src/handoff/Document.ts` 的 `runDocument()` 失败那一档（`rollbackSwap()` 退回交接前 + 一条 `durationMs: null` 的 `handoff_failed` 通知）；交接期间 inbox 一条不碰（`Gate.ts` 只拦工具、不动队列） |
| 4.19 | 有一条线之后不能撤：文档写好并通过校验（这一步跨过去就视为已提交），此后的取消不再回退，避免留下「旧的已存档、新的已上岗」的第三种状态。 | `reference/agents/packages/sdk/src/runtime/HandoffService.ts:669-671`（最后一个取消检查点，注释「跨过这一步即视为已提交」）、`:465-468` | 3.6（「有一条线之后不能撤…这是提交点」）；4.4（对应的是「记忆已经换过」） | `packages/sdk/src/handoff/Document.ts:392`（`runDocument()` 里最后一个取消检查点：「跨过这一步即视为文档已提交」，此后的取消不再回滚） |
| 4.20 | `/handoff` 只写文档：记忆一个字不动、不建存档会话、不换执行体；写完在界面上留一条永久的「交接文档已写到 <路径>」。 | `reference/cli/src/commands/handlers.ts:1025-1028`；`reference/cli/src/i18n/zh.ts:243,290`；`reference/agents/packages/host/src/modules/handoff/service.ts:414-433`（`handoff_document`，`durationMs: null`） | 3.6（「`/handoff` 只写文档（不换记忆、不建存档会话、不换执行体）」）；4.4 | `packages/sdk/src/handoff/Document.ts` 的 `kind: "document"` 那一档（`writeDocument()` 只写文档，记忆、存档会话、执行体一个字节不动；`DEFAULT_HANDOFF_KIND` 是 `swap`，这一档要调用方开口）+ 收口那条 `handoff_document` 永久通知（带路径） |
| 4.21 | `/migrate` 写完文档就换手：这一段换成新上下文，原来那段存成一段新会话；开始时就告诉用户「完成后这一段会换成新上下文」。 | `reference/cli/src/commands/handlers.ts:1030-1033`；`reference/cli/src/i18n/zh.ts:244,291` | 3.6（「`/migrate` 写文档并立刻换手」） | `packages/sdk/src/handoff/Document.ts` 的 `kind: "swap"` + `packages/sdk/src/handoff/Swap.ts` 的 `commitSwap()`（存档行 + 断点 + 换记忆）；收口那句通知写清「记忆已换手，旧记忆成为存档会话 <id>」 |
| 4.22 | 存档会话就是一段普通会话：能打开、能翻、能搜、能删、能接着说（从那份旧记忆往下走）；删除上没有任何「存档」特例。 | `reference/agents/packages/host/src/modules/session/remove.ts:43-83`（删会话只有一条路，没有存档分支）；`reference/agents/packages/host/src/modules/handoff/service.ts:480-498`（存档就是一行普通会话行） | 4.4（「它就是一段普通会话…『存档』不是一个类型」＋「删除上没有存档特例」） | `packages/sdk/src/handoff/Swap.ts:196`（存档行走的是 `Sessions.register()`，与用户建的会话同一张表、同一形状）+ `packages/sdk/src/session/Sessions.ts` 的 `delete()`（删除只有这一条路，没有存档分支） |
| 4.23 | 存档那一行的名字沿用原名（不拼任何展示文本），「它是存档」由会话行上的名字来源说，列表据此标一句「（存档）」；它的创建时间是交接那一刻，所以按自己的时间排在列表里。 | `reference/agents/packages/host/src/modules/handoff/service.ts:480-498`（`name: session.name`、`nameSource: "handoff"`、`createdAt: at`）；`reference/cli/src/i18n/zh.ts:219`（`cmd.sessions.archived` = 「{name}（存档）」）；`reference/agents/packages/host/src/modules/session/types.ts:7-8`（注释记着老代码把「已存档_」烘进名字） | 4.4（「它有自己的 id、自己的一份名字（原名的拷贝，名字里不拼接任何展示文本）」）。旧做法是把前缀烘进名字，已作废 —— 判词就在这一节 | `packages/sdk/src/handoff/Swap.ts:50-70`（`buildArchiveRow()`：`name: row.name`、`nameSource: "handoff"`、`createdAt = updatedAt = 交接那一刻`），名字里不拼展示文本 |
| 4.24 | 交接不动会话 id、不动会话行：名字、项目、助手、模型、思考档、两条阈值、自动交接开关、血缘全都不变，只有更新时间会动。 | `reference/agents/packages/host/src/modules/handoff/service.ts:500-513`（换的只有记忆；原会话行 `update(sessionId, {})`）；`reference/agents/packages/sdk/src/runtime/HandoffService.ts:443-490` | 4.4（「id 不变」「会话行一个字都不改」）。旧口径「旧 id 归存档、新 id 归接手的那一代」已作废，判词在 4.4「与旧版的不同」表 | `packages/sdk/src/handoff/Swap.ts:223`（原会话这一行只动了 `updatedAt`，而那一格不进视图的语义）；换的只有记忆 |
| 4.25 | 交接完成后这一段是开闸状态，不恢复交接前有没有关过闸；只有中断回滚才停在暂停。 | `reference/agents/packages/host/src/modules/handoff/service.ts:386-391`（成功收口一律 `resumeInboxOutput()`） | 4.4「与旧版的不同」末行（「交接完要不要恢复交接前的暂停：不恢复」） | `packages/sdk/src/handoff/Document.ts:882-890`（`closedGate`：这一趟关过的闸由这一趟开回来；判据是「这一趟关的」，不是「此刻还在不在交接态」）。**与 4.11 的裁定一起改**：只在这一趟是「成功 / 失败」时开回来，用户中断那一路不开（见 4.11） |
| 4.26 | ⚠️已改口 旧版交接那一回合（几 KB 的指令、工具调用、回执）留在记忆里，用户可以接着让它打磨同一份文档。 | `reference/agents/packages/sdk/src/runtime/HandoffService.ts:432-441`（`handoff()` 的注释明写「不清理历史…用户可以继续让 agent 打磨这份文档」）；`reference/agents/packages/host/src/modules/handoff/service.ts:521-529`（只有换手那一档抑制落库，只写文档那一档照常落库） | 判词在 4.4「这条让旧版一个能力作废…新版每次都是干净的一次性 agent —— 要打磨就让它读回项目里那份文件再改」。不是要搬回去的行为 | 判词：已改口，不许搬回 —— 新版换手之后交接那一回合随旧记忆一起挪进存档，新记忆里只有一条断点（`Swap.ts:91-96`）与一条「接着干」（`Document.ts` 的 `pushResumeInstruction()`） |
| 4.27 | 交接的发起有四条判据，拒因各说各的：没有 agent（`no_agent`）、手上有活（`working`）、还有排队没取走（`queued`）、输出闸关着（`output_paused`）、已经在交接（`handoff_in_progress`）。 | `reference/agents/packages/host/src/modules/handoff/service.ts:304-370`（五条判据，顺序固定） | 4.4（「判据四条，拒因各说各的」—— 实为五条，PRD 少了「还有排队没取走」这一条）；建议补进 4.4 | `packages/sdk/src/handoff/Document.ts:631`（`no-agent`）、`:843-861`（`handoff-busy`：`working` 与 `queued` 各一句）、紧接其后那条 `handoff-output-paused`（`reason: "output-paused"`）；「已经在交接」由 `handoff.start` 前的 `Sessions.beginHandoff()` 与 `handoff.status` 上的 `handingOff` 说 |
| 4.28 | 没有交互通道就不问（管道、脚本、重定向）：这条口径在 PRD 里写着「按默认执行者直接走」，但 reference 里没有「非交互」这个判据 —— 交接一律出表，表挂在会话上等人答。 | 未核实（`reference/agents/packages/host/src/modules/handoff/service.ts` 全文没有 `isTTY` / 非交互判断，见 `:556-571` 与 `:588-631` 两条路都无条件出表） | 3.6（「没有交互通道就不问…按默认执行者直接走，不阻塞等输入」）——这一条与 reference 对不上，建议标为待定而不是存量 | 判词：reference 里没有「非交互」这条判据，本仓也照 reference 实现 —— 交接一律出表、表挂在会话上等人答（`packages/sdk/src/handoff/Ask.ts` + `packages/sdk/src/form/registry.ts`）；「没有交互通道就不问」不做，客户端拿 `blocking` 自己决定按不按发送（`form/types.ts` 那一格注释） |

本节 28 行；`⚠️已改口` 1 行（4.26 交接回合留在记忆里）；「未核实」1 行（4.28 非交互不问）；盘点时的 PRD 缺口 2 行（4.4 同时只挂一张表、4.27 第五条判据）。

## 五、能力：MCP 五层链、停用与删除、连接按目录、表单三态、技能四层、用户工具、刷新时机

| 编号 | 行为 | 证据 | PRD 落点 | 新落点 |
|---|---|---|---|---|
| 5.1 | MCP 服务器配置读五个文件，同名以离项目近的那层为准：项目 `.mcp.json` → 项目 `.ai-zen/mcp.json` → 项目 `.agents/mcp.json` → 用户数据根 `mcp.json` → `~/.agents/mcp.json`。 | `reference/agents/packages/host/src/modules/config/mcp.ts:11-24`（五层与「由近及远」）、`:134-147`（五个路径逐一拼出）；`reference/agents/packages/sdk/src/scope/plugins/mcp/discover.ts:56-66`（合并口径：靠前的文件优先，先到先得） | 3.3「MCP」（五层链原文） | `packages/sdk/src/mcp/records.ts:27-33`（`MCP_LAYERS` 五层，次序就是优先级）+ `packages/sdk/src/mcp/McpConfig.ts` 的 `entries()` / `servers()`（每次现读、不留缓存） |
| 5.2 | 五个文件里只有两层能被界面改（项目 `.ai-zen/mcp.json` 与用户数据根的 `mcp.json`），其余三层以文件为准 —— 在别人的仓库里替人写文件等于替人改他仓库里的内容。 | `reference/agents/packages/host/src/modules/config/mcp.ts:26-30`（`WRITABLE = ["workspaceAiZen", "user"]`）、`:107-116`（只有可写层走 `save`）、`:160-168`（`writablePath`：不在那两层里直接报「不由宿主写入」） | 3.3（「其中只有两层能被界面改…其余以文件为准」） | `packages/sdk/src/mcp/records.ts:39`（`MCP_WRITABLE_LAYERS = ["workspaceAiZen", "user"]`）+ `McpConfig.ts` 的 `openForWrite()`（另外三层交回 `not-writable`，不抛、不写） |
| 5.3 | 想停一台服务器要用「停用」，不是删掉那一条：删掉会让更远一层的同名定义重新生效；停用的那一条仍然占着这个名字。 | `reference/agents/packages/sdk/src/scope/plugins/mcp/discover.ts:56-66`（「包括 `disabled: true` 的那一条：近层停用即取消远层」）；`reference/agents/packages/host/src/modules/config/mcp.ts:67-77`（停用的那一条照样占住名字）、`:248-255`（停用就是这一条上写 `disabled: true`） | 3.3 补记（「停一台服务器要用『停用』，不是删掉那一条」） | `packages/sdk/src/mcp/McpConfig.ts:77-96`（写一份 `disabled: true` 就是停用；`remove()` 会让更远一层的同名定义重新生效）+ `packages/sdk/src/mcp/discover.ts` 的 `eachClaimed()`（停用的那一条仍然占着名字） |
| 5.4 | 服务器描述会带给模型看（「这个服务器是干什么的」），模型据此决定敢不敢连。 | `reference/agents/packages/sdk/src/scope/plugins/mcp/mcpTools.ts:40-59`（`load_mcp` 的枚举说明里逐台列 `id: description`）；`reference/agents/packages/host/src/modules/config/mcp.ts:256` | 3.3（「服务器描述要给模型看」） | `packages/sdk/src/mcp/mcpTools.ts:138-158`（`load_mcp` 的参数说明里逐台列 `<id>: <description>`），描述由 `packages/sdk/src/mcp/discover.ts` 的 `serverOf()` 读进来 |
| 5.5 | 传输三种：stdio（命令 + 参数 + 环境变量）、http、sse；没写类型时按「有 command 就是 stdio、有 url 就是 http」推断，两样都没有的条目连名字都不占。 | `reference/agents/packages/sdk/src/scope/plugins/mcp/discover.ts:37-54`（`normalizeTransport`） | 3.3（「传输三种…参数按 shell 风格切分成 argv」）；argv 切分属机制，未单列 | `packages/sdk/src/mcp/discover.ts:184-190`（`transportOf()`：先认 `type` / `transport` / `transportType`，认不出再按 `command` → `stdio`、`url` → `http` 推断；两样都没有就是 `undefined`，这一条既不进「能连哪些」，也不占名字） |
| 5.6 | 在界面上停用或启用一台服务器立刻生效：宿主配置一改，运行期马上重新发现，不用重启宿主。 | `reference/agents/packages/host/src/app.ts:565-572`（配置事件 → `runtime.scopes.refreshAll()`，注释写「没有这一条，停掉一个 MCP 服务器，运行期照旧连着它」）；`reference/agents/packages/host/src/modules/config/mcp.ts:107-132`（改完推事件） | 3.3（「启停即时生效：停用就断、启用就重连」） | `packages/sdk/src/mcp/McpConfig.ts`（不留缓存，每次问现读）+ `packages/sdk/src/workspace/reload.ts` 的 `reloadWorkspace()`（重读配置并对账连接）；生效点是**下一次装配或一次 `workspace.reload`** —— 正在跑的那一把 `load_mcp` 的候选名单在装配那一刻定死（`mcp/mcpTools.ts:80-86`） |
| 5.7 | 连接断了，这台服务器在清单里的状态变成「已断开」、工具清单失效；不做自动退避重连，下一次刷新或再连时才重新连上。 | `reference/agents/packages/sdk/src/scope/plugins/mcp/McpConnectionManager.ts:380-388`（注释：「不做自动重连：重连策略属于上层」）、`:420-426`（断线只标 `disconnected` 并记一行日志）、`:475-495`（断开时状态与清单一起失效） | 3.3 写的是「连接断了要自己退避重连」——与 reference 相反，建议订正为「断线只标断开、不自动退避重连」 | `packages/sdk/src/mcp/McpConnections.ts:197-199`（`state()`：没见过的与断掉的都是 `disconnected`）+ `:511-537`（运行期掉线标回 `disconnected` 并记一句，没有退避重连） |
| 5.8 | 一台 MCP 服务器在一个项目目录里只起一份连接，该目录下所有会话共用这一份；连不上就把原始错误交回调用方，不替调用方重试。 | `reference/agents/packages/sdk/src/scope/plugins/mcp/elicitation.ts:4-11`（「MCP 客户端是按 Scope 共享的：一个工作目录一份，那段目录下所有会话共用同一台 MCP 连接」）；`reference/agents/packages/sdk/src/agent-plugins/McpElicitationPlugin.ts:9-11` | 3.3 补记（「MCP 连接按项目目录存活…重试策略不在这一层」） | `packages/sdk/src/mcp/McpConnections.ts` 的 `keyOf(cwd, name)`（键是「目录 + 服务器名」：一个目录一台一份，那段目录下所有会话共用）+ `connect()`（建连失败把原错误抛给调用方；同一条连接不许建两份） |
| 5.9 | MCP 服务器可以在一次调用进行中反过来问人：界面弹一张表让人填，字段可以是文本、邮箱、单选、多选、数字、整数、布尔；这张表落在发起这次调用的那段会话下。 | `reference/agents/packages/host/src/modules/form/types.ts:1-16`（一张表的形状与「照抄 MCP 的 elicitation」）；`reference/agents/packages/sdk/src/agent-plugins/McpElicitationPlugin.ts:1-28`（按会话装表单通道）；`reference/cli/src/i18n/zh.ts:101-114`（`/form` 把七种表单项各摆一次） | 3.3 补记（「MCP 服务器可以在一次调用进行中反过来问人」） | 判词：MCP elicitation 不做 —— `packages/sdk/src/mcp/McpConnections.ts:14` 明写不声明 `elicitation` 能力、不接 `elicitation/create`，`packages/sdk/src/mcp/McpTaskBridge.ts:39-51` 写明 `onInputRequest` 这一格不接。表单那一套已经在了（`packages/sdk/src/form/`），接的是宿主自己的出表人，不是服务器发来的 |
| 5.10 | 填表这件事有三种结局：`accept`（带数据）、`decline`（用户明确拒绝）、`cancel`（关掉没作答）；没有能填表的人时一律回 `cancel`，只有用户明确说不才是 `decline`。 | `reference/agents/packages/sdk/src/scope/plugins/mcp/McpConnectionManager.ts:233-260`（三态各归各的来处，`owner === undefined` 与「会话没了」都回 `cancel`）；`reference/agents/packages/sdk/src/scope/plugins/mcp/elicitation.ts:20-25`（「没有账时一律 cancel」） | 3.3 补记（「没有能填表的人时一律回『取消』，只有用户明确拒绝才是『拒绝』」）；4.5 的措辞（「题只由宿主内部产生」）把它排除在外，建议补一句 | `packages/sdk/src/form/types.ts:104`（`formActionSchema`：`accept` / `decline` / `cancel` 三态）+ `packages/sdk/src/form/registry.ts` 的 `answer()` / `normalize()`（只有 `accept` 带内容，另两态的内容丢掉）；「没有能填表的人就回 `cancel`」那一半随 5.9 不做 |
| 5.11 | 交接那张三选一也是同一张表（一格单选枚举），所以面板、事件、协议只有一种形状，不另立一套「一句话 + 若干候选」。 | `reference/agents/packages/host/src/modules/handoff/service.ts:588-617`（`requestedSchema` 一格枚举 + 三条 `enumNames`）；`reference/agents/packages/host/src/modules/form/types.ts:4-10` | 4.5（「选项是值 + 文案键，不是句子」）；「交接表单与 MCP 表单同一种形状」缺，建议进 4.5 | `packages/sdk/src/handoff/Ask.ts:205`（`properties.mode` 一格单选枚举 `self` / `summary` / `no`）+ `packages/sdk/src/form/types.ts` 的文件头（形状照 MCP 的 `requestedSchema`：面板、事件、协议只有一种表） |
| 5.12 | 技能有四层，同名以近的为准：项目 `.ai-zen/skills` → 项目 `.agents/skills` → 数据根 `skills` → `~/.agents/skills`；一个目录一份 `SKILL.md`。 | `reference/agents/packages/host/src/modules/config/discovery.ts:106-126`（四层与顺序，注释写明 `.ai-zen/skills` 排在 `.agents/skills` 前面）；`reference/agents/packages/sdk/src/scope/plugins/skills/discover.ts:46-80`（一份目录一份 `SKILL.md`） | 3.3「Skill」（「一个目录一份 `SKILL.md`，四层优先级」） | `packages/sdk/src/skills/SkillSource.ts:165-174`（四层：项目 `.ai-zen/skills` → 项目 `.agents/skills` → 数据根 `skills` → `~/.agents/skills`，一个目录一份 `SKILL.md`） |
| 5.13 | 模型加载一个技能，拿回的不只是正文：还有这个技能目录的绝对路径与目录里的文件清单 —— 所以正文里写「读 references/x.md」时它知道去哪读。 | `reference/agents/packages/sdk/src/scope/plugins/skills/skillTools.ts:69-90`（`Skill directory path:` + `Skill directory files:` + 正文）；`reference/agents/packages/sdk/src/scope/plugins/skills/SkillsScopePlugin.ts:51-64` | 3.1 补记（「`load_skill` 交回的不只是正文」） | `packages/sdk/src/skills/LoadSkillTool.ts:76`（交回正文之外还带 `Skill directory files:`：目录绝对路径 + 目录里的文件清单） |
| 5.14 | 只有标了「支持 subagent」的技能才能被派活（`call_skill_sub_agent` 的候选里只有那几个）。 | `reference/agents/packages/sdk/src/scope/plugins/skills/skillTools.ts:102-110`（只保留 `s.subAgent`）；`reference/agents/packages/sdk/src/scope/plugins/skills/SkillsScopePlugin.ts:60-63` | 3.3（「只有标了『支持 subagent』的才能派活」） | `packages/sdk/src/skills/CallSkillSubAgentTool.ts` 的 `callSkillSubAgentTool`：枚举与白名单只收 `subAgent` 为真的那几个（`SkillSource.instantiate` 只在「放行了 `call_skill_sub_agent` + 过滤后还有支持派活的技能」时造它，与 `load_skill` 各判各的）；点名不在名单里、`SKILL.md` 读不出来、调用那一刻盘上那一格没标，各回一句人话。那一格读在 `packages/sdk/src/skills/discover.ts` 的 `parseFrontmatter`（`sub-agent` 与 `subAgent` 两种键名，`true` 与 `"true"` 两种写值） |
| 5.15 | 用户自己的工具可以顶掉内置工具：注册顺序是内置 → 用户工具 → 技能 → MCP → subagent，同名以后注册的为准，所以自己写一个 `rm` 就是真会被用到的那个。 | `reference/agents/packages/sdk/src/scope/plugins/allInOne.ts:28-48`（顺序即优先级，「因此用户工具可覆盖同名内置工具」） | 3.1 补记（「用户自己的工具可以顶掉内置工具」） | `packages/host/src/index.ts` 的 `PRODUCT_PLUGINS`（内置 → 用户工具 → 技能 → MCP → 子代理 → 对等会话 → 交接）+ `packages/sdk/src/workspace/Assembly.ts:149-168`（同名候选后注册者胜，被顶掉的那一份留一行 stderr） |
| 5.16 | 一个有毛病的用户工具文件不会把宿主带走：里面调 `process.exit` 只算这个工具加载失败，`console.log` 改走诊断流不画花界面，单个文件 5 秒还没求值完就放弃。 | `reference/agents/packages/sdk/src/scope/plugins/usertools/discover.ts:17-18`（`DEFAULT_IMPORT_TIMEOUT_MS = 5000`）、`:20-48`（三条护栏与挡不住的两种）、`:75-99`（`process.exit` / `abort` 换成抛异常，`console.log/info/debug` 改指 stderr） | 3.1 补记（「一个有毛病的用户工具文件不许把宿主带走」） | `packages/sdk/src/usertools/discover.ts:12`、`:32`（单个文件 5 秒求值超时；`console.log` / `console.error` 改走诊断流，不画花界面）；`process.exit` 只算这一个工具加载失败 |
| 5.17 | 助手定义上的权限是四维（`tools` / `skills` / `mcps` / `subagents`）：每维要么白名单要么黑名单，两列同现是错文档；缺这一格等于一个都不放行，不是全给。 | `reference/agents/packages/sdk/src/scope/PermissionEvaluator.ts:10`（`DENY_ALL`）、`:26-49`（缺失即按全拒过滤）、`:51-55`（两列同现直接报错） | 3.2（「每维要么白名单要么黑名单，二者互斥…缺失权限字段＝四维全拒」） | `packages/sdk/src/definition/Permissions.ts`（四维各一格，`allow` / `deny` 二选一，两列同现按那一维全拒）+ `DENY_ALL`（那一维缺席等于一个都不放行，不是全给） |
| 5.18 | 被拒的东西对模型完全不可见：枚举里不列、说明里不提、点名也点不到（加载时再核一次白名单）。 | `reference/agents/packages/sdk/src/scope/plugins/skills/skillTools.ts:28-30`（枚举只来自过滤后的技能）、`:58-63`（点名不在白名单里就回「不在这里可用」并列出可用的）；`reference/agents/packages/sdk/src/scope/PermissionEvaluator.ts:43-49` | 3.2（「被拒的东西对模型完全不可见 —— 不只是调用被阻断」） | `packages/sdk/src/workspace/Assembly.ts` 的 `verdictOf()` 按维判，被拒的名字既不进 `allowed` 也不进候选；`skills` / `mcps` 的参数枚举取的就是那一份（`mcp/mcpTools.ts` 的 `loadParameters(servers)`、`skills/LoadSkillTool.ts` 的候选） |
| 5.19 | 往目录里放了工具、技能或 MCP 之后，模型什么时候能看见它是可配的，三档：每次请求之前（出厂）、每处理完一批输入、只有人点了「重新加载」才生效。 | `reference/agents/packages/sdk/src/agent-plugins/AutoRefreshToolsPlugin.ts:4-22`（三档与各自挂的钩子，含「`off` 只靠 `/reload`」）、`:36-40`（缺省 `inner-loop-start`） | 4.2「装进来的能力什么时候生效」（三档表） | `packages/sdk/src/plugins/auto-refresh/index.ts`（`autoRefresh`：`innerLoopStart` / `outerLoopStart` 两条中间件，档位每趟现读 `config.json` 的 `autoRefreshTools`，三档 `inner-loop-start` / `outer-loop-start` / `off`，缺省与写坏都按出厂那一档、写坏另写一行 stderr；按 `workspaceId` 去重，同一项目同时只刷一趟）；「刷新之后活着的会话跟着换工具」那一半在 `packages/sdk/src/session/Sessions.ts` 的 `reassemble()`（原地 `splice` 活着的会话手上那格工具数组，不换执行体、不碰历史 / 队列 / 闸）与 `packages/sdk/src/workspace/reload.ts:267` 的最后一拍（重装段数进 `workspace.refreshed` 的 `seated`，不进冻结的回执）。判据见 `packages/sdk/src/plugins/auto-refresh/autoRefresh.test.ts` 五条（出厂档 / `outer-loop-start` / `off` / 写坏的值按出厂档 / 同一段两个请求只刷一趟） |
| 5.20 | `/reload` 会交账：一共几个能力容器、刷新了几个、没刷新的几个分别在哪几个目录（它们仍按旧配置跑）；一个容器都还没建时说清「下次使用时按新配置创建」。 | `reference/cli/src/commands/handlers.ts:901-916`（`reloadReceipt` 三种回执）；`reference/cli/src/i18n/zh.ts:174-177` | 4.2（「『重新加载』要交账」）；3.6 只写了 `/reload` 是另一件事 | `packages/sdk/src/workspace/reload.ts` 的 `reloadWorkspace()`（逐来源的候选数、技能 / 用户工具 / MCP 三档读数、断掉的连接、配置与定义变没变）+ 过程 `workspace.reload`；一个活物都没有时回执里 `live: false` 说清「下次使用时按新配置创建」 |
| 5.21 | 服务器若声明了 MCP 的技能扩展，`load_mcp` 的清单里会多一份技能列表；技能正文仍走资源读，附属文件给 uri。 | `reference/agents/packages/sdk/src/scope/plugins/mcp/mcpTools.ts:53`（描述里明写「tools, resources and skills」）、`:107,116`（清单里带 `skills`）、`:506-512`（`read_mcp_resource` 的说明含「a skill's SKILL.md and its files」） | 3.3 补记（「服务器若声明了 MCP 的技能扩展…」） | `packages/sdk/src/mcp/mcpTools.ts:118`、`:126`（清单里多一份 `skills`，没声明技能的服务器不占那一格）+ `read_resource`（`:461`：技能正文与附属文件走资源读，附属文件给 uri） |
| 5.22 | 一台服务器还没连上时，界面上照样列出它、标出它写在哪一层、是不是被停用了；「重新启用一条」读的是它所在的那层文件，不是合并后的清单。 | `reference/agents/packages/host/src/modules/config/mcp.ts:67-105`（`describe` 与 `effective` 是两个问题，注释说明为什么不能共用一份清单） | 缺（PRD 3.3 只讲合并与可写层）；建议进 3.3 或 4.5 的配置面 | `packages/sdk/src/mcp/procedures.ts:92`、`:102`（`config.mcp.list` / `config.mcp.update` 回的是带 `scope` 的整份清单：停用的、没连上的都在，每条标着写在哪一层）+ `McpConfig.entries()`；重新启用读的是它所在那一层那份文件 |
| 5.23 | 需要登录授权的服务器（OAuth）字段留着，但配了也连不上 —— 不假装支持。 | `reference/agents/packages/sdk/src/scope/plugins/mcp/discover.ts:27-31`（`oauth` 原样带上）；`reference/agents/packages/host/src/modules/config/mcp.ts:262-266`（同一判据） | 3.3（「需要登录授权的服务器（OAuth）还没做：字段留着，配了也连不上，别假装支持」） | `packages/sdk/src/mcp/records.ts` 的 `McpServer.oauth`（原样带着）+ `packages/sdk/src/mcp/discover.ts:203`、`:214`（`oauth` 读进来、不解释内容，配了也连不上） |

本节 23 行；`⚠️已改口` 0 行；盘点时的 PRD 缺口 2 行（5.22 未连接服务器的展示与「重新启用读哪一层」、5.11 交接表单与 MCP 表单同形）；另有 2 处 PRD 与 reference 相反（5.7 退避重连、5.10 的「题只由宿主内部产生」措辞），建议订正而不是当存量搬。

## 六、二十二把内置工具：逐条语义、输出上限、媒体、投递优先级

| 编号 | 行为 | 证据 | PRD 落点 | 新落点 |
|---|---|---|---|---|
| 6.1 | 22 把内置工具无条件注册，能不能用由工具自己声明（不是用户决定）；工具名与分组就是这 22 个。 | `reference/agents/packages/sdk/src/scope/plugins/builtin/index.ts:27-53`（`BUILTIN_TOOL_CLASSES` 22 项）；`reference/agents/docs/zh/capabilities.md:138-146`（22 个，分三组） | 3.1（「22 种内置工具无条件注册」＋三组清单） | `packages/sdk/src/builtin/BuiltinSource.ts`（22 把内置工具**无条件**登记：`candidates()` 逐个报候选，能不能用由每把工具自己那一格声明 + 装配三道筛判，不由用户决定）、`packages/sdk/src/plugins/builtin-tools/index.ts`（`builtinTools.install` 把这一来源登记进根 —— 它是插件口上第一颗真装进来的插件，排在所有来源之前）、`packages/sdk/src/workspace/Assembly.ts`（三道筛与形态排除名单）。判据见 `scripts/core-tools.mjs` 全部 68 条 |
| 6.2 | `cwd` 零参数，回答的是这段会话所在的那个目录，不是宿主进程的当前目录。 | `builtin/CwdTool.ts:7`（`name: "cwd"`）、`:21-23`（`return this.env.cwd`） | 3.1（「`cwd`（在哪）」） | `packages/sdk/src/builtin/CwdTool.ts`（零参数，回的是 `ctx.cwd`）、`packages/sdk/src/session/Session.ts` 造执行体时那一格 `cwd: this.workspaceCwd()`（`:82`）与 `workspaceCwd()`（`:563-567`，cwd 只从项目行取）。判据 `core-tools` 25 |
| 6.3 | `read` 按范围分批读；文件超过 300 KiB 直接拒绝读取（这条尺子与工具输出上限无关），拒绝时说清是多少字节。 | `builtin/ReadTool.ts:42-44`（`stats.size > 300 * 1024` 抛错）；`:9`（工具名） | 3.1（「`read`（能按范围分批读）」）；300 KiB 这条数缺，见 `dev-docs/TOOLS.md` 判据表 | `packages/sdk/src/builtin/ReadTool.ts`：整份读先看 `stat`，超过 300 KiB 拒读并说清多少字节、指路 `range`。**换形状一处**：带 `range` 的读不受这条尺子限制——旧版连 `range` 一起拒，可它那句警告写的正是「用 `range` 分批读」，两句话自相矛盾。判据 `core-tools` 26 |
| 6.4 | `read` 读出来的正文超过输出上限时只警告、不落盘，并告诉模型这个文件多少行多少字符、该用 `range` 怎么分批。 | `builtin/ReadTool.ts:58-68` | 3.1（「只警告不落盘：`read` 超限提示改用 `range` 分批读」） | `packages/sdk/src/builtin/ReadTool.ts`：读出正文超上限只警告、不落盘，并告诉模型这个文件有多大。判据 `core-tools` 26 |
| 6.5 | `inspect_file` 只勘察结构（行数、字符数、最长行的列数与行号、平均列宽、行尾风格），流式扫、不把整份读进内存，所以不受 `read` 那条 300 KiB 限制。 | `builtin/InspectFileTool.ts:36-38`（描述里那句承诺）；`:39-54`（参数表） | 3.1（「`inspect_file`（勘察结构…不读内容）」） | `packages/sdk/src/builtin/InspectFileTool.ts`：只勘察结构（行数、字符数、最长行列数与行号、平均列宽、行尾），流式扫。判据 `core-tools` 27 |
| 6.6 | `inspect_file` 的逐行列宽明细超限时只回概况加一句「明细太大、没落盘」，并指路 `find_text` + `range`。 | `builtin/InspectFileTool.ts:86-99` | 3.1（「`inspect_file` 明细超限只给概况」） | `packages/sdk/src/builtin/InspectFileTool.ts`：逐行列宽明细太大时只回概况加一句「明细太大、没落盘」 |
| 6.7 | `write` 写盘前自动建中间目录；成功只说 `success`，失败把原始错误句子交回去。 | `builtin/WriteTool.ts:40-48` | 3.1（「`write`」） | `packages/sdk/src/builtin/WriteTool.ts`：写盘前自动建中间目录；成功只说 `success`，失败把原始错误句子交回去。判据 `core-tools` 28 |
| 6.8 | `exec` 的超时必填；超时或中断时把整组子进程收干净，结果里写明因何终止。 | `builtin/ExecTool.ts:11-24`（参数表，`timeout` 必填且不可空）、`:42-50`（跑 + 交输出）；`builtin/commandRun.ts:103-115`（`killProcessGroup`：杀的是进程组，不是只杀 shell） | 3.1（「`exec`（超时必填；超时或中断要把整组子进程收干净）」） | `packages/sdk/src/builtin/ExecTool.ts` + `commandRun.ts`：超时必填（判不过交回一句话，不抛）；超时或中断时把整组子进程收干净（`detached` + 杀进程组），结果里写明因何终止。判据 `core-tools` 29/30 |
| 6.9 | `exec` 的 stdout 与 stderr 合计超过上限时全文分文件落盘，正文换成警告 + 头尾预览。 | `builtin/ExecTool.ts:47-50`；`builtin/outputGuard.ts:57-75`（落盘骨架：每次调用一个独立目录） | 3.1（「落盘 + 警告 + 预览：`exec`（stdout / stderr 分文件落）」） | `packages/sdk/src/builtin/commandOutput.ts`：stdout 与 stderr 合计超上限时全文分文件落盘、正文换成警告 + 头尾预览。探针验过（未进判据） |
| 6.10 | `mkdir` 不递归时建嵌套目录会报错，不静默建一半。 | `builtin/MkdirTool.ts:31-40`（`recursive ?? false`，失败回原始错误） | 3.1（「`mkdir`」） | `packages/sdk/src/builtin/MkdirTool.ts`：不递归时建嵌套目录报错、不静默建一半。探针验过 |
| 6.11 | `rm` 不递归时删非空目录会报错，不静默。 | `builtin/RmTool.ts:31-40` | 3.1（「`rm`」） | `packages/sdk/src/builtin/RmTool.ts`：不递归时删非空目录报错、不静默。探针验过 |
| 6.12 | `glob` 的基目录不存在、或基路径是个文件时明确报错，不回一个空数组；`exclude` 没给时默认排掉 `**/node_modules/**`。 | `builtin/GlobTool.ts:49-51`（`checkBaseDirectory` 明确报错）、`:55`（缺省排除项） | 3.1（「`glob`（基目录不存在要报错，不静默返回空）」） | `packages/sdk/src/builtin/GlobTool.ts` + `searchBase.ts`：基目录不存在或基路径是文件时明确报错，不回空数组。判据 `core-tools` 27 |
| 6.13 | `glob` / `ls` / `find_text` 的结果超限时落盘成 `result.json`，正文只留头部（或头尾）预览加统计与「怎么缩小范围」。 | `builtin/GlobTool.ts:74-93`；`builtin/LsTool.ts:33-50`；`builtin/FindTextTool.ts:202-217` | 3.1（「落盘 + 警告 + 预览：`find_text`、`glob`、`ls`」） | `packages/sdk/src/builtin/FindTextTool.ts:182-196`、`packages/sdk/src/builtin/GlobTool.ts:66-73`（超限落 `result.json`，正文只留头部或头尾预览 + 统计 + 怎么缩小范围） |
| 6.14 | `exist` 只回 `true` / `false`：路径不在是 `false`，不是抛错。 | `builtin/ExistTool.ts:27-32` | 3.1（「`exist`」） | `packages/sdk/src/builtin/ExistTool.ts`：路径不在回 `false`，不是抛错 |
| 6.15 | `find_text` 的 `text` 与 `regex` 二选一，两个都没给时只回一句「给其中一个」，不扫全盘。 | `builtin/FindTextTool.ts:112-116` | 3.1（「`find_text`」）；这条兜底缺，见 `dev-docs/TOOLS.md` | `packages/sdk/src/builtin/FindTextTool.ts`：一处都没有时交回兜底那句，带上「扫了几个文件、排掉了什么、怎么放宽」——旧版三种情形（真没有 / 基目录不存在 / pattern 匹配不到文件）都回 `[]`，账上自陈这是缺口，这一笔补上。判据 `core-tools` 35 |
| 6.16 | `find_text` 的三个缺省是 200 条匹配、300 KiB 文件、每行最多 200 字符；撞到条数上限时结果里明写「被截断」，不静默少给。 | `builtin/FindTextTool.ts:20-23`（三个缺省）、`:133-135`（撞上限即置 `truncated`）、`:150-156`（另一条路上同样置位） | 3.1（「`find_text`」）；三个数缺，见 `dev-docs/TOOLS.md` | `packages/sdk/src/builtin/FindTextTool.ts`：三个缺省数（200 / 307200 / 200）写进工具描述的第二段，超限标 `truncated`。判据 `core-tools` 33/34 |
| 6.17 | `download_file` 流式写盘、同名文件直接覆盖；HTTP 非 2xx 或响应没有 body 时如实说，不写空文件。 | `builtin/DownloadFileTool.ts:12-43`（参数表）、`:100-113`（成功时交路径、大小、类型） | 3.1（「`download_file`（流式写盘；同名文件直接覆盖）」） | `packages/sdk/src/builtin/DownloadFileTool.ts`：流式写盘、总时长上限、失败不删已下的一部分。判据 `core-tools` 44 |
| 6.18 | `download_file` 失败时不动盘上原有的字节：没开始写盘就一个字都不碰；已经写了一部分就只如实说「这个文件可能不完整」，不擅自删。 | `builtin/DownloadFileTool.ts:116-127`（失败分支与那句 `note`） | 3.1（「`download_file`」）；「失败不动盘上已有的文件」缺，见 `dev-docs/TOOLS.md` 第三节 | `packages/sdk/src/builtin/DownloadFileTool.ts`：失败如实说（`Download failed: HTTP 404 Not Found`），不动目标位置那一份同名文件。判据 `core-tools` 44 |
| 6.19 | `rename` 与 `copy` 成功只说 `success`，失败把原始错误句子交回去；`copy` 不递归时复制目录会报错。 | `builtin/RenameTool.ts:31-37`；`builtin/CopyTool.ts:36-44` | 3.1（「`rename`、`copy`」） | `packages/sdk/src/builtin/RenameTool.ts` / `CopyTool.ts`：透传 `mv`/`cp` 的口径——`rename` 覆盖已存在的文件，`copy` 到已存在的目录是合并、再拷一次也是 success。判据 `core-tools` 40 |
| 6.20 | `batch_edit` 按顺序级联：后一条作用于前一条的结果；某一条改不动不毁掉整批 —— 成功的计数、失败的回显原文与新文与原因。 | `builtin/BatchEditTool.ts:88-111`（逐条替换、`partial` 与 `failed` 列表） | 3.1（「`batch_edit`（按顺序级联，后一条作用于前一条的结果）」） | `packages/sdk/src/builtin/BatchEditTool.ts` + `textEdit.ts`：按顺序级联（第二条的 `oldText` 匹配第一条改完之后的内容）；**某一条对不上不毁掉整批**——成功的照常落地并计数，失败的逐条回显原文、新文与原因（`partial`）。判据 `core-tools` 38/39 |
| 6.21 | `edit` 的 `oldText` 是空串直接拒；多处匹配而没开 `isReplaceAll` 时只换第一处并明确警告。 | `builtin/EditTool.ts:61-68`（空串拒）、`:88-95`（只换首次 + 警告句） | 3.1（「`edit`（单点替换；空 `oldText` 直接拒）」） | `packages/sdk/src/builtin/EditTool.ts` + `textEdit.ts`：空 `oldText` 拒（一句话）；同一个 `oldText` 出现两次时只换首次并在正文里警告（`matchCount` / `replacedCount`）。判据 `core-tools` 36/37 |
| 6.22 | `spawn` 立刻返回，只报「起来了」与 pid，并明说「本工具不跟踪退出状态，要退出码或输出请用 `exec`」；起不来就报起不来，不谎报成功。 | `builtin/SpawnTool.ts:58-75` | 3.1（「`spawn`（立刻返回，只报『起来了』，不跟踪退出状态）」） | `packages/sdk/src/builtin/SpawnTool.ts`：spawn 事件一到就返回（交回 pid），`unref()`，输出丢弃。判据 `core-tools` 43 |
| 6.23 | `sleep` 超过 300000 毫秒直接回错误，不给「成功但没睡够」；等待中被中断则提前返回 `aborted`。 | `builtin/SleepTool.ts:39-45`（30 万毫秒上限）、`:46-72`（中断提前返回 `aborted: true`） | 3.1（「`sleep`」）；30 万毫秒这条数缺，见 `dev-docs/TOOLS.md` | `packages/sdk/src/builtin/SleepTool.ts`：30 万毫秒上限（超了拒，不说「成功但没睡够」）；中止时提前收场并回 `aborted: true`。判据 `core-tools` 41/42 |
| 6.24 | `async_exec` 起命令就走、立刻返回一个任务 id；没有 agent 可投时当场报错（结果要在将来投回会话，没有收件人就不起命令）；`timeout` 给了就必须是正数。 | `builtin/AsyncExecTool.ts:50-51`（无 agent 即抛）、`:55-69`（`null` 当没给、非正数即拒） | 3.1（「两个后台工具…两个都只投递」） |`packages/sdk/src/plugins/async-tasks/AsyncExecTool.ts`（`call()`：起命令就走、立刻交回任务 id；上下文里没有 `sessionId` 直接抛；`timeout` 给了却不是正数回一句话、命令一条都不起）+ `packages/sdk/src/plugins/async-tasks/AsyncTasks.ts:80` 的 `exec()` |
| 6.25 | `async_timeout` 过 `ms` 毫秒投一条消息回来；`ms` 非正数当场拒；超过 `setTimeout` 能吃下的 2^31-1 毫秒时分段排，对外仍是一次定时。 | `builtin/AsyncTimeoutTool.ts:7`（`MAX_TIMER_MS = 2_147_483_647`）、`:41`（无 agent 即抛）、`:44-48`（非正数即拒）、`:102-114`（分段排） | 3.1（「`async_timeout`（定时器：立刻返回，过 `ms` 毫秒投一条回来）」） |`packages/sdk/src/plugins/async-tasks/AsyncTimeoutTool.ts`（`ms` 非正数当场拒）+ `packages/sdk/src/plugins/async-tasks/AsyncTasks.ts:139` 的 `timer()`（超过 `MAX_TIMER_MS` 分段排，`setTimeout` 拿到更长的延时会立刻触发；对外仍是一次定时、一个任务 id） |
| 6.26 | 两个后台工具的结果都以「急」那一档投回发起它的会话；投不回去时记一行日志，不重试。 | `builtin/asyncTasks.ts:110-133`（`priority: "high"`，失败只 `log.warn`） | 3.1（「结果落成一条系统来源的消息」）；「急档」见 4.1「投递分急缓两档」 |`packages/sdk/src/plugins/async-tasks/AsyncTasks.ts:195` 的 `deliver()`：两把工具的结果都走 `session.push({ content, priority: "high", source: { kind: "system", label } })`（`:212`）；投不回去（没有活物 / 装配没成 / 队列不收件）只 `warn` 一行并丢掉，不重试、不留下来等（`:206`、`:215`） |
| 6.27 | `view_image` 只对视觉模型开：非视觉模型的候选集里根本没有它，所以模型不会去调一个注定失败的入口。 | `builtin/ViewImageTool.ts:36-44`（`isAvailable` 按模型是否收图判）；`builtin/BuiltinToolsScopePlugin.ts:25-35`（候选阶段逐个问 `isAvailable`） | 3.1（「`view_image` 只对视觉模型开…不靠运行时反复校验」） | `packages/sdk/src/builtin/ViewImageTool.ts` 声明 `requiresModelInput: "image"`，`packages/sdk/src/workspace/Assembly.ts` 的可用性那一道把它拒成 `model-input`——非视觉模型的候选集里根本没有它。判据 `core-tools` 49 |
| 6.28 | `view_image` 认本地路径与 http(s) 链接两种；本地 URL（`file://` 或指向本机的回环地址）一律拒，并说清是服务商取不到。 | `builtin/ViewImageTool.ts:78-82` | 3.1（「`view_image`（本地路径或网址）」） | **换形状**：`view_image` 只认本地路径；http(s) 远端地址交回一句「先用 `download_file` 下下来，再传本地路径」。理由：新的图片块只有 `assetId` 一格外键（`TRD §7`：历史里只带本机素材引用），远端图没有本机素材可指；要真支持得给 `ImageBlock` 加一格 `url`，那是线上形状，等裁定。判据 `core-tools` 46 |
| 6.29 | `generate_image` 要有图片模型才开：没配图片模型时模型根本看不到这把工具。 | `builtin/GenerateImageTool.ts:41-44`（`isAvailable` 只判 `defaultImageModel`） | 3.1（「`generate_image` 要有图片模型才开」） | `packages/sdk/src/builtin/GenerateImageTool.ts` 的 `requires = "images"`（§5.2 的两条判据之一）、根上那一格 `app.images`（`App.images` 是 getter：配了图片模型才在，`packages/sdk/src/asset/Images.ts` 是它后面那一份 —— `models` / `pick`）、`packages/sdk/src/workspace/Assembly.ts` 的 `missing-domain` 那一筛（`app.has("images")` 为假就不报这把候选）。判据见 `scripts/core-tools.mjs` 第 24 条：这一份台面没配图片模型，报告里因此多一条 `missing-domain: images`，装配结果一把都不变 |
| 6.30 | 工具输出上限是全局一项、出厂 32768 字符，不是工具参数，也不按助手分别设。 | `builtin/outputGuard.ts:5-11`（`DEFAULT_MAX_TOOL_OUTPUT = 32_768`，注释：上限由各工具自行读取）；`reference/agents/docs/zh/capabilities.md:148` | 3.1（「工具输出上限（出厂 32768 字符，全局一项…）」） | `packages/sdk/src/config/Config.ts`（`DEFAULT_MAX_TOOL_OUTPUT = 32_768` 是出厂值，`get maxToolOutput` 是读口：全局一格、不是工具参数、不按助手分）、`packages/sdk/src/builtin/outputGuard.ts`（工具按这一格判超限）、`packages/sdk/src/mcp/mcpTools.ts`（`deps.config.maxToolOutput`：MCP 那两把也从根上现取同一个数） |
| 6.31 | 落盘时的预览是头尾各 1000 字符，加上统计与「怎么缩小范围」；每次调用一个独立目录，互不覆盖。 | `builtin/outputGuard.ts:46-56`（落盘目录与骨架）、`:85-117`（`headPreview` / `headTailPreview`，缺省 1000） | 3.1（「回给模型的是『警告 + 头尾预览（各 1000 字符）+ 统计 + 怎么缩小范围』」） | `packages/sdk/src/builtin/outputGuard.ts`（`headPreview` / `headTailPreview` 的 `size = 1000`，加上统计与「怎么缩小范围」那一句；落盘目录由它按次建，`GuardDumpFile` 一份文件一份内容）、`packages/sdk/src/builtin/searchBase.ts`（`glob` / `ls` / `find_text` 各自的超限判据） |
| 6.32 | 媒体不受这条输出上限约束：图片与音频转成内容块原样交出去，不进字符开关门，也不丢弃。 | `reference/agents/packages/sdk/src/scope/plugins/mcp/mcpTools.ts:212-224`（媒体类走 `mediaSection`，「图片不进字符开关门，也不丢弃」） | 3.1（「媒体不受这条限：图片、音频转内容块原样返回」） | `packages/core/src/Tool.ts`（`call` 可交回内容块）+ `packages/core/src/Agent.ts` 的 `runTools()`（`:1677`，块原样摆进 tool 消息，不进字符开关门）+ `packages/sdk/src/models/ChatCompletionsModel.ts`（图片块出网转 `image_url` / `file`）。判据 `core-tools` 48 / `vslice` 15.1–15.5 |
| 6.33 | 多个工具可以同时跑；等工具回来时阶段行只念还在跑的那几个（带工具名）。 | `reference/cli/src/session-phase.ts:119-131`（`outstandingToolNames`：只算还没拿到结果的调用）；`reference/agents/packages/sdk/src/scope/plugins/mcp/elicitation.ts:13-16`（注释：同一批工具调用是并行跑的，`runTools` 用 `Promise.all`） | 3.1（「多个工具可以同时跑，等工具时只念还在跑的那几个」） | `packages/core/src/Agent.ts:1698`（同一轮的工具调用 `Promise.all` 一起跑）；「只念还在跑的那几个」在客户端（读 `session.update` 流上 `_request_open` 与工具那几片） |
| 6.34 | 一次性执行体拿不到两个后台工具（结果回来时没人收）。 | `reference/agents/packages/sdk/src/scope/plugins/oneShotTools.ts:8-14`（文件头：为什么摘掉这几把）、`:33-37`（`ONE_SHOT_WITHHELD_TOOL_NAMES` = 平级会话四把 + `async_*`）、`:47-50`（按名字剔） | 3.1（「一次性执行体拿不到它们（结果回来时没人收）」） | `packages/sdk/src/workspace/Assembly.ts`（`ONE_SHOT_EXCLUDED`：`one-shot` 与 `subagent` 两种形态都摘掉 `async_exec` / `async_timeout`，摘除名单与登记共用一个字面量） |
| 6.35 | subagent 也是一种工具：带「可被调用」标记的助手能被别的模型当工具用。 | `reference/agents/packages/sdk/src/scope/plugins/subagents/discover.ts:13`（同名 `function.name` 靠前的优先）、`:39-49`（读定义文件、按 `def.function` 收进候选）；`reference/agents/packages/sdk/src/scope/plugins/allInOne.ts:47`（`SubAgentsScopePlugin` 排在最后一层） | 3.1（「subagent 也是一种工具」） | `packages/sdk/src/subagents/`：`discover.ts`（两层目录：`<项目>/.agents/sub-agents` 与 `<数据根>/sub-agents`）、`SubAgent.ts`（一份带 `function` 的定义折成一条子代理，判据在 `definition/fields.ts`）、`SubAgentTool.ts`（`AgentToolLazy` + 一次性子执行体，自己那把从名单里摘掉）、`SubAgentSource.ts`（候选按 `function.name` 去重，注册在 MCP 之后） |

本节 35 行；`⚠️已改口` 0 行；盘点时的 PRD 缺口 5 行（6.3 的 300 KiB、6.15 的兜底提示、6.16 的三个缺省数、6.18 的「失败不动盘」、6.23 的 30 万毫秒上限）。这五条都是「数值当场写出来」的要求没做到，判据原表在 `dev-docs/TOOLS.md`。

## 七、附件：上限、原样入库、按实发模型重建、素材什么时候真被删

| 编号 | 行为 | 证据 | PRD 落点 | 新落点 |
|---|---|---|---|---|
| 7.1 | 一张图最多 4MB（按字节量），超了报错并写出这一张多少字节、上限多少字节，不截断。 | `reference/agents/packages/host/src/modules/api/asset.ts:30-36`（`MAX_ASSET_BYTES = 4 * 1024 * 1024`）、`:74-85`（超限抛 `invalid_params`，文案里带两个数） | 4.6（「上限：一张最多 4MB…超出上限报错，不截断」） | `packages/sdk/src/asset/procedures.ts:30`（`MAX_ASSET_BYTES = 4 * 1024 * 1024`）+ `:135-141`（超限报错，句子写出这一张多少字节、上限多少字节，不截断） |
| 7.2 | 一条消息最多 4 张：数的是「带素材引用的段」，判在投递之前（投出去再拒，用户已经看见它发出去了）。 | `reference/agents/packages/host/src/modules/api/agent.ts:18`（`MAX_ASSETS_PER_MESSAGE = 4`）、`:264-291`（`assertAssetCount`，注释写明「数的是段不是 Asset id」「判在投递之前」） | 4.6（「一条消息最多 4 张」）；「判在投递之前」缺，见 3.5 补记与 4.6 | `packages/sdk/src/session/Session.ts:932-939`（`MAX_ASSETS_PER_MESSAGE = 4`）+ `:962-976`（判在投递之前，句子带两个数） |
| 7.3 | 客户端粘贴图片时认同一个 4MB 上限：超了当场说「太大」，不截断。 | `reference/cli/src/clipboard.ts:13`（`MAX_CLIPBOARD_IMAGE_BYTES = 4 * 1024 * 1024`）、`:142-158`（超限返回 `too-large` 与字节数） | 3.5（「客户端粘贴…超限报错不截断」）+ 4.6 | 由 `cli` 仓承担：本仓给 `asset.upload`（`packages/sdk/src/asset/procedures.ts:30` 的 4MB，客户端粘贴那一半用同一个数，超了当场说「太大」） |
| 7.4 | 粘贴的长文本 256KB 到顶：超了报错不截断，并提示「建议先保存为文件，再用 @ 引用」。 | `reference/cli/src/clipboard.ts:15`（`MAX_CLIPBOARD_TEXT_BYTES = 256 * 1024`）、`:164-178`；`reference/cli/src/tui/screens/chat.tsx:468-476`；`reference/cli/src/i18n/zh.ts:57-58` | 4.6（「文本也有上限：粘贴的长文本 256KB 到顶…并提示先存成文件再用 `@` 引用」） | 由 `cli` 仓承担：本仓给 `session.push`（`content` 是一句话或一组段）；256KB 的草稿上限与「建议先保存为文件，再用 @ 引用」这句在客户端 |
| 7.5 | 客户端不自己预判「这张多大、还能贴几张」：粘贴图片时把上限交给宿主判，超限的话由宿主那一句原样上屏。 | `reference/cli/src/tui/screens/chat.tsx:453-461`（`readClipboardImage({}, Number.POSITIVE_INFINITY)`，注释与实现都把体积判据留在宿主） | 4.6（「不在客户端预判：客户端不自己算…超限由宿主或端点报错，客户端把它的话原样上屏」） | 由 `cli` 仓承担：本仓给 `asset.upload` —— 超限那一句由宿主说（`packages/sdk/src/asset/procedures.ts:135-141`），客户端原样上屏，不自己预判 |
| 7.6 | 粘贴时先问剪贴板里有没有图，有图就附加成图片；没有图才把文本粘进草稿。 | `reference/cli/src/tui/screens/chat.tsx:453-483` | 3.5（「客户端粘贴：先问剪贴板里有没有图，没有才粘文本」） | 由 `cli` 仓承担：剪贴板在客户端那一侧；本仓给 `asset.upload` 与 `session.push` 两条，附不附加成图片由客户端判 |
| 7.7 | 同一张图全机只存一份，按内容认、不看文件名：命中了就返回第一次那一行，不写第二份字节。 | `reference/agents/packages/host/src/modules/asset/service.ts:31-44`（按摘要去重，注释说明「摘要相同就是同一份字节，不该有第二个身份」）；`reference/agents/packages/host/src/modules/api/asset.ts:14-16`（`sha256` 出去就是为了让客户端认出「这是同一份字节」） | 4.6（「同一张图全机只存一份：按内容认，不看文件名」） | `packages/sdk/src/asset/Assets.ts:54-64`（`put()`：先算 sha256，命中已有行就交回第一次那一行，不写第二份字节） |
| 7.8 | 内容按原样入库：落库那份就是发给厂商那份，一个字都不清理（清理过前缀缓存就全 miss）。 | `reference/agents/packages/host/src/modules/api/agent.ts:222-262`（`withAssetBytes`：只把引用补成库里的字节，不改内容、不重排段） | 4.6（「内容按原样入库…一个字都不清理」） | `packages/sdk/src/asset/Assets.ts:52-70`（字节原样落 `blobs`、`mime` 原样收下，一个字都不清理） |
| 7.9 | 发出去的那一份按实发模型与端点重建：端点认 Files API 就给 `file` 块，其余端点内联 base64；模型看不见图就换成一段说得清的文本。 | `reference/agents/packages/sdk/src/agent-plugins/AssetTransportPlugin.ts:25-54`（三行对照表 + 为什么永远不拒）、`:67-90`（每次请求前按当下模型与端点重建） | 4.6（「发出去的那一份按实发模型重建」） | `packages/sdk/src/asset/Assets.ts:162-165` 的 `fileIdOf()` + `packages/sdk/src/asset/filesApi.ts` 的 `uploadFile()`（端点认 Files API 就换 `file_id`）；拿不到 `file_id` 时方言拼 base64，模型收不了图就换成一段文本 |
| 7.10 | 重建失败不重试、不判失效、不假成功：一段发不出去就换成一句说明，别的段与这条消息本身照发。 | `reference/agents/packages/sdk/src/agent-plugins/AssetTransportPlugin.ts:44-54`（「失败就报失败、不重试…绝不假成功，全失败就退回纯文本并说清楚」） | 4.6（同上一条的末句） | `packages/sdk/src/asset/transport.ts:112`、`:159`（重建失败的那一段换成一句说得清的 `text` 段，别的段与这条消息照发；不重试、不判失效） |
| 7.11 | 上传时量一次宽高（只解 PNG/JPEG 的文件头），解不出就是空，不重试、不告警 —— 它只给界面排版用。 | `reference/agents/packages/host/src/modules/asset/service.ts:38-39`（注释）、`:63-64`（`...probeImageSize(bytes)`）；`reference/agents/packages/host/src/modules/asset/types.ts:22-29`（宽高是可选的） | 4.6（「尺寸：上传时量一次宽高…解不出就是空，不重试、不告警」） | `packages/sdk/src/asset/Assets.ts:52-70` 的 `probeImageSize(bytes)`（只解 PNG/JPEG 文件头，解不出就不加那两格，不重试、不告警） |
| 7.12 | 删一条消息、删一段会话只删引用；引用归零才删素材行与磁盘文件。 | `reference/agents/packages/host/src/modules/asset/service.ts:119-129`（`sweepUnreferenced`：`countByAsset > 0` 就跳过，归零才删字节）；`reference/agents/packages/host/src/modules/session/rewind.ts:116-135`（撤回时先收 id、删完再扫）；`reference/agents/packages/host/src/modules/session/remove.ts:61-83`（删会话同一套） | 4.6（「素材什么时候真的被删：删一条消息、删一段会话只删引用；引用归零才删素材与磁盘文件」） | `packages/sdk/src/asset/Assets.ts:218` 的 `forget()`（删行 + 删字节 + 清两处内存）+ `packages/sdk/src/session/Sessions.ts:1793` 的 `releaseAssets()`（扫所有会话现读的引用，归零的才真删） |
| 7.13 | 字节落在 `<数据根>/assets/<sha256>`，用户给的名字只用于显示与下载时的文件名 —— 重名、改名都碰不到字节。 | `reference/agents/packages/host/src/modules/asset/types.ts:10-14`；`reference/agents/packages/host/src/modules/asset/service.ts:46-55`（先写临时文件再 rename）、`:135-137`（`pathOf`） | 4.6（「`__asset_id` 只是本地标记…」一段）；文件布局属机制，见 TRD | `packages/sdk/src/asset/Assets.ts:72-73`（`blobs.put(sha256, bytes)`）+ `packages/sdk/src/host/paths.ts` 的 `pathsFor()`（`blobDir: join(dataRoot, "assets")`） |
| 7.14 | 终端里不展开图片：给一行占位，写清这张图是「素材在宿主」「内联在消息里」还是「一个网址」，再给文件名与尺寸（解不出就写「未知」）。 | `reference/cli/src/tui/screens/message-images.ts:44-58`；`reference/cli/src/i18n/zh.ts:304-310` | 4.5（「终端里不展开图片：给一行占位，写清这张图是素材在宿主、还是内联在消息里，再给文件名与尺寸」） | 由 `cli` 仓承担：本仓给 `asset.get`（`mime` + `base64`）与消息里 `{ type: "image", assetId, width?, height? }` 那一段；那行占位文案（素材在宿主 / 内联在消息里 / 一个网址）在客户端 |
| 7.15 | 有一个键能在本会话的图片里挑一张，取回来后交给本机默认程序打开；取不到、本机没有打开命令、打开失败各有各的提示，不糊成一句「打不开」。 | `reference/cli/src/tui/screens/common-keys.ts:69-77`（`Ctrl+O`）；`reference/cli/src/i18n/zh.ts:85-93`（选择器标题、取不到、没有打开命令、打开失败四种文案） | 4.5（「另有一个键能在本会话的图片里挑一张…取不到、本机没有打开命令、打开失败各说各的」） | 由 `cli` 仓承担：本仓给 `asset.list`（这一段引用到的去重素材）与 `asset.get`；挑图、交给本机默认程序、三种失败提示都在客户端 |
| 7.16 | ⚠️已改口 更早那一版把单张图片上限写成 20MB（`prd/03-legacy.md` 3.5 曾按这个数记），reference 里这个数从来不是 20MB。 | `reference/cli/src/clipboard.ts:13`（`4 * 1024 * 1024`）；`reference/agents/packages/host/src/modules/api/asset.ts:36`（同一个数） | 判词在 4.6「上限：一张最多 4MB…旧版（2026-12 的发布点）就是 4MB，20MB 是更早那一版的数」。20MB 不是存量，别搬回去 | 判词：已改口，不许搬回 —— 单张上限是 4MB（`packages/sdk/src/asset/procedures.ts:30`），20MB 这个数在本仓从来没有过。已改口，不许搬回 |
| 7.17 | 附件上限只管「一张多大」和「一条几张」这两条；「宿主提供上传入口」是新增的那一半，与粘贴走同一套上限与数值。 | `reference/agents/packages/host/src/modules/api/asset.ts:58-94`（`upload` 这个入口，注释：「宿主提供这个入口，粘贴只是客户端那一半，两条路上限与数值一致」） | 4.6（「谁提供入口：宿主提供上传入口…两条路上限与数值一致」）。旧版只约束粘贴这一条路，那是已作废的口径（判词同在 4.6） | `packages/sdk/src/asset/procedures.ts` 的 `asset.upload`（宿主那一半的上传入口，与粘贴走同一份上限 `MAX_ASSET_BYTES`）+ `packages/sdk/src/session/Session.ts:962` 的「一条最多几张」，两条上限就是全部 |

本节 17 行；`⚠️已改口` 1 行（7.16 的 20MB 旧数）；盘点时的 PRD 缺口 1 行（7.2「判在投递之前」这条时机没写进正文）。

## 八、客户端（终端界面）：状态栏、六阶段、subagent 分栏、渲染、输入、键位、通知与台账

| 编号 | 行为 | 证据 | PRD 落点 | 新落点 |
|---|---|---|---|---|
| 8.1 | 状态栏按块排：第一块是身份（模型 + 思考强度），接着是用量（本次 / 累计）、速率，最后是快捷键垫底；宽度不够时整块顺延到下一行，不把一块劈成两半。 | `reference/cli/src/status-blocks.ts:35-54`（五块的顺序：identity / gates / usage / rate / keys）；`reference/cli/src/tui/status-segments.ts:43-80`（按空格整块换行）；`reference/cli/src/tui/components.tsx:160-226`（逐块渲染） | 3.9（「状态栏按块排：模型 · 助手 · 思考强度 ｜ 用量 ｜ 快捷键…窄屏时整块换到下一行」）。reference 的身份块只有「模型 + 思考强度」，没有「助手」这一格 —— PRD 多了「助手」，建议按实现订正 | 由 `cli` 仓承担：本仓给 `session.open`（这一段 + 消息 + 排队区，一次往返答完）与 `session.update` 流上 `_session` 那一片；状态栏怎么分块在客户端 |
| 8.2 | 状态栏还多一块闸的状态（闲忙 + 收信 / 受理 + 已终止），这块是 PRD 3.9 没提、但 4.1 要求「四件事用户都要看得见」的那一块。 | `reference/cli/src/tui/components.tsx:170-198`；`reference/cli/src/status-blocks.ts:10-18` | 4.1（「这四件事用户都要看得见」）；3.9 的块表缺这一块 | 由 `cli` 仓承担：本仓给 `session.gates` 与 `session.update` 流上 `_paused` 那一片（`alive` / `inputPaused` / `outputPaused` 都在视图上） |
| 8.3 | 累计用量把所有层级的 subagent 都算进去（子 agent 那一份长在委派那次工具消息上），漏了用户会发现账单比界面大。 | `reference/cli/src/session.ts:622-641`（主记忆 + 各 subagent 分栏，已经计过的按 `tool_call_id` 去重） | 3.9（「累计必须含所有层级的 subagent」）；卷首第 7 条（合计由客户端按 `messages` 汇总） | 由 `cli` 仓承担：本仓给 `session.update` 流上 `_subagent` 那一片（子那一轮的消息原样带着 `usage`）；把各层级加起来是客户端的账 |
| 8.4 | 速率：生成中是最近两秒的实时值；停下之后换成本次平均值，且优先用端点回来的真实输出计数（拿不到才用估算）。 | `reference/cli/src/session-rate.ts:132-134`（`LIVE_WINDOW_MS = 2000`）、`:193-210`（`setExact` 优先、`finish` 算平均）、`:229-242`（实时窗口）；`reference/cli/src/tui/components.tsx:213-222` | 3.9（「速率：生成中是近两秒实时值；停下后换成本次平均值（优先用真实输出计数）」） | 由 `cli` 仓承担：本仓给 `agent_message_chunk` 与 `message.finished`（`usage` 在消息上，端点回来的真数就在那一格）；速率怎么算在客户端 |
| 8.5 | 生成中把「正在做什么」分阶段说清：连接中 → 等待首字 → 思考中 → 调用工具（带工具名）→ 等待工具返回（并行时只念还在跑的）→ 输出中；交接中另有一句「正在交接」。 | `reference/cli/src/session-phase.ts:66-102`；`reference/cli/src/i18n/zh.ts:38-47` | 3.9（「生成中分阶段说清」全段） | 由 `cli` 仓承担：本仓给 `session.update` 流上 `_request_open`、工具那几片与 `_handoff`；阶段行怎么念在客户端 |
| 8.6 | subagent 单独成栏：出现哪些、各自什么状态（跑着是闪的圆点、完成绿、失败红、被中断灰），本次结束之后栏目自动收起。 | `reference/cli/src/tui/screens/agent-tabs.tsx:14-22`（状态与颜色）、`:51-72`（分栏渲染与闪）；`reference/cli/src/subagent-status.ts:4-16`（四种结局） | 3.9（「subagent 要能单独看…失败必须显示失败；本次结束栏目自动收起」） | 由 `cli` 仓承担：本仓给 `session.update` 流上 `_subagent`（带 `toolCallId` 与 `done`）；那一栏的颜色与自动收起在客户端 |
| 8.7 | 点进一个 subagent 能看它自己的思考与工具调用，父的消息始终在主转录里。 | `reference/cli/src/tui/screens/chat.tsx:862-864`（输入框为空时左右方向键切换分栏）；`reference/cli/src/tui/screens/agent-tabs.tsx:46-72`；`reference/cli/docs/zh/interface.md:73-75` | 3.9（「点进去能看它自己的思考与工具调用」）；6（「subagent 是输入框上方的 tabs」） | 由 `cli` 仓承担：本仓给 `session.update` 流上 `_subagent` 那一片（子那一轮的消息逐条给）；点进去看它自己的思考与工具调用在客户端 |
| 8.8 | 工具调用压成一行（`⚙ 工具名` + 参数按 JSON 高亮），不把整段参数摊成多行。 | `reference/cli/src/tui/screens/lines.ts:166-175`（`toolSpans`）；`reference/cli/src/tui/screens/messages-view.ts:83-87` | 3.9（「工具调用压成一行、参数按 JSON 高亮」） | 由 `cli` 仓承担：本仓给 `session.update` 流上工具那几片（名字与参数原样）；压成一行、JSON 高亮在客户端 |
| 8.9 | 围栏代码块按语言高亮，并且保留围栏标记（``` 那一行照常画出来，不吞掉）。 | `reference/cli/src/tui/screens/lines.ts:177-190`（`splitFences` 后先画开围栏行，再按语言高亮）；`reference/cli/src/tui/highlight.ts:61-63`（围栏识别）、`:42-52`（`highlightCode`） | 3.9（「围栏代码块按语言高亮并保留围栏标记」） | 由 `cli` 仓承担：本仓给 `agent_message_chunk`（围栏标记原样在正文里，不吞）；按语言高亮在客户端 |
| 8.10 | 已经不在上下文里的消息要有迹可循：那些消息整行打删除线，不是直接消失。 | `reference/cli/src/tui/screens/messages-view.ts:46-51`（`struck: true`）、`:36-39`（判据：已完成且没被 `omit`） | 3.9（「已经不在上下文里的消息要有迹可循（删除线）」） | 由 `cli` 仓承担：本仓给 `session.update` 流上 `_message_removed`（带 `messageId`）与 `session.history`；打删除线还是抹掉在客户端 |
| 8.11 | 单条回答内部的顺序恒定：思考 → 工具调用 → 正文，三段都在时按这个次序排。 | `reference/cli/src/tui/screens/messages-view.ts:67-92` | 3.9（「单条回答内部顺序恒定：思考 → 工具调用 → 正文」） | 由 `cli` 仓承担：本仓给 `session.open` 的 `messages`（思考、工具、正文都在这一条 assistant 上）+ 流上对应的几片；段与段的先后由消息本身定，怎么排是客户端 |
| 8.12 | 输入框多行、限高 8 行，窗口跟着光标走。 | `reference/cli/src/tui/screens/input.ts:10`（`INPUT_MAX_ROWS = 8`）；`reference/cli/docs/zh/interface.md:3` | 3.9（「多行、限高（8 行）、窗口跟光标」） | 判词：输入框本身（多行、限高 8 行、跟光标走）只在 `cli` 仓，本仓没有可点的落点，也不该有 |
| 8.13 | 输入 `/` 就列命令候选，继续输入按前缀收敛，`Tab` 补全成 `/命令 `，回车直接执行高亮项；未识别的命令回一句「未知命令（输入 /help 查看可用命令）」。 | `reference/cli/src/tui/screens/chat.tsx:836-844`（`Tab` 补全）、`:828-834`（回车执行高亮项）；`reference/cli/src/commands/registry.ts:104-111`（前缀收敛）；`reference/cli/src/i18n/zh.ts:292` | 3.9（「`/` 菜单：输入即列候选、继续输入按前缀收敛、`Tab` 补全；未识别的命令指向帮助；回车直接执行高亮项」） | 判词：斜杠命令那一面（候选、前缀收敛、`Tab` 补全、未知命令那句）只在 `cli` 仓；本仓没有一条「列命令」的过程，也不该有 |
| 8.14 | `@` 补全只把相对路径写进草稿，不把文件内容塞进消息 —— 要读的人自己用工具去读。 | `reference/cli/src/tui/mention.ts:86-88`（`mentionInsertText` = `@<path>`，目录补一个 `/`） | 3.9（「`@` 文件补全：只把相对路径写进草稿，不把文件内容塞进消息」） | 由 `cli` 仓承担：本仓给 `workspace.files`（相对路径清单，`packages/sdk/src/workspace/procedures.ts:123`）；把相对路径写进草稿、不塞文件内容在客户端 |
| 8.15 | `@` 的候选清单由宿主扫项目目录：整棵树走完再排序再截断（500 条、最多 6 段深）、5 秒超时即放弃、同一棵树 15 秒内只扫一遍、依赖与构建目录整棵跳过；第一次问立刻回「正在扫」，客户端过一会儿再问。 | `reference/agents/packages/host/src/modules/workspace/mentions.ts:8-24`（四个数：500 / 6 段 / 5 秒 / 15 秒）、`:26-42`（跳过的目录）、`:79-118`（`scanning` 与 `ready` 两种回答）、`:120-135`（走完再排序再截断）；`reference/cli/src/i18n/zh.ts:8`（「正在读取工作区文件…」） | 3.9（「数据按需扫…有条数上限、超时即放弃、十几秒缓存，第一次问要能立刻回『正在扫』」）。PRD 写「git `ls-files` 优先」，reference 明确不这么做（`mentions.ts:120-134` 写了三条理由：没装 git / 不是仓库 / `.git` 是文件都会失败，且未跟踪的新文件恰恰最想被提到）—— 建议按实现订正 | `packages/sdk/src/workspace/procedures.ts:118-131`（`workspace.files`：第一次问回 `scanning`，扫完落缓存、之后是 `ready`）+ `packages/sdk/src/workspace/mentions.ts`（整棵树走完再排序再截断、500 条、最多 6 段深、5 秒超时、同一棵树 15 秒内只扫一遍、依赖与构建目录整棵跳过） |
| 8.16 | 输入历史就是这段会话里用户说过的话（带图的那条连图一起恢复），不是跨会话的全局历史。 | `reference/cli/src/tui/chat-history.ts:44-46`（`userDrafts`：只取本段 `role === User`）、`:19-42`（文本 + 图片 + 素材 id 一起还原） | 3.9（「输入历史＝该会话里的用户消息（带图的那条连图一起恢复）」） | 由 `cli` 仓承担：本仓给 `session.open` 的 `messages`（用户说过的话与图都在那一份里）；从中取输入历史在客户端 |
| 8.17 | 空会话有欢迎内容（logo + 一句话 + 三格版本号），不留一个空白屏。 | `reference/cli/src/tui/screens/welcome.ts:8-30`；`reference/cli/src/i18n/zh.ts:303` | 3.9（「空会话要有欢迎内容」） | 由 `cli` 仓承担：本仓给 `host.initialize`（三格版本号 `versions`）与 `session.list`；logo、那句话与空会话的摆法在客户端 |
| 8.18 | 防误退出：`Ctrl+D` 连按两次才退，第一次只提示「再次按 Ctrl+D 退出」。 | `reference/cli/src/tui/screens/common-keys.ts:79-100`（`CTRL_D_WINDOW = 800`）；`reference/cli/src/i18n/zh.ts:71` | 3.9（「防误退出」） | 判词：`Ctrl+D` 连按两次只发生在终端那一侧（`cli` 仓），本仓没有可点的落点，也不该有 |
| 8.19 | 生成中按 `Esc` 中断；输出闸关着时按 `Ctrl+R` 继续受理；`Ctrl+O` 挑一张图打开；`Ctrl+P` / `Ctrl+N` 翻输入历史；`PgUp` / `PgDn` 之外认 `Ctrl+B` / `Ctrl+F` 翻页。 | `reference/cli/src/tui/screens/chat.tsx:884-906`（`Esc`：交接中放弃交接、生成中中断）、`:757-764`（`Ctrl+R`）、`:810-818`（`Ctrl+P` / `Ctrl+N`）；`reference/cli/src/tui/screens/common-keys.ts:11-43`（翻页键，含 `Ctrl+B` / `Ctrl+F`）、`:69-77`（`Ctrl+O`） | 4.5（「生成中按 `Esc` 中断；输出闸关着时按 `Ctrl+R` 继续受理…翻页除 `PgUp` / `PgDn` 外认 `Ctrl+B` / `Ctrl+F`」） | 由 `cli` 仓承担：本仓给 `session.cancel` / `session.continue` / `session.history` / `asset.list`；按键绑定（`Esc` / `Ctrl+R` / `Ctrl+O` / `Ctrl+P` / `Ctrl+N` / `Ctrl+B` / `Ctrl+F`）在客户端 |
| 8.20 | 不设 `Alt` 组合：应用级动作只落在 `Ctrl` 上（带 `meta` 的按键不进输入）。 | `reference/cli/src/tui/screens/chat.tsx:918`（`char && !key.ctrl && !key.meta && !key.super` 才当输入）；`reference/cli/docs/zh/interface.md:55`（「没有 `Alt` 快捷键」整段，附理由） | 4.5（「不设 `Alt` 组合…应用级动作只落在 `Ctrl` 上」） | 判词：按键映射（不设 `Alt` 组合、应用级动作只落 `Ctrl`）只在 `cli` 仓，本仓没有可点的落点 |
| 8.21 | 通知不进消息流：`Ctrl+X` 清本会话的通知，`Ctrl+G` 清全部（清全部要先确认，并说清会连全局通知与其他会话的通知一起清）。 | `reference/cli/src/tui/screens/common-keys.ts:45-67`；`reference/cli/src/i18n/zh.ts:73,78-84`；`reference/cli/docs/zh/interface.md:15,78-79` | 4.5（通知是独立通道、「清分三个粒度：清一条、清一段会话的、清全部。清全部要明说」） | 由 `cli` 仓承担：本仓给 `notice.list` / `notice.delete` / `notice.clear`（`packages/sdk/src/notice/procedures.ts`）；`Ctrl+X` / `Ctrl+G` 两个键与「清全部要先确认」在客户端 |
| 8.22 | 出错之后有一个入口让人翻最近几次失败的原件：走到哪一步、宿主给的分类码、原错误的类型与原文、一层层的原因。 | `reference/cli/src/commands/handlers.ts:1056-1070`（`cmdError`，可按序号翻）；`reference/cli/src/i18n/zh.ts:148-158`（六格文案） | 4.7（「用户能自己翻失败…走到哪一步、宿主给的分类码、原错误的类型与原文、一层层的原因」） | 由 `cli` 仓承担：本仓给 `host.diagnostics`（`packages/sdk/src/api/coreProcedures.ts:104`）与线上那一帧（`hostCode` / `details` / `original` / `errorName` / `issues`，附录 B）；把最近几次失败留成环形缓冲在客户端。本仓另有一处自己的落点：`packages/sdk/src/plugins/crash/`（订阅 `agent.failed`，`index.ts`）把那一刻这一段的消息与那条错误写成 `<数据根>/logs/crash/<会话 id>-<毫秒>.json`（`CrashDump.ts:49`），并在这一段上留一条 `crash_dump` 永久通知（路径写在通知里，一段会话只留一条）。判断题的原件在线上那一帧，可复盘的那一份在盘上这个文件 |
| 8.23 | 只留最近 8 次失败；超出时明说「只保留最近 N 次、可按序号看 1 到 N」，不给一个翻不到东西的入口。 | `reference/cli/src/failure-ledger.ts:3`（`MAX_FAILURES = 8`）、`:5-12`（只留最近 8 条）；`reference/cli/src/i18n/zh.ts:151`（`cmd.error.range`） | 4.7（「只留最近 8 次，超出时说清…」） | 判词：只留最近 8 次失败是客户端那一侧的缓冲与序号，本仓没有可点的落点，也不该有 |
| 8.24 | `/version` 一行四格：客户端、宿主、宿主侧的 SDK 与 Core；问不到宿主就写「未知」，不拿本机内联的数字顶替。 | `reference/cli/src/commands/handlers.ts:1035-1054`；`reference/cli/src/i18n/zh.ts:197-198` | 4.5（「版本：一行四格…问不到宿主就写『未知』，不拿本机自带的那份数字顶替」） | 宿主侧：`packages/host/src/version.ts` 的三个版本在**构建期**注入（`rolldown.config.mjs` 的 `define` 三格），`host.initialize` 与 ACP 的 `initialize.info.versions` 各交一次；`AppDeps.versions` 从根上进。SDK 与 Core 被捆进产物，运行期读它们的 `package.json` 不可能。判据 `acp-smoke` 11.1 / 11.3（把 `dist` 整个拷到别处再跑 `version`，仍报得出）。客户端显示那四格仍在 `cli` 仓 |
| 8.25 | `/editor` 把输入框里的东西交给系统编辑器写，保存后内容回到输入框，不自动发出去。 | `reference/cli/src/commands/handlers.ts:584-594`（写临时文件 → 挂起界面 → 打开编辑器 → 读回 → `setInputText`） | 4.5（「长消息：有一个入口把输入框里的东西交给系统编辑器写，保存后内容回到输入框，不自动发出去」） | 判词：`/editor` 把草稿交给系统编辑器、保存后回填输入框，全在 `cli` 仓；本仓没有落点，也不该有 |
| 8.26 | 退出时把终端还回去：关鼠标上报、关 raw mode、恢复光标；下游管道关了（EPIPE）按正常结束处理，不算错误。 | `reference/cli/src/index.ts:5-7`（`EPIPE` 直接 `exit(0)`）；`reference/cli/src/tui/mouse.ts:1-3,33-39`（鼠标上报的开关）、`reference/cli/src/tui/cursor-quiet.ts:7-11`（光标安静与恢复） | 3.9（「退出要把终端还回去（关鼠标上报、关 raw mode、恢复光标）；下游管道关了（EPIPE）按正常结束处理」） | 判词：关鼠标上报、关 raw mode、恢复光标、`EPIPE` 按正常结束处理，都在终端那一侧（`cli` 仓）；本仓只管 `host.shutdown` 那条过程，不碰终端 |
| 8.27 | 整帧高度稳定：布局先算好行数再渲染，不靠渲染时折行；输入框吸底。 | `reference/cli/src/tui/screens/layout.ts:5-14`（状态栏 2 行、分栏 1 行等固定预算）、`:52-80`（`computeChatLayout`：先按各块行数算出底部固定区，再分配转录高度）；`reference/cli/docs/zh/interface.md:3`（「整帧高度恒等于终端行数——布局先算好行数再渲染，不靠渲染时折行」） | 3.9（「整帧高度稳定、输入框吸底、不许二次折行」） | 判词：整帧高度先算好行数再渲染、输入框吸底是客户端排版，本仓没有可点的落点 |
| 8.28 | 第一次进某个目录，界面先让人选一个项目；还没选之前 `@` 补全不可用，并且说清原因（不是假装没有文件）。 | `reference/cli/src/tui/screens/workspace-pick.tsx:24`（选择项目的浮层）；`reference/cli/src/i18n/zh.ts:77`（`notice.mentionNoWorkspace` =「尚未进入工作区：@ 补全暂不可用」） | 4.5（「第一次进某个目录，先让人选一个项目；还没选之前 `@` 补全不可用，并且要说清原因」） | 由 `cli` 仓承担：本仓给 `workspace.list` / `workspace.ensure`；「第一次进某个目录先让人选一个项目」与「`@` 补全不可用」那句在客户端 |
| 8.29 | 需要等 agent 空闲的命令（`/model`、`/think`、`/back`、`/handoff`、`/migrate`）在跑的时候直接拒，提示「处理中不可用」；`/title`、`/handoff`、`/migrate` 执行期间输入框被拦住（打的字不生效，不是丢了）。 | `reference/cli/src/commands/registry.ts:17,19,25-26,33-34`（`needsIdle` 与 `blocksInput` 两个属性）；`reference/cli/src/commands/handlers.ts:1274-1281`；`reference/cli/src/i18n/zh.ts:127-129`；`reference/cli/docs/zh/commands.md:82-89` | 4.2 末节（「忙的时候不许改设置…回一句『处理中不可用』」＋「要等模型的那几条命令执行期间输入框被拦住」）；`/model`、`/think` 的「忙时拒绝」与 4.2 的「忙时二次确认」冲突，见本册第 2.24 行 | 判词：「要等 agent 空闲才许用」那半已改口（见 2.24）；今天忙时的判据在 `session.rewind` 的 `busy`（`reason: working` / `pending`，`packages/sdk/src/session/Sessions.ts` 的 `rewind()`）与 `handoff.start` 的 `handoff-busy` 上，执行期间拦住输入框那一半在客户端 |

本节 29 行；`⚠️已改口` 0 行（与今天新口径冲突的两条已经记在第 2.24 行与第 4.26 行）；盘点时的 PRD 缺口 2 行（8.2 状态栏的闸那一块、8.15 的扫描策略要按实现订正）；另有一处 PRD 多写了东西（8.1 的「助手」那一格 reference 里没有）。

## 九、宿主运维：启动参数、单实例、明文 ws、凭证、退出码、升级

| 编号 | 行为 | 证据 | PRD 落点 | 新落点 |
|---|---|---|---|---|
| 9.1 | 宿主用 `--port` / `--host` / `--public` / `--ai-zen-dir` 起；不带子命令就当 `serve`（`agents-host --port 0` 与 `agents-host serve --port 0` 等价）。 | `reference/agents/packages/host/src/cli.ts:26-36`（用法串）、`:102-147`（子命令与选项解析，含「不带子命令就是 serve」） | 4.5（「宿主是一个能被管理的常驻进程：端口、监听地址、数据根都能在启动时指定」） | `packages/host/src/cli.ts`：`--ai-zen-dir` / `--port` / `--host` / `--public` 四个选项齐（`--public` 与 `--host` 互斥，同时给是用法错、退出 2），不带子命令等同 `serve`。判据 `acp-smoke` 11.2 |
| 9.2 | 数据根由环境变量 `AI_ZEN_DIR` 决定，缺省 `~/.ai-zen`；`--ai-zen-dir` 只是把它写进同一个环境变量，读法只有一处。 | `reference/agents/packages/host/src/infra/paths.ts:4-7`；`reference/agents/packages/host/src/cli.ts:93-100` | 4.5（「数据根缺省 `~/.ai-zen`」） | `packages/sdk/src/host/paths.ts:7-9` 的 `resolveDataRoot()`（只读 `AI_ZEN_DIR`，缺省 `~/.ai-zen`）；全仓读数只这一处，`--ai-zen-dir` 在 `packages/sdk/src/host/cli.ts` 里写进同一个环境变量 |
| 9.3 | 启动之后打印五行：监听地址、版本、发现文件、日志目录、凭证文件；对外实例第五行换成「用 `token create` 造一串再分发给要连的设备」。 | `reference/agents/packages/host/src/cli.ts:223-243`；`reference/agents/docs/zh/host.md:14` | 4.5（同上）；五行这份清单缺，见 `reference/agents/docs/zh/host.md:14` | `packages/sdk/src/host/cli.ts` 的启动五行；凭证那一行由 `const local = options.host === LOOPBACK` 分岔：本机实例报真实路径（`paths.tokenFile`，即 `<数据根>/run/token.v2`，由 `credential/local.ts` 的 `ensureLocalToken` 真的写出来），对外实例报 `Run "agents-host token create --note <note>" to mint a credential, …` |
| 9.4 | 已经有一台宿主在服务时，第二台打印它的地址就退出，不抢端口（这是正常结果，不是错误）。 | `reference/agents/packages/host/src/cli.ts:211-217`；`reference/agents/packages/host/src/app.ts:614-617`（`listening.on = "elsewhere"`）、`:811-814`（`serving` 为假） | 4.5（「已经有一台在服务时，第二台打印它的地址就退出，不抢端口」） | `packages/host/src/hostFile.ts`（`isProcessAlive`：只有 `ESRCH` 算死）+ `packages/host/src/cli.ts`（起来先读发现文件，活着就打印它的地址并以 0 退出，不抢端口也不改文件）。实测：同一数据根起第二台，stderr 一行 `already serving at ws://… (pid …, data root: …): nothing to do`，退出码 0 |
| 9.5 | 本机实例只监听回环地址（`127.0.0.1`）；加 `--public` 才监听所有网卡（`0.0.0.0`）。 | `reference/agents/packages/host/src/app.ts:70-72`（`LOOPBACK` / `PUBLIC`）、`:621-624`（`deps.host ?? (this.local ? LOOPBACK : PUBLIC)`）；`reference/agents/docs/zh/host.md:8-9` | 4.5（「对外监听时只说明文 WebSocket」前一句） | `packages/host/src/cli.ts`：缺省 `127.0.0.1`；`--public` 才 `0.0.0.0`，且只说明文 WebSocket、不做 TLS（注释里写明）。`host.json.url` 报的是实际绑上的那一条（`ws://0.0.0.0:<port>`），不是替换成回环地址 |
| 9.6 | 对外监听时只说明文 WebSocket，不提供 TLS：要加密就在前面套一层反向代理。 | `reference/agents/docs/zh/host.md:110-116`（对外实例三条，含「宿主只说明文 WebSocket，不提供 TLS」）；实现侧全仓没有任何 TLS / https 分支（`reference/agents/packages/host/src/app.ts:621-640` 只有 `WebSocketServer`） | 4.5（「对外监听时只说明文 WebSocket：没有 TLS，要加密就在前面套一层反向代理」） | `packages/sdk/src/server/trpc.ts:272`（只 `new WebSocketServer({ host, port })`）；全仓 `tls` 与 `https.createServer` 零命中 —— 对外只有明文 ws |
| 9.7 | 对外实例不落本机凭证文件：那台机器上的凭证只能由人现造一串、明文只在造出来的那一次出现，再手工交给要连的设备。 | `reference/agents/packages/host/src/cli.ts:235-240`（对外实例不写 `run/token`，只提示怎么造）；`reference/agents/packages/host/src/app.ts:308-312`（只有 `this.local` 且没有别人在服务时才写） | 4.5（「此时本机凭证不再落盘，别的设备只能由人现造一串、明文只在造出来的那一次出现」） | `packages/sdk/src/host/cli.ts` 的 `serve()`：本机实例在 `listen` 之前调 `ensureLocalToken(new Credentials(app), paths.tokenFile)`，对外实例一步都不碰（`run/` 下只写发现文件）；`packages/sdk/src/credential/local.ts` 的 `ensureLocalToken`。判据 `acp-smoke` 11.2 那一带与写手的手工自验（对外实例库里凭证 0 行） |
| 9.8 | 本机那一串凭证重启不会被换掉：只要库里还认它，就继续交付同一个明文（换了客户端下次就连不上）。 | `reference/agents/packages/host/src/modules/credential/local.ts:7-24`（判据只有「库里认不认这一串」，认的原样留着）；`reference/agents/docs/zh/host.md:42` | 4.5（「本机那串重启不会被换掉」） | `packages/sdk/src/credential/local.ts` 的 `ensureLocalToken`：判据只有「库里认不认文件里那一串」（`Credentials.verify` → 存储 `credentials.byDigest`）；认的就不动文件。用例 `packages/sdk/src/credential/Credentials.test.ts` 的「重启之后还是同一串」（真开库、关库、再开库） |
| 9.9 | `token create` 造一串凭证：明文只在那一次输出里出现，库里只存摘要；`token list` 看状态与备注；`token revoke <id>` 吊销（重复吊销会说明它早已吊销）。 | `reference/agents/packages/host/src/cli.ts:381-396`（create：输出明文 + 「只显示一次，库里只存 SHA-256」）、`:398-411`（list）、`:413-424`（revoke）；`reference/agents/docs/zh/host.md:36-42` | 4.5（「凭据归宿主：客户端只做『记住密码』与连接管理，不提供创建 / 列出 / 吊销」）；三条命令的行为缺 | `packages/sdk/src/host/cli.ts` 的 `parseTokenCommand` / `runToken` / `formatCredential` 与 `packages/sdk/src/credential/Credentials.ts`（`create` 交回明文一次、`list`、`revoke` 的 `alreadyRevoked`）+ 存储 `store/Store.ts` 的 `CredentialsStore`（`put` / `get` / `byDigest` / `list`，两份实现）。用法错回 `2`、认不出的 id 回 `1` |
| 9.10 | 退出码三分且稳定：`0` 成功、`1` 跑起来之后的失败、`2` 调用方式用错（参数认不出、端口不是数字、多余的位置参数）。 | `reference/agents/packages/host/src/cli.ts:464-468`（`invalid` → `2`）、`:509-512`（其余异常 → `1`）、`:199-221`（正常起停走 `0`） | 4.5（「退出码三分：`0` 成功、`1` 跑起来之后的失败、`2` 调用方式用错。脚本靠这条分界，所以要稳定」） | `packages/sdk/src/host/cli.ts`：`0` 成功（含 `serve` 收尾、`version`、`--help`、`acp` 的 EOF）；`1` 跑起来之后的失败（`token revoke` 认不出的 id 也走这一档）；`2` 调用方式用错（参数认不出、端口不是数字、`token` 缺子命令或子命令位子上给选项）。实测 `version=0` / `--port abc=2` / `token=2` / `--help=0` / `token revoke <不存在的 id>=1` |
| 9.11 | 升级时客户端去各发布标签里挑版本最高的那一个（预发布号也参与比较，但没有正式版高）。 | `reference/cli/src/version-compare.ts:60-68`（`pickNewest`）、`:33-57`（比较规则：核心号逐段比，正式版高于同号预发布）；`reference/cli/src/commands/handlers.ts:951-968`（取 dist-tags → 挑最高 → 与当前版本比） | 3.8（「升级：在所有发布标签里挑版本最高的那个」）；4.5（远端宿主同一套） | 由 `cli` 仓承担：本仓给 `host.initialize` 的三格版本号与 `host.upgrade`（只收一个具体号，`packages/sdk/src/host/lifecycle.ts:41` 的 `VERSION`）；挑最高版是客户端的事（同一处注释写明） |
| 9.12 | 宿主只认一个具体版本号：先验「这一版拿得到」（磁盘上已经是它，或 registry 上有这个号），再写 pin，再以升级为由退出；验不过就报「拿不到」且不退出。 | `reference/agents/packages/host/src/modules/update/service.ts:29-35`（三段分工：挑版本是客户端的事）、`:44-80`（验 → 写 pin → 请退出） | 4.5（「远端宿主也要能升级…装包只能发生在宿主那台机器上 —— 宿主不自装包、不 exec 回自己」） | `packages/sdk/src/host/lifecycle.ts:189` 一带的 `upgrade()`：先验「这一版拿得到」（磁盘上就是它，或 `registryHas`），再 `writeVersionPin()`，再 `requestRestart()`；验不过报 `version-not-available` 且不退出 |
| 9.13 | 升级的落点是数据根下 `run/next-version.json`，与「此刻谁在服务」的 `run/host.json` 是两件事；宿主不自己拉起自己。 | `reference/agents/packages/host/src/infra/paths.ts:24-30`（两件事分开写清）、`:33-44`（三份文件的位置）；`reference/agents/packages/host/src/infra/versionPin.ts:8-17` | 4.5（「由启动方式接管」）；`reference/agents/docs/zh/host.md:93` | `packages/sdk/src/host/paths.ts:30`、`:50`（`run/next-version.v2.json` 与 `run/host.v2.json` 是两个文件）+ `packages/sdk/src/host/versionPin.ts`；宿主只写 pin、不自己拉起自己 |
| 9.14 | 宿主以升级为理由退出时用专用的退出码 75，与「正常关闭」的 `0` 分开 —— 启动方式据此分清「照 pin 重拉」与「就是关了」。 | `reference/agents/packages/host/src/app.ts:74-82`（`UPGRADE_EXIT_CODE = 75` 与理由）、`:697-710`（pin 先落盘、再请退出） | 4.5（「升级」）；75 这个数缺，建议进 4.5 或 TRD | `packages/sdk/src/host/lifecycle.ts:27`（`UPGRADE_EXIT_CODE = 75`）+ `exitOnce()`（正常关闭 `0`、升级 `75`，退出码只交一次） |
| 9.15 | 升级跑起来之后 pin 会被清掉：正跑着的这一版就是 pin 上写的那一版时清，免得下一次正常关闭时误导启动方式。 | `reference/agents/packages/host/src/app.ts:676-681` | 4.5（同上）；缺 | `packages/sdk/src/host/lifecycle.ts:219`（`shutdown()` 第 ④ 步 `clearVersionPin()`）+ `packages/sdk/src/host/cli.ts:258-259`（pin 上那一版就是正跑着的这一版时清掉） |
| 9.16 | 升级的副作用要提前说清：本机其他客户端（含桌面端）会断开；正在跑的那一次请求会被中断，而且不会自己重发。 | `reference/cli/src/i18n/zh.ts:180-181`（确认框正文含「本机连接的其他客户端（含桌面端）将断开」）；`reference/cli/docs/zh/commands.md:76`（「这期间本机其他客户端（含桌面端）会断开…正在跑的那一次请求会被中断」） | 4.5（「升级的副作用要提前说清」）；3.8 | 由 `cli` 仓承担：本仓给 `host.upgrade`（回 `{ version, restarting: true }`，退出码 75）；「其他客户端会断开、在途那一次会中断」这两句写在客户端确认框里 |
| 9.17 | 宿主已经是最新版时明说「已是最新版本 v…，无需升级」，不发起升级。 | `reference/cli/src/commands/handlers.ts:962-967`；`reference/cli/src/i18n/zh.ts:178` | 3.8（「升级」）；这一句缺 | 由 `cli` 仓承担：本仓给 `host.initialize` 的三格版本号；「已是最新版本 v…，无需升级」由客户端比出来、不发起 `host.upgrade` |
| 9.18 | 关闭宿主是一个显式动作：一条命令 + 一次二次确认，确认框里说清「本机连接的其他客户端（含桌面端）将断开」；客户端退出（`/exit`）不关宿主。 | `reference/cli/src/commands/handlers.ts:1222-1233`（`cmdShutdown` 二次确认）；`reference/cli/src/commands/registry.ts:40-41`（`shutdown` 与 `exit` 是两条命令）；`reference/cli/src/i18n/zh.ts:252-255`（确认文案） | 4.5（「关闭宿主是显式动作（命令 + 二次确认）；客户端退出不自动关宿主」） | 由 `cli` 仓承担：本仓给 `host.shutdown`（`packages/sdk/src/api/coreProcedures.ts:129`）；命令 + 二次确认在客户端，客户端 `/exit` 不调它 |
| 9.19 | 宿主的收尾与退出是同一套：先收尾（关库、断连接、关日志）再退出；第二次信号不触发第二遍收尾。 | `reference/agents/packages/host/src/cli.ts:245-268`（`SIGINT` / `SIGTERM` → `stop()` → `exit(0)`）；`reference/agents/packages/host/src/app.ts:684-710`（升级那一路的收尾次序） | 4.5（关闭宿主）；机制，未单列 | `packages/sdk/src/host/cli.ts:160-165`（`SIGINT` / `SIGTERM` 走同一个 `finish`）+ `HostLifecycle.stop()` 的 `stopping` 那一格（第二次信号拿到的是同一句 promise，不触发第二遍收尾） |
| 9.20 | 客户端连哪儿的优先级：显式地址（`--server` / `AI_ZEN_SERVER_URL`）与显式凭证（`AI_ZEN_SERVER_TOKEN`）优先；否则读数据根下的 `run/host.json` 与 `run/token`；探不到就拉起一个本机宿主。 | `reference/agents/docs/zh/host.md:84-93`（四条次序）；`reference/cli/src/mode.ts:52-56`（`--server`）、`reference/cli/src/connection.ts:43-56`（`readConnectPlan`：显式地址优先，否则读设置文件；显式令牌覆盖存的那一串） | 4.5（「记住上次连接 / 连接屏 / 拉起本机宿主或连远程 —— 都是客户端的事，宿主不掺和」） | 由 `cli` 仓承担：本仓给 `<数据根>/run/host.v2.json`（`packages/sdk/src/host/paths.ts:50`，地址与版本都在里面）与 `host.initialize`；「显式地址优先、否则读发现文件、探不到就拉起一台」那套在 `packages/sdk/src/server-client/` 的 `connectHostApi` 与 `cli` 仓 |
| 9.21 | `--server-status` 只打印宿主状态（JSON），不拉起宿主、不进界面；没在跑时用退出码 `1` 说话。 | `reference/cli/src/app.ts:139-143`（打印 JSON，`status.running ? 0 : 1`）；`reference/cli/src/mode.ts:73-76,87`（参数认领）；`reference/cli/src/i18n/zh.ts:376`（帮助里那句「JSON，未运行退出码 1」） | 4.5（「另有一个查询宿主状态的开关：只打印状态，不拉起宿主、不进界面，没在跑就用 `1` 说话」） | 由 `cli` 仓承担：本仓给 `<数据根>/run/host.v2.json`（`packages/sdk/src/host/paths.ts:50`）与 `host.initialize`；`--server-status` 这个开关、JSON 输出与退出码 `1` 在客户端（全仓零命中） |

本节 21 行；`⚠️已改口` 0 行；盘点时的 PRD 缺口 5 行（9.3 启动打印的五项、9.9 三条 `token` 命令的行为、9.14 退出码 75、9.15 pin 的清法、9.17「已是最新版本」那句）。

## 十、纯 stdio 与 shell 兜底钩子

| 编号 | 行为 | 证据 | PRD 落点 | 新落点 |
|---|---|---|---|---|
| 10.1 | 两条路互不混合：带位置参数、或 stdin / stdout 有一个不是 TTY，就走纯 stdio（一次性调用）；无参数且两个都是 TTY，或显式 `--tui`，才进全屏界面。 | `reference/cli/src/mode.ts:19-23`（`decideMode`）、`:96-108`（`--tui` 与 `decideMode` 的先后）；`reference/cli/docs/zh/getting-started.md:41-42` | 3.8（「交互界面」与「一次性输出」两条路，互不混合） | 由 `cli` 仓承担：本仓给 `runtime.agent.runOnce`（一次性那条路的全部入参：`cwd` + `agentId` + `content`）；TTY 分叉与 `--tui` 在客户端 |
| 10.2 | 强制进界面（`--tui`）但终端不支持时直接报错退出，不悄悄降级成管道，退出码 `2`。 | `reference/cli/src/mode.ts:96-97`（`tui-rejected`）；`reference/cli/src/app.ts:181-185`（报错 + `return 2`）；`reference/cli/docs/zh/getting-started.md:50` | 3.8（「强制进界面时…不在终端里就直接报错，不悄悄降级成管道」） | 判词：终端能力判断与退出码 `2` 只在 `cli` 仓；本仓没有一条过程回答「这个终端支不支持全屏」，也不该有 |
| 10.3 | 纯 stdio 那条路上 stdout 只放答案：模型最终那段正文原样写出去，别的（进度、日志、失败原因、保存提示）一律走 stderr。 | `reference/cli/src/stdio.ts:28-34`（两个写入口分开）、`:113-128`（把 `console.log` 整体改指 stderr）、`:172-174,226-228`（只把正文写 stdout） | 3.8（「答案写 stdout…日志与进度错误走 stderr」） | 由 `cli` 仓承担：本仓给 `runtime.agent.runOnce`（只交回这一次跑出来的 `messages`）；`stdout` 只放最终正文、其余一律走 `stderr` 在客户端 |
| 10.4 | 那条路上零 ANSI、零 emoji、零 spinner：一次性输出不装任何渲染库，也不画任何会动的帧。 | `reference/cli/src/stdio.ts:1-10`（整份 import 里没有任何终端渲染库，只有连接、会话与文本工具）、`:32-34`（`process.stdout.write(text)` 原样写） | 3.8（「零 ANSI、零 emoji、零 spinner」） | 判词：零 ANSI、零 emoji、零 spinner 是渲染层的事，本仓不画帧、没有可点的落点 |
| 10.5 | 退出码三分：成功 `0`、跑起来之后的失败 `1`（模型报错、端点错）、调用方式用错 `2`（没输入、没配置宿主、宿主上没有项目）。 | `reference/cli/src/stdio.ts:119-125`（没配置宿主 → `2`）、`:133-137`（没输入 → `2`）、`:154-160`（宿主上没有项目 → `2`）、`:168-171`（模型报错 → `1`）、`:183-189`（同上）、`:229-231`（其余异常 → `1`） | 4.5（「退出码三分：`0` 成功、`1` 跑起来之后的失败、`2` 调用方式用错」）；3.8 只写「成功 0、失败非 0」 | 由 `cli` 仓承担：本仓给 `runtime.agent.runOnce` 与 `packages/sdk/src/link/errors.ts` 那两套码（域错误带 `reason`、跨线折成 `HostError`）；退出码三分（0 / 1 / 2）在客户端 |
| 10.6 | 默认不落盘：一次性调用不建会话行、不建项目行，跑完就散，库里什么都不多。 | `reference/cli/src/stdio.ts:152-175`（不 `--save` 时走 `runtime.agent.runOnce`）；`reference/agents/packages/host/src/modules/api/agentRunOnce.ts:14-33`（「这条路上不建任何会话行…项目行也不建」） | 3.8（「默认不落盘（要存档得明说）」） | `packages/sdk/src/session/oneShot.ts`（`runtime.agent.runOnce`：入参是 `cwd` 不是 `workspaceId`，不建会话行、不建项目行，跑完就散） |
| 10.7 | 加了 `--save` 才把这次调用写成一段真会话：建会话、唤醒、投递、等它答完，然后把新会话 id 打到 stderr。 | `reference/cli/src/stdio.ts:177-228`（`session.create` → `wake` → `send` → 等答案 → `Saved session: <id>`）；`reference/cli/docs/zh/getting-started.md:46` | 3.8（「要存档得明说」）；4.5（「一次性调用要求存档时，把新会话的名字打到诊断流上」） | 由 `cli` 仓承担：本仓给 `session.create` / `session.wake` / `session.push` / `session.history`（`--save` 那条路就是这四条拼起来）；把新会话 id 打到 `stderr` 在客户端 |
| 10.8 | `--save` 那次不挪动「上次打开的是哪一段会话」 —— 脚本不该改动交互界面的续接位置。 | `reference/cli/src/stdio.ts:210-215`（打开镜像时 `remember: false`）；`reference/cli/src/session.ts:115-117`（只有 `remember !== false` 才记住） | 4.5（「一次性调用要求存档时…不挪动『上次打开的是哪一段会话』」） | 由 `cli` 仓承担：本仓给 `session.create`（新会话 id 原样交回）；`--save` 不挪「上次打开的是哪一段」是客户端自己不写那一份文件 |
| 10.9 | `--new` 明确要求「进界面时开新会话、别续接上一次」；在一次性那条路上被忽略（一次调用本就是一次性的）。 | `reference/cli/src/mode.ts:61-64`（认领 `--new`）、`:96-107`（只有 `tui` 那一支带 `newSession`，`stdio` 那一支不带）；`reference/cli/docs/zh/getting-started.md:47` | 3.8（「`--new` 明确要求『开新会话、别续接』；在一次性那条路上被忽略」） | 由 `cli` 仓承担：本仓给 `session.create` 与 `session.open`；`--new` 那个开关与「一次性那条路上忽略」在客户端 |
| 10.10 | 接着上次聊：客户端记住「上次是哪段会话」（按项目分别记），下次启动自动续接；续接不上就记一行原因、这次开一段新的。 | `reference/cli/src/session.ts:742-753`（续接与失败兜底）、`:809-818`（`<数据根>/cli/last-session.json`，按项目 id 存） | 3.8（「接着上次聊：记住『上次是哪段会话』，下次启动自动续接」）；3.10 | 由 `cli` 仓承担：本仓给 `session.list` / `session.open`；按项目记「上次是哪段」在客户端（`<数据根>/cli/last-session.json`） |
| 10.11 | 从管道喂内容时，命令行参数当指令、stdin 当正文，两段拼成一条消息；只有其一就用那一个。 | `reference/cli/src/stdio.ts:36-51`（`readStdin` + `mergePrompt`） | 3.8（「`cat 文件 ｜ ai "总结要点"` 通过管道传入内容，参数作为指令」——`reference/cli/src/i18n/zh.ts:374` 的帮助原文） | 由 `cli` 仓承担：本仓给 `session.push`（一句话或一组段都在那一格 `content` 上）与 `runtime.agent.runOnce`；把命令行参数与 `stdin` 拼成一条在客户端 |
| 10.12 | 既没有参数也没有管道输入时当场报错「没有输入」，退出码 `2`，不空跑一次请求。 | `reference/cli/src/stdio.ts:133-137` | 3.8（隐含在「一次性输出」那条路里）；这句拒因缺 | 由 `cli` 仓承担：本仓给 `runtime.agent.runOnce`（`content` 必填，空的那一次不发请求）；「没有输入」与退出码 `2` 在客户端 |
| 10.13 | 一次性调用那条路上没有可交互的界面，所以不挂表单登记表：需要人答的问题不会被替用户作答。 | `reference/agents/docs/zh/host.md:95-102`（「一次性调用（`ai "…"`）没有可交互的界面，因此那条路上不挂表单登记表」）；`reference/agents/packages/host/src/modules/api/agentRunOnce.ts:14-33`（这条路不建会话行，也就没有挂在会话上的表单） | 4.5（「问题的持久化、过期与作废状态」不做）；「一次性路上不挂表单」缺，建议进 4.5 | `packages/sdk/src/session/oneShot.ts` 的 `runOneShot()`：只装硬线与素材出网两颗钩子，deps 里没有 `forms` —— 那条路上没有表单登记表，需要人答的问题不会被替用户作答 |
| 10.14 | 装一次 shell 兜底钩子之后，终端里敲不出来的那条命令会被转进界面、当首条消息发给模型。 | `reference/cli/src/hook.ts:22-26`（写进 rc 文件的函数体是 `ai --tui --new -- "$@"`）、`:77-114`（`installHook`：写进 `.bashrc` / `.zshrc`）；`reference/cli/src/i18n/zh.ts:387` | 3.8（「shell 兜底钩子：装一次之后，终端里敲不出来的那条命令会被转进界面、当首条消息发给模型」） | 由 `cli` 仓承担：本仓给 `session.create` / `session.push`；装钩子、把那条命令转进界面当首条消息在客户端 |
| 10.15 | 钩子带来的那次会话总是新开的，不往那个目录里原有的长会话追加。 | `reference/cli/src/hook.ts:23`（函数体里带 `--new`）；`reference/cli/src/mode.ts:61-64,96-103` | 3.8（「并且总是开新会话（不往那个目录里原有的长会话追加）」） | 由 `cli` 仓承担：本仓给 `session.create`（钩子那条路只新开一段：续接与交接都不参与）；在客户端 |
| 10.16 | 钩子只对 bash / zsh 有效（靠 `SHELL` 判断），别的 shell 明说「不支持的 shell（仅支持 bash / zsh）」并以非 0 退出。 | `reference/cli/src/hook.ts:9-20`（只认 zsh / bash）、`:78-82`（不支持的 shell 报错并 `exit(1)`）；`reference/cli/src/i18n/zh.ts:382` | 3.8（「只对 bash / zsh 有效（靠 `SHELL` 判断），别的 shell 明说不支持」） | 判词：`SHELL` 判断与「不支持的 shell（仅支持 bash / zsh）」只在 `cli` 仓；本仓没有可点的落点 |
| 10.17 | 钩子带来的命令可能是 `/opt/bin/foo` 这种以 `/` 开头的，所以它不过斜杠命令解析，整条当首条消息发出去。 | `reference/cli/src/hook.ts:23`（`--` 之后的都当提示词）；`reference/cli/src/mode.ts:43-47`（`--` 之后置 `promptOnly`）、`:80,90-92`（`promptOnly` 时 `hook` / `help` / `version` 都不当子命令认） | 3.8（「钩子带来的可能是 `/opt/bin/foo` 这种以 `/` 开头的命令，所以它不过斜杠命令解析」） | 由 `cli` 仓承担：本仓给 `session.push`（`content` 就是一条 text 段）；以 `/` 开头的那条命令不过斜杠解析、整条当首条消息发出去，在客户端 |
| 10.18 | 重复安装会把旧钩子升级成新版（只保留一段、内容与新版一致），并提示「重启终端或 `source` 之后生效」。 | `reference/cli/src/hook.ts:93-113`（比对 → 剥掉旧块 → 写新块；`refreshed` 时文案是「已更新到最新版本」）；`reference/cli/src/i18n/zh.ts:384-387` | 3.8（「重装能把旧钩子升级成新版」） | 判词：重复安装时升级 `rc` 文件里那一段，全在 `cli` 仓；本仓没有可点的落点 |
| 10.19 | 钩子可以卸掉：从 rc 文件里剥掉那一段，没装过就说「未安装」，文件不存在也说清是哪一种。 | `reference/cli/src/hook.ts:116-139`；`reference/cli/src/i18n/zh.ts:388-390` | 3.8（钩子）；卸载这条缺，建议补一句 | 判词：从 `rc` 文件里剥掉那一段、报「未安装」或「文件不存在」，全在 `cli` 仓；本仓没有可点的落点 |
| 10.20 | `--help`、`--version`、`hook` 的用法提示都以 `0` 退出；`hook` 给了不认识的子命令是 `1`（那是跑起来之后的失败，不是调用方式错）。 | `reference/cli/src/app.ts:130-137`（help / version → `0`）、`:145-161`（hook 四种结局与各自退出码） | 4.5（退出码三分）；「hook 未知子命令算 `1`」这条分界缺 | 判词：`--help` / `--version` / `hook` 的用法与退出码是客户端命令行的用法面；本仓 `packages/sdk/src/host/cli.ts` 只管宿主自己的 `serve` / `acp` / `token` / `version` / `--help` |

本节 20 行；`⚠️已改口` 0 行；盘点时的 PRD 缺口 4 行（10.12 没输入那句拒因、10.13 一次性路上不挂表单、10.19 钩子的卸载、10.20 `hook` 未知子命令的退出码）。

## 附：五条 `⚠️已改口`

这几行是旧实现如此、PRD 已经改过口的行为，不是要搬回去的东西。新判词写在同一行的末格，这里再汇总一次。

| 行 | 旧实现如此 | 今天的新判词在哪 |
|---|---|---|
| 2.24 | agent 跑着的时候 `/model`、`/think`、`/back`、`/handoff`、`/migrate` 一律直接拒，提示「处理中不可用」 | 4.2「有上游默认、会话可覆盖」：模型与思考深度改成「它忙时二次确认；闲/暂停直接换」，确认代价见 4.5 |
| 2.25 | 对外三格的第三格叫「待取」（`queued`） | 第三格改叫 `pending`（「还有输入没被取走」）；`TRD.md` 第 11 节三格 `working` / `pending` / `idle` |
| 3.10 | 旧口径曾写「交接那一次请求，硬线让路（谁设的限谁让路）」 | 4.2「两条线的口径」：交接那一次请求也不让路；1.4 末段明写「谁设的限谁让路」已作废。reference 本身就是不让路 |
| 4.26 | 交接那一回合（指令、工具调用、回执）留在记忆里，用户可以接着让它打磨同一份文档 | 4.4：新版交接不进记忆；要打磨就让它读回项目里那份文件再改 |
| 7.16 | 更早那一版把单张图片上限写成 20MB | 4.6：一张最多 4MB，20MB 是更早那一版的数 |

## 附：一条未核实

4.28 那条（「没有交互通道就不问」）在 PRD 里写着，但 reference 里找不到「非交互」这个判据：交接一律出表，表挂在会话上等人答。这一条按需求口径重写在 3.6，不当作存量。

---

## 附录 A：这册怎么读

（原 `SPEC-PARITY.md`，2026-12-10 并入）

一行是一条判据，不是一把工具：同一个工具上的两条判据就是两行，两句错误句子就是两行。每行四样——这一行说的是什么、旧版证据在哪、PRD 落点在哪、新版落在哪或者为什么没有（判词）。

旧版证据那一栏写的是 `reference/agents@abd92164/...` 与 `reference/cli/...`，指旧版的 checkout。本仓没有 `reference/` 目录，所以那些坐标是历史指针，核不了；新版落点那一栏才是当下能打开的东西。

仓库里没有 `scripts/spec-parity/`，也没有 `pnpm check:spec-parity`——这册是人读的账。用例与这册无关：用例预算见 `TRD.md` §13，每域 0~2 条。

---

## 附录 B：二十二把内置工具的逐条对账

（原 `TOOLS.md`，2026-12-10 并入）

这份表是「重写时哪条判据被静默丢掉了」的账本。起意是一件事：`view_image` 的可用性判据在新实现里
只剩「宿主有没有素材端口」，于是非视觉模型也会看到这把工具、调它，直到请求发到端点才失败。

这属于一类错：逐条抄了工具的 `call`，漏掉 `isAvailable`、参数表、上限、错误句子、返回形状里的某几
条。编译过、用例绿、真跑也能用（视觉模型调 `view_image` 没问题），只有拿特定模型、特定输入才
撞上。这份表让「下次拿特定输入撞」变成「翻表」。

## 一、坐标怎么读

旧版一侧的路径都相对 `reference/agents@abd92164/packages/sdk/src/` 写：`builtin/ReadTool.ts:42`
指旧版的 `scope/plugins/builtin/ReadTool.ts` 第 42 行，`shared/content-blocks.ts:39` 指旧版的
`shared/content-blocks.ts` 第 39 行。

新版一侧的路径写本仓相对路径：`tool/ReadTool.ts:42` 指 `packages/sdk/src/tool/ReadTool.ts` 第 42 行；
跨出 `tool/` 的几处写全路径。

坐标已失效，来自 v4 那一版。`packages/sdk/src/tool/` 与 `packages/sdk/src/image/` 两个目录在这个仓里
今天都不存在（`git log --all -- packages/sdk/src/tool` 只指到 `8548684b` 那一笔「三层重写」，此后没有
任何一版有过它们）。所以下面这张表里：

- 新版一侧写 `tool/<文件>.ts` 的，今天对应的文件在 `packages/sdk/src/builtin/<文件>.ts`（同样十九份，
  名字未改）；行号没有重核，按文件查，不按行号查。
- 新版一侧写 `image/<文件>.ts` 的（`prepare.ts` / `deliver.ts` / `generate.ts` / `reference.ts`），今天
  没有对应的文件：出网那一份由 `packages/sdk/src/models/` 的方言自己换，备料与交付那两层在这一版里
  没有独立实现。要核这几条，去 `reference/agents` 那一侧核判据，不要把本仓当成有落点。
- 旧版一侧的路径不受影响（`reference/agents@abd92164` 里都在）。

本表的行为那一列与「现状」那一列按当时的树写，不因坐标失效而改写；读的是判据，不是路径。

行号按 `work/tool-audit@3f6ac42f` 与 `reference/agents@abd92164` 逐条核过。两边同号的那些行，是因为
新版那一份从旧版整段搬了过来：`diff` 只报了 import 路径与注释里的词（`CwdTool`、`MkdirTool`、
`RmTool`、`RenameTool`、`CopyTool`、`EditTool`、`BatchEditTool`、`ExistTool`、`SpawnTool`、
`SleepTool`、`GlobTool`、`LsTool`、`FindTextTool`、`InspectFileTool`、`textEdit`、`commandRun`、
`commandOutput`、`outputGuard`、`searchBase` 十九份）。

「现状」只有三个取值：

| 取值 | 意思 |
|---|---|
| 一致 | 两边判的是同一件事 |
| 缺 | 旧版有这条判据，新版没有 |
| 变了 | 两边判的不是同一件事，或同一件事的边界挪了 |

## 二、表

| 工具 | 判据（一句话） | 旧版位置 | 新版位置 | 现状 | 覆盖它的用例 |
|---|---|---|---|---|---|
| 跨工具 | 工具自陈可用性：旧版是可覆写钩子 `isAvailable(config, definition)`，插件在候选阶段逐个问 | `builtin/SdkCallbackTool.ts:37`、`builtin/BuiltinToolsScopePlugin.ts:28-31` | `tool/SdkCallbackTool.ts:34`（`requires`）、`:42`（`requiresModelInput`）、`tool/BuiltinToolsPlugin.ts:87-95`（`isAvailable`） | 变了（判据拆成两格声明，见第四节第 1 条） | `tool/BuiltinToolsPlugin.test.ts:78`（端口那一档）、`:131`（模型输入那一档） |
| 跨工具 | 端口齐的那几把才进候选；点名要到不齐的那把也不交实例 | `builtin/BuiltinToolsScopePlugin.ts:25-42`（旧版无端口概念，等价物是上一行的钩子） | `tool/BuiltinToolsPlugin.ts:55-70` | 变了（新实现更好，见第四节第 1 条） | `tool/BuiltinToolsPlugin.test.ts:55`、`:71` |
| 跨工具 | 参数表满足严格模式两条：每一层对象带 `additionalProperties: false`，声明出来的属性全在 `required` 里 | `builtin/strictSchemas.test.ts:11-45` | 无（`tool/toolSchemas.test.ts:1-110` 本次补回） | 缺 | `tool/toolSchemas.test.ts`「二十二把工具逐个过关」 |
| 跨工具 | 正文上限从哪一格取：旧版每次调用现读 `env.config.maxToolOutput`，新版读发现那一刻注入的 `env.maxToolOutput` | `builtin/ReadTool.ts:59`（七把工具各现读一次） | `tool/SdkCallbackTool.ts:50-52`、`packages/host/src/main.ts:436` | 变了 | `tool/builtinTools.test.ts`「exec 的输出超限时把全文落盘…」 |
| 跨工具 | 后台任务随 `Agent` 收场：`onStop` / `onKill` 那一刻把名下命令与定时器一起清掉 | `builtin/asyncTasks.ts:69-72` | `tool/asyncTasks.ts:76-79` | 一致 | 无（旧版 `builtin/AsyncTimeoutTool.test.ts:99`、`:115`） |
| Cwd | 参数表：零个参数（`required: []`、`additionalProperties: false`） | `builtin/CwdTool.ts:9-13` | `tool/CwdTool.ts:9-13` | 一致 | 无 |
| Cwd | 回答是 `env.cwd`，不是 `process.cwd()` | `builtin/CwdTool.ts:22` | `tool/CwdTool.ts:22` | 一致 | 无 |
| Read | 参数表：`path` 必填，`range` 是 `["array","null"]` 且在 `required` 里 | `builtin/ReadTool.ts:11-29` | `tool/ReadTool.ts:11-29` | 一致 | `tool/toolSchemas.test.ts`「可选的那几格写成「类型带 null」…」、`tool/builtinTools.test.ts`「read 按 cwd 解析相对路径…」 |
| Read | 文件超过 300 KiB 拒绝读取，这条尺子与正文上限无关 | `builtin/ReadTool.ts:42-43` | `tool/ReadTool.ts:42-45` | 一致 | `tool/builtinTools.test.ts`「read 拒绝超过 300 KiB 的文件…」 |
| Read | 正文超限时只警告、不落盘，给出全文行数、字符数与 `range` 用法 | `builtin/ReadTool.ts:59-69` | `tool/ReadTool.ts:61-70` | 一致 | 无（旧版 `builtin/ReadTool.test.ts:124`） |
| Read | 读不了的那句话：旧版只说字节数，新版补上路径 | `builtin/ReadTool.ts:43` | `tool/ReadTool.ts:43-45` | 一致（句式按 `TRD.md` 附录 A.4 重写，事实未变、多了路径） | `tool/builtinTools.test.ts`「read 拒绝超过 300 KiB 的文件…」 |
| InspectFile | 参数表：`path` 必填，`withColCountMap` 是 `["boolean","null"]` | `builtin/InspectFileTool.ts:39-54` | `tool/InspectFileTool.ts:38-53` | 一致 | 无 |
| InspectFile | 不受 `read` 的 300 KiB 限制：流式扫，不把整份读进内存 | `builtin/InspectFileTool.ts:38`（描述里那句承诺） | `tool/InspectFileTool.ts:37` | 一致 | 无（旧版 `builtin/InspectFileTool.test.ts:129`） |
| InspectFile | 明细超限时只回概况加一句提示，不落盘 | `builtin/InspectFileTool.ts:87-98` | `tool/InspectFileTool.ts:86-97` | 一致 | 无（旧版 `builtin/InspectFileTool.test.ts:143`） |
| Write | 参数表：`path`、`content` 必填 | `builtin/WriteTool.ts:19-32` | `tool/WriteTool.ts:19-32` | 一致 | `tool/builtinTools.test.ts`「write 真写盘，并建出中间目录」 |
| Write | 写盘前先建中间目录；成功只说 `success`，失败回原始错误句子 | `builtin/WriteTool.ts:40-48` | `tool/WriteTool.ts:40-48` | 一致 | `tool/builtinTools.test.ts`「write 真写盘，并建出中间目录」 |
| Exec | 参数表：`command`、`timeout` 必填，`timeout` 是 `number` 而不是可空 | `builtin/ExecTool.ts:12-25` | `tool/ExecTool.ts:11-24` | 一致 | `tool/builtinTools.test.ts`「exec 回收子进程的标准输出与退出码」 |
| Exec | `timeout` 运行时双校验：必须是正数毫秒 | `builtin/ExecTool.ts:37-40` | `tool/ExecTool.ts:36-39` | 一致（句子按 `TRD.md` 附录 A.4 重写） | 无（旧版 `builtin/ExecTool.test.ts:41`、`:46`） |
| Exec | 超时与中断都杀掉整个进程组，结果里写明因何终止 | `builtin/commandRun.ts:107-113`、`builtin/ExecTool.ts:43-47` | `tool/commandRun.ts:107-113`、`tool/ExecTool.ts:42-46` | 一致 | 无（旧版 `builtin/ExecTool.test.ts:52`、`:63`） |
| Exec | stdout 加 stderr 合计超限时全文分文件落盘，正文换成警告加头尾预览 | `builtin/ExecTool.ts:48-51`、`builtin/commandOutput.ts:37-50` | `tool/ExecTool.ts:47-50`、`tool/commandOutput.ts:37-50` | 一致 | `tool/builtinTools.test.ts`「exec 的输出超限时把全文落盘…」 |
| Exec | 撞到内存上限（16 MiB）时如实标注尾部已丢，不谎称完整 | `builtin/commandRun.ts:8`、`builtin/commandOutput.ts:27-29` | `tool/commandRun.ts:8`、`tool/commandOutput.ts:27-29` | 一致 | 无（旧版 `builtin/ExecTool.test.ts:174`） |
| Mkdir | 参数表：`path`、`recursive` 必填，后一格可空；不递归时建嵌套目录要报错 | `builtin/MkdirTool.ts:10-23`、`:31-40` | `tool/MkdirTool.ts:10-23`、`:31-40` | 一致 | 无（旧版 `builtin/MkdirTool.test.ts:76`） |
| Rm | 参数表同上；不递归时删非空目录要报错，不静默 | `builtin/RmTool.ts:10-23`、`:31-40` | `tool/RmTool.ts:10-23`、`:31-40` | 一致 | 无（旧版 `builtin/RmTool.test.ts:51`） |
| Glob | 参数表：`pattern` 必填，`path`、`exclude` 可空 | `builtin/GlobTool.ts:13-34` | `tool/GlobTool.ts:13-34` | 一致 | `tool/toolSchemas.test.ts`「可选的那几格写成「类型带 null」…」 |
| Glob | `exclude` 缺省时排掉 `**/node_modules/**` | `builtin/GlobTool.ts:55` | `tool/GlobTool.ts:55` | 一致 | `tool/builtinTools.test.ts`「glob 递归匹配，并按缺省的排除项…」 |
| Glob | 基目录不存在、或基路径是文件时明确报错，不回一个空数组 | `builtin/GlobTool.ts:49-51`、`builtin/searchBase.ts:1-16` | `tool/GlobTool.ts:49-51`、`tool/searchBase.ts:1-16` | 一致 | 无（旧版 `builtin/GlobTool.test.ts:175`、`:182`） |
| Glob | 结果 JSON 超限时落盘 `result.json`，正文只留头部预览 | `builtin/GlobTool.ts:74-93` | `tool/GlobTool.ts:74-93` | 一致 | 无（旧版 `builtin/GlobTool.test.ts:123`） |
| Ls | 参数表：`path` 必填 | `builtin/LsTool.ts:11-20` | `tool/LsTool.ts:11-20` | 一致 | `tool/builtinTools.test.ts`「ls 列出一个目录的文件名」 |
| Ls | 结果超限时落盘 `result.json`，正文只留头部预览 | `builtin/LsTool.ts:34-50` | `tool/LsTool.ts:34-50` | 一致 | 无（旧版 `builtin/LsTool.test.ts:67`） |
| Exist | 参数表：`path` 必填；路径不在时回 `false` 而不是抛 | `builtin/ExistTool.ts:10-19`、`:27-32` | `tool/ExistTool.ts:10-19`、`:27-32` | 一致 | 无（旧版 `builtin/ExistTool.test.ts:53`） |
| FindText | 参数表：`text` 与 `regex` 二选一，六个可选格全是「类型并 null」 | `builtin/FindTextTool.ts:30-83` | `tool/FindTextTool.ts:30-83` | 一致 | 无 |
| FindText | 三个缺省：`maxMatches` 200、`maxFileSize` 300 KiB、`maxLineLength` 200 | `builtin/FindTextTool.ts:20-23`、`:121-123` | `tool/FindTextTool.ts:20-23`、`:121-123` | 一致 | 无（旧版 `builtin/FindTextTool.test.ts:125`、`:146`、`:174`） |
| FindText | 撞到 `maxMatches` 时在结果里标 `truncated`，不静默截断 | `builtin/FindTextTool.ts:133`、`:153-160` | `tool/FindTextTool.ts:133`、`:153-160` | 一致 | 无（旧版 `builtin/FindTextTool.test.ts:125`） |
| FindText | 两个都没给时回一句提示，不扫全盘 | `builtin/FindTextTool.ts:115-117` | `tool/FindTextTool.ts:115-117` | 一致 | 无（旧版 `builtin/FindTextTool.test.ts:68`） |
| FindText | 结果 JSON 超限时落盘 `result.json`，正文留头尾预览 | `builtin/FindTextTool.ts:202-217` | `tool/FindTextTool.ts:202-217` | 一致 | 无（旧版 `builtin/FindTextTool.test.ts:197`） |
| DownloadFile | 可用性：旧版恒可用（工具自己调全局 `fetch`），新版要「下载端口」在位 | `builtin/DownloadFileTool.ts:88` | `tool/DownloadFileTool.ts:18`、`:105` | 变了（新实现更好，见第四节第 2 条） | `tool/BuiltinToolsPlugin.test.ts:55` |
| DownloadFile | 参数表：`url`、`outputPath`、`timeout` 三格必填，`outputPath` 可空 | `builtin/DownloadFileTool.ts:15-34` | `tool/DownloadFileTool.ts:24-43` | 一致 | 无 |
| DownloadFile | `url` 空、`timeout` 不是正数：当场拒，不发出网请求 | `builtin/DownloadFileTool.ts:49-55` | `tool/DownloadFileTool.ts:65-70` | 一致（句子按 `TRD.md` 附录 A.4 重写） | 无（旧版 `builtin/DownloadFileTool.test.ts:79`、`:89`） |
| DownloadFile | 总时长上限自己挂：`fetch` 只对响应头有兜底，响应体可以无限期地流 | `builtin/DownloadFileTool.ts:78-84` | `tool/DownloadFileTool.ts:95-101` | 一致 | 无（旧版 `builtin/DownloadFileTool.test.ts:212`） |
| DownloadFile | HTTP 非 2xx、响应没有 body：都如实说，不写空文件 | `builtin/DownloadFileTool.ts:89-94` | `tool/DownloadFileTool.ts:106-113` | 一致 | 无（旧版 `builtin/DownloadFileTool.test.ts:94`、`:164`） |
| DownloadFile | 失败时不动盘上的字节：没开写盘的连原有文件都不碰，开了写盘的只如实说「可能不完整」 | `builtin/DownloadFileTool.ts:119-125` | `tool/DownloadFileTool.ts:142-149` | 一致 | `tool/builtinTools.test.ts`「download_file 出网就失败时，不动盘上已经在那儿的文件」、「download_file 写到一半断掉时，如实说文件可能不完整」 |
| DownloadFile | 返回形状：`{success, filePath, fileSize, contentType, note}`，失败分支带 `aborted` | `builtin/DownloadFileTool.ts:105-113`、`:118-127` | `tool/DownloadFileTool.ts:129-137`、`:141-150` | 一致 | 无 |
| Rename | 参数表：`oldPath`、`newPath` 必填；回 `success` 或原始错误句子 | `builtin/RenameTool.ts:10-23`、`:31-37` | `tool/RenameTool.ts:10-23`、`:31-37` | 一致 | 无 |
| Copy | 参数表：`src`、`dest`、`recursive` 必填；不递归时复制目录要报错 | `builtin/CopyTool.ts:10-28`、`:36-44` | `tool/CopyTool.ts:10-28`、`:36-44` | 一致 | 无（旧版 `builtin/CopyTool.test.ts:89`） |
| BatchEdit | 参数表：`replacements` 每项三格必填 | `builtin/BatchEditTool.ts:21-55` | `tool/BatchEditTool.ts:21-55` | 一致 | 无 |
| BatchEdit | 一条改不动不毁掉整批：成功项只计数，失败项回显原文与新文 | `builtin/BatchEditTool.ts:96-110` | `tool/BatchEditTool.ts:96-110` | 一致 | 无（旧版 `builtin/BatchEditTool.test.ts:159`） |
| BatchEdit | `newText` 里的 `$&`、`$$` 按字面量写入，不当成替换模式 | `builtin/textEdit.ts:1-38` | `tool/textEdit.ts:1-38` | 一致 | 无（旧版 `builtin/BatchEditTool.test.ts:206`） |
| Edit | 参数表：四格必填，`isReplaceAll` 可空 | `builtin/EditTool.ts:16-39` | `tool/EditTool.ts:16-39` | 一致 | 无 |
| Edit | `oldText` 空串直接拒，不进入替换 | `builtin/EditTool.ts:62-66` | `tool/EditTool.ts:62-66` | 一致 | 无（旧版 `builtin/EditTool.test.ts:129`） |
| Edit | 多处匹配而没开 `isReplaceAll` 时只换首次并报警告 | `builtin/EditTool.ts:88-95` | `tool/EditTool.ts:88-95` | 一致 | 无（旧版 `builtin/EditTool.test.ts:84`） |
| Spawn | 参数表：`command`、`cwd`、`detached` 必填，后两格可空 | `builtin/SpawnTool.ts:12-29` | `tool/SpawnTool.ts:12-29` | 一致 | 无 |
| Spawn | 只报「已启动」，不等结果；快速失败也不谎报成功 | `builtin/SpawnTool.ts:49-71` | `tool/SpawnTool.ts:49-71` | 一致 | 无（旧版 `builtin/SpawnTool.test.ts:33`） |
| Sleep | 参数表：`ms` 必填；负数、非数当场拒 | `builtin/SleepTool.ts:11-20`、`:31-37` | `tool/SleepTool.ts:11-20`、`:31-37` | 一致 | 无（旧版 `builtin/SleepTool.test.ts:48`、`:56`） |
| Sleep | 超过 300000 毫秒直接回错误，不给「成功但没睡够」 | `builtin/SleepTool.ts:39-45` | `tool/SleepTool.ts:39-45` | 一致 | 无（旧版 `builtin/SleepTool.test.ts:63`） |
| Sleep | 等待中被 abort 提前返回 `aborted` | `builtin/SleepTool.ts:47-70` | `tool/SleepTool.ts:47-70` | 一致 | 无（旧版 `builtin/SleepTool.test.ts:71`） |
| AsyncExec | 参数表：`command`、`cwd`、`timeout` 必填，后两格可空（`null` 当没给） | `builtin/AsyncExecTool.ts:16-39` | `tool/AsyncExecTool.ts:21-44` | 一致 | 无 |
| AsyncExec | 没有 agent 可投时当场报错：结果要在将来投回会话，没有收件人就不起命令 | `builtin/AsyncExecTool.ts:51` | `tool/AsyncExecTool.ts:56` | 一致（句子按 `TRD.md` 附录 A.4 重写） | `tool/builtinTools.test.ts`「async_exec 没有 agent 可投时当场报错…」 |
| AsyncExec | `timeout` 给了就必须是正数，`null` 当没给 | `builtin/AsyncExecTool.ts:57-64` | `tool/AsyncExecTool.ts:62-69` | 一致 | 无（旧版 `builtin/AsyncExecTool.test.ts:209`、`:217`） |
| AsyncExec | 结果以 `high` 优先级投回会话；投不回去时记一行日志，不重试 | `builtin/asyncTasks.ts:119-135` | `tool/asyncTasks.ts:124-140` | 一致 | 无（旧版 `builtin/AsyncExecTool.test.ts:85`、`:184`） |
| AsyncExec | 正文上限与 `exec` 同一份（合计 stdout 加 stderr） | `builtin/AsyncExecTool.ts:80-88` | `tool/AsyncExecTool.ts:83-93` | 一致 | 无（旧版 `builtin/AsyncExecTool.test.ts:128`） |
| AsyncTimeout | 参数表：`ms` 必填；`ms` 非正数当场拒 | `builtin/AsyncTimeoutTool.ts:16-28`、`:44-48` | `tool/AsyncTimeoutTool.ts:21-34`、`:50-54` | 一致 | 无（旧版 `builtin/AsyncTimeoutTool.test.ts:88`） |
| AsyncTimeout | 没有 agent 可投时当场报错 | `builtin/AsyncTimeoutTool.ts:41` | `tool/AsyncTimeoutTool.ts:47` | 一致 | 无（旧版 `builtin/AsyncTimeoutTool.test.ts:165`） |
| AsyncTimeout | 超过 `setTimeout` 能吃下的 2^31-1 毫秒时分段排，对外仍是一次定时 | `builtin/AsyncTimeoutTool.ts:8`、`:96-108` | `tool/AsyncTimeoutTool.ts:7`、`:102-114` | 一致 | 无（旧版 `builtin/AsyncTimeoutTool.test.ts:129`） |
| ViewImage | 可用性：旧版按当前模型算 `acceptsImages(...)`，非视觉模型不进候选 | `builtin/ViewImageTool.ts:37-45` | `tool/ViewImageTool.ts:51`（`requiresModelInput`）、`tool/BuiltinToolsPlugin.ts:87-95`（判）、`runtime/Scope.ts:282-308`（模型事实进装配身份） | 一致（换成工具声明 + 装配带模型事实，见第四节第 1 条） | `tool/BuiltinToolsPlugin.test.ts`「非视觉模型的候选集里没有 view_image」「视觉模型的候选集里有 view_image」「同一目录上两段会话用不同模型：各算各的」 |
| ViewImage | 入参：旧版两种（本地路径、http(s) 链接） | `builtin/ViewImageTool.ts:50-62`、`:76-101` | `tool/ViewImageTool.ts:53-73`、`:76-146` | 一致（`asset:<id>` 那一档已拆掉） | `tool/ViewImageTool.test.ts`「`asset:<id>` 这种写法不再接受：如实说清该传路径或链接」 |
| ViewImage | 本地 URL 与 `file://` 一律拒，理由说清是服务商取不到 | `builtin/ViewImageTool.ts:80-93` | `tool/ViewImageTool.ts:33-38`（含端口那一格）、`:103-106` | 一致（带端口的回环地址旧版也认不出，新版认得出） | `tool/ViewImageTool.test.ts`「带端口的回环地址照旧被拒」「带端口的公网地址照常放行」「本地 URL、不是图片、文件不在：三种都回一句人话」 |
| ViewImage | 本地路径先 `stat`、再按扩展名判是不是图片；两句话各自说清问题 | `builtin/ViewImageTool.ts:81-101` | `tool/ViewImageTool.ts:118-129` | 一致 | `tool/ViewImageTool.test.ts`「本地 URL、不是图片、文件不在：三种都回一句人话」 |
| ViewImage | 上传 Files API 还是内联 base64 由当下端点决定（`capabilities.filesApi`） | `builtin/ViewImageTool.ts:106-112`、`shared/content-blocks.ts:320-330` | `packages/sdk/src/image/prepare.ts:39-80`（两档都有了，但宿主还交不出上传那一格，见 `TODO.md` 第 29 条） | 缺（只剩宿主那一格，见 `TODO.md` 第 29 条） | `image/delivery.test.ts`「认 Files API 的端点：段里是 file 块…」 |
| ViewImage | 单边超过 8192 像素的图不发，让调用方缩完再来 | `shared/content-blocks.ts:39`、`:308-316` | 无 | 缺 | 无 |
| ViewImage | 内联体积上限 8 MiB，超过且端点不支持上传就报错 | `shared/content-blocks.ts:82`、`:331-337` | 无 | 缺 | 无 |
| ViewImage | 返回形状：一条文本说明加一格图片内容块，顺序固定 | `builtin/ViewImageTool.ts:114-127` | `tool/ViewImageTool.ts:76-146`（交回的是一段 `image`，形状由方言定） | 一致 | `tool/ViewImageTool.test.ts`「本地路径：交出去的是一份素材引用，不是一个已经渲染好的块」「远端链接：交回的引用里就是那个地址，不读盘也不落素材」 |
| GenerateImage | 可用性：旧版按 `defaultImageModel` 判 | `builtin/GenerateImageTool.ts:42-44` | `tool/GenerateImageTool.ts:26`（按「有没有图片模型」由宿主给端口） | 变了（判据放宽成「至少有一条图片模型」，边界见第二节的清单行 `builtin.generate-image.no-image-model`） | `tool/BuiltinToolsPlugin.test.ts`「candidates 交出工具名，缺端口的工具不进候选」 |
| GenerateImage | 参数表里 `size`、`quality` 的枚举：旧版写死 cogview 与 glm-image 那些尺寸 | `builtin/GenerateImageTool.ts:50-81` | `tool/GenerateImageTool.ts:39-84`（枚举取这台宿主的图片模型） | 变了（新实现更好，见第四节第 3 条） | `tool/toolSchemas.test.ts`「二十二把工具逐个过关」 |
| GenerateImage | 返回形状：旧版是 JSON（`url` 或 `filePath`），模型看不到那张图 | `builtin/GenerateImageTool.ts:175-190` | `tool/GenerateImageTool.ts:99-196`（元数据 + 每一张一段 `image`） | 变了（交回的是引用，形状由方言定，见第四节第 4 条） | `tool/GenerateImageTool.test.ts`「画出来的每一张都交回同一份引用：哪一份素材、叫什么、多大」、`image/delivery.test.ts`「同一段历史换成视觉模型：那一格变成图片块，历史仍没变」 |
| GenerateImage | 参数表满足严格模式两条 | `builtin/strictSchemas.test.ts:11-45` | `tool/GenerateImageTool.ts:46-84` | 一致（本次补回，见第三节） | `tool/toolSchemas.test.ts` 三条 |
| GenerateImage | 描述只说这把工具自己：旧版描述不提别的工具 | `builtin/GenerateImageTool.ts:47-48` | `tool/GenerateImageTool.ts:85-98` | 一致（那句提 `view_image` 的话已随 `asset:` 一起拆掉） | 无 |
| GenerateImage | 造不出一台模型时的三种原因（模型不在配置、端点没配、密钥没设）各自成句 | `builtin/GenerateImageTool.ts:118-137` | `packages/sdk/src/image/generate.ts:74-86`（三种合成一句）、`packages/sdk/src/image/createImageModel.ts:12-22`（密钥不再前置判） | 变了 | `packages/sdk/src/image/generate.test.ts` |

## 三、本件补回与改掉的

补回一条跨工具的判据，改一处参数表，新增八条用例（`tool/toolSchemas.test.ts` 三条、
`tool/builtinTools.test.ts` 五条）。

| 判据 | 落在哪里 | 补之前是什么样 |
|---|---|---|
| 参数表要满足严格模式两条（旧版 `builtin/strictSchemas.test.ts:11-45` 那道闸） | `tool/toolSchemas.test.ts` | 新仓没有这道闸。实测二十二把工具里 `generate_image` 已经不合规：`model`、`size`、`quality`、`n` 四格声明了却不在 `required` 里，而每条请求都带 `strict: true`，OpenAI 那一族的端点上这把工具的调用会整条失败 |
| 上述四格改成「类型并 `null`」并进 `required`，`required` 从 `properties` 现取键 | `tool/GenerateImageTool.ts:46-84` | 上面那一条；`call()` 同时改成把 `null` 与空串都当没给（严格模式下模型传的就是 `null`） |
| `read` 超过 300 KiB 拒绝读取，与正文上限无关 | `tool/builtinTools.test.ts` | 判据在，没有用例守；旧版 `builtin/ReadTool.test.ts:70` 有 |
| `exec` 输出超限时全文落盘、正文只留头尾预览，上限取 `env.maxToolOutput` | `tool/builtinTools.test.ts` | 判据在，没有用例守；旧版 `builtin/ExecTool.test.ts:99` 有 |
| `download_file` 出网就失败时不动盘上已有的文件；写到一半断掉时说清可能不完整 | `tool/builtinTools.test.ts` | 判据在，没有用例守；旧版 `builtin/DownloadFileTool.test.ts:184`、`:212` 有 |
| `async_exec` 没有 agent 可投时当场报错 | `tool/builtinTools.test.ts` | 判据在，没有用例守；旧版 `builtin/AsyncExecTool.test.ts:202` 有 |

## 四、判成「新实现更好、故意不改」的几条

理由都写在这里，好让别人拿去反驳。

1. 可用性从 `isAvailable(config, definition)` 换成两格声明：宿主有没有那一格端口（`requires`），以
   及当下模型收不收得下那类输入（`requiresModelInput`），两格都由 `tool/BuiltinToolsPlugin.ts:87-95`
   读。旧版让每把工具自己读整份 `AppConfig` 与 `AgentDefinition`，于是「此刻能不能用」散在二十二把
   工具里；而那个签名本也答不出「这个会话用哪个模型」——模型走三级解析，会话行那一级不在定义里。
   新版把它拆成三件事：端口声明、模型输入声明、这个会话放不放行（`Capabilities` 拿 `permissions`
   筛）。模型那一格靠装配带上来的模型事实（`Scope.capabilitiesOf` 的第二个参，进了缓存键），
   因此同一目录两段会话用不同模型时各算各的。
2. `download_file` 从自己调全局 `fetch` 换成要 `ToolEnv.download` 端口（`tool/DownloadFileTool.ts:18`）。
   宿主注入的就是 `fetch`（`packages/host/src/main.ts:419`），行为不变；好处是「工具能不能出网」由装配那
   一侧说了算，测试也能交一个假的。代价是别的宿主不注入就没有这把工具，判据落在
   `tool/BuiltinToolsPlugin.ts:87-95`。
3. `generate_image` 的 `size`、`quality` 枚举从写死改成从这台宿主的图片模型长出来
   （`tool/GenerateImageTool.ts:39-84`）。旧版那张表把 cogview 与 glm-image 的尺寸抄进了代码，加一台模型
   就得改代码；新版问 `ImageGenerator.options()`，某一台模型不认的那一格由端点自己判。
4. 一份图交成什么形状分三层，各管一件事：产出侧（工具、附件）只交**引用**（`image/reference.ts`
   的 `imageReferenceOf`：哪一份素材、叫什么、多大），不判模型；出网前 `AssetsPlugin` 只**备料**
   （`image/prepare.ts` 按端点现判：试过一次的那一对才落结论 —— 成了给 `file` 块、没成一路内联；
   端点不认 Files API 或宿主没交上传那一口只是当下的事实，不留结论），也不判模型；**方言**按自己的 `declaration` 决定
   最终形状（`image/deliver.ts` 的 `imageSectionFor`，由 `formatContent` / `formatContentSection` 调）。
   于是同一段历史换过模型之后自动是另一种形状：段没改，方言换了。旧版的等价物是
   `shared/content-blocks.ts` 的 `fileToContentSection`，但它把三件事都塞在一处、也不是方言。
5. 产物落成真文件：字节写在 `<数据根>/assets/<sha256>.<ext>`（`store/blobs.ts` 的 `FileBlobs`），素材
   行是它的索引（`asset/Assets.ts` 的 `fileOf`）。旧版把生成结果先落临时文件再给地址，链接过期就没了；
   新版的路径人打得开、模型也报得出来（非视觉那一句里的 `<路径>` 就是它）。

## 五、本件没动的

`view_image` 那三条上限还剩两条没补：单边 8192 像素、内联 8 MiB —— 交付那一侧没有尺寸与体积判据，仍在
第二节的表里标着「缺」。Files API 那一档已经有实现（备料只在真的试过一次之后才落结论：成了落 `file`、
没成落 `inline`，此后不再重试也不改口；端点不认 Files API 与宿主没交上传口两件事实不落库），但宿主还交不
出上传那一格：配置里没有「这个端点认不认 Files API」，记在
`TODO.md` 第 29 条。

## 六、看图与画图这一件（合入时改掉的行）

这一件是另一个会话做的，经 `f5f0a507` 合进来。第二节里它改掉的是这几行：`ViewImage` 的可用性、入参、
返回形状，`GenerateImage` 的返回形状、描述、严格模式那几行；新加的两个落点是
`packages/sdk/src/image/deliver.ts`（一段图交成什么形状只在这里定）与 `image/prepare.ts`（备料）、 `packages/sdk/src/asset/key.ts`
（字节落成 `<数据根>/assets/<sha256>.<ext>` 那个真文件）。判据对照清单里对应的是
`builtin.view-image.vision-model`（`gap` → `covered`）、`builtin.view-image.bytes-source`、
`builtin.view-image.no-target`、`builtin.view-image.local-url`、`builtin.view-image.not-found`、
`builtin.view-image.bad-format` 六行。

---

## 附录 C：PRD 第三部分的基线问题

（原 `PRD-GAPS.md` 第一节，2026-12-10 并入。`prd/03-legacy.md` 的证据行指向 `cli-old-archive`，不是这两个仓的 main；口径仍然是「结论可用、出处要按 main 重核」）

### 基线问题：第三部分记的不是这两个仓的 main

`prd/03-legacy.md:6` 自己写了证据约定：

> 证据写法：`docs/xxx.md` = `cli-old-archive/docs/zh/xxx.md`；`code:src/...` = `cli-old-archive/src/...`。

也就是说第三部分**声明**自己引的是 `cli-old-archive`（更早的单进程终端程序）。问题不在这句声明，而在于第三部分被当成「这两个仓 main 的存量」在用：它引用的 `src/*.ts` 在 `reference/cli@1b45505` 里有一半不存在，被引用到的常量值与行号也对不上，几处「旧版是这样」的事实与 `reference` 里的实现相反。下面逐条列出**可复现**的比对结果。

### 1.1 引用了、但在 `reference/cli@1b45505` 里找不到（文件或符号）

| PRD 位置 | PRD 写的引用 | `reference/cli` 里的实情 | 同一件事在 reference 里的位置 |
|---|---|---|---|
| `prd/03-legacy.md:118` | `code:src/tui/screens/chat.tsx:96`（`MAX_PASTED_IMAGES = 4`） | 文件在，**符号不存在**：全仓 grep `MAX_PASTED_IMAGES` 零命中；该文件第 96 行是类型里的 `writeTempImage` 字段 | 「一条最多 4 张」在 reference 里成立，但在宿主侧数：`agents/packages/host/src/modules/asset/types.ts:5`（「宿主投递时数一遍（一条最多 4 张）」） |
| `prd/03-legacy.md:166` | `code:src/auto-migrate-confirm.ts:16,68`（非交互不问） | 文件不存在 | `agents/packages/sdk/src/runtime/HandoffService.ts`、`agents/packages/host/src/modules/handoff/service.ts` |
| `prd/03-legacy.md:166` | `code:src/handoff-service.ts` | 文件不存在 | `agents/packages/sdk/src/runtime/HandoffService.ts` |
| `prd/03-legacy.md:177` | `code:src/sub-agent-guard-plugin.ts` | 文件不存在（**同一实现的改名**） | `agents/packages/sdk/src/agent-plugins/SubAgentGuardInstallerPlugin.ts:20-22`（「把主 Agent 同款的 `ContextGuardPlugin` 装到 subagent 上……不设循环次数上限，不设工具调用次数上限」） |
| `prd/03-legacy.md:194` | `code:src/stdio-runner.ts`（stdout 纪律） | 文件不存在 | `cli/src/stdio.ts` |
| `prd/03-legacy.md:194` | `code:src/tui/screens/chat-commands.ts:415`（`/update`） | 文件不存在；命令名也不对：reference 里是 `/upgrade`（`cli/src/commands/registry.ts:31`），没有 `/update` | `cli/src/commands/registry.ts:31`、`cli/src/commands/handlers.ts` |
| `prd/03-legacy.md:229` | `code:src/session-pointer.ts` | 文件不存在 | 指针落在 `cli/src/session.ts:810`（`<数据根>/cli/last-session.json`） |

### 1.2 引用了、文件在，但行号或符号对不上

| PRD 位置 | PRD 写的 | `reference/cli` 里的实情 |
|---|---|---|
| `prd/03-legacy.md:118` | `code:src/clipboard.ts:46`（`MAX_CLIPBOARD_IMAGE_BYTES = 20 * 1024 * 1024`） | 常量在 **第 13 行**，值是 **`4 * 1024 * 1024`**；第 46 行是 `interface ImageCommand` 的字段，与上限无关。**行号与数值双双不符** |
| `prd/03-legacy.md:118` | `src/i18n/zh.ts:55`（粘贴上限提示文案） | 第 55 行是 `notice.imagePasted`（「已粘贴 {n} 张图片（Enter 发送）」）；上限那条文案在 `notice.textTooLarge`（`cli/src/i18n/zh.ts:57`） |
| `prd/03-legacy.md:220` | `code:src/tui/` 下 `phase.ts` / `token-rate.ts` / `agent-tabs.tsx` / `file-index.ts` | 四个都**不存在**；现名分别是 `cli/src/session-phase.ts`、`cli/src/session-rate.ts`、`cli/src/tui/screens/agent-tabs.tsx`；`file-index` 这一层已不在客户端（文件清单由宿主提供，`cli/docs/zh/pipeline.md` 与 `prd/02-ai-decisions.md` 都记了这条改口） |

同一行（`03-legacy.md:220`）里 `status-segments.ts`、`highlight.ts`、`mention.ts`、`input-editing.ts`、`mouse.ts` 五个**文件名与内容都对得上**，所以上表不是「整段引错」，而是同一段里新旧混杂。

### 1.3 文档出处：`docs/zh` 里的内容与 PRD 的转述不符

第三部分把若干段落归到 `docs/index.md`、`docs/configuration.md`、`docs/getting-started.md` 名下。这三个文件在 `reference/cli/docs/zh/` 里都存在，但**内容不是 PRD 说的那些**（逐词统计，命中数为 0）：

| PRD 位置 | PRD 说该文档写了 | `reference/cli/docs/zh/` 里该词的命中数 |
|---|---|---|
| `prd/03-legacy.md:220` | `docs/index.md`（状态栏三块、六阶段、主 subagent 栏目、高亮） | `状态栏` 0、`六阶段` 0；该文件全文 14 行，只是一张导航表 |
| `prd/03-legacy.md:118` | `docs/getting-started.md`（粘贴行为、文本上限 256KB 报错不截断） | `粘贴` 0、`256` 0 |
| `prd/03-legacy.md:107` 附近（3.4） | `docs/configuration.md`（出厂托管、恢复出厂、删除校验、中断策略、「只在建 Agent 时读取」） | `出厂托管` 0、`恢复出厂` 0、`中断策略` 0 |
| `prd/03-legacy.md:107` 附近（3.4） | `docs/getting-started.md`（思考档位表、首次配置、`/key`） | `思考档位` 0 |

另有两个文档**只在旧 archive 存在**，两个 reference 仓都没有：`docs/tools.md`（`03-legacy.md:73` 用来支撑 3.1 全篇）、`docs/migration.md`（`03-legacy.md:166` 用来支撑 3.6 全篇）。`reference/agents/docs/zh/` 里只有 `agent.md`、`capabilities.md`、`cost.md`、`getting-started.md`、`handoff.md`、`host.md`、`index.md`、`mcp.md`、`skills.md`。而 `docs/skills.md`、`docs/mcp.md` 这两个引用在 `reference/agents/docs/zh/` 里是存在的，只是按第三部分自己的约定它们该指 `cli-old-archive`。

### 1.4 被写成「旧版是这样」、但在 reference 里恰好相反的事实

| PRD 位置 | PRD 写「旧版」如何 | `reference` 里的实情 |
|---|---|---|
| `prd/03-legacy.md:181`（3.7）、`prd/05-control.md`「与旧版的不同」表 | 交接那一次请求**硬线让路**（「谁设的限谁让路」） | `agents/packages/sdk/src/runtime/HandoffService.ts:803`：「上下文上限检查（`ContextGuardPlugin`）在交接回合同样生效，**不放宽**：交接那次请求不做例外，要避免撞上上限就把阈值配得足够宽」 |
| `prd/03-legacy.md:118`（3.5） | 图片上限 **20MB/张** | `cli/src/clipboard.ts:13`：`4 * 1024 * 1024`（与今天的新口径 4MB 一致） |
| `prd/03-legacy.md:194`（3.8） | 客户端命令 `/update` | `/upgrade`（`cli/src/commands/registry.ts:31`） |
| `prd/03-legacy.md:243`（3.11 末行） | 「旧版没有宿主，就是一个前台终端程序」 | `agents/packages/host` 就是常驻宿主：sqlite（`ai-zen.db`）、tRPC over WebSocket、凭证表、通知表、多客户端同时连——见 `agents/docs/zh/host.md` 全篇 |
| `prd/03-legacy.md:239`（3.11） | 搜索 / 置顶 / 自动命名「都没有（只能列文件名）」 | 三者都在：`/pin`（`cli/src/commands/registry.ts:17`）、`/title`（`:22`）、第一次答完自动起名（`agents/packages/host/src/modules/session/auto-name.ts:15,18`）、按内容搜（`agents/docs/zh/host.md`「消息进 FTS5 全文索引」） |
| `prd/03-legacy.md:240`（3.11） | 界面语言「存在本机的偏好文件里」 | 客户端一份在 `<数据根>/cli/preferences.json`，宿主一份在 `config.json` 的 `language`，连上时客户端把自己那份同步给宿主（`cli/docs/zh/configuration.md`「语言」）——形状与 `prd/11-text.md` 的新口径一致，不是「旧的是另一种」 |

### 1.5 这对「按 main 对 PRD 找缺口」意味着什么

**两点结论，分开说：**

1. **第三部分的「事实主张」大多仍然成立，第三部分的「证据链」大多不成立。**
   第三部分的内容（22 种内置工具、四维权限、MCP 五层链、交接的执行者与护栏、双模式、界面要素、两条阈值）在 `reference` 里都能找到对应实现或对应文档（`agents/docs/zh/capabilities.md` 的 22 工具表、`mcp.md` 的五层合并、`skills.md` 的四层目录、`handoff.md` 的两档两执行者）。
   所以按第三部分判断「这是不是存量需求」，结论基本可用；但**照它给的行号去核对、或照它的文档出处去查原文，会有一半落空**。第三部分当前的状态是「结论对、出处旧」。

2. **只能按「更早的 cli」来判、在本次盘点里查不实的，是这几类：**
   - 上文 1.3 里 `docs/tools.md`、`docs/migration.md` 支撑的段落细节：**3.1 全篇的工具逐条语义、3.6 全篇的交接过程**。本次盘点对这两节的核对改用了 `reference/agents/docs/zh/capabilities.md`、`agent.md`、`handoff.md`（内容对应，但不是同一份原文），因此凡是**只**靠 `tools.md`／`migration.md` 才能作数的细节（例如旧版交接表单「按取消等于跳过本次」的确切措辞），本清单没有据它报缺口。
   - 3.9 里 `docs/index.md` 那句「状态栏三块、六阶段、主 subagent 栏目、高亮」的原始表述。本次核对该节改用了 `cli/docs/zh/interface.md`（内容对得上，且比 `index.md` 详细）。
   - 3.4 里「出厂托管 / 恢复出厂 / 删除校验 / 中断策略 / 只在建 Agent 时读取」的原始表述：`reference/cli/docs/zh/configuration.md` 不含这些，`reference` 里对应的是代码（`agents/packages/sdk/src/config/`）与 `agents/docs/zh/capabilities.md`「权限」、`agent.md`「中断之后的历史」。本清单对 3.4 只报了能在 reference 代码或文档里直接看到的缺口（`G8`–`G13`），没有据 `configuration.md` 的转述报缺口。
   - 「20MB」与「/update」两个旧事实：**在 reference 里已被推翻**，任何按 main 判的结论都不能拿它们当存量（见 1.4）。

3. **清单本身不受基线问题削弱。** `G1`–`G31` 的证据**每一条**都落在 `reference/cli@1b45505` 或 `reference/agents@abd92164` 里可以打开的文件上，没有一条依赖 `cli-old-archive`。所以这 31 条是按 main 判出来的、可复现的缺口；第三部分的出处问题影响的是**它自己作为存量清单的可靠性**，不影响这 31 条。
   （同一个基线的两种后果方向和不同：`G14` 的 256KB 就是例子——PRD 把它放在「证据行」里、出处指向一份不含该内容的文档，但数值在 `cli/src/clipboard.ts:15` 里真实存在，所以它是缺口，不是误报。）

---

