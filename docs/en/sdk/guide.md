---
title: agents-sdk guide
description: "Embedding @ai-zen/agents-sdk in your own program: assembling an App, adding plugins, in-memory storage, starting and stopping, writing plugins and connecting to a running host"
locale: en
---

# agents-sdk guide

This page shows how to assemble host-side capability in your own program: running an `App` with storage and services, adding the plugins you need, replacing storage with in-memory implementations, starting and stopping, and connecting to a host that is already running. For the arguments of `App`, the service table, all routes, the export surface and error codes see the [agents-sdk API reference](./reference.md); for the details of each built-in plugin see [Plugins](./plugins/index.md).

## When to use this package

`@ai-zen/agents-sdk` is a library, not a command-line program: `agents-host` is the executable it assembles, and you can assemble your own host, test fixture or script the same way. If all you need is one agent loop without sessions or persistence, use [agents-core](../core/guide.md).

| You need | Do this |
|---|---|
| Sessions inside your process, with no port open | `new App({ paths })` and `app.start()` |
| Terminal or desktop clients connecting | Add `TrpcPlugin` |
| Editors connecting over ACP | Add `AcpPlugin` |
| Tests without files or a database | Replace the preinstalled plugins with in-memory storage |

## Minimal assembly

```ts
import {
  App,
  BuiltinToolsPlugin,
  SkillsPlugin,
  TrpcPlugin,
  pathsFor,
} from "@ai-zen/agents-sdk";

// The preinstalled plugins (the domain plugins plus the storage and blobs plugins) come with
// App: once started, sessions, workspaces, settings and the model catalog are available.
const app = new App({ paths: pathsFor("./demo-data") });

app.use(new BuiltinToolsPlugin());
app.use(new SkillsPlugin());
app.use(new TrpcPlugin({ host: "127.0.0.1", port: 8790 }));

await app.start();
const { token } = app.credentials.create("demo");
console.log(token);
```

Running `node host.mjs` prints a token and keeps going (the open socket keeps the process alive); call `await app.stop()` when you want an orderly shutdown.

## Adding optional plugins

`new App({ paths })` registers the preinstalled plugins only, so storage, settings, agent definitions, the model catalog (`<data root>/v2/models.json`), sessions, workspaces, assets, forms, notices, search and credentials work as soon as `app.start()` has returned. Everything else is added with `app.use`:

| Group | Plugins |
|---|---|
| Capability sources | `BuiltinToolsPlugin`, `SkillsPlugin`, `UserToolsPlugin`, `McpPlugin`, `AsyncTasksPlugin`, `PeerSessionsPlugin` |
| Session behaviour | `HandoffPlugin`, `GuardPlugin`, `AutoRefreshPlugin`, `ScanGuardPlugin`, `UnknownToolHintPlugin`, `CrashPlugin` |
| Outward interfaces and process | `TrpcPlugin`, `AcpPlugin`, `UpgradesPlugin` |
| User plugins under the data root | `UserPluginsPlugin`: `<data root>/v2/plugins/` is scanned and the `userPlugins.*` routes are provided only after this plugin is installed |

`app.use` works before `app.start()` only; registering a plugin after `app.start()` is refused. Registering the same id twice is refused as well — to replace a preinstalled plugin, use `AppDeps.without` (see the next section).

## In-memory storage

Tests can swap the storage and blobs plugins for in-memory ones, so no files, database or port are produced:

```ts
import {
  App,
  MemoryBlobs,
  MemoryBlobsPlugin,
  MemoryStore,
  MemoryStorePlugin,
  pathsFor,
} from "@ai-zen/agents-sdk";

const app = new App({ paths: pathsFor("./test-data"), without: ["sqlite-store", "file-blobs"] });
app.use(new MemoryStorePlugin(new MemoryStore()));
app.use(new MemoryBlobsPlugin(new MemoryBlobs()));
```

`without` lists ids of preinstalled plugins; an excluded plugin is neither registered nor does it occupy its id, and the remaining preinstalled services (`app.sessions`, `app.workspaces`, `app.settings`, `app.credentials` and so on) stay available. `AppDeps.seed` can also be supplied; it defaults to `factoryDocuments()` (four documents: `models`, `settings`, `agents` and `mcp`), which is what you use to start a test app after changing factory endpoints, models, defaults or agent definitions.

## Starting and stopping

`app.start()` acquires the data-root lock, writes the default agent definitions, the official skill and the user-level `mcp.json`, installs the registered plugins by `requires` and registration order, and then sends the start-up notices. `app.stop()` closes every running session, calls each plugin's `uninstall` in reverse install order, and finally releases the lock. One data root holds one app at a time; a second instance names the process that holds the lock. The semantics and failure cases of `app.use` / `app.install` / `app.unuse` are described in the [agents-sdk API reference](./reference.md).

## Writing a plugin

A plugin is a set of registrations on `App`: service fields, a route table, setting fields, capability sources, pipeline hooks, events and row claims. The `Plugin` interface (`id`, `requires`, `needs`, `install`, `uninstall`), the assembly order, the built-in plugin list and a minimal example are in [Plugins](./plugins/index.md); plugins kept on disk and loaded by `UserPluginsPlugin` are covered in [User plugins](./plugins/user-plugins.md).

## Connecting to a running host

`@ai-zen/agents-sdk/server-client` wraps only what tRPC does not cover on this machine (starting a host, reading the discovery file, tokens): the `client` returned by `connectHost(url, { token })` is a `TRPCClient<HostRouter>`, and the caller closes `socket`.

```ts
import { pathsFor } from "@ai-zen/agents-sdk";
import { connectHost, localToken } from "@ai-zen/agents-sdk/server-client";

const paths = pathsFor("/home/you/.ai-zen");
const { client, socket } = await connectHost("ws://127.0.0.1:8790", {
  token: localToken(paths.tokenFile),
});

console.log((await client.session.list.query({})).sessions.length);
await socket.close();
```

A local token is written to `run/token` only while the host listens on `127.0.0.1`; a host that other devices connect to needs tokens created with `agents-host token create --note <name>`. Subscriptions accept both the tRPC observer style and `for await`; a subscription without input (`session.watch`) is called with `undefined`.

## Reading errors

A failed call throws the tRPC `TRPCClientError`: `message` is the text the host produced in the current language, `error.data.hostCode` is the host error code, `error.data.hostCategory` is its category and `error.data.hostDetails` carries details. `isTRPCClientError` narrows the type; `instanceof` depends on the module instance, so when two copies of `@trpc/client` are installed, use the symbol the SDK exports. The error categories and every error code are listed in the [agents-sdk API reference](./reference.md).
