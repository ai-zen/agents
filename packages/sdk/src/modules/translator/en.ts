export const en: Record<string, string> = {
  "本次请求未发送：输入使用了 {used} tokens，超过防护阈值 {guard}。请更换模型、交接本会话或清空历史后重试。":
    "This request was not sent: the input used {used} tokens, exceeding the guard threshold of {guard}. Switch models, hand off this session, or clear the history, then try again.",

  "助手定义「{name}」已更新，本会话将按新定义重新加载：正在运行的回合会中断，已排队的消息会保留，重新加载后继续运行。新的提示词只对之后新建的会话生效，本会话的提示词保持不变。":
    'The agent definition "{name}" has been updated and this session will be reloaded with the new definition: the running round will be interrupted; queued messages are kept and will continue after the reload. The new prompt applies only to sessions created afterwards; this session keeps its current prompt.',
  "助手定义已更新，本会话将按新定义重新加载：正在运行的回合会中断，已排队的消息会保留，重新加载后继续运行。新的提示词只对之后新建的会话生效，本会话的提示词保持不变。":
    "The agent definition has been updated and this session will be reloaded with the new definition: the running round will be interrupted; queued messages are kept and will continue after the reload. The new prompt applies only to sessions created afterwards; this session keeps its current prompt.",

  "数据库格式已升级：「{file}」中的旧数据库已归档到「{archived}」，新数据库为空（旧历史未迁移）":
    'The database format was upgraded: the old database in "{file}" was archived to "{archived}", and the new database is empty (the old history was not migrated)',

  "无法读取「{path}」，已将其改名归档为「{archived}」，并写回出厂默认值":
    'Could not read "{path}"; it was renamed to "{archived}" for archival, and the factory default was written back',
  "；": "; ",
  "。": ".",

  "交接文档已写入 {path}": "The handoff document has been written to {path}",
  "交接文档已写入 {path}；记忆已转移，原记忆保留为存档会话 {sessionId}":
    "The handoff document has been written to {path}; memory was transferred, and the previous memory is kept as the archived session {sessionId}",
  "交接已取消：本会话未产出文档": "Handoff cancelled: this session produced no document",
  "交接已取消：本会话未产出文档（{reason}）":
    "Handoff cancelled: this session produced no document ({reason})",
  "交接失败：{reason}": "Handoff failed: {reason}",

  请选择交接方式: "Choose a handoff method",
  "自交接：在当前会话中继续撰写交接文档":
    "Self handoff: continue writing the handoff document in this session",
  "独立交接：另起一次调用撰写交接文档":
    "Separate handoff: write the handoff document in a separate call",
  "不交接：保持当前状态": "No handoff: keep the session as it is",

  "没有 id 为 {formId} 的表单在等待答复（可能已经答复过）":
    'No form with id "{formId}" is awaiting an answer (it may have been answered already)',
  "表单「{formId}」的答复不符合要求：{reason}":
    'The answer to form "{formId}" does not satisfy the form: {reason}',

  "会话发生错误，错误现场已写入 {path}：其中包含出错时的消息与错误信息。":
    "The session encountered an error; a crash capture was written to {path}, containing the messages at the time of the failure and the error.",

  "插件「{id}」未安装：清单不是 JSON 对象":
    'Plugin "{id}" was not installed: the manifest is not a JSON object',
  "插件「{id}」未安装：清单中的 id（{declared}）与目录名不一致。插件 id 以目录名为准，两者不一致时不会安装":
    'Plugin "{id}" was not installed: the id in the manifest ({declared}) does not match the directory name. The directory name is authoritative, so the plugin is not installed when the two differ',
  "插件「{id}」未安装：清单缺少 entry（入口模块相对插件目录的路径，必填）":
    'Plugin "{id}" was not installed: the manifest is missing entry (the entry module path relative to the plugin directory; required)',
  "插件「{id}」未安装：清单中的 entry「{entry}」是绝对路径，必须使用相对插件目录的路径":
    'Plugin "{id}" was not installed: the entry "{entry}" in the manifest is an absolute path; it must be relative to the plugin directory',
  "插件「{id}」未安装：清单中的 entry「{entry}」指向插件目录之外":
    'Plugin "{id}" was not installed: the entry "{entry}" in the manifest points outside the plugin directory',
  "插件「{id}」未安装：清单中的 requires 必须是插件 id 列表（字符串数组）":
    'Plugin "{id}" was not installed: requires in the manifest must be a list of plugin ids (an array of strings)',
  "插件「{id}」未安装：该目录中没有 plugin.json":
    'Plugin "{id}" was not installed: this directory has no plugin.json',
  "插件「{id}」未安装：无法读取「{file}」：{why}":
    'Plugin "{id}" was not installed: could not read "{file}": {why}',
  "插件「{id}」未安装：「{file}」不是有效的 JSON：{why}":
    'Plugin "{id}" was not installed: "{file}" is not valid JSON: {why}',
  "插件「{id}」未安装：无法加载入口「{entry}」：{why}":
    'Plugin "{id}" was not installed: could not load the entry "{entry}": {why}',
  "插件「{id}」未安装：「{entry}」的默认导出不是同步的 install(app) 函数，也不是包含 install 函数的对象":
    'Plugin "{id}" was not installed: the default export of "{entry}" is not a synchronous install(app) function, nor an object containing an install function',
  "插件「{id}」未安装：该 id 已是出厂插件，用户目录中的同名插件不会覆盖它":
    'Plugin "{id}" was not installed: that id is already a factory plugin, so the plugin with the same name in the user directory does not replace it',
  "插件「{id}」未安装：{why}": 'Plugin "{id}" was not installed: {why}',
  "插件「{id}」未启动：{why}": 'Plugin "{id}" did not start: {why}',
  "插件「{id}」未安装：它依赖的插件「{needs}」未安装（当前层级没有该插件、已被禁用，或加载失败）":
    'Plugin "{id}" was not installed: the required plugin "{needs}" is not installed (this layer has no such plugin, it is disabled, or it failed to load)',
  "无法读取「{file}」：{why}": 'Could not read "{file}": {why}',
  "「{file}」不是有效的 JSON：{why}": '"{file}" is not valid JSON: {why}',
  '「{file}」的结构不符合要求：应为 { "disabled": ["id", …] }':
    '"{file}" has an invalid structure: expected { "disabled": ["id", …] }',
};
