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
5. ~~模型行的归属收口~~（已完，但两条清单不是一套）。文本模型的判据是
   `isCatalogEndpoint(endpointId)` —— 目录端点上的那条由代码给（宿主四条写入口一律 `invalid_params`）。
   **图片模型另算**：它身上没有「代码才知道的事实」，所以归属记在行上（`ImageModelDefinition.custom`）：
   没接管的那条随每次加载换成代码那份（发版能改进它），写一笔就置 `custom: true` 归用户，
   `imageModels.reset` 交还托管，出厂托管的那条不许删。CLI 侧：文本模型在目录端点上整屏只读、
   不给「新建 / 删除 / 恢复出厂」；图片模型列表永远给「新建」，详情给出厂那几条「恢复出厂」、
   只给已接管的那几条「删除」。

6. **`messages` 族现在叫 `anthropic-messages`**（名字说的是协议，不是那一家），已在 Go 网关上
   真端点验过：claude 的 thinking 块带签名（1124–1284 字节）能原样回传，工具往返、两处用量都对。
   还差的是**目录里没有的 Anthropic 兼容端点**（Anthropic 直连、MiniMax 那类只给这种形状的套餐）：
   要另配一把 key 才验得动，验过之前不往目录里加。

## 4.（功能）宿主侧用命令行向具名会话投递消息

**现在**：投递只有一条路 —— `agent.send` 这个 tRPC procedure，由客户端发起。宿主进程没有对外的
命令行入口，定时任务、部署脚本、别的系统里的钩子都没法往一段常驻会话里塞一句话。

**要变成**：宿主提供一条命令（形如 `agents-host send --session <id|name> --priority high
--source cron -- "该看日志了"`），投进去的是一条完整的 `InboxEntry`（正文 + 优先级 + 来源标签 +
`messageId`）。名字要能认会话名而不只是 id（定时任务里写 id 不现实），同名的多个会话必须报错而
不是挑一个。投不进去的三种情形 —— 会话不在、会话在但没有活 Agent、输入开关关着 —— 各回一条
可读的错，不静默成功。

**怎么算做完**：用一条真命令往一段跑着的会话投一句，agent 真的取走并答了；三种失败各有一条错；
有一个端到端用例（真起宿主 + 真命令行 + 假模型）。**边界**：这条路不开新协议，只是把
`agent.send` 那一格接到命令行上；投递之后的取走时机仍然由队列与两道开关决定。

## 5.（功能）中转服务器：宿主主动连出，对外提供独立 wss

**现在**：宿主只在本机 `127.0.0.1` 上开 WebSocket，CLI 只能直连它；跨机器、跨网络没有路。

**要变成**：宿主可以作为一个客户端，主动连到一个中转服务器的 wss 上；中转对外提供一个独立的
wss url 给 CLI；三者之间要先定清：谁认谁（宿主的身份凭证、中转怎么区分多个宿主）、路由键（同一
段会话只有一个宿主）、消息方向（是否双向透传，还是只转发 tRPC 那一条流）、断线重连与会话恢复、
以及中转侧要不要落任何东西。

**怎么算做完**：先出一份协调设计（上面五格各定一条，含部署与密钥怎么给），按它实现，并跑通
「CLI → 中转 → 宿主」一轮真实对话与一次断线重连。**边界**：那是新的部署形态，不是把本机那一条
换成远程；本机直连必须照旧能用。

## 6.（调研）要不要对齐 ACP

**现在**：我们是一套超集方言（族 + 方言、族给信封方言改形状），ACP 是它的子集。

**要变成**：一份结论 —— 对齐（做 ACP 兼容层 / 双协议并存）还是不对齐（只在文档里写清差异），
连同代价。

**怎么算做完**：读一遍 ACP 规范，列一张差异表（工具调用、流式增量、审批/表单、会话与记忆、
错误形状、能力协商），对每一格说清「我们现在长什么样、ACP 要求什么、对齐要改哪一层」，最后给出
建议与最小工作量估算。**这一条不写实现代码。**

## 7.（功能）用户级记忆

**现在**：记忆就是会话历史，一段会话结束，里面学到的东西留不下来。

**要变成**：`~/.ai-zen/` 下一个记忆目录，主文件是 md，**上限 4096 字符**，里面可以写别的 md 的
路径（引用子文件）。新会话开始时把它注入 —— 注入成一条用户消息，还是只给路径 + 一句说明，由设计
定；无论哪种，都要写清「这个文件你随时可以改、可以创建并引用更多子文件」，且改动**下一次**新会话
才生效。是否分用户级（`~/.ai-zen/`）与项目级（项目目录下）两层，也在设计里定。

**怎么算做完**：先出一份设计（注入方式、字符上限怎么卡、超了怎么办、用户级/项目级要不要分），
再实现，并用两段真实会话验证「上一段写进去的记忆，下一段读得到」。**边界**：不从会话历史里自动
蒸馏记忆 —— agent 自己写文件，我们不猜哪些该记。

## 8.（调研）支持 `mcp__server__method` 这种别名调用

**现在**：MCP 只有一把 `call_mcp_tool`，模型要写 `{"server": …, "tool": …, "arguments": …}`；
工具定义清单里没有每台服务器的方法。

**要变成**：模型直接调 `mcp__<server>__<method>` 也落地。**工具定义一个字都不改** —— 清单里
仍然没有这些名字，只是系统对这类「未定义」的调用给出响应，而不是必须走 `call_mcp_tool`。

**怎么算做完**：一份结论 + 一个最小实现。要回答：在哪一层拦（`unknown-tool` 钩子、`onToolStart`
之后、还是工具表里加一层虚拟解析）、参数怎么校验（那份 JSON Schema 从 MCP 清单里现取）、
server 或 method 认不出来时回给模型什么（不能与「工具不存在」混成一句）、以及与 `call_mcp_tool`
的权限判据是否共用一套。用例里要有「工具定义清单逐字节不变」的断言。

## 9.（调研）用户级 / 项目级插件

**现在**：插件只有宿主装配时那一套 `AgentPlugin`（`onToolStart` / `onOuterLoopStart` 那些钩子）；
MCP 服务器有用户级 / 工作区级两层作用域，插件没有这条路。

**要变成**：一份分层设计 —— agent 插件 / scope 插件 / TUI 插件各自能做什么、在哪里加载、
信任边界在哪。举个具体的例子定边界：用户想「agent 闲下来时给我打个电话」，这属于哪一层、
拿不拿得到会话内容、失败了谁接住。

**怎么算做完**：一份对照表（三层各自的能力、触发时机、错误隔离、权限与来源），加一条「最小可用
路径」的建议（先开哪一层、用什么形状装插件、怎么装、怎么坏）。**这一条不写实现代码。**

## 10.（功能，优先级最高）会话出错时转储一份实时 messages JSON

**现在**：一段会话出错（模型返回 5xx / 半截流断 / 工具抛错 / 解码失败）之后，能查的就三样：
内核那条 `failed` 事实（`error` 落在那条消息上）、宿主日志里的一行、CLI 通知栏的一句提示。
出错那一刻真正有用的东西一件都留不下来 —— **发出去的那次请求长什么样**（messages 全量、工具
清单、参数）、失败那条消息现场是什么状态（`pending` / `writing` / 半截正文 / 已收的 usage），
事后都只能靠猜。库里的那份也不等于现场：它按事实异步落库，出错时最后几条可能还没写进去，
而模型真正收到的内容是组装后（`omit` / `hidden` / 附件换成内容段）的那一份。

**要变成**：出错时把**现场**写成一份能独立分析的 JSON 落到磁盘（不是库、不是日志一行）：会话 id、
AgentDefinition id、模型与参数、请求的 messages（按真正发出去的样子）、失败消息的 id / 状态 /
半截正文 / usage、触发它的工具调用（名字、参数、结果或错误）、以及错误的 `code` / `message` /
stack。位置与命名要能被一句话指出来（例如 `<数据根>/logs/crash/<会话>-<时间戳>.json`），
CLI 那句提示顺手把路径带上 —— 同一类做法本仓已有先例（`outputGuard` 把超限的工具输出落盘）。

要一并定清的几件事：谁写（core / sdk 运行时 / 宿主）、什么时候判「出错」（`failed` 事实、
`request-open` 之后没成功、工具段）、写多少（`hidden` / `omit` / reasoning / 密钥与路径要不要脱敏）、
保留策略（留几份、多大、要不要压）、以及**转储自己失败时怎么办**（不许因此把会话带崩，
也不许静默 —— 至少日志里要有一句）。

**怎么算做完**：三种错（端点 5xx、流半截断、工具抛错）各真跑一次，磁盘上各出现一份 JSON，用它
复盘能直接看到发出去的请求与失败现场；连错十次不撑爆磁盘（保留策略生效）；转储目录不可写时会话
照旧跑完、日志里有一句；用例覆盖「这份 JSON 里的 messages 与那次请求发出的 messages 逐字段相同」。

## 11.（待办，优先级一般）删掉能用系统命令代替的那部分工具

**现在**：内置工具 21 个，其中一批与一条 `exec` 加系统命令一一对应：`ls`、`glob`、`find_text`、
`exist`、`cwd`、`mkdir`、`rm`、`copy`、`rename`、`sleep`、`inspect_file`（`download_file` 对
`curl` 同理）。它们各自带一份 JSON Schema 进每一次请求（工具清单是每次都发的），也各自带一份
权限判据与用例；模型还得在「用 `exec`」与「用专用工具」之间选一次。

**要变成**：工具面收窄到只有「系统命令做不到、或者做了会丢东西」的那些。留下的三类要有明确
理由：① 需要结构化入参 / 出参的（`edit` / `batch_edit` —— heredoc 的引号与转义是真实故障源）；
② 需要权限与审计判据的（`exec` / `spawn` / `async_exec`）；③ 系统命令根本没有的（`view_image`
的多模态、`generate_image`）。候选删除清单逐条定，不许「全都删掉换 `exec`」：`read` 的行号 /
区间 / 大文件守卫不是 `sed` 能替的，`rm` 的路径守卫也不是 `rm -rf` 能替的。

**怎么算做完**：一份清单（删哪个、为什么、权限判据去哪、对应用例怎么改），按它删完，工具定义
清单只剩留下的那些；用同一批任务（列目录、找文件、搜文本、建目录、改文件）在删前删后各跑一遍，
比 token 用量与成功率，掉下来的部分写清原因；`PermissionEvaluator` 与文档里的工具名一起改到
没有一处指向已删工具。
