# 防护（guard）

`GuardPlugin`（id `guard`）在请求发出前比较输入 token 用量与防护线，达到防护线时拦截本次请求并说明原因；它还提供 `session.updateThresholds`，用于按会话覆盖交接线与防护线。需要在上下文超出模型上限之前阻断请求时，与[交接（handoff）](handoff.md)一起安装。

## 提供内容

| 项 | 值 |
|---|---|
| 导出 | `GuardPlugin`、`Guard` |
| 插件 id | `guard` |
| 服务 | `app.guard`（`Guard`）：`judge`、`updateThresholds` |
| 路由 | `session.updateThresholds` |
| 行扩展 | 定义行的 `guard` 格（`guard_threshold`） |
| 通知 | `guard-blocked`（`warning`） |
| 管线 | `innerLoopStart` |
| `requires` | `handoff` |
| `needs` | `agents`、`sessions` |

`requires: ["handoff"]` 是因为会话行与定义行上的两个阈值格由 `handoff` 认领：未安装 `handoff` 时 `start()` 不会安装本插件。

## 判定与拦截

防护线以绝对 token 数计量，统计对象为最近一条 assistant 消息的 `usage.prompt_tokens`。用量达到或超过防护线时，`innerLoopStart` 阶段拦截本次请求，并把下列说明作为原因返回：

```
This request was not sent: the input used {used} tokens, exceeding the guard threshold of {guard}. Switch models, hand off this session, or clear the history, then try again.
```

同一时刻还会向该会话推送一条 `guard-blocked` 警告通知，正文与拦截原因相同。同一个 Agent 的用量与防护线都没变时只保留一条通知，用量变化后按新的数值重新推送。会话中还没有任何 assistant 消息时不判定。

## 阈值的来源与覆盖

防护线的读取顺序为：会话行的 `guard_threshold` > 助手定义文件的 `token_thresholds.guard` > 出厂值 `800000`。

- 安装本插件后，创建或修改助手定义（`agents.create` / `agents.update`）时 `token_thresholds.guard` 必须为数字，缺少时返回 `agent-thresholds-missing`。
- 定义文件同时给出 `handoff` 与 `guard` 且 `handoff` 不小于 `guard` 时返回 `agent-thresholds-inverted`。
- 文件中写着的阈值不是非负数时改用出厂值并记录一行告警。

单个会话通过 `session.updateThresholds { session_id, handoff_threshold, guard_threshold }` 覆盖：两个字段都必填，取值为数字或 `null`，`null` 表示该字段恢复为定义值或出厂值。过程返回更新后的会话视图（`{ session }`）。阈值只在回合边界判断，`session.gates` 等操作不影响它们。

## 一次性调用

一次性调用（`session.runOnce`）由会话模块挂上同一句说明的拦截，判定函数为 `guard/hardLine` 中的 `hardLineOf`；该处只读取定义中的 `guard_threshold`，不读取会话上的覆盖值，也不额外推送通知。安装本插件后定义行的 `guard_threshold` 才有值；未安装时该字段不存在，一次性调用也没有这条拦截。

## 限制

阈值按会话读取，因此判定要求 Agent 属于一个会话：没有 `session_id` 的 Agent 无法判定，`app.pipelines.hooks()` 只应交给会话的 Agent（内置装配即如此）。会话记录不存在时同样无法判定，两者均抛出错误而不是放行。

## 与其他模块的关系

- [交接（handoff）](handoff.md)：本插件依赖它，阈值格与自动交接都在该插件中；两条阈值的完整说明见[阈值与交接](../../host/guide/sessions.md)。
- [会话（session）](session.md) 与[助手定义（agents）](agents.md)：本插件通过 `app.sessions` 读取会话行上的覆盖值、通过 `app.agents` 读取定义中的阈值，即 `needs` 中声明的两项服务。
- [助手定义](../../host/guide/settings.md)：`token_thresholds` 字段的写入校验。
- [插件](index.md)：插件接口与内置插件清单。

## 相关链接

- [阈值与交接](../../host/guide/sessions.md)
- [交接（handoff）](handoff.md)
- [助手定义](../../host/guide/settings.md)
- [插件](index.md)
