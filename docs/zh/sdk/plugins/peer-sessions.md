# 平级会话（peer-sessions）

`PeerSessionsPlugin` 注册来源 `peer-sessions`，提供 `create_session`、`read_session_status`、`post_message`、`wake_session` 与 `update_session`，使一个会话可以创建并行的另一个会话、向已有会话投递消息、查看与唤醒它们，或修改它们的名称与血缘关系。需要并行委派工作或跨会话通信时安装该插件。

## 提供内容

| 项 | 值 |
|---|---|
| 导出 | `PeerSessionsPlugin` |
| 插件 id | `peer-sessions` |
| 来源 id | `peer-sessions` |
| 候选维度 | `tools`；五条候选均声明 `requires: "sessions"` |
| 路由、设置项、事件、服务 | 无 |
| `requires` / `needs` | `needs`：`agents`（`agent_id` 的枚举与描述取 `app.agents`）；`install` 仅调用 `app.sources.register(peerSessionSource(app))`，运行时使用 `app.sessions` 与 `app.agents` |

## 工具

| 工具 | 作用 | 参数 |
|---|---|---|
| `create_session` | 创建新会话（`lineage` 为调用方）并向它投递一条消息，创建完成即返回 | `prompt`、`agent_id`、`label`、`cwd`（可选） |
| `read_session_status` | 查询会话的当前状态与最近一条回答的摘要 | `session_id` |
| `post_message` | 向已有会话投递一条消息 | `session_id`、`content` |
| `wake_session` | 为没有 agent 的会话恢复 agent，可同时投递一条消息 | `session_id`、`message`（可选） |
| `update_session` | 修改会话的名称或血缘关系（换父会话，或升格为主会话） | `session_id`、`name`（可选）、`lineage`（可选，可 `null`） |

返回值为 JSON：

- `create_session`：成功为 `{"session_id":"...","label":"..."}`（另附 `hint`）；被拒绝时为 `{"rejected":"<原因>","hint":"..."}`，原因为 `model-unresolved`（无法解析模型：定义未绑定且无 `default_model`）、`no-caller`（调用方会话记录已不在）、`agent-missing`（显式给出的 `agent_id` 没有对应定义）或 `workspace-missing`（`cwd` 不是已存在的目录）。`agent_id` 未给时沿用调用方记录中的助手（其参数 schema 的 `enum` 取当前 agent 定义的 id，另加 `null` 表示本会话的 agent；参数 `description` 逐行列当前已加载定义的 `description`，没有描述写 `No description`，没有定义写 `No Agents available`，与 `load_skill` / `load_mcp` 同一披露方式）；新会话的模型按助手定义的 `model_id` 与设置项 `default_model` 解析，不接受指定模型；`label` 非空时成为该会话的名称，返回值中的 `label` 是会话当前名称（未给时为默认名称）；`cwd` 给定时以调用方工作区的目录为基准解析相对路径，并交给 `workspace.ensure`：该目录已有工作区就复用，没有就新建一个（不自动建目录，路径必须是已存在目录）；未给时沿用调用方会话的工作区。
- `read_session_status`：无该会话记录时为 `{"found":false,"status":null,"hint":"..."}`；找到时为 `{"found":true,"status":...,"alive":...,"label":...,"lastMessage":...,"hint":"..."}`。`alive` 为 `false` 表示该会话没有 agent，此时 `status` 为 `null`；`status` 取值为 `working`、`pending` 或 `idle`；`lastMessage` 是最近一条 assistant 文本的前 300 个字符，没有时为 `null`。该调用只给出单一时刻的状态与摘要，不返回历史与消息条数。
- `post_message`：成功为 `{"accepted":true,"owned":...,"hint":"..."}`，`owned` 表示目标会话的 `lineage` 等于调用方；被拒绝时为 `{"rejected":"<原因>","hint":"..."}`，原因为 `gone`（没有该会话记录）、`dead`（没有 agent 或 agent 已不在）或 `paused`（收件箱暂时不收消息，`push` 抛 `input-paused`）。
- `update_session`：成功为 `{"found":true,"name":"...","lineage":...,"hint":"..."}`；没有该会话记录时为 `{"found":false,"hint":"..."}`；被拒绝时为 `{"found":true,"rejected":"<原因>","hint":"..."}`，原因为 `nothing-to-update`（`name` 与 `lineage` 都没给）、`lineage-self`（父会话填了自己）、`lineage-missing`（没有那个会话记录）或 `lineage-cycle`（目标已在它下面，改成父会话会成环）。
- `wake_session`：没有该会话记录时为 `{"found":false,"hint":"..."}`；成功为 `{"found":true,"label":"...","delivered":<bool>,"hint":"..."}`，`delivered` 表示随附的 `message` 是否投递成功（未传时为 `false`）；模型无法解析时为 `{"found":true,"label":"...","rejected":"model-unresolved","delivered":false,"hint":"..."}`。

## 行为要点

- 调用方必须属于某个会话：`ctx.session_id` 缺失时 `post_message` 与 `wake_session` 抛出错误（`Cannot use "<tool>": this agent belongs to no session (an agent dispatched as a tool communicates through the session that called it)`），`create_session` 则以 `no-caller` 拒绝。
- 回答自动回投：会话的创建者（其 `lineage` 指向的会话）是它的「主人」。子会话每次产生新的 assistant 回答（在 agent 进入 `idle` 时取最近一条 assistant 文本）时，宿主把该回答作为一条来自子会话的消息投给主人；同一条回答只投一次。有人值守的子会话是例外：值守期间产生的回答留在它自己那里，不投给主人（见[值守](../../host/guide/sessions.md#值守)）。`post_message` 在消息被对方收下后即返回，`create_session` 也不等待子会话的回答。
- 层级不限：子会话同样可以获得这五个工具，也可以再创建子会话；回答只回到直接创建它的那一层。
- `update_session` 不限归属：只要知道 `session_id`，任何会话都能修改任何会话。写 `name` 时 `name_source` 记为 `user`，自动命名不再覆盖它；写 `lineage` 即换父会话（`null` 为主会话），此后该会话空闲且无人值守时的回答改投新的父会话，`post_message` 的 `owned` 也随之改判，升格为主会话后不再自动回投、也不再被自动回收；其余字段（历史、工具、助手、工作区、自动交接开关）不变。
- 子会话的 `lineage` 不为 `null`，因此创建子会话时不注入记忆消息（见[上下文与模型](../../host/guide/sessions.md)）。
- 形态过滤：会话形态由 `lineage` 决定（`null` 为 `human`，其余为 `child`）。这五个工具在 `human` 与 `child` 下都可用，仅一次性调用（`one-shot`）将它们排除（同时排除 `async_exec` 与 `async_cancel`），见[能力概览与权限](../../host/guide/capabilities.md)。
- 这五个工具没有所需域与模型输入要求；未安装提供 `app.sessions` 的 `session` 插件时，`requires: "sessions"` 使它们以 `missing-domain` 被剔除。
- 工具说明与 `hint` 文案为固定英文文本，不随宿主语言变化。

## 使用与配置

```ts
app.use(new PeerSessionsPlugin());
```

- 可选插件，`agents-host` 已装配；在 `app.start()` 之前登记。
- 权限维度为 `permissions.tools`。

## 与其他模块的关系

- [会话](../../host/guide/sessions.md)：平级会话的工具与规则总览；收件箱、形态与消息来源。
- [上下文与模型](../../host/guide/sessions.md)：根会话的记忆注入与子会话不注入的差异。
- [后台任务](async-tasks.md)：同样被一次性调用排除的工具。
- [能力概览与权限](../../host/guide/capabilities.md)：形态过滤、`missing-domain` 与权限判定。

## 相关链接

- [插件](index.md)
- [工具](../../host/guide/capabilities.md)
