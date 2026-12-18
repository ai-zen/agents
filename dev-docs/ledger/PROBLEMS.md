# 问题清单：接客户端之前，本仓该认的账

> **2026-12-18：subagent-as-tool 已从项目里摘掉**（`agents` `fd936b1a`、`cli` `51295f7`）—— 本文里点到
> `subagent` / `sub-agents` / 子代理工具 / `subagents` 那一维权限的条目**均已随之作废**，不再逐条回改；
> 委派只剩一条路：`create_session` 开出来的**子会话**（会话行上的 `lineage`）。

这一册只记一件事：**在 `cli` 接上来之前，本仓 SDK 与宿主这一侧「写错了或者少写了」的地方**，一条一行。每条给现象、依据、后果、证据强度，供问责与排期用；不写方案，也不改契约。已经清掉的不留在这里，它们收在末尾的「已结的」那一节（一行一条，写清是哪一笔提交结掉的、现在是什么形状）。

比对的两个基线：

- 旧版：`reference/agents@abd92164`（下文写作 `reference/agents/...`），只读。
- 旧客户端：`reference/cli@1b45505`（下文写作 `reference/cli/...`），只读。
- 本仓：`HEAD` = `13013889`（2026-12-13，`v4.5`）。这一册的行号按这一刻数；`session/` 与 `scripts/` 那一支当天一直在动，符号对得上、行号漂了按名字找。

证据标注：**〔读过〕** = 这一册写的时候逐行读代码核过；**〔转述〕** = 只在别人的记录里读到、这一趟没有复核。

留下的只有一条：这一轮之前的两处过程失误（第一节那一条验证缺口已经由 `13013889` 结掉）。

---

## 一、过程问题

### 1. 这一轮之前的两处走法，收成一条 〔读过〕（原来是上一版的第 16、17 条）

- 原来第 16 条：在核清 SDK 与宿主的线上形状之前先动手改客户端包与 `packages/host` 的出口，顺序反了。第 17 条：只读了 `api/`、`definition/`、`modules/session/procedures.ts` 就下「连接层缺三样」的结论，把消息事实那一整类漏掉。
- 两条今天并成一条的理由：它们是同一个毛病的两次发作 —— 判断下在核清之前 —— 而本册现在只剩这一处能认这一笔（第一节那一整类退化、上一版 `CONTRACT-GAPS` 的数字错，都是它的产物）。
- 现在挡住了它的是什么：这三册差异与问题账的写法本身 —— 每一条依据指到真符号、〔读过〕与〔转述〕分档、数字按符号数而不是按上一份记录转述（14 个变体、71 条过程、附表 15 行都是现数的）。
- 读者该怎么办：复核本册时按同一个口径走（符号 + 〔读过〕）；转述来的结论先用 grep 落一次符号，落不到就别写进账。

### 2. 清残留进程打的是「整类」，不是「我那一台」 〔读过〕

- 当时（2026-12-15，客户端收尾那一次真终端冒烟）：为了让冒烟那份数据根的宿主按刚写下的 `config.json` 重起，在伪终端里敲了 `pkill -f 'cli.js serve'`。那个模式匹配的是**这台机器上所有宿主**：当时在跑的三台里，`/tmp/aiz-smoke-irx9u8e0` 留下，`/tmp/cli-pty-smoke` 与 `/tmp/ai-zen-cli-session-4Enemt/data` 被带走；正在服务当次对话的那一台也在其中（它随后被外层重起，所以表现为「对话中断一次」）。`@ai-zen/socket-pty` 自己的命令里也含 `cli.js serve`，同样被匹配上，只是恰好没受影响。
- 根因：交接文档留的那句「跑尺子前 `pgrep -af "cli[.]js serve"` 收掉残留宿主」只说「收」，没说「收哪一台」。进程名是一个**整类**的标识；「我这一台」的标识只有数据根与 pid。
- 现在挡住它的是什么：没有 —— 这是一条纪律，代码管不着，所以写在这本册子里。
- 读者该怎么办：清残留之前先 `pgrep -af`（或读该数据根的 `v2/run/host.json` 里的 `pid`）看清有几台、各自是哪份数据根，**只杀自己那一台**；需要按命令行匹配时必须带上 `--ai-zen-dir <该数据根>`，并用括号写法（`/tmp/x-sm[o]ke`）避免匹配到执行这条命令的 shell 自己。共用机器上的「顺手全清」等于替别人的会话杀进程。

---

## 已结的（这一轮清掉的）

一行一条：原来是什么、哪一笔提交结掉的、现在是什么形状、符号依据。原来第 10 至 15 条是上一版（`93402952`）结的，本轮只跟着对数；原来第 5 条是本轮期间另一条会话的 `ff306da3` 结的，末尾那一条（本轮新加的）是 `54db98e6` 结的。

- 原来第一节那一条「MCP 一域零自动化测试」：`13013889` 结掉。`packages/sdk/src/plugins/mcp/` 下五个 `*.test.ts` 共 41 条（`McpConfig.test.ts` 13、`McpConnections.test.ts` 6、`mcpTools.test.ts` 8、`procedures.test.ts` 8、`McpTaskBridge.test.ts` 6），共用 `packages/sdk/src/test-support/mcp.ts`（已删）（临时数据根、真 `App`、`pgrep -f` 找子进程并 `SIGKILL`、等一格事实成立）；`packages/sdk/test/fixtures/` 那两台假服务器从此真的被引用，走的是真 `node` 子进程，不 mock 协议层。`pnpm test` 从 3 个文件 7 条变成 8 个文件 48 条。两档钉不住，理由写在那一笔的提交说明里：`v1` 档（要一台真会接任务、回任务句柄的服务器）与 `v2` 档（要协商到现代协议上的连接，再加包里要的 `rawDispatch`）。

- 原来那一条「i18n 只接了通知那一线」（跨线错误句子全是英文）：`565999c0` / `ed0f43c6` / `b1355b67` / `088114eb` / `eba631e3` / `bc8ae0fe` 六笔结掉，`0dc52cb2` 把三套尺子里断言旧英文原话的四处跟上。`new HostError(` 全仓 107 处里 104 处改成中文成品句（余下 2 处本来就是 `t()` 的中文，1 处 `internalError()` 只转述）；`category` / `code` / `details` 三格一个字节没动（AST 与正则两条路各核一遍）。同一条连带的 `交接失败：{reason}` 也顺了：能走到那里的 cause（`HostError`、交接那两个错、模型层与内核的 `AgentError`）现在都交中文句。仍留英文的只有「别人给的原话」（三方库、node、端点正文）与 `process.stderr.write` 那九处进程日志，逐个记在提交里。剩下那批英文 `new Error` 里会经工具结果 / ACP 失败上屏的，`d2f492f1` 也换成了中文成品句（MCP 连接 7 处、MCP 任务桥 2 处、技能派活 5 处、`download_file` 3 处、`filesApi` 2 处、`FileBlobs` 1 处、会话与对等会话 2 处、宿主 ACP 7 处）；仍留英文的三处是只落 stderr 的导入超时、`eventStream.ts` 那个 `Aborted` 哨兵、以及 `handoff/Document.ts` 的 `Handoff cancelled`（判据不是文案），逐处理由在那一笔的提交说明里。

- 原来第 1 条「一条消息上的六类事实全程不上线」：`2c399334` 结掉。`updates.ts:157-160` 的 `user_message` 与 `:188-191` 的 `agent_message` 载荷改回 `borrowedSchema<AgentNS.Message>()`，`:284-291` 的 `_subagent` 同样；`session.history`（`procedures.ts:340-345`）与 `session.open`（`:359-367`）的 `messages` 都是整条。SDK 里那套收窄器（`onlineBlockSchema` / `onlineBlocks` / `OnlineBlock` / `InboxEntryWire` / `imageBlockSchema`）已删，全仓 grep 不到。那一半（谁进库）后来由第 14 条收掉。
- 原来第 2 条「推理没有流式通道」：`2c399334` 结掉。新增变体 `agent_thought_chunk`（`updates.ts:175-179`），发点在 `offDelta`（`:567-588`）—— `delta.reasoning.text` 非空就发一片。
- 原来第 3 条「排队条目没有正文」：`2c399334` 结掉。`inboxEntrySchema`（`updates.ts:68-79`）五格：`messageId` / `createdAt`（毫秒）/ `priority` / `source`（内核三态对象）/ `content`（`messageContentSchema`，一句话或一组段）；换算 `inboxEntriesOf`（`:91-99`）原样搬；`session.inbox` 与 `_inbox` 同一份。
- 原来第 4 条「`session.open` 没有等价读口」：`2c399334` 结掉。`procedures.ts:359-367` 上表，回 `{ session, messages, inbox }`，走 `liveOf`（`:56-58`）不叫醒。
- 原来第 5 条「没有全局事件流，列表页只能轮询」：`ff306da3` 结掉。新增订阅 `session.watch`（`packages/sdk/src/modules/session/procedures.ts:385-389`、`packages/sdk/src/modules/session/watch.ts`）：`sessionWatchFrameSchema` 三片 —— `snapshot`（订阅那一刻整份表，第一片只发一次）、`changed`（整行，与 `session.list` 那一行逐格同形）、`removed`（只带 id）。行的那三个写口收成一处通报（`Sessions.announce`，`packages/sdk/src/modules/session/Sessions.ts:423-450`）。那一段自己的 `_session` 片照旧，两条流并存（`updates.ts:368-372` 那一段写的正是这个分法）。
- 原来第 6 条「七类分类没有映射到 tRPC 码」：`355bb63f` 结掉。`packages/sdk/src/server/trpc.ts:65-73`（已删） 的 `CODE_OF_CATEGORY` 七档齐全，`errorFormatter`（`:105-122`）把 `code` / `data.code` / `data.httpStatus` 三处一起改到分类上；`not-found` 现在落 `NOT_FOUND` / 404，不再落 `INTERNAL_SERVER_ERROR` / 500。
- 原来第 8 条「交接摘要走完整执行体」：`4031abcf` 结掉。`handoff/Document.ts:398-444` 的 `summarize` 改成一次 `model.complete`（`:423`），不再造 `lifetime: "one-shot"` 的执行体，也不再带工具与队列。
- 原来第 9 条「定义表两个读口对同一件事处置不一致」：`4031abcf` 结掉。标识判据收进 `readOne`（`modules/definition/Definitions.ts:325`）一处，「自称 id ≠ 文件名」在 `:356-362` 按坏文件跳过；`load()`（`:111-116`，走 `readDir` → `readOne` @`:297`）与 `refresh()`（`:140-151`，`readOne` @`:144`）因此只有一个答案。
- 原来第 10 条「CHANGELOG 声称了代码明说不做的两件事」：`93402952` 结掉。两处勘误已经写在原位（`packages/sdk/CHANGELOG.md:212-219` 与 `:280-284`），引用的三个符号这一轮复核过还在：`packages/sdk/src/plugins/mcp/McpConnections.ts:14`（「不做 elicitation」）、`:410`（`new Client` 只给一个参数，缺省 `legacy`）、`mcp/McpTaskBridge.ts:50`（握手停在 2025-11-25）。（2026-12-15：第一格已经不是那个事实了 —— 文件搬去了 `plugins/mcp/`，那一行现在写的是「elicitation 接回来了」；`ACCEPTANCE.md` 5.9 记这一笔，CHANGELOG 那一处跟着补了一句 `Restored, 2026-12-15`。后两格仍是事实：握手仍在 2025-11-25。）
- 原来第 11 条「三套尺子没有一条盯着线上帧的形状」：`09ec4248` 结掉。`scripts/vslice.mjs` 第二十二段五条断言（`:3765`、`:3778`、`:3790`、`:3798`、`:3817`）。核过它们盯的是形状不是帧数：22.1 取那条回话的最后一帧、`JSON.parse` 工具参数并逐个比；22.2 判 `role: "tool"`、`tool_call_id` 相同、`status === "completed"`、正文非空；22.3 判 `agent_thought_chunk` ≥ 2 片且拼起来与剧本逐字相等；22.4 判定稿帧 `usage.total_tokens` 等于假端点报的数。脚本此后又加了第二十三段（`session.watch`，`:3851` 起），那四条判据没有因此变松。
- 原来第 13 条「`CONTRACT-GAPS` 自相矛盾、变体数与分节数都错」：`93402952` 改准过一次（当时 13 个变体）；`2c399334` 之后是 **14 个**（`updates.ts:150-404`），这一轮按符号重数并写清分节，两份账一起改。
- 原来第 14 条「附表三行写『没有』而代码里都有」：`93402952` 改成「有」；这一轮按 14 个变体再对一遍 —— `_paused`（`updates.ts:336-341`）、`_inbox`（`:315-319`）、`_session`（`:375-379`）三个变体都在，附表里那三行写的是形状而不是「有没有」。
- 原来第 15 条「另两处」：`93402952` 结掉 —— 第五节已补 `session.continue`（`procedures.ts:311-315`），排队条目那一行的依据换成 `updates.ts:68-79`；这一轮又按内核三态 `source` 与 `content` 重写了一次（形状变了）。
- 这一轮新加的那一条「工具消息从不落库」：`54db98e6` 结掉（同一轮里另一条会话提交的）。判据收进一处 `landsInLedger`（`packages/sdk/src/modules/session/Session.ts:785-789`：`assistant` 与 `tool` / `function` 两类放行），定稿那一拍（`:381-387`）与改判那一拍（`:412-431`）同一个判据；`message-changed` 在库里还没有这一行时也会先插一条。库里因此与旧版同形（旧的 `observer.ts:147`、`:165`、`:185` 三处不分角色都写）。代价认在这里：**这一笔之前关掉过的那几段会话不回填** —— 它们库里本来就缺那几条，再打开仍然没有工具回执，只有此后新写下的才有。
- 原来那一条「Files API 那一半长在代码里，而 `TRD.md §7` 明说不要」：`65ed6493` 结掉。`modules/asset/filesApi.ts` 整份不在；`Assets.uploadMissing` / `putFileId`、`Sessions.bootstrap` 唤醒时那一趟补传、`modules/config/Config.ts` 的 `EndpointCapabilities` / `ConfigEndpoint.capabilities`（含 `readEndpoint` 的读法）与 `modules/config/normalize.ts` 的 `normalizedEndpoints()`、`app/seed.ts` 的 `capabilities?`、`factory/index.ts` 里 deepseek 那一格 `filesApi: true`、`modules/models/resolveModel.ts` 的 `ResolvedModel.endpoint` 逐处删掉。**留的是内存那张 `fileIds` 表与 `Assets.fileIdOf()` 读口（`§7`：两份状态都在素材域的内存里，出网路上零 IO）与 `§4.3` 那两格**（`store.assets.putFile` / `fileIdOf` 与三个实现）与三个族「查到 `fileId` 就发 `file` 块、查不到就内联 base64」那两行（`§7` 要的就是它）；因为**今天没有写入者**，出网实际上总是 base64（不是降级，是没有第二条路），将来谁拿到了 `fileId` 要写两下（内存 + 库）。判据 `packages/sdk/src/modules/asset/upload.test.ts` 三条：盘上留着 `capabilities.filesApi: true` 的老配置 → 唤醒一轮零个 `/files` 请求、请求体里是 base64 的 `image_url`；那多出来的一格读不进运行期，但 `readEndpoint` 会记一行点名它（`5520519b`：未知格丢掉并记一句，键表一处、不是给 `capabilities` 开的特例）。行为账 7.9 那一行改成判词，口径账 §7-5 由「符合」改「部分」。**同日（2026-12-15）按需求恢复并补上写入端**：仓主定「Files API 是明确要做的需求」「上传是在产生 assetId 同时完成的」——`capabilities.filesApi` 那一格与 `modules/asset/filesApi.ts` 一起回来，上传落在 `Assets.put`（产生素材那一步）、拿到 `fileId` 写两行（内存 + `store.assets.putFile`），出网只查表（查到发 `file` 块、查不到内联 base64）、换端点内联、唤醒不补传 —— 判据 `packages/sdk/src/modules/asset/upload.test.ts` 六条，行为账 7.9 那一行改回「落点」，口径账 §7-5 改回「符合」，与 `TRD.md §7` 那句的冲突记在 `CONFORMANCE.md` 第五节之二第 12 条。

---

## 附：本册写作时的现场

- `agents` 仓：开工时 `HEAD` = `4031abcf`，写完时 `HEAD` = `df8adb88`（期间另几条会话提交了五笔：`session.watch`、行通报收口、工具结果落库、交接 `kind` 缺省翻回 `swap`、三处低级错）。行号跟着漂过两轮，本册末尾又逐条核了一遍。
- 三套尺子这一趟跑过一次（在 `4031abcf` 那一刻）：`core-tools.mjs` 68 条全过、`vslice.mjs` 22 段 146 条全过（输出里 146 行 `ok`、0 行 `FAIL`）、`acp-smoke.mjs` 20 条 11 阶全过。此后脚本与 `session/` 又被动过（多出第二十三段 `session.watch`），我没有在一棵正在被改的树上重跑，所以那三个数按 `4031abcf` 读。
- 本册只记录，不改任何代码与契约。
