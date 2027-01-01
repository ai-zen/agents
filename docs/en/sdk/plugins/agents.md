# Agent definitions plugin (agents)

The `agents` plugin provides `app.agents`: it reads and writes the agent definitions stored in `<data root>/v2/agents/<id>.json` and mounts the `agents.*` procedures. It is preinstalled on `App`; the meaning of the definition fields is described under [Agent definitions](../../host/guide/settings.md), while this page covers loading, writing and reloading.

## What it provides

| Item | Content |
|---|---|
| Exports | `AgentsPlugin`, `Agents`, `agentsRoutes`, `reloadDefinition`, `AGENT_RELOADED_NOTICE_CODE`, `DENY_ALL`, `dimensionSchema`, `verdictOf` (package root), and the types `AgentDefinition`, `AgentDefinitionRow`, `Dimension`, `PermissionNames`, `Permissions` |
| Plugin id | `agents` |
| Service field | `app.agents` (`Agents`) |
| Routes | `agents.list`, `agents.get`, `agents.create`, `agents.update`, `agents.delete`, `agents.reset` (`agentsRoutes`) |
| Storage | `<data root>/v2/agents/<id>.json`, where the file name is the definition id |
| Settings | none |

`install` creates `new Agents(app)`, puts it on `app.agents`, runs `await agents.load()`, and adds `agentsRoutes` to `app.routes`.

## Loading and reading

- `load()` scans every `.json` file under `paths.agentsDir`; a directory that does not exist counts as empty. The following files are warned about once each and skipped: unreadable files, content that is not a JSON object, a missing `version` field or one that is not `2`, and a file whose `id` differs from its file name.
- A definition id must match `^[A-Za-z0-9][A-Za-z0-9._-]*$`; a write with any other id answers `agent-id-invalid`.
- The three factory-preinstalled definitions (`default`, `router`, `worker`) are ensured by the start-up bootstrap of `app.start()`, before this plugin installs: a missing file is written; a broken file is renamed to `<file>.broken` for archival and the factory definition is written back; a `custom: true` definition is left alone and any other one whose messages differ gets the factory messages synced; a file whose `version` is not `2` makes start-up fail and names that file.
- Reading: `list()` returns the definitions sorted by file name; `get(id)` returns one definition; `refresh(id)` reads a single file again and drops the id from the list when the file is gone; `promptOf(id)` returns a copy of the preset messages; `document(id)` / `documents()` return copies of the raw documents; `documentOrThrow(id)` answers `agent-missing` when the definition does not exist.
- Permissions: an absent or `null` `permissions` counts as `DENY_ALL` (`{ allow: [] }` on every dimension); when the top level carries both `allow` and `deny`, or a dimension carries neither or both, a warning is logged and that scope falls back to denying everything; name lists keep non-empty strings only. The meaning of the dimensions is described under [Capabilities and permissions](../../host/guide/capabilities.md).
- A `model_params` that is not an object, or a `reasoning_level` outside the levels the kernel supports, is warned about and counts as a `null` `model_params.reasoning_level` for that definition.
- Unknown fields in a definition file (including unknown keys under `model_params`) are warned about once per file and ignored: `Cannot read {key} of agent definition "{file}": unknown field, ignored`.

## Writing and validation

`create`, `update`, `remove` and `reset` (behind `agents.create` / `update` / `delete` / `reset`) and `write(id, document)` are what touch the disk; written files carry `version: 2`, and a document whose content would not change is not rewritten. A failed check answers one of these codes:

| Code | When it is returned |
|---|---|
| `agent-id-invalid` | The id does not match `^[A-Za-z0-9][A-Za-z0-9._-]*$` |
| `agent-id-mismatch` | A direct `write(id, document)` whose `id` differs from the file name |
| `agent-id-immutable` | `update` tries to change the id |
| `agent-exists` | `create` names an id that already exists |
| `agent-missing` | The definition does not exist (`agents.get`, `update`, `remove` and others) |
| `agent-not-in-catalog` | `reset` names an id that is not a factory-preinstalled definition (`default` / `router` / `worker`) |
| `agent-system-message-missing` | `messages` holds no message whose `role` is `system` |
| `agent-permission-ambiguous` | A dimension gives both `allow` and `deny`, or neither |
| `agent-permission-names` | The permission names are not an array of strings |
| `agent-model-params-invalid` | `model_params` is not an object, or `model_params.reasoning_level` is not a level the kernel supports |
| `agent-model-missing` | `model_id` is not in the model catalog |

- `update` merges `change` into the existing definition at the top level; `id` cannot be changed. When the merged result equals the existing definition, the existing one is returned without writing or reloading.
- After `remove` deletes the file, a `default_agent` that pointed at that definition is also cleared from the user layer and from the settings of every project that referred to it.
- `reset` rewrites the file from the factory definition of that id (`default` / `router` / `worker`), keeps `created_at`, sets `updated_at` and sets `custom` to `false`.
- An extension field claimed through `app.rows.claim("agent", …)` can refuse the write through its `checkFile`.

## Reloading after a write

`create`, `update` and `reset` call `reloadDefinition(app, agent_id)` (also exported from the package root) when the document changed; `remove` and a direct `write` do not trigger a reload.

- For every session whose `agent_id` matches and which is currently open, a `warning` notice with code `agent-reloaded` is pushed and `app.sessions.restart(session_id, { tool_change: "refresh" })` reloads that session with the new definition (when the new definition changes permissions, the frozen tool list is replaced with the new assembly). The notice text is `The agent definition "{name}" has been updated and this session will be reloaded with the new definition: the running round will be interrupted; queued messages are kept and will continue after the reload. The new prompt applies only to sessions created afterwards; this session keeps its current prompt.`; a definition without a `name` gets the variant without the name.
- A failed restart is logged as `Cannot reload the definition "{agent_id}" for session "{session_id}": {why}`, and the remaining sessions are still processed.
- The run ends by emitting `agents.changed` with the payload `{ agent_id, reloaded, session_ids }`; a subscriber that throws is logged as `A subscriber of "agents.changed" threw: {why}`.

## Use and configuration

- Preinstalled: `builtinPlugins()` includes `new AgentsPlugin()`, so `App` registers it on construction and installs it on `app.start()`.
- Both `requires` and `needs` are empty: `install` only reads `paths.agentsDir`, while writing and reloading use the model catalog, the settings, the workspaces, the sessions and the notices at call time.
- Editing a definition file does not read it again by itself: a write through a procedure triggers the reload, while after editing a file on disk use `refresh(id)`, `load()` or the `workspace.reload` procedure.

## Uninstalling

The plugin has no `uninstall`: `app.unuse("agents")` and `app.stop()` remove the `agents.*` routes and the `app.agents` field, leaving the files under `agents/` and any data already produced untouched. No built-in plugin depends on this one through `requires`, so uninstalling is not refused; the `guard` and `peer-sessions` plugins declare the service in `needs`, which is checked at install time only. Session creation, model resolution and the guard line read `app.agents`, so those features lack the service once it is uninstalled.

## Related pages

- [Plugins](index.md): the plugin interface and assembly order
- [Agent definitions](../../host/guide/settings.md): the definition fields and the procedure list
- [Settings plugin](settings.md): the `default_agent` reference and its removal
- [Model catalog](models.md): the model catalog that `model_id` refers to
- [Capabilities and permissions](../../host/guide/capabilities.md): the permission dimensions and how they decide
- [Sessions](../../host/guide/sessions.md): reloading sessions after a definition is written
