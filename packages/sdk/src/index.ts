export { Assets, assetIdsOf } from "./modules/asset/Assets.js";
export type { AssetDeps, NewAsset } from "./modules/asset/Assets.js";
export { assetRowSchema } from "./modules/asset/records.js";
export type { AssetRow } from "./modules/asset/records.js";
export type { AppDeps, Paths, Versions } from "./app/App.js";
export { App } from "./app/App.js";
export { SDK_VERSION } from "./app/version.js";

export { coreIds, globalFetch, stderrLog, systemClock } from "./app/ports.js";
export type { Clock, Fetch, Ids, Log } from "./app/ports.js";

export { wsServe } from "./server/ws.js";
export type { Serve, ServeListen, Serving } from "./app/serve.js";
export { builtinSource } from "./plugins/builtin-tools/BuiltinSource.js";
export type {
  ConfigEndpoint,
  ConfigImageModel,
  ConfigModel,
  ConfigModelWithEndpoint,
} from "./modules/config/Config.js";
export { Config } from "./modules/config/Config.js";
export { writeJsonFile } from "./modules/config/bootstrap.js";

export { Models } from "./modules/models/Models.js";
export type { ModelsDeps } from "./modules/models/Models.js";
export { modelsRoutes } from "./plugins/trpc/routes/models.js";
export {
  listEndpoints,
  listImageModels,
  listModels,
  mergedEndpoints,
  mergedImageModels,
  mergedModels,
} from "./modules/models/catalog.js";
export type { EndpointRow, ImageModelRow, ModelRow } from "./modules/models/records.js";

export { Settings, SettingsScope } from "./modules/settings/Settings.js";
export type {
  InterruptStrategies,
  SettingEntry,
  SettingLayer,
  SettingRow,
  SettingRowWithLayer,
  SettingType,
  SettingsFile,
  SettingsView,
} from "./modules/settings/Settings.js";
export { projectSettingsFile, settingsFileAt } from "./modules/settings/file.js";
export { settingsRoutes } from "./plugins/trpc/routes/settings.js";
export { settingsRowsOf, settingsViewOf, writeSetting } from "./modules/settings/writes.js";
export type { SettingWrite, SettingsWriteDeps } from "./modules/settings/writes.js";

export { factoryDocuments } from "./factory/index.js";
export type { FactoryDocuments } from "./app/seed.js";
export type { AgentDefinition, AgentDefinitionRow } from "./modules/definition/records.js";
export { Definitions } from "./modules/definition/Definitions.js";
export { DEFINITION_RELOADED_NOTICE_CODE, reloadDefinition } from "./modules/definition/reload.js";
export type { ReloadDeps } from "./modules/definition/reload.js";
export { GUARD_BLOCKED_NOTICE_CODE } from "./plugins/guard/Guard.js";
export { DEFAULT_GUARD_LINE } from "./plugins/guard/cells.js";
export {
  DEFAULT_HANDOFF_CELLS,
  DEFAULT_HANDOFF_LINE,
  HANDOFF_EXT_KEY,
  handoffCellsOf,
  handoffCellsSchema,
} from "./plugins/handoff/cells.js";
export type { HandoffCells } from "./plugins/handoff/cells.js";
export { autoHandoffHooks } from "./plugins/handoff/Auto.js";
export type { AutoHandoffDeps, AutoHandoffTarget } from "./plugins/handoff/Auto.js";

export { HandoffGate } from "./plugins/handoff/Gate.js";
export type { SelfHandoffOutcome, SelfHandoffWatch } from "./plugins/handoff/Gate.js";
export {
  cancelDocument,
  createHandoffFileName,
  createHandoffInstruction,
  HANDOFF_CANCELLED_NOTICE_CODE,
  HandoffCancelledError,
  HANDOFF_DOCUMENT_NOTICE_CODE,
  HANDOFF_FAILED_NOTICE_CODE,
  HandoffGoneError,
  HandoffNotWrittenError,
  handoffDir,
  handoffPlan,
  isCancelled,
  isHandoffEntry,
  MIN_HANDOFF_BYTES,
  serializeMessages,
  startDocument,
  writeDocument,
} from "./plugins/handoff/Document.js";
export type {
  DocumentDeps,
  DocumentOutcome,
  DocumentRequest,
  HandoffKind,
  HandoffMode,
} from "./plugins/handoff/Document.js";
export { handoffRoutes } from "./plugins/trpc/routes/handoff.js";

export {
  breakpointMessage,
  buildArchiveRow,
  commitSwap,
  createResumeInstruction,
  HANDOFF_RESUME_SOURCE_LABEL,
  rollbackSwap,
  traceBeforeSwap,
} from "./plugins/handoff/Swap.js";
export type {
  SwapDeps,
  SwapInput,
  SwapOutcome,
  SwapRollback,
  SwapTrace,
} from "./plugins/handoff/Swap.js";
export { modelById } from "./modules/models/resolveModel.js";
export { hardLineOf } from "./plugins/guard/hardLine.js";

export { Translations } from "./modules/translator/Translations.js";
export type { TranslationsDeps } from "./modules/translator/Translations.js";
export { configTranslator, createTranslator, languageOf } from "./modules/translator/index.js";
export type { Language, Translator } from "./modules/translator/index.js";

export { thresholdsOf } from "./plugins/handoff/thresholds.js";
export type { ThresholdTarget, ThresholdsDeps } from "./plugins/handoff/thresholds.js";
export { DENY_ALL, dimensionSchema, verdictOf } from "./modules/definition/Permissions.js";
export type { Dimension, PermissionNames, Permissions } from "./modules/definition/Permissions.js";
export { Credentials } from "./modules/credential/Credentials.js";

export { ensureLocalToken, localToken } from "./modules/credential/local.js";
export type { CredentialRow } from "./modules/credential/records.js";
export { Modules } from "./app/Modules.js";
export { builtinTools } from "./plugins/builtin-tools/index.js";
export { asyncTasks } from "./plugins/async-tasks/index.js";

export { AUTO_REFRESH_TIERS, autoRefresh } from "./plugins/auto-refresh/index.js";
export type { AutoRefreshTier } from "./plugins/auto-refresh/index.js";
export { handoff } from "./plugins/handoff/index.js";
export { guard } from "./plugins/guard/index.js";

export { guardRoutes } from "./plugins/trpc/routes/guard.js";

export { LOOPBACK_ADDRESS, trpcServe } from "./plugins/trpc/index.js";
export type { RelayDial, TrpcServeOptions } from "./plugins/trpc/index.js";
export { TrpcServe } from "./plugins/trpc/TrpcServe.js";
export { crash } from "./plugins/crash/index.js";

export { upgrades } from "./plugins/upgrades/index.js";
export type { UpgradesOptions } from "./plugins/upgrades/index.js";
export { Upgrades } from "./plugins/upgrades/Upgrades.js";
export type { UpgradesDeps } from "./plugins/upgrades/Upgrades.js";
export { upgradesRoutes } from "./plugins/trpc/routes/upgrades.js";
export { unknownToolHint } from "./plugins/unknown-tool-hint/index.js";

export { ALLOW_NODE_MODULES, scanGuard, scanVerdictOf } from "./plugins/scan-guard/index.js";
export type { ScanVerdict } from "./plugins/scan-guard/index.js";
export { userTools } from "./plugins/user-tools/index.js";
export { skills } from "./plugins/skills/index.js";
export { mcp } from "./plugins/mcp/index.js";

export { mcpRoutes } from "./plugins/trpc/routes/mcp.js";
export { MCP_MODULE, Mcp } from "./plugins/mcp/Mcp.js";
export type { McpDeps } from "./plugins/mcp/Mcp.js";
export { peerSessions } from "./plugins/peer-sessions/index.js";
export type { Plugin } from "./app/Plugin.js";
export { Rows, foldRowCells } from "./app/Rows.js";
export type { RowCells, RowEntity } from "./app/Rows.js";
export type { Middleware, StageContext, StageName } from "./app/Pipelines.js";
export { Pipelines } from "./app/Pipelines.js";

export { borrowedSchema } from "./plugins/trpc/schema.js";
export { hostProcedure, hostStream } from "./plugins/trpc/t.js";
export type { ConnectionContext, HostApiContext, HostRoutes } from "./plugins/trpc/t.js";
export { createHostApiRouter, hostRoutesOf, routeNames } from "./plugins/trpc/router.js";
export type { HostApiRouter } from "./plugins/trpc/router.js";
export { builtinRoutes } from "./plugins/trpc/routes/index.js";
export { assetRoutes } from "./plugins/trpc/routes/asset.js";
export { definitionRoutes } from "./plugins/trpc/routes/definition.js";
export { formRoutes } from "./plugins/trpc/routes/form.js";
export { hostRoutes } from "./plugins/trpc/routes/host.js";
export { noticeRoutes } from "./plugins/trpc/routes/notice.js";
export { oneShotRoutes } from "./plugins/trpc/routes/oneShot.js";
export { pluginsRoutes } from "./plugins/trpc/routes/plugins.js";
export { searchRoutes } from "./plugins/trpc/routes/search.js";
export { sessionRoutes } from "./plugins/trpc/routes/session.js";
export { workspaceRoutes } from "./plugins/trpc/routes/workspace.js";
export type {
  CallerOf,
  CallersOf,
  InputOf,
  MisusedVerb,
  OutputOf,
  StreamHand,
  Subscribed,
  UnaryHand,
} from "./server-client/hostApi.js";

export { hostApiOf, HostApiMismatch } from "./server-client/hostApi.js";
export type { HostApi, HostTransport } from "./server-client/hostApi.js";
export type { AppEvent, AppEventName, EventHandler } from "./app/events.js";
export { Events } from "./app/events.js";
export { McpConfig } from "./plugins/mcp/McpConfig.js";
export type { McpConfigDeps } from "./plugins/mcp/McpConfig.js";
export { McpConnections } from "./plugins/mcp/McpConnections.js";
export type {
  McpConnectionDeps,
  McpConnectionState,
  McpResourceDef,
  McpServerManifest,
  McpSkillDef,
  McpSkillFileDef,
  McpToolDef,
} from "./plugins/mcp/McpConnections.js";
export { mcpSource } from "./plugins/mcp/McpSource.js";
export type { McpSourceDeps } from "./plugins/mcp/McpSource.js";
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
export type { McpFile } from "./plugins/mcp/discover.js";
export { ChatCompletionsModel } from "./modules/models/ChatCompletionsModel.js";
export type { ChatCompletionsModelOptions } from "./modules/models/ChatCompletionsModel.js";
export type { ModelRequest, ResolvedModel } from "./modules/models/resolveModel.js";
export { resolveModel } from "./modules/models/resolveModel.js";

export { familyNames } from "./modules/models/registry.js";

export { Search } from "./modules/search/Search.js";
export type {
  MessageSearchOptions,
  SearchDeps,
  SessionSearchOptions,
} from "./modules/search/Search.js";
export { searchHitSchema } from "./modules/search/records.js";
export type { MessageSearchScope, SearchHit } from "./modules/search/records.js";
export { Notices } from "./modules/notice/Notices.js";
export type { NewNotice, NoticeDeps } from "./modules/notice/Notices.js";

export { Forms } from "./modules/form/registry.js";
export type { AskedForm, FormDeps } from "./modules/form/registry.js";
export {
  formAnswerSchema,
  formFieldSchema,
  formRequestSchema,
  formSchemaSchema,
} from "./modules/form/types.js";
export type {
  AskInput,
  FormAction,
  FormAnswer,
  FormField,
  FormRequest,
  FormSchema,
} from "./modules/form/types.js";

export { noticeRowSchema } from "./modules/notice/records.js";
export type { NoticeLevel, NoticeRow } from "./modules/notice/records.js";
export { lastPromptTokens } from "./modules/session/usage.js";
export {
  EXCERPT_CHARS,
  lastAssistantAnswer,
  lastAssistantExcerpt,
} from "./modules/session/excerpt.js";
export {
  CREATE_SESSION_TOOL,
  POST_MESSAGE_TOOL,
  READ_SESSION_STATUS_TOOL,
  WAKE_SESSION_TOOL,
} from "./modules/session/peers/names.js";
export type {
  PeerSessionActivity,
  PeerSessionCreated,
  PeerSessionPosted,
  PeerSessionRejectReason,
  PeerSessionSendRejectReason,
  PeerSessionStatus,
  PeerSessionWoken,
} from "./modules/session/peers/names.js";
export { createPeerSessionTools } from "./plugins/peer-sessions/peerSessionTools.js";
export { peerSessionSource } from "./plugins/peer-sessions/PeerSessionSource.js";
export type { PeerSessionDeps } from "./plugins/peer-sessions/PeerSessionSource.js";
export { skillSource } from "./plugins/skills/SkillSource.js";
export type { SkillDeps } from "./plugins/skills/SkillSource.js";
export { userToolSource } from "./plugins/user-tools/UserToolSource.js";
export type { UserToolDeps } from "./plugins/user-tools/UserToolSource.js";
export {
  sessionNameSourceSchema,
  sessionRowSchema,
  sessionViewSchema,
} from "./modules/session/records.js";
export { sessionWireRowOf, sessionWireRowSchema } from "./modules/session/records.js";
export type {
  SessionNameSource,
  SessionRow,
  SessionView,
  SessionWireRow,
} from "./modules/session/records.js";
export { Session } from "./modules/session/Session.js";
export { titleOutcomeSchema } from "./modules/session/title.js";
export type { TitleOutcome } from "./modules/session/title.js";
export { Sessions } from "./modules/session/Sessions.js";
export type { RowChange } from "./modules/session/Sessions.js";
export { sessionToolsSchema, TOOLS_CHANGED_SOURCE_LABEL } from "./modules/session/tools.js";
export type { SessionTools, ToolsDiff } from "./modules/session/tools.js";

export { runOneShot } from "./modules/session/oneShot.js";
export type { OneShotRequest } from "./modules/session/oneShot.js";
export { MemoryBlobs } from "./store/MemoryBlobs.js";
export { FileBlobs } from "./store/FileBlobs.js";
export { HostError, internalError } from "./app/errors.js";
export type { HostErrorCategory } from "./app/errors.js";

export {
  BORROWED_CODES,
  BOUNDARY_CODES,
  HOST_ERROR_CODES,
  SECOND_CATEGORY_OF,
} from "./app/errors.js";
export type { BoundaryCode, HostErrorCode } from "./app/errors.js";

export {
  CONNECTION_LOST_CODE,
  ClientError,
  clientErrorOf,
  isClientError,
} from "./server-client/errors.js";
export { MemoryStore } from "./store/MemoryStore.js";
export { SqliteStore } from "./store/SqliteStore.js";

export { DATABASE_ARCHIVED_NOTICE_CODE, databaseArchivedNotice } from "./store/archived.js";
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
  SearchStore,
  SessionsStore,
  Store,
  WorkspacesStore,
} from "./store/Store.js";
export { acpRoutes } from "./plugins/acp/controller.js";
export { AcpServe, acpServe } from "./plugins/acp/AcpServe.js";
export type { AcpConnection, AcpStdio } from "./plugins/acp/AcpServe.js";
export { workspaceRowSchema } from "./modules/workspace/records.js";
export type { WorkspaceRow } from "./modules/workspace/records.js";
export type {
  Assembly,
  AssemblyRequest,
  AssemblyShape,
  Rejection,
} from "./modules/workspace/Assembly.js";
export { assemble } from "./modules/workspace/Assembly.js";
export type { Candidate, Candidates, Source } from "./modules/workspace/Sources.js";
export { Sources } from "./modules/workspace/Sources.js";
export { Workspace } from "./modules/workspace/Workspace.js";
export { Workspaces } from "./modules/workspace/Workspaces.js";
export { reloadWorkspace } from "./modules/workspace/reload.js";
export type {
  NotRefreshedWorkspace,
  ReloadCounts,
  ReloadedSource,
  ReloadStage,
  WorkspaceReloadDeps,
  WorkspaceReloadReport,
} from "./modules/workspace/reload.js";
export type { SessionUpdate, SessionUpdateFrame, StopReason } from "./modules/session/updates.js";
export {
  inboxEntrySchema,
  messageContentSchema,
  sessionUpdateFrameSchema,
  sessionUpdateSchema,
  stopReasonSchema,
  textBlockSchema,
} from "./modules/session/updates.js";
export { sessionWatch, sessionWatchFrameSchema } from "./modules/session/watch.js";
export type { SessionWatchFrame } from "./modules/session/watch.js";

export { pathsFor, resolveDataRoot } from "./app/paths.js";
export type { HostPaths } from "./app/paths.js";
export { clearVersionPin, readVersionPin, writeVersionPin } from "./plugins/upgrades/versionPin.js";
export type { VersionPin } from "./plugins/upgrades/versionPin.js";
