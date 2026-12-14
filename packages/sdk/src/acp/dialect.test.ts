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
import { describe, expect, it } from "vitest";

import { sessionUpdateSchema } from "../session/updates.js";
import { acpStateUpdateOf } from "./dialect.js";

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
