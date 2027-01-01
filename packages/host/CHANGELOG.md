# Changelog

All notable changes to `@ai-zen/agents-host` are documented here.
Format follows [Keep a Changelog](https://keepachangelog.com/); versions use SemVer.

## [Unreleased]

2.0 makes the host a single command-line program that manages one application per data root.

`agents-host serve` starts that application in the background — one per data root, held by a lock,
so whichever command needs it can start it and wait — and prints where it listens; `stop` asks it
to shut down; `send` posts one message to a session; `acp` speaks the Agent Client Protocol on
stdio against the same application; `version` reports the versions; `token` creates, lists and
revokes access tokens without starting anything.

What used to live here — sessions, the network service, the store, credentials, the question
registry — is the SDK's application now. The host keeps what belongs to the command line and to
the product: which plugins the product installs, starting and stopping the background application,
the relay link and the `send` path. That list ends with `UserPluginsPlugin`, so plugins dropped into `<data root>/v2/plugins/` are discovered and loaded when the application starts. Everything it writes sits under `<data root>/v2/`: the
database, settings, agent definitions, plugins, the running application's address and token in
`run/`, and logs. The `serve` options were rebuilt around it: port (8790 by default, `0` for a
free one, read back from `host.json`), listen address and `--public`, `--launcher` for installers
that restart the host after an upgrade, and a relay address with its id and key. The package
builds to one bundled executable, so it runs with no installed dependencies.

### 💥 The 2.0 naming and layering pass

- The bundle now emits two self-contained entry files: `dist/cli.js` and `dist/worker.js` (the SQLite store runs in a `worker_threads` worker; the CLI resolves it with `new URL("./worker.js", import.meta.url)`). The desktop package copies both beside `main.mjs` as `host.mjs` and `worker.js`.
- `serve`, `send` and `acp` now start and find the background app through the SDK's `ensureHost`: the host's own `app/ensure.ts` is gone. `ensureHost` waits for a live `app.lock` holder, accepts the forwarded `app` flags through `flags`, and writes every background app to the single log `logs/app.log` (`acp-spawn.log` is gone).
- `stop` and the other commands use the SDK's `runningHost(paths)` and `localHostOf(paths)` — one lookup for discovery file + live pid + local token — instead of repeating the checks in each command.
- Fields crossing between the host commands, the SDK and the files on disk are `snake_case`; the host's own CLI grammar and its English command sentences are unchanged, except the startup failure sentences now come from `ensureHost` (see the host reference).

### 🛡️ Fixed

- `--host` and `--public` are refused together in the `serve` / `app` command line: either one already picks the listen address, so giving both now answers `Cannot read command line: --host already picks the listen address, do not give --public as well` (or the reverse) instead of letting one silently win. The check is shared with the relay CLI.

### ✨ The app's text follows the SDK's English sources

- The text the app writes (log lines, notices, errors, setting titles and labels) is now written as English source strings in the SDK and translated into Chinese from one table; `language` defaults to `en`, and an unknown language tag falls back to `en` with a one-time warning. Text the model sees stays in English regardless of `language`. See the SDK changelog for the full picture.

## [0.1.0] - 2026-11-09

First extraction step. The package exists so that CLI and Desktop stop maintaining two
parallel implementations of the same session logic.

### Added

- Package skeleton (`@ai-zen/agents-host`): builds to `dist` with declarations, unit tests
  run with **isolation on** (an intentionally stricter default than `agents-sdk`, so that a
  hidden global fails loudly instead of being masked by leftover state).
- `service/progress/PhaseTracker` — the six-state generation phase machine
  (`connecting` / `queued` / `thinking` / `tool-calling` / `tool-waiting` / `streaming`) and
  `pendingToolCalls()`, moved out of the CLI.
- `protocol/` — transport-agnostic JSON-lines framing (`FrameDecoder` with a hard 8 MiB frame
  cap) and the single source of truth for wire shapes: a mandatory `hello` handshake carrying
  `protocol`, request/response frames with per-direction id spaces, and unsolicited events.
- `daemon/` — a resident listener bound to loopback, a mandatory handshake, and a discovery
  file (`<aiZenDir>/run/host.json`) carrying `pid` / `version` / `protocol` so clients can
  distinguish "crashed leftover" from "a different build is running" before connecting.
- `agents-host` bin: `serve` (default) / `status` / `stop`, single-instance protection, logs
  appended to `<aiZenDir>/logs/host.log`.

### Design notes

- **No authentication in this version, therefore loopback only.** `Daemon.start()` throws on
  any non-loopback host. The service can execute shell commands; an unauthenticated listener
  reachable from the network hands a shell to the LAN. The handshake exists anyway (and is
  mandatory) so that adding tokens/keys later touches the handshake payload only, not every
  client's connection logic.
- **No i18n here.** The phase machine emits facts (`{ kind, tools }`); turning them into
  "Waiting for edit, exec…" stays in the client.
- **No process-wide state.** Everything is constructor-injected; the only file allowed to read
  `AI_ZEN_DIR` / `HOME` is the `cli.ts` composition root, which immediately turns them into
  values.
