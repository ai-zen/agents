import type { App } from "../../app/App.js";
import { staticToolSource, type Source } from "../workspace/Sources.js";
import { createPeerSessionTools } from "./peerSessionTools.js";

export type PeerSessionDeps = Pick<App, "sessions" | "agents">;

export function peerSessionSource(app: PeerSessionDeps): Source {
  return staticToolSource(
    {
      id: "peer-sessions",
      requires: "sessions",
      create: (deps: PeerSessionDeps) => createPeerSessionTools(deps),
    },
    app,
  );
}
