# @ai-zen/agents-client

The connection layer between a terminal or desktop client and [`@ai-zen/agents-host`](https://github.com/ai-zen/agents/blob/main/packages/host/README.md): one facade that finds or starts a host, holds a tRPC-over-WebSocket connection to it, remembers the last connection and reconnects. This package is `private: true` and has no registry release; the CLI and the desktop app each bundle it into their own build.

## How it is used

Inside this repository it is consumed as a workspace link, so nothing is installed from a registry:

```json
"@ai-zen/agents-client": "link:../agents/packages/client"
```

Building it produces `dist/` with declarations, which is what the two consumers compile against:

```bash
pnpm build-client      # in the agents workspace root: pnpm --filter @ai-zen/agents-client build
```

## Minimal example

```ts
import { ensureHost } from "@ai-zen/agents-client";

const { client, target, started } = await ensureHost({
  dataRoot: "/home/you/.ai-zen",
  launchLog: "/home/you/.ai-zen/logs/cli/host-launch.log",
  versionRange: "^0.2.0-alpha.11",
});

console.log(started, target); // false { host: '127.0.0.1', port: 8790 }

const workspaces = await client.api.workspace.list.query();
const unsubscribe = client.subscribe((event) => console.log(event.type));

unsubscribe();
await client.close();
```

With no host running on this machine, the same call starts one first and reports `started: true`; the next call after that finds it through the discovery file and reports `false`. The child process writes nothing to the terminal: `npx`'s own output goes to `launchLog`, which is rewritten on every start and is where a failed launch is explained.

`ensureHost` resolves the target in this order: an explicit address from `settings` (mode `remote`), then `run/host.json` in the data root together with `run/token`, then starting a host. Starting means the caller's own entry point when `hostEntry` is given (the desktop app ships the host inside its build), otherwise `npx -y @ai-zen/agents-host@<version range> serve`; the address is then polled until the host listens. `run/next-version.json`, when it names a version, is started instead of the newest matching the range.

The result says what happened: `client` (connected and probed), `target` (the structured address — build display strings from it rather than from the input), `started` (whether this client started the host), `explicit` (whether an explicit address was used; on that path `started` is always false), and `dataRoot`.

## What the facade holds

| What it is | Where it comes from |
|---|---|
| A connection that has been probed: `api`, `subscribe`, `reconnect`, `close` | `connect` in [`client.ts`](https://github.com/ai-zen/agents/blob/main/packages/client/src/client.ts) |
| "Use one if it is there, start one if it is not" | `ensureHost` in [`connection.ts`](https://github.com/ai-zen/agents/blob/main/packages/client/src/connection.ts) |
| Which host was used last, and in which language | [`settings.ts`](https://github.com/ai-zen/agents/blob/main/packages/client/src/settings.ts) |
| How many reconnect attempts, and how long to wait | [`reconnect.ts`](https://github.com/ai-zen/agents/blob/main/packages/client/src/reconnect.ts) |
| Upload images, fetch their bytes back by id | [`asset.ts`](https://github.com/ai-zen/agents/blob/main/packages/client/src/asset.ts) |

`connect` returns only after one call has succeeded, not when the socket opens: a host rejects a connection by sending one error frame and closing it, so an open socket proves nothing.

Settings are one file per client, `<data root>/cli/connection.json` and `<data root>/desktop/connection.json`, because the two clients may sit on different machines, or on one machine connected to different hosts. The file carries a credential, so it is written with mode `0600` through a `.tmp` file and a `rename`. `readSettings` returns `null` when there is nothing usable — absent file, broken JSON, invalid fields — and does not fall back to `{ mode: "local" }`, which would make a first launch start a host instead of showing the connect screen.

`reconnectUntilConnected` uses `DEFAULT_RECONNECT_POLICY`: unlimited attempts, 250 ms before the first retry, doubling after each failure, capped at 10 s so that a host that came back is noticed.

## The wire contract is not restated here

The type of `api` is `TRPCClient<AppRouter>`, and `AppRouter` is re-exported from `@ai-zen/agents-host` as a type only, so `client.api.session.open.query({ sessionId })` type-checks against the host and its procedures are documented there. Not a byte of that package is imported at runtime: its entry point would pull the whole host — the app root, the SQLite worker, the SDK assembly — into whatever bundles this package.

`HostTarget` and the address helpers (`parseAddress`, `normalizeAddress`, `webSocketUrl`, `addressLabel`, `isLoopbackHost`) exist so that validation lives in one place. Accepted forms include `ws://`, `wss://` and a bare `host:port`, which is treated as `ws://`.

## What it does not do

- It does not define the contract. There is no procedure list, no event list and no shape of its own here; a change to what a session is lives in the host. Read the [host README](https://github.com/ai-zen/agents/blob/main/packages/host/README.md) or [`src/modules/api/`](https://github.com/ai-zen/agents/tree/main/packages/host/src/modules/api) instead of looking for a second copy.
- It does not decide what to do after a disconnect. `reconnect()` only re-establishes the connection; which subscription to renew and which call to replay is the caller's policy, because only the caller knows what the screen was doing.
- It does not mint credentials. It reads the local token at `run/token` or takes an explicit one from settings; minting is `agents-host token create` on the host.
- It does not render anything and keeps no interface state. Drafts, the current screen and key handling belong to the client application; this package returns data and callbacks.

## Documentation

- [`@ai-zen/agents-host`](https://github.com/ai-zen/agents/blob/main/packages/host/README.md) — the service this package connects to, its procedures and its event stream
- [`@ai-zen/agents-sdk`](https://github.com/ai-zen/agents/blob/main/packages/sdk/README.md) — the runtime behind the host
- [`@ai-zen/cli`](https://github.com/ai-zen/cli/blob/main/README.md) — the terminal client built on this package
- [Issues](https://github.com/ai-zen/agents/issues) — bug reports and feature requests

## License

MIT
