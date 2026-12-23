# SDK

`@ai-zen/agents-sdk` provides all of the host's business capability: the domain services, the plugins and the connection interfaces. `agents-host` is itself an executable assembled with this SDK, and you can use it in your own project to assemble scripts, tests or a host without a command line.

```bash
npm i @ai-zen/agents-sdk
```

The package is ESM and runs on Node.js; `@ai-zen/agents-core` is a dependency and is installed along with it.

This page covers the basic way to embed a host. For connecting as a client, the exports and testing, see [Client and extensions](client.md); for writing plugins, see [Plugins](../plugins/index.md).

## Minimal example: a host in one file

```ts
import {
  App,
  BuiltinToolsPlugin,
  SkillsPlugin,
  TrpcPlugin,
  pathsFor,
} from "@ai-zen/agents-sdk";

// The preinstalled plugins (the domain plugins plus the storage and blobs plugins) come with App:
// once started, sessions, workspaces, settings and the model catalog are available.
const app = new App({ paths: pathsFor("./demo-data") });

app.use(new BuiltinToolsPlugin());
app.use(new SkillsPlugin());
app.use(new TrpcPlugin({ host: "127.0.0.1", port: 8790 }));

await app.start();
const { token } = app.credentials.create("demo");
console.log(token);
```

Running `node host.mjs` prints a token and keeps the process running (the open socket keeps it alive; `Ctrl+C` ends it). To stop in an orderly way, call `await app.stop()`.

## Assembly order

`new App({ paths, … })` creates only the base structure (paths, a clock, an id generator, logging, `fetch`, versions, the event bus, and `rows` / `pipelines` / `sources` / `translator`) and registers the **preinstalled plugins**, so `new App({ paths })` followed by `app.start()` is already usable:

| Group | Plugins |
|---|---|
| Preinstalled (installed by `App` by default; `builtinPlugins()`) | `SqliteStorePlugin`, `FileBlobsPlugin`, `SettingsPlugin`, `ConfigPlugin`, `DefinitionsPlugin`, `SearchPlugin`, `CredentialsPlugin`, `AssetPlugin`, `FormPlugin`, `ModelsPlugin`, `NoticePlugin`, `SessionPlugin`, `WorkspacePlugin` |
| Optional (added with `app.use`) | Capability sources: `BuiltinToolsPlugin`, `SkillsPlugin`, `UserToolsPlugin`, `McpPlugin`, `AsyncTasksPlugin`, `PeerSessionsPlugin`; behaviour: `HandoffPlugin`, `GuardPlugin`, `AutoRefreshPlugin`, `ScanGuardPlugin`, `UnknownToolHintPlugin`, `CrashPlugin`; outward-facing interfaces and process: `TrpcPlugin`, `AcpPlugin`, `UpgradesPlugin`; data root: `UserPluginsPlugin` (once it is installed, `<data root>/v2/plugins/` is discovered and loaded and the `plugins.*` routes are provided) |
| Storage replacements | `MemoryStorePlugin`, `MemoryBlobsPlugin` |

To replace the storage, exclude the two preinstalled plugins and install your own:

```ts
const app = new App({ paths, without: ["sqlite-store", "file-blobs"] });
app.use(new MemoryStorePlugin(new MemoryStore()));
app.use(new MemoryBlobsPlugin(new MemoryBlobs()));
```

`AppDeps.without` lists ids of preinstalled plugins; an excluded plugin is not registered and does not occupy its id.

Every `App` argument (`AppDeps`) may be omitted: `seed` defaults to `factoryDocuments()` (the factory endpoints, models, default assistant definition and MCP list), `clock` / `ids` / `log` / `fetch` default to the real implementations, `versions` defaults to `{ host: "unknown", sdk, core }`, and `launcher` defaults to `false`. `log` has the three levels `info` / `warn` / `error` (all written to stderr, start-up messages use `info`), and component-scoped lines carry a bracketed prefix such as `[mcp]`; code that needs a new id uses `app.ids.next()`.

`app.start()` performs the following steps in order:

1. Acquires `app.lock` (one app per data root);
2. Runs `bootstrapDataRoot`: creates the directories and writes the default assistant definition and the user-level `mcp.json` (synchronising or keeping them when they already exist);
3. Installs the registered plugins in `requires` and registration order (preinstalled first; each plugin's `install` both mounts and starts what it owns). A plugin whose `needs` services are not installed yet is set aside and retried after every plugin that does install;
4. Waits until the `notices` of the plugins are ready and then sends the start-up notices (configuration archived / database archived).

`app.start()` does not scan `<data root>/v2/plugins/`: that belongs to the optional `UserPluginsPlugin` (id `user-plugins`), which scans the directory in `install`, installs the user plugins and provides the `plugins.*` routes. Without it nothing is scanned and `app.plugins` is `undefined`.

`app.stop()` performs the reverse: it closes all running sessions (skipped when `SessionPlugin` is not installed), calls each plugin's `uninstall` in reverse install order, and finally releases the lock.

## Paths

`pathsFor(dataRoot)` produces all paths under `<data root>/v2/`; `resolveDataRoot()` resolves the data root in the order `AI_ZEN_DIR` → `~/.ai-zen`. The fields of `Paths` are: `dataRoot`, `generationDir`, `databaseFile`, `blobDir`, `settingsFile`, `memoryFile`, `pluginsDir`, `pluginsFile`, `agentsDir`, `homeDir`, `logs`, `hostFile`, `tokenFile`, `appLockFile`, `versionPinFile`, `relayIdFile`, `relayKeyFile`.

## The outward-facing service: `TrpcPlugin`

```ts
new TrpcPlugin({
  host: "127.0.0.1",          // listen address
  port: 8790,                  // 0 lets the system pick a free port
  relay: undefined,            // optional: a relay dialler
  requestShutdown: () => {},   // optional: wires up host.shutdown
});
```

`install` starts `TrpcServe`: on a loopback address it first writes the local token to `run/token` through `app.credentials`, then starts the WebSocket listener, writes the address to `run/host.json`, and writes the start-up lines to `logs`. Writing the token before opening the port ensures that the port is not occupied when the token cannot be written. `TrpcPlugin` declares `requires: ["credentials"]`: token checking and the local token both belong to the `credentials` plugin, so `start()` does not install `trpc` when that plugin is not registered.

- The route table is rebuilt for every connection: it contains tRPC's own route table (`hostRoutes` in `hostRoutesOf(app)`) and `app.routes` (the domain routes that plugins provide in `install`; `pluginsRoutes` is provided by `UserPluginsPlugin`). A user plugin installed at runtime therefore only has to push its route table to `app.routes` for the next connection to use it.
- Clients carry a `token` in the handshake, and every `hostProcedure` checks it: a missing token, a token that does not belong to this machine, or a revoked token all answer `unauthorized`.
- After start-up, `app.trpc.url` and `app.trpc.port` give the address and port actually bound; `app.trpc.procedure` is the `hostProcedure` the host itself uses.
- When `requestShutdown` is not passed, the exit step of `host.shutdown` answers `lifecycle-missing` (the lifetime of such an app is managed by the caller).

Most of the SDK is usable without `TrpcPlugin`: `app.sessions`, `app.workspaces` and `app.settings` are objects inside this process; they are not reachable over a connection.
