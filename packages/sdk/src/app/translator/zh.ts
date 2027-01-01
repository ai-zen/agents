export const zh: Record<string, string> = {
  "This request was not sent: the input used {used} tokens, exceeding the guard threshold of {guard}. Switch models, hand off this session, or clear the history, then try again.":
    "本次请求未发送：输入使用了 {used} tokens，超过防护阈值 {guard}。请更换模型、交接本会话或清空历史后重试。",
  'The agent definition "{name}" has been updated and this session will be reloaded with the new definition: the running round will be interrupted; queued messages are kept and will continue after the reload. The new prompt applies only to sessions created afterwards; this session keeps its current prompt.':
    "助手定义「{name}」已更新，本会话将按新定义重新加载：正在运行的回合会中断，已排队的消息会保留，重新加载后继续运行。新的提示词只对之后新建的会话生效，本会话的提示词保持不变。",
  "The agent definition has been updated and this session will be reloaded with the new definition: the running round will be interrupted; queued messages are kept and will continue after the reload. The new prompt applies only to sessions created afterwards; this session keeps its current prompt.":
    "助手定义已更新，本会话将按新定义重新加载：正在运行的回合会中断，已排队的消息会保留，重新加载后继续运行。新的提示词只对之后新建的会话生效，本会话的提示词保持不变。",
  'The database format was upgraded: the old database in "{file}" was archived to "{archived}", and the new database is empty (the old history was not migrated)':
    "数据库格式已升级：「{file}」中的旧数据库已归档到「{archived}」，新数据库为空（旧历史未迁移）",
  'Could not migrate the old database in "{file}" (schema_version {version} → {wanted}): {why}; it was archived to "{archived}" and a new empty database was created':
    "无法迁移「{file}」中的旧数据库（schema_version {version} → {wanted}）：{why}；已将其归档为「{archived}」，并新建了一个空库",
  'Could not write back the migrated settings file "{file}": {why}':
    "无法写回迁移后的设置文件「{file}」：{why}",
  'Could not write back the migrated models configuration "{file}": {why}':
    "无法写回迁移后的模型配置「{file}」：{why}",
  'Could not write back the migrated agent definition "{file}": {why}':
    "无法写回迁移后的助手定义「{file}」：{why}",
  'Could not write back the migrated MCP configuration "{file}": {why}':
    "无法写回迁移后的 MCP 配置「{file}」：{why}",
  'Could not read "{path}"; it was renamed to "{archived}" for archival, and the factory default was written back':
    "无法读取「{path}」，已将其改名归档为「{archived}」，并写回出厂默认值",
  "; ": "；",
  ".": "。",
  "The handoff document has been written to {path}; memory was transferred, and the previous memory is kept as the archived session {session_id}":
    "交接文档已写入 {path}；记忆已转移，原记忆保留为存档会话 {session_id}",
  "This session has been archived; its session id is {session_id}.":
    "该会话已存档，会话 id 为 {session_id}。",
  "Invalid schedule rule: {why}": "定时规则无效：{why}",
  "Missed the scheduled time; skipped": "错过预定时刻，已跳过",
  'Schedule "{id}" failed to fire: {why}': "定时任务「{id}」触发失败：{why}",
  "The schedule tick failed: {why}": "定时任务调度轮次失败：{why}",
  "A schedule message must not be empty": "定时任务的消息正文不能为空",
  'Schedule "{schedule_id}" does not exist': "定时任务「{schedule_id}」不存在",
  'The target session "{session_id}" was deleted': "目标会话「{session_id}」已删除",
  'The target session "{session_id}" does not exist': "目标会话「{session_id}」不存在",
  'The target workspace "{workspace_id}" was deleted': "目标工作区「{workspace_id}」已删除",
  'The target workspace "{workspace_id}" does not exist': "目标工作区「{workspace_id}」不存在",
  'The target agent "{agent_id}" does not exist': "目标助手「{agent_id}」不存在",
  "Handoff cancelled: this session produced no document": "交接已取消：本会话未产出文档",
  "Handoff failed: {reason}": "交接失败：{reason}",
  "Choose a handoff method": "请选择交接方式",
  "Self handoff: continue writing the handoff document in this session":
    "自交接：在当前会话中继续撰写交接文档",
  "Separate handoff: write the handoff document in a separate call":
    "独立交接：另起一次调用撰写交接文档",
  "No handoff: keep the session as it is": "不交接：保持当前状态",
  'No form with id "{form_id}" is awaiting an answer (it may have been answered already)':
    "没有 id 为 {form_id} 的表单在等待答复（可能已经答复过）",
  'The answer to form "{form_id}" does not satisfy the form: {reason}':
    "表单「{form_id}」的答复不符合要求：{reason}",
  "The session encountered an error; a crash capture was written to {path}, containing the messages at the time of the failure and the error.":
    "会话发生错误，错误现场已写入 {path}：其中包含出错时的消息与错误信息。",
  'Plugin "{id}" was not installed: the manifest is not a JSON object':
    "插件「{id}」未安装：清单不是 JSON 对象",
  'Plugin "{id}" was not installed: the id in the manifest ({declared}) does not match the directory name. The directory name is authoritative, so the plugin is not installed when the two differ':
    "插件「{id}」未安装：清单中的 id（{declared}）与目录名不一致。插件 id 以目录名为准，两者不一致时不会安装",
  'Plugin "{id}" was not installed: the manifest is missing entry (the entry module path relative to the plugin directory; required)':
    "插件「{id}」未安装：清单缺少 entry（入口模块相对插件目录的路径，必填）",
  'Plugin "{id}" was not installed: the entry "{entry}" in the manifest is an absolute path; it must be relative to the plugin directory':
    "插件「{id}」未安装：清单中的 entry「{entry}」是绝对路径，必须使用相对插件目录的路径",
  'Plugin "{id}" was not installed: the entry "{entry}" in the manifest points outside the plugin directory':
    "插件「{id}」未安装：清单中的 entry「{entry}」指向插件目录之外",
  'Plugin "{id}" was not installed: requires in the manifest must be a list of plugin ids (an array of strings)':
    "插件「{id}」未安装：清单中的 requires 必须是插件 id 列表（字符串数组）",
  'Plugin "{id}" was not installed: this directory has no plugin.json':
    "插件「{id}」未安装：该目录中没有 plugin.json",
  'Plugin "{id}" was not installed: could not read "{file}": {why}':
    "插件「{id}」未安装：无法读取「{file}」：{why}",
  'Plugin "{id}" was not installed: "{file}" is not valid JSON: {why}':
    "插件「{id}」未安装：「{file}」不是有效的 JSON：{why}",
  'Plugin "{id}" was not installed: could not load the entry "{entry}": {why}':
    "插件「{id}」未安装：无法加载入口「{entry}」：{why}",
  'Plugin "{id}" was not installed: the default export of "{entry}" is not an install(app) function, nor an object containing an install function':
    "插件「{id}」未安装：「{entry}」的默认导出不是 install(app) 函数，也不是包含 install 函数的对象",
  'Plugin "{id}" was not installed: that id is already a factory plugin, so the plugin with the same name in the user directory does not replace it':
    "插件「{id}」未安装：该 id 已是出厂插件，用户目录中的同名插件不会覆盖它",
  'Plugin "{id}" was not installed: {why}': "插件「{id}」未安装：{why}",
  'Plugin "{id}" was not installed: the required plugin "{needs}" is not installed (this layer has no such plugin, it is disabled, or it failed to load)':
    "插件「{id}」未安装：它依赖的插件「{needs}」未安装（当前层级没有该插件、已被禁用，或加载失败）",
  'Could not read "{file}": {why}': "无法读取「{file}」：{why}",
  '"{file}" is not valid JSON: {why}': "「{file}」不是有效的 JSON：{why}",
  '"{file}" has an invalid structure: expected { "disabled": ["id", …] }':
    '「{file}」的结构不符合要求：应为 { "disabled": ["id", …] }',
  'The uninstall of plugin "{id}" failed: {why}': "插件「{id}」的 uninstall 失败：{why}",
  'Could not take the app lock at "{lockFile}": another process took it over at the same moment':
    "无法取得「{lockFile}」上的 App 锁：另一个进程在同一时刻抢先取得了它",
  'Taking over an unreadable app lock at "{lockFile}": it names no running process':
    "接管「{lockFile}」上无法读取的 App 锁：该锁没有指明任何存活的进程",
  "Taking over the app lock left by pid {pid} (started {started_at}): that process is gone":
    "接管 pid {pid}（启动于 {started_at}）留下的 App 锁：那个进程已经不存在了",
  'A subscriber of "{name}" threw: {why}': "「{name}」的一个订阅者抛错：{why}",
  'Could not upload asset "{id}" to "{url}/files": {why}':
    "无法将素材「{id}」上传到「{url}/files」：{why}",
  'Could not upload to "{url}": cannot reach the endpoint ({why})':
    "无法上传到「{url}」：无法连接端点（{why}）",
  'Could not upload to "{url}": the endpoint answered HTTP {status} {text}':
    "无法上传到「{url}」：端点返回 HTTP {status} {text}",
  'Could not upload to "{url}": the endpoint answered HTTP {status} {text}: {body}':
    "无法上传到「{url}」：端点返回 HTTP {status} {text}：{body}",
  'Could not read a file id from the response of "{url}": the response body was "{body}"':
    "无法从「{url}」的响应中读取 file id：响应内容为「{body}」",
  "Attachment {asset_id} is gone (it may have been deleted)":
    "附件 {asset_id} 已不存在（可能已被删除）",
  'The store has no credential with id "{credential_id}"':
    "存储中没有 id 为「{credential_id}」的凭证",
  "Attachment {name} is gone: this host has no bytes for it (it may have been deleted)":
    "附件 {name} 已不存在：本宿主上没有它的字节（可能已被删除）",
  "Attachment {name} was not sent: the current model does not support image input (use a vision-capable model to view it)":
    "附件 {name} 没有随本次请求发出：当前模型不支持图片输入（请改用支持视觉的模型查看它）",
  "Attachment {name} was not sent: the current model does not support file input":
    "附件 {name} 没有随本次请求发出：当前模型不支持文件输入",
  'Cannot read {cell} of "{id}": unknown field, ignored':
    "无法读取「{id}」的 {cell}：是未知字段，已忽略",
  'Cannot use "reasoning_visibility" of model "{model_id}": it takes {allowed} only, so the model\'s declaration carries no visibility (wrote {wrote})':
    "无法使用模型「{model_id}」的「reasoning_visibility」：该字段只取 {allowed} 之一，因此该模型不声明推理可见性（写入的是 {wrote}）",
  'Cannot use "headers" of endpoint "{endpoint_id}": the configuration writes something that is not an object, so that endpoint\'s requests go without those headers':
    "无法使用端点「{endpoint_id}」的「headers」：配置写入的不是对象，因此该端点的请求不带这些请求头",
  'Cannot use header "{key}" of endpoint "{endpoint_id}": its value is not a string, so that header is not sent':
    "无法使用端点「{endpoint_id}」的请求头「{key}」：该值不是字符串，因此不发送该请求头",
  'Cannot use "provider_session_header" of endpoint "{endpoint_id}": the configuration writes a {kind} instead of a header name, so no session header is sent':
    "无法使用端点「{endpoint_id}」的「provider_session_header」：配置写入的是 {kind}，不是请求头名称，因此不发送会话头",
  'Cannot use "default_params" of model "{model_id}": the configuration writes something that is not an object, so that model\'s requests go without those defaults':
    "无法使用模型「{model_id}」的「default_params」：配置写入的不是对象，因此该模型的请求不带这些默认参数",
  'Could not read "{path}": {why}; it was renamed to "{archived}" for archival, and the factory default agent definition was written back':
    "无法读取「{path}」：{why}；已将其改名归档为「{archived}」，并写回出厂默认的助手定义",
  'Could not read "{path}": {why}; it was renamed to "{archived}" for archival, and the factory default MCP configuration was written back':
    "无法读取「{path}」：{why}；已将其改名归档为「{archived}」，并写回出厂默认的 MCP 配置",
  "it is not valid JSON: {why}": "不是有效的 JSON：{why}",
  "it is not a JSON object": "不是 JSON 对象",
  'Could not read agent definition "{file}": {why}': "无法读取助手定义「{file}」：{why}",
  'Could not read agent definition "{file}": it is not a JSON object':
    "无法读取助手定义「{file}」：该文件的内容不是 JSON 对象",
  'Could not read agent definition "{file}": it calls itself "{self}", while a definition\'s id is its file name "{name}" (agents/<id>.json)':
    "无法读取助手定义「{file}」：该定义自称「{self}」，而定义的 id 就是文件名「{name}」（agents/<id>.json）",
  'Cannot read {key} of agent definition "{file}": unknown field, ignored':
    "无法读取助手定义「{file}」的 {key}：是未知字段，已忽略",
  'The model_params of agent definition "{id}" must be an object':
    "助手定义「{id}」的 model_params 必须是对象",
  'The model_params.reasoning_level of agent definition "{id}" must be one of {levels}; it was written as {wrote}':
    "助手定义「{id}」的 model_params.reasoning_level 必须是 {levels} 之一，实际写入的是 {wrote}",
  'Cannot use "model_params" of agent definition "{file}": it is not an object, so sessions under that definition have no default thinking level':
    "无法使用助手定义「{file}」的「model_params」：写入的不是对象，因此该定义下的会话不设默认思考档位",
  'Cannot read model_params.reasoning_level of agent definition "{file}": it was written as {wrote}, which is not a thinking level the kernel supports ({levels}), so that field has no effect':
    "无法读取助手定义「{file}」的 model_params.reasoning_level：实际写入的是 {wrote}，不是内核支持的思考档位（{levels}），因此该字段不生效",
  'Cannot read the permissions of "{where}": allow and deny are both present at the top level, nothing is allowed':
    "无法读取「{where}」的权限：顶层同时写了 allow 与 deny，改为全部不允许",
  'Cannot read permissions.{dimension} of "{where}": exactly one of { allow } or { deny } is required, nothing is allowed in that dimension':
    "无法读取「{where}」的 permissions.{dimension}：{ allow } 与 { deny } 中必须恰好写一个，因此该维度改为全部不允许",
  'Cannot read the permissions of "{where}": neither a cell per dimension nor a top-level allow/deny, nothing is allowed':
    "无法读取「{where}」的权限：既没有逐维度的单元格，也没有顶层的 allow/deny，改为全部不允许",
  'Cannot reload the definition "{agent_id}" for session "{session_id}": {why}':
    "无法为会话「{session_id}」重新加载助手定义「{agent_id}」：{why}",
  'A subscriber of "agents.changed" threw: {why}': "「agents.changed」的一个订阅者抛错：{why}",
  'Cannot apply reasoning_level "{level}" on session model "{model_id}": the kernel takes {allowed} only, so this request goes without reasoning_level':
    "无法为会话模型「{model_id}」应用 reasoning_level「{level}」：内核只收 {allowed} 之一，因此本次请求不带 reasoning_level",
  'Cannot apply default_params.{key} of model "{model_id}": the kernel takes max_output_tokens (number), reasoning_level ({allowed}), temperature (number) and stop (string[]), so this request goes without it (wrote {wrote})':
    "无法应用模型「{model_id}」的 default_params.{key}：内核只收 max_output_tokens（数字）、reasoning_level（{allowed}）、temperature（数字）与 stop（字符串数组），因此本次请求不带它（写入的是 {wrote}）",
  'Cannot resolve the workspace directory of session "{id}": its row points at no workspace, tools run in "{cwd}"':
    "无法确定会话「{id}」的工作区目录：它的行记录没有指向任何工作区，工具在当前目录「{cwd}」下运行",
  'Session "{id}" was not assembled, so {what}: {why}': "会话「{id}」未能组装，因此{what}：{why}",
  'Cannot announce the row of session "{session_id}" to one of its listeners: {why}':
    "无法向会话「{session_id}」的一个行监听器报出行记录：{why}",
  'Cannot announce {what} of session "{session_id}" to the watchers of the whole table: {why}':
    "无法向整张表的观察者报出会话「{session_id}」的{what}：{why}",
  "the row": "行记录",
  "the runtime state": "运行状态",
  "there is no agent to put the new model on (only the row was changed)":
    "没有可以挂上新模型的 agent（只改了行记录）",
  'A session was created without an agent: the configuration has no "default_agent", so its row carries the placeholder id "{placeholder}" and it wakes with an empty prompt and no permissions. Set one with settings.set { key: "default_agent", value } and sessions created afterwards use it':
    '创建会话时没有助手：配置中没有「default_agent」，因此该会话的行记录带着占位 id「{placeholder}」，唤醒后提示词为空、也没有任何权限。可以用 settings.set { key: "default_agent", value } 设置一个，之后创建的会话就会使用它',
  'A session was created without an agent: the configuration\'s "default_agent" is "{configured}" but no agent definition has that id, so its row carries the placeholder id "{placeholder}" and it wakes with an empty prompt and no permissions':
    "创建会话时没有助手：配置中的「default_agent」是「{configured}」，但没有任何助手定义的 id 是它，因此该会话的行记录带着占位 id「{placeholder}」，唤醒后提示词为空、也没有任何权限",
  'Peer session "{id}" was created but its prompt was not delivered: {why}':
    "对等会话「{id}」已创建，但发给它的那一句没有投递成功：{why}",
  "there is no agent to rebuild from the new definition": "无法按新定义重建它的 agent",
  "its model cannot be refreshed (there is no agent to put it on)":
    "它所用的模型无法刷新（没有可以挂上模型的 agent）",
  'Session "{id}" keeps the model it has: the current configuration cannot resolve it ({why})':
    "会话「{id}」保留它手上的模型：当前配置无法解析它（{why}）",
  'Session "{id}" did not settle on shutdown: {why}': "会话「{id}」在关闭时没有收完：{why}",
  "[shutdown] {count} session(s) did not settle within {bound} ms, abandoning them so that the host can exit: {ids}":
    "[shutdown] {count} 个会话在 {bound} ms 内没有收完，现将它们抛弃以便宿主退出：{ids}",
  'An answer of session "{id}" was not delivered to its owner "{owner}": {why}':
    "会话「{id}」的答复没有送达它的发起者「{owner}」：{why}",
  'An answer of session "{id}" could not be posted: {why}': "会话「{id}」的答复无法投递：{why}",
  "its history cannot be rewound (there is no agent holding it)":
    "它的历史无法回退（没有持有历史的 agent）",
  "its live agent cannot be killed before the rows go (the rows and both ledgers are deleted anyway)":
    "它的活动 agent 无法在行记录消失之前停掉（行记录与两份账本本来就要删除）",
  "its queued messages cannot be dropped from the queue it holds (the stored rows are cleared anyway)":
    "它手上的排队区无法清空（已存储的行记录本来也要清掉）",
  "its agent cannot be killed (there is none)": "它没有 agent 可以停掉",
  "that session is gone": "该会话已不存在",
  "that session is not taking new messages right now": "该会话已暂停受理新消息",
  "that session cannot take the message at this moment": "该会话此时收不了消息",
  'Could not read the memory file "{file}": {why}': "无法读取记忆文件「{file}」：{why}",
  "Cannot read a message of the agent definition: it is not an object; skipped":
    "无法读取助手定义中的一条消息：该条不是对象，已跳过",
  "Cannot read a message of the agent definition: its role is {role}; skipped":
    "无法读取助手定义中的一条消息：它的 role 是 {role}，已跳过",
  'Cannot title session "{session_id}": {why}': "无法为会话「{session_id}」起名：{why}",
  "the model gave no name": "模型没有给出名称",
  "the session's row changed while it was being titled": "该会话的行记录在起名期间变了",
  'Source "{source}" failed to discover "{cwd}": {why}; skipped':
    "来源「{source}」未能发现「{cwd}」：{why}；已跳过",
  'Could not read "{file}": {why} (line {line}, column {column})':
    "无法读取「{file}」：{why}（第 {line} 行、第 {column} 列）",
  'Could not read "{file}": the document is a {kind}, not a JSON object':
    "无法读取「{file}」：该文档是 {kind}，不是 JSON 对象",
  'Cannot read {key} of "{file}": unknown field, ignored':
    "无法读取「{file}」的 {key}：是未知字段，已忽略",
  ", ": "、",
  '"{id}"': "「{id}」",
  "Unexpected content after the document": "文档之后还有多余内容",
  "Unexpected end of the document": "文档意外结束",
  "Unexpected character {char}": "意外的字符 {char}",
  "Expected a double-quoted key": "键需要双引号",
  'Expected ":" after the key': "键之后应为「:」",
  'Expected "," or "}"': "应为「,」或「}」",
  'Expected "," or "]"': "应为「,」或「]」",
  "Unterminated string": "字符串没有结束引号",
  "Invalid escape in the string": "字符串中的转义无效",
  "Invalid number": "数字无效",
  'the assembly request of "{cwd}"': "「{cwd}」的组装请求",
  'Source "{source}" failed to report its candidates for "{cwd}": {why}; skipped':
    "来源「{source}」未能报出「{cwd}」的候选：{why}；已跳过",
  'Source "{source}": "{name}" is taken by source "{winner}" (later registration wins); dropped':
    "来源「{source}」：「{name}」已被来源「{winner}」占用（后登记的生效）；已丢弃",
  unknown: "未知",
  'Assembly rejected "{name}": {why}': "组装时剔除了「{name}」：{why}",
  'the "{domain}" domain is not installed': "未安装「{domain}」域",
  "no image model is configured in the model catalog": "模型目录中没有图片模型",
  'the model does not take "{needs}" input': "该模型不收「{needs}」输入",
  'not listed in the "{dimension}" permission allow list': "不在「{dimension}」权限的允许清单中",
  'listed in the "{dimension}" permission deny list': "在「{dimension}」权限的禁止清单中",
  'never given to a "{by}" assembly': "不提供给「{by}」那种组装",
  'Reloading "{stage}" failed: {why}; this project keeps running on the previous one':
    "重新读取「{stage}」失败：{why}；这个项目继续使用上一次的那一份",
  "No user plugin was installed: {why}": "没有任何用户插件被安装：{why}",
  'Cannot resume session "{session_id}": it belongs to {home}, not {wanted}':
    "无法继续会话「{session_id}」：它属于 {home}，不属于 {wanted}",
  "The root has no app.{name}: the service is not installed and cannot be obtained":
    "根上没有 app.{name}：该服务未安装，无法获取它",
  '[acp] cannot cancel session "{session_id}": {why}': "[acp] 取消会话「{session_id}」失败：{why}",
  '[acp] cannot close session "{session_id}" it never attached: {why}':
    "[acp] 关闭会话「{session_id}」（它从未挂上过）失败：{why}",
  '[acp] session "{session_id}" lost its update stream (ended): the host finished it, no more updates until session/resume':
    "[acp] 会话「{session_id}」的更新流断了（已结束）：宿主结束了它，在 session/resume 之前不会再有更新",
  '[acp] session "{session_id}" lost its update stream (broke): {why}':
    "[acp] 会话「{session_id}」的更新流断了（出错）：{why}",
  "[acp] cannot send an update: {why}": "[acp] 发送更新失败：{why}",
  '[acp] cannot report the sub-sessions of "{parentId}": {why}':
    "[acp] 上报「{parentId}」的子会话失败：{why}",
  'Cannot report the sub-session "{childId}" of session "{parentId}": {why}':
    "未能上报会话的子会话「{childId}」（父会话「{parentId}」）：{why}",
  '[acp] cannot read the bytes of asset "{asset_id}": {why}':
    "[acp] 读取素材「{asset_id}」的字节失败：{why}",
  "[acp] cannot read the forms in an update: {why}": "[acp] 无法从一次更新中读出表单：{why}",
  '[acp] form "{form_id}" is answered "cancel" here: {why}':
    "[acp] 客户端的请求表单「{form_id}」按取消处理：{why}",
  '[acp] the answer for form "{form_id}" holds a value that cannot go back to the host':
    "[acp] 表单「{form_id}」的答复里有一个无法交还宿主的取值",
  '[acp] cannot ask the client for form "{form_id}": {why}':
    "[acp] 向客户端请求表单「{form_id}」失败：{why}",
  '[acp] cannot answer form "{form_id}": {why}': "[acp] 答复表单「{form_id}」失败：{why}",
  "[acp] cannot translate an update: {why}": "[acp] 翻译一次更新失败：{why}",
  "create a session": "创建会话",
  "resume a session": "继续会话",
  "Cannot {what}: this host connects to no MCP servers, it cannot take the {count} it was given":
    "无法{what}：本宿主不连接任何 MCP 服务器，无法接受传入的 {count} 个",
  "Cannot {what}: this host has no extra workspace roots, a session belongs to the one directory it was made in (it was given {count} additionalDirectories)":
    "无法{what}：本宿主没有额外的工作区根目录，一个会话只属于它创建时所在的那个目录（传入的是 {count} 个 additionalDirectories）",
  "Cannot {what}: system_prompt has to be an object": "无法{what}：system_prompt 必须是对象",
  'Cannot {what}: this agent takes system_prompt in "append" mode only, not {mode}':
    "无法{what}：本 agent 只接受「append」模式的 system_prompt，不接受 {mode}",
  "Cannot {what}: system_prompt.content is empty — it needs at least one text block":
    "无法{what}：system_prompt.content 是空的，它至少需要一个文本块",
  "Cannot {what}: this agent takes text blocks in system_prompt.content only, not {kind}":
    "无法{what}：本 agent 的 system_prompt.content 只接受文本块，不接受 {kind}",
  "Cannot {what}: this agent takes text blocks in system_prompt.content only":
    "无法{what}：本 agent 的 system_prompt.content 只接受文本块",
  "Cannot {what}: system_prompt.content did not fold into a single text":
    "无法{what}：system_prompt.content 没有归并成单一文本",
  Model: "模型",
  "Model default": "模型默认",
  "Use the reasoning level the model's own defaults set": "采用模型自带默认值设定的思考强度",
  Thinking: "思考强度",
  'Unknown config option {configId}: this agent has "{model}" and "{thinking}"':
    "未知的配置项 {configId}：本 agent 只有「{model}」与「{thinking}」",
  'Cannot set config option "{configId}": this agent takes {"type":"id"} values only, not {kind}':
    '无法设置配置项「{configId}」：本 agent 只接受 {"type":"id"} 形式的值，不接受 {kind}',
  'Cannot set config option "{configId}": the value has to be a non-empty value id':
    "无法设置配置项「{configId}」：值必须是一个非空的取值 id",
  "the client advertised no form elicitation capability on this connection":
    "对方客户端在本连接上未声明表单式征询能力",
  "the form's schema has a shape that cannot be put on the ACP wire":
    "该表单的 schema 形状无法放到 ACP 协议上",
  "the frame parsed as something other than a form update": "该帧解析后不是表单更新",
  '[acp] a notice with no message cannot go out as an ACP notice (code "{code}")':
    "[acp] 没有正文的通知（code {code}）无法作为 ACP 通知发出",
  "Cannot send this prompt: a content block is not an object":
    "无法发送这一句：有一个内容块不是对象",
  "Cannot send this prompt: a text block carries no text": "无法发送这一句：文本块没有带文本",
  "Cannot send this prompt: a resource_link block needs both a uri and a name":
    "无法发送这一句：resource_link 块需要同时带 uri 与 name",
  "Cannot send this prompt: an image block carries no data": "无法发送这一句：图片块没有带数据",
  "Cannot send this prompt: an image block carries no mimeType":
    "无法发送这一句：图片块没有带 mimeType",
  "Cannot send this prompt: one image is {bytes} bytes, more than the {limit} bytes (4MB) this host takes":
    "无法发送这一句：单张图片为 {bytes} 字节，超过了本宿主接受的 {limit} 字节（4MB）",
  'Cannot send this prompt: this host holds no audio content, so an "audio" block has nothing to become':
    "无法发送这一句：本宿主没有音频内容，audio 块无法落地",
  'Cannot send this prompt: this host takes no embedded resources, so a "resource" block has nothing to become':
    "无法发送这一句：本宿主不接受内嵌资源，resource 块无法落地",
  'Cannot send this prompt: this agent takes text, resource_link and image blocks, not "{kind}"':
    "无法发送这一句：本 agent 只接受 text、resource_link 与 image 块，不接受 {kind}",
  "Cannot send this prompt: it carries no text at all": "无法发送这一句：它完全没有文本",
  'Cannot resume this session: unsupported replayFrom cursor {cursor} — this agent replays from {"type":"start"} only':
    '无法继续该会话：不支持的 replayFrom 游标 {cursor}，本 agent 只从 {"type":"start"} 重放',
  '[async-tasks] task "{task_id}" ended but its result was not delivered: {why}':
    "[async-tasks] 任务「{task_id}」已结束，但它的结果没有送达：{why}",
  '[async-tasks] [{label}] result could not be delivered to session "{session_id}" (it has no agent); dropped':
    "[async-tasks] [{label}] 结果无法送达会话「{session_id}」（该会话没有 agent）；已丢弃",
  '[async-tasks] [{label}] result could not be delivered to session "{session_id}" ({why}); dropped':
    "[async-tasks] [{label}] 结果无法送达会话「{session_id}」（{why}）；已丢弃",
  '[async-tasks] session "{session_id}" {how}: {count} task(s) cancelled':
    "[async-tasks] 会话「{session_id}」{how}：{count} 个任务已取消",
  '[async-tasks] the task list of session "{session_id}" could not be announced: {why}':
    "[async-tasks] 会话「{session_id}」的任务清单未能公布：{why}",
  stopped: "已停止",
  killed: "已终止",
  'Command "{command}" was killed by its {timeout}ms timeout, together with every process it started; the output below is what it produced before that.':
    "命令「{command}」因 {timeout}ms 超时被杀，它启动的每个进程一并被终止；下面是它在此之前的输出。",
  'Command "{command}" was stopped before it finished; the output below is what it produced before that.':
    "命令「{command}」在结束前被中止；下面是它在此之前产生的输出。",
  'Command "{command}" wrote more than the in-memory cap, so it was killed there and the tail of its output is lost.':
    "命令「{command}」的输出超过了内存上限，进程因此被杀，其输出的尾部已经丢失。",
  'Command "{command}" ended without an exit code; what came back is below.':
    "命令「{command}」结束时没有退出码；以下是它返回的内容。",
  'Command "{command}" finished with exit code {code}.':
    "命令「{command}」已结束，退出码为 {code}。",
  'Cannot write the crash dump of session "{session_id}" under "{dir}": {why}':
    "无法在「{dir}」下写入会话「{session_id}」的错误现场：{why}",
  'Cannot report the crash dump "{file}" of session "{session_id}": {why}':
    "无法上报会话「{session_id}」的错误现场「{file}」：{why}",
  "its handoff document cannot be written": "它的交接文档无法写入",
  "there is no usable document on disk": "磁盘上没有可用的文档",
  "the document on disk is {bytes} bytes": "磁盘上的文档为 {bytes} 字节",
  'Handoff of session "{session_id}": the gate reported "{outcome}" but {disk} ({path}); taking the disk as the truth':
    "会话「{session_id}」的交接：闸门报告的是「{outcome}」，但{disk}（{path}）；以磁盘上的为准",
  'Cannot finish the handoff of session "{session_id}": {why}':
    "无法完成会话「{session_id}」的交接：{why}",
  'Cannot roll back the handoff of session "{session_id}": {why}':
    "无法回退会话「{session_id}」的交接：{why}",
  'Cannot push the resume instruction of session "{session_id}": {why}':
    "无法推送会话「{session_id}」的继续指令：{why}",
  'Cannot announce the memory swap of session "{session_id}": {why}':
    "无法宣布会话「{session_id}」的记忆换班：{why}",
  '[mcp] Reloading the MCP list for "{cwd}" failed: {why}; this project keeps running on the previous one':
    "[mcp] 重新读取「{cwd}」的 MCP 列表失败：{why}；这个项目继续使用上一次的那一份",
  'MCP configuration "{path}" has no server named "{name}"':
    "MCP 配置「{path}」中没有名为「{name}」的服务器",
  'MCP configuration "{path}" is not written by the host, so it cannot be modified':
    "MCP 配置「{path}」不是由宿主写入的，无法修改",
  'Could not read MCP configuration "{path}": {why}': "无法读取 MCP 配置「{path}」：{why}",
  'Could not parse MCP configuration "{path}": {why}': "无法解析 MCP 配置「{path}」：{why}",
  'Could not read MCP configuration "{path}": the content is not a JSON object':
    "无法读取 MCP 配置「{path}」：内容不是 JSON 对象",
  'Could not read MCP configuration "{path}": the mcp_servers field is not an object':
    "无法读取 MCP 配置「{path}」：mcp_servers 字段不是对象",
  '[mcp] "{name}" cannot carry MCP tasks on this connection ({why}); its tools are called without task support':
    "[mcp] 「{name}」在这条连接上无法承载 MCP 任务（{why}）；它的工具将不带任务支持地被调用",
  '[mcp] "{server}" in "{cwd}" did not connect: {why}; skipped':
    "[mcp] 「{server}」在「{cwd}」下没有连接上：{why}；已跳过",
  '[mcp] Cleaning up the timed-out connection "{name}" failed: {why}':
    "[mcp] 清理超时连接「{name}」失败：{why}",
  '[mcp] Failed to list tools for "{server}": {why}': "[mcp] 列出「{server}」的工具失败：{why}",
  '[mcp] Failed to list resources for "{server}": {why}': "[mcp] 列出「{server}」的资源失败：{why}",
  '[mcp] "{server}" served {count} invalid skill entr(ies): {entries}':
    "[mcp] 「{server}」提供的技能中 {count} 条无效：{entries}",
  '[mcp] Failed to list skills for "{server}": {why}': "[mcp] 列出「{server}」的技能失败：{why}",
  '[mcp] Transport error for "{server}": {why}': "[mcp] 与「{server}」之间的传输出错：{why}",
  '[mcp] MCP server "{name}" disconnected': "[mcp] MCP 服务器「{name}」已断开",
  '[mcp] Closing the task session of "{name}" failed: {why}':
    "[mcp] 关闭「{name}」的任务会话失败：{why}",
  "[mcp] Closing the MCP client failed: {why}": "[mcp] 关闭 MCP client 失败：{why}",
  "[mcp] Closing the MCP transport failed: {why}": "[mcp] 关闭 MCP transport 失败：{why}",
  '"{server}" asked for a form while no session was behind that call':
    "「{server}」在一个没有会话的调用上索要表单",
  '"{server}" asked for a form on a session that is not live any more':
    "「{server}」在一个已不在运行的会话上索要表单",
  '"{server}" sent a form request with no parameters': "「{server}」发来的表单请求没有参数",
  '"{server}" asked for a url form, which this host does not declare':
    "「{server}」索要 url 形式的表单，而本宿主并未声明支持这种形式",
  '"{server}" asked for a form this host cannot render': "「{server}」索要的表单本宿主无法呈现",
  '"{server}" asked for a form while another one is already hanging on that session':
    "「{server}」索要表单时，该会话上已经有一个表单在等着答复",
  'the form "{server}" asked for was gone before anyone answered it':
    "「{server}」索要的表单在有人答复之前就不在了",
  'the answer for "{server}" holds a value that cannot go on the MCP wire':
    "「{server}」的表单答复里有一个无法送上 MCP 协议的取值",
  '[mcp] {why}; the server is told "cancel"': "[mcp] {why}；已告知该服务器「cancel」",
  'Cannot answer an MCP sampling request on "{server}": this host declares only the elicitation capability':
    "无法答复「{server}」的 MCP sampling 请求：本宿主只声明了 elicitation 能力",
  'Cannot answer an MCP roots request on "{server}": this host declares only the elicitation capability':
    "无法答复「{server}」的 MCP roots 请求：本宿主只声明了 elicitation 能力",
  '[mcp] task "{task_id}" of "{server}" ended without an outcome: {why}':
    "[mcp] 「{server}」的任务「{task_id}」结束时没有给出结果：{why}",
  '[mcp] could not deliver the end of task "{task_id}" of "{server}": {why}':
    "[mcp] 「{server}」的任务「{task_id}」的结束通知未能送达：{why}",
  "its task notice cannot be delivered (there is nothing to take it)":
    "它的任务通知无法送达（没有收下它的一方）",
  '[mcp] MCP task "{task_id}" of "{server}" ended, but session "{session_id}" that started it is gone; the notice is dropped':
    "[mcp] 「{server}」的 MCP 任务「{task_id}」已结束，但发起它的会话「{session_id}」已不在；通知被丢弃",
  '[mcp] MCP task "{task_id}" of "{server}" could not be delivered to session "{session_id}" ({why}); the notice is dropped':
    "[mcp] 「{server}」的 MCP 任务「{task_id}」的通知无法送达会话「{session_id}」（{why}）；通知被丢弃",
  'Get the result with {tool} and the arguments {"server":"{server}","task_id":"{task_id}"}.':
    '用 {tool} 取回结果，参数为 {"server":"{server}","task_id":"{task_id}"}。',
  '[mcp] Cannot read "{file}": {why}; this layer contributes nothing':
    "[mcp] 无法读取「{file}」：{why}；这一层不提供任何配置",
  '[mcp] Cannot parse "{file}": {why}; this layer contributes nothing':
    "[mcp] 无法解析「{file}」：{why}；这一层不提供任何配置",
  '[mcp] Cannot read "{file}": it is not a JSON object; this layer contributes nothing':
    "[mcp] 无法读取「{file}」：它的内容不是 JSON 对象；这一层不提供任何配置",
  '[mcp] Cannot read "{file}": its "mcp_servers" is not an object; this layer contributes nothing':
    "[mcp] 无法读取「{file}」：它的「mcp_servers」不是对象；这一层不提供任何配置",
  'workspace.refreshed arrived without a "cwd": the MCP list was not read again':
    "workspace.refreshed 事件未带 cwd：MCP 列表未被重新读取",
  "Must be present and non-empty": "必须提供且不得为空",
  "Exceeds 64 characters (currently {count})": "超过 64 个字符（当前 {count} 个）",
  '"{name}" is not valid: only lowercase letters, digits and hyphens are allowed, and it must not start, end or contain consecutive hyphens':
    "「{name}」无效：只允许小写字母、数字与连字符，且连字符不得位于开头、结尾，也不得连续出现",
  '"{name}" does not match the directory name "{id}"': "「{name}」与目录名「{id}」不一致",
  "Exceeds 1024 characters (currently {count})": "超过 1024 个字符（当前 {count} 个）",
  "Exceeds 500 characters (currently {count})": "超过 500 个字符（当前 {count} 个）",
  'Cannot use "{file}": database schema version {version} is not {wanted}; archived as "{archived}" and created an empty one':
    "无法使用「{file}」：它的数据库结构版本为 {version}，不是 {wanted}；已将其归档为「{archived}」，并新建了一个空库",
  Language: "语言",
  "Automatic naming": "自动命名",
  "Tool output limit": "工具输出上限",
  "The interrupted round": "中断的回合",
  "Whether an interrupted round is kept in the next request (a missing tool result is supplied as an abort result carrying the reason) or dropped whole":
    "被中断的回合是保留进下一轮请求（缺的工具结果补一条中断结果，正文写理由），还是整块丢掉",
  "Default agent": "默认助手定义",
  "Default model": "默认模型",
  "Migration model": "迁移模型",
  "Default image model": "默认图片模型",
  "Naming model": "命名模型",
  "View mode": "显示级别",
  "Tool refresh timing": "工具刷新时机",
  "The language of the host's own output": "宿主输出内容使用的语言",
  "Whether a new session is given a name automatically after the first reply":
    "新会话首次回复后是否自动生成会话名称",
  "The largest number of characters a single tool call's output gives to the model":
    "单次工具调用输出提供给模型的最大字符数",
  "The agent definition used when none is named": "未指定助手时使用的助手定义",
  "The model used when neither the session nor its agent definition names one":
    "会话与助手定义均未指定时使用的模型",
  "The model used for migration": "迁移使用的模型",
  "The image model used when none is named": "未指定图片模型时使用的图片模型",
  "The model used to name new sessions": "新会话命名使用的模型",
  "How much detail the terminal shows for a reply (detailed / brief)":
    "终端回复的显示级别（详细 / 简洁）",
  "Idle bell": "空闲响铃",
  "Ring the terminal bell when a round ends or an answer is needed, if no key has been pressed for ten seconds":
    "一轮结束或需要作答时，若已经十秒没有按键就在终端响铃",
  "Child session reclaim": "子会话回收",
  "How many idle minutes a leaf session of a non-root branch gets before its agent is stopped in memory only (records and history are kept); 0 disables reclaim":
    "非主会话的叶子会话空闲多少分钟后只从内存停掉 agent（记录与历史保留）；0 表示不回收",
  "Silence replies while attended": "值守时屏蔽回话",
  "Whether viewing a child session (attending it) suppresses its automatic answer back to the parent session":
    "查看子会话（值守）时，是否屏蔽该子会话对父会话的自动回话",
  "When the model sees tools, skills or MCP servers added to the directory":
    "在目录中新增工具、技能或 MCP 服务器后，模型何时可见",
  "listening on {url}": "正在监听 {url}",
  "version: {version}": "版本：{version}",
  "discovery file: {file}": "发现文件：{file}",
  "logs: {dir}": "日志目录：{dir}",
  "credential file: {file}": "令牌文件：{file}",
  'Run "agents-host token create --note <note>" to mint a credential, then hand it to the device that connects':
    "用「agents-host token create --note <说明>」生成一份令牌，再把它交给要连接的设备",
  'Cannot reach the registry for "{url}": {why}': "无法访问「{url}」上的 registry：{why}",
  '[usertools] {path} — tool name "{name}" is already exported by {taken}; skipped':
    "[usertools] {path} — 工具名「{name}」已由 {taken} 导出；已跳过",
  "[usertools] {path} — failed to load — {why}": "[usertools] {path} — 加载失败 — {why}",
  "[usertools] {path} — Unrecognized tool format": "[usertools] {path} — 无法识别的工具导出形式",
  "Importing the user tool module timed out after {timeoutMs}ms":
    "导入用户工具模块超时：{timeoutMs}ms",
  'MCP server "{server}" has no task "{task_id}": the task was not started by this run, or it ended before this process learned of it':
    "MCP 服务器「{server}」上不存在任务「{task_id}」：该任务不是本次运行发起的，或在本进程获知前已结束",
  'MCP server "{server}" uses the stdio transport but has no command configured: the server cannot be connected, so add "command" to the configuration':
    "MCP 服务器「{server}」的传输方式为 stdio，但未配置 command：无法连接该服务器，请在配置中补充「command」",
  'MCP server "{server}" uses the {transport} transport but has no url configured: the server cannot be connected, so add "url" to the configuration':
    "MCP 服务器「{server}」的传输方式为 {transport}，但未配置 url：无法连接该服务器，请在配置中补充「url」",
  "[skills] {id}: {field} — {why}": "[skills] {id}：{field} — {why}",
  'The database in "{file}" is not this version\'s: its user_version is {found} while this version wants {wanted}. Move that file away (or set user_version back to {wanted}) and try again — this version will neither read it nor replace it automatically.':
    "「{file}」中的数据库不是当前版本：其 user_version 为 {found}，当前版本为 {wanted}。请移走该文件（或将 user_version 改回 {wanted}）后重试——当前版本不会读取它，也不会自动替换。",
  'Could not read the schema version of "{file}": {why}. The file is left untouched (neither archived nor replaced with an empty database) — confirm where it came from before deciding what to do with it.':
    "「{file}」无法读取数据库结构版本：{why}。该文件保持不变（不归档，也不创建空库）—— 请先确认其来源，再决定如何处理。",
  '"{id}" is not an agent definition built into this version: there is no factory definition to restore':
    "「{id}」不是当前版本出厂内置的助手定义：没有可恢复的出厂定义",
  '"{id}" is not an image model built into this version: there is no factory definition to restore':
    "「{id}」不是当前版本出厂内置的图片模型：没有可恢复的出厂定义",
  '"{id}" is not a model built into this version: there is no factory definition to restore':
    "「{id}」不是当前版本出厂内置的模型：没有可恢复的出厂定义",
  '"{id}" cannot be used as an agent definition id: the id is also the file name (agents/<id>.json), so it may contain only letters, digits, dots, underscores and hyphens, and it must not start with a dot, an underscore or a hyphen':
    "「{id}」不能作为助手定义 id：id 同时用作文件名（agents/<id>.json），只能包含字母、数字、点、下划线和连字符，且不能以点、下划线或连字符开头",
  '"{id}" is an image model built into the product and cannot be deleted: once modified it becomes a custom image model (which can then be deleted), and it can simply be left unselected':
    "「{id}」是出厂内置的图片模型，不能删除：修改后会变为自定义图片模型（之后可以删除），也可以不选用它",
  '"{version}" is not a valid concrete version: the client chooses versions, and the host accepts explicit version numbers only':
    "「{version}」不是有效的具体版本号：版本选择由客户端负责，宿主只接受明确的版本号",
  '"{where}" is not a file of this version: every file this version writes carries "version": {generation}, but this file says "version": {shown}. The file may have been left by an older version or copied from elsewhere; this version will neither read it nor replace it automatically: move it away (or set the field back to {generation}) and a fresh one will be generated on the next start.':
    '「{where}」不是当前版本的文件：当前版本写出的文件均为 "version": {generation}，但该文件写的是 "version": {shown}。该文件可能由旧版本留下，或从别处复制而来；当前版本不会读取它，也不会自动替换：请将它移走（或将字段改回 {generation}），下次启动时会重新生成一份。',
  '"{where}" is not a file of this version: every file this version writes carries "version": {generation}, but this file has no "version": {generation} field. The file may have been left by an older version or copied from elsewhere; this version will neither read it nor replace it automatically: move it away (or set the field back to {generation}) and a fresh one will be generated on the next start.':
    '「{where}」不是当前版本的文件：当前版本写出的文件均为 "version": {generation}，但该文件里没有 "version": {generation} 这个字段。该文件可能由旧版本留下，或从别处复制而来；当前版本不会读取它，也不会自动替换：请将它移走（或将字段改回 {generation}），下次启动时会重新生成一份。',
  'Cannot uninstall plugin "{id}": {dependents} depends on it':
    "不能卸载插件「{id}」：{dependents}依赖它",
  'Session "{session_id}" cannot be handed off now: a round is still running, so wait for it to end':
    "会话「{session_id}」当前无法交接：本轮仍在运行，请等待本轮结束",
  'Session "{session_id}" cannot be handed off now: {count} messages are still waiting in the queue, so wait for them to finish':
    "会话「{session_id}」当前无法交接：还有 {count} 条消息在队列中等待处理，请等待其完成",
  'Session "{session_id}" is being handed off: try again once this handoff has finished':
    "会话「{session_id}」正在交接：请在本次交接完成后重试",
  'the model named by the session, "{model_id}"': "会话指定的模型「{model_id}」",
  "the session names no model_id": "会话未指定 model_id",
  "be modified": "修改",
  "Writing a project-level setting needs `workspace_id`: without it there is no way to tell which `settings.json` to change":
    "写入项目层级的设置需要提供 `workspace_id`：缺少该参数无法确定要修改哪一个 `settings.json`",
  "be deleted": "删除",
  'the model bound by agent definition "{agent_id}"': "助手定义「{agent_id}」绑定的模型",
  'The id of agent definition "{id}" cannot be changed: the defaults, session rows and the permission lists of other definitions all refer to it by id, so renaming it would change those references too':
    "助手定义「{id}」的 id 不能修改：默认项、会话行和其他定义中的权限名单都按 id 引用它，改名会同时改变这些引用",
  'The {dimension} permission of agent definition "{id}" must be either { allow: [...] } or { deny: [...] }: never both and never neither':
    "助手定义「{id}」的 {dimension} 权限只能填写 { allow: [...] } 或 { deny: [...] } 其中之一：两者不能同时给出，也不能都不给出",
  'The {dimension} permission of agent definition "{id}" must be a list of names (an array of strings)':
    "助手定义「{id}」的 {dimension} 权限必须是名称列表（字符串数组）",
  'The handoff threshold of agent definition "{id}" must be a number: token_thresholds.handoff':
    "助手定义「{id}」的交接阈值必须是数字：token_thresholds.handoff",
  'Agent definition "{id}" has a handoff threshold of {handoff} and a guard threshold of {guard}: the handoff threshold must be lower than the guard threshold, otherwise a handoff would only start after a request has been blocked':
    "助手定义「{id}」的交接阈值是 {handoff}，防护阈值是 {guard}：交接阈值必须低于防护阈值，否则请求被拦截后才能触发交接",
  'The template of agent definition "{id}" needs at least one message whose role is system: without it the definition has no system prompt':
    "助手定义「{id}」的模板中至少需要一条 role 为 system 的消息：缺少该消息时，定义没有系统提示词",
  'The guard threshold of agent definition "{id}" must be a number: token_thresholds.guard':
    "助手定义「{id}」的防护阈值必须是数字：token_thresholds.guard",
  "A single image may be at most {max} bytes (4MB) and this one is {bytes} bytes; going over the limit is reported as an error rather than truncated":
    "单张图片最大 {max} 字节（4MB），当前图片为 {bytes} 字节；超出上限将直接报错，不会截断",
  'Image model "{id}" is built into the product (defined in code) and cannot be deleted; run reset to restore the factory definition (only image models you created yourself can be deleted)':
    "图片模型「{id}」是出厂内置的：定义在代码中，无法删除；如需恢复出厂定义，请执行 reset（只有自行创建的图片模型可以删除）",
  'The id of image model "{id}" cannot be changed: the defaults refer to image models by id, so renaming it would change those references':
    "图片模型「{id}」的 id 不能修改：默认项按 id 引用图片模型，改名会同时改变这些引用",
  "it closed before outputting any data": "它在输出任何数据前已关闭",
  'The id inside the definition is "{given}" while the file name is "{id}": the id in the file must match the file name':
    "定义中的 id 为「{given}」，但文件名为「{id}」：文件内的 id 必须与文件名一致",
  "the host failed to start: {why}": "宿主启动失败：{why}",
  "exited ({how})": "已退出（{how}）",
  'Host start cancelled: the launch under the data root "{dataRoot}" was aborted and no host was started':
    "已取消启动宿主：数据根「{dataRoot}」上的启动过程被中止，宿主未启动",
  'An agent definition with id "{id}" already exists: use update to change it':
    "已存在 id 为「{id}」的助手定义：如需修改，请使用 update",
  'An image model with id "{id}" already exists': "已存在 id 为「{id}」的图片模型",
  'A model with id "{id}" already exists': "已存在 id 为「{id}」的模型",
  'An endpoint with id "{id}" already exists': "已存在 id 为「{id}」的端点",
  'Connected to MCP server "{server}", but this connection returned no manifest':
    "已连接 MCP 服务器「{server}」，但本次连接未返回清单",
  'This layer has no user plugin with id "{id}"': "当前层级没有 id 为「{id}」的用户插件",
  "be pointed at a factory endpoint": "指向出厂端点",
  'The uninstall of plugin "{id}" threw: {why}': "插件「{id}」的 uninstall 抛出错误：{why}",
  "An App is already running on this data root (pid {pid}, data root {dataRoot}): only one App may run per data root":
    "数据根上已有一个 App 在运行（pid {pid}，数据根 {dataRoot}）：同一数据根只允许运行一个 App",
  'The data root has no agent definition with id "{id}": agents/{id}.json does not exist':
    "数据根上没有 id 为「{id}」的助手定义：agents/{id}.json 不存在",
  'The data root has no agent definition "{id}" (agents/{id}.json)':
    "数据根上没有助手定义「{id}」（agents/{id}.json）",
  "be added": "新增",
  'Cannot start a handoff for session "{session_id}": the store holds no such record':
    "无法为会话「{session_id}」发起交接：存储中没有该记录",
  'Cannot write a handoff summary for session "{session_id}": the model this session uses ({model_id}) does not support non-streaming requests':
    "无法为会话「{session_id}」生成交接摘要：该会话使用的模型（{model_id}）不支持非流式请求",
  'Cannot write a handoff document for session "{session_id}": the store holds no such record':
    "无法为会话「{session_id}」生成交接文档：存储中没有该记录",
  'Cannot write a handoff document for session "{session_id}": the session points at workspace "{workspace_id}", and that workspace no longer exists':
    "无法为会话「{session_id}」生成交接文档：该会话指向项目「{workspace_id}」，而该项目已不存在",
  'Cannot write a handoff document for session "{session_id}": the session is not running, so wake it first':
    "无法为会话「{session_id}」生成交接文档：该会话未在运行，请先唤醒该会话",
  'Cannot name session "{session_id}": the resolved model ({model_id}) does not support non-streaming requests':
    "无法为会话「{session_id}」生成名称：解析出的模型（{model_id}）不支持非流式请求",
  'Cannot set reasoning_level "{level}" for session "{session_id}": model "{model_id}" declares that level but the core does not support it, so a request cannot carry it. Correct the names in the model\'s reasoning_levels':
    "无法为会话「{session_id}」设置 reasoning_level「{level}」：模型「{model_id}」声明了该档位，但内核不支持，请求无法携带。请更正模型 reasoning_levels 中的名称",
  'Cannot set reasoning_level "{level}" for session "{session_id}": model "{model_id}" declares no thinking levels':
    "无法为会话「{session_id}」设置 reasoning_level「{level}」：模型「{model_id}」未声明任何思考档位",
  'Cannot set reasoning_level "{level}" for session "{session_id}": model "{model_id}" does not declare that level; the declared levels are {levels}':
    "无法为会话「{session_id}」设置 reasoning_level「{level}」：模型「{model_id}」未声明该档位，已声明的档位为 {levels}",
  'Cannot resolve a model for this session: the data root has no agent definition with id "{agent_id}"':
    "无法为该会话解析模型：数据根上没有 id 为「{agent_id}」的助手定义",
  'Cannot use {source}: model "{model_id}" has family "{family}", which this version does not support, so this kind of request cannot be sent (this version supports {families})':
    "无法使用{source}：模型「{model_id}」的 family 为「{family}」，当前版本不支持该类型，无法发送此类请求（当前版本支持 {families}）",
  'Cannot use {source}: the configuration has no model with id "{model_id}", or the endpoint that model belongs to has no base_url':
    "无法使用{source}：配置中没有 id 为「{model_id}」的模型，或该模型所在端点缺少 base_url",
  'Cannot use "{tool}": this agent belongs to no session (an agent dispatched as a tool communicates through the session that called it)':
    "无法使用「{tool}」：该 agent 不属于任何会话（被作为工具派出的 agent，通过调用它的会话通信）",
  'Cannot rename session "{session_id}": the name given is empty':
    "无法修改会话「{session_id}」的名称：提供的名称为空",
  'Cannot change the gates of session "{session_id}": neither input_paused nor output_paused was given':
    "无法修改会话「{session_id}」的开关：input_paused 与 output_paused 均未提供",
  'Cannot modify session "{session_id}": the store holds no such record':
    "无法修改会话「{session_id}」：存储中没有该记录",
  'Cannot disable factory plugin "{id}": factory plugins ship with the product and cannot be disabled':
    "无法停用出厂插件「{id}」：出厂插件由产品预置，不能停用",
  'Cannot create a workspace: the path given, "{path}", is not an existing directory':
    "无法创建项目：提供的路径「{path}」不是现有目录",
  'Cannot load the capabilities of workspace "{workspace_id}": the store holds no such record':
    "无法加载项目「{workspace_id}」的能力：存储中没有该记录",
  'Cannot upgrade to "{version}": the registry has no such version, and neither does the disk':
    "无法升级到「{version}」：registry 中没有该版本，磁盘上也不是该版本",
  'Cannot send image "{asset_id}": the bytes of that image were not loaded':
    "无法发送图片「{asset_id}」：该图片的字节未加载",
  'Cannot deliver a message to session "{session_id}": idempotency_key is {length} characters long, and only 1 to {max} characters are accepted':
    "无法向会话「{session_id}」投递消息：idempotency_key 长度为 {length} 个字符，仅接受 1 到 {max} 个字符",
  'Cannot deliver a message to session "{session_id}": idempotency_key "{key}" was already used for another message':
    "无法向会话「{session_id}」投递消息：idempotency_key「{key}」已用于另一条消息",
  'Cannot deliver a message to session "{session_id}": source is an empty string; omit the field, or give it a non-empty label':
    "无法向会话「{session_id}」投递消息：source 为空字符串；该字段可以不提供，或提供非空标签",
  'Cannot deliver a message to session "{session_id}": a single message may carry at most {max} images, and this one carries {count}':
    "无法向会话「{session_id}」投递消息：单条消息最多包含 {max} 张图片，该消息包含 {count} 张",
  'Cannot deliver a message to session "{session_id}": the content is empty':
    "无法向会话「{session_id}」投递消息：正文为空",
  'Cannot deliver a message to session "{session_id}": this queued entry carries no content that can be written to the store':
    "无法向会话「{session_id}」投递消息：该排队条目中没有可写入存储的正文",
  'Cannot deliver a message to session "{session_id}": the input gate is closed and no new messages are accepted':
    "无法向会话「{session_id}」投递消息：输入开关已关闭，当前不接收新消息",
  'Cannot run once: the data root has no agent definition with id "{agent_id}"':
    "无法一次性运行：数据根上没有 id 为「{agent_id}」的助手定义",
  "Cannot start the host: no host entry was given and no host version range either":
    "无法启动宿主：没有给宿主入口，也没有提供宿主版本范围（range）",
  'Cannot start the host: the host launched under the data root "{dataRoot}" asked to switch versions again (exit code {code}) but never wrote "{hostFile}"; its output is in "{spawnLog}"':
    "无法启动宿主：数据根「{dataRoot}」上新拉起的宿主再次请求更换版本（退出码 {code}），但未生成「{hostFile}」；其输出见「{spawnLog}」",
  'Cannot start the host: the host under the data root "{dataRoot}" {stopped} before writing "{hostFile}"; its output is in "{spawnLog}"':
    "无法启动宿主：数据根「{dataRoot}」上的宿主在写入「{hostFile}」之前{stopped}；其输出位于「{spawnLog}」",
  'Cannot start the host: the host under the data root "{dataRoot}" did not write "{hostFile}" within {ms}ms; its output is in "{spawnLog}"':
    "无法启动宿主：数据根「{dataRoot}」上的宿主在 {ms} 毫秒内没有写入「{hostFile}」；其输出位于「{spawnLog}」",
  'Cannot reach the app held by pid {pid}: no discovery file at "{hostFile}" after {ms}ms (see the log: {spawnLog})':
    "无法连接由 pid {pid} 持有的 App：{ms} 毫秒后仍未出现「{hostFile}」（其输出见「{spawnLog}」）",
  'Cannot create a session in workspace "{workspace_id}": the store holds no such record':
    "无法在项目「{workspace_id}」中创建会话：存储中没有该记录",
  'Cannot open session "{session_id}": the store holds no such record':
    "无法打开会话「{session_id}」：存储中没有该记录",
  'Cannot open workspace "{workspace_id}": the store holds no such record':
    "无法打开项目「{workspace_id}」：存储中没有该记录",
  'Cannot withdraw messages from session "{session_id}": the history has no message with id "{message_id}"':
    "无法撤回会话「{session_id}」的消息：历史中没有 id 为「{message_id}」的消息",
  'Cannot withdraw messages from session "{session_id}": the current round is still running, so wait for it to end':
    "无法撤回会话「{session_id}」的消息：当前轮次仍在运行，请等待其结束",
  'Cannot withdraw messages from session "{session_id}": message "{message_id}" is a {role} message, and the withdrawal point can only be a user message':
    "无法撤回会话「{session_id}」的消息：消息「{message_id}」是 {role} 消息，撤回点只能是用户消息",
  'Cannot withdraw messages from session "{session_id}": the session is not running, so wake it first':
    "无法撤回会话「{session_id}」的消息：该会话未在运行，请先唤醒该会话",
  'Cannot change the model of session "{session_id}": neither model_id nor reasoning_level was given':
    "无法更换会话「{session_id}」的模型：model_id 与 reasoning_level 均未提供",
  'Cannot clear the queue of session "{session_id}": the store holds no such record':
    "无法清空会话「{session_id}」的排队区：存储中没有该记录",
  'Cannot resume this session: unsupported replayFrom cursor {cursor}; this agent replays only from {"type":"start"}':
    '无法继续该会话：不支持的 replayFrom 游标 {cursor}，本 agent 只从 {\\"type\\":\\"start\\"} 重放',
  "Cannot parse a chunk of the stream: {why}": "无法解析流中的分片：{why}",
  'Cannot work out the impact of deleting session "{session_id}": the store holds no such record':
    "无法计算删除会话「{session_id}」的影响：存储中没有该记录",
  'Cannot set configuration option "{configId}": this agent accepts only values of the form {"type":"id"}, not {kind}':
    '无法设置配置项「{configId}」：本 agent 只接受 {\\"type\\":\\"id\\"} 形式的值，不接受 {kind}',
  'Unrecognized finish_reason "{reason}"': "无法识别 finish_reason「{reason}」",
  'Unrecognized incomplete_details.reason "{reason}"':
    "无法识别 incomplete_details.reason「{reason}」",
  'Unrecognized stop_reason "{reason}"': "无法识别 stop_reason「{reason}」",
  'Cannot identify session "{session_id}": the store holds no such record':
    "无法识别会话「{session_id}」：存储中没有该记录",
  'Cannot identify session "{session_id}": the store holds no such record, so it cannot be woken':
    "无法识别会话「{session_id}」：存储中没有该记录，无法唤醒",
  'Cannot identify session "{session_id}": the store holds no such record, so no name can be generated':
    "无法识别会话「{session_id}」：存储中没有该记录，无法生成名称",
  'Cannot identify session "{session_id}": the session is not running, so wake it first':
    "无法识别会话「{session_id}」：该会话未在运行，请先唤醒该会话",
  'Unrecognized status "{status}" in the response': "无法识别响应中的 status「{status}」",
  "Unrecognized thinking level {level}: only {levels} are supported":
    "无法识别思考档位 {level}：仅支持 {levels}",
  'Cannot read the stream of "{url}": the request was aborted': "无法读取「{url}」的流：请求已中止",
  'Cannot read the history of session "{session_id}": the store holds no such record':
    "无法读取会话「{session_id}」的历史：存储中没有该记录",
  'Cannot read the queue of session "{session_id}": the store holds no such record':
    "无法读取会话「{session_id}」的排队区：存储中没有该记录",
  'Cannot read the capability report of session "{session_id}": the store holds no such record':
    "无法读取会话「{session_id}」的能力报告：存储中没有该记录",
  "Cannot read the endpoint response: HTTP {status}{detail}":
    "无法读取端点响应：HTTP {status}{detail}",
  "Cannot read the endpoint response: {why}": "无法读取端点响应：{why}",
  'Cannot read asset "{asset_id}": the store holds no such record':
    "无法读取素材「{asset_id}」：存储中没有该记录",
  'Cannot read asset "{asset_id}": the record exists but its bytes are missing':
    "无法读取素材「{asset_id}」：记录存在，但字节内容缺失",
  "Cannot read this stream: {why}": "无法读取该流：{why}",
  'Cannot read the MCP configuration of workspace "{workspace_id}": the store holds no such record':
    "无法读取项目「{workspace_id}」的 MCP 配置：存储中没有该记录",
  'Cannot read the settings of workspace "{workspace_id}": the store holds no such record':
    "无法读取项目「{workspace_id}」的设置：存储中没有该记录",
  'Cannot move the memory of session "{session_id}": the store holds no such record':
    "无法转移会话「{session_id}」的记忆：存储中没有该记录",
  'Cannot connect to MCP server "{server}": a concurrent connection request returned without a manifest, so call load_mcp again':
    "无法连接 MCP 服务器「{server}」：并发的建连请求返回时未提供清单，请再次调用 load_mcp",
  'Cannot connect to "{url}": {why}': "无法连接「{url}」：{why}",
  'Cannot attach to the update stream of session "{session_id}": {why}':
    "无法连接会话「{session_id}」的更新流：{why}",
  'Cannot connect to the host "{url}": {why}': "无法连接宿主「{url}」：{why}",
  'Cannot rename workspace "{workspace_id}": the store holds no such record':
    "无法重命名项目「{workspace_id}」：存储中没有该记录",
  'Cannot reload workspace "{workspace_id}": the store holds no such record':
    "无法重新加载项目「{workspace_id}」：存储中没有该记录",
  "the provider gave no reason": "服务方未提供原因",
  "Nothing was written: {why}": "未写入任何内容：{why}",
  'No workspace "{workspace_id}" was found: the store holds no such record':
    "未找到项目「{workspace_id}」：存储中没有该记录",
  "No usable handoff document was produced: this round did not write the document to {handoffPath} (the model never called write, or wrote fewer than {minBytes} bytes)":
    "未生成可用的交接文档：本轮未将文档写入 {handoffPath}（模型未调用 write，或写入内容不足 {minBytes} 字节）",
  "No usable handoff document was produced: this round's request was blocked by the guard line, so the model could output nothing — {reason}":
    "未生成可用的交接文档：本轮请求被防护线拦截，模型无法输出任何内容——{reason}",
  "No usable handoff document was produced: the model output only {bytes} bytes, fewer than the {minBytes} required (nothing was written to {handoffPath})":
    "未生成可用的交接文档：模型仅输出 {bytes} 字节，不足 {minBytes} 字节（未向 {handoffPath} 写入任何内容）",
  "No usable handoff document was produced: {handoffPath} does not exist on disk, or it is smaller than {minBytes} bytes":
    "未生成可用的交接文档：磁盘上不存在 {handoffPath}，或其大小不足 {minBytes} 字节",
  "No usable handoff document was produced: the call returned no body at all (nothing was written to {handoffPath})":
    "未生成可用的交接文档：该次调用没有返回任何正文（未向 {handoffPath} 写入内容）",
  'This session does not support system_prompt: model "{model_id}" hoists system messages to the top of the request body, so a system message in the middle of the history cannot keep its position':
    "本会话不支持 system_prompt：模型「{model_id}」将 system 消息提升到请求体顶层，历史中段的 system 消息无法保持原有位置",
  "The input of this call is not valid: {why}": "本次调用的入参无效：{why}",
  "this round was aborted": "本轮被中止",
  'Model "{id}" is currently on endpoint "{current}", while the factory definition puts it on endpoint "{catalog}": restoring it would move it under the endpoint provided by code':
    "模型「{id}」当前位于端点「{current}」，而出厂定义将其放在端点「{catalog}」：恢复后它会移到由代码提供的端点下",
  'Model "{id}" is built into the product: its name, family, context window and thinking levels are decided by code and the store holds no record of it, so it cannot be modified or deleted':
    "模型「{id}」是出厂内置的：名称、族、上下文窗口与思考档位由代码决定，存储中没有对应记录，无法修改或删除",
  'The id of model "{id}" cannot be changed: the defaults and session rows refer to models by id, so renaming it would change those references':
    "模型「{id}」的 id 不能修改：默认项与会话行按 id 引用模型，改名会同时改变这些引用",
  "The stream returned an error: {message}": "流返回错误：{message}",
  'Retrieve the result with {tool}, passing the arguments {"server":"{server}","task_id":"{task_id}"}.':
    '用 {tool} 取回结果，参数为 {\\"server\\":\\"{server}\\",\\"task_id\\":\\"{task_id}\\"}。',
  'watching the directory "{dir}" failed: {why}': "监听目录「{dir}」失败：{why}",
  'Endpoint "{endpoint_id}" is a built-in catalog endpoint whose models are provided by code and cannot {action}':
    "端点「{endpoint_id}」是内置目录，其上的模型由代码提供，不能{action}",
  'Endpoint "{id}" is built into the product: it is defined in code and the store holds no record of it, so it cannot be deleted (only endpoints you created yourself can be deleted)':
    "端点「{id}」是出厂内置的：定义在代码中，存储中没有对应记录，无法删除（只有自行创建的端点可以删除）",
  'The id of endpoint "{id}" cannot be changed: models refer to endpoints by id, so renaming it would change those references':
    "端点「{id}」的 id 不能修改：模型按 id 引用端点，改名会同时改变这些引用",
  "The endpoint reported that this call failed: {message}": "端点报告本次调用失败：{message}",
  'An ACP connection named "{connection_id}" already exists on this App: pick another connection id and try again':
    "该 App 上已存在名为「{connection_id}」的 ACP 连接：请更换连接 id 后重试",
  'This App has no ACP connection named "{connection_id}": the connection may have ended, or acp.attach has not been loaded yet':
    "该 App 上没有名为「{connection_id}」的 ACP 连接：该连接可能已结束，或 acp.attach 尚未加载",
  "The session no longer exists: it was closed or forcibly terminated during the handoff round, so the document can no longer be written (nothing was produced at {handoffPath})":
    "该会话已不存在：在交接轮次中被关闭或强制终止，无法继续写入该文档（{handoffPath} 中没有产出）",
  "This session cannot produce a handoff document: it has no {toolName} tool, so the document cannot be written to disk. No other executor was used to continue writing — name a separate summary explicitly if that is what you want.":
    "该会话无法生成交接文档：会话中没有 {toolName} 工具，无法将文档写入磁盘。未改用其他执行者继续撰写——如需单独生成摘要，请明确指定。",
  "This image model names no endpoint": "该图片模型没有指定端点",
  "This image model has no non-empty id: the defaults refer to image models by id, so provide one":
    "该图片模型缺少非空 id：默认项通过 id 引用图片模型，请提供一个 id",
  'This host does not support "host.shutdown": it was started without a lifecycle port, so the process cannot be stopped or upgraded':
    "该宿主不支持「host.shutdown」：启动时未接入生命周期端口，无法停止或升级该进程",
  "This model names no endpoint": "该模型没有指定端点",
  "This model has no non-empty id: the defaults and session rows refer to models by id, so provide one":
    "该模型缺少非空 id：默认项与会话行通过 id 引用模型，请提供一个 id",
  "This endpoint has no non-empty id: models refer to endpoints by id, so provide one":
    "该端点缺少非空 id：模型通过 id 引用端点，请提供一个 id",
  "Sending the request failed: {status}{message}": "请求发送失败：{status}{message}",
  "The router has no route by that name: {why}": "路由中没有该名称：{why}",
  'Connecting to MCP server "{server}" was cancelled: the connection was dropped while connecting, and it will reconnect when used':
    "连接 MCP 服务器「{server}」已取消：连接过程中被断开，使用时将重新连接",
  'Connecting to MCP server "{server}" timed out: no connection was established within {timeoutMs}ms; check its transport configuration (command / url / headers)':
    "连接 MCP 服务器「{server}」超时：{timeoutMs}ms 内未建立连接，请检查其传输配置（command / url / headers）",
  "exit code {code}": "退出码 {code}",
  'The configuration has no image model with id "{id}"': "配置中没有 id 为「{id}」的图片模型",
  'The configuration has no model with id "{id}"': "配置中没有 id 为「{id}」的模型",
  'The configuration has no endpoint with id "{id}"': "配置中没有 id 为「{id}」的端点",
  'The configuration has no model with id "{model_id}"': "配置中没有 id 为「{model_id}」的模型",
  "default_model in the configuration": "配置中的 default_model",
  "naming_model in the configuration": "配置中的 naming_model",
  'The directory "{cwd}" of workspace "{workspace_id}" does not exist':
    "项目「{workspace_id}」的目录「{cwd}」不存在",
  'Starting the host: {command} {args} (output goes to "{output}")':
    "正在启动宿主：{command} {args}（输出位于「{output}」）",
  'Waiting for the host to write "{file}"': "等待宿主生成「{file}」",
  'The host asked to be replaced by the version pinned on disk (exit code {code}); starting it again: data root "{dataRoot}"':
    "宿主请求按磁盘上记录的版本更换后重启（退出码 {code}），将重新启动：数据根「{dataRoot}」",
  "invalid host access token": "宿主访问令牌无效",
  "must be a string": "应为字符串",
  "not one of the allowed values": "不在候选值中",
  "too short": "长度不足",
  "too long": "超过长度上限",
  "must be a number": "应为数字",
  "must be an integer": "应为整数",
  "must be a boolean": "应为布尔值",
  "must be an array": "应为数组",
  "contains an item that is not one of the allowed values": "包含不在候选值中的项",
  "too few items": "项数少于下限",
  "too many items": "项数超过上限",
  "below the minimum": "小于最小值",
  "above the maximum": "大于最大值",
  "missing field {name}": "缺少字段 {name}",
  "the form has no field named {name}": "表单中没有字段 {name}",
  'Could not resolve the upload endpoint for session "{session_id}": {why}':
    "无法为会话「{session_id}」解析上传端点：{why}",
  "its upload endpoint could not be resolved": "它的上传端点无法解析",
  "its crash dump could not be written": "它的错误现场无法写入",
  "its notice could not be delivered": "它的通知无法送达",
  'Could not push a notice to session "{session_id}": {why}':
    "无法向会话「{session_id}」推送通知：{why}",
  "its form state could not be delivered": "它的表单状态无法送达",
  'Could not push form state to session "{session_id}": {why}':
    "无法向会话「{session_id}」推送表单状态：{why}",
  'Session "{session_id}" could not be assembled: {why}': "会话「{session_id}」未能组装：{why}",
  'Could not read skill "{file}": {why}': "无法读取技能「{file}」：{why}",
  '[usertools] could not read the tools directory "{dir}": {why}':
    "[usertools] 无法读取工具目录「{dir}」：{why}",
  'After plugin "{id}" failed to install, rolling back also failed to uninstall an inner plugin: {why}':
    "插件「{id}」的 install 失败后回滚时，卸载内层插件也失败：{why}",
  'After plugin "{id}" failed to install, its uninstall also failed: {why}':
    "插件「{id}」的 install 失败后，uninstall 也失败：{why}",
  'Schedule "{id}" is due: starting delivery to session "{session_id}" ({late} ms late)':
    "定时任务「{id}」到点：开始投递到会话「{session_id}」（迟到 {late} ms）",
  'Schedule "{id}" delivered: wake {wake} ms, push {push} ms':
    "定时任务「{id}」已投递：wake {wake} ms，push {push} ms",
  "Scheduler: the system resumed from suspend (wall clock advanced {wall} ms, monotonic clock {mono} ms)":
    "定时任务调度：检测到系统挂起（墙钟走了 {wall} ms，单调时钟走了 {mono} ms）",
  'Schedule "{id}" missed its slot by {ms} ms: running it once now':
    "定时任务「{id}」错过的档期晚了 {ms} ms：补跑一次",
  'Store operation "{method}" took {ms} ms': "存储操作「{method}」耗时 {ms} ms",
  "Reading an asset file took {ms} ms": "读取素材文件耗时 {ms} ms",
  "Writing an asset file took {ms} ms": "写入素材文件耗时 {ms} ms",
  "Deleting an asset file took {ms} ms": "删除素材文件耗时 {ms} ms",
  "Scanning workspace files took {ms} ms ({count} files)":
    "扫描工作区文件耗时 {ms} ms（{count} 个）",
  'Reloading workspace "{workspace_id}" took {ms} ms':
    "重新加载工作区「{workspace_id}」耗时 {ms} ms",
  "Keep the system from sleeping": "防止系统睡眠",
  "While any schedule is enabled, stops the system from entering idle sleep (the display can still turn off); turn it off to leave sleep entirely to the system power settings":
    "有启用的定时任务时阻止系统进入空闲睡眠（屏幕照常可关）；关闭后完全交给系统电源设置",
  'Cannot keep the system from sleeping (starting "{command}" failed: {why})':
    "无法防止系统睡眠（启动「{command}」失败：{why}）",
  'The keep-awake helper "{command}" exited (exit code {code})':
    "防止系统睡眠的「{command}」退出了（退出码 {code}）",
  "Keeping the system out of idle sleep while schedules are pending (the display can still turn off)":
    "已防止系统进入空闲睡眠（定时任务待触发；屏幕照常可关）",
  'Waking session "{id}": step "{step}" took {ms} ms':
    "唤醒会话「{id}」的步骤「{step}」耗时 {ms} ms",
  'Delivering a message to session "{session_id}" took {total} ms (dedupe {keyed} ms, persist {persist} ms, enqueue {queue} ms)':
    "向会话「{session_id}」投递消息耗时 {total} ms（查重 {keyed} ms、落库 {persist} ms、入队 {queue} ms）",
  'There is no MCP server named "{server_id}"': "没有名为「{server_id}」的 MCP 服务器",
  'MCP server "{server_id}" is disabled': "MCP 服务器「{server_id}」已禁用",
  'MCP server "{server_id}" has no transport configured':
    "MCP 服务器「{server_id}」没有配置传输方式",
  'Failed to connect to MCP server "{server_id}": {why}':
    "连接 MCP 服务器「{server_id}」失败：{why}",
  'Cannot use {key} in "{file}": this field must be an array; ignored (wrote {kind})':
    "无法使用「{file}」中的 {key}：该字段必须是数组，已忽略（写入的是 {kind}）",
  'Cannot use "{tool}": this agent does not belong to any session':
    "无法使用「{tool}」：该 agent 不属于任何会话",
  'Cannot use "{tool}": the session "{session_id}" that called it no longer exists':
    "无法使用「{tool}」：调用它的会话「{session_id}」已不存在",
  'Could not read {path} of "{where}": it is not a non-negative number; using {fallback}':
    "无法读取「{where}」的 {path}：它不是非负数，改用 {fallback}",
  'This stream does not support this content: a "text" content block has no text':
    "当前流不支持该内容：一个「text」内容块，没有文字内容",
  "This stream does not support this content: a value that is not a content block. It should only appear in the request body when sending; history and the stream contain only text blocks and local asset blocks (to get bytes, read them by asset id)":
    "当前流不支持该内容：一个「不是内容块」内容块。它只应出现在发送时的请求体中；历史与流中只包含文字块和本机素材块（获取字节请按素材 id 读取）",
  "This stream does not support this content: an unrecognized content block. It should only appear in the request body when sending; history and the stream contain only text blocks and local asset blocks (to get bytes, read them by asset id)":
    "当前流不支持该内容：一个「无法识别的内容块」内容块。它只应出现在发送时的请求体中；历史与流中只包含文字块和本机素材块（获取字节请按素材 id 读取）",
  'This stream does not support this content: a "{kind}" content block. It should only appear in the request body when sending; history and the stream contain only text blocks and local asset blocks (to get bytes, read them by asset id)':
    "当前流不支持该内容：一个「{kind}」内容块。它只应出现在发送时的请求体中；历史与流中只包含文字块和本机素材块（获取字节请按素材 id 读取）",
  'asset id "{asset_id}"': "素材 id「{asset_id}」",
  'name "{label}"': "名字「{label}」",
  "type {mime_type}": "类型 {mime_type}",
  "This stream does not support this content: a local asset image, the content block has no usable asset id. An ACP image block needs bytes, not an asset id":
    "当前流不支持该内容：一张本机素材图，该内容块没有可用的素材 id。ACP 图片块需要的是字节，不是素材 id",
  "This stream does not support this content: a local asset image ({facts}), the content block has no usable asset id. An ACP image block needs bytes, not an asset id":
    "当前流不支持该内容：一张本机素材图（{facts}），该内容块没有可用的素材 id。ACP 图片块需要的是字节，不是素材 id",
  "This stream does not support this content: a local asset image, could not get the bytes of that asset (it was deleted, or that lookup failed). An ACP image block needs bytes, not an asset id":
    "当前流不支持该内容：一张本机素材图，无法取得该素材的字节（素材已被删除，或该次查询失败）。ACP 图片块需要的是字节，不是素材 id",
  "This stream does not support this content: a local asset image ({facts}), could not get the bytes of that asset (it was deleted, or that lookup failed). An ACP image block needs bytes, not an asset id":
    "当前流不支持该内容：一张本机素材图（{facts}），无法取得该素材的字节（素材已被删除，或该次查询失败）。ACP 图片块需要的是字节，不是素材 id",
  "Evaluating the user tool file called process.exit({code}): the call was intercepted so the host process would not exit":
    "评估用户工具文件时调用了 process.exit({code}) —— 该调用已被拦截，以免宿主进程退出",
  "Evaluating the user tool file called process.exit({code}) in {file}: the call was intercepted so the host process would not exit":
    "评估用户工具文件时调用了 process.exit({code})：{file} —— 该调用已被拦截，以免宿主进程退出",
  "The input of this call is not valid: a value is required": "本次调用的入参无效：必须提供 value",
  'Setting "{key}" does not accept the value {value}: the field must be true or false':
    "设置「{key}」不接受值 {value}：该字段只能为 true 或 false",
  'Setting "{key}" does not accept the value {value}: the field must be a number':
    "设置「{key}」不接受值 {value}：该字段必须是一个数字",
  'Setting "{key}" does not accept the value {value}: the field must be a number between {min} and {max}':
    "设置「{key}」不接受值 {value}：该字段必须是一个数字，取值范围为 {min} 到 {max}",
  'Setting "{key}" does not accept the value {value}: the field must be a number of at least {min}':
    "设置「{key}」不接受值 {value}：该字段必须是一个数字，不得小于 {min}",
  'Setting "{key}" does not accept the value {value}: the field must be a number of at most {max}':
    "设置「{key}」不接受值 {value}：该字段必须是一个数字，不得大于 {max}",
  'Setting "{key}" does not accept the value {value}: the field must be one of {values}':
    "设置「{key}」不接受值 {value}：该字段只能为 {values} 之一",
  'Setting "{key}" does not accept the value {value}: the field must be a string':
    "设置「{key}」不接受值 {value}：该字段必须是一个字符串",
  'Cannot use {key} of "{file}": this setting must be true or false, so its default is in force (wrote {raw})':
    "无法使用「{file}」中的 {key}：该设置项只能为 true 或 false，改为使用其默认值（写入的是 {raw}）",
  'Cannot use {key} of "{file}": this setting must be a number, so its default is in force (wrote {raw})':
    "无法使用「{file}」中的 {key}：该设置项必须是一个数字，改为使用其默认值（写入的是 {raw}）",
  'Cannot use {key} of "{file}": this setting must be a number between {min} and {max}, so its default is in force (wrote {raw})':
    "无法使用「{file}」中的 {key}：该设置项必须是一个数字，取值范围为 {min} 到 {max}，改为使用其默认值（写入的是 {raw}）",
  'Cannot use {key} of "{file}": this setting must be a number of at least {min}, so its default is in force (wrote {raw})':
    "无法使用「{file}」中的 {key}：该设置项必须是一个数字，不得小于 {min}，改为使用其默认值（写入的是 {raw}）",
  'Cannot use {key} of "{file}": this setting must be a number of at most {max}, so its default is in force (wrote {raw})':
    "无法使用「{file}」中的 {key}：该设置项必须是一个数字，不得大于 {max}，改为使用其默认值（写入的是 {raw}）",
  'Cannot use {key} of "{file}": this setting must be one of {values}, so its default is in force (wrote {raw})':
    "无法使用「{file}」中的 {key}：该设置项只能为 {values} 之一，改为使用其默认值（写入的是 {raw}）",
  'Cannot use {key} of "{file}": this setting must be a string, so its default is in force (wrote {raw})':
    "无法使用「{file}」中的 {key}：该设置项必须是一个字符串，改为使用其默认值（写入的是 {raw}）",
  "Cannot resolve a model for this session: the session names no model id, no agent was named either, and the configuration has no default_model either":
    "无法为该会话解析模型：会话未指定模型 id，也未指定助手，且配置中也没有 default_model",
  'Cannot resolve a model for this session: the session names no model id, agent definition "{agent_id}" names no model_id either, and the configuration has no default_model either':
    "无法为该会话解析模型：会话未指定模型 id，助手定义「{agent_id}」也没有指定 model_id，且配置中也没有 default_model",
  'Endpoint "{id}" is still referenced by model {models}, image model {image_models}: point them at another endpoint first, or delete them':
    "端点「{id}」仍被 模型 {models}、图片模型 {image_models} 引用：请先将它们改到其他端点，或删除它们",
  'Endpoint "{id}" is still referenced by model {ids}: point them at another endpoint first, or delete them':
    "端点「{id}」仍被 模型 {ids} 引用：请先将它们改到其他端点，或删除它们",
  'Endpoint "{id}" is still referenced by image model {ids}: point them at another endpoint first, or delete them':
    "端点「{id}」仍被 图片模型 {ids} 引用：请先将它们改到其他端点，或删除它们",
  'MCP task {task_id} on "{server}" {status}.': "「{server}」上的 MCP 任务 {task_id} {status}。",
  'MCP task {task_id} on "{server}" {status}: {statusMessage}.':
    "「{server}」上的 MCP 任务 {task_id} {status}：{statusMessage}。",
  "{uri} ({reason})": "{uri}（{reason}）",
  "{name}: {problem}": "{name}：{problem}",
};
