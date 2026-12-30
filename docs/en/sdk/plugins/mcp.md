# MCP (mcp)

`McpPlugin` provides the `app.mcp` service, the source `mcp` and the `mcp.servers.*` routes: it reads the `mcp.json` layers, decides which MCP servers and runtime tools are usable through `permissions.mcps` and `permissions.tools`, and re-reads the project's list when a workspace is refreshed. Install the plugin to make MCP servers available.

## What it provides

| Item | Value |
|---|---|
| Exports (package root) | `McpPlugin`, `Mcp` (the type of `app.mcp`), `mcpRoutes`, `McpConfig`, `McpConnections`, `mcpSource`, `MCP_LAYERS`, `MCP_WRITABLE_LAYERS` and others |
| Plugin id | `mcp` |
| Source id | `mcp` |
| Service | `app.mcp`: `config`, `connections`, `start()`, `refresh(cwd)`, `close()`, `listServers(workspace_id)`, `serverStates(workspace_id)`, `testServer(workspace_id, server_id)`, `saveServer(workspace_id, scope, server)`, `removeServer(workspace_id, scope, server_id)` |
| Candidates | One per connectable server (dimension `mcps`, named by the server name); `load_mcp`, `call_mcp_tool`, `read_mcp_resource`, `get_mcp_task_result`, `cancel_mcp_task` (dimension `tools`) |
| Routes | `mcp.servers.list`, `mcp.servers.status`, `mcp.servers.test`, `mcp.servers.update`, `mcp.servers.delete` |
| App events | Subscribes to `workspace.refreshed` and calls `service.refresh(cwd)` with `event.cwd` |
| Settings | None; the output limit is read from `max_tool_output` |
| Lifecycle | `install` ends with `await service.start()` (reads every layer); `uninstall` calls `app.mcp.close()` to disconnect everything |

## Runtime tools

| Tool | Purpose | Required domain |
|---|---|---|
| `load_mcp` | Connects to a server and reads its manifest (tools, resources, skills); `include_manifest: false` only connects and returns counts; `reconnect: true` drops the existing connection and connects again | — |
| `call_mcp_tool` | Calls a tool on a server: `server`, `tool`, `arguments` (a JSON object string) | `assets` |
| `read_mcp_resource` | Reads a resource: `server`, `uri` | `assets` |
| `get_mcp_task_result` | Fetches the result of a long-running task by `server` and `task_id` | `assets` |
| `cancel_mcp_task` | Cancels a long-running task by `server` and `task_id` | — |

- Servers themselves are allowed through `permissions.mcps` (by server name); the tools above through `permissions.tools`. A tool only accepts servers in its allow-list; any other name answers `❌ MCP server "<name>" is not available here. Available servers: <list>`.
- `load_mcp`: an unconfigured server answers `❌ MCP server "<name>" is not configured`. When the manifest is already at hand the connection is reused without reconnecting, unless `reconnect: true` is passed (the existing connection is dropped and a fresh MCP session is opened, then the manifest is returned as usual). With `include_manifest` not set to `false` the answer is `{ tools, resources, skills? }` (the `skills` key is absent when there are none); with `false` it is `{ server, connected: true, tools, resources, skills }` holding counts. A failed connection answers `Failed to connect to "<name>": <why>`.
- Calling any other tool while the server is not connected answers `Call load_mcp to connect "<name>" first`.
- `call_mcp_tool` and the alias `mcp__<server>__<tool>` are the same call (the `unknown-tool-hint` plugin translates the alias). `arguments` must be a JSON object string: a parse failure answers `❌ call_mcp_tool: arguments is not valid JSON (...); expected a JSON object string such as {"key":"value"}`, and a parsed value that is not an object answers `❌ call_mcp_tool: arguments must be a JSON object string, got: ...`.
- When the combined text output exceeds `max_tool_output`, it is written to `ai-zen/tool-output/<tool>-<stamp>-<rand>/result.txt` under the system temporary directory, and the answer becomes JSON with `outputTooLarge`, `warning`, `files`, `chars` and head/tail previews (`head`, `tail`, `omitted`); media blocks stay in the result. Images are stored as assets and returned as image content blocks; with a model that takes no image input the block degrades to the text `[Image] <filename> (the current model does not support image input; use a vision-capable model to view it)`. Other media are inlined as base64 file blocks.
- A call that starts a long-running task answers `{"task":true,"task_id":"...","hint":"..."}`. When the task reaches a terminal state (`completed`, `failed` or `cancelled`), a high-priority message with the source `{ kind: "tool", label: "mcp:<server name>" }` is pushed into the starting session; its text starts with `MCP task {task_id} on "{server}" {status}` and, for a completed task, names the arguments needed to fetch the result. When the starting session is gone the log reads `[mcp] MCP task "{task_id}" of "{server}" ended, but session "{session_id}" that started it is gone; the notice is dropped`.
- `get_mcp_task_result` waits while the task has not finished. For a task that was not started by this run, or that ended before this process learned of it, the answer is `❌ Failed to get the result of task "<task_id>" on "<server>": ...`, where the reason is `MCP server "<server>" has no task "<task_id>": the task was not started by this run, or it ended before this process learned of it`. `cancel_mcp_task` answers `{"task_id":"...","cancelled":true}` on success.
- An elicitation request from a server is mounted on the starting session through `app.forms.askAwaitable` (`blocking: true`), so a session holds at most one form at a time. With no session, a session that is not live any more, another form already hanging, `mode: "url"`, or a form this host cannot render, the answer is always `cancel` and a warning is logged. This host declares only the elicitation capability, so sampling and roots requests are refused.
- Connections are kept per working directory and server name: concurrent `connect` calls on one connection share a single attempt; connecting times out after 60000 ms; idle connections are dropped after 30 minutes for `stdio` and 5 minutes for `http` and `sse`; every tool call and every hit on an existing manifest resets the idle timer. A server-side close is logged as `[mcp] MCP server "{name}" disconnected`.

## Configuration routes

- `mcp.servers.list`: takes `workspace_id`, answers `{ servers: [{ scope, server }] }`.
- `mcp.servers.status`: takes `workspace_id`, answers `{ servers: [{ scope, server, state }] }` where `state` is `disconnected`, `connecting`, `connected` or `error` (the current state of that connection in the working directory; it does not connect).
- `mcp.servers.test`: takes `workspace_id` and `server_id`, connects on the spot and answers `{ server_id, state: "connected", tools, resources, skills }` counts; an unknown entry answers `mcp-server-missing`, a disabled one `mcp-server-disabled`, one without a transport `mcp-transport-missing`, and a failed connection `mcp-connect-failed` (`internal`, with the reason in the message).
- `mcp.servers.update`: takes `workspace_id`, `scope`, `server` and answers the written server as `{ server }`.
- `mcp.servers.delete`: takes `workspace_id`, `scope`, `server_id` and answers `{ changed }`.

`scope` is one of `workspace`, `workspaceAiZen`, `workspaceAgents`, `user` and `userAgents`; only `workspaceAiZen` (`<project>/.ai-zen/mcp.json`) and `user` (`<data root>/v2/mcp.json`) are writable. See [MCP](../../host/guide/capabilities.md) for the layer paths, the file format and transport inference.

- The returned list merges the layers from nearest to farthest, keeps the nearest entry for a duplicate name, includes entries with `disabled: true`, and never exposes file paths.
- `mcp.servers.update` changes only the named entry: fields of the given object overwrite the same keys, other keys of that entry and of the rest of the file are kept, and `transport` is written as `type`; when `server.disabled` is not `true` the `disabled` key is removed. The file is replaced through a temporary file and a rename.
- Error codes: `workspace-missing` (`not-found`, no record for `workspace_id`), `mcp-layer-not-writable` (`unsupported`, writing to a non-writable layer leaves no file behind), `mcp-config-unreadable` (`invalid-params`, the layer file cannot be parsed or its `mcp_servers` is not an object, and the file on disk is left untouched), `mcp-server-missing` (`not-found`, the layer has no such entry), `mcp-server-disabled` (`invalid-params`, testing a disabled server), `mcp-transport-missing` (`invalid-params`, testing a server without a transport), `mcp-connect-failed` (`internal`, the test connection failed).

## Workspace refresh

- The source's `discover(cwd)` re-reads the layers and disconnects servers that were removed or whose definition changed; `id` and `description` are ignored when comparing definitions. Each dropped connection is logged as `[mcp] Dropped {count} connection(s) in "{cwd}": {names}`.
- A `workspace.refreshed` event without a `cwd` is logged as `workspace.refreshed arrived without a "cwd": the MCP list was not read again`.

## Usage and configuration

```ts
app.use(new McpPlugin());
```

- Optional plugin, assembled by `agents-host`; `new McpPlugin()` takes no arguments and reads the layers as soon as it is installed.
- The plugin declares neither `requires` nor `needs`; it uses the preinstalled `workspaces`, `sessions`, `forms`, `models`, `settings` and `assets`. Excluding those plugins through `AppDeps.without` disables the matching features (workspace lists, forms, task notices, storing media as assets).

## Relations to other modules

- [MCP](../../host/guide/capabilities.md): configuration files and layers, the file format, transports and the runtime tool overview.
- [Capabilities overview and permissions](../../host/guide/capabilities.md): mounting and answering forms; [Sessions](../../host/guide/sessions.md): inboxes and message pushes.
- [Plugins](index.md): how `unknown-tool-hint` handles the `mcp__<server>__<tool>` alias; [SDK](../reference.md): the routes are served outward through `TrpcPlugin`.

## Related links

- [Refreshing](../../host/guide/capabilities.md)
- [Tools](../../host/guide/capabilities.md)
- [User plugins](user-plugins.md)
