import type { Translator } from "../modules/translator/index.js";
import type { NewNotice } from "../modules/notice/Notices.js";

export const DATABASE_ARCHIVED_NOTICE_CODE = "database_archived";

export interface ArchivedDatabase {
  readonly file: string;
  readonly archived: string;
}

export function databaseArchivedNotice(archived: ArchivedDatabase, t: Translator): NewNotice {
  return {
    level: "warning",
    code: DATABASE_ARCHIVED_NOTICE_CODE,
    durationMs: null,
    message: t(
      "库格式升级了：「{file}」里的旧库已留档在「{archived}」，新库是空的（旧的历史没有搬过来）",
      { file: archived.file, archived: archived.archived },
    ),
  };
}
