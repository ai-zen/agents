# @ai-zen/agents-sdk

`@ai-zen/agents-sdk` is the host-side runtime of AI-Zen Agents. It takes one agent from [`@ai-zen/agents-core`](https://github.com/ai-zen/agents/tree/main/packages/core) and gives it what a real assistant needs: sessions in a working directory, a model resolved from a catalog, tools, skills, MCP servers and permissions, plus settings, assets, forms, notices, search, credentials, handoff, background tasks and an editor-facing ACP endpoint. Terminal and desktop clients reach it over one WebSocket. It is a library, not a CLI: [`@ai-zen/agents-host`](https://github.com/ai-zen/agents/tree/main/packages/host) assembles these pieces into the `agents-host` executable, and you can assemble a host of your own the same way.

[English](README.md) | [中文](README.zh.md)

[![npm](https://img.shields.io/npm/v/@ai-zen/agents-sdk.svg)](https://www.npmjs.com/package/@ai-zen/agents-sdk) ![ESM only](https://img.shields.io/badge/module-ESM-blue.svg) [![license](https://img.shields.io/badge/license-MIT-blue.svg)](https://github.com/ai-zen/agents/blob/main/LICENSE)

## Install

```bash
npm i @ai-zen/agents-sdk
```

The package is ESM only and runs on Node.js. `@ai-zen/agents-core` is a dependency and is installed with it.

## A host in one file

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

// The preinstalled plugins (the eleven domains plus storage and blobs) come with App.
const app = new App({ paths: pathsFor("./demo-data") });

app.use(new BuiltinToolsPlugin());
app.use(new SkillsPlugin());
app.use(new TrpcPlugin({ host: "127.0.0.1", port: 8790 }));
// Optional: without it the data root's `<data root>/v2/plugins/` is not scanned at all.
app.use(new UserPluginsPlugin());

await app.start();
const { token } = app.credentials.create("demo");
console.log(token);
```

`node host.mjs` prints a token and keeps serving (the open socket holds the process; `Ctrl+C` ends it).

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
  'builtin-tools', 'skills', 'trpc', 'user-plugins'
]
```

`client` is tRPC's own `TRPCClient<HostRouter>`: routes nest by segment, subscriptions take tRPC's observer or `for await`, and failures are tRPC's `TRPCClientError`, with the host's category and code on `error.data.hostCategory` / `error.data.hostCode`.

## Documentation

| Page | Contents |
|---|---|
| [SDK](https://github.com/ai-zen/agents/blob/main/docs/en/sdk.md) | Assembly, preinstalled and optional plugins, swapping storage, the client, the exported surface, the shape of the wire |
| [Plugins](https://github.com/ai-zen/agents/blob/main/docs/en/plugins.md) | What a plugin is on `App`, the built-in list, plugins on disk, a minimal example, your own plugin text |
| [Host](https://github.com/ai-zen/agents/blob/main/docs/en/host.md) | Every subcommand and option of `agents-host`, the data root, credentials, upgrades, the relay |
| [TRD](https://github.com/ai-zen/agents/blob/main/dev-docs/TRD.md) | Design and data layout, for developers |
| [DEVELOPING](https://github.com/ai-zen/agents/blob/main/dev-docs/DEVELOPING.md) | How to build and test this repository |

## License

MIT, see [`LICENSE`](https://github.com/ai-zen/agents/blob/main/LICENSE).
