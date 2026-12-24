# Upgrades (upgrades)

`UpgradesPlugin` (id `upgrades`) puts `app.upgrades` (`Upgrades`) on the host and provides `upgrades.upgrade`: it checks the version, writes the version pin and asks the process to exit. Install it when a client starts an upgrade of the host; the upgrade flow and the launcher option are described under [Upgrades](../../host/reference.md).

## Options and what it provides

```ts
new UpgradesPlugin({ requestExit: (code) => process.exit(code) });
```

| Item | Value |
|---|---|
| Exports | `UpgradesPlugin`, `Upgrades`, `UPGRADE_EXIT_CODE` (`75`), `HOST_PACKAGE` (`@ai-zen/agents-host`) |
| Plugin id | `upgrades` |
| Constructor option | `{ requestExit }`: called with the exit code `75` once the upgrade request is accepted |
| Service | `app.upgrades` (`Upgrades`): `upgrade`, `start`, `close` |
| Procedures | `upgrades.upgrade { version }` → `{ version, restarting: true }` |
| Pin file | `<data root>/v2/run/next-version.json` (`{ version, requestedAt }`) |
| `requires` / `needs` | None |

`install` mounts the service, adds the procedure and then runs `start()`; `uninstall` runs `close()`.

## `upgrades.upgrade`

| Step | Behaviour |
|---|---|
| Version | Must match `^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$`; otherwise the answer is `version-invalid` (`"{version}" is not a valid concrete version: the client chooses versions, and the host accepts explicit version numbers only`), with no file written and no exit requested |
| Availability | A version equal to the installed one counts as available; anything else is looked up at `https://registry.npmjs.org/@ai-zen/agents-host/<version>`. Not found, not 2xx or a failed request answers `version-not-available` (`Cannot upgrade to "{version}": the registry has no such version, and neither does the disk`); a failed lookup also logs one warning (`Cannot reach the registry for "{url}": {why}`) |
| Write | The pin is written to `next-version.json` before anything else happens |
| Exit | `requestExit(75)` is called, and `{ version, restarting: true }` is returned |

A failed write leaves no partial pin file (a temporary file is written and then renamed). Every accepted upgrade request updates the pin and calls `requestExit` once.

## Clearing the pin

- On `install` (`start()`): when the pinned version equals the installed one, the file is removed — it is what the previous start left behind.
- On `uninstall` (`close()`): the file is removed when no upgrade is in progress (a normal stop) and kept once an upgrade request has been accepted, so the next start can reinstall.
- A file that is absent, or whose content is not `{ version, requestedAt }`, counts as no pin.

## Relations to other modules

- [Upgrades](../../host/reference.md): how a client calls `upgrades.upgrade`, what `--launcher` means and how the host restarts.
- [Outward service (trpc)](trpc.md): `upgrades.upgrade` is exposed over tRPC on WebSocket, and `host.shutdown` uses that plugin's `requestShutdown` for the lifecycle.
- [Runtime](../../host/reference.md): the pin and the discovery file under `run/`.
- [Plugins](index.md): the plugin interface and the built-in plugin list.

## Related links

- [Upgrades](../../host/reference.md)
- [Outward service (trpc)](trpc.md)
- [Runtime](../../host/reference.md)
- [Plugins](index.md)
