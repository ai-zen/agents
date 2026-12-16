# @ai-zen/agents-host

[![npm version](https://img.shields.io/npm/v/@ai-zen/agents-host/alpha?label=npm)](https://www.npmjs.com/package/@ai-zen/agents-host)
[![license](https://img.shields.io/npm/l/@ai-zen/agents-host)](https://github.com/ai-zen/agents/blob/main/LICENSE)
[![unpacked size](https://img.shields.io/npm/unpacked-size/@ai-zen/agents-host)](https://www.npmjs.com/package/@ai-zen/agents-host)

A resident service for AI-Zen agents: it keeps sessions, workspaces and messages in one SQLite file and serves them to terminal and desktop clients over a single WebSocket, so a client can disconnect, restart or be replaced without losing history. Agents are not its business — it starts them through `@ai-zen/agents-sdk` and keeps no register of which of them is alive.

## Run it

```console
$ npx -y @ai-zen/agents-host@alpha serve --ai-zen-dir /tmp/ai-zen-demo --port 0
Listening on ws://127.0.0.1:43769
Version: 0.2.0-alpha.11
Discovery file: /tmp/ai-zen-demo/v2/run/host.json
Logs: /tmp/ai-zen-demo/v2/logs
Credential file: /tmp/ai-zen-demo/v2/run/token
```

That is the whole startup. The data root is `AI_ZEN_DIR`, default `~/.ai-zen`; the first start creates `v2/` with the database, a factory `config.json`, `run/` and the capability directories, then prints the address it listens on and records itself in `v2/run/host.json`. **Everything this generation writes sits under `<data root>/v2/`** — one directory per generation, plain names inside it (the previous generation writes the same names one level up; neither reads the other). Without `--port` the service listens on 8790.

The port has three levels: the flag, then `<data root>/v2/run/host.json`, then 8790. `0` lets the system assign one and is accepted only from the flag; an explicitly given port that is not an integer between 0 and 65535 is rejected, and a port already in use fails startup rather than silently moving to another one.

A local instance (the default) writes one usable credential into `run/token`, so a client on the same machine does not have to be handed one. `--public` listens on all interfaces instead of the loopback address, writes no token file, and expects credentials to be minted for the devices that connect:

```console
$ npx -y @ai-zen/agents-host@alpha token create --note laptop
Credential: a89fe7ef-08cc-43ae-9da9-e8e144bdf9d0
Note: laptop

IdDPHsTS07kIRTx4O_P8qUmwyKsxSd4DjbSNPotBimM

This token is shown only once; the store keeps only its SHA-256 digest
Hand it to the device that connects, as the token that device presents
```

## Talk to it

Every client speaks tRPC over that one WebSocket. Nothing more than the public tRPC client (`npm i @trpc/client`) is needed to drive it from Node:

```ts
import { readFile } from "node:fs/promises";
import { createTRPCClient, createWSClient, wsLink } from "@trpc/client";

const root = "/tmp/ai-zen-demo";
const host = JSON.parse(await readFile(`${root}/v2/run/host.json`, "utf8"));
const token = (await readFile(`${root}/v2/run/token`, "utf8")).trim();

const socket = createWSClient({
  url: `ws://${host.host}:${host.port}`,
  connectionParams: async () => ({ token }),
});
const api = createTRPCClient({ links: [wsLink({ client: socket })] });

const { version } = await api.host.version.query();
console.log(version); // 0.2.0-alpha.11
```

Two pieces of wiring are easy to get wrong. The credential travels in the handshake frame (`connectionParams` as `{ token }`), never in the query string; a connection that fails that check reaches no procedure and is closed. And the facts arrive on the single `events` subscription (`api.events.subscribe`), not by polling — a client that only calls queries will look frozen.

Driving a session is four calls, each doing exactly the one thing it is named for: `session.create` writes a row and nothing else, `runtime.agent.wake` starts an agent on that row, `runtime.agent.send` delivers one message to the live agent, and `session.open` returns the row, the live state, the messages and the inbox in one answer. Nothing on the wire combines two of them; orchestration is the client's.

## What it owns

Each domain is a router under [`src/modules/`](https://github.com/ai-zen/agents/tree/main/packages/host/src/modules), and every procedure declares its own input and output on the procedure itself.

| Domain | Holds |
|---|---|
| `session` | Session rows, messages, rewind, removal, the one-shot run (`runtime.agent.runOnce`) |
| `workspace` | One working directory per row, plus the file list a client needs for `@` mentions |
| `runtime.agent` | Wake, send, `pauseInboxOutput` / `resumeInboxOutput`, abort, kill, clear the inbox |
| `credential` | Every connection presents one; credentials are stored as SHA-256 digests and can be revoked |
| `notice` `form` `asset` `search` `handoff` | Notices with a lifetime, forms waiting to be answered, uploaded bytes, full-text search, handoff state |
| `config` `mcp` `agentDefinition` | The editable files on disk: endpoints, models, image models, presets, MCP entries, agent definitions |

## What it does not do

- It is not a database. One SQLite file, opened by one process on one machine; there is no server, no replication and no concurrent writer on the other side of a network. A deployment that needs several writers puts its own store behind its own service and keeps this one as the local owner.
- It is not a message queue. A pending inbox survives a restart, but it belongs to one session and one agent: no acknowledgements, no redelivery, no competing consumers. Work that several processes must consume belongs in a broker.
- It keeps no provider keys. An endpoint's `apiKey` sits in `<data root>/v2/config.json` and comes back through `config.get` like any other field; nothing encrypts, redacts, rotates or audits it. An installation that must keep keys away from clients points `baseUrl` at its own gateway.
- It is not the agent runtime. It does not install an agent, hold the register of who is alive, decide when a capability scope is disposed, judge whether a config is valid or merge MCP entries: that is `@ai-zen/agents-sdk`, and the host hands it the ports it needs.

## Command line

```console
$ npx -y @ai-zen/agents-host@alpha --help
usage: agents-host <command> [options]

commands:
  serve      run the host until it is told to stop
  send       deliver one message to a session of the host of this data root
  acp        speak ACP on stdio, through the host of this data root
  token      manage access tokens
  version    print the host version
  --help     print this message
```

`serve` is also what runs when no subcommand is given. `send` and `acp` never start a service: both read the discovery file of that data root and talk to the host that is already serving there — `send` delivers one message to a named session and prints a one-line receipt on stdout, `acp` speaks ACP on stdio. The `token` subcommands never start a service either: they open the database, do their work and close it.

| Option | Command | Meaning |
|---|---|---|
| `--port <n>` | `serve` | Listen on that port; `0` lets the system assign one |
| `--host <addr>` | `serve` | Listen on that address, overriding the one `--public` implies |
| `--public` | `serve` | Listen on all interfaces instead of the loopback address; no token file is written |
| `--session <id\|name>` | `send` | The session to deliver to: its id, or its name when exactly one session has it |
| `--priority <high\|low>` | `send` | Delivery priority; defaults to `high` |
| `--source <label>` | `send` | Where the message comes from; without it the message reads as the user's own |
| `--idempotency-key <key>` | `send` | Re-sending with the same key and the same body adds no second message |
| `--ai-zen-dir <dir>` | all except `version` / `--help` | Data root, written into `AI_ZEN_DIR` before anything reads it |

Everything after `--` on a `send` command line is the message body.

## Files under the data root

One directory per generation (`v2/` today; the number is the SDK's major version), plain names inside it — the previous generation writes the same names directly under the data root, and neither reads the other's files.

```text
<data root>/
└── v2/
    ├── ai-zen.db           the whole machine's database
    ├── config.json         user config: endpoints, models, presets, agent definitions
    ├── mcp.json            user-level MCP entries
    ├── agents/  sub-agents/  skills/  tools/  mcp-oauth/
    ├── assets/             uploaded bytes, created on the first upload
    ├── logs/host.log       created on the first log line
    ├── cli/                the client's own memory (connection, last session, preferences)
    └── run/
        ├── host.json       discovery file: who is serving on this machine
        ├── token           local credential delivery file
        └── next-version.json   upgrade pin: which version to launch next
```

The JSON files this generation writes to its own directory carry a `"version": 2` field — the data layout's generation, the same number as the directory name and the SDK's major version (not the product version; the discovery file's `version` is the host build).

`v2/run/host.json` is the only answer to "is a host running here, and where": pid, host, port, version, local, startedAt. On startup it is read first — if that pid is alive, this process binds nothing and reports the existing address.

`run/next-version.json` is the upgrade pin, and it is separate from the exit code because the two answer different questions: the pin says which version to launch next, the exit code `75` says this exit was for an upgrade. The host neither installs packages nor re-executes itself; it verifies that the requested version is obtainable, writes the pin and exits.

Failures that cross the wire are a `HostError` with one of eight codes — `not_found`, `invalid_params`, `conflict`, `busy`, `unsupported`, `config_invalid`, `not_available`, `unauthorized` — carried as `data.hostCode` beside the rendered message.

## Build and test

```bash
npm run build                                   # tsc (declarations) && rolldown
npm test                                        # tsc --noEmit, then the domain tests
npx vitest run --config vitest.e2e.config.ts    # a real host: real port, real disk, real WebSocket
```

The published package is two rolldown bundles, `dist/cli.js` (the `bin`) and `dist/index.js` (the library entry), with `openai`, `zod`, `@trpc/server`, `ws` and the `@ai-zen/*` packages compiled in and only Node builtins left external. `dependencies` is therefore empty, and that is the point: 1.2 MB unpacked, with no dependency tree for `npx` to resolve before the first line is printed. The version is injected at build time as `__HOST_VERSION__`.

## Documentation

- [Issues](https://github.com/ai-zen/agents/issues) — bug reports and feature requests

## License

MIT
