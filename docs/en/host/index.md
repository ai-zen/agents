# Host

`agents-host` is the command-line program this repository provides for deploying and operating an agent host. The following commands cover everyday use:

| Task | Command | Details |
|---|---|---|
| Start a host (a running one is not started twice) | `agents-host serve --port 8790` | [Runtime environment](runtime.md) |
| Stop the host | `agents-host stop` | [Runtime environment](runtime.md) |
| Send a message to a session | `agents-host send --session <id-or-name> -- "message"` | [Runtime environment](runtime.md) |
| Manage access tokens | `agents-host token create / list / revoke` | [Runtime environment](runtime.md) |
| Expose the host to remote clients | `agents-host serve --relay wss://…` | [Relay](relay.md) |
| Upgrade the host | Initiated by a client, e.g. `/upgrade` | [Upgrade](upgrade.md) |

If this is your first time, start with [Getting started](../getting-started.md).

## Roles and subcommands

`agents-host` has two roles: `serve` starts the host (makes sure the app of this data root is running, then exits), and `app` is the background process that actually serves (holding the database, sessions, ports and credentials). The other subcommands build on these two.

```
usage: agents-host <command> [options]
```

| Subcommand | Purpose |
|---|---|
| `serve` | Makes sure the app of this data root is running; when it is, prints a notice and exits 0 |
| `stop` | Shuts the app of this data root down (checks `app.lock` and `host.json`, then calls `host.shutdown` with the local token) |
| `send` | Delivers one message to a session and prints one JSON line: `{ sessionId, messageId }` |
| `acp` | Speaks ACP on the current stdio (see [ACP](../acp.md)) |
| `token create\|list\|revoke` | Creates, lists and revokes access tokens |
| `version` | Prints the host version |
| `app` | The app itself (internal subcommand started by `serve` / `send` / `acp`; not listed in the usage text) |
| `--help` | Prints the usage text and exits 0 |

The first argument is the subcommand; when it is omitted or starts with `-`, `serve` is assumed (for example, `agents-host --port 8791` equals `serve --port 8791`). `--help` before `--` only prints the usage text.

## Exit codes

| Exit code | Meaning |
|---|---|
| `0` | Success |
| `1` | A runtime failure (for example, the target session does not exist or no agent is running) |
| `2` | Command-line usage error; stderr receives the reason and the full usage text |
