# SDK

`@ai-zen/agents-sdk` is the whole host side of the business: the domain services, the plugins and the wire. `agents-host` is just a command-line file assembled from it, and you can assemble your own things from it too — a script, a test, a host with no command line at all.

```bash
npm i @ai-zen/agents-sdk
```

The package is ESM and runs on Node.js; `@ai-zen/agents-core` is a dependency and comes with it.

## A host in one file

```ts
import {
  App,
  BuiltinToolsPlugin,
  SkillsPlugin,
  TrpcPlugin,
  pathsFor,
} from "@ai-zen/agents-sdk";

// The preinstalled plugins (the eleven domains plus storage and bytes) come with App:
// once it has started there are sessions, workspaces, settings and the model catalog.
const app = new App({ paths: pathsFor("./demo-data") });

app.use(new BuiltinToolsPlugin());
app.use(new SkillsPlugin());
app.use(new TrpcPlugin({ host: "127.0.0.1", port: 8790 }));

await app.start();
const { token } = app.credentials.create("demo");
console.log(token);
```

`node host.mjs` prints a token and keeps running (the open socket holds the process; `Ctrl+C` ends it). For a clean exit call `await app.stop()`.

## The order of assembly

`new App({ paths, … })` builds only the shell (paths, a clock, an id generator, a log, `fetch`, versions, the event bus, `rows` / `pipelines` / `sources` / `translator`) and registers the **preinstalled plugins** — so `new App({ paths })` followed by `app.start()` is a working app:

| Tier | Plugins |
|---|---|
| Preinstalled (`App` installs them by default; `builtinPlugins()`) | `SqliteStorePlugin`, `FileBlobsPlugin`, `SettingsPlugin`, `ConfigPlugin`, `DefinitionsPlugin`, `SearchPlugin`, `CredentialsPlugin`, `AssetPlugin`, `FormPlugin`, `ModelsPlugin`, `NoticePlugin`, `SessionPlugin`, `WorkspacePlugin` |
| Optional (explicit `app.use`) | Capability sources: `BuiltinToolsPlugin`, `SkillsPlugin`, `UserToolsPlugin`, `McpPlugin`, `AsyncTasksPlugin`, `PeerSessionsPlugin`; behaviour: `HandoffPlugin`, `GuardPlugin`, `AutoRefreshPlugin`, `ScanGuardPlugin`, `UnknownToolHintPlugin`, `CrashPlugin`; doors and lifetime: `TrpcPlugin`, `AcpPlugin`, `UpgradesPlugin`; data root: `UserPluginsPlugin` (install it and `<data root>/v2/plugins/` is discovered and loaded, with the `plugins.*` routes) |
| Storage swaps (not preinstalled) | `MemoryStorePlugin`, `MemoryBlobsPlugin` |

To swap storage, leave the preinstalled pair out and `app.use` your own:

```ts
const app = new App({ paths, without: ["sqlite-store", "file-blobs"] });
app.use(new MemoryStorePlugin(new MemoryStore()));
app.use(new MemoryBlobsPlugin(new MemoryBlobs()));
```

`AppDeps.without` lists ids of preinstalled plugins: they are not registered and do not reserve their ids.

Every field of `AppDeps` can be omitted: `seed` defaults to `factoryDocuments()` (the factory endpoints, models, default agent and MCP list), `clock` / `ids` / `log` / `fetch` default to the real implementations, `versions` defaults to `{ host: "unknown", sdk, core }` and `launcher` to `false`. `log` has three levels, `info` / `warn` / `error` (all going to stderr; the startup banner is `info`), every log line carries its `[component]` prefix in square brackets, and anywhere a new id is needed it comes from `app.ids.next()`.

`app.start()` does this in order:

1. Takes `app.lock` (one app per data root);
2. Runs `bootstrapDataRoot`: creates directories, seeds or syncs the default agent definition and the user-level `mcp.json`;
3. Installs the registered plugins in `requires` and registration order (preinstalled first; each `install` both wires up and starts); a plugin lists the services its `install` reads in `needs`, and one of those not installed yet is set aside and retried after every plugin that does install;
4. Pushes the two startup notices (recovered config, archived database) once the `notices` service is in place.

`app.start()` does not scan `<data root>/v2/plugins/`: that belongs to the optional `UserPluginsPlugin` (id `user-plugins`), whose `install` scans the directory, installs the user plugins and pushes the three `plugins.*` routes; without it not one line is scanned and `app.plugins` is `undefined`.

`app.stop()` runs the other way: closes every live session (skipped when `SessionPlugin` is not installed), calls every installed plugin's `uninstall` in reverse install order, releases the lock.

## Paths

`pathsFor(dataRoot)` lays out every slot under `<data root>/v2/`; `resolveDataRoot()` decides the data root from `AI_ZEN_DIR` and then `~/.ai-zen`. The fields of `Paths`: `dataRoot`, `generationDir`, `databaseFile`, `blobDir`, `settingsFile`, `memoryFile`, `pluginsDir`, `pluginsFile`, `agentsDir`, `homeDir`, `logs`, `hostFile`, `tokenFile`, `appLockFile`, `versionPinFile`, `relayIdFile`, `relayKeyFile`.

## Opening a door: `TrpcPlugin`

```ts
new TrpcPlugin({
  host: "127.0.0.1",          // listen address
  port: 8790,                  // 0 lets the system pick
  relay: undefined,            // optional: a relay dialer
  requestShutdown: () => {},   // optional: wires up host.shutdown and the upgrade exit
});
```

`install` starts `TrpcServe`: it first writes the local token to `run/token` (on a loopback address) through `app.credentials`, then starts the WebSocket listener, writes its address to `run/host.json`, and logs the line. The token-before-port order means a token that cannot be written fails before a port is taken. `TrpcPlugin` declares `requires: ["credentials"]`: the token gate and the local token both belong to the `credentials` plugin, and `start()` refuses to install `trpc` without it registered.

- The route table is rebuilt per connection from tRPC's own table (`hostRoutes`, always carried by `hostRoutesOf(app)`) plus `app.routes` (the domain tables each plugin pushes in `install`; `pluginsRoutes` is pushed by `UserPluginsPlugin`), so a user plugin installed at runtime only has to push its table into `app.routes` and the next connection has it.
- Connecting clients present a `token` in the handshake, and every `hostProcedure` passes a token gate: no token, a token that is not of this host, or a revoked one answers `unauthorized`.
- Afterwards `app.trpc.url` and `app.trpc.port` give the bound address and port; `app.trpc.procedure` is the very `hostProcedure` the host uses.
- Without `requestShutdown`, the exit step of `host.shutdown` and of upgrades answers `lifecycle-missing` (such an app's lifetime is up to whoever called it).

You can do plenty with the SDK without `TrpcPlugin`: `app.sessions`, `app.workspaces` and `app.settings` are objects in this process, there is simply no door to the outside.

## Connecting as a client

`@ai-zen/agents-sdk/server-client` wraps only the local chores tRPC does not do (launching the host, reading its discovery file, tokens): `connectHost(url, { token })` hands back a `client` that is tRPC's own `TRPCClient<HostRouter>`, and a `socket` that is the `TRPCWebSocketClient` underneath it. Routes nest by segment and each procedure carries only its own verb:

```ts
import { connectHost } from "@ai-zen/agents-sdk/server-client";

const { client, socket } = await connectHost("ws://127.0.0.1:8790", { token });

const hello = await client.host.initialize.query();
console.log(hello.procedures.includes("plugins.list"));
console.log((await client.plugins.list.query()).plugins.map((one) => one.id));

await socket.close();
```

Subscriptions use tRPC's own two shapes (a stream with no input takes `undefined`, since that route's input is `z.void()`):

```ts
// observer: you get { unsubscribe() } back
const subscription = client.session.update.subscribe(
  { sessionId },
  {
    onData: (frame) => console.log(frame.sessionId, frame.update.sessionUpdate),
    onError: (error) => console.log("stream failed", error),
    onComplete: () => console.log("stream ended"),
  },
);
subscription.unsubscribe();

// for await: break or return() stops it
for await (const frame of client.session.update.subscribe({ sessionId })) {
  console.log(frame.sessionId, frame.update.sessionUpdate);
}
```

Failures are tRPC's `TRPCClientError`: `message` is the host's sentence, and the category and code the host assigned sit on `error.data.hostCategory` / `error.data.hostCode`, with details on `hostDetails`. Reconnecting, and resuming the calls and subscriptions that were hanging, are `createWSClient`'s own business; the SDK adds no layer of its own. `./server-client` re-exports `TRPCClientError`, `isTRPCClientError`, `getUntypedClient` and the types `TRPCClient` / `TRPCWebSocketClient` from the very `@trpc/client` copy the SDK uses: class checks (`instanceof`) and unwrapping an untyped client are tied to that module instance, so with two copies installed, check against this one.

Every route answers by the same rule: reading many gives `{ <resource plural>: [...] }` (`sessions` from `session.list`, `workspaces` from `workspace.list`, `messages` from `search.messages`), reading one or changing a resource gives `{ <singular>: row }` (`session` from `session.continue` / `session.gates`, `workspace` from `workspace.ensure`, `form` from `form.answer`), and composite objects with named fields of their own stay as they were (`{ session, messages, inbox }` from `session.open`, `{ state, files }` from `workspace.files`); there are no bare arrays and no bare rows or views.

## The exported surface

Taken from the root entry of `@ai-zen/agents-sdk`, the ones you will touch:

| Group | Exports |
|---|---|
| App and assembly | `App` (types `AppDeps`, `Paths`, `Versions`, `ServiceMap`, `ServiceName`), `builtinPlugins`, `SERVICE_NAMES`, `pathsFor`, `resolveDataRoot`, `factoryDocuments`, `SDK_VERSION`, `coreIds`, `systemClock`, `stderrLog`, `globalFetch` |
| Plugin classes | `SqliteStorePlugin`, `MemoryStorePlugin`, `FileBlobsPlugin`, `MemoryBlobsPlugin`, `SettingsPlugin`, `ConfigPlugin`, `DefinitionsPlugin`, `SearchPlugin`, `CredentialsPlugin`, `AssetPlugin`, `FormPlugin`, `ModelsPlugin`, `NoticePlugin`, `SessionPlugin`, `WorkspacePlugin`, `BuiltinToolsPlugin`, `AsyncTasksPlugin`, `UserToolsPlugin`, `SkillsPlugin`, `McpPlugin`, `PeerSessionsPlugin`, `HandoffPlugin`, `GuardPlugin`, `AutoRefreshPlugin`, `ScanGuardPlugin`, `UnknownToolHintPlugin`, `CrashPlugin`, `AcpPlugin`, `TrpcPlugin`, `UpgradesPlugin`, `UserPluginsPlugin`; type `Plugin` |
| Storage implementations | `SqliteStore`, `MemoryStore`, `FileBlobs`, `MemoryBlobs` |
| Domain services | `Sessions`, `Session`, `Workspaces`, `Workspace`, `Definitions`, `Models`, `Config`, `Settings`, `Assets`, `Notices`, `Forms`, `Translations`, `Mcp`, `McpConfig`, `McpConnections`, `Handoff`, `AsyncTasks`, `Search`, `Credentials` (every one of them belongs to a plugin except `Translations`, which stays in the shell) |
| Rows and results | `Rows`, `foldRowCells`, `Pipelines`, `Sources`, `assemble`, `Events`, `sessionRowSchema`, `sessionViewSchema`, `sessionUpdateFrameSchema`, `sessionWatchFrameSchema`, `workspaceRowSchema`, `assetRowSchema`, `formRequestSchema`, `formAnswerSchema`, `settingRowSchema`, `endpointRowSchema`, `modelRowSchema`, `imageModelRowSchema` |
| Models | `resolveModel`, `modelById`, `ChatCompletionsModel`, `familyNames`, `mergedEndpoints`, `mergedModels`, `mergedImageModels` |
| Wire (server) | `TrpcServe` (type `TrpcServeDeps`), `TrpcPlugin`, `LOOPBACK_ADDRESS`, `hostProcedure`, `hostStream`, `borrowedSchema`, `createHostApiRouter`, `hostRoutesOf`, `routeNames`, `builtinRoutes`, and the per-domain tables (`sessionRoutes`, `workspaceRoutes`, `settingsRoutes`, `modelsRoutes`, `definitionRoutes`, `pluginsRoutes`, `hostRoutes`, `assetRoutes`, `noticeRoutes`, `formRoutes`, `searchRoutes`, `oneShotRoutes`, `acpRoutes`, `mcpRoutes`, `handoffRoutes`, `guardRoutes`, `upgradesRoutes`) |
| Wire (client) | root: `hostApiRouter`, type `HostRouter`; `./server-client` has `connectHost`, `ensureHost`, `hostApiRouter`, `readHostFile`, `isProcessAlive`, `localToken`, re-exports tRPC's `TRPCClientError`, `isTRPCClientError`, `getUntypedClient`, and types `HostRouter`, `TRPCClient`, `TRPCWebSocketClient`, `EnsureHostOptions`, `HostAt`, `HostLaunchStage`, `HostFileInfo` |
| Host files and tokens | `writeHostFile`, `readHostFile`, `clearHostFile`, `isProcessAlive`, `ensureLocalToken`, `localToken`, `Credentials` |
| Upgrades and errors | `readVersionPin`, `writeVersionPin`, `clearVersionPin`, `HostError`, `internalError`, `HOST_ERROR_CODES` |
| Thresholds and constants | `DEFAULT_HANDOFF_LINE`, `DEFAULT_GUARD_LINE`, `thresholdsOf`, `hardLineOf`, `autoHandoffHooks`, `handoffCellsOf`, `DENY_ALL`, `dimensionSchema`, `verdictOf`, `MCP_LAYERS`, `MCP_WRITABLE_LAYERS`, `LOAD_MCP_TOOL`, `CALL_MCP_TOOL`, `READ_MCP_RESOURCE_TOOL`, `CREATE_SESSION_TOOL`, `POST_MESSAGE_TOOL`, `READ_SESSION_STATUS_TOOL`, `WAKE_SESSION_TOOL` |

`HostRouter` is the type of every route the SDK ships (`builtinRoutes`: the eleven domains plus `hostRoutes`, `pluginsRoutes`, `oneShotRoutes`, `acpRoutes`, `handoffRoutes`, `guardRoutes`, `mcpRoutes`, `searchRoutes`, `upgradesRoutes`), and `hostApiRouter` is that same router as a value — it is also the default argument of `createHostApiRouter()`: `createTRPCClient<HostRouter>({ links: [wsLink({ client: socket })] })` infers the nested proxy from it. (`trpcRoutes` is down to the one `hostRoutes` table; `pluginsRoutes` is no longer nailed into it and reaches `app.routes` when `UserPluginsPlugin` is installed, while `builtinRoutes` still carries it.) To add typed routes of your own, use tRPC's own `mergeRouters(hostApiRouter, yourRouter)` and pass its type where a `HostRouter` is expected; on the runtime side, pushing the table onto `app.routes` makes it callable over the wire. The `procedures` field of `host.initialize` is `routeNames(hostRoutesOf(app))`: whatever names are in the table are the names clients see.

## Adding your own routes and plugins

`hostProcedure` is the base procedure with the token gate and the uniform error shape already on it:

```ts
import { z } from "zod";
import { hostProcedure } from "@ai-zen/agents-sdk";

const routes = {
  "hello.say": hostProcedure
    .input(z.object({ name: z.string() }))
    .output(z.object({ text: z.string() }))
    .query(({ input }) => ({ text: `hi ${input.name}` })),
};
```

How to write a plugin, how `requires` and the type narrowing work, and what a user plugin on disk looks like are all in [Plugins](plugins.md).

## Testing your own things with the SDK

Swap storage and blobs for the in-memory pair and there is no file, no database and no port:

```ts
const app = new App({ paths, seed, without: ["sqlite-store", "file-blobs"] });
app.use(new MemoryStorePlugin(new MemoryStore()));
app.use(new MemoryBlobsPlugin(new MemoryBlobs()));
```

The other preinstalled domain services are all there (`app.sessions`, `app.workspaces`, `app.settings`, `app.config`, …); `app.credentials` is among them, so `app.credentials.create(note)` mints a token. Leave a preinstalled plugin out with `without` and its service field is `undefined` (`app.hasService("credentials")` is `false`); to bring it back on the same app call `app.install(new CredentialsPlugin())`, or assemble a host that `app.use`s it before `start()`. The `seed` in `new App({ paths, seed })` can be your own as well (it defaults to `factoryDocuments()`), which is handy for starting a test app with edited endpoints, models or defaults.
