# 还没做的事

> 这一册只放「下一轮要做的事」。上一轮（v3）的迁移项、改名波及、未落地坐标全部作废，原样留在 `GRAVE.md` 附录里备查。
>
> 开工前先读 [`LESSONS.md`](LESSONS.md)。v4 的起点是空的：`packages/*/src` 已清空，`pnpm -r build` 现在是红的，这是预期——先立骨架，再做一条纵切跑通，之后才搬行为（见 [`TRD.md`](../TRD.md) §14）。

每条写清三样：现在是什么行为、要变成什么行为、怎么算做完了。写不全就说明还没想清，别写进来。做掉之后从这里删掉。

需求见 [`PRD.md`](../PRD.md)，技术口径见 [`TRD.md`](../TRD.md)。

---

## 一、人类拍板的产品待办

> **2026-12-17 凌晨：第 2 条（宿主侧用命令行向具名会话投递消息）做完删。** 命令形状 `agents-host send --session <id|名字> [--priority high] [--source <标签>] [--idempotency-key <键>] -- <正文>`；落点 `packages/sdk/src/send/`（新子路径导出 `@ai-zen/agents-sdk/send`）＋ `packages/host/src/cli.ts` 的 `send` 分支。三种投不进去的情形分开判：先调一次 `session.list`（行不在＝**会话不在**；行在但 `alive: false`＝**没有活 agent**），**输入闸关着**由宿主在投递那一刻拒（`input-paused`）；按名字先匹配 id 再精确匹配名字，同名多个报错并点名那几个 id；宿主不在（无发现文件 / pid 不活 / 无令牌 / 连不上）就报错退出、**不拉起**。**`session.push` 的 `source` 从 `enum(session|background)` 放宽成自由标签**（契约快照只那一格变，其余 65 条一字不动；`sourceOf` 与那两档特殊值退场 —— PM 裁，依据本条目原文的 `--source cron`）。尺子 `scripts/send-smoke.mjs` 48 条；顺手两笔：`scripts/vslice.mjs` 不再写已无人读的 `config.json`、`packages/host/README.md` 命令清单更到六个子命令。文书：`TRD.md` §12「四个子命令」→「五个（补 `send`）」（`c2be0c27`）。提交 `agents` `562bb0c8` / `6f27c255` / `c9051606` / `30864ba9` / `38264d75` / `cf41799c`、`cli` `bcb44c6`（跟改两行：`src/session.ts` 的 `source` 放宽成 `string` ＋ 那条期望）。回报 `.ai-zen/pm-reports/host-send.md`。
>
> **2026-12-17 凌晨：第 12 条（缺陷：系统提示词现读）修完删。** 提交 `agents` `efa568a8`（`messages` 改挂加 `keep`：换手时头部那几条留在原会话）＋ `fd616b83`（系统提示词落进会话历史）、`cli` `fcf6db9`（两条期望跟改）。**落点**：`session/prompt.ts`（`promptMessages` / `isPromptRow` / `promptHeadCountOf` / `promptCopyOf`，来源标签「助手定义」）；`Sessions.create` 那一刻把 `definitions.promptOf()` 那几条逐条落库、**再**写用户级记忆那条（模板在前、记忆在后）；`Session` 的 `template` 参数与 `templateCount` 退场，头部一律从 `restoreHistory()` 读；`bootstrap` 不再用 `refresh()` 交回的提示词铺记忆（`refresh()` 留着只为权限与 `modelId`）；`definition/reload.ts` 头注改口、通知句加「新的提示词只对之后新开的会话生效，这一段的提示词不变」（中英各两条）；`handoff/Swap.commitSwap` 用 `reassign(…, { keep })` 留头部、给存档会话写一份头部拷贝。**判据**（`session/prompt.test.ts` 三条）：① 改定义前后整段历史逐字节相同、请求体开头照旧；② 真 sqlite 换 `App` 重启且盘上定义已改新句、头部逐字节相同；③ 新会话拿新定义。反向验证（去掉注入）三条全红。读数：`pnpm test` 退出 0（sdk 53 文件 269 条）、契约快照五张表逐条相同、`cli` `pnpm test:all` 退出 0。
>
> **留给后面的一格（已裁，不做）**：老数据根里那三段的会话（4 / 883 / 1493 条消息）**账上没有头部行** → 唤醒后没有 system 提示词。**不补迁移** —— 往前插几条 system 就是篡改已发出去的历史（硬规矩 9），也与 `prd/01-decisions.md` 1.9「不迁移旧数据」同向。要它们有提示词，正路是**交接一次**或**新开一段**。
>
> **2026-12-17 凌晨：第 5 条（用户级记忆）做完删。** 提交 `agents` `f99fc7a8`（`session/memory.ts` 新 ＋ `Sessions.ts` / `handoff/Swap.ts` / `host/paths.ts` / `app/App.ts`）、`cli` `c3c8c13`（三条期望跟改：那一句现在**落库**）。**口径**（`.ai-zen/pm-reports/memory-plan.md`）：`<数据根>/v2/memory/memory.md` 一份、只有一层；**只在新会话注入一次**（`Sessions.create` 那一刻、`lineage === null`）与**交接那一趟再注一次**；那一条是 `role: system` / `hidden` / 来源 `{kind:"system", label:"记忆"}`；**不注入 `child` / `one-shot` / `subagent`**（仓主：子会话对主会话负责、任务目标本就明确，硬注入反而干扰执行）；4096 在注入那一刻判并明说截断；文件不在也注入用法说明（不创建文件）；子文件只给路径；不从历史蒸馏。文书：`prd/16-memory.md`（第四部分第 12 册）＋ `TRD.md` §20。**没做完**：交接那一条用例是直接调 `commitSwap`，没有跑完整趟换手编排（sdk 里今天没有一条用例真跑过换手编排）。
>
> **2026-12-17 凌晨：第 3 条（中转服务器）做完删。** 设计 `.ai-zen/pm-reports/relay-design.md`、施工单 `relay-plan.md`、回报 `relay-impl.md`；提交 `agents` `7feb0603`（24 文件 `+2124/−32`，含新包 `packages/relay`）。**形态**：盲管道（不解析 tRPC、不落任何东西、不排不缓冲）＋ 宿主主动连出 ＋ 一条控制连接与每客户端一条数据连接（按需回拨、数据面零帧头）；客户端只换地址 `wss://<relay>/h/<hostId>`，**`cli` 一行不改**。**谁认谁**：宿主→中转预共享 `hostKey`（人放 `<数据根>/v2/run/relay.key`，最短 32 位）；路由键 `hostId`（`--relay-id` 或首次连出生成 `v2/run/relay-id`）；同 `hostId` 新连接顶旧连接（`4001`）；客户端→宿主照旧用令牌，**中转不验客户端**；两个文件都不进 `settings.json`。**wss 规则**：公网只 `wss://`，只有回环允许 `ws://`。**那几个数**：端口 8787、心跳 5 s／判死 3 s、`hello` 超时 5 s、待配对 10 s、重连 250 ms→5 s、顶号码 4001（常量在 `packages/relay/src/protocol.ts` 旁）。**不做**：连接数上限、端到端加密、多路复用；**信任边界照实写**：中转看得到全部明文，是可信环节。**宿主那一层**：`server/ws.ts` 用 `getWSConnectionHandler` 建一次处理器，本地端口与新增 `Serving.accept(socket)` 共用同一个门（冻结的东西只加不改）。**验收** `packages/sdk/test/e2e-relay.test.ts` 两条（一轮真对话；中转 `SIGKILL` → `connection_lost` → 同端口重启 → 同一宿主自己回来 → 同一段会话再跑一轮），进默认套件，根 `pnpm test` 次序加了 `build-relay`。文书：`TRD.md` 新增 **§19 中转**（`fc012a6a`）。
>
> **2026-12-17 凌晨：第 6 条（`mcp__server__method` 别名调用）做完删。** 拦在 `onUnknownTool`（`app.pipeline("unknownTool")`），并进 `plugins/unknown-tool-hint` 那一颗（不新建插件），**工具定义一个字没动**（`tool-definitions.json` 那份 19 把工具的快照与「清单里无 `mcp__` 名字」的断言钉着）。解析：已知服务器名**最长前缀匹配**（前缀必须到 `__` 为止），剩下整段算方法名（可再含 `__`）。**权限与 `call_mcp_tool` 共用一套、两维一起判**（`tools` 维看 `availableTools` 里有没有 `call_mcp_tool`、`mcps` 维用定义上的 `verdictOf`；取不到按 `DENY_ALL`）。调用交回装配出来的那一把 `call_mcp_tool`，参数原样递（不本地校验）—— 结果 / 媒体 / 输出保护 / 任务桥 / elicitation 都走它那条路，所以「与 `call_mcp_tool` 一致」是构造上的。三句错分开说 ＋ 另加两句（连不上服务器带 cause；结果带媒体块走不了别名、回头用 `call_mcp_tool`）。**已知两处记着不改**：`abort()` 打不断已发出的那次 MCP 请求（`UnknownToolContext` 没有 `signal`，补它要改 core）；`mcps` 维读的是定义当下的权限（窗口只在「定义改了、会话还没重装」那一瞬）。提交 `agents` `ae5e37ad`；用例 11 条；回报 `.ai-zen/pm-reports/mcp-alias-impl.md`。**2026-12-17 补：那一句持久授权落在 `call_mcp_tool` 的描述里**（`bf2137f7`：`The same tool can be called directly as "mcp__<server>__<tool>"…`）—— 探针量出API 侧不设卡、卡在模型侧（生产形状三档 0/15，只有把「清单外也照发」写进 `system` 才 2/6 发得出来），而生产里原先没一句话告诉模型这条路存在；同轮按仓主的话**撤掉「描述 ≤ 300 字符」那条断言与那条规矩**。
**这一档建在一个前提上**：厂商 API 要放行「模型调一把**不在工具清单里**的工具」那一帧 —— 它可能交回调用方 / 400 拒 / 静默丢掉，已知 DeepSeek 放行（仓主 2026-12-16 实测）；三族各挑一家要量。**这与第 11 条是同一个前提**（见第 11 条「前提」那一段），量一次管两处。

> **2026-12-16：旧第 7 条（用户级 / 项目级插件）作废已删；新立的第 10 条（用户插件：发现、启用与停用）当日做完也删。** 落点：`TRD.md` §6.6 ＋ §12 消歧（PM，`33ce2121`）、核心表读数 66（`0961b0ce`）；实现 `agents` `dae1c060`（七张登记表安装作用域撤销）/ `f9a7d26e`（`sdk/src/plugin/` 一域 ＋ 两条核心过程 `plugins.list` / `plugins.setEnabled`）/ `3566a18e`、`c17299c0`、`2cb7133b`（验收三条、三种坏法加撞名、`reason` 与 `stateError` 现渲染的用例）；口径：发现只有一层 `<数据根>/v2/plugins/<id>/`（一个插件一个目录）、启停状态 `<数据根>/v2/plugins.json`（只记停用的 id、默认开、坏文件 fail-closed）、重启生效、出厂插件不可停用、信任边界＝同进程全根（不做沙箱）。设计与裁定：`.ai-zen/pm-reports/plugins-design.md` ＋ `plugin-plan.md` ＋ `plugin-impl.md`。客户端那一屏当日也收了（`cli` `c3e1a5a`：配置中心的「插件」项 ＋ `PluginsScreen`，见第二节）。
>
> **2026-12-16 晚些：第 8 条（删掉能用系统命令代替的那部分工具）做完也删。** 12 把逐把经仓主拍：**删 10 把**（`exist` `ls` `mkdir` `rm` `rename` `copy` `glob` `find_text` `sleep` `download_file`）、**留 2 把**（`cwd`、`inspect_file`），工具面 22 → **12 把**；同轮两条新口径：**Windows 上 `exec`/`spawn` 走 PowerShell**、**工具描述只说「什么时候用 / 怎么用 / 边界」**（当时还立过一个「≤ 300 字符」的数，**2026-12-17 仓主否掉**：不立字符上限这种规矩）。落点：`agents` `4d8766e4` / `edc42c2b` / `a16b2518` / `84b56d95` / `86f2290a` ＋ PM 的文书 `prd/15-tools.md`（第四部分第 11 册）；清单 15824 → 10058 → **9122 字符**（省 42.4%）。调研 `.ai-zen/pm-reports/tools-audit.md`、施工单 `tools-plan.md`、回报 `tools-impl.md`。**顺带纠一条**：第 8 条原文说「`rm` 的路径守卫」，代码里从来没有过（`prd/15-tools.md` 记了）；**不补**。


与实现轮次无关，换几轮重构都仍然有效。编号沿用原号，空号是已经做掉或并走的。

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

**怎么算做完**：一份映射表（ACP 方法 ↔ 我们的哪一格）+ 一份「不做清单与理由」+ 一次真跑（一个最小的 JSON-RPC 复刻脚本连上来，跑通 `initialize` → `session/new`（绝对 `cwd`）→ `session/prompt` → 收到 `agent_message_chunk` → `state_update(idle, end_turn)`，再跑一次 `session/cancel` 收到 `idle(cancelled)`，`close` 之后这条连接上再没有任何通知）。它不改 tRPC 那张表——过程表已经把「名字 + 两份 schema + 实现」拆开了，ACP 适配直接从表里取那几格，不经过路由器。

**怎么算做完**：一份映射表（ACP 方法 ↔ 我们的哪一格）+ 一份「不做清单与理由」+ 一次真跑（第三方客户端或它的最小复刻脚本连上来，说一句话收到流，工具要授权时走一次审批）。它不改 tRPC 那张表——过程表已经把「名字 + 两份 schema + 实现」拆开了，ACP 适配直接从表里取那几格，不经过路由器。

### 9.（专项）尽可能减少代码量

删掉没人调用的实现、没有信息量的包装层、复写两遍的同一段逻辑，以及与「不会发生的处境」配套的防御代码。要抓的不是行数，是「用一大段复杂代码实现一件本来很简单的事」。

不许为了删除而删用例或真需要的分支，也不许为统一两处相似而新加一层抽象。

**怎么算做完**：每处删除都说得清删了什么、为什么它不会再用到；结构上能指到「这件事现在只有一处实现」。上一轮（v3）清过的那一批清单在 `GRAVE.md` 附录里，不作数——它针对的是旧树。

### 11.（功能）会话中途变了的东西：用一条新消息说清，不动请求里那一格（前缀缓存）

**现在**：工具定义清单是**每一圈请求现拼**的（`packages/core/src/Agent.ts:1559-1566` 把 `this.tools` 摊成 `ChatRequest.tools`），
而 `workspace.reload` 之后 `Sessions.reassemble()` 会**就地换掉**活着的会话手上那一份（`packages/sdk/src/session/Sessions.ts:1341` 的
`tools.splice(...)`）。于是同一段会话里前后两次请求的 `tools` 那一格常常逐字节不同 —— 而这正是前缀缓存赖以成立的前提
（`TRD.md` §7：「前缀缓存依赖两件事：同一 `(资产, 端点)` 的请求体逐字节相同；消息出网前按字段白名单重建」）。
工具一变，前缀从那一格起全部作废，一次 reload 的代价是下一次请求整个上下文重算。

**要变成**：一个**通用机制** —— 会话进行中，请求里那种「会变的东西」变了的时候，**不就地改那一格**，而是**按 JSON 格式
diff 出一段、作为一条新消息追加在 `messages` 尾部**；模型从那条消息知道变了什么，请求里那一格保持逐字节不变，前缀缓存不破。
工具定义是第一个用例，不是唯一一个。

**前提（2026-12-17 已量，报告 `.ai-zen/pm-reports/unknown-tool-probe.md`）**：分两层看 ——
**API 那一层不设卡**（清单外的名字真发出来就回 200、原样交回；回填那轮也 200；三族请求面都一样，无 4xx、无静默丢弃）；
**卡在模型那一层**：直接命令 / 半提示 / 清单里有 `call_mcp_tool` 的拐弯，三档 **15 格无一发出**；
**只有把「清单里没有的名字也照发」写进 `system` 那一档才 2/6 发得出来**（`qwen3.8-max`、`claude-haiku-5-5` —— 这两家可以走这一条，但**要先有一句持久授权**）；
其余四家（DeepSeek / Zhipu / OpenAI 那两个）连授权档也不发，**那四家只能走「把新工具塞进 `tools`、认破缓存」**。
（仓主 2026-12-16 说过的「DeepSeek 能捏造」在本探针 against `deepseek-v4.1-flash` 没复现 —— 四种施压都没发，待仓主回忆当时那次测试的形状。）
**这个前提与第 6 条（`mcp__server__method` 别名，已做）共用一个**：别名那一档正是靠「模型调一个不在清单里的名字 → 内核走 `onUnknownTool`」成立的，所以厂商若 400 拒，那一档今天就已经不成立 —— 这一量同时是对已上线那一档的体检，不是只为第 11 条。
**若都拒**，这一条就要换路：只能把新工具加进 `tools` 那一格（认破缓存），或者让新工具下一次会话才生效 —— 那就与这一条的初衷相反。
（我们这一侧对「不在清单里的调用」本来就有出路：`onUnknownTool` 与 `unknown-tool-hint` 那一路；卡的是**厂商 API**。）

**要定的五格**（写不全就说明还没想清）：

1. **diff 什么**：新增（全量定义）、删除（只给名字，还是连定义一起）、修改（旧新两版）。
2. **追加成什么**：什么 role、要不要 `hidden`、来源标签怎么写（照 `AgentNS` 那三档来源）。
3. **拿什么比**：会话上要留一份「上一趟**真发出去**的那一份」的指纹 —— 存哪儿（会话行 / 库 / 内存）、重启之后还在不在。
4. **删掉的工具**：模型照着旧消息再调会撞 `unknown-tool` —— 那条消息要说清，或与 `unknown-tool-hint` 那一路接上。
5. **什么算「会变的东西」**：工具只是第一例 —— 还有哪些同一格会在会话中途变（技能 / MCP / 子代理那三族工具来自同一份装配，
   随 reload 一起变；系统提示那几句呢）。

**怎么算做完**：一份设计（上面五格各一条）＋ 最小实现（工具这一例）＋ 两条用例：① reload 前后两次请求里 `tools`
**逐字节相同**、`messages` 尾部多了一条 diff 消息；② 新会话没有历史时直接发当前那一份，不带 diff。
**边界**：不改 `ChatRequest` 的形状；不动「出网前按字段白名单重建」那一条；不为它开线上过程（模型看到的是消息）。


### 13.（待定）自动 reload 刷新：留开关还是收成「一律自动」

**等第 11 条落地之后再谈**（前缀缓存稳定 ＋ 增量工具定义消息都做到之后，reload 不再破缓存，刷新这一格的取舍才只剩「扫盘与重新装配的代价」）。

**现在**：刷新时机已经是**一格可配置的设置** —— `plugins/auto-refresh` 登记的 `autoRefreshTools`，三档：`inner-loop-start`（出厂，每次请求之前）／`outer-loop-start`（每处理完一批输入）／`off`（不自动刷，只靠人点 reload）；不装那一颗，那一格就不在设置里（§18.2）。

**要定的一件**：这两个都做完之后，刷新是**留这条可配置的开关**，还是**收成「一律自动刷新」**（去掉这一格设置）。判据是两样：扫盘＋装配的代价要不要按项目区分（大仓每次请求前扫一遍不便宜）、以及多一格设置值不值。

**怎么算做完**：第 11 条落地后重新量一遍「自动刷新对前缀缓存的影响为零」；再按上一条判据拍，写进 `prd/14-settings.md` 或 `prd/15-tools.md` 该去的那一册（改口要写明旧的是什么）。

### 14.（待定）项目级 `settings.json`

**现在**：设置**只有一层** —— 一份数据根一份 `<数据根>/v2/settings.json`；按目录分的只有 `mcp.json` 那一路（五层、近层赢）。
仓主 2026-12-16 裁过「只有一层」（`prd/14-settings.md`「只有一层」那一节、`TRD.md` §18.6 末段）。

**要变成**：**项目也能放一份 `settings.json`**（跟着项目目录），覆盖数据根那一份里的若干格 —— 也就是把设置从一层变成两层。

**仓主 2026-12-17 拍的两条**：① **项目设置覆盖全局设置**（同名的格，项目那份赢；数据根那份是其余各格的值）；② 其余细节**由 PM 看着办**（定完写进设计，不必再来问）。

> **这是改口**：方向与 2026-12-16 那次「只有一层」相反。真要做，`prd/14-settings.md` 那一节与 `TRD.md` §18.6 要按规矩 2 写明旧的是什么（旧：一份数据根一份文件、不分用户级 / 项目级 / 工作区级）。

**要定的几格**：

1. **放在哪儿、几层**：项目目录下哪一格（形如 `<项目>/.ai-zen/settings.json`？）、与数据根那一份谁赢（**已定：项目赢**）；
2. **哪几格允许被项目覆盖**：全部，还是只有某几格（语言、自动刷新时机、工具输出上限…）；
3. **未知键与坏文件**：两层各自点名一次（「同一个键只说一次」在两层怎么算）、项目层坏文件照不照 §18.5 那一套（不动它、按默认跑、点名）；
4. **写口**：`settings.set` 写到哪一层（加一格「层」的入参，还是「这一次是谁在改」决定）；
5. **与 MCP 那五层的口径要不要并**（那是按目录五层、近层赢；设置只有两层）；
6. **生效时机**：同一台宿主几个项目并行，各会话读到的该是哪一份。

**怎么算做完**：一份设计（上面六格各一条）＋ 实现 ＋ 用例（同一台宿主两个项目：A 项目的 `settings.json` 改一格不影响 B；项目层坏文件按 §18.5 处置）＋ PRD / TRD 改口。

---

## 二、客户端仓（`cli`）的开口项

- **`plugins.*` 的界面 —— 2026-12-16 收口**（`cli` `c3e1a5a`）：宿主侧两条过程 `plugins.list` / `plugins.setEnabled` 上了之后，客户端接上并画了一屏 —— 入口是**配置中心菜单里的「插件」项**（`src/tui/config-wizard/step-plugins.tsx` ＋ `src/tui/screens/plugins.tsx`），理由是插件启停是宿主全局状态、与设置同档，复用配置中心那套界面与「回执整份替换」的手法，不新造第二套界面；类型从 `HostHandles["api"]` 派生（`src/plugins.ts`），不手写第二份过程名。屏上：出厂行只读、用户行带开关；`enabled`（愿望）与 `state`（这次启动的实际结果）两格分开显示，不一致时按两个方向提示「重启宿主后生效」，不另造第三格；`reason` 与顶层 `stateError` 原样上屏（宿主渲染好的成品句，不重译）；`setEnabled` 三种错照 `settings.set` 的既有手法把宿主原话显示。词条 14 条（`zh-wizard` / `en-wizard` 各一份，`dict-guard` 过）；用例 13 条（`plugins.test.tsx` 9 ＋ `config-wizard.test.tsx` 4），`cli` 总用例 1366 → 1379。**PM 裁的两条**：三种错不另养分类文案（出厂行没有开关，`plugin-not-toggleable` 在界面上不可达；其余照原话上屏）；`stateError` 时不锁开关（点下去宿主拒写并给出同一份文件的同一句错，比一个点不动的开关多说一句）。

- **`dict-guard.test.ts` 暂缓搬运**：旧仓那道守卫扫全仓找「每条词条有没有人取」，而今天 679 条里只有一小半有消费者（`/` 命令面与 TUI 刚刚落地），搬进来早就是必红的假红。判词：**等工包 E 落地后原样搬**；不许为了让它绿而删词条。那一轮按裁定把没有生产者的词条删了 34 条：`connect.*` 18 / `ws.*` 9 / `download.*` 4 随那三屏一并删（回来时从 `reference/cli/src/i18n/` 原样搬），`notice.startFailed` / `notice.formsReadFailed` / `notice.noticesCatchupFailed` 三条删 —— 新版会话层把失败抛给调用方、不再发通知，那是有意的形状，不是漏搬；`notice.mentionNoWorkspace` 留着，产生处由 E 补。守卫同日收紧：扫生产码时排掉 `*.test.ts(x)`，于是「只被用例当夹具引用」的词条也会报出来。**2026-12-15**：`connect.*` / `ws.*` / `download.*` 那三组随三块屏回来了（`connect.tsx` / `workspace-pick.tsx` / `host-download.tsx` —— 那两条「不给落点」「删」的判词 2026-12-15 一并作废），另加「记住密码」那一问的 6 条与 `download.stage.downloading` 1 条；守卫现在仍然绿。
- **`cmd.agent.unavailable` 删**：它只出现在同文件里 `t("cmd.agent.unavailableReason", …)` 的开头。判词：**被 `cmd.agent.unavailableReason` 取代了**（后者今天有人取）—— 旧的短句被新的长句替掉，不是亏空。
- **守卫的孤儿检查改判边界**（同日）：一条键「被取」的依据是它在生产码里作为**一个完整的键**出现（前后不能还是键名字符），`t("cmd.ws.title")` 里那段 `ws.title` 不再算 `ws.title` 有人取；键名字符按 Unicode 字母算（键即原文，`这条路上看不到这一段了` 整条就是一条键）。上面这两条就是改判后报出来的，改完只剩它们两条。
- **客户端本机的 `warn` 不造通知栏那一层**（同日裁定）：进界面之后一句本机告警直接写 stderr，会在全屏上划过一帧。判词：**不造** —— 把本机 `warn` 转成通知的旧做法建在 `@ai-zen/agents-logger`（`LogSink` / `LogRecord`）与 `log-notices` 上，那两份都判「不搬」，而行为账里也没有对应行；为一句告警再造一层通知是反向的。现在这句照旧写 stderr；哪天真出现「本机告警必须留痕」的用例，再从通知域那头接。
- **`AppConfig` 那一份人可编辑文件的键还没人认领** —— **2026-12-16：认领那半收口了，同一天又换了形状**（`agents` `9b43745f`）：`config.json` 的顶层键现在有认领机制（`app/Rows.ts` 的 `RowEntity` 多一种 `"config"`；第一颗认领方 `plugins/auto-refresh/cells.ts`，那一格是刷新的时机；`Config.patch()` 落盘前逐格问 `checkFile`；读的时候点名未知顶层键；`grep -rn autoRefreshTools packages/sdk/src/config/` 零命中）。**同一天仓主裁了新形状**（`TRD.md` §18「设置」、`prd/14-settings.md`）：`config.json` 改 `settings.json`、一份内置设置对象 + 一张登记表（键 / 类型 / 默认 / 取值集合 / 一句人话）+ 一条通用写口（`settings.get` / `settings.set`），模型 / 端点 / 图片模型搬出配置域进 `Store`。认领那三格（键 / 谁认的 / 写盘前那一判）就是那条登记的雏形；按 §18 实施之后 `Rows` 那张表回到它本来的两种（会话行、定义行）。**下一步不是「再补认领」，是按 §18 分期实施。**
- **客户端那一侧要开一格钟** —— **2026-12-16 收口**（`agents` `35121cd5` / `cli` `5155983`）：那一格钟整条客户端路都收得住 —— `connectHost`（`HostClientOptions.now`，缺省 `Date.now` 是**默认实现**不是兜底）→ `linkHost`（`HostLinkOptions.now`，原样交给两处 `dialOnce`）→ `cli` 的连接口（`OpenHostOptions.now`，两处 `connectHostApi`）。用例台面各发一格：`sdk/test/bed.ts` 的 `bedClock` 与 `cli/src/test-support/clock.ts` 的 `benchClock`（`now` 与 `wait` 绑成一个对象 —— 塞一格不动的钟这种接法在类型上不存在；十五个用例文件里各写一遍的 `until` 收成一处）。缝里剩的：`cli/src/host-status.ts` 的探活不带钟（没有消费者会传，按「不为对称加一格」没做）。
- **设置域三期已收（2026-12-16）**：`TRD.md` §18 与 `prd/14-settings.md` 那一刀分三期落完 —— **第一期**（`agents` `cd4f8a7e` … `d679d93d`、`cli` `ba12048` / `fe5f3fa`）：`app.settings` 域、内置设置对象、登记表、`settings.json`（JSONC、只改一格、未知键点名一次）、坏文件按默认跑并点名，`cli` 那套手写逐格界面与 32 条词条一起删；**第二期**（`agents` `19ccaa75` … `682327e1`、`cli` `051fbca`）：模型 / 端点 / 图片模型进 `Store` 三组、出厂清单留在 `sdk/src/factory/`、列表读口把两份合成一份、`models.*` 十四只、`SettingRow.choices`、12 条 `config.*` 与 `config.get` 退场（核心表 64 条）；**第三期**（`agents` `ef0bb996` … `c3efe995`、`cli` `e9be6b3`）：`config/normalize.ts` 整份删、`bootstrap.ts` 不再播种 / 恢复 / 同步 `config.json`、`Config` 不再读它（`document` / `read()` / `reportUnknownFields()` / `CORE_CONFIG_FIELDS` / `refuseForeign` 退场），空数据根起宿主之后盘上没有 `config.json`。**老数据根 `config.json` 的迁移判为不做**（`prd/01-decisions.md` 1.9 那一行用户决策：迁移或识别旧数据不做；仓主 2026-12-16 选 A）—— 那份文件不读、不迁、不动，代价是里面用户自建的端点 / 模型此后产品看不见。**还剩两笔**：未知格那一半（`models` / `imageModels` 的条目内与定义那一份仍静默，见 `CONFORMANCE.md` §4.3-6 那一行的第五格）、`paths.configFile` 没有读者（下一条）。施工单与裁定记录在 `.ai-zen/pm-reports/phase-plan.md`。
- **`paths.configFile` 今天没有读者**（2026-12-16 第三期收口时判「留着」）：`Config` 不再读 `config.json`（`AppDeps.config` 与 `ConfigFile` 一并退场），仍在取它的只有 `cli` 四份用例台面 —— `src/server-client/host.test.ts:467`、`src/__tests__/e2e.test.ts:107`、`src/session.test.ts:776`、`src/stdio.test.ts:292`，四处都拿 `dirname(pathsFor(dataRoot).configFile)` 当「`v2` 那一层」的简写。**要变成**：那四处改成显式的目录口（那一层由 `host/paths.ts` 的 `pathsFor` 交出来），然后 `Paths.configFile` 这一格删掉。**怎么算做完**：`grep -rn configFile` 在 `packages/sdk/src`、`packages/host/src`、`cli/src` 三处零命中，两仓用例绿。改 `cli` 那四份台面时一起收。

