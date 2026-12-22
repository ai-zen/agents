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
  ConfigPlugin,
  CredentialsPlugin,
  DefinitionsPlugin,
  FileBlobsPlugin,
  SettingsPlugin,
  SkillsPlugin,
  SqliteStorePlugin,
  TrpcPlugin,
  pathsFor,
} from "@ai-zen/agents-sdk";

const app = new App({ paths: pathsFor("./demo-data") });

app.use(new SqliteStorePlugin());
app.use(new FileBlobsPlugin());
app.use(new SettingsPlugin());
app.use(new ConfigPlugin());
app.use(new DefinitionsPlugin());
app.use(new CredentialsPlugin());
app.use(new BuiltinToolsPlugin());
app.use(new SkillsPlugin());
app.use(new TrpcPlugin({ host: "127.0.0.1", port: 8790 }));

await app.start();
const { token } = app.credentials.create("demo");
console.log(token);
```

`node host.mjs` prints a token and keeps serving (the open socket holds the process; `Ctrl+C` ends it). `pathsFor` lays out `<data root>/v2`; `SqliteStorePlugin` / `FileBlobsPlugin` supply storage (`SqliteStore` / `FileBlobs` are the implementations; `MemoryStorePlugin` / `MemoryBlobsPlugin` are the in-memory pair for tests), and `SettingsPlugin` / `ConfigPlugin` / `DefinitionsPlugin` put the settings registry, the merged endpoint/model catalog and the agent definitions on `App`. `factoryDocuments()` is the factory catalog (endpoints, models, default agent, MCP servers). `App` builds only the shell and the domain services from `AppDeps` (paths and options only), `app.use` registers plugins, and `app.start()` installs them in registration order (dependencies first; each `install` wires up and starts what its plugin owns; storage plugins go before the plugins that read them). `TrpcPlugin` mounts the built-in routes plus every table plugins pushed into `app.routes` and writes the discovery file.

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
[ 'sqlite-store', 'file-blobs', 'settings', 'config', 'definitions', 'builtin-tools', 'skills', 'trpc' ]
```

`client` is tRPC's own `TRPCClient<HostRouter>`: routes nest by segment, each procedure offers only its own verb (`query`, `mutate` or `subscribe`), and subscriptions take tRPC's observer or `for await`. Failures are tRPC's `TRPCClientError`, with the host's category and code on `error.data.hostCategory` / `error.data.hostCode`.

## What's inside

The source is arranged in three layers: domain services in `modules/<domain>`, optional capabilities in `plugins/<plugin>`, and the shell (`app`, `store`, `server-client`, `factory`, `plugin`). tRPC routes live in `plugins/trpc/routes/*.ts`, one table per domain, with the built-ins collected in `routes/index.ts`; the ACP routes are in `plugins/acp/controller.ts`.

**Modules** (`modules/<domain>`, each a service on `App`):

- `session` — `Sessions` stores session rows and holds one live `Session` per open session, each driving a core `Agent`: inbox, streaming updates, titles, memory injection, peer sessions and `runOneShot`.
- `workspace` — `Workspaces` bind a directory to an id; `Sources` collects tool, skill and MCP candidates; `assemble` filters them by permissions and session shape; `Workspaces.reload` refreshes them.
- `definition` — agent definitions in `agents/*.json`, permissions per dimension (`tools` / `skills` / `mcps`), writes and reload.
- `models` — merged catalog, model resolution, and adapters for the model dialects (`chat-completions`, `openai-responses`, `anthropic-messages`, DeepSeek and Zhipu variants, OpenCode Go).
- `config` — the endpoint, model and image-model configuration, plus data-root bootstrap.
- `settings` — a typed settings registry over two JSONC layers (user and project).
- `asset` — content-addressed asset storage, uploads to endpoints with a Files API, image-model selection.
- `notice`, `form`, `translator` — session notices, in-memory questions to the user, and text in the host language (Chinese source strings keyed to `modules/translator/en.ts`; a plugin adds its own wordings with `app.translator.register({ en: { "中文源串": "English" } })` inside `install`).

**Plugins** (`plugins/<plugin>`, classes implementing `Plugin`, registered with `app.use(new X())`):

| Export                  | Adds                                                                                                         |
| ----------------------- | ------------------------------------------------------------------------------------------------------------ |
| `SqliteStorePlugin`     | `app.store`: a SQLite store at `paths.databaseFile`, closed on `uninstall`                                   |
| `MemoryStorePlugin`     | `app.store`: an in-memory store (tests)                                                                      |
| `FileBlobsPlugin`       | `app.blobs`: blob files under `paths.blobDir`                                                                |
| `MemoryBlobsPlugin`     | `app.blobs`: in-memory blobs (tests)                                                                         |
| `SettingsPlugin`        | `app.settings`: the settings registry over the JSONC layers, core entries registered and loaded on `install` |
| `ConfigPlugin`          | `app.config`: the merged endpoint, model and image-model catalog, loaded on `install`                        |
| `DefinitionsPlugin`     | `app.definitions`: agent definitions in `agents/*.json`, loaded on `install`                                 |
| `SearchPlugin`          | `app.search`: FTS search over messages and sessions, and the `search.messages` / `search.sessions` routes   |
| `CredentialsPlugin`     | `app.credentials`: access tokens (hashed in the store, verified on every call)                              |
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

A plugin is `{ id, requires?, install(app), uninstall?(app) }`. `app.use(plugin)` only registers it; `app.start()` installs the registered plugins in `requires` order (dependencies first, registration order otherwise), awaiting each `install(app)` — a plugin's `install` both wires up and starts what it owns — and rejects `app.use` after that. A `requires` naming an unregistered plugin, or a cycle, fails `start()`; if `install` throws halfway, everything that plugin registered is rolled back. A plain `App` has no storage, settings, catalog or definitions of its own: `app.store`, `app.blobs`, `app.settings`, `app.config` and `app.definitions` throw a named error (such as `没有设置：先装 SettingsPlugin`) until the plugin that owns the field is installed, so register `SqliteStorePlugin` / `FileBlobsPlugin` (or the `Memory*` pair) and `SettingsPlugin` / `ConfigPlugin` / `DefinitionsPlugin` ahead of the plugins that read them. `app.search` and `app.credentials` are plugin fields as well: they stay undefined until `SearchPlugin` / `CredentialsPlugin` is installed, and `serviceOf(app, "search")` answers `search-missing` before that.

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

`greeting` declares `requires: ["settings"]` because it calls `app.settings.register(...)`; add `"trpc"` as well when the plugin uses `app.trpc?.procedure` or relies on its routes being served.

Inside `install`, `app` is the object the host uses:

- Plugin services are plain fields on `App`: `app.trpc`, `app.handoff`, `app.guard`, `app.mcp`, `app.upgrades`, `app.acp`, `app.tasks`. A plugin assigns the services it adds (`app.greeting = service`); when it depends on another plugin's service, it narrows the parameter type instead, e.g. `install(app: App & { handoff: Handoff }): void`.
- `routes.push(table)` adds a tRPC route table. `hostProcedure` already carries the token gate; `hostStream(schema)` names the frame schema of a subscription. In a user plugin loaded by the host, `app.trpc?.procedure` is the same base procedure.
- `settings.register(entry)` declares a setting; `sources.register(source)` adds a per-directory source of tools, skills or MCP servers.
- `pipeline(stage, middleware)` hooks a gate in the agent loop (`toolStart`, `unknownTool`, `innerLoopStart`, `idle`, …); returning a string refuses that step with the message. `on(event, handler)` subscribes to `AppEvent`s, and `rows.claim("session" | "definition", cells)` extends session or definition rows.

A plugin on disk is a directory `<data root>/v2/plugins/<id>/` with a `plugin.json` and its entry module:

```json
{ "entry": "index.mjs", "requires": [] }
```

The entry default-exports `install(app)` (sync or async) or an object with `install` (and optional `uninstall`) methods. `app.start()` discovers and installs these; `plugins.list`, `plugins.setEnabled` and `plugins.reload` manage them at runtime — enabling, disabling and reloading take effect on the running app immediately (disabling uninstalls, enabling loads from disk and installs, reloading re-reads the files and reinstalls; a plugin kept from unloading by a dependent or a failing entry shows up in its row's `state` / `reason`).

## The wire

`TrpcPlugin` builds the router from `builtinRoutes` and `app.routes`, listens inside `app.start()`, and writes the discovery file; `app.trpc?.url` and `app.trpc?.port` give the bound address. Routes are written as dotted keys (`"session.history"`) and nested by segment before they are handed to tRPC, so a client reaches them as `client.session.history.query(...)` while the path on the wire stays the same. `hostApiRouter` is that router as a value and `HostRouter` its type; `connectHost(url, { token })` from `@ai-zen/agents-sdk/server-client` returns `{ client, socket }` — a `TRPCClient<HostRouter>` over tRPC's own `createWSClient`, which reconnects and resumes hanging calls and subscriptions by itself. Subscriptions take tRPC's observer (`{ onData, onError, onComplete }`, returning `{ unsubscribe() }`) or `for await`. Failures are `TRPCClientError`: the message is the host's sentence, the host's category, code and details sit on `error.data.hostCategory`, `hostCode` and `hostDetails`. To add typed routes of your own, use tRPC's `mergeRouters(hostApiRouter, yourRouter)`. `host.initialize` is the handshake: protocol version, procedure names, the installed services and versions.

## Data and configuration

`pathsFor(dataRoot)` lays everything out under `<data root>/v2/`: `ai-zen.db` (SQLite), `settings.json`, `mcp.json`, `agents/`, `skills/`, `tools/`, `plugins/`, `plugins.json`, `assets/`, `memory/memory.md`, `logs/`, and `run/` (`host.json`, `token`, `app.lock`, version pin, relay files). `resolveDataRoot()` picks `AI_ZEN_DIR` or `~/.ai-zen`. Settings are JSONC in two layers — `<data root>/v2/settings.json`, then `<project>/.ai-zen/settings.json`; endpoints, models and image models are merged from the factory seed and SQLite, and MCP servers come from `.mcp.json`, `.ai-zen/mcp.json` and `.agents/mcp.json` in the project, `<data root>/v2/mcp.json`, and `~/.agents/mcp.json`.

## More

- Design and data layout: [`dev-docs/TRD.md`](../../dev-docs/TRD.md)
- Product behaviour: [`dev-docs/PRD.md`](../../dev-docs/PRD.md)
- Development: [`dev-docs/DEVELOPING.md`](../../dev-docs/DEVELOPING.md)
- License: MIT, see [`LICENSE`](../../LICENSE)
