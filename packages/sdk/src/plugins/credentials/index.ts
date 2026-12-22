import type { App } from "../../app/App.js";
import type { Plugin } from "../../app/Plugin.js";
import { Credentials } from "./Credentials.js";

export { Credentials } from "./Credentials.js";
export type { CredentialsDeps } from "./Credentials.js";

export class CredentialsPlugin implements Plugin {
  readonly id = "credentials";

  install(app: App): void {
    app.credentials = new Credentials(app);
  }

  uninstall(app: App): void {
    app.credentials = undefined;
  }
}
