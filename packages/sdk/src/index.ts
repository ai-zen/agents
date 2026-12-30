export { Assets, assetIdsOf } from "./plugins/asset/Assets.js";
export { assetRowSchema } from "./plugins/asset/records.js";
export type { AssetRow } from "./plugins/asset/records.js";
export type { AppDeps, Paths, Versions } from "./app/App.js";
export { App } from "./app/App.js";
export { builtinPlugins } from "./presets.js";
export { SERVICE_NAMES } from "./app/services.js";
export type { ServiceMap, ServiceName } from "./app/services.js";
export { SDK_VERSION } from "./app/version.js";

export { coreIds, globalFetch, stderrLog, systemClock } from "./app/ports.js";
export type { Clock, Fetch, Ids, Log } from "./app/ports.js";

export {
  clearHostFile,
  isProcessAlive,
  readHostFile,
  writeHostFile,
  type HostFileInfo,
} from "./server-client/hostFile.js";
export { builtinSource } from "./plugins/builtin-tools/BuiltinSource.js";
export { writeJsonFile } from "./app/bootstrap.js";

export { Models } from "./plugins/models/Models.js";
export { modelsRoutes } from "./plugins/trpc/routes/models.js";
export { listEndpoints, listImageModels, listModels, merged } from "./plugins/models/catalog.js";
export {
  endpointRowSchema,
  imageModelRowSchema,
  textModelRowSchema,
} from "./plugins/models/records.js";
export type {
  EndpointCapabilities,
  EndpointRow,
  ImageModelRow,
  TextModelRow,
  TextModelWithEndpoint,
} from "./plugins/models/records.js";

export { settingRowSchema, Settings, VIEW_MODES } from "./plugins/settings/Settings.js";
export type {
  SettingEntry,
  SettingRowWithLayer,
  SettingType,
  SettingsFile,
  SettingsReads,
  ViewMode,
} from "./plugins/settings/Settings.js";
export { projectSettingsFile, settingsFileAt } from "./plugins/settings/file.js";
export { settingsRoutes } from "./plugins/trpc/routes/settings.js";

export { factoryDocuments } from "./factory/index.js";
export type { FactoryDocuments } from "./app/seed.js";
export type { AgentDefinition, AgentDefinitionRow } from "./plugins/agents/records.js";
export { Agents } from "./plugins/agents/Agents.js";
export { AGENT_RELOADED_NOTICE_CODE, reloadDefinition } from "./plugins/agents/reload.js";
export { DEFAULT_GUARD_LINE } from "./plugins/guard/cells.js";
export { DEFAULT_HANDOFF_LINE, handoffCellsOf } from "./plugins/handoff/cells.js";
export type { HandoffCells } from "./plugins/handoff/cells.js";
export type { AutoHandoff } from "./plugins/handoff/cells.js";
export { autoHandoffHooks } from "./plugins/handoff/Auto.js";

export { HandoffGate } from "./plugins/handoff/Gate.js";
export type { SelfHandoffOutcome, SelfHandoffWatch } from "./plugins/handoff/Gate.js";
export { handoffRoutes } from "./plugins/trpc/routes/handoff.js";

export {
  ARCHIVE_SOURCE_LABEL,
  archiveNoteMessage,
  commitSwap,
  createResumeInstruction,
  earlierArchivesOf,
  HANDOFF_RESUME_SOURCE_LABEL,
  rollbackSwap,
  traceBeforeSwap,
} from "./plugins/handoff/Swap.js";
export type { ResumeArchiveFacts, SwapTrace } from "./plugins/handoff/Swap.js";
export { modelById } from "./plugins/models/resolveModel.js";
export { hardLineOf } from "./plugins/guard/hardLine.js";

export { Translations } from "./app/translator/Translations.js";
export type { TranslationTable } from "./app/translator/Translations.js";
export { createTranslator, translatorFor } from "./app/translator/index.js";
export type { Language, Translator } from "./app/translator/index.js";

export { thresholdsOf } from "./plugins/handoff/thresholds.js";
export type { ThresholdsDeps } from "./plugins/handoff/thresholds.js";
export { DENY_ALL, dimensionSchema, verdictOf } from "./plugins/agents/Permissions.js";
export type { Dimension, PermissionNames, Permissions } from "./plugins/agents/Permissions.js";
export { Credentials, CredentialsPlugin } from "./plugins/credentials/index.js";

export { ensureLocalToken, localToken } from "./plugins/credentials/local.js";
export type { CredentialRow } from "./plugins/credentials/records.js";
export { SqliteStore, SqliteStorePlugin } from "./plugins/sqlite-store/index.js";
export { MemoryStore, MemoryStorePlugin } from "./plugins/memory-store/index.js";
export { FileBlobs, FileBlobsPlugin } from "./plugins/file-blobs/index.js";
export { MemoryBlobs, MemoryBlobsPlugin } from "./plugins/memory-blobs/index.js";
export { SettingsPlugin } from "./plugins/settings/index.js";
export { AgentsPlugin } from "./plugins/agents/index.js";
export { AssetPlugin } from "./plugins/asset/index.js";
export { FormPlugin } from "./plugins/form/index.js";
export { ModelsPlugin } from "./plugins/models/index.js";
export { NoticePlugin } from "./plugins/notice/index.js";
export { SchedulesPlugin } from "./plugins/schedules/index.js";
export {
  Schedules,
  SCHEDULE_SOURCE_LABEL,
  createScheduleTools,
  defaultTimezone,
  nextRunAfter,
  nextCronTime,
  parseCron,
  scheduleMissedSchema,
  scheduleRowSchema,
  scheduleRuleInputSchema,
  scheduleRuleSchema,
  ScheduleSource,
  scheduleStatusSchema,
  scheduleTargetSchema,
  validateTimezone,
} from "./plugins/schedules/index.js";
export type {
  CreateScheduleInput,
  CronSpec,
  ScheduleChangedAction,
  ScheduleMissed,
  ScheduleRow,
  ScheduleRule,
  ScheduleRuleInput,
  ScheduleSourceDeps,
  ScheduleStatus,
  ScheduleTarget,
  ScheduleToolsDeps,
  SchedulesDeps,
  UpdateScheduleInput,
} from "./plugins/schedules/index.js";
export {
  SCHEDULE_CREATE_TOOL,
  SCHEDULE_DELETE_TOOL,
  SCHEDULE_LIST_TOOL,
  SCHEDULE_UPDATE_TOOL,
} from "./plugins/schedules/names.js";
export { SessionPlugin } from "./plugins/session/index.js";
export { WorkspacePlugin } from "./plugins/workspace/index.js";
export { BuiltinToolsPlugin } from "./plugins/builtin-tools/index.js";
export { AsyncTasksPlugin } from "./plugins/async-tasks/index.js";
export { AsyncTasks } from "./plugins/async-tasks/AsyncTasks.js";

export { AutoRefreshPlugin } from "./plugins/auto-refresh/index.js";
export { HandoffPlugin } from "./plugins/handoff/index.js";
export { Handoff } from "./plugins/handoff/Handoff.js";
export { GuardPlugin } from "./plugins/guard/index.js";

export { guardRoutes } from "./plugins/trpc/routes/guard.js";

export { LOOPBACK_ADDRESS, TrpcPlugin } from "./plugins/trpc/index.js";
export type { RelayDial } from "./plugins/trpc/index.js";
export { TrpcServe } from "./plugins/trpc/TrpcServe.js";
export type { TrpcServeDeps } from "./plugins/trpc/TrpcServe.js";
export { CrashPlugin } from "./plugins/crash/index.js";

export { UpgradesPlugin } from "./plugins/upgrades/index.js";
export { Upgrades } from "./plugins/upgrades/Upgrades.js";
export { upgradesRoutes } from "./plugins/trpc/routes/upgrades.js";
export { UnknownToolHintPlugin } from "./plugins/unknown-tool-hint/index.js";

export { ALLOW_NODE_MODULES, ScanGuardPlugin, scanVerdictOf } from "./plugins/scan-guard/index.js";
export { UserToolsPlugin } from "./plugins/user-tools/index.js";
export { SkillsPlugin } from "./plugins/skills/index.js";
export { McpPlugin } from "./plugins/mcp/index.js";
export { UserPluginsPlugin } from "./plugins/user-plugins/index.js";

export { mcpRoutes } from "./plugins/trpc/routes/mcp.js";
export { Mcp } from "./plugins/mcp/Mcp.js";
export { PeerSessionsPlugin } from "./plugins/peer-sessions/index.js";
export type { Plugin } from "./app/Plugin.js";
export { Rows, foldRowCells } from "./app/Rows.js";
export type { RowCells } from "./app/Rows.js";
export type { Middleware, StageName } from "./app/Pipelines.js";
export { Pipelines } from "./app/Pipelines.js";

export { borrowedSchema } from "./plugins/trpc/schema.js";
export { hostProcedure, hostStream } from "./plugins/trpc/t.js";
export type { ConnectionContext, HostRoutes } from "./plugins/trpc/t.js";
export {
  createHostApiRouter,
  hostApiRouter,
  hostRoutesOf,
  routeNames,
} from "./plugins/trpc/router.js";
export type { HostApiRouter, HostRouter } from "./plugins/trpc/router.js";
export { builtinRoutes, trpcRoutes } from "./plugins/trpc/routes/index.js";
export { assetRoutes } from "./plugins/trpc/routes/asset.js";
export { agentsRoutes } from "./plugins/trpc/routes/agents.js";
export { credentialsRoutes } from "./plugins/trpc/routes/credentials.js";
export { formRoutes } from "./plugins/trpc/routes/form.js";
export { hostRoutes } from "./plugins/trpc/routes/host.js";
export { noticeRoutes } from "./plugins/trpc/routes/notice.js";
export { scheduleRoutes } from "./plugins/trpc/routes/schedule.js";
export { userPluginsRoutes } from "./plugins/trpc/routes/userPlugins.js";
export { searchRoutes } from "./plugins/trpc/routes/search.js";
export { sessionRoutes } from "./plugins/trpc/routes/session.js";
export { workspaceRoutes } from "./plugins/trpc/routes/workspace.js";

export type { AppEvent, AppEventName, EventHandler } from "./app/events.js";
export { Events } from "./app/events.js";
export { McpConfig } from "./plugins/mcp/McpConfig.js";
export { McpConnections } from "./plugins/mcp/McpConnections.js";
export type { McpServerManifest } from "./plugins/mcp/McpConnections.js";
export { mcpSource } from "./plugins/mcp/McpSource.js";
export { CALL_MCP_TOOL, LOAD_MCP_TOOL, READ_MCP_RESOURCE_TOOL } from "./plugins/mcp/mcpTools.js";
export { MCP_LAYERS, MCP_WRITABLE_LAYERS } from "./plugins/mcp/records.js";
export type {
  McpConnectable,
  McpEntry,
  McpLayer,
  McpRejectReason,
  McpServer,
  McpTransport,
  McpWriteResult,
} from "./plugins/mcp/records.js";
export { ChatCompletionsModel } from "./plugins/models/ChatCompletionsModel.js";
export type { ModelRequest, ResolvedModel } from "./plugins/models/resolveModel.js";
export { resolveModel } from "./plugins/models/resolveModel.js";

export { familyNames } from "./plugins/models/registry.js";

export { Search, SearchPlugin } from "./plugins/search/index.js";
export { searchHitSchema } from "./plugins/search/records.js";
export type { MessageSearchScope, SearchHit } from "./plugins/search/records.js";
export { FIND_SESSION_CONTENT_TOOL, READ_SESSION_CONTENT_TOOL } from "./plugins/search/names.js";
export { createSessionSearchTools } from "./plugins/search/sessionSearchTools.js";
export type { SessionSearchDeps } from "./plugins/search/sessionSearchTools.js";
export { SessionSearchSource } from "./plugins/search/SessionSearchSource.js";
export { Notices } from "./plugins/notice/Notices.js";
export type { NewNotice } from "./plugins/notice/Notices.js";

export { Forms } from "./plugins/form/registry.js";
export type { AskedForm } from "./plugins/form/registry.js";
export { formAnswerSchema, formRequestSchema } from "./plugins/form/types.js";
export type {
  AskInput,
  FormAction,
  FormAnswer,
  FormField,
  FormRequest,
  FormSchema,
} from "./plugins/form/types.js";

export { noticeRowSchema } from "./plugins/notice/records.js";
export type { NoticeLevel, NoticeRow } from "./plugins/notice/records.js";
export { lastPromptTokens } from "./plugins/session/usage.js";
export {
  EXCERPT_CHARS,
  lastAssistantAnswer,
  lastAssistantExcerpt,
} from "./plugins/session/excerpt.js";
export {
  CREATE_SESSION_TOOL,
  POST_MESSAGE_TOOL,
  READ_SESSION_STATUS_TOOL,
  WAKE_SESSION_TOOL,
} from "./plugins/session/peers/names.js";
export type {
  PeerSessionActivity,
  PeerSessionCreated,
  PeerSessionPosted,
  PeerSessionRejectReason,
  PeerSessionSendRejectReason,
  PeerSessionStatus,
  PeerSessionWoken,
} from "./plugins/session/peers/names.js";
export { createPeerSessionTools } from "./plugins/peer-sessions/peerSessionTools.js";
export { peerSessionSource } from "./plugins/peer-sessions/PeerSessionSource.js";
export { skillSource } from "./plugins/skills/SkillSource.js";
export { userToolSource } from "./plugins/user-tools/UserToolSource.js";
export { sessionRowSchema, sessionViewSchema } from "./plugins/session/records.js";
export { sessionWireRowOf, sessionWireRowSchema } from "./plugins/session/records.js";
export type {
  SessionNameSource,
  SessionRow,
  SessionView,
  SessionWireRow,
} from "./plugins/session/records.js";
export { Session } from "./plugins/session/Session.js";
export { titleOutcomeSchema } from "./plugins/session/title.js";
export type { TitleOutcome } from "./plugins/session/title.js";
export { Sessions } from "./plugins/session/Sessions.js";
export type { RowChange, RunOnceRequest } from "./plugins/session/Sessions.js";
export { sessionToolsSchema, TOOLS_CHANGED_SOURCE_LABEL } from "./plugins/session/tools.js";
export type { SessionTools } from "./plugins/session/tools.js";

export { HostError, internalError } from "./app/errors.js";
export type { HostErrorCategory } from "./app/errors.js";

export { HOST_ERROR_CODES } from "./app/errors.js";

export type { HostErrorCode } from "./app/errors.js";

export { databaseArchivedNotice } from "./store/archived.js";
export type { ArchivedDatabase } from "./store/archived.js";
export type {
  AssetsStore,
  Blobs,
  CredentialsStore,
  InboxEntry,
  SessionInboxStore,
  MessageRow,
  SessionMessagesStore,
  NoticesStore,
  SchedulesStore,
  SearchStore,
  SessionsStore,
  Store,
  WorkspacesStore,
} from "./store/Store.js";
export { acpRoutes } from "./plugins/acp/controller.js";
export { AcpPlugin, AcpServe } from "./plugins/acp/AcpServe.js";
export type { AcpConnection, AcpServeDeps, AcpStdio } from "./plugins/acp/AcpServe.js";
export { workspaceRowSchema } from "./plugins/workspace/records.js";
export type { WorkspaceRow } from "./plugins/workspace/records.js";
export type {
  Assembly,
  AssemblyRequest,
  AssemblyShape,
  Rejection,
} from "./plugins/workspace/Assembly.js";
export { assemble } from "./plugins/workspace/Assembly.js";
export type { Candidate, Candidates, Source } from "./plugins/workspace/Sources.js";
export { Sources } from "./plugins/workspace/Sources.js";
export { Workspace } from "./plugins/workspace/Workspace.js";
export { Workspaces } from "./plugins/workspace/Workspaces.js";
export type {
  ReloadCounts,
  ReloadedSource,
  ReloadStage,
  WorkspaceReloadReport,
} from "./plugins/workspace/reload.js";
export type { SessionUpdate, SessionUpdateFrame, StopReason } from "./plugins/session/updates.js";
export {
  inboxEntrySchema,
  messageContentSchema,
  sessionUpdateFrameSchema,
  sessionUpdateSchema,
} from "./plugins/session/updates.js";
export { sessionWatch, sessionWatchFrameSchema } from "./plugins/session/watch.js";
export type { SessionWatchFrame } from "./plugins/session/watch.js";

export { pathsFor, resolveDataRoot } from "./app/paths.js";
export { modelsFileAt, parseModelsDocument, writeModelsDocument } from "./plugins/models/file.js";
export type { ModelsDocumentRows, ModelsFile, ModelsParse } from "./plugins/models/file.js";
export { clearVersionPin, readVersionPin, writeVersionPin } from "./plugins/upgrades/versionPin.js";
