import type { App } from "../../app/App.js";
import type { Plugin } from "../../app/Plugin.js";
import { sessionRoutes } from "../trpc/routes/session.js";
import { Sessions } from "./Sessions.js";

export { Sessions } from "./Sessions.js";
export type { RowChange, RunOnceRequest, SessionsDeps } from "./Sessions.js";
export { Session } from "./Session.js";
export type { SessionDeps } from "./Session.js";
export {
  sessionRowSchema,
  sessionViewSchema,
  sessionWireRowOf,
  sessionWireRowSchema,
} from "./records.js";
export type { SessionNameSource, SessionRow, SessionView, SessionWireRow } from "./records.js";
export { lastPromptTokens } from "./usage.js";
export { EXCERPT_CHARS, lastAssistantAnswer, lastAssistantExcerpt } from "./excerpt.js";
export { titleOutcomeSchema } from "./title.js";
export type { TitleOutcome } from "./title.js";
export { sessionToolsSchema, TOOLS_CHANGED_SOURCE_LABEL } from "./tools.js";
export type { SessionTools } from "./tools.js";
export { sessionWatch, sessionWatchFrameSchema } from "./watch.js";
export type { SessionWatchFrame } from "./watch.js";
export {
  inboxEntrySchema,
  messageContentSchema,
  sessionUpdateFrameSchema,
  sessionUpdateSchema,
} from "./updates.js";
export type { SessionUpdate, SessionUpdateFrame, StopReason } from "./updates.js";
export {
  CREATE_SESSION_TOOL,
  POST_MESSAGE_TOOL,
  READ_SESSION_STATUS_TOOL,
  WAKE_SESSION_TOOL,
} from "./peers/names.js";
export type {
  PeerSessionActivity,
  PeerSessionCreated,
  PeerSessionPosted,
  PeerSessionRejectReason,
  PeerSessionSendRejectReason,
  PeerSessionStatus,
  PeerSessionWoken,
} from "./peers/names.js";
export { sessionRoutes } from "../trpc/routes/session.js";

/** 会话：`app.sessions` 与 `session.*` 路由表（含一次性调用 `session.runOnce`）归它。 */
export class SessionPlugin implements Plugin {
  readonly id = "session";

  install(app: App): void {
    app.sessions = new Sessions(app);

    app.routes.push(sessionRoutes);
  }

  uninstall(app: App): void {
    app.sessions?.dispose();
  }
}
