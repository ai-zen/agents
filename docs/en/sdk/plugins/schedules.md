# Schedules (schedules)

`SchedulesPlugin` mounts `app.schedules`, registers the source `schedules` and offers the `schedule.create` / `schedule.list` / `schedule.update` / `schedule.delete` routes together with the four tools `schedule_create`, `schedule_list`, `schedule_update` and `schedule_delete`: a schedule delivers one message to a target session at a given time, or opens a new session for it. Users manage schedules from clients, and agents can schedule work for themselves. Install the plugin when messages or sessions should be triggered on a timetable.

## What it provides

| Item | Value |
|---|---|
| Export | `SchedulesPlugin`, `Schedules` (the type of `app.schedules`), `createScheduleTools`, `ScheduleSource`, plus `nextCronTime`, `parseCron`, `nextRunAfter`, `defaultTimezone`, the schemas (`scheduleRowSchema`, `scheduleTargetSchema`, `scheduleRuleSchema`, `scheduleRuleInputSchema`, `scheduleMissedSchema`, `scheduleStatusSchema`) and the tool name constants |
| Plugin id | `schedules` |
| Source id | `schedules` |
| Service | `app.schedules`: `create`, `list`, `get`, `update`, `delete`, `tick`, `start`, `dispose` |
| Candidate dimension | `tools`; all four candidates declare `requires: "schedules"` |
| Routes | `schedule.list`, `schedule.create`, `schedule.update`, `schedule.delete` (`scheduleRoutes`) |
| App events | `schedule.changed` (`schedule_id`, `action`: `created` / `updated` / `deleted` / `fired`) |
| Table | `schedules` (`id`, `payload`, generated columns `enabled`, `next_run_at`, `created_at`, index `schedules_next_run`; new in schema version 10, current schema version is 11) |
| `requires` / `needs` | `needs`: `sessions`, `workspaces`, `agents` |

`install` creates the `Schedules` instance and mounts it on `app.schedules`, registers the source and route table, and calls `start()` to arm a timer for the earliest next run in the store; `uninstall` calls `dispose()` and clears the timer.

## Schedule shape

| Field | Meaning |
|---|---|
| `id` | Schedule id |
| `target` | One of two kinds: `{ kind: "session", session_id }` delivers to an existing session; `{ kind: "new-session", workspace_id, agent_id }` opens a new session on every fire (`agent_id` `null` uses the workspace's default agent) |
| `message` | Message body, must not be empty |
| `rule` | One of three kinds: `{ kind: "at", at }` one-shot epoch milliseconds; `{ kind: "every", every }` fixed interval in positive integer milliseconds; `{ kind: "cron", expr, tz }` a five-field cron expression plus an IANA timezone |
| `missed` | Missed-run policy: `once` (default) or `skip` |
| `enabled` | Enable switch; a one-shot is disabled after it fires |
| `created_by` | The session that created it; `null` for a client-created schedule |
| `next_run_at` | Next run time in epoch milliseconds, or `null` when there is none |
| `last_run_at` | When it last fired (or was skipped) |
| `last_status` | Last outcome: `ok`, `error`, `skipped`, or `null` before any run |
| `last_error` | Last error or skip reason, or `null` |
| `created_at` / `updated_at` | Creation and last-change times |

### Computing the next cron time

- The expression has exactly five fields: `minute hour day-of-month month day-of-week`, and each field supports `*`, lists (`1,15`), ranges (`1-5`) and steps (`*/15`, `9-17/2`, `5/10`). Ranges are minute `0-59`, hour `0-23`, day of month `1-31`, month `1-12`, day of week `0-7` (`0` and `7` are both Sunday).
- When both day-of-month and day-of-week are restricted (neither is `*`), they match with the standard cron OR rule; when only one is restricted, that field decides.
- Local wall time in the given IANA timezone is converted to UTC milliseconds; when `tz` is absent the host's local timezone is used (`Intl.DateTimeFormat().resolvedOptions().timeZone`). An invalid expression, an unknown timezone, or a rule with no next occurrence is rejected with `schedule-invalid-rule` on create and update.
- Evaluation adds no runtime dependency and uses `Intl.DateTimeFormat` for local-time conversion. A local time skipped by a spring-forward DST gap is skipped; a local time repeated by a fall-back transition fires once for each occurrence in time order.
- The rule always yields the first occurrence strictly later than the given instant; a one-shot `at` must be later than creation (or the rule update), otherwise it is rejected with the same `schedule-invalid-rule`.

### Missed runs

When a scheduler tick (`tick`) finds an `enabled` schedule with `next_run_at <= now`, the grace window is 5 minutes:

- `missed: "once"` (default) and no more than 5 minutes past the scheduled time: catch up once, then advance to the next future slot.
- `missed: "skip"`: never catch up an overdue slot; advance to the next future slot and record `last_status: "skipped"` with `last_error` set to `Missed the scheduled time; skipped` (Chinese source: `错过预定时刻，已跳过`).
- More than 5 minutes past the scheduled time: `skip` skips it; `once` skips it too, unless the tick is the first one after the system resumed from suspend (sleep) or the first one after the host started — in those two cases `once` catches up once (with an info log line) and `skip` still skips.
- A skipped one-shot slot leaves `next_run_at` as `null` and sets `enabled` to `false`.

## Scheduling and delivery

- Scheduling runs inside the host process (the data-root single-instance lock guarantees there is only one host). `start()` recovers unfinished schedules from the store; a timer is re-armed for the earliest schedule after every create, update, delete and tick.
- No long one-shot timer: the timer waits at most 60 seconds at a time (`SCAN_INTERVAL_MS`) and scans for due schedules when it fires; if the earliest `next_run_at` lies within the next 60 seconds, a short timer is armed for the exact remaining milliseconds (near-precise firing). The timer is `unref`ed, and `dispose()`, plugin uninstall and host shutdown clear it.
- Timers do not run while the system is suspended (sleep); the first tick after wake finds the overdue schedules. Every tick compares how far the wall clock (`Date.now`, includes suspend time) and the monotonic clock (`performance.now`, excludes it) advanced; a difference of 10 seconds or more means the system just resumed from suspend (`SUSPEND_MIN_MS`); the first tick from `start()` follows the same catch-up rule.
- While any schedule is enabled, the host keeps an anti-sleep claim (setting `keep_awake`, default `true`; `false` leaves sleep entirely to the system power settings): on Linux a `systemd-inhibit --what=sleep --mode=block` process watched by the host pid, on macOS `caffeinate -i -w <host pid>`, on Windows a PowerShell process calling `SetThreadExecutionState(ES_CONTINUOUS | ES_SYSTEM_REQUIRED)`. All three stop idle system sleep only — the display can still turn off or lock. The claim is released when no enabled schedule is left or on `dispose()`.
- A due slot is claimed first: `last_run_at` is written and `next_run_at` advances to the next future slot (or `null`, with the schedule disabled, for a one-shot) before delivery starts, so a crash before delivery does not redeliver that slot after restart.
- Existing-session target (`kind: "session"`): when the session record is gone (deleted) the schedule is disabled (`enabled: false`, `next_run_at: null`) with `last_status: "error"` and the reason; otherwise the session is woken first if it has no agent and then receives the message.
- New-session target (`kind: "new-session"`): each fire creates a new session in the workspace (`lineage` `null`), wakes it and delivers the message; a missing workspace also disables the schedule with the reason.
- Delivery uses `session.push`: `priority: "high"`, `source: { kind: "system", label: "定时任务" }`, and `idempotency_key` set to `schedule:<schedule id>:<scheduled time>`.
- A failed delivery (wake failure, input gate closed, and so on) records `last_status: "error"` and `last_error` without retrying; a recurring schedule still advances to its next slot. Disabling due to a deleted target means no further slot fires.
- Every create, update, delete and fire result emits `schedule.changed` so clients can refresh their list.

## Procedures

| Procedure | Input | Output |
|---|---|---|
| `schedule.list` | none | `{ schedules }`: every schedule row |
| `schedule.create` | `{ target, message, rule, missed?, enabled? }` | `{ schedule }`; `created_by` is recorded as `null` |
| `schedule.update` | `{ id, target?, message?, rule?, missed?, enabled? }` | `{ schedule }` |
| `schedule.delete` | `{ id }` | `{ changed }`: `true` when the id existed and was deleted |

- `schedule.create` / `schedule.update` validate the target and rule before writing: a missing target session returns `session-missing`, a missing workspace `workspace-missing`, a missing agent `agent-missing`, an empty message `input-invalid`, and an invalid rule `schedule-invalid-rule`; `schedule.update` / `schedule.delete` return `schedule-missing` for an unknown id.
- Client routes ignore ownership: any client can list, update and delete any schedule.
- Changing the rule recomputes `next_run_at` from now; re-enabling a schedule whose `next_run_at` is missing or already past also recomputes it.

## Tools

| Tool | Purpose | Parameters | Required domain |
|---|---|---|---|
| `schedule_create` | Creates a schedule | `message`, `target` (`self` / `new-session`), `at`, `every`, `cron`, `timezone`, `missed`, `agent_id` (pass `null` for unused rule fields) | `schedules` |
| `schedule_list` | Lists the schedules created by the caller | none | `schedules` |
| `schedule_update` | Changes the message, rule, enabled switch or target of one of the caller's schedules | `schedule_id`, plus optional `message`, `target`, `agent_id`, `at`, `every`, `cron`, `timezone`, `missed`, `enabled` (`null` or absent keeps the current value) | `schedules` |
| `schedule_delete` | Deletes one of the caller's schedules | `schedule_id` | `schedules` |

- All four tools declare `requires: "schedules"`, that is `app.schedules` must exist (this plugin provides it); without the plugin the assembly report records `missing-domain` (`schedules`).
- One-shot calls do not offer these four tools, while human and child sessions do; see [Capabilities overview and permissions](../../host/guide/capabilities.md).
- `schedule_create`'s `target` defaults to `self` (the caller's own session); with `target: "new-session"` the new session opens in the caller's workspace with the agent recorded on the caller's session (`agent_id` may override it; `null` keeps the caller's agent). `timezone` `null` for a cron rule means the host's local timezone.
- The tools must be called from a session: with `ctx.session_id` missing they throw (the agent belongs to no session and has no schedules of its own).
- Ownership: list, update and delete only accept schedules with `created_by === ctx.session_id`; another session's schedules are invisible, and update/delete answer `{"found":false,...}`. A created schedule records the caller's session id in `created_by`.
- The answers are JSON: `schedule_create` answers `{"created":true,"schedule":{...},"hint":"..."}` or `{"rejected":"<code>","hint":"..."}`; `schedule_list` answers `{"schedules":[...],"hint":"..."}`; `schedule_update` answers `{"found":true,"schedule":{...},"hint":"..."}`, `{"found":false,"hint":"..."}` when missing or owned by another session, or `{"found":true,"rejected":"<code>","hint":"..."}` on validation failure; `schedule_delete` answers `{"found":true,"deleted":true}` or `{"found":false,"hint":"..."}`. Tool descriptions and `hint` texts are fixed English strings.

## Storage and migration

- The `Store` interface gains `schedules: SchedulesStore` (`get`, `put`, `list`, `delete`, all returning a `Promise`), implemented by both `MemoryStore` and `SqliteStore`.
- The SQLite schema version moves from 9 to 10 (current is 11); migration 9 → 10 creates the `schedules` table and the `schedules_next_run` index in a transaction without touching old tables, rolling back on failure. Schema versions 7, 8, 9 and 10 all migrate in place to 11; version 6 and below and unknown versions are still archived with a new empty database created.
- The latest result lives on the row itself (`last_status` / `last_error` / `last_run_at`); there is no separate run-history table.

## Usage and configuration

```ts
app.use(new SchedulesPlugin());
```

- Optional plugin, assembled by `agents-host`; register it before `app.start()`.
- `needs` is `sessions`, `workspaces` and `agents`; excluding the `sessions` plugin through `AppDeps.without` prevents this plugin from installing.
- The permission dimension is `permissions.tools`; none of the four tool names has a prefix.

## Relations to other modules

- [Sessions](../../host/guide/sessions.md): waking a target session, high-priority inbox delivery and `idempotency_key`.
- [Peer sessions](peer-sessions.md): the other tools with session ownership and one-shot exclusion.
- [SQLite store](sqlite-store.md): the `schedules` table and the schema 10 migration.
- [Capabilities overview and permissions](../../host/guide/capabilities.md): domain checks, one-shot exclusion and permission verdicts.
- [Plugins](index.md): the plugin interface and the built-in plugin list.

## Related links

- [Plugins](index.md)
- [Tools](../../host/guide/capabilities.md)
- [Sessions](../../host/guide/sessions.md)
