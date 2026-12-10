# 还没做的事

> 这一册只放「下一轮要做的事」。上一轮（v3）的迁移项、改名波及、未落地坐标全部作废，原样留在 `GRAVE.md` 附录里备查。
>
> 开工前先读 [`LESSONS.md`](LESSONS.md)。v4 的起点是空的：`packages/*/src` 已清空，`pnpm -r build` 现在是红的，这是预期——先立骨架，再做一条纵切跑通，之后才搬行为（见 [`TRD.md`](../TRD.md) §14）。

每条写清三样：现在是什么行为、要变成什么行为、怎么算做完了。写不全就说明还没想清，别写进来。做掉之后从这里删掉。

需求见 [`PRD.md`](../PRD.md)，技术口径见 [`TRD.md`](../TRD.md)，名字与裁定见 [`NAMES.md`](NAMES.md)。

---

## 一、人类拍板的产品待办

与实现轮次无关，换几轮重构都仍然有效。编号沿用原号，空号是已经做掉或并走的。

### 2.（功能）宿主侧用命令行向具名会话投递消息

**现在**：投递只有一条路——一条 tRPC 过程，由客户端发起。宿主进程没有对外的命令行入口，定时任务、部署脚本、别的系统里的钩子都没法往一段常驻会话里塞一句话。

**要变成**：宿主提供一条命令（形如 `agents-host send --session <id|name> --priority high --source cron -- "该看日志了"`），投进去的是一条完整的入队条目（正文 + 优先级 + 来源标签 + 消息 id）。名字要能认会话名而不只是 id（定时任务里写 id 不现实），同名的多个会话必须报错而不是挑一个。投不进去的三种情形——会话不在、会话在但没有活 agent、输入闸关着——各回一条可读的错，不静默成功。

**怎么算做完**：用一条真命令往一段跑着的会话投一句，agent 真的取走并答了；三种失败各有一条错；有一个端到端用例（真起宿主 + 真命令行 + 假模型）。**边界**：这条路不开新协议，只是把投递那一格接到命令行上；取走时机仍由队列与两道闸决定。

### 3.（功能）中转服务器：宿主主动连出，对外提供独立 wss

**现在**：宿主只在本机 `127.0.0.1` 上开 WebSocket，客户端只能直连它；跨机器、跨网络没有路。

**要变成**：宿主可以作为一个客户端主动连到中转服务器的 wss 上；中转对外提供一个独立的 wss 地址给客户端。三者之间要先定清：谁认谁（宿主身份凭证、中转怎么区分多个宿主）、路由键（同一段会话只有一个宿主）、消息方向（双向透传还是只转发那一条流）、断线重连与会话恢复、中转侧要不要落任何东西。

**怎么算做完**：先出一份协调设计（上面五格各定一条，含部署与密钥怎么给），按它实现，并跑通「客户端 → 中转 → 宿主」一轮真实对话与一次断线重连。**边界**：那是新的部署形态，不是把本机那一条换成远程；本机直连必须照旧能用。

### 4.（已做）支持 ACP v2，只做合理子集

**做完了**（2026-12-10）：`agents-host acp` 是一个 stdio 上的翻译进程，用官方 `@agentclientprotocol/sdk`，
做的那七条与不做的清单、错误句子分两类、SDK 里没有对应物的三件，全部写进了 `TRD.md §17`。
判据是 `scripts/acp-smoke.mjs` 十一阶（两次换实现——先换 tRPC 客户端、再换协议 SDK——那个脚本都是**一个字未改**）。

留下的口子：`session/resume` 不收 `replayFrom`（历史重放不做），ACP 那一侧看不到历史；`session/delete` 与
两条设置过程仍「不做」。要不要开，等真有人用编辑器接进来再说。

**现在**：宿主只说自己那一套契约（tRPC over ws，过程表派生），第三方编辑器接不进来。ACP v2 是编辑器与 agent 之间的 JSON-RPC 2.0 协议，两个方向共用同一对消息：Client 侧叫 `initialize` / `session/new` / `session/prompt` / `session/cancel`（通知），Agent 侧回 `session/update`（通知）与 `session/request_permission`，另有可选的 `session/list` / `session/resume` / `session/close` / `session/delete` / `session/set_title` / `session/set_config_option` / `tool_call/cancel` / `terminal/cancel` / `auth/*` / `elicitation/*`。**协议只有一种传输：stdio**（远端 transport 还在 RFD 里），客户端把 agent 当子进程起。

**要变成**：宿主能作为一个 ACP agent 被第三方客户端起起来（stdio 那一侧），跑完一轮：协商能力 → 开会话 → 发一句话 → 收流式更新 → 要授权时问一句 → 结束时给 stop reason。

**合理子集的判据**（不是照方法表挨个做）：一条，**第三方客户端完整跑一轮对话所需的最小集，且每一格都能一对一映射到我们已有的域动作**。按这条，做 `initialize` / `session/new` / `session/prompt` / `session/update` / `session/cancel` / `session/list` / `session/resume` / `session/close`；不做 `auth/*`（本机没有登录这回事）、`terminal/*`、`tool_call/cancel`（单工具取消我们没有这个概念）、`session/delete`、`session/set_title`、`session/set_config_option`、plan、slash command 广告、subagent 分栏、压缩、`session/resume` 的历史重放——被叫时回 `-32601`（没实现）或 `-32602`（值不支持），不假装支持。

三条读规范读出来的硬约束，写在这里免得下一个人重犯：

1. **`session` 那七条切不开。** ACP 的 `capabilities.session: {}` 是「七条一起承诺」——广告了 `session` 就必须同时有 `new` / `list` / `resume` / `close` / `prompt` / `cancel` / `update`。所以这个子集里没有「做 list、不做 resume」这种组合，要广告就是七条齐。
2. **不广告的格不许实现，也不许报成功。** 尤其是 `configOptions`：一旦在会话信息里广告了配置项，`session/set_config_option` 就变成必须实现；而今天我们没有按会话换模型的域动作，做了就是个永远不生效的开关。
3. **「工具授权走一次审批」这一轮跑不了。** v4 内核还没有工具面（`ChatRequest.tools` 恒空），`session/request_permission` 没有来源。这一格的验收等工具面那一步。

**怎么算做完**：一份映射表（ACP 方法 ↔ 我们的哪一格）+ 一份「不做清单与理由」+ 一次真跑（一个最小的 JSON-RPC 复刻脚本连上来，跑通 `initialize` → `session/new`（绝对 `cwd`）→ `session/prompt` → 收到 `agent_message_chunk` → `state_update(idle, end_turn)`，再跑一次 `session/cancel` 收到 `idle(cancelled)`，`close` 之后这条连接上再没有任何通知）。**必须在 `TRD.md` §14 第 4 步冻结契约之前定下来**：它是第二条线上契约，冻完再加就是重冻一次。它不改 tRPC 那张表——过程表已经把「名字 + 两份 schema + 实现」拆开了，ACP 适配直接从表里取那几格，不经过路由器。

**怎么算做完**：一份映射表（ACP 方法 ↔ 我们的哪一格）+ 一份「不做清单与理由」+ 一次真跑（第三方客户端或它的最小复刻脚本连上来，说一句话收到流，工具要授权时走一次审批）。**必须在 `TRD.md` §14 第 4 步冻结契约之前定下来**：它是第二条线上契约，冻完再加就是重冻一次。它不改 tRPC 那张表——过程表已经把「名字 + 两份 schema + 实现」拆开了，ACP 适配直接从表里取那几格，不经过路由器。

### 5.（功能）用户级记忆

**现在**：记忆就是会话历史，一段会话结束，里面学到的东西留不下来。

**要变成**：`~/.ai-zen/` 下一个记忆目录，主文件是 md，**上限 4096 字符**，里面可以写别的 md 的路径（引用子文件）。新会话开始时把它注入——注入成一条用户消息，还是只给路径加一句说明，由设计定；无论哪种，都要写清「这个文件你随时可以改、可以创建并引用更多子文件」，且改动**下一次**新会话才生效。是否分用户级（`~/.ai-zen/`）与项目级（项目目录下）两层，也在设计里定。

**怎么算做完**：先出一份设计（注入方式、字符上限怎么卡、超了怎么办、用户级与项目级要不要分），再实现，并用两段真实会话验证「上一段写进去的记忆，下一段读得到」。**边界**：不从会话历史里自动蒸馏记忆——agent 自己写文件，不猜哪些该记。

### 6.（调研）支持 `mcp__server__method` 这种别名调用

**现在**：MCP 只有一把 `call_mcp_tool`，模型要写 `{"server": …, "tool": …, "arguments": …}`；工具定义清单里没有每台服务器的方法。

**要变成**：模型直接调 `mcp__<server>__<method>` 也落地。**工具定义一个字都不改**——清单里仍然没有这些名字，只是系统对这类「未定义」的调用给出响应，而不是必须走 `call_mcp_tool`。

**怎么算做完**：一份结论加一个最小实现。要回答：在哪一层拦（未定义工具那个钩子、工具开始之后、还是工具表里加一层虚拟解析）、参数怎么校验（那份 JSON Schema 从 MCP 清单里现取）、server 或 method 认不出来时回给模型什么（不能与「工具不存在」混成一句）、以及与 `call_mcp_tool` 的权限判据是否共用一套。用例里要有「工具定义清单逐字节不变」的断言。

### 7.（调研）用户级 / 项目级插件

**现在**：插件只有一套挂在 agent 上的钩子（`onToolStart` / `onOuterLoopStart` 那一档）；MCP 服务器按目录分五层发现并合并成一份清单，插件没有这条路。

**要变成**：一份分层设计——agent 层插件 / 目录层插件 / 客户端层插件各自能做什么、在哪里加载、信任边界在哪。用一个具体例子定边界：用户想「agent 闲下来时给我打个电话」，这属于哪一层、拿不拿得到会话内容、失败了谁接住。

**怎么算做完**：一份对照表（三层各自的能力、触发时机、错误隔离、权限与来源），加一条「最小可用路径」的建议（先开哪一层、用什么形状装、怎么装、怎么坏）。**这一条不写实现代码。**

### 8.（待办，优先级一般）删掉能用系统命令代替的那部分工具

**现在**：内置工具二十二把，其中一批与一条 `exec` 加系统命令一一对应：`ls`、`glob`、`find_text`、`exist`、`cwd`、`mkdir`、`rm`、`copy`、`rename`、`sleep`、`inspect_file`（`download_file` 对 `curl` 同理）。它们各自带一份 JSON Schema 进每一次请求（工具清单是每次都发的），也各自带一份权限判据与用例；模型还得在「用 `exec`」与「用专用工具」之间选一次。

**要变成**：工具面收窄到只有「系统命令做不到、或者做了会丢东西」的那些。留下的三类要有明确理由：① 需要结构化入参出参的（`edit` / `batch_edit`——heredoc 的引号与转义是真实故障源）；② 需要权限与审计判据的（`exec` / `spawn` / `async_exec`）；③ 系统命令根本没有的（`view_image` 的多模态、`generate_image`）。候选删除清单逐条定，不许「全都删掉换 `exec`」：`read` 的行号与区间、大文件守卫不是 `sed` 能替的，`rm` 的路径守卫也不是 `rm -rf` 能替的。

**怎么算做完**：一份清单（删哪个、为什么、权限判据去哪、对应用例怎么改），按它删完，工具定义清单只剩留下的那些；用同一批任务（列目录、找文件、搜文本、建目录、改文件）在删前删后各跑一遍，比 token 用量与成功率，掉下来的部分写清原因；权限判据与文档里的工具名一起改到没有一处指向已删工具。

### 9.（专项）尽可能减少代码量

删掉没人调用的实现、没有信息量的包装层、复写两遍的同一段逻辑，以及与「不会发生的处境」配套的防御代码。要抓的不是行数，是「用一大段复杂代码实现一件本来很简单的事」。

不许为了删除而删用例或真需要的分支，也不许为统一两处相似而新加一层抽象。

**怎么算做完**：每处删除都说得清删了什么、为什么它不会再用到；结构上能指到「这件事现在只有一处实现」。上一轮（v3）清过的那一批清单在 `GRAVE.md` 附录里，不作数——它针对的是旧树。

---

## 二、要用户拍板的待定

### 1. 素材内存缓存的上界与淘汰

`TRD.md` §15 唯一一条待定：按活着的会话引用集合算（引用归零就释放），还是一律不淘汰。这一条定不下来，素材域就写不了回收那一半。

### 2. 目录外的 Anthropic 兼容端点要不要验

`anthropic-messages` 这个族已在网关上对真端点验过（thinking 块带签名能原样回传、工具往返与两处用量都对）。缺的是另配一把 key 去验目录外那类端点（Anthropic 直连、只给这种形状的套餐）。验过之前不往模型目录里加。

---

## 三、跨仓跟着改

别的仓跟着本仓改名要改的地方。这一节只登记、不排期：动手时两个仓各一笔提交，`agents` 先、另一个仓跟。

下面那些行号是 2026-12-09 的 `cli`（那时还在 `queued` 那一版）；契约冻结之后先重核一遍再动手。

### 1. `queued → pending` 的 cli 侧

`core` 的 `AgentState` 第三格与对应那条事件现在叫 `pending`（说的是「还有输入没被取走」）。`/home/ubuntu/projects/ai-zen/cli` 还按 `queued` 认，主线带上这一笔之后下面这些地方不再命中：

| 位置 | 改什么 |
|---|---|
| `src/commands/handlers.ts:298` | `live.status === "queued"` 改 `"pending"`；不改的话这条分支永不命中 |
| `src/tui/components.tsx:176` | `status === "queued"` 改 `"pending"` |
| `src/tui/components.tsx:177` | `t("status.queued")` 这个键跟 `i18n` 一起定，改名或留旧键都行，只要两处一致 |
| `src/i18n/zh.ts:25`、`src/i18n/en.ts:27` | `status.queued` 这个键（值「待取」/「queued」可以留着） |
| `src/i18n/zh.ts:209`、`src/i18n/en.ts:221` | `cmd.sessions.queued` 这个键，同上 |
| `src/session-phase.test.ts:79-84` | 用例里的 `status: "queued"` 与那两句标题 |
| `src/commands/handlers.test.ts:172`、`1015-1027` | 本地联合类型 `"working" \| "queued" \| "idle"` 与三条断言 |
| `src/tui/components-and-layout.test.tsx:113`、`200-206` | 同上：本地类型与三条断言 |
| `docs/en/interface.md` | 状态表那一行，不挡编译 |

### 2. `send` / `push` 那半：cli 不用跟

`core` 的投递口正名（`send` 改 `push`、`sendAndWait` 改 `send`）只动了 `Agent` 类自己的 API；线上那两条 procedure 仍叫 `runtime.agent.send` 与 `runtime.agent.runOnce`。cli 走的正是 wire 名字（`client.api.send(...)` / `client.api.runOnce(...)`），所以这一半一个字都不用改。

### 3. 粘贴的长文本：256KB 到顶，超了报错不截断

**本仓这边**：`asset.upload` 只认字节（一张最多 4MB），没有「一段文本多长」这条判据 —— 粘贴的正文
是客户端直接拼进内容段的，宿主从来看不见它的体积。所以这条上限只能在客户端那一侧卡。

**那边要变成**：`cli` / `desktop` 的粘贴入口在提交之前按 **256KB**（262144 字节，UTF-8）量一次；
超了报错、**不截断**，并提示先把内容存成文件再用 `@` 引用。粘贴与 `@` 两条路上限与数值一致。

**怎么算对上**：粘贴一段 300KB 的文本，界面报一句说得清的话，内容一个字都不进消息；存成文件再
`@` 引用，同一条路照常能发。

### 4. 事实的名字：线上那一套改到 `TRD §6.4`

**本仓现在的样子**：内部与线上是两套名字，中间只隔一张对账表。内部按 `TRD §6.4`
（`agent.state`、`message.created`、`notice.changed`、`inbox.changed`、`agent.subagent.message` …），
线上还是旧的那一套（`agent.status`、`message.added`、`notice`、`agent.inbox`、`subagent.message` …）。
对账表在 `packages/host/src/modules/api/wireEvents.ts` 的 `WIRE_FACTS`，一行一格。

这么放着是因为那几个字符串是桌面端在吃的：动它要两个仓一起发。真正要改的时候：

| 内部名 | 线上名 | 改完之后 |
|---|---|---|
| `agent.state` | `agent.status` | 线上也叫 `agent.state` |
| `agent.created` / `agent.removed` | `agent.alive`（`alive` 真假各一帧） | 线上也分成两条，去掉 `alive` 那一格 |
| `inbox.changed` | `agent.inbox` | 线上也叫 `inbox.changed`（载荷仍是那份快照） |
| `message.created` | `message.added` | 线上也叫 `message.created` |
| `agent.subagent.message` | `subagent.message` | 线上也叫 `agent.subagent.message` |
| `notice.changed` | `notice` | 线上也叫 `notice.changed` |
| `session.created` / `session.changed` | 两条都发 `session.changed` | 线上也分成两条 |
| `message.finished` / `message.delta` | 不发 | 线上也发（`message.delta` 带原片） |

**怎么算对上**：`wireEvents.ts` 那张表塌成一格「同名直接过」，`cli` 与 `desktop` 两个仓的订阅点
一并改成 §6.4 的名字；改完之后界面上「连上了 / 收到第一片 / 定稿」这几档的时序不变。
### 5. MCP 那四条过程改名：`config.mcp.*` → `mcp.*`

宿主这一侧没留别名，旧的三个名字在线上不存在了，路变了就得跟着改。

| 位置 | 改什么 |
|---|---|
| `config.mcp.list` / `.update` / `.delete` | 改叫 `mcp.list` / `mcp.update` / `mcp.delete`；旧的三条不存在了 |
| `mcp.setDisabled` | 新增一条，入参 `{ workspaceId, layer, name, disabled }`；停用 ≠ 删除（删掉会让更远一层的同名定义重新生效） |
| 那三条的入参 | `workspaceId` 照旧，多一格 `layer`：`workspace` / `workspaceAiZen` / `workspaceAgents` / `user` / `userAgents`；只有 `workspaceAiZen` 与 `user` 写得进去，另三层回 `unsupported` |
| 四条的出参 | 都回 `{ servers: [{ layer, server }] }`；写完也回这一份，不必再发一次 `list` |
| `cli` | 要改的是它自己那层的扁平名 `listMcpServers` / `saveMcpServer` / `removeMcpServer`（对着旧 SDK 的 `HostApi` 类型），按上表改 |
| `desktop` | 桌面端不在本轮范围，**工作区里已经没有这个目录**（已搬出），无需处理 |

`cli` 那三个扁平名的落点在：`src/tui/config-wizard/engine.ts`、`src/tui/index.tsx`、
`src/tui/screens/use-wizard-host.ts`（连同三处用例），复核用
`git -C /home/ubuntu/projects/ai-zen/cli grep -lE 'listMcpServers|saveMcpServer|removeMcpServer'`。

---

## 四、门禁怎么跑（口径，不是待办）

这一仓的测试只用来证明「刚搬完的这一块行为没变」，一次一份文件。判断进度看两样：结构（抽象消失了没有、每件事是否一处实现、依赖是否单向）与行为守恒登记率。

三条量具上的经验，都是上一轮付过学费的：

1. **跑全量要 `pnpm -r --no-bail test`。** 默认首败即停，一个包红了会把后面几个包的结果整个吞掉——看到「某个包没跑」时先看是不是这里。
2. **满载时会假红，判定红之前先单跑那一份。** 这台机器只有两核，并行会话加构建时整包墙钟会从几十秒涨到二百多秒，任何靠真实等待判时序的用例都会在缺省时限上假红。
3. **`npx vitest run` 绿不等于门禁绿。** 每个包还有一道 `pretest`（`tsc --noEmit -p tsconfig.test.json`），类型错只在那一层露出来。

---

## 五、本轮进度（原来叫「下一轮开工的三件事」）

三件事都落地了：骨架（`App` + 两张平行表 + 插件四口 + `Store` 契约）、纵切（起宿主 → 空表 → 说一句话收流，
现在是 `scripts/vslice.mjs` 二十一段）、总账（238 行各行有「新落点」一格，登记率见 `ACCEPTANCE.md`）。

当前还剩的七块（按依赖排）：§七 附件入口与上限、§四 交接（五笔）、模块与插件骨架、能力三来源
（技能 / 用户工具 / MCP）、表单三态、宿主运维剩余（凭证 / 升级 / 关闭命令）、线上再补几格（`usage` /
`tool_calls` / 图片块过线）。§八 客户端 29 行的大头在 `cli` 仓，本轮不动。
