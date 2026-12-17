/**
 * 状态那一片过 ACP 之后，取值仍然落在 ACP 认得的或它给实现自留的那几档里。
 *
 * 为什么是这一条（`TRD.md` §13 的「人会做错、且错了没人发现」）：本仓的状态三档是内核那三格
 * （`working` / `pending` / `idle`），而 ACP 的 `state_update` 只定义了 `running` / `idle` /
 * `requires_action` / `unknown` —— 两边不是一档对一档。往后谁给本仓那一格再添一档（`pending` 就是
 * 这么添进来的），忘了 ACP 这一折也不会报错：对端只会收到一个它没有名字的态，而这一侧一句日志
 * 都不打。
 *
 * 判据从**我们自己的 schema** 取那一格的取值域，不手抄一份清单：手抄的那一份与实在的那一份迟早
 * 不一样，而那正是要防的事。合法只有两种：ACP 认得的四档之一，或者它以 `_` 开头的实现自留位
 * （协议原文：`Values beginning with _ are reserved for implementation-specific extensions.
 * Unknown values that do not begin with _ are reserved for future ACP variants` —— 不带 `_` 的未知
 * 值是它留给将来自家变体的，发出去就是占位）。
 */
import type { AgentNS } from "@ai-zen/agents-core";
import { describe, expect, it } from "vitest";

import { sessionUpdateSchema } from "../session/updates.js";
import { acpContentOf, acpStateUpdateOf } from "./dialect.js";

/** ACP 自己定义的那四档（`StateUpdate` 的已知变体：`isRunning` / `isIdle` / `isRequiresAction` / `isUnknown`） */
const ACP_KNOWN = ["running", "idle", "requires_action", "unknown"];

/** 我们这一条流上 `state_update.state` 的取值域：从 schema 上读，不手抄 */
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
    // 这一份不是空扫：`state_update` 上那三档（加 ACP 那一侧的 `unknown`）今天都在
    expect(states).toEqual(expect.arrayContaining(["running", "pending", "idle", "unknown"]));

    for (const state of states) {
      const update = { sessionUpdate: "state_update", state };
      // 不折的那几档原样过线（`acpStateUpdateOf` 交回 `undefined`），折过的取它给的 `state`
      const onAcp = acpStateUpdateOf(update) ?? update;
      const legal = ACP_KNOWN.includes(onAcp.state) || onAcp.state.startsWith("_");
      expect(legal, `「${state}」过 ACP 之后是「${onAcp.state}」，那一档 ACP 收不下`).toBe(true);
    }
  });
});

/**
 * `state_update` 带错收场的那一片：我们发的是 `{ code: <字符串>, message }`，ACP 的
 * `ErrorStopReason.error` 是 JSON-RPC error（`code` 整数、可选 `data`）。
 *
 * 为什么是这一条：我们那五个 `AgentErrorCode` 与 `"internal"` 一个都不是整数，严格校验的对端读
 * 不下这一片 —— `state: "idle"` 加 `stopReason: "error"` 那一帧连「回合结束了」都看不见。
 */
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
    // 句子不加工、不加英文前缀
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

  it("表里没有的字符串码落在内部错误那一档，原来的码跟着过线", () => {
    for (const code of ["request-failed", "closed", "input_paused", "asset-unsupported"]) {
      const onAcp = acpStateUpdateOf({
        sessionUpdate: "state_update",
        state: "idle",
        stopReason: "error",
        error: { code, message: "这一段没能跑完" },
      });
      expect(onAcp?.error?.code, `「${code}」没有落到 -32603`).toBe(-32603);
      expect(onAcp?.error?.data?.code).toBe(code);
    }
  });

  it("state 与 error 两格都要折的那一片，两格都折了", () => {
    const onAcp = acpStateUpdateOf({ sessionUpdate: "state_update", state: "pending", error });
    expect(onAcp?.state).toBe("_pending");
    expect(Number.isInteger(onAcp?.error?.code)).toBe(true);
    expect(onAcp?.error?.data?.code).toBe(error.code);
  });

  it("不带 error 的那一片一个字没动：不必折的交回 undefined", () => {
    for (const [state, stopReason] of [
      ["running", undefined],
      ["idle", "end_turn"],
      ["idle", "cancelled"],
    ] as const) {
      const update = { sessionUpdate: "state_update", state, stopReason };
      expect(acpStateUpdateOf(update)).toBeUndefined();
    }
    // `unknown` 那一档本来就不带 stopReason 与 error，也不进这一折
    expect(acpStateUpdateOf({ sessionUpdate: "state_update", state: "unknown" })).toBeUndefined();
  });

  it("error 的形状不对时不抛，那一格原样带着", () => {
    const onAcp = acpStateUpdateOf({
      sessionUpdate: "state_update",
      state: "pending",
      error: { code: 7 },
    });
    expect(onAcp?.state).toBe("_pending");
    expect(onAcp?.error).toEqual({ code: 7 });
  });
});

/** 一整条消息折出来的那几块：用例只关心一段，于是拿只有一段的整条消息去折 */
function blocksOf(section: unknown): { type: string; text: string }[] {
  const message = { content: [section] } as unknown as AgentNS.Message;
  return acpContentOf(message) as { type: string; text: string }[];
}

/**
 * 本机素材图过 ACP：ACP 的 `ImageContent` required 是 `data`（base64）＋ `mimeType`，而这条流里只有
 * 素材 id —— 发一个只带 `assetId` 的 `type: "image"` 块出去，严格校验的一侧丢块、校验整帧的那一侧
 * 丢帧。
 */
describe("本机素材块过 ACP", () => {
  it("折成一段文字，里头点得出素材 id", () => {
    const [block] = blocksOf({ type: "image", assetId: "asset-7" });
    expect(block?.type).toBe("text");
    expect(block?.text).toContain("asset-7");
  });

  it("段上有名字与 mime，折出来的那句话里就带上它们", () => {
    const [block] = blocksOf({
      type: "image",
      assetId: "asset-7",
      label: "cat.png",
      mimeType: "image/png",
    });
    expect(block?.text).toContain("cat.png");
    expect(block?.text).toContain("image/png");
  });

  it("段上没有名字与 mime，那句话里就一个都没有（不抄默认值）", () => {
    const [block] = blocksOf({ type: "image", assetId: "asset-7" });
    expect(block?.text).not.toContain("名字");
    expect(block?.text).not.toContain("/");
  });

  it("形状不对的段不抛，还折得出块", () => {
    const bad: unknown[] = [
      null,
      "一张图",
      42,
      { type: "image" },
      { type: "image", assetId: 42 },
      { type: "image", assetId: "" },
      { type: "text" },
      { type: "image_url", image_url: { url: "https://example.test/cat.png" } },
    ];
    for (const section of bad) {
      expect(() => blocksOf(section), `${JSON.stringify(section)} 折的时候抛了`).not.toThrow();
      const [block] = blocksOf(section);
      expect(block?.type, `${JSON.stringify(section)} 没折成文字块`).toBe("text");
      expect(block?.text.length).toBeGreaterThan(0);
    }
  });

  it("文字段照旧原样过去", () => {
    expect(blocksOf({ type: "text", text: "两句" })).toEqual([{ type: "text", text: "两句" }]);
  });
});
