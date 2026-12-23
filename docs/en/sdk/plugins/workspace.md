# Workspace plugin (workspace)

The `workspace` plugin provides `app.workspaces`: it binds a working directory to a workspace record, collects the candidate capabilities offered by the registered sources, and mounts the `workspace.*` procedures. It is preinstalled on `App`. Sessions belong to a workspace, and the assembly of tools, skills and MCP servers is based on the workspace directory.

## What it provides

| Item | Content |
|---|---|
| Exports | `WorkspacePlugin`, `Workspaces`, `Workspace`, `Sources`, `assemble`, `workspaceRoutes`, `workspaceRowSchema` and the types `WorkspaceRow`, `Candidate`, `Candidates`, `Source`, `Assembly`, `AssemblyRequest`, `AssemblyShape`, `Rejection`, `ReloadCounts`, `ReloadedSource`, `ReloadStage`, `WorkspaceReloadReport`; the plugin directory also exports `DomainName`, `REREAD_STAGES` and the types `WorkspacesDeps`, `WorkspaceDeps` |
| Plugin id | `workspace` |
| Service field | `app.workspaces` (`Workspaces`) |
| Routes | `workspace.list`, `workspace.ensure`, `workspace.remove`, `workspace.rename`, `workspace.files`, `workspace.reload` (`workspaceRoutes`) |
| Tables | `workspaces` (`id`, `payload`, generated columns `cwd` with a unique index and `createdAt`) |
| Events | `workspace.created`, `workspace.removed`, `workspace.refreshed` |
| Settings | Registers no field; removing a workspace drops the cached project-level settings of that directory |

A workspace row is `{ id, cwd, name, createdAt }`, where `cwd` is the resolved absolute path.

## Procedures

| Procedure | Input | Output |
|---|---|---|
| `workspace.list` | none | `{ workspaces }` |
| `workspace.ensure` | `{ cwd, name? }` | `{ workspace }`; `cwd` is resolved to an absolute path and must be an existing directory, otherwise `cwd-not-directory`; an existing workspace for that directory is returned as it is, otherwise a new one is created (`name` defaults to the directory name) |
| `workspace.remove` | `{ workspaceId }` | `{ sessions, messages, inbox }` |
| `workspace.rename` | `{ workspaceId, name }` | `{ workspace }`; `workspace-missing` when the workspace does not exist |
| `workspace.files` | `{ workspaceId, query? }` | `{ state, files }` with `state` either `scanning` or `ready` |
| `workspace.reload` | `{ workspaceId }` | the refresh report described below |

- `workspace.remove` deletes the sessions of that workspace one by one (reusing `session.delete`), then deletes the workspace row and the running workspace object, and drops the cached project-level settings for that directory; it returns the deleted session ids together with the message and queue counts.
- `workspace.rename` only changes the row and emits no event; `workspace.ensure` emits `workspace.created` only when it creates a record.
- `workspace.files` feeds `@` completion: the directory is scanned in the background, so before the scan finishes it answers `{ state: "scanning", files: [] }`, and once it is done `{ state: "ready", files }`; `query` filters by a case-insensitive substring of the path. The scan skips hidden directories and `node_modules`, `.git`, `dist`, `build`, `coverage`, `.next`, `target`, `vendor`, descends at most 6 levels, lists at most 500 files and stops after 5 seconds; results are cached for 15 seconds and rescanned when the cache expires. An unknown workspace answers `workspace-missing`, and a `cwd` that is no longer a directory answers `workspace-cwd-missing`.

## The refresh report

The result of `workspace.reload` (`WorkspaceReloadReport`):

| Field | Meaning |
|---|---|
| `workspaceId` / `cwd` | The refreshed workspace and its directory |
| `live` | Whether that workspace had a running workspace object at that moment |
| `reread` | Whether each of the two re-read steps succeeded: `config` (`app.config.reload()`) and `definitions` (`app.definitions.load()`) |
| `errors` | Failed steps with their reasons; `stage` is `config` or `definitions` |
| `sources` | Per source, the candidate counts (`counts` over the `tools`, `skills` and `mcps` dimensions) and a `failed` flag |
| `available` | Total candidate counts per dimension |
| `notRefreshed` | The id, `cwd` and `live` flag of the other workspaces (only the given workspace is refreshed) |

The flow: the configuration and the agent definitions are read again (a failure is logged as a warning and its reason goes into `errors`, while the workspace keeps using the previous reading); when the configuration re-read succeeded, the model choice of running sessions is refreshed; the running workspace object forgets its discovery results and every source is asked to `forget` and then to `discover` (a failing source is recorded in `failed` and logged); candidate counts are collected per source; running sessions are re-assembled with the new tool list. When it is done, `workspace.refreshed` is emitted (`workspaceId`, `cwd`, `live`, `available`, `seated`), where `seated` is the number of re-assembled sessions and does not appear in the procedure result.

## Workspace objects and assembly

`app.workspaces.open(id)` returns a `Workspace` object and starts discovery for that directory; a waking session takes its assembly from it:

- `Workspace.discover()` calls `discover(cwd)` on every source, logging a warning and skipping the source when it fails; the discovery result is cached per directory and `forget()` drops the cache.
- `Workspace.assembly({ model, permissions, shape })` calls `assemble()`: candidates are collected from all sources, a candidate name registered later wins, and candidates are then rejected with a recorded reason for a missing domain (`missing-domain`), the model input (`model-input`), permissions (`not-allowed` / `denied`) and shape (`excluded`). The complete rules are in [Capabilities](../../host/guide/capabilities.md).
- Custom sources are registered with `app.sources.register(source)` (the `Source` interface: `discover`, optional `forget`, `candidates`, `instantiate`); one `id` cannot be registered twice.

## Limits and error codes

| Error code | Condition |
|---|---|
| `cwd-not-directory` | The `cwd` given to `workspace.ensure` is not an existing directory |
| `workspace-missing` | The workspace does not exist: `workspace.rename`, `workspace.files`, `workspace.reload` and service calls such as `open` / `assembly`; `workspace.remove` does not fail for an unknown id and answers empty lists with zero counts |
| `workspace-cwd-missing` | The `cwd` of the workspace row is no longer a directory (`workspace.files`) |

An empty `cwd` given to `workspace.ensure` is rejected by the input schema (`input-invalid`). One directory maps to one workspace only: the unique index on `cwd` and the lookup by `cwd` together guarantee it.

## Relation to other modules

- Sessions: `session.create` checks that the workspace exists and waking passes through `app.workspaces.open` to obtain the assembly; `session.list { workspaceId }` filters by workspace, see [Sessions](../../host/guide/sessions.md).
- Settings: the project layer is read from the workspace directory (`<cwd>/.ai-zen/settings.json`), see [Settings](../../host/guide/settings.md).
- Capability sources: built-in tools, skills, MCP servers, user tools and peer-session tools are all registered on `app.sources` as `Source` objects, see [Capabilities](../../host/guide/capabilities.md).
- MCP and the model catalog: `workspace.reload` re-reads the configuration and the agent definitions, so changes written to the model catalog and to the MCP configuration on disk take effect through this procedure.

## Uninstalling

The plugin has no `uninstall`: `app.unuse("workspace")` and `app.stop()` remove the `workspace.*` routes and the `app.workspaces` field, while workspace rows stay in the database. No built-in plugin depends on this one through `requires`, so uninstalling is not refused; waking and assembling a session needs this service, so sessions can no longer be woken without it.

## Related pages

- [Plugins](index.md): the plugin interface and assembly order
- [Sessions](../../host/guide/sessions.md): the relation between a workspace and its sessions
- [Capabilities](../../host/guide/capabilities.md): sources, permissions and refresh
- [Settings](../../host/guide/settings.md): the project-level settings file
- [Config plugin](config.md): reading and re-reading `app.config`
- [SQLite store](sqlite-store.md): the `workspaces` table
