# 还没做的事

`PLAN.md` 只收两种东西：PRD 里的需求、说得出交付物的专项。这份文件装不下那两样的东西 —— 还没归到需求上的改动、要动手前先讨论一嘴的事。

每条要写清三样：现在是什么行为、要变成什么行为、怎么算做完了。写不全就说明还没想清，别写进来。被做掉、或者变成 `PLAN.md` 的一行之后，从这里删掉，不许长期躺着。

---

## 1.（已收口，别重开）MCP 服务器随工具一起发布技能 — Skills over MCP

**已经做掉的（2026-11-25）**：发现与清单。`McpConnectionManager` 建连时用 SDK 自带的
`SkillsClient`（`@modelcontextprotocol/client/ext/skills`，SEP-2640）问一次 `skills/list` ——
只在服务端声明了那个扩展时才问；条目原样带进 manifest（`uri` / `frontmatter` / 附属文件清单），
`load_mcp` 的清单里就能看到这台服务器有哪些技能、正文在哪个 uri。

**怎么读**：不另加工具 —— 技能正文与附属文件都是 `resources/read`，用现有的
`read_mcp_resource`。

**明确不做的（2026-11-25 用户拍板）**：

1. **不把 MCP 技能并进 `load_skill` 的 id 空间** —— 不考虑。
2. **不做 `load_mcp_skill`** —— 它只省两跳（清单里已经给了每个文件的 uri），而相对路径拼错
   这件事在真机上还没出现过；真出现了再说。
3. **不做 `call_mcp_skill_subagent`** —— 价值是真的（正文很长时隔离上下文），但硬骨头是「只给
   那台服务器的工具」：我们的 MCP 是**一把** `call_mcp_tool` + `server` 参数，不是每台服务器
   一组工具，所以得手工重新实例化一份单 server 的 `call_mcp_tool`（白名单在
   `createCallMcpTool(env, filteredMcps)` 里已经存在），不能拿父的工具实例 filter 一下了事。
   先维持现状：主 agent 读完正文直接用 `call_mcp_tool` 干活。
4. **不做宿主侧的批准与校验**（用户口径：人家有什么就用什么）。SDK 的 `SkillsClient.read()`
   内建校验且失败不给字节，所以我们不走它 —— 直接用 `read_mcp_resource` 读。
   代价记在这里，免得将来当事故查：技能正文是第三方服务器给的，会直接进上下文，没有摘要比对
   也没有人工过目。
5. **不做 `search_tools` 式的工具定义按需加载。** 现在的渐进披露是按组给的（一个 MCP 服务器
   一组、整组一起出现或一起不给），内聚性比「按关键词搜出一把散装工具」好。

## 2.（已收口）MCP Elicitation：调用中途问用户

**做掉了（2026-11-25）**：题整体换成表单（形状照抄 spec 的 `requestedSchema`，作答三态），MCP 那侧接上了：

- 建连声明 `capabilities.elicitation.form`；注册 `elicitation/create` 处理器（`McpConnectionManager`）。
- 「这次调属于哪段会话」那本账在 `scope/plugins/mcp/elicitation.ts`，`call_mcp_tool` 压栈、处理器读栈顶。
- 宿主按会话装 `McpElicitationPlugin`，`ask` 直接落到 `QuestionRegistry` —— 与交接那道题同一张题板。

**已知的两道口子（写在这里，免得当 bug 查）**：

1. **`url` 模式没做**（也没声明）：要「显示域名 + 征得同意 + 打开浏览器」，TUI 没那个交互面。服务器就不该发。
2. **跨会话不过并行**：MCP 客户端按工作目录共享，并行调用时栈顶是最近那一次，没有任何客户端可见的信息能把它们分开（同段会话内的并行不受影响）。

**补上的一轮（2026-11-27）：新版协议的两种问法都通了，并有真服务器可跑**。

- 建连默认做版本谈判（`versionNegotiation: { mode: "auto" }`，`sse` 除外：那一代传输不会谈成新版，
  而 HTTP 上探针不应答算连接超时）。2026-07-28 谈成之后，服务器改用「回 `input_required`、客户端带
  `inputResponses` 重发」的多轮问法。
- 三态各归各的来处：`accept` / `decline` 只来自用户在面板上按 `[同意]` / `[拒绝]`；**没人能答一律
  `cancel`**（一次性 Agent、会话没了、`url` 档我们没声明）。按 spec 的语义 `decline` 是明确的「不」、
  `cancel` 是「没做决定」，自动回的只能是后者。
- 两套问法落同一个函数（`McpConnectionManager` 的 `fulfilElicitation`）：2025 那一档它被当作请求处理器
  直接调；2026 那一档由任务会话的多轮循环接手，经 `McpTaskBridge` 的 `elicit` 参数调回来。
  不能让 SDK 自己履行那几轮 —— `@modelcontextprotocol/ext-tasks` 发 `tools/call` 时带 `allowInputRequired`，
  自动履行因此是关的。
- 测试服务器两台，都用官方 SDK 搭，差别只在入口 —— 入口恰好决定年款：
  `sdk/test/fixtures/official-elicit-server.mjs`（`serveStdio`，谈成 2026-07-28）与
  `sdk/test/fixtures/official-legacy-elicit-server.mjs`（`new McpServer` + `new StdioServerTransport`，
  只服务 2025 那一档）。端到端用例 `packages/sdk/test/e2e-elicitation.test.ts`（`npm run test:e2e`）。
- 没为 `url` 档造端到端用例：官方 SDK 在客户端没声明 url 时根本不发（`Client does not support url
  elicitation`），要造就得手写一台「不按规矩办事」的服务器 —— 那种形状真服务器发不出来，而这条分支
  在单测里已经钉过了（`McpConnectionManager.test.ts`）。
- 一个事实值得记：官方 server SDK **能**服务 2026-07-28 那一档，但只走 `serveStdio`（stdio）与
  `createMcpHandler`（HTTP）两个入口 —— 年款由开场那条消息定，Server 是被这两个入口「标记」之后才
  装上 `server/discover` 处理器的。手写 `new McpServer` + `new StdioServerTransport` 的那套只服务 2025
  那一档：同一句 `server/discover` 它回 Method not found，看着像「不支持新版」，其实只是没走对入口。

## 3. 事件名跟钩子名对齐，并统一成中划线

**现在是什么**：`AgentEvents` 里 30 个事件名是三套写法混着 —— 驼峰的（`messageAdded`）、
带冒号的（`state:idle` / `output:paused`）、以及和钩子叫法打架的（钩子是 `onInnerLoopStart`，
事件却叫 `turnStarted` / `turnFinished`；`turn` 与 `inner loop` 是同一个东西的两个名字）。
`requestSent` 的名字也比事实大：它在 `create()` 之前发，报的是「请求体定稿」，
而 SDK 那层默认还会重试，一次 `requestSent` 底下可能是三次 HTTP 尝试。

**要变成什么**：全部中划线；有钩子对应的事件与钩子同名（去掉 `on`）。

有钩子对应的：

| 现事件名 | 钩子 | 改成 |
|---|---|---|
| `started` | `onStart` | `start` |
| `stopped` | `onStop` | `stop` |
| `killed` | `onKill` | `kill` |
| `aborted` | `onAbort` | `abort` |
| `output:paused` | `onOutputPaused` | `output-paused` |
| `output:resumed` | `onOutputResumed` | `output-resumed` |
| `state:idle` | `onIdle` | `state-idle` |
| `turnStarted` | `onInnerLoopStart` | `inner-loop-start` |
| `turnFinished` | `onInnerLoopEnd` | `inner-loop-end` |
| `toolStarted` | `onToolStart` | `tool-start` |
| `toolFinished` | `onToolEnd` | `tool-end` |
| `subAgentStarted` | `onSubAgentStart` | `sub-agent-start` |
| `subAgentFinished` | `onSubAgentEnd` | `sub-agent-end` |

没有钩子、只做中划线的：`state:working` → `state-working`、`input:paused` / `input:resumed` →
`input-paused` / `input-resumed`、`inboxAdded` / `inboxTaken` / `inboxCleared` → `inbox-added` /
`inbox-taken` / `inbox-cleared`、`messageAdded` / `messageChanged` / `messageRemoved` /
`messageFinished` → `message-added` / `message-changed` / `message-removed` / `message-finished`、
`responseFinished` → `response-finished`、`observerFailed` → `observer-failed`。
`delta` / `denied` / `failed` 本来就是这个形状，不动。

请求那一带拆成两条（2026-11-30 讨论过，`openai@7.5.0` 没有事件口子，只能这样拿事实）：

- `requestSent` → **`request-ready`**：位置不动（`runTurn()` 里、`create()` 之前），带 `body`；
- 新增 **`request-open`**：`create(...).withResponse()` resolve 之后发，带 `status` 与 `requestId`
  —— 对流式请求这就是「服务器已接受、流已打开」。core 那处取值要改成先拿 `{ data, response }`
  再取 `data`；
- 可选的 **`request-failed`**：现在 `create()` 抛错只落到 `failed`（带那条消息），拆出来才分得清
  「请求没发出去」与「跑的途中失败」。
- 中间的重试仍然看不见（SDK 默认 `maxRetries: 2`）—— 要看见只能自定义 `fetch`，那是另一档。

补两条批边界的事件（2026-11-30 决定）：

- 新增 **`outer-loop-start` / `outer-loop-end`**：现在「一批开始」只能拿 `inboxTaken` 顶
  —— 而它在 `landHigh()` 里也发（内循环每跑完一轮工具、批中途取走高优先级条目时各发一次），
  「一次 `inboxTaken` = 一批开始」不成立；「一批结束」则**一个事件都没有**，只能靠下一批的
  `inboxTaken` 反推、或拿 `state-idle` 猜「这是最后一批」。
- 位置与非门钩子同一条口径（钩子在前、事件在后）：`onOuterLoopStart` 跑完发
  `outer-loop-start`，`onOuterLoopEnd` 跑完发 `outer-loop-end`。
- 补完之后三层各说一层：`state-*` 说整轮（在跑 / 闲下来），`outer-loop-*` 说一批，
  `inner-loop-*` 说一次请求，`inner-loop-*` 天然被 `outer-loop-*` 包住。

**明确不补的**：`unknown-tool`（`onUnknownTool` 拒了现在只发 `denied`）。

**怎么算做完了**：

1. `core` 的 `AgentEvents` 只剩中划线名字，`AgentPlugin` 上方那张表加一列「对应事件」；
   补出来的三条（`outer-loop-start` / `outer-loop-end` / `request-open`）都由 core 自己发，
   位置按上面写的口径钉进用例；
2. `sdk` / `host` / `cli` 里所有 `event.type === …` 的判据跟着改（`host` 的 `observer.ts` 最集中），
   镜像与 `legacy-contract` 里如果抄过名字也一起改；
3. 四仓 `tsc -p tsconfig.test.json` 与全量用例绿；
4. 文档同步：`agents/docs/zh|en`（`agent.md` 的事件表）、`cli/docs`，然后 `website` 跑 `docs:sync`；
5. 发版：`core` / `sdk` / `host` / `cli` 各抬一版，`--tag alpha`。

**交付时要提醒的一件事**：桌面端订阅的就是宿主转发过去的这些事件名，改名会让它失配。
按用户口径不碰桌面端，所以这一条要单独告诉用户，由桌面端自己跟。
