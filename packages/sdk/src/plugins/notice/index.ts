import type { App } from "../../app/App.js";
import type { Plugin } from "../../app/Plugin.js";
import { noticeRoutes } from "../trpc/routes/notice.js";
import { Notices } from "./Notices.js";

export { Notices } from "./Notices.js";
export type { NewNotice, NoticeDeps } from "./Notices.js";
export { noticeRowSchema } from "./records.js";
export type { NoticeLevel, NoticeRow } from "./records.js";
export { noticeRoutes } from "../trpc/routes/notice.js";

/** 通知：`app.notices` 与 `notice.*` 路由。启动通知也在插件装好之后才推得进去。 */
export class NoticePlugin implements Plugin {
  readonly id = "notice";

  install(app: App): void {
    app.notices = new Notices(app);

    app.routes.push(noticeRoutes);
  }

  uninstall(app: App): void {
    app.notices = undefined;
  }
}
