---
title: agents-host command line reference
description: "Subcommands and options, exit codes, the start-up flow, the data root files and listen access control, upgrade and the version pin of agents-host"
locale: en
---

# agents-host command line reference

This page lists, subcommand by subcommand, the options, output, exit codes and verbatim error messages of `agents-host`, and the rules for the start-up flow, the data root files and upgrades. For everyday operation, see [Running the host](./guide/index.md), for sessions see [Sessions](./guide/sessions.md), for the relay side see the [`agents-relay` reference](../relay/reference.md), and for the SDK interfaces inside the host see the [`agents-sdk` reference](../sdk/reference.md).

## Commands and argument position

Command-line output (usage and errors) is English. Log lines and error objects are translated from Chinese source strings, so this page quotes the English text a host produces when it logs in English.

```
usage: agents-host <command> [options]
```

The first argument is the subcommand; when it is omitted or starts with `-` (for example `agents-host --port 8791`) it is treated as `serve`. A `--help` before `--` only prints the usage text and exits 0.

| Subcommand | Purpose | Options it accepts |
|---|---|---|
| `serve` | Makes sure the app of this data root is running, then exits | all `serve` options |
| `stop` | Shuts the app of this data root down | `--ai-zen-dir` |
| `send` | Delivers one message to a session | the `send` options |
| `acp` | Speaks ACP on the current stdio | `--ai-zen-dir` |
| `token create\|list\|revoke` | Manages access tokens | `--ai-zen-dir`, `--note` (`create` only) |
| `version` | Prints the host version (one line) | none (other arguments are ignored) |
| `app` | The app itself, started in the background by `serve` / `send` / `acp` / a launcher; not listed in the usage text | same as `serve` |

## `serve` options

| Option | Default | Notes |
|---|---|---|
| `--ai-zen-dir <path>` | `AI_ZEN_DIR`, otherwise `~/.ai-zen` | Data root |
| `--port <number>` | `8790` | Listen port, an integer from 0 to 65535; `0` lets the system pick a free port |
| `--host <address>` | `127.0.0.1` | Listen address |
| `--public` | none | Listens on every interface (`0.0.0.0`); plain WebSocket only, no TLS; mutually exclusive with `--host` |
| `--launcher` | none | Declares that a launcher exists on this machine; after an upgrade the launcher reinstalls and restarts the host |
| `--relay <url>` | none | Dials this relay and registers the host; `wss://` only, plain `ws://` only for a loopback host |
| `--relay-id <id>` | `<data root>/v2/run/relay-id` | Relay id; minted and written when the file is absent |
| `--relay-key <key>` | `<data root>/v2/run/relay.key` | The pre-shared key agreed with the relay, at least 32 characters |

On success the exit code is 0 and one of the following two lines is written to stderr:

```text
serving at ws://127.0.0.1:8790 (pid 41822, data root /home/you/.ai-zen)
logs: /home/you/.ai-zen/v2/logs/app.log
```

```text
already serving at ws://127.0.0.1:8790 (pid 41822, data root: /home/you/.ai-zen): nothing to do
```

Usage errors (exit code 2, followed by the full usage text):

| Condition | Output |
|---|---|
| `--port` has no value | `Cannot read --port: no number follows` |
| `--port` is not an integer, is empty or out of range | `Cannot read --port: "<value>" is not a port number` |
| `--host` has no value / is empty | `Cannot read --host: no address follows` / `Cannot read --host: the address is empty` |
| `--public` and `--host` are both given | `Cannot read command line: --public already picks the listen address, do not give --host as well` |
| `--relay` has no value / is empty | `Cannot read --relay: no address follows` / `Cannot read --relay: the address is empty` |
| `--relay-id` / `--relay-key` without `--relay` | `Cannot read command line: --relay-id needs --relay` / `Cannot read command line: --relay-key needs --relay` |
| `--ai-zen-dir` has no value | `Cannot read --ai-zen-dir: no path follows` |
| Unknown option | `Cannot read command line: unknown option "<flag>"` |
| Unknown subcommand | `Cannot read command line: unknown command "<command>"` |

The validation rules and the verbatim messages for `--relay`, `--relay-id` and `--relay-key` are on the [`agents-relay` reference](../relay/reference.md).

## `send` options

```bash
agents-host send --session <id|name> [--priority high|low] [--source <label>] \
                 [--idempotency-key <key>] [--ai-zen-dir <path>] -- <message body>
```

| Option | Default | Notes |
|---|---|---|
| `--session <id\|name>` | required | The target session: its id, or a session whose name matches exactly once |
| `--priority <high\|low>` | `high` | Delivery priority |
| `--source <label>` | none | Where the message comes from; without it the message reads as the user's own |
| `--idempotency-key <key>` | none | Re-sending the same body under the same key adds no second message |
| `--ai-zen-dir <path>` | same as `serve` | Data root |
| the arguments after `--` | — | The message body, joined into one message by single spaces |

Output and failure: on success one JSON line `{"session_id":"…","message_id":"…"}` goes to stdout and the exit code is 0; on failure the reason goes to stderr and the exit code is 1. A missing `--` or an empty body after it is a usage error (exit code 2): `Cannot read command line: the message body goes after "--"` and `Cannot read command line: nothing follows "--", so there is no message body`; without `--session` the message is `Cannot run send: --session names the session to deliver to`. Runtime failures:

| Situation | Output |
|---|---|
| The discovery file cannot be read | `Cannot read the discovery file <path>: <reason>` |
| There is no discovery file | `Cannot reach a host: no discovery file at <path>` |
| The process is gone | `Cannot reach the host at <url>: process <pid> is not running (<path>)` |
| There is no local token | `Cannot present a host token: "<path>" holds none` |
| The connection fails | `Cannot connect to the host at <url>: <reason>` |
| The session list cannot be read | `Cannot read the sessions of the host at <url>: <reason>` |
| The session is not found | `Cannot find the session "<input>": the host at <url> has no session with that id or name` |
| The name is not unique | `Cannot tell which session "<input>" is meant: <N> sessions share that name (<id list>)` |
| The session has no running agent | `Cannot deliver to session "<id>": no agent is running it, wake it first` |
| The input gate is closed (`input-paused`) | `Cannot deliver to session "<id>": the input gate is closed, it does not take new messages` |

## `acp` and `token`

`acp` needs the app to be started with `--port 0` and then forwards ACP frames line by line on stdio: every line of stdin (empty lines are skipped) is sent with `acp.frame`, and the frames of the `acp.attach` subscription are written to stdout one per line. On failure the following text goes to stderr with exit code 1: `Cannot present an app token: "<path>" holds none`, `Cannot connect to the app at <url>: <reason>`, `Cannot speak ACP on the app at <url>: <reason>`.

The subcommands of `token`:

| Usage | Output |
|---|---|
| `token create --note <note>` | `Credential: <uuid>`, then (when the note is not empty) `Note: <note>`, a blank line and the plaintext token, followed by the two lines `This token is shown only once; the store keeps only its SHA-256 digest` and `Hand it to the device that connects, as the token that device presents` |
| `token list` | One line per credential, `<id>  <status>`, where the status is `valid` or `revoked (<ISO time>)`; a non-empty note is appended at the end of the line; with no credentials the output is `No credentials yet. Create one with "agents-host token create --note <note>"` |
| `token revoke <id>` | `Revoked <id>`; when it was already revoked, `Already revoked at <ISO time>` is appended; an id the store does not have writes `Cannot revoke a credential the store does not have: "<id>"` to stderr with exit code 1 |

`token` opens the SQLite database of that data root directly to write the credential and does not need the host to be running, while the `credentials.create` / `credentials.list` / `credentials.revoke` routes do the same against a running host (see [Credentials](../sdk/plugins/credentials.md)); the store keeps only the SHA-256 digest of the token. Usage errors (exit code 2) include `Cannot run token: expected one of "create", "list" or "revoke"`, `Cannot run token: the subcommand comes first, and "<flag>" is an option`, `Cannot run token: unknown subcommand "<name>"`, `Cannot read command line: --note is not an option of "token <sub>"`, `Cannot read --note: no text follows`, `Cannot run token revoke: missing the credential id` and `Cannot read command line: unexpected argument "<word>"`.

## Exit codes

| Exit code | Meaning |
|---|---|
| `0` | Success (including "already running, nothing to do" and "no app to stop") |
| `1` | Runtime failure: the target session does not exist, no agent is running, a token is refused, the discovery file cannot be read and so on; stderr carries the reason, and a rethrown exception carries its stack |
| `2` | Command-line usage error: stderr carries the message and the full usage text |
| `75` | Upgrade exit: the host exits for the version in `run/next-version.json` and waits for a launcher to reinstall and restart it (`UPGRADE_EXIT_CODE`) |

## Start-up flow

The division of work between `serve` and `app`: `serve` makes sure the app of this data root is running and then exits; `app` is the background process that holds the database, sessions, ports and credentials. `serve`, `send` and `acp` all go through the SDK's `ensureHost`, which supplies these sentences:

1. Read `<data root>/v2/run/host.json`; when its `pid` is alive the command ends with `already serving at … : nothing to do` and exit code 0;
2. Otherwise read the `pid` in `<data root>/v2/run/app.lock`; when that process is alive (another process is starting the app) wait up to 20 seconds for the discovery file, then as above; on timeout it fails with `Cannot reach the app held by pid <pid>: no discovery file at "<host.json>" after 20000ms (see the log: <log path>)`;
3. When neither is the case, start a detached background process with `node <script> app --ai-zen-dir <data root> <flags>` (`detached: true`), with its standard streams redirected to `<data root>/v2/logs/app.log`; `serve` forwards `--port`, an explicit `--host` (`--public` becomes `0.0.0.0`), `--launcher` and the relay arguments, while `send` and `acp` always use `--port 0`; when a version pin exists in `run/next-version.json` it launches `npx -y @ai-zen/agents-host@<pinned version>` instead;
4. Poll `run/host.json` until it appears and its `pid` is alive, for at most 20 seconds; when the child exits early the failure is `Cannot start the host: the host under the data root "<data root>" exited (exit code <code>) before writing "<host.json>"; its output is in "<log path>"`, and on timeout `Cannot start the host: the host under the data root "<data root>" did not write "<host.json>" within 20000ms; its output is in "<log path>"`;
5. `serve` writes `serving at <url> (pid <pid>, data root <data root>)` and `logs: <log path>` to stderr and exits 0.

`stop` never starts an app: it uses the same readiness check (the discovery file's process is alive, or the `app.lock` holder is starting); when no app is ready it prints `no app is running on this data root (<data root>): nothing to stop` and exits 0; when `run/token` is empty it prints `Cannot present an app token: "<path>" holds none` and exits 1; otherwise it connects with the local token, calls `host.shutdown` and prints `stopped the app at <url> (pid <pid>)`.

## Data root layout

Everything this version writes lives under `<data root>/v2/` (the `App` side fields are in the `Paths` table of the [`agents-sdk` reference](../sdk/reference.md)):

| Path | Content |
|---|---|
| `ai-zen.db` | The SQLite database: workspaces, sessions, messages, assets, notices, credentials |
| `models.json` | The model catalog (endpoints, text models, image models; JSONC, mode `0600`) |
| `settings.json` | User-level settings (JSONC) |
| `mcp.json` | The user-level MCP server configuration |
| `agents/<id>.json` | Agent definitions; the file name is the id |
| `plugins/`, `plugins.json` | The user plugin directory and their enabled state |
| `assets/` | Asset bytes, stored by content digest |
| `memory/memory.md` | Memory shared across sessions |
| `logs/app.log` | The log of the background app (written when `serve` / `send` / `acp` or a client's `ensureHost` starts it) |
| `run/` | The run files listed below |

| File under `run/` | Content |
|---|---|
| `host.json` | The discovery file: `pid`, `url`, `version`, `dataRoot`, `started_at`; removed when the app stops normally |
| `app.lock` | The single-instance lock: `pid`, `started_at`; taken over by the next app when the holder is gone |
| `token` | The local token, mode `0600`, one line; written only for a loopback listener |
| `next-version.json` | The upgrade pin: `version`, `requestedAt` |
| `relay-id`, `relay.key` | The relay id and key, mode `0600` |

An example of `run/host.json`:

```json
{
  "pid": 41822,
  "url": "ws://127.0.0.1:8790",
  "version": "2.0.0-alpha.23",
  "dataRoot": "/home/you/.ai-zen",
  "started_at": "2026-12-21T09:00:00.000Z"
}
```

## Listen address and access control

| Listen address | Local token | Client token |
|---|---|---|
| `--host 127.0.0.1` (default) | Written to `run/token` before listening (`ensureLocalToken`, note `local`, mode `0600`) | Read from `run/token` and presented automatically by the local commands (`stop`, `send`, `acp`) |
| Any other `--host` or `--public` | Not written | Create one with `agents-host token create --note <text>` and hand the plaintext token to the device that connects |

The priority of the token: the local token is written to disk before the port is bound, so a failed write fails at once and the port is never taken first. Every `hostProcedure` checks the `token` connection parameter; a missing token, one that does not belong to this host or a revoked one answers `unauthorized` (text `invalid host access token`). The host serves plain WebSocket only and no TLS; for access across networks use the [relay](../relay/reference.md) or put a reverse proxy in front of the host, and enabling `--public` directly is not a recommended deployment.

## Upgrade and the version pin

`upgrades.upgrade` (provided by `UpgradesPlugin`, input `{ version }`) works by these rules:

1. `version` must match `^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$`, otherwise `HostError("version-invalid")` is returned with the text `"{version}" is not a valid concrete version: the client chooses versions, and the host accepts explicit version numbers only`;
2. A version equal to the installed one counts as available; otherwise it is checked with `GET https://registry.npmjs.org/@ai-zen/agents-host/<version>`, and a non-2xx answer or a failed request returns `HostError("version-not-available")` with the text `Cannot upgrade to "{version}": the registry has no such version, and neither does the disk`; a failed registry request additionally logs the warning `Cannot reach the registry for "{url}": {why}`;
3. When the version is available the host writes `run/next-version.json` (`{ version, requestedAt }`), returns `{ version, restarting: true }` and then exits through the lifecycle port with code `75`.

The lifecycle of the pin: `UpgradesPlugin` reads the pin file in `install` and removes it when the pinned version equals the installed one; a normal stop (`uninstall`) that is not an upgrade removes the pin as well. On the next start, if the pinned version still differs from the installed one, a launcher or `ensureHost` starts that version with `npx -y @ai-zen/agents-host@<pinned version>`.

`--launcher` tells the client that a launcher exists on this machine: started with the option, the `launcher` field of the `host.initialize` answer is `true`, and the client uses that to know that a launcher reinstalls and restarts the host after the upgrade exit; without the option, whoever receives exit code 75 is responsible for starting the process again. `ensureHost` itself also restarts the child once when it exits with 75.

The lifecycle port: `host.shutdown` and the upgrade exit both depend on the `requestShutdown` / `requestExit` handlers passed at start-up. When the SDK is embedded without them, `host.shutdown` returns `HostError("lifecycle-missing")` with the text `This host does not support "host.shutdown": it was started without a lifecycle port, so the process cannot be stopped or upgraded`; that error code concerns `host.shutdown` only, and no other error code changes because the lifecycle port is missing.
