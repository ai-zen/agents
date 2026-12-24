# @ai-zen/agents-sdk

`@ai-zen/agents-sdk` is the host-side runtime of AI-Zen Agents. It builds on [`@ai-zen/agents-core`](https://github.com/ai-zen/agents/tree/main/packages/core) and supplies the business capabilities a host requires: sessions under workspaces, models resolved from the catalog, tools, skills, MCP servers and permissions, as well as settings, assets, forms, notices, search, credentials, handoff, background tasks and an ACP endpoint for editors. Terminal and desktop clients connect to it through one WebSocket. The package is a library rather than a command-line tool: [`@ai-zen/agents-host`](https://github.com/ai-zen/agents/tree/main/packages/host) assembles it into the `agents-host` executable, and you can assemble your own host in the same way.

[English](README.md) | [中文](README.zh.md)

[![npm](https://img.shields.io/npm/v/@ai-zen/agents-sdk.svg)](https://www.npmjs.com/package/@ai-zen/agents-sdk) ![ESM only](https://img.shields.io/badge/module-ESM-blue.svg) [![license](https://img.shields.io/badge/license-MIT-blue.svg)](https://github.com/ai-zen/agents/blob/main/LICENSE)

## Install

```bash
npm i @ai-zen/agents-sdk
```

The package is ESM only and runs on Node.js. `@ai-zen/agents-core` is a dependency and is installed with it.

## Minimal host example

`host.mjs`:

```ts
import {
  App,
  BuiltinToolsPlugin,
  SkillsPlugin,
  TrpcPlugin,
  UserPluginsPlugin,
  pathsFor,
} from "@ai-zen/agents-sdk";

// The preinstalled plugins (the domain plugins plus storage and blobs) come with App.
const app = new App({ paths: pathsFor("./demo-data") });

app.use(new BuiltinToolsPlugin());
app.use(new SkillsPlugin());
app.use(new TrpcPlugin({ host: "127.0.0.1", port: 8790 }));
// Optional: without it nothing under `<data root>/v2/plugins/` is scanned.
app.use(new UserPluginsPlugin());

await app.start();
const { token } = app.credentials.create("demo");
console.log(token);
```

`node host.mjs` prints a token and keeps serving: the open socket keeps the process alive, and `Ctrl+C` ends it. To stop gracefully, call `await app.stop()`.

## Minimal client example

`client.mjs`:

```ts
import { connectHost } from "@ai-zen/agents-sdk/server-client";

const { client, socket } = await connectHost("ws://127.0.0.1:8790", { token: process.argv[2] });

const hello = await client.host.initialize.query();
console.log(hello.procedures.includes("userPlugins.list"));
console.log((await client.userPlugins.list.query()).plugins.map((one) => one.id));

await socket.close();
```

```console
$ node client.mjs <token>
true
[
  'sqlite-store', 'file-blobs', 'settings', 'config', 'agents', 'search',
  'credentials', 'asset', 'form', 'models', 'notice', 'session', 'workspace',
  'builtin-tools', 'skills', 'trpc', 'user-plugins'
]
```

`client` is tRPC's own `TRPCClient<HostRouter>`: routes nest by segment, subscriptions use tRPC's observer or `for await`, and failures are tRPC's `TRPCClientError`, with the host category and code on `error.data.hostCategory` and `error.data.hostCode`.

## Documentation

| Page | Contents |
|---|---|
| [SDK](https://github.com/ai-zen/agents/blob/main/docs/en/sdk/index.md) | Embedding the host: `App` assembly, preinstalled and optional plugins, paths, the exposed service |
| [Client and extensions](https://github.com/ai-zen/agents/blob/main/docs/en/sdk/client.md) | Connecting a client, SDK exports, custom routes, testing with the SDK |
| [Plugins](https://github.com/ai-zen/agents/blob/main/docs/en/plugins/index.md) | Plugins on `App`, the built-in list, plugins on disk, a minimal example, plugin text |
| [Host](https://github.com/ai-zen/agents/blob/main/docs/en/host/index.md) | `agents-host` subcommands and exit codes, runtime environment, relay and upgrades |
| [TRD](https://github.com/ai-zen/agents/blob/main/dev-docs/TRD.md) | Design and data layout, for developers |
| [DEVELOPING](https://github.com/ai-zen/agents/blob/main/dev-docs/DEVELOPING.md) | How to build and test this repository |

## License

MIT, see [`LICENSE`](https://github.com/ai-zen/agents/blob/main/LICENSE).
