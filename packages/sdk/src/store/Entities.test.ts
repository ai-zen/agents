/**
 * 端点 / 文本模型 / 图片模型那三组实体（`TRD.md` §18.6）在两份实现上的同一套行为。
 *
 * 判据是「两份实现给出同一份读数」：同一条写两遍还是一条、列表按写入的先后（列表读口把出厂那几条摆在
 * 前头，所以用户自建的先后就是人看到的先后）、删了就没有、以及载荷原样交回（那几格运行期不解析的
 * 字段不能在路上丢掉）。
 */
import { describe, expect, it } from "vitest";

import { MemoryStore } from "./MemoryStore.js";
import { SqliteStore } from "./SqliteStore.js";
import type { Store } from "./Store.js";

/** 一份实现：sqlite 那一份用内存库（`:memory:`），用完关掉 */
const IMPLEMENTATIONS: readonly { readonly name: string; readonly open: () => Store }[] = [
  { name: "memory", open: () => new MemoryStore() },
  { name: "sqlite", open: () => new SqliteStore(":memory:") },
];

describe.each(IMPLEMENTATIONS)("三组实体（$name）", ({ open }) => {
  it("端点：写进去按先后列出来，同一条写两遍还是一条", () => {
    const store = open();
    store.endpoints.put({ id: "ep-b", name: "B", baseUrl: "http://127.0.0.1:1/v1", apiKey: "k" });
    store.endpoints.put({ id: "ep-a", name: "A", baseUrl: "http://127.0.0.1:2/v1", apiKey: "" });
    store.endpoints.put({ id: "ep-b", name: "B2", baseUrl: "http://127.0.0.1:1/v1", apiKey: "k" });

    expect(store.endpoints.list().map((row) => row.id)).toEqual(["ep-b", "ep-a"]);
    expect(store.endpoints.get("ep-b")?.name).toBe("B2");
    expect(store.endpoints.get("nope")).toBeUndefined();
    store.close();
  });

  it("模型与图片模型：载荷原样交回（运行期不解析的那几格也在），删了就没有了", () => {
    const store = open();
    store.models.put({
      id: "m1",
      endpointId: "ep",
      modelName: "m1",
      family: "chat-completions",
      description: "用户写的说明",
      primary: true,
    });
    store.imageModels.put({ id: "img1", endpointId: "ep", modelName: "img1", defaultQuality: "hd" });

    expect(store.models.get("m1")).toMatchObject({ description: "用户写的说明", primary: true });
    expect(store.imageModels.get("img1")).toMatchObject({ defaultQuality: "hd" });

    expect(store.models.delete("m1")).toBe(true);
    expect(store.models.delete("m1")).toBe(false);
    expect(store.models.list()).toEqual([]);
    expect(store.imageModels.list().map((row) => row.id)).toEqual(["img1"]);
    store.close();
  });
});
