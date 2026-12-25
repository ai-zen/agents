import { AgentNS } from "@ai-zen/agents-core";
import { describe, expect, it } from "vitest";

import type { SessionRow } from "../session/records.js";
import { MemoryStore } from "../memory-store/MemoryStore.js";
import { Search } from "./Search.js";

function sessionRow(id: string, name: string, workspaceId: string, createdAt: number): SessionRow {
  return {
    id,
    workspaceId,
    name,
    nameSource: "user",
    pinned: false,
    agentId: "default",
    modelId: null,
    thinkingLevel: null,
    lineage: null,
    createdAt,
    updatedAt: createdAt,
    ext: {},
  };
}

const FIRST = sessionRow("s-first", "配色那一摊", "ws-one", 1_700_000_000_000);
const SECOND = sessionRow("s-second", "另一段", "ws-two", 1_700_000_000_100);

function storeWithRows(): MemoryStore {
  const store = new MemoryStore();
  store.sessions.put(FIRST);
  store.sessions.put(SECOND);
  store.sessionMessages.upsert(FIRST.id, {
    id: "m-first",
    createdAt: 1_700_000_000_200,
    role: AgentNS.Role.User,
    content: "配色方案就按这一版来",
  });
  store.sessionMessages.upsert(SECOND.id, {
    id: "m-second",
    createdAt: 1_700_000_000_300,
    role: AgentNS.Role.User,
    content: "配色方案换个方向试试",
  });
  return store;
}

describe("app.search：搜消息、搜会话", () => {
  it("空关键词（含全是空白的那种）一个字都不查：两条都回空", () => {
    const search = new Search({ store: storeWithRows() });

    expect(search.messages("", { limit: 10 })).toEqual([]);
    expect(search.messages("   ", { limit: 10 })).toEqual([]);
    expect(search.sessions("　", { limit: 10 })).toEqual([]);
  });

  it("不给 within 就是全库：两条消息都命中，`createdAt` 倒序", () => {
    const search = new Search({ store: storeWithRows() });

    expect(search.messages("配色", { limit: 10 }).map((hit) => hit.messageId)).toEqual([
      "m-second",
      "m-first",
    ]);
  });

  it("within 原样递给存储：只给一段会话就只搜那一段，只给一个项目就只搜那个项目下", () => {
    const search = new Search({ store: storeWithRows() });

    expect(
      search
        .messages("配色", { within: { sessionId: FIRST.id }, limit: 10 })
        .map((h) => h.messageId),
    ).toEqual(["m-first"]);
    expect(
      search
        .messages("配色", { within: { workspaceId: "ws-two" }, limit: 10 })
        .map((h) => h.messageId),
    ).toEqual(["m-second"]);
  });

  it("within 给一组 sessionIds：只在那几段里搜，给空数组就什么都不搜", () => {
    const search = new Search({ store: storeWithRows() });

    expect(
      search
        .messages("配色", { within: { sessionIds: [FIRST.id] }, limit: 10 })
        .map((h) => h.messageId),
    ).toEqual(["m-first"]);
    expect(
      search
        .messages("配色", { within: { sessionIds: [FIRST.id, SECOND.id] }, limit: 10 })
        .map((h) => h.messageId),
    ).toEqual(["m-second", "m-first"]);
    expect(search.messages("配色", { within: { sessionIds: [] }, limit: 10 })).toEqual([]);
  });

  it("搜会话交回的是行（过线那三格由过程折叠，不在这里）", () => {
    const search = new Search({ store: storeWithRows() });

    const rows = search.sessions("配色", { limit: 10 });
    expect(rows.map((row) => row.id)).toEqual([FIRST.id]);

    expect(Object.hasOwn(rows[0] ?? {}, "autoHandoff")).toBe(false);
  });
});
