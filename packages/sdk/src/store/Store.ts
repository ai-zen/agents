/**
 * 存储契约：八个问题组（外加端点 / 文本模型 / 图片模型那三组实体）加一个事务口与一个关闭口，
 * 另加按内容寻址的字节通道。
 *
 * 那三组实体里**只放用户自建的那几条**（与用户改过出厂那一条之后落的覆盖行）：出厂那几条住在代码里
 * （`TRD.md` §18.6 那一份清单），列表读口把两份合成一份 —— 库里一行都没有的那几条照样列得出来。
 */
import type { AgentNS } from "@ai-zen/agents-core";

import type { AssetRow } from "../asset/records.js";
import type { CredentialRow } from "../credential/records.js";
import type { NoticeRow } from "../notice/records.js";
import type { EndpointRow, ImageModelRow, ModelRow } from "../models/records.js";
import type { MessageSearchScope, SearchHit } from "../search/records.js";
import type { SessionRow } from "../session/records.js";
import type { SessionTools } from "../session/tools.js";
import type { WorkspaceRow } from "../workspace/records.js";

import type { ArchivedDatabase } from "./archived.js";

/** 项目行那一组：一个目录只有一份 */
export interface WorkspacesStore {
  get(id: string): WorkspaceRow | undefined;
  /** 同一个 cwd 已经有了就是同一份，调用方先 byCwd 再建 */
  byCwd(cwd: string): WorkspaceRow | undefined;
  put(row: WorkspaceRow): void;
  /** 后建的排在前面 */
  list(): WorkspaceRow[];
  delete(id: string): void;
}

/** 会话行那一组 */
export interface SessionsStore {
  get(id: string): SessionRow | undefined;
  put(row: SessionRow): void;
  /** 全部项目的会话；置顶优先，再按 updatedAt 倒序 */
  list(): SessionRow[];
  /** 置顶优先，再按 updatedAt 倒序 */
  listByWorkspace(workspaceId: string): SessionRow[];
  delete(id: string): void;
}

/**
 * 一行消息：内核那条消息，加上投递那一次带进来的幂等键。
 * 键跟着这条消息一起活着：它在，同一个键重投就不该多出第二条。
 * 这里会出什么错：把键另存一处（一个不随消息删的索引、一张永不清理的表），消息删了而键留着，
 * 重投会拿到一个已经不存在的 messageId，客户端就此以为那一句还在。
 */
export interface MessageRow extends AgentNS.Message {
  readonly key?: string;
}

/**
 * 队列里的一条待取件：还没被取走的那一句话。
 * 它在这一行就是队列的账：取件那一刻这一行删掉，队列里不再有它。
 * `content` 是投递那一刻的原样正文：那行来源注释是落地成消息时才加的，这一行不存它。
 */
/**
 * 排队那一行的两格，从内核的投递形状派生：
 * - 优先级：急档能在两次请求之间被取走，缓档等手上这一批跑完；
 * - 来源：用户本人、另一段会话寄来的、宿主自己注入的。
 * 不在这里另写一份联合：内核加了第四个来源，这里跟着就有。
 */
export type InboxPriority = AgentNS.InboxEntryWithContent["priority"];
export type InboxSource = AgentNS.MessageSource;

export interface InboxEntry {
  /** 就是那条用户消息的 id：库里这一行的键，取件时按它删 */
  readonly id: string;
  /**
   * 投递那一刻的正文**原样**（一句话，或者一组文字与素材混排的段）。
   *
   * 这里收的是内核那一格的全形，不是「本机块数组」：这一行接下来要原样交回线上（排队条目的
   * `content`，客户端拿它做预览、也可能原样拿回输入框），先过一遍 `blocksOf` 的话，出网形状那几段
   * 会静默消失。存进去的就是一份 JSON，形状由写它的那一拍保证。
   */
  readonly content: AgentNS.MessageContent;
  readonly createdAt: number;
  /** 急档还是缓档：重启之后按原档装回去，缓档不会因为重起一次就成了急档 */
  readonly priority: InboxPriority;
  readonly source?: InboxSource;
  /** 投递那一次带的幂等键。这一行活不过取件，所以认得这把键的不在这里 */
  readonly key?: string;
}

/**
 * 一段会话那一格冻结的工具定义（`session/tools.ts` 的 `SessionTools`：`sent` 冻结份 / `told` 已告知份）。
 *
 * **不进会话行**（那一组只有会话行自己的几格）：会话行的 `ext` 与顶格都过线上 —— `session.list` /
 * `session.open` 拿到的是整份行（`sessionViewOf` 套的是 `sessionRowSchema.extend(...)`），而这两份
 * 合起来约 18 KB，塞进那一格就是每列一次会话就多背 N 份。它只有会话域自己读（唤醒与重装各一次）。
 *
 * 跟会话走：会话删了它就跟着没（`Sessions.delete` 与其它本子同一个块里删），因为它是那一段的事实，
 * 不是库的全局名单。
 */
export interface SessionToolsStore {
  /** 这一段那一格；没有就是 `undefined`（新会话、或这一格引入之前建的老会话） */
  get(sessionId: string): SessionTools | undefined;
  /** 整份换：两份一起写（`sent` 定下之后不变，`told` 跟着差额前移） */
  put(sessionId: string, tools: SessionTools): void;
  delete(sessionId: string): void;
}

/**
 * 消息那一组（`store.sessionMessages`；库里那张表叫 `session_messages`）。
 */
export interface SessionMessagesStore {
  /** 同一个 id 会反复写：流式那条边生成边落库，每次整条覆盖 */
  upsert(sessionId: string, message: MessageRow): void;
  get(id: string): MessageRow | undefined;
  /** after 那条认不出来时退回整段历史 */
  listBySession(sessionId: string, options?: { after?: string }): MessageRow[];
  /**
   * 把这一段名下的消息改挂到另一段名下（默认是**全部**），交回搬过去的条数。
   *
   * 旧版换手就靠这一句（`reference/agents/packages/host/src/modules/session/memory.ts:56-60` 的
   * `UPDATE messages SET sessionId = ?`；本仓那张表叫 `session_messages`）：**改挂，不是复制**。
   * `session_messages.id` 是全表主键（同一个 id 在全库只有一行），复制会撞主键；而换一批新 id 更坏 ——
   * 客户端手里的 `messageId`、那把幂等键、`session.rewind(messageId)` 的入参全都失配，重投一次就多出
   * 一条同一句话的消息。
   * 搬的只是归属：`seq` 与载荷（`createdAt` 在里面）一个字不动，那一段的先后在存档名下原样成立。
   *
   * 调用方只有换手那一档（`handoff/Swap.ts`）：旧记忆成为另一段存档会话，原会话腾空之后才好写
   * 新记忆。这一个方法必须在「存档行插好之后、新记忆写回之前」调 —— 改挂之后那几行指着
   * `archived.id`，那一行不在时它们就是查不到归属的孤儿（旧版 `messages` 指向 `sessions` 的外键
   * 在同一处把这一批直接拒掉）。
   *
   * `keep` 那几格（按 id）留在原会话里：那几行不属于要被换掉的旧记忆。今天只有一种行这么留下 ——
   * 头部那几条提示词（那一段历史开头那几格，建会话那一刻就落库了）—— 它们源着原会话，而接管的那一代
   * 还要它们。不传 `keep` 就是全部搬走。
   *
   * 这里会出什么错：顺手把 `seq` 重排一遍（存档那段的话换了先后），或者顺手把 `updatedAt` 刷成
   * 此刻（那一份记忆于是说着它发生在另一个时刻）。
   */
  reassign(
    fromSessionId: string,
    toSessionId: string,
    options?: { readonly keep?: readonly string[] },
  ): number;
  /** 这一段会话里带着这把幂等键的那一条；没有就是 undefined */
  byKey(sessionId: string, key: string): MessageRow | undefined;
  /**
   * 按消息 id 删一行，交回「真删掉了一行没有」。删的是一条、不是一段：记忆里被删掉的那一条
   * （内核 `message-removed`）在库里只有这一行要消失，它后面的话还都在。
   * 键是全表主键（`session_messages.id`）：同一个 id 在全库只有一行，所以这一处不必带 `sessionId` ——
   * 调用方是拿「这一段历史里确实有它」当门槛进来的（`Session.attach()` 那一处先查这一段的历史），
   * 带一个不参与匹配的参数反而会让人以为「同 id 两段各有一行」。
   * 这里会出什么错：把这一条当成「从这条往后全删」，一条消息没了，它后面的话也跟着从库里
   * 消失——下一轮请求会把一段已经作废的对话接下去答。
   */
  delete(id: string): boolean;
  deleteBySession(sessionId: string): void;
}

/** 还没被取走的那几条话：进程重启之后它们还在等（`store.sessionInbox`；库里那张表叫 `session_inbox`） */
export interface SessionInboxStore {
  insert(sessionId: string, entry: InboxEntry): void;
  listBySession(sessionId: string): InboxEntry[];
  delete(id: string): void;
  /** 清掉这一段里排着的全部，交回条数：清完客户端要说「已清空 N 条」 */
  clear(sessionId: string): number;
}

/**
 * 通知行那一组。
 * 全局的那几条（没有 `sessionId`）与某一段的通知在同一张表里：`list` 全都给，`listBySession`
 * 只给那一段自己的 —— 全局通知不属于任何一段，按会话清的时候不该被连坐。
 */
export interface NoticesStore {
  put(row: NoticeRow): void;
  /** 这一条；id 认不出来就是 `undefined`（「那条已经不在了」与「删掉了」由调用方分开说） */
  get(id: string): NoticeRow | undefined;
  /** 全部，后落的排在前面 */
  list(): NoticeRow[];
  /** 这一段自己的那几条；全局的不在里面 */
  listBySession(sessionId: string): NoticeRow[];
  /** 删一条。id 认不出来时什么都不做 —— 那条本来就不在，没有什么可删 */
  delete(id: string): void;
  clear(): void;
  clearBySession(sessionId: string): void;
}

/**
 * 端点那一组（`TRD.md` §18.6）：id 唯一，`list()` 按写入的先后（列表读口把出厂那几条摆在它们前头，
 * 用户自建的跟在后头）。
 */
export interface EndpointsStore {
  get(id: string): EndpointRow | undefined;
  put(row: EndpointRow): void;
  list(): EndpointRow[];
  /** 真删掉了那一行没有 */
  delete(id: string): boolean;
}

/** 文本模型那一组：与端点同一套形状（id 唯一、按写入的先后列） */
export interface ModelsStore {
  get(id: string): ModelRow | undefined;
  put(row: ModelRow): void;
  list(): ModelRow[];
  delete(id: string): boolean;
}

/** 图片模型那一组：同上 */
export interface ImageModelsStore {
  get(id: string): ImageModelRow | undefined;
  put(row: ImageModelRow): void;
  list(): ImageModelRow[];
  delete(id: string): boolean;
}

/**
 * 素材行那一组，另加两格「素材与端点的关联」。
 * 关联不另开一组：唯一键是 `(assetId, endpointId)`，它答的问题是「这份素材在这台端点上叫什么」，
 * 与素材行本身是同一件事的两面。
 * 这里会出什么错：把关联表做成素材行上的一格对象 —— 一台宿主连着几个端点时，每次写都会把别人
 * 刚记下的那一格覆盖掉。
 */
export interface AssetsStore {
  get(id: string): AssetRow | undefined;
  put(row: AssetRow): void;
  delete(id: string): void;
  list(): AssetRow[];
  /** 这一对已经有结论就换掉它，同一对只留一行 */
  putFile(assetId: string, endpointId: string, fileId: string): void;
  fileIdOf(assetId: string, endpointId: string): string | undefined;
}

/**
 * 令牌行那一组。这一组答的问题只有一条：这一串还认不认。
 *
 * 明文不进这一组 —— 收进来的行本来就没有明文那一格（`digest` 是它的 SHA-256），`byDigest` 收的也是
 * 摘要。存储于是连「明文有没有可能写到盘上」这件事都不必判。
 * 这里会出什么错：为了「认得出是哪一串」在行上补一格明文前缀 —— 那一格落盘之后，库文件就是一份
 * 能直接拿去连的凭证清单。
 */
export interface CredentialsStore {
  put(row: CredentialRow): void;
  /** 这一行；id 认不出来就是 `undefined`（「这一条不存在」由调用点说） */
  get(id: string): CredentialRow | undefined;
  /** 摘要认出来的那一行；没有这一格就是没有这一串 */
  byDigest(digest: string): CredentialRow | undefined;
  /** 全部，后造的排在前面 */
  list(): CredentialRow[];
}

/**
 * 搜索那一组：一条答「正文里有这个词的消息」，一条答「名字里有这个词的会话」。
 *
 * 两条都只认**已经落库的行**：还压在活物身上、没落库的那几条不在结果里 —— 内存那一份没有活物这
 * 一层，这个边界因此只能由存储契约自己划，不能一边扫库一边补一遍内存。
 *
 * 命中项的 `message` 是那一条消息本体（整条载荷原样读回），不是它的第二份摘要：客户端拿它定位到
 * 那条消息、按它的角色画一行。
 * 这里会出什么错：交回一条按 `searchText` 拼出来的假消息，界面上的正文与历史里那一条就对不上了。
 */
export interface SearchStore {
  /**
   * 命中消息，`createdAt` 倒序、同一毫秒按会话内的先后倒序，取到 `limit` 条为止。
   * `scope` 是 `undefined` 就是全库。
   *
   * `hidden` 的消息（注入的 cwd、交接断点那一句）不进结果：模型得看、但从不给人看，出现在搜索
   * 结果里就是一段用户从没见过的正文。
   */
  messages(keyword: string, scope: MessageSearchScope, limit: number): SearchHit[];
  /**
   * 命中会话，置顶优先、再按 `createdAt` 倒序，取到 `limit` 条为止。
   * `workspaceId` 给了就只搜那一个项目下的会话。
   */
  sessions(keyword: string, workspaceId: string | undefined, limit: number): SessionRow[];
}

/**
 * 存储契约：八个问题组加一个事务口与一个关闭口。
 * 三个实现（内存 / sqlite / 文件）的物理形状各不相同，一个都不许漏到调用方。
 */
export interface Store {
  readonly workspaces: WorkspacesStore;
  readonly sessions: SessionsStore;
  /** 一段会话要装载的三块之一（另两块 `sessionInbox` / `sessionMessages`）：表 `session_tools`，组名与表名同源 */
  readonly sessionTools: SessionToolsStore;
  /** 一段会话要装载的三块之一（另两块 `sessionTools` / `sessionInbox`）：表 `session_messages`，组名与表名同源 */
  readonly sessionMessages: SessionMessagesStore;
  /** 一段会话要装载的三块之一（另两块 `sessionTools` / `sessionMessages`）：表 `session_inbox`，组名与表名同源 */
  readonly sessionInbox: SessionInboxStore;
  readonly notices: NoticesStore;
  readonly assets: AssetsStore;
  readonly credentials: CredentialsStore;
  readonly search: SearchStore;
  /** 端点 / 文本模型 / 图片模型那三份实体（只放用户自建的与覆盖出厂那一条的行） */
  readonly endpoints: EndpointsStore;
  readonly models: ModelsStore;
  readonly imageModels: ImageModelsStore;
  /**
   * 打开这份库的时候，旧格式的那一份被改名留档了没有。没发生过就是 `undefined`。
   *
   * 它是**打开那一刻的事实**，不是方法：问一次只该有一个答案，问两次也不该多出一份残骸。
   * 内存实现没有版本这一说，恒为 `undefined`。
   * 这里会出什么错：把留档做成「什么时候查就什么时候改名」，每查一次就多一份残骸，而第一份
   * （真正装着用户历史的那一份）反而被后来的顶替掉。
   */
  readonly archivedDatabase: ArchivedDatabase | undefined;
  batch<T>(work: () => T): T;
  close(): void;
}

/**
 * 按内容寻址的字节通道：一份字节一份文件，键由业务算（内容摘要），存储不猜。
 */
export interface Blobs {
  has(id: string): boolean;
  get(id: string): Uint8Array | undefined;
  put(id: string, bytes: Uint8Array): void;
  /**
   * 这一份字节落在磁盘上的哪个路径。
   * 这里会出什么错：内存实现答不出，恒为 undefined；「字节就在本地」那几处判据靠的正是这个差别。
   */
  pathOf(id: string): string | undefined;
  delete(id: string): void;
}
