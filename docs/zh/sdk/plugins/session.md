# 会话插件（session）

`session` 插件提供 `app.sessions`：会话记录的读写、运行中会话的装配与启停、消息投递与队列、实时流以及一次性调用，并挂出 `session.*` 与 `runtime.agent.runOnce` 两张路由表。它预装于 `App`；会话的创建、投递、状态与实时流的语义见[会话](../../host/guide/sessions.md)，本页说明插件提供的内容、数据与依赖。

## 提供内容

| 项 | 内容 |
|---|---|
| 导出 | 包根导出 `SessionPlugin`、`Sessions`、`Session`、`sessionRoutes`、`oneShotRoutes`、`sessionRowSchema`、`sessionViewSchema`、`sessionWireRowSchema`、`sessionWireRowOf`、`sessionToolsSchema`、`TOOLS_CHANGED_SOURCE_LABEL`、`sessionWatch`、`sessionWatchFrameSchema`、`sessionUpdateSchema`、`sessionUpdateFrameSchema`、`inboxEntrySchema`、`messageContentSchema`、`titleOutcomeSchema`、`lastPromptTokens`、`EXCERPT_CHARS`、`lastAssistantAnswer`、`lastAssistantExcerpt`、`CREATE_SESSION_TOOL`、`POST_MESSAGE_TOOL`、`READ_SESSION_STATUS_TOOL`、`WAKE_SESSION_TOOL`，以及类型 `SessionRow`、`SessionView`、`SessionWireRow`、`SessionNameSource`、`SessionTools`、`SessionUpdate`、`SessionUpdateFrame`、`StopReason`、`TitleOutcome`、`RowChange`；插件目录内另导出类型 `SessionsDeps`、`SessionDeps`、`SessionWatchFrame` |
| 插件 id | `session` |
| 服务字段 | `app.sessions`（`Sessions`） |
| 路由 | `session.create`、`session.rename`、`session.pin`、`session.setModel`、`session.retitle`、`session.rewind`、`session.cost`、`session.delete`、`session.wake`、`session.resume`、`session.list`、`session.push`、`session.inbox`、`session.clearInbox`、`session.cancel`、`session.continue`、`session.gates`、`session.close`、`session.history`、`session.open`、`session.update`、`session.watch`（`sessionRoutes`），以及 `runtime.agent.runOnce`（`oneShotRoutes`） |
| 库表 | `sessions`、`session_tools`、`session_messages`（另建 FTS5 索引 `session_messages_fts`）、`session_inbox` |
| 事件 | `session.created`、`session.changed`、`session.removed`、`message.created`、`message.changed`、`message.delta`、`message.finished`、`message.removed`、`inbox.changed`、`agent.paused`、`agent.failed`、`request.blocked` |
| 设置项 | 不登记字段；读取 `defaultAgent`、`defaultModel`、`namingModel`、`autoTitle`、`abortedMessageStrategy`、`abortedToolRoundStrategy` |

`install` 创建 `Sessions` 实例、挂到 `app.sessions`，并把它提供的路由表一并加入 `app.routes`；`runtime.agent.runOnce` 之所以归本插件，是因为一次性调用与会话装配共用同一套模型解析、来源发现与装配流程。

## 过程

| 过程 | 入参 | 返回 |
|---|---|---|
| `session.create` | `{ workspaceId, agentId? }` | `{ session }` |
| `session.rename` | `{ sessionId, name }` | `{ session }`；`name` 去除首尾空白后为空时返回 `input-invalid` |
| `session.pin` | `{ sessionId, pinned? }` | `{ session }`；不传 `pinned` 表示取反 |
| `session.setModel` | `{ sessionId, modelId?, thinkingLevel?, level? }` | `{ session }`；`thinkingLevel` 与 `level` 同时提供时以 `thinkingLevel` 为准 |
| `session.retitle` | `{ sessionId }` | `{ name, nameSource }` 或 `{ name: null, why }`（`model-gave-nothing` / `row-changed`） |
| `session.rewind` | `{ sessionId, messageId }` | `{ content, removed }` |
| `session.cost` | `{ sessionId }` | `{ messages, assets }` |
| `session.delete` | `{ sessionId }` | `{ messages, assets, inbox, sessions }` |
| `session.wake` | `{ sessionId }` | `{ sessionId, alive: true }` |
| `session.resume` | `{ sessionId }` | `{ sessionId }` |
| `session.list` | `{ workspaceId? }` | `{ sessions }`（会话视图） |
| `session.push` | `{ sessionId, content, idempotencyKey?, priority?, source? }` | `{ sessionId, messageId }` |
| `session.inbox` | `{ sessionId }` | `{ entries }` |
| `session.clearInbox` | `{ sessionId }` | `{ cleared }` |
| `session.cancel` | `{ sessionId }` | `{ ok: true, sessionId }` |
| `session.continue` | `{ sessionId }` | `{ session }`（会话视图） |
| `session.gates` | `{ sessionId, inputPaused?, outputPaused? }` | `{ session }`（会话视图） |
| `session.close` | `{ sessionId }` | `{ sessionId }` |
| `session.history` | `{ sessionId, after? }` | `{ messages }` |
| `session.open` | `{ sessionId }` | `{ session, messages, inbox }` |
| `session.update` | `{ sessionId }` | 订阅：帧为 `{ sessionId, update }` |
| `session.watch` | 无参数 | 订阅：`snapshot` → `changed` → `removed` |
| `runtime.agent.runOnce` | `{ cwd, agentId, content, messageId? }` | `{ messages }` |

`session.update` 与 `session.watch` 以 `hostStream` 声明每帧结构（`sessionUpdateFrameSchema`、`sessionWatchFrameSchema`）；`update.sessionUpdate` 的取值见[会话](../../host/guide/sessions.md)。

## 服务方法

除上表过程对应的同名方法外，`Sessions` 还向其他插件提供以下方法：

| 方法 | 用途 |
|---|---|
| `row(id)` / `list(workspaceId?)` / `get(id)` | 会话记录与运行中会话的查找；`get` 返回 `Promise<Session>`，会话未运行时为 `undefined` |
| `liveIfAssembled(id, live)` | 等待运行中会话装配完成；装配失败时记录告警并返回 `undefined` |
| `beginHandoff` / `endHandoff` / `cancelHandoff` / `isHandingOff` / `suppressesPersist` | 交接手牌：交接进行中再次调用 `beginHandoff` 返回 `handoff-in-progress`；`suppressPersist` 标记期间会话不把消息写入数据库；会话视图的 `handingOff` 取自 `isHandingOff` |
| `refreshModels(workspaceId?)` / `reassemble(workspaceId?)` | 按当前目录重新解析模型、重新装配运行中会话的工具清单，由配置写入与 `workspace.reload` 调用 |
| `diagnostics(id)` | 读取该会话装配时被剔除的能力报告（见[能力](../../host/guide/capabilities.md)） |
| `closeAll()` | 关闭全部运行中会话，由 `app.stop()` 调用 |
| `openPeerSession` / `post` / `statusOf` / `wakeForPeer` | 平级会话的创建、投递、状态与唤醒，供 `peer-sessions` 插件使用 |
| `onRowChanged` / `watchRows` | 行记录变化的订阅，供实时流使用 |

## 会话的装配与依赖

- 唤醒（`session.wake`）时依次：刷新助手定义（`app.definitions.refresh`）、读取项目层设置、解析模型、打开工作区（`app.workspaces.open`）并按该工作区的组装结果取工具清单、恢复历史并启动 Agent。工作区服务缺失时该流程无法完成。
- 组装请求由会话行决定：`permissions` 取助手定义的权限（缺少定义时全部拒绝），`shape` 按 `lineage` 取 `human` 或 `child`，见[能力](../../host/guide/capabilities.md)。
- 助手挂接：`assetTransportHooks`（图片段的出网改写，见[素材插件](asset.md)）、`app.pipelines` 的全部管线钩子，以及助手定义的防护阈值（`hardLineOf`）。
- 表单服务存在时，删除会话会调用 `app.forms.forget`；素材服务存在时，删除会话会回收不再被引用的素材。
- `Sessions` 本身不声明 `requires` 或 `needs`：它读取的其他服务都是预装插件提供的，因此 `app.start()` 的安装顺序不会因此改变。

## 限制与错误码

| 错误码 | 触发条件 |
|---|---|
| `session-missing` | 会话记录不存在（`wake`、`rename`、`pin`、`setModel`、`retitle`、`cost`、`open`、`history`、`inbox`、`clearInbox`、`viewOf` 一类），或该会话当前没有运行中的 Agent（`push`、`cancel`、`gates`、`continue`、`rewind`） |
| `workspace-missing` | `session.create` 指定的工作区不存在 |
| `session-busy` | `session.rewind` 时会话仍在运行（`working`）或队列中仍有条目（`pending`） |
| `input-invalid` | `setModel` 未给出 `modelId` 与 `thinkingLevel`、`gates` 未给出两个开关、名称为空、`idempotencyKey` 长度不在 1 到 255 之间、`source` 为空字符串、撤回点不是用户消息，或模型不支持 `systemPrompt` |
| `message-missing` | `session.rewind` 的历史中没有该 `messageId` |
| `model-missing` / `agent-missing` | 解析模型失败：目录中没有该模型、端点缺少 `baseUrl`，或 `runtime.agent.runOnce` 指定的助手定义不存在 |
| `thinking-level-unavailable` / `thinking-level-invalid` | `setModel` 提供的思考档位不在模型声明的清单中，或声明了但内核不支持 |
| `input-paused` / `idempotency-key-mismatch` | 投递时输入闸关闭，或同一个 `idempotencyKey` 已用于内容不同的消息 |
| `handoff-in-progress` | 会话已在交接中时再次调用 `beginHandoff` |

`session.push` 的 `content` 为空正文时返回 `input-invalid`；单条消息内的图片超过 4 张时返回 `asset-count-exceeded`。`session.close` 与 `session.delete` 对不存在的会话 id 不报错：`close` 无操作，`delete` 返回 `sessions: 0` 与各类计数。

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
