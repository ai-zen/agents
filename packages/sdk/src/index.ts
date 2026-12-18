/** SDK 的公开出口：根、域、存储契约、登记表、过程表与它们的行形状。 */
export { Assets, assetIdsOf } from "./modules/asset/Assets.js";
export type { AssetDeps, NewAsset } from "./modules/asset/Assets.js";
export { assetRowSchema } from "./modules/asset/records.js";
export type { AssetRow } from "./modules/asset/records.js";
export type { AppDeps, Paths } from "./app/App.js";
export { App } from "./app/App.js";
/**
 * 根上那几格可替换后端（`TRD.md §3.2`）的形状与默认实现。默认实现是给装配方用的：
 * `packages/host` 的 `assemble` 把产品那一份显式交一遍，用例与自验脚本交自己那一份。
 */
export { coreIds, globalFetch, stderrLog, systemClock } from "./app/ports.js";
export type { Clock, Fetch, Ids, Log } from "./app/ports.js";
/**
 * 监听那一格（`TRD.md §3.2`）：形状在 `app/serve.ts`，默认实现是 `ws` 那一台（`server/ws.ts`）。
 * 装配方交的是实现，不是形状 —— `packages/host` 的 `assemble` 交 `wsServe()`。
 */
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
/**
 * 模型那一域（`TRD.md` §18.6）：端点 / 文本模型 / 图片模型三组实体在库里，出厂那几条在代码里，
 * 列表读口把两份合成一份；过程是 `models.*` 那一组。
 */
export { modelsHandlers, modelsProcedures } from "./modules/models/procedures.js";
export {
  listEndpoints,
  listImageModels,
  listModels,
  mergedEndpoints,
  mergedImageModels,
  mergedModels,
} from "./modules/models/catalog.js";
export type { EndpointRow, ImageModelRow, ModelRow } from "./modules/models/records.js";
/**
 * 设置那一域（`TRD.md` §18）：那一份设置对象、它的登记与两条过程。`Settings` 是根上 `app.settings`
 * 那一格；`SettingEntry` 是模块在 `install` 里登记自己那一格时给的五样；`SettingsScope` 是某个项目
 * 那一层的合成（项目 → 数据根 → 默认），`SettingsView` 是两者共用的读口。
 */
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
export { settingsHandlers, settingsProcedures } from "./modules/settings/procedures.js";
/**
 * 出厂清单的**默认实现**（`TRD.md §12`）：只给装配方用 —— `packages/host` 的 `assemble` 把它交给
 * `new App({ seed })`；用例与脚本各自写自己最小的一份（于是它们不依赖产品这几百行）。
 *
 * 业务代码一个字节都不引用它（`config/`、`definition/` 只从 `app.seed` 取注入的那一份）：换一套出厂
 * 清单就是交别的一份，这一块一行不用动。交出来的是深拷贝 —— 同一进程里两个 `App` 各改各的。
 */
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
/**
 * 交接那一趟的门（门 + 结果两件事 + 四格结局）：`arm` / `disarm` 用同一实例 + 开关，不给插件数组添
 * 第二份（关闸不在这里，归 `Document.runDocument`）。
 */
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
export { handoffHandlers, handoffProcedures } from "./plugins/handoff/procedures.js";
/**
 * 换手那一档（`kind: "swap"`）落库那一段：存档行、改挂、新记忆、那一批示人的两件事。
 * 换记忆只有这一个出口 —— 别处再写一遍 `messages.splice` / `reassign`，两处的次序迟早会不一样。
 */
export {
  breakpointMessage,
  buildArchiveRow,
  commitSwap,
  createResumeInstruction,
  HANDOFF_RESUME_SOURCE_LABEL,
  rollbackSwap,
  traceBeforeSwap,
} from "./plugins/handoff/Swap.js";
export type { SwapDeps, SwapInput, SwapOutcome, SwapRollback, SwapTrace } from "./plugins/handoff/Swap.js";
export { modelById } from "./modules/models/resolveModel.js";
export { hardLineOf } from "./plugins/guard/hardLine.js";
/**
 * 文案域（`TRD.md` §3.1 的域表）：根上那一格是 `app.translator.t(中文, params?)`，实现是
 * `app/i18n/Translations.ts`（`Translations.t` 每次现读配置，谁都不许包成快照）。
 *
 * 下面那两个函数是这一域的**默认实现**（`TRD.md` §12 那一档）：不接根的地方（装配方、脚本、用例）
 * 与要自己造一个翻译口的宿主用它。`t()` 在产生文案的那一处包一次，之后一路是 `string`。
 */
export { Translations } from "./modules/translator/Translations.js";
export type { TranslationsDeps } from "./modules/translator/Translations.js";
export { configTranslator, createTranslator, languageOf } from "./modules/translator/index.js";
export type { Language, Translator } from "./modules/translator/index.js";

export { thresholdsOf } from "./plugins/handoff/thresholds.js";
export type { ThresholdTarget, ThresholdsDeps } from "./plugins/handoff/thresholds.js";
export { DENY_ALL, dimensionSchema, verdictOf } from "./modules/definition/Permissions.js";
export type { Dimension, PermissionNames, Permissions } from "./modules/definition/Permissions.js";
export { Credentials } from "./modules/credential/Credentials.js";
/**
 * 本机实例那一串凭证的交付（写进数据根下的 `run/`）与它的读数：起服务的那一侧（`packages/host/src/cli.ts`
 * 的 `serve`）写它、本机客户端读它 —— 「本机实例交付、对外实例不写」这条业务在这一层，命令行只决定
 * 该不该调；拿它去连的那一侧走 `server-client` 那一格（`hostLink.ts`），不自己拼一次。
 */
export { ensureLocalToken, localToken } from "./modules/credential/local.js";
export type { CredentialRow } from "./modules/credential/records.js";
export { Modules } from "./app/Modules.js";
export { builtinTools } from "./plugins/builtin-tools/index.js";
export { asyncTasks } from "./plugins/async-tasks/index.js";
/**
 * 刷新的时机（`ACCEPTANCE.md` 5.19 的三档）：这一颗只决定「什么时候叫一次 `reloadWorkspace`」，
 * 读盘与重装活着的会话都在 `workspace/reload.ts` 那一处（`TRD.md` §5.4 把这两件事分开）。
 */
export { AUTO_REFRESH_TIERS, autoRefresh } from "./plugins/auto-refresh/index.js";
export type { AutoRefreshTier } from "./plugins/auto-refresh/index.js";
export { handoff } from "./plugins/handoff/index.js";
export { guard } from "./plugins/guard/index.js";
/**
 * 防护那一模块的过程表与它的实现（那 1 条：设置防护线与两条阈值）。
 *
 * 客户端那一侧要把它交给 `connectHostApi` 的第三格才能按表派生调用口（`TRD.md` §10：核心表之外的名字按模块登记）
 * —— 不转出去的话，那一颗装了也调不到：不装是「宿主上没有这一组路由」，装了却调不到是另一件事。
 */
export { guardHandlers, guardProcedures } from "./plugins/guard/procedures.js";
/**
 * tRPC/ws 出口那一颗插件（`TRD.md` §9 的 `trpc` 那一行）：`app.trpc` 与这一条 ws 服务一起装、一起消失。
 *
 * 它是工厂：监听地址、端口、中转那三格是命令行旗标的解析结果，`requestShutdown` 是只有这一个进程拿得
 * 出来的能力，四样都只能由启动这台 App 的那一侧交进来。
 */
export { LOOPBACK_ADDRESS, trpcServe } from "./plugins/trpc/index.js";
export type { RelayDial, TrpcServeOptions } from "./plugins/trpc/index.js";
export { TrpcServe } from "./plugins/trpc/TrpcServe.js";
export { crash } from "./plugins/crash/index.js";
/**
 * 升级那一颗（`TRD.md` §9 的 `upgrades` 那一行）：`app.upgrades` 与 `host.upgrade` 一起装、一起消失。
 *
 * 它是**工厂**、不是现成的常量，与别的那几颗不同：它要宿主交一样东西 —— 退出能力（模块只说「请以 75
 * 退」，`process.exit` 只有宿主做得到）。装它的那一处是宿主的装配（`packages/host/src/index.ts` 的
 * `assemble`，它手上才有那个进程）。
 */
export { upgrades } from "./plugins/upgrades/index.js";
export type { UpgradesOptions } from "./plugins/upgrades/index.js";
export { Upgrades } from "./plugins/upgrades/Upgrades.js";
export type { UpgradesDeps } from "./plugins/upgrades/Upgrades.js";
export { upgradesHandlers, upgradesProcedures } from "./plugins/upgrades/procedures.js";
export { unknownToolHint } from "./plugins/unknown-tool-hint/index.js";
/**
 * 扫盘闸：`exec` / `async_exec` / `spawn` 那条命令扫全盘、或者递归扫描没排除 `node_modules` 就拒
 * （判据一处：`plugins/scan-guard/verdict.ts` 的 `scanVerdictOf`）。
 */
export { ALLOW_NODE_MODULES, scanGuard, scanVerdictOf } from "./plugins/scan-guard/index.js";
export type { ScanVerdict } from "./plugins/scan-guard/index.js";
export { userTools } from "./plugins/user-tools/index.js";
export { skills } from "./plugins/skills/index.js";
export { mcp } from "./plugins/mcp/index.js";
/** MCP 那一模块的过程表（`config.mcp.*` 那 3 条）与它的实现；转出的理由与 `guardProcedures` 那一格同一句 */
export { mcpHandlers, mcpProcedures } from "./plugins/mcp/procedures.js";
export { MCP_MODULE, Mcp } from "./plugins/mcp/Mcp.js";
export type { McpDeps } from "./plugins/mcp/Mcp.js";
export { peerSessions } from "./plugins/peer-sessions/index.js";
export type { Plugin } from "./app/Plugin.js";
export { Rows, foldRowCells } from "./app/Rows.js";
export type { RowCells, RowEntity } from "./app/Rows.js";
export type { Middleware, StageContext, StageName } from "./app/Pipelines.js";
export { Pipelines } from "./app/Pipelines.js";
// 登记进 `Routes` 的那种表只有一处定义（下面 `link/Procedures.js` 那一组里的 `ProcedureTable`），
// 这里不再另起一个名字
export { Routes } from "./app/Routes.js";
export { coreHandlers, coreProcedures } from "./link/coreProcedures.js";
export type { CoreProcedureName, CoreProcedures } from "./link/coreProcedures.js";
export { procedure } from "./link/Procedures.js";
export type {
  CallerOf,
  CallersOf,
  HandlerContext,
  HandlersOf,
  InputOf,
  MisusedVerb,
  OutputOf,
  Procedure,
  ProcedureTable,
  StreamHand,
  Subscribed,
  UnaryHand,
} from "./link/Procedures.js";
/**
 * 客户端那一侧的调用口（`TRD.md` §10）：过程表折成「按名字索引、按 `kind` 分档」的调用表，
 * 入参与出参在客户端这一侧按表上那两份 schema 各验一次。这一层只认 `HostTransport`，
 * ws / 发现文件 / 拉起 / 重连是 `server-client/` 的其余几处（`connectHostApi` 站在这一层上）。
 */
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
/**
 * 这一版认哪几个族名（错句里的那一串也是它）：给要拼「写了一个不存在的族名」那句话的调用方 ——
 * 客户端那一侧只能列出厂清单里出现过的那几个，列不全。
 */
export { familyNames } from "./modules/models/registry.js";
export { sessionHandlers, sessionProcedures } from "./modules/session/procedures.js";
export { searchHandlers, searchProcedures } from "./modules/search/procedures.js";
/**
 * 搜索域（`TRD.md` §3.1 的域表）：`app.search.messages` / `app.search.sessions` 的那份实现。
 * 两条过程只是它的线上皮，放出来是给「不起宿主、直接搜库」的地方（自验脚本、将来的 MCP 工具）与要
 * 看这一域形状的人用的。
 */
export { Search } from "./modules/search/Search.js";
export type { MessageSearchOptions, SearchDeps, SessionSearchOptions } from "./modules/search/Search.js";
export { searchHitSchema } from "./modules/search/records.js";
export type { MessageSearchScope, SearchHit } from "./modules/search/records.js";
export { Notices } from "./modules/notice/Notices.js";
export type { NewNotice, NoticeDeps } from "./modules/notice/Notices.js";
/**
 * 表单域：挂在一段会话上的那几张等人填的表（只活在内存里）。
 * 两条过程并进 `coreProcedures` 之后，这里放出来是给「不起宿主、直接调这一条」的地方
 * （自验脚本）与要读这张表的宿主用的。
 */
export { Forms } from "./modules/form/registry.js";
export type { AskedForm, FormDeps } from "./modules/form/registry.js";
export { formHandlers, formProcedures } from "./modules/form/procedures.js";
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
export { noticeProcedures, noticeHandlers } from "./modules/notice/procedures.js";
export { noticeRowSchema } from "./modules/notice/records.js";
export type { NoticeLevel, NoticeRow } from "./modules/notice/records.js";
export { lastPromptTokens } from "./modules/session/usage.js";
export { EXCERPT_CHARS, lastAssistantAnswer, lastAssistantExcerpt } from "./modules/session/excerpt.js";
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
export { sessionNameSourceSchema, sessionRowSchema, sessionViewSchema } from "./modules/session/records.js";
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
/**
 * 一次性会话那一条过程与它的实现（`runtime.agent.runOnce`）：表已经并进 `coreProcedures`，这里放出
 * 来是给「不起宿主、直接调这一条」的地方（自验脚本、将来的纯 stdio 入口）用的。
 */
export { oneShotHandlers, oneShotProcedures, runOneShot } from "./modules/session/oneShot.js";
export type { OneShotRequest } from "./modules/session/oneShot.js";
export { MemoryBlobs } from "./store/MemoryBlobs.js";
export { FileBlobs } from "./store/FileBlobs.js";
export { borrowedSchema } from "./link/Procedures.js";
export { HostError, internalError } from "./link/hostError.js";
export type { HostErrorCategory } from "./link/hostError.js";
/**
 * 码表：业务码与它的分类、边界上那两档（`link/errors.ts`，那一处是唯一声明）。
 * 放出来是给两边的读者用的 —— 写客户端的人要判「这个码是不是我认得的那一个」、写实现的人要查
 * 「这件事该用哪一档」，两边都该看同一份。分类的类型仍只有 `shared/hostError.ts` 一处。
 */
export {
  BORROWED_CODES,
  BOUNDARY_CODES,
  HOST_ERROR_CODES,
  SECOND_CATEGORY_OF,
} from "./link/errors.js";
export type { BoundaryCode, HostErrorCode } from "./link/errors.js";
/**
 * 客户端这一侧的失败（`TRD.md` 附录五）：宿主那一帧、连接断开、裸错误都折成一个 `ClientError`。
 *
 * 只放**类型与错误**，不放传输：这一份的依赖链（`server-client/errors.ts` → `failures.ts`）一格 `ws`
 * 都没有，包根因此还是那个「不起连接也引得起」的包。`connectHostApi` 与 `connectHost` 在
 * `@ai-zen/agents-sdk/server-client` 那一条子路径上（见 `server-client/index.ts`）。
 */
export {
  CONNECTION_LOST_CODE,
  ClientError,
  clientErrorOf,
  isClientError,
} from "./server-client/errors.js";
export { MemoryStore } from "./store/MemoryStore.js";
export { SqliteStore } from "./store/SqliteStore.js";
/** 「旧格式的库被留档了」这条事实与它折成的那条通知（根在起来那一刻推它） */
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
export { workspaceHandlers, workspaceProcedures } from "./modules/workspace/procedures.js";
export { workspaceRowSchema } from "./modules/workspace/records.js";
export type { WorkspaceRow } from "./modules/workspace/records.js";
export type { Assembly, AssemblyRequest, AssemblyShape, Rejection } from "./modules/workspace/Assembly.js";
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
