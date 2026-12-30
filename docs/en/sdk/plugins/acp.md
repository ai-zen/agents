# ACP (acp)

`AcpPlugin` (id `acp`) mounts `app.acp` (the ACP service) and adds the `acp.attach` and `acp.frame` procedures to `app.routes`, so a host can carry ACP frames from an editor over a WebSocket connection. Install it when an editor connects over the ACP protocol; how requests map to host operations, and how `agents-host acp` works, is described under [ACP](../../host/guide/acp.md).

## What it provides

| Item | Value |
|---|---|
| Export | `AcpPlugin` |
| Plugin id | `acp` |
| Service | `app.acp` (`AcpServe`): `attach`, `openRemote`, `deliverRemote`, `remoteFrames`, `close` |
| Procedures | `acp.attach { connection_id }` (subscription, one `{ frame }` per frame), `acp.frame { connection_id, frame }` (answers `{}`) |
| Settings, notices, events, pipeline | None |
| `requires` / `needs` | None |

`install` mounts the service and the procedures synchronously; `uninstall` closes every ACP connection on that app.

## Connections and procedures

- One ACP connection corresponds to one `AcpAgent` and speaks one JSON object per line (ndjson); subscribing to `acp.attach` opens that connection, and when the subscription ends the connection ends and its `connection_id` can be used again.
- A `connection_id` cannot repeat on one app: a repeat answers `acp-connection-taken`, and a frame sent to a connection that does not exist answers `acp-connection-missing`. A `connection_id` must be non-empty.
- `agents-host acp` forwards frames through these procedures: after reading the local token it opens a connection, subscribes to `acp.attach` and writes the frames the host emits to stdout line by line, submitting every non-empty stdin line through `acp.frame`.
- Without `AcpPlugin`, `app.acp` is `undefined` and neither procedure is in the routing table (calling one answers `procedure-missing`). `agents-host` assembles this plugin by default.

## ACP requests handled

| ACP request | Host operation |
|---|---|
| `initialize` | Reports the version and the capabilities |
| `session/new` / `session/list` / `session/resume` / `session/close` / `session/delete` | Creates, lists, wakes, closes and deletes sessions |
| `session/prompt` | Delivers a message and follows the update stream of the session |
| `session/setTitle` / `session/setConfigOption` | Renames the session and switches the model and the reasoning tier |
| `session/cancel` (notification) | Cancels the current round of that session |

`AcpAgent` works with the host's sessions, workspaces, assets, forms and model catalog directly instead of going through host procedures. Sessions and history live in the same database, so what the editor sees is the same as what the other clients see (see [ACP](../../host/guide/acp.md)).

## Update translation (standard ACP 2.0 only)

The session update stream is sent as standard ACP 2.0 `session/update` variants; the host's own private frames (`_session`, `_notice`, `_form`, `_inbox`, `_paused`, `_handoff`, `_request_open`, `_message_removed`, `_async_tasks`, …) are not forwarded verbatim — those with a standard meaning are folded into standard variants:

- Messages: messages the user sent become `user_message`; assistant messages become `agent_message`; tool result messages only become `tool_call_update` and are no longer repeated as an assistant message. Messages pushed into the session from a non-user source (async task results, peer session messages, scheduled tasks, …) become `agent_message` (shown as assistant text so every standard client displays them).
- Streaming text: `agent_message_chunk` / `agent_thought_chunk` become `{ messageId, content: { type: "text", text } }`.
- State: `working` and `pending` both become `running`; `idle` and `unknown` keep their names; `stopReason` and `error` travel in ACP's fields; every `state_update` carries the current background list.
- Async tasks: every task in `_async_tasks` is a background terminal. When a task starts the agent first sends `terminal_update` (`terminalId` is the task id, with `command`) and then lists it in `state_update` as `background: [{ type: "terminal", terminalId }]`; when it ends the agent first sends the final `terminal_update` (`output` holds a base64 snapshot of the output, `exitStatus` the exit code; an empty object when cancelled or without a result) and then a `state_update` with it removed from `background`; the result message itself is shown in the transcript as `agent_message`.
- `subagent_update`, `session_info_update` (name and time from `_session`) and `notice` (from `_notice`; `success` becomes `info`) are sent as standard variants; clients may ignore `notice`, so nothing depends on it being shown.
- Replayed history uses the same standard variants only.

## Relations to other modules

- [ACP](../../host/guide/acp.md): the editor configuration, the frame format and the request mapping.
- [Outward service (trpc)](trpc.md): the `acp.*` procedures are exposed over tRPC on WebSocket, with the routing table rebuilt per connection.
- [Client and extensions](../reference.md): the client interface that subscribes to and calls these procedures.
- [Plugins](index.md): the plugin interface and the built-in plugin list.

## Related links

- [ACP](../../host/guide/acp.md)
- [Outward service (trpc)](trpc.md)
- [Plugins](index.md)
