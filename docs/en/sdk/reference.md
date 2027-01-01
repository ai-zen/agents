---
title: agents-sdk API reference
description: "Package layout, App assembly, the service table, the route overview, the error model, the exports and the client of @ai-zen/agents-sdk"
locale: en
---

# agents-sdk API reference

This page organises `@ai-zen/agents-sdk` by the symbols you look up: the package layout, the `App` assembly options and their meaning, the service table, every route name and the rules for return structures, the `HostError` error model, the exports of the package root and the plugin list, and the connection interface of `@ai-zen/agents-sdk/server-client`. For embedding the host in your own project, see the [guide](./guide.md); for details of one plugin, see the [plugin overview](./plugins/index.md); for the client-side host process, see the [`agents-host` reference](../host/reference.md); for the kernel, see the [`agents-core` reference](../core/reference.md).

## Package layout and entry points

| Path | Content |
|---|---|
| `src/index.ts` | The exports of the package root (every server-side symbol) |
| `src/app/` | `App` assembly: `App.ts` (`App`, `AppDeps`, `Paths`, `Versions`), `paths.ts` (`pathsFor`, `resolveDataRoot`), `services.ts` (`ServiceMap`, `SERVICE_NAMES`), `errors.ts` (`HostError`, `HOST_ERROR_CODES`), `AppLock.ts`, `Plugin.ts`, `seed.ts`, `ports.ts`, `events.ts`, `Rows.ts`, `Pipelines.ts`, `scope.ts`, `translator/` |
| `src/plugins/*` | One directory per built-in plugin; `index.ts` exports the plugin class and the other files hold the implementation and the route tables (`plugins/trpc/routes/*.ts`) |
| `src/store/` | The storage interfaces `Store.ts` and `archived.ts` |
| `src/server-client/` | The client entry `index.ts`, `hostFile.ts`, `hostClient.ts`, `ensureHost.ts`, `localHost.ts` |
| `src/factory/` | The factory documents `factoryDocuments()` |
| `src/presets.ts` | The preinstalled plugin list `builtinPlugins()` |

There are two subpath exports: `@ai-zen/agents-sdk` (the package root) and `@ai-zen/agents-sdk/server-client` (the client). The package is ESM only, runs on Node.js, and depends on `@ai-zen/agents-core`.

## App assembly

```ts
new App(deps: AppDeps)
```

| `AppDeps` field | Type | Default |
|---|---|---|
| `paths` | `Paths` | Required; normally produced by `pathsFor(dataRoot)` |
| `seed` | `FactoryDocuments` | `factoryDocuments()` (the factory `models`, `settings`, `agents` and `mcp` documents) |
| `clock` | `Clock` (`now(): number`) | `systemClock` |
| `ids` | `Ids` (`next(): string`) | `coreIds` (`generateMessageId`) |
| `log` | `Log` (`info` / `warn` / `error`) | `stderrLog` |
| `fetch` | `Fetch` | `globalFetch` |
| `versions` | `Versions` (`host` / `sdk` / `core`) | `{ host: "unknown", sdk: SDK_VERSION, core: CORE_VERSION }` |
| `launcher` | `boolean` | `false` |
| `without` | `readonly string[]` | None; lists the ids of **preinstalled plugins** to leave out, and an excluded plugin is not registered, so its id stays free |

The `Paths` fields (`pathsFor(dataRoot)` produces them, all under `<data root>/v2/`): `dataRoot`, `generationDir`, `databaseFile` (`ai-zen.db`), `blobDir` (`assets`), `settingsFile`, `memoryFile` (`memory/memory.md`), `pluginsDir` (`plugins`), `pluginsFile` (`plugins.json`), `agentsDir` (`agents`), `homeDir`, `logs` (`logs`), `hostFile` (`run/host.json`), `tokenFile` (`run/token`), `appLockFile` (`run/app.lock`), `versionPinFile` (`run/next-version.json`), `relayIdFile` (`run/relay-id`), `relayKeyFile` (`run/relay.key`). `resolveDataRoot(env?)` reads `AI_ZEN_DIR` first and falls back to `~/.ai-zen`.

`builtinPlugins()` returns the array of preinstalled plugin instances, in this order: `SqliteStorePlugin`, `FileBlobsPlugin`, `SettingsPlugin`, `AgentsPlugin`, `SearchPlugin`, `CredentialsPlugin`, `AssetPlugin`, `FormPlugin`, `ModelsPlugin`, `NoticePlugin`, `SessionPlugin`, `WorkspacePlugin`. The `App` constructor skips the ids listed in `without` and calls `use()` on each of the rest.

| Member | Meaning |
|---|---|
| `app.use(plugin)` | Registers only. Calling it after `start()` throws `app.use(<id>): plugins must be registered before start()`; registering the same id twice throws `duplicate plugin id: <id>` |
| `app.install(plugin)` | Installs and starts one plugin right away. When `needs` is not satisfied it throws `cannot install plugin <id>: required services not installed: <names>`; when `install` throws part-way, every route, source, settings key, pipeline, service field and row extension registered by that install is rolled back |
| `app.unuse(id)` | Calls `uninstall(app)` and revokes everything the plugin registered; while another plugin depends on it through `requires` it throws `HostError("plugin-in-use")`; a throwing `uninstall` becomes `plugin-uninstall-failed`; an id that is neither installed nor registered throws `app.unuse(<id>): no such installed plugin` |
| `app.unuseAll(ids)` | Uninstalls the given ids in reverse install order |
| `app.installed()` | The ids of the installed plugins |
| `app.start()` | Takes `app.lock` → `bootstrapDataRoot` → installs the registered plugins by `requires` and registration order → pushes the start-up notices |
| `app.stop()` | Closes every session → calls `uninstall` in reverse install order → releases `app.lock`; a repeated call returns the same promise |

`app.lock` is a hard link on `run/app.lock` taken by `takeAppLock`, holding `{ pid, started_at }`; when the holding process is gone, the stale lock is taken over and one warning is logged (English: `Taking over the app lock left by pid {pid} (started {started_at}): that process is gone`, or `Taking over an unreadable app lock at "{lockFile}": it names no running process`). A second `App` on the same data root throws `An App is already running on this data root (pid {pid}, data root {dataRoot}): only one App may run per data root`. `bootstrapDataRoot(paths, seed, deps)` creates the directories, writes the factory-preinstalled agent definitions (`agents/default.json`, `agents/router.json`, `agents/worker.json`) and the user-level `mcp.json` (synchronised or kept when present, renamed aside when damaged) and returns `{ agent, mcp, archived }`; each file in `archived` produces one `config-recovered` notice, and an archived database additionally produces a `database-archived` notice.

A plugin declares `requires?: readonly string[]` (plugin id dependencies) and `needs?: readonly ServiceName[]` (services required for the install): a `requires` naming an unregistered id makes `start()` throw `cannot install plugin <id>: required plugin <id> is not registered (call app.use first)`, and a cycle makes it throw `cannot install plugin <id>: dependency cycle: <a> -> <b>`; a plugin whose `needs` is not satisfied yet is set aside, and the deferred queue is retried after every other plugin that does install.

`app.serviceNames` returns the service names that are present (filtered in the order of `SERVICE_NAMES`), and `app.hasService(name)` tells whether a service field holds a value. The base structure fields are `paths`, `clock`, `ids`, `log`, `fetch`, `versions`, `launcher`, `seed`, `translator`, `events`, `pipelines`, `routes`, `sources`, `rows`, with the methods `app.pipeline(stage, middleware)`, `app.on(event, handler)` and `app.has(domain)`.

## Service table

The map from service names to service types is `ServiceMap` (which exports `ServiceMap`, `ServiceName` and `SERVICE_NAMES`); the type of `App` is the shell combined with that map, so a service whose plugin is not installed is `undefined` and reading it does not throw. The service fields are the following:

| Service field | Type | Providing plugin |
|---|---|---|
| `store` | `Store` | `sqlite-store` (`SqliteStorePlugin`) or `memory-store` (`MemoryStorePlugin`); every method returns a `Promise`, `batch` takes an async callback and `close` returns `Promise<void>` |
| `blobs` | `Blobs` | `file-blobs` or `memory-blobs` |
| `assets` | `Assets` | `asset` |
| `settings` | `Settings` | `settings` |
| `agents` | `Agents` | `agents` |
| `forms` | `Forms` | `form` |
| `models` | `Models` | `models` |
| `notices` | `Notices` | `notice` |
| `schedules` | `Schedules` | `schedules` |
| `sessions` | `Sessions` | `session` |
| `workspaces` | `Workspaces` | `workspace` |
| `credentials` | `Credentials` | `credentials` |
| `search` | `Search` | `search` |
| `handoff` | `Handoff` | `handoff` |
| `guard` | `Guard` | `guard` |
| `mcp` | `Mcp` | `mcp` |
| `upgrades` | `Upgrades` | `upgrades` |
| `acp` | `AcpServe` | `acp` |
| `trpc` | `TrpcServe` | `trpc` |
| `asyncTasks` | `AsyncTasks` | `async-tasks` |
| `userPlugins` | `UserPlugins` | `user-plugins` |

## Route overview

A route name is always `domain.action` (`models.endpoints.list` has three segments); on the wire it is the same dot string, and on the client it is called through a nested proxy (`client.models.endpoints.list`). The route tables are pushed to `app.routes` by the plugins in `install`; `hostRoutesOf(app)` returns `trpcRoutes` (`hostRoutes`) plus `app.routes`. The client type `HostRouter` comes from the `builtinRoutes` merged statically in the package. `routeNames(routes)` lists every name in a table, and the `procedures` of `host.initialize` is `routeNames(hostRoutesOf(app))`.

| Domain | Route names |
|---|---|
| `host` | `host.initialize`, `host.diagnostics`, `host.shutdown` |
| `session` | `session.create`, `session.rename`, `session.pin`, `session.setModel`, `session.retitle`, `session.rewind`, `session.cost`, `session.delete`, `session.wake`, `session.resume`, `session.list`, `session.push`, `session.inbox`, `session.clearInbox`, `session.cancel`, `session.continue`, `session.gates`, `session.close`, `session.attend`, `session.gc`, `session.history`, `session.context`, `session.open`, `session.update` (subscription), `session.watch` (subscription), `session.runOnce`, `session.updateAutoHandoff`, `session.updateThresholds` |
| `agents` | `agents.list`, `agents.get`, `agents.create`, `agents.update`, `agents.delete`, `agents.reset` |
| `workspace` | `workspace.list`, `workspace.ensure`, `workspace.remove`, `workspace.rename`, `workspace.files`, `workspace.reload` |
| `mcp` | `mcp.servers.list`, `mcp.servers.status`, `mcp.servers.test`, `mcp.servers.update`, `mcp.servers.delete` |
| `models` | `models.endpoints.list`, `models.endpoints.create`, `models.endpoints.update`, `models.endpoints.delete`, `models.text_models.list`, `models.text_models.create`, `models.text_models.update`, `models.text_models.delete`, `models.text_models.reset`, `models.image_models.list`, `models.image_models.create`, `models.image_models.update`, `models.image_models.delete`, `models.image_models.reset` |
| `settings` | `settings.get`, `settings.set` |
| `notice` | `notice.list`, `notice.clear`, `notice.delete` |
| `schedule` | `schedule.list`, `schedule.create`, `schedule.update`, `schedule.delete` |
| `asset` | `asset.get`, `asset.upload`, `asset.list` |
| `form` | `form.list`, `form.pending`, `form.answer` |
| `search` | `search.messages`, `search.sessions` |
| `user-plugins` | `userPlugins.list`, `userPlugins.setEnabled`, `userPlugins.reload` |
| `acp` | `acp.attach` (subscription), `acp.frame` |
| `upgrades` | `upgrades.upgrade` |
| `handoff` | `handoff.start`, `handoff.cancel`, `handoff.status` |
| `credentials` | `credentials.create`, `credentials.list`, `credentials.revoke` |

Return structures follow one rule: a list returns `{ <plural>: [...] }` (the `sessions` of `session.list`, the `workspaces` of `workspace.list`, the `messages` of `search.messages`, the `agents` of `agents.list`, the `text_models` of `models.text_models.list`); a single read or a single write returns `{ <singular>: row }` (the `workspace` of `workspace.ensure`, the `form` of `form.answer`, the `asset` of `asset.upload`, the `agent` of `agents.get`, the `endpoint` of `models.endpoints.create/update`, the `text_model` of `models.text_models.create/update/reset`, the `image_model` of `models.image_models.create/update/reset`, the `server` of `mcp.servers.update`, the `plugin` of `userPlugins.setEnabled`, `{ credential, token }` of `credentials.create` and the `credential` of `credentials.revoke`); single-session reads and writes are all `{ session }` as a `sessionViewSchema` (`session.retitle` adds `why` when no name was produced); deletion returns `{ changed }`; clearing returns `{ cleared }`; count fields end in `_count` (`session.cost` → `{ message_count, asset_count }`, `session.delete` → `{ message_count, asset_count, inbox_count, session_count }`, `workspace.remove` → `{ sessions, message_count, inbox_count }`); a composite object that already has named fields stays as it is (`session.open` → `{ session, messages, inbox }`, `workspace.files` → `{ state, files }`, `host.initialize` → `{ protocolVersion, procedures, modules, versions, launcher? }`). There are no bare arrays and no bare records.

`hostProcedure` is the procedure base that already carries the token check and the uniform error shape, and `hostStream(frameSchema)` records `meta.frames` on it to declare the frame shape of a subscription. A custom route table is written as an object with dot-string names; pushing it to `app.routes` makes it usable by the next connection:

```ts
import { z } from "zod";
import { hostProcedure } from "@ai-zen/agents-sdk";

app.routes.push({
  "hello.say": hostProcedure
    .input(z.object({ name: z.string() }))
    .output(z.object({ text: z.string() }))
    .query(({ input }) => ({ text: `hi ${input.name}` })),
});
```

## Error model

`HostError extends Error`: the fields are `code: HostErrorCode`, `category: HostErrorCategory` and `details?: unknown`, and `name` is `HostError`. `HostErrorCategory` takes `invalid-params`, `not-found`, `unsupported`, `unauthorized`, `busy` and `internal`; `HOST_ERROR_CODES` is the read-only map from error code to category, and `HostErrorCode = keyof typeof HOST_ERROR_CODES`. `internalError(cause)` turns any exception into a `HostError` (an `AgentError` keeps its own `code`, everything else becomes `internal`).

The `errorFormatter` of `hostTrpc` folds a `HostError` into a tRPC error: `data.hostCode` is the host error code, `data.hostCategory` the category and `data.hostDetails` the `details` (absent when undefined), alongside `data.code` and `data.httpStatus`, with `message` set to the host text. The mapping from category to tRPC error code is `invalid-params` → `BAD_REQUEST`, `not-found` → `NOT_FOUND`, `unsupported` → `METHOD_NOT_SUPPORTED`, `unauthorized` → `UNAUTHORIZED`, `busy` → `CONFLICT`, `internal` → `INTERNAL_SERVER_ERROR`. An unknown route name folds into `procedure-missing`, and input that does not match the schema into `input-invalid`.

`HOST_ERROR_CODES` by category:

| Category | Error codes |
|---|---|
| `invalid-params` | all `agent-*` (`agent-exists`, `agent-id-immutable`, `agent-id-invalid`, `agent-id-mismatch`, `agent-model-missing`, `agent-model-params-invalid`, `agent-permission-ambiguous`, `agent-permission-names`, `agent-system-message-missing`, `agent-thresholds-inverted`, `agent-thresholds-missing`), `asset-count-exceeded`, `asset-too-large`, `acp-connection-taken`, `config-unreadable`, `cwd-not-directory`, `default-agent-missing`, `default-image-model-missing`, `default-model-missing`, `endpoint-exists`, `endpoint-factory-managed`, `endpoint-id-immutable`, `endpoint-id-missing`, `endpoint-in-use`, `form-answer-invalid`, `idempotency-key-mismatch`, `image-model-endpoint-missing`, `image-model-exists`, `image-model-factory-managed`, `image-model-id-immutable`, `image-model-id-missing`, `input-invalid`, `mcp-config-unreadable`, `model-endpoint-missing`, `model-exists`, `model-family-unsupported`, `model-id-immutable`, `model-id-missing`, `model-on-catalog-endpoint`, `model-reasoning-level-unknown`, `model-reset-endpoint-mismatch`, `plugin-in-use`, `plugin-not-toggleable`, `reasoning-level-invalid`, `reasoning-level-unavailable`, `schedule-invalid-rule`, `version-invalid` |
| `not-found` | `acp-connection-missing`, `agent-missing`, `agent-not-in-catalog`, `asset-bytes-missing`, `asset-missing`, `credential-missing`, `endpoint-missing`, `form-missing`, `image-model-missing`, `image-model-not-in-catalog`, `mcp-server-missing`, `message-missing`, `model-missing`, `model-not-in-catalog`, `plugin-missing`, `procedure-missing`, `schedule-missing`, `schedule-target-missing`, `session-missing`, `version-not-available`, `workspace-cwd-missing`, `workspace-missing` |
| `unauthorized` | `unauthorized` |
| `unsupported` | `handoff-no-write-tool`, `lifecycle-missing`, `mcp-layer-not-writable` |
| `busy` | `session-busy`, `handoff-busy`, `handoff-in-progress`, `input-paused` |
| `internal` | `internal`, `model-not-completable`, `plugin-uninstall-failed`, `request-failed`, `stream-failed`, `closed`, `asset-unsupported` |

## Exports

Taken from `packages/sdk/src/index.ts`, by category; a name that is both a type and a value is listed once.

| Group | Exports |
|---|---|
| App and assembly | `App`, `builtinPlugins`, `SERVICE_NAMES`, `pathsFor`, `resolveDataRoot`, `SDK_VERSION`, `coreIds`, `systemClock`, `stderrLog`, `globalFetch`, `factoryDocuments`, `Events`, `Rows`, `foldRowCells`, `Pipelines`, `Sources`, `assemble`, `Translations`, `createTranslator`, `translatorFor`; types `AppDeps`, `Paths`, `Versions`, `ServiceMap`, `ServiceName`, `Plugin`, `Clock`, `Fetch`, `Ids`, `Log`, `AppEvent`, `AppEventName`, `EventHandler`, `RowCells`, `Middleware`, `StageName`, `FactoryDocuments` (`models` / `settings` / `agents` / `mcp`), `Language`, `Translator`, `TranslationTable` |
| Plugin classes | `SqliteStorePlugin`, `MemoryStorePlugin`, `FileBlobsPlugin`, `MemoryBlobsPlugin`, `SettingsPlugin`, `AgentsPlugin`, `SearchPlugin`, `CredentialsPlugin`, `AssetPlugin`, `FormPlugin`, `ModelsPlugin`, `NoticePlugin`, `SchedulesPlugin`, `SessionPlugin`, `WorkspacePlugin`, `BuiltinToolsPlugin`, `AsyncTasksPlugin`, `UserToolsPlugin`, `SkillsPlugin`, `McpPlugin`, `PeerSessionsPlugin`, `HandoffPlugin`, `GuardPlugin`, `AutoRefreshPlugin`, `ScanGuardPlugin`, `UnknownToolHintPlugin`, `CrashPlugin`, `AcpPlugin`, `TrpcPlugin`, `UpgradesPlugin`, `UserPluginsPlugin` |
| Storage and bytes | `SqliteStore`, `MemoryStore`, `FileBlobs`, `MemoryBlobs`; types `Store`, `Blobs`, `AssetsStore`, `CredentialsStore`, `SessionInboxStore`, `SessionMessagesStore`, `NoticesStore`, `SchedulesStore`, `SearchStore`, `SessionsStore`, `WorkspacesStore`, `InboxEntry`, `MessageRow` |
| Domain services | `Sessions`, `Session`, `Workspaces`, `Workspace`, `Agents`, `Models`, `Settings`, `Assets`, `Notices`, `Schedules`, `Forms`, `Mcp`, `McpConfig`, `McpConnections`, `Handoff`, `AsyncTasks`, `Search`, `Credentials`, `Upgrades`, `TrpcServe`, `AcpServe`; types `AcpConnection`, `AcpServeDeps`, `AcpStdio` |
| Session and workspace helpers | `lastPromptTokens`, `lastAssistantAnswer`, `lastAssistantExcerpt`, `EXCERPT_CHARS`, `sessionWatch`, `sessionWireRowOf`, `createPeerSessionTools`, `createSessionSearchTools`, `SessionSearchSource`, `skillSource`, `userToolSource`, `builtinSource`, `mcpSource`, `peerSessionSource`, the constants `CALL_MCP_TOOL` / `LOAD_MCP_TOOL` / `READ_MCP_RESOURCE_TOOL`, `FIND_SESSION_CONTENT_TOOL`, `READ_SESSION_CONTENT_TOOL`, `MCP_LAYERS`, `MCP_WRITABLE_LAYERS`, `sessionToolsSchema`, `TOOLS_CHANGED_SOURCE_LABEL`, `CREATE_SESSION_TOOL`, `POST_MESSAGE_TOOL`, `READ_SESSION_STATUS_TOOL`, `WAKE_SESSION_TOOL`, `commitSwap`, `createResumeInstruction`, `earlierArchivesOf`, `ARCHIVE_SOURCE_LABEL`, `archiveNoteMessage`, `createScheduleTools`, `ScheduleSource`, `nextCronTime`, `parseCron`, `nextRunAfter`, `defaultTimezone`, `validateTimezone`, `SCHEDULE_SOURCE_LABEL`, `SCHEDULE_CREATE_TOOL`, `SCHEDULE_LIST_TOOL`, `SCHEDULE_UPDATE_TOOL`, `SCHEDULE_DELETE_TOOL`; types `SessionView`, `SessionRow`, `SessionWireRow`, `SessionNameSource`, `TitleOutcome`, `SessionTools`, `SessionUpdate`, `SessionUpdateFrame`, `StopReason`, `SessionWatchFrame`, `WorkspaceRow`, `RowChange`, `RunOnceRequest`, `Assembly`, `AssemblyRequest`, `AssemblyShape`, `Rejection`, `Candidate`, `Candidates`, `Source`, `WorkspaceReloadReport`, `ReloadCounts`, `ReloadedSource`, `ReloadStage`, `McpServer`, `McpEntry`, `McpLayer`, `McpServerManifest`, `McpConnectable`, `McpRejectReason`, `McpTransport`, `McpWriteResult`, `NewNotice`, `NoticeRow`, `NoticeLevel`, `SearchHit`, `MessageSearchScope`, `SessionSearchDeps`, `ResumeArchiveFacts`, `AssetRow`, `AskInput`, `FormAction`, `FormAnswer`, `FormField`, `FormRequest`, `FormSchema`, `AskedForm`, `CredentialRow`, `SettingEntry`, `SettingRowWithLayer`, `SettingType`, `SettingsFile`, `SettingsReads`, `ViewMode`, `EndpointCapabilities`, `EndpointRow`, `ImageModelRow`, `TextModelRow`, `TextModelWithEndpoint`, `AgentDefinition`, `AgentDefinitionRow`, `PeerSessionActivity`, `PeerSessionCreated`, `PeerSessionPosted`, `PeerSessionRejectReason`, `PeerSessionSendRejectReason`, `PeerSessionStatus`, `PeerSessionWoken`, `ScheduleRow`, `ScheduleTarget`, `ScheduleRule`, `ScheduleRuleInput`, `ScheduleMissed`, `ScheduleStatus`, `CronSpec`, `SchedulesDeps`, `ScheduleToolsDeps`, `ScheduleSourceDeps`, `CreateScheduleInput`, `UpdateScheduleInput`, `ScheduleChangedAction` |
| Model adapters | `ChatCompletionsModel`, `resolveModel`, `modelById`, `familyNames`, `listEndpoints`, `listImageModels`, `listModels`, `merged`, `modelsFileAt`, `parseModelsDocument`, `writeModelsDocument`; types `ModelsDocumentRows`, `ModelsFile`, `ModelsParse`; types `ModelRequest`, `ResolvedModel` |
| Validation schemas | `sessionRowSchema`, `sessionViewSchema`, `sessionWireRowSchema`, `sessionUpdateSchema`, `sessionUpdateFrameSchema`, `sessionWatchFrameSchema`, `workspaceRowSchema`, `assetRowSchema`, `noticeRowSchema`, `scheduleRowSchema`, `scheduleTargetSchema`, `scheduleRuleSchema`, `scheduleRuleInputSchema`, `scheduleMissedSchema`, `scheduleStatusSchema`, `settingRowSchema`, `endpointRowSchema`, `imageModelRowSchema`, `textModelRowSchema`, `formRequestSchema`, `formAnswerSchema`, `searchHitSchema`, `titleOutcomeSchema`, `inboxEntrySchema`, `messageContentSchema`, `sessionToolsSchema`, `dimensionSchema`, `borrowedSchema` |
| Routes and connection (server side) | `hostProcedure`, `hostStream`, `createHostApiRouter`, `hostApiRouter`, `hostRoutesOf`, `routeNames`, `builtinRoutes`, `trpcRoutes`, `LOOPBACK_ADDRESS`, the route tables `hostRoutes`, `sessionRoutes`, `workspaceRoutes`, `settingsRoutes`, `modelsRoutes`, `agentsRoutes`, `credentialsRoutes`, `userPluginsRoutes`, `assetRoutes`, `noticeRoutes`, `scheduleRoutes`, `formRoutes`, `searchRoutes`, `acpRoutes`, `mcpRoutes`, `handoffRoutes`, `guardRoutes`, `upgradesRoutes`; types `HostApiRouter`, `HostRouter`, `HostRoutes`, `ConnectionContext`, `TrpcServeDeps`, `RelayDial` |
| Host file and token | `readHostFile`, `writeHostFile`, `clearHostFile`, `isProcessAlive`, `localToken`, `ensureLocalToken`; type `HostFileInfo` |
| Upgrade | `readVersionPin`, `writeVersionPin`, `clearVersionPin` (`HOST_PACKAGE` and `UPGRADE_EXIT_CODE` are exported by `plugins/upgrades/index.ts`, not re-exported by the package root) |
| Errors | `HostError`, `internalError`, `HOST_ERROR_CODES`; types `HostErrorCode`, `HostErrorCategory` |
| Constants and verdicts | `DEFAULT_GUARD_LINE`, `DEFAULT_HANDOFF_LINE`, `VIEW_MODES`, `handoffCellsOf`, `thresholdsOf`, `hardLineOf`, `autoHandoffHooks`, `HandoffGate`, `commitSwap`, `rollbackSwap`, `traceBeforeSwap`, `createResumeInstruction`, `HANDOFF_RESUME_SOURCE_LABEL`, `DENY_ALL`, `verdictOf`, `ALLOW_NODE_MODULES`, `scanVerdictOf`, `AGENT_RELOADED_NOTICE_CODE`, `reloadDefinition`, `databaseArchivedNotice`, `writeJsonFile`, `settingsFileAt`, `projectSettingsFile`, `assetIdsOf`; types `ThresholdsDeps`, `HandoffCells`, `AutoHandoff`, `SelfHandoffOutcome`, `SelfHandoffWatch`, `SwapTrace`, `Dimension`, `PermissionNames`, `Permissions`, `ArchivedDatabase` |

`HostRouter` is the type of `builtinRoutes`, `hostApiRouter` is the static value of the same routes, and the default argument of `createHostApiRouter(routes?)` is that value as well, so `createTRPCClient<HostRouter>(...)` derives the nested proxy types. To add routes that carry types, use tRPC's `mergeRouters(hostApiRouter, yourRouter)`.

## Plugin list

The table lists the preinstalled plugins with `origin` `factory` and the optional plugins assembled by `agents-host`; the link in each row points at that plugin's own page, and the plugin interface and assembly details are on the [plugin overview](./plugins/index.md).

| id | Exported class | Services and tools |
|---|---|---|
| [`sqlite-store`](./plugins/sqlite-store.md) | `SqliteStorePlugin` | `app.store`: `<data root>/v2/ai-zen.db` |
| [`memory-store`](./plugins/memory-store.md) | `MemoryStorePlugin` | `app.store`: an in-memory store |
| [`file-blobs`](./plugins/file-blobs.md) | `FileBlobsPlugin` | `app.blobs`: `<data root>/v2/assets/` |
| [`memory-blobs`](./plugins/memory-blobs.md) | `MemoryBlobsPlugin` | `app.blobs`: an in-memory store |
| [`settings`](./plugins/settings.md) | `SettingsPlugin` | `app.settings`, the `settings.*` routes |
| [`agents`](./plugins/agents.md) | `AgentsPlugin` | `app.agents`, the `agents.*` routes |
| [`search`](./plugins/search.md) | `SearchPlugin` | `app.search`, the `search.*` routes, and `find_session_content` / `read_session_content` |
| [`credentials`](./plugins/credentials.md) | `CredentialsPlugin` | `app.credentials`, the `credentials.*` routes |
| [`asset`](./plugins/asset.md) | `AssetPlugin` | `app.assets`, the `asset.*` routes |
| [`form`](./plugins/form.md) | `FormPlugin` | `app.forms`, the `form.*` routes |
| [`models`](./plugins/models.md) | `ModelsPlugin` | `app.models` (`models.json`), the `models.*` routes |
| [`notice`](./plugins/notice.md) | `NoticePlugin` | `app.notices`, the `notice.*` routes |
| [`schedules`](./plugins/schedules.md) | `SchedulesPlugin` | `app.schedules`, the `schedule.*` routes and `schedule_create` / `schedule_list` / `schedule_update` / `schedule_delete` |
| [`session`](./plugins/session.md) | `SessionPlugin` | `app.sessions`, the `session.*` routes (including `session.runOnce`) |
| [`workspace`](./plugins/workspace.md) | `WorkspacePlugin` | `app.workspaces`, the `workspace.*` routes |
| [`builtin-tools`](./plugins/builtin-tools.md) | `BuiltinToolsPlugin` | The source of the built-in tools |
| [`async-tasks`](./plugins/async-tasks.md) | `AsyncTasksPlugin` | `app.asyncTasks`, `async_exec` / `async_cancel` |
| [`user-tools`](./plugins/user-tools.md) | `UserToolsPlugin` | User tools on disk |
| [`skills`](./plugins/skills.md) | `SkillsPlugin` | Skills and `load_skill` |
| [`mcp`](./plugins/mcp.md) | `McpPlugin` | `app.mcp`, the `mcp.servers.*` routes and `call_mcp_tool` / `load_mcp` / `read_mcp_resource` |
| [`peer-sessions`](./plugins/peer-sessions.md) | `PeerSessionsPlugin` | `create_session` / `post_message` / `read_session_status` / `wake_session` |
| [`handoff`](./plugins/handoff.md) | `HandoffPlugin` | `app.handoff`, `handoff.*` and `session.updateAutoHandoff` |
| [`guard`](./plugins/guard.md) | `GuardPlugin` | `app.guard`, `session.updateThresholds` (`requires: ["handoff"]`) |
| [`scan-guard`](./plugins/scan-guard.md) | `ScanGuardPlugin` | Scan blocking |
| [`unknown-tool-hint`](./plugins/unknown-tool-hint.md) | `UnknownToolHintPlugin` | The hint for unknown tools |
| [`crash`](./plugins/crash.md) | `CrashPlugin` | Crash dumps and notices |
| [`auto-refresh`](./plugins/auto-refresh.md) | `AutoRefreshPlugin` | Automatic refresh of the tool list (`needs: ["settings"]`) |
| [`acp`](./plugins/acp.md) | `AcpPlugin` | `app.acp`, `acp.attach` / `acp.frame` |
| [`trpc`](./plugins/trpc.md) | `TrpcPlugin` | `app.trpc`, the `host.*` routes (`requires: ["credentials"]`) |
| [`upgrades`](./plugins/upgrades.md) | `UpgradesPlugin` | `app.upgrades`, `upgrades.upgrade` |
| [`user-plugins`](./plugins/user-plugins.md) | `UserPluginsPlugin` | `app.userPlugins`, the `userPlugins.*` routes |

## Client: `@ai-zen/agents-sdk/server-client`

The exports of `src/server-client/index.ts`: `connectHost`; `ensureHost`, `runningHost`, `hostLogFile` (types `EnsureHostOptions`, `HostAt`, `HostLaunchStage`); `localHostOf` (type `LocalHostLookup`); `hostApiRouter` (type `HostRouter`); `readHostFile`, `isProcessAlive` (type `HostFileInfo`); `localToken`; and, re-exported from `@trpc/client`, `TRPCClientError`, `getUntypedClient`, `isTRPCClientError` with the types `TRPCClient` and `TRPCWebSocketClient`. An `instanceof` check depends on the module instance, so when two copies of `@trpc/client` are installed, use the symbols re-exported by the SDK.

### connectHost

```ts
connectHost(url: string, options: { token: string; t?: Translator })
  : Promise<{ client: TRPCClient<HostRouter>; socket: TRPCWebSocketClient }>
```

It creates a `createWSClient` with `connectionParams` set to `{ token }` and attaches a `wsLink` to `createTRPCClient<HostRouter>`; the keep-alive interval is 5000 ms with a 3000 ms pong timeout, and the reconnect delays are 0, 250, 500 and 1000 ms (capped at 1000 ms). When the first connection fails, it throws `Cannot connect to the host "{url}": {why}` right away and closes the socket (`t` defaults to pass-through, so the untranslated text of that message is Chinese: `无法连接宿主「{url}」：{why}`). The `socket` in the return value has to be `close()`d by the caller; reconnection after a drop, pending calls and resuming subscriptions are handled by tRPC's `createWSClient`.

### ensureHost

```ts
ensureHost(paths: Paths, options?: EnsureHostOptions): Promise<HostAt>
```

The `EnsureHostOptions` fields are `entry` (the local host entry script), `range` (an npm version range), `flags` (arguments passed to `app`, `--port 0` by default), `log` (a callback for log lines), `onStage` (a stage callback), `signal` (an abort signal) and `t` (a translator). `HostLaunchStage` takes `resolving`, `downloading`, `installing`, `starting`, `migrating` and `connected`; `ensureHost` itself reports `resolving`, `downloading` and `installing` when it goes through `npx`, `migrating` while the database migration marker `ai-zen.db.migrating` sits next to the database with a live pid in it (the 20-second limit is re-armed for as long as the migration runs), and `starting` once the discovery file shows up (`connected` is left to the caller to report after connecting). `HostAt` is `{ info: HostFileInfo; logFile: string; spawned?: ChildProcess }`.

Behaviour: when `run/host.json` exists and its `pid` is alive, it returns at once; otherwise, when the holder of `run/app.lock` is alive (another process is already starting it), it watches `run/` for that process to write the discovery file and fails after 20 seconds with `Cannot reach the app held by pid {pid}: no discovery file at "{hostFile}" after {ms}ms (see the log: {spawnLog})`; otherwise the launch method is chosen in this order — with a version pin in `run/next-version.json`, `npx -y @ai-zen/agents-host@<pinned version> app --ai-zen-dir <data root> <flags>`; else, when `entry` is given, `node <entry> app --ai-zen-dir <data root> <flags>`; else, when a non-empty `range` is given, `npx -y @ai-zen/agents-host@<range> app --ai-zen-dir <data root> <flags>`; when none of the three is given it throws `Cannot start the host: no host entry was given and no host version range either`. The output of the child process goes to `logs/app.log` (`hostLogFile(paths)`), and the `run/` directory is watched until `host.json` appears with a different `pid`, for at most 20 seconds; when the child exits before writing the discovery file the call fails and points at that log, and on timeout it fails with `Cannot start the host: the host under the data root "{dataRoot}" did not write "{hostFile}" within {ms}ms; its output is in "{spawnLog}"`; when the child exits with code 75 it is started once more (`UPGRADE_EXIT_CODE`), and when the second attempt still produces no discovery file the call fails and points at that log (`Cannot start the host: the host launched under the data root "{dataRoot}" asked to switch versions again (exit code {code}) but never wrote "{hostFile}"; its output is in "{spawnLog}"`). While the database migration marker `ai-zen.db.migrating` sits next to the database with a live pid, `onStage` reports `migrating` and the 20-second limit is re-armed for as long as the migration runs; changes to the marker are picked up through the database directory.

`runningHost(paths, options?)` only looks and never launches: it returns the `HostFileInfo` when the discovery file's process is alive, otherwise waits for the `app.lock` holder to write the discovery file when that holder is alive (the same readiness check as `ensureHost`), and otherwise returns `undefined`. `localHostOf(paths, givenToken?)` is the single entry for the lookup decision: it answers `unreadable` (reading the discovery file failed, with `cause`), `missing`, `dead` (with `info`), `no-token` (with `info`) or `ok` (with `info` and `token`; when `givenToken` is passed the token file is not read).

### Discovery file and token

`readHostFile(path)` parses `<data root>/v2/run/host.json`: `{ pid, url, version, dataRoot, started_at }` (validated with zod; a missing file or a field of the wrong kind returns `undefined`, while a read error other than `ENOENT` is thrown as it is). `writeHostFile` / `clearHostFile` write through a temporary file and a rename, and delete directly. `isProcessAlive(pid)` uses `process.kill(pid, 0)`, and an error other than `ESRCH` counts as alive. `localToken(tokenFile)` reads `run/token` and trims it (a missing file returns an empty string; both functions are exported by the package root as well); `ensureLocalToken(credentials, file)` mints a credential with the note `local` when the file does not hold a valid token, and writes it with mode `0600`.

The token travels as a connection parameter: the server reads `connectionParams.token` of every connection into `ConnectionContext.token`, every `hostProcedure` checks it, and a missing or invalid token answers `unauthorized` (text `invalid host access token`).

### host.initialize

`client.host.initialize.query()` (input `z.void()`) returns `protocolVersion: 1`, `procedures: string[]` (`routeNames(hostRoutesOf(app))`), `modules: string[]` (`app.serviceNames`), `versions: { host, sdk, core }` and `launcher: boolean` (the value of `AppDeps.launcher`; the field is optional in the schema and the host always gives `true` or `false`).

### Subscriptions and reading errors

```ts
// observer
const sub = client.session.update.subscribe(
  { session_id },
  { onData: (frame) => {}, onError: (error) => {}, onComplete: () => {} },
);
sub.unsubscribe();

// for await
for await (const frame of client.session.update.subscribe({ session_id })) {
  console.log(frame.session_id, frame.update.sessionUpdate);
}
```

A subscription without parameters (`session.watch`) takes `z.void()`; pass `undefined` when calling it. A failure throws a `TRPCClientError`: `message` is the host text, `error.data.hostCode`, `error.data.hostCategory` and `error.data.hostDetails` hold the host error code, the category and the details, and `isTRPCClientError(error)` narrows the type.

### Typical calls

```ts
const { client, socket } = await connectHost(url, { token });

const hello = await client.host.initialize.query();
console.log(hello.versions.host, hello.modules.includes("credentials"));

const { sessions } = await client.session.list.query({});
const { session } = await client.session.create.mutate({ workspace_id });
const { session_id, message_id } = await client.session.push.mutate({
  session_id: session.id,
  content: "continue",
});

await socket.close();
```

## Naming and the wire

Fields are snake_case everywhere (rows, views, tRPC inputs and outputs, settings keys, files on disk). Protocol fields keep the source protocol's spelling (OpenAI / Anthropic as in the core reference; ACP's `sessionId`, `toolCallId`, `configId`, `currentValue`, `stopReason`, `updatedAt`, `_meta` appear only on ACP outbound objects). Other rules:

- Event names differ per layer: core `AgentEvents` are kebab-case; `AppEvent` is `<domain>.<camelCase>` (`session.messageDelta`); the session update stream's `sessionUpdate` keeps ACP's values (snake), and private host frames start with `_` (`_session`, `_inbox`, `_notice`, `_paused`, `_form`, `_handoff`, `_request_open`, `_message_removed`, `_async_tasks`).
- State words: `AgentState`, session views and `state_update.state` on the host update stream are all `working` / `pending` / `idle`, never a second set of words; on the ACP outbound boundary `plugins/acp/dialect.ts` folds them into the external protocol words (`working` → `running`, `pending` → `_pending`, `idle` → `idle`, with `unknown` only as the ACP outbound not-visible marker).
- Error codes and reject reasons are kebab-case; count fields end in `_count` (`message_count`, `asset_count`, `inbox_count`, `session_count`).
- Thinking level: models and agent definitions use `reasoning_level` / `reasoning_levels` / `reasoning_visibility`; the session override is `reasoning_level` (`SessionView.reasoning_level`); the kernel level list is `REASONING_LEVELS` (`off` / `minimal` / `low` / `medium` / `high` / `xhigh` / `max`).
- Settings keys: `language`, `auto_title`, `max_tool_output`, `aborted_strategy`, `default_agent`, `default_model`, `default_migration_model`, `default_image_model`, `naming_model`, `view_mode` (values in `VIEW_MODES`, type `ViewMode`), `bell_on_idle`, `child_reclaim_minutes`.
