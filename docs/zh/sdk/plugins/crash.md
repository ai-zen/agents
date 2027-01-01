# 崩溃现场（crash）

`CrashPlugin`（id `crash`）在会话因错误结束（`session.agentFailed` 事件）时，把出错时的消息与错误信息写成一份转储文件，并向该会话推送一条通知。需要在事后查看排障现场时安装该插件。

## 提供内容

| 项 | 值 |
|---|---|
| 导出 | `CrashPlugin`；`CRASH_DUMP_NOTICE_CODE` 的值即 `crash-dump` |
| 插件 id | `crash` |
| 事件 | 订阅 `session.agentFailed`；`session_id` 取不到、或该会话当前没有运行中的 Agent 时不处理 |
| 通知 | `crash-dump`（`warning`），每次失败替换该会话原有的同码通知 |
| 服务、路由、设置项、管线 | 无 |
| `requires` / `needs` | 无 |

## 转储文件

文件写入 `<数据根>/v2/logs/crash/<session_id>-<时间戳>.json`：目录按需创建，文件名中的会话 id 只保留 `A-Za-z0-9._-`，其余字符替换为 `_`，时间戳取 `clock.now()`。文件内容：

| 字段 | 内容 |
|---|---|
| `captured_at` | 写入时刻的 ISO 时间字符串 |
| `session_id` | 会话 id |
| `error` | `name`、`message`、`stack`；`AgentError` 另带 `code`；有 `cause` 时一并记录（同为 Error 时展开，否则转为字符串） |
| `messages` | 失败时该会话的全部消息（`Error` 实例按上一行的形式展开） |

失败消息对应的错误优先取该条消息上附带的 Error，取不到时使用事件带来的 `code`、`reason` 与 `message_id`。写入失败时只记录一行日志（`Cannot write the crash dump of session "{session_id}" under "{dir}": {why}`），不推送通知。

## 通知

转储成功后推送一条 `warning` 级通知，`duration_ms` 为 `null`，正文为：

```
The session encountered an error; a crash capture was written to {path}, containing the messages at the time of the failure and the error.
```

同一会话再次失败时，先清除原有的 `crash-dump` 通知再推送新的一条，因此该会话始终只保留一条指向最新文件的记录。上报失败时记录一行日志（`Cannot report the crash dump "{file}" of session "{session_id}": {why}`）。

## 与其他模块的关系

- 转储目录位于数据根的 `logs/` 下，与宿主日志 `logs/app.log` 同处一层（见[运行环境](../../host/reference.md)）。
- 通知写入该会话的通知列表（由[通知（notice）](notice.md) 提供）；会话记录已不存在时不再上报。
- [插件](index.md)：插件接口与内置插件清单。

## 相关链接

- [运行环境](../../host/reference.md)
- [会话](../../host/guide/sessions.md)
- [插件](index.md)
