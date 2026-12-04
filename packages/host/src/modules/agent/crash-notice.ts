import type { Translator } from "../i18n/index.js";
import type { NoticeService } from "../notice/service.js";

/**
 * 转储那条通知的码。客户端按它做条件判断（比如把这条挪到输入框上方），文案改几次这一格不动。
 */
export const CRASH_DUMP_NOTICE_CODE = "crash_dump";

export interface CrashNoticeDeps {
  readonly notices: NoticeService;
  readonly t: Translator;
  /** 这一段还在不在：通知挂在 `sessionId` 名下，行没了会撞外键 */
  readonly sessionExists: (sessionId: string) => boolean;
  /** 推通知失败的去处（宿主日志）：这条路在失败事实的派发栈上，没有人接得住异常 */
  readonly onError: (error: unknown, what: string) => void;
}

/**
 * 出错那一刻告诉用户：现场在哪。
 *
 * 转储自己只把路径写进宿主日志，而客户端收不到宿主日志 —— 界面上那句「出错」之外没有第二个入口
 * 能让人知道磁盘上有一份可以复盘的东西。这里就是那一句。
 *
 * 一段会话只留一条：端点坏了会让同一句话连撞十几次，每次各落一份文件。逐次推的话通知栏被同一个
 * 意思刷满，而保留策略只留最近几份，先推出去的那几条还会指向已经被删掉的文件。所以新的一份落盘
 * 之后先把这段会话上一条摘掉、再推这一条：界面上永远只有一条，而它指的那个文件还在。
 */
export class CrashNotice {
  constructor(private readonly deps: CrashNoticeDeps) {}

  /** 一份现场写下去了：它在 `file` 这个路径上 */
  announce(sessionId: string, file: string): void {
    try {
      // 会话在这一刻已经被删掉：那一段不在了，也就没有要告知的人
      if (!this.deps.sessionExists(sessionId)) return;

      // 只为替换掉上一条：别的码的通知（护栏、交接、起名失败）与这份现场无关，一条都不动
      for (const previous of this.deps.notices.listBySession(sessionId)) {
        if (previous.code !== CRASH_DUMP_NOTICE_CODE) continue;
        this.deps.notices.clearOne(previous.id);
      }

      this.deps.notices.push({
        level: "warning",
        code: CRASH_DUMP_NOTICE_CODE,
        sessionId,
        // 永久留到用户自己清：路径是事后才用得到的，几秒就消失的一条等于没给
        durationMs: null,
        message: this.deps.t(
          "这一段出错了，现场写在了 {path}：里面是这次发出去的请求与失败那一刻的消息。",
          { path: file },
        ),
      });
    } catch (error) {
      this.deps.onError(error, "crash-notice");
    }
  }
}
