# Host

`agents-host` is the command this repository ships. It has two roles: `serve` is **the one that calls someone in** (makes sure the app of this data root is running, then exits), and `app` is **the background process that does the work** (it holds the database, the sessions, the port and the credentials). The other subcommands (`stop` / `send` / `acp` / `token`) are small tools on top of those two.

## Commands

```
usage: agents-host <command> [options]
```

| Subcommand | What it does |
|---|---|
| `serve` | Makes sure the app of this data root is running; if it already is, says so and exits 0 |
| `stop` | Shuts the app of this data root down (finds `app.lock` and `host.json`, then calls `host.shutdown` with the local token) |
| `send` | Delivers one message to a session, then prints `{ sessionId, messageId }` as one line of JSON |
| `acp` | Speaks ACP on this stdio (see [ACP](acp.md)) |
| `token create\|list\|revoke` | Mints, lists and revokes access tokens |
| `version` | Prints the host version |
| `app` | The app itself (internal subcommand, started by `serve` / `send` / `acp`; not listed in the usage) |
| `--help` | Prints the usage and exits 0 |

The first word is the subcommand; omit it, or start with `-`, and it is treated as `serve` (`agents-host --port 8791` is `serve --port 8791`). `--help` anywhere before `--` only prints the usage.

Exit codes: `0` success; `1` a failure after the run started; `2` the command line itself is wrong (the reason plus the whole usage go to stderr).

## Options of `serve`

| Option | Meaning |
|---|---|
| `--ai-zen-dir <path>` | Data root; defaults to `AI_ZEN_DIR`, then `~/.ai-zen` |
| `--port <number>` | Listen port, integer `0` to `65535`; `0` lets the system pick a free one; defaults to `8790` |
| `--host <address>` | Listen address; defaults to `127.0.0.1` |
| `--public` | Listen on every interface (`0.0.0.0`); plain WebSocket only, no TLS |
| `--launcher` | This machine has a launcher that reinstalls and restarts the host after an upgrade |
| `--relay <url>` | Dial this relay and register under the relay id; `wss://` (`ws://` only to loopback) |
| `--relay-id <id>` | The id to register under; defaults to `<data root>/v2/run/relay-id`, minted once |
| `--relay-key <key>` | Pre-shared relay key; defaults to reading `<data root>/v2/run/relay.key` |

`--public` together with `--host` is a usage error (both pick the listen address). `--relay-id` / `--relay-key` without `--relay` is a usage error too. `--port` takes integers only; a non-integer, an empty string or an out-of-range value is rejected as "not a port number".

`stop`, `acp` and `token` only accept `--ai-zen-dir`.

## Options of `send`

```
agents-host send --session <id|name> [--priority high|low] [--source <label>]
                 [--idempotency-key <key>] [--ai-zen-dir <path>] -- <message body>
```

| Option | Meaning |
|---|---|
| `--session <id\|name>` | Where to deliver: a session id, or a unique name |
| `--priority <high\|low>` | Delivery priority; defaults to `high` |
| `--source <label>` | Where the message comes from; without it the message reads as the user's own |
| `--idempotency-key <key>` | Re-sending with the same key and the same body adds no second message |
| words after `--` | The body, joined into one message by single spaces |

`--` has to be there, and something has to follow it. If the session does not exist, the name is shared, or no agent is running it, the reason goes to stderr and the exit code is 1.

## The `token` subcommand

| Usage | Output |
|---|---|
| `token create --note <note>` | `Credential: <uuid>`, `Note: …`, and the plaintext token with a note that it is shown once |
| `token list` | One line per credential: `<id>  valid` or `<id>  revoked (<ISO time>)`, plus the note when there is one |
| `token revoke <id>` | `Revoked <id>`; a second revoke adds `Already revoked at …`; an unknown id exits 1 |

`token create` does not need a running host: it opens the SQLite database of that data root and writes one credential row. Credentials live in the `credentials` table, only the SHA-256 of the token is kept, and revoking records a revoke time on that row; every call to the host passes a token gate, so a revoked one stops working at once.

## The background app and the discovery file

`serve` behaves like this:

1. Checks whether the pid in `<data root>/v2/run/app.lock` is still alive;
2. If it is, reads `url` and `pid` from `run/host.json`, prints `already serving at … : nothing to do` and exits 0;
3. Otherwise spawns a detached background process `node <this script> app --ai-zen-dir <data root> --port <port> …`, with stdin and stdout redirected to `<data root>/v2/logs/app.log`;
4. Waits for the background process to write `host.json` and for that pid to be alive (20 seconds; if the child exits early it fails at once and points at the log);
5. Prints `serving at ws://… (pid N, data root …)` and `logs: …/app.log`, then exits 0.

Besides `--port`, the flags handed to the background process are an explicit `--host` (or `--public`, which becomes `0.0.0.0`), `--launcher`, and the three relay options. When `send` or `acp` needs the app up, it starts it with `--port 0`.

`run/host.json` is the discovery file, five fields:

```json
{
  "pid": 41822,
  "url": "ws://127.0.0.1:8790",
  "version": "2.0.0-alpha.15",
  "dataRoot": "/home/you/.ai-zen",
  "startedAt": "2026-12-21T09:00:00.000Z"
}
```

`run/app.lock` is a small JSON too (`pid` and `startedAt`). The app takes it by writing a temporary file and hard-linking it to that name; if the link fails and the holder is alive, the app refuses to start and names that pid. A stale lock (the process is gone) is taken over by the next app. A clean shutdown removes `host.json`.

One line of the log (`<data root>/v2/logs/app.log`, written by `TrpcPlugin` once it is listening) carries the listen address, the version, the discovery file path, the log directory and the credential file path; warnings and failures follow at runtime.

## Listen address and exposure

- Default `--host 127.0.0.1`: loopback only, clients on this machine only. Before listening, the host writes the local token to `run/token` (mode `0600`); if there is no valid one it mints one with the note `local`.
- `--host <another address>` or `--public`: no local token file is written. To connect to it, mint one with `agents-host token create --note <device>` and hand the plaintext to that device. The log line reminds you of this.
- The host speaks plain WebSocket only and terminates no TLS. For anything beyond the local machine, use the relay or put a reverse proxy in front.

## The relay

The relay is a separate executable, `agents-relay` (package `@ai-zen/agents-relay`): a WebSocket pipe that does not parse what flows through it, joining a host's outbound connection with its clients.

That package is not published to npm yet, so there is no `npx agents-relay` to install. To run it today, build it from this repository and start it from there:

```console
$ pnpm --filter @ai-zen/agents-relay build
$ node packages/relay/dist/cli.js --port 8787 --key <a secret of at least 32 characters>
```

Once the package ships, `npx agents-relay` works as written.

| Option | Meaning |
|---|---|
| `--port <number>` | Listen port; `0` lets the system pick; defaults to `8787` |
| `--host <address>` | Listen address; defaults to `127.0.0.1` |
| `--public` | Listen on every interface; exclusive with `--host` |
| `--key <secret>` | The pre-shared key hosts must present, at least 32 characters |
| `--key-file <path>` | Read the key from a file instead |

The relay also speaks plain WebSocket and terminates no TLS: put it behind a reverse proxy and hand out `wss://` addresses. Health check: `GET /healthz` → 200.

On the host side, `--relay wss://relay.example.com` dials out. Details:

- `--relay` takes a base address only; a query string or fragment is a usage error. Plain `ws://` is accepted for loopback hosts only (`127.0.0.1`, `::1`, `localhost`).
- Without `--relay-id` the host reads `<data root>/v2/run/relay-id`; if the file is missing it mints a 12-byte random hex id and writes it (mode `0600`). An id is 1 to 64 characters of `A-Za-z0-9_-`.
- Without `--relay-key` the key comes from `<data root>/v2/run/relay.key`; giving both the option and leaving the file there fails with "both give a key, keep one"; giving neither fails for the missing key. A key is at least 32 characters.
- Once registered, remote clients connect to the `wss://…` address the relay hands out; after a drop the host dials again by itself.

## Upgrades and the version pin

An upgrade is something a client asks for; the host only carries it out:

1. The client calls `host.upgrade` with `{ version }`. The version must be an explicit three-part version (an optional prerelease or build suffix is fine); the host does not accept "latest" — choosing the version is the client's job.
2. The host checks availability: the installed version counts as available, anything else is looked up at `https://registry.npmjs.org/@ai-zen/agents-host/<version>`.
3. If available it writes `<data root>/v2/run/next-version.json` (`{ version, requestedAt }`), answers `{ version, restarting: true }`, and exits with code `75`.
4. On the next start, if the pinned version equals the installed version, the pin is cleared; a clean shutdown with no upgrade in progress clears the pin as well.

`--launcher` tells the host "this machine has a launcher". Starting with it makes `host.initialize` answer `launcher: true`, so the client knows something will reinstall and restart the process after an upgrade. Without the option, what happens after exit code 75 is up to whoever started the process.

Both `host.shutdown` and the upgrade exit go through the same lifetime port; an app started without that port (when you embed the SDK yourself) answers `lifecycle-missing` for both.

## The `run/` directory of the data root

| File | What it is |
|---|---|
| `host.json` | Discovery file: `pid` / `url` / `version` / `dataRoot` / `startedAt` |
| `app.lock` | The single-instance lock: `pid` / `startedAt` |
| `token` | The local token (only on loopback), `0600`, one line |
| `next-version.json` | The upgrade pin |
| `relay-id` / `relay.key` | Relay identity and key |

Other directories (database, settings, agent definitions, skills, tools, plugins, assets, memory, logs) are in [Getting started](getting-started.md) and [Settings](settings.md).
