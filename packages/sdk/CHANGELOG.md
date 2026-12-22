## [Unreleased]

### Breaking

- **All eleven domains are plugins, in two tiers.** `modules/` is gone: every domain's implementation now lives in
  `plugins/<domain>/` with its plugin class in `index.ts` — `AssetPlugin` (`asset`), `ConfigPlugin` (`config`),
  `DefinitionsPlugin` (`definitions`), `SearchPlugin` (`search`), `CredentialsPlugin` (`credentials`), `FormPlugin`
  (`form`), `ModelsPlugin` (`models`), `NoticePlugin` (`notice`), `SessionPlugin` (`session`), `SettingsPlugin`
  (`settings`), `WorkspacePlugin` (`workspace`). **Preinstalled** plugins — those eleven plus `sqlite-store` and
  `file-blobs` — are registered by the `App` constructor (`builtinPlugins()` returns fresh instances; it lives in
  `app/presets.ts`, and the root entry exports it), so `new App({ paths })` followed by `app.start()` already has storage, blobs,
  settings, config, definitions, search, credentials, assets, forms, models, notices, sessions and workspaces. The
  rest stay **optional** and are still `app.use`d by hand (`acp`, `mcp`, `handoff`, `guard`, `skills`,
  `builtin-tools`, `user-tools`, `peer-sessions`, `async-tasks`, `crash`, `auto-refresh`, `scan-guard`,
  `unknown-tool-hint`, `upgrades`, `trpc`); `memory-store` / `memory-blobs` are the in-memory swap and are not
  preinstalled. `translator` is not a plugin: `modules/translator/*` moved to `app/translator/`, next to `Events` /
  `Rows` / `Pipelines`, because `App` needs it to take the lock, seed the data root and write a log line.
- **`AppDeps.without` leaves preinstalled plugins out.** `new App({ paths, without: ["sqlite-store",
  "file-blobs"] })` followed by `app.use(new MemoryStorePlugin(store))` and `app.use(new MemoryBlobsPlugin())` is how
  you swap storage now; tests no longer register `SettingsPlugin` / `ConfigPlugin` / `DefinitionsPlugin` /
  `SearchPlugin` / `CredentialsPlugin` themselves. A plugin declares the services its `install` reads in `needs`
  (`ConfigPlugin` needs `store`, `AutoRefreshPlugin` needs `settings`, `GuardPlugin` needs `definitions` and
  `sessions`); because the replacement storage plugin is registered after the preinstalled ones, `app.start()` sets a
  plugin whose needed service is not there yet aside and retries it after every plugin that does install, and throws
  with the missing service named when the queue runs out.
- **All twenty `app.<domain>` services are plain fields typed through `ServiceMap`.** `store`, `blobs`, `assets`,
  `settings`, `config`, `definitions`, `forms`, `models`, `notices`, `sessions`, `workspaces`, `credentials`,
  `search`, `handoff`, `guard`, `mcp`, `upgrades`, `acp`, `trpc` and `tasks` are ordinary optional fields on the core
  class; `ServiceMap` (`app/services.ts`) maps each service name to its service type and the exported `App` type is
  `AppCore & ServiceMap`, so `app.sessions`, `app.credentials` or `app.mcp` are typed as the service with neither `?`
  nor `| undefined`. There are no hand-written getters or setters and no `MissingServiceError`: a plugin assigns the
  field in `install` (`app.credentials = new Credentials(app)`), clearing is done by the snapshot/undo of
  `App.install` (so `uninstall` no longer writes `= undefined`), and a field whose plugin is not installed simply
  reads `undefined` at runtime. `app.images` stays `Images | undefined` (it only has a value when the config lists
  image models), and `app.has(domain)` checks `assets`, `sessions` and `tasks` with `hasService` while `images`
  keeps its config-gated rule.
- **`ServiceMap`, `ServiceName` and `SERVICE_NAMES` cover every service; `serviceOf` is gone.** `SERVICE_NAMES`
  (`app/services.ts`, `satisfies readonly ServiceName[]`, re-exported from the root entry) lists all twenty service
  names (`store`, `blobs`, `assets`, `settings`, `config`, `definitions`, `forms`, `models`, `notices`, `sessions`,
  `workspaces`, `credentials`, `search`, `handoff`, `guard`, `mcp`, `upgrades`, `acp`, `trpc`, `tasks`);
  `app.serviceNames` — the handshake's `modules` — reports the ones installed right now (`SERVICE_NAMES` filtered by
  `hasService`), so a default app reports the preinstalled set. `serviceOf(app, name)` and its `<name>-missing` codes
  are removed: present-or-not is `app.hasService(name)`, and the removal takes the twenty `<name>-missing` entries
  out of `HOST_ERROR_CODES` (`lifecycle-missing` stays, thrown by `TrpcServe.requestShutdown` when `trpc` is absent
  or no `requestShutdown` was given).
- **Domain route tables are pushed by their plugins.** `plugins/trpc/routes/*.ts` stays where it was, but the domain
  tables are out of `builtinRoutes`' runtime role: `SettingsPlugin`, `DefinitionsPlugin`, `AssetPlugin`,
  `FormPlugin`, `ModelsPlugin`, `NoticePlugin`, `SessionPlugin` (`sessionRoutes` and `oneShotRoutes`) and
  `WorkspacePlugin` push theirs in `install`, `AcpPlugin` pushes `acpRoutes`, and `host.*` / `plugins.*` are tRPC's
  own two tables (`trpcRoutes`) that `hostRoutesOf(app)` always carries. `builtinRoutes` is now the packaged whole
  used for client typing and as the default argument of `createHostApiRouter(routes)`; `hostApiRouter` and
  `HostRouter` still cover every table the SDK ships, so the client type does not depend on which plugins are
  installed. Because domain tables land in `app.routes` during `start()`, a route table pushed by `app.use`d
  plugin still overrides same-named built-in routes — a manual `app.routes.push` before `start()` comes before
  them and no longer wins.
- **Startup notices are pushed after the plugins are installed.** `notices` is a plugin now, so `app.start()` keeps
  the bootstrap result and pushes the `config-recovered` and `database-archived` notices once installs are done;
  `app.stop()` tolerates a missing `sessions` (`without` can drop `SessionPlugin`), and `Sessions.delete` /
  `releaseAssets` check `hasService("forms")` / `hasService("assets")` before calling `forget`.
- **`search` and `credentials` are plugins.** `SearchPlugin` (id `search`) and `CredentialsPlugin` (id `credentials`) are
  exported from the root entry; `Search` and `Credentials` moved to `plugins/search/Search.ts` and
  `plugins/credentials/Credentials.ts` (`plugins/search/{text,records}.ts` and
  `plugins/credentials/{local,records}.ts` came along, so the FTS stores and `ensureLocalToken` are unchanged). `App.search` and `App.credentials` are
  plain optional fields assigned in `install` (cleared by `install`'s undo); the `search.messages` /
  `search.sessions` routes are pushed by `SearchPlugin` instead of being part of `builtinRoutes` (`hostApiRouter` and
  the `HostRouter` type still carry them). `TrpcPlugin` declares `requires: ["credentials"]`: the token gate in `t.ts`
  and the loopback `run/token` write in `TrpcServe.start()` read `app.credentials` directly, and `TrpcServeDeps` is
  `paths | log | translator | versions | routes | credentials` (the `store` / `clock` / `ids` picks are gone).
  `agents-host` installs both plugins, so the product is unchanged; a host assembled by hand has to add them,
  otherwise search routes are missing from the router and `trpc` refuses to install.
- **The client is a plain tRPC client now.** `connectHost(url, { token })` returns `{ client, socket }`: `client` is
  `createTRPCClient<HostRouter>({ links: [wsLink({ client: socket })] })`, `socket` is tRPC's own
  `TRPCWebSocketClient`. `connectHostApi`, `hostApiOf`, `HostApi`, `HostApiOf`, `HostApiRoutes`, `HostApiMismatch`,
  `HostStream`, `HostStreamEnd`, `HostConnection`, `ConnectedHostApi`, `HostClientOptions` and `server-client/errors.ts`
  (`ClientError`, `clientErrorOf`, `isClientError`, `CONNECTION_LOST_CODE`) are removed: routes are nested by segment
  (`client.session.history.query(...)`), subscriptions take tRPC's observer (`{ onData, onError, onComplete }`, giving
  back `{ unsubscribe() }`) or `for await`, and failures are `TRPCClientError` with the host's category, code and
  details on `error.data.hostCategory` / `hostCode` / `hostDetails`. Reconnecting, and resuming the calls and
  subscriptions that were hanging, is `createWSClient`'s own business: the `goneAfterMs` expiry and the client-side
  zod re-validation are gone.
- **`@ai-zen/agents-sdk/server-client` re-exports tRPC's own `TRPCClientError`, `isTRPCClientError`,
  `getUntypedClient` and the types `TRPCClient` / `TRPCWebSocketClient`.** Class checks and unwrapping an untyped
  client are tied to the module instance the SDK's `@trpc/client` copy lives in; with two copies installed, check
  against this one.
- **The router is nested by segment and exported as a value.** `createHostApiRouter(routes)` folds the flat dotted
  tables into a nested object before handing it to `hostTrpc.router(...)`; the path on the wire, `routeNames` and
  `host.initialize.procedures` are unchanged. `hostApiRouter` (built-ins plus `handoffRoutes`, `guardRoutes`,
  `mcpRoutes`, `upgradesRoutes`) and `HostRouter` are exported from the root entry and from `./server-client`; add
  typed routes of your own with tRPC's `mergeRouters(hostApiRouter, yourRouter)`.
- **`src/app/errors.test.ts` is removed** (the code-table guard test); the tables themselves and their exports stay.
- **Single-implementation types are folded.** `SettingsView` is deleted (`SettingsReads` is the type, exported from
  the root entry); `SettingRow` is folded into `SettingRowWithLayer`; `WorkspaceAssemblyRequest` is deleted in
  favour of `AssemblyRequest`; `HandoffGates` is deleted (`Handoff` no longer declares `implements`).
- **One error-code table and fixed categories.** `HOST_ERROR_CODES` is now the only code table: `BOUNDARY_CODES`,
  `SECOND_CATEGORY_OF`, `BORROWED_CODES` and the `BoundaryCode` type are removed, and the boundary codes
  (`procedure-missing`, `input-invalid`) and the core `AgentError` codes (`request-failed`, `stream-failed`, `closed`,
  `input-paused`, `asset-unsupported`) are entries in it. `HostErrorCategory` has six values: `invalid-params`,
  `not-found`, `unsupported`, `unauthorized` (renamed from `auth`), `busy` and `internal`; `cancelled` is gone.
- **`HostError` takes the code only:** `new HostError(code, message, details?)`, and its `category` is derived from
  `HOST_ERROR_CODES[code]`. Code names follow kebab-case `<subject>-<situation>` and no category word doubles as a
  code: the `busy` code is `session-busy` (`Sessions.rewind` conflict refusals use it), while `internal` stays the
  single fallback code used by `internalError`. Core's `AgentError` code `input_paused` is `input-paused`, so
  `internalError(AgentError("input-paused"))` now carries category `busy` instead of `internal`.
- **ACP failures carry host codes.** `CODE_OF_CATEGORY` is typed `Record<HostErrorCategory, number>` (no `cancelled`,
  `unauthorized`); `rpcErrorOf` resolves a host code through `HOST_ERROR_CODES` (falling back to `internal`) before
  mapping it; code-bearing ACP errors put the host code on `data.code` (with `sessionId` kept on not-found), and
  failures without a host code carry no `code`.
- **Notice codes are kebab-case:** `crash-dump`, `guard-blocked`, `handoff-document`, `handoff-failed`,
  `handoff-cancelled`, `database-archived`, `config-recovered`, `definition-reloaded`.
- **Every route answers with a named field.** Reading many gives `{ <resource plural>: [...] }` and reading one or
  changing a resource gives `{ <singular>: row }`; there are no bare arrays and no bare rows or views left. Changed
  shapes: `asset.list` → `{ assets }`, `config.agents.list` → `{ definitions }`, `form.list` → `{ forms }`,
  `form.answer` → `{ form }`, `workspace.list` → `{ workspaces }`, `search.messages` → `{ messages }`,
  `search.sessions` → `{ sessions }`, `session.continue` → `{ session }`, `session.gates` → `{ session }`. Routes
  that already answered a named composite (`session.open`, `workspace.files`, `{ changed }`, `{ cleared }`,
  `{ ok, sessionId }`, …) and the two fire-and-forget mutations (`notice.clear`, `acp.frame`, answering `{}`) are
  unchanged; route names are unchanged.
- **`SessionView` has one id field: `id`.** The duplicate `sessionId` (always equal to `id`) is gone from the
  session view and its schema; the `sessionId` on `session.update` / `session.watch` frames is the frame's own field
  and stays.
- **`search.messages` takes `within`, not `scope`.** The option on `Search.messages` (`MessageSearchOptions.within`)
  and the route input field are renamed so the settings layer's own name keeps its meaning; the type
  `MessageSearchScope` keeps its name.
- **`Log` has three levels.** `info(line)` joins `warn` / `error` (all three write to stderr; the listener banner that
  `TrpcServe.start` prints is `info` now). ACP's log lines use the `[acp]` prefix like every other component's
  `[component]`, and `acpStandardUpdatesOf` / `acpFrameUpdatesOf` / `replayUpdatesOf` take the injected `log`
  instead of writing to stderr themselves.
- **`Settings` layers name their file `where`**. `Layer.at`, `Settings`' second constructor argument and
  `SettingsScope.at` are `where` (`SettingsScope.where`), matching `SettingsWhere`.
- **Timestamps are named `*At`.** `SwapInput.at` is `swappedAt` (the swap's own timestamp, used for the archive
  row's `createdAt` / `updatedAt`); the mention-file cache entry in `Workspaces` renamed `at` to `scannedAt`. On the
  wire, in memory and in rows these are epoch milliseconds; metadata written to files (`host.json`, the app lock,
  crash dumps, `next-version.json`, bootstrap records) stays ISO strings.

### Added

- **Plugins can register their own translations.** `app.translator.register({ en: { "中文源串": "English" } })` takes a
  table per language (`Partial<Record<Language, Record<string, string>>>`); the key is the Chinese source string, so
  Chinese needs no entry. `t` looks up the registered tables first, then the built-in `en` dictionary (when the
  language is `en`), then the source string itself (warning once when a translation is missing). Register inside
  `install`: the registration goes through `app.record`, so `uninstall` takes it back (and two plugins registering
  the same string no longer take each other's entries away).

### Changed

- **`app.serviceNames` and `host.initialize.modules` name `credentials` and `search`.** Both are service names of
  their plugins now, so an app with those plugins installed reports them alongside `handoff`, `guard`, `mcp`,
  `upgrades`, `acp`, `trpc` and `tasks`.
- **All SDK text goes through the translator.** User-visible text — log lines, notices, errors thrown to callers,
  setting labels, ACP client text — is now a Chinese source string passed through `t(...)` (logs written in plain
  English, and the handful of English errors, are converted rather than kept bilingual); `app/translator/en.ts`
  carries the English for every source string the SDK writes, and a plugin-local translator forced to `en` (the
  `Plugins.english()` path) is gone. Model-facing text — tool descriptions, what a tool hands back to the model,
  prompt templates, `scan-guard` verdicts, the endpoint and model descriptions in `factory/` — stays English: it is
  model input, not interface.
- **Setting labels come out translated.** `Settings.register` keeps a Chinese source `label`; `Settings.rowsIn`
  translates it for the layer's language (`Settings` takes a `translatorAt(where)`, `SettingsPlugin` passes
  `app.translator.at`), so `settings.get` and `settings.set` hand the client a label in the current language and no
  client has to guess.
- **`JSONC` parse errors are translatable source strings.** `JsoncError` carries `source` (and optional `params`)
  instead of a ready-made English `message`, so the settings layer translates both the wrapper sentence and the
  reason inside it.
- **One source per zod schema.** `settingRowSchema` now lives in `plugins/settings/Settings.ts`
  (`SettingRowWithLayer = z.infer<…>`), `pluginRowSchema` / `pluginsResultSchema` in `plugin/Plugins.ts`
  (`PluginRow` / `PluginsListing = z.infer<…>`), and `plugins/models/records.ts` carries
  `endpointRowSchema` / `modelRowSchema` / `imageModelRowSchema` (`z.looseObject`, pinning `id` only) —
  `routes/settings.ts`, `routes/plugins.ts` and `routes/models.ts` import them instead of copying the shapes.
  Routes without an input use `.input(z.void())` throughout (the last `z.object({})` ones — `session.watch` — are
  done), so a stream with no input is subscribed with `undefined`.
- **Narrower constructor dependencies.** `TrpcServe` takes `TrpcServeDeps`, `AcpServe` takes `AcpServeDeps` and
  `Images` takes `ImageDeps` (all `Pick<App, …>`) instead of the whole `App`; `AcpServices` carries the injected
  `log`. `Workspaces`, `Credentials` and `resolveModel` mint their ids with `app.ids.next()` rather than
  `randomUUID()` (`CredentialsDeps` and `ModelDeps` gained `ids`; `packages/host/src/acp/pipe.ts`'s connection id is
  not an app id and stays as it is).

### Fixed

- **A session's update stream survives a definition reload.** `Sessions.restart` swaps the live `Session` for a new
  one; `Sessions.updatesOf` — and with it `session.update` and ACP session updates — now follows the session into the
  new `Session` instead of ending at the swap: it emits an `_session` frame carrying the new view (`alive: true`) and
  keeps streaming. The stream ends with the same closing `_session` frame as before (`alive: false`, or `session:
  null` once the row is gone) only when nothing takes over: `session.close`, `session.delete`, or a restart whose
  wake fails.

## [2.0.0-alpha.14] - 2026-12-21

### Breaking

- **The `@ai-zen/agents-sdk/host` subpath export is gone.** `pathsFor`, `resolveDataRoot`, `Paths`, the version-pin
  functions and `SDK_VERSION` / `Versions` are exported from the main entry; `hostVersion` / `hostVersions` moved to
  `@ai-zen/agents-host`.
- **`app.install(plugin)` is `app.use(plugin)` now** (the plugin's own `install(app)` method is unchanged).
- **`streamOf` and `Sessions.watch()` are removed.** `HostStream` / `HostStreamEnd` live in `server-client`;
  the ACP plugin reads `Sessions.updatesOf()` directly.

### Changed

- `src/host/` is gone: `paths.ts` → `app/paths.ts`, `versionPin.ts` → `plugins/upgrades/versionPin.ts`, the isolation
  test → `server-client/isolation.test.ts`.
- User-visible messages are written in a plain, professional tone (Chinese and English alike).

## [2.0.0-alpha.13] - 2026-12-21

### Breaking

- **The procedure tables are gone.** `procedure()`, the per-domain `procedures.ts`, `mergeProcedures`,
  `builtinProcedures`, `builtinHandlers`, `HandlersOf`, `ProcedureTable`, and the `procedures` / `handlers` options of
  `listen()` are removed.
- **Routes are tRPC route definitions now.** Each domain / plugin has a route table under
  `src/plugins/trpc/routes/*.ts`: `hostProcedure.input(zod).output(zod).query / .mutation / .subscription`.
  The exported tables are named `*Routes` (`sessionRoutes`, `handoffRoutes`, …). `*Controller`, `Controller`,
  `ControllerEntry`, `query` / `mutation` / `subscription`, `Controllers`, `builtinControllers`,
  `builtinControllerNames`, `HostApiRouterOptions` are removed. Plugins register their table with
  `app.routes.push(...)` (`app.controllers` is gone); a duplicate route name follows tRPC's merge (later one wins)
  instead of throwing.
- **ACP moved to `src/plugins/acp/`.** `AcpExit` → `AcpServe`, `acpExit()` → `acpServe()`. The
  `@ai-zen/agents-sdk/acp` subpath export is removed; `acpServe` / `AcpServe` are exported from the main entry.

### Added

- `hostProcedure`, `hostStream`, `HostRoutes`, `createHostApiRouter`, `hostRoutesOf`, `routeNames`, `builtinRoutes`.
- `Models` service (`app.models`); `settingsViewOf` / `settingsRowsOf` / `writeSetting`;
  `createDefinition` / `updateDefinition` / `removeDefinition` / `resetDefinition`.
- **`exec`: `timeout` is capped at 10 s** (`MAX_EXEC_TIMEOUT_MS`); longer requests fail and point at `async_exec`.

### Changed

- **Logic that sat in route handlers moved into the services**: `Sessions.setPinned` / `inboxOf` / `clearInbox` /
  `setGates` / `continueRun` / `open` / `retitle` / `watchAll` / `wireRowOf`, `modules/settings/writes.ts`,
  `modules/definition/writes.ts`, `Models`, `Mcp.listServers` / `saveServer` / `removeServer`, `mentionFileList`,
  `Guard.of(app)` / `Upgrades.of(app)`. Route handlers only read input, call a service and return the result.
- `listen()` takes `{ app, host, port, discoveryFile, version, dataRoot }` only.
- User-visible messages cleaned up: no bare `this/that + classifier` wording.

### Removed

- Explanatory comments; only short notes on real pitfalls remain.
- Zero-reference exports, unused imports / parameters and five dead scripts.

## [2.0.0-alpha.12] - 2026-12-20

### Breaking

- **The package is rebuilt for the second data generation.** Every file it writes sits under
  `<data root>/v2/` (the SQLite database, `settings.json`, `agents/`, `skills/`, `memory/memory.md`,
  `plugins/`, `plugins.json`, asset bytes, `run/*`, `logs/`). SQLite's `PRAGMA user_version` records
  the generation (2): a database with any other value is refused — not archived, not rebuilt — and
  the schema version lives in the database's `meta` table. An agent definition carries `"version": 2`
  and a data-root one without it, or with another value, is refused. Nothing at the top of the data
  root is read, migrated or renamed. The two session tables are `session_messages` /
  `session_inbox` (were `messages` / `inbox`).
- **Procedures regrouped: `config.*` is gone, `models.*` and `settings.*` are in.** Endpoints, text
  models and image models are three store groups exposed as `models.endpoints.*`, `models.text.*`
  and `models.image.*` (fourteen procedures: list, create, update, delete, and `reset` for both model
  kinds). Preferences are `settings.get` / `settings.set`. `config.json` is neither read nor
  migrated nor touched: factory rows live in code (`src/factory/`, injected through `AppDeps.seed`)
  and cannot be deleted, user rows live in the store, and list reads merge the two by id.
- **`App` is composed from injected services, and there is no model fallback.** `AppDeps` takes
  `store`, `blobs`, `paths`, `seed`, `settings`, `clock`, `ids`, `log`, `fetch`, `serve`, `versions`
  and `launcher`; `AppDeps.model` / `App.model` are removed, so the three-level model resolution is
  the only way to a model. Reads of `process.env`, `Date.now()`, `process.stderr` and `fetch` in the
  SDK go through those cells.
- **Plugins own each capability, and the app installs none.** The source tree is split into
  `src/modules/<domain>/` (asset, config, credential, definition, form, models, notice, search,
  session, settings, translator, workspace) and `src/plugins/<plugin>/` (builtin-tools, skills, mcp,
  handoff, guard, async-tasks, user-tools, peer-sessions, auto-refresh, crash, scan-guard, trpc,
  upgrades, unknown-tool-hint); the host decides which plugins to install. Permissions have three
  dimensions (`tools` / `skills` / `mcps`): the `subagents` dimension and the `_subagent` variants
  are gone.
- **Sub-agent-as-tool is removed; delegation runs through peer sessions.** `plugins/subagents`,
  `CallSkillSubAgentTool`, the `sub-agents/` directory and the factory sub-agent definitions are
  gone. A session opened by another one (the `child` shape) keeps all four peer-session tools:
  child sessions may open sessions as well — there is no depth limit any more (it used to be one
  level) — and an answer still goes to the direct parent (`lineage`). The tool descriptions no
  longer say "one level".
- **The built-in tool set is twelve tools.** Ten that `exec` covers were removed (`ls`, `glob`,
  `find_text`, `exist`, `copy`, `mkdir`, `rename`, `rm`, `download_file`, `sleep`). What remains:
  `cwd`, `read`, `inspect_file`, `write`, `edit`, `batch_edit`, `exec`, `spawn`, `view_image`,
  `generate_image`, `async_exec`, `async_timeout`. Skills, MCP and peer sessions contribute their
  tools from their own plugins.

### Added

- **Settings domain: two layers, a registry, eleven core cells.** `<data root>/v2/settings.json` and
  `<project>/.ai-zen/settings.json` (JSONC; the project file overrides the data root per cell). A
  cell is registered with key, type, allowed values, default and a label; `settings.get` returns each
  row with its `layer` and `settings.set` writes one cell to one layer. Core cells:
  `language`, `autoTitle`, `maxToolOutput`, `abortedMessageStrategy`, `abortedToolRoundStrategy`,
  `defaultAgent`, `defaultModel`, `defaultMigrationModel`, `defaultImageModel`, `namingModel`,
  `viewMode`. `viewMode` is new — the terminal client's display mode, `detailed` / `brief`, default
  `detailed`. Unknown keys are named once, a broken file falls back to defaults untouched, and
  plugins can register cells of their own (`autoRefreshTools`).
- **Credential domain.** `app.credentials` mints tokens and stores only their SHA-256 digests; the
  plaintext is returned once from `create()`. A local instance writes `<data root>/v2/run/token`.
- **User plugins.** `<data root>/v2/plugins/<id>/` is discovered and loaded in `App.start()`, with
  enable state in `plugins.json` and the two procedures `plugins.list` / `plugins.setEnabled`. An
  install that throws rolls back the registrations it made; factory plugins cannot be disabled.
- **Crash module.** On `agent.failed` the messages as they stand are written under
  `<data root>/v2/logs/crash/` and one permanent notice per session says where.
- **Scan guard.** An `exec` / `async_exec` / `spawn` command that scans the whole disk, or recurses
  without excluding `node_modules`, is refused with a reason that tells the model what to change;
  the `ALLOW_NODE_MODULES` literal in the command is the escape hatch.
- **Auto-refresh plugin.** The `autoRefreshTools` cell chooses when freshly discovered tools, skills
  and MCP servers become visible: `inner-loop-start` (default: re-read before every request),
  `outer-loop-start` (when the agent is woken next) or `off` (only via `workspace.reload`).
- **Unknown-tool pipeline and `mcp__<server>__<method>` aliases.** The SDK exposes an `unknownTool`
  pipeline (`app.pipeline("unknownTool")`); the hint plugin answers a model call to a tool that is
  not on the list, and resolves
  `mcp__<server>__<method>` calls against the configured MCP servers (longest-prefix match, same
  two-dimension permission check as `call_mcp_tool`). `call_mcp_tool`'s description says so too.
- **ACP additions.** `configOptions` for model and reasoning effort; `session/new` and
  `session/resume` accept `systemPrompt`; `session/delete`, `session/set_title`, `tool_call_update`,
  and `replayFrom` on resume; image blocks in and out; forms surface as `elicitation/create` and a
  connection without form capability answers cancel. `_notice` / `_session` were renamed `notice` /
  `session_info_update`, and `session_info_update` is new. The host reports `usage_update` once per
  turn (used = last request's `prompt_tokens`, size = the model's `contextWindow`) and
  `subagent_update` when this session's child sessions appear, change or are deleted. ACP is an
  exit plugin (`app.acp` accepts several connections).

### Changed

- **The factory model catalog is re-read from both `/models` responses (2026-12-18).** OpenCode Go
  went from 36 entries to 37 and the catalog keeps 21 of them: `glm-5.4`, `minimax-m4` and
  `deepseek-v4.1-flash-fast` are new and in; `kimi-k2.7-code` is gone upstream and is out;
  `step-5-preview` shipped as `step-5` (same vendor, same 1M/65536 window, so the id follows);
  `deepseek-v4.1-flash` is the December 14 revision (name `DeepSeek V4.1 Flash 1214`);
  `minimax-m3.1-flash`'s output limit is 524288 (was 512000); `longcat-2.5` declares `vision`;
  `kimi-k3` and `minimax-m3.1-flash` now carry the effort levels upstream advertises for them.
  DeepSeek's own endpoint lists two models: `deepseek-v4-pro` (text-only, `low`/`high`/`max`) joins
  `deepseek-flash`, taking the factory to 30 text models. Every added or changed row was checked the
  way `factory/opencode-go.ts` demands — the real SDK, real builtin tool declarations and a live
  endpoint: one tool call out, its result fed back, a text answer to close (the three new rows, the
  renamed one, `deepseek-v4-pro`, `deepseek-v4.1-flash`, and the two rows that gained levels).
- **OpenAI and Zhipu rows brought up to models.dev (2026-12-18) — without a live round trip.**
  Neither endpoint's own `/models` can be reached from this machine (OpenAI answers 403
  `unsupported_country_region_territory`, Zhipu wants an `Authorization` header and no key is
  configured here), so these rows come from models.dev and carry no probe: `gpt-6.3-astra`
  (12-11, flagship, audio input), `gpt-6.2-sol` and `gpt-6.1-terra` join the OpenAI list, and
  `glm-5.4` (11-23) joins Zhipu's; `gpt-6.3-astra` and `glm-5.4` become their endpoint's `primary`.
  The three older OpenAI rows lose `off`/`minimal` and gain `xhigh`/`max` — models.dev's
  `reasoning_options` for them today is `low/medium/high/xhigh/max` (plus `none`, written `off`,
  for `gpt-6-luna` and `gpt-6.1-terra`). 30 text models in the factory, now 34.
  The factory's image models grow from three to four: `gpt-image-2` on the OpenAI endpoint. Its
  `defaultSize` is `1024x1024` and no `defaultQuality` is written — models.dev carries neither, and
  neither was checked against the live endpoint, which this machine cannot reach.
- **One waiting slot per form, one de-dup for the handoff question.** `Forms.waiting` is a single
  resolver per form again: only a newly created form (`created: true`) registers one, and a caller
  that arrives on a form somebody else asked for (`created: false`) gets `undefined` instead of that
  other form's answer. With one waiter per form the handoff side needs one de-dup cell instead of
  two — `asking` now holds the whole trip (ask, wait for the answer, act on it) and `running` is
  gone, so two soft-line hits still hang one form and start one handoff. Answering "no handoff" no
  longer rewrites `autoHandoff: false` on the session row: the question is only asked while that
  switch is already off.
- **A handoff trip that fails is reported once.** Two soft-line hits in a row share one trip (they get
  the same promise back), and each hit used to attach its own `catch`, so a single failure pushed two
  identical `handoff_failed` notices. The notice is now attached to the trip itself (`reportOnce` in
  `plugins/handoff/Auto.ts`), keyed on that promise: one trip, one notice.
- **A child session's answer comes back to the session that created it — restored, 2026-12-15.** The
  old host did this (`reference/agents/packages/sdk/src/runtime/AgentRuntime.ts:453`, hung on the
  same `idle` fact at `:290`) and `dev-docs/prd/00-frame.md` rule 1 counts code that really ran as
  a source of requirements, so it is back: on `idle`, the host posts that turn's answer (the text as
  it was written, untruncated) to the session that created this one — once per answer, keyed on the
  answer's own message id and never on its text — and logs one `warn` line when that creator is
  gone. Four cases report nothing: the session row is gone, the session was not opened by another
  session (`lineage === null`, its reader is the human), the turn produced no text answer, or that
  answer was already reported. The four peer-session tools now say two cases instead of one: a
  session I created answers me on its own — `post_message` returns `{ accepted: true, owned: true }`
  and every answer it gives is delivered to me as a message from it, nothing to poll and nothing it
  has to remember; a session I did not create answers the session that created it, not me
  (`owned: false`) — nothing comes back on my side, `read_session_status` is how I see what it
  said, and a reply has to be asked for in the message itself. Delivery still promises nothing
  about the future: whether or when that session acts on a message is not promised, and that the
  answer comes back is a fact about the mechanism, not a promise that it answers. Nothing on the
  host's procedure surface changes: `owned` lives only in a model-facing tool result.
- **Changing a model or endpoint takes effect at once.** `writeCatalog` reloads the in-memory
  configuration after writing (`app.config.reload()`) and refreshes live sessions
  (`Sessions.refreshModels()`): the same session keeps running with a newly resolved model object
  for the same model id (key, base URL, headers, default params; `agent.params` comes along) with no
  rebuild — queue, history and gates stay untouched. `workspace.reload` calls it after re-reading
  the config, before reassembling tools. Before, the config was only read at start and on explicit
  reload, so a new key took effect on the next wake while already-awake sessions kept the old one.
- **A live session's tools are replaced in place, and the sent list stays frozen.** A session keeps
  the tool declarations it sent (`agent.sentTools`, `ToolDeclaration`); a refresh replaces what can
  be dispatched (`agent.tools`) and records the difference, which the model sees as an appended
  hidden `user` message (`sessionTools` table) — so a tool change no longer rewrites the request
  prefix. `workspace.reload` forgets and re-discovers each source for that directory, reports the
  projects it did not refresh, and reassembles live sessions' tools.
- **Session history is written once, at creation.** The system prompt rows and the user-level memory
  (`<data root>/v2/memory/memory.md`, one hidden system message) are persisted when the session is
  created and read back from the store afterwards: editing a definition affects only new sessions,
  and a handoff keeps the header (`keep`) while the old rows stay in the old session. Whether the
  history owes a round is asked of the kernel's `keepsAbortedAnswer`.
- **`session.push` takes `source` as a free label** (it was `session` | `background`).
- **The SDK test suite runs in about half the time.** Two vitest workers, a 5 ms poll in the test
  bed, and ACP tests waiting for `serve()` to settle instead of fixed sleeps took the suite from
  ~37 s to ~19 s (72 files, 533 tests).

### Removed

- **The `./send` and `./relay` subpaths.** Both existed for the host CLI alone: `./send` held the
  second half of `agents-host send`, `./relay` held the two modules behind `serve --relay`. Neither
  had a caller inside the SDK, a test of its own, or a consumer in the `cli` repo, so both moved
  into `packages/host/src/send/` and `packages/host/src/relay/` — and `@ai-zen/agents-relay` moved
  with them (out of this package's `dependencies`, into the host's `devDependencies`, which is where
  a bundled package keeps everything). Nothing on the wire changes: the five frozen tables are
  byte-for-byte the same, and the two procedures `send` calls (`session.list` and `session.push`)
  were not touched.
- **`createHostLifecycle` from `@ai-zen/agents-sdk/host`.** A one-line alias for
  `new HostLifecycle(deps)` with a single caller — `serve` in `packages/host/src/cli.ts`, which now
  constructs the class itself. `HostLifecycle` and `lifecycleHandlers` stay.
- **`Forms.ask()`** — the non-awaitable "hang a form, wait for nobody" entry. Both places that ask
  for a form (the handoff question and MCP elicitation) wait for an answer, so nothing ever called
  it; `Forms.askAwaitable` is now the only way to hang a form, and that is what the class documents.
- **The sub-agent tool in the SDK**, the old `config.*` procedures and `config.json`, and ten
  built-in tools — see Breaking above.

## [2.0.0-alpha.11] - 2026-12-09

### Added

- **`wake_session`: a fourth peer-session tool.** None of the other three could start an agent, so
  after a host restart every stored session reported `alive: false` and `post_message` could only
  answer `dead` — work that was finished stayed finished. `wake_session({ sessionId, message? })`
  reads the session row, prepares the same materials as the host's `agent.wake` procedure and calls
  `runtime.wake()`. Waking a session that is already running does not restart it; the message that
  came with the call goes through the same delivery path as `post`, and an agent that came up
  without accepting that message is reported as `delivered: false`. A session that is not there is
  `found: false`.

### Changed

- **`read_session_status` reads the store when a session is not in memory.** `AgentRuntime.status()`
  only looked at the registry of live agents, and a host that has just restarted has an empty
  registry — so a session whose row and messages were both in the store came back as "no such
  session", and the `alive: false` value (`the session is there, nothing is picking its messages
  up`) had never been produced by anything. `RuntimePorts.nameOf` became `stored(sessionId)`, which
  answers three things at once: the name, an excerpt of the last message, and whether the row
  exists. `status()` falls back to that port: present → `found: true` with `alive: false` and
  `status: null` (no agent means no busy/idle reading, and `idle` is not a stand-in for it), absent
  → `found: false`. `post` and `labelOf` read the same port.
- **`read_mcp_resource` and `call_mcp_tool` finish in one place.** Both tools repeated the same
  ending, so the result of one call is assembled once instead of twice.
- **The `spawn` tool drops its 500 ms fallback timer.** The tool already answers by its result; the
  timer only added a delay that could outlive the call.

### Removed

- **Two blocks written for situations that no longer exist**: releasing factory skills, and
  migrating a configuration written by an older release.
- **Members nothing called, one layer of pure forwarding, and one block duplicated twice**
  (`ConfigManager`, `testing.ts`).

## [2.0.0-alpha.10] - 2026-12-04

### Changed

- **An attachment section that already carries its bytes is sent as-is.** The transport step used to
  read every referenced asset back out of the asset store and re-encode it on every single request;
  now a section whose `image_url.url` (or `file_data`) is already filled, on an endpoint that does
  not want a `file_id`, and for a model that accepts images, goes out untouched. Two consequences:
  what is sent no longer depends on the asset row still existing (the bytes are in the message), and
  a request no longer re-reads and re-encodes every image in the history. Rebuilding is now what the
  PRD calls it — a fallback for a shape mismatch (Files API, a non-vision model, an empty url).
- **`file_id` is reused per endpoint.** The vendor file id is the product of one send, so uploading
  the same bytes to the same endpoint again only buys a new id — and a new id breaks the prefix that
  prompt caching depends on. Ids are now remembered per `<assetId>@<endpointId>` and reused; a new
  endpoint still uploads.
- **`too_many_peers` is gone.** It was a structured rejection nothing ever produced, and it told the
  model that a concurrency limit exists when there is none.

## [2.0.0-alpha.9] - 2026-12-04

### Added

- **`SILENT_LOG` is exported.** Consumers that take an optional `LogSink` used to have to write
  their own no-op sink for the default; the one this package already uses internally is now public,
  so there is still exactly one definition of "do not log".

### Changed

- **A peer session answers the session that created it, not whoever posted.** Every reply a child
  session gives is delivered to its creator as a message from it — one message per answer, on their
  own, with nothing for the child to remember and nothing for the creator to poll. `post_message`
  keeps its freedom, but it no longer implies an answer: posting to a session you did not create
  means its replies go to *its* creator, so a reply has to be asked for in the message itself. The
  creator is also told when a child is gone (`session-gone`), so it never waits for an answer that
  cannot arrive. `post_message`'s result gained `owned` (whether the target is a session the caller
  created), which is the one fact that decides whether an answer comes back.

## [2.0.0-alpha.8] - 2026-12-04

## [2.0.0-alpha.7] - 2026-12-04

### Breaking

- **A model is now an instance of a dialect class plus one row of facts, not a class per model.**
  `ModelDefinition.family` is required (`openai-chat`, `openai-responses`, `deepseek-chat`,
  `zhipu-chat`, `opencode-go-chat`, `opencode-go-responses`); a missing or unknown family is a
  `config_invalid` error rather than a guess from the endpoint.
- **`ModelDefinition.defaultParams` and `AgentDefinition.modelParams` are `ChatParams`.** Provider
  keys (`thinking`, `reasoning_effort`, `provider_options`) are no longer written into config: the
  dialect translates a level into whatever that family spells.
- **`reasoningPresets` retired** — `reasoning-presets.json`, `PresetService` and the level-to-patch
  table are gone. A model declares the levels it accepts in `reasoningLevels`; the menu is that list.
- **`createModel` returns `{ model, params, client }`** (`client` is the bare client for auxiliary,
  non-streaming requests such as session naming).

### Changed

- **Image models are factory entries the user can take over (`ImageModelDefinition.custom`).**
  `syncManagedConfig` used to treat `imageModels` exactly like text models: every row on a catalog
  endpoint was replaced by the factory copy on each load. Image models carry no code-only facts —
  no family, no window, no level list; the name, endpoint, default size and quality are all things a
  user can type. So ownership moves onto the row itself, not onto the endpoint: a row the user has
  touched (`custom: true`) is never replaced again, and until then the factory copy keeps coming
  from code, so a release can still fix a default size or add a new image model for existing users.
- **Factory agent definitions no longer pin a model.** `DEFAULT_AGENT_DEFINITION.modelId` is gone and
  `ensureDefaultAgent()` no longer backfills it, so the default agent resolves to
  `AppConfig.defaultModel` — the third level of the resolution chain. Definitions that already carry
  a `modelId` keep it: that is what the user actually runs, not something we should rewrite.
- **`opencode-go`'s primary model is `deepseek-v4.1-flash`** (it was `qwen4-max`). Picking that
  provider in first-run onboarding lands on DeepSeek.

### Added

- **`PeerSessionActivity` gained `queued`.** `read_session_status` used to answer only "working" or
  "idle" from `agent.state`; with core's third state it can now say "messages are stacked up over
  there and nobody is taking them" — a different situation for the calling model, because nobody on
  its side can resume that session and waiting is pointless.
- **Three families.** `MessagesModel` joins the two: same gateway also serves `/messages`
  (probed: claude / deepseek / glm / gpt all 200), and on that face thinking comes back as a content
  block whose `signature` must be echoed verbatim — 1124–1284 bytes for claude. `opencode-go:claude-haiku-5-5`
  now uses it (`anthropic-messages`).
- **Two families.** `ChatCompletionsModel` (285 of 326 providers speak this shape) and
  `ResponsesModel`. The second one exists because chat-completions tool messages only accept text
  parts, while `function_call_output` accepts images and files — so a tool result that carries an
  image is legal there and would have been a rejected request on the other face.
- **Media in tool results is projected per face.** The chat face moves it into the following user
  message tagged with the call id; the Responses face inlines `input_image`.
- **OpenAI models go through the Responses face** (`openai-responses`, and `opencode-go-responses`
  for the two Luna models on the gateway, which exposes `/responses` too).
- **A model row is owned by code if its endpoint is in the built-in catalog.** `custom: true` is
  gone: ownership is `isCatalogEndpoint(endpointId)`, not a flag a user can set. Catalog models
  (name, wire name, family, window, limits, modalities, levels) are rebuilt from code on every
  start; rows on endpoints the catalog does not know (self-hosted gateways) are the user's and are
  kept. Adding or editing a catalog model is a release, not a config action.
- **Old configs are upgraded once**: a model that matches a factory model by id adopts the factory
  family (and levels) during normalization, and its parameters are migrated (`reasoning_effort` →
  `reasoningLevel`, `thinking: { type: "enabled" }` → `high` — DeepSeek documents thinking as
  on-by-default at `high`, so that is the same request). User-created models are left alone and fail
  loudly.

## [2.0.0-alpha.6] - 2026-11-30

### Added

- **`SDK_VERSION`** — the package version as a constant, exported from the package root, for the same
  reason `CORE_VERSION` exists: this package is inlined into client bundles and has no
  `package.json` to read at runtime. A test in `@ai-zen/agents-host` asserts it matches the real one.

## [2.0.0-alpha.5] - 2026-11-30

> Follows the kernel's event rename: the runtime forwards kernel events under their own names, so the
> forwarding table and every `event.type === …` check moved with it.

### Changed

- **The forwarded event list is the kernel's** — this package relays `start`, `stop`, `kill`,
  `abort`, `idle`, `working`, the four `inbox-*` switches, `outer-loop-*`, `inner-loop-*`, `tool-*`,
  `unknown-tool`, `sub-agent-*`, `inbox-*`, `message-*`, `delta`, `request-ready`, `request-open`,
  `response-finished`, `denied`, `failed` and `observer-failed` under those names.
- **The queue switches are `pauseInboxOutput` / `resumeInboxOutput` / `isInboxOutputPaused`** — the
  handoff and guard plugins call the renamed methods.

## [2.0.0-alpha.4] - 2026-11-30

> One gap closed: a factory endpoint missing from `config.json` is now added back at startup. The
> model list was always managed as a whole, so a factory release that brought new models could leave
> them pointing at an endpoint that was never in the file — visible in every picker, failing only
> when a request was actually made.

### Added

- **`withFactoryEndpoints()`** — every factory endpoint whose id is absent from the configuration is
  appended in factory order with an empty `apiKey`, while endpoints that are already there keep every
  field: keys, `capabilities`, user-added `headers`. A user-created endpoint stays where it was, in
  front of the ones added back.

### Changed

- **`syncManagedModels()` → `syncManagedConfig()`** — it now looks after two managed lists, models
  (with image models) and endpoints, so the old name had stopped describing it.

## [2.0.0-alpha.3] - 2026-11-30

> Two protocol layers moved under this package and one provider was added on top of it. MCP went to
> v2, which deleted the 1.x task side-channel and left tasks on the extension track; MCP also
> learned to ask the user a question mid-call. OpenCode Go arrived as an endpoint with nineteen
> models. The rest is a long tail of wire correctness: schemas that strict mode rejects, images
> larger than any provider accepts, a session identifier that some providers require.

### Added

- **MCP client v2** — `@modelcontextprotocol/client` and `@modelcontextprotocol/core` at `2.4.x` in
  place of `@modelcontextprotocol/sdk` `1.29.0`.

- **MCP tasks on the official extension** — `io.modelcontextprotocol/tasks` (beta, headed for the
  core spec) through `@modelcontextprotocol/ext-tasks`, one task session per connection
  (`McpTaskBridge`). `call_mcp_tool` lost its `task` parameter: the preference now comes from the
  catalog's `execution.taskSupport` (`required` proposes, `optional` prefers, `forbidden` does not
  ask), and the server decides in its own reply whether to answer or hand back a handle.
  `get_mcp_task_result` waits for it, `cancel_mcp_task` lets the server decide whether it can stop,
  and a terminal state is delivered to the session that asked through `McpTaskNoticePort` —
  intermediate states are not. A handle lives in the process: after a restart an old task id
  answers "no such task".

- **MCP elicitation** — a server can ask the user for a table in the middle of a tool call.
  Connections declare `capabilities.elicitation.form` (only the form kind: the `url` kind needs a
  browser surface that does not exist yet) and `elicitation/create` is translated into the host's
  own question, answered with the same three states. With nobody able to answer — a one-shot agent,
  a sub-agent, `runOnce` — or for the `url` kind, the answer is `cancel`; an asker that throws also
  yields `cancel`, so the call is not left hanging. The 2026-07-28 era settles `input_required`
  inside this package (collect, then resend with `requestState`), so `client.callTool()` still
  returns an ordinary result.

  Correction, 2026-12-13: this release does not implement elicitation, and the entry above
  describes a capability the code does not have. The file header of
  `packages/sdk/src/mcp/McpConnections.ts` states that this layer does not do elicitation: no
  `elicitation` capability is declared and `elicitation/create` is not handled. The handshake
  stays at the 2025-11-25 generation (`packages/sdk/src/mcp/McpTaskBridge.ts:50`), and a server
  that asks for a table in the middle of a tool call is answered `cancel` by the client library's
  own fallback.

  Restored, 2026-12-15: elicitation is implemented, so the entry above holds again. The layers are
  `packages/sdk/src/plugins/mcp/McpConnections.ts` (declares `capabilities.elicitation.form` and
  answers `elicitation/create`), `McpElicitation.ts` (the server's `requestedSchema` turned into
  the host's one table, hung on the session behind the call, three states back) and `mcpTools.ts`
  (which session is in flight). The handshake still stays at the 2025-11-25 generation, so the
  2026-07-28 `input_required` rounds are wired but not reachable; nobody able to answer — a one-shot
  agent, a sub-agent, a deleted session — is still answered `cancel`, never `decline`.

- **MCP skills in the manifest** — `@modelcontextprotocol/client` ships `ext/skills` (SEP-2640), so
  `load_mcp` now lists the skills a server publishes (uri, frontmatter, attached files). Reading
  them needs no new tool: the bodies are `resources/read` and `read_mcp_resource` already does that.
  A malformed entry is skipped with one warning instead of hiding the whole server's skills.

- **OpenCode Go** — the subscription endpoint (`opencode.ai/inference/go/v1`) with nineteen models,
  collected by hand from `GET /models` and kept only where a real tool round completes. It needs a
  stable `x-opencode-session` on every request, which the endpoint now declares through
  `providerSessionHeader`. Each model carries its own reasoning preset; the two Luna models also ask
  for a reasoning summary, without which the endpoint returns encrypted reasoning only and no client
  can show anything.

- **`providerSessionId`** — one per live agent, sent in the header an endpoint names. Some providers
  route and cache on a stable conversation identifier. `createModel` / `createAgent` accept it and
  mint `az-<uuid>` when absent, `useModel()` keeps it across a model switch, `AgentRuntime.wake`
  passes the session id (stable across restarts), and both sub-agent paths get their own rather
  than sharing the parent's. `shared/clientInfo.ts` holds this client's own name, version and user
  agent.

- **`ModelDefinition.primary`** — the model an endpoint lands on when only the provider was chosen.

- **An image size floor** — neither side may exceed 8192 px. `shared/imageSize.ts` reads only the
  file header (PNG `IHDR`, JPEG `SOFn`, GIF screen descriptor, the three WebP variants) and
  `fileToContentSection()` refuses before the image leaves the process, naming the file and the
  size. Rejecting rather than scaling keeps this to a few bytes: scaling needs an encoder, and the
  decision point stays the same one if that ever arrives.

### Changed

- **All twenty-two builtin tool schemas are strict-compliant.** Hosting `strict: true` obliges every
  object level to carry `additionalProperties: false` and every declared property to be `required`.
  Twelve of them did not, and the whole request failed: `gpt-5.6-luna` / `gpt-6-luna` could not
  finish a single tool round and `claude-haiku-5-5` answered 400. Optional parameters are now
  "required but nullable" and the implementations treat `null` as absent; `call_mcp_tool.arguments`
  became JSON text, since strict mode cannot declare an object with arbitrary keys. A guard test
  (`strictSchemas.test.ts`) turns red when a new tool misses either rule.

- **Factory thresholds follow the window**: handoff at 40%, guard at 80%.

- **Internal deliveries are `high`** — background tool results and the "go read the document"
  instruction after a handoff no longer queue behind a chain of tool calls. `low` is kept for
  external notifications that do not exist yet.

- **Tool descriptions describe only their own tool** — no "use X instead", no "call Y first". The
  tool list is disclosed per agent, so naming a tool the reader does not have sends it down a path
  that cannot work.

- **The one-shot tool list lives in one place** (`scope/plugins/oneShotTools.ts`). `createAgent` and
  the sub-agent path build from it; the skill sub-agent strips with the same list. It used to
  inherit the parent's tools untouched, which is how `async_*` ended up in an agent that closes
  before their results can arrive.

- **Factory config declares `language: "en"`**, the same language the client's factory value uses.

- **Handoff posts an instruction after the swap** — the new session is told to read the handoff
  document, instead of relying on the user to say it.

- **MCP connections negotiate the protocol version on connect**, so the 2026-07-28 features
  (elicitation, skills) are only used where the server announced them.

  Correction, 2026-12-13: connections do not negotiate. `McpConnections.ts` passes no second
  argument to `new Client` (`packages/sdk/src/mcp/McpConnections.ts:410`), so the client library's
  default `versionNegotiation: 'legacy'` applies: the handshake is the `initialize` exchange and
  `getProtocolEra()` always answers `'legacy'`. A server that speaks only the 2026-07-28 generation
  answers `-32601` and cannot be connected at all, and the task capabilities of a modern-era
  server are read from the 2025-era `capabilities.tasks`.

### Removed

- **`allowed-tools` in skill frontmatter** — it never took effect. The tools a skill sub-agent gets
  are decided by the assembly step, not by the skill's own declaration.

- **`@ai-zen/agents-testing`** — it only forwarded to the packages it re-exported.

## [2.0.0-alpha.2] - 2026-11-23

> Follows `@ai-zen/agents-core` `5.0.0-alpha.2`, and it is a major bump for the same reason the
> kernel's was one: this package used to be business logic sitting on `send()`. A handoff awaited
> the round it had started, a sub-agent awaited the agent it had built, auto-migration reacted to
> "this round ended". None of that survives — a resident session has no "deliver and wait" any
> more, because any other party can push it from idle to busy — so the same behaviour had to be
> rebuilt on facts instead of promises.
>
> Rebuilding it is what split the package in two. The **capability face** is what `1.1.0` already
> was: `Scope` with its five capability sources behind `allInOne()`, `PermissionEvaluator`, the
> configuration and definition repositories, model resolution, `createAgent` / `SdkAgent`, handoff.
> The **runtime** is what the package never had: the thing that keeps those agents alive and lets
> them talk to each other. The line between the two halves is the line the package is now measured
> by — the runtime is the only place that knows who is alive, who knows whom, and when to build and
> when to tear down, and it still imports no host.

### Added

- **`AgentRuntime`** — one resident agent per session, with `wake(sessionId, materials)`
  (idempotent; concurrent calls share one assembly), `post({ from, to, content })`,
  `status(sessionId)`, `openPeer({ from, prompt, agentId?, modelId?, label? })`, `kill(sessionId)`,
  `close()`, `observe(listener)` and the snapshots `get` / `sessionOf` / `aliveOn`. It waits for
  nobody: a delivery is what wakes a session, and there is no "one run" object to settle. Its facts
  are a discriminated union — `resident:appeared` / `resident:gone` of its own, `scope:appeared` /
  `scope:refreshed` / `scope:gone` from the container registry, and every kernel event of every
  agent unchanged in name and payload with the `sessionId` added.
- **`Scopes`** — containers live by directory: one per `cwd`, built on first use, shared by every
  session working there, with `for(cwd)`, `dispose(cwd)`, `refreshAll()` and `disposeAll()`.
  `dispose()` refuses while a session is still alive on that directory instead of cascading,
  because a cascade would silently kill sessions that are in the middle of work. No idle timer, no
  reference counting: "nobody is using it" is not a decidable state.
- **Four ports** the runtime borrows and never implements: `openScope(cwd, peers)`, `open(input)`
  (write the session, choose the identity, hand back `WakeMaterials`), `nameOf(sessionId)` and
  `log`. A session is an opaque `string` here; a cast that fakes an instance of something in this
  package now means a port is missing.
- **Peer sessions** — three tools under `scope/plugins/peers/`: `create_session` answers
  `{ sessionId, label }` at once, `read_session_status` answers working / idle, alive, name and an
  excerpt of the last thing said, and `post_message` says only that the message was accepted. They
  implement none of it themselves: `PeerSessionsScopePlugin` takes a `PeerSessionPort` (`create` /
  `status` / `send`) and without a port it produces no tools at all. `RuntimePeerSessions` is that
  port, which is why the three tools also work with no host around. A delegated one-shot agent has
  none of the three: it has no identity to sign a message with and can open nothing that anybody
  would own.
- **One level deep, structurally** — an agent that was itself opened as a peer is created with
  `canOpenPeers: false`, so `create_session` is not among its tools at all and the model cannot even
  try; `post_message` and `read_session_status` stay, because peers talk both ways. Refusals are
  structured rather than sentences: `gone` / `dead` for a delivery, `depth_exceeded` /
  `model_unresolved` for a creation.
- **`async_exec` / `async_timeout`** — two tools that return at once and report later. The result
  is delivered back into the same session at low priority, so it never lands inside the batch that
  is currently running, and whatever is still running is reaped when the agent stops. A one-shot
  agent gets neither (`ASYNC_TASK_TOOL_NAMES` is stripped when the tools are chosen): its call
  stack has returned by the time the result arrives.
- **MCP tasks** — `call_mcp_tool` hands back the task id at once and the server pushes status
  notifications; a terminal status goes to `McpTaskNoticePort` (`sessionOf` / `deliver`), which the
  caller implements, while `isTerminalTaskStatus` is the single test for "this task is over". The
  result itself is fetched by task id with `get_mcp_task_result`; `cancel_mcp_task` cancels it.
- **`completeOnce`** — one non-streaming call with no tools and no history, the request shape both
  the handoff summary and auto-naming need. **`lastPromptTokens`** is the read behind the context
  guard: the last assistant message that carries usage, never a second copy of the count.

### Changed

- Every plugin was re-seated on the seams the new kernel offers, and each had to justify the seam
  it picked. `ContextGuardPlugin` refuses by **returning a string** from `onInnerLoopStart` instead
  of throwing: throwing tears the whole loop down, while refusing leaves no placeholder behind and
  reports `denied`. `AutoMigratePlugin` moved to `onIdle`, because migration means "nothing is
  moving any more", not "this round ended".
- `HandoffService` judges a handoff round by one fact — whether the write to that path happened
  inside that batch — instead of waiting for the agent to go idle, and there is no timer either: a
  model that replies "done" without calling the tool is answered by the batch closing. Cancellation
  surfaces as `HandoffAbortedError` and is never retried with the other writer.
- Sub-agents are built with `lifetime: "one-shot"`, and every `role: user` message injected from a
  template carries a `source` naming the injecting tool, so a delegated task's history is never
  mistaken for something the user said.

### Renamed

- **`PeerSessionPort.send()` → `post()`**, and `PeerSessionSendInput` / `PeerSessionSent` →
  `PeerSessionPostInput` / `PeerSessionPosted`. Handing a sentence to another session is the same
  action `AgentRuntime.post()` performs, and it now carries the same name on both sides; the third
  of the three sending verbs is settled — `send()` into one's own inbox, `sendAndWait()` into it
  and wait, `post()` to somebody else.
- Configuration types carry `Definition` (`ModelDefinition`, `EndpointDefinition`,
  `ImageModelDefinition`, `McpServerDefinition`), matching `AgentDefinition`; rows carrying a
  table behind them are named by the host as `…Record`, and `Scope` / `Agent` keep no suffix.

## [1.1.0] - 2026-11-09

> Cancelling a handoff now means "go back to how it was". Before this release `Ctrl+C` only
> stopped the work: the handoff turn — a multi-KB skill instruction, its tool results and the
> acknowledgement — stayed in `agent.messages`, so the CLI showed it in the transcript, `↑`
> history offered it back as a draft, and the next request resent it as conversation history.
>
> Worse, on the auto-migration path the interrupt was not honoured at all: `AutoMigratePlugin`
> drives `migrate()` directly, so a caller-supplied `signal` never reached the service. The
> aborted `self` round was then read as "the model never wrote the document", burning one retry
> and one `summary` round — and then migrating anyway.
>
> Requires `@ai-zen/agents-core@^4.5.4`. Not a breaking change: the defaults of `handoff()` /
> `migrate()` are untouched and an external `signal` keeps working.

### ✨ Cancellation belongs to the service

- **`HandoffService.abort()` (new public method)** — the service owns the cancel handle of the
  run it is executing and merges it with any caller-supplied `signal` (`AbortSignal.any`), so
  `/handoff`, `/migrate` **and auto-migration** share one switch. On an idle service it is a
  no-op (`null` handle), which is what keeps a stale `abort()` from "succeeding" silently later.
- **Cancel means roll back** — `agent.messages` is truncated back to the length it had before
  the handoff turn, a document created by this run is deleted, and `HandoffAbortedError` is
  thrown. No retry, no degradation, no migration. The cleanup lives in one place so it also
  covers the state that no per-stage `catch` used to see: document written, not yet validated.
- **Commit point** — once the document passes validation (`isHandoffFileReady`) the run is
  committed: saving the old conversation, pruning history and persisting the new session no
  longer react to cancellation. Stopping there would leave a third state ("user cancelled, old
  conversation archived, history already pruned"), which is worse than finishing.
- **A cancelled auto-migration is no longer logged as a failure** — `AutoMigratePlugin`
  swallows `HandoffAbortedError` instead of writing "migration failed" through the logger
  (default `console.error`, i.e. a torn frame in a TUI).

### 🧪 Tests

- 635 unit cases in 53 files — 7 new: service-side `abort()`, message rollback, document removal
  after a late cancel, commit-point semantics, idle `abort()` as a no-op, a `summary` request
  interrupted through the service handle, and the silent cancel in the plugin. `tsc --noEmit`
  is clean for both the production and the test config.

## [1.0.0] - 2026-11-03

> First stable release. The whole `1.0.0-alpha.x` line — up to and including `alpha.26` — is
> folded into this version: nothing was dropped, no alpha behaviour was reverted. What changes
> with the version number is the promise, not the code. The documented surface (`Scope`,
> `ScopePlugin`, `allInOne()`, the built-in tools, `ConfigManager`, the entity repositories) is
> now frozen: from here on a breaking change needs a major bump, so a `^1.0.0` range is safe to
> depend on. Anything still marked as internal in the docs may move without notice.
>
> Requires `@ai-zen/agents-core@^4.5.4`.
>
> The per-release history of the alpha line is preserved below, unedited, because those entries
> are the only place where the reasoning behind each fix is written down.

### 📌 What to know before upgrading from the alpha line

- **`send()` returns after the hooks, not before them** (`agents-core` 4.5.4) — code that
  inspected `messages` right after `await send()` now sees the post-hook state, which is what
  was actually sent.
- **`lastUsage` is read-only and derived from `messages`** — assigning to it is a type error
  rather than a silently ignored write. Anything that used to reset it by hand should drop
  that code; replacing `messages` is enough.
- **Tool results tell the truth** about exit codes, truncation, "started" vs "succeeded", and
  permissions that were declared but not enforced. A tool call that used to report success
  while doing nothing is now a failure — this is the one category that may surface as a new
  error in existing prompts.
- **Entity ids cannot escape their directory** — `EntityRepository` validates the resolved path
  against the repository root, so `../x` and absolute ids are rejected.

### 🧪 Tests

- 628 unit cases in 53 files, plus 36 integration / e2e cases (6 skipped — they need real API
  keys). `tsc --noEmit` is clean for both the production and the test config.

## [1.0.0-alpha.26] - 2026-11-03

> A full review of this package (ledger committed as `docs/code-review-ledger.md`)
> turned up 24 defects that bite in ordinary use. 14 candidate findings were
> dropped on purpose: the model is not an attacker, the tool layer is not a
> security boundary, and an error string returned by a tool is a legitimate
> result. What stayed is everything a normal session trips over: a tool call that
> freezes the process, a silent file corruption, a silent data loss, a "success"
> that never happened, permission rules that were declared but not enforced.
>
> Two of the fixes live elsewhere: `@ai-zen/agents-core@4.5.4` (`send()` return
> timing, `lastUsage` as a derived value) and a following `ai-zen/cli` release
> (guard hand-off and dependency bump).

### 🛡️ Fixed — a tool call that froze the whole process

- **`edit` with an empty `oldText`** spun forever in `countOccurrences()`
  (`indexOf("", pos)` returns `pos`, `pos += 0` never advances). It blocked the
  event loop, so `abort()` could not help — one agent froze every session in the
  process. Empty `oldText` is now rejected before anything else; `batch_edit`
  treats it as a failed replacement instead of stalling the batch.

### 🛡️ Fixed — `edit` / `batch_edit` silently rewrote the replacement text

- `content.replace(oldText, newText)` treats `$&`, `` $` ``, `$'` and `$$` inside
  `newText` as replacement patterns. Writing `cost: $& ($$)` produced `cost: PRICE
  ($)` — a corrupted file reported as `success`. Both tools now use the callback
  form of the replacer, where the return value is always taken literally. The
  shared logic moved to `builtin/textEdit.ts`.
- `batch_edit` keeps its cascading semantics (each replacement applies to the
  result of the previous one) but now says so in its description; the "no match"
  reason explains that matching happens against the post-previous-replacements
  content, and `replacedCount` is the actual number of replacements (it used to
  report `1` for `isReplaceAll`).

### 🛡️ Fixed — `download_file` could delete an existing file, and had no limits

- On abort it ran `rm(savePath, { force: true })`. With the old
  buffer-then-write design the abort could only happen before the single
  `writeFile`, so the only file that branch could ever delete was one that
  already existed at that path. The branch is gone; an interrupted download now
  reports what happened and never touches the file.
- The body is written as a stream instead of `arrayBuffer()` (a 200 MB file used
  to cost ~650 MB of heap).
- **New required `timeout` parameter** (milliseconds, same convention as `exec`):
  `fetch` only bounds the response headers, the body could stream forever.

### 🛡️ Fixed — `exec` lied about exit codes, leaked orphans, and truncated silently

- Successful commands reported `exitCode: null`, which reads as "did not finish
  normally". Now `0`.
- `child_process.exec()` **ignores `detached`** (verified on Node 26), so the
  timeout only killed the shell and grandchildren survived as orphans. `exec` now
  uses `spawn(shell, detached)` with its own stream collection and kills the whole
  process group (`kill(-pid)`); on Windows it falls back to killing the child.
  When the child exited but a descendant still holds the stdio pipes, the tool
  drains what arrived and returns instead of hanging until the timeout.
- `maxBuffer` is set explicitly (16 MB) and truncation is reported as
  `truncated` + a truthful note, instead of returning
  `ERR_CHILD_PROCESS_STDIO_MAXBUFFER` as the "exit code" while claiming the full
  content had been written to disk.

### 🛡️ Fixed — `spawn` reported failures as success

- Its `exit` listener was removed by `removeAllListeners()`, so a command that
  failed immediately (`exit 3`, missing binary, syntax error) came back as
  `success: true`. The field is now `started`, with an explicit note that this
  tool does not track the exit status — use `exec` for that.

### 🛡️ Fixed — `glob` / `find_text` answered "no files" for a bad base directory

- A non-existent or non-directory `path` silently returned `[]` (`ls` raises
  `ENOENT` in the same situation). Both tools now validate the base directory and
  say so; the implicit `**/node_modules/**` default for `exclude` is documented in
  the parameter description.

### 🛡️ Fixed — `generate_image` returned `success: true` with no images

- Only `url` entries were collected, so an endpoint that returns `b64_json`
  produced `{ success: true, images: [] }`. Base64 payloads are now decoded,
  written to `<tmp>/ai-zen/generated-images/` (extension sniffed from the magic
  bytes) and returned as a local path; a response with neither field is a
  failure.

### 🛡️ Fixed — `permissions` were declared but not enforced

- `load_skill` / `call_skill_sub_agent` only used `filteredSkills` to build the
  `enum`; the callback read from the full skill directory, so a denied skill
  could be loaded by naming it (and `../..` escaped the directory entirely). Both
  now validate `skill_id` against the filtered set.
- `call_mcp_tool` / `read_mcp_resource` only checked "is this server connected".
  The connection manager is shared across the Scope, so any server connected by
  one agent was callable by every agent. Both tools receive the filtered server
  list and validate against it.

### 🛡️ Fixed — runtime edges around handoff and MCP

- Handoff file names dropped the `conversationId` suffix (and the parameter with
  it): session names are hand-edited and would only make the file name noisier.
- `migrate()` reads `definition.messages ?? []` — a hand-written definition
  without `messages` used to throw a raw `TypeError` after the handoff turn had
  already run.
- MCP: a `disconnect()` during connect no longer resurrects the connection (and
  closes the resources it built); a transport that closes at runtime marks the
  server `disconnected` instead of leaving a stale manifest behind; connecting
  has a 60 s timeout (`connectTimeoutMs`) instead of hanging `load_mcp` forever
  on a misconfigured endpoint.
- `ContextGuardPlugin` gained `isSuspended?: () => boolean`. Handoff/migration
  turns are started precisely when the context is fullest; the guard now steps
  aside for them itself, and `HandoffService` no longer clears usage data to make
  that happen ("whoever imposes the limit lifts it").

### 🧪 Engineering

- Tests are now type-checked: new `tsconfig.test.json`, `pretest` runs it. 234
  type errors had accumulated (including real drift: `defaultModel` removed,
  `maxTokens` → `handoffTokens`, `McpServerConfig.name` removed,
  `AgentDefinition.messages` must be `Message` instances). All cleared.
- `npm test` no longer pulls in `test/e2e-*.test.ts`: those need an API key, real
  network, or a local MCP server, and `prepublishOnly` hangs off that command.
  Scripts now mirror the CLI: `test` / `test:e2e` / `test:all`.
- Default suite: **628 passed** (53 files). E2E: **36 passed, 6 skipped**.

### 📖 Docs

- Aligned 8 drifts: `ContextGuardPlugin({ guardTokens, isSuspended })` (no
  `maxTokens`, no `ratio`, no `suspendedRatio` — the threshold is absolute),
  `AutoMigratePlugin({ handoffTokens })`, `AutoMigrateModeResolver`'s
  `info.handoffTokens`, `Model.tokenThresholds` instead of `maxContextTokens`,
  `Endpoint.capabilities`, the `content-blocks` module in the directory tree and
  the module layering, plus a new "file → content block" section describing the
  transport decision table, upload cache, degradation rules and the `deps.upload`
  injection point.

## [1.0.0-alpha.25] - 2026-11-02

> Endpoint capability bits are now backfilled on migration. Since alpha.12 the
> `capabilities.filesApi` bit decides whether local media is uploaded (Files API) or
> inlined as base64 — but endpoints are never factory-managed, and migration did not
> touch them either, so any config written before alpha.12 kept `deepseek` without the
> bit. For those users the promised "deepseek goes through the Files API" never took
> effect: images, `view_image` and MCP media silently degraded to base64 inline, and
> the request body grew with every turn of history.
>
> Alongside it, entity ids are now confined to their repository directory: a hostile id
> could previously make `AgentRepository` read / write / delete JSON files outside of
> `agents/`.

### 🛡️ Fixed — `Endpoint.capabilities` is backfilled when missing

- **`normalizeEndpointCapabilities()`** (in `config/migrate.ts`, wired into
  `migrateConfig()`) fills in `capabilities` **only when the whole field is absent**,
  taking the values from the factory endpoint with the same id. Nothing else is touched:
  - an endpoint that already has `capabilities` — even `{}` or `{"filesApi": false}` — is
    left byte-for-byte alone; an explicit `false` is a decision, not a gap;
  - endpoints whose id is not in the factory list (user-built) are left alone, because
    guessing would send uploads to a `/files` endpoint that may not exist.
- The migration lands on disk through the usual `ensureDefaultConfig()` path, so it runs
  exactly once per config: a second start finds nothing to change.
- Verified end to end against a legacy-shaped config: `deepseek` gains
  `{ filesApi: true }` in memory **and** on disk, a user-written `filesApi: false` on
  `openai` survives, a self-built endpoint stays untouched, and the second start does not
  rewrite the file.

### 🔒 Fixed — entity ids can no longer escape their repository directory

- **`EntityRepository.path()`** now validates the resolved target:
  `resolve()` + a `root + sep` prefix check, instead of `join(dir, `${id}.json`)`.
  - A bare `startsWith(root)` would not have been enough: `../agents-evil/x` normalizes to
    `<root>-evil/x.json`, which still *starts with* `<root>`.
  - `join` cannot normalize absolute paths, so `/etc/passwd` used to land in
    `<dir>/etc/passwd.json`; `resolve` catches it.
- The check lives in `path()` rather than in `write()` / `delete()`: `read`, `write` and
  `delete` all go through it, and `list()` only ever passes single-segment names coming
  from `readdir`, so it cannot break listing — one gate, read/write/delete consistent.
- Affected callers that pass a user-supplied id straight through: `AgentRepository`
  (agent / sub-agent definitions) and the CLI's conversation repository (`/save`, `/load`).
  A hostile id now fails loudly (`Invalid entity id: …`) instead of writing outside the
  directory.
- Known and accepted: `a/../b` normalizes back inside `<root>/b.json` and is therefore
  still allowed — the only remaining effect is overwriting another definition, and
  `config.json` is out of reach.

### ✅ Tests

- `AgentRepository.test.ts` +5: `../escaped` rejected *and* no file written outside,
  `../agents-evil/x` rejected, `read` / `delete` share the same gate, absolute path
  rejected, normal id unaffected. Uses a two-level temp directory so an escape would land
  inside the test's own tmpdir instead of `/tmp`.
- `migrate.test.ts` +7: backfill on a legacy config, explicit `false` respected,
  existing-but-empty `capabilities` untouched, user-built endpoint untouched, factory
  endpoint without the bit untouched, idempotency, and "no side effects on the caller's
  object".
- Full suite: **57 files / 629 tests passing** (6 skipped), `tsc --noEmit` clean.

### 🔧 Toolchain — TypeScript 5.9.3 → 7.0.2

- **`packages/sdk/tsconfig.json`**: added `"types": ["node"]`. TypeScript 7 no longer
  picks global types up from `node_modules/@types` automatically (at least under this
  repo's pnpm symlink layout), so `"node:fs"` / `process` / `Buffer` all turn into
  `TS2591`. Naming the types explicitly is also what `@ai-zen/cli` already does.
- **`packages/core/tsconfig.json`**: `moduleResolution: "Node"` → `"Bundler"`. The
  `node10` resolution mode was **removed** in TypeScript 7 (`TS5108`); `Bundler` is the
  closest equivalent for a package compiled with `module: ESNext`.
- Verified after the upgrade: `tsc --noEmit` clean for both packages, both `build`
  scripts succeed, core **150 passed / 17 skipped**, sdk **624 passed / 6 skipped**
  at that point (629 after the entity-id hardening above), and `dist/index.js` still
  loads at runtime (84 exports).

# Changelog

## [1.0.0-alpha.24] - 2026-10-29

> User tool files can no longer damage the host. `tools/` holds code that the SDK
> **evaluates in-process**, so a stray script in that directory used to be able to
> kill the process, hang startup, or silently rewrite project files.

### 💥 Breaking Changes

- **`tools/` is now explicitly a trusted-extension directory.** Files there are
  still `import()`-ed in-process, so the SDK cannot sandbox them: a top-level
  synchronous infinite loop or a native `process.kill()` still takes the host
  down. Anything untrusted belongs in an MCP server, which is the out-of-process
  extension path. This is documented in `discover.ts` next to the guards.

### 🛡️ Fixed — user tool loading is now fail-safe

Real-world incident that motivated this release: a one-off developer script
(`process.exit(2)` when called without arguments) was dropped into
`.ai-zen/tools/`. Every startup imported it during session creation, so the CLI
process was killed mid-initialization and the last drawn frame stayed on screen —
it looked like a hang. Another script in the same directory rewrote PNG assets at
module top level on every startup. All four such files are now skipped or
neutralised.

- **Static pre-check: files without `export` are never evaluated.** A module with
  no `export` cannot export a `Tool`, so `normalizeToolExport()` was already going
  to discard it — the only difference is that the old code found out *after*
  evaluating it, i.e. after the side effects had happened. Reading the source
  first costs one `fs.readFile` and buys complete immunity from that class of
  file. Read failures fail open (the file is still imported) so an unreadable but
  valid tool is never silently dropped.
- **`process.exit` / `process.abort` are suppressed during evaluation.** They are
  swapped for a thrown `UserToolExitError`, which lands in the existing
  `try/catch` and rejects just that one file. The originals are restored in a
  `finally` — the guard must never outlive the import, or the host itself could
  not exit. What was saved is the *current* value, not the value at module load,
  so nested/concurrent discoveries restore correctly.
- **`console.log` / `info` / `debug` are redirected to stderr while evaluating.**
  stdout belongs to the host's UI; a tool file writing to it tears an Ink frame
  apart. This is also why the stray scripts visibly corrupted the TUI.
- **Per-file import timeout (`importTimeoutMs`, default 5000).** A module whose
  top-level `await` never settles no longer blocks startup. A timeout only stops
  *waiting* — ESM evaluation cannot be cancelled, so the module may still finish
  later; this is stated at the call site rather than pretended away.

### 🔧 Changed

- Rejections are reported through `getLogger().warn/error` (previously the
  failure path logged at `error` only). No new notification API was added: hosts
  that want these on screen should tee their `Logger`, which is a single hook that
  covers every SDK subsystem at once instead of one callback per feature.

### ✅ Tests

- `discover.test.ts` 16 → 21 cases. The five new ones pin each hazard: a file
  without `export` is skipped **without being evaluated** (asserted via a
  side-effect marker file), a top-level `process.exit(2)` neither kills the host
  nor prevents later files from loading, top-level `console.log` does not reach
  stdout, a never-settling top-level `await` times out, and `process.exit` /
  `console.log` are restored afterwards.
- Full suite: 57 files / 617 passed / 6 skipped.

## [1.0.0-alpha.23] - 2026-10-29

> The SDK is now English-only. Every model-facing and user-facing string is a
> fixed English literal: no i18n layer, no locale field in `AppConfig`, no
> runtime language switching. This is a performance boundary, not a convenience
> choice — SDK behaviour and performance must not vary with the user's language.

### 💥 Breaking Changes

- **Language is a performance boundary, not a translation gap.** `Model.tokenThresholds.handoff` / `guard` and `AppConfig.maxToolOutput` are absolute token / character counts, so a localized tool schema is a different token count and would make handoff and context-guard trip at different amounts of real content for the same `config.json`. Tool descriptions are also re-sent on every request, so a token delta is a standing cost rather than a one-off, and per-language prompt-cache prefixes would strip benchmarks of the single variable they rely on.

- **All tool schema descriptions are now English.** 270 hardcoded Chinese string literals across 39 source files were translated. Tool names, parameter keys, enum values and identifiers were already English and are unchanged.
- **The factory system prompt no longer forces a reply language.** The hardcoded `reply in Chinese` directive was removed and replaced with a language-neutral instruction — `Always reply in the same language the user writes in.` The model now follows the user's language per message instead of per installation, which is what a locale dimension could never express.
- **Factory assets are English.** The default Agent and SubAgent prompts, the factory handoff Skill (`skills/handoff/SKILL.md`), the fallback handoff template, and the factory catalog (endpoint / model / MCP server descriptions) are all English. `DEFAULT_AGENT_DEFINITION` and `DEFAULT_SUBAGENT_DEFINITION` keep their shape — only the text changed, so no consumer code needs updating.
- **Upgrade behaviour.** `bootstrap()` rewrites the factory prompt in `agents/default.json`; Agents marked `custom: true` are untouched. Conversation archives keep their original text: a conversation copies its system message at creation time and never re-derives it from the factory definition, so existing archives stay exactly as they were.

### 🔧 Changed

- Runtime-injected guidance (`UnknownToolHintPlugin`), tool results, error messages, and the `[handoff]` / `[autoMigrate]` / `[usertools]` / `[sdk]` log lines are English. Log prefixes are preserved.
- The `⚠️ Unverified` placeholder marker is now spelled identically in the handoff Skill and in the `HandoffService` summary-mode instruction; the two previously differed in letter case, which let the model emit either form.
- `CHANGELOG.md` is English-only.

### ✅ Tests

- 167 assertions across 43 test files updated. Case count and assertion strictness unchanged — several assertions became more specific rather than looser.
- Full suite: 57 files / 612 passed / 6 skipped, identical to alpha.22. `tsc --noEmit` clean, build clean.
- Change verified as text-only: every removed line in the diff contained CJK characters, so no logic, signature or control flow was touched.

### 📄 Docs

- Design docs under `docs/` stay Chinese; `README.md` (English) and `README.zh.md` (Chinese) keep their existing split.

## [1.0.0-alpha.22] - 2026-10-28

> Abort strategy (`abortedMessageStrategy` / `abortedToolRoundStrategy`) moved from "each caller passes its own params"
> to a **config entry**: written into `config.json`, read automatically by `createAgent()`.

### 🚀 New Features

- **`AppConfig` gained two strategy fields** (`types/index.ts`):
  - `abortedMessageStrategy?: "keep" | "drop"` — whether to keep the thinking / body text an interrupted assistant has already emitted. `keep` lets the model continue from the half-finished output in the next round instead of "losing memory and starting over".
  - `abortedToolRoundStrategy?: "fill" | "drop"` — how to normalize an interrupted / incomplete tool round. `fill` keeps the whole round and supplies a reason for unfinished results, guaranteeing that `tool_calls` and results pair up one-to-one.
- **Factory defaults are `keep` + `fill`** (`DEFAULT_APP_CONFIG`): `keep` is a product-level decision (the library-level default in core is still `drop`); `fill` matches the core default and changes no behavior.
- **`createAgent()` takes the strategy from `scope.config`**: priority is "explicit parameter > `scope.config` > core default". Upstream consumers (CLI / Desktop) no longer have to read the config themselves and forward another round of params, and child Agents inherit the same strategy naturally when created.
- **Config migration now fills in the strategy fields** (`migrateConfig`): a missing or invalid `abortedMessageStrategy` / `abortedToolRoundStrategy` is always written back as the factory default (`changed` set to true, `ensureDefaultConfig()` persists it once). So "what the config file says is what runs at runtime", and no client needs a `?? "keep"`-style fallback anymore.

### ✅ Tests

- Full suite **57 files / 612 cases passing** (6 skipped; 608 cases in alpha.21).
- `migrate.test.ts` 20 → 22 cases: filling in missing strategy, rewriting invalid values, keeping valid values as is with `changed=false`; the existing "no migration needed, returns the original object" case now also covers the strategy fields.
- `createAgent.test.ts` 6 → 8 cases: strategy taken from `scope.config`, explicit params overriding the config, falling back to the core default when config has no value (`drop` / `fill`).

## [1.0.0-alpha.21] - 2026-10-28

### 🚀 New Features

- **Handoff/migration now supports cancellation (`AbortSignal`)** — previously `handoff()` / `migrate()` had no means of aborting once started, and pressing Ctrl+C in the host could not stop them:
  - the standalone model request in `summary` mode had no cancellation point at all;
  - `self` mode could be interrupted by `agent.abort()`, but the abort was misjudged as "the model produced no document", so it retried one round and then degraded to `summary` for another round — the user thought it was cancelled while two extra rounds of full input were burned.

  `HandoffParams` now gains `signal?: AbortSignal`, honored by both executors:

  - `summary`: `signal` is passed as the **RequestOptions (second argument)** to `chat.completions.create`, so the request is genuinely aborted;
  - `self`: after every `agent.send()` it **actively checks** `aborted` (because `abort()` does not throw), and on cancellation throws `HandoffAbortedError` — **no retry, no degradation**;
  - `runHandoff()` adds cancellation points between phases; when `migrate()` is cancelled it **leaves the session history untouched** (no fake "already migrated" state left behind).

- **Exported `HandoffAbortedError`** — cancellation gets its own type, so callers can handle "the user pressed Ctrl+C" and "the handoff genuinely failed" separately: the former ends quietly, only the latter should raise an error.

### 🔧 Fixed

- **Cleaned up the half-written handoff document on cancellation** — only the file created in this run is deleted (an existing file with the same name is left alone). A half-finished artifact is worse than none: the next round's receiver would read it as a real handoff.

### ✅ Tests

- Full suite **57 files / 608 cases passing** (6 skipped).
- `HandoffService.test.ts` **24 → 30 cases**: signal forwarded as RequestOptions, cancelled summary writes nothing, cancelled self neither retries nor degrades, half-finished cleanup, cancelled migrate leaves history unchanged, and the normal path is not broken when nothing is cancelled.
- Destructive verification: removing the cancellation check in `self` turns the "no retry, no degradation" case red.

## [1.0.0-alpha.20] - 2026-10-27

### 🚀 New Features

- **`createAgent(scope, agentId, options?)` gained a third parameter that forwards the abort-related strategies** — previously the SDK did not expose core's `abortedToolRoundStrategy` / `abortedToolRoundReason` at all, so callers were stuck with the defaults. This release surfaces three fields (with the new exported type `CreateAgentOptions`, also supported by the `SdkAgent` constructor):
  - `abortedToolRoundStrategy?: "drop" | "fill"` — normalization strategy when a tool round is interrupted (or its results are incomplete) (core default `fill`);
  - `abortedToolRoundReason?: string` — the reason filled in for unfinished tool results under the `fill` strategy;
  - `abortedMessageStrategy?: "drop" | "keep"` — **new capability**: whether to keep the content / thinking an interrupted assistant has already emitted (core default `drop`). With `keep`, the half sentence from a user interruption still enters the next round's context, so the model can continue instead of "losing memory and starting over"; rounds with tool calls are still governed by `abortedToolRoundStrategy` and are unaffected.

### ⚠️ Dependency

- Upgraded `@ai-zen/agents-core` to `4.5.3` (adds `abortedMessageStrategy` and `reconcileAbortedMessages()`).

### ✅ Tests

- Full suite **57 files / 602 cases passing** (6 skipped).

## [1.0.0-alpha.19] - 2026-10-27

### 🔧 Fixed

- **Logging no longer bypasses `getLogger()`: logs such as `[load_mcp]` went straight to the host terminal** — 4 modules previously ran `const log = getLogger()` at **module top level**, and `getLogger()` at the time returned `{ info: console.log, ... }`. At the moment the module was evaluated, the **function reference** of `console.log` was frozen into the constant; afterwards the host's `setLogger()` swapped the internal `currentLogger` variable, which **could not change the already captured reference**. Consequence: whatever the host did to take over logging, it did not help — when the CLI's Ink TUI loaded MCP, `load_mcp` dumped the entire tools / resources list outside the render area and shredded the interface into garbled output.

  All 4 sites now **fetch the logger at runtime** (`getLogger().info(...)` etc.), so `setLogger()` takes effect immediately:

  - `scope/plugins/mcp/mcpTools.ts` — two `[load_mcp]` info logs (summary + full list);
  - `scope/plugins/skills/discover.ts` — one `[skills]` warn;
  - `agent-plugins/AutoMigratePlugin.ts` — one `[autoMigrate]` error;
  - `scope/plugins/skills/skillTools.ts` — the top-level snapshot was **never called** (dead code) and was deleted together with the `getLogger` import.

  With this, all 10 log call sites in the SDK go through the single `getLogger()` exit; whatever the host installs via `setLogger()` is what gets used, and no console bypass remains.

### ✅ Tests

- Full suite **57 files / 602 cases passing** (6 skipped).
- End-to-end comparison: with the same code "evaluate the module first → then `setLogger` → call `load_mcp`", the old version wrote logs straight to stdout and left the log file empty; the new version keeps stdout clean and writes the logs fully to disk.

## [1.0.0-alpha.18] - 2026-10-22

### 💥 Breaking Changes

- **The single source of truth for the model became `AgentDefinition.modelId`, and `AppConfig.defaultModel` was removed** — the model previously had two sources: `modelId` in the Agent definition took priority, falling back to `config.defaultModel` when missing. Clients such as the CLI also kept another copy of the model name in the **session archive** for display. Once the three values diverged, a silent mismatch appeared where "the UI says DeepSeek while the request goes to GLM": the user saw a 401 but could not switch back no matter what (the switch command judged "already the current model" from the display layer and returned immediately, while the actual model never changed). Now:
  - the `defaultModel` field was removed from `AppConfig`, and from the factory config as well; `migrateConfig` **clears** the old field on disk (one-time, it never reappears after being written);
  - `createAgent` reads only `definition.modelId` and **throws when it is missing**, with no implicit fallback left;
  - `ViewImageTool.isAvailable` / `resolveModelAndEndpoint` dropped the `defaultModel` fallback as well; a failed lookup now counts as "no endpoint", letting the caller take a degradation path instead of guessing a model.
- **`DEFAULT_AGENT_DEFINITION.modelId = "deepseek-flash"` (new export `DEFAULT_MODEL_ID`)** — the factory default Agent ships with a model ID, usable right after install, no longer relying on a default from the config layer.
- **Upgrade compatibility: `ensureDefaultAgent()` fills in `modelId` for legacy Agents that lack it** — it first reuses the old `config.defaultModel` (if that model is still in the list), otherwise falls back to the factory `deepseek-flash`, so upgrading does not change the model the user is currently using.

### ✅ Tests

- Full suite **57 files / 602 cases passing** (6 skipped).
- New/rewritten highlights: `createAgent` must throw when `modelId` is missing, `ensureDefaultAgent` backfills and persists it, `migrateConfig` removes deprecated fields without mutating the original object in place, `resolveModelAndEndpoint` returns a `null` endpoint on a miss, and the MCP / image tools resolve endpoints via `ctx.agent.model` (no longer falling back to a default model).

## [1.0.0-alpha.16] - 2026-10-22

### 💥 Breaking Changes

- **Upgraded `@ai-zen/agents-core` to `4.5.2`: fixed fields in the request body are no longer overridden by `modelParams`** — core used to spread the model params **last** in the request body (`{ model, messages, tools, stream, stream_options, ...modelConfig }`), and `modelConfig` comes from the user-editable `Model.defaultParams` / `AgentDefinition.modelParams`. Any key of the same name then took effect silently: the worst case was `stream: false`, which turned streaming off while the caller was still parsing an async stream, failing the whole round outright. The order is now reversed, so fixed fields always win, while non-fixed keys (`temperature` / `reasoning_effort` / vendor-specific `thinking`, etc.) pass through as before.

  Actual impact on this SDK: writing `model` / `messages` / `tools` / `stream` / `stream_options` in `AgentDefinition.modelParams` now has no effect at all. Normal configuration (temperature, thinking params) is unaffected.

### ✅ Tests

- 3 new cases on the core side (non-fixed keys pass through, fixed keys are ignored, the request body contains only framework fields when there is no `modelConfig`). The SDK itself: **57 files / 600 cases passing** (6 skipped).

## [1.0.0-alpha.15] - 2026-10-22

### 💥 Breaking Changes

- **The SDK no longer "consumes" reasoning levels; only the table itself remains** — alpha.14 pushed the entire "level → request params" resolution into the SDK runtime: `applyReasoningEffort` / `modelLevels` / `resolveReasoningEffort` / `resolveModelParams`, plus `Scope.reasoningPresets` injection, storing level names on the Agent, and looking up the table at runtime to assemble params. But `low` / `high` / `max` / `off` are **product semantics, not protocol facts**; the only thing the SDK objectively knows is "what the request params look like" — which `defaultParams` already carries. Now:
  - **the entire API of `shared/reasoning.ts` was removed** (`applyReasoningEffort` / `modelLevels` / `presetOf` / `readReasoningEffort` / `resolveReasoningEffort` / `resolveModelParams`), along with `Scope.reasoningPresets`;
  - **kept**: the **definition and factory content** of the reasoning presets (`ReasoningPresets` / `ReasoningPreset` / `ReasoningPatch` types, `config/reasoning-presets.ts`, `ConfigManager.readReasoningPresets()` / `ensureReasoningPresets()`) — it is an **asset shared by clients** such as the CLI / desktop app (knowledge like "Zhipu 5.3 only accepts low/high/max" should not be written out again by every client), but it is only **data**; the SDK does not use it to generate request params.
- **`AgentDefinition.reasoningEffort` → `AgentDefinition.modelParams?: ModelParams`** — the Agent-level override changed from "a level name" to "concrete params". The client reads the table, takes the level patch, and expands it into `modelParams` **when writing the config**. So **config is the fact**: no table lookups or inference at runtime.
- **`createModel(scope, modelId, overrides?: ModelParams)`** — the third parameter changed from `Pick<AgentDefinition, "reasoningEffort">` to a bare params object, and internally it is just one line:
  ```ts
  modelConfig = { ...model.defaultParams, ...overrides };
  ```
  Shallow merge (nested objects are replaced wholesale); without overrides it returns `defaultParams` as is. From now on the SDK interprets no key names and does not even know what `thinking` / `reasoning_effort` are. A SubAgent given its own `modelId` likewise applies its own `modelParams`.
- **`Model.reasoningPreset` was kept**, with the semantics changed to "a key referencing the preset table", so clients can tell which levels that model offers; the SDK only guarantees that it can be read and written with the model config and synced from the factory — it does not consume it.

### 🔧 Fixed

- **Migrated the legacy `Model.reasoning` field (left over from alpha.13)** — models without `custom` were overwritten wholesale by the factory definition, but **those marked `custom: true` were kept in place**, leaving behind a `reasoning` nobody recognized, and because `reasoningPreset` was missing the client judged them "not adjustable". `ConfigManager.read()` now deletes that legacy field and restores `reasoningPreset` from the factory model with the same id; ids not in the factory list (genuinely custom models) are only cleaned, not restored. Only the "legacy field exists" case is handled, so a `reasoningPreset` the user removes later is not restored over and over.

### ✅ Tests

- `src/runtime/createModel.test.ts` added 6 cases locking down the merge semantics: no overrides returns as is, empty overrides equal no overrides, same-name keys override while other keys are kept, with no `defaultParams` on the model the overrides are everything, **shallow merge does not deep merge** (switching levels leaves no old sub-keys behind), and two Agents with their own sets do not affect each other.
- `src/config/migrate.test.ts` added 6 cases (19 in total).
- Removed `src/shared/reasoning.test.ts` (26 cases; the runtime resolution is gone); `src/config/reasoning-presets.test.ts` (11 cases) is kept — the table is still in the SDK.
- Full suite **57 files / 600 cases passing** (6 skipped).

## [1.0.0-alpha.14] - 2026-10-22

### 💥 Breaking Changes

- **Reasoning capability declaration moved from "model fields" to a "preset table"** — alpha.13 expressed vendor differences with `Model.reasoning: { efforts, disable? }`, which resulted in three structural flaws: `disable` carried two meanings (both the way to turn it off and the capability itself), `off` was assembled rather than declared (`disable ? ["off", ...efforts] : efforts`), and a global `ReasoningEffort` enum pretended every vendor's levels were equivalent. It is now a declarative table of **level → request-param patch**:
  - added `<basePath>/reasoning-presets.json` (sibling of `config.json`); factory content lives in `config/reasoning-presets.ts`;
  - `Model.reasoning?` → **`Model.reasoningPreset?: string`** (references a preset name; absent = not adjustable);
  - the type of `AgentDefinition.reasoningEffort` changed from `ReasoningEffort` to **`string`** (level names are defined by the preset table; no more fake enums pretending uniformity);
  - removed the `ReasoningEffort` / `ReasoningCapability` types and the `capabilityOf` / `modelEfforts` / `modelAllowedEfforts` / `isReasoningEffort` functions;
  - function signatures now all start with `(model, presets, …)`: `readReasoningEffort(model, presets, params?)`, `applyReasoningEffort(model, presets, level, params?)`, `resolveReasoningEffort(model, presets, definition?)`, `resolveModelParams(model, presets, definition?)`;
  - `Scope` gained `reasoningPresets` (injected alongside `config`, not a global singleton).

  In exchange, three structural guarantees, all stemming from the table's shape with zero branches in the code: ① selectable levels = `Object.keys(levels)`; ② whether reasoning can be turned off = whether the table has an `off` key; ③ "which param keys belong to reasoning" = the union of keys appearing anywhere in the table (used to strip stale values before writing, so `max` → `off` no longer leaves `reasoning_effort` behind, and switching a model's preset does not regurgitate the previous param set).

- **`applyReasoningEffort` validates levels more strictly** — a level absent from the preset now throws immediately (the old version returned an "unsupported level" message for models without a declared capability), and the error message includes the preset name and the list of available levels.

### 🚀 New Features

- **`ConfigManager.readReasoningPresets()` / `ensureReasoningPresets()`** — read/write of the preset table plus factory sync. Sync granularity is **per individual preset**, with rules isomorphic to factory model sync: a missing file writes the seed; presets marked `custom: true` are frozen; unmarked ones are overwritten by the factory version; user-created non-factory presets are always preserved. `bootstrap()` calls it automatically. When the file is missing or corrupt, `readReasoningPresets()` falls back to the factory seed, so upper layers never get an empty table.
- **`presetOf(model, presets)` / `modelLevels(model, presets)`** — preset lookup and reading of available levels (`modelLevels` replaces the old `modelEfforts` + `modelAllowedEfforts` pair: `off` is now just another row in the table, with no split between "level" and "off").
- **The package entry now also exports `TokenThresholds` / `ReasoningPatch` / `ReasoningPreset` / `ReasoningPresets`** — alpha.13 was missing exports for these types (the original `7b10196` patch is merged into this release).

### ✅ Tests

- `src/shared/reasoning.test.ts` rewritten (26 cases): protocol facts of the factory tables (the OpenAI table has no `thinking` key, `zhipu-5.3` has no `off`, DeepSeek turns reasoning off via `thinking.type`), adjustable levels = the table's keys, lookup picks the most specific match, stale keys are stripped on write, round-trip consistency, an invalid Agent declaration falls back to the model default, and prototype-chain names (`constructor`) have no effect.
- `src/config/reasoning-presets.test.ts` added (11 cases): file location, first-time release, idempotent runs do not write, entries not marked `custom` are overwritten, entries marked `custom` are frozen, user-created presets are preserved, corrupt / array content falls back to the seed, and `bootstrap()` releases it as a side effect.

### 📄 Docs

- `docs/{zh,en}/sdk.md`: the "reasoning effort" section was rewritten as "reasoning presets", covering the preset table structure, a factory preset comparison table, the three structural guarantees, a table of the new APIs, and a `Scope` injection example.
- Also fixed examples that had been stale since alpha.13: `ContextGuardPlugin({ maxTokens, isSuspended })` → `{ guardTokens }`, `AutoMigratePlugin({ maxTokens })` → `{ handoffTokens }`, and the old "handoff turn guard relaxed × 2" description.

## [1.0.0-alpha.13] - 2026-10-22

### 💥 Breaking Changes

- **`Model.maxContextTokens` / `maxContextChars` → `Model.tokenThresholds: { handoff, guard }`** — The old names were misleading all along (they were neither a context window nor a single concept). Now split into two **absolute values**:
  - `handoff`: the soft line — once `prompt_tokens` after a response returns exceeds it, task handoff is triggered (`AutoMigratePlugin`);
  - `guard`: the hard line — if usage before a request exceeds it, `ContextOverflowError` is thrown and the turn is aborted (`ContextGuardPlugin`).
  - `maxContextChars` was dropped outright (the character metric predates the token metric; keeping both only leaves "which one decides" ambiguous for good).
  - Migration is performed by `config/migrate.ts`: `ConfigManager.read()` migrates on read, `ensureDefaultConfig()` writes to disk only when a difference is detected: `maxContextTokens` → `handoff`, `maxContextChars` → `floor(/4)`, and when `guard` is missing it is derived once as 1.5x (preserving pre-migration behavior); the old keys are removed right after.
- **All of `ContextGuardPlugin`'s `ratio` / `suspendedRatio` / `isSuspended` were removed** — they were merely artifacts of "relative thresholds". Now `new ContextGuardPlugin({ guardTokens })` with one absolute number is enough: to loosen it, just make the number larger. The cost is that **handoff turns no longer get the extra 2.0x relaxation**; if that buffer is needed, configure a larger `guard` (the default is `handoff × 1.5`, written as an integer).
- **`ContextOverflowError(promptTokens, guardTokens)`** — dropped the three derived fields `maxTokens` / `ratio` / `threshold` and now exposes the exceeded `guardTokens` directly.
- **`AutoMigratePlugin`'s `maxTokens` → `handoffTokens`**, `AutoMigrateTriggerInfo.maxTokens` → `handoffTokens`, and `HandoffService`'s `HandoffParams.maxTokens` / `HandoffContext.maxTokens` → `handoffTokens` (field rename only, semantics unchanged: the handoff threshold).

### 🚀 New Features

- **Reasoning effort capability bit** — effort levels were previously not modeled at all; the CLI could only hand-edit `defaultParams`, while each endpoint accepts a different value range (Zhipu's GLM-5.3 family errors out directly on `medium`, and also errors on `thinking.type = "disabled"`). Now there are three layers:
  - `Model.reasoning: { efforts: ReasoningEffort[], disable?: "thinking" | "effort-none" }` — the **physical capability ceiling**, declared per the vendor's official docs (to avoid 400s);
  - `AgentDefinition.reasoningEffort?: ReasoningEffort` — the actual effort level for that Agent, overriding the model's `defaultParams` at the `createModel` stage. So the same model can be given different strengths for different Agents (coding Agent `max`, chit-chat Agent `low`, chit-chat mini `off`).
  - Deliberately **did not** add an Agent-side effort whitelist (`reasoningEfforts`): it solves a non-problem (what actually causes 400s is endpoint capability, and that is already covered by the model declaration), yet introduces a "one s apart" naming trap and an extra layer of intersection rules.
- **`shared/reasoning.ts`** (public API, all exported from the package entry): `resolveReasoningEffort()`, `resolveModelParams()`, `applyReasoningEffort()` (writes per the declaration, throws on invalid levels), `modelEfforts()` / `modelAllowedEfforts()` / `readReasoningEffort()` / `isReasoningEffort()` / `capabilityOf()`, plus the `ReasoningEffort` / `ReasoningCapability` types.
- **Write shape is decided by the declaration**: `disable: "thinking"` → maintains both `thinking.type` and `reasoning_effort` (DeepSeek); `disable: "effort-none"` → writes only `reasoning_effort` (OpenAI has no `thinking` parameter, and writing it would be treated as an unknown parameter); no `disable` declared → writes only `reasoning_effort`, and `off` throws directly (Zhipu 5.3 family).
- **Factory models declare capabilities per the official docs** (the basis is recorded in the `constants.ts` comments):
  - `deepseek-flash` → `low/high/max`, can be disabled (`api-docs.deepseek.com/guides/thinking_mode`)
  - `glm-5.3` / `glm-5.3-flash` / `glm-5.3-flashx` → `low/high/max`, **cannot be disabled** (`docs.bigmodel.cn/cn/guide/capabilities/thinking`)
  - `glm-4.7-flash` → not adjustable (thinking is forced; `reasoning_effort` is supported only in 5.2+)
  - `gpt-6-astra` / `gpt-6.1-sol` / `gpt-6-luna` → `minimal/low/medium/high`, can be disabled with `reasoning_effort: "none"`
  - Models with no declaration are all treated as non-adjustable; no guessing

### 🔧 Changed

- **`createModel(scope, modelId)` → `createModel(scope, modelId, overrides?: Pick<AgentDefinition, "reasoningEffort">)`** — the new optional third parameter is passed in by `createAgent` as `definition.reasoningEffort`. When omitted, behavior is exactly as before (returns the model's `defaultParams` unchanged).

### ✅ Tests

- Added 22 cases in `shared/reasoning.test.ts`: capability declarations match the factory list, `off` is available only for models with `disable`, GLM-5.3 throws for both `medium` and `off`, OpenAI never writes a `thinking` key, round-trip consistency, Agent override and fallback.
- Added 13 cases in `config/migrate.test.ts`: old-field migration (tokens / chars / both / neither / dirty values), `guard` derivation, no migration when already in the new shape, input arguments are not mutated, and untouched entries keep the same reference during partial migration.
- Full suite **57 files / 599 cases** passing (6 skipped), `tsc --noEmit` and `build` with zero errors.

### 📄 Docs

- `docs/{zh,en}/sdk.md` added a "Reasoning effort" section (the three-layer model, the factory declaration table, write shapes, public API), and the core entity table now includes `Model.reasoning` and the Agent's two effort fields.

## [1.0.0-alpha.12] - 2026-10-22

### 💥 Breaking Changes

- **`createReadMcpResourceTool(mcpManager)` → `createReadMcpResourceTool(mcpManager, env: ToolEnv)`** — aligned with `createCallMcpTool` from alpha.11: `env` is used to read `maxToolOutput` and to resolve the endpoint bound to the current model. Downstream code calling this factory directly must add the second argument.
- **`view_image` no longer depends on the `deepseek` endpoint** — previously local images were always uploaded to the endpoint with `id === "deepseek"`, and when it was not configured it failed with "no deepseek endpoint configured, cannot upload local images". Now it is decided by capability bit: endpoints declaring `capabilities.filesApi` go through upload, all others go through base64 inlining, so local images can be viewed without deepseek. The returned message changed accordingly (including the transport and the fallback notes).
- **`Endpoint` gained the optional field `capabilities`** — non-breaking at the type level (optional), but semantically important: absent means "no special capabilities", i.e. no upload.

### 🚀 New Features

- **Single unified entry point for "local file → content block": `shared/content-blocks.ts`**. This logic was previously scattered across three places each doing its own thing (`ViewImageTool` hardcoding the endpoint id, MCP media block normalization, and yet another implementation on the CLI side); it is now consolidated into one place:
  - `fileToContentSection({ source, endpoint, model, signal, maxInlineBytes, deps })` → `{ section, transport, bytes, warning? }`; `source` supports four kinds of sources: `path` / `url` / `data` (`Uint8Array`) / `base64`.
  - Decision chain: http(s) URL → `image_url`; endpoint has Files API → upload to get a `file_id` (**falls back automatically** to inlining on failure); other endpoints + image → `image_url` + base64 data URL; other endpoints + non-image → `file` block + `file_data`; non-vision model + image → text hint; inline over the limit and upload impossible → throw (never silently stuffed into the request body).
  - Companion helpers: `resolveModelAndEndpoint()` (looks up the model and endpoint by the model name sent to the API), `supportsFilesApi()`, `mimeOf()` / `toDataUrl()` / `base64ByteLength()` / `contentHash()`, `clearUploadCache()`, `DEFAULT_MAX_INLINE_BYTES` (8 MiB).
  - **Exported from the package entry `src/index.ts` as public API** (`fileToContentSection` / `resolveModelAndEndpoint` / `supportsFilesApi` / `mimeOf` / `toDataUrl` / `base64ByteLength` / `contentHash` / `clearUploadCache` / `MIME_BY_EXT` / `DEFAULT_MAX_INLINE_BYTES`, plus the `FileSource` / `FileToSectionInput` / `FileToSectionResult` / `ContentTransport` / `UploadFn` / `EndpointCapabilities` types). Upper-layer applications should reuse this directly when building media messages instead of each reimplementing "upload or inline".
  - Upload cache: path sources key on "endpoint id + absolute path + mtime + size", in-memory sources key on the content sha256 (the same image is never uploaded twice), capped at 200 entries.
  - `deps.upload` is injectable, which makes testing easier and lets the upload implementation be swapped.
- **`Endpoint.capabilities.filesApi` capability bit** — only `deepseek` is marked `true` out of the box (the description says so as well). The criterion changed from "is the endpoint id deepseek" to the capability bit, so user-built endpoints get upload just by declaring it.

### 🔧 Fixed

- **MCP media is no longer always base64-inlined**: `image` / `audio` / `resource.blob` from `call_mcp_tool` now go through the unified entry point; when the endpoint has Files API capability they are uploaded and sent as `file_id`, so the request body no longer keeps ballooning with history; a failed conversion **does not drop the block** but degrades to a text note, so the whole tool call does not fail over a media problem.
- **Binary resources from `read_mcp_resource` were silently dropped**: previously only `contents[].text` was concatenated, so `blob` content such as images / PDFs simply vanished. Added `resourceToMessageSection()` — note that `readResource`'s contents look like `{ uri, mimeType?, text|blob }` and have **no `type` discriminator field**, so `toMessageSection` cannot be reused (otherwise text resources would be JSON-ified); `blob` is handed to the unified entry point.
- **`read_mcp_resource` now has output protection**: it shares the same rules as `call_mcp_tool` — text over the limit is written to disk as `result.txt` and a head/tail preview is returned, while media blocks stay in place; the return shape is likewise "text only → string / contains media → content block array".
- **Non-vision model degradation**: when `Model.vision !== true`, images degrade to a one-line text hint (applies to both local-path sources and MCP in-memory base64 sources), so `image_url` is not rejected by the server with a 4xx.
- **`edit` concurrency guardrail**: the `edit` / `batch_edit` tool descriptions state explicitly that "parallel `edit` on the same file is forbidden; use `batch_edit` for multiple changes; only different files may be parallelized" — a description-level deterrent (no runtime lock introduced).

### ✅ Tests

- Added 16 cases in `shared/content-blocks.test.ts`; `mcpTools.test.ts` was extended to cover the unified media entry point, non-vision degradation, `read` over-limit disk writes, and order preservation in mixed content; the assertions in `ViewImageTool` / `EditTool` / `BatchEditTool` were synced to the new semantics.
- Full suite **55 files / 569 cases** passing (6 skipped), `tsc --noEmit` and `build` with zero errors.

### 📄 Docs

- `docs/{zh,en}/sdk.md` added a "Local file → content block (unified entry point)" section, plus the `Endpoint` capability bit and notes on MCP media / degradation / output protection.
- `docs/{zh,en}/mcp.md` synced on the media transport and output protection rules for `call_mcp_tool` / `read_mcp_resource`.


## [1.0.0-alpha.11] - 2026-10-20

### 💥 Breaking Changes

- **`createCallMcpTool(mcpManager)` → `createCallMcpTool(mcpManager, env: ToolEnv)`** — the new `env` is used only to read `maxToolOutput`, and is passed in by `McpScopePlugin.instantiate` as `scope.env`. Downstream code calling this factory directly must add the second argument.

### 🚀 New Features

- **`call_mcp_tool` output protection**: MCP tools are the channel most likely to spit out hundreds of KB or even several MB of JSON in one go, and previously it was returned completely raw. Now when the text portion exceeds `maxToolOutput` (default 32768 characters), the full text is written to disk as `result.txt` and only a warning plus a head/tail preview are returned (`outputTooLarge` / `chars` / `head` / `tail` / `files`). It reuses the same `outputGuard` skeleton and the same configuration rules as the built-in tools; no separate threshold.
- **Media content blocks are passed through as-is**: `image` → `image_url` (`data:<mimeType>;base64,...`), `audio` → `file` (`file_data`, inlined data URL), `resource.blob` routed by mimeType to `image_url` / `file`. Media **does not count toward the character count, is not written to disk, and is never dropped** — only text is protected.
- **Return shape**: text only → plain string (consistent with the past); contains media → content block array.

### 🔧 Fixed

- **Non-text content blocks were silently dropped**: the old implementation only took `type === "text"`, so `image` / `audio` / `resource` / `resource_link` were all thrown away, leaving the model knowing only that "a block was not given to me". Now media is passed through, `resource.text` is merged into the body, `resource_link` becomes a `[resource_link] name · uri · mimeType` clue, and unknown types (such as `tool_use`) degrade to JSON text.
- **Content block order**: blocks are mapped strictly one by one in the original order of MCP `content[]`, so text sandwiched between images also keeps its position. When over the limit, a single warning block takes the place of the original **first** text block, the remaining text goes to disk, and media stays exactly where it was — even if text sits between two images, the correspondence between captions and images is not scrambled.
- **Threshold rule**: the limit is judged on the **total** character count of all text, not block by block (otherwise N segments of 30k characters each would all pass individually while together they could still flood the context).

### ✅ Tests

- `mcpTools.test.ts` 38 cases (8 new for content block mapping, 4 for output protection, 4 for order preservation). Full suite **54 files / 542 cases** passing, `tsc --noEmit` and `build` with zero errors.

### 📄 Docs

- `docs/sdk-design-v1.md` §9 on `call_mcp_tool` gained the content block mapping table, the output protection rules, and the folding rule that preserves order when over the limit; `../docs/{zh,en}/mcp.md` and the website mirror were synced.


## [1.0.0-alpha.10] - 2026-10-20

### 💥 Breaking Changes

- **`TaskMigrationService` → `HandoffService`, split into two layers, `handoff()` / `migrate()`** — "handoff" (writing a handoff document) and "migration" (handoff + starting a new session) used to be mixed into one method; now the concepts and the API map one-to-one:
  - `handoff(params)`: stop work → verify → write the document → validate (fall back on failure). **Does not touch the session**;
  - `migrate(params)`: after `handoff()`, clears history and injects the breakpoint message according to `strategy`.
  - Types moved along: `MigrationContext` → `HandoffContext` (added `mode` / `requestedMode` / `handoffPath` / `migrating`), `TaskMigrationServiceOptions` → `HandoffServiceOptions` (added `handoffDir` / `mode` / `skillDirs` / `minHandoffBytes`).
  - Hooks renamed: `onBeforeMigrate` → `onBeforeHandoff`; added `onHandoff` (after the document is written, before history is cleared).
- **Handoff documents are now written by "the original agent in its own session" (`mode: "self"`, the default)**, rather than by a separate standalone summary call. The old implementation serialized the history into `[role]: content` and handed it to a call with no tools and no context of the original session, so tool names and call arguments were all lost during serialization, and the writing side could not verify branches/changes/test status — it could only infer them — which was the root cause of the poor document quality. The `self` turn today: the original agent keeps its full context and tools and can `read` / `exec` / `git status` to verify before writing to disk.
- **`summary` (the old standalone summary) is kept as an escape mode**, and serves as the **one-way** fallback target when `self` fails (no `write` tool / file missing or too small (retry once) / tool or guard error). The reverse never happens — that would add one more full request at the moment the context is the fullest.
- **`AutoMigrateOptions` gained `resolveMode`**, moving "who performs the handoff" from plugin inheritance to a callback: it returns a `HandoffMode` or `null` (skip this migration). The CLI's `AutoMigrateConfirmPlugin` subclass therefore degrades into a pure callback.

### 🚀 New Features

- **`HandoffGuardPlugin`**: a one-shot tool guard for the handoff turn. It only allows `write` to the handoff document (compared after normalizing to an absolute path) and rejects `edit` / `batch_edit` / `rm` / `rename` / `mkdir` / `copy`. A rejection returns a string (soft rejection) rather than throwing — a thrown error would be marked by core as Error + `isPreventDefault`, killing the whole handoff turn outright. The boundary is recorded honestly: it cannot stop `exec`; it lowers the probability of mistakes, it is not a sandbox.
- **`ContextGuardPlugin` gained `isSuspended` / `suspendedRatio`**: during the handoff turn (`service.busy`) the hard limit is relaxed from `× 1.5` to `× 2`, so the turn is neither killed by mistake nor left without the circuit breaker.
- **Factory Skill mechanism**: `ConfigManager.ensureFactorySkills()` releases / syncs `skills/handoff/SKILL.md` in `bootstrap()`. The overwrite policy mirrors `syncManagedModels` — frontmatter marked `metadata.custom: "true"` is treated as user-owned and never overwritten; otherwise it syncs with the version. The content is inlined as a string constant in `config/factory-skills.ts` (`tsc` compiles it directly, no need to bundle non-TS assets).
- **The single source of truth for the handoff template is now the Skill**: `HANDOFF_SECTIONS` / `createPrompt()` are removed, and the code keeps only "read the Skill → inject → validate the file → fall back to `FALLBACK_HANDOFF_TEMPLATE` when it cannot be read". The Skill only covers "how to write"; the code only covers "where to write and what capabilities are available" (this system has no template variable engine, and placeholders are not invented).
- `HandoffService.createHandoffFileName()` (`<YYYYMMDD-HHmmss>-<first 8 chars of session id>.md`), `createHandoffInstruction()`, `createPostMessages(handoffPath)` (the breakpoint **gives only the path**, which the receiving side `read`s).

### 🔧 Fixed

- **Infinite recursion triggered by handoff**: the handoff turn is itself a `send()`, and its `onAfterSend` re-enters `AutoMigratePlugin`. It now yields on `service.busy` (`handoff()` / `migrate()` share one lock, which also rejects re-entry).
- **The handoff turn being triggered by itself / killed by the guard**: handoff happens exactly at the moment the context is the fullest. Besides yielding on `busy`, `agent.lastUsage` is cleared before the handoff turn starts (defense in depth) and cleared by the caller after migration (otherwise the guard would use the handoff turn's usage to kill the first message of the new session by mistake).

### ✅ Tests

- Added `HandoffService.test.ts` (24 cases), `HandoffGuardPlugin.test.ts` (7 cases), `factory-skills.test.ts` (7 cases); rewrote `AutoMigratePlugin.test.ts`, `ContextGuardPlugin.test.ts` (added 4 `isSuspended` cases). The full suite of **54 files / 525 cases** passes, with zero errors from `tsc --noEmit` and `build`.

### 📄 Docs

- `docs/sdk-design-v1.md` §18 rewritten as "Task handoff (HandoffService)" (two-layer semantics, Template as the single source of truth, two kinds of executor, three safeguards for self-handoff, the interface, breakpoint gives only the path); the §17 plugin chapter, the directory tree and the consumption examples were synced.
- `README.md` / `README.zh.md`, `../docs/{en,zh}/sdk.md`, `architecture.md`, `getting-started.md` and the website mirror synced.


## [1.0.0-alpha.9] - 2026-10-14

### ⚠️ Dependency

- **`@ai-zen/agents-core` bumped to `^4.5.1`** — docs-only patch; no SDK source change.

### 📄 Docs

- Corrected the factory-defaults description in `docs/sdk-design-v1.md`: the preset **model count is 8** (was 7), and `DEFAULT_MCP_CONFIG` ships **two** servers (`socket-pty` + `chrome-devtools`).

## [1.0.0-alpha.8] - 2026-10-14

### ⚠️ Dependency

- **`@ai-zen/agents-core` bumped to `^4.5.0`** — picks up `AgentNS.Message.subAgentUsage` and the `sumUsage()` primitive. The skill sub-agent tool (`call_skill_sub_agent`) is built on `AgentToolLazy`, so it inherits the delegation-boundary stamping with no SDK source change.

## [1.0.0-alpha.7] - 2026-10-14

### ⚠️ Dependency

- **`@ai-zen/agents-core` bumped to `^4.4.0`** — picks up `AgentNS.Message.usage` (per-message token usage, stamped from the final stream chunk). No SDK source change; the `workspace:^` range resolves to `^4.4.0` on publish.

## [1.0.0-alpha.6] - 2026-10-13

### 💥 Breaking Changes

- **`exec_async` renamed to `spawn`** — the tool wraps `child_process.spawn` and returns `{ success, pid, message }`, so the new name matches both the implementation and the "start a process, get its pid" contract. It also pairs cleanly with `exec`: `exec` runs and **waits** (captures output, has a `timeout`), `spawn` starts and **returns immediately**. Permission lists, skill `allowed-tools` and any prompt naming `exec_async` must switch to `spawn`. The behaviour is otherwise unchanged — still shell-parsed, still does **not** capture output (redirect to a file if you need it).
- **Built-in tool classes renamed to match their new tool names** — `ReadFileTool` → `ReadTool`, `WriteFileTool` → `WriteTool`, `ExecAsyncTool` → `SpawnTool`, with the source files renamed to match. The classes re-exported from `@ai-zen/agents-sdk` change accordingly, so consumers importing them by name must update.

## [1.0.0-alpha.5] - 2026-10-13

### 💥 Breaking Changes

- **All built-in tool names unified on `snake_case`** — the multi-word tools that used camelCase were renamed. A tool name is the API contract the model sees and is matched **verbatim** by the permission system, so any `permissions.allow` / `deny` list, skill `allowed-tools` entry or prompt that names a tool must be updated:

  | old | new |
  |---|---|
  | `readFile` | `read` |
  | `writeFile` | `write` |
  | `inspectFile` | `inspect_file` |
  | `findText` | `find_text` |
  | `batchEdit` | `batch_edit` |
  | `downloadFile` | `download_file` |
  | `generateImage` | `generate_image` |
  | `viewImage` | `view_image` |

  Single-word tools (`cwd`, `edit`, `glob`, `ls`, `mkdir`, `rm`, `rename`, `copy`, `exec`, `exist`, `sleep`), the already-`snake_case` `exec_async`, the MCP / skill wrapper tools and core's `indexed_search` are unchanged. Tool descriptions and docs were updated in the same pass.

### 🔧 Changed

- **Dependency `@ai-zen/agents-core` bumped to `^4.3.2`** (carries the `indexedSearch` → `indexed_search` rename).

### 📄 Docs

- Current-version references in `docs/zh` and `docs/en` updated to `1.0.0-alpha.5`.

## [1.0.0-alpha.4] - 2026-10-13

### 🔧 Changed

- **Dependency `@ai-zen/agents-core` bumped to `^4.3.1`** (declared as `workspace:^`, expanded to `^4.3.1` at publish time). Pulls in core 4.3.1's fix for interrupted parallel tool rounds — the assistant message carrying `tool_calls` and its results now stay all-in or all-out, so an interrupted parallel tool call no longer leaves orphan `tool` results that the server rejects. `AgentContext` gains `abortedToolRoundStrategy` (default `"fill"`) and `abortedToolRoundReason`; set `agent.abortedToolRoundStrategy = "drop"` to drop the whole round instead

### 📄 Docs

- Current-version references in `docs/zh` and `docs/en` updated to `1.0.0-alpha.4`.

## [1.0.0-alpha.3] - 2026-10-03

### 🔧 Fixed

- **`generateImage` `model` parameter description no longer points at a host-CLI command** — the description used to read "the configured image models can be viewed via `aiz config show`". Since tool descriptions ship inside every request's `tools` payload, that hint propagated into **every layer** of the agent stack: the model would `exec("aiz config show")`, but the CLI resolves a bare `aiz config show` invocation as stdio mode with the instruction `config show` — i.e. a **brand-new agent** — whose own `generateImage` description repeats the very same hint, producing a self-referential recursion that keeps spawning nested agents. The parameter now reads "if the specified model does not exist, this tool returns the list of currently available models", which matches the actual `!imageModel` branch in `call()` and stops the model from shelling out to the host CLI.

### 📄 Docs

- Current-version references in `docs/zh` and `docs/en` updated to `1.0.0-alpha.3`.

## [1.0.0-alpha.2] - 2026-10-03

### 🚀 New Features

- **`chrome-devtools` added to the factory default MCP config** — `DEFAULT_MCP_CONFIG` now ships two servers instead of one: alongside `socket-pty`, a freshly released `~/.ai-zen/mcp.json` includes `chrome-devtools` (`npx -y chrome-devtools-mcp@latest`, Google's official `chrome-devtools-mcp`), so browser debugging and automation work out of the box — page navigation, performance traces, network and console inspection, screenshots. Existing `mcp.json` files are still never overwritten, so user configurations (including custom flags such as `--executablePath`) are untouched. Defined in `packages/sdk/src/config/constants.ts`, released by `ConfigManager.ensureDefaultMcpConfig()`.

### ✅ Tests

- `ConfigManager.bootstrap.test.ts` now asserts the factory-default `mcp.json` carries both `socket-pty` and `chrome-devtools` (the latter resolved from the `chrome-devtools-mcp` package via `npx`), covering both the `bootstrap()` and `ensureDefaultMcpConfig()` paths.

### 📄 Docs

- Factory-default MCP descriptions in `docs/zh/mcp.md` / `docs/en/mcp.md` and `docs/zh/sdk.md` / `docs/en/sdk.md` now list both `socket-pty` and `chrome-devtools`.
- Current-version references in `docs/zh` and `docs/en` updated to `1.0.0-alpha.2`.

## [1.0.0-alpha.1] - 2026-10-03

### 💥 Breaking Changes

- **Factory model catalog refreshed (verified against vendor sources on 2026-10-03)** — every stale or retired model ID in `DEFAULT_APP_CONFIG.models` is replaced:
  - **OpenAI**: `gpt-5.5` → `gpt-6-astra` / `gpt-6.1-sol` / `gpt-6-luna`
  - **Zhipu**: `glm-5.1` / `glm-5v-turbo` → `glm-5.3` / `glm-5.3-flash` / `glm-5.3-flashx`
  - **DeepSeek**: `deepseek-v4-pro` / `deepseek-v4-flash` / `deepseek-v4-flash-vision-exp` → `deepseek-flash`. The two V4-Flash variants were retired by the vendor, and V4-Pro requests are routed to V4.1-Flash.
  - Defaults: `defaultModel` / `defaultMigrationModel` move from `deepseek-v4-flash` to `deepseek-flash`.
- **`Model.maxContextTokens` semantics clarified — it is the task-migration (handoff) trigger threshold, not the model context window** — `AutoMigratePlugin` does not estimate or learn: it only compares `usage.prompt_tokens` from the API response against this value. The previous comment read "context window token limit", which is why values had been filled in with raw window sizes. Values are now ~25% of the real window (250K for ≥1M-window models), except `glm-4.7-flash` (200K window) which uses 100K.

### 🚀 New Features

- **Managed model catalog sync (`custom` opt-out)** — `ConfigManager.ensureDefaultConfig()` now reconciles the factory catalog on every `bootstrap()`. Entries in `models` / `imageModels` that do **not** carry `custom: true` are dropped and replaced by the latest `DEFAULT_APP_CONFIG` definitions; entries marked `custom: true` are treated as user-owned and kept verbatim (user wins on id collision, no duplicates). A dangling `defaultModel` / `defaultImageModel` / `defaultMigrationModel` falls back to the factory default, so no reference is ever left pointing at a removed model. `endpoints` are never managed. The sync is idempotent — it only writes when something actually changed. Implemented in `ConfigManager.syncManagedModels`.
- **`Model` / `ImageModel` gained an optional `custom?: boolean` field** — marks an entry as user-owned so the factory sync leaves it untouched.

### ✅ Tests

- Added coverage for the model catalog sync: stale non-custom entries replaced, `custom: true` entries preserved, user version winning on id collision without duplication, image models reconciled, dangling default IDs falling back, and idempotency across repeated calls.
- E2E model IDs updated to the current vendor names (`deepseek-flash`).

### 📄 Docs

- Current-version references in `docs/zh` and `docs/en` updated to `1.0.0-alpha.1`.
- `DEFAULT_APP_CONFIG` row in `sdk-design-v0.md` updated to the new model catalog.

## [1.0.0-alpha.0] - 2026-09-30

### 💥 Breaking Changes

- **`Provider` renamed to `Scope` (fully removed, no compatibility alias)** — `runtime/Provider.ts` is migrated to `scope/Scope.ts`. All `provider` fields / params / variables are renamed to `scope`: `SdkAgent.provider` → `SdkAgent.scope`, `createAgent(scope, …)`, `createModel(scope, …)`, `createSubAgentTool(def, scope)`. `FilterOutput` / `ExcludeOptions` / `FilterOptions` move from `runtime/Provider` to `scope/Scope` accordingly.
- **Capability sources "delegated" to `ScopePlugin` (new capability-plugin contract)** — `Scope` degrades to a pure orchestration container: it only holds `config` / `cwd` / `env` / `agentsDir` and orchestrates the three-stage pipeline (discover → filter → instantiate). The four capability sources previously hard-coded in `Provider.refresh/filter/instantiate` are split into **5 standard plugins**, each self-containing its discovery state and instantiation logic:
  - `BuiltinToolsScopePlugin` (`id: "builtin"`) — 20 built-in tool classes
  - `UserToolsScopePlugin` (`id: "user-tools"`) — `tools/*.js`
  - `SkillsScopePlugin` (`id: "skills"`) — `SKILL.md` + `load_skill` / `call_skill_sub_agent`
  - `McpScopePlugin` (`id: "mcp"`) — `mcp.json` + a private `McpConnectionManager` + `load_mcp` / `call_mcp_tool` / `read_mcp_resource`
  - `SubAgentsScopePlugin` (`id: "subagents"`) — `sub-agents/*.json`
- **`Scope` no longer accepts capability-source paths, nor exposes an aggregated candidate set** — `new Provider({ config, cwd, agentsDir, skillsPaths, toolsPaths, subAgentsPaths, mcpPaths })` → `new Scope({ config, cwd, agentsDir })`. Paths are now held by the plugins (pass absolute paths, or pass relative ones that each plugin joins against `scope.cwd` during `discover()`). `Scope` no longer has `builtinTools` / `userTools` / `subagents` / `skills` / `mcps` / `mcpManager` fields.
- **`Provider.create()` removed** — replaced by explicit assembly: `new Scope({...}).use(...plugins)` → `await scope.init()`. (The static `create` shortcut is removed for now, to be revisited later.)
- **Plugins must be assembled explicitly** — `Scope` registers no default plugins itself; without assembly it has "empty capabilities". The convenience factory `allInOne({ skillsPaths, toolsPaths, subAgentsPaths, mcpPaths })` always returns the 5 standard plugins for one-shot assembly.

### 🚀 New Features

- **New `ScopePlugin` extension point** — contract `{ id; discover?; candidates; instantiate; dispose? }`, an extension point independent of core's `AgentPlugin` (Agent runtime hooks):
  - `discover?(scope, { silent })` — stage 1 · discovery (may be async, re-scans internally)
  - `candidates(scope, definition)` — stage 2 · contribute four-dimension candidate names (including availability checks, e.g. a synchronous `isAvailable`)
  - `instantiate(scope, filtered)` — stage 3 · produce `Tool[]` from the allowed names after filtering
  - `dispose?()` — release (e.g. disconnect MCP)
- **New `Scope` API**: `use(...plugins)` (chainable, variadic), `getPluginById(id)` (for external code / plugins to query plugin state), `plugins` (read-only view), `init()` / `refresh({ silent })` / `filter()` / `instantiate()` / `buildTools()` / `dispose()`. Calling `use()` after `init()` throws.
- **`dispose()` symmetric with `init()`** — calls each plugin's `dispose()` in reverse order; `McpScopePlugin.dispose()` → `mcpManager.disconnectAll()`, so MCP long-lived connections no longer rely solely on an idle timeout.
- **`allInOne()` convenience factory** — always returns the 5 standard plugins; order is priority (`builtin → user-tools → skills → mcp → subagents`; on dedupe, later registrations override earlier ones, so user tools can still override same-named built-in tools).
- **`McpScopePlugin.hasConfig()`** — lets `UnknownToolHintPlugin` determine "whether MCP config exists" (replacing a direct read of `provider.mcpPaths`).

### 🛠 Optimized

- **`UnknownToolHintPlugin` constructor now takes `{ scope }`** — it learns the MCP config via `scope.getPluginById(McpScopePlugin.ID)?.hasConfig()`; behavior semantics are unchanged (config present but `call_mcp_tool` denied → hint about permission; available → guide usage; no config → just hint that it doesn't exist).
- **`AutoRefreshToolsPlugin`** — now goes through `agent.scope.refresh()` / `agent.scope.buildTools()`.
- **Progressive-disclosure (lazy-loading) design unchanged** — the schema of `load_skill` / `call_skill_sub_agent` / `load_mcp` / `call_mcp_tool` / `read_mcp_resource`, enum disclosure (`createDisclosureParam`), the `include_manifest` switch, `touch` renewal, and `call_skill_sub_agent` reusing the parent tool set while excluding itself to prevent recursion — all **preserved verbatim**, merely moved from `Provider.instantiate()` to the `instantiate()` of `SkillsScopePlugin` / `McpScopePlugin`. Permission semantics are unchanged (denying `load_*` on the `tools` dimension cuts off the disclosure channel; denied skills/mcps never enter an enum).

### 📄 Docs

- Added [`docs/sdk-design-v1.md`](docs/sdk-design-v1.md) (the v1 design source of truth, covering the Scope / ScopePlugin architecture, the five plugins, and a migration guide); the old doc is renamed to [`docs/sdk-design-v0.md`](docs/sdk-design-v0.md).

### ✅ Tests

- All tests migrated to Scope + ScopePlugin: `capabilities.test.ts` rewritten to be organized by plugin dimension (built-in / SubAgent / Skill / MCP / user tools + lifecycle), with `createAgent` / `createModel` / `SdkAgent` / `UnknownToolHint` / `AutoRefreshTools` / `subAgentTools` / `integration` / `e2e-*` updated accordingly. SDK suite: **498 passed / 2 skipped** (including chat / view-image e2e against the real DeepSeek API).

## [0.12.0] - 2026-09-29

### 🚀 New Features

- **Unified tool output protection (`maxToolOutput`)** — `AppConfig` gains `maxToolOutput?: number` (in characters, default 32768; the factory `DEFAULT_APP_CONFIG` already writes this value). New output-protection skeleton `guardOutput()` (`capabilities/implements/builtin/outputGuard.ts`): tools declare their policy via three callbacks — `isOverLimit(content)` (the tool reads config itself to decide, including a combined measure), `dump(dir, content)` (the dumped-file list; the default is "warn only, no dump"), `buildWarning(ctx)` (the return body, with preview and stats); the skeleton only does two things: "decide → return as-is when under the limit / dump when over". The dump directory is `<os.tmpdir()>/ai-zen/tool-output/<tool>-<timestamp>-<random>/`, isolated and non-overwriting per call, with no self-cleanup (relying on the OS's policy for temp directories). Wired into:
  - **`exec`** — when `stdout + stderr` combined exceed the limit, they are dumped to separate files `stdout.log` / `stderr.log`, returning a warning + head/tail preview per stream (1000 chars each) + char/line counts; the original `exitCode` / `killed` / `terminated` fields are preserved;
  - **`findText`** — dumps `result.json`, returns a warning + head preview (1000 chars); the existing `maxMatches` / `maxFileSize` / `maxLineLength` params are unchanged;
  - **`glob` / `ls`** — dumps `result.json`, returns a warning + head preview, and hints how to narrow the scope (a more precise `pattern` / `exclude`, or switching to `glob`);
  - **`readFile`** — does **not** dump on overflow, only returns a warning and suggests batched reads via `range`.
  - Also exports `headPreview()` / `headTailPreview()` for tools to build previews as needed (the preview text is generated by each tool itself).
- **`readFile` gains a `range` param (optional)** — `range: [startLine, startCol, endLine, endCol]`, all 0-based, with `-1` meaning the last index; e.g. `[0, 0, 100, -1]` means "read from line 0 col 0 through line 100's last column". The 300KB read threshold is unchanged — the read threshold (whether a file can be read) and the output threshold (whether to dump) are independent.
- **New `inspectFile` tool (`InspectFileTool`)** — surveys a file's structural overview without reading content, complementing `readFile`'s `range` (look at the structure first, then decide the read range). Returns `path` / `bytes` / `lines` / `chars` / `maxCol` / `lineIndexOfMaxCol` (0-based) / `avgCol` / `lineEnding` (`LF` / `CRLF` / `mixed`); an optional `withColCountMap: true` returns a "line index → column count" object map. Streamed scan, **not limited by the 300KB read threshold**; columns are counted as characters, excluding the line-ending newline; on overflow the detail is not dumped, only the overview plus a hint that "the file scale exceeds the processable range". Built-in tool classes increased from 19 to 20.
- **`batchEdit` output slimmed down** — successful items no longer echo the old and new text; when all succeed it returns `{ result: "success", replacedCount }`; when there are unmatched items it returns `{ result: "partial", replacedCount, failed: [{ oldText, newText, reason }] }`, echoing only the problematic old and new text, so large blocks aren't echoed back to inflate the output.
- **`AgentDefinition` gains a `custom` field** — when `true`, SDK init does not touch the Agent's built-in content (e.g. the default prompt). The factory `DEFAULT_AGENT_DEFINITION` carries `custom: false`: `ensureDefaultAgent()` **syncs only the factory prompt** when `custom !== true` (user changes to `name` / `permissions` / `modelId` etc. are preserved), and when the prompt is identical it writes nothing and leaves `updatedAt` untouched (randomly generated message `id`s are ignored in the comparison to avoid timestamp drift).
- **Default Agent prompt adjusted** — the original rules are replaced by two: ① when a user decision is needed, ask only one question at a time; ② the current conversation is Node.js-driven, so you can write Node.js scripts to perform complex tasks and run them via the `exec` tool.

### ✅ Tests

- Added `outputGuard.test.ts` (skeleton: return as-is under the limit / dump + warning over the limit / warn-only without `dump` / directory isolation / `headPreview` and `headTailPreview`), `InspectFileTool.test.ts` (overview fields, the `colCountMap` map, CRLF and mixed, no trailing newline on the last line, empty files, files over 300KB, detail-overflow degradation, directories and non-existent paths), and overflow/range-read cases for each tool; `ConfigManager.bootstrap.test.ts` covers `custom: true` skipping, syncing only the prompt, and not writing when identical. SDK suite: **499 passed / 6 skipped**

## [0.11.0] - 2026-09-28

### 💥 Breaking Changes

- **`createCallSkillSubAgentTool` drops the third param `provider`** — the Skill sub-agent no longer re-resolves its tool set via `provider.buildTools(parent.definition, …)`; instead it **reuses the parent Agent's tool set directly** (`ctx.agent.tools`), excluding only `call_skill_sub_agent` itself: as a one-shot conversational clone, the Skill sub-agent reuses the caller's capabilities without a second permission pass, while also preventing chained skill self-recursion. Callers that passed a `Provider` must drop that argument

### 🚀 New Features

- **Skill sub-agent brought into the unified delegation boundary** — `call_skill_sub_agent` is now backed by `AgentToolLazy` (previously an in-place `CallbackTool`), so it shares the same `onSubAgentStart` / `onSubAgentEnd` plugin hooks and `sub-agent-start` / `sub-agent-end` events as regular SubAgent tools. Consumers that plug guards into `ctx.subAgent` (e.g. a context guard) and those that render sub-agent streaming output (e.g. the CLI) now cover this path

### 🛠 Optimized

- **Skill sub-agent construction consolidated into `buildAgent`** — the sub-agent's initial messages (`System(SKILL.md content)` + `User(task)`) are now decided by `buildAgent` (leveraging core 4.3.0's optional `messages`); the previously hand-written abort linkage and return-value handling are deleted, delegated to the tool base class for a unified implementation
- **Validation failures now throw** — a missing `skill_id`, or a Skill that doesn't declare `sub-agent: true`, now throws an error (previously it returned a hint text); the normal path is constrained by the `skill_id` enum, so it isn't triggered
- **Dependency `@ai-zen/agents-core` bumped to `^4.3.0`** — the dependency declaration stays `workspace:^`, expanded to `^4.3.0` by pnpm at publish time. core 4.3.0 makes `AgentToolLazy.messages` optional

### ✅ Tests

- The `createCallSkillSubAgentTool` cases in `skillTools.test.ts` are rewritten around `AgentToolLazy`: tool contract unchanged, unknown Skill throws, non-sub-agent Skill throws, delegation boundary (`onSubAgentStart` and `sub-agent-start` dispatch, the child reusing the parent tool set while excluding itself, initial messages drawn from SKILL.md and `task`); SDK suite: **463 passed / 6 skipped**

## [0.10.0] - 2026-09-28

### 🚀 New Features

- **`load_mcp` gains an `include_manifest` switch (optional boolean, default `true`)** — the default behavior is unchanged verbatim (returns the full `{ tools, resources }` manifest, with tools carrying the full `inputSchema`); passing `false` explicitly only establishes the connection and returns a summary `{ server, connected, tools: count, resources: count }`, without any tool/resource definitions. It serves the "connection has gone stale after a process restart, but the manifest already exists in context" scenario: rebuild the connection only, without re-injecting tens of KB of tool definitions into the context, saving tokens. The full manifest stays inside `McpConnectionManager`, and `call_mcp_tool` / `read_mcp_resource` behavior is unchanged; the `server` param enum, the tool-name table, and `DYNAMIC_TOOL_NAMES` are all unchanged (the prefix-cache structure is unaffected). The failure-path and already-connected-path semantics are identical in both modes; `docs/sdk-design.md` §9 updated accordingly

### 🛠 Optimized

- **Dependency `@ai-zen/agents-core` bumped to `^4.2.0`** — the dependency declaration stays `workspace:^`, expanded to `^4.2.0` by pnpm at publish time. core 4.2.0 adds the sub-agent delegation blocking hooks `onSubAgentStart` / `onSubAgentEnd` and renames the existing `sub-agent` event to `sub-agent-start` (a core-side breaking change); the SDK doesn't listen to that event internally, so no source adaptation is needed. Consumers listening to that event must rename accordingly

### ✅ Tests

- `mcpTools.test.ts` gains 4 cases: silent + not connected, silent + connected, explicit `true`, silent + connection failure; SDK suite: **461 passed / 6 skipped**

## [0.9.4] - 2026-09-20

### 🔧 Fixed

- **MCP `sse` transport switched to a real SSE connection (`SSEClientTransport`)** — previously `http` and `sse` were handled together, both using `StreamableHTTPClientTransport` (Streamable HTTP: POST to send messages + an optional SSE stream), which made legacy HTTP+SSE servers declared as `type: "sse"` (GET to open the SSE stream, POST to the endpoint to send messages) actually run on a mismatched protocol stack. Now they are split by transport: `http` → `StreamableHTTPClientTransport`, `sse` → `SSEClientTransport` (both built-in official SDK implementations). `headers` are still passed through via `requestInit`, applied uniformly by the SDK to the SSE stream setup (GET) and message-sending (POST) requests; the error behavior when `url` is missing is unchanged. The `McpServerConfig.transport` comment and `docs/sdk-design.md` §10/§11 updated accordingly

### ✅ Tests

- Verified against a real MCP server (`packages/test-project/mcp-servers/sse-server.mjs`, legacy HTTP+SSE protocol): connection setup, tool discovery (`echo` / `add`), tool calls, and disconnect/reconnect; and confirmed the runtime transport instance is `SSEClientTransport`

## [0.9.3] - 2026-09-01

### 🔧 Fixed

- **`createAgent` no longer pollutes the Agent definition template (`definition.messages` reference isolation)** — when creating an Agent, `definition.messages` is now snapshot (`[...(definition.messages ?? [])]`) instead of being referenced directly. Previously the definition array was passed straight to `AgentContext.messages` (a mutable runtime array), so during a conversation `append()` would write the full conversation history back into `definition.messages`, causing:
  - the task-migration `prune` branch to expand the polluted "full history" instead of the template → old messages were neither physically deleted nor marked `omit`, yet the newly injected breakpoint message was visible;
  - the `omit` branch's `preserveCount` to equal the full length because `definition.messages` and `agent.messages` pointed to the same array → history messages could not be marked `omit`;
  - `/new` to copy from the polluted template, so a new conversation inherited the old history.
  - Also fixes a crash when creating an Agent whose definition lacks a `messages` field (`undefined`) (with a `?? []` fallback).

### ✅ Tests

- `createAgent.test.ts` gains: `append` does not pollute `definition.messages` (reference isolation); an Agent whose definition lacks a `messages` field is created normally

## [0.9.2] - 2026-08-31

### 🎯 Optimized

- **Default Agent prompt refactored (`DEFAULT_AGENT_DEFINITION`)** — streamlined and stylistically unified:
  - the persona is set to "witty and humorous, rigorous and reliable"
  - the original 8 principles are compressed into one core rule: whenever you hit any situation that is unclear, uncertain, contradictory, or that might affect the result, stop immediately and ask the user directly, rather than filling in the gaps yourself, guessing, or forcing ahead
  - a new "terse" principle: state only the result and necessary explanation; the execution process (tool calls, reads/writes, searches, etc.) is already visible to the user, so don't restate it, to save tokens
  - guards retained: proactively call tools, report faithfully, and act only within the scope you've been assigned
  - injects "current operating system" info, dynamically using `process.platform` to adapt to different platforms
- **`ViewImageTool` gains a local-URL check** — a new `isLocalUrl()` rejects the `file://` protocol and http(s) URLs pointing to local loopback addresses (`localhost`/`127.0.0.1`/`[::1]`/`0.0.0.0`) (API providers cannot download them), erroring early in the call; `function.description` and the `path_or_url` param description now add "local URLs are not supported; use a file path for local images"

## [0.9.1] - 2026-08-28

### 🔧 Fixed

- **SDK-produced messages now always carry an `id`, aligned with core 4.1.0's required `Message.id`** — `TaskMigrationService.createPostMessages()` returns a `Message.User`, and the default agent / sub-agent definitions (`DEFAULT_AGENT_DEFINITION` / `DEFAULT_SUBAGENT_DEFINITION`) build their messages via `Message.System` / `Message.User`. This removes the last places where a bare object literal `{ role, content }` was assigned to `AgentNS.Message`, which would now fail to compile under core 4.1.0 (where `Message.id` is non-optional). Consumers no longer need to patch a missing `id` on SDK-generated messages (e.g. a desktop-side `ensureId` bridge)
- **No breaking change to public API** — only internal message construction was switched to the `Message` factory methods; exported types and method signatures are unchanged

### ✅ Tests

- SDK suite re-checked green against core 4.1.0 (`Message.id` required)

## [0.9.0] - 2026-08-28

### 🎯 Optimized

- **`TaskMigrationService.migrate` gains a `strategy` switch** — controls how history is handled after migration:
  - **`omit` (default)**: history messages are marked `omit: true` (kept in `agent.messages` for audit/replay, but `Agent.formatHistory()` filters them out), and a "conversation breakpoint" message (handoff doc + handover instructions, role=user) is appended as the new context start. The sequence sent to the model becomes `[definition.messages, breakpoint message]`. Reuses Core's existing `omit` mechanism — no Core changes needed.
  - **`prune`**: physically drops history, keeping only `definition.messages` + breakpoint message (the previous replace behavior).
  - The default can be set via `strategy` when constructing `TaskMigrationService`, and overridden per `migrate()` call (`MigrationStrategy` type is exported).
  - `agent.messages` is rebuilt via a **shallow copy** to avoid mutating objects referenced by `definition.messages` (prevents polluting the template).
  - `historyText` (fed to the model to generate the handoff doc) now **filters omitted history**, so repeated migrations don't re-feed old omitted history to the model.
  - `AutoMigratePlugin` still only decides *when* to trigger — no changes needed.

### ✅ Tests

- `TaskMigrationService` / `AutoMigratePlugin` assertions updated to the omit semantics (history marked omit + trailing breakpoint + system prompt preserved).
- New case: `historyText` filters already-omitted history.
- New case: `strategy=prune` (constructor default + `migrate` param override) physically drops history.

## [0.8.0] - 2026-08-24

### ⚠️ Breaking

- **`TaskMigrationService` is now an instantiated, self-contained migration service** — it holds no model call of its own: `migrate()` reuses the passed `agent`'s own `client` / `model` / `modelConfig` to generate the handoff document, so it needs no `Provider` and no standalone "migration Agent" object (and no duplicated `config + modelId` model wiring). `migrate()` is an instance method that serializes history, calls the model to generate the handoff document, and replaces `agent.messages`.
  - `TaskMigrationServiceOptions` = `{ client?, model?, modelConfig?, onBeforeMigrate?, onMigrated?, logger? }` — pass `client`/`model`/`modelConfig` to override the model call used for the handoff; when omitted, `migrate()` falls back to the passed `agent`'s own config
  - `migrate({ agent, promptTokens?, maxTokens? })` — `agent` is the only runtime param (its `client`/`model`/`modelConfig` back the model call); the migration hooks are flat on the service instance (no `hooks` wrapper)
- **`AutoMigratePlugin` narrowed to a trigger-only role** — constructor takes `{ service, maxTokens }`; it only detects token overflow in `onAfterSend` and delegates to `service.migrate({ agent, promptTokens, maxTokens })`. No hooks on the plugin.
- **Removed** — `TaskMigrationService.createAgentDefinition` (the service calls the model directly, so a standalone migration Agent definition is unnecessary) and `BuildMigrationAgentOptions`; `MigrationContext` no longer carries `migrationAgent` (records `model` instead).
- **New exports** — `MigrationContext`, `TaskMigrationServiceOptions`.

### 🛠 Optimized

- `serializeMessages` moved from `AutoMigratePlugin` private to `TaskMigrationService` public static.
- The pure-tool statics (`createPrompt` / `createPostMessages` / `serializeMessages`) remain `static`; the instance `migrate()` reuses the passed `agent`'s model client. The "should migrate" check (`promptTokens > maxTokens`) lives in `AutoMigratePlugin` (the trigger side), not on the service.
- Migration failure still leaves `agent.messages` unchanged (atomic); hook errors are caught and logged, never interrupting the migration flow.

### ✅ Tests

- `TaskMigrationService`: statics (`createPrompt` / `createPostMessages` / `serializeMessages`) + `migrate` (model call, hook contexts, failure atomicity) — all green.
- `AutoMigratePlugin`: trigger-only behavior (overflow → `service.migrate`; below threshold / no usage → no model call).

## [0.7.1] - 2026-08-25

### 🚀 New Features

- **`FindTextTool` (findText) gains three-layer output protection** — prevents search results from blowing up the context window:
  - **`maxMatches`** (default 200) — caps the total number of matches; once reached, scanning stops and the result is marked `truncated`
  - **`maxFileSize`** (default 300KB, aligned with `ReadFileTool`) — files larger than this are **skipped** rather than rejected, so an oversized file doesn't block the whole search
  - **`maxLineLength`** (default 200) — each matched line's `content` and the regex `match` substring are truncated (with a trailing `…`)
  - All three are optional parameters that can be overridden by the caller; when truncated the result returns `{ truncated: true, totalMatches, results }`, while non-truncated results keep the original JSON array shape (backward compatible)

## [0.7.0] - 2026-08-14

### ⚠️ Breaking

- **`@ai-zen/agents-core` upgraded to 4.0.0** — the SDK now runs on the **official OpenAI SDK**: `createModel(provider, modelId)` returns `{ client, model, modelConfig }` (an `openai` client + model name + params spread into the request) instead of a `ChatCompletionModel`; `SdkAgent` / `createAgent` construct with `{ client, model, modelConfig }`; `GenerateImageTool` calls `client.images.generate`
- **Plugin mechanism promoted to core** — `AgentPlugin` / `SendContext` / `HookResult` now live in `@ai-zen/agents-core` (re-exported by the SDK for compatibility). `SdkAgent` no longer implements its own `use` / `init` / hook iteration, and the `onUnknownTool` property hack is gone — it inherits everything from Core `Agent`
- **`SdkAgent.defaultUnknownTool` override removed** — the MCP-aware unknown-tool hint moved out of the class into a standalone plugin (see `UnknownToolHintPlugin` below); Core `Agent` now keeps only a simple built-in hint
- **`SdkAgent.permissions` field removed** — the Agent no longer carries its own `permissions` copy; read `agent.definition.permissions` instead (single source of truth). `AutoRefreshToolsPlugin` and `call_skill_sub_agent` were updated accordingly
- **`ContextGuardPlugin` default `ratio` changed from 1.2 to 1.5** — the guard now trips at 50% over `maxTokens` (user setting) instead of 20%

### 🚀 New Features

- **`UnknownToolHintPlugin`** — new standalone plugin providing the MCP-aware unknown-tool hint (replaces the removed `SdkAgent.defaultUnknownTool` override). Register explicitly: `agent.use(new UnknownToolHintPlugin({ provider }))`; without it, unknown tools fall back to Core's simple built-in hint
- **`Model.vision` field + self-declared tool availability** — models can be marked `vision: true`. `SdkCallbackTool` gains `isAvailable(config, definition)`: tools **self-declare** availability by directly inspecting the full app config and agent definition (e.g. `GenerateImageTool` requires `defaultImageModel`, `ViewImageTool` requires a vision model). All **19 built-in tools** live in `BUILTIN_TOOL_CLASSES` (discovery does no filtering); `Provider.filter`/`buildTools` take the `AgentDefinition` and call `isAvailable` at build time (when the model is already known) to filter the final tool set — no hard-coded tool names, and no runtime duplication (vision checks live only in `ViewImageTool.isAvailable`)
- **`ViewImageTool`** — let the Agent view/analyze an image (vision models only): a network URL returns an `image_url` content block; a local path is auto-uploaded via the Files API (`client.files.create`, `purpose: "user_data"`) and returned as a `file` content block (no base64). Always registered as a built-in candidate; filtered out by `buildTools` for non-vision models (a runtime check remains as a defensive guard)
- **`GenerateImageTool` returns a plain string** — it always returns JSON text with the image URLs plus `viewImage` / `downloadFile` hints; how the generated image is consumed (view / download / forward) is left to the model and the caller, instead of forcing image content blocks on vision models
- **`SdkCallbackTool.exec` passes content-section arrays through** — aligned with Core's `Tool.exec` returning `AgentNS.MessageContent`; other values are still JSON-serialized

### 🎯 Optimized

- `createAgent` / `subAgentTools` / `skillTools` adapted to the new Agent constructor (`{ client, model, modelConfig }`)
- The plugins (`AutoMigratePlugin` / `AutoRefreshToolsPlugin` / `ContextGuardPlugin` / `UnknownToolHintPlugin`) now type their hooks from core's `AgentPlugin` / `HookResult`

### ✅ Tests

- Adapted `createModel` / `SdkAgent` / `Provider` / `createAgent` / `AutoRefreshToolsPlugin` / `ContextGuardPlugin` / `skillTools` / e2e tests to the core 4.0.0 API — all green (incl. real DeepSeek API e2e)

## [0.6.0] - 2026-08-14

### ⚠️ Breaking

- **`SdkCallbackTool` constructor no longer takes `function` — construction is now `super({ env })` only** — the tool definition (`function`) is declared by each tool as a **class-body field**, colocated with its `call` implementation. The constructor now takes an options container (`SdkCallbackToolOptions`, currently containing `env` as its core field and open to future extension). Any custom tool previously writing `super({ function, env })` must move its `function` definition into a class-body field and call `super({ env })`. `SdkCallbackToolOptions` is exported for external consumers
- **`SdkCallbackTool.call` now forwards the full `ToolCallContext`** — `call(input)` becomes `call(input, ctx?)`. Concrete tools may read the second argument (e.g. `ctx?.signal`) for abort support. This is additive (optional argument), so existing single-argument `call`s keep compiling
- **`@ai-zen/agents-core` upgraded to 3.4.0** — the `Tool` base class no longer requires passing `function`/`type` via its constructor; `CallbackTool` / `AgentToolLazy.buildAgent` no longer use `this`-injection and now receive `(parsed_args, ctx)`. SDK callbacks that previously read `this.agent` now read `ctx.agent` instead (`call_skill_sub_agent` in skillTools, `buildAgent` in subAgentTools)

### 🛠 Optimized

- **All 18 built-in tools now declare their `function` definition as a class-body field** — the definition lives next to the `call` implementation (single source of truth), instead of being passed separately through the constructor
- Aligned SDK tool context access with core's explicit `(parsed_args, ctx)` convention
- **Per-tool abort signal support** — high-value tools now honor interruption via `ctx?.signal`:
  - **`sleep`** — listening for abort on the wait timer, returning early so a long wait is interrupted instead of blocking
  - **`exec`** — killing the child process on abort (marking `terminated: "aborted"` distinct from `"timeout"`), with a fallback to avoid hanging if the signal kills the shell
  - **`downloadFile`** — passing the signal to `fetch`, and cleaning up any partially-written file on abort
  - **`generateImage`** — passing the signal to the image-model request (the underlying `fetch` already supports it), returning an aborted result on interruption
  - **`glob` / `findText`** — checking `ctx.signal` during directory-tree traversal (and after each file read), stopping the scan early and returning the partial results with an `aborted` flag when interrupted
- **MCP tool signal forwarding** — `call_mcp_tool` and `read_mcp_resource` now forward `ctx.signal` into the underlying MCP SDK `callTool` / `readResource` request options, so a remote call can be interrupted
- **Sub-agent abort linkage** — sub-agent tools (`AgentTool`, `AgentToolLazy`; used by `createSubAgentTool` and `call_skill_sub_agent`) now listen for the outer `ctx.signal` and call `agent.abort()` on the child agent, so a long-running sub-agent is stopped when the parent call is aborted

### ✅ Tests

- Updated `SdkCallbackTool` / `capabilities` tests for the new `function` assignment and `super({ env })` construction; added a test asserting `SdkCallbackTool.call` receives the forwarded `ToolCallContext`
- **Added abort tests** for `sleep` (early return + immediate abort), `exec` (child killed + `terminated: "aborted"`), `downloadFile` (abort cleanup of the partial file), `generateImage` (aborted result), `glob`/`findText` (early scan stop), plus MCP `callTool`/`readResource` signal forwarding and sub-agent abort linkage. SDK suite now at **435 passed**, **3 skipped**; core at **198 passed**, **17 skipped**

## [0.5.7] - 2026-08-13

### 🛠 Optimized

- **`@ai-zen/agents-core` dependency upgraded to 3.3.1** — dual-set inner-loop task semantics + unified Assistant placeholder at inner-loop start; SDK 426 tests (incl. real DeepSeek e2e) all pass, fully compatible

## [0.5.6] - 2026-08-14

### 🚀 New Features

- **`AgentPlugin` gains the `onToolCall` interception hook** — corresponding to Core 3.3.0's `onToolCall` hook: fired before every tool call execution, receiving the **same `ToolCallContext` instance** that is passed to `Tool.exec(ctx)`. Returning a string rejects the tool (not executed; the reason is returned to the LLM as the tool result and the conversation continues to the next round); returning `undefined` allows execution. Multiple plugins run in registration order and any one returning a string rejects (short-circuit). `SdkAgent.send()` wraps this hook into plugin iteration before delegating to `super.send()`, isomorphic with the existing inner-loop hooks, and clears it afterwards

### 🛠 Optimized

- **`@ai-zen/agents-core` dependency upgraded to 3.3.0** — `FunctionCallContext` was unified into `ToolCallContext` (a single class spanning interception decision → execution). SDK internal references (`SdkCallbackTool.exec`, skill / sub-agent tool callbacks) are synced to `ToolCallContext`, while the deprecated `FunctionCallContext` alias is retained for backward compatibility

## [0.5.5] - 2026-08-13

### 📄 Docs

- **README translated to English** — the main `README.md` is now English-first, with the original Chinese content preserved as `README.zh.md`
- **Package metadata standardized** — `description` unified to English across packages

## [0.5.4] - 2026-08-05

### 🚀 New Features

- **`ExecAsyncTool` (exec_async) now uniformly uses shell parsing** — removed the manual word-splitting logic on Unix; all platforms now execute via `spawn(command, [], { shell: true })`. The tool description explicitly tells the agent it does not capture output itself; to retain/inspect output, use shell redirection to a file (`>` / `>>`) in the command, and shell syntax such as pipes (`|`) is supported

### 🎯 Optimized

- **`ExecTool` (exec) `timeout` is now required** — schema `required` expanded from `["command"]` to `["command", "timeout"]`; the `call()` type signature is `timeout: number` (required), with double validation at runtime (throws on missing / non-positive / non-finite). With `timeout` required, commands are always protected by a timeout and cannot run indefinitely
- **Timeout reason clearly reported to the agent** — when `exec` is killed by a timeout (`error.killed` is `true`), the returned structure adds a `terminated: "timeout"` field. This compensates for Node not automatically writing a timeout notice to stderr, letting the agent clearly determine that the command was terminated by a timeout and respond accordingly

## [0.5.3] - 2026-08-05

### 🚀 New Features

- **Default mcp.json with socket-pty released on init** — `ConfigManager.bootstrap()` adds `ensureDefaultMcpConfig()`, which on first run writes a default MCP config (incl. the socket-pty terminal server, `command: npx -y @ai-zen/socket-pty mcp`) to `~/.ai-zen/mcp.json`; idempotent, does not overwrite if the file exists. Added `readMcpConfig()` / `writeMcpConfig()` methods, and exported `DEFAULT_MCP_CONFIG` constant
- **`load_mcp` passes through server description** — `McpServerConfig` gains an optional `description?` field, no longer discarded by `discoverMcpServers`; the `server` parameter enum in `load_mcp` is built as `- {id}: {description}` so the LLM can see each server's description (isomorphic with `load_skill`)
- **New `ContextGuardPlugin` context safety guard** — before each inner loop's request (`onInnerLoopStart`, outside the try block in Core), checks the previous round's `usage.prompt_tokens`; when it exceeds `maxTokens × ratio` (default 1.2, i.e. 20% over threshold), throws `ContextOverflowError` to interrupt the conversation, preventing context runaway from reading oversized files. Responsibilities are separated from `AutoMigratePlugin` and the ranges complement each other; no Core changes needed

### 🆕 New Exports

- `DEFAULT_MCP_CONFIG` (constants), `ContextGuardPlugin`, `ContextOverflowError`

## [0.5.2] - 2026-08-03

### 🚀 New Features

- **`AgentPlugin` gains `onInnerLoopsStart` / `onInnerLoopsEnd` hooks** — corresponding to Core 3.2.0's whole-group inner-loop start/end hooks (each fires once per `send`). `SdkAgent.send()` wraps these two hooks into plugin iteration before/after delegating to `super.send()`, isomorphic with the per-round `onInnerLoopStart` / `onInnerLoopEnd`. Plugins can access the current agent, the sent content, and the message snapshot via `ctx`

## [0.5.1] - 2026-08-03

### 🛠 Optimized

- **`@ai-zen/agents-core` dependency upgraded and switched to a range version** — from `workspace:*` (replaced with the exact version `3.0.1` at publish time) to `workspace:^` (published as `^3.1.0`). Since core 3.1.0, `Message` auto-generates an `id` in the constructor, so messages passed through the SDK carry a stable id; the range version means subsequent core minor/patch upgrades no longer require a separate SDK release

## [0.5.0] - 2026-07-29

### 💥 Breaking Changes

- **All built-in tools are now classes** — the 17 built-in tools changed from singleton `CallbackTool` instances to classes (`CwdTool`, `ReadFileTool`, `WriteFileTool`, `ExecTool`, etc., PascalCase naming) extending the new abstract base `SdkCallbackTool`. The `BUILTIN_TOOLS` singleton registry was replaced with the `BUILTIN_TOOL_CLASSES` class registry (`Array<new (env: ToolEnv) => SdkCallbackTool>`)
- **`generateImage` classed as `GenerateImageTool`** — removed the factory function `createGenerateImageTool(config)`; constructor signature unified with other built-in tools as `(env: ToolEnv)`. Still conditionally registered via `config.defaultImageModel`, not part of the static `BUILTIN_TOOL_CLASSES` registry
- **`discoverBuiltinTools` signature changed** — from `discoverBuiltinTools(config: AppConfig)` to `discoverBuiltinTools(env: ToolEnv)`, instantiating tool classes with `env`
- **`Provider` gains `cwd` and `env`** — `cwd` defaults to `process.cwd()` and is the base for relative path resolution; `env: ToolEnv` (`{ cwd, config }`) is established at construction and used by `refresh()` to instantiate built-in tools. **Tools no longer depend on the global `process.cwd()`**; each Provider can be bound to a different working directory
- **Conversation/draft product layer removed** — `Conversation` / `Draft` types, `ConversationRepository`, `DraftRepository`, `AutoDraftPlugin`, and their tests were all removed. Conversation and draft persistence are delegated to each consumer (CLI/Desktop), which may reuse `EntityRepository`
- **`index.ts` export changes** — removed `Conversation`/`Draft`/`ConversationRepository`/`DraftRepository`/`AutoDraftPlugin`/`BUILTIN_TOOLS`/`execAsyncTool`/`sleepTool`/`createGenerateImageTool`; added `ToolEnv`, `SdkCallbackTool`, `BUILTIN_TOOL_CLASSES`, `GenerateImageTool`, and the 17 tool classes

### 🚀 New Features

- **`ToolEnv` interface** — tool environment `{ cwd, config }`, injected at tool construction, serving as the base for relative path resolution and config reads
- **`SdkCallbackTool` abstract base** — `env` constructor injection + subclass `call()` + `exec()` bridge + `resolve()` relative path resolution (public, easy to call directly in tests)

### 🎯 Optimized

- **Multi-session parallelism** — `cwd` moved down to the Provider (`ToolEnv.cwd`); multiple Providers can serve sessions in different working directories in parallel without interference
- **Per-Provider tool instances** — each Provider instantiates its own set of tools via `discoverBuiltinTools(env)`, eliminating global singleton state

## [0.4.0] - 2026-07-29

### 💥 Breaking Changes

- **`load_mcp` return value changed from plain text to structured JSON** — now returns `{ tools, resources }`, where tools include the complete `inputSchema` (parameter JSON Schema) and resources include `uri`, `name`, `description`, `mimeType`. The LLM gets precise parameter structure instead of guessing from description text
- **`load_mcp` no longer returns a `prompts` field** — prompts are for the UI layer and are not exposed to Agents
- **`createLogger()` replaced with the global singletons `getLogger()` / `setLogger()`** — logging no longer supports multiple instances; all SDK-internal modules uniformly obtain the same instance via `getLogger()`
- **`index.ts` export changes** — `createLogger` → `getLogger` / `setLogger`

### 🎯 Optimized

- **`load_mcp` prints the full manifest to the log after a successful connection** — complete JSON with tools, resources, and prompts, for easier debugging
- **SDK-internal logging unified** — `console.warn`/`console.error` in `mcps.ts`, `skills.ts`, `usertools.ts`, and `McpConnectionManager.ts` all changed to `getLogger().warn`/`getLogger().error`

## [0.3.4] - 2026-07-27

### 🎯 Optimized

- **`AutoMigratePlugin` hook renamed** — `onHandoff` → `onMigrated`, with clearer semantics: use `onBeforeMigrate` before migration (at which point `agent.messages` is still the full old history) and `onMigrated` after migration completes (the handoff document has been injected)
- **`conversation-runner.ts` save logic fixed** — saving the old conversation moved from `onMigrated` (formerly `onHandoff`) to `onBeforeMigrate`, ensuring the complete old conversation history is saved rather than the post-migration new messages

## [0.3.3] - 2026-07-27

### 🎯 Optimized

- **Default SubAgent System Prompt gains two mandatory requirements**:
  1. Refuse to execute when information is unclear/ambiguous/missing; ask for clarification
  2. Point out contradictions when conflicting information is present; ask for clarification
- **Default Agent System Prompt adds a principle**: "Ask when contradictory — if the user's instructions contain contradictions, point them out and request clarification instead of deciding on your own"
- **Default SubAgent `function.description` and `task` parameter description** updated in sync, emphasizing that unclear information will lead to refusal

## [0.3.2] - 2026-07-26

### 💥 Breaking Changes

- **All `EntityRepository` methods are now async** — `list()`, `read()`, `write()`, `delete()` now return `Promise`, requiring `await`
- **All `DraftRepository` methods are now async** — `read()`, `write()`, `delete()` require `await`
- **All `ConfigManager` methods are now async** — `read()`, `write()`, `ensureDirs()`, `ensureDefaultAgent()`, `ensureDefaultSubAgent()`, `ensureDefaultConfig()`, `bootstrap()` all require `await`
- **`createAgent()` is `async` again** — as the underlying repositories became async, `createAgent(provider, agentId)` requires `await`
- **`AutoDraftPlugin.checkDraftForRestore()` is now async** — requires `await`

### 🎯 Optimized

- **Synchronous file I/O fully eliminated** — all `existsSync`, `readFileSync`, `writeFileSync`, `readdirSync`, `mkdirSync`, `unlinkSync`, `renameSync` in production code replaced with the `fs.promises` async API, avoiding event-loop blocking
- **`skillTools.ts`** — `readdirSync` in the tool callback replaced with `fs.promises.readdir`

### ✅ Tests

- 7 test files updated in sync to `async`/`await`; test helpers also use `fs.promises`

## [0.3.1] - 2026-07-26

### 💥 Breaking Changes

- **`Provider` moved to `runtime`, merging `Capabilities`** — deleted `capabilities/Capabilities.ts` and the original `runtime/Provider.ts`; Provider now directly exposes `filter()`, `buildTools()`, `instantiate()`, `refresh()`
- **`getMcpManager()` removed** — `mcpManager` changed from a lazy getter to being constructed directly as `new McpConnectionManager()` (when mcpPaths exist), a `readonly` property
- **Field renames** — `builtinInstances` → `builtinTools`, `userInstances` → `userTools`, `subagentDefs` → `subagents`
- **`createModel` signature changed** — from `createModel(config, modelId)` to `createModel(provider, modelId)`; callers no longer need the `.config` destructure
- **`SdkAgent` drops the `caps` field** — only `provider` remains

### 🚀 New Features

- **User tool ESM support** — removed the `node:vm` sandbox, uniformly using `import()` to load `.js` / `.mjs` files; each `refresh()` appends a timestamp querystring to prevent caching
- **`CallbackTool` replaces `createToolFromObject`** — the `{ function, exec }` format maps directly to `CallbackTool`

### 🎯 Optimized

- **Default Agent system prompt updated** — condensed to five principles: think hard, be truthful, follow instructions, safety first, win battles
- **Default SubAgent `function.description` optimized** — emphasizes that the main Agent must provide complete task context

### 🗑 Removed

- Deleted `capabilities/Provider.ts` (moved back to `runtime/Provider.ts`)
- Deleted the `createToolFromObject` utility function
- Deleted `TODO.md` and `TODO2.md`
- Test fixtures migrated from `.js` to `.mjs`

## [0.2.6] - 2026-07-20

### 🔧 Fixed

- **Default SubAgent function name and description insufficient for the LLM to recognize it as a sub-agent** — `function.name` changed from `general_assistant` to `sub_agent_default`; `function.description` rewritten with detailed wording, clarifying the sub-agent identity and capability boundary. The parameter name changed from `query` to `task` to align with the design spec; the system prompt clarifies the role
- **`DEFAULT_SUBAGENT_ID` changed from `general-assistant` to `sub-agent-default`** — filename matches the function name for easy recognition

## [0.2.5] - 2026-07-20

### 🔧 Fixed

- **`DEFAULT_SUBAGENT_DEFINITION` missing `permissions` config** — the default SubAgent `general-assistant` had no permissions, so every dimension effectively became `deny: ['*']`, making it completely unable to use any tool/skill/MCP/SubAgent. Now completed per the design spec, with only the `subagents` dimension set to `deny: ['*']` to prevent recursive calls

## [0.2.4] - 2026-07-20

### 🔧 Fixed

- **`load_skill` no longer injects a System message** — instead returns the full SKILL.md content plus the Skill directory path and file list directly in the tool return value, fully transparent to the LLM
- **`SkillInfo` gains a `dirPath` field** — records the absolute path of the directory containing SKILL.md
- **`McpConnectionManager.doConnect` calls methods on demand per server capabilities** — only invokes the corresponding method for declared capabilities, avoiding Method not found for undeclared ones
- **`McpConnectionManager.doConnect` wraps each list call in try/catch** — a failure to fetch one capability does not affect the others

## [0.2.3] - 2026-07-20

### 🔧 Fixed

- **`AgentRepository` — uses `EntityRepository` instead of direct file operations** — adopting the base repository for unified logic

## [0.2.2] - 2026-07-20

### 🔧 Fixed

- **`SdkAgent.send()` — `ctx.messages` no longer references `this.messages` directly** — changed to a shallow-copied snapshot, ensuring the message array is owned solely by the agent
- **`AutoMigratePlugin` — no longer creates a new Agent instance** — directly replaces the `agent.messages` array, preserving all references, plugin bindings, and event listeners
- **`AutoMigratePlugin` — adds a log notice before migration** — uses `log.warn` to output the migration start notice

### 🎯 Optimized

- **`AutoMigratePlugin` — `onHandoff` signature simplified** — from `(doc, oldAgent, newAgent)` to `(doc, agent)`, since the agent is the same object
- **`TaskMigrationService.createPrompt()` — streamlined prompt** — explicitly requires only the handoff document as output, no explanations

### ✅ Tests

- Added exact assertions for the message array **length before/after migration** (3 before → 2 after)
- Added assertions that the message array **length and content stay unchanged** on migration failure
