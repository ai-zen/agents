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
| `output:paused` | `onInboxOutputPaused` | `inbox-output-paused` |
| `output:resumed` | `onInboxOutputResumed` | `inbox-output-resumed` |
| `state:idle` | `onIdle` | `idle` |
| `turnStarted` | `onInnerLoopStart` | `inner-loop-start` |
| `turnFinished` | `onInnerLoopEnd` | `inner-loop-end` |
| `toolStarted` | `onToolStart` | `tool-start` |
| `toolFinished` | `onToolEnd` | `tool-end` |
| `subAgentStarted` | `onSubAgentStart` | `sub-agent-start` |
| `subAgentFinished` | `onSubAgentEnd` | `sub-agent-end` |

`state:idle` / `state:working` 也去掉 `state` 前缀，直接叫 **`idle` / `working`**
（2026-11-30 定）：前者正好与 `onIdle` 同名，后者没有钩子但对偶的 `working` 是同一个概念的另一格；
带着 `state-` 前缀反而像是另开了一套命名。

**四道闸门统一带 `inbox` 前缀**（2026-11-30 定）：它们管的是队列那两道开关，`inbox` 说的就是这个。
钩子与事件成对，四道齐全：

| 闸门 | 钩子 | 事件 |
|---|---|---|
| 输出门关上 | `onInboxOutputPaused` | `inbox-output-paused` |
| 输出门打开 | `onInboxOutputResumed` | `inbox-output-resumed` |
| 输入门关上 | `onInboxInputPaused`（新补） | `inbox-input-paused` |
| 输入门打开 | `onInboxInputResumed`（新补） | `inbox-input-resumed` |

补输入那两个钩子是这一轮的**新增行为**，两处要注意：`stop()` / `kill()` 各自 `pauseInput()`，
所以插件在收到 `onStop` / `onKill` 之前会先收到 `onInboxInputPaused`；`resumeInput()` 现在除了
用例没人调，`onInboxInputResumed` 因此暂时只在被人显式打开输入门时出现。

**Agent 上那六个开关方法也加 `inbox`**（2026-11-30 定）：现在 `pauseInput` / `resumeInput` /
`isInputPaused` / `pauseOutput` / `resumeOutput` / `isOutputPaused` 读起来像是「把 agent 暂停了」，
实际动的只是队列那两道开关（`abort()` / `stop()` / `kill()` 才是动 agent 的）。改成
`pauseInboxInput` / `resumeInboxInput` / `isInboxInputPaused` / `pauseInboxOutput` /
`resumeInboxOutput` / `isInboxOutputPaused`，与 `onInboxOutputPaused`、`inbox-output-paused`
同一套词。队列自己的同名方法（`@ai-zen/async-queue` 的 `pauseInput` / `pauseOutput`）不动 ——
那个包是通用队列，它的 `input` / `output` 没有第二层歧义。

没有钩子、只做中划线的：`inboxAdded` / `inboxTaken` / `inboxCleared` → `inbox-added` /
`inbox-taken` / `inbox-cleared`、`messageAdded` / `messageChanged` / `messageRemoved` /
`messageFinished` → `message-added` / `message-changed` / `message-removed` / `message-finished`、
`responseFinished` → `response-finished`、`observerFailed` → `observer-failed`。
`delta` / `denied` / `failed` 本来就是这个形状，不动。

请求那一带拆成两条（2026-11-30 讨论过，`openai@7.5.0` 没有事件口子，只能这样拿事实）：

- `requestSent` → **`request-ready`**：位置不动（`runTurn()` 里、`create()` 之前），带 `body`；
- 新增 **`request-open`**：`create()` **resolve 那一刻**发（响应头到、流对象到手），位置跟
  `Assistant.status = Writing` 那一步并列 —— 上个正式版（core `4.5.5`）的 `open` 事件就是这么判的，
  不必换成 `withResponse()`；载荷带 `message`（哪一轮的 assistant 消息，供 CLI 阶段行用）与
  `status`。要 `requestId` / 响应头明细再换 `withResponse()`（那时取值改成先拿 `{ data, response }`）；
- 可选的 **`request-failed`**：现在 `create()` 抛错只落到 `failed`（带那条消息），拆出来才分得清
  「请求没发出去」与「跑的途中失败」。
- 中间的重试仍然看不见（SDK 默认 `maxRetries: 2`）—— 要看见只能自定义 `fetch`，那是另一档。

补两条批边界的事件（2026-11-30 决定）：

- 新增 **`outer-loop-start` / `outer-loop-end`**：现在「一批开始」只能拿 `inboxTaken` 顶
  —— 而它在 `landHigh()` 里也发（内循环每跑完一轮工具、批中途取走高优先级条目时各发一次），
  「一次 `inboxTaken` = 一批开始」不成立；「一批结束」则**一个事件都没有**，只能靠下一批的
  `inboxTaken` 反推、或拿 `idle` 猜「这是最后一批」。
- 位置与非门钩子同一条口径（钩子在前、事件在后）：`onOuterLoopStart` 跑完发
  `outer-loop-start`，`onOuterLoopEnd` 跑完发 `outer-loop-end`。
- 补完之后三层各说一层：`working` / `idle` 说整轮（在跑 / 闲下来），`outer-loop-*` 说一批，
  `inner-loop-*` 说一次请求，`inner-loop-*` 天然被 `outer-loop-*` 包住。

补 `unknown-tool`（2026-11-30 改主意，理由见下）：

- 它是**钩子有、事件没有**的唯一一处。现在同一条事实两种可观测性：有插件接管时发 `denied`
  （`hook: "onUnknownTool"`），没人接管时只有一条默认文案的 tool 消息 —— 订阅方要自己拿
  `tool_call` 的名字去比工具清单才推得出「模型幻觉了一个工具」。
- 「我们内部没人听」不构成理由：这是公开库，事实该不该说出来与有没有消费者无关。
- 位置：门判定之后、tool 消息定稿之前发，带 `toolCall`；接管与未接管都发（这就是它相对
  `denied` 多出来的那一格：后者只说「门拒了」）。

## 派发收成一个入口（2026-11-30 定）

现在 13 对里只有委派那两对走统一函数（`dispatchSubAgentHook`：钩子 → 放行才改名册 → 发事件），
其余全是手写「一行 `dispatchHook` + 一行 `emit`」：`denied` 在三处各写一遍，顺序 7 处事件先行、
6 处钩子先行，没有任何代码能检查「新加的事件有没有配对、顺序对不对」。

收成**一个**入口（不是两个：能不能拒已经由 `DENIABLE_HOOKS` 那张表表达，不需要再用入口名说一遍），
再加一张「钩子 → 事件」的对应表，与 `DENIABLE_HOOKS` 放在一起：

- `dispatch(hook, ctx, events?)`：非门钩子跑完按 `events` 发；门钩子按表判断，拒了短路并**由这一处**
  统一发 `denied`（`detail` 按钩子取：`onToolStart` / `onUnknownTool` → `{ toolCall }`，
  `onSubAgentStart` → `{ toolCall, subAgent }`，`onInnerLoopStart` → 无），放行再发事件。
- 顺序写死在函数体里：**事实 → 钩子 → 事件**（门类：门放行 → 事件；门拒绝 → `denied`）。
- 顺带修 `toolStarted`：它现在在门之前发，被拒的调用也会拿到「开始/结束」一对。

四个口子按下面取法，动手时如无异议就照此实现：

1. **`void` 还是 `await`**：按 `await`。`start` / `pauseOutput` / `abort` / `resumeOutput` 现在用
   `void` 派发，事件在钩子之后只是名义上的；`void` 保留则这条规则只在「调用顺序」一层成立。
2. **被拒的工具还发不发 `tool-finished`**：被拒只发 `denied`，不发任何 tool 事件（它没跑过）；
   要报「这条 tool 消息定稿了」就另起一条 `tool-settled`，不拿 `tool-finished` 顶。
3. **钩子抛错**：`dispatchHook` 内部发的 `failed` 排在事实事件之后（由入口在 catch 之后补发事件），
   避免「失败」先于「开始」这种读起来颠倒的顺序。
4. **`stop()` / `kill()`**：钩子在一处、事件在 `markDead()` 另一处，跨函数；改成 `markDead` 收一个
   「刚才跑过哪个钩子」的入参，让入口仍然是唯一发事件的地方。

## CLI 侧：阶段行分开「连接中」与「等待首字」（2026-11-30 定，文案沿用现状）

**现在是什么**：两句文案都在（`phase.connecting`「连接中…」、`phase.waitingFirstToken`
「等待首字…」），但只有一句落得到。`innerLoops()` 里 assistant 占位建在请求之前
（建 ctx → `onInnerLoopStart` → `append(assistant)` → `turnStarted` → `runTurn` 才发请求），
于是「还没发出去、正在建连」与「服务端已受理、等第一个 token」共用一个可观测状态，界面一律说
「等待首字…」，两段压成一句。

**要变成什么**：占位在、这一轮还没 open → `phase.connecting`；open 了但一个字都没回来 →
`phase.waitingFirstToken`。**文案不改**：第二句仍叫「等待首字…」，不用「排队中」—— 那个词是
排队区（`InboxArea`）的，指的是「你的消息还没被取走」，同一句在阶段行再说一次会分不清两者。

**怎么落**：

1. `request-open` 的载荷带上 `message`（哪条 assistant 消息的那一轮），与 `delta` 的
   `source.message` 同一口径；
2. `cli/src/session.ts` 记一格「这一轮已 open 的 message id」，`request-open` 写、`idle`
   与新一轮占位时清；
3. `PhaseFacts` 加一格（已 open 的消息 id 集合），`phaseLine()` 用它选句 —— 它仍是纯函数，
   事实从外面递进去；
4. 用例：core 侧钉 `request-open` 的位置（`create()` resolve 之后、`Writing` 置位之后），
   cli 侧钉 `phaseLine()` 的两个分支。

**怎么算做完了**：

1. `core` 的 `AgentEvents` 只剩中划线名字，`AgentPlugin` 上方那张表加一列「对应事件」；
   补出来的四条（`outer-loop-start` / `outer-loop-end` / `request-open` / `unknown-tool`）都由
   core 自己发，位置按上面写的口径钉进用例；
1b. 13 对钩子/事件全部改走 `dispatch(hook, ctx, events?)` 这一个入口，「钩子 → 事件」的顺序与
   `denied` 的填充只剩一处实现；`dispatchSubAgentHook` 并进去；
1c. CLI 阶段行分开「连接中」与「等待首字」（见上），文案不动；
1d. Agent 那六个开关方法改成 `pauseInboxInput` / `resumeInboxInput` / `isInboxInputPaused` /
   `pauseInboxOutput` / `resumeInboxOutput` / `isInboxOutputPaused`；host 的两条 procedure 与
   cli 的包装一起改成 `pauseInboxOutput` / `resumeInboxOutput`（wire 名也改）；
2. `sdk` / `host` / `cli` 里所有 `event.type === …` 的判据跟着改（`host` 的 `observer.ts` 最集中），
   镜像与 `legacy-contract` 里如果抄过名字也一起改；
3. 四仓 `tsc -p tsconfig.test.json` 与全量用例绿；
4. 文档同步：`agents/docs/zh|en`（`agent.md` 的事件表）、`cli/docs`，然后 `website` 跑 `docs:sync`；
5. 发版：`core` / `sdk` / `host` / `cli` 各抬一版，`--tag alpha`。

**宿主与 cli 跟着改**（2026-11-30 定）：`runtime.agent.pauseOutput` / `resumeOutput` 两条
procedure 改成 `pauseInboxOutput` / `resumeInboxOutput`（`host/src/modules/api/agent.ts`），
`cli` 侧的同名包装与 `session/types.ts` 的接口一起改（`session.pauseInboxOutput()` 等）。
理由：这是同一个动作，wire 与 agent 用两个词只会让人多跳一层。输入那两道没有 procedure，
不上 wire。

**交付时要提醒的一件事**：桌面端订阅的就是宿主转发过去的这些事件名，改名会让它失配。
按用户口径不碰桌面端，所以这一条要单独告诉用户，由桌面端自己跟。
