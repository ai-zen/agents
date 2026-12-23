# Relay

When the host sits behind NAT or a firewall and clients cannot reach it directly, use the relay: the host opens one outbound connection to the relay, and remote clients connect through the relay to reach the host.

## Run the relay

The relay is a separate executable, `agents-relay` (package `@ai-zen/agents-relay`): a WebSocket pipe that does not inspect content and joins a host's outbound connection to its clients.

The package is not yet published to npm, so there is no install and no `npx agents-relay` for now. Build it from this repository and run it:

```console
$ pnpm --filter @ai-zen/agents-relay build
$ node packages/relay/dist/cli.js --port 8787 --key <key of at least 32 characters>
```

Once published, the package install and `npx agents-relay` will work as usual.

| Option | Description |
|---|---|
| `--port <number>` | Listen port; `0` picks a free one; default `8787` |
| `--host <address>` | Listen address; default `127.0.0.1` |
| `--public` | Listen on every interface; mutually exclusive with `--host` |
| `--key <secret>` | Pre-shared key the host must present, at least 32 characters |
| `--key-file <path>` | Read the key from a file |

The relay also serves plain WebSocket and does not terminate TLS: deploy it behind a reverse proxy and expose `wss://`. The health check is `GET /healthz` → 200.

## Connect the host to the relay

Pass the relay address when starting the host:

```bash
agents-host serve --relay wss://relay.example.com
```

Notes:

- `--relay` accepts a base address only; a query string or fragment is a usage error (`Cannot read --relay: give the base address only, without query or fragment`). Plain `ws://` is accepted only for loopback hosts (`127.0.0.1`, `::1`, `localhost`).
- Without `--relay-id`, the id is read from `<data root>/v2/run/relay-id`; when the file is absent, a 12-byte random hex value is generated and written (mode `0600`). An id is 1 to 64 characters of `A-Za-z0-9_-`.
- Without a key option, the key is read from `<data root>/v2/run/relay.key`. When both the option and the file provide a key, the host fails with `Cannot read command line: --relay-key and "<file>" both give a key, keep one`; when neither does, it fails with `Cannot start with --relay and no key: give --relay-key <key> or put the key in "<file>"`. A key is at least 32 characters.
- After registering, the host is reachable through the `wss://…` address provided by the relay; when the connection drops, the host reconnects on its own.
