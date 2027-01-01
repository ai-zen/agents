# 会话插件（session）

`session` 插件提供 `app.sessions`：会话记录的读写、运行中会话的装配与启停、消息投递与队列、实时流以及一次性调用（`runOnce`），并挂出 `session.*` 路由表。它预装于 `App`；会话的创建、投递、状态与实时流的语义见[会话](../../host/guide/sessions.md)，本页说明插件提供的内容、数据与依赖。

## 提供内容

| 项 | 内容 |
|---|---|
| 导出 | 包根导出 `SessionPlugin`、`Sessions`、`Session`、`sessionRoutes`、`sessionRowSchema`、`sessionViewSchema`、`sessionWireRowSchema`、`sessionWireRowOf`、`sessionToolsSchema`、`TOOLS_CHANGED_SOURCE_LABEL`、`sessionWatch`、`sessionWatchFrameSchema`、`sessionUpdateSchema`、`sessionUpdateFrameSchema`、`inboxEntrySchema`、`messageContentSchema`、`titleOutcomeSchema`、`lastPromptTokens`、`EXCERPT_CHARS`、`lastAssistantAnswer`、`lastAssistantExcerpt`、`CREATE_SESSION_TOOL`、`POST_MESSAGE_TOOL`、`READ_SESSION_STATUS_TOOL`、`WAKE_SESSION_TOOL`，以及类型 `SessionRow`、`SessionView`、`SessionWireRow`、`SessionNameSource`、`SessionTools`、`SessionUpdate`、`SessionUpdateFrame`、`StopReason`、`TitleOutcome`、`RowChange`；插件目录内另导出类型 `SessionsDeps`、`SessionDeps`、`SessionWatchFrame` |
| 插件 id | `session` |
| 服务字段 | `app.sessions`（`Sessions`） |
| 路由 | `session.create`、`session.rename`、`session.pin`、`session.setModel`、`session.retitle`、`session.rewind`、`session.cost`、`session.delete`、`session.wake`、`session.resume`、`session.list`、`session.push`、`session.inbox`、`session.clearInbox`、`session.cancel`、`session.continue`、`session.gates`、`session.close`、`session.attend`、`session.gc`、`session.history`、`session.context`、`session.open`、`session.update`、`session.watch`、`session.runOnce`（`sessionRoutes`） |
| 库表 | `sessions`、`session_tools`、`session_messages`（另建 FTS5 索引 `session_messages_fts`）、`session_inbox` |
| 事件 | `session.created`、`session.changed`、`session.removed`、`session.agentCreated`、`session.agentRemoved`、`session.agentState`、`session.agentPaused`、`session.agentFailed`、`session.messageCreated`、`session.messageChanged`、`session.messageDelta`、`session.messageRemoved`、`session.inboxChanged`、`session.requestBlocked` |
| 设置项 | 不登记字段；读取 `default_agent`、`default_model`、`naming_model`、`auto_title`、`aborted_strategy` |

`install` 创建 `Sessions` 实例、挂到 `app.sessions`，并把 `sessionRoutes` 加入 `app.routes`。一次性调用的路由 `session.runOnce` 与服务方法 `app.sessions.runOnce` 都在本插件。

会话行可选带两个字段：`handoff_from`（指向上一次换手留下的存档会话 id；存档行则指向更早一代存档）与 `archived_at`（仅存档行有，值即换手时刻）。两者在旧行上缺省为 `undefined`，`Sessions.patch` 接受这两个字段，变化计入 `session.changed`。

会话视图的 `attended` 是内存状态：是否有人值守，不写入会话行，见[值守](../../host/guide/sessions.md#值守)。

## 过程

| 过程 | 入参 | 返回 |
|---|---|---|
| `session.create` | `{ workspace_id, agent_id? }` | `{ session }`（会话视图） |
| `session.rename` | `{ session_id, name }` | `{ session }`（会话视图）；`name` 去除首尾空白后为空时返回 `input-invalid` |
| `session.pin` | `{ session_id, pinned? }` | `{ session }`（会话视图）；不传 `pinned` 表示取反 |
| `session.setModel` | `{ session_id, model_id?, reasoning_level? }` | `{ session }`（会话视图） |
| `session.retitle` | `{ session_id }` | `{ session }`（会话视图；新名字与 `name_source` 在行上）；未起成时另带 `why`（`model-gave-nothing` / `row-changed`） |
| `session.rewind` | `{ session_id, message_id }` | `{ content, removed }` |
| `session.cost` | `{ session_id }` | `{ message_count, asset_count }` |
| `session.delete` | `{ session_id }` | `{ message_count, asset_count, inbox_count, session_count }` |
| `session.wake` | `{ session_id }` | `{ session }`（会话视图） |
| `session.resume` | `{ session_id }` | `{ session }`（会话视图） |
| `session.list` | `{ workspace_id? }` | `{ sessions }`（会话视图） |
| `session.push` | `{ session_id, content, idempotency_key?, priority?, source? }` | `{ session_id, message_id }` |
| `session.inbox` | `{ session_id }` | `{ entries }` |
| `session.clearInbox` | `{ session_id }` | `{ cleared }` |
| `session.cancel` | `{ session_id }` | `{ session }`（会话视图） |
| `session.continue` | `{ session_id }` | `{ session }`（会话视图） |
| `session.gates` | `{ session_id, input_paused?, output_paused? }` | `{ session }`（会话视图） |
| `session.close` | `{ session_id }` | `{ session }`（会话视图） |
| `session.attend` | `{ session_id, attended }` | `{ session }`（会话视图）；以调用方的连接为身份 |
| `session.gc` | 无参数 | `{ reclaimed }`：立即回收的空闲叶子子会话数，见[子会话回收](../../host/guide/sessions.md#子会话回收) |
| `session.history` | `{ session_id, after? }` | `{ messages }` |
| `session.context` | `{ session_id }` | `{ context }`：`session_id`、`workspace_id`、`cwd`、`agent_id`、`model_id`、`reasoning_level`、`memory_file`，以及装配后允许的 `tools`、`skills`、`mcps` 名字；不唤醒会话 |
| `session.open` | `{ session_id }` | `{ session, messages, inbox }` |
| `session.update` | `{ session_id }` | 订阅：帧为 `{ session_id, update }` |
| `session.watch` | 无参数 | 订阅：`snapshot` → `changed` → `removed` |
| `session.runOnce` | `{ cwd, agent_id, content, message_id? }` | `{ messages }`；把一个一次性 agent 跑完一轮并交回消息，不建会话行、不写库；`agent_id` 没有定义时返回 `agent-missing` |

`session.update` 与 `session.watch` 以 `hostStream` 声明每帧结构（`sessionUpdateFrameSchema`、`sessionWatchFrameSchema`）；`update.sessionUpdate` 的取值见[会话](../../host/guide/sessions.md)。

## 服务方法

除上表过程对应的同名方法外，`Sessions` 还向其他插件提供以下方法：

| 方法 | 用途 |
|---|---|
| `row(id)` / `list(workspace_id?)` / `get(id)` | 会话记录与运行中会话的查找；`get` 返回 `Promise<Session>`，会话未运行时为 `undefined` |
| `runOnce(request)` | 一次性调用：按 `agent_id` 读定义（`agents.refresh`）、按该定义解析模型、发现来源并装配工具，用 `lifetime: "one-shot"` 的 Agent 跑完一轮后返回消息；不建会话、不写库（入参类型 `RunOnceRequest`） |
| `liveOf(id, what?)` / `liveOrUndefined(id)` / `liveIfAssembled(id, live, what?)` | 取运行中会话并等待装配完成：`liveOf` 先按 id 查运行实例，未运行或装配失败时返回 `undefined`（装配失败且给了 `what` 时按 `what` 记录告警）；`liveOrUndefined` 同样按 id 查，装配失败时按固定文案记录告警并返回 `undefined`；`liveIfAssembled` 直接等待给定的 live Promise，给了 `what` 时同样按它告警 |
| `isAttended(id)` / `setAttended(id, attended, connection)` | 会话是否有任何人值守，以及以某条连接（`AbortSignal`）为身份置位或撤销值守；只在内存中，连接断开、会话关闭或删除时清掉 |
| `beginHandoff` / `endHandoff` / `cancelHandoff` / `isHandingOff` / `suppressesPersist` | 交接手牌：交接进行中再次调用 `beginHandoff` 返回 `handoff-in-progress`；`suppressPersist` 标记期间会话不把消息写入数据库；会话视图的 `handing_off` 取自 `isHandingOff` |
| `refreshModels(workspace_id?)` / `reassemble(workspace_id?, options?)` | 按当前目录重新解析模型、重新装配运行中会话的工具清单，由模型目录写入与 `workspace.reload` 调用；`options.tool_change` 取 `refresh` 时把冻结的工具清单直接换成当前装配的一份（缺省 `hint`：保留清单并按差额追加一条隐藏工具变更消息），见[能力概览与权限](../../host/guide/capabilities.md) |
| `restart(id, options?)` | 关闭当前运行实例并重新唤醒同一会话（保留排队与暂停闸）；`options.tool_change` 同 `reassemble`，`agents.reload` 用 `refresh` 重建该定义下的活会话 |
| `diagnostics(id)` | 读取该会话装配时被剔除的能力报告（见[能力](../../host/guide/capabilities.md)） |
| `contextOf(id)` | 该会话的上下文摘要（对应 `session.context`）：工作区目录、解析出的模型、记忆文件路径与装配允许的工具/技能/MCP 名字；会话无记录时返回 `session-missing`，模型无法解析时抛出与解析模型相同的错误 |
| `reclaimIdle()` / `gc()` | 回收空闲的非主叶子子会话：对运行中、无人值守且未在交接的叶子子会话调用 `close`（只停掉 agent，记录与历史保留）并返回被回收的会话 id；`reclaimIdle` 要求空闲超过设置项 `child_reclaim_minutes` 分钟且设置项不为 `0`，宿主每分钟调用一次；`gc` 不看时限与设置项，立即回收 |
| `closeAll()` | 关闭全部运行中会话，由 `app.stop()` 调用 |
| `openPeerSession` / `post` / `updateForPeer` / `statusOf` / `wakeForPeer` | 平级会话的创建、投递、更新（名称与血缘）、状态与唤醒，供 `peer-sessions` 插件使用；子会话在进入 `idle` 时把最近一条 assistant 回答投给 `lineage` 指向的会话，有人值守的子会话除外 |
| `onRowChanged` / `watchRows` | 行记录变化的订阅，供实时流使用 |

## 会话的装配与依赖

- 唤醒（`session.wake`）时依次：刷新助手定义（`app.agents.refresh`）、读取项目层设置、解析模型、打开工作区（`app.workspaces.open`）并按该工作区的组装结果取工具清单、恢复历史并启动 Agent。工作区服务缺失时该流程无法完成。
- 组装请求由会话行决定：`permissions` 取助手定义的权限（缺少定义时全部拒绝），`shape` 按 `lineage` 取 `human` 或 `child`，见[能力](../../host/guide/capabilities.md)。
- 助手挂接：`app.pipelines` 的全部管线钩子，以及助手定义的防护阈值（`hardLineOf`）。
- 表单服务存在时，删除会话会调用 `app.forms.forget`；素材服务存在时，删除会话会回收不再被引用的素材。
- `Sessions` 本身不声明 `requires` 或 `needs`：它读取的其他服务都是预装插件提供的，因此 `app.start()` 的安装顺序不会因此改变。

## 限制与错误码

| 错误码 | 触发条件 |
|---|---|
| `session-missing` | 会话记录不存在（`wake`、`rename`、`pin`、`setModel`、`retitle`、`cost`、`open`、`history`、`context`、`inbox`、`clearInbox`、`close`、`viewOf` 一类），或该会话当前没有运行中的 Agent（`push`、`cancel`、`gates`、`continue`、`rewind`） |
| `workspace-missing` | `session.create` 指定的工作区不存在 |
| `session-busy` | `session.rewind` 时会话仍在运行（`working`） |
| `input-invalid` | `setModel` 未给出 `model_id` 与 `reasoning_level`、`gates` 未给出两个开关、名称为空、`idempotency_key` 长度不在 1 到 255 之间、`source` 为空字符串、撤回点不是用户消息，或模型不支持 `system_prompt` |
| `message-missing` | `session.rewind` 的历史中没有该 `message_id` |
| `model-missing` / `agent-missing` | 解析模型失败：目录中没有该模型、端点缺少 `base_url`，或一次性调用指定的助手定义不存在 |
| `reasoning-level-unavailable` / `reasoning-level-invalid` | `setModel` 提供的思考档位不在模型声明的清单中，或声明了但内核不支持 |
| `input-paused` / `idempotency-key-mismatch` | 投递时输入闸关闭，或同一个 `idempotency_key` 已用于内容不同的消息 |
| `handoff-in-progress` | 会话已在交接中时再次调用 `beginHandoff` |

`session.push` 的 `content` 为空正文时返回 `input-invalid`；单条消息内的图片超过 4 张时返回 `asset-count-exceeded`。`session.delete` 对不存在的会话 id 返回 `session_count: 0` 与各类零计数；`session.close` 需要该会话存在才能交回 `{ session }`。

## 卸载

插件未定义 `uninstall`：`app.unuse("session")` 与 `app.stop()` 移除本插件提供的路由表与 `app.sessions` 字段，会话记录、消息与队列留在数据库中。内置插件没有通过 `requires` 依赖本插件，因此卸载不会被拒绝；`guard` 只在 `needs` 中声明了 `sessions`（安装时检查），卸载后不再有会话可拦截。`app.stop()` 在卸载会话插件之前调用 `closeAll`，因此关闭流程仍会收完运行中的会话。

## 相关链接

- [插件](index.md)：插件接口与装配顺序
- [会话](../../host/guide/sessions.md)：创建、投递、状态、实时流与平级会话
- [上下文与模型](../../host/guide/sessions.md)：模型选择、思考档位与记忆
- [阈值与交接](../../host/guide/sessions.md)：交接与防护线
- [能力](../../host/guide/capabilities.md)：工具与技能的装配
- [工作区插件](workspace.md)：目录、来源与刷新
- [SQLite 存储](sqlite-store.md)：会话相关的库表与全文索引
