# Runtime environment

This page covers the host options, the data root layout and access control.

## `serve` options

| Option | Description |
|---|---|
| `--ai-zen-dir <path>` | Data root; defaults to `AI_ZEN_DIR`, then `~/.ai-zen` |
| `--port <number>` | Listen port, an integer from `0` to `65535`; `0` lets the system pick a free port; default `8790` |
| `--host <address>` | Listen address; default `127.0.0.1` |
| `--public` | Listen on every interface (`0.0.0.0`); plain WebSocket only, no TLS |
| `--launcher` | Declares that a launcher exists on this machine: after an upgrade it reinstalls and restarts the host |
| `--relay <url>` | Dials this relay and registers the host; `wss://` only (`ws://` only to loopback) |
| `--relay-id <id>` | Id used on the relay; defaults to `<data root>/v2/run/relay-id`, generated when absent |
| `--relay-key <key>` | Pre-shared key; defaults to `<data root>/v2/run/relay.key` |

Command-line output of the host (usage and error messages) is in English. `--public` already picks the listen address: a `--host` given after it is a usage error (`Cannot read command line: --public already picks the listen address, do not give --host as well`). `--relay-id` or `--relay-key` without `--relay` are usage errors as well (`Cannot read command line: --relay-id needs --relay`, and the same for `--relay-key`). `--port` accepts integers only; a non-integer, empty string or out-of-range value produces `Cannot read --port: "<value>" is not a port number`.

`stop`, `acp` and `token` accept `--ai-zen-dir` only.

## `send` options

```
agents-host send --session <id|name> [--priority high|low] [--source <label>]
                 [--idempotency-key <key>] [--ai-zen-dir <path>] -- <message body>
```

| Option | Description |
|---|---|
| `--session <id\|name>` | Target session: its id, or its name when unique |
| `--priority <high\|low>` | Delivery priority; default `high` |
| `--source <label>` | Message source; without it the message reads as the user's own |
| `--idempotency-key <key>` | Repeated deliveries with the same key and body add no second message |
| Arguments after `--` | The message body, joined into one message with single spaces |

`--` must be present and must be followed by content. When the target session does not exist, the name is ambiguous, or no agent is running, the command writes the reason to stderr and exits 1.

## `token` subcommands

| Usage | Output |
|---|---|
| `token create --note <note>` | `Credential: <uuid>`, `Note: …` (when a note is given) and the plaintext token, followed by two lines: `This token is shown only once; the store keeps only its SHA-256 digest` and `Hand it to the device that connects, as the token that device presents`. The token appears in this output only |
| `token list` | One line per credential, `<id>  valid` or `<id>  revoked (<ISO time>)`, with the note appended on the same line when one is present; with no credential at all it prints `No credentials yet. Create one with "agents-host token create --note <note>"` |
| `token revoke <id>` | `Revoked <id>`; revoking an already revoked token adds `Already revoked at …`; an unknown id writes `Cannot revoke a credential the store does not have: "<id>"` to stderr and exits 1 |

`token create` does not need the host to run: it opens this data root's SQLite database and writes a credential row. Credentials are stored in the `credentials` table and only the SHA-256 digest is kept; revoking records a revocation time. Every host call checks the token, so a revoked token stops working immediately.

## Start-up sequence

`serve` proceeds as follows:

1. Checks whether the process recorded in `<data root>/v2/run/app.lock` is alive;
2. If it is, reads `url` and `pid` from `run/host.json`, prints `already serving at … : nothing to do` and exits 0;
3. If not, starts a detached background process with `node <script> app --ai-zen-dir <data root> --port <port> …`, redirecting its standard streams to `<data root>/v2/logs/app.log`;
4. Waits until the background process has written `host.json` and is alive (up to 20 seconds; an early exit is reported immediately together with the log path);
5. Prints `serving at ws://… (pid N, data root …)` and `logs: …/app.log`, then exits 0.

The background process receives `--port`, plus any `--host` you gave explicitly (or `0.0.0.0` when `--public` was used), `--launcher` and the relay options. `send` and `acp` always start the app with `--port 0`.

## Data root layout

Everything this version writes lives under `<data root>/v2/`:

| Path | Description |
|---|---|
| `ai-zen.db` | SQLite database: workspaces, sessions, messages, assets, notices, credentials, model catalog |
| `settings.json` | User-level settings (JSONC) |
| `mcp.json` | User-level MCP server configuration |
| `agents/<id>.json` | Agent definitions; the file name is the id |
| `skills/`, `tools/` | User-level skills and user tools |
| `plugins/`, `plugins.json` | User plugin directories and enabled state (discovered and loaded by the optional `UserPluginsPlugin`) |
| `assets/` | Asset bytes, one file per content digest |
| `memory/memory.md` | Memory shared across sessions |
| `logs/app.log` | Log of the background app |
| `run/` | Runtime files (see below) |

Contents of `run/`:

| File | Content |
|---|---|
| `host.json` | Discovery file: `pid` / `url` / `version` / `dataRoot` / `startedAt` |
| `app.lock` | Single-instance lock: `pid` / `startedAt` |
| `token` | Local token (written for loopback listeners only), mode `0600`, one line |
| `next-version.json` | Upgrade version pin (see [Upgrade](upgrade.md)) |
| `relay-id` / `relay.key` | Relay identity and key (see [Relay](relay.md)) |

Example `run/host.json`:

```json
{
  "pid": 41822,
  "url": "ws://127.0.0.1:8790",
  "version": "2.0.0-alpha.16",
  "dataRoot": "/home/you/.ai-zen",
  "startedAt": "2026-12-21T09:00:00.000Z"
}
```

One data root holds one app at a time. When the holder of `app.lock` is gone, the next app takes the stale lock over. A normal shutdown removes `host.json`. The first start writes the factory agent definition `agents/default.json` and the user-level `mcp.json` (with `socket-pty` and `chrome-devtools`). The factory model catalog is always merged from code; the database only holds rows you changed or added.

The first line in `<data root>/v2/logs/app.log` is written by `TrpcPlugin` once listening; it names the listen address, version, discovery file path, log directory and token file path. Runtime warnings and failures follow.

## Listen address and access control

- Default `--host 127.0.0.1`: loopback only, so clients can only connect from this machine. Before listening, the host writes the local token to `run/token` (mode `0600`); when no token exists one is created with note `local`.
- Any other `--host` address or `--public`: no local token file is written. To connect, create a token with `agents-host token create --note <device>` and hand the plaintext token to that device. The log carries a reminder as well.
- The host serves plain WebSocket and no TLS. For cross-network access, use the [relay](relay.md) or put a reverse proxy in front of the host; enabling `--public` directly is not recommended.
