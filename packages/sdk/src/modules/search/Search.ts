/**
 * 搜索域（`TRD.md` §3.1 的域表）：两条读 —— 按正文搜消息、按名字搜会话。
 *
 * 它今天只答两个问题，所以这两条就是这一域的全部：两条过程（`search.messages` / `search.sessions`）
 * 的正文搬到这里，过程那一侧（`search/procedures.ts`）只剩形状（入参出参的 schema）与过线的那一次
 * 折叠。
 *
 * 为什么过程里那一层映射（`app.rows.claims("session")` + `sessionWireRowOf`）不跟着进来：这一格只认
 * `store` 这一组（`SearchDeps`），而「哪些格被模块认领了」是根上另一格（`app.rows`）的事。把 `rows`
 * 也挑进来，这一域就同时懂存储与过线；留在过程那一侧，这一域答的是「存储交回什么」。
 *
 * 这里会出什么错：把空关键词的判据留在过程里。两条过程各写一遍「空串不查」的那一天，`app.search.*`
 * 的直接调用方（脚本、将来的 MCP 工具）就不受这条约束，而 `LIKE '%%'` 会把全库带回来。
 */
import type { App } from "../../app/App.js";
import type { SessionRow } from "../session/records.js";
import type { MessageSearchScope, SearchHit } from "./records.js";
import { keywordOf } from "./text.js";

/** 这一格要的那几格：搜索只读存储（`store.search` 那一组），不读配置、不造 id、不推事件 */
export type SearchDeps = Pick<App, "store">;

/**
 * 一次消息搜索的那两格：搜哪一段（不给就是全库）、取到几条为止。
 *
 * `scope` 用联合而不是两个可选字段（{@link MessageSearchScope}）：两个都能省略时，类型上分不出
 * 「只要这一段」与「全库」。
 */
export interface MessageSearchOptions {
  readonly scope?: MessageSearchScope;
  /** 正整数，没有缺省值也没有上限（旧版 `modules/api/search.ts:31` 同一口径，本仓不另加一个） */
  readonly limit: number;
}

/** 一次会话搜索的那两格：哪个项目下的（不给就是全部）、取到几条为止 */
export interface SessionSearchOptions {
  readonly workspaceId?: string;
  readonly limit: number;
}

export class Search {
  constructor(private readonly app: SearchDeps) {}

  /**
   * 正文里带这个词的消息，`createdAt` 倒序，取到 `limit` 条为止。
   *
   * 空关键词不查，直接回空：`LIKE '%%'` 会把全库带回来，那两种都不是「什么都没搜」该有的结果
   * （旧版 `SearchService.messages` 同一处置，`reference/.../modules/search/service.ts:16-19`）。
   */
  messages(keyword: string, opts: MessageSearchOptions): SearchHit[] {
    const searched = keywordOf(keyword);
    return searched === undefined
      ? []
      : this.app.store.search.messages(searched, opts.scope, opts.limit);
  }

  /**
   * 名字里带这个词的会话，置顶优先、再按 `createdAt` 倒序，取到 `limit` 条为止。
   * 交回的是**行**（`SessionRow`）：过线那几格由调用方按根上认领的格折叠（见文件头）。
   */
  sessions(keyword: string, opts: SessionSearchOptions): SessionRow[] {
    const searched = keywordOf(keyword);
    return searched === undefined
      ? []
      : this.app.store.search.sessions(searched, opts.workspaceId, opts.limit);
  }
}
