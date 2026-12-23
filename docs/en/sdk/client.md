# Client and extensions

This page covers connecting to a host through the SDK, the exports of the SDK, adding custom routes, and using the SDK in tests.

## Connecting as a client

`@ai-zen/agents-sdk/server-client` wraps only the local functionality that tRPC does not cover (starting a host, reading the discovery file, the token): the `client` returned by `connectHost(url, { token })` is tRPC's `TRPCClient<HostRouter>`, and `socket` is its underlying `TRPCWebSocketClient`. Routes are nested by segment, and each procedure is mounted under the verb it uses:

```ts
import { connectHost } from "@ai-zen/agents-sdk/server-client";

const { client, socket } = await connectHost("ws://127.0.0.1:8790", { token });

const hello = await client.host.initialize.query();
console.log(hello.procedures.includes("plugins.list"));
console.log((await client.plugins.list.query()).plugins.map((one) => one.id));

await socket.close();
```

Subscriptions use either of the two tRPC forms (a stream without parameters takes `undefined`, matching an input of `z.void()`):

```ts
// Observer: returns { unsubscribe() }
const subscription = client.session.update.subscribe(
  { sessionId },
  {
    onData: (frame) => console.log(frame.sessionId, frame.update.sessionUpdate),
    onError: (error) => console.log("stream failed", error),
    onComplete: () => console.log("stream ended"),
  },
);
subscription.unsubscribe();

// for await: breaking or calling return() stops the stream
for await (const frame of client.session.update.subscribe({ sessionId })) {
  console.log(frame.sessionId, frame.update.sessionUpdate);
}
```

Failures throw tRPC's `TRPCClientError`: `message` is the text the host provided, the host category and error code are in `error.data.hostCategory` / `error.data.hostCode`, and the details are in `hostDetails`. Reconnection, pending calls and resuming subscriptions are all handled by tRPC's `createWSClient`; the SDK adds no further wrapper. The `./server-client` entry re-exports `TRPCClientError`, `isTRPCClientError`, `getUntypedClient` and the types `TRPCClient` / `TRPCWebSocketClient` from the `@trpc/client` the SDK itself depends on: both `instanceof` checks and unwrapping an untyped client depend on the module instance, so when two copies of `@trpc/client` are installed, use the ones the SDK re-exports.

The return shape of each route follows one convention: reading several entries returns `{ <plural resource>: [...] }` (such as `sessions` from `session.list`, `workspaces` from `workspace.list`, `messages` from `search.messages`); reading or changing a single resource returns `{ <singular>: row }` (such as `session` from `session.continue` / `session.gates`, `workspace` from `workspace.ensure`, `form` from `form.answer`); composite objects that already have named fields keep their shape (such as `{ session, messages, inbox }` from `session.open`, `{ state, files }` from `workspace.files`). There are no bare arrays, and no bare records or views.

## Exports

The following groups cover the commonly used exports of the `@ai-zen/agents-sdk` root entry:

| Group | Exports |
|---|---|
| App and assembly | `App` (types `AppDeps`, `Paths`, `Versions`, `ServiceMap`, `ServiceName`), `builtinPlugins`, `SERVICE_NAMES`, `pathsFor`, `resolveDataRoot`, `factoryDocuments`, `SDK_VERSION`, `coreIds`, `systemClock`, `stderrLog`, `globalFetch` |
| Plugin classes | `SqliteStorePlugin`, `MemoryStorePlugin`, `FileBlobsPlugin`, `MemoryBlobsPlugin`, `SettingsPlugin`, `ConfigPlugin`, `DefinitionsPlugin`, `SearchPlugin`, `CredentialsPlugin`, `AssetPlugin`, `FormPlugin`, `ModelsPlugin`, `NoticePlugin`, `SessionPlugin`, `WorkspacePlugin`, `BuiltinToolsPlugin`, `AsyncTasksPlugin`, `UserToolsPlugin`, `SkillsPlugin`, `McpPlugin`, `PeerSessionsPlugin`, `HandoffPlugin`, `GuardPlugin`, `AutoRefreshPlugin`, `ScanGuardPlugin`, `UnknownToolHintPlugin`, `CrashPlugin`, `AcpPlugin`, `TrpcPlugin`, `UpgradesPlugin`, `UserPluginsPlugin`; type `Plugin` |
| Storage implementations | `SqliteStore`, `MemoryStore`, `FileBlobs`, `MemoryBlobs` |
| Domain services | `Sessions`, `Session`, `Workspaces`, `Workspace`, `Definitions`, `Models`, `Config`, `Settings`, `Assets`, `Notices`, `Forms`, `Translations`, `Mcp`, `McpConfig`, `McpConnections`, `Handoff`, `AsyncTasks`, `Search`, `Credentials` (all of them belong to plugins except `Translations`, which stays in the base structure) |
| Records and results | `Rows`, `foldRowCells`, `Pipelines`, `Sources`, `assemble`, `Events`, `sessionRowSchema`, `sessionViewSchema`, `sessionUpdateFrameSchema`, `sessionWatchFrameSchema`, `workspaceRowSchema`, `assetRowSchema`, `formRequestSchema`, `formAnswerSchema`, `settingRowSchema`, `endpointRowSchema`, `modelRowSchema`, `imageModelRowSchema` |
| Models | `resolveModel`, `modelById`, `ChatCompletionsModel`, `familyNames`, `mergedEndpoints`, `mergedModels`, `mergedImageModels` |
| Connection interfaces (server side) | `TrpcServe` (type `TrpcServeDeps`), `TrpcPlugin`, `LOOPBACK_ADDRESS`, `hostProcedure`, `hostStream`, `borrowedSchema`, `createHostApiRouter`, `hostRoutesOf`, `routeNames`, `builtinRoutes`, and the per-domain route tables (`sessionRoutes`, `workspaceRoutes`, `settingsRoutes`, `modelsRoutes`, `definitionRoutes`, `pluginsRoutes`, `hostRoutes`, `assetRoutes`, `noticeRoutes`, `formRoutes`, `searchRoutes`, `oneShotRoutes`, `acpRoutes`, `mcpRoutes`, `handoffRoutes`, `guardRoutes`, `upgradesRoutes`) |
| Connection interfaces (client side) | Root entry: `hostApiRouter`, type `HostRouter`; `./server-client`: `connectHost`, `ensureHost`, `hostApiRouter`, `readHostFile`, `isProcessAlive`, `localToken`, plus the re-exported `TRPCClientError`, `isTRPCClientError`, `getUntypedClient` and the types `HostRouter`, `TRPCClient`, `TRPCWebSocketClient`, `EnsureHostOptions`, `HostAt`, `HostLaunchStage`, `HostFileInfo` |
| Host files and tokens | `writeHostFile`, `readHostFile`, `clearHostFile`, `isProcessAlive`, `ensureLocalToken`, `localToken`, `Credentials` |
| Upgrades and errors | `readVersionPin`, `writeVersionPin`, `clearVersionPin`, `HostError`, `internalError`, `HOST_ERROR_CODES` |
| Thresholds and constants | `DEFAULT_HANDOFF_LINE`, `DEFAULT_GUARD_LINE`, `thresholdsOf`, `hardLineOf`, `autoHandoffHooks`, `handoffCellsOf`, `DENY_ALL`, `dimensionSchema`, `verdictOf`, `MCP_LAYERS`, `MCP_WRITABLE_LAYERS`, `LOAD_MCP_TOOL`, `CALL_MCP_TOOL`, `READ_MCP_RESOURCE_TOOL`, `CREATE_SESSION_TOOL`, `POST_MESSAGE_TOOL`, `READ_SESSION_STATUS_TOOL`, `WAKE_SESSION_TOOL` |

`HostRouter` is the type of every route the SDK ships (`builtinRoutes`: the domain routes plus `hostRoutes`, `pluginsRoutes`, `oneShotRoutes`, `acpRoutes`, `handoffRoutes`, `guardRoutes`, `mcpRoutes`, `searchRoutes` and `upgradesRoutes`); `hostApiRouter` is the static value of the same routes, and it is also the default argument of `createHostApiRouter()`, so `createTRPCClient<HostRouter>({ links: [wsLink({ client: socket })] })` infers the nested client types. (`trpcRoutes` currently keeps only the `hostRoutes` table; `pluginsRoutes` is no longer part of it and enters `app.routes` only once `UserPluginsPlugin` is installed, but it is still included in `builtinRoutes`.) To add your own typed routes, use tRPC's `mergeRouters(hostApiRouter, yourRouter)` and use its type as `HostRouter`; at runtime it is enough to push the route table into `app.routes` for it to be callable over a connection. The `procedures` field of the `host.initialize` reply is `routeNames(hostRoutesOf(app))`: the names in the route tables are the names the client sees.

## Adding a custom route

`hostProcedure` is already a procedure base with the token check and the uniform error shape:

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

For how to write a plugin, the rules on `requires` and types, and the format of a user plugin on disk, see [Plugins](../plugins/index.md) and [User plugins](../plugins/user-plugins.md).

## Using the SDK in tests

Replace the storage and blobs plugins with the in-memory implementations to have no files, no database and no port:

```ts
const app = new App({ paths, seed, without: ["sqlite-store", "file-blobs"] });
app.use(new MemoryStorePlugin(new MemoryStore()));
app.use(new MemoryBlobsPlugin(new MemoryBlobs()));
```

The remaining preinstalled domain services are all available (`app.sessions`, `app.workspaces`, `app.settings`, `app.config` and so on), and `app.credentials` is among them, so a token can be created with `app.credentials.create(note)`. When a preinstalled plugin is excluded with `without`, the corresponding service field is `undefined` (`app.hasService("credentials")` is `false`); to install it again on the same app, call `app.install(new CredentialsPlugin())`, or register `app.use(new CredentialsPlugin())` separately before `start()`. The `seed` of `new App({ paths, seed })` may be supplied by your test as well (the default is `factoryDocuments()`), for example to start a test app with modified endpoints, models or defaults.
