# Unknown tool hint (unknown-tool-hint)

`UnknownToolHintPlugin` (id `unknown-tool-hint`) answers with actionable guidance when the model calls a tool that does not exist, and treats a name of the form `mcp__<server>__<method>` as an actual MCP tool call handed to the server. Install it when the model should learn how to reach MCP tools through `call_mcp_tool`.

## What it provides

| Item | Value |
|---|---|
| Export | `UnknownToolHintPlugin` |
| Plugin id | `unknown-tool-hint` |
| Pipeline | `unknownTool` (the string the middleware returns becomes the result body of that unknown tool call) |
| Services, procedures, settings, notices, events | None |
| `requires` / `needs` | None; `install` only reads `app.mcp` when it needs to, and a missing `mcp` plugin counts as no MCP servers in this directory |

## The three answers for an unknown name

When the name does not start with `mcp__`, the answer depends on the MCP configuration of that working directory and on the tools currently available (a missing tool name counts as `unknown`):

| Condition | Answer |
|---|---|
| MCP servers are configured and not disabled, but `call_mcp_tool` is not among the available tools | `Tool "<name>" does not exist. An MCP server is configured, but the call_mcp_tool permission is disabled — adjust permissions if you need to use MCP tools.` |
| MCP servers are configured and not disabled, and `call_mcp_tool` is available | `Tool "<name>" does not exist. To call MCP tools, use call_mcp_tool, or name the tool as "mcp__<server>__<method>".` |
| No MCP server is configured for this directory | `Tool "<name>" does not exist.` |

MCP configuration layers are described in [MCP (mcp)](mcp.md); whether `call_mcp_tool` is available is decided by `permissions.tools` (see [Capabilities and permissions](../../host/guide/capabilities.md)).

## The `mcp__<server>__<method>` alias

A name starting with `mcp__` is handled as an alias:

- The server name is the longest prefix matching `mcp__<server>__`; the rest is the method name, so server names and method names that themselves contain `__` resolve correctly.
- Arguments are handed to the server unchanged; the method schema is not validated locally.
- `load_mcp` is not needed first: a server that is not connected is connected first. The result is the same as calling `call_mcp_tool` directly.
- The alias shares the two permission dimensions with `call_mcp_tool`: `tools` must allow `call_mcp_tool`, and `mcps` must allow that server.

Alias failures answer in the same English form:

| Situation | Answer (`<name>` is the tool name) |
|---|---|
| No server matches | `Tool "<name>" does not exist. Cannot call it as an MCP alias: no MCP server name starts "<tail>". Known servers: <ids or (none)>.` |
| `tools` does not allow `call_mcp_tool` | `Tool "<name>" does not exist. Cannot call it as an MCP alias: the "tools" permission does not allow "call_mcp_tool" — adjust permissions if you need to use MCP tools.` |
| `mcps` does not allow the server | `Tool "<name>" does not exist. Cannot call it as an MCP alias: the "mcps" permission does not allow the MCP server "<server>".` (the server's methods are not listed) |
| Connecting to the server fails | `Tool "<name>" does not exist. Cannot call it as an MCP alias: connecting to MCP server "<server>" failed: <reason>` |
| The server has no such method | `Tool "<name>" does not exist. Cannot call it as an MCP alias: MCP server "<server>" does not have a method named "<method>". Methods: <list, or (none)>.` |
| The result carries media blocks | `Tool "<name>" does not exist. Cannot hand back the result of "<server>.<method>" here: it carries media blocks, which this alias form cannot return — call call_mcp_tool instead.` |

`<tail>` is the name with the `mcp__` prefix removed. When the `mcps` dimension does not allow the server, no connection is attempted.

## Relations to other modules

- [MCP (mcp)](mcp.md): server configuration, connections and the `call_mcp_tool` tool definition.
- [Capabilities and permissions](../../host/guide/capabilities.md): the verdicts of the `tools` and `mcps` dimensions.
- [Plugins](index.md): the plugin interface and the built-in plugin list.

## Related links

- [MCP (mcp)](mcp.md)
- [Capabilities and permissions](../../host/guide/capabilities.md)
- [Plugins](index.md)
