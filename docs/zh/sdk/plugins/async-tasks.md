# 后台任务（async-tasks）

`AsyncTasksPlugin` 挂载 `app.asyncTasks` 并注册来源 `async-tasks`，为会话提供 `async_exec` 与 `async_cancel`：调用立即返回，命令结束时结果以高优先级消息推回发起该任务的会话。需要执行超出 `exec` 时限的命令时装配该插件。

## 提供内容

| 项 | 值 |
|---|---|
| 导出 | `AsyncTasksPlugin`、`AsyncTasks`（`app.asyncTasks` 的类型） |
| 插件 id | `async-tasks` |
| 来源 id | `async-tasks` |
| 服务 | `app.asyncTasks`：`exec`、`cancel(task_id, session_id?)`、`tasksOf(session_id)` |
| 候选维度 | `tools` |
| 路由、设置项、应用事件 | 无 |
| `requires` / `needs` | 无 |

## 工具

| 工具 | 作用 | 参数 | 所需域 |
|---|---|---|---|
| `async_exec` | 在后台执行一条命令，立即返回任务 id | `command`、`cwd`（`null` 表示当前工作目录）、`timeout`（正整数毫秒，`null` 表示不超时） | `asyncTasks` |
| `async_cancel` | 取消仍在进行中的任务 | `task_id`（工具返回的任务 id） | `asyncTasks` |

- 两个工具都声明 `requires: "asyncTasks"`，即要求 `app.asyncTasks` 存在（由本插件提供）；未安装本插件时装配报告记为 `missing-domain`（`asyncTasks`）。
- 一次性调用（`one-shot`）不提供这两个工具；人类会话与子会话不受此限制，见[能力概览与权限](../../host/guide/capabilities.md)。
- 立即返回的 JSON：`async_exec` 为 `{"started":true,"task_id":"async_exec-1","command":"...","note":"..."}`，给出 `timeout` 时附带该字段；`async_cancel` 为 `{"task_id":"...","cancelled":true|false}`。任务 id 由工具名与模块内的递增序号组成。
- 参数不合法时返回文本，例如 `async_exec expects "command" to be a string`、`async_exec expects "timeout" to be a positive number of milliseconds when given, got ...`、`async_cancel expects "task_id" to be a non-empty string, got ...`。
- 需发起任务的 `AsyncExecTool` 需要会话：`ctx.session_id` 缺失时抛出错误（`async_exec needs a session to deliver its result to, and this call has none: an executor without an inbox (one-shot) can never take it back`）。

## 结果回投

- 命令结束时，`async_exec` 把结果推入发起会话的收件箱（`priority: "high"`、`source: { kind: "tool", label: "async_exec" }`）。正文为 JSON，包含 `task`、`task_id`、`command`、可选的 `timeout`、`message`，以及命令输出字段（`stdout`、`stderr`、`exitCode`、`killed`、`terminated`，截断时另有 `truncated`）；输出超过 `max_tool_output` 时为 `outputTooLarge`、`warning`、`files` 与头尾预览。
- `message` 说明结束方式：正常结束、因超时被杀、被中止、输出超过内存上限或没有退出码。文案以英文源串写出、随宿主语言翻出，例如 `Command "{command}" finished with exit code {code}.`。
- 投递失败时结果被丢弃并记录告警：会话已不存在或没有 agent 时为 `[async-tasks] [async_exec] result could not be delivered to session "{session_id}" (it has no agent); dropped`；收件箱拒收时为 `[async-tasks] [async_exec] result could not be delivered to session "{session_id}" ({why}); dropped`。
- 命令执行复用内置工具的 `runCommand`：非 Windows 使用 `/bin/sh -c`，Windows 使用 `powershell.exe -NoProfile -NonInteractive -Command`；超时或取消时结束整棵进程树（非 Windows 先向进程组送 `SIGTERM`，2 秒内未退出再送 `SIGKILL`；Windows 用 `taskkill /T /F`）；内存中的输出上限为 16 MiB。

## 取消与会话生命周期

- `app.asyncTasks.cancel(task_id, session_id?)` 取消仍在进行中的任务并返回 `true`；任务已结束或不存在时返回 `false`，给了 `session_id` 且任务属于别的会话时也返回 `false`。`async_exec` 通过 `AbortSignal` 结束仍在运行的命令，结果带着命令在此之前产生的输出交回，`terminated` 为 `aborted`。`async_cancel` 走的就是它，带上发起调用的会话，返回 `{"task_id":"...","cancelled":true|false}`。
- 会话停止或终止（agent 的 `stop` / `kill`）时，本模块取消该会话尚未结束的任务，并记录 `[async-tasks] session "{session_id}" stopped: {count} task(s) cancelled`（终止时为 `killed`）。

## 正在跑的任务清单

- `app.asyncTasks.tasksOf(session_id)` 返回该会话正在进行中的任务：`{ task_id, command }`。
- 清单通过会话更新帧 `_async_tasks`（`tasks`）发给订阅 `session.update` 的客户端：订阅一开始先发一版当前清单（没有任务时为空数组），任务开始、结束或取消时再公布一版。公布失败时记一行告警（`[async-tasks] the task list of session "{session_id}" could not be announced: {why}`）。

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
