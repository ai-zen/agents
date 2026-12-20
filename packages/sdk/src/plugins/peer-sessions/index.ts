import type { App } from "../../app/App.js";
import type { Plugin } from "../../app/Plugin.js";
import { peerSessionSource } from "./PeerSessionSource.js";

export const peerSessions: Plugin = {
  id: "peer-sessions",
  install(app: App): void {
    app.sources.register(peerSessionSource(app));
  },
};
