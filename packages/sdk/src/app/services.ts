import type { AcpServe } from "../plugins/acp/AcpServe.js";
import type { AsyncTasks } from "../plugins/async-tasks/AsyncTasks.js";
import type { Assets } from "../plugins/asset/Assets.js";
import type { Config } from "../plugins/config/Config.js";
import type { Credentials } from "../plugins/credentials/Credentials.js";
import type { Definitions } from "../plugins/definitions/Definitions.js";
import type { Forms } from "../plugins/form/registry.js";
import type { Guard } from "../plugins/guard/Guard.js";
import type { Handoff } from "../plugins/handoff/Handoff.js";
import type { Mcp } from "../plugins/mcp/Mcp.js";
import type { Models } from "../plugins/models/Models.js";
import type { Notices } from "../plugins/notice/Notices.js";
import type { Search } from "../plugins/search/Search.js";
import type { Sessions } from "../plugins/session/Sessions.js";
import type { Settings } from "../plugins/settings/Settings.js";
import type { TrpcServe } from "../plugins/trpc/TrpcServe.js";
import type { Upgrades } from "../plugins/upgrades/Upgrades.js";
import type { Plugins } from "../plugins/user-plugins/Plugins.js";
import type { Workspaces } from "../plugins/workspace/Workspaces.js";
import type { Blobs, Store } from "../store/Store.js";

export interface ServiceMap {
  store: Store;
  blobs: Blobs;
  assets: Assets;
  settings: Settings;
  config: Config;
  definitions: Definitions;
  forms: Forms;
  models: Models;
  notices: Notices;
  sessions: Sessions;
  workspaces: Workspaces;
  credentials: Credentials;
  search: Search;
  handoff: Handoff;
  guard: Guard;
  mcp: Mcp;
  upgrades: Upgrades;
  acp: AcpServe;
  trpc: TrpcServe;
  tasks: AsyncTasks;
  plugins: Plugins;
}

export type ServiceName = keyof ServiceMap;

// images 不在其中：它是配置生成的视图，不是插件装上的服务。
export const SERVICE_NAMES = [
  "store",
  "blobs",
  "assets",
  "settings",
  "config",
  "definitions",
  "forms",
  "models",
  "notices",
  "sessions",
  "workspaces",
  "credentials",
  "search",
  "handoff",
  "guard",
  "mcp",
  "upgrades",
  "acp",
  "trpc",
  "tasks",
  "plugins",
] as const satisfies readonly ServiceName[];
