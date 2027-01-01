import type { Translator } from "../app/translator/index.js";
import type { NewNotice } from "../plugins/notice/Notices.js";

const DATABASE_ARCHIVED_NOTICE_CODE = "database-archived";

export interface ArchivedDatabase {
  readonly file: string;
  readonly archived: string;
}

export function databaseArchivedNotice(archived: ArchivedDatabase, t: Translator): NewNotice {
  return {
    level: "warning",
    code: DATABASE_ARCHIVED_NOTICE_CODE,
    duration_ms: null,
    message: t(
      'The database format was upgraded: the old database in "{file}" was archived to "{archived}", and the new database is empty (the old history was not migrated)',
      { file: archived.file, archived: archived.archived },
    ),
  };
}
