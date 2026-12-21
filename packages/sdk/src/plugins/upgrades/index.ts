import type { App } from "../../app/App.js";
import type { Plugin } from "../../app/Plugin.js";
import { pathsFor } from "../../app/paths.js";
import { Upgrades, registryHasVersion } from "./Upgrades.js";
import { upgradesRoutes } from "../trpc/routes/upgrades.js";

export { HOST_PACKAGE, UPGRADE_EXIT_CODE, Upgrades, registryHasVersion } from "./Upgrades.js";
export { upgradesRoutes } from "../trpc/routes/upgrades.js";

export interface UpgradesOptions {
  readonly requestExit: (code: number) => void;
}

export class UpgradesPlugin implements Plugin {
  readonly id = "upgrades";

  constructor(private readonly options: UpgradesOptions) {}

  install(app: App): void {
    const service = new Upgrades({
      versionPinFile: pathsFor(app.paths.dataRoot).versionPinFile,
      installedVersion: () => app.versions.host,
      requestExit: this.options.requestExit,
      registryHas: (version) => registryHasVersion(version, app),
    });

    app.upgrades = service;

    app.routes.push(upgradesRoutes);
  }

  start(app: App): void {
    app.upgrades?.start();
  }

  uninstall(app: App): void {
    app.upgrades?.close();
  }
}
