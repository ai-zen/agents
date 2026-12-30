# Background tasks (async-tasks)

`AsyncTasksPlugin` mounts `app.asyncTasks` and registers the source `async-tasks`, giving sessions `async_exec` and `async_cancel`: the call returns at once, and when the command ends the result is pushed back into the session that started the task with high priority. Install the plugin when commands exceed the `exec` time limit.

## What it provides

| Item | Value |
|---|---|
| Export | `AsyncTasksPlugin`, `AsyncTasks` (the type of `app.asyncTasks`) |
| Plugin id | `async-tasks` |
| Source id | `async-tasks` |
| Service | `app.asyncTasks`: `exec`, `cancel(task_id, session_id?)`, `tasksOf(session_id)` |
| Candidate dimension | `tools` |
| Routes, settings, app events | None |
| `requires` / `needs` | None |

## Tools

| Tool | Purpose | Parameters | Required domain |
|---|---|---|---|
| `async_exec` | Runs a command in the background and returns a task id at once | `command`, `cwd` (`null` means the current working directory), `timeout` (positive milliseconds, `null` means no timeout) | `asyncTasks` |
| `async_cancel` | Cancels a task that is still running | `task_id` (the id a tool returned) | `asyncTasks` |

- Both tools declare `requires: "asyncTasks"`, that is `app.asyncTasks` must exist (this plugin provides it). Without the plugin the assembly report records `missing-domain` (`asyncTasks`).
- One-shot calls do not offer these two tools, while human and child sessions do; see [Capabilities overview and permissions](../../host/guide/capabilities.md).
- The immediate JSON answer is `{"started":true,"task_id":"async_exec-1","command":"...","note":"..."}` for `async_exec` (with `timeout` included when one was given), and `{"task_id":"...","cancelled":true|false}` for `async_cancel`. A task id is the tool name plus a counter inside the module.
- Invalid arguments answer with text, for example `async_exec expects "command" to be a string`, `async_exec expects "timeout" to be a positive number of milliseconds when given, got ...` or `async_cancel expects "task_id" to be a non-empty string, got ...`.
- `AsyncExecTool`, the tool that starts a task, needs a session: with `ctx.session_id` missing it throws (`async_exec needs a session to deliver its result to, and this call has none: an executor without an inbox (one-shot) can never take it back`).

## Result delivery

- When a command ends, `async_exec` pushes its result into the starting session's inbox with `priority: "high"` and `source: { kind: "tool", label: "async_exec" }`. The body is JSON with `task`, `task_id`, `command`, an optional `timeout`, `message` and the command output fields (`stdout`, `stderr`, `exitCode`, `killed`, `terminated`, plus `truncated` when cut); when the output exceeds `max_tool_output` the body carries `outputTooLarge`, `warning`, `files` and head/tail previews instead.
- `message` states how the command ended: normally, killed by the timeout, aborted, killed for exceeding the in-memory output cap, or ended without an exit code. When the notices service is present, every ending also writes a notice (`session_id` is the starting session, `code` is `async-task-finished` (exit code 0, `level: "info"`) or `async-task-failed` (`level: "warning"`), `message` is the same sentence as above, `duration_ms: null`) so clients can collect what needs attention. The wording follows the host language, for example `Command "{command}" finished with exit code {code}.` (Chinese source string: `命令「{command}」已结束，退出码为 {code}。`).
- A result that cannot be delivered is dropped and logged: if the session no longer exists or has no agent the log reads `[async-tasks] [async_exec] result could not be delivered to session "{session_id}" (it has no agent); dropped`; if the inbox refuses it the log reads `[async-tasks] [async_exec] result could not be delivered to session "{session_id}" ({why}); dropped`.
- Commands run through the built-in tools' `runCommand`: `/bin/sh -c` off Windows and `powershell.exe -NoProfile -NonInteractive -Command` on Windows; a timeout or cancellation kills the whole process group; the in-memory output cap is 16 MiB.

## Cancellation and session lifetime

- `app.asyncTasks.cancel(task_id, session_id?)` cancels a task that is still running and returns `true`; for a task that has ended or does not exist it returns `false`, and it returns `false` too when a `session_id` is given and the task belongs to another session. `async_exec` kills the process group through an `AbortSignal`. `async_cancel` goes through it with the session that made the call.
- When the session that started a task stops or is killed (the agent's `stop` / `kill`), the module cancels that session's unfinished tasks and logs `[async-tasks] session "{session_id}" stopped: {count} task(s) cancelled` (or `killed`).

## The list of running tasks

- `app.asyncTasks.tasksOf(session_id)` returns the tasks of that session that are still running: `{ task_id, command }`.
- The list is sent to clients subscribed to `session.update` as the `_async_tasks` session update (`tasks`): a subscription first receives the current list (an empty array when nothing is running), and a new version is published whenever a task starts, ends or is cancelled. A failed publication logs one warning (`[async-tasks] the task list of session "{session_id}" could not be announced: {why}`).

## Usage and configuration

```ts
app.use(new AsyncTasksPlugin());
```

- Optional plugin, assembled by `agents-host`; register it before `app.start()`.
- The plugin declares neither `requires` nor `needs`. Delivering results uses `app.sessions` from the preinstalled plugins, and the output limit is read from the `max_tool_output` setting. Excluding the `session` or `settings` plugin through `AppDeps.without` prevents task results from being delivered.
- The permission dimension is `permissions.tools`; neither tool name has a prefix.

## Relations to other modules

- [Built-in tools](builtin-tools.md): `exec` caps `timeout` at 10000 ms, so longer commands belong in `async_exec`; both share the command runner and output guard.
- [Sessions](../../host/guide/sessions.md): inboxes and the input/output gates; while input is paused `push` throws and a result is treated as undeliverable.
- [Capabilities overview and permissions](../../host/guide/capabilities.md): domain checks and the one-shot exclusion.

## Related links

- [Plugins](index.md)
- [Tools](../../host/guide/capabilities.md)
