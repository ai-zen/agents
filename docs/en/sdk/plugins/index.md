# Plugins

This page covers the role of plugins on the host, the `Plugin` interface and assembly order, the built-in plugin list, and the plugin list `agents-host` assembles. For user plugins on disk, see [User plugins](user-plugins.md); for translations of a plugin's own text, see [Plugin text](i18n.md); for embedding the host in your own project, see the [SDK](../reference.md).

`App` on its own provides only the base structure: paths, a clock, an event bus, and `rows` / `pipelines` / `sources` / `translator`. **Every feature is assembled through plugins.** The `App` constructor therefore registers a set of **preinstalled plugins** (the domain plugins plus `sqlite-store` / `file-blobs`, that is the `builtinPlugins()` list), so `new App({ paths })` followed by `app.start()` already provides storage, settings, sessions, workspaces, the model catalog and the base routes. Optional capabilities (tools, MCP, handoff, the outward-facing interfaces and so on) are added with `app.use`.

## The plugin interface

```ts
interface Plugin {
  readonly id: string;
  readonly requires?: readonly string[];
  readonly needs?: readonly ServiceName[];
  install(app: App): void | Promise<void>;
  uninstall?(app: App): void | Promise<void>;
}
```

- `app.use(plugin)` only **registers** a plugin; the list can still be changed between registration and `app.start()`. Calling `app.use` after `start()` is rejected, and registering the same id twice is rejected as well. To replace the preinstalled storage or blobs plugin, exclude it with `AppDeps.without`: `new App({ paths, without: ["sqlite-store", "file-blobs"] })`, then `app.use(new MemoryStorePlugin(store))`.
- `app.start()` orders the registered plugins by `requires` (a dependency is installed first; plugins without dependencies keep their registration order) and awaits each `install(app)`. A plugin that lists in `needs` a service its `install` reads is set aside while that service is missing and retried after every plugin that does install; if a service is still missing when the queue is exhausted, `start()` fails. A `requires` naming an unregistered plugin, or a dependency cycle, makes `start()` fail and states the reason.
- A plugin's `install` both mounts and starts what it owns (`McpPlugin`, `TrpcPlugin` and `UpgradesPlugin` start their service inside `install`; `AcpPlugin` mounts `app.acp` there). When `install` throws part-way, every route, source, settings key, pipeline, service field and row extension registered during that install is rolled back.
- `app.unuse(id)` calls the plugin's `uninstall(app)` and then removes everything it registered. While another plugin lists it in `requires`, the plugin cannot be uninstalled (`plugin-in-use`, naming the dependants).
- `app.stop()` closes all sessions, then calls each plugin's `uninstall(app)` in reverse install order (a plugin whose `uninstall` fails is logged and the remaining plugins are still processed), and finally releases `app.lock`.

Inside `install` you receive the same `App` the host itself uses:

| Operation | Notes |
|---|---|
| Assign a service field | Put your own service on `app` (for example `app.greeting = service`); to use a service another plugin provides, narrow the parameter type: `install(app: App & { greeting: Greeting })`. Services of the built-in plugins already carry their type on `App`, so using `app.handoff` only needs `requires: ["handoff"]` |
| `app.routes.push(table)` | Add a tRPC route table; `hostProcedure` already carries the token check and the uniform error shape, and `hostStream(schema)` declares the frame shape of a subscription |
| `app.settings.register(entry)` | Declare a setting (`key`, `type`, `values` / `range` / `choices`, `default`, optional `title`, `label`) |
| `app.sources.register(source)` | Add a source that offers candidates (tools / skills / MCP) for a directory |
| `app.pipeline(stage, middleware)` | Hook a stage of the agent loop; returning a string from `middleware` blocks that step and uses the string as the reason |
| `app.on(event, handler)` | Subscribe to an event |
| `app.rows.claim("session" \| "agent", cells)` | Add one extension field to session rows or agent rows |

The stages that can be hooked (`StageName`, the `on…` hook names with a lower-case first letter) are: `init`, `start`, `inboxOutputPaused`, `inboxOutputResumed`, `inboxInputPaused`, `inboxInputResumed`, `abort`, `idle`, `stop`, `kill`, `outerLoopStart`, `outerLoopEnd`, `innerLoopStart`, `innerLoopEnd`, `toolStart`, `unknownTool`, `toolEnd`.

The services (`store`, `blobs`, `assets`, `settings`, `agents`, `forms`, `models`, `notices`, `schedules`, `sessions`, `workspaces`, `credentials`, `search`, `handoff`, `guard`, `mcp`, `upgrades`, `acp`, `trpc`, `asyncTasks` and `userPlugins`) are plain optional fields on `App`: the name-to-type map is `ServiceMap`, and the type of `App` is the shell combined with that map, so `app.credentials` is typed `Credentials` and reading `app.sessions` / `app.mcp` is typed directly. A plugin assigns the field in `install`; clearing it is handled by the install snapshot and rollback. A service whose plugin is not installed is `undefined` at runtime, and reading it does not throw. Use `app.hasService(name)` to check whether a service is present; `app.serviceNames` lists the service names that are present (the handshake's `modules` is that list). The image-model view lives on `app.models`: read `app.models.image_models()` and pick through `app.models.pickImageModel()`. `ServiceMap`, `SERVICE_NAMES` and `ServiceName` are exported from the package root.

## The built-in plugins

| Export | id | What it provides |
|---|---|---|
| `SqliteStorePlugin` | [`sqlite-store`](sqlite-store.md) | `app.store`: SQLite on `<data root>/v2/ai-zen.db` (runs in a dedicated worker); `uninstall` closes the database and worker asynchronously |
| `MemoryStorePlugin` | [`memory-store`](memory-store.md) | `app.store`: an in-memory store (for tests) |
| `FileBlobsPlugin` | [`file-blobs`](file-blobs.md) | `app.blobs`: bytes stored under `<data root>/v2/assets/` |
| `MemoryBlobsPlugin` | [`memory-blobs`](memory-blobs.md) | `app.blobs`: an in-memory store (for tests) |
| `SettingsPlugin` | [`settings`](settings.md) | `app.settings`: the settings registry over the two JSONC layers; registers the core fields and reads the files on `install` |
| `AgentsPlugin` | [`agents`](agents.md) | `app.agents`: `agents/*.json`, with the `agents.*` routes |
| `SearchPlugin` | [`search`](search.md) | `app.search`: full-text search over messages and sessions, with the `search.messages` / `search.sessions` routes and the `session-search` source (`find_session_content` / `read_session_content`) |
| `CredentialsPlugin` | [`credentials`](credentials.md) | `app.credentials` and the `credentials.*` routes: creating, listing, revoking and verifying access tokens |
| `AssetPlugin` | [`asset`](asset.md) | `app.assets` (assets), with the `asset.*` routes |
| `FormPlugin` | [`form`](form.md) | `app.forms`: questions to the user and their answers, with the `form.*` routes |
| `ModelsPlugin` | [`models`](models.md) | `app.models`: reading, resolving and writing the model catalog file `models.json`, with the `models.*` routes |
| `NoticePlugin` | [`notice`](notice.md) | `app.notices`: session and host notices, with the `notice.*` routes |
| `SessionPlugin` | [`session`](session.md) | `app.sessions`: session records and running sessions, with the `session.*` routes |
| `WorkspacePlugin` | [`workspace`](workspace.md) | `app.workspaces`: working directories, sources and assembly, with the `workspace.*` routes |
| `BuiltinToolsPlugin` | [`builtin-tools`](builtin-tools.md) | The source of the built-in tools |
| `AsyncTasksPlugin` | [`async-tasks`](async-tasks.md) | Background tasks: `async_exec`, `async_cancel` and result delivery |
| `SchedulesPlugin` | [`schedules`](schedules.md) | Schedules: `app.schedules`, the `schedule.*` routes, the `schedule_*` tools and the `keep_awake` setting |
| `UserToolsPlugin` | [`user-tools`](user-tools.md) | `.js` / `.mjs` user tools on disk |
| `SkillsPlugin` | [`skills`](skills.md) | Skills and `load_skill` |
| `McpPlugin` | [`mcp`](mcp.md) | MCP configuration, connections, `load_mcp` / `call_mcp_tool` / `read_mcp_resource` and the two task tools, with the `mcp.servers.*` routes |
| `PeerSessionsPlugin` | [`peer-sessions`](peer-sessions.md) | `create_session`, `post_message`, `read_session_status`, `wake_session` |
| `HandoffPlugin` | [`handoff`](handoff.md) | `app.handoff`, the handoff document and swap, thresholds, automatic handoff, and the handoff routes (`handoff.start` / `handoff.cancel` / `handoff.status` / `session.updateAutoHandoff`) |
| `GuardPlugin` | [`guard`](guard.md) | `app.guard`, the guard-line block and `session.updateThresholds` (requires `handoff`) |
| `ScanGuardPlugin` | [`scan-guard`](scan-guard.md) | Blocks whole-disk scans and recursive scans of `node_modules` at `toolStart` |
| `UnknownToolHintPlugin` | [`unknown-tool-hint`](unknown-tool-hint.md) | Answers for unrecognised tool names (including the `mcp__<server>__<tool>` alias proxy) |
| `CrashPlugin` | [`crash`](crash.md) | Writes a dump file under `logs/crash/` and sends a notice |
| `AutoRefreshPlugin` | [`auto-refresh`](auto-refresh.md) | Registers `autoRefreshTools` and rescans workspaces on the tier it selects |
| `AcpPlugin` | [`acp`](acp.md) | `app.acp`: the ACP service |
| `TrpcPlugin` | [`trpc`](trpc.md) | `app.trpc`: the WebSocket listener, `host.json`, the local token and the relay (requires `credentials`) |
| `UpgradesPlugin` | [`upgrades`](upgrades.md) | `app.upgrades`: the version pin, the upgrade exit and `upgrades.upgrade` |
| `UserPluginsPlugin` | [`user-plugins`](user-plugins.md) | `app.userPlugins`: scans `<data root>/v2/plugins/`, reads the manifests, imports the entry modules and installs the user plugins; it also provides the enabled state in `plugins.json` and the `userPlugins.list` / `userPlugins.setEnabled` / `userPlugins.reload` routes |

## Plugins assembled by `agents-host`

The plugin list `agents-host` assembles: the preinstalled plugins come with `App`, so the host only calls `app.use` for the optional ones — `builtin-tools`, `async-tasks`, `user-tools`, `skills`, `mcp`, `peer-sessions`, `schedules`, `handoff`, `guard`, `scan-guard`, `unknown-tool-hint`, `crash`, `auto-refresh`, then `acp`, `trpc`, `upgrades`, and last `user-plugins` (a user plugin may list the earlier plugins in `requires`, so they have to be in place by then). The preinstalled plugins and the plugins listed above all have `origin: "factory"` and cannot be disabled.

## A minimal plugin

The example below shows how to write a plugin as a TS module; the same example written as a user plugin on disk is on the [User plugins](user-plugins.md) page.

**As a TS module** (for example when you assemble the SDK yourself):

```ts
import { z } from "zod";
import { hostProcedure } from "@ai-zen/agents-sdk";
import type { App, Plugin } from "@ai-zen/agents-sdk";

interface Greeting {
  greet(name: string): string;
}

type GreetingApp = App & { greeting?: Greeting };

export const greeting: Plugin = {
  id: "greeting",
  requires: ["settings"],
  install(app: GreetingApp): void {
    const service: Greeting = { greet: (name) => `Hello, ${name}!` };
    app.greeting = service;

    app.settings.register({
      key: "greetingStyle",
      type: "string",
      values: ["plain", "loud"],
      default: "plain",
      // A setting's title and label hold English source strings; translations can be
      // registered with app.translator.register inside install (see the Plugin text page)
      label: "How the greeting tool answers",
    });

    app.routes.push({
      "greeting.hello": hostProcedure
        .input(z.object({ name: z.string().min(1) }))
        .output(z.object({ text: z.string() }))
        .query(({ input }) => ({ text: service.greet(input.name) })),
    });
  },
};
```

`requires: ["settings"]` is present because `install` calls `app.settings.register(...)`; add `"trpc"` as well when the plugin uses `app.trpc.procedure` or expects its own routes to be served. The services of the built-in plugins already carry their type on `App`, so naming the plugin id in `requires` is enough; for a service another plugin adds, narrow the parameter type to `App & { greeting: Greeting }` and name that plugin's id in `requires`.
