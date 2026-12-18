/**
 * 搜索域那一格（`app.search`）的两条读。
 *
 * 三条判据各自盯一个具体错法：
 *
 * 1. **空关键词一个字都不查**：`LIKE '%%'` 会把全库带回来，空串进 FTS 是一条语法错误。这一条是搬进
 *    域里的（原来在过程那一侧），所以对 `app.search.*` 的直接调用方也成立 —— 用例打的就是那一格，
 *    不是过程；
 * 2. **`scope` 原样递给存储**：`{sessionId}` / `{workspaceId}` / 不给（全库）三档在域里一个字都不
 *    改写。改写的错法是「顺手补一个默认范围」，那会让一段会话里的搜索变成全库搜索；
 * 3. **会话那一条交回行**：过线那三格由过程折叠（`app.rows.claims`），域这一格不许自己折一遍。
 */
import { AgentNS } from "@ai-zen/agents-core";
import { describe, expect, it } from "vitest";

import type { SessionRow } from "../session/records.js";
import { MemoryStore } from "../../store/MemoryStore.js";
import { Search } from "./Search.js";

/** 一段会话：`ext` 是空的（这一份不装任何认领行扩展格的模块） */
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

/** 两段会话、各一条带同一个词的消息：一条在 `ws-one`、一条在 `ws-two` */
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

  it("不给 scope 就是全库：两条消息都命中，`createdAt` 倒序", () => {
    const search = new Search({ store: storeWithRows() });

    expect(search.messages("配色", { limit: 10 }).map((hit) => hit.messageId)).toEqual([
      "m-second",
      "m-first",
    ]);
  });

  it("scope 原样递给存储：只给一段会话就只搜那一段，只给一个项目就只搜那个项目下", () => {
    const search = new Search({ store: storeWithRows() });

    expect(
      search
        .messages("配色", { scope: { sessionId: FIRST.id }, limit: 10 })
        .map((h) => h.messageId),
    ).toEqual(["m-first"]);
    expect(
      search
        .messages("配色", { scope: { workspaceId: "ws-two" }, limit: 10 })
        .map((h) => h.messageId),
    ).toEqual(["m-second"]);
  });

  it("搜会话交回的是行（过线那三格由过程折叠，不在这里）", () => {
    const search = new Search({ store: storeWithRows() });

    const rows = search.sessions("配色", { limit: 10 });
    expect(rows.map((row) => row.id)).toEqual([FIRST.id]);
    // 行上只有核心格：认领行扩展格的那三格要抬到顶格是过程那一侧的事（`sessionWireRowOf`）
    expect(Object.hasOwn(rows[0] ?? {}, "autoHandoff")).toBe(false);
  });
});
