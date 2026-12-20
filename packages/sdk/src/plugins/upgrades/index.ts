import type { App } from "../../app/App.js";
import type { Plugin } from "../../app/Plugin.js";
import { pathsFor } from "../../host/paths.js";
import { Upgrades, registryHasVersion } from "./Upgrades.js";
import { upgradesHandlers, upgradesProcedures } from "./procedures.js";

export { HOST_PACKAGE, UPGRADE_EXIT_CODE, Upgrades, registryHasVersion } from "./Upgrades.js";
export { upgradesHandlers, upgradesProcedures } from "./procedures.js";

export interface UpgradesOptions {

  readonly requestExit: (code: number) => void;
}

export function upgrades(options: UpgradesOptions): Plugin {
  return {
    id: "upgrades",
    install(app: App): void {
      const service = new Upgrades({
        versionPinFile: pathsFor(app.paths.dataRoot).versionPinFile,
        installedVersion: () => app.versions.host,
        requestExit: options.requestExit,

        registryHas: (version) => registryHasVersion(version, app),
      });

      app.provide("upgrades", () => service);

      app.routes.register(upgradesProcedures, upgradesHandlers(service));
    },
  };
}
