# ACP

ACP (Agent Client Protocol) is the stdio protocol between an editor and an agent. On the host side it is provided by `AcpPlugin`, and one subcommand of the command line connects it to the running app:

```json
{
  "command": "npx",
  "args": ["-y", "@ai-zen/agents-host@alpha", "acp"]
}
```

Put that in the editor's ACP configuration and that is the whole setup. To point somewhere else (another data root), add the option:

```json
{
  "command": "npx",
  "args": ["-y", "@ai-zen/agents-host@alpha", "acp", "--ai-zen-dir", "/path/to/data-root"]
}
```

## What `agents-host acp` does

1. Makes sure the app of this data root is running (starting a background app with `--port 0` if it is not, logging to `logs/app.log` as usual);
2. Reads the local token `<data root>/v2/run/token` and connects to that app;
3. Opens one connection (one `connectionId`) and subscribes to `acp.attach { connectionId }`: ACP frames from the host are written line by line to stdout;
4. Reads stdin line by line and hands every non-empty line to `acp.frame { connectionId, frame }`;
5. When stdin closes, the subscription is stopped and the connection closed.

So `acp` itself does not parse ACP: it is a pipe — sessions, models, tools and forms all live in the app. That also means the editor sees the same sessions as the host's other clients: a session created in the editor shows up in the session list and its history lands in the same database.

Frames are one JSON document per line (ndjson); the host's ACP service reads and writes that format. Each stream on the host side belongs to one `AcpAgent` — one per connection.

## The two routes it uses

| Route | Direction | Notes |
|---|---|---|
| `acp.attach { connectionId }` | host → client | Subscription; every frame is `{ frame }`, one string is one line of ACP |
| `acp.frame { connectionId, frame }` | client → host | Hands one line from the editor to that connection |

Both sit behind the token gate. Two connections on the same app cannot share a `connectionId` (a duplicate is `acp-connection-taken`); once the connection ends (the `acp.attach` subscription stops) the id can be used again. Delivering a frame to a connection that is gone answers `acp-connection-missing`.

`AcpPlugin` (id `acp`) pushes both routes into `app.routes` in `install` and puts `app.acp` in place there too; `agents-host` installs it, and its `uninstall` closes every connection. Without `AcpPlugin` those two names are not in the route table (calls answer `procedure-missing`), and `app.acp` is `undefined` (`app.hasService("acp")` is `false`).

## How ACP requests map onto the host

| ACP request | In the host |
|---|---|
| initialize | Reports version and capabilities |
| session/new | `workspace.ensure` on `cwd`, then create a session in that workspace |
| session/prompt | Deliver a message into that session and follow its update stream |
| session/list | Filter by `cwd` and list the sessions of that workspace |
| session/resume / session/close / session/delete | Wake, kill and delete the session |
| session/setTitle | Rename the session (the `session.rename` path) |
| session/setConfigOption | Switch model and thinking level (the `session.setModel` path) |

Additional working directories (`additionalDirectories`) are not supported: a session belongs to the one directory it was created in, and a request carrying more directories is refused explicitly. The model list comes from the catalog (the `models` rows), so the models the editor can pick are the ones in your catalog.

## When you do not need it

The host's other clients (terminal, desktop) use the WebSocket tRPC face and have nothing to do with ACP. ACP is needed only when an editor plugs in with its own protocol: with `AcpPlugin` installed there is a working ACP path, without it those two routes are not there and `app.acp` is `undefined`.
