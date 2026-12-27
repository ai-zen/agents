---
title: MCP progressive disclosure
description: An animated introduction to MCP progressive disclosure: the context holds only the runtime tools and a server enum; connections and manifests arrive on demand, renew while in use and are reclaimed when idle
locale: en
---

# MCP progressive disclosure

An MCP server can expose dozens of tools, and putting every tool description into the context at once would take a large share of it. AI-Zen applies progressive disclosure to MCP: the model's context always holds only five runtime tools and a server enum (server name plus a one-line description), the connection, the manifest and call results enter the context only after the model asks for them, and idle connections are reclaimed. The animation below walks through six steps.

<McpDisclosureAnimation lang="en" />

## What the animation maps to

The counts and tool names in the animation are illustrative; the real values come from the connected server. The steps correspond to the implementation as follows.

| Animation step | Actual behaviour |
|---|---|
| Placeholder (step 1) | Only `load_mcp`, `call_mcp_tool`, `read_mcp_resource`, `get_mcp_task_result` and `cancel_mcp_task` enter the context; servers appear in the `server` parameter description and `enum` of `load_mcp` as name plus a one-line description, and the servers' own tools never enter the context. `permissions.mcps` and `permissions.tools` decide which servers and tools are visible. |
| On-demand connection (step 2) | The connection is established only after the model calls `load_mcp`; concurrent calls on one connection share a single attempt. |
| Manifest enters the context (step 3) | With `include_manifest` not set to `false`, the answer is `{ tools, resources, skills? }`. |
| Renewal (steps 4–5) | Every tool call and every hit on an existing manifest resets the idle timer; with the manifest already in the context, `include_manifest: false` returns counts only. |
| Reclaim (step 6) | Idle connections are dropped after 30 minutes for `stdio` and 5 minutes for `http` and `sse`; on a workspace refresh, servers that were removed or whose definition changed are disconnected too. |

## The same pattern for skills

Skills follow the same pattern: the skill list appears only in the parameter description and `enum` of `load_skill` (again name plus a one-line description), and only a called skill's full text enters the context.

## See also

- [MCP](mcp.md): the MCP plugin's runtime tools, configuration routes and connection behaviour.
- [Skills](skills.md): `load_skill` and the skill directories.
- [Capabilities overview and permissions](../../host/guide/capabilities.md): MCP configuration layers and permission decisions.
