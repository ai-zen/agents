---
title: Editor integration (ACP)
description: "Connecting the host to an editor that supports ACP: the configuration JSON, what agents-host acp does, the session operations available and the single-directory limitation"
locale: en
---

# Editor integration (ACP)

This page shows how an editor that supports ACP (Agent Client Protocol) connects to this host: the configuration the editor needs, what `agents-host acp` does, which session operations are available, and which requests are refused. For the protocol mapping and the details of the plugin see the [ACP plugin reference](../../sdk/plugins/acp.md).

## Editor configuration

Write the start command into the ACP (or "external agent") configuration of your editor:

```json
{
  "command": "npx",
  "args": ["-y", "@ai-zen/agents-host@alpha", "acp"]
}
```

To use another data root, add the argument:

```json
{
  "command": "npx",
  "args": ["-y", "@ai-zen/agents-host@alpha", "acp", "--ai-zen-dir", "/path/to/data-root"]
}
```

The editor talks to that command over stdio, one JSON document per line (ndjson). The `acp` subcommand accepts `--ai-zen-dir` only.

## What `agents-host acp` does

1. Makes sure the app of this data root is running; when it is not, a background app is started with `--port 0`, and the log still goes to `<data root>/v2/logs/app.log`.
2. Reads the local token `<data root>/v2/run/token` and connects to that app.
3. Opens one connection (one `connection_id`), subscribes to `acp.attach { connection_id }`, and writes every ACP frame the host sends to stdout line by line.
4. Reads stdin line by line and submits every non-empty line to the host unchanged through `acp.frame { connection_id, frame }`.
5. When stdin closes, ends the subscription and closes the connection.

`acp` therefore does not parse the protocol itself; it only forwards, and sessions, models, tools and forms are all handled by the app. A local token is written only while the app listens on a loopback address, and `acp` depends on that file: an app started with `--host 0.0.0.0` or with `--public` writes no token file, and the command then prints `Cannot present an app token: "<path>" holds none`. Use an app on the default listen address for editor integration.

## Available session operations

| ACP request | What the host does |
|---|---|
| `initialize` | Reports the version and capabilities |
| `session/new` | Runs `workspace.ensure` on the `cwd` in the request, creates a session and wakes it, and returns the session id and the configuration options that can be switched |
| `session/list` | Filters by `cwd` and lists the sessions of that workspace |
| `session/prompt` | Delivers the text and images in the request as one message, returns the message id and follows the update stream of that session |
| `session/resume` / `session/close` / `session/delete` | Waking, closing and deleting the session |
| `session/setTitle` | Changes the session name (`session.rename`) |
| `session/setConfigOption` | Switches the model and thinking level (`session.setModel`) |
| `session/cancel` (notification) | Interrupts the request in flight for that session (`session.cancel`) |

The model list comes from the model catalog in `<data root>/v2/models.json`, so the models offered in the editor are the ones in your catalog; thinking levels are offered as the model declares them.

## The single-directory limitation

A session belongs to the one directory it was created in. A `session/new` or `session/resume` carrying `additionalDirectories` is refused explicitly (protocol error `-32602`) and no session is created; the message follows the host setting `language`, and in English it reads `Cannot create a session: this host has no extra workspace roots, a session belongs to the one directory it was made in (it was given <N> additionalDirectories)`. Requests carrying `mcp_servers` are refused as well, with `Cannot create a session: this host connects to no MCP servers, it cannot take the <N> it was given`: MCP servers come from the configuration files on the host side and are not taken from editor requests. To add MCP servers for a workspace, edit `<project>/.ai-zen/mcp.json` or `<data root>/v2/mcp.json` as described in [Capabilities and permissions](./capabilities.md).

## Sharing sessions with other clients

Sessions in the editor are the same ones the terminal and desktop clients see: history lives in the same database, a session created in the editor appears in the session list, and a session created in the terminal can be continued from the editor.

- A session closed or deleted in the terminal or on the desktop is no longer visible to the editor on its next session list query.
- A change to a session's model, thinking level or name in any client takes effect in the others as well.
- A request from the editor is bound by the same permissions and tool list as any other client.

A client that connects to the host over tRPC on WebSocket has nothing to do with ACP; this page is needed only when an editor connects through the ACP protocol. A host you assemble yourself without `AcpPlugin` does not have the two routes (calls return `procedure-missing`); `agents-host` installs that plugin by default.
