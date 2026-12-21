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
  "插件「{id}」未安装：「{entry}」的默认导出不是 install(app) 函数，也不是包含 install 函数的对象":
    'Plugin "{id}" was not installed: the default export of "{entry}" is not an install(app) function, nor an object containing an install function',
  "插件「{id}」未安装：该 id 已是出厂插件，用户目录中的同名插件不会覆盖它":
    'Plugin "{id}" was not installed: that id is already a factory plugin, so the plugin with the same name in the user directory does not replace it',
  "插件「{id}」未安装：{why}": 'Plugin "{id}" was not installed: {why}',
  "插件「{id}」未安装：它依赖的插件「{needs}」未安装（当前层级没有该插件、已被禁用，或加载失败）":
    'Plugin "{id}" was not installed: the required plugin "{needs}" is not installed (this layer has no such plugin, it is disabled, or it failed to load)',
  "无法读取「{file}」：{why}": 'Could not read "{file}": {why}',
  "「{file}」不是有效的 JSON：{why}": '"{file}" is not valid JSON: {why}',
  '「{file}」的结构不符合要求：应为 { "disabled": ["id", …] }':
    '"{file}" has an invalid structure: expected { "disabled": ["id", …] }',

  "插件「{id}」的 uninstall 失败：{why}": 'The uninstall of plugin "{id}" failed: {why}',
  "无法取得「{lockFile}」上的 App 锁：另一个进程在同一时刻抢先取得了它":
    'Could not take the app lock at "{lockFile}": another process took it over at the same moment',
  "接管「{lockFile}」上无法读取的 App 锁：该锁没有指明任何存活的进程":
    'Taking over an unreadable app lock at "{lockFile}": it names no running process',
  "接管 pid {pid}（启动于 {startedAt}）留下的 App 锁：那个进程已经不存在了":
    "Taking over the app lock left by pid {pid} (started {startedAt}): that process is gone",
  "「{name}」的一个订阅者抛错：{why}": 'A subscriber of "{name}" threw: {why}',
  "无法将素材「{id}」上传到「{url}/files」：{why}":
    'Could not upload asset "{id}" to "{url}/files": {why}',
  "无法上传到「{url}」：无法连接端点（{why}）":
    'Could not upload to "{url}": cannot reach the endpoint ({why})',
  "无法上传到「{url}」：端点返回 HTTP {status} {text}":
    'Could not upload to "{url}": the endpoint answered HTTP {status} {text}',
  "无法上传到「{url}」：端点返回 HTTP {status} {text}：{body}":
    'Could not upload to "{url}": the endpoint answered HTTP {status} {text}: {body}',
  "无法从「{url}」的响应中读取 file id：响应内容为「{body}」":
    'Could not read a file id from the response of "{url}": the response body was "{body}"',
  "附件 {assetId} 已不存在（可能已被删除）":
    "Attachment {assetId} is gone (it may have been deleted)",
  "附件 {name} 已不存在：本宿主上没有它的字节（可能已被删除）":
    "Attachment {name} is gone: this host has no bytes for it (it may have been deleted)",
  "附件 {name} 没有随本次请求发出：当前模型不支持图片输入（请改用支持视觉的模型查看它）":
    "Attachment {name} was not sent: the current model does not support image input (use a vision-capable model to view it)",
  "无法读取「{id}」的 {cell}：是未知字段，已忽略":
    'Cannot read {cell} of "{id}": unknown field, ignored',
  "无法使用模型「{modelId}」的「reasoningVisibility」：该字段只取 {allowed} 之一，因此该模型不声明推理可见性（写入的是 {wrote}）":
    'Cannot use "reasoningVisibility" of model "{modelId}": it takes {allowed} only, so the model\'s declaration carries no visibility (wrote {wrote})',
  "无法使用端点「{endpointId}」的「headers」：配置写入的不是对象，因此该端点的请求不带这些请求头":
    'Cannot use "headers" of endpoint "{endpointId}": the configuration writes something that is not an object, so that endpoint\'s requests go without those headers',
  "无法使用端点「{endpointId}」的请求头「{key}」：该值不是字符串，因此不发送该请求头":
    'Cannot use header "{key}" of endpoint "{endpointId}": its value is not a string, so that header is not sent',
  "无法使用端点「{endpointId}」的「providerSessionHeader」：配置写入的是 {kind}，不是请求头名称，因此不发送会话头":
    'Cannot use "providerSessionHeader" of endpoint "{endpointId}": the configuration writes a {kind} instead of a header name, so no session header is sent',
  "无法使用模型「{modelId}」的「defaultParams」：配置写入的不是对象，因此该模型的请求不带这些默认参数":
    'Cannot use "defaultParams" of model "{modelId}": the configuration writes something that is not an object, so that model\'s requests go without those defaults',
  "无法读取「{path}」：{why}；已将其改名归档为「{archived}」，并写回出厂默认的助手定义":
    'Could not read "{path}": {why}; it was renamed to "{archived}" for archival, and the factory default agent definition was written back',
  "无法读取「{path}」：{why}；已将其改名归档为「{archived}」，并写回出厂默认的 MCP 配置":
    'Could not read "{path}": {why}; it was renamed to "{archived}" for archival, and the factory default MCP configuration was written back',
  "不是有效的 JSON：{why}": "it is not valid JSON: {why}",
  "不是 JSON 对象": "it is not a JSON object",
  "无法读取助手定义「{file}」：{why}": 'Could not read agent definition "{file}": {why}',
  "无法读取助手定义「{file}」：该文件的内容不是 JSON 对象":
    'Could not read agent definition "{file}": it is not a JSON object',
  "无法读取助手定义「{file}」：该定义自称「{self}」，而定义的 id 就是文件名「{name}」（agents/<id>.json）":
    'Could not read agent definition "{file}": it calls itself "{self}", while a definition\'s id is its file name "{name}" (agents/<id>.json)',
  "无法读取助手定义「{file}」的 {key}：是未知字段，已忽略":
    'Cannot read {key} of "{file}": unknown field, ignored',
  "无法读取「{where}」的权限：顶层同时写了 allow 与 deny，改为全部不允许":
    'Cannot read the permissions of "{where}": allow and deny are both present at the top level, nothing is allowed',
  "无法读取「{where}」的 permissions.{dimension}：{ allow } 与 { deny } 中必须恰好写一个，因此该维度改为全部不允许":
    'Cannot read permissions.{dimension} of "{where}": exactly one of { allow } or { deny } is required, nothing is allowed in that dimension',
  "无法读取「{where}」的权限：既没有逐维度的单元格，也没有顶层的 allow/deny，改为全部不允许":
    'Cannot read the permissions of "{where}": neither a cell per dimension nor a top-level allow/deny, nothing is allowed',
  "无法为会话「{sessionId}」重新加载助手定义「{agentId}」：{why}":
    'Cannot reload the definition "{agentId}" for session "{sessionId}": {why}',
  "「definitions.changed」的一个订阅者抛错：{why}":
    'A subscriber of "definitions.changed" threw: {why}',
  "无法为会话模型「{modelId}」应用 thinkingLevel「{level}」：内核只收 {allowed} 之一，因此本次请求不带 reasoningLevel":
    'Cannot apply thinkingLevel "{level}" on session model "{modelId}": the kernel takes {allowed} only, so this request goes without reasoningLevel',
  "无法应用模型「{modelId}」的 defaultParams.{key}：内核只收 maxOutputTokens（数字）、reasoningLevel（{allowed}）、temperature（数字）与 stop（字符串数组），因此本次请求不带它（写入的是 {wrote}）":
    'Cannot apply defaultParams.{key} of model "{modelId}": the kernel takes maxOutputTokens (number), reasoningLevel ({allowed}), temperature (number) and stop (string[]), so this request goes without it (wrote {wrote})',
  "无法确定会话「{id}」的工作区目录：它的行记录没有指向任何工作区，工具在当前目录「{cwd}」下运行":
    'Cannot resolve the workspace directory of session "{id}": its row points at no workspace, tools run in "{cwd}"',
  "会话「{id}」未能组装，因此{what}：{why}": 'Session "{id}" was not assembled, so {what}: {why}',
  "无法向会话「{sessionId}」的一个行监听器报出行记录：{why}":
    'Cannot announce the row of session "{sessionId}" to one of its listeners: {why}',
  "无法向整张表的观察者报出会话「{sessionId}」的{what}：{why}":
    'Cannot announce {what} of session "{sessionId}" to the watchers of the whole table: {why}',
  行记录: "the row",
  运行状态: "the runtime state",
  "没有可以挂上新模型的 agent（只改了行记录）":
    "there is no agent to put the new model on (only the row was changed)",
  "创建会话时没有助手：配置中没有「defaultAgent」，因此该会话的行记录带着占位 id「{placeholder}」，唤醒后提示词为空、也没有任何权限。可以用 config.update { defaultAgent } 设置一个，之后创建的会话就会使用它":
    'A session was created without an agent: the configuration has no "defaultAgent", so its row carries the placeholder id "{placeholder}" and it wakes with an empty prompt and no permissions. Set one with config.update { defaultAgent } and sessions created afterwards use it',
  "创建会话时没有助手：配置中的「defaultAgent」是「{configured}」，但没有任何助手定义的 id 是它，因此该会话的行记录带着占位 id「{placeholder}」，唤醒后提示词为空、也没有任何权限":
    'A session was created without an agent: the configuration\'s "defaultAgent" is "{configured}" but no agent definition has that id, so its row carries the placeholder id "{placeholder}" and it wakes with an empty prompt and no permissions',
  "对等会话「{id}」已创建，但发给它的那一句没有投递成功：{why}":
    'Peer session "{id}" was created but its prompt was not delivered: {why}',
  "无法按新定义重建它的 agent": "there is no agent to rebuild from the new definition",
  "它所用的模型无法刷新（没有可以挂上模型的 agent）":
    "its model cannot be refreshed (there is no agent to put it on)",
  "会话「{id}」保留它手上的模型：当前配置无法解析它（{why}）":
    'Session "{id}" keeps the model it has: the current configuration cannot resolve it ({why})',
  "会话「{id}」在关闭时没有收完：{why}": 'Session "{id}" did not settle on shutdown: {why}',
  "[shutdown] {count} 个会话在 {bound} ms 内没有收完，现将它们抛弃以便宿主退出：{ids}":
    "[shutdown] {count} session(s) did not settle within {bound} ms, abandoning them so that the host can exit: {ids}",
  "会话「{id}」的答复没有送达它的发起者「{owner}」：{why}":
    'An answer of session "{id}" was not delivered to its owner "{owner}": {why}',
  "会话「{id}」的答复无法投递：{why}": 'An answer of session "{id}" could not be posted: {why}',
  "它的历史无法回退（没有持有历史的 agent）":
    "its history cannot be rewound (there is no agent holding it)",
  "它的活动 agent 无法在行记录消失之前停掉（行记录与两份账本本来就要删除）":
    "its live agent cannot be killed before the rows go (the rows and both ledgers are deleted anyway)",
  "它手上的排队区无法清空（已存储的行记录本来也要清掉）":
    "its queued messages cannot be dropped from the queue it holds (the stored rows are cleared anyway)",
  "它没有 agent 可以停掉": "its agent cannot be killed (there is none)",
  该会话已不存在: "that session is gone",
  该会话已暂停受理新消息: "that session is not taking new messages right now",
  该会话此时收不了消息: "that session cannot take the message at this moment",
  "无法读取记忆文件「{file}」：{why}": 'Could not read the memory file "{file}": {why}',
  "无法读取助手定义中的一条消息：该条不是对象，已跳过":
    "Cannot read a message of the agent definition: it is not an object; skipped",
  "无法读取助手定义中的一条消息：它的 role 是 {role}，已跳过":
    "Cannot read a message of the agent definition: its role is {role}; skipped",
  "无法为会话「{sessionId}」起名：{why}": 'Cannot title session "{sessionId}": {why}',
  模型没有给出名称: "the model gave no name",
  该会话的行记录在起名期间变了: "the session's row changed while it was being titled",
  "来源「{source}」未能发现「{cwd}」：{why}；已跳过":
    'Source "{source}" failed to discover "{cwd}": {why}; skipped',
  "无法读取「{file}」：{why}（第 {line} 行、第 {column} 列）":
    'Could not read "{file}": {why} (line {line}, column {column})',
  "无法读取「{file}」：该文档是 {kind}，不是 JSON 对象":
    'Could not read "{file}": the document is a {kind}, not a JSON object',
  "无法读取「{file}」的 {key}：是未知字段，已忽略":
    'Cannot read {key} of "{file}": unknown field, ignored',
  "无法使用「{file}」中的 {key}：该设置项{requirement}，改为使用其默认值（写入的是 {raw}）":
    'Cannot use {key} of "{file}": this setting{requirement}, so its default is in force (wrote {raw})',
  "设置「{key}」不接受值 {value}：该字段{requirement}":
    'Setting "{key}" does not accept the value {value}: the field{requirement}',
  "、": ", ",
  "只能为 true 或 false": " must be true or false",
  必须是一个数字: " must be a number",
  "只能为 {values} 之一": " must be one of {values}",
  必须是一个字符串: " must be a string",
  "，取值范围为 {min} 到 {max}": " between {min} and {max}",
  "，不得小于 {min}": " of at least {min}",
  "，不得大于 {max}": " of at most {max}",
  文档之后还有多余内容: "Unexpected content after the document",
  文档意外结束: "Unexpected end of the document",
  "意外的字符 {char}": "Unexpected character {char}",
  键需要双引号: "Expected a double-quoted key",
  "键之后应为「:」": 'Expected ":" after the key',
  "应为「,」或「}」": 'Expected "," or "}"',
  "应为「,」或「]」": 'Expected "," or "]"',
  字符串没有结束引号: "Unterminated string",
  字符串中的转义无效: "Invalid escape in the string",
  数字无效: "Invalid number",
  "「{cwd}」的组装请求": 'the assembly request of "{cwd}"',
  "来源「{source}」未能报出「{cwd}」的候选：{why}；已跳过":
    'Source "{source}" failed to report its candidates for "{cwd}": {why}; skipped',
  "来源「{source}」：「{name}」已被来源「{winner}」占用（后登记的生效）；已丢弃":
    'Source "{source}": "{name}" is taken by source "{winner}" (later registration wins); dropped',
  未知: "unknown",
  "组装时剔除了「{name}」：{why}": 'Assembly rejected "{name}": {why}',
  "未安装「{domain}」域": 'the "{domain}" domain is not installed',
  "该模型不收「{needs}」输入": 'the model does not take "{needs}" input',
  "不在「{dimension}」权限的允许清单中": 'not listed in the "{dimension}" permission allow list',
  "在「{dimension}」权限的禁止清单中": 'listed in the "{dimension}" permission deny list',
  "不提供给「{by}」那种组装": 'never given to a "{by}" assembly',
  "重新读取「{stage}」失败：{why}；这个项目继续使用上一次的那一份":
    'Reloading "{stage}" failed: {why}; this project keeps running on the previous one',
  "没有任何用户插件被安装：{why}": "No user plugin was installed: {why}",
  "无法继续会话「{sessionId}」：它属于 {home}，不属于 {wanted}":
    'Cannot resume session "{sessionId}": it belongs to {home}, not {wanted}',
  "根上没有 app.{name}：该服务未安装，无法获取它":
    "The root has no app.{name}: the service is not installed and cannot be obtained",
  "[acp] 取消会话「{sessionId}」失败：{why}": '[acp] cannot cancel session "{sessionId}": {why}',
  "[acp] 关闭会话「{sessionId}」（它从未挂上过）失败：{why}":
    '[acp] cannot close session "{sessionId}" it never attached: {why}',
  "[acp] 会话「{sessionId}」的更新流断了（已结束）：宿主结束了它，在 session/resume 之前不会再有更新":
    '[acp] session "{sessionId}" lost its update stream (ended): the host finished it, no more updates until session/resume',
  "[acp] 会话「{sessionId}」的更新流断了（出错）：{why}":
    '[acp] session "{sessionId}" lost its update stream (broke): {why}',
  "[acp] 发送更新失败：{why}": "[acp] cannot send an update: {why}",
  "[acp] 上报「{parentId}」的子会话失败：{why}":
    '[acp] cannot report the sub-sessions of "{parentId}": {why}',
  "未能上报会话的子会话「{childId}」（父会话「{parentId}」）：{why}":
    'Cannot report the sub-session "{childId}" of session "{parentId}": {why}',
  "[acp] 读取素材「{assetId}」的字节失败：{why}":
    '[acp] cannot read the bytes of asset "{assetId}": {why}',
  "[acp] 无法从一次更新中读出表单：{why}": "[acp] cannot read the forms in an update: {why}",
  "[acp] 客户端的请求表单「{formId}」按取消处理：{why}":
    '[acp] form "{formId}" is answered "cancel" here: {why}',
  "[acp] 表单「{formId}」的答复里有一个无法交还宿主的取值":
    '[acp] the answer for form "{formId}" holds a value that cannot go back to the host',
  "[acp] 向客户端请求表单「{formId}」失败：{why}":
    '[acp] cannot ask the client for form "{formId}": {why}',
  "[acp] 答复表单「{formId}」失败：{why}": '[acp] cannot answer form "{formId}": {why}',
  "[acp] 翻译一次更新失败：{why}": "[acp] cannot translate an update: {why}",
  创建会话: "create a session",
  继续会话: "resume a session",
  "无法{what}：本宿主不连接任何 MCP 服务器，无法接受传入的 {count} 个":
    "Cannot {what}: this host connects to no MCP servers, it cannot take the {count} it was given",
  "无法{what}：本宿主没有额外的工作区根目录，一个会话只属于它创建时所在的那个目录（传入的是 {count} 个 additionalDirectories）":
    "Cannot {what}: this host has no extra workspace roots, a session belongs to the one directory it was made in (it was given {count} additionalDirectories)",
  "无法{what}：systemPrompt 必须是对象": "Cannot {what}: systemPrompt has to be an object",
  "无法{what}：本 agent 只接受「append」模式的 systemPrompt，不接受 {mode}":
    'Cannot {what}: this agent takes systemPrompt in "append" mode only, not {mode}',
  "无法{what}：systemPrompt.content 是空的，它至少需要一个文本块":
    "Cannot {what}: systemPrompt.content is empty — it needs at least one text block",
  "无法{what}：本 agent 的 systemPrompt.content 只接受文本块，不接受 {kind}":
    "Cannot {what}: this agent takes text blocks in systemPrompt.content only, not {kind}",
  "无法{what}：本 agent 的 systemPrompt.content 只接受文本块":
    "Cannot {what}: this agent takes text blocks in systemPrompt.content only",
  "无法{what}：systemPrompt.content 没有归并成单一文本":
    "Cannot {what}: systemPrompt.content did not fold into a single text",
  模型: "Model",
  模型默认: "Model default",
  采用模型自带默认值设定的思考强度: "Use the reasoning level the model's own defaults set",
  思考强度: "Thinking",
  "未知的配置项 {configId}：本 agent 只有「{model}」与「{thinking}」":
    'Unknown config option {configId}: this agent has "{model}" and "{thinking}"',
  '无法设置配置项「{configId}」：本 agent 只接受 {"type":"id"} 形式的值，不接受 {kind}':
    'Cannot set config option "{configId}": this agent takes {"type":"id"} values only, not {kind}',
  "无法设置配置项「{configId}」：值必须是一个非空的取值 id":
    'Cannot set config option "{configId}": the value has to be a non-empty value id',
  对方客户端在本连接上未声明表单式征询能力:
    "the client advertised no form elicitation capability on this connection",
  "该表单的 schema 形状无法放到 ACP 协议上":
    "the form's schema has a shape that cannot be put on the ACP wire",
  该帧解析后不是表单更新: "the frame parsed as something other than a form update",
  "[acp] 没有正文的通知（code {code}）无法作为 ACP 通知发出":
    '[acp] a notice with no message cannot go out as an ACP notice (code "{code}")',
  "无法发送这一句：有一个内容块不是对象":
    "Cannot send this prompt: a content block is not an object",
  "无法发送这一句：文本块没有带文本": "Cannot send this prompt: a text block carries no text",
  "无法发送这一句：resource_link 块需要同时带 uri 与 name":
    "Cannot send this prompt: a resource_link block needs both a uri and a name",
  "无法发送这一句：图片块没有带数据": "Cannot send this prompt: an image block carries no data",
  "无法发送这一句：图片块没有带 mimeType":
    "Cannot send this prompt: an image block carries no mimeType",
  "无法发送这一句：单张图片为 {bytes} 字节，超过了本宿主接受的 {limit} 字节（4MB）":
    "Cannot send this prompt: one image is {bytes} bytes, more than the {limit} bytes (4MB) this host takes",
  "无法发送这一句：本宿主没有音频内容，audio 块无法落地":
    'Cannot send this prompt: this host holds no audio content, so an "audio" block has nothing to become',
  "无法发送这一句：本宿主不接受内嵌资源，resource 块无法落地":
    'Cannot send this prompt: this host takes no embedded resources, so a "resource" block has nothing to become',
  "无法发送这一句：本 agent 只接受 text、resource_link 与 image 块，不接受 {kind}":
    'Cannot send this prompt: this agent takes text, resource_link and image blocks, not "{kind}"',
  "无法发送这一句：它完全没有文本": "Cannot send this prompt: it carries no text at all",
  '无法继续该会话：不支持的 replayFrom 游标 {cursor}，本 agent 只从 {"type":"start"} 重放':
    'Cannot resume this session: unsupported replayFrom cursor {cursor} — this agent replays from {"type":"start"} only',
  "[async-tasks] 任务「{taskId}」已结束，但它的结果没有送达：{why}":
    '[async-tasks] task "{taskId}" ended but its result was not delivered: {why}',
  "时间到了：定时器「{taskId}」设定的 {ms}ms 已到期":
    'Time is up: timer "{taskId}" was set for {ms}ms and has fired.',
  "[async-tasks] [{label}] 结果无法送达会话「{sessionId}」（该会话没有 agent）；已丢弃":
    '[async-tasks] [{label}] result could not be delivered to session "{sessionId}" (it has no agent); dropped',
  "[async-tasks] [{label}] 结果无法送达会话「{sessionId}」（{why}）；已丢弃":
    '[async-tasks] [{label}] result could not be delivered to session "{sessionId}" ({why}); dropped',
  "[async-tasks] 会话「{sessionId}」{how}：{count} 个任务已取消":
    '[async-tasks] session "{sessionId}" {how}: {count} task(s) cancelled',
  已停止: "stopped",
  已终止: "killed",
  "命令「{command}」因 {timeout}ms 超时被杀，它启动的每个进程一并被终止；下面是它在此之前的输出。":
    'Command "{command}" was killed by its {timeout}ms timeout, together with every process it started; the output below is what it produced before that.',
  "命令「{command}」在结束前被中止；下面是它在此之前产生的输出。":
    'Command "{command}" was stopped before it finished; the output below is what it produced before that.',
  "命令「{command}」的输出超过了内存上限，进程因此被杀，其输出的尾部已经丢失。":
    'Command "{command}" wrote more than the in-memory cap, so it was killed there and the tail of its output is lost.',
  "命令「{command}」结束时没有退出码；以下是它返回的内容。":
    'Command "{command}" ended without an exit code; what came back is below.',
  "命令「{command}」已结束，退出码为 {code}。":
    'Command "{command}" finished with exit code {code}.',
  "无法在「{dir}」下写入会话「{sessionId}」的错误现场：{why}":
    'Cannot write the crash dump of session "{sessionId}" under "{dir}": {why}',
  "无法上报会话「{sessionId}」的错误现场「{file}」：{why}":
    'Cannot report the crash dump "{file}" of session "{sessionId}": {why}',
  它的交接文档无法写入: "its handoff document cannot be written",
  磁盘上没有可用的文档: "there is no usable document on disk",
  "磁盘上的文档为 {bytes} 字节": "the document on disk is {bytes} bytes",
  "会话「{sessionId}」的交接：闸门报告的是「{outcome}」，但{disk}（{path}）；以磁盘上的为准":
    'Handoff of session "{sessionId}": the gate reported "{outcome}" but {disk} ({path}); taking the disk as the truth',
  "无法完成会话「{sessionId}」的交接：{why}":
    'Cannot finish the handoff of session "{sessionId}": {why}',
  "无法回退会话「{sessionId}」的交接：{why}":
    'Cannot roll back the handoff of session "{sessionId}": {why}',
  "无法推送会话「{sessionId}」的继续指令：{why}":
    'Cannot push the resume instruction of session "{sessionId}": {why}',
  "无法宣布会话「{sessionId}」的记忆换班：{why}":
    'Cannot announce the memory swap of session "{sessionId}": {why}',
  "[mcp] 重新读取「{cwd}」的 MCP 列表失败：{why}；这个项目继续使用上一次的那一份":
    '[mcp] Reloading the MCP list for "{cwd}" failed: {why}; this project keeps running on the previous one',
  "MCP 配置「{path}」中没有名为「{name}」的服务器":
    'MCP configuration "{path}" has no server named "{name}"',
  "MCP 配置「{path}」不是由宿主写入的，无法修改":
    'MCP configuration "{path}" is not written by the host, so it cannot be modified',
  "无法读取 MCP 配置「{path}」：{why}": 'Could not read MCP configuration "{path}": {why}',
  "无法解析 MCP 配置「{path}」：{why}": 'Could not parse MCP configuration "{path}": {why}',
  "无法读取 MCP 配置「{path}」：内容不是 JSON 对象":
    'Could not read MCP configuration "{path}": the content is not a JSON object',
  "无法读取 MCP 配置「{path}」：mcpServers 字段不是对象":
    'Could not read MCP configuration "{path}": the mcpServers field is not an object',
  "[mcp] 「{name}」在这条连接上无法承载 MCP 任务（{why}）；它的工具将不带任务支持地被调用":
    '[mcp] "{name}" cannot carry MCP tasks on this connection ({why}); its tools are called without task support',
  "[mcp] 「{server}」在「{cwd}」下没有连接上：{why}；已跳过":
    '[mcp] "{server}" in "{cwd}" did not connect: {why}; skipped',
  "[mcp] 清理超时连接「{name}」失败：{why}":
    '[mcp] Cleaning up the timed-out connection "{name}" failed: {why}',
  "[mcp] 列出「{server}」的工具失败：{why}": '[mcp] Failed to list tools for "{server}": {why}',
  "[mcp] 列出「{server}」的资源失败：{why}": '[mcp] Failed to list resources for "{server}": {why}',
  "[mcp] 「{server}」提供的技能中 {count} 条无效：{entries}":
    '[mcp] "{server}" served {count} invalid skill entr(ies): {entries}',
  "[mcp] 列出「{server}」的技能失败：{why}": '[mcp] Failed to list skills for "{server}": {why}',
  "[mcp] 与「{server}」之间的传输出错：{why}": '[mcp] Transport error for "{server}": {why}',
  "[mcp] MCP 服务器「{name}」已断开": '[mcp] MCP server "{name}" disconnected',
  "[mcp] 关闭「{name}」的任务会话失败：{why}":
    '[mcp] Closing the task session of "{name}" failed: {why}',
  "[mcp] 关闭 MCP client 失败：{why}": "[mcp] Closing the MCP client failed: {why}",
  "[mcp] 关闭 MCP transport 失败：{why}": "[mcp] Closing the MCP transport failed: {why}",
  "「{server}」在一个没有会话的调用上索要表单":
    '"{server}" asked for a form while no session was behind that call',
  "「{server}」在一个已不在运行的会话上索要表单":
    '"{server}" asked for a form on a session that is not live any more',
  "「{server}」发来的表单请求没有参数": '"{server}" sent a form request with no parameters',
  "「{server}」索要 url 形式的表单，而本宿主并未声明支持这种形式":
    '"{server}" asked for a url form, which this host does not declare',
  "「{server}」索要的表单本宿主无法呈现": '"{server}" asked for a form this host cannot render',
  "「{server}」索要表单时，该会话上已经有一个表单在等着答复":
    '"{server}" asked for a form while another one is already hanging on that session',
  "「{server}」索要的表单在有人答复之前就不在了":
    'the form "{server}" asked for was gone before anyone answered it',
  "「{server}」的表单答复里有一个无法送上 MCP 协议的取值":
    'the answer for "{server}" holds a value that cannot go on the MCP wire',
  "[mcp] {why}；已告知该服务器「cancel」": '[mcp] {why}; the server is told "cancel"',
  "无法答复「{server}」的 MCP sampling 请求：本宿主只声明了 elicitation 能力":
    'Cannot answer an MCP sampling request on "{server}": this host declares only the elicitation capability',
  "无法答复「{server}」的 MCP roots 请求：本宿主只声明了 elicitation 能力":
    'Cannot answer an MCP roots request on "{server}": this host declares only the elicitation capability',
  "[mcp] 「{server}」的任务「{taskId}」结束时没有给出结果：{why}":
    '[mcp] task "{taskId}" of "{server}" ended without an outcome: {why}',
  "[mcp] 「{server}」的任务「{taskId}」的结束通知未能送达：{why}":
    '[mcp] could not deliver the end of task "{taskId}" of "{server}": {why}',
  "它的任务通知无法送达（没有收下它的一方）":
    "its task notice cannot be delivered (there is nothing to take it)",
  "[mcp] 「{server}」的 MCP 任务「{taskId}」已结束，但发起它的会话「{sessionId}」已不在；通知被丢弃":
    '[mcp] MCP task "{taskId}" of "{server}" ended, but session "{sessionId}" that started it is gone; the notice is dropped',
  "[mcp] 「{server}」的 MCP 任务「{taskId}」的通知无法送达会话「{sessionId}」（{why}）；通知被丢弃":
    '[mcp] MCP task "{taskId}" of "{server}" could not be delivered to session "{sessionId}" ({why}); the notice is dropped',
  "「{server}」上的 MCP 任务 {taskId} {status}": 'MCP task {taskId} on "{server}" {status}',
  '用 {tool} 取回结果，参数为 {"server":"{server}","task_id":"{taskId}"}。':
    'Get the result with {tool} and the arguments {"server":"{server}","task_id":"{taskId}"}.',
  "[mcp] 无法读取「{file}」：{why}；这一层不提供任何配置":
    '[mcp] Cannot read "{file}": {why}; this layer contributes nothing',
  "[mcp] 无法解析「{file}」：{why}；这一层不提供任何配置":
    '[mcp] Cannot parse "{file}": {why}; this layer contributes nothing',
  "[mcp] 无法读取「{file}」：它的内容不是 JSON 对象；这一层不提供任何配置":
    '[mcp] Cannot read "{file}": it is not a JSON object; this layer contributes nothing',
  "[mcp] 无法读取「{file}」：它的「mcpServers」不是对象；这一层不提供任何配置":
    '[mcp] Cannot read "{file}": its "mcpServers" is not an object; this layer contributes nothing',
  "workspace.refreshed 事件未带 cwd：MCP 列表未被重新读取":
    'workspace.refreshed arrived without a "cwd": the MCP list was not read again',
  必须提供且不得为空: "Must be present and non-empty",
  "超过 64 个字符（当前 {count} 个）": "Exceeds 64 characters (currently {count})",
  "「{name}」无效：只允许小写字母、数字与连字符，且连字符不得位于开头、结尾，也不得连续出现":
    '"{name}" is not valid: only lowercase letters, digits and hyphens are allowed, and it must not start, end or contain consecutive hyphens',
  "「{name}」与目录名「{id}」不一致": '"{name}" does not match the directory name "{id}"',
  "超过 1024 个字符（当前 {count} 个）": "Exceeds 1024 characters (currently {count})",
  "超过 500 个字符（当前 {count} 个）": "Exceeds 500 characters (currently {count})",
  "无法使用「{file}」：它的数据库结构版本为 {version}，不是 {wanted}；已将其归档为「{archived}」，并新建了一个空库":
    'Cannot use "{file}": database schema version {version} is not {wanted}; archived as "{archived}" and created an empty one',
  宿主输出内容使用的语言: "The language of the host's own output",
  新会话首次回复后是否自动生成会话名称:
    "Whether a new session is given a name automatically after the first reply",
  单次工具调用输出提供给模型的最大字符数:
    "The largest number of characters a single tool call's output gives to the model",
  请求中断时是否保留模型已输出的内容:
    "Whether the content the model has already output is kept when a request is interrupted",
  中断时工具调用组的处理方式: "How a tool-call round is handled when a request is interrupted",
  未指定助手时使用的助手定义: "The agent definition used when none is named",
  会话与助手定义均未指定时使用的模型:
    "The model used when neither the session nor its agent definition names one",
  迁移使用的模型: "The model used for migration",
  未指定图片模型时使用的图片模型: "The image model used when none is named",
  新会话命名使用的模型: "The model used to name new sessions",
  "终端回复的显示级别（详细 / 简洁）":
    "How much detail the terminal shows for a reply (detailed / brief)",
  "在目录中新增工具、技能或 MCP 服务器后，模型何时可见":
    "When the model sees tools, skills or MCP servers added to the directory",
  "正在监听 {url}": "listening on {url}",
  "版本：{version}": "version: {version}",
  "发现文件：{file}": "discovery file: {file}",
  "日志目录：{dir}": "logs: {dir}",
  "令牌文件：{file}": "credential file: {file}",
  "用「agents-host token create --note <说明>」生成一份令牌，再把它交给要连接的设备":
    'Run "agents-host token create --note <note>" to mint a credential, then hand it to the device that connects',
  "无法访问「{url}」上的 registry：{why}": 'Cannot reach the registry for "{url}": {why}',
  "[usertools] {path} — 工具名「{name}」已由 {taken} 导出；已跳过":
    '[usertools] {path} — tool name "{name}" is already exported by {taken}; skipped',
  "[usertools] {path} — 加载失败 — {why}": "[usertools] {path} — failed to load — {why}",
  "[usertools] {path} — 无法识别的工具导出形式": "[usertools] {path} — Unrecognized tool format",
  "导入用户工具模块超时：{timeoutMs}ms":
    "Importing the user tool module timed out after {timeoutMs}ms",
};
