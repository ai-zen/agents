---
title: agents-sdk API 参考
description: "@ai-zen/agents-sdk 的包结构、App 装配、服务表、路由总览、错误模型、导出面与客户端连接"
locale: zh
---

# agents-sdk API 参考

本页按「查得到的符号」组织 `@ai-zen/agents-sdk`：包结构、`App` 装配参数与语义、服务表、全部路由名称与返回结构规则、`HostError` 错误模型、根入口导出面与插件清单，以及 `@ai-zen/agents-sdk/server-client` 的连接接口。嵌入宿主的操作步骤见[使用文档](./guide.md)，插件细节见[插件概览](./plugins/index.md)，客户端承载进程见 [`agents-host` 参考](../host/reference.md)，内核见 [`agents-core` 参考](../core/reference.md)。

## 包结构与入口

| 路径 | 内容 |
|---|---|
| `src/index.ts` | 包根导出面（服务端侧全部符号） |
| `src/app/` | `App` 装配：`App.ts`（`App`、`AppDeps`、`Paths`、`Versions`）、`paths.ts`（`pathsFor`、`resolveDataRoot`）、`services.ts`（`ServiceMap`、`SERVICE_NAMES`）、`errors.ts`（`HostError`、`HOST_ERROR_CODES`）、`AppLock.ts`、`Plugin.ts`、`seed.ts`、`ports.ts`、`events.ts`、`Rows.ts`、`Pipelines.ts`、`scope.ts`、`translator/` |
| `src/plugins/*` | 每个内置插件一个目录，目录内 `index.ts` 导出插件类，其余为实现与路由表（`plugins/trpc/routes/*.ts`） |
| `src/store/` | 存储接口 `Store.ts`、`archived.ts` |
| `src/server-client/` | 客户端入口 `index.ts`、`hostFile.ts`、`hostClient.ts`、`ensureHost.ts`、`localHost.ts` |
| `src/factory/` | 出厂清单 `factoryDocuments()` |
| `src/presets.ts` | 预装插件清单 `builtinPlugins()` |

两个子路径导出：`@ai-zen/agents-sdk`（根入口）与 `@ai-zen/agents-sdk/server-client`（客户端）。该包仅支持 ESM，运行于 Node.js，依赖 `@ai-zen/agents-core`。

## App 装配

```ts
new App(deps: AppDeps)
```

| `AppDeps` 字段 | 类型 | 默认值 |
|---|---|---|
| `paths` | `Paths` | 必填，通常由 `pathsFor(dataRoot)` 生成 |
| `seed` | `FactoryDocuments` | `factoryDocuments()`（出厂端点、模型、三份预装助手定义与 MCP 清单；`seed.models` / `seed.settings` / `seed.agents` / `seed.mcp`） |
| `clock` | `Clock`（`now(): number`） | `systemClock` |
| `ids` | `Ids`（`next(): string`） | `coreIds`（`generateMessageId`） |
| `log` | `Log`（`info` / `warn` / `error`） | `stderrLog` |
| `fetch` | `Fetch` | `globalFetch` |
| `versions` | `Versions`（`host` / `sdk` / `core`） | `{ host: "unknown", sdk: SDK_VERSION, core: CORE_VERSION }` |
| `launcher` | `boolean` | `false` |
| `without` | `readonly string[]` | 无；列出**预装插件**的 id，被排除的插件不登记也不占用同名 id |

`Paths` 字段（`pathsFor(dataRoot)` 生成，全部位于 `<数据根>/v2/` 下）：`dataRoot`、`generationDir`、`databaseFile`（`ai-zen.db`）、`blobDir`（`assets`）、`settingsFile`、`memoryFile`（`memory/memory.md`）、`pluginsDir`（`plugins`）、`pluginsFile`（`plugins.json`）、`agentsDir`（`agents`）、`homeDir`、`logs`（`logs`）、`hostFile`（`run/host.json`）、`tokenFile`（`run/token`）、`appLockFile`（`run/app.lock`）、`versionPinFile`（`run/next-version.json`）、`relayIdFile`（`run/relay-id`）、`relayKeyFile`（`run/relay.key`）。`resolveDataRoot(env?)` 依次读取 `AI_ZEN_DIR`、`~/.ai-zen`。

`builtinPlugins()` 返回预装插件实例的数组，顺序为 `SqliteStorePlugin`、`FileBlobsPlugin`、`SettingsPlugin`、`AgentsPlugin`、`SearchPlugin`、`CredentialsPlugin`、`AssetPlugin`、`FormPlugin`、`ModelsPlugin`、`NoticePlugin`、`SessionPlugin`、`WorkspacePlugin`；`App` 构造时跳过 `without` 中的 id 后逐个 `use()`。

| 成员 | 语义 |
|---|---|
| `app.use(plugin)` | 仅登记。`start()` 之后再调用抛出 `app.use(<id>): plugins must be registered before start()`；同一 id 重复登记抛出 `duplicate plugin id: <id>` |
| `app.install(plugin)` | 立即安装并启动一个插件。`needs` 未满足时抛出 `cannot install plugin <id>: required services not installed: <names>`；`install` 中途抛错时回滚该次安装登记的路由、来源、设置键、管线、服务字段与行扩展 |
| `app.unuse(id)` | 调用 `uninstall(app)` 并撤销登记；有插件通过 `requires` 依赖它时抛出 `HostError("plugin-in-use")`；`uninstall` 抛错时抛出 `plugin-uninstall-failed`；未安装且未登记时抛出 `app.unuse(<id>): no such installed plugin` |
| `app.unuseAll(ids)` | 按安装逆序卸载给定 id |
| `app.installed()` | 已安装插件的 id 列表 |
| `app.start()` | 取 `app.lock` → `bootstrapDataRoot` → 按 `requires` 与登记顺序安装已登记插件 → 推送启动通知 |
| `app.stop()` | 关停全部会话 → 按安装逆序调用 `uninstall` → 释放 `app.lock`；重复调用返回同一 promise |

`app.lock` 由 `takeAppLock` 以 `run/app.lock` 上的硬链接实现，内容为 `{ pid, started_at }`；持有者进程已不存在时接管陈旧锁并写一条告警；同一数据根上第二个 App 抛出 `数据根上已有一个 App 在运行（pid <pid>，数据根 <dataRoot>）：同一数据根只允许运行一个 App`。`bootstrapDataRoot(paths, seed, deps)` 建立目录、写入出厂预装定义（`agents/default.json`、`agents/router.json`、`agents/worker.json`）与用户级 `mcp.json`（已存在时同步或保留，损坏时改名归档），返回 `{ agent, mcp, archived }`，`archived` 中的文件各推一条 `config-recovered` 通知；数据库被归档时另推 `database-archived` 通知。

插件声明 `requires?: readonly string[]`（插件 id 依赖）与 `needs?: readonly ServiceName[]`（安装所需服务）：`requires` 指向未登记的 id 时 `start()` 抛出 `cannot install plugin <id>: required plugin <id> is not registered (call app.use first)`，成环时抛出 `cannot install plugin <id>: dependency cycle: <a> -> <b>`；`needs` 尚未满足时该插件暂缓安装，每装上其他插件后重试暂缓队列。

`app.serviceNames` 返回存在的服务名（按 `SERVICE_NAMES` 顺序过滤），`app.hasService(name)` 判断服务字段是否有值。基础结构字段：`paths`、`clock`、`ids`、`log`、`fetch`、`versions`、`launcher`、`seed`、`translator`、`events`、`pipelines`、`routes`、`sources`、`rows`，方法 `app.pipeline(stage, middleware)`、`app.on(event, handler)`、`app.has(domain)`。
## 服务表

服务名到服务类型的映射即 `ServiceMap`（导出 `ServiceMap`、`ServiceName`、`SERVICE_NAMES`）；`App` 的类型为外壳与该映射的组合，未安装时字段为 `undefined`，读取不抛错。服务字段如下：

| 服务字段 | 类型 | 提供插件 |
|---|---|---|
| `store` | `Store` | `sqlite-store`（`SqliteStorePlugin`）或 `memory-store`（`MemoryStorePlugin`）；接口方法全部返回 `Promise`，`batch` 接受异步回调，`close` 返回 `Promise<void>` |
| `blobs` | `Blobs` | `file-blobs` 或 `memory-blobs` |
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

## 路由总览

路由名统一为 `域.动作` 形式（`models.endpoints.list` 为三段），线路上为同一点串，客户端侧通过嵌套代理调用（`client.models.endpoints.list`）。路由表由各插件在 `install` 中推入 `app.routes`，`hostRoutesOf(app)` 返回 `trpcRoutes`（`hostRoutes`）加 `app.routes`；客户端类型 `HostRouter` 来自包内静态合并的 `builtinRoutes`。`routeNames(routes)` 列出表中全部名称，`host.initialize` 的 `procedures` 即 `routeNames(hostRoutesOf(app))`。

| 域 | 路由名 |
|---|---|
| `host` | `host.initialize`、`host.diagnostics`、`host.shutdown` |
| `session` | `session.create`、`session.rename`、`session.pin`、`session.setModel`、`session.retitle`、`session.rewind`、`session.cost`、`session.delete`、`session.wake`、`session.resume`、`session.list`、`session.push`、`session.inbox`、`session.clearInbox`、`session.cancel`、`session.continue`、`session.gates`、`session.close`、`session.attend`、`session.gc`、`session.history`、`session.context`、`session.open`、`session.update`（订阅）、`session.watch`（订阅）、`session.runOnce`、`session.updateAutoHandoff`、`session.updateThresholds` |
| `agents` | `agents.list`、`agents.get`、`agents.create`、`agents.update`、`agents.delete`、`agents.reset` |
| `workspace` | `workspace.list`、`workspace.ensure`、`workspace.remove`、`workspace.rename`、`workspace.files`、`workspace.reload` |
| `mcp` | `mcp.servers.list`、`mcp.servers.status`、`mcp.servers.test`、`mcp.servers.update`、`mcp.servers.delete` |
| `models` | `models.endpoints.list`、`models.endpoints.create`、`models.endpoints.update`、`models.endpoints.delete`、`models.text_models.list`、`models.text_models.create`、`models.text_models.update`、`models.text_models.delete`、`models.text_models.reset`、`models.image_models.list`、`models.image_models.create`、`models.image_models.update`、`models.image_models.delete`、`models.image_models.reset` |
| `settings` | `settings.get`、`settings.set` |
| `notice` | `notice.list`、`notice.clear`、`notice.delete` |
| `schedule` | `schedule.list`、`schedule.create`、`schedule.update`、`schedule.delete` |
| `asset` | `asset.get`、`asset.upload`、`asset.list` |
| `form` | `form.list`、`form.pending`、`form.answer` |
| `search` | `search.messages`、`search.sessions` |
| `user-plugins` | `userPlugins.list`、`userPlugins.setEnabled`、`userPlugins.reload` |
| `acp` | `acp.attach`（订阅）、`acp.frame` |
| `upgrades` | `upgrades.upgrade` |
| `handoff` | `handoff.start`、`handoff.cancel`、`handoff.status` |
| `credentials` | `credentials.create`、`credentials.list`、`credentials.revoke` |

返回结构遵循统一规则：列表返回 `{ <复数>: [...] }`（如 `session.list` 的 `sessions`、`workspace.list` 的 `workspaces`、`search.messages` 的 `messages`、`agents.list` 的 `agents`、`models.text_models.list` 的 `text_models`）；单条读取与单个写入返回 `{ <单数>: row }`（如 `workspace.ensure` 的 `workspace`、`form.answer` 的 `form`、`asset.upload` 的 `asset`、`agents.get` 的 `agent`、`models.endpoints.create/update` 的 `endpoint`、`models.text_models.create/update/reset` 的 `text_model`、`models.image_models.create/update/reset` 的 `image_model`、`mcp.servers.update` 的 `server`、`userPlugins.setEnabled` 的 `plugin`、`credentials.create` 的 `{ credential, token }` 与 `credentials.revoke` 的 `credential`）；会话的单条读与单条写统一为 `sessionViewSchema` 的 `{ session }`（`session.retitle` 未起成时另带 `why`）；删除返回 `{ changed }`；清空类返回 `{ cleared }`；数量字段以 `_count` 结尾（`session.cost` 的 `{ message_count, asset_count }`、`session.delete` 的 `{ message_count, asset_count, inbox_count, session_count }`、`workspace.remove` 的 `{ sessions, message_count, inbox_count }`）；本身已有明确命名字段的复合对象保持原样（`session.open` 的 `{ session, messages, inbox }`、`workspace.files` 的 `{ state, files }`、`host.initialize` 的 `{ protocolVersion, procedures, modules, versions, launcher? }`）。不存在裸数组，也不存在裸记录。

`hostProcedure` 是已带令牌校验与统一错误格式的过程基座，`hostStream(frameSchema)` 在其上记 `meta.frames` 声明订阅每帧结构。自定义路由表以对象形式写点串名，推入 `app.routes` 即可被下一次连接使用：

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

## 错误模型

`HostError extends Error`：字段 `code: HostErrorCode`、`category: HostErrorCategory`、`details?: unknown`，`name` 为 `HostError`。`HostErrorCategory` 取 `invalid-params`、`not-found`、`unsupported`、`unauthorized`、`busy`、`internal`；`HOST_ERROR_CODES` 是错误码到分类的只读映射，`HostErrorCode = keyof typeof HOST_ERROR_CODES`。`internalError(cause)` 把任意异常转成 `HostError`（`AgentError` 保留其 `code`，其余为 `internal`）。

`hostTrpc` 的 `errorFormatter` 把 `HostError` 折叠为 tRPC 错误：`data.hostCode` 为宿主错误码、`data.hostCategory` 为分类、`data.hostDetails` 为 `details`（未定义时不出现），同时给出 `data.code` 与 `data.httpStatus`，`message` 为宿主文案。分类到 tRPC 错误码的映射为 `invalid-params` → `BAD_REQUEST`、`not-found` → `NOT_FOUND`、`unsupported` → `METHOD_NOT_SUPPORTED`、`unauthorized` → `UNAUTHORIZED`、`busy` → `CONFLICT`、`internal` → `INTERNAL_SERVER_ERROR`。路由名不存在时折叠为 `procedure-missing`，入参不符时为 `input-invalid`。

`HOST_ERROR_CODES` 按分类列出全部错误码：

| 分类 | 错误码 |
|---|---|
| `invalid-params` | 全部 `agent-*`（`agent-exists`、`agent-id-immutable`、`agent-id-invalid`、`agent-id-mismatch`、`agent-model-missing`、`agent-model-params-invalid`、`agent-permission-ambiguous`、`agent-permission-names`、`agent-system-message-missing`、`agent-thresholds-inverted`、`agent-thresholds-missing`）、`asset-count-exceeded`、`asset-too-large`、`acp-connection-taken`、`config-unreadable`、`cwd-not-directory`、`default-agent-missing`、`default-image-model-missing`、`default-model-missing`、`endpoint-exists`、`endpoint-factory-managed`、`endpoint-id-immutable`、`endpoint-id-missing`、`endpoint-in-use`、`form-answer-invalid`、`idempotency-key-mismatch`、`image-model-endpoint-missing`、`image-model-exists`、`image-model-factory-managed`、`image-model-id-immutable`、`image-model-id-missing`、`input-invalid`、`mcp-config-unreadable`、`model-endpoint-missing`、`model-exists`、`model-family-unsupported`、`model-id-immutable`、`model-id-missing`、`model-on-catalog-endpoint`、`model-reasoning-level-unknown`、`model-reset-endpoint-mismatch`、`plugin-in-use`、`plugin-not-toggleable`、`reasoning-level-invalid`、`reasoning-level-unavailable`、`schedule-invalid-rule`、`version-invalid` |
| `not-found` | `acp-connection-missing`、`agent-missing`、`agent-not-in-catalog`、`asset-bytes-missing`、`asset-missing`、`credential-missing`、`endpoint-missing`、`form-missing`、`image-model-missing`、`image-model-not-in-catalog`、`mcp-server-missing`、`message-missing`、`model-missing`、`model-not-in-catalog`、`plugin-missing`、`procedure-missing`、`schedule-missing`、`schedule-target-missing`、`session-missing`、`version-not-available`、`workspace-cwd-missing`、`workspace-missing` |
| `unauthorized` | `unauthorized` |
| `unsupported` | `handoff-no-write-tool`、`lifecycle-missing`、`mcp-layer-not-writable` |
| `busy` | `session-busy`、`handoff-busy`、`handoff-in-progress`、`input-paused` |
| `internal` | `internal`、`model-not-completable`、`plugin-uninstall-failed`、`request-failed`、`stream-failed`、`closed`、`asset-unsupported` |

## 导出面

以 `packages/sdk/src/index.ts` 为准，按类别列出；同名类型与值一并列出。

| 组 | 导出 |
|---|---|
| App 与装配 | `App`、`builtinPlugins`、`SERVICE_NAMES`、`pathsFor`、`resolveDataRoot`、`SDK_VERSION`、`coreIds`、`systemClock`、`stderrLog`、`globalFetch`、`factoryDocuments`、`Events`、`Rows`、`foldRowCells`、`Pipelines`、`Sources`、`assemble`、`Translations`、`createTranslator`、`translatorFor`；类型 `AppDeps`、`Paths`、`Versions`、`ServiceMap`、`ServiceName`、`Plugin`、`Clock`、`Fetch`、`Ids`、`Log`、`AppEvent`、`AppEventName`、`EventHandler`、`RowCells`、`Middleware`、`StageName`、`FactoryDocuments`（`models` / `settings` / `agents` / `mcp`）、`Language`、`Translator`、`TranslationTable` |
| 插件类 | `SqliteStorePlugin`、`MemoryStorePlugin`、`FileBlobsPlugin`、`MemoryBlobsPlugin`、`SettingsPlugin`、`AgentsPlugin`、`SearchPlugin`、`CredentialsPlugin`、`AssetPlugin`、`FormPlugin`、`ModelsPlugin`、`NoticePlugin`、`SchedulesPlugin`、`SessionPlugin`、`WorkspacePlugin`、`BuiltinToolsPlugin`、`AsyncTasksPlugin`、`UserToolsPlugin`、`SkillsPlugin`、`McpPlugin`、`PeerSessionsPlugin`、`HandoffPlugin`、`GuardPlugin`、`AutoRefreshPlugin`、`ScanGuardPlugin`、`UnknownToolHintPlugin`、`CrashPlugin`、`AcpPlugin`、`TrpcPlugin`、`UpgradesPlugin`、`UserPluginsPlugin` |
| 存储与字节 | `SqliteStore`、`MemoryStore`、`FileBlobs`、`MemoryBlobs`；类型 `Store`、`Blobs`、`AssetsStore`、`CredentialsStore`、`SessionInboxStore`、`SessionMessagesStore`、`NoticesStore`、`SchedulesStore`、`SearchStore`、`SessionsStore`、`WorkspacesStore`、`InboxEntry`、`MessageRow` |
| 域服务 | `Sessions`、`Session`、`Workspaces`、`Workspace`、`Agents`、`Models`、`Settings`、`Assets`、`Notices`、`Schedules`、`Forms`、`Mcp`、`McpConfig`、`McpConnections`、`Handoff`、`AsyncTasks`、`Search`、`Credentials`、`Upgrades`、`TrpcServe`、`AcpServe`；类型 `AcpConnection`、`AcpServeDeps`、`AcpStdio` |
| 会话与工作区辅助 | `lastPromptTokens`、`lastAssistantAnswer`、`lastAssistantExcerpt`、`EXCERPT_CHARS`、`sessionWatch`、`sessionWireRowOf`、`createPeerSessionTools`、`createSessionSearchTools`、`SessionSearchSource`、`skillSource`、`userToolSource`、`builtinSource`、`mcpSource`、`peerSessionSource`、常量 `CALL_MCP_TOOL` / `LOAD_MCP_TOOL` / `READ_MCP_RESOURCE_TOOL`、`FIND_SESSION_CONTENT_TOOL`、`READ_SESSION_CONTENT_TOOL`、`MCP_LAYERS`、`MCP_WRITABLE_LAYERS`、`sessionToolsSchema`、`TOOLS_CHANGED_SOURCE_LABEL`、`CREATE_SESSION_TOOL`、`POST_MESSAGE_TOOL`、`READ_SESSION_STATUS_TOOL`、`WAKE_SESSION_TOOL`、`commitSwap`、`createResumeInstruction`、`earlierArchivesOf`、`ARCHIVE_SOURCE_LABEL`、`archiveNoteMessage`、`createScheduleTools`、`ScheduleSource`、`nextCronTime`、`parseCron`、`nextRunAfter`、`defaultTimezone`、`validateTimezone`、`SCHEDULE_SOURCE_LABEL`、`SCHEDULE_CREATE_TOOL`、`SCHEDULE_LIST_TOOL`、`SCHEDULE_UPDATE_TOOL`、`SCHEDULE_DELETE_TOOL`；类型 `SessionView`、`SessionRow`、`SessionWireRow`、`SessionNameSource`、`TitleOutcome`、`SessionTools`、`SessionUpdate`、`SessionUpdateFrame`、`StopReason`、`SessionWatchFrame`、`WorkspaceRow`、`RowChange`、`RunOnceRequest`、`Assembly`、`AssemblyRequest`、`AssemblyShape`、`Rejection`、`Candidate`、`Candidates`、`Source`、`WorkspaceReloadReport`、`ReloadCounts`、`ReloadedSource`、`ReloadStage`、`McpServer`、`McpEntry`、`McpLayer`、`McpServerManifest`、`McpConnectable`、`McpRejectReason`、`McpTransport`、`McpWriteResult`、`NewNotice`、`NoticeRow`、`NoticeLevel`、`SearchHit`、`MessageSearchScope`、`SessionSearchDeps`、`ResumeArchiveFacts`、`AssetRow`、`AskInput`、`FormAction`、`FormAnswer`、`FormField`、`FormRequest`、`FormSchema`、`AskedForm`、`CredentialRow`、`SettingEntry`、`SettingRowWithLayer`、`SettingType`、`SettingsFile`、`SettingsReads`、`ViewMode`、`EndpointCapabilities`、`EndpointRow`、`ImageModelRow`、`TextModelRow`、`TextModelWithEndpoint`、`AgentDefinition`、`AgentDefinitionRow`、`PeerSessionActivity`、`PeerSessionCreated`、`PeerSessionPosted`、`PeerSessionRejectReason`、`PeerSessionSendRejectReason`、`PeerSessionStatus`、`PeerSessionWoken`、`ScheduleRow`、`ScheduleTarget`、`ScheduleRule`、`ScheduleRuleInput`、`ScheduleMissed`、`ScheduleStatus`、`CronSpec`、`SchedulesDeps`、`ScheduleToolsDeps`、`ScheduleSourceDeps`、`CreateScheduleInput`、`UpdateScheduleInput`、`ScheduleChangedAction` |
| 模型适配 | `ChatCompletionsModel`、`resolveModel`、`modelById`、`familyNames`、`listEndpoints`、`listImageModels`、`listModels`、`merged`、`modelsFileAt`、`parseModelsDocument`、`writeModelsDocument`；类型 `ModelsDocumentRows`、`ModelsFile`、`ModelsParse`；类型 `ModelRequest`、`ResolvedModel` |
| 校验 schema | `sessionRowSchema`、`sessionViewSchema`、`sessionWireRowSchema`、`sessionUpdateSchema`、`sessionUpdateFrameSchema`、`sessionWatchFrameSchema`、`workspaceRowSchema`、`assetRowSchema`、`noticeRowSchema`、`scheduleRowSchema`、`scheduleTargetSchema`、`scheduleRuleSchema`、`scheduleRuleInputSchema`、`scheduleMissedSchema`、`scheduleStatusSchema`、`settingRowSchema`、`endpointRowSchema`、`imageModelRowSchema`、`textModelRowSchema`、`formRequestSchema`、`formAnswerSchema`、`searchHitSchema`、`titleOutcomeSchema`、`inboxEntrySchema`、`messageContentSchema`、`sessionToolsSchema`、`dimensionSchema`、`borrowedSchema` |
| 路由与连接（服务端） | `hostProcedure`、`hostStream`、`createHostApiRouter`、`hostApiRouter`、`hostRoutesOf`、`routeNames`、`builtinRoutes`、`trpcRoutes`、`LOOPBACK_ADDRESS`、各路由表 `hostRoutes`、`sessionRoutes`、`workspaceRoutes`、`settingsRoutes`、`modelsRoutes`、`agentsRoutes`、`credentialsRoutes`、`userPluginsRoutes`、`assetRoutes`、`noticeRoutes`、`scheduleRoutes`、`formRoutes`、`searchRoutes`、`acpRoutes`、`mcpRoutes`、`handoffRoutes`、`guardRoutes`、`upgradesRoutes`；类型 `HostApiRouter`、`HostRouter`、`HostRoutes`、`ConnectionContext`、`TrpcServeDeps`、`RelayDial` |
| 宿主文件与令牌 | `readHostFile`、`writeHostFile`、`clearHostFile`、`isProcessAlive`、`localToken`、`ensureLocalToken`；类型 `HostFileInfo` |
| 升级 | `readVersionPin`、`writeVersionPin`、`clearVersionPin`（`HOST_PACKAGE`、`UPGRADE_EXIT_CODE` 由 `plugins/upgrades/index.ts` 导出，根入口未转出） |
| 错误 | `HostError`、`internalError`、`HOST_ERROR_CODES`；类型 `HostErrorCode`、`HostErrorCategory` |
| 常量与判定 | `DEFAULT_GUARD_LINE`、`DEFAULT_HANDOFF_LINE`、`VIEW_MODES`、`handoffCellsOf`、`thresholdsOf`、`hardLineOf`、`autoHandoffHooks`、`HandoffGate`、`commitSwap`、`rollbackSwap`、`traceBeforeSwap`、`createResumeInstruction`、`HANDOFF_RESUME_SOURCE_LABEL`、`DENY_ALL`、`verdictOf`、`ALLOW_NODE_MODULES`、`scanVerdictOf`、`AGENT_RELOADED_NOTICE_CODE`、`reloadDefinition`、`databaseArchivedNotice`、`writeJsonFile`、`settingsFileAt`、`projectSettingsFile`、`assetIdsOf`；类型 `ThresholdsDeps`、`HandoffCells`、`AutoHandoff`、`SelfHandoffOutcome`、`SelfHandoffWatch`、`SwapTrace`、`Dimension`、`PermissionNames`、`Permissions`、`ArchivedDatabase` |

`HostRouter` 是 `builtinRoutes` 的类型，`hostApiRouter` 是同一份路由的静态值，`createHostApiRouter(routes?)` 的默认参数也是它，因此 `createTRPCClient<HostRouter>(...)` 可推导出嵌套代理类型。如需增加带类型的路由，使用 tRPC 的 `mergeRouters(hostApiRouter, 您的路由)`。

## 插件清单

`origin` 为 `factory` 的预装插件与 `agents-host` 装配的可选插件见下表；每行的链接指向该插件的专页，插件接口与装配细节见[插件概览](./plugins/index.md)。

| id | 导出类 | 服务与工具 |
|---|---|---|
| [`sqlite-store`](./plugins/sqlite-store.md) | `SqliteStorePlugin` | `app.store`：`<数据根>/v2/ai-zen.db` |
| [`memory-store`](./plugins/memory-store.md) | `MemoryStorePlugin` | `app.store`：内存存储 |
| [`file-blobs`](./plugins/file-blobs.md) | `FileBlobsPlugin` | `app.blobs`：`<数据根>/v2/assets/` |
| [`memory-blobs`](./plugins/memory-blobs.md) | `MemoryBlobsPlugin` | `app.blobs`：内存存储 |
| [`settings`](./plugins/settings.md) | `SettingsPlugin` | `app.settings`，`settings.*` 路由 |
| [`agents`](./plugins/agents.md) | `AgentsPlugin` | `app.agents`，`agents.*` 路由 |
| [`search`](./plugins/search.md) | `SearchPlugin` | `app.search`，`search.*` 路由与 `find_session_content` / `read_session_content` |
| [`credentials`](./plugins/credentials.md) | `CredentialsPlugin` | `app.credentials`，`credentials.*` 路由 |
| [`asset`](./plugins/asset.md) | `AssetPlugin` | `app.assets`，`asset.*` 路由 |
| [`form`](./plugins/form.md) | `FormPlugin` | `app.forms`，`form.*` 路由 |
| [`models`](./plugins/models.md) | `ModelsPlugin` | `app.models`（`models.json`），`models.*` 路由 |
| [`notice`](./plugins/notice.md) | `NoticePlugin` | `app.notices`，`notice.*` 路由 |
| [`schedules`](./plugins/schedules.md) | `SchedulesPlugin` | `app.schedules`，`schedule.*` 路由与 `schedule_create` / `schedule_list` / `schedule_update` / `schedule_delete` |
| [`session`](./plugins/session.md) | `SessionPlugin` | `app.sessions`，`session.*` 路由（含 `session.runOnce`） |
| [`workspace`](./plugins/workspace.md) | `WorkspacePlugin` | `app.workspaces`，`workspace.*` 路由 |
| [`builtin-tools`](./plugins/builtin-tools.md) | `BuiltinToolsPlugin` | 内置工具的来源 |
| [`async-tasks`](./plugins/async-tasks.md) | `AsyncTasksPlugin` | `app.asyncTasks`，`async_exec` / `async_cancel` |
| [`user-tools`](./plugins/user-tools.md) | `UserToolsPlugin` | 磁盘上的用户工具 |
| [`skills`](./plugins/skills.md) | `SkillsPlugin` | 技能与 `load_skill` |
| [`mcp`](./plugins/mcp.md) | `McpPlugin` | `app.mcp`，`mcp.servers.*` 路由与 `call_mcp_tool` / `load_mcp` / `read_mcp_resource` |
| [`peer-sessions`](./plugins/peer-sessions.md) | `PeerSessionsPlugin` | `create_session` / `post_message` / `read_session_status` / `wake_session` |
| [`handoff`](./plugins/handoff.md) | `HandoffPlugin` | `app.handoff`，`handoff.*` 与 `session.updateAutoHandoff` |
| [`guard`](./plugins/guard.md) | `GuardPlugin` | `app.guard`，`session.updateThresholds`（`requires: ["handoff"]`） |
| [`scan-guard`](./plugins/scan-guard.md) | `ScanGuardPlugin` | 扫描拦截 |
| [`unknown-tool-hint`](./plugins/unknown-tool-hint.md) | `UnknownToolHintPlugin` | 未知工具提示 |
| [`crash`](./plugins/crash.md) | `CrashPlugin` | 崩溃转储与通知 |
| [`auto-refresh`](./plugins/auto-refresh.md) | `AutoRefreshPlugin` | 工具列表自动刷新（`needs: ["settings"]`） |
| [`acp`](./plugins/acp.md) | `AcpPlugin` | `app.acp`，`acp.attach` / `acp.frame` |
| [`trpc`](./plugins/trpc.md) | `TrpcPlugin` | `app.trpc`，`host.*` 路由（`requires: ["credentials"]`） |
| [`upgrades`](./plugins/upgrades.md) | `UpgradesPlugin` | `app.upgrades`，`upgrades.upgrade` |
| [`user-plugins`](./plugins/user-plugins.md) | `UserPluginsPlugin` | `app.userPlugins`，`userPlugins.*` 路由 |

## 客户端：`@ai-zen/agents-sdk/server-client`

`src/server-client/index.ts` 的导出：`connectHost`、`ensureHost`、`runningHost`、`hostLogFile`（类型 `EnsureHostOptions`、`HostAt`、`HostLaunchStage`）、`localHostOf`（类型 `LocalHostLookup`）、`hostApiRouter`（类型 `HostRouter`）、`readHostFile`、`isProcessAlive`（类型 `HostFileInfo`）、`localToken`，以及从 `@trpc/client` 转出的 `TRPCClientError`、`getUntypedClient`、`isTRPCClientError` 与类型 `TRPCClient`、`TRPCWebSocketClient`。`instanceof` 判断依赖模块实例，安装了两份 `@trpc/client` 时请使用 SDK 转出的符号。

### connectHost

```ts
connectHost(url: string, options: { token: string; t?: Translator })
  : Promise<{ client: TRPCClient<HostRouter>; socket: TRPCWebSocketClient }>
```

内部创建 `createWSClient`：`connectionParams` 为 `{ token }`，`wsLink` 挂到 `createTRPCClient<HostRouter>`，keep-alive 间隔 5000 ms、pong 超时 3000 ms、重连延迟依次为 0、250、500、1000 ms（上限 1000 ms）。首次连接失败时立即以 `Cannot connect to the host "{url}": {why}` 抛出（`t` 缺省为透传），并关闭 socket。返回值中的 `socket` 需由调用方 `close()`；断线重连、挂起调用与订阅续跑由 tRPC 的 `createWSClient` 负责。

### ensureHost

```ts
ensureHost(paths: Paths, options?: EnsureHostOptions): Promise<HostAt>
```

`EnsureHostOptions` 字段：`entry`（本地宿主入口脚本）、`range`（npm 版本范围）、`flags`（传给 `app` 的参数，缺省为 `--port 0`）、`log`（日志行回调）、`onStage`（阶段回调）、`signal`（中止信号）、`t`（翻译器）。`HostLaunchStage` 取 `resolving`、`downloading`、`installing`、`starting`、`migrating`、`connected`；`ensureHost` 自身会报告 `resolving`、走 `npx` 时的 `downloading` 与 `installing`、等待期间的 `migrating`（数据库旁出现迁移标记 `ai-zen.db.migrating` 且其中的 pid 存活时，20 秒时限在迁移期间重新计时），以及发现文件出现后的 `starting`（`connected` 留给调用方在建立连接后自己报告）。`HostAt` 为 `{ info: HostFileInfo; logFile: string; spawned?: ChildProcess }`。

行为：`run/host.json` 存在且其中 `pid` 存活时直接返回；否则若 `run/app.lock` 的持有者存活（另一个进程正在启动），监视 `run/` 等它写出发现文件，20 秒内未出现则报错 `Cannot reach the app held by pid {pid}: no discovery file at "{hostFile}" after {ms}ms (see the log: {spawnLog})`；否则按以下优先级选择启动方式 —— 存在版本锁定 `run/next-version.json` 时使用 `npx -y @ai-zen/agents-host@<锁定版本> app --ai-zen-dir <数据根> <flags>`；否则给了 `entry` 时使用 `node <entry> app --ai-zen-dir <数据根> <flags>`；否则给了非空 `range` 时使用 `npx -y @ai-zen/agents-host@<range> app --ai-zen-dir <数据根> <flags>`；三者都没有时抛出 `Cannot start the host: no host entry was given and no host version range either`。子进程输出写入 `logs/app.log`（`hostLogFile(paths)`），通过监视 `run/` 目录与数据库所在目录等待 `host.json` 出现且 `pid` 变化，最长 20 秒（宿主迁移数据库结构期间不断顺延）；子进程在写入发现文件之前退出时报错并指向该日志，超时报错 `Cannot start the host: the host under the data root "{dataRoot}" did not write "{hostFile}" within {ms}ms; its output is in "{spawnLog}"`；子进程以退出码 75 结束时重新启动一次（`UPGRADE_EXIT_CODE`），第二次仍未生成发现文件则报错并指向该日志。

`runningHost(paths, options?)` 只查不拉起：发现文件存活时返回其 `HostFileInfo`，否则在 `app.lock` 持有者存活时等它写出发现文件（行为与 `ensureHost` 的就绪判定相同），否则返回 `undefined`。`localHostOf(paths, givenToken?)` 是一次判定的唯一入口：依次返回 `unreadable`（读发现文件失败，带 `cause`）、`missing`、`dead`（带 `info`）、`no-token`（带 `info`）或 `ok`（带 `info` 与 `token`；给了 `givenToken` 时不再读令牌文件）。

### 发现文件与令牌

`readHostFile(path)` 解析 `<数据根>/v2/run/host.json`：`{ pid, url, version, dataRoot, started_at }`（zod 校验，文件不存在或字段不符时返回 `undefined`；非 `ENOENT` 的读取错误照常抛出）。`writeHostFile` / `clearHostFile` 以临时文件加重命名写入、直接删除。`isProcessAlive(pid)` 通过 `process.kill(pid, 0)` 判断，`ESRCH` 之外的错误视为存活。`localToken(tokenFile)` 读取 `run/token` 并去除首尾空白（文件不存在时返回空字符串，两个函数均由包根入口导出）；`ensureLocalToken(credentials, file)` 在文件内容不是有效令牌时新建一条 note 为 `local` 的凭证并以 `0600` 写入。

令牌通过握手参数传递：服务端在每次连接上读取 `connectionParams.token` 作为 `ConnectionContext.token`，每条 `hostProcedure` 校验，缺少或无效时返回 `unauthorized`（文案 `invalid host access token`）。

### host.initialize

`client.host.initialize.query()`（入参 `z.void()`）返回：`protocolVersion: 1`、`procedures: string[]`（`routeNames(hostRoutesOf(app))`）、`modules: string[]`（`app.serviceNames`）、`versions: { host, sdk, core }`、`launcher: boolean`（`AppDeps.launcher` 的值；schema 中为可选字段，宿主实际总是给出 `true` 或 `false`）。

### 订阅与错误读取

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

无参数的订阅（`session.watch`）入参为 `z.void()`，调用时传 `undefined`。失败时抛出 `TRPCClientError`：`message` 为宿主文案，`error.data.hostCode`、`error.data.hostCategory`、`error.data.hostDetails` 为宿主错误码、分类与细节，`isTRPCClientError(error)` 用于收窄类型。

### 典型调用

```ts
const { client, socket } = await connectHost(url, { token });

const hello = await client.host.initialize.query();
console.log(hello.versions.host, hello.modules.includes("credentials"));

const { sessions } = await client.session.list.query({});
const { session } = await client.session.create.mutate({ workspace_id });
const { session_id, message_id } = await client.session.push.mutate({
  session_id: session.id,
  content: "继续",
});

await socket.close();
```

## 命名与线协议

字段一律 snake_case（行、视图、tRPC 入出参、设置 key、磁盘 JSON）。协议字段保持源协议拼写（OpenAI / Anthropic 见 core 参考；ACP 的 `sessionId`、`toolCallId`、`configId`、`currentValue`、`stopReason`、`updatedAt`、`_meta` 只在 ACP 出站对象上出现）。其它约定：

- 事件名四层各一套：core `AgentEvents` 为 kebab-case；`AppEvent` 为 `<域>.<camelCase>`（`session.messageDelta`）；会话更新帧的 `sessionUpdate` 沿用 ACP 的值（snake），宿主私有帧以 `_` 开头（`_session`、`_inbox`、`_notice`、`_paused`、`_form`、`_handoff`、`_request_open`、`_message_removed`、`_async_tasks`）。
- 状态词表：`AgentState`、会话视图与宿主更新流上的 `state_update.state` 一律 `working` / `pending` / `idle`，不另起一套词；ACP 出站在 `plugins/acp/dialect.ts` 折成外部协议词（`working` → `running`、`pending` → `_pending`、`idle` → `idle`，`unknown` 仅作 ACP 出站的失联标记）。
- 错误码与拒绝原因 kebab-case；数量字段以 `_count` 结尾（`message_count`、`asset_count`、`inbox_count`、`session_count`）。
- 思考档位：模型与助手声明用 `reasoning_level` / `reasoning_levels` / `reasoning_visibility`；会话覆盖用 `reasoning_level`（`SessionView.reasoning_level`）；内核档位清单为 `REASONING_LEVELS`（`off` / `minimal` / `low` / `medium` / `high` / `xhigh` / `max`）。
- 设置 key：`language`、`auto_title`、`max_tool_output`、`aborted_strategy`、`default_agent`、`default_model`、`default_migration_model`、`default_image_model`、`naming_model`、`view_mode`（取值常量 `VIEW_MODES`，类型 `ViewMode`）、`bell_on_idle`、`child_reclaim_minutes`。
