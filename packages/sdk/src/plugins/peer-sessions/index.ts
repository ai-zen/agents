import type { App } from "../../app/App.js";
import type { Plugin } from "../../app/Plugin.js";
import { peerSessionSource } from "./PeerSessionSource.js";

export class PeerSessionsPlugin implements Plugin {
  readonly id = "peer-sessions";
  readonly needs = ["agents", "models"] as const;

  install(app: App): void {
    app.sources.register(peerSessionSource(app));
  }
}
