# Changelog

All notable changes to `@ai-zen/agents-host` are documented here.
Format follows [Keep a Changelog](https://keepachangelog.com/); versions use SemVer.

## [Unreleased]

## [2.0.0-alpha.15] - 2026-12-21

### Changed

- **`hostVersion()` / `hostVersions()` live in this package now** (`src/version.ts`) and read the version from
  `package.json` at run time — the `__HOST_VERSION__` build define is gone.
- The `@ai-zen/agents-sdk/host` subpath is removed: `pathsFor` / `resolveDataRoot` / `HostPaths` come from the main
  entry.

## [2.0.0-alpha.14] - 2026-12-21

### Changed

- **`acpServe()` is imported from `@ai-zen/agents-sdk`** (the `@ai-zen/agents-sdk/acp` subpath export is gone);
  the `acp` command's `runAcpExit` is now `runAcp`. ACP messages say "ACP service".
- Follows the sdk rework: routes are tRPC route definitions, there are no procedure tables.

## [2.0.0-alpha.13] - 2026-12-20

### Breaking

- **The domain services and the server live in `@ai-zen/agents-sdk` now; this package is the command
  line plus the product assembly.** It exposes no programmatic API any more: `dist/cli.js` is the
  only entry (also the `agents-host` bin), built from `src/cli.ts` (argv → exit code) and
  `src/index.ts` (which plugins, store and defaults this product installs).
- **`agents-host` starts the App as the internal `app` subcommand.** The process that serves is a
  detached background app — one per data root, held by `v2/run/app.lock`; `agents-host serve` only
  makes sure that app is running and then exits 0, `agents-host stop` shuts it down. Its log is
  `<data root>/v2/logs/app.log`; the discovery file is `v2/run/host.json`.

### Added

- **`agents-host send` delivers one message to a session of this data root's app.**
  `--session <id|name>` (a name only when exactly one session has it), `--priority <high|low>`,
  `--source <label>` (without it the message reads as the user's own), `--idempotency-key <key>`,
  and the body after `--`. Errors say which case happened — no such session, no live agent, the input
  gate is closed — and it does not start a host that is not running.
- **`agents-host acp` speaks ACP on stdio** against the app of this data root (`src/acp/pipe.ts`).
- **`serve --relay <url>` (with `--relay-id`, `--relay-key`)**: the host dials a relay and registers
  under the relay id (`<data root>/v2/run/relay-id` is minted once when not given; the pre-shared key
  defaults to `v2/run/relay.key`), so a client reaches it at one `wss://` address without the host
  being exposed. `wss://` only, `ws://` for loopback.
- **`serve --launcher`** declares that this machine has a launcher that reinstalls and restarts the
  host after an upgrade; the handshake reports it as `launcher`.

### Changed

- **The `send` and `relay` bodies move in from the SDK.** `agents-host send` and `serve --relay` were
  the only callers of `@ai-zen/agents-sdk/send` and `@ai-zen/agents-sdk/relay`, so both now live in
  this package (`src/send/`, `src/relay/`) and the two SDK subpaths are gone. The code itself did
  not change; `@ai-zen/agents-relay` and `ws` came along as devDependencies, since the CLI is
  bundled into a single file and resolves nothing at runtime.
- **`token create / list / revoke` no longer start the App** — they only open the store, so they do
  not take the data root's lock.
- **`stop` needs no `--yes` any more**: it asks the running app to shut down and reports the address
  and pid it stopped; nothing running is not an error (exit 0).
- **Every command reads the data root the same way** (`--ai-zen-dir`, then `AI_ZEN_DIR`, then
  `~/.ai-zen`), and everything it writes sits under `<data root>/v2/`.

## [2.0.0-alpha.12] - 2026-12-09

> Renumbered: this release went out as `0.2.0-alpha.12` and is `2.0.0-alpha.12` from here on. The
> host joins the `2.0.0` line that `@ai-zen/agents-sdk` is already on — the same major version the
> data generation (`v2`) is named after — so the three packages say the same thing by the same word.

### Added

- **`wake_session` reaches the host.** Wired through `RuntimePorts.wake`, prepared with the same
  materials as the `agent.wake` procedure (the shared part was extracted), so a session left without
  an agent by a restart can get one back, and a message handed to `wake_session` shows up in that
  session's inbox.

### Changed

- **A failed call keeps the original text.** Non-`HostError` failures used to be replaced in
  `errorFormatter` with a fixed "the host failed internally, this call did not complete", and the
  adapter's `onError` was not wired, so not even a stack reached `host.log` — a `/sessions` output
  validation failure disappeared that way. Every failed call now writes one line to `host.log`
  (procedure path, input, hostCode, the original error's name / message / stack and its cause
  chain), and the frame that goes out carries `hostCode` (`input_invalid` / `output_invalid` /
  `downstream` / `internal`), `original`, `errorName` and `issues`; the stack still never leaves the
  host. Crash dumps unroll the cause chain too.
- **Command-line parsing is `node:util`'s `parseArgs`.** The hand-written version declared the same
  thing six times: one switch plus five `for` loops, with `--ai-zen-dir` lifted out separately. Each
  subcommand now declares the options it takes on one line and `parseArgs` does the rest, with
  `strict` and per-subcommand positionals. All four subcommands behave as before; what changed is
  the wording of usage errors, which now comes from `parseArgs` (`Unknown option '--nope'`,
  `Option '--port <value>' argument missing`). The exit code is still 2 and the usage text still
  follows the message.
- **`SessionRow.nameSource` no longer has a `legacy` value.** Nothing produced it once naming went
  through one path, so the column keeps only the values that occur.

### Removed

- **Members nothing called, two duplicated blocks, and three separate copies of "no such session"**
  collapsed into one.

## [0.2.0-alpha.11] - 2026-12-04

### Changed

- **The crash dump is now just the messages.** On a failure the host writes
  `<data root>/logs/crash/<session>-<ms>.json` holding the session's messages at that moment and the
  error, unfolded (plain `JSON.stringify` turns an `Error` into `{}`, which is the one thing a dump
  is read for). The four-block payload of `0.2.0-alpha.9` is gone: no request snapshot, no separate
  failure block, no `keep 10 files / 50 MB` retention — one file per failure, kept until someone
  deletes it.

### Added

- **The dump path reaches the user.** The host pushes one in-session notice (`code: "crash_dump"`,
  warning level, kept until the user clears it) whose text carries the absolute path of the file.
  Before this the path only went into `logs/host.log`, which no client reads. One notice per session:
  a broken endpoint fails the same sentence a dozen times, so the previous dump notice of that
  session is dropped before the new one is pushed. The notice is pushed only when the file was
  really written.

### Dependencies

- `@ai-zen/agents-sdk` `2.0.0-alpha.10`: attachment sections that already carry their bytes are sent
  as-is, `file_id` is reused per endpoint, and the never-produced `too_many_peers` rejection is gone.

## [0.2.0-alpha.9] - 2026-12-04

### Added

- **A session failure leaves a crash dump on disk.** When a request fails (endpoint error, a stream
  cut in half, a tool that throws), the host now writes one JSON file to `<data root>/logs/crash/`
  with four things: which session and model it was, the failure (code, message, stack, the message
  that broke and the tool call behind it if there was one), **the request as the model received it**
  (assembled messages, params, tool names — captured at `request-ready`, the only moment that
  exists), and the session's messages at that moment. The database is not a substitute: it is
  written asynchronously from facts and lags the failure by a few messages. The file name goes into
  `logs/host.log`; the newest 10 files (and 50 MB total) are kept.
### Dependencies

- `@ai-zen/agents-sdk` `2.0.0-alpha.9`: a peer session's answers now go to the session that created
  it (routing is the topology), and `SILENT_LOG` is exported for optional log sinks.

## [0.2.0-alpha.7] - 2026-12-04

## [0.2.0-alpha.6] - 2026-12-04

### Breaking

- **`config.get` returns `{ config }`.** The reasoning-preset table used to ride along as a second
  file; it no longer exists, so neither does the second field — nor the `config.presets.update`
  procedure that wrote it.
- **`session.setThinking` validates against `ModelDefinition.reasoningLevels`.** A level the model
  does not declare is `invalid_params` with the accepted list in the message.

### Changed

- **Writing an image model takes it over (`custom: true`), and the factory ones can no longer be
  deleted.** Any create or update marks that row as the user's, so the next load keeps it instead of
  restoring the factory copy; `config.imageModels.reset` puts the factory copy back and hands the row
  back to managed (`custom: false`). Deleting a row that still ships with the app is `invalid_params`
  with the reason spelled out — deleting it would only come back on the next start, which is a lie.
- **Writing an endpoint's API key for the first time also sets the global default model.** When the
  write carries a key and `defaultModel` is still empty, it becomes that endpoint's primary model
  (`ModelDefinition.primary`). One rule at one place, because there are several ways to enter a key
  (first-run onboarding, `/key`, the endpoint detail screen, the desktop app) and each of them
  forgets it in its own way. A second key never moves an existing default.
- **`live.state` / `agent.status` gained `queued`.** It is forwarded from core's new third state:
  the batch finished, entries are still waiting in the inbox. Two places act on it instead of
  treating it as idle — `session.revert` refuses with its own reason (the queued messages would be
  written into a memory whose tail was just deleted) and `handoff.start` refuses with its own reason
  (the queue is taken in one lump, so those messages would land inside the handoff round).
- **Model writes validate `family`** (unknown → `config_invalid`, with the accepted families in the
  message) and every declared reasoning level.
- **Session thinking levels are applied as `{ reasoningLevel }`** instead of expanding a preset patch
  into provider keys.

## [0.2.0-alpha.5] - 2026-12-01

### Changed

- **The package is now shipped as two rolldown bundles instead of a `tsc` file tree.** `dist/cli.js`
  and `dist/index.js` carry `openai`, `zod`, `@trpc/server`, `ws` and the `@ai-zen/*` packages
  inside them, so `dependencies` is empty and nothing is installed alongside the package. First
  launch through `npx -y @ai-zen/agents-host@<version>` used to pull 126 MB of tarballs — 35 MB of
  `openai` plus 31 MB of TypeScript, which npm installs because it is a non-optional peer of
  `@trpc/server` — and unpack 91 MB; it now pulls a 1.9 MB tarball and installs in roughly a second.
  Declarations still come from `tsc` (`tsconfig.build.json`), and the version is injected at build
  time as `__HOST_VERSION__` since a bundle has no `dist/<module>/` layout to walk up from.

## [0.2.0-alpha.4] - 2026-11-30

### Changed

- **`host.version` reports which `core` and `sdk` it is running** — the reply is now
  `{ version, deps: { core, sdk } }`. Only the host can say this: a remote host runs its own set of
  packages, unrelated to whatever a client has inlined into its bundle, so a client that wants to
  answer "what is actually running over there" has no other source. The first reader is the CLI's
  `/version`.

### Added

- **`versions.test.ts`** — the two version constants exported by `core` and `sdk` are checked
  against their `package.json` files here, since that is the one package in the release with node
  types and no bundling.

## [0.2.0-alpha.3] - 2026-11-30

> Follows the kernel's event rename, and forwards one more fact: whether the request has been
> accepted yet.

### Added

- **`agent.request-open`** — the request went out and the response headers are in. Forwarded only so
  a client can tell "still connecting" from "accepted, waiting for the first token"; the assistant
  message is empty in both.

### Renamed

- `runtime.agent.pauseOutput` / `resumeOutput` → **`runtime.agent.pauseInboxOutput`** /
  **`resumeInboxOutput`**, matching the kernel's names for the same two switches.

## [0.2.0-alpha.3] - 2026-11-30

> Follows the kernel's event rename, and forwards one more fact: whether the request has been
> accepted yet.

### Added

- **`agent.request-open`** — the request went out and the response headers are in. Forwarded only so
  a client can tell "still connecting" from "accepted, waiting for the first token"; the assistant
  message is empty in both.

### Renamed

- `runtime.agent.pauseOutput` / `resumeOutput` → **`runtime.agent.pauseInboxOutput`** /
  **`resumeInboxOutput`**, matching the kernel's names for the same two switches.

## [0.2.0-alpha.2] - 2026-11-30

> The question every interactive path goes through changed shape: `Question` — one line plus some
> candidates — became `FormRequest`, copied field for field from MCP elicitation. A server can now
> raise one mid-call, the handoff flow raises one, and both are answered in three states rather than
> by picking a candidate that happens to mean "no".

### Added

- **`FormRequest`** — `message` plus `requestedSchema` (a flat object of string / number / integer
  / boolean / single-choice / multi-choice fields) plus `blocking`. The answer is
  `{ action: "accept" | "decline" | "cancel", content? }`, one to one with MCP's elicitation, so a
  server's table needs no translation. Accepted content is validated against the asker's own schema
  — missing required fields, a value outside the enum, a wrong type or range is `invalid_params`.

- **`buttons` on a question** — which actions the panel should draw. An asker may offer fewer: the
  handoff question offers only "accept", because "decline" and "cancel" mean the same thing there.

- **`session.autoTitle`** — ask the model for a name on demand, instead of waiting for the name
  endpoint to be called by whoever happens to own it.

- **MCP elicitation on the same board** — `McpElicitationPlugin` is installed per session (it needs
  the session row, which `materialsFor` has), and an elicitation lands on the question registry,
  with the same three states as everything else. When there is no one to ask, the answer is
  `cancel`.

- **`providerSessionId`** reaches the wire for every woken agent, from the session id, so it stays
  the same across restarts.

- **`~` in a workspace path** — `workspace.create` expands a leading `~` (also `~/…`, `~\…`) against
  the host's own home directory before normalising. The path is the host's, so the expansion has to
  happen here and not in whatever client typed it.

### Changed

- **Sessions are listed by `updatedAt`**, which now follows actual activity instead of being
  written once at creation.

- **`workspace.create` without a name uses the directory's own name.** The millisecond timestamp it
  used to fall back to made every project in `/ws`, in a session row and in a notice read the same
  way.

- **The handoff question lives in the host.** The two manual commands and a threshold hit share one
  question, one set of states and one place that decides what "no" means.

- **Guard and handoff thresholds are read from the config at each check.** Raising a threshold
  after a block and then sending one more message used to be ignored until restart; a model edited
  this way is marked `custom`, so the next start does not put the factory number back.

- **Inbox entries dropped during a swap delete their rows too**, so a message discarded in the
  middle of a handoff does not reappear in the next process.

- **MCP task notices use the extension's shape** (`mcp-task-notice`), delivered only on a terminal
  state.

### Renamed

- `Question` → `FormRequest`, with `cancelValue` gone: closing the panel is `cancel`, and what that
  means is the consumer's call.
- **The whole `question` surface became `form`**, so the wire and the type say the same word: the
  procedures are `form.list` / `form.answer` (argument `formId`), the events are `form.requested`
  (payload `request`) and `form.answered` (payload `formId`), and `QuestionRegistry` is
  `FormRegistry`. The legacy `question.*` types in the client-side contract mirror are gone with it.
- `FormRequest.actions` → `buttons`, and it now names what a panel draws rather than what a sender
  may answer.
- `nameIsAuto` → `nameSource` — a session name records where it came from, not whether a flag was
  set.

## [0.2.0-alpha.1] - 2026-11-23

> Not `0.1.0-alpha.9`: `0.1.0` is already published, and every `0.1.0-alpha.*` sorts below it, so
> another alpha in that line would be a step backwards. The minor is bumped instead.
>
> The host became a thin shell. `0.1.0` shipped it as the place where a session's behaviour was
> decided: it framed its own protocol on the socket, kept a six-state phase machine for the UI, and
> held every answer the engine could not give. Installing a live agent, keeping the register of who
> is alive, mirroring their state and deciding when a container is torn down all moved one layer
> down into `@ai-zen/agents-sdk`. What is left here is storage, connections, credentials and the
> client's odds and ends — the host now hands the runtime four ports (how to build a container, how
> to open a session row, what a session is called right now, where to log) and otherwise only reads
> and writes files, tables and events.

### Added

- **Three orthogonal calls.** `session.create` writes the row and does nothing else — no agent is
  woken and nothing is delivered. `agent.wake` fills the one cell "the row exists, its agent does
  not", and is a no-op when an agent is already alive, because rebuilding would swap out a session
  that is working. `agent.send` delivers only to an agent that is alive and answers `not_found`
  otherwise: a delivery neither creates a session nor revives one, and "wake first, then send" is
  the client's orchestration rather than a fallback here.
- **`handoff.start` takes a `kind`**: `document` writes the document and changes nothing else about
  the session (a notice carrying the path is all that appears), while `swap` then replaces the
  memory and leaves the old one as an ordinary session beside it. `mode` (`self` / `summary`) stays
  the caller's explicit choice, and omitting `kind` behaves like `swap`, which is what this call did
  before the field existed. `handoff.cancel` closes the output gate and does not reopen it — a
  cancelled handoff leaves the session exactly where it was until the user resumes it.
- **`scope.reload`** — re-read the configuration into every container that already exists, which is
  what "a change takes effect without killing a session" needs behind it.
- **`config.setGlobal`** carries the language and the auto-naming switch (`autoTitle`), so both are
  patched as configuration of the whole process rather than per-connection state. The host has one
  language, read from the live configuration; a connection does not carry one, so reconnecting
  cannot change what the host says.
- **`session.removed`** as a fact of its own, beside `session.changed`: the client that asked for
  the deletion switches screens by itself, and every other connected client learns that the row is
  gone instead of inferring it from a list.
- **One thing per call.** `notice.clearOne` clears one notice by id beside `notice.clear` for a
  scope; `host.shutdown` stops the process, and asking "are you sure" is the client's step, since
  only the client knows what the user is doing.
- **Client odds and ends, each in its own domain**: `question.list` / `question.answer` for the one
  blocking question a session may be waiting on, `notice` with a scope and a level, `asset.upload` /
  `asset.get` / `asset.list` for uploaded files, and `search.messages` / `search.sessions`. Each is
  answered from the host, and none of them is a mirror of something the client already holds.

### Changed

- **The contract surface is a tRPC router** served over one WebSocket, grouped by domain with each
  procedure declaring its own input and output: `session` (`list` `create` `open` `rename` `pin`
  `setAutoHandoff` `setThresholds` `setModel` `setThinkingLevel` `rewind` `remove` `transient`),
  `agent` (`wake` `send` `pause` `resume` `abort` `kill` `clearInbox`), `workspace`, `asset`,
  `notice`, `question`, `handoff`, `search`, `scope`, `config`, `mcp`, `agentDefinition`, `host`,
  and one `events` subscription. The hand-rolled JSON-lines framing, the mandatory `hello`
  handshake and the six-state generation phase machine are gone with it: the phase was a client
  concept assembled on the host, and a fact that the client can build out of `agent.status` and the
  tool events does not need a second home.
- **The session row carries identity and nothing else** — its id, name and whether that name was
  automatic, pinned, project, agent, model, thinking level, the two thresholds, the auto-handoff
  switch, lineage and the two timestamps. Working / idle, the two gates and "is there an agent at
  all" are read from the live object and pushed as events; none of them is a column, so none of them
  can go stale while a client is not polling.
- **A credential is required on every connection, hashed in the database, and checked in the
  handshake** (`connectionParams` as `{ token }`), never in a query string. A connection that fails
  the check reaches no procedure and is closed. Revoking affects later connections only. A local
  instance writes one usable credential to `run/token` so a client on the same machine can connect;
  a public instance does not. The command line gains `token create` / `token list` /
  `token revoke`, which open the database, do their work and close it without starting a service.
- **Failures that cross the wire are a `HostError` with one of eight codes** — `not_found`,
  `invalid_params`, `conflict`, `busy`, `unsupported`, `config_invalid`, `not_available`,
  `unauthorized` — carried beside the rendered message and its `details`, so a client branches on a
  code instead of on a sentence.

### Fixed

- **A refusal at the hard line now says so inside the session.** The guard refuses with one English
  sentence written for the model and the log, which left the session visibly doing nothing with
  nothing on screen explaining why. `GuardNoticePlugin` extends that guard without rewriting a line
  of its judgement and pushes one session-scoped notice (`code: "guard_blocked"`) carrying the
  numbers; a repeat with the same numbers is not repeated, and a permitted request forgets it.
- **Agents are killed when they should be**: deleting a session kills its agent before the row goes,
  disposing a container kills the sessions living on it, and shutting down kills everything before
  any container is torn down. Nothing upstream ends an agent on the host's behalf — a paused one has
  no timer and no reference count behind it — so each of those three has to do the killing itself.

### Renamed

- **The contract surface says what each path touches.** `agent.*` and `scope.*` became
  `runtime.agent.*` and `runtime.scope.*` — those need a live object; `config.agents.*` and
  `config.mcp.*` moved under `config.` — those need nothing but a configuration file; the rest are
  business domains reading and writing their own rows. Verbs settled on `create` / `update` /
  `delete` (`add`, `remove`, `save`, `clear`, `clearOne`, `setDefaults`, `setGlobal` and the
  `setModel` family are gone), and `agent.pause` / `resume` became `pauseOutput` / `resumeOutput`
  so the path names which of the two switches it moves.
- **`session.transient` → `runtime.agent.runOnce`.** That path builds no session row and no
  workspace row; it assembles a one-shot agent in a directory and runs it once. It belongs with the
  live objects, not with the session rows.
- Row types carry `Record` (`SessionRecord`, `WorkspaceRecord`, `AssetRecord`, `NoticeRecord`),
  configuration entries carry `Definition`, and the private helper that persists before enqueueing
  is called `send()` like its two neighbours.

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
