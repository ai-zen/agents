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

## 3. 供应商与模型适配

**已经做到的**：

- core 只剩一格契约（`core/Model.ts`）：`ChatParams` / `ChatRequest` / `ModelEvent` /
  `ModelDeclaration`，模板方法 `run` 加三个钩子。五处 wire 知识（`stream` / `stream_options`、
  `tools[].strict`、`modelConfig` 展开、`reasoning_content` 回传、内容段白名单）全部离开 core。
- 扩展点长在协议轴上：`ChatCompletionsModel` 与 `ResponsesModel` 两个族，六个方言子类，模型是
  「方言类的实例 + 一行事实」。OpenAI 系模型走 Responses 面（那里的工具结果能内联图片）。
- 思考档位从参数补丁表变成模型上的事实（`reasoningLevels`），配置里不再有厂商键。

**还差**：

1. ~~字节不变的门禁~~（已跑）。在改造前的提交上开 worktree，同一段会话两边各投影一次：27 条
   模型里 21 条的消息与工具逐字节相同。6 条有差异且都说得清 —— 5 条（`gpt-6-astra` /
   `gpt-6.1-sol` / `gpt-6-luna` / 两条 Luna）换到了 Responses 面（信封、工具形状、`store` 与
   `include` 都变了，`provider_options` 被 `include` 取代）；`deepseek-flash` 少了一个
   `thinking: {type: enabled}`，官方文档写明思考默认开启、默认档位 high，请求等价。
   带图片的那一档：chat 面的工具消息只剩文字、媒体挂到下一条 user 消息；Responses 面内联
   `input_image`。
2. ~~`tokenThresholds` 还在模型上~~（已搬）。它现在是 `AgentDefinition` 上的必填项：
   不写不是一个状态，是当初没人写。老配置里的值由 `ConfigManager.ensureAgentThresholds()`
   在归一之前读一次，按每个 agent 的生效模型算出来写进它的文件（只补缺的）。
3. ~~`view_image` 与内容块读配置里的 `vision`~~（已改）。「图片算不算支持」现在只有一处派生
   （`models/declaration.ts` 的 `declarationOf`），装配模型与工具可用性共读它。模型面板与状态栏
   仍在读 `vision`，那一处要等面板改读 `declaration` 时一起。
4. ~~三条首版不支持的显式化~~（已落）。`models/tools.ts` 一道门：非 function 工具与没有 JSON
   Schema 的 parameters 当场抛；`pause_turn` 落在「认不出的结束原因」那一类里照样抛；
   `previous_response_id` 从不发，`store` 恒为 false，理由写在 `formatBody` 上。用例在
   `models/unsupported.test.ts`。
5. ~~模型行的归属按端点收口~~（已完）。`custom` 标记删掉，判据是 `isCatalogEndpoint(endpointId)`：
   目录端点上的文本模型与图片模型由代码给（宿主四条写入口一律 `invalid_params`），CLI 的模型屏
   只读、菜单里不再出现「新建 / 删除 / 恢复出厂」，副标题直说「这些由内置目录提供」。

6. **`messages` 族现在叫 `anthropic-messages`**（名字说的是协议，不是那一家），已在 Go 网关上
   真端点验过：claude 的 thinking 块带签名（1124–1284 字节）能原样回传，工具往返、两处用量都对。
   还差的是**目录里没有的 Anthropic 兼容端点**（Anthropic 直连、MiniMax 那类只给这种形状的套餐）：
   要另配一把 key 才验得动，验过之前不往目录里加。
