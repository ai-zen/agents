# Crash capture (crash)

`CrashPlugin` (id `crash`) writes the messages and the error of a session that failed (`session.agentFailed`) into a dump file and pushes one notice to that session. Install it when a record of a failure should be kept for later investigation.

## What it provides

| Item | Value |
|---|---|
| Exports | `CrashPlugin`; `CRASH_DUMP_NOTICE_CODE` is `crash-dump` |
| Plugin id | `crash` |
| Events | Subscribes to `session.agentFailed`; nothing is done when no `session_id` can be read, or when the session has no running agent |
| Notices | `crash-dump` (`warning`), replacing the previous notice of that code in the session |
| Services, procedures, settings, pipeline | None |
| `requires` / `needs` | None |

## The dump file

Files land in `<data root>/v2/logs/crash/<session_id>-<timestamp>.json`: the directory is created as needed, the session id in the file name keeps only `A-Za-z0-9._-` (anything else becomes `_`), and the timestamp is `clock.now()`. The file holds:

| Field | Content |
|---|---|
| `captured_at` | ISO time string of the moment of writing |
| `session_id` | The session id |
| `error` | `name`, `message`, `stack`; an `AgentError` carries `code` as well, and a `cause` is recorded too (expanded when it is an Error, otherwise turned into a string) |
| `messages` | All messages of the session at the time of the failure (`Error` values are expanded as in the row above) |

The error recorded prefers the Error attached to the message named by the event; when there is none, the `code`, `reason` and `message_id` the event carries are used. A failed write is only logged (`Cannot write the crash dump of session "{session_id}" under "{dir}": {why}`), with no notice.

## The notice

After a successful dump one `warning` notice is pushed with `duration_ms: null` and this text:

```
The session encountered an error; a crash capture was written to {path}, containing the messages at the time of the failure and the error.
```

When the same session fails again, the previous `crash-dump` notice is cleared before the new one is pushed, so a session always keeps exactly one notice, pointing at the newest file. A failed report is logged (`Cannot report the crash dump "{file}" of session "{session_id}": {why}`).

## Relations to other modules

- The crash directory sits under the `logs/` directory of the data root, next to the host log `logs/app.log` (see [Runtime](../../host/reference.md)).
- Notices go into the notice list of that session, provided by [Notice (notice)](notice.md); nothing is reported once the session record is gone.
- [Plugins](index.md): the plugin interface and the built-in plugin list.

## Related links

- [Runtime](../../host/reference.md)
- [Sessions](../../host/guide/sessions.md)
- [Plugins](index.md)
