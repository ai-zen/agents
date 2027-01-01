import type { AgentNS } from "@ai-zen/agents-core";
import { describe, expect, it, vi } from "vitest";

import { stderrLog } from "../../app/ports.js";
import { passThrough } from "../../app/translator/index.js";
import { sessionUpdateSchema } from "../session/updates.js";
import {
  acpContentOf,
  acpFrameUpdatesOf,
  acpMessageUpdateOf,
  acpStateUpdateOf,
  type AssetBytesOf,
} from "./dialect.js";

const ACP_KNOWN = ["running", "idle", "requires_action", "unknown"];

function statesOnOurWire(): string[] {
  for (const option of sessionUpdateSchema.options) {
    const shape = (option as { shape?: Record<string, { value?: unknown; options?: string[] }> })
      .shape;
    if (shape?.["sessionUpdate"]?.value !== "state_update") continue;
    const options = shape["state"]?.options;
    if (Array.isArray(options)) return options;
  }
  throw new Error("状态那一片的取值域读不出来：`sessionUpdateSchema` 的形状变了");
}

describe("状态那一片过 ACP", () => {
  it("我们发得出去的每一档，过 ACP 之后都在它认得的或它自留的那几档里", () => {
    const states = statesOnOurWire();

    expect(states).toEqual(["working", "pending", "idle"]);

    for (const state of states) {
      const update = { sessionUpdate: "state_update", state };

      const onAcp = acpStateUpdateOf(update) ?? update;
      const legal = ACP_KNOWN.includes(onAcp.state) || onAcp.state.startsWith("_");
      expect(legal, `「${state}」过 ACP 之后是「${onAcp.state}」，那一档 ACP 收不下`).toBe(true);
    }
  });
});

describe("state_update 的 error 那一格过 ACP", () => {
  const error = { code: "stream-failed", message: "上游把这一条连接掐了" };

  it("折成 JSON-RPC 那一版：码是整数，原句与我们的字符串码都还在", () => {
    const onAcp = acpStateUpdateOf({
      sessionUpdate: "state_update",
      state: "idle",
      stopReason: "error",
      error,
    });
    expect(onAcp).toBeDefined();
    expect(Number.isInteger(onAcp?.error?.code)).toBe(true);
    expect(onAcp?.error?.message).toBe(error.message);
    expect(onAcp?.error?.data?.code).toBe(error.code);

    expect(onAcp?.error?.message?.startsWith("Invalid params")).toBe(false);
  });

  it("stopReason 与 state 不吃这一折：六个值本来同名同义", () => {
    const onAcp = acpStateUpdateOf({
      sessionUpdate: "state_update",
      state: "idle",
      stopReason: "error",
      error,
    });
    expect(onAcp?.state).toBe("idle");
    expect((onAcp as { stopReason?: unknown } | undefined)?.stopReason).toBe("error");
  });

  it("码表里的码按分类落到数字码，原来的宿主码跟着过线", () => {
    const expected = [
      { code: "request-failed", rpc: -32603 },
      { code: "closed", rpc: -32603 },
      { code: "asset-unsupported", rpc: -32603 },
      { code: "input-paused", rpc: -32602 },
      { code: "session-missing", rpc: -32002 },
    ];
    for (const { code, rpc } of expected) {
      const onAcp = acpStateUpdateOf({
        sessionUpdate: "state_update",
        state: "idle",
        stopReason: "error",
        error: { code, message: "这个会话没能跑完" },
      });
      expect(onAcp?.error?.code, `「${code}」没有落到 ${rpc}`).toBe(rpc);
      expect(onAcp?.error?.data?.code).toBe(code);
    }
  });

  it("表里没有的字符串码落在内部错误那一档，原来的码跟着过线", () => {
    for (const code of ["not-a-host-code", "legacy-code"]) {
      const onAcp = acpStateUpdateOf({
        sessionUpdate: "state_update",
        state: "idle",
        stopReason: "error",
        error: { code, message: "这个会话没能跑完" },
      });
      expect(onAcp?.error?.code, `「${code}」没有落到 -32603`).toBe(-32603);
      expect(onAcp?.error?.data?.code).toBe(code);
    }
  });

  it("state 与 error 两格都要折的那一片，两格都折了", () => {
    const onAcp = acpStateUpdateOf({ sessionUpdate: "state_update", state: "pending", error });
    expect(onAcp?.state).toBe("running");
    expect(Number.isInteger(onAcp?.error?.code)).toBe(true);
    expect(onAcp?.error?.data?.code).toBe(error.code);
  });

  it("同一档状态也照样是一份 ACP 能收下的快照；stopReason 原样带着", () => {
    for (const [state, stopReason, onAcp] of [
      ["idle", undefined, "idle"],
      ["idle", "end_turn", "idle"],
      ["idle", "cancelled", "idle"],
    ] as const) {
      const update = { sessionUpdate: "state_update", state, stopReason };
      const mapped = acpStateUpdateOf(update);
      expect(mapped?.state).toBe(onAcp);
      expect((mapped as { stopReason?: unknown } | undefined)?.stopReason).toBe(stopReason);
    }
    expect(acpStateUpdateOf({ sessionUpdate: "state_update", state: "unknown" })?.state).toBe(
      "unknown",
    );
  });

  it("内部状态折成 ACP 的标准状态词：working 与 pending 都是 running，idle 是 idle", () => {
    for (const [state, onAcp] of [
      ["working", "running"],
      ["pending", "running"],
      ["idle", "idle"],
    ] as const) {
      const update = { sessionUpdate: "state_update", state };
      expect(acpStateUpdateOf(update)?.state).toBe(onAcp);
    }
  });

  it("error 的形状不对时不抛，那一格不带出去", () => {
    const onAcp = acpStateUpdateOf({
      sessionUpdate: "state_update",
      state: "pending",
      error: { code: 7 },
    });
    expect(onAcp?.state).toBe("running");
    expect(onAcp?.error).toBeUndefined();
  });
});

interface Block {
  type: string;
  text?: string;
  data?: string;
  mimeType?: string;
  _meta?: { asset_id: string };
}

const ASSET_BYTES: Record<string, { mime: string; base64: string }> = {
  "asset-7": { mime: "image/png", base64: "iVBORw0KGgo=" },
};

const bytesOf: AssetBytesOf = async (asset_id) => ASSET_BYTES[asset_id];

async function blocksOf(section: unknown, bytes: AssetBytesOf = bytesOf): Promise<Block[]> {
  const message = { content: [section] } as unknown as AgentNS.Message;
  return (await acpContentOf(message, bytes)) as Block[];
}

describe("本机素材块过 ACP", () => {
  it("字节取得到：折成 ImageContent，素材 id 留在 _meta 里", async () => {
    const [block] = await blocksOf({ type: "asset", asset_id: "asset-7" });
    expect(block).toEqual({
      type: "image",
      data: "iVBORw0KGgo=",
      mimeType: "image/png",
      _meta: { asset_id: "asset-7" },
    });
  });

  it("mimeType 以 asset.get 回来那一格为准，段上那一格只是提示", async () => {
    const [block] = await blocksOf({
      type: "asset",
      asset_id: "asset-7",
      mime_type: "image/jpeg",
    });
    expect(block?.type).toBe("image");
    expect(block?.mimeType).toBe("image/png");
    expect(block?.data).toBe("iVBORw0KGgo=");
  });

  it("字节取不到（素材删了）：退回一句占位，里头点得出素材 id 与「取不到」", async () => {
    const [block] = await blocksOf({ type: "asset", asset_id: "asset-gone" });
    expect(block?.type).toBe("text");
    expect(block?.text).toContain("asset-gone");
    expect(block?.text).toContain("could not get");
  });

  it("占位里带上段上有过的名字与类型，没有就不提（不抄默认值）", async () => {
    const [named] = await blocksOf({
      type: "asset",
      asset_id: "asset-gone",
      label: "cat.jpg",
      mime_type: "image/jpeg",
    });
    expect(named?.text).toContain("cat.jpg");
    expect(named?.text).toContain("image/jpeg");

    const [bare] = await blocksOf({ type: "asset", asset_id: "asset-gone" });
    expect(bare?.text).not.toContain("name");
    expect(bare?.text).not.toContain("type");
  });

  it("段上没有可用的素材 id：折成占位，一次 asset.get 都不发", async () => {
    const asked: string[] = [];
    const counting: AssetBytesOf = async (asset_id) => {
      asked.push(asset_id);
      return ASSET_BYTES[asset_id];
    };
    for (const section of [
      { type: "image" },
      { type: "asset", asset_id: 42 },
      { type: "asset", asset_id: "" },
    ]) {
      const [block] = await blocksOf(section, counting);
      expect(block?.type).toBe("text");
      expect(block?.text).toContain("asset id");
    }
    expect(asked).toEqual([]);
  });

  it("出网形状那两段（image_url / file）照旧折占位，也不为它们取字节", async () => {
    const asked: string[] = [];
    const counting: AssetBytesOf = async (asset_id) => {
      asked.push(asset_id);
      return ASSET_BYTES[asset_id];
    };
    for (const section of [
      { type: "image_url", image_url: { url: "https://example.test/cat.png" } },
      { type: "file", file_id: "f1" },
    ]) {
      const [block] = await blocksOf(section, counting);
      expect(block?.type).toBe("text");
      expect(block?.text?.length ?? 0).toBeGreaterThan(0);
    }
    expect(asked).toEqual([]);
  });

  it("形状不对的段不抛，还折得出块", async () => {
    const bad: unknown[] = [
      null,
      "一张图",
      42,
      { type: "image" },
      { type: "asset", asset_id: 42 },
      { type: "asset", asset_id: "" },
      { type: "text" },
      { type: "image_url", image_url: { url: "https://example.test/cat.png" } },
    ];
    for (const section of bad) {
      const folded = await blocksOf(section).then(
        (blocks) => blocks,
        (cause: unknown) => cause,
      );
      expect(folded, `${JSON.stringify(section)} 折的时候抛了`).not.toBeInstanceOf(Error);
      const [block] = folded as Block[];
      expect(block?.type, `${JSON.stringify(section)} 没折成文字块`).toBe("text");
      expect(block?.text?.length ?? 0).toBeGreaterThan(0);
    }
  });

  it("文字段照旧原样过去", async () => {
    expect(await blocksOf({ type: "text", text: "两句" })).toEqual([
      { type: "text", text: "两句" },
    ]);
  });

  it("一条消息里混排的几段照原次序出去", async () => {
    const message = {
      id: "m1",
      content: [
        { type: "text", text: "看图" },
        { type: "asset", asset_id: "asset-7" },
        { type: "text", text: "就这样" },
      ],
    };
    const folded = await acpMessageUpdateOf({ sessionUpdate: "agent_message", message }, bytesOf);
    expect(folded?.messageId).toBe("m1");
    expect(folded?.content.map((block) => block.type)).toEqual(["text", "image", "text"]);
  });
});

function noticeRow(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: "n1",
    level: "info",
    code: "guard-blocked",
    session_id: "s1",
    message: "这句话被挡下了",
    duration_ms: null,
    created_at: 1,
    ...overrides,
  };
}

function sessionRow(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    session_id: "s1",
    name: "读配置那个会话",
    updated_at: 1_700_000_000_000,
    alive: true,
    ...overrides,
  };
}

describe("`_notice` 那一片过 ACP", () => {
  const fold = (notice: unknown) =>
    acpFrameUpdatesOf({ sessionUpdate: "_notice", notice }, bytesOf, passThrough, stderrLog);

  it("四档语气各折一档：三档照抄，`success` 落成标准里最接近的 `info`", async () => {
    const cases: [string, string][] = [
      ["info", "info"],
      ["warning", "warning"],
      ["error", "error"],
      ["success", "info"],
    ];
    for (const [level, severity] of cases) {
      const folded = await fold(noticeRow({ level }));
      expect(folded, `level=${level}`).toHaveLength(1);
      expect(folded?.[0]).toMatchObject({ sessionUpdate: "notice", severity });
    }
  });

  it("`title` 就是我们那一句话，`code` 与那一行的 id 进 `_meta`，`description` 不带", async () => {
    const folded = await fold(noticeRow({ code: "asset-too-large", message: "这张图太大了" }));

    expect(folded).toEqual([
      {
        sessionUpdate: "notice",
        severity: "info",
        title: "这张图太大了",
        _meta: { code: "asset-too-large", noticeId: "n1" },
      },
    ]);
  });

  it("`message` 是空串：发不出一份合法的 notice，一片都不发，另记一行", async () => {
    const lines = vi.spyOn(stderrLog, "warn").mockImplementation(() => undefined);
    try {
      const folded = await fold(noticeRow({ message: "", code: "quiet" }));
      expect(folded).toEqual([]);
      expect(
        lines.mock.calls.some((call) => String(call[0]).includes("a notice with no message")),
      ).toBe(true);
    } finally {
      lines.mockRestore();
    }
  });

  it("认不出的那一行（没有 `notice` 格、语气读不出来）不折，也不原样转出去", async () => {
    expect(await fold(undefined)).toEqual([]);
    expect(await fold(noticeRow({ level: "fatal" }))).toEqual([]);
  });
});

describe("`_session` 那一片过 ACP", () => {
  const fold = (session: unknown) =>
    acpFrameUpdatesOf({ sessionUpdate: "_session", session }, bytesOf, passThrough, stderrLog);

  it("只剩一片标准的 `session_info_update`（名字与时间两格逐格对）", async () => {
    const folded = await fold(sessionRow());
    expect(folded).toEqual([
      {
        sessionUpdate: "session_info_update",
        title: "读配置那个会话",

        updatedAt: "2023-11-14T22:13:20.000Z",
      },
    ]);
  });

  it("这一行还没名字（`name` 是空串）：只带 `updatedAt`，不把标题设成空串", async () => {
    const folded = await fold(sessionRow({ name: "" }));
    expect(folded).toEqual([
      {
        sessionUpdate: "session_info_update",
        updatedAt: "2023-11-14T22:13:20.000Z",
      },
    ]);
  });

  it("`session: null`（这一行没了）：一片都不发，没有元数据可带走", async () => {
    expect(await fold(null)).toEqual([]);
  });

  it("形状不对的那一片不折、也不原样转出去", async () => {
    expect(await fold(undefined)).toEqual([]);
    expect(await fold("一行字")).toEqual([]);
  });
});
