# 后台任务（async-tasks）

`AsyncTasksPlugin` 挂载 `app.asyncTasks` 并注册来源 `async-tasks`，为会话提供 `async_exec`、`async_timeout` 与 `async_cancel`：调用立即返回，命令结束或定时器到期时，结果以高优先级消息推回发起该任务的会话。需要执行超出 `exec` 时限的命令，或需要过一段时间再回到某件事时装配该插件。

## 提供内容

| 项 | 值 |
|---|---|
| 导出 | `AsyncTasksPlugin`、`AsyncTasks`（`app.asyncTasks` 的类型） |
| 插件 id | `async-tasks` |
| 来源 id | `async-tasks` |
| 服务 | `app.asyncTasks`：`exec`、`timer`、`cancel(task_id, session_id?)`、`tasksOf(session_id)` |
| 候选维度 | `tools` |
| 路由、设置项、应用事件 | 无 |
| `requires` / `needs` | 无 |

## 工具

| 工具 | 作用 | 参数 | 所需域 |
|---|---|---|---|
| `async_exec` | 在后台执行一条命令，立即返回任务 id | `command`、`cwd`（`null` 表示当前工作目录）、`timeout`（正整数毫秒，`null` 表示不超时） | `asyncTasks` |
| `async_timeout` | 设定一个定时器，到期后向会话推送一条消息 | `ms`（正整数毫秒，无上限）、`label`（可选标签，`null` 表示不带，到点原样带回来） | `asyncTasks` |
| `async_cancel` | 取消仍在进行中的任务 | `task_id`（工具返回的任务 id） | `asyncTasks` |

- 三个工具都声明 `requires: "asyncTasks"`，即要求 `app.asyncTasks` 存在（由本插件提供）；未安装本插件时装配报告记为 `missing-domain`（`asyncTasks`）。
- 一次性调用（`one-shot`）不提供这三个工具；人类会话与子会话不受此限制，见[能力概览与权限](../../host/guide/capabilities.md)。
- 立即返回的 JSON：`async_exec` 为 `{"started":true,"task_id":"async_exec-1","command":"...","note":"..."}`，给出 `timeout` 时附带该字段；`async_timeout` 为 `{"started":true,"task_id":"async_timeout-2","ms":<n>,"label":"...","note":"..."}`（不带标签时没有 `label`）；`async_cancel` 为 `{"task_id":"...","cancelled":true|false}`。任务 id 由工具名与模块内的递增序号组成。
- 参数不合法时返回文本，例如 `async_exec expects "command" to be a string`、`async_exec expects "timeout" to be a positive number of milliseconds when given, got ...`、`async_timeout expects "ms" to be a positive number of milliseconds, got ...`、`async_timeout expects "label" to be a string when given, got ...`、`async_cancel expects "task_id" to be a non-empty string, got ...`。
- 需发起任务的两个工具需要会话：`ctx.session_id` 缺失时 `AsyncExecTool` 与 `AsyncTimeoutTool` 抛出错误（`async_exec needs a session to deliver its result to, and this call has none: an executor without an inbox (one-shot) can never take it back`，`async_timeout` 的文案同理）。

## 结果回投

- 命令结束时，`async_exec` 把结果推入发起会话的收件箱：`priority: "high"`、`source: { kind: "tool", label: "async_exec" }`。正文为 JSON，包含 `task`、`task_id`、`command`、可选的 `timeout`、`message`，以及命令输出字段（`stdout`、`stderr`、`exitCode`、`killed`、`terminated`，截断时另有 `truncated`）；输出超过 `max_tool_output` 时为 `outputTooLarge`、`warning`、`files` 与头尾预览。
- `message` 说明结束方式：正常结束、因超时被杀、被中止、输出超过内存上限或没有退出码。文案随宿主语言，例如中文源串为 `命令「{command}」已结束，退出码为 {code}。`，英文为 `Command "{command}" finished with exit code {code}.`。
- 定时器到期时，`async_timeout` 推入的正文为 JSON：`{"task":"async_timeout","task_id":"async_timeout-2","ms":<n>,"label":"...","message":"..."}`（设了标签时才有 `label`）；`message` 的中文源串为 `时间到了：定时器「{task_id}」设定的 {ms}ms 已到期`，英文为 `Time is up: timer "{task_id}" was set for {ms}ms and has fired.`。
- 投递失败时结果被丢弃并记录告警：会话已不存在或没有 agent 时为 `[async-tasks] [async_exec] 结果无法送达会话「{session_id}」（该会话没有 agent）；已丢弃`；收件箱拒收时为 `[async-tasks] [async_exec] 结果无法送达会话「{session_id}」（{why}）；已丢弃`。
- 命令执行复用内置工具的 `runCommand`：非 Windows 使用 `/bin/sh -c`，Windows 使用 `powershell.exe -NoProfile -NonInteractive -Command`；超时或取消时终止整个进程组；内存中的输出上限为 16 MiB。
- `async_timeout` 的 `ms` 无上限：超过 2147483647 毫秒时按该值分段计时。

## 取消与会话生命周期

- `app.asyncTasks.cancel(task_id, session_id?)` 取消仍在进行中的任务并返回 `true`；任务已结束或不存在时返回 `false`，给了 `session_id` 且任务属于别的会话时也返回 `false`。`async_exec` 通过 `AbortSignal` 终止进程组，`async_timeout` 清除定时器。`async_cancel` 走的就是它，带上发起调用的会话，返回 `{"task_id":"...","cancelled":true|false}`。
- 会话停止或终止（agent 的 `stop` / `kill`）时，本模块取消该会话尚未结束的任务，并记录 `[async-tasks] 会话「{session_id}」已停止：{count} 个任务已取消`（终止时为「已终止」）。

## 正在跑的任务清单

- `app.asyncTasks.tasksOf(session_id)` 返回该会话正在进行中的任务：命令为 `{ kind: "exec", task_id, command }`，定时器为 `{ kind: "timeout", task_id, ms, label? }`（设了标签时才有 `label`）。
- 清单通过会话更新帧 `_async_tasks`（`tasks`）发给订阅 `session.update` 的客户端：订阅一开始先发一版当前清单（没有任务时为空数组），任务开始、结束或取消时再公布一版。公布失败时记一行告警（`[async-tasks] 会话「{session_id}」的任务清单未能公布：{why}`）。

## 使用与配置

```ts
app.use(new AsyncTasksPlugin());
```

- 可选插件，`agents-host` 已装配；在 `app.start()` 之前登记。
- 插件不声明 `requires` 或 `needs`；投递结果时使用预装插件提供的 `app.sessions`，输出上限读取 `app.settings` 的 `max_tool_output`。通过 `AppDeps.without` 排除 `session` 或 `settings` 插件时，任务结果无法投递。
- 权限维度为 `permissions.tools`，两个工具名均不带前缀。

## 与其他模块的关系

- [内置工具](builtin-tools.md)：`exec` 的 `timeout` 上限为 10000 毫秒，更长的命令使用 `async_exec`；两者共用命令执行与输出保护。
- [会话](../../host/guide/sessions.md)：收件箱与输入、输出闸；输入暂停时 `push` 抛错，本模块的结果按投递失败丢弃。
- [能力概览与权限](../../host/guide/capabilities.md)：域检查与一次性调用的排除规则。

## 相关链接

- [插件](index.md)
- [工具](../../host/guide/capabilities.md)
