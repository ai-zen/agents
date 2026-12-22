# Plugins

`App` on its own is a shell: paths, clock, an event bus, `rows` / `pipelines` / `sources` / `translator`. **Installing plugins is what puts things there** — so the `App` constructor registers a set of **preinstalled plugins** (the eleven domains plus `sqlite-store` / `file-blobs`; that is the `builtinPlugins()` list), and `new App({ paths })` followed by `app.start()` has storage, settings, sessions, workspaces, the model catalog and the base routes; the optional capabilities (tools, MCP, handoff, the doors, …) are yours to `app.use`.

## What a plugin is

```ts
interface Plugin {
  readonly id: string;
  readonly requires?: readonly string[];
  readonly needs?: readonly ServiceName[];
  install(app: App): void | Promise<void>;
  uninstall?(app: App): void | Promise<void>;
}
```

- `app.use(plugin)` only **registers**; you can still change your mind after that and before `app.start()`. `app.use` after `start()` is refused, and registering the same id twice is refused (to swap the preinstalled storage or blobs plugin, use `AppDeps.without`: `new App({ paths, without: ["sqlite-store", "file-blobs"] })`, then `app.use(new MemoryStorePlugin(store))`).
- `app.start()` orders the registered plugins by `requires` (dependencies first; otherwise registration order) and awaits each `install(app)`; a plugin lists the services its `install` reads in `needs`, and one of those not installed yet is set aside and retried after every plugin that does install, with a service still missing when the queue runs out failing `start()`. A `requires` naming an unregistered plugin, or a dependency cycle, fails `start()` and names the culprit.
- A plugin's `install` both wires up and starts what it owns (`McpPlugin` / `TrpcPlugin` / `UpgradesPlugin` start their service inside `install`, `AcpPlugin` puts `app.acp` there). If `install` throws halfway, everything that plugin registered (routes, sources, settings keys, pipelines, service fields, row cells) is rolled back.
- `app.unuse(id)` calls that plugin's `uninstall(app)` and then undoes what its `install` recorded. While another installed plugin `requires` it, it refuses (`plugin-in-use`, naming who depends on it).
- `app.stop()` closes every session (skipped when `SessionPlugin` is not installed), then calls each installed plugin's `uninstall(app)` in reverse install order (a throwing one is logged and the loop goes on), and finally releases `app.lock`.

Inside `install` you get the very `App` object the host uses:

| What you can do | Notes |
|---|---|
| Assign a service field | Put your service on `app` (for example `app.greeting = service`); to use a service another plugin added, narrow the parameter type: `install(app: App & { greeting: Greeting })`. Services of the built-in plugins already carry their type on `App`, so `app.handoff` needs only `requires: ["handoff"]` |
| `app.routes.push(table)` | Add a tRPC route table; `hostProcedure` already carries the token gate and the uniform error shape, `hostStream(schema)` names the frame shape of a subscription |
| `app.settings.register(entry)` | Declare a setting (`key`, `type`, `values`/`range`/`choices`, `default`, `label`) |
| `app.sources.register(source)` | Add a per-directory source of candidates (tools / skills / MCP) |
| `app.pipeline(stage, middleware)` | Hook a stage of the agent loop; returning a string refuses that step with that string as the reason |
| `app.on(event, handler)` | Subscribe to events |
| `app.rows.claim("session" \| "definition", cells)` | Extend session or definition rows with a cell |

Stages you can hook (`StageName`, the `on…` hook names with a lowercase first letter): `init`, `start`, `inboxOutputPaused`, `inboxOutputResumed`, `inboxInputPaused`, `inboxInputResumed`, `abort`, `idle`, `stop`, `kill`, `outerLoopStart`, `outerLoopEnd`, `innerLoopStart`, `innerLoopEnd`, `toolStart`, `unknownTool`, `toolEnd`.

All twenty-one services (`store`, `blobs`, `assets`, `settings`, `config`, `definitions`, `forms`, `models`, `notices`, `sessions`, `workspaces`, `credentials`, `search`, `handoff`, `guard`, `mcp`, `upgrades`, `acp`, `trpc`, `tasks` and `plugins`) are plain optional fields on `App`: the name-to-type map is `ServiceMap` and the `App` type is the shell plus that map, so `app.credentials` is typed `Credentials` and reading `app.sessions` / `app.mcp` is typed directly. A plugin assigns the field in `install`; clearing is the snapshot/rollback of a plugin install, and a field whose plugin is not installed is `undefined` at runtime (reading it does not throw). Ask `app.hasService(name)` to tell whether a service is present, and `app.serviceNames` for the service names that are present (the handshake's `modules` is that list). `app.images` is not one of the twenty-one: it stays `Images | undefined` (available only when the config lists image models). `ServiceMap`, `SERVICE_NAMES` and `ServiceName` are re-exported from the package root.

## The built-in plugins

| Export | id | What it puts there |
|---|---|---|
| `SqliteStorePlugin` | `sqlite-store` | `app.store`: SQLite at `<data root>/v2/ai-zen.db`, closed on `uninstall` |
| `MemoryStorePlugin` | `memory-store` | `app.store`: an in-memory store (tests) |
| `FileBlobsPlugin` | `file-blobs` | `app.blobs`: bytes under `<data root>/v2/assets/` |
| `MemoryBlobsPlugin` | `memory-blobs` | `app.blobs`: in memory (tests) |
| `SettingsPlugin` | `settings` | `app.settings`: the settings registry over the two JSONC layers; registers the core cells and reads the files on `install` |
| `ConfigPlugin` | `config` | `app.config`: the merged endpoint / model / image-model catalog |
| `DefinitionsPlugin` | `definitions` | `app.definitions`: `agents/*.json` |
| `SearchPlugin` | `search` | `app.search`: FTS search over messages and sessions; pushes the `search.messages` / `search.sessions` routes |
| `CredentialsPlugin` | `credentials` | `app.credentials`: creating, listing, revoking and verifying access tokens |
| `AssetPlugin` | `asset` | `app.assets` (assets) and `app.images` (the image-model view); pushes the `asset.*` routes |
| `FormPlugin` | `form` | `app.forms`: questions to the user and their answers; pushes the `form.*` routes |
| `ModelsPlugin` | `models` | `app.models`: resolving and writing the model catalog; pushes the `models.*` routes |
| `NoticePlugin` | `notice` | `app.notices`: session and host notices; pushes the `notice.*` routes |
| `SessionPlugin` | `session` | `app.sessions`: session rows and live sessions; pushes `session.*` and `runtime.agent.runOnce` |
| `WorkspacePlugin` | `workspace` | `app.workspaces`: working directories, sources and assembly; pushes the `workspace.*` routes |
| `BuiltinToolsPlugin` | `builtin-tools` | The source of the ten built-in tools |
| `AsyncTasksPlugin` | `async-tasks` | Background tasks: `async_exec`, `async_timeout` and result delivery |
| `UserToolsPlugin` | `user-tools` | `.js` / `.mjs` user tools on disk |
| `SkillsPlugin` | `skills` | Skills and `load_skill` |
| `McpPlugin` | `mcp` | MCP config, connections, `load_mcp` / `call_mcp_tool` / `read_mcp_resource` / the two task tools, and the `config.mcp.*` routes |
| `PeerSessionsPlugin` | `peer-sessions` | `create_session`, `post_message`, `read_session_status`, `wake_session` |
| `HandoffPlugin` | `handoff` | `app.handoff`, the handoff document and swap, thresholds, automatic handoff, the handoff routes (`handoff.start` / `handoff.cancel` / `handoff.status` / `session.updateAutoHandoff`) |
| `GuardPlugin` | `guard` | `app.guard`, the guard-line block, `session.updateThresholds` (requires `handoff`) |
| `ScanGuardPlugin` | `scan-guard` | Refuses whole-disk and recursive `node_modules` scans at `toolStart` |
| `UnknownToolHintPlugin` | `unknown-tool-hint` | Answers for unknown tool names (including the `mcp__<server>__<tool>` alias proxy) |
| `CrashPlugin` | `crash` | Writes a dump under `logs/crash/` and pushes a notice |
| `AutoRefreshPlugin` | `auto-refresh` | Registers `autoRefreshTools` and rescans workspaces on its tier's schedule |
| `AcpPlugin` | `acp` | `app.acp`: the ACP service |
| `TrpcPlugin` | `trpc` | `app.trpc`: WebSocket listener, `host.json`, the local token, the relay (requires `credentials`) |
| `UpgradesPlugin` | `upgrades` | `app.upgrades`: the version pin and upgrade exit, `host.upgrade` |
| `UserPluginsPlugin` | `user-plugins` | `app.plugins`: scans `<data root>/v2/plugins/`, reads the manifests, imports the entry modules and `app.install`s the user plugins, and owns the enabled state in `plugins.json` plus the `plugins.list` / `plugins.setEnabled` / `plugins.reload` routes |

The list `agents-host` assembles: the 13 preinstalled plugins come with `App`, so host only `app.use`s the optional ones — `builtin-tools`, `async-tasks`, `user-tools`, `skills`, `mcp`, `peer-sessions`, `handoff`, `guard`, `scan-guard`, `unknown-tool-hint`, `crash`, `auto-refresh`, then `acp`, `trpc`, `upgrades`, and last `user-plugins` (a user plugin may `requires` the ones before it, so it goes last). Both the preinstalled ones and these have `origin: "factory"` and cannot be disabled.

## User plugins on disk

All of it belongs to the optional `UserPluginsPlugin` (id `user-plugins`): install it and `<data root>/v2/plugins/` is discovered and loaded, leave it out and not one line is scanned — `app.plugins` is `undefined` and the three `plugins.*` routes are not in `app.routes`.

One directory per plugin, under `<data root>/v2/plugins/<id>/`:

```
<data root>/v2/plugins/greeting/
├── plugin.json
└── index.mjs
```

`plugin.json`:

```json
{ "entry": "index.mjs", "requires": ["settings"] }
```

- `entry` is required: a relative path that, once resolved, still sits inside the plugin directory (an absolute path or one leaving the directory is rejected).
- `requires` is optional, defaulting to `[]`; the names are **installed plugin ids** (factory ids such as `trpc` or `settings` are fine).
- `id` may be written, but then it has to match the directory name.
- The default export of the entry is either a function (`install(app)`, sync or async) or an object with an `install` method (and an optional `uninstall`). Entries are imported as ESM with a fresh query parameter on every reload, so module-level state starts over each time.

State lives in `<data root>/v2/plugins.json` (which ids are disabled). The `install` of `UserPluginsPlugin` scans this directory and installs them in dependency order; every plugin has a row:

| Field | Values |
|---|---|
| `origin` | `factory` / `user` |
| `enabled` | Whether you want it on (factory rows are always `true`) |
| `state` | `installed` / `disabled` / `failed` |
| `reason` | Why it failed or was disabled (`manifest-missing`, `entry-unloadable`, `install-threw`, `requires-missing`, `id-is-factory`, … turned into a sentence) |

Management goes through three routes (pushed by `UserPluginsPlugin`), all taking effect on the running app at once:

| Route | What it does |
|---|---|
| `plugins.list` | Lists every row (`{ plugins: [...], stateError? }`) |
| `plugins.setEnabled { id, enabled }` | Disabling uninstalls it and records it in `plugins.json`; enabling loads it from disk and installs it. A factory plugin answers `plugin-not-toggleable`; a user plugin with missing dependencies shows up as `requires-missing` |
| `plugins.reload` | Uninstalls every installed user plugin, rescans the directory, re-reads the files and installs them again |

After `plugins.reload` the modules are imported again, so edited files take effect without restarting the host. When one user plugin still depends on another, the one depended on cannot be uninstalled and keeps its row with `reason` explaining why. `app.unuse("user-plugins")` takes the user plugins it loaded down with it.

## A minimal plugin

**As a TS module** (when you assemble the SDK yourself):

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
      // A setting's label is a Chinese source string as well; register the English one
      // with app.translator.register inside install (see the end of this section)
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

`requires: ["settings"]` is there because `install` calls `app.settings.register(...)`; add `"trpc"` as well when the plugin uses `app.trpc.procedure` or relies on its routes being served. Services of the built-in plugins already carry their type on `App`, so listing the plugin id in `requires` is enough; for a service another plugin added, narrow the parameter type to `App & { greeting: Greeting }` and list that plugin's id in `requires`.

**As a user plugin on disk**: write the same `install` as a default export and add a `plugin.json`:

```js
// <data root>/v2/plugins/hello/index.mjs
export default {
  install(app) {
    app.pipeline("unknownTool", async (ctx, next) => {
      if (ctx.toolCall.function?.name === "hello") return "hello (there is no such tool; use the tools you have)";
      return await next();
    });
  },
  uninstall(app) {
    // undo what install put on app; routes/sources/settings keys/pipelines are undone for you
  },
};
```

```json
{ "entry": "index.mjs", "requires": [] }
```

Put it in `<data root>/v2/plugins/hello/`, then `plugins.reload` (or a host restart, provided `UserPluginsPlugin` is installed) installs it, and `plugins.list` shows a row `{ id: "hello", origin: "user", state: "installed" }`. Entries on disk are imported as ESM without being transpiled; if you want type annotations inside, compile to `.mjs` first.

## Your own plugin text (i18n)

The SDK keys its text by the **Chinese source string** and ships its own English dictionary. When your plugin writes new sentences, register their translations in `install`:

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

- The key is the Chinese source string itself; `zh` needs no registration (the source text is shown as it is). Register a `zh` table as well when you want different Chinese wording.
- `t` looks up the registered tables first, then the built-in `en` dictionary (when the language is `en`), then the source string itself (warning once when a translation is missing).
- The registration is recorded in the plugin's scope (`app.record`), so `uninstall` takes it back automatically.
- A setting's `label` is a Chinese source string too: the host translates it, and `settings.get` hands the client the label in the current language, so no client has to guess.
- Inside a session, use `app.translator.at({ workspaceId })`: the language comes from that workspace's `settings.language`.
