# Plugins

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
| `app.settings.register(entry)` | Declare a setting (`key`, `type`, `values` / `range` / `choices`, `default`, `label`) |
| `app.sources.register(source)` | Add a source that offers candidates (tools / skills / MCP) for a directory |
| `app.pipeline(stage, middleware)` | Hook a stage of the agent loop; returning a string from `middleware` blocks that step and uses the string as the reason |
| `app.on(event, handler)` | Subscribe to an event |
| `app.rows.claim("session" \| "definition", cells)` | Add one extension field to session rows or definition rows |

The stages that can be hooked (`StageName`, the `on…` hook names with a lower-case first letter) are: `init`, `start`, `inboxOutputPaused`, `inboxOutputResumed`, `inboxInputPaused`, `inboxInputResumed`, `abort`, `idle`, `stop`, `kill`, `outerLoopStart`, `outerLoopEnd`, `innerLoopStart`, `innerLoopEnd`, `toolStart`, `unknownTool`, `toolEnd`.

The services (`store`, `blobs`, `assets`, `settings`, `config`, `definitions`, `forms`, `models`, `notices`, `sessions`, `workspaces`, `credentials`, `search`, `handoff`, `guard`, `mcp`, `upgrades`, `acp`, `trpc`, `tasks` and `plugins`) are plain optional fields on `App`: the name-to-type map is `ServiceMap`, and the type of `App` is the shell combined with that map, so `app.credentials` is typed `Credentials` and reading `app.sessions` / `app.mcp` is typed directly. A plugin assigns the field in `install`; clearing it is handled by the install snapshot and rollback. A service whose plugin is not installed is `undefined` at runtime, and reading it does not throw. Use `app.hasService(name)` to check whether a service is present; `app.serviceNames` lists the service names that are present (the handshake's `modules` is that list). `app.images` is not one of those services: it returns `Images | undefined` (available only when the configuration contains image models). `ServiceMap`, `SERVICE_NAMES` and `ServiceName` are exported from the package root.

## The built-in plugins

| Export | id | What it provides |
|---|---|---|
| `SqliteStorePlugin` | `sqlite-store` | `app.store`: SQLite on `<data root>/v2/ai-zen.db`; `uninstall` closes the database |
| `MemoryStorePlugin` | `memory-store` | `app.store`: an in-memory store (for tests) |
| `FileBlobsPlugin` | `file-blobs` | `app.blobs`: bytes stored under `<data root>/v2/assets/` |
| `MemoryBlobsPlugin` | `memory-blobs` | `app.blobs`: an in-memory store (for tests) |
| `SettingsPlugin` | `settings` | `app.settings`: the settings registry over the two JSONC layers; registers the core fields and reads the files on `install` |
| `ConfigPlugin` | `config` | `app.config`: the merged endpoint / model / image-model catalog |
| `DefinitionsPlugin` | `definitions` | `app.definitions`: `agents/*.json` |
| `SearchPlugin` | `search` | `app.search`: full-text search over messages and sessions, with the `search.messages` / `search.sessions` routes |
| `CredentialsPlugin` | `credentials` | `app.credentials`: creating, listing, revoking and verifying access tokens |
| `AssetPlugin` | `asset` | `app.assets` (assets) and `app.images` (the image-model view), with the `asset.*` routes |
| `FormPlugin` | `form` | `app.forms`: questions to the user and their answers, with the `form.*` routes |
| `ModelsPlugin` | `models` | `app.models`: resolving and writing the model catalog, with the `models.*` routes |
| `NoticePlugin` | `notice` | `app.notices`: session and host notices, with the `notice.*` routes |
| `SessionPlugin` | `session` | `app.sessions`: session records and running sessions, with `session.*` and `runtime.agent.runOnce` |
| `WorkspacePlugin` | `workspace` | `app.workspaces`: working directories, sources and assembly, with the `workspace.*` routes |
| `BuiltinToolsPlugin` | `builtin-tools` | The source of the built-in tools |
| `AsyncTasksPlugin` | `async-tasks` | Background tasks: `async_exec`, `async_timeout` and result delivery |
| `UserToolsPlugin` | `user-tools` | `.js` / `.mjs` user tools on disk |
| `SkillsPlugin` | `skills` | Skills and `load_skill` |
| `McpPlugin` | `mcp` | MCP configuration, connections, `load_mcp` / `call_mcp_tool` / `read_mcp_resource` and the two task tools, with the `config.mcp.*` routes |
| `PeerSessionsPlugin` | `peer-sessions` | `create_session`, `post_message`, `read_session_status`, `wake_session` |
| `HandoffPlugin` | `handoff` | `app.handoff`, the handoff document and swap, thresholds, automatic handoff, and the handoff routes (`handoff.start` / `handoff.cancel` / `handoff.status` / `session.updateAutoHandoff`) |
| `GuardPlugin` | `guard` | `app.guard`, the guard-line block and `session.updateThresholds` (requires `handoff`) |
| `ScanGuardPlugin` | `scan-guard` | Blocks whole-disk scans and recursive scans of `node_modules` at `toolStart` |
| `UnknownToolHintPlugin` | `unknown-tool-hint` | Answers for unrecognised tool names (including the `mcp__<server>__<tool>` alias proxy) |
| `CrashPlugin` | `crash` | Writes a dump file under `logs/crash/` and sends a notice |
| `AutoRefreshPlugin` | `auto-refresh` | Registers `autoRefreshTools` and rescans workspaces on the tier it selects |
| `AcpPlugin` | `acp` | `app.acp`: the ACP service |
| `TrpcPlugin` | `trpc` | `app.trpc`: the WebSocket listener, `host.json`, the local token and the relay (requires `credentials`) |
| `UpgradesPlugin` | `upgrades` | `app.upgrades`: the version pin, the upgrade exit and `host.upgrade` |
| `UserPluginsPlugin` | `user-plugins` | `app.plugins`: scans `<data root>/v2/plugins/`, reads the manifests, imports the entry modules and installs the user plugins; it also provides the enabled state in `plugins.json` and the `plugins.list` / `plugins.setEnabled` / `plugins.reload` routes |

The plugin list `agents-host` assembles: the preinstalled plugins come with `App`, so the host only calls `app.use` for the optional ones — `builtin-tools`, `async-tasks`, `user-tools`, `skills`, `mcp`, `peer-sessions`, `handoff`, `guard`, `scan-guard`, `unknown-tool-hint`, `crash`, `auto-refresh`, then `acp`, `trpc`, `upgrades`, and last `user-plugins` (a user plugin may list the earlier plugins in `requires`, so they have to be in place by then). The preinstalled plugins and the plugins listed above all have `origin: "factory"` and cannot be disabled.

## User plugins on disk

All of this belongs to the optional `UserPluginsPlugin` (id `user-plugins`): once that plugin is installed, `<data root>/v2/plugins/` is discovered and loaded; without it nothing is scanned — `app.plugins` is `undefined`, and the `plugins.*` routes are not in `app.routes`.

Each plugin occupies one directory under `<data root>/v2/plugins/<id>/`:

```
<data root>/v2/plugins/greeting/
├── plugin.json
└── index.mjs
```

`plugin.json`:

```json
{ "entry": "index.mjs", "requires": ["settings"] }
```

- `entry` is required: a relative path that, once resolved, still lies inside the plugin directory (an absolute path or one that leaves the directory is not accepted).
- `requires` is optional and defaults to `[]`; its entries are **ids of installed plugins** (factory plugins such as `trpc` or `settings` may be named).
- `id` may be given, but when it is, it must match the directory name.
- The default export of the entry is either a function (`install(app)`, synchronous or asynchronous) or an object with an `install` method (and an optional `uninstall`). Entries are imported as ESM with a fresh query parameter on every reload, so module-level state is initialised again each time.

State is recorded in `<data root>/v2/plugins.json` (which ids are disabled). The `install` of `UserPluginsPlugin` scans that directory and installs the plugins in dependency order; each plugin has one row:

| Field | Values |
|---|---|
| `origin` | `factory` / `user` |
| `enabled` | The enabled state you asked for (factory rows are always `true`) |
| `state` | `installed` / `disabled` / `failed` |
| `reason` | Why the plugin failed or is disabled (`manifest-missing`, `entry-unloadable`, `install-threw`, `requires-missing`, `id-is-factory` and others, turned into readable sentences) |

Management uses the following procedures (provided by `UserPluginsPlugin`), and each takes effect on the running app immediately:

| Procedure | Effect |
|---|---|
| `plugins.list` | Lists every row (`{ plugins: [...], stateError? }`) |
| `plugins.setEnabled { id, enabled }` | Disabling uninstalls the plugin and records it in `plugins.json`; enabling reads it from disk and installs it. A factory plugin answers `plugin-not-toggleable`; a user plugin whose dependencies are not installed is left in `state: "failed"` with a `reason` that names the missing plugin (`requires-missing`) |
| `plugins.reload` | Uninstalls every installed user plugin, then scans the directory, reads the files again and installs them |

`plugins.reload` imports the modules again, so edited files take effect without restarting the host. When a user plugin is still required by another plugin, that plugin cannot be uninstalled: its row keeps its state and `reason` states why. `app.unuse("user-plugins")` uninstalls the user plugins it loaded as well.

## A minimal plugin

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
      // A setting's label is a Chinese source string as well; register the English text
      // with app.translator.register inside install (see the next section)
      label: "问候工具的回答方式",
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

**As a user plugin on disk**: write the same `install` as the default export and add a `plugin.json`:

```js
// <data root>/v2/plugins/hello/index.mjs
export default {
  install(app) {
    app.pipeline("unknownTool", async (ctx, next) => {
      if (ctx.toolCall.function?.name === "hello") return "hello（该工具不存在，请使用可用工具完成工作）";
      return await next();
    });
  },
  uninstall(app) {
    // Undo anything install put on app; routes, sources, settings keys and pipelines are removed automatically
  },
};
```

```json
{ "entry": "index.mjs", "requires": [] }
```

After placing it in `<data root>/v2/plugins/hello/`, call `plugins.reload` (or restart the host, provided `UserPluginsPlugin` is installed) to install it; `plugins.list` then shows a row `{ id: "hello", origin: "user", state: "installed" }`. Entries on disk are imported as ESM without being transpiled; to use type annotations in a plugin, compile it to `.mjs` first.

## Plugin text (translation)

The SDK keys its text by the **Chinese source string** and ships an English dictionary of its own. For text a plugin adds to follow the host language, register the translations in `install`:

```ts
install(app: App): void {
  app.translator.register({
    en: {
      "问候工具的回答方式": "How the greeting tool answers",
      "你好，{name}！": "Hello, {name}!",
    },
  });

  app.settings.register({
    key: "greetingStyle",
    type: "string",
    values: ["plain", "loud"],
    default: "plain",
    label: "问候工具的回答方式",
  });

  const t = app.translator.t;
  app.log.warn(t("你好，{name}！", { name: "world" }));
}
```

- The key is the Chinese source string itself, so `zh` needs no registration (the source string is displayed as it is). To change the Chinese wording or to register another language, write that table to `register` in the same way.
- `t` looks up the registered tables first, then the built-in `en` dictionary (when the language is `en`), and finally the source string (warning once when a translation is missing).
- Registrations are recorded in the plugin's scope (`app.record`) and are withdrawn automatically by `uninstall`.
- A setting's `label` is a Chinese source string as well: translation happens on the host, and `settings.get` returns the `label` in the current language, so clients do not have to guess.
- Text used inside a session is translated with `app.translator.at({ workspaceId })`: the language comes from that workspace's `settings.language`.
