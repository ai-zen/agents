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

## Relations to other modules

- [ACP](../../host/guide/acp.md): the editor configuration, the frame format and the request mapping.
- [Outward service (trpc)](trpc.md): the `acp.*` procedures are exposed over tRPC on WebSocket, with the routing table rebuilt per connection.
- [Client and extensions](../reference.md): the client interface that subscribes to and calls these procedures.
- [Plugins](index.md): the plugin interface and the built-in plugin list.

## Related links

- [ACP](../../host/guide/acp.md)
- [Outward service (trpc)](trpc.md)
- [Plugins](index.md)
