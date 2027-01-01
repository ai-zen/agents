---
title: Sessions
description: "Workspaces and sessions, delivering and queueing messages, state control, model resolution and thinking levels, memory, thresholds and automatic handoff, attendance, peer sessions"
locale: en
---

# Sessions

This page shows how to create and use sessions: workspaces, message delivery, the queue and its gates, terminating and withdrawing, models and thinking levels, context and memory, thresholds and automatic handoff, and peer sessions. For the full list of session procedures and fields see the [session plugin reference](../../sdk/plugins/session.md); for the details of handoff and thresholds see the [handoff plugin reference](../../sdk/plugins/handoff.md) and the [guard plugin reference](../../sdk/plugins/guard.md).

## Workspaces

A workspace binds a directory to an id; sessions belong to a workspace, and relative paths and `@` completion in tools are resolved against that directory.

| Task | Procedure | Notes |
|---|---|---|
| Bind a directory | `workspace.ensure { cwd, name? }` | `cwd` is resolved to an absolute path and must be an existing directory (otherwise `cwd-not-directory`); an existing record is returned as it is, and `name` defaults to the directory name |
| List and rename | `workspace.list` / `workspace.rename { workspace_id, name }` | `workspace.list` returns `{ workspaces }` |
| Remove | `workspace.remove { workspace_id }` | Removes the sessions under it as well |
| File list | `workspace.files { workspace_id, query? }` | Used for `@` completion; returns `state: "scanning" \| "ready"` |
| Refresh | `workspace.reload { workspace_id, tool_change? }` | Re-reads configuration and agent definitions and rescans tools, skills and MCP servers; with `tool_change: "refresh"` the frozen tool list of running sessions is replaced with the current one (default `hint`: keep the list and append a diff message); see [Capabilities and permissions](./capabilities.md) |

## Creating a session

```
session.create { workspace_id, agent_id? }  →  { session }
```

Without `agent_id`, the agent definition named by the `default_agent` setting is used. When `default_agent` is empty or names a definition that does not exist, the session is still created, but its record carries a placeholder id: after waking it has no system prompt and no permissions (the log explains this, and `settings.set` sets `default_agent`). The model is resolved at creation time and written to the record as `model_id`; `name` starts as an ISO time string and `name_source` as `default`. A new session is not awake (`alive: false`) and cannot take messages; `session.wake` assembles the model, tools and prompt and starts it, while `session.resume` wakes the session and additionally accepts a `system_prompt` (the route itself takes `session_id` only).

## Sending messages

```
session.push { session_id, content, priority?, source?, idempotency_key? }  →  { session_id, message_id }
```

- `content` is a string or an array of content blocks (text and images).
- `priority` is `high` (the default) or `low`: a `high` message may be taken in the gap between tool calls of the current batch, while `low` waits until the whole batch has finished.
- Without `source` the message is recorded as the user's own; a non-empty label records it as an automatic push under that label. An empty string is a usage error.
- `idempotency_key` is 1 to 255 characters: delivering the same body under the same key adds no second message, and the same key with a different body is a conflict.

`/low <text>` in the terminal client sends one message at low priority. When the target session has no running agent, the call returns `session-missing`; with the input gate closed it returns `input-paused`.

## The queue and its gates

The session state is `working` (a batch is running), `pending` (the queue holds input waiting to be taken) or `idle` (nothing to do); the session view additionally carries `queued` and `alive`. Two gates are available: the input gate decides whether new deliveries are accepted, and the output gate decides whether messages are taken from the queue.

| Task | Procedure | Notes |
|---|---|---|
| Inspect the queue | `session.inbox { session_id }` | Returns `{ entries }` |
| Clear the queue | `session.clearInbox { session_id }` | Returns how many entries were cleared |
| Toggle the gates | `session.gates { session_id, input_paused?, output_paused? }` | Returns the updated session view |
| Continue | `session.continue { session_id }` | Opens the output gate so that queued input is taken; returns `{ session }` |

## Cancelling, withdrawing and tidying up

| Procedure | Purpose |
|---|---|
| `session.cancel` | Interrupts the request in flight; queued entries are kept and can be continued afterwards |
| `session.close` | Ends the agent and invalidates the queue; the record and history remain and `session.wake` continues from there |
| `session.delete` | Removes the session record, messages and assets; irreversible |
| `session.rewind { message_id }` | Withdraws everything from that message on and returns the withdrawn content and count; `session-missing` when the session is not running, `session-busy` while a round is still running, and `input-invalid` when the point is not a user message |
| `session.rename { session_id, name }` | Returns `input-invalid` when the name is empty after trimming |
| `session.pin { session_id, pinned? }` | Without `pinned`, the current state is toggled |
| `session.retitle { session_id }` | Asks the model for a new name based on the conversation; returns `{ session }` (the new name and `name_source: "auto"` are on the row, plus `why` — `model-gave-nothing` or `row-changed` — when no name was produced) |

Automatic naming runs after a round finishes successfully, and only for sessions whose name is still the initial ISO time string, whose `name_source` is `default` and which have exactly one user message; it is controlled by the `auto_title` setting, uses `naming_model` (the session's own model when that is unset) and sends one non-streaming request asking for a name of at most 60 characters and 6 words. `session.retitle` is a separate, explicit request: it is not restricted by `name_source`, so a session you renamed yourself can still be re-titled. `session.cost` returns the number of messages and assets under the session.

## Model resolution and thinking levels

A session resolves its model in three levels: **the session's `model_id`, then the agent definition's `model_id`, then the `default_model` setting**. When none of the three resolves, the call returns `model-missing`; a model that is not in the catalog or an endpoint without `base_url` also returns `model-missing`, and a `family` that is not supported yet returns `model-family-unsupported`.

The thinking level is resolved the same way: **the session's `reasoning_level`, then `model_params.reasoning_level` on the agent definition, then `default_params.reasoning_level` on the model**. The kernel accepts `off`, `minimal`, `low`, `medium`, `high`, `xhigh` and `max`; a value the kernel does not accept is not used, a warning is logged, and the request is sent as if no level were set.

```
session.setModel { session_id, model_id?, reasoning_level? }  →  { session }
```

Setting a level on a model that declares no thinking levels returns `reasoning-level-unavailable`, and a level that is not in the model's declared list returns `reasoning-level-invalid`. Passing neither argument is a usage error.

## Context and memory

The history of a session is fixed at creation and only appended to afterwards: a copy of the `messages` of the agent definition; for a root session (`lineage` is `null`) a hidden memory message; one hidden system message on every session (root and child alike) stating its own session id (`Your session id is <id>.`, source label `session id`); and one more hidden message when the caller provides a `system_prompt`. The prefix never changes, so the provider can hit its prefix cache. A one-shot call (`session.runOnce`) has no session and receives no session id message.

The memory file is `<data root>/v2/memory/memory.md` and is **read once, when the session is created**; the first 4096 characters are used and the truncation is stated when the file is longer. The memory message also tells the model that changes to the memory take effect in sessions created afterwards, not in the current one. To make a change take effect immediately, create a new session or run a handoff on a root session (a handoff reads the memory again). A session created by another session (`lineage` is not `null`) receives no memory message, neither at creation nor at a handoff.

After you change an agent definition, the host sends a `agent-reloaded` notice to the running sessions under that definition and restarts them with the new one: the round in progress is interrupted and queued messages are kept; the new system prompt applies only to sessions created afterwards.

## Thresholds and automatic handoff

Both thresholds count absolute tokens and are compared against the `usage.prompt_tokens` of the latest assistant message: the handoff line has a factory value of `400000` and the guard line `800000`. The order of precedence is **thresholds on the session, then `token_thresholds` on the agent definition, then the factory values**. When usage reaches the guard line, the next request is blocked with a message stating how much was used and what the threshold is (`This request was not sent: the input used {used} tokens, exceeding the guard threshold of {guard}. Switch models, hand off this session, or clear the history, then try again.`). The guard is provided by the `guard` plugin, which `agents-host` installs; a host you assemble yourself blocks no request unless that plugin is installed.

- Write `token_thresholds: { handoff: 400000, guard: 800000 }` in the agent definition. With `handoff` installed, `handoff` must be a number; with `guard` installed, `guard` must be a number (a missing number returns `agent-thresholds-missing`); when both are given, `handoff` must be lower than `guard` (otherwise `agent-thresholds-inverted`).
- Override them for one session with `session.updateThresholds { session_id, handoff_threshold, guard_threshold }`; both threshold fields must be sent (pass `null` to restore the definition or factory value for that field).

Automatic handoff is decided by the `ext.handoff.auto_handoff` switch on the session, which is `off`, `on` or `smart`; it defaults to `off` for a root session and to `smart` for a session created by another session. When the session is idle and usage is above the handoff line but below the guard line: with `on`, a self handoff starts directly (`mode: "self"`); with `smart`, an unattended session starts a self handoff directly while an attended session gets a form placed on it asking how to hand off; with `off`, that form is placed regardless of attendance. The form offers a self handoff, an independent handoff or no handoff (`blocking: false`), and a session that has chosen "no handoff" is not asked again. The switch is changed with `session.updateAutoHandoff { session_id, auto_handoff }`.

To start a handoff yourself:

```
handoff.start { session_id, mode? }  →  { session }
```

`mode` is `self` (the default) or `summary`, and decides who writes the document: `self` has the session's own agent write it after stopping its current work, so it can verify the state on disk with tools; in that round only `write` to the handoff document is allowed, and other write tools (`edit`, `batch_edit`) are blocked with a reason. `summary` starts a separate call that gives the serialised history to the model and uses none of the session's tools. Once the document is written the session swaps: history other than the preset messages moves into a new archive session and the current session continues. Running `/handoff` with no arguments makes the client ask which mode to use first. Starting a handoff requires the session to be idle with an empty queue, otherwise `handoff-busy` is returned; a closed output gate does not block it, and the gate is reopened once the handoff completes. `handoff.status` reports the state as `{ session }` (`handing_off` is on the session view) and `handoff.cancel` leaves the handoff state and returns `{ session }`.

After a swap: the current session keeps the preset messages, one hidden breakpoint message pointing at the document, a freshly read memory (root sessions only), a hidden session id message re-inserted into the context (`Your session id is <id>.`, stating the current session's own id), and a high-priority note (source label `handoff-resume`, stating the archived session id and, when present, the earlier chain) asking the agent to read the document before continuing. The history that moved out lives in a new archive session (same workspace, same model, same `lineage`, `name_source` set to `handoff`, taking no new messages), and one searchable system message is appended to the tail of its history: `This session has been archived; its session id is <archived_id>.` (source label `archive`). The swap also refreshes the frozen tool list to the current assembly (earlier tool-changed notes moved out with the old history). The document is written to `<working directory>/.ai-zen/handoffs/<YYYYMMDD-HHMMSS>.md`, and anything under 400 bytes counts as not written.

A swap also writes the archive pointer (no schema migration): the new archived session row carries `archived_at` (the moment of the swap) and `handoff_from` (the id of the earlier archive, `null` when there is none); the current session row's `handoff_from` points at that new archive id, and following `handoff_from` backwards walks the whole archive chain. The resume note states the archived session id taken over this time and, when present, the earlier chain, and mentions that `find_session_content` / `read_session_content` can search and read those old sessions. The archive note at the tail of the archived session is not hidden, so `find_session_content` finds it and `read_session_content` reads it; the current session's own id is given by the session id message in its context, and the resume note does not repeat it.

Archive sessions live in the same `sessions` / `session_messages` records as any other session, and `session.list` lists them as usual. The boundary of "everything stays" is deletion: `session.delete` and `workspace.remove` delete the archive sessions and messages under them as well, and assets are kept only while some session still references them.

## Attendance

The `attended` field of the session view tells whether someone is attending the session right now. It lives in memory only, is never written to the session record, and defaults to `false`.

| Operation | Procedure | Notes |
|---|---|---|
| Set or release | `session.attend { session_id, attended }` | Returns `{ session }`; the caller's connection is its identity |

- Clients set it while the user is talking to that session directly and release it when they leave.
- Several connections may attend the same session at once; it counts as attended until all of them release it. When a connection drops, the host clears every attendance that connection held. `session.close` and `session.delete` clear the session's attendance as well.
- With attendance in place: a session whose automatic handoff switch is `smart` gets the asking form instead of a direct handoff; and while the setting `attend_silences_reply` is `true` (the default), a child session's answers are no longer delivered back to the session that created it (see [Peer sessions](#peer-sessions)); with `false` they are delivered as usual.

## Child reclaim

A session that is not a root session and is a leaf of the live session tree (it has no live child sessions) is reclaimed once it has been idle for longer than the `child_reclaim_minutes` setting: only its running agent is stopped (the same effect as `session.close`), while the session record, messages and history stay and the session can be woken again when needed. Sessions that are working, attended or handing off are not reclaimed, and a root session is never reclaimed however long it stays idle. Once a child session is reclaimed, the sessions that ran under it become leaves and start counting from that moment. The setting is in minutes, defaults to `10`, and `0` disables reclaim.

Manual reclaim: `session.gc` (the terminal client's `/gc`) reclaims right away every non-root leaf child session that is idle, unattended and not handing off, regardless of the idle limit and of whether `child_reclaim_minutes` is `0`; root sessions are not touched. After a child session is reclaimed, the sessions above it become leaves on the next sweep.

## Peer sessions

A session can create another session to work in parallel, and can send a message to an existing session. The tools come from the `peer-sessions` plugin:

| Tool | Purpose |
|---|---|
| `create_session` | Creates a session and delivers one message (`prompt`, `agent_id`, `label`, `cwd`); returns as soon as the session exists; `cwd` names another existing directory to use as the new session's workspace (an existing workspace is reused, otherwise one is created); leaving it out uses the caller's workspace |
| `post_message` | Delivers one message to an existing session |
| `read_session_status` | Returns the current state and a one-line summary of the latest answer (cut at 300 characters) |
| `wake_session` | Wakes an idle session, optionally delivering one message |
| `update_session` | Changes a session's name or `lineage` (a new parent, or `null` to promote it to a main session); any session may update any session knowing the `session_id` |

The creator is the "owner": the new session's `lineage` points at the session that created it, and **its answers are delivered back to the owner automatically**, so the owner never polls; an attended child session is the exception (with `attend_silences_reply` on, the default) — while someone attends it, its answers stay there and are not delivered to the owner. When a message is sent to a session you do not own, the answer still goes to that session's owner and the sender can read the outcome once with `read_session_status`. Creating and sending are not limited by depth; when the model cannot be resolved, `create_session` and `wake_session` return `model-unresolved`, and messaging a session that has no agent or has been removed makes `post_message` return `dead` / `gone` / `paused`; `create_session` returns `agent-missing` when an explicit `agent_id` has no definition and `workspace-missing` when `cwd` is not an existing directory. One-shot calls (`session.runOnce`) have no session and are not offered these tools. For details see the [peer sessions reference](../../sdk/plugins/peer-sessions.md).
