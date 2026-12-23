# ACP

ACP (Agent Client Protocol) is the stdio protocol between an editor and an agent. On the host side it is provided by `AcpPlugin`, and the command line connects it to the current app through the `acp` subcommand. If your editor supports ACP, point it at this host with the following configuration:

```json
{
  "command": "npx",
  "args": ["-y", "@ai-zen/agents-host@alpha", "acp"]
}
```

To use another data root, add the option:

```json
{
  "command": "npx",
  "args": ["-y", "@ai-zen/agents-host@alpha", "acp", "--ai-zen-dir", "/path/to/data-root"]
}
```

## How `agents-host acp` works

1. Makes sure the app of this data root is running (when it is not, starts a background app with `--port 0`; the log still goes to `logs/app.log`);
2. Reads the local token `<data root>/v2/run/token` and connects to that app;
3. Opens one connection (one `connectionId`) and subscribes to `acp.attach { connectionId }`: each ACP frame the host sends is written line by line to stdout;
4. Reads stdin line by line and submits every non-empty line to the host as it is through `acp.frame { connectionId, frame }`;
5. When stdin closes, ends the subscription and closes the connection.

The `acp` subcommand does not parse ACP itself; it only forwards. Sessions, models, tools and forms are all handled by the app. The editor therefore works on the same sessions as the host's other clients: a session created in the editor appears in the session list, and its history is stored in the same database.

Frames are one JSON document per line (ndjson), which is the format the host's ACP service reads and writes. On the host side each downstream frame belongs to one `AcpAgent`, one per connection.

## The two procedures it uses

| Procedure | Direction | Notes |
|---|---|---|
| `acp.attach { connectionId }` | host → client | Subscription; each frame is `{ frame }`, and the string is one line of ACP |
| `acp.frame { connectionId, frame }` | client → host | Hands one line from the editor to that connection |

Both procedures require a valid token. A `connectionId` cannot be used twice on the same app (a duplicate answers `acp-connection-taken`); once the connection has ended (the `acp.attach` subscription is closed) the id can be used again. Sending a frame to a connection that does not exist answers `acp-connection-missing`.

`AcpPlugin` (id `acp`) registers both routes in `app.routes` during `install` and mounts `app.acp` at the same point; `agents-host` installs this plugin by default, and its `uninstall` closes every connection. Without `AcpPlugin`, neither name is in the route table (calls answer `procedure-missing`) and `app.acp` is `undefined` (`app.hasService("acp")` is `false`).

## ACP requests and host operations

| ACP request | Host operation |
|---|---|
| initialize | Reports version and capabilities |
| session/new | Runs `workspace.ensure` on `cwd` and creates a session in that workspace |
| session/prompt | Delivers a message to that session and follows its update stream |
| session/list | Filters by `cwd` and lists the sessions of that workspace |
| session/resume / session/close / session/delete | Wakes, closes and deletes the session |
| session/setTitle | Changes the session name (`session.rename`) |
| session/setConfigOption | Switches the model and thinking level (`session.setModel`) |
| session/cancel (notification) | Interrupts the request in flight for that session (`session.cancel`) |

Additional working directories (`additionalDirectories`) are not supported: a session belongs to the directory it was created in, and a request carrying several directories is refused explicitly. The model list comes from the `models` rows of the catalog, so the models offered in the editor are the ones in your catalog.

## Applicability

The host's own terminal and desktop clients communicate over the tRPC interface on WebSocket and have nothing to do with ACP. The functionality on this page is needed only when an editor connects through the ACP protocol: ACP routes exist only after `AcpPlugin` is installed, and without it neither route is present and `app.acp` is `undefined`.
