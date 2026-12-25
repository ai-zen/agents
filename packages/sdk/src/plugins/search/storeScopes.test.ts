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
    { id: "ws-one", cwd: join(root, "one"), name: "one", createdAt: 1 },
    { id: "ws-two", cwd: join(root, "two"), name: "two", createdAt: 2 },
  ];
}

const SESSIONS = [
  {
    id: "s-one",
    workspaceId: "ws-one",
    name: "第一段",
    nameSource: "user" as const,
    pinned: false,
    agentId: "default",
    modelId: null,
    thinkingLevel: null,
    lineage: null,
    createdAt: 10,
    updatedAt: 10,
    ext: {},
  },
  {
    id: "s-two",
    workspaceId: "ws-one",
    name: "第二段",
    nameSource: "user" as const,
    pinned: false,
    agentId: "default",
    modelId: null,
    thinkingLevel: null,
    lineage: null,
    createdAt: 11,
    updatedAt: 11,
    ext: {},
  },
  {
    id: "s-three",
    workspaceId: "ws-two",
    name: "别的项目",
    nameSource: "user" as const,
    pinned: false,
    agentId: "default",
    modelId: null,
    thinkingLevel: null,
    lineage: null,
    createdAt: 12,
    updatedAt: 12,
    ext: {},
  },
];

const MESSAGES: readonly { readonly sessionId: string; readonly row: Record<string, unknown> }[] = [
  {
    sessionId: "s-one",
    row: { id: "m-one", createdAt: 101, role: AgentNS.Role.User, content: "配色方案按第一版来" },
  },
  {
    sessionId: "s-one",
    row: {
      id: "m-hidden",
      createdAt: 102,
      role: AgentNS.Role.User,
      content: "配色方案：隐藏的那条",
      hidden: true,
    },
  },
  {
    sessionId: "s-two",
    row: {
      id: "m-two",
      createdAt: 103,
      role: AgentNS.Role.Tool,
      content: "工具输出里的配色方案",
    },
  },
  {
    sessionId: "s-three",
    row: { id: "m-three", createdAt: 104, role: AgentNS.Role.User, content: "配色方案在别的项目" },
  },
];

function seed(store: Store, root: string): void {
  for (const workspace of workspaceRows(root)) store.workspaces.put(workspace);
  for (const session of SESSIONS) store.sessions.put(session);
  for (const { sessionId, row } of MESSAGES) {
    store.sessionMessages.upsert(sessionId, row as never);
  }
}

const STORES: readonly [
  string,
  () => { readonly store: Store; readonly root: string; readonly close: () => void },
][] = [
  [
    "memory-store",
    () => {
      const root = mkdtempSync(join(tmpdir(), "agents-scope-"));
      roots.push(root);
      return { store: new MemoryStore(), root, close: () => undefined };
    },
  ],
  [
    "sqlite-store",
    () => {
      const root = mkdtempSync(join(tmpdir(), "agents-scope-"));
      roots.push(root);
      const store = new SqliteStore(join(root, "ai-zen.db"));
      return { store, root, close: () => store.close() };
    },
  ],
];

describe.each(STORES)("%s：检索范围与读回窗口", (_name, open) => {
  it("不给范围：跨工作区都能搜到；给了 workspaceId：只搜那个项目的会话", () => {
    const { store, root, close } = open();
    try {
      seed(store, root);
      expect(store.search.messages("配色方案", undefined, 10).map((hit) => hit.messageId)).toEqual([
        "m-three",
        "m-two",
        "m-one",
      ]);
      expect(
        store.search
          .messages("配色方案", { workspaceId: "ws-one" }, 10)
          .map((hit) => hit.messageId),
      ).toEqual(["m-two", "m-one"]);
    } finally {
      close();
    }
  });

  it("给了 sessionIds：只在那几段里搜；空数组就是空结果", () => {
    const { store, root, close } = open();
    try {
      seed(store, root);
      expect(
        store.search
          .messages("配色方案", { sessionIds: ["s-two"] }, 10)
          .map((hit) => hit.messageId),
      ).toEqual(["m-two"]);
      expect(
        store.search
          .messages("配色方案", { sessionIds: ["s-one", "s-three"] }, 10)
          .map((hit) => hit.messageId),
      ).toEqual(["m-three", "m-one"]);
      expect(store.search.messages("配色方案", { sessionIds: [] }, 10)).toEqual([]);
    } finally {
      close();
    }
  });

  it("不搜隐藏消息：hidden 的那条在 searchText 里有，但结果里没有", () => {
    const { store, root, close } = open();
    try {
      seed(store, root);
      expect(store.search.messages("隐藏的那条", { sessionIds: ["s-one"] }, 10)).toEqual([]);
    } finally {
      close();
    }
  });

  it("window：按 seq 取目标消息前后各若干条，包含目标自己；找不到或不在该会话就回 undefined", () => {
    const { store, root, close } = open();
    try {
      seed(store, root);
      expect(
        store.sessionMessages.window("s-one", "m-one", { before: 0, after: 1 })?.map((m) => m.id),
      ).toEqual(["m-one", "m-hidden"]);
      expect(
        store.sessionMessages
          .window("s-one", "m-hidden", { before: 1, after: 1 })
          ?.map((m) => m.id),
      ).toEqual(["m-one", "m-hidden"]);
      expect(
        store.sessionMessages.window("s-one", "m-two", { before: 1, after: 1 }),
      ).toBeUndefined();
      expect(
        store.sessionMessages.window("s-one", "m-nope", { before: 1, after: 1 }),
      ).toBeUndefined();
    } finally {
      close();
    }
  });
});
