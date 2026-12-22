# @ai-zen/agents-sdk

`@ai-zen/agents-sdk` is the host-side runtime of AI-Zen Agents. It takes one agent from [`@ai-zen/agents-core`](https://github.com/ai-zen/agents/tree/main/packages/core) and gives it everything a real assistant needs: a session and a working directory, a model resolved from a catalog, tools, skills, MCP servers and permissions, plus settings, assets, forms, notices, search, credentials, handoff, background tasks and an editor-facing ACP endpoint. Terminal and desktop clients reach it over a WebSocket API. It is a library, not a CLI: [`@ai-zen/agents-host`](https://github.com/ai-zen/agents/tree/main/packages/host) assembles these pieces into the `agents-host` executable, and you can assemble a host of your own the same way.

[English](README.md) | [中文](README.zh.md)

[![npm](https://img.shields.io/npm/v/@ai-zen/agents-sdk.svg)](https://www.npmjs.com/package/@ai-zen/agents-sdk) ![ESM only](https://img.shields.io/badge/module-ESM-blue.svg) [![license](https://img.shields.io/badge/license-MIT-blue.svg)](https://github.com/ai-zen/agents/blob/main/LICENSE)

## Install

```bash
npm i @ai-zen/agents-sdk
```

The package is ESM only and runs on Node.js. `@ai-zen/agents-core` is a dependency and is installed with it; the SDK adds sessions, persistence, capability assembly and the wire layer around core's agent loop.

## A host in one file

`host.mjs`:

```ts
import {
  App,
  BuiltinToolsPlugin,
  SkillsPlugin,
  TrpcPlugin,
  pathsFor,
} from "@ai-zen/agents-sdk";

// The preinstalled plugins (the twelve domains plus storage and blobs) come with App.
const app = new App({ paths: pathsFor("./demo-data") });

app.use(new BuiltinToolsPlugin());
app.use(new SkillsPlugin());
app.use(new TrpcPlugin({ host: "127.0.0.1", port: 8790 }));

await app.start();
const { token } = app.credentials.create("demo");
console.log(token);
```

`node host.mjs` prints a token and keeps serving (the open socket holds the process; `Ctrl+C` ends it). `pathsFor` lays out `<data root>/v2`. `App` builds the shell from `AppDeps` (paths and options only) and registers the preinstalled plugins (`builtinPlugins()`: `SqliteStorePlugin`, `FileBlobsPlugin`, `SettingsPlugin`, `ConfigPlugin`, `DefinitionsPlugin`, `SearchPlugin`, `CredentialsPlugin`, `AssetPlugin`, `FormPlugin`, `ModelsPlugin`, `NoticePlugin`, `SessionPlugin`, `WorkspacePlugin`), so `new App({ paths })` followed by `app.start()` already has storage, settings, sessions, workspaces and the model catalog. `app.use` registers the optional plugins; `app.start()` installs the registered ones in registration order (dependencies first; each `install` wires up and starts what its plugin owns). To swap storage, leave the preinstalled pair out and `app.use` your own: `new App({ paths, without: ["sqlite-store", "file-blobs"] })`, then `app.use(new MemoryStorePlugin(store))` and `app.use(new MemoryBlobsPlugin())`. `factoryDocuments()` is the factory catalog (endpoints, models, default agent, MCP servers). `TrpcPlugin` mounts tRPC's own two tables plus every table plugins pushed into `app.routes` and writes the discovery file.

## A client in one file

`client.mjs`:

```ts
import { connectHost } from "@ai-zen/agents-sdk/server-client";

const { client, socket } = await connectHost("ws://127.0.0.1:8790", { token: process.argv[2] });

const hello = await client.host.initialize.query();
console.log(hello.procedures.includes("plugins.list"));
console.log((await client.plugins.list.query()).plugins.map((one) => one.id));

await socket.close();
```

```console
$ node client.mjs <token>
true
[
  'sqlite-store', 'file-blobs', 'settings', 'config', 'definitions', 'search',
  'credentials', 'asset', 'form', 'models', 'notice', 'session', 'workspace',
  'builtin-tools', 'skills', 'trpc'
]
```

`client` is tRPC's own `TRPCClient<HostRouter>`: routes nest by segment, each procedure offers only its own verb (`query`, `mutate` or `subscribe`), and subscriptions take tRPC's observer or `for await`. Failures are tRPC's `TRPCClientError`, with the host's category and code on `error.data.hostCategory` / `error.data.hostCode`.

## What's inside

The source has two tiers: the shell in `app/` (`App`, `Events`, `Rows`, `Pipelines`, `errors`, `paths`, `ports`, `AppLock`, `seed`, `generation`, `document`, `scope`, `services.ts`, `presets.ts`, `Plugin.ts`, and `translator/`), and the plugins in `plugins/<domain or plugin>/` — all twelve domains are plugins, implementation and plugin in the same directory with `index.ts` exporting `<Xxx>Plugin` — plus `store`, `factory`, `plugin`, `server-client` and `index.ts`. There is no `modules/` directory any more. tRPC routes live in `plugins/trpc/routes/*.ts`, one table per domain, each pushed into `app.routes` by its domain plugin (`routes/index.ts` holds the packaged whole, `builtinRoutes`, plus tRPC's own two tables); the ACP routes are in `plugins/acp/controller.ts`.

`translator` stays in the shell (`app/translator/`): `App` needs it when it takes the lock, seeds the data root and writes a log line, so it sits next to `Events` / `Rows` / `Pipelines`.

**Preinstalled** (`builtinPlugins()`, registered by the `App` constructor — no `app.use` needed):

- `sqlite-store` / `file-blobs` — storage (`SqliteStore` at `paths.databaseFile`) and blobs (`FileBlobs` under `paths.blobDir`).
- `settings` / `config` / `definitions` — the settings registry over two JSONC layers, the merged endpoint/model catalog, and agent definitions in `agents/*.json`.
- `search` / `credentials` — FTS search over messages and sessions, and access tokens.
- `asset` / `form` / `models` / `notice` / `session` / `workspace` — `Sessions` stores session rows and holds one live `Session` per open session (inbox, streaming updates, titles, memory injection, peer sessions and `runOneShot`); `Workspaces` bind a directory to an id and `assemble` filters sources by permissions and session shape; `Models` resolves the catalog and carries the model dialects (`chat-completions`, `openai-responses`, `anthropic-messages`, DeepSeek and Zhipu variants, OpenCode Go); `Assets` is content-addressed storage with Files-API uploads and image-model selection; `Forms` asks the user; `Notices` carries session notices. `config` also owns data-root bootstrap.

A preinstalled plugin can be left out with `AppDeps.without` (`new App({ paths, without: ["sqlite-store", "file-blobs"] })`) — that is how tests swap in the in-memory pair.

**Optional** (`plugins/<plugin>`, classes implementing `Plugin`, registered with `app.use(new X())`):

| Export                  | Adds                                                                                                               |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------ |
| `SqliteStorePlugin`     | `app.store`: a SQLite store at `paths.databaseFile`, closed on `uninstall`                                         |
| `FileBlobsPlugin`       | `app.blobs`: blob files under `paths.blobDir`                                                                      |
| `SettingsPlugin`        | `app.settings`: the settings registry over the JSONC layers, core entries registered and loaded on `install`; pushes `settings.*` |
| `ConfigPlugin`          | `app.config`: the merged endpoint, model and image-model catalog, loaded on `install`                              |
| `DefinitionsPlugin`     | `app.definitions`: agent definitions in `agents/*.json`, loaded on `install`; pushes `definition.*`                 |
| `SearchPlugin`          | `app.search`: FTS search over messages and sessions; pushes `search.messages` / `search.sessions`                  |
| `CredentialsPlugin`     | `app.credentials`: access tokens (hashed in the store, verified on every call)                                    |
| `AssetPlugin`           | `app.assets` and `app.images`; pushes the `asset.*` routes                                                          |
| `FormPlugin`            | `app.forms`; pushes the `form.*` routes                                                                             |
| `ModelsPlugin`          | `app.models`; pushes the `models.*` routes                                                                          |
| `NoticePlugin`          | `app.notices`; pushes the `notice.*` routes                                                                         |
| `SessionPlugin`         | `app.sessions`; pushes the `session.*` routes and `runtime.agent.runOnce`                                           |
| `WorkspacePlugin`       | `app.workspaces`; pushes the `workspace.*` routes                                                                   |
| `MemoryStorePlugin`     | `app.store`: an in-memory store (tests; not preinstalled)                                                           |
| `MemoryBlobsPlugin`     | `app.blobs`: in-memory blobs (tests; not preinstalled)                                                              |
| `BuiltinToolsPlugin`    | file, edit, exec, spawn and image tools                                                                      |
| `SkillsPlugin`          | `load_skill` over skill directories                                                                          |
| `McpPlugin`             | MCP server config and connections, `load_mcp`, `call_mcp_tool`, `read_mcp_resource`, task tools              |
| `HandoffPlugin`         | handoff document, session swap, thresholds and prompts                                                       |
| `GuardPlugin`           | hard-line guard on token usage                                                                               |
| `AsyncTasksPlugin`      | background `async_exec` / `async_timeout` and result delivery                                                |
| `UserToolsPlugin`       | JS tools from `.agents/tools` and `<data root>/v2/tools`                                                     |
| `PeerSessionsPlugin`    | `create_session`, `post_message`, `read_session_status`, `wake_session`                                       |
| `AutoRefreshPlugin`     | reloads workspace tools on the schedule set by `autoRefreshTools`                                            |
| `CrashPlugin`           | crash dump in `logs/crash/` and a notice on `agent.failed`                                                   |
| `ScanGuardPlugin`       | blocks whole-disk and recursive `node_modules` scans                                                         |
| `UnknownToolHintPlugin` | answer for unknown tools, including `mcp__<server>__<method>` aliases                                        |
| `TrpcPlugin`            | WebSocket listener, discovery file, local token, optional relay (requires `credentials`)                      |
| `AcpPlugin`             | Agent Client Protocol connections and routes                                                                 |
| `UpgradesPlugin`        | `host.upgrade`: version pin and exit for the launcher                                                        |

## Extending

A plugin is `{ id, requires?, needs?, install(app), uninstall?(app) }`. `app.use(plugin)` only registers it; `app.start()` installs the registered plugins in `requires` order (dependencies first, registration order otherwise), awaiting each `install(app)` — a plugin's `install` both wires up and starts what it owns — and rejects `app.use` after that. `needs` lists the service names `install` reads: a plugin whose service is not there yet is set aside and retried after every plugin that does install, and a service still missing when the queue runs out fails `start()`. A `requires` naming an unregistered plugin, or a cycle, fails `start()`; if `install` throws halfway, everything that plugin registered is rolled back. All twenty services (`store`, `blobs`, `assets`, `settings`, `config`, `definitions`, `forms`, `models`, `notices`, `sessions`, `workspaces`, `credentials`, `search`, `handoff`, `guard`, `mcp`, `upgrades`, `acp`, `trpc` and `tasks`) are plain optional fields on `App`, with the name-to-type map in `ServiceMap` (`app/services.ts`) and the `App` type being `AppCore & ServiceMap` — so `app.credentials` is typed `Credentials` and reading `app.sessions` / `app.mcp` is typed directly. A plugin assigns the field in `install` (`app.credentials = new Credentials(app)`); clearing is the snapshot/undo of `App.install`, so `uninstall` never writes `= undefined`. When the plugin is not installed the field is `undefined` at runtime (reading it does not throw): ask `app.hasService(name)` instead, and `app.serviceNames` lists the services present right now. `app.images` is not one of the twenty: it stays `Images | undefined` (available only when the config lists image models).

A plugin owns what it creates: `app.unuse(id)` calls that plugin's `uninstall(app)` (refusing while another installed plugin's `requires` names it) and then undoes everything its `install` recorded; `app.stop()` calls every installed plugin's `uninstall(app)` in reverse install order, continuing past a throwing one. The built-in plugins start and close their services in these two hooks — `McpPlugin` / `TrpcPlugin` / `UpgradesPlugin` start their service in `install` and close it in `uninstall`, `AcpPlugin` closes `app.acp`, and `SqliteStorePlugin` closes the store.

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

`greeting` declares `requires: ["settings"]` because it calls `app.settings.register(...)`; add `"trpc"` as well when the plugin uses `app.trpc.procedure` or relies on its routes being served.

Inside `install`, `app` is the object the host uses:

- Services on `App` are plain fields typed through `ServiceMap`: `app.trpc`, `app.handoff`, `app.guard`, `app.mcp`, `app.upgrades`, `app.acp`, `app.tasks` and the rest carry their service type; when the plugin is not installed the field is `undefined` at runtime, so ask `app.hasService(name)`. A plugin assigns the service it adds (`app.greeting = service`); to use a service another plugin added, narrow the parameter type, e.g. `install(app: App & { greeting: Greeting }): void`. Listing a plugin's id in `requires` is what puts its service there first; a plugin whose `install` reads a service declares that service name in `needs` and `start()` installs it once the service is there.
- `routes.push(table)` adds a tRPC route table. `hostProcedure` already carries the token gate; `hostStream(schema)` names the frame schema of a subscription. In a user plugin loaded by the host, `app.trpc.procedure` is the same base procedure.
- `settings.register(entry)` declares a setting; `sources.register(source)` adds a per-directory source of tools, skills or MCP servers.
- `pipeline(stage, middleware)` hooks a gate in the agent loop (`toolStart`, `unknownTool`, `innerLoopStart`, `idle`, …); returning a string refuses that step with the message. `on(event, handler)` subscribes to `AppEvent`s, and `rows.claim("session" | "definition", cells)` extends session or definition rows.

A plugin on disk is a directory `<data root>/v2/plugins/<id>/` with a `plugin.json` and its entry module:

```json
{ "entry": "index.mjs", "requires": [] }
```

The entry default-exports `install(app)` (sync or async) or an object with `install` (and optional `uninstall`) methods. `app.start()` discovers and installs these; `plugins.list`, `plugins.setEnabled` and `plugins.reload` manage them at runtime — enabling, disabling and reloading take effect on the running app immediately (disabling uninstalls, enabling loads from disk and installs, reloading re-reads the files and reinstalls; a plugin kept from unloading by a dependent or a failing entry shows up in its row's `state` / `reason`).

## The wire

`TrpcPlugin` builds the router from tRPC's own two tables (`hostRoutes` / `pluginsRoutes`) and `app.routes`, listens inside `app.start()`, and writes the discovery file; `app.trpc.url` and `app.trpc.port` give the bound address. Routes are written as dotted keys (`"session.history"`) and nested by segment before they are handed to tRPC, so a client reaches them as `client.session.history.query(...)` while the path on the wire stays the same. `hostApiRouter` is that router as a value and `HostRouter` its type — both cover every route table the SDK ships (`builtinRoutes`), so the client type does not depend on which plugins are installed; `connectHost(url, { token })` from `@ai-zen/agents-sdk/server-client` returns `{ client, socket }` — a `TRPCClient<HostRouter>` over tRPC's own `createWSClient`, which reconnects and resumes hanging calls and subscriptions by itself. Subscriptions take tRPC's observer (`{ onData, onError, onComplete }`, returning `{ unsubscribe() }`) or `for await`. Failures are `TRPCClientError`: the message is the host's sentence, the host's category, code and details sit on `error.data.hostCategory`, `hostCode` and `hostDetails`. To add typed routes of your own, use tRPC's `mergeRouters(hostApiRouter, yourRouter)`. `host.initialize` is the handshake: protocol version, procedure names, the installed services and versions.

## Data and configuration

`pathsFor(dataRoot)` lays everything out under `<data root>/v2/`: `ai-zen.db` (SQLite), `settings.json`, `mcp.json`, `agents/`, `skills/`, `tools/`, `plugins/`, `plugins.json`, `assets/`, `memory/memory.md`, `logs/`, and `run/` (`host.json`, `token`, `app.lock`, version pin, relay files). `resolveDataRoot()` picks `AI_ZEN_DIR` or `~/.ai-zen`. Settings are JSONC in two layers — `<data root>/v2/settings.json`, then `<project>/.ai-zen/settings.json`; endpoints, models and image models are merged from the factory seed and SQLite, and MCP servers come from `.mcp.json`, `.ai-zen/mcp.json` and `.agents/mcp.json` in the project, `<data root>/v2/mcp.json`, and `~/.agents/mcp.json`.

## More

- Design and data layout: [`dev-docs/TRD.md`](../../dev-docs/TRD.md)
- Product behaviour: [`dev-docs/PRD.md`](../../dev-docs/PRD.md)
- Development: [`dev-docs/DEVELOPING.md`](../../dev-docs/DEVELOPING.md)
- License: MIT, see [`LICENSE`](../../LICENSE)
