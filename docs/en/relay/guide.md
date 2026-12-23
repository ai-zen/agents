---
title: agents-relay guide
description: "When a relay is needed, deploying agents-relay, connecting a host with --relay, how clients connect, and notes on TLS and reverse proxies"
locale: en
---

# agents-relay guide

This page explains when a relay is needed, how to run it, how to connect a host to it and how clients connect through it. For the relay's command-line options, protocol paths, handshake messages and error messages see the [agents-relay reference](./reference.md); for the options and exit codes on the host side see the [agents-host reference](../host/reference.md).

## When a relay is needed

By default the host listens on a loopback address only, so a client on the same machine connects to it directly. A relay is needed in these situations:

- The host sits behind NAT or a firewall and a remote client cannot reach it, while the machine the host runs on can make outbound connections.
- You do not want to expose the host port to the internet, and you do not want to deploy a reverse proxy on the host machine.

A relay is a **WebSocket pipe that does not inspect content**: the host opens one outbound connection to the relay, and a remote client that connects to the relay can reach the host. The relay neither reads the messages nor checks access tokens — tokens are still checked by the host. If you only use the host on this machine or inside one network, point the client straight at the host address and skip the relay.

## Deploying the relay

`@ai-zen/agents-relay` is not published to npm yet, so there is no package to install and no `npx agents-relay`. Build it from this repository first, then run it:

```console
$ pnpm --filter @ai-zen/agents-relay build
$ node packages/relay/dist/cli.js --port 8787 --key <key of at least 32 characters>
```

| Option | Description |
|---|---|
| `--port <number>` | Listen port; `0` lets the system pick one; default `8787` |
| `--host <address>` | Listen address; default `127.0.0.1` |
| `--public` | Listen on every interface; mutually exclusive with `--host` |
| `--key <secret>` | The pre-shared key the host must present, at least 32 characters |
| `--key-file <path>` | Read the key from a file |

Reading the key from a file keeps it out of the shell history:

```bash
printf '%s' "$(openssl rand -hex 24)" > /etc/ai-zen/relay.key
chmod 600 /etc/ai-zen/relay.key
node packages/relay/dist/cli.js --port 8787 --key-file /etc/ai-zen/relay.key
```

The health check is `GET /healthz`, which answers `200` with the text `ok`. On `SIGINT` or `SIGTERM` the relay shuts down and prints `stopped`.

## Connecting a host to the relay

Point the host at the relay when you start it; the key is given with `--relay-key` or written to `<data root>/v2/run/relay.key` (mode `0600`):

```bash
mkdir -p ~/.ai-zen/v2/run
printf '%s' "<the same key the relay uses>" > ~/.ai-zen/v2/run/relay.key
chmod 600 ~/.ai-zen/v2/run/relay.key
agents-host serve --relay wss://relay.example.com
```

- The relay id is read from `<data root>/v2/run/relay-id`; when the file does not exist, a random 12-byte hex value is generated and written (mode `0600`). `--relay-id <id>` sets it explicitly, with 1 to 64 characters of `A-Z a-z 0-9 _ -`.
- `--relay` accepts a base address only: a query string or a fragment is a usage error. It accepts `wss://` only, with plain `ws://` limited to a loopback host.
- Giving the key both as an option and in the file is a usage error: keep either `--relay-key` or an existing `run/relay.key`.
- Once registered, the host keeps the connection open and reconnects with exponential backoff after a drop, resetting the count as soon as registration succeeds.
- One relay id is occupied by one host at a time: a host that registers later takes over the old connection, and the host that was replaced stops dialling and writes one log line.

## How clients connect

A remote client connects to the address the relay gives out, of the form `wss://relay.example.com/h/<relay id>`:

```bash
ai --server wss://relay.example.com/h/<relay id>
```

The access token of that host is still required after connecting. Tokens and the way clients are given an address are described under [Running the host](../host/guide/index.md); when you connect with the SDK, pass the address to `connectHost(url, { token })`. Clients do not know about the relay: reconnecting after a drop is their own responsibility.

## TLS and reverse proxies

The relay serves plain WebSocket only and does not terminate TLS, so exposing it directly to the internet sends the connection content and the key in clear text. The recommended deployment puts the relay behind a reverse proxy that terminates TLS and offers a `wss://` address, for example a proxy that forwards WebSocket upgrades for `https://relay.example.com` to `http://127.0.0.1:8787`. Keep the path prefix when forwarding, otherwise the relay cannot recognise the `wss://relay.example.com/h/<relay id>` address clients use. The host side also uses a `wss://` address only. The health check `GET /healthz` can be forwarded by the proxy as well, for external probing.

## Troubleshooting

| What you see | What to do |
|---|---|
| The log shows `relay: the relay at <url> rejected the key (401), stopped dialing` | The key the host presents is not accepted by the relay; make sure both sides carry the same key and that it is at least 32 characters long |
| The log shows `relay: another host registered the same relay id, stopped dialing` | Two hosts use the same `relay-id`; delete or change `run/relay-id` for one of them |
| A client cannot connect to the relay address | Check that the path is `/h/<relay id>` and that the host for that id is online |
| The host cannot reach the relay | Check the outbound path from the host to the relay, and that `--relay` uses `wss://` |

The exact wording of reconnects, heartbeats and log lines is listed in the [agents-relay reference](./reference.md).
