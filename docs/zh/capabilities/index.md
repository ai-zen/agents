# 能力

Agent 可用的能力（工具、技能与 MCP 服务器）由多个来源提供，并按权限与会话形态在装配时确定最终清单。本页说明能力的装配规则、权限与刷新方式；各类能力的添加方法见以下子页：

| 页面 | 内容 |
|---|---|
| [工具](tools.md) | 内置工具与用户工具 |
| [技能](skills.md) | `SKILL.md` 目录与 `load_skill` |
| [MCP](mcp.md) | MCP 服务器的配置与运行时工具 |

## 能力来源

一个会话可用的能力并非固定清单，而是由多个来源在装配时提供的候选集合。来源登记在 `app.sources` 上，既可由内置插件提供，也可由自定义插件提供：

| 来源（`source.id`） | 提供内容 | 所属插件 |
|---|---|---|
| `builtin` | 内置工具 | `builtin-tools` |
| `async-tasks` | `async_exec`、`async_timeout` | `async-tasks` |
| `user-tools` | 磁盘上的 `.js` / `.mjs` 工具文件 | `user-tools` |
| `skills` | 技能（`skills` 维度）与 `load_skill` | `skills` |
| `mcp` | MCP 服务器（`mcps` 维度）与运行时相关工具 | `mcp` |
| `session-peers` | `create_session` 等平级会话工具 | `peer-sessions` |

同名候选只有一个生效：**后登记的来源优先**（被覆盖的一方会在日志中记录）。

## 权限

助手定义中的 `permissions` 按维度分为 `tools`、`skills` 与 `mcps`。每个维度填写 `allow` 或 `deny` 之一，其他写法不计入：

```json
{
  "permissions": {
    "tools": { "allow": ["*", "greet"] },
    "skills": { "deny": ["handoff"] },
    "mcps": { "allow": ["socket-pty"] }
  }
}
```

- `allow` 为白名单，`*` 表示全部允许；`deny` 为黑名单，`*` 表示全部禁止。
- **未填写的维度等于全部拒绝**：缺少某一维度时，该维度不放行任何项。定义中完全未写 `permissions` 时，所有维度均拒绝。
- 同一维度同时填写 `allow` 与 `deny`，或两者都未填写：读取该定义时告警，并按该维度全部拒绝处理；通过 `config.agents.create` / `config.agents.update` 写入这种写法时返回 `agent-permission-ambiguous`。
- 也支持顶层按维度分开的写法 `{ "allow": { "tools": [...], "skills": [...], "mcps": [...] } }`（`deny` 同理）：某个维度写了逐维度的单元格时以该单元格为准，其余维度取顶层的写法。顶层同时写 `allow` 与 `deny` 时告警，并全部拒绝。

被权限排除的能力**不会进入模型的能力清单**——模型无法看到，而非调用后才被拒绝。拒绝原因会被记录：装配时写入日志，并出现在 `host.diagnostics { sessionId }` 的 `report` 中：

| `why` | 含义 |
|---|---|
| `not-allowed` | 不在白名单中 |
| `denied` | 在黑名单中 |
| `missing-domain` | 工具所需的域（`assets` / `images` / `sessions` / `tasks`）不存在 |
| `model-input` | 工具要求模型接收图片/文件输入，而当前模型不支持 |
| `excluded` | 按会话形态排除（仅发生在一次性调用中） |

## 装配顺序

装配时按以下顺序处理：

1. 各来源提供候选（某个来源出错时跳过该来源并告警）；
2. 同名候选只保留后登记来源的候选；
3. 可用性检查：`requires` 的域是否存在、`requiresModelInput` 是否满足；
4. 权限判定；
5. 形态过滤：一次性调用（`runtime.agent.runOnce`）排除 `create_session`、`read_session_status`、`post_message`、`wake_session`、`async_exec`、`async_timeout`；
6. 实例化剩余候选。

形态由 `lineage` 决定：`null` 视为 `human`，其余视为 `child`；`human` 与 `child` 都不排除任何工具，只有一次性调用的 `one-shot` 排除上述列表中的工具。

## 刷新

修改磁盘上的工具、技能或 MCP 文件之后：

- **手动刷新**：`workspace.reload { workspaceId }`。它会重新读取模型目录与配置、重新读取助手定义（`reread: { config, definitions }`），让每个来源对本目录执行 `forget` 与 `discover`，然后返回各来源提供的数量（`sources: [{ id, counts: { tools, skills, mcps }, failed }]`）、可用数量（`available`）、错误（`errors: [{ stage: "config" | "definitions", reason }]`）以及未被刷新的其他工作区（`notRefreshed`）。模型目录重新读取后，运行中会话的模型选择也会同步刷新。
- **自动刷新**：设置项 `autoRefreshTools` 有三档：

| 档位 | 重新扫描时机 |
|---|---|
| `inner-loop-start`（默认） | 每一轮内循环开始（每次请求之前） |
| `outer-loop-start` | 每一批开始 |
| `off` | 不自动重新扫描 |

自动重扫按工作区去重：同一工作区同时只运行一次 reload，后来的请求等待该次完成。

## 工具中途变更

会话的 `tools` 字段在首次请求时确定，之后不再重排——重排会使整段前缀缓存失效。中途来源发生变化（权限被修改、磁盘上新增工具、某个工具的描述变更）时，宿主不会修改清单，而是追加一条隐藏消息：

| 表 `session_tools` | 内容 |
|---|---|
| `sent` | 首次请求时随请求发出的工具声明 |
| `told` | 上一次告知模型的清单 |

重启或重新装配之后，宿主将当前工具清单与 `told` 对比：若有 `added`、`replaced`、`removed`，则追加一条隐藏的用户消息（来源标签「工具变更」），正文首句说明「请求里的 tools 字段有意保持旧值」，并提示模型可直接调用 `added` / `replaced` 中列出的名称。`sent` 始终保留，即请求中使用的旧清单。

## 表单

MCP 服务器向用户询问参数、交接时询问方式，均使用同一套表单：

- 宿主在会话上挂载一张表单（同一会话同时仅一张），包含 `id`、`sessionId`、`message`、`requestedSchema`（JSON Schema 的一个子集：`string` / `number` / `integer` / `boolean` / `array`，支持 `enum`、`enumNames`、`min`/`max`、`default` 等）、`blocking`、可选 `buttons` 与 `createdAt`。
- 客户端通过 `form.list { sessionId }` 获取（返回 `{ forms }`），通过 `form.answer { formId, answer: { action, content? } }` 作答（返回 `{ form }`）；`action` 为 `accept`、`decline`、`cancel` 之一。
- 会话的实时流中也会收到一条 `_form` 帧，携带当前挂载的表单。
- 若无人能够填写（会话已不存在、已挂载其他表单、schema 无法渲染为表单），宿主统一返回 `cancel`，不排队。一次性调用不挂载表单登记表，统一返回 `cancel`。
