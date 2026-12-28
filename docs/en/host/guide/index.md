---
title: Running the host
description: "Day-to-day operations of agents-host: starting and stopping, the data root, the listen address and access tokens, upgrading and joining a relay"
locale: en
---

# Running the host

This page gives the everyday operations of `agents-host`: starting and stopping, how the data root is decided and which paths it holds, the listen address and access tokens, upgrading, and joining a relay. For the full list of subcommand options, the exact output and the exit codes see the [agents-host reference](../reference.md); creating and using sessions is covered in [Sessions](./sessions.md).

## Starting and stopping

```console
$ npx -y @ai-zen/agents-host@alpha serve --port 8790
serving at ws://127.0.0.1:8790 (pid 41822, data root /home/you/.ai-zen)
logs: /home/you/.ai-zen/v2/logs/app.log
```

`serve` does one thing: it makes sure the background app of this data root is running, and then exits with code 0. The process it starts (the internal subcommand `agents-host app`) is what actually serves, with its standard output redirected to `logs/app.log`. Running the command again is safe; when the app is already running it prints `already serving at ws://127.0.0.1:8790 (pid 41822, data root: /home/you/.ai-zen): nothing to do`.

| Task | Command | Result |
|---|---|---|
| Start the host | `agents-host serve --port 8790` | When it is already running, a notice is printed and the command ends normally |
| See the state | The output of `agents-host serve`, or `<data root>/v2/run/host.json` | That file gives `pid`, `url`, `version`, `dataRoot` and `started_at` |
| Read the log | `<data root>/v2/logs/app.log` | Its first lines name the listen address, version, discovery file, log directory and token file |
| Stop the host | `agents-host stop` | Calls `host.shutdown` with the local token; with no app running it prints `no app is running on this data root (<data root>): nothing to stop` |
| Check the version | `agents-host version` | Prints one line with the version |

The first argument is the subcommand; when it is omitted or starts with `-`, `serve` is assumed (`agents-host --port 8791` equals `serve --port 8791`). `--help` prints the full usage. Exit code `0` means success, `1` a runtime failure (the reason goes to stderr), `2` a command-line usage error and `75` an upgrade exit.

## The data root

The data root is taken from `--ai-zen-dir <path>`, then the environment variable `AI_ZEN_DIR`, then `~/.ai-zen`. One data root runs one app at a time; the lock file is `<data root>/v2/run/app.lock`.

Everything this version writes lives under `<data root>/v2/`. The paths you are most likely to need:

| Path | Content |
|---|---|
| `ai-zen.db` | SQLite database: workspaces, sessions, messages, assets, notices, credentials |
| `models.json` | Model catalog (endpoints, text models, image models; JSONC, mode `0600`) |
| `settings.json` | User-level settings (JSONC) |
| `mcp.json` | User-level MCP server configuration |
| `agents/<id>.json` | Agent definitions; the file name is the id |
| `skills/`, `tools/` | User-level skills and user tools |
| `plugins/`, `plugins.json` | User plugin directory and enabled state |
| `memory/memory.md` | Memory shared across sessions |
| `logs/app.log` | Log of the background app |
| `run/` | Runtime files: `host.json`, `app.lock`, `token`, `next-version.json`, `relay-id`, `relay.key` |

The complete list and the fields of each file are in the [agents-host reference](../reference.md).

## Listen address and access tokens

The host listens on `127.0.0.1:8790` by default, so only this machine can connect. In that case the host writes the local token to `<data root>/v2/run/token` (mode `0600`) before it starts listening, and `stop`, `send`, `acp` and the local clients read that file on their own — there is nothing to type in by hand. When the token is absent or no longer valid, a new credential with the note `local` is created.

With another `--host` address or with `--public`, no local token file is written, so a token has to be created for each device:

```console
$ agents-host token create --note laptop
Credential: <uuid>
Note: laptop

<plaintext token>

This token is shown only once; the store keeps only its SHA-256 digest
Hand it to the device that connects, as the token that device presents
```

The plaintext appears in this output only; the database keeps the SHA-256 digest alone. Give that token to the client, or to the `token` argument of `connectHost`. `token list` shows credentials and their state (`valid` or `revoked (<time>)`), and `token revoke <id>` revokes one with immediate effect. The `token` subcommands open the database directly and do not require a running host.

The host serves plain WebSocket and no TLS. For access across networks, use the relay or put a reverse proxy in front of the host; enabling `--public` directly is not a recommended deployment.

## Upgrading

An upgrade is initiated by a client and carried out by the host. In the terminal client, `/upgrade` lets you pick a concrete version and calls `upgrades.upgrade`; the host checks that version (equal to the installed version counts as available, otherwise the npm registry is queried) and, when it is available, writes `<data root>/v2/run/next-version.json` and exits with code `75`, waiting to be reinstalled and started again. Sessions and history live in the database and survive the restart, but a request in flight is interrupted. The host accepts full three-part version numbers only, not choices such as "latest".

`--launcher` declares that a launcher exists on this machine:

```bash
agents-host serve --launcher
```

With that option, `host.initialize` replies with `launcher: true`, which is how a client knows the launcher will reinstall and restart the host after an upgrade exit; without it, whatever observes exit code `75` is responsible for starting the host again. The rules behind the decision and the error messages are in the [agents-host reference](../reference.md).

## Joining a relay

When the host sits behind NAT or a firewall and clients cannot reach it, have the host open an outbound connection to a relay:

1. Run the relay on a machine the clients can reach, with a key of at least 32 characters. `@ai-zen/agents-relay` is not published to npm yet, so build it from this repository first:
   ```bash
   pnpm --filter @ai-zen/agents-relay build
   node packages/relay/dist/cli.js --port 8787 --key <key>
   ```
2. Start the host with `--relay`. The key is either given with `--relay-key` or written to `<data root>/v2/run/relay.key`; the relay id is read from `run/relay-id` and generated when the file does not exist:
   ```bash
   mkdir -p ~/.ai-zen/v2/run
   printf '%s' "<key>" > ~/.ai-zen/v2/run/relay.key
   chmod 600 ~/.ai-zen/v2/run/relay.key
   agents-host serve --relay wss://relay.example.com
   ```
3. Point the client at the address the relay gives out (of the form `wss://relay.example.com/h/<relay id>`). The token is still checked by the host, and the host reconnects on its own after a drop.

`--relay` accepts `wss://` only (plain `ws://` only for a loopback relay), and it accepts a base address only — a query string or a fragment is a usage error. The relay itself does not terminate TLS, so it belongs behind a reverse proxy. For the relay's options, protocol and error messages see the [agents-relay reference](../../relay/reference.md); for the deployment details see the [agents-relay guide](../../relay/guide.md).

## Where to go next

| You want to | Read |
|---|---|
| Create sessions, deliver messages, manage context and handoff | [Sessions](./sessions.md) |
| Add tools, skills and MCP servers, or restrict what an agent may use | [Capabilities and permissions](./capabilities.md) |
| Change settings, agent definitions or the model catalog | [Settings, agent definitions and the model catalog](./settings.md) |
| Connect the host to an editor | [Editor integration (ACP)](./acp.md) |
| Assemble the same host in your own program | [agents-sdk guide](../../sdk/guide.md) |
