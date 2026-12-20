export const en: Record<string, string> = {
  "这一次请求没有发出去：输入用了 {used} tokens，超过了防护阈值 {guard}。换模型、把这个会话交接出去或者清掉历史之后可以接着试。":
    "This request was not sent: the input used {used} tokens, above the guard threshold of {guard}. Switch the model, hand this session off, or clear the history, then try again.",

  "助手定义「{name}」改过了，这一段会话会按新定义重装：正在跑的那个回合会中断，排着队的那几句话还在，重装完接着跑。新的提示词只对之后新开的会话生效，这个会话的提示词不变。":
    'The agent definition "{name}" changed and this session is reloaded with it: the running round is interrupted, the queued messages are still there and run after the reload. The new prompt applies to sessions created afterwards; the prompt of this session stays as it is.',
  "这条助手定义改过了，这一段会话会按新定义重装：正在跑的那个回合会中断，排着队的那几句话还在，重装完接着跑。新的提示词只对之后新开的会话生效，这个会话的提示词不变。":
    "This agent definition changed and this session is reloaded with it: the running round is interrupted, the queued messages are still there and run after the reload. The new prompt applies to sessions created afterwards; the prompt of this session stays as it is.",

  "库格式升级了：「{file}」里的旧库已留档在「{archived}」，新库是空的（旧的历史没有搬过来）":
    'The database format was upgraded: the old database in "{file}" is archived at "{archived}"; the new database is empty, the old history was not carried over',

  "「{path}」读不出来，已改名留档为「{archived}」，并按出厂默认写回":
    '"{path}" could not be read; it was renamed to "{archived}" and the factory default was written back',
  "；": "; ",
  "。": ".",

  "交接文档已写到 {path}": "The handoff document is at {path}",
  "交接文档已写到 {path}；记忆已换手，旧记忆成为存档会话 {sessionId}":
    "The handoff document is at {path}; the memory was swapped and the old one is now the archived session {sessionId}",
  "交接已取消：这个会话没有产出文档":
    "The handoff was cancelled: this session produced no document",
  "交接已取消：这个会话没有产出文档（{reason}）":
    "The handoff was cancelled: this session produced no document ({reason})",
  "交接失败：{reason}": "Handoff failed: {reason}",

  "用哪种方式交接？": "How should this session be handed off?",
  "自交接：在这段会话里接着写交接文档":
    "Self handoff: keep writing the handoff document in this session",
  "独立交接：另起一次调用写交接文档":
    "Separate handoff: write the handoff document in its own call",
  "不交接：保持现状": "No handoff: leave the session as it is",

  "没有一张 id 为 {formId} 的表在等答复（可能已经答过了）":
    'No form with id "{formId}" is waiting for an answer (it may have been answered already)',
  "表单 {formId} 的答案不合这张表：{reason}":
    'The answer to form "{formId}" does not fit the form: {reason}',

  "这个会话出错了，现场写在了 {path}：里面是出错那一刻的消息与那一条错误。":
    "This session failed; the capture is at {path}: it holds the messages at the moment of the failure and the error.",

  "插件「{id}」没有装：清单不是一份 JSON 对象":
    'Plugin "{id}" was not installed: its manifest is not a JSON object',
  "插件「{id}」没有装：清单里的 id（{declared}）与目录名不一致：id 只认目录名，两处写不一样的就不装":
    'Plugin "{id}" was not installed: the manifest id ({declared}) does not match the directory name; the id is the directory name only, so a manifest that says otherwise is skipped',
  "插件「{id}」没有装：清单里缺 entry（入口模块相对这个目录的路径，必填）":
    'Plugin "{id}" was not installed: the manifest has no entry (the path of the entry module relative to this directory; required)',
  "插件「{id}」没有装：清单里的 entry「{entry}」是一个绝对路径：它得是相对这个目录的路径":
    'Plugin "{id}" was not installed: entry "{entry}" is an absolute path; it has to be relative to this directory',
  "插件「{id}」没有装：清单里的 entry「{entry}」指到了插件目录之外":
    'Plugin "{id}" was not installed: entry "{entry}" points outside the plugin directory',
  "插件「{id}」没有装：清单里的 requires 得是一列插件 id（字符串）":
    'Plugin "{id}" was not installed: requires has to be a list of plugin ids (strings)',
  "插件「{id}」没有装：这个目录里没有 plugin.json":
    'Plugin "{id}" was not installed: this directory has no plugin.json',
  "插件「{id}」没有装：读不出「{file}」：{why}":
    'Plugin "{id}" was not installed: cannot read "{file}": {why}',
  "插件「{id}」没有装：「{file}」不是一份 JSON：{why}":
    'Plugin "{id}" was not installed: "{file}" is not JSON: {why}',
  "插件「{id}」没有装：入口「{entry}」加载不了：{why}":
    'Plugin "{id}" was not installed: the entry "{entry}" could not be loaded: {why}',
  "插件「{id}」没有装：「{entry}」的默认导出不是同步的 install(app) 函数（也不是带 install 函数的对象）":
    'Plugin "{id}" was not installed: "{entry}" does not default-export a synchronous install(app) function (nor an object carrying an install function)',
  "插件「{id}」没有装：这一个 id 已经是出厂插件，用户目录里那个插件不顶替它":
    'Plugin "{id}" was not installed: that id is already a factory plugin, so the one in the user directory is not put in its place',
  "插件「{id}」没有装：{why}": 'Plugin "{id}" was not installed: {why}',
  "插件「{id}」没有装：它要的「{needs}」没有装上（这一层没有这个插件、它被停用了，或者它自己也没装上）":
    'Plugin "{id}" was not installed: the "{needs}" it requires is not installed (this layer has no such plugin, it is disabled, or it failed too)',
  "读不出「{file}」：{why}": 'Cannot read "{file}": {why}',
  "「{file}」不是一份 JSON：{why}": '"{file}" is not JSON: {why}',
  '「{file}」的形状不对：要的是 { "disabled": ["id", …] }':
    '"{file}" is the wrong shape: expected { "disabled": ["id", …] }',
};
