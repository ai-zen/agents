# MCP

MCP (Model Context Protocol) servers provide an agent with external tools and resources. This page explains where MCP is configured, the format of the configuration, and how it is called at runtime.

## Configuration files and layers

| Layer (`McpLayer`) | File | Writable by the host |
|---|---|---|
| `workspace` | `<project>/.mcp.json` | No |
| `workspaceAiZen` | `<project>/.ai-zen/mcp.json` | Yes |
| `workspaceAgents` | `<project>/.agents/mcp.json` | No |
| `user` | `<data root>/v2/mcp.json` | Yes |
| `userAgents` | `~/.agents/mcp.json` | No |

Earlier layers take precedence, so the nearer layer wins. The file format is `{ "mcpServers": { "<name>": { … } } }`:

```json
{
  "mcpServers": {
    "demo": { "command": "node", "args": ["./server.mjs"], "env": { "TOKEN": "…" } },
    "remote": { "type": "http", "url": "https://example.com/mcp", "headers": { "Authorization": "Bearer …" } }
  }
}
```

The transport is the first recognisable value among `type`, `transport` and `transportType` (`stdio` / `http` / `sse`); when none of them is set, an entry with a `command` counts as `stdio` and an entry with a `url` counts as `http`. `disabled: true` keeps an entry out of the candidates: disabling is done through the field rather than by deleting the entry, because deleting it would let a configuration of the same name in a farther layer take effect again. An entry whose transport cannot be determined is skipped.

Configuration is managed with `config.mcp.list` / `config.mcp.update` / `config.mcp.delete` (each taking `workspaceId`). Only the writable layers above can be written to; writing to any other layer answers `mcp-layer-not-writable`.

## Runtime tools

The tools of a connected MCP server do not enter the capability list one by one; they are called through the following tools:

| Tool | Effect |
|---|---|
| `load_mcp` | Connects to a server and reads its list of tools, resources and skills; `include_manifest: false` connects without reading the manifest |
| `call_mcp_tool` | Calls a tool directly by server, tool name and arguments |
| `read_mcp_resource` | Reads a resource |
| `get_mcp_task_result` | Fetches the result of a long-running task |
| `cancel_mcp_task` | Cancels a long-running task |

A server name and a tool name may also be written together as the alias `mcp__<server>__<tool>`. When the model calls an unrecognised tool name, the `unknown-tool-hint` plugin recognises that alias and turns it into a proxied call; otherwise it answers `Tool "<name>" does not exist.` (adding a hint about `call_mcp_tool` and the alias form when MCP servers are configured).

When a long-running task started by an MCP server reaches a terminal state, a message is delivered back to the session that started it with high priority (source label `mcp:<server name>`), telling the model to fetch the result with `get_mcp_task_result`; when the originating session no longer exists, that notice is dropped.

## Permissions and refreshing

Whether an MCP server is available is controlled by the `permissions.mcps` of the agent definition (see [Permissions](index.md#permissions)). After adding or changing `mcp.json`, follow the instructions under [Refreshing](index.md#refreshing) to make the change take effect.
