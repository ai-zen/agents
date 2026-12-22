# Changelog

All notable changes to `@ai-zen/agents-host` are documented here.
Format follows [Keep a Changelog](https://keepachangelog.com/); versions use SemVer.

## [Unreleased]

### Breaking

- **This package is the command line and the product assembly; the services moved to
  `@ai-zen/agents-sdk`.** It exposes no programmatic API any more: `dist/cli.js` is the only entry
  (also the `agents-host` bin), built from `src/cli.ts` (`runHostCli`: argv → exit code) and
  `src/index.ts` (which plugins this product installs; `assemble` hands back `{ app }`). Gone with
  it: `HostApp` (with `HostAppDeps`, `HostAppOpenOptions`), `AppRouter`, `HostObserver`, `HostError`
  / `ErrorCode`, `materialsFor`, `hostPaths` / `HostPaths` / `resolveDataRoot`,
  `resolveHostVersion`, `ensureLocalToken`, `createTranslator` (`Language`, `Translator`),
  `UPGRADE_EXIT_CODE`, the `hostFile` helpers, and the per-domain service classes (`SessionService`,
  `WorkspaceService`, `AssetService`, `CredentialService`, `NoticeService`, `ModelService`,
  `AgentDefinitionService`, `McpConfig`, `HostSettings`, `GeneralConfig`, `QuestionRegistry`,
  `inboxTable`). `pathsFor` / `resolveDataRoot` / `Paths` / `Versions` / `Credentials` /
  `SqliteStore` / `coreIds` / `systemClock` / `connectHost` / `localToken` come from the SDK.
- **`agents-host serve` starts a detached background App instead of serving in the foreground.** One
  App per data root, held by `<data root>/v2/run/app.lock`: `serve` makes sure it runs (spawning it
  through the internal `app` subcommand when it does not), prints
  `serving at <url> (pid <pid>, data root <dir>)` with the log path, and exits 0. The App writes
  `<data root>/v2/run/host.json` (`pid`, `url`, `version`, `dataRoot`, `startedAt`) and logs to
  `<data root>/v2/logs/app.log`. `stop` asks that App to shut down over the wire, reports the
  address and pid it stopped, treats nothing running as a no-op (exit 0), and no longer asks for
  `--yes`.
- **The store, the wire and the sessions belong to the SDK's `App`.** The host adds no route and no
  table: `new App({ paths, versions, launcher })` already carries the eleven domains and the storage
  pair, and the product registers the optional plugins as class instances — `BuiltinToolsPlugin`,
  `AsyncTasksPlugin`, `UserToolsPlugin`, `SkillsPlugin`, `McpPlugin`, `PeerSessionsPlugin`,
  `HandoffPlugin`, `GuardPlugin`, `ScanGuardPlugin`, `UnknownToolHintPlugin`, `CrashPlugin`,
  `AutoRefreshPlugin`, `AcpPlugin`, `new TrpcPlugin({ host, port, relay, requestShutdown })` and
  `new UpgradesPlugin({ requestExit })`.
- **Everything the host writes sits under `<data root>/v2/`.** The database (`databaseFile`),
  `settings.json`, `agents/`, `plugins/`, `run/` (`host.json`, `token`, `app.lock`, `relay-id`,
  `relay.key`, `next-version.json`) and `logs/` moved into the `v2` generation; the data root is
  `--ai-zen-dir`, then `AI_ZEN_DIR`, then `~/.ai-zen`, and every subcommand reads it the same way.
- **`serve` options were rebuilt.** `--port` defaults to 8790 (`0` picks a free one — read it in
  `host.json`), `--host` to `127.0.0.1`, `--public` listens on `0.0.0.0` with plain WebSocket and no
  token file, `--launcher` declares that a launcher reinstalls and restarts the host after an
  upgrade (reported as `launcher` by `host.initialize`), and `--relay <url>` with `--relay-id <id>`
  / `--relay-key <key>` makes the host dial a relay and register under that id: the id defaults to
  `<data root>/v2/run/relay-id` (minted once) and the pre-shared key to
  `<data root>/v2/run/relay.key`; `wss://` only, `ws://` for loopback.

### Added

- **`agents-host send` delivers one message to a session of this data root's App** (starting the App
  when it is not running): `--session <id|name>` (a name only when exactly one session has it),
  `--priority <high|low>`, `--source <label>`, `--idempotency-key <key>`, and the body after `--`;
  it prints `{ "sessionId", "messageId" }` on stdout and exits 1 with a sentence saying which case
  happened — no such session, no live agent, the input gate is closed.
- **`agents-host acp` speaks ACP on stdio against the App of this data root** (`src/acp/pipe.ts`),
  starting the App when it is not running.
- **A relay link and the send path live in this package** (`src/relay/dial.ts`,
  `src/relay/RelayLink.ts`, `src/relay/identity.ts`, `src/send/send.ts`), with
  `@ai-zen/agents-relay` and `ws` as devDependencies: the CLI is bundled, so nothing is resolved at
  run time.
- **`agents-host version`** prints the host version, and `hostVersion()` / `hostVersions()`
  (`src/version.ts`) read it from `package.json` at run time and report the SDK and core versions
  with it.

### Changed

- **The package is one bundle.** `dist/cli.js` is built by rolldown from `src/index.ts` with the
  SDK, the relay and their dependencies inlined, so `dependencies` is empty; declarations still come
  from `tsc`, and the bundle is what `npx @ai-zen/agents-host` pulls.
- **`token create / list / revoke` only open the store** — they never start the App and never take
  the data root's lock; the token is printed once, only its SHA-256 digest is kept, and revoking a
  credential that is already revoked says when instead of failing.
- **Command-line handling is one parser with its own usage text**: `--help` prints every subcommand
  and every option, an unknown option or a missing value is a usage error (exit 2, message plus the
  usage text), and a failure after the run starts is exit 1.
- **The client paths go through the SDK's tRPC client**: `stop` connects with `connectHost` and the
  local token before asking `host.shutdown`, `send` ensures the App and then uses `session.list` /
  `session.push` and reads a failure off `isTRPCClientError` plus `data.hostCode`, and `acp`
  subscribes to `acp.attach` and posts `acp.frame`.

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
