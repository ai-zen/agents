/** 核心过程表：必装的那一组，静态可核。模块的过程按模块注册，运行期再并进路由器。 */
import type { App } from "../app/App.js";
import { sessionHandlers, sessionProcedures } from "../session/procedures.js";
import { workspaceHandlers, workspaceProcedures } from "../workspace/procedures.js";
import type { HandlersOf } from "./Procedures.js";

export const coreProcedures = { ...workspaceProcedures, ...sessionProcedures } as const;

export type CoreProcedures = typeof coreProcedures;

/**
 * 核心表的实现：键由 CoreProcedures 定，表上少一个名字这里就编不过。
 * 这里会出什么错：表上添一条而这里没跟上，返回值缺那个键，编译器直接报。
 */
export function coreHandlers(app: App): HandlersOf<CoreProcedures> {
  return {
    ...workspaceHandlers(app),
    ...sessionHandlers(app),
  } satisfies HandlersOf<CoreProcedures>;
}
