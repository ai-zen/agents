import type { App } from "../../app/App.js";
import type { Plugin } from "../../app/Plugin.js";
import { agentsRoutes } from "../trpc/routes/agents.js";
import { Agents } from "./Agents.js";

export { Agents } from "./Agents.js";
export type { AgentDefinitionRead, AgentsDeps } from "./Agents.js";
export { AGENT_RELOADED_NOTICE_CODE, reloadDefinition } from "./reload.js";
export { DENY_ALL, dimensionSchema, permissionsIn, verdictOf } from "./Permissions.js";
export type { Dimension, PermissionNames, Permissions } from "./Permissions.js";
export type { AgentDefinition, AgentDefinitionRow } from "./records.js";
export { agentsRoutes } from "../trpc/routes/agents.js";

export class AgentsPlugin implements Plugin {
  readonly id = "agents";

  async install(app: App): Promise<void> {
    const agents = new Agents(app);

    app.agents = agents;
    await agents.load();

    app.routes.push(agentsRoutes);
  }
}
