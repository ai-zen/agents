# Outward service (trpc)

`TrpcPlugin` (id `trpc`, `requires: ["credentials"]`) starts the WebSocket listener inside `install` and puts `app.trpc` (`TrpcServe`) on the host: it writes the local token first (loopback only), then the discovery file `run/host.json`, and its start-up lines into `logs`. Install it when a client has to connect, or when you embed the SDK and need the outward interface; the minimal embedding example and the assembly order are described under [SDK](../reference.md).

## Options and what it provides

```ts
new TrpcPlugin({
  host: "127.0.0.1",                    // listen address
  port: 8790,                            // 0 lets the system pick a port
  relay: undefined,                      // optional: relay dialler
  requestShutdown: () => {},             // optional: wires up host.shutdown
});
```

| Item | Value |
|---|---|
| Exports | `TrpcPlugin`, `TrpcServe`, `LOOPBACK_ADDRESS` (`127.0.0.1`), `hostProcedure`, `hostStream` |
| Plugin id | `trpc` |
| Service | `app.trpc` (`TrpcServe`): `url`, `port`, `procedure` (the `hostProcedure` the host uses), `start`, `close` |
| Procedures | `host.initialize`, `host.diagnostics`, `host.shutdown` (always present through `trpcRoutes`), plus the domain procedures the plugins push to `app.routes` |
| `requires` | `credentials`: both the local token and the token check belong to that plugin, so `trpc` is not installed when it is not registered |

`relay` is the relay dialler, with the signature `(accept, log) => Promise<{ close() }>`: `accept` attaches a connection from the relay to the same routing table, and `log` writes a relay line as a warning log. `agents-host serve --relay` connects through this option (see [Relay](../../relay/reference.md)).

## Starting and stopping

`install` works through the following steps:

1. When the listen address is `127.0.0.1`, write the local token to `run/token` first (`ensureLocalToken`; minted with the note `local` when absent). A failed write stops here, before any port is taken;
2. Start the WebSocket listener, with the address decided by `port` (`0` lets the system pick one);
3. Write `run/host.json` (`pid`, `url`, `version`, `dataRoot`, `started_at`); a failed write closes the listener and rethrows the cause;
4. Write the start-up lines `listening on {url}`, `version: {version}`, `discovery file: {file}` and `logs: {dir}`, then either `credential file: {file}` or `Run "agents-host token create --note <note>" to mint a credential, then hand it to the device that connects`, depending on the listen address;
5. Dial and register when `relay` was given.

`uninstall` (during `app.stop()`) closes the relay and the listener and removes `run/host.json`; an instance that never listened leaves that file alone. One `TrpcServe` cannot be started twice.

## Routing table and token check

- The routing table is rebuilt **per connection**: `hostRoutesOf(app)` is `trpcRoutes` plus `app.routes`. A user plugin installed at runtime only has to push its route table to `app.routes`; the next connection can call it, and the `procedures` of `host.initialize` list the new name as well.
- The client passes `token` in its connection parameters, and every `hostProcedure` checks it: a missing token, a token that does not belong to this host, or a revoked one answers `unauthorized` (`invalid host access token`).
- Custom routes use `hostProcedure` from the package root, which already carries the token check and the uniform error shape. A subscription declares the shape of its frames with `hostStream(frameSchema)`, which records the frame schema on `meta.frames` of the route.
- Host errors map by category onto tRPC errors: `invalid-params` → `BAD_REQUEST`, `not-found` → `NOT_FOUND`, `unsupported` → `METHOD_NOT_SUPPORTED`, `unauthorized` → `UNAUTHORIZED`, `busy` → `CONFLICT`, `internal` → `INTERNAL_SERVER_ERROR`. On the error object, `message` is the host text, `data.hostCode` the host error code, `data.hostCategory` the category and `data.hostDetails` the details when present. An unknown route name falls into `procedure-missing`, and input that does not match the schema into `input-invalid`.
- `host.initialize` answers `protocolVersion: 1`, `procedures` (the current route names), `modules` (`app.serviceNames`), `versions`, and `launcher` when the launcher mode was declared.

## Limits

- `host.shutdown` needs `requestShutdown` at construction; without it that procedure answers `lifecycle-missing` (`This host does not support "host.shutdown": it was started without a lifecycle port, so the process cannot be stopped or upgraded`), and the lifecycle of such an app belongs to its caller.
- When the listen address is not `127.0.0.1`, `run/token` is not written and a client needs a credential made with `agents-host token create --note <device>`.
- The host serves plain WebSocket only and no TLS (see [Runtime](../../host/reference.md)).

## Relations to other modules

- [SDK](../reference.md): embedding the host, the assembly order and the client example.
- [Credentials (credentials)](credentials.md): the local token and the token check come from that plugin, which is what `requires` names.
- [Client and extensions](../reference.md): `connectHost`, the client type, subscriptions and the fields of the error object.
- [User plugins (user-plugins)](user-plugins.md): the `userPlugins.*` procedures come from that plugin, and procedures of user plugins installed at runtime take effect on the next connection.
- [ACP (acp)](acp.md), [Upgrades (upgrades)](upgrades.md): their procedures are exposed through `app.routes` in the same way.
- [Runtime](../../host/reference.md): the discovery file, the local token and the logs under `run/`.

## Related links

- [SDK](../reference.md)
- [Client and extensions](../reference.md)
- [Runtime](../../host/reference.md)
- [Plugins](index.md)
