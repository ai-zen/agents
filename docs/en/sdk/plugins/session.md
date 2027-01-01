# Session plugin (session)

The `session` plugin provides `app.sessions`: reading and writing session rows, assembling and starting running sessions, delivering messages and queueing them, the live streams and one-shot runs (`runOnce`); it mounts the `session.*` route table. It is preinstalled on `App`. What sessions are, and what creating, delivering, the states and the live streams mean, is described in [Sessions](../../host/guide/sessions.md); this page covers what the plugin provides, what it stores and what it depends on.

## What it provides

| Item | Content |
|---|---|
| Exports | `SessionPlugin`, `Sessions`, `Session`, `sessionRoutes`, `sessionRowSchema`, `sessionViewSchema`, `sessionWireRowSchema`, `sessionWireRowOf`, `sessionToolsSchema`, `TOOLS_CHANGED_SOURCE_LABEL`, `sessionWatch`, `sessionWatchFrameSchema`, `sessionUpdateSchema`, `sessionUpdateFrameSchema`, `inboxEntrySchema`, `messageContentSchema`, `titleOutcomeSchema`, `lastPromptTokens`, `EXCERPT_CHARS`, `lastAssistantAnswer`, `lastAssistantExcerpt`, `CREATE_SESSION_TOOL`, `POST_MESSAGE_TOOL`, `READ_SESSION_STATUS_TOOL`, `WAKE_SESSION_TOOL`, and the types `SessionRow`, `SessionView`, `SessionWireRow`, `SessionNameSource`, `SessionTools`, `SessionUpdate`, `SessionUpdateFrame`, `StopReason`, `TitleOutcome`, `RowChange` from the package root; the plugin directory also exports the types `SessionsDeps`, `SessionDeps`, `SessionWatchFrame` |
| Plugin id | `session` |
| Service field | `app.sessions` (`Sessions`) |
| Routes | `session.create`, `session.rename`, `session.pin`, `session.setModel`, `session.retitle`, `session.rewind`, `session.cost`, `session.delete`, `session.wake`, `session.resume`, `session.list`, `session.push`, `session.inbox`, `session.clearInbox`, `session.cancel`, `session.continue`, `session.gates`, `session.close`, `session.attend`, `session.gc`, `session.history`, `session.context`, `session.open`, `session.update`, `session.watch`, `session.runOnce` (`sessionRoutes`) |
| Tables | `sessions`, `session_tools`, `session_messages` (with the FTS5 index `session_messages_fts`), `session_inbox` |
| Events | `session.created`, `session.changed`, `session.removed`, `session.agentCreated`, `session.agentRemoved`, `session.agentState`, `session.agentPaused`, `session.agentFailed`, `session.messageCreated`, `session.messageChanged`, `session.messageDelta`, `session.messageRemoved`, `session.inboxChanged`, `session.requestBlocked` |
| Settings | Registers no field; reads `default_agent`, `default_model`, `naming_model`, `auto_title`, `aborted_strategy` |

`install` creates the `Sessions` instance, puts it on `app.sessions` and adds `sessionRoutes` to `app.routes`. Both the one-shot route `session.runOnce` and the service method `app.sessions.runOnce` live in this plugin.

A session row optionally carries two fields: `handoff_from` (the archived session id left by the latest swap; on an archived row it points at the earlier archived session) and `archived_at` (only on archived rows, set to the moment of the swap). Both are `undefined` on older rows, `Sessions.patch` accepts both, and their changes are reported in `session.changed`.

The `attended` field of a session view is in-memory state — whether anyone is attending the session — and is never written to the session row; see [attendance](../../host/guide/sessions.md#attendance).

## Procedures

| Procedure | Input | Output |
|---|---|---|
| `session.create` | `{ workspace_id, agent_id? }` | `{ session }` (session view) |
| `session.rename` | `{ session_id, name }` | `{ session }` (session view); a `name` that is empty after trimming answers `input-invalid` |
| `session.pin` | `{ session_id, pinned? }` | `{ session }` (session view); omitting `pinned` flips the flag |
| `session.setModel` | `{ session_id, model_id?, reasoning_level? }` | `{ session }` (session view) |
| `session.retitle` | `{ session_id }` | `{ session }` (session view; the new name and `name_source` are on the row), plus `why` (`model-gave-nothing` / `row-changed`) when no name was produced |
| `session.rewind` | `{ session_id, message_id }` | `{ content, removed }` |
| `session.cost` | `{ session_id }` | `{ message_count, asset_count }` |
| `session.delete` | `{ session_id }` | `{ message_count, asset_count, inbox_count, session_count }` |
| `session.wake` | `{ session_id }` | `{ session }` (session view) |
| `session.resume` | `{ session_id }` | `{ session }` (session view) |
| `session.list` | `{ workspace_id? }` | `{ sessions }` (session views) |
| `session.push` | `{ session_id, content, idempotency_key?, priority?, source? }` | `{ session_id, message_id }` |
| `session.inbox` | `{ session_id }` | `{ entries }` |
| `session.clearInbox` | `{ session_id }` | `{ cleared }` |
| `session.cancel` | `{ session_id }` | `{ session }` (session view) |
| `session.continue` | `{ session_id }` | `{ session }` (session view) |
| `session.gates` | `{ session_id, input_paused?, output_paused? }` | `{ session }` (session view) |
| `session.close` | `{ session_id }` | `{ session }` (session view) |
| `session.attend` | `{ session_id, attended }` | `{ session }` (session view); the caller's connection is its identity |
| `session.gc` | no arguments | `{ reclaimed }`: how many idle leaf child sessions were reclaimed right away, see [child reclaim](../../host/guide/sessions.md#child-reclaim) |
| `session.history` | `{ session_id, after? }` | `{ messages }` |
| `session.context` | `{ session_id }` | `{ context }`: `session_id`, `workspace_id`, `cwd`, `agent_id`, `model_id`, `reasoning_level`, `memory_file`, and the assembled allowed names of `tools`, `skills`, `mcps`; does not wake the session |
| `session.open` | `{ session_id }` | `{ session, messages, inbox }` |
| `session.update` | `{ session_id }` | subscription: frames of `{ session_id, update }` |
| `session.watch` | no argument | subscription: `snapshot` → `changed` → `removed` |
| `session.runOnce` | `{ cwd, agent_id, content, message_id? }` | `{ messages }`; runs a one-shot agent until the batch is done and hands the messages back, creating no session row and writing nothing to the store; returns `agent-missing` when the `agent_id` has no definition |

`session.update` and `session.watch` declare their frame schema through `hostStream` (`sessionUpdateFrameSchema`, `sessionWatchFrameSchema`); the values of `update.sessionUpdate` are listed in [Sessions](../../host/guide/sessions.md).

## Service methods

Besides the methods behind the procedures above, `Sessions` offers the following to other plugins:

| Method | Purpose |
|---|---|
| `row(id)` / `list(workspace_id?)` / `get(id)` | Session rows and running sessions; `get` returns `Promise<Session>` and `undefined` while the session is not running |
| `runOnce(request)` | One-shot run: reads the definition by `agent_id` (`agents.refresh`), resolves the model from that definition, discovers sources and assembles the tools, then runs a `lifetime: "one-shot"` agent for one batch and returns the messages; creates no session and writes nothing to the store (request type `RunOnceRequest`) |
| `liveOf(id, what?)` / `liveOrUndefined(id)` / `liveIfAssembled(id, live, what?)` | Looks up a running session and waits for it to finish assembling: `liveOf` first looks the running instance up by id and returns `undefined` when it is not running or assembly fails (with a warning carrying `what` when `what` is given); `liveOrUndefined` also looks it up by id, logs a fixed warning when assembly fails and returns `undefined`; `liveIfAssembled` waits for the given live promise directly and logs the same warning carrying `what` when `what` is given |
| `isAttended(id)` / `setAttended(id, attended, connection)` | Whether anyone is attending the session, and setting or releasing attendance under one connection (`AbortSignal`) as its identity; in memory only, cleared when the connection drops or the session is closed or deleted |
| `beginHandoff` / `endHandoff` / `cancelHandoff` / `isHandingOff` / `suppressesPersist` | The handoff ticket: calling `beginHandoff` again while a handoff is in progress answers `handoff-in-progress`; while `suppressPersist` is set the session writes no message rows to the database; `handing_off` in a session view comes from `isHandingOff` |
| `refreshModels(workspace_id?)` / `reassemble(workspace_id?, options?)` | Re-resolves models and re-assembles the tool list of running sessions; called when the model catalog is written and by `workspace.reload`; with `options.tool_change: "refresh"` the frozen tool list is replaced with the current assembly (default `hint`: keep the list and append one hidden tools-changed message describing the difference), see [Capabilities and permissions](../../host/guide/capabilities.md) |
| `restart(id, options?)` | Stops the current running instance and wakes the same session again (keeping the queue and pause gates); `options.tool_change` works as in `reassemble`, and `agents.reload` uses `refresh` to rebuild the live sessions of that definition |
| `diagnostics(id)` | Reads the capability report of rejections from that session's assembly, see [Capabilities](../../host/guide/capabilities.md) |
| `contextOf(id)` | Context summary of that session (backing `session.context`): workspace directory, resolved model, memory file path and the assembled allowed tool/skill/MCP names; an unknown session answers `session-missing` and an unresolvable model throws the same error as model resolution |
| `reclaimIdle()` / `gc()` | Reclaims idle non-root leaf sessions: a live leaf child session that is unattended and is not handing off is closed (only its agent stops; record and history stay) and its id is returned; `reclaimIdle` also requires the session to have been idle for longer than the `child_reclaim_minutes` setting and that setting to be non-zero, and the host calls it once a minute; `gc` ignores the limit and the setting and reclaims right away |
| `closeAll()` | Closes all running sessions; called by `app.stop()` |
| `openPeerSession` / `post` / `updateForPeer` / `statusOf` / `wakeForPeer` | Creating, posting to, updating (name and lineage), reading the status of and waking peer sessions, used by the `peer-sessions` plugin; a child session posts its latest assistant answer to the session its `lineage` points at when it goes idle, except while someone is attending it |
| `onRowChanged` / `watchRows` | Subscriptions to row changes, used by the live streams |

## Assembly and dependencies

- Waking a session (`session.wake`) refreshes the agent definition (`app.agents.refresh`), reads the project-level settings, resolves the model, opens the workspace (`app.workspaces.open`) and takes the tool list from that workspace's assembly, restores the history and starts the agent. Without the workspace service this flow cannot complete.
- The assembly request comes from the session row: `permissions` are those of the agent definition (all denied when the definition is missing), and `shape` is `human` or `child` depending on `lineage`, see [Capabilities](../../host/guide/capabilities.md).
- Agent hooks: every pipeline hook of `app.pipelines`, and the guard threshold of the agent definition (`hardLineOf`).
- When the form service is present, deleting a session calls `app.forms.forget`; when the asset service is present, deleting a session releases assets that are no longer referenced.
- `Sessions` declares neither `requires` nor `needs`: every other service it reads is provided by preinstalled plugins, so the install order of `app.start()` does not depend on it.

## Limits and error codes

| Error code | Condition |
|---|---|
| `session-missing` | The session row does not exist (`wake`, `rename`, `pin`, `setModel`, `retitle`, `cost`, `open`, `history`, `inbox`, `clearInbox`, `close`, `viewOf` and the like), or the session has no running agent right now (`push`, `cancel`, `gates`, `continue`, `rewind`) |
| `workspace-missing` | The workspace given to `session.create` does not exist |
| `session-busy` | `session.rewind` while the session is working |
| `input-invalid` | `setModel` without `model_id` or `reasoning_level`, `gates` without either switch, an empty name, an `idempotency_key` outside 1 to 255 characters, an empty `source`, a rewind point that is not a user message, or a model that does not accept `system_prompt` |
| `message-missing` | The history has no message with that `message_id` (`session.rewind`) |
| `model-missing` / `agent-missing` | Model resolution failed: the model is not in the catalog, its endpoint has no `base_url`, or the agent definition named by a one-shot call does not exist |
| `reasoning-level-unavailable` / `reasoning-level-invalid` | The thinking level given to `setModel` is not declared by the model, or is declared but not supported by the kernel |
| `input-paused` / `idempotency-key-mismatch` | Delivering while the input gate is closed, or the same `idempotency_key` used for content that differs |
| `handoff-in-progress` | `beginHandoff` called again while that session is already handing off |

`session.push` answers `input-invalid` for an empty body, and `asset-count-exceeded` when one message carries more than 4 images. `session.delete` answers `session_count: 0` with zero counts for an unknown session id; `session.close` needs the session to exist to answer `{ session }`.

## Uninstalling

The plugin has no `uninstall`: `app.unuse("session")` and `app.stop()` remove the route tables it provides and the `app.sessions` field, while session rows, messages and queues stay in the database. No built-in plugin depends on this one through `requires`, so uninstalling is not refused; `guard` only declares `sessions` in `needs`, which is checked at install time. `app.stop()` calls `closeAll` before uninstalling this plugin, so the shutdown still settles running sessions.

## Related pages

- [Plugins](index.md): the plugin interface and assembly order
- [Sessions](../../host/guide/sessions.md): creating, delivering, states, live streams and peer sessions
- [Context and models](../../host/guide/sessions.md): model choice, thinking level and memory
- [Thresholds and handoff](../../host/guide/sessions.md): handoff and the guard line
- [Capabilities](../../host/guide/capabilities.md): assembling tools and skills
- [Workspace plugin](workspace.md): directories, sources and refresh
- [SQLite store](sqlite-store.md): the session tables and the full-text index
