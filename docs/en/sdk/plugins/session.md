# Session plugin (session)

The `session` plugin provides `app.sessions`: reading and writing session rows, assembling and starting running sessions, delivering messages and queueing them, the live streams and one-shot runs (`runOnce`); it mounts the `session.*` route table. It is preinstalled on `App`. What sessions are, and what creating, delivering, the states and the live streams mean, is described in [Sessions](../../host/guide/sessions.md); this page covers what the plugin provides, what it stores and what it depends on.

## What it provides

| Item | Content |
|---|---|
| Exports | `SessionPlugin`, `Sessions`, `Session`, `sessionRoutes`, `sessionRowSchema`, `sessionViewSchema`, `sessionWireRowSchema`, `sessionWireRowOf`, `sessionToolsSchema`, `TOOLS_CHANGED_SOURCE_LABEL`, `sessionWatch`, `sessionWatchFrameSchema`, `sessionUpdateSchema`, `sessionUpdateFrameSchema`, `inboxEntrySchema`, `messageContentSchema`, `titleOutcomeSchema`, `lastPromptTokens`, `EXCERPT_CHARS`, `lastAssistantAnswer`, `lastAssistantExcerpt`, `CREATE_SESSION_TOOL`, `POST_MESSAGE_TOOL`, `READ_SESSION_STATUS_TOOL`, `WAKE_SESSION_TOOL`, and the types `SessionRow`, `SessionView`, `SessionWireRow`, `SessionNameSource`, `SessionTools`, `SessionUpdate`, `SessionUpdateFrame`, `StopReason`, `TitleOutcome`, `RowChange` from the package root; the plugin directory also exports the types `SessionsDeps`, `SessionDeps`, `SessionWatchFrame` |
| Plugin id | `session` |
| Service field | `app.sessions` (`Sessions`) |
| Routes | `session.create`, `session.rename`, `session.pin`, `session.setModel`, `session.retitle`, `session.rewind`, `session.cost`, `session.delete`, `session.wake`, `session.resume`, `session.list`, `session.push`, `session.inbox`, `session.clearInbox`, `session.cancel`, `session.continue`, `session.gates`, `session.close`, `session.history`, `session.open`, `session.update`, `session.watch`, `session.runOnce` (`sessionRoutes`) |
| Tables | `sessions`, `session_tools`, `session_messages` (with the FTS5 index `session_messages_fts`), `session_inbox` |
| Events | `session.created`, `session.changed`, `session.removed`, `session.agentCreated`, `session.agentRemoved`, `session.agentState`, `session.agentPaused`, `session.agentFailed`, `session.messageCreated`, `session.messageChanged`, `session.messageDelta`, `session.messageFinished`, `session.messageRemoved`, `session.inboxChanged`, `session.requestBlocked` |
| Settings | Registers no field; reads `defaultAgent`, `defaultModel`, `namingModel`, `autoTitle`, `abortedStrategy` |

`install` creates the `Sessions` instance, puts it on `app.sessions` and adds `sessionRoutes` to `app.routes`. Both the one-shot route `session.runOnce` and the service method `app.sessions.runOnce` live in this plugin.

A session row optionally carries two fields: `handoffFrom` (the archived session id left by the latest swap; on an archived row it points at the earlier archived session) and `archivedAt` (only on archived rows, set to the moment of the swap). Both are `undefined` on older rows, `Sessions.patch` accepts both, and their changes are reported in `session.changed`.

## Procedures

| Procedure | Input | Output |
|---|---|---|
| `session.create` | `{ workspaceId, agentId? }` | `{ session }` (session view) |
| `session.rename` | `{ sessionId, name }` | `{ session }` (session view); a `name` that is empty after trimming answers `input-invalid` |
| `session.pin` | `{ sessionId, pinned? }` | `{ session }` (session view); omitting `pinned` flips the flag |
| `session.setModel` | `{ sessionId, modelId?, thinkingLevel?, level? }` | `{ session }` (session view); when both are given, `thinkingLevel` wins over `level` |
| `session.retitle` | `{ sessionId }` | `{ session }` (session view; the new name and `nameSource` are on the row), plus `why` (`model-gave-nothing` / `row-changed`) when no name was produced |
| `session.rewind` | `{ sessionId, messageId }` | `{ content, removed }` |
| `session.cost` | `{ sessionId }` | `{ messages, assets }` |
| `session.delete` | `{ sessionId }` | `{ messages, assets, inbox, sessions }` |
| `session.wake` | `{ sessionId }` | `{ session }` (session view) |
| `session.resume` | `{ sessionId }` | `{ session }` (session view) |
| `session.list` | `{ workspaceId? }` | `{ sessions }` (session views) |
| `session.push` | `{ sessionId, content, idempotencyKey?, priority?, source? }` | `{ sessionId, messageId }` |
| `session.inbox` | `{ sessionId }` | `{ entries }` |
| `session.clearInbox` | `{ sessionId }` | `{ cleared }` |
| `session.cancel` | `{ sessionId }` | `{ session }` (session view) |
| `session.continue` | `{ sessionId }` | `{ session }` (session view) |
| `session.gates` | `{ sessionId, inputPaused?, outputPaused? }` | `{ session }` (session view) |
| `session.close` | `{ sessionId }` | `{ session }` (session view) |
| `session.history` | `{ sessionId, after? }` | `{ messages }` |
| `session.open` | `{ sessionId }` | `{ session, messages, inbox }` |
| `session.update` | `{ sessionId }` | subscription: frames of `{ sessionId, update }` |
| `session.watch` | no argument | subscription: `snapshot` → `changed` → `removed` |
| `session.runOnce` | `{ cwd, agentId, content, messageId? }` | `{ messages }`; runs a one-shot agent until the batch is done and hands the messages back, creating no session row and writing nothing to the store; returns `agent-missing` when the `agentId` has no definition |

`session.update` and `session.watch` declare their frame schema through `hostStream` (`sessionUpdateFrameSchema`, `sessionWatchFrameSchema`); the values of `update.sessionUpdate` are listed in [Sessions](../../host/guide/sessions.md).

## Service methods

Besides the methods behind the procedures above, `Sessions` offers the following to other plugins:

| Method | Purpose |
|---|---|
| `row(id)` / `list(workspaceId?)` / `get(id)` | Session rows and running sessions; `get` returns `Promise<Session>` and `undefined` while the session is not running |
| `runOnce(request)` | One-shot run: reads the definition by `agentId` (`agents.refresh`), resolves the model from that definition, discovers sources and assembles the tools, then runs a `lifetime: "one-shot"` agent for one batch and returns the messages; creates no session and writes nothing to the store (request type `RunOnceRequest`) |
| `liveIfAssembled(id, live)` | Waits for a running session to finish assembling; when assembly fails it logs a warning and returns `undefined` |
| `beginHandoff` / `endHandoff` / `cancelHandoff` / `isHandingOff` / `suppressesPersist` | The handoff ticket: calling `beginHandoff` again while a handoff is in progress answers `handoff-in-progress`; while `suppressPersist` is set the session writes no message rows to the database; `handingOff` in a session view comes from `isHandingOff` |
| `refreshModels(workspaceId?)` / `reassemble(workspaceId?, options?)` | Re-resolves models and re-assembles the tool list of running sessions; called when the model catalog is written and by `workspace.reload`; with `options.toolChange: "refresh"` the frozen tool list is replaced with the current assembly (default `hint`: keep the list and append one hidden tools-changed message describing the difference), see [Capabilities and permissions](../../host/guide/capabilities.md) |
| `diagnostics(id)` | Reads the capability report of rejections from that session's assembly, see [Capabilities](../../host/guide/capabilities.md) |
| `closeAll()` | Closes all running sessions; called by `app.stop()` |
| `openPeerSession` / `post` / `statusOf` / `wakeForPeer` | Creating, posting to, reading the status of and waking peer sessions, used by the `peer-sessions` plugin |
| `onRowChanged` / `watchRows` | Subscriptions to row changes, used by the live streams |

## Assembly and dependencies

- Waking a session (`session.wake`) refreshes the agent definition (`app.agents.refresh`), reads the project-level settings, resolves the model, opens the workspace (`app.workspaces.open`) and takes the tool list from that workspace's assembly, restores the history and starts the agent. Without the workspace service this flow cannot complete.
- The assembly request comes from the session row: `permissions` are those of the agent definition (all denied when the definition is missing), and `shape` is `human` or `child` depending on `lineage`, see [Capabilities](../../host/guide/capabilities.md).
- Agent hooks: `assetTransportHooks` (rewriting image sections for the wire, see [Asset plugin](asset.md)), every pipeline hook of `app.pipelines`, and the guard threshold of the agent definition (`hardLineOf`).
- When the form service is present, deleting a session calls `app.forms.forget`; when the asset service is present, deleting a session releases assets that are no longer referenced.
- `Sessions` declares neither `requires` nor `needs`: every other service it reads is provided by preinstalled plugins, so the install order of `app.start()` does not depend on it.

## Limits and error codes

| Error code | Condition |
|---|---|
| `session-missing` | The session row does not exist (`wake`, `rename`, `pin`, `setModel`, `retitle`, `cost`, `open`, `history`, `inbox`, `clearInbox`, `close`, `viewOf` and the like), or the session has no running agent right now (`push`, `cancel`, `gates`, `continue`, `rewind`) |
| `workspace-missing` | The workspace given to `session.create` does not exist |
| `session-busy` | `session.rewind` while the session is working or still has queued entries (`pending`) |
| `input-invalid` | `setModel` without `modelId` or `thinkingLevel`, `gates` without either switch, an empty name, an `idempotencyKey` outside 1 to 255 characters, an empty `source`, a rewind point that is not a user message, or a model that does not accept `systemPrompt` |
| `message-missing` | The history has no message with that `messageId` (`session.rewind`) |
| `model-missing` / `agent-missing` | Model resolution failed: the model is not in the catalog, its endpoint has no `baseUrl`, or the agent definition named by a one-shot call does not exist |
| `thinking-level-unavailable` / `thinking-level-invalid` | The thinking level given to `setModel` is not declared by the model, or is declared but not supported by the kernel |
| `input-paused` / `idempotency-key-mismatch` | Delivering while the input gate is closed, or the same `idempotencyKey` used for content that differs |
| `handoff-in-progress` | `beginHandoff` called again while that session is already handing off |

`session.push` answers `input-invalid` for an empty body, and `asset-count-exceeded` when one message carries more than 4 images. `session.delete` answers `sessions: 0` with zero counts for an unknown session id; `session.close` needs the session to exist to answer `{ session }`.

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
