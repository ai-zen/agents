import { acpRoutes } from "../../acp/controller.js";
import { assetRoutes } from "./asset.js";
import { definitionRoutes } from "./definition.js";
import { formRoutes } from "./form.js";
import { guardRoutes } from "./guard.js";
import { handoffRoutes } from "./handoff.js";
import { hostRoutes } from "./host.js";
import { mcpRoutes } from "./mcp.js";
import { modelsRoutes } from "./models.js";
import { noticeRoutes } from "./notice.js";
import { oneShotRoutes } from "./oneShot.js";
import { pluginsRoutes } from "./plugins.js";
import { searchRoutes } from "./search.js";
import { sessionRoutes } from "./session.js";
import { settingsRoutes } from "./settings.js";
import { upgradesRoutes } from "./upgrades.js";
import { workspaceRoutes } from "./workspace.js";
import type { HostRoutes } from "../t.js";

// 不是域路由：`hostRoutesOf(app)` 一直带着这一张。
export const trpcRoutes = [hostRoutes] as const satisfies readonly HostRoutes[];

// 全部随包路由表：客户端类型与 `createHostApiRouter()` 默认参用它；运行时由各插件推。
export const builtinRoutes = [
  modelsRoutes,
  settingsRoutes,
  definitionRoutes,
  workspaceRoutes,
  sessionRoutes,
  oneShotRoutes,
  noticeRoutes,
  assetRoutes,
  formRoutes,
  searchRoutes,
  ...trpcRoutes,
  pluginsRoutes,
  acpRoutes,
  handoffRoutes,
  guardRoutes,
  mcpRoutes,
  upgradesRoutes,
] as const satisfies readonly HostRoutes[];
