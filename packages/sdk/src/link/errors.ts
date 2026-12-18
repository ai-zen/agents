/**
 * 码表：跨线那些业务码叫什么、各自属于哪一类，以及边界上那两档不是谁 `throw` 出来的码。
 *
 * 这一处是**唯一**的声明（`TRD.md` 附录 B 开头那条分工）。三处各读它一份：
 * - 出网那一层（`server/trpc.ts` 的 `foldFailure` / `errorFormatter`）按分类翻译成 tRPC 的码；
 * - 消费侧（`server-client/errors.ts` 的 `clientErrorOf`）按这一份交出 `ClientError.code`；
 * - `shared/hostError.ts` 的 `HostError` 按 {@link HostErrorCode} 拦抛点：码表里没有的码在那一处编不过，
 *   而不是等到客户端拿到一个谁也不认识的分支键。
 *
 * 七个分类的类型**不在这里**：分类是 `shared/hostError.ts` 的 `HostErrorCategory`（一处声明），这一份
 * 只从它取值。两边各写一份的话，加第八档时只会红一半。
 *
 * 这里会出什么错：码写进来了而抛点改成了别的字面量（改码时只改了一边）—— 表里那一条从此谁也不产生，
 * 客户端按它分支的那一段永远进不去。`link/errors.test.ts` 就是盯这件事的：源码里每一处
 * `new HostError("分类", "码"` 都在表里、分类与表一致，表里也没有源码中一次都没用到的码。
 *
 * 另有一条事实要说清：**一个码只有一个分类，只有两处例外** —— `agent-missing` 与 `model-missing`
 * 在两件事上都用：「要改 / 要删的那条不在了」是 `not-found`，「解析这一段要的那条读不到」是
 * `invalid-params`（换一个 id 或换一条绑定就能继续，不是「这条路少了一段」）。两处今天都对，改任何一处
 * 都是改线上行为，所以第二档单列在 {@link SECOND_CATEGORY_OF}，而表里那一格写的是码名字本身那个意思。
 * 客户端因此不能只凭码判分类，它读那一帧上的 `hostCategory`（本来也该读它）。
 */
import type { HostErrorCategory } from "./hostError.js";

/**
 * 业务码 → 它所属的分类。出处是源码里每一处 `new HostError("分类", "码", 句子, 细节?)` 的第一个与
 * 第二个实参，全量扫出来的，不照文档抄（文档只记「什么时候是它」，第 3 列的行号会漂）。
 *
 * 按分类分组、组内按码排：读的时候问的是「这一类里有哪些码」，不是「这个码在哪一行」。
 * 一档一档的释义（`input-invalid` 什么时候抛、`model-not-completable` 为什么不在 `invalid-params`）
 * 在 `TRD.md` 附录 B 第二节；那一份是这份的文字版，改码时看这里。
 */
export const HOST_ERROR_CODES = {
  // ---- invalid-params：这一次请求本身不成立（值不对、引用指不到、形状不允许） ----
  "acp-connection-taken": "invalid-params",
  "agent-exists": "invalid-params",
  "agent-id-immutable": "invalid-params",
  "agent-id-invalid": "invalid-params",
  "agent-id-mismatch": "invalid-params",
  "agent-model-missing": "invalid-params",
  "agent-permission-ambiguous": "invalid-params",
  "agent-permission-names": "invalid-params",
  "agent-system-message-missing": "invalid-params",
  "agent-thresholds-inverted": "invalid-params",
  "agent-thresholds-missing": "invalid-params",
  "asset-count-exceeded": "invalid-params",
  "asset-too-large": "invalid-params",
  "config-unreadable": "invalid-params",
  "cwd-not-directory": "invalid-params",
  "default-agent-missing": "invalid-params",
  "default-image-model-missing": "invalid-params",
  "default-model-missing": "invalid-params",
  "endpoint-exists": "invalid-params",
  "endpoint-factory-managed": "invalid-params",
  "endpoint-id-immutable": "invalid-params",
  "endpoint-id-missing": "invalid-params",
  "endpoint-in-use": "invalid-params",
  "form-answer-invalid": "invalid-params",
  "idempotency-key-mismatch": "invalid-params",
  "image-model-endpoint-missing": "invalid-params",
  "image-model-exists": "invalid-params",
  "image-model-factory-managed": "invalid-params",
  "image-model-id-immutable": "invalid-params",
  "image-model-id-missing": "invalid-params",
  "mcp-config-unreadable": "invalid-params",
  "model-endpoint-missing": "invalid-params",
  "model-exists": "invalid-params",
  "model-family-unsupported": "invalid-params",
  "model-id-immutable": "invalid-params",
  "model-id-missing": "invalid-params",
  "model-on-catalog-endpoint": "invalid-params",
  "model-reasoning-level-unknown": "invalid-params",
  "model-reset-endpoint-mismatch": "invalid-params",
  /** 出厂插件不可停用（`TRD.md` §6.6）：那几颗是产品决定，`plugins.setEnabled` 拒改 */
  "plugin-not-toggleable": "invalid-params",
  "thinking-level-invalid": "invalid-params",
  "thinking-level-unavailable": "invalid-params",
  "version-invalid": "invalid-params",

  // ---- not-found：点名的那一样东西不存在 ----
  "acp-connection-missing": "not-found",
  /** 表里是「要改 / 要删的那条定义不在了」；模型解析那一级读不到定义时是 `invalid-params`（{@link SECOND_CATEGORY_OF}） */
  "agent-missing": "not-found",
  "agent-not-in-catalog": "not-found",
  "asset-bytes-missing": "not-found",
  "asset-missing": "not-found",
  "endpoint-missing": "not-found",
  "form-missing": "not-found",
  "image-model-missing": "not-found",
  "image-model-not-in-catalog": "not-found",
  "mcp-server-missing": "not-found",
  "message-missing": "not-found",
  /** 表里是「点名的模型没有那一条」；解析这一段要的那台模型读不到时是 `invalid-params`（{@link SECOND_CATEGORY_OF}） */
  "model-missing": "not-found",
  "model-not-in-catalog": "not-found",
  /** 这一层没有这个 `id` 的用户插件（`TRD.md` §6.6）：目录不在、或者目录名不是这一颗 */
  "plugin-missing": "not-found",
  "session-missing": "not-found",
  "version-not-available": "not-found",
  "workspace-cwd-missing": "not-found",
  "workspace-missing": "not-found",

  // ---- auth：连上来的那一条连接交的令牌不成立（七个分类里 `auth` 一直在，码是这一次才补的） ----
  /**
   * 令牌不对：带上来的那一串在凭证域里查不到（没带、空串、造不出来过、吊销了，四种处境同一个码）。
   * 客户端据此重新取一次令牌，不带 details —— 「为什么不对」在客户端那一侧没有可做的动作可分。
   */
  unauthorized: "auth",

  // ---- unsupported：这台宿主没有这一面，或者这一处不由宿主写 ----
  "acp-missing": "unsupported",
  "handoff-no-write-tool": "unsupported",
  "lifecycle-missing": "unsupported",
  "mcp-layer-not-writable": "unsupported",

  // ---- busy：那一段会话此刻改不了（正在跑，或者输入闸关着） ----
  busy: "busy",
  "handoff-busy": "busy",
  "handoff-in-progress": "busy",
  "handoff-output-paused": "busy",
  "input-paused": "busy",

  // ---- internal：宿主自己这一层跑的时候炸了（见下面 {@link BORROWED_CODES} 那一段） ----
  "model-not-completable": "internal",
  /** 借来的码：`internalError` 在没有别的来路时给的那一个（`shared/hostError.ts` 的 `internalError`） */
  internal: "internal",
  /** 借来的码：`AgentError.code` 那五个，`internalError` 原样沿用它当业务码 */
  "request-failed": "internal",
  "stream-failed": "internal",
  closed: "internal",
  input_paused: "internal",
  "asset-unsupported": "internal",
} as const satisfies Record<string, HostErrorCategory>;

/** 业务码：表上每一个键。`HostError` 的第二个参数收它（外加 {@link BoundaryCode}） */
export type HostErrorCode = keyof typeof HOST_ERROR_CODES;

/**
 * 两个码的第二个分类：它们在两件事上都用，而表里一格只能写一个（见文件头那段）。
 *
 * 表里那两格写的是码名字本身那个意思 ——「这条定义不在了」「这台模型没有那一条」，都是 `not-found`；
 * 这一份补的是另一处：模型解析那一级（`models/resolveModel.ts` 的 `resolveModel` / `at`）读不到时抛的
 * 是 `invalid-params`，因为那时这一次请求本身不成立（换一个 `modelId` 或换一个绑了模型的 `agentId`
 * 就能继续），而不是「这一段路少了一样东西」。两处分类不同、而码相同是今天的事实，不是笔误：
 * `session/Sessions.ts` 的 `unresolvedModel()` 就是靠这两个码（不分分类）认出「模型没解析出来」的。
 *
 * 这一格只给读者与守卫用（`errors.test.ts` 按它校源码里那两处的分类）；出网与消费两侧都不查它 ——
 * 线上那一帧自己带着 `hostCategory`，谁也不必由码反推分类。
 */
export const SECOND_CATEGORY_OF = {
  "agent-missing": "invalid-params",
  "model-missing": "invalid-params",
} as const satisfies Partial<Record<HostErrorCode, HostErrorCategory>>;

/**
 * 这些码不是本仓哪一处 `throw` 出来的，是 `internalError(cause)` 折出来的：它交回的分类恒为
 * `internal`，业务码沿用 `AgentError.code`（内核那五个），来路不是 `AgentError` 时是字符串 `internal`。
 * 码比分类细 —— 日志据此还认得出是哪一面出的错。
 *
 * 单列一份的理由与 {@link BOUNDARY_CODES} 那条不同：这几个码说的其实是别的分类里的事
 * （`input_paused` 与 `busy` 那一档的 `input-paused` 是同一个意思），但**今天过线的分类只能是
 * `internal`** —— `internalError` 写死了那一格。表里记的因此是线上的事实，不是这几个码的意思。
 * 要它们落成各自那一档，得先改 `internalError` 的分类，那是改线上行为，不在这份码表里做主。
 *
 * 这一格还有第二个用处：`errors.test.ts` 的第三条（表里不许有源码中没出现的码）要把这几个码排除掉，
 * 它们没有字面量抛点可扫。写成表上的键而不是用例里的一串字符串，是为了这一份仍然只有一处声明。
 *
 * 这里会出什么错：`AgentErrorCode` 多一个码时这一份不会自动跟上 —— 拦它的是 `internalError` 那一行
 * （`new HostError("internal", code, …)` 的 `code` 收的是 {@link HostErrorCode}），所以那一个码会当场
 * 编不过，而不是悄悄漏出网。
 */
export const BORROWED_CODES = [
  "internal",
  "request-failed",
  "stream-failed",
  "closed",
  "input_paused",
  "asset-unsupported",
] as const satisfies readonly HostErrorCode[];

/**
 * 边界上那两档：不是哪一处 `throw` 出来的，是 tRPC 在边界上自己报的码，由出网那一层的
 * `foldFailure` 认出来折成它们（`server/trpc.ts` 的 `foldFailure`）：点名了一条不存在的过程是
 * `NOT_FOUND` → `procedure-missing`，入参过不了表上那份 schema 是 `BAD_REQUEST` → `input-invalid`。
 *
 * 与 {@link HOST_ERROR_CODES} 分开写，不是因为客户端要分两条路（它们与业务码共用同一帧、同一个
 * `code` 那一格），而是因为来路不同：业务码每一条都由某处实现说了算，而这两条由协议层说了算 ——
 * 没有哪个实现「抛」出 `procedure-missing`。混进业务码那张表，读的人会去找一个不存在的抛点，
 * 「表里每一条都有抛点」这条判据也就跟着假了。
 *
 * `input-invalid` 是这两档里唯一一个**两边都用**的：过程自己判出「交上来的值不能用、而没有更细的码
 * 可用」时也抛它（`session/procedures.ts` 那几处），分类相同（`invalid-params`），所以只写在这里一份
 * 就够 —— 它在线上与 `HostError("invalid-params", "input-invalid", …)` 是同一格。
 */
export const BOUNDARY_CODES = {
  "procedure-missing": "not-found",
  "input-invalid": "invalid-params",
} as const satisfies Record<string, HostErrorCategory>;

/** 边界码：只有这两个 */
export type BoundaryCode = keyof typeof BOUNDARY_CODES;
