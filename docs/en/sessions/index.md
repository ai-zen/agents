# Sessions

A session is **a conversation inside one workspace**, and the unit by which the host assembles and runs an agent. The session record lives in the database and a running agent lives in memory; after a host restart the session still exists and is reassembled from the database on wake.

This page covers workspaces, session records, messages, state control, live streams and peer sessions. Models, memory and handoff are covered in [Context and models](context.md) and [Thresholds and handoff](handoff.md).

## Workspaces

A workspace binds a directory to an id:

```json
{ "id": "…", "cwd": "/home/you/project", "name": "project", "createdAt": 1766300000000 }
```

| Operation | Description |
|---|---|
| `workspace.ensure { cwd, name? }` | `cwd` is resolved to an absolute path and must be an existing directory; an existing workspace for that directory is returned as is, otherwise one is created and `name` defaults to the directory name |
| `workspace.list` / `workspace.rename { workspaceId, name }` | List workspaces / rename a workspace |
| `workspace.remove { workspaceId }` | Remove a workspace together with its sessions |
| `workspace.files { workspaceId, query? }` | File list for `@` completion; returns `state`, either `"scanning"` or `"ready"` |
| `workspace.reload { workspaceId }` | Re-read config and agent definitions, rescan tool, skill and MCP sources, and return a report (see [Capabilities](../capabilities/index.md)) |

## The session record

| Field | Meaning |
|---|---|
| `id` | Session id |
| `workspaceId` | Workspace the session belongs to |
| `name` | Display name; a new session starts with an ISO time string |
| `nameSource` | Where the name came from: `default` (the initial time string), `auto` (auto-named), `user` (`session.rename`), `handoff` (an archive session produced by handoff) |
| `pinned` | Whether the session is pinned |
| `agentId` | Agent definition in use |
| `modelId` | Model id used by this session |
| `thinkingLevel` | Thinking level, may be empty |
| `lineage` | The parent session that created this one (peer sessions); `null` for a root session |
| `createdAt` / `updatedAt` | Millisecond timestamps |
| `ext` | Extension fields claimed by plugins (for example, `autoHandoff` and the two thresholds under the `handoff` field) |

The session view (`sessionView`) provided in lists and live streams additionally contains `alive`, `state` (`working` / `pending` / `idle`), `queued` (number of entries waiting), `inputPaused`, `outputPaused` and `handingOff`. `alive: false` means the record exists in the database but no agent is running it. The only id field on the view is `id`; `sessionId` on a live frame is a field of the frame itself (naming which session the frame belongs to), not part of the view.

## Creating a session

```
session.create { workspaceId, agentId? }  →  { session: <session record> }
```

Without `agentId`, the definition named by `defaultAgent` in settings is used. When `defaultAgent` is empty or the definition does not exist, the session is still created but carries a placeholder id; on wake it has no system prompt and no permissions, and the log records this.

The model is resolved when the session is created and the resulting `modelId` is written to the record; `session.setModel` changes it later (see [Context and models](context.md)).

Beyond this procedure, the peer-session tool `create_session` (see below) and ACP `session/new` also create sessions; `runtime.agent.runOnce` is a one-shot call and creates no session record.

## Sending messages

```
session.push { sessionId, content, priority?, source?, idempotencyKey? }
          →  { sessionId, messageId }
```

| Parameter | Description |
|---|---|
| `content` | A string, or an array of content blocks (text and images) |
| `priority` | `high` (default) or `low` |
| `source` | Without it the message reads as the user's own; a non-empty string is recorded as `{ kind: "system", label: <label> }` |
| `idempotencyKey` | 1 to 255 characters; the same key with the same body adds no message and does not run again; the same key with a different body conflicts |

A `high` priority message can be taken in the gap right after the current batch of tool calls; `low` waits until the batch is fully done. Pending entries are visible through `session.inbox` and cleared with `session.clearInbox` (returning how many were cleared). `session.push` requires a running agent for the session (`alive`), otherwise it returns `session-missing`; with the input gate closed it returns `input-paused`.

## State, gates and terminating actions

| State | Meaning |
|---|---|
| `working` | The current batch of requests is running |
| `pending` | Entries in the queue are waiting to be taken |
| `idle` | Nothing to do |

Two gates exist: the input gate decides whether new deliveries are accepted; the output gate decides whether queued messages are taken. Toggle them with `session.gates { sessionId, inputPaused?, outputPaused? }`, which returns `{ session }`.

| Operation | Effect |
|---|---|
| `session.cancel` | Interrupts in-flight requests; queued entries are kept and the session continues afterwards (history after an interruption is normalised by `abortedMessageStrategy` / `abortedToolRoundStrategy`) |
| `session.close` | Ends the agent and invalidates the queue; the record and history remain, and `session.wake` continues from there |
| `session.delete` | Removes the session record, messages and assets; irreversible |
| `session.continue` | Continues a `pending` session; returns `{ session }` |
| `session.wake` | Wakes a session: assembles model, tools and prompt, and starts the agent |
| `session.resume` | Wakes and accepts a `systemPrompt` (the procedure form passes only the id) |
| `session.rewind { messageId }` | Withdraws everything after the given message; returns the withdrawn content and count |
| `session.cost` | Number of messages and assets under the session |
| `session.rename` / `session.pin` / `session.retitle` | Rename / pin / generate a new automatic title |
| `session.list { workspaceId? }` / `session.open { sessionId }` / `session.history { sessionId, after? }` | List (`{ sessions }`) / fetch session, history and queue at once / fetch history incrementally |

Automatic naming (`session.retitle`, and the automatic naming after the first answer) only acts on sessions whose `nameSource` is still `default`. It sends one non-streaming request using `namingModel` (when set) or the session's own model and asks for a short name of at most 60 characters and 6 words.

## Live streams

| Stream | Input | What you receive |
|---|---|---|
| `session.update` | `{ sessionId }` | What is happening in the session: frames shaped `{ sessionId, update }` |
| `session.watch` | None (`z.void()`; clients call `subscribe(undefined, …)`) | View changes across all sessions: `snapshot` (one full frame first) → `changed` → `removed` |

The first frame of `session.watch` is `{ kind: "snapshot", sessions: [...] }`; afterwards each change sends `{ kind: "changed", session }` and each removal `{ kind: "removed", sessionId }`.

Values of `update.sessionUpdate` in `session.update`:

| Value | Payload |
|---|---|
| `user_message` | A new user message |
| `agent_message_chunk` / `agent_thought_chunk` | Incremental text of the answer / of the thinking |
| `agent_message` | A finished message (with `usage`) |
| `state_update` | `running` / `pending` / `idle`; an `idle` frame may carry `stopReason` (`end_turn`, `max_tokens`, `max_turn_requests`, `refusal`, `cancelled`, `error`) and `error` |
| `_message_removed` | A message was withdrawn (with `removed` count) |
| `_notice` | A session notice |
| `_handoff` | Handoff state changed |
| `_request_open` | A request is open (with `messageId`) |
| `_inbox` | The queue snapshot changed |
| `_paused` | The input or output gate was toggled |
| `_session` | The record or view changed (may be `null`) |
| `_form` | The form on the session changed |

Disconnecting a subscription does not affect the session: history lives on the host, and after reconnecting it can be read with `session.open` or `session.history`.

## Peer sessions

A session can open another session to work in parallel, or send messages to an existing one. The tools come from the `peer-sessions` plugin:

| Tool | Purpose |
|---|---|
| `create_session` | Creates a session and delivers one message: `prompt`, `agentId`, `modelId`, `label` |
| `post_message` | Sends a message to an existing session |
| `read_session_status` | Returns the current state and a one-line excerpt of its latest reply (cut at 300 characters) |
| `wake_session` | Wakes an idle session, optionally delivering one message |

Rules and visible behaviour:

- A new session carries `lineage` (the session that created it), and its creator is its "owner". **Replies of the new session are delivered back to the owner automatically**, with no polling on the owner's side. When a session that is not the owner sends a message in, the reply still goes to the owner; the sender can read the outcome once with `read_session_status` instead of waiting.
- Creating a session does not wait: `create_session` returns as soon as the session exists (`sessionId` and `label`). Neither creating nor messaging is limited by depth (any session may message any session).
- When the model cannot be resolved (none on the session and none on the definition, with no `defaultModel`), `create_session` returns `model_unresolved`, and `wake_session` does the same; messaging a session without an agent or a removed one makes `post_message` return `dead` / `gone` / `paused`.
- A child session has a non-null `lineage`, so its history receives no memory message.
- One-shot calls (`runtime.agent.runOnce`) have no session and are offered neither the tools above nor `async_exec` / `async_timeout`.
