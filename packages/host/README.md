# @ai-zen/agents-host

[![npm version](https://img.shields.io/npm/v/@ai-zen/agents-host/alpha?label=npm)](https://www.npmjs.com/package/@ai-zen/agents-host)
[![license](https://img.shields.io/npm/l/@ai-zen/agents-host)](https://github.com/ai-zen/agents/blob/main/LICENSE)

The command line and the product assembly of AI-Zen Agents: it picks which plugins, store and defaults this product installs, and runs the App as one detached background process per data root. The services themselves live in [`@ai-zen/agents-sdk`](../sdk).

## Run it

```console
$ npx -y @ai-zen/agents-host@alpha serve
serving at ws://127.0.0.1:8790 (pid 41822, data root /home/you/.ai-zen)
logs: /home/you/.ai-zen/v2/logs/app.log
```

`serve` checks whether the App of this data root is running and starts it (detached) when it is not, then exits 0. The process that actually serves is `agents-host app`, one per data root, held by `<data root>/v2/run/app.lock`; it writes `<data root>/v2/run/host.json` (pid, host, port, version, …) and logs to `<data root>/v2/logs/app.log`. `agents-host stop` shuts it down.

The data root is `--ai-zen-dir`, then `AI_ZEN_DIR`, then `~/.ai-zen`. Everything this version writes sits under `<data root>/v2/`: `ai-zen.db`, `settings.json`, `agents/`, `skills/`, `memory/memory.md`, `plugins/`, `plugins.json`, `assets/`, `logs/`, `run/`. Files directly under the data root belong to older versions and are never read or migrated.

## Commands

```console
$ npx -y @ai-zen/agents-host@alpha --help
usage: agents-host <command> [options]

commands:
  serve      make sure the app of this data root is running
  stop       shut the app of this data root down
  send       deliver one message to a session of the app of this data root
  acp        speak ACP on stdio, on the app of this data root
  token      manage access tokens
  version    print the host version
  --help     print this message
```

| Command | What it does |
|---|---|
| `serve` | Starts the App when needed; `--port` (default 8790, `0` picks a free one), `--host` (default 127.0.0.1), `--public` (0.0.0.0, plain WebSocket), `--launcher`, `--relay <url>` with `--relay-id` / `--relay-key` |
| `stop` | Asks the App to shut down; nothing running is not an error |
| `send` | Delivers one message to a live session: `--session <id\|name>`, `--priority <high\|low>` (default high), `--source <label>`, `--idempotency-key <key>`, body after `--`. Never starts the App |
| `acp` | Speaks ACP on stdio against the App of this data root |
| `token create --note <note>` / `list` / `revoke <id>` | Credentials: the token is printed once, only its SHA-256 digest is stored. None of these starts the App |
| `version` | Prints the host version |

## Talk to it

Every client speaks tRPC over the one WebSocket the App serves. Read `<data root>/v2/run/host.json` for the address and, on a loopback instance, `<data root>/v2/run/token` for the credential; the token travels in the handshake (`connectionParams`), never in the query string. `--public` writes no token file — mint one per device with `token create`.

```ts
import { readFile } from "node:fs/promises";
import { createTRPCClient, createWSClient, wsLink } from "@trpc/client";

const root = "/home/you/.ai-zen";
const host = JSON.parse(await readFile(`${root}/v2/run/host.json`, "utf8"));
const token = (await readFile(`${root}/v2/run/token`, "utf8")).trim();

const socket = createWSClient({
  url: `ws://${host.host}:${host.port}`,
  connectionParams: async () => ({ token }),
});
const api = createTRPCClient({ links: [wsLink({ client: socket })] });

console.log(await api.host.version.query());
```

The procedures are registered by the plugins and modules the App installs (`packages/sdk/src/modules/*`, `packages/sdk/src/plugins/*`); the full list is what the client receives at connect time.

## Build and test

```bash
npm run build     # tsc, then rolldown: dist/cli.js and dist/index.js
npm test          # tsc --noEmit, then the tests
pnpm -r build     # from the repo root: core → sdk → host → relay
```

`dist/cli.js` is a single bundle (only Node builtins left external); the version is injected at build time from `package.json`.

## License

MIT
