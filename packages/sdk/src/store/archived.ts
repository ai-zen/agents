/**
 * 「旧格式的库被留档了」这条事实的形状，以及折给用户看的那一句。
 *
 * 它由存储侧产出、由根在起来那一刻折成一条全局通知：一份库被换掉的当口，用户手里的会话全在不在了，
 * 只有通知域能说这件事（stderr 那一句他看不见）。
 * 单独一份、不放 `SqliteStore.ts`：根要 import 这条句子的构造函数，而 `SqliteStore.ts` 会拖进
 * `node:sqlite` —— 只装内存存储的那条路不该因为一句文案把库驱动也引进来。
 */
import type { Translator } from "../modules/translator/index.js";
import type { NewNotice } from "../modules/notice/Notices.js";

/** 一条通知的业务码：文案改了它不动，客户端按它分支 */
export const DATABASE_ARCHIVED_NOTICE_CODE = "database_archived";

/**
 * 打开库那一刻把旧格式的那一份改名留档了。
 *
 * `file` 是库文件本来的路径（新库还在这个位置上），`archived` 是残骸的新名字。两格都要：只说「留档了」
 * 而不给路径，用户找不回去；只说残骸而不说本来的位置，他不知道自己打开的是哪一份。
 */
export interface ArchivedDatabase {
  readonly file: string;
  readonly archived: string;
}

/**
 * 折成一条全局通知（`sessionId` 不给）：它不属于任何一段会话，重启之后也要还在，所以是永久的一条。
 * 句子写成成品，客户端拿到就上屏 —— 不说「格式不兼容」这类只有开发者看得懂的话，只说三件事：
 * 换过了、旧的在哪儿、新的今天是空的。
 *
 * 翻译口由调用方递进来（根在起来那一刻递的是 `app.translator.t`，`TRD.md` §3.1 那一格）：这一份是
 * 纯函数，不自己去问配置，也不认识根。
 */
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
