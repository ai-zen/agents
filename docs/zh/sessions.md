# 会话

一个会话是**一个工作区里的一段对话**，也是宿主把一个 agent 装配起来的单位。会话行存在库里，活着的 agent 在内存里；宿主重启之后会话还在，唤醒时按库里的记录重新装配。

## 工作区

工作区（`workspace`）把一个目录绑上一个 id：

```json
{ "id": "…", "cwd": "/home/you/project", "name": "project", "createdAt": 1766300000000 }
```

- `workspace.ensure { cwd, name? }`：`cwd` 会被解成绝对路径，必须是现有目录；这个目录已经有工作区就直接返回那一行，否则新建，`name` 缺省取目录名。
- `workspace.list`、`workspace.rename { workspaceId, name }`、`workspace.remove { workspaceId }`（连它的会话一起删）、`workspace.files { workspaceId, query? }`（给 `@` 补全用的文件清单，返回 `state: "scanning" | "ready"`）。
- `workspace.reload { workspaceId }`：重读配置与助手定义、重扫工具/技能/MCP 来源，返回一份报告 —— 见[能力](capabilities.md)。

## 会话行

| 字段 | 含义 |
|---|---|
| `id` | 会话 id |
| `workspaceId` | 属于哪个工作区 |
| `name` | 显示名；新会话先是一串 ISO 时间 |
| `nameSource` | 名字从哪来：`default`（还是那串时间）/ `auto`（自动起名）/ `user`（`session.rename`）/ `handoff`（换手后的存档会话） |
| `pinned` | 置顶 |
| `agentId` | 用哪份助手定义 |
| `modelId` | 这个会话用的模型 id |
| `thinkingLevel` | 思考档位，可为空 |
| `lineage` | 谁开的它（平级会话）；根会话为 `null` |
| `createdAt` / `updatedAt` | 毫秒时间 |
| `ext` | 扩展格，由插件认领（例如 `handoff` 那一格里的 `autoHandoff` 与两条阈值） |

列表与流里给出的「会话视图」（`sessionView`）在这之外还有 `alive`、`state`（`working` / `pending` / `idle`）、`queued`（队列里几条）、`inputPaused`、`outputPaused`、`handingOff`。`alive: false` 说明库里还有这一行但没有 agent 在跑它。视图的 id 只有 `id` 这一个字段；实时帧上的 `sessionId` 是帧自己的字段（它说这条帧属于哪段会话），与视图无关。

## 开会话

```
session.create { workspaceId, agentId? }  →  { session: <会话行> }
```

`agentId` 不给时取设置里 `defaultAgent` 指的助手定义。`defaultAgent` 为空、或者那个 id 的定义不存在时，会话仍然会建出来，但行上挂一个占位 id，这条会话唤醒时没有提示词、也没有任何权限，日志里会点名这件事。

开会话的那一刻就把模型解析定下来，并把解析到的 `modelId` 写进行里；之后 `session.setModel` 可以改。

另起一段会话可以不经过这条过程：平级会话的 `create_session`（见下）与 ACP 的 `session/new` 都走会话创建，`runtime.agent.runOnce` 则是一次性调用，不落会话行。

## 模型三级解析

| 顺序 | 来源 |
|---|---|
| 1 | 会话行上的 `modelId` |
| 2 | 助手定义的 `modelId` |
| 3 | 设置里的 `defaultModel`（按工作区作用域读） |

三级都取不到就报 `model-missing`，并说清是哪一级缺的。模型必须在目录里存在，而且它所在端点有 `baseUrl`，否则同样报 `model-missing`；模型的 `family` 当前版本不支持时报 `model-family-unsupported`。模型目录本身见[设置](settings.md)。

## 思考档位

`thinkingLevel` 是会话行的字段，取值由内核收：`off`、`minimal`、`low`、`medium`、`high`、`xhigh`、`max`。别的字符串不会被拒，但也不会被用：写一条告警，这次请求按"没有思考档位"发。为空时用模型 `defaultParams.reasoningLevel`（模型自带的默认）。

```
session.setModel { sessionId, modelId?, thinkingLevel? }   // level 是 thinkingLevel 的旧名，也认
```

模型还有自己那份 `reasoningLevels` 清单时（出厂模型多半写了），客户端据它决定给用户显示哪些档位。

## 历史里有什么

一个会话的历史开头在开会话那一刻就定下：

1. 助手定义里的 `messages`（通常一条 `system`），复制一份；
2. 根会话（`lineage` 为 `null`）再追加一条**记忆**消息：读 `<数据根>/v2/memory/memory.md`，作为隐藏的系统消息注入，来源标签「记忆」。文件超过 4096 个字符时只取前 4096 个并说明被截断；文件不存在就是一段"记忆在哪、怎么改"的说明。这条消息同时告诉模型：改动在之后新建的会话里生效，不在当前这段会话。
3. 调用方给了 `systemPrompt` 时，再追加一条隐藏消息。

之后整段历史只在末尾变化 —— 前缀保持不动，服务方那边能持续命中前缀缓存。记忆只在开会话时读一次，不是在每次请求时读；想换记忆就开会话（或交接，交接会把记忆重读一遍）。

助手定义被改之后，宿主会给这个定义名下活着的会话各发一条通知（`definition-reloaded`），按新定义重启它们：正在跑的回合中断、排队的消息保留；**新的提示词只对之后新建的会话生效**，这段会话的提示词不变。重启不打断该会话的更新流：`session.update` 会补一条 `_session` 帧（`alive: true`），新会话的更新继续走同一条流。

## 往会话里说话

```
session.push { sessionId, content, priority?, source?, idempotencyKey? }
          →  { sessionId, messageId }
```

| 入参 | 含义 |
|---|---|
| `content` | 字符串，或者内容块数组（文本与图片） |
| `priority` | `high`（缺省）或 `low` |
| `source` | 不给就是用户本人；给了非空字符串就落成 `{ kind: "system", label: <标签> }` |
| `idempotencyKey` | 1 到 255 个字符；同键同文再投不新增消息、不重新跑，同键换文报冲突 |

`high` 可以在这一批工具刚执行完的间隙就被取走，`low` 等这一批彻底跑完。排队中的条目用 `session.inbox` 看，`session.clearInbox` 清空（返回清掉几条）。`session.push` 要求会话眼下有 agent 在跑（`alive`），否则报 `session-missing`；输入闸关着时报 `input-paused`。

## 状态、闸与终止动作

| 状态 | 意思 |
|---|---|
| `working` | 这一批请求在跑 |
| `pending` | 队列里还有输入没人取 |
| `idle` | 都不欠 |

两道闸：输入闸决定还收不收新投递，输出闸决定还取不取走队列里的消息（`session.gates { sessionId, inputPaused?, outputPaused? }` 开关，回 `{ session }`）。

| 过程 | 做什么 |
|---|---|
| `session.cancel` | 中断在途请求；排队的条目留着；之后接着跑（中断后的历史按 `abortedMessageStrategy` / `abortedToolRoundStrategy` 归一） |
| `session.close` | 掐掉 agent 并把队列作废；行与历史都还在，下次 `session.wake` 接着用 |
| `session.delete` | 删掉会话行、消息与素材，不可恢复 |
| `session.continue` | 让一个 `pending` 的会话接着跑，回 `{ session }` |
| `session.wake` | 唤醒：装配模型、工具与提示词，让 agent 跑起来 |
| `session.resume` | 唤醒并接受一条 `systemPrompt`（走过程时只传 id） |
| `session.rewind { messageId }` | 撤回某条消息之后的部分，返回被撤的内容与条数 |
| `session.cost` | 这个会话名下的消息数与素材数 |
| `session.rename` / `session.pin` / `session.retitle` | 改名 / 置顶 / 重新自动起名 |
| `session.list { workspaceId? }` / `session.open { sessionId }` / `session.history { sessionId, after? }` | 列表（`{ sessions }`）/ 一次拿会话+历史+队列 / 增量取历史 |

自动起名（`session.retitle`，以及首答之后的自动起名）只对 `nameSource` 还是 `default` 的会话出手；它用 `namingModel`（设了就用它，否则用会话自己的模型）发一次非流式请求，要一个不超过 60 字符、6 个词的短名。

## 阈值与防护

两条线都是**绝对 token 数**，量的是最近一条 assistant 消息的 `usage.prompt_tokens`：

| 线 | 出厂值 | 撞上之后 |
|---|---|---|
| 交接线 `handoff` | `400_000` | 空闲时触发交接（先问还是直接换取决于 `autoHandoff`） |
| 防护线 `guard` | `800_000` | 下一次请求被拦下，回一句说明用了多少、线是多少 |

取值的顺序是：**会话上的阈值 > 助手定义里的 `tokenThresholds` > 出厂值**。

- 定义文件写 `tokenThresholds: { handoff: 400000, guard: 800000 }`。装了 `handoff` 与 `guard` 两颗插件时这两格都是必填的数字，而且 `handoff` 要小于 `guard`（否则报 `agent-thresholds-inverted`；缺数字报 `agent-thresholds-missing`）。
- 单个会话可以覆盖：`session.updateThresholds { sessionId, handoffThreshold, guardThreshold }`，传 `null` 表示这一格回到定义/出厂值。没有任何一格定义防护线时，防护不启用。
- `session.gates` 之类的过程不影响这两条线；它们只在回合边界判。

## 自动交接

`ext.handoff.autoHandoff` 是会话上的开关：根会话缺省 `false`（开会话时），由另一段会话开出来的会话缺省 `true`。

- 空闲时量出用量**超过**交接线、且没有到防护线（到了防护线不自动交接，那是一个拦截）：开关开着就直接发起一次自交接（`mode: "self"`, `kind: "swap"`）；关着就在会话上挂一张表问用户（自交接 / 独立交接 / 不交接 三选一，`blocking: false`）；选过「不交接」的会话之后不再问。
- 开关用 `session.updateAutoHandoff { sessionId, autoHandoff }` 改。

## 交接

```
handoff.start { sessionId, mode?, kind? }  // mode: self（缺省）| summary；kind: swap（缺省）| document
handoff.status { sessionId }  →  { handingOff }
handoff.cancel { sessionId }  →  { cancelled }
```

| 档 | 做什么 |
|---|---|
| `kind: "document"` | 只写出一份交接文档，会话的记忆与历史不动 |
| `kind: "swap"`（缺省） | 写完再换手：除预设那几条之外的历史挪进一段新的存档会话，本会话接着做 |

| 执行者 | 是什么 |
|---|---|
| `mode: "self"`（缺省） | 该会话自己的 agent 停手之后接着写文档，能用工具核实磁盘上的真实状态；这一轮里只放行"写那一份文档"的写动作，别的写工具（`write` / `edit` / `batch_edit`）会被挡住并被告知原因 |
| `mode: "summary"` | 另起一次调用，把序列化后的历史喂进去写出文档；不碰这一会话的工具 |

发起交接要求会话当前不在跑、队列为空；`self` 还要求输出闸是开的，否则报 `handoff-busy` / `handoff-output-paused`。

交接文档落在项目下的 `<cwd>/.ai-zen/handoffs/<YYYYMMDD-HHMMSS>.md`，小于 400 字节算没写出来（`MIN_HANDOFF_BYTES`）。文档结构取自技能目录里 id 为 `handoff` 的那个技能；找不到就用内置的九节兜底模板。

换手（`swap`）之后：

- 你说话这段会话还是原来那段会话（同一个 `id`），手里只剩预设那几条、一条指向文档路径的隐藏断点消息、**一份重读的记忆**，以及一条高优先级的嘱咐（来源标签 `handoff-resume`）叫它先读文档再接着做；
- 挪走的历史落在一段新的**存档会话**里：同工作区、同模型、同 `lineage`，`nameSource` 是 `handoff`，`autoHandoff` 关着，不再接新消息；
- 前面那几条预设消息原样不动，记忆按同一份文件重读 —— 文件没变就是一字不差，前缀缓存仍然命中。

失败、取消都会发通知（`handoff-failed` / `handoff-cancelled` / `handoff-document`），`handoff.cancel` 退出交接状态、历史不动。写文档那段会话会把输出闸关上，收尾（成功、失败或取消）再打开；只有你把这一轮掐停（`session.cancel` / `agent.abort()`，那不算取消交接，按 `handoff-failed` 报）时闸留在关闭，等显式继续。

## 两条实时流

| 流 | 入参 | 你能拿到什么 |
|---|---|---|
| `session.update` | `{ sessionId }` | 会话里正在发生的事：帧形如 `{ sessionId, update }` |
| `session.watch` | 无入参（`z.void()`；客户端 `subscribe(undefined, …)`） | 所有会话的视图变化：`snapshot`（先来一片全量）→ `changed` → `removed` |

`session.watch` 的第一片是 `{ kind: "snapshot", sessions: [...] }`，之后每次变一条 `{ kind: "changed", session }`，删掉一条 `{ kind: "removed", sessionId }`。

`session.update` 的 `update.sessionUpdate` 取值：

| 取值 | 带什么 |
|---|---|
| `user_message` | 一条用户消息轧进来 |
| `agent_message_chunk` / `agent_thought_chunk` | 正文 / 思考的增量文本片 |
| `agent_message` | 一条定型后的消息（带 `usage`） |
| `state_update` | `running` / `pending` / `idle`，`idle` 时可带 `stopReason`（`end_turn`、`max_tokens`、`max_turn_requests`、`refusal`、`cancelled`、`error`）与 `error` |
| `_message_removed` | 某条消息被撤（带 `removed` 条数） |
| `_notice` | 一条会话通知 |
| `_handoff` | 交接状态变了 |
| `_request_open` | 一条请求开着（带 `messageId`） |
| `_inbox` | 队列快照变了 |
| `_paused` | 输入闸或输出闸开关 |
| `_session` | 会话行/视图变了（可为 `null`） |
| `_form` | 这个会话上挂着的表变了 |

订阅断开不影响会话：历史都在宿主侧，重连之后用 `session.open` 或 `session.history` 看。

## 平级会话

一段会话可以开另一段会话并行干活，也可以给已有的会话递话。四把工具由 `peer-sessions` 插件给出：

| 工具 | 做什么 |
|---|---|
| `create_session` | 开一段新会话并投一句进去：`prompt`、`agentId`、`modelId`、`label` |
| `post_message` | 往一段已有会话投一句话 |
| `read_session_status` | 看它现在的状态与它最近说了什么的一句话（截断到 300 字符） |
| `wake_session` | 把一段闲着的会话叫起来，可顺带投一句 |

规则与它会看见的行为：

- 新会话带上 `lineage`（谁开的它），开它的那段会话是它的"主人"。**它的回答自动回投给主人**，主人不用轮询；往不是自己开的会话递话则相反的 —— 回答去它的主人那里，递话的人想知道说了什么只能 `read_session_status` 一次，而不是等。
- 开会话不等待：`create_session` 在会话建好时就返回（`sessionId` 与 `label`）；开会话不限层级，递话也不限（任何会话可以投给任何会话）。
- 解析不出模型（会话没指定、定义没绑、也没有 `defaultModel`）时 `create_session` 回 `model_unresolved`，`wake_session` 同；递给一段已经没有 agent 或已删掉的会话时 `post_message` 回 `dead` / `gone` / `paused`。
- 子会话的 `lineage` 不为 `null`，所以它开会话时不注入那条记忆消息。
- 一次性调用（`runtime.agent.runOnce`）没有会话，这四把工具与 `async_exec` / `async_timeout` 都不给它。
