# Upgrade

An upgrade is initiated by a client and carried out by the host. In the terminal client this is usually the `/upgrade` command.

## Procedure

1. The client calls `host.upgrade` with `{ version }`. The version must be a full three-part version (pre-release or build suffix allowed); the host does not accept choices such as "latest" — the client selects the version.
2. The host checks whether that version is available: equal to the installed version counts as available; otherwise the host queries `https://registry.npmjs.org/@ai-zen/agents-host/<version>`.
3. When available, the host writes `<data root>/v2/run/next-version.json` (`{ version, requestedAt }`), replies `{ version, restarting: true }` and exits with code `75`.
4. On the next start, the pin is cleared when the pinned version equals the installed version; a normal shutdown that is not an upgrade clears the pin as well.

## Restarting

`--launcher` tells the host that a launcher exists on this machine. Started with it, `host.initialize` replies with `launcher: true`, so the client knows the process will be reinstalled and restarted by the launcher after an upgrade. Without the option, whoever receives exit code 75 is responsible for starting the process again.

## Lifecycle interface

`host.shutdown` and the upgrade exit build on the same lifecycle interface. When the app was started without it (for example when embedding the SDK), `host.shutdown` answers `lifecycle-missing`; the upgrade exit is handed to `UpgradesPlugin` as its own handler, so an app that embeds the SDK provides one there as well.
