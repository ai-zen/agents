/**
 * 设置那一域的两条过程（`TRD.md` §18.4）：读一条 `settings.get`，写一条 `settings.set`。
 *
 * 两条都交回**整份**表（登记的五样加每一格现在的值）：客户端拿到的是改完之后的整份设置，不必自己把
 * 那一格叠到手里的快照上 —— 叠法一旦漏掉一格，界面就安静地显示旧值。
 *
 * `settings.set` 的 `value` 给 `null` 就是**恢复默认**：那一格从文件里删掉，不是往文件里写一个默认值
 * （`TRD.md` §18.3）。`null` 不会是任何一格的值：登记里只有开关、数、一列里的一个，三样都不是它。
 *
 * 校验与生效都在宿主这一侧（同一条用户决策）：值合不合登记由设置那一域判（`Settings.write`），不合格
 * 就拒（`invalid-params` / `input-invalid`）；收了的，下一件事就读得到新值 —— 没有「保存」键。
 *
 * 界面照登记表长出来：客户端的每一行都是这份表长出来的（类型 → 控件、取值集合 → 下拉或开关、一句人话
 * → 说明、默认值 → 「恢复默认」），客户端不为某一格手写一行界面。
 */
import { z } from "zod";

import type { App } from "../app/App.js";
import { procedure, type HandlersOf } from "../link/Procedures.js";

const settingRowSchema = z.object({
  key: z.string(),
  type: z.enum(["boolean", "number", "string"]),
  values: z.array(z.string()).optional(),
  default: z.unknown(),
  label: z.string(),
  value: z.unknown(),
});

/** 出参：整份表（与 `settings.get` 同形） */
const settingsResult = z.object({ settings: z.array(settingRowSchema) });

export const settingsProcedures = {
  "settings.get": procedure({ kind: "query", input: z.void(), output: settingsResult }),

  /**
   * 写一格，或者删一格（`value` 给 `null`）。
   *
   * `value` 必给（`undefined` 不算「恢复默认」）：少给那一格多半是调用方写坏了，而「我以为在删、
   * 其实少传了一个字段」这种事应该是入参不成立，不是一次安静的删除。
   */
  "settings.set": procedure({
    kind: "mutation",
    input: z.object({
      key: z.string(),
      value: z.unknown().refine((one) => one !== undefined, "value is required"),
    }),
    output: settingsResult,
  }),
} as const;

export function settingsHandlers(app: App): HandlersOf<typeof settingsProcedures> {
  return {
    "settings.get": () => ({ settings: [...app.settings.rows()] }),

    "settings.set": async ({ key, value }) => {
      if (value === null) await app.settings.reset(key);
      else await app.settings.write(key, value);
      return { settings: [...app.settings.rows()] };
    },
  };
}
