# 会话

一个会话是**某个工作区内的一段对话**，也是宿主装配与运行一个 Agent 的单位。会话记录保存在数据库中，运行中的 Agent 位于内存；宿主重启后会话仍然存在，唤醒时会按数据库中的记录重新装配。

本页说明会话的创建、消息投递、状态控制、实时流与平级会话；模型、记忆与交接请参阅[上下文与模型](context.md)与[阈值与交接](handoff.md)。

## 工作区

工作区（`workspace`）将一个目录绑定到一个 id：

```json
{ "id": "…", "cwd": "/home/you/project", "name": "project", "createdAt": 1766300000000 }
```

| 操作 | 说明 |
|---|---|
| `workspace.ensure { cwd, name? }` | `cwd` 会解析为绝对路径，必须是已存在的目录；该目录已有工作区时直接返回该记录，否则新建，`name` 默认取目录名 |
| `workspace.list` / `workspace.rename { workspaceId, name }` | 列出工作区 / 重命名工作区 |
| `workspace.remove { workspaceId }` | 删除工作区，同时删除其下的会话 |
| `workspace.files { workspaceId, query? }` | 供 `@` 补全使用的文件清单，返回 `state: "scanning" | "ready"` |
| `workspace.reload { workspaceId }` | 重新读取配置与助手定义，重新扫描工具、技能与 MCP 来源，并返回报告（见[能力](../capabilities/index.md)） |

## 会话记录

| 字段 | 含义 |
|---|---|
| `id` | 会话 id |
| `workspaceId` | 所属工作区 |
| `name` | 显示名称；新会话初始为 ISO 时间字符串 |
| `nameSource` | 名称来源：`default`（初始时间字符串）、`auto`（自动命名）、`user`（`session.rename`）、`handoff`（交接产生的存档会话） |
| `pinned` | 是否置顶 |
| `agentId` | 使用的助手定义 |
| `modelId` | 该会话使用的模型 id |
| `thinkingLevel` | 思考档位，可为空 |
| `lineage` | 创建该会话的上级会话（平级会话场景）；根会话为 `null` |
| `createdAt` / `updatedAt` | 毫秒时间戳 |
| `ext` | 扩展字段，由插件认领（例如 `handoff` 字段下的 `autoHandoff` 与两项阈值） |

会话列表与实时流中提供的「会话视图」（`sessionView`）还会包含 `alive`、`state`（`working` / `pending` / `idle`）、`queued`（队列中的消息数量）、`inputPaused`、`outputPaused`、`handingOff`。`alive: false` 表示数据库中仍有该记录，但当前没有 Agent 在运行它。视图中的 id 字段只有 `id`；实时帧上的 `sessionId` 是帧自身的字段（表示该帧属于哪个会话），与会话视图无关。

## 创建会话

```
session.create { workspaceId, agentId? }  →  { session: <会话记录> }
```

未指定 `agentId` 时，使用设置中 `defaultAgent` 指向的助手定义。若 `defaultAgent` 为空，或对应 id 的定义不存在，会话仍会创建，但记录上会挂载一个占位 id；该会话唤醒时没有系统提示词，也没有任何权限，日志中会记录该情况。

会话创建时即完成模型解析，并将解析得到的 `modelId` 写入记录；之后可通过 `session.setModel` 修改（见[上下文与模型](context.md)）。

除上述过程外，平级会话的 `create_session`（见下文）与 ACP 的 `session/new` 也走会话创建流程；`runtime.agent.runOnce` 属于一次性调用，不创建会话记录。

## 发送消息

```
session.push { sessionId, content, priority?, source?, idempotencyKey? }
          →  { sessionId, messageId }
```

| 参数 | 说明 |
|---|---|
| `content` | 字符串，或内容块数组（文本与图片） |
| `priority` | `high`（默认）或 `low` |
| `source` | 未指定时视为用户本人；指定非空字符串时记录为 `{ kind: "system", label: <标签> }` |
| `idempotencyKey` | 1 到 255 个字符；同键同文重复投递不会新增消息，也不会重新执行；同键不同文会报冲突 |

`high` 优先级消息可在当前批次工具刚执行完成的间隙被取用，`low` 则需等待当前批次全部完成。排队中的条目可通过 `session.inbox` 查看，通过 `session.clearInbox` 清空（返回清除的条数）。`session.push` 要求该会话当前有运行中的 Agent（`alive`），否则返回 `session-missing`；输入闸关闭时返回 `input-paused`。

## 状态、闸与终止操作

| 状态 | 含义 |
|---|---|
| `working` | 当前批次请求正在执行 |
| `pending` | 队列中仍有待取用的输入 |
| `idle` | 无待处理内容 |

系统提供输入闸与输出闸：输入闸决定是否接收新的投递，输出闸决定是否从队列取用消息。可通过 `session.gates { sessionId, inputPaused?, outputPaused? }` 开关，返回 `{ session }`。

| 操作 | 作用 |
|---|---|
| `session.cancel` | 中断在途请求；队列中的条目保留，之后可继续执行（中断后的历史按 `abortedMessageStrategy` / `abortedToolRoundStrategy` 归一） |
| `session.close` | 终止 Agent 并使队列失效；会话记录与历史均保留，可通过 `session.wake` 继续使用 |
| `session.delete` | 删除会话记录、消息与素材，不可恢复 |
| `session.continue` | 让处于 `pending` 状态的会话继续执行，返回 `{ session }` |
| `session.wake` | 唤醒会话：装配模型、工具与提示词，启动 Agent |
| `session.resume` | 唤醒并接受一条 `systemPrompt`（通过过程调用时只传 id） |
| `session.rewind { messageId }` | 撤回指定消息之后的部分，返回被撤回的内容与条数 |
| `session.cost` | 该会话名下的消息数量与素材数量 |
| `session.rename` / `session.pin` / `session.retitle` | 重命名 / 置顶 / 重新自动命名 |
| `session.list { workspaceId? }` / `session.open { sessionId }` / `session.history { sessionId, after? }` | 列表（`{ sessions }`）/ 一次获取会话、历史与队列 / 增量获取历史 |

自动命名（`session.retitle` 以及首次回答后的自动命名）仅对 `nameSource` 仍为 `default` 的会话生效；它使用 `namingModel`（若已设置）或会话自身的模型发送一次非流式请求，要求返回不超过 60 个字符、6 个词的简短名称。

## 实时流

| 流 | 参数 | 返回内容 |
|---|---|---|
| `session.update` | `{ sessionId }` | 该会话正在发生的事件：帧格式为 `{ sessionId, update }` |
| `session.watch` | 无参数（`z.void()`；客户端调用 `subscribe(undefined, …)`） | 所有会话的视图变化：`snapshot`（首次全量）→ `changed` → `removed` |

`session.watch` 的首帧为 `{ kind: "snapshot", sessions: [...] }`，此后每次变化发送一条 `{ kind: "changed", session }`，删除时发送 `{ kind: "removed", sessionId }`。

`session.update` 中 `update.sessionUpdate` 的取值：

| 取值 | 内容 |
|---|---|
| `user_message` | 新的用户消息 |
| `agent_message_chunk` / `agent_thought_chunk` | 正文 / 思考的增量文本片段 |
| `agent_message` | 已定型的消息（含 `usage`） |
| `state_update` | `running` / `pending` / `idle`；`idle` 时可带 `stopReason`（`end_turn`、`max_tokens`、`max_turn_requests`、`refusal`、`cancelled`、`error`）与 `error` |
| `_message_removed` | 消息被撤回（附带 `removed` 条数） |
| `_notice` | 会话通知 |
| `_handoff` | 交接状态变化 |
| `_request_open` | 有请求正在进行（附带 `messageId`） |
| `_inbox` | 队列快照变化 |
| `_paused` | 输入闸或输出闸开关 |
| `_session` | 会话记录或视图变化（可为 `null`） |
| `_form` | 该会话上挂载的表单变化 |

订阅断开不会影响会话：历史保存在宿主一侧，重新连接后可通过 `session.open` 或 `session.history` 查看。

## 平级会话

一个会话可以创建另一个会话并行执行任务，也可以向已有会话发送消息。相关工具由 `peer-sessions` 插件提供：

| 工具 | 作用 |
|---|---|
| `create_session` | 创建新会话并投递一条消息：`prompt`、`agentId`、`modelId`、`label` |
| `post_message` | 向已有会话发送一条消息 |
| `read_session_status` | 查看会话当前状态及其最近一次回复的摘要（截断到 300 字符） |
| `wake_session` | 唤醒空闲会话，可同时投递一条消息 |

规则与行为：

- 新会话会带上 `lineage`（创建它的会话），创建者为「主人」。**新会话的回答会自动回投给主人**，主人无需轮询；向非自己创建的会话发送消息时，回答仍回到该会话的主人，发送方如需了解结果，可通过 `read_session_status` 查询一次，而非等待回投。
- 创建会话不等待：`create_session` 在会话创建完成时即返回（`sessionId` 与 `label`）；创建与发送消息均不限层级（任何会话都可以向任何会话发送消息）。
- 无法解析模型（会话未指定、定义未绑定且无 `defaultModel`）时，`create_session` 返回 `model_unresolved`，`wake_session` 相同；向没有 Agent 或已删除的会话发送消息时，`post_message` 返回 `dead` / `gone` / `paused`。
- 子会话的 `lineage` 不为 `null`，因此创建会话时不会注入记忆消息。
- 一次性调用（`runtime.agent.runOnce`）没有会话，不提供上述工具，也不提供 `async_exec` / `async_timeout`。
