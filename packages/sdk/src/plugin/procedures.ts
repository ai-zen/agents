/**
 * 插件那一对过程（`TRD.md` §6.6）：读一份表 `plugins.list`，改一颗的启停 `plugins.setEnabled`。
 *
 * 两条都在**核心表**上，不归任何模块：插件管理是宿主的基础能力，任何装配都有（与 `settings.*` 同一档）。
 * 两条都交回**整份**表（与 `settings.get` / `settings.set` 同一个形状）：客户端拿到的是改完之后的整份，
 * 不必自己把那一行叠到手里的快照上。
 *
 * 为什么不是 `host.initialize` 里加一格清单：那一份快照只在连上那一次取，`setEnabled` 之后不会刷新；
 * 而且它报的是「这台宿主会什么」（`modules` / `procedures`），停用的与失败的插件不是那件事。它们在这里 ——
 * 每一行带 `enabled`（愿望）与 `state`（本次启动的结果），界面据此自己显示「已停用，重启宿主后生效」。
 *
 * 校验与生效都在宿主这一侧：三种错（不是用户插件 / 是出厂插件 / 状态表坏了）由
 * `plugin/Plugins.ts` 的 `setEnabled` 抛 `HostError`，这一层只转一遍。
 */
import { z } from "zod";

import type { App } from "../app/App.js";
import { procedure, type HandlersOf } from "../link/Procedures.js";

const pluginRowSchema = z.object({
  id: z.string(),
  origin: z.enum(["factory", "user"]),
  enabled: z.boolean(),
  state: z.enum(["installed", "disabled", "failed"]),
  reason: z.string().optional(),
});

/** 出参：这一台认识的每一颗插件（与 `plugins.list` 同形） */
const pluginsResult = z.object({ plugins: z.array(pluginRowSchema) });

export const pluginsProcedures = {
  "plugins.list": procedure({ kind: "query", input: z.void(), output: pluginsResult }),

  /** 写的是**愿望**：装 / 不装发生在下一次启动宿主那一趟，所以 `state` 这一趟不会跟着变 */
  "plugins.setEnabled": procedure({
    kind: "mutation",
    input: z.object({ id: z.string().min(1), enabled: z.boolean() }),
    output: pluginsResult,
  }),
} as const;

export function pluginsHandlers(app: App): HandlersOf<typeof pluginsProcedures> {
  return {
    "plugins.list": () => ({ plugins: [...app.plugins.rows()] }),

    "plugins.setEnabled": async ({ id, enabled }) => {
      await app.plugins.setEnabled(id, enabled);
      return { plugins: [...app.plugins.rows()] };
    },
  };
}
