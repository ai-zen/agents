import type { App } from "../../app/App.js";
import type { Plugin } from "../../app/Plugin.js";
import { definitionRoutes } from "../trpc/routes/definition.js";
import { Definitions } from "./Definitions.js";

export { Definitions } from "./Definitions.js";
export type { AgentDefinitionRead, DefinitionsDeps } from "./Definitions.js";
export { DEFINITION_RELOADED_NOTICE_CODE, reloadDefinition } from "./reload.js";
export { DENY_ALL, dimensionSchema, permissionsIn, verdictOf } from "./Permissions.js";
export type { Dimension, PermissionNames, Permissions } from "./Permissions.js";
export type { AgentDefinition, AgentDefinitionRow } from "./records.js";
export { definitionRoutes } from "../trpc/routes/definition.js";

export class DefinitionsPlugin implements Plugin {
  readonly id = "definitions";

  async install(app: App): Promise<void> {
    const definitions = new Definitions(app);

    app.definitions = definitions;
    await definitions.load();

    app.routes.push(definitionRoutes);
  }

  uninstall(app: App): void {
    app.definitions = undefined;
  }
}
