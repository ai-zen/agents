import type { App } from "../../app/App.js";
import type { SessionRow } from "../session/records.js";
import type { MessageSearchScope, SearchHit } from "./records.js";
import { keywordOf } from "./text.js";

export type SearchDeps = Pick<App, "store">;

export interface MessageSearchOptions {
  readonly within?: MessageSearchScope;

  readonly limit: number;
}

export interface SessionSearchOptions {
  readonly workspace_id?: string;
  readonly limit: number;
}

export class Search {
  constructor(private readonly app: SearchDeps) {}

  messages(keyword: string, opts: MessageSearchOptions): SearchHit[] {
    const searched = keywordOf(keyword);
    return searched === undefined
      ? []
      : this.app.store.search.messages(searched, opts.within, opts.limit);
  }

  sessions(keyword: string, opts: SessionSearchOptions): SessionRow[] {
    const searched = keywordOf(keyword);
    return searched === undefined
      ? []
      : this.app.store.search.sessions(searched, opts.workspace_id, opts.limit);
  }
}
