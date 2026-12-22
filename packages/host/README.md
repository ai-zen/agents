# @ai-zen/agents-host

[![npm version](https://img.shields.io/npm/v/@ai-zen/agents-host/alpha?label=npm)](https://www.npmjs.com/package/@ai-zen/agents-host)
[![license](https://img.shields.io/npm/l/@ai-zen/agents-host)](https://github.com/ai-zen/agents/blob/main/LICENSE)

The command line and the product assembly of AI-Zen Agents: it picks which plugins, store and defaults this product installs, and runs the App as one detached background process per data root. The services themselves live in [`@ai-zen/agents-sdk`](../sdk).

## Run it

```console
$ npx -y @ai-zen/agents-host@alpha serve --port 8790
serving at ws://127.0.0.1:8790 (pid 41822, data root /home/you/.ai-zen)
logs: /home/you/.ai-zen/v2/logs/app.log
```

`serve` checks whether the App of this data root is running and starts it detached when it is not, then exits 0. The process that actually serves is one background App per data root, held by `<data root>/v2/run/app.lock`; it writes `<data root>/v2/run/host.json` (pid, url, version, data root, start time) and logs to `<data root>/v2/logs/app.log`. `agents-host stop` shuts it down.

The port defaults to 8790, so clients that go to the usual port find it; `--port 0` lets the system pick a free one — read it in the discovery file. The data root is `--ai-zen-dir`, then `AI_ZEN_DIR`, then `~/.ai-zen`. Everything this version writes sits under `<data root>/v2/`. The product also `app.use`s `UserPluginsPlugin` (last, after `trpc` and `upgrades`), so plugins dropped into `<data root>/v2/plugins/` are discovered and loaded on start, and `plugins.list` / `plugins.setEnabled` / `plugins.reload` are served.

## Commands

| Command | What it does |
|---|---|
| `serve` | Makes sure the App is running, then exits 0 |
| `stop` | Asks the App to shut down; nothing running is not an error |
| `send` | Starts the App when it is not running, then delivers one message to a live session; the body goes after `--` |
| `acp` | Starts the App when it is not running, then speaks ACP on stdio |
| `token create --note <note>` / `list` / `revoke <id>` | Credentials: the token is printed once, only its SHA-256 digest is stored. These only open the store and never start the App |
| `version` | Prints the host version |

`agents-host --help` lists every subcommand and option, and [Host](https://github.com/ai-zen/agents/blob/main/docs/en/host.md) documents each one.

## Talk to it

Every client speaks tRPC over the one WebSocket the App serves. Read `<data root>/v2/run/host.json` for the address and, on a loopback instance, `<data root>/v2/run/token` for the credential; the token travels in the handshake (`connectionParams`), never in the query string. `--public` writes no token file — mint one per device with `token create`.

```ts
import { readFile } from "node:fs/promises";
import { connectHost } from "@ai-zen/agents-sdk/server-client";

const root = "/home/you/.ai-zen";
const host = JSON.parse(await readFile(`${root}/v2/run/host.json`, "utf8"));
const token = (await readFile(`${root}/v2/run/token`, "utf8")).trim();

const { client, socket } = await connectHost(host.url, { token });

const hello = await client.host.initialize.query();
console.log(hello.procedures.length, hello.modules, hello.versions);

await socket.close();
```

Any client that speaks tRPC over WebSocket works: `@trpc/client` with `createWSClient` and `wsLink`, or `connectHost` from `@ai-zen/agents-sdk/server-client`, which also re-exports the `@trpc/client` classes it uses. `host.initialize` is the handshake: the procedure names the App serves right now, the services it has installed and the versions of host, SDK and core.

## Build and test

```bash
npm run build     # tsc, then rolldown: dist/cli.js and dist/index.js
pnpm build        # from the repo root: pnpm -r build, core → relay → sdk → host
```

This package carries no tests, so it has no `test` script; `pnpm test` at the repo root builds everything and runs the suites of core, relay and sdk.

## Documentation

- [Getting started](https://github.com/ai-zen/agents/blob/main/docs/en/getting-started.md) — start a host, the data root, one model, the first message
- [Host](https://github.com/ai-zen/agents/blob/main/docs/en/host.md) — every subcommand and option, the background App, credentials, upgrades, the relay
- [ACP](https://github.com/ai-zen/agents/blob/main/docs/en/acp.md) — the pipe between `agents-host acp` and an editor
- [DEVELOPING](https://github.com/ai-zen/agents/blob/main/dev-docs/DEVELOPING.md) — how to build and test this repository

## License

MIT, see [`LICENSE`](../../LICENSE).
