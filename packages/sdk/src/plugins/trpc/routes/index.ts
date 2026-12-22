import { acpRoutes } from "../../acp/controller.js";
import { assetRoutes } from "./asset.js";
import { definitionRoutes } from "./definition.js";
import { formRoutes } from "./form.js";
import { hostRoutes } from "./host.js";
import { modelsRoutes } from "./models.js";
import { noticeRoutes } from "./notice.js";
import { oneShotRoutes } from "./oneShot.js";
import { pluginsRoutes } from "./plugins.js";
import { sessionRoutes } from "./session.js";
import { settingsRoutes } from "./settings.js";
import { workspaceRoutes } from "./workspace.js";
import type { HostRoutes } from "../t.js";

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
  pluginsRoutes,
  hostRoutes,
  acpRoutes,
] as const satisfies readonly HostRoutes[];
