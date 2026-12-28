# Automatic refresh (auto-refresh)

`AutoRefreshPlugin` (id `auto-refresh`) registers the `autoRefreshTools` setting and, at the tier that setting selects, rescans the workspace of a session when its inner or outer loop starts, so tools, skills and MCP servers added to the directory become visible to the next request. Install it when the sources should pick up directory changes on their own; the full report of a rescan is described under [Refreshing](../../host/guide/capabilities.md).

## What it provides

| Item | Value |
|---|---|
| Export | `AutoRefreshPlugin` |
| Plugin id | `auto-refresh` |
| Setting | `autoRefreshTools`: `type: "string"`, values `inner-loop-start`, `outer-loop-start`, `off`, default `inner-loop-start`; its label is `When the model sees tools, skills or MCP servers added to the directory` |
| Pipeline | `innerLoopStart`, `outerLoopStart` |
| Services, procedures, notices, events | None (the rescan runs through `app.workspaces.reload(workspace_id)`, and the workspace emits `workspace.refreshed` afterwards) |
| `needs` | `settings` |

## Tiers and timing

| Tier | When the rescan runs |
|---|---|
| `inner-loop-start` (factory value) | At the start of every inner loop (before each request) |
| `outer-loop-start` | At the start of every batch |
| `off` | No automatic rescan; only `workspace.reload` has an effect |

- The tier is read for the workspace of the session (project layer first, then the user layer and the factory value); a session without a workspace reads the user layer.
- Rescans of one workspace are merged: while a rescan is running, later requests wait for it instead of scanning again.
- Writing a tier outside the three values is rejected by the settings module; a broken value already in the configuration file is treated as the factory tier, with one warning naming what was written and which tier was used.
- `agents-host` assembles this plugin by default (it belongs to the behaviour group of the optional plugins).

## Relations to other modules

- Settings: [Settings (settings)](settings.md) registers, reads and writes the field, and what `autoRefreshTools` means is described under [Settings](../../host/guide/settings.md); the translation of its label is provided by the host in the current language (see [Plugin text](i18n.md)).
- Workspaces: `reload` of the [Workspace (workspace)](workspace.md) plugin is the entry point of a rescan, and its return fields are described under [Capabilities and permissions](../../host/guide/capabilities.md); each source behaves as described in [Skills (skills)](skills.md), [User tools (user-tools)](user-tools.md) and [MCP (mcp)](mcp.md).
- [Plugins](index.md): the plugin interface and the built-in plugin list.

## Related links

- [Refreshing](../../host/guide/capabilities.md)
- [Settings](../../host/guide/settings.md)
- [Plugins](index.md)
