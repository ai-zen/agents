import type { Translator } from "../modules/translator/index.js";
import type { NewNotice } from "../modules/notice/Notices.js";

export const DATABASE_ARCHIVED_NOTICE_CODE = "database-archived";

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
      "数据库格式已升级：「{file}」中的旧数据库已归档到「{archived}」，新数据库为空（旧历史未迁移）",
      { file: archived.file, archived: archived.archived },
    ),
  };
}
