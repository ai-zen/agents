# Notice plugin (notice)

The `notice` plugin provides `app.notices`: it stores the notices raised by the host and by plugins, and hands them out or clears them per session; it also mounts the `notice.list`, `notice.clear` and `notice.delete` procedures. It is preinstalled on `App`. Notices are kept in the database and pushed to clients subscribed to the session update stream.

## What it provides

| Item | Content |
|---|---|
| Exports | `NoticePlugin`, `Notices`, `noticeRoutes`, `noticeRowSchema` and the types `NewNotice`, `NoticeLevel`, `NoticeRow` from the package root; the plugin directory also exports the type `NoticeDeps` |
| Plugin id | `notice` |
| Service field | `app.notices` (`Notices`) |
| Routes | `notice.list`, `notice.clear`, `notice.delete` (`noticeRoutes`) |
| Events | `notice.changed`, `notice.cleared` |
| Tables | `notices` (`id`, `payload`, generated columns `session_id` and `created_at`, indexes `notices_order` and `notices_session`) |
| Settings | Registers no field |

`install` creates the `Notices` instance, puts it on `app.notices` and adds `noticeRoutes` to `app.routes`.

## Notice rows

| Field | Meaning |
|---|---|
| `id` | Notice id |
| `level` | `info` / `success` / `warning` / `error` |
| `code` | Code chosen by the caller (for example `config-recovered`, `database-archived`) |
| `session_id` | Optional, the owning session |
| `message` | Text supplied by the caller; this plugin does not translate it |
| `duration_ms` | Elapsed time in milliseconds, or `null` |
| `created_at` | Millisecond timestamp |

## Service methods

| Method | Effect |
|---|---|
| `push(input)` | Stores a notice and returns the row; when `session_id` is present and that session is running, a `_notice` session update is sent as well |
| `list(session_id?)` | Lists all notices without an argument and that session's notices with one; ordered by `created_at` descending, then `id` |
| `clear(session_id?)` | Clears all notices without an argument, or that session's notices with one; returns how many rows were cleared |
| `clearOne(id)` | Deletes one notice and returns it; `undefined` when it does not exist |

`push` emits `notice.changed` (`noticeId`, `level`, `code`, `session_id`); `clear` emits `notice.cleared` (`session_id`), and `notice.cleared` emitted by `clearOne` also carries `noticeId`. When a notice has no session, `session_id` is `null`.

## Procedures

| Procedure | Input | Output |
|---|---|---|
| `notice.list` | `{ session_id? }` | `{ notices }` |
| `notice.clear` | `{ session_id? }` | `{ cleared }`: how many notices were cleared |
| `notice.delete` | `{ noticeId }` | `{ changed }`: `true` when that id existed and was removed |

## Where notices come from

- Start-up notices are pushed by `app.start()` once the plugins are installed: `config-recovered` when a configuration file could not be read and was archived, and `database-archived` when a database of a different structure version was archived. Both are `warning` and require the `notices` service to be present.
- Crash dumps (`crash-dump`), guard blocks (`guard-blocked`), handoff documents and cancelled or failed handoffs (`handoff-document`, `handoff-cancelled`, `handoff-failed`) and agent definition reloads (`agent-reloaded`) are written by the respective plugins through `push`.
- Deleting a session removes that session's notices, done by the session plugin inside its delete flow.

## Text and language

A notice's `message` is written into the row in the language the caller used, and is returned as it was stored; it does not follow a later language switch. Call `app.translator` on the writing side when the text should follow the language; for the language of a session context see [Plugin text](i18n.md).

## Uninstalling

The plugin has no `uninstall`: `app.unuse("notice")` and `app.stop()` remove the `notice.*` routes and the `app.notices` field, while stored notices remain in the database. Without the plugin, `app.start()` skips the start-up notices, and other plugins fail when pushing a notice because `app.notices` is `undefined`.

## Related pages

- [Plugins](index.md): the plugin interface and assembly order
- [Sessions](../../host/guide/sessions.md): the `_notice` update and session deletion
- [SQLite store](sqlite-store.md): the `notices` table and the start-up notice after archiving
- [Plugin text](i18n.md): registering translations for notice text
- [Runtime environment](../../host/reference.md): crash dumps and logs under `logs/`
