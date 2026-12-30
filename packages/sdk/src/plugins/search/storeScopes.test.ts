import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { AgentNS } from "@ai-zen/agents-core";
import { afterEach, describe, expect, it } from "vitest";

import { MemoryStore } from "../memory-store/MemoryStore.js";
import { SqliteStore } from "../sqlite-store/SqliteStore.js";
import type { Store } from "../../store/Store.js";

const roots: string[] = [];

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function workspaceRows(root: string) {
  return [
    { id: "ws-one", cwd: join(root, "one"), name: "one", created_at: 1 },
    { id: "ws-two", cwd: join(root, "two"), name: "two", created_at: 2 },
  ];
}

const SESSIONS = [
  {
    id: "s-one",
    workspace_id: "ws-one",
    name: "第一段",
    name_source: "user" as const,
    pinned: false,
    agent_id: "default",
    model_id: null,
    reasoning_level: null,
    lineage: null,
    created_at: 10,
    updated_at: 10,
    ext: {},
  },
  {
    id: "s-two",
    workspace_id: "ws-one",
    name: "第二段",
    name_source: "user" as const,
    pinned: false,
    agent_id: "default",
    model_id: null,
    reasoning_level: null,
    lineage: null,
    created_at: 11,
    updated_at: 11,
    ext: {},
  },
  {
    id: "s-three",
    workspace_id: "ws-two",
    name: "别的项目",
    name_source: "user" as const,
    pinned: false,
    agent_id: "default",
    model_id: null,
    reasoning_level: null,
    lineage: null,
    created_at: 12,
    updated_at: 12,
    ext: {},
  },
];

const MESSAGES: readonly { readonly session_id: string; readonly row: Record<string, unknown> }[] =
  [
    {
      session_id: "s-one",
      row: { id: "m-one", created_at: 101, role: AgentNS.Role.User, content: "配色方案按第一版来" },
    },
    {
      session_id: "s-one",
      row: {
        id: "m-hidden",
        created_at: 102,
        role: AgentNS.Role.User,
        content: "配色方案：隐藏的那条",
        hidden: true,
      },
    },
    {
      session_id: "s-two",
      row: {
        id: "m-two",
        created_at: 103,
        role: AgentNS.Role.Tool,
        content: "工具输出里的配色方案",
      },
    },
    {
      session_id: "s-three",
      row: {
        id: "m-three",
        created_at: 104,
        role: AgentNS.Role.User,
        content: "配色方案在别的项目",
      },
    },
  ];

async function seed(store: Store, root: string): Promise<void> {
  for (const workspace of workspaceRows(root)) await store.workspaces.put(workspace);
  for (const session of SESSIONS) await store.sessions.put(session);
  for (const { session_id, row } of MESSAGES) {
    await store.sessionMessages.upsert(session_id, row as never);
  }
}

const STORES: readonly [
  string,
  () => Promise<{
    readonly store: Store;
    readonly root: string;
    readonly close: () => Promise<void>;
  }>,
][] = [
  [
    "memory-store",
    async () => {
      const root = mkdtempSync(join(tmpdir(), "agents-scope-"));
      roots.push(root);
      return { store: new MemoryStore(), root, close: async () => undefined };
    },
  ],
  [
    "sqlite-store",
    async () => {
      const root = mkdtempSync(join(tmpdir(), "agents-scope-"));
      roots.push(root);
      const store = await SqliteStore.open(join(root, "ai-zen.db"));
      return { store, root, close: async () => await store.close() };
    },
  ],
];

describe.each(STORES)("%s：检索范围与读回窗口", (_name, open) => {
  it("不给范围：跨工作区都能搜到；给了 workspace_id：只搜那个项目的会话", async () => {
    const { store, root, close } = await open();
    try {
      await seed(store, root);
      expect(
        (await store.search.messages("配色方案", undefined, 10)).map((hit) => hit.message_id),
      ).toEqual(["m-three", "m-two", "m-one"]);
      expect(
        (await store.search.messages("配色方案", { workspace_id: "ws-one" }, 10)).map(
          (hit) => hit.message_id,
        ),
      ).toEqual(["m-two", "m-one"]);
    } finally {
      await close();
    }
  });

  it("给了 session_ids：只在那几段里搜；空数组就是空结果", async () => {
    const { store, root, close } = await open();
    try {
      await seed(store, root);
      expect(
        (await store.search.messages("配色方案", { session_ids: ["s-two"] }, 10)).map(
          (hit) => hit.message_id,
        ),
      ).toEqual(["m-two"]);
      expect(
        (await store.search.messages("配色方案", { session_ids: ["s-one", "s-three"] }, 10)).map(
          (hit) => hit.message_id,
        ),
      ).toEqual(["m-three", "m-one"]);
      expect(await store.search.messages("配色方案", { session_ids: [] }, 10)).toEqual([]);
    } finally {
      await close();
    }
  });

  it("不搜隐藏消息：hidden 的那条在 searchText 里有，但结果里没有", async () => {
    const { store, root, close } = await open();
    try {
      await seed(store, root);
      expect(await store.search.messages("隐藏的那条", { session_ids: ["s-one"] }, 10)).toEqual([]);
    } finally {
      await close();
    }
  });

  it("window：按 seq 取目标消息前后各若干条，包含目标自己；找不到或不在该会话就回 undefined", async () => {
    const { store, root, close } = await open();
    try {
      await seed(store, root);
      expect(
        (await store.sessionMessages.window("s-one", "m-one", { before: 0, after: 1 }))?.map(
          (m) => m.id,
        ),
      ).toEqual(["m-one", "m-hidden"]);
      expect(
        (await store.sessionMessages.window("s-one", "m-hidden", { before: 1, after: 1 }))?.map(
          (m) => m.id,
        ),
      ).toEqual(["m-one", "m-hidden"]);
      expect(
        await store.sessionMessages.window("s-one", "m-two", { before: 1, after: 1 }),
      ).toBeUndefined();
      expect(
        await store.sessionMessages.window("s-one", "m-nope", { before: 1, after: 1 }),
      ).toBeUndefined();
    } finally {
      await close();
    }
  });
});
