# 交接（handoff）

`HandoffPlugin`（id `handoff`）在会话接近上下文上限时生成交接文档，并可把历史换手到存档会话；它同时提供会话上的用量阈值字段、自动交接与交接路由。需要用量阈值与交接能力时安装该插件；阈值取值顺序、文档结构与换手后的会话状态见[阈值与交接](../../host/guide/sessions.md)。

## 提供内容

| 项 | 值 |
|---|---|
| 导出 | `HandoffPlugin`、`Handoff`；包根另导出换手相关的 `commitSwap`、`createResumeInstruction`、`earlierArchivesOf`、`rollbackSwap`、`traceBeforeSwap`、`archiveNoteMessage`、`ARCHIVE_SOURCE_LABEL` |
| 插件 id | `handoff` |
| 服务 | `app.handoff`（`Handoff`）：`startDocument`、`cancelDocument`、`updateAutoHandoff`、`hasDeclinedHandoff`、`askThenHandoff`、`arm`、`disarm`、`gateAt`、`forget`、`forgetAgent` |
| 路由 | `handoff.start`、`handoff.cancel`、`handoff.status`、`session.updateAutoHandoff` |
| 行扩展 | 会话行的 `handoff` 格（`auto_handoff`、`handoff_threshold`、`guard_threshold`）与定义行的 `handoff` 格（`handoff_threshold`） |
| 通知 | `handoff-document`（`success`）、`handoff-cancelled`（`info`）、`handoff-failed`（`error`） |
| 管线 | `idle`（自动交接）、`toolStart` / `toolEnd` / `outerLoopStart` / `outerLoopEnd` / `abort` / `stop` / `kill`（自交接轮次的写入限制与结束判定） |
| 事件 | 订阅 `session.agentRemoved` 与 `session.removed`，丢弃该会话的交接状态 |
| `requires` / `needs` | 无 |

## 发起与取消

| 过程 | 说明 |
|---|---|
| `handoff.start { session_id, mode? }` → `{ session }` | `mode` 取 `self`（默认）或 `summary`。调用在发起后立即返回，文档生成在后台进行，结果以通知与 `handoff.status` 观察 |
| `handoff.status { session_id }` → `{ session }` | 返回该会话视图，`handing_off` 表示当前是否有进行中的交接 |
| `handoff.cancel { session_id }` → `{ session }` | 取消进行中的交接并返回会话视图；没有进行中的交接时 `handing_off` 仍为 `false` |
| `session.updateAutoHandoff { session_id, auto_handoff }` → `{ session }` | 设置该会话的自动交接开关（`off` / `on` / `smart`），返回更新后的会话视图 |

`handoff.start` 在发起时检查会话状态，下列情况直接返回错误：

| 错误码 | 条件 |
|---|---|
| `session-missing` | 会话不在存储中，或该会话当前没有运行中的 Agent |
| `handoff-busy` | 本轮仍在运行，或队列中还有消息等待处理 |
| `handoff-in-progress` | 该会话已有进行中的交接 |

文档生成阶段的失败不由调用方接收：成功、失败与取消分别以 `handoff-document`、`handoff-failed`、`handoff-cancelled` 通知报告；文档撰写过程中的意外失败还会写一行日志（`Cannot finish the handoff of session "{session_id}": {why}`）。

## 文档与阈值

- 交接文档写入 `<cwd>/.ai-zen/handoffs/<YYYYMMDD-HHMMSS>.md`；小于 400 字节的文档按未生成处理。
- 文档模板取自技能目录中 id 为 `handoff` 的技能，找不到时使用内置模板；该查找不经过 `permissions.skills`（见[技能（skills）](skills.md)）。
- `self` 方式由该会话自身的 Agent 撰写，此轮只放行写入该文档的 `write`；`summary` 方式另行发起一次非流式请求，要求模型支持该用法（否则返回 `model-not-completable`）。工作区记录不存在时返回 `workspace-missing`，会话中没有 `write` 工具时返回 `handoff-no-write-tool`。

交接线的读取顺序为：会话行的 `handoff_threshold`（由 `session.updateThresholds` 写入，见[防护（guard）](guard.md)）> 助手定义文件的 `token_thresholds.handoff` > 出厂值 `400000`。

- 安装本插件后，创建或修改助手定义（`agents.create` / `agents.update`）时 `token_thresholds.handoff` 必须为数字，缺少时返回 `agent-thresholds-missing`；文件中写着的值不是非负数时改用出厂值并记录一行告警。
- 会话行的 `handoff_threshold` 为 `null` 时使用定义值或出厂值。

## 自动交接

`idle` 阶段比较最近一条 assistant 消息的 `usage.prompt_tokens` 与两条阈值：用量超过交接线且未达到防护线时，

| 会话开关 | 行为 |
|---|---|
| `on` | 直接发起 `mode: "self"` 的交接 |
| `smart`（缺省） | 无人值守时同 `on`；有人值守时同 `off` |
| `off` | 在该会话上挂一张表单询问交接方式（自交接 / 独立交接 / 不交接），`blocking: false`；选择「不交接」的会话之后不再询问，直到该会话被移除 |

开关的缺省值：主会话为 `off`，由其他会话创建的子会话为 `smart`。用量达到或超过防护线时不会自动交接。自动交接失败时推送 `handoff-failed` 通知。

提问请求的去重与「不交接」的选择记在 `Handoff` 服务持有的 `HandoffAsk` 实例上，随会话移除（`forget`）清理。

## 存档指针与恢复指令

交接成功时在会话行上写入两个字段（无结构迁移，见[会话（session）](session.md)）：

- 重移出的历史落在新的存档会话行上，该行带 `archived_at`（换手时刻）与 `handoff_from`（旧行原本的 `handoff_from`，即更早一代存档，没有则 `null`）。
- 当前行的 `handoff_from` 指向新存档会话 id。沿 `handoff_from` 往回走就是完整存档链，`earlierArchivesOf` 返回某一存档行之前的链。

换手后推入当前会话的高优先级提示（来源标签 `handoff-resume`）除了文档路径，还会写明本次接手的存档会话 id 与更早的存档链（若有），并告知可用 `find_session_content` / `read_session_content` 检索旧会话内容。提示是普通的 user 消息，落在历史里；当前会话自己的 id 由上下文里的会话 id 消息（`Your session id is <id>.`，来源标签 `session id`，由会话插件在创建时注入、换手时重新插回）给出，恢复提示不重复。

存档会话的历史尾部会追加一条可搜索的 system 消息（来源标签 `archive`，非隐藏）：`This session has been archived; its session id is <archived_id>.`，供之后用 `find_session_content` / `read_session_content` 读取存档的人确认该存档会话的 id。

## 与其他模块的关系

- [防护（guard）](guard.md)：`GuardPlugin` 依赖本插件（`requires: ["handoff"]`），读取本插件认领的会话格与定义格；`session.updateThresholds` 由 `guard` 提供。
- 会话：[会话（session）](session.md) 维护进行中的交接状态，`handoff.status` 与 `handoff.cancel` 读取它（语义见[会话](../../host/guide/sessions.md)）；换手后的存档会话、隐藏断点消息、存档尾部的存档说明、重新插回的会话 id 消息与来源标签为 `handoff-resume` 的继续指令由本插件写入（见[阈值与交接](../../host/guide/sessions.md)）。
- [技能（skills）](skills.md)：交接模板的技能来源。
- [插件](index.md)：插件接口与内置插件清单。

## 相关链接

- [阈值与交接](../../host/guide/sessions.md)
- [防护（guard）](guard.md)
- [助手定义](../../host/guide/settings.md)
- [插件](index.md)
