import { AgentNS } from "@ai-zen/agents-core";
import { describe, expect, it } from "vitest";

import type { SessionRow } from "../session/records.js";
import { MemoryStore } from "../memory-store/MemoryStore.js";
import { Search } from "./Search.js";

function sessionRow(
  id: string,
  name: string,
  workspace_id: string,
  created_at: number,
): SessionRow {
  return {
    id,
    workspace_id,
    name,
    name_source: "user",
    pinned: false,
    agent_id: "default",
    model_id: null,
    reasoning_level: null,
    lineage: null,
    created_at,
    updated_at: created_at,
    ext: {},
  };
}

const FIRST = sessionRow("s-first", "配色那一摊", "ws-one", 1_700_000_000_000);
const SECOND = sessionRow("s-second", "另一段", "ws-two", 1_700_000_000_100);

async function storeWithRows(): Promise<MemoryStore> {
  const store = new MemoryStore();
  await store.sessions.put(FIRST);
  await store.sessions.put(SECOND);
  await store.sessionMessages.upsert(FIRST.id, {
    id: "m-first",
    created_at: 1_700_000_000_200,
    role: AgentNS.Role.User,
    content: "配色方案就按这一版来",
  });
  await store.sessionMessages.upsert(SECOND.id, {
    id: "m-second",
    created_at: 1_700_000_000_300,
    role: AgentNS.Role.User,
    content: "配色方案换个方向试试",
  });
  return store;
}

describe("app.search：搜消息、搜会话", () => {
  it("空关键词（含全是空白的那种）一个字都不查：两条都回空", async () => {
    const search = new Search({ store: await storeWithRows() });

    expect(await search.messages("", { limit: 10 })).toEqual([]);
    expect(await search.messages("   ", { limit: 10 })).toEqual([]);
    expect(await search.sessions("　", { limit: 10 })).toEqual([]);
  });

  it("不给 within 就是全库：两条消息都命中，`created_at` 倒序", async () => {
    const search = new Search({ store: await storeWithRows() });

    expect((await search.messages("配色", { limit: 10 })).map((hit) => hit.message_id)).toEqual([
      "m-second",
      "m-first",
    ]);
  });

  it("within 原样递给存储：只给一段会话就只搜那一段，只给一个项目就只搜那个项目下", async () => {
    const search = new Search({ store: await storeWithRows() });

    expect(
      (await search.messages("配色", { within: { session_id: FIRST.id }, limit: 10 })).map(
        (h) => h.message_id,
      ),
    ).toEqual(["m-first"]);
    expect(
      (await search.messages("配色", { within: { workspace_id: "ws-two" }, limit: 10 })).map(
        (h) => h.message_id,
      ),
    ).toEqual(["m-second"]);
  });

  it("within 给一组 session_ids：只在那几段里搜，给空数组就什么都不搜", async () => {
    const search = new Search({ store: await storeWithRows() });

    expect(
      (await search.messages("配色", { within: { session_ids: [FIRST.id] }, limit: 10 })).map(
        (h) => h.message_id,
      ),
    ).toEqual(["m-first"]);
    expect(
      (
        await search.messages("配色", { within: { session_ids: [FIRST.id, SECOND.id] }, limit: 10 })
      ).map((h) => h.message_id),
    ).toEqual(["m-second", "m-first"]);
    expect(await search.messages("配色", { within: { session_ids: [] }, limit: 10 })).toEqual([]);
  });

  it("搜会话交回的是行（过线那三格由过程折叠，不在这里）", async () => {
    const search = new Search({ store: await storeWithRows() });

    const rows = await search.sessions("配色", { limit: 10 });
    expect(rows.map((row) => row.id)).toEqual([FIRST.id]);

    expect(Object.hasOwn(rows[0] ?? {}, "auto_handoff")).toBe(false);
  });
});
