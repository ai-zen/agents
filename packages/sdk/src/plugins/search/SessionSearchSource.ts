import { StaticToolSource } from "../workspace/Sources.js";
import { createSessionSearchTools, type SessionSearchDeps } from "./sessionSearchTools.js";

export class SessionSearchSource extends StaticToolSource<SessionSearchDeps> {
  constructor(app: SessionSearchDeps) {
    super(
      {
        id: "session-search",
        requires: "sessions",
        create: (deps: SessionSearchDeps) => createSessionSearchTools(deps),
      },
      app,
    );
  }
}
