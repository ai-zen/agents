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
  ConfigPlugin,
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
app.use(new BuiltinToolsPlugin());
app.use(new SkillsPlugin());
app.use(new TrpcPlugin({ host: "127.0.0.1", port: 8790 }));

await app.start();
const { token } = app.credentials.create("demo");
console.log(token);
```

`node host.mjs` prints a token and keeps running (the open socket holds the process; `Ctrl+C` ends it). For a clean exit call `await app.stop()`.

## The order of assembly

`new App({ paths, … })` builds only the shell: paths, a clock, an id generator, a log, `fetch`, versions, the event bus, the domain services and those empty plugin fields. It **installs no plugin**, so it carries no storage, settings or catalog. Your code puts things on in this order:

| Layer | Plugins |
|---|---|
| Storage | `SqliteStorePlugin` (on disk) or `MemoryStorePlugin` (in memory) |
| Bytes | `FileBlobsPlugin` (on disk) or `MemoryBlobsPlugin` (in memory) |
| Settings and catalog | `SettingsPlugin`, `ConfigPlugin`, `DefinitionsPlugin` |
| Capability sources | `BuiltinToolsPlugin`, `SkillsPlugin`, `UserToolsPlugin`, `McpPlugin`, `AsyncTasksPlugin`, `PeerSessionsPlugin` |
| Behaviour | `HandoffPlugin`, `GuardPlugin`, `AutoRefreshPlugin`, `ScanGuardPlugin`, `UnknownToolHintPlugin`, `CrashPlugin` |
| Doors and lifetime | `TrpcPlugin`, `AcpPlugin`, `UpgradesPlugin` |

Every field of `AppDeps` can be omitted: `seed` defaults to `factoryDocuments()` (the factory endpoints, models, default agent and MCP list), `clock` / `ids` / `log` / `fetch` default to the real implementations, `versions` defaults to `{ host: "unknown", sdk, core }` and `launcher` to `false`.

`app.start()` does this in order:

1. Takes `app.lock` (one app per data root);
2. Runs `bootstrapDataRoot`: creates directories, seeds or syncs the default agent definition and the user-level `mcp.json`;
3. Installs the registered plugins in `requires` order (each `install` both wires up and starts);
4. Scans `<data root>/v2/plugins/` and installs the user plugins.

`app.stop()` runs the other way: closes every live session, calls every installed plugin's `uninstall` in reverse install order, releases the lock.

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

`install` starts `TrpcServe`: it first writes the local token to `run/token` (on a loopback address), then starts the WebSocket listener, writes its address to `run/host.json`, and logs the line. The token-before-port order means a token that cannot be written fails before a port is taken.

- The route table is rebuilt per connection from `builtinRoutes` plus `app.routes`, so a user plugin installed at runtime only has to push its table into `app.routes` and the next connection has it.
- Connecting clients present a `token` in the handshake, and every `hostProcedure` passes a token gate: no token, a token that is not of this host, or a revoked one answers `unauthorized`.
- Afterwards `app.trpc?.url` and `app.trpc?.port` give the bound address and port; `app.trpc?.procedure` is the very `hostProcedure` the host uses.
- Without `requestShutdown`, the exit step of `host.shutdown` and of upgrades answers `lifecycle-missing` (such an app's lifetime is up to whoever called it).

You can do plenty with the SDK without `TrpcPlugin`: `app.sessions`, `app.workspaces` and `app.settings` are objects in this process, there is simply no door to the outside.

## Connecting as a client

`@ai-zen/agents-sdk/server-client` is the client half:

```ts
import { connectHostApi } from "@ai-zen/agents-sdk/server-client";

const client = await connectHostApi("ws://127.0.0.1:8790", { token: process.argv[2] });

const hello = await client.api["host.initialize"].query();
console.log(hello.procedures.includes("plugins.list"));
console.log((await client.api["plugins.list"].query()).plugins.map((one) => one.id));

await client.close();
```

`connectHostApi(url, { token }, routes?)` returns `{ api, url, connection, close() }`. Each procedure offers three verbs according to its kind — `query`, `mutate`, `subscribe` — and input and output are validated by zod in both directions (a mismatch throws `HostApiMismatch`). Subscriptions look like this:

```ts
const stream = await client.api["session.update"].subscribe(
  { sessionId },
  (frame) => console.log(frame.sessionId, frame.update.sessionUpdate),
  () => console.log("stream ended"),
);
await stream.settled;
stream.stop();
```

Failures on the client side are normalised into `ClientError` (with a `code`; a lost connection is `CONNECTION_LOST_CODE`), and the server's `hostCode` / `hostCategory` / `hostDetails` are carried along.

## The exported surface

Taken from the root entry of `@ai-zen/agents-sdk`, the ones you will touch:

| Group | Exports |
|---|---|
| App and assembly | `App` (types `AppDeps`, `Paths`, `Versions`), `pathsFor`, `resolveDataRoot`, `factoryDocuments`, `SDK_VERSION`, `coreIds`, `systemClock`, `stderrLog`, `globalFetch` |
| Plugin classes | `SqliteStorePlugin`, `MemoryStorePlugin`, `FileBlobsPlugin`, `MemoryBlobsPlugin`, `SettingsPlugin`, `ConfigPlugin`, `DefinitionsPlugin`, `BuiltinToolsPlugin`, `AsyncTasksPlugin`, `UserToolsPlugin`, `SkillsPlugin`, `McpPlugin`, `PeerSessionsPlugin`, `HandoffPlugin`, `GuardPlugin`, `AutoRefreshPlugin`, `ScanGuardPlugin`, `UnknownToolHintPlugin`, `CrashPlugin`, `AcpPlugin`, `TrpcPlugin`, `UpgradesPlugin`; type `Plugin` |
| Storage implementations | `SqliteStore`, `MemoryStore`, `FileBlobs`, `MemoryBlobs` |
| Domain services | `Sessions`, `Session`, `Workspaces`, `Workspace`, `Definitions`, `Models`, `Config`, `Settings`, `Assets`, `Credentials`, `Search`, `Notices`, `Forms`, `Translations`, `Mcp`, `McpConfig`, `McpConnections`, `Handoff`, `AsyncTasks` |
| Rows and results | `Rows`, `foldRowCells`, `Pipelines`, `Sources`, `assemble`, `Events`, `sessionRowSchema`, `sessionViewSchema`, `sessionUpdateFrameSchema`, `sessionWatchFrameSchema`, `workspaceRowSchema`, `assetRowSchema`, `formRequestSchema`, `formAnswerSchema` |
| Models | `resolveModel`, `modelById`, `ChatCompletionsModel`, `familyNames`, `mergedEndpoints`, `mergedModels`, `mergedImageModels` |
| Wire (server) | `TrpcServe`, `TrpcPlugin`, `LOOPBACK_ADDRESS`, `hostProcedure`, `hostStream`, `borrowedSchema`, `createHostApiRouter`, `hostRoutesOf`, `routeNames`, `builtinRoutes`, and the per-domain tables (`sessionRoutes`, `workspaceRoutes`, `settingsRoutes`, `modelsRoutes`, `definitionRoutes`, `pluginsRoutes`, `hostRoutes`, `assetRoutes`, `noticeRoutes`, `formRoutes`, `searchRoutes`, `oneShotRoutes`, `acpRoutes`, `mcpRoutes`, `handoffRoutes`, `guardRoutes`, `upgradesRoutes`) |
| Wire (client) | root: `hostApiOf`, `HostApiMismatch`, types `HostApi`, `HostTransport`; `./server-client` adds `connectHostApi`, `connectHost`, `hostTransportOf`, `ensureHost`, `ClientError`, `clientErrorOf`, `isClientError`, `HostFailure`, `HostGoneError`, `CONNECTION_LOST_CODE`, `readHostFile`, `isProcessAlive`, `localToken`, and types `ConnectedHostApi`, `HostApiOf`, `HostApiRoutes`, `HostConnection`, `HostStream` |
| Host files and tokens | `writeHostFile`, `readHostFile`, `clearHostFile`, `isProcessAlive`, `ensureLocalToken`, `localToken`, `Credentials` |
| Upgrades and errors | `readVersionPin`, `writeVersionPin`, `clearVersionPin`, `HostError`, `internalError`, `HOST_ERROR_CODES`, `BOUNDARY_CODES`, `SECOND_CATEGORY_OF` |
| Thresholds and constants | `DEFAULT_HANDOFF_LINE`, `DEFAULT_GUARD_LINE`, `thresholdsOf`, `hardLineOf`, `autoHandoffHooks`, `handoffCellsOf`, `DENY_ALL`, `dimensionSchema`, `verdictOf`, `MCP_LAYERS`, `MCP_WRITABLE_LAYERS`, `LOAD_MCP_TOOL`, `CALL_MCP_TOOL`, `READ_MCP_RESOURCE_TOOL`, `CREATE_SESSION_TOOL`, `POST_MESSAGE_TOOL`, `READ_SESSION_STATUS_TOOL`, `WAKE_SESSION_TOOL` |

`HostApiOf<typeof routes>` gives the calling shape for the built-in routes plus the ones you pass in; `hostApiOf(transport)` derives the same shape without opening a connection. The `procedures` field of `host.initialize` is `routeNames(hostRoutesOf(app))`: whatever names are in the table are the names clients see.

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
app.use(new MemoryStorePlugin());
app.use(new MemoryBlobsPlugin());
```

`app.sessions` and `app.workspaces` work as usual, and `app.credentials.create(note)` mints a token. The `seed` in `new App({ paths, seed })` can be your own as well (it defaults to `factoryDocuments()`), which is handy for starting a test app with edited endpoints, models or defaults.
