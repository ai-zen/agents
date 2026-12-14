/**
 * 英文文案。键就是那句中文原文，值是对应的英文。
 *
 * 用原文当键，是为了不另维护一份键清单：多一份清单，就多一份会和原文对不上的账
 * （旧版同一句，`reference/agents/packages/host/src/modules/i18n/en.ts:1-7`）。
 * 代价是改一个中文字就失配，所以缺译文时回落成原文、记一行，不抛。
 *
 * 这一份只收这一轮真的接上的那些句子（通知域那一条线上的六处产生点）。以后接一处，加一条；
 * 「将来可能用到」的不收 —— 词典里没人用得到的键，读它的人会以为它还在用
 * （旧版吃过这一口：一次清点里 10 条孤儿）。
 *
 * 两处标点也在这里：一份坏文件可能不止一份，那几句要拼成一句，而分隔符与句号在两种语言里不是一个
 * 字符。把它们当成两个极短的键，比在产生处判一次语言少一处漏洞。
 */
export const en: Record<string, string> = {
  // 硬线撞线（`shared/hardLine.ts` 的 `blockedSentence`：那句既是拒这一次请求的理由，也是那一条通知的正文）
  "这一次请求没有发出去：输入用了 {used} tokens，超过了防护阈值 {guard}。换模型、把这一段交接出去或者清掉历史之后可以接着试。":
    "This request was not sent: the input used {used} tokens, above the guard threshold of {guard}. Switch the model, hand this session off, or clear the history, then try again.",

  // 定义改过之后的重装（`definition/reload.ts`）：念得出名字与念不出名字两档
  "助手定义「{name}」改过了，这一段会话会按新定义重装：正在跑的那一轮会中断，排着队的那几句话还在，重装完接着跑。":
    'The agent definition "{name}" changed and this session is reloaded with it: the running round is interrupted, the queued messages are still there and run after the reload.',
  "这条助手定义改过了，这一段会话会按新定义重装：正在跑的那一轮会中断，排着队的那几句话还在，重装完接着跑。":
    "This agent definition changed and this session is reloaded with it: the running round is interrupted, the queued messages are still there and run after the reload.",

  // 旧格式的库被留档（`store/archived.ts`）
  "库格式升级了：「{file}」里的旧库已留档在「{archived}」，新库是空的（旧的历史没有搬过来）":
    'The database format was upgraded: the old database in "{file}" is archived at "{archived}"; the new database is empty, the old history was not carried over',

  // 坏文件恢复出厂（`config/bootstrap.ts`）：一份一条，再用下面两处标点拼成一句
  "「{path}」读不出来，已改名留档为「{archived}」，并按出厂默认写回":
    '"{path}" could not be read; it was renamed to "{archived}" and the factory default was written back',
  "；": "; ",
  "。": ".",

  // 交接那一趟的三个结局（`handoff/Document.ts` 与 `handoff/Auto.ts`）
  "交接文档已写到 {path}": "The handoff document is at {path}",
  "交接文档已写到 {path}；记忆已换手，旧记忆成为存档会话 {sessionId}":
    "The handoff document is at {path}; the memory was swapped and the old one is now the archived session {sessionId}",
  "交接已取消：这一段没有产出文档": "The handoff was cancelled: this session produced no document",
  "交接已取消：这一段没有产出文档（{reason}）":
    "The handoff was cancelled: this session produced no document ({reason})",
  "交接失败：{reason}": "Handoff failed: {reason}",

  // 撞软线那张三选一的表（`handoff/Ask.ts`）：标题一句、三个候选各一句。候选文案在产生那一刻渲染
  // 成成品句子（`form/types.ts` 的 `enumNames`），所以它们是键，不是「值 + 文案键」
  "用哪种方式交接？": "How should this session be handed off?",
  "自交接：在这段会话里接着写交接文档":
    "Self handoff: keep writing the handoff document in this session",
  "独立交接：另起一次调用写交接文档":
    "Separate handoff: write the handoff document in its own call",
  "不交接：保持现状": "No handoff: leave the session as it is",

  // 表单那两条的错误句子（`form/registry.ts`）：拿不到那张表、答案不合那张表
  "没有一张 id 为 {formId} 的表在等答复（可能已经答过了）":
    'No form with id "{formId}" is waiting for an answer (it may have been answered already)',
  "表单 {formId} 的答案不合这张表：{reason}":
    'The answer to form "{formId}" does not fit the form: {reason}',

  // 崩溃现场那一条通知（`plugins/crash/index.ts`）：那个路径是用户事后才用得到的东西
  "这一段出错了，现场写在了 {path}：里面是出错那一刻的消息与那一条错误。":
    'This session failed; the capture is at {path}: it holds the messages at the moment of the failure and the error.',
};
