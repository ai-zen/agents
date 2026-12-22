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

`serve` checks whether the App of this data root is running and starts it (detached) when it is not, then exits 0. The process that actually serves is `agents-host app`, one per data root, held by `<data root>/v2/run/app.lock`; it writes `<data root>/v2/run/host.json` (pid, url, version, data root, start time) and logs to `<data root>/v2/logs/app.log`. `agents-host stop` shuts it down.

`serve` starts the App on the port you name and on 8790 when you name none, so clients that go to the usual port find it; `--port 0` lets the system pick a free one — read it in the discovery file. `agents-host app` on its own defaults to 8790 too.

The data root is `--ai-zen-dir`, then `AI_ZEN_DIR`, then `~/.ai-zen`. Everything this version writes sits under `<data root>/v2/`: `ai-zen.db`, `settings.json`, `mcp.json`, `agents/`, `skills/`, `tools/`, `memory/memory.md`, `plugins/`, `plugins.json`, `assets/`, `logs/`, `run/`. Files directly under the data root belong to older versions and are never read or migrated.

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

options of serve:
  --ai-zen-dir <path>  data root; defaults to AI_ZEN_DIR, then ~/.ai-zen
  --port <number>      listen port; 0 picks a free one; defaults to 8790
  --host <address>     listen address; defaults to 127.0.0.1
  --public             listen on every interface (0.0.0.0); plain WebSocket only, no TLS
  --launcher           the machine has a launcher that reinstalls and restarts this host after an upgrade
  --relay <url>        dial this relay and register under the relay id; wss:// (ws:// only to loopback)
  --relay-id <id>      relay id to register under; defaults to <ai-zen-dir>/v2/run/relay-id, minted once
  --relay-key <key>    pre-shared relay key; defaults to reading <ai-zen-dir>/v2/run/relay.key
  --help               print this message

options of stop:
  --ai-zen-dir <path>  data root; defaults to AI_ZEN_DIR, then ~/.ai-zen
  --help               print this message

options of send:
  --session <id|name>      the session to deliver to; its id, or its name when exactly one session has it
  --priority <high|low>    delivery priority; defaults to high
  --source <label>         where the message comes from; without it the message reads as the user's own
  --idempotency-key <key>  re-sending with the same key and the same body adds no second message
  --ai-zen-dir <path>      data root; defaults to AI_ZEN_DIR, then ~/.ai-zen
  --help                   print this message

  everything after -- is the message body, joined into one message by single spaces

options of acp:
  --ai-zen-dir <path>  data root; defaults to AI_ZEN_DIR, then ~/.ai-zen
  --help               print this message

commands of token:
  create --note <note>  mint a credential; the token is printed once and only its SHA-256 is kept
  list                  print the credentials of this data root, with their state
  revoke <id>           revoke one; a second revoke says that it already was

options of token:
  --ai-zen-dir <path>  data root; defaults to AI_ZEN_DIR, then ~/.ai-zen
```

| Command | What it does |
|---|---|
| `serve` | Makes sure the App is running, then exits 0 |
| `app` | The App itself — the internal subcommand `serve` starts |
| `stop` | Asks the App to shut down (`host.shutdown`); nothing running is not an error |
| `send` | Starts the App when it is not running, then delivers one message to a live session; the body goes after `--` |
| `acp` | Starts the App when it is not running, then speaks ACP on stdio |
| `token create --note <note>` / `list` / `revoke <id>` | Credentials: the token is printed once, only its SHA-256 digest is stored. These only open the store and never start the App |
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
  url: host.url,
  connectionParams: async () => ({ token }),
});
const api = createTRPCClient({ links: [wsLink({ client: socket })] });

const hello = await api["host.initialize"].query();
console.log(hello.procedures.length, hello.modules, hello.versions);
```

The procedures are registered by the plugins the App installs (`packages/sdk/src/plugins/*`; each domain plugin pushes its own route table on `install`); the full list is what `host.initialize` returns at connect time.

## Build and test

```bash
npm run build     # tsc, then rolldown: dist/cli.js and dist/index.js
npm test          # tsc --noEmit, then the tests (no test files in this package)
pnpm -r build     # from the repo root: core → sdk → host → relay
```

`dist/cli.js` is a single bundle (only Node builtins left external). The host version is read from this package's `package.json` at run time; the SDK and core versions are injected at build time.

## License

MIT
