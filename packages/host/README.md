# @ai-zen/agents-host

[![npm version](https://img.shields.io/npm/v/@ai-zen/agents-host/alpha?label=npm)](https://www.npmjs.com/package/@ai-zen/agents-host)
[![license](https://img.shields.io/npm/l/@ai-zen/agents-host)](https://github.com/ai-zen/agents/blob/main/LICENSE)

The command-line program and product assembly of AI-Zen Agents. It assembles this product on top of the SDK: the App brings the preinstalled plugins, and the host installs the optional plugins the product uses. It runs the App as one detached background process per data root. The services themselves live in [`@ai-zen/agents-sdk`](../sdk).

## Running the host

```console
$ npx -y @ai-zen/agents-host@alpha serve --port 8790
serving at ws://127.0.0.1:8790 (pid 41822, data root /home/you/.ai-zen)
logs: /home/you/.ai-zen/v2/logs/app.log
```

`serve` checks whether the App of this data root is already running. If it is not, it starts it detached and prints the address and log location; if it is, it prints a notice that it is already serving. In both cases it exits with code 0. The process that provides the service is one background App per data root, held by `<data root>/v2/run/app.lock`; it writes `<data root>/v2/run/host.json` (`pid`, `url`, `version`, `data_root`, `started_at`) and logs to `<data root>/v2/logs/app.log`. `agents-host stop` shuts it down.

The default port is 8790. `--port 0` lets the system select a free port; the selected port is recorded in the discovery file. The data root is determined by `--ai-zen-dir`, then `AI_ZEN_DIR`, then `~/.ai-zen`. Everything this version writes is located under `<data root>/v2/`. The product also `app.use`s `UserPluginsPlugin` last (after `trpc` and `upgrades`): plugins placed in `<data root>/v2/plugins/` are discovered and loaded at start, and the `userPlugins.list`, `userPlugins.setEnabled` and `userPlugins.reload` procedures are served.

## Commands

| Command | Behavior |
|---|---|
| `serve` | Ensures the App is running, then exits with code 0 |
| `stop` | Asks the App to shut down; when nothing is running, the command succeeds |
| `send` | Starts the App when it is not running, then delivers one message to a live session; the message body follows `--` |
| `acp` | Starts the App when it is not running, then speaks ACP on stdio |
| `token create --note <note>` / `list` / `revoke <id>` | Access credentials: the token is printed once and only its SHA-256 digest is stored. These commands only open the store and never start the App |
| `version` | Prints the host version |

`agents-host --help` lists every subcommand and option, and [Host](https://github.com/ai-zen/agents/blob/main/docs/en/host/index.md) documents each subcommand and exit code.

## Connecting a client

Every client speaks tRPC over the single WebSocket served by the App. Read `<data root>/v2/run/host.json` for the address and, on a loopback instance, `<data root>/v2/run/token` for the credential. The token travels in the handshake (`connectionParams`), never in the query string. `--public` and any other non-loopback listen address write no token file; create one credential per device with `agents-host token create --note <note>`.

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

Any client that speaks tRPC over WebSocket works: `@trpc/client` with `createWSClient` and `wsLink`, or `connectHost` from `@ai-zen/agents-sdk/server-client`, which also re-exports the `@trpc/client` error helpers and client types it uses. `host.initialize` is the handshake: its answer carries the procedure names the App serves at that moment, the services it has installed and the versions of host, SDK and core.

## Build and test

```bash
npm run build     # tsc declarations, then rolldown: dist/cli.js and dist/worker.js
pnpm build        # from the repo root: pnpm -r build, core → relay → sdk → host
```

This package contains no tests, so it has no `test` script; `pnpm test` at the repository root builds everything and runs the suites of core, relay and sdk.

## Documentation

- [Getting started](https://github.com/ai-zen/agents/blob/main/docs/en/getting-started.md) — start a host, the data root, one model, the first message
- [Host](https://github.com/ai-zen/agents/blob/main/docs/en/host/index.md) — subcommands and exit codes
- [Runtime environment](https://github.com/ai-zen/agents/blob/main/docs/en/host/runtime.md) — options, data root layout, listen address and access control
- [Relay](https://github.com/ai-zen/agents/blob/main/docs/en/host/relay.md) — expose a host behind NAT or a firewall to remote clients
- [Upgrade](https://github.com/ai-zen/agents/blob/main/docs/en/host/upgrade.md) — upgrade flow and automatic restart
- [ACP](https://github.com/ai-zen/agents/blob/main/docs/en/acp.md) — the pipe between `agents-host acp` and an editor
- [DEVELOPING](https://github.com/ai-zen/agents/blob/main/dev-docs/DEVELOPING.md) — how to build and test this repository

## License

MIT, see [`LICENSE`](../../LICENSE).
