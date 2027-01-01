import type { AcpServe } from "../plugins/acp/AcpServe.js";
import type { AsyncTasks } from "../plugins/async-tasks/AsyncTasks.js";
import type { Assets } from "../plugins/asset/Assets.js";
import type { Credentials } from "../plugins/credentials/Credentials.js";
import type { Agents } from "../plugins/agents/Agents.js";
import type { Forms } from "../plugins/form/registry.js";
import type { Guard } from "../plugins/guard/Guard.js";
import type { Handoff } from "../plugins/handoff/Handoff.js";
import type { Mcp } from "../plugins/mcp/Mcp.js";
import type { Models } from "../plugins/models/Models.js";
import type { Notices } from "../plugins/notice/Notices.js";
import type { Schedules } from "../plugins/schedules/Schedules.js";
import type { Search } from "../plugins/search/Search.js";
import type { Sessions } from "../plugins/session/Sessions.js";
import type { Settings } from "../plugins/settings/Settings.js";
import type { TrpcServe } from "../plugins/trpc/TrpcServe.js";
import type { Upgrades } from "../plugins/upgrades/Upgrades.js";
import type { UserPlugins } from "../plugins/user-plugins/UserPlugins.js";
import type { Workspaces } from "../plugins/workspace/Workspaces.js";
import type { Blobs, Store } from "../store/Store.js";

export interface ServiceMap {
  store: Store;
  blobs: Blobs;
  assets: Assets;
  settings: Settings;
  agents: Agents;
  forms: Forms;
  models: Models;
  notices: Notices;
  schedules: Schedules;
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
  asyncTasks: AsyncTasks;
  userPlugins: UserPlugins;
}

export type ServiceName = keyof ServiceMap;

// images 不在其中：它是配置生成的视图，不是插件装上的服务。
export const SERVICE_NAMES = [
  "store",
  "blobs",
  "assets",
  "settings",
  "agents",
  "forms",
  "models",
  "notices",
  "schedules",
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
  "asyncTasks",
  "userPlugins",
] as const satisfies readonly ServiceName[];

type ListedService = (typeof SERVICE_NAMES)[number];
const allServicesListed: Exclude<ServiceName, ListedService> extends never ? true : never = true;
void allServicesListed;
