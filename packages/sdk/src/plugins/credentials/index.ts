import type { App } from "../../app/App.js";
import type { Plugin } from "../../app/Plugin.js";
import { Credentials } from "./Credentials.js";
import { credentialsRoutes } from "../trpc/routes/credentials.js";

export { Credentials } from "./Credentials.js";
export type { CredentialsDeps } from "./Credentials.js";
export { credentialsRoutes } from "../trpc/routes/credentials.js";

export class CredentialsPlugin implements Plugin {
  readonly id = "credentials";

  install(app: App): void {
    app.credentials = new Credentials(app);
    app.routes.push(credentialsRoutes);
  }
}
