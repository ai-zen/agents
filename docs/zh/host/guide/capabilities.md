---
title: 能力概览与权限
description: "内置工具与用户工具、技能、MCP 的添加方式，权限的 allow/deny 三维规则、刷新时机与表单作答"
locale: zh
---

# 能力概览与权限

本页说明 Agent 可用的能力从何而来、如何添加、如何限制，以及修改后怎样让变更生效；表单作为需要用户作答的统一通道一并说明。各类能力的逐项细节见[内置工具](../../sdk/plugins/builtin-tools.md)、[用户工具](../../sdk/plugins/user-tools.md)、[技能](../../sdk/plugins/skills.md)、[MCP](../../sdk/plugins/mcp.md) 参考页。

## 能力的来源

一个会话可用的能力不是固定清单，而是多个来源在装配时提供的候选集合：内置工具、后台任务工具、用户工具、技能、MCP 服务器、平级会话工具、定时任务工具与会话检索工具各由一个插件提供。同名候选只保留一个，**后登记的来源优先**，被覆盖的一方会写入日志。

装配按以下顺序处理：各来源给出候选 → 同名去重 → 可用性检查（所需域是否存在、模型是否支持相应输入）→ 权限判定 → 形态过滤（一次性调用排除平级会话工具、后台任务工具、定时任务工具与会话检索工具）→ 实例化。

## 内置工具

内置工具的名称不带前缀，是否可用取决于工具声明的条件与权限：

| 工具 | 作用 |
|---|---|
| `cwd` | 返回该会话的工作目录 |
| `read` | 读取文件或其中一段；未指定范围且文件超过 300 KiB 时直接拒绝读取并说明文件大小 |
| `inspect_file` | 只返回文件结构（行数、字符数、行尾格式等），流式扫描，无大小上限 |
| `write` | 写入文件，缺失的父目录自动创建 |
| `edit` | 精确替换一处；`is_replace_all` 为真时替换全部 |
| `batch_edit` | 一次调用执行多处替换，未匹配的替换返回原因，其余仍生效 |
| `exec` | 在会话的工作目录执行命令；`timeout` 必填，单位毫秒且不超过 10000（更久的命令用 `async_exec`） |
| `spawn` | 启动命令后立即返回进程号，不返回退出码与输出 |
| `view_image` | 把本地图片作为素材发送给模型；不支持远程 URL 与 `file://`，需先下载 |
| `generate_image` | 按描述生成图片并作为素材返回，不返回 URL 或路径 |

各工具的参数、结果与命令执行方式见[内置工具参考](../../sdk/plugins/builtin-tools.md)。`view_image` 要求模型支持图片输入且存在素材域（`assets`），`generate_image` 要求存在素材域且配置了图片模型，后台任务工具要求任务域（`asyncTasks`）。

## 会话检索工具

`search` 插件的来源 `session-search` 提供两把只读工具（需要会话域 `sessions`，只对有会话的 agent 开放，一次性调用不提供）：

| 工具 | 作用 |
|---|---|
| `find_session_content` | 在当前工作区（含归档会话）或本会话交接链内搜消息正文，返回片段与 `session_id` / `message_id` |
| `read_session_content` | 按 `session_id` + `message_id` 读回一条消息及前后上下文（隐藏消息也可读） |

检索默认范围内包含归档会话，不提供跨工作区范围；细节与参数见[搜索插件参考](../../sdk/plugins/search.md)。

## 定时任务工具

`schedules` 插件的来源 `schedules` 提供四个工具（需要定时任务域 `schedules`，一次性调用不提供）：

| 工具 | 作用 |
|---|---|
| `schedule_create` | 创建定时任务；默认目标为调用方自己的会话，也可指定触发时新建会话 |
| `schedule_list` | 列出调用方自己创建的任务 |
| `schedule_update` | 修改自己创建的任务的内容、规则、启停或目标 |
| `schedule_delete` | 删除自己创建的任务 |

工具只对创建它（`created_by` 等于调用方会话 id）的任务可见、可改、可删；细则见[定时任务参考](../../sdk/plugins/schedules.md)。

## 用户工具

`<项目>/.agents/tools/` 与 `<数据根>/v2/tools/` 中的 `.js` / `.mjs` 文件，每个文件提供一个工具：

```js
// <项目>/.agents/tools/greet.mjs
export default {
  function: {
    name: "greet",
    description: "返回问候语",
    parameters: { type: "object", properties: { name: { type: "string" } }, required: ["name"] },
  },
  exec: async (args) => `你好，${args.name}！`,
};
```

也接受默认导出工具对象（含 `name`、`description`、`parameters`、`call`）或 `{ function, callback }`。加载时：源码中没有 `export` 的文件不执行；导入有 5 秒超时；`console.log` / `info` / `debug` 重定向到 stderr，`process.exit` / `abort` 被拦截并按加载失败处理。加载失败、格式无法识别或工具名冲突时记录日志并跳过该文件，不影响其他文件。细节见[用户工具参考](../../sdk/plugins/user-tools.md)。

## 技能

技能用于按需提供工作说明。一个技能是一个目录，目录名即技能 id，目录内需要 `SKILL.md`；按由近及远的顺序查找：`<项目>/.ai-zen/skills`、`<项目>/.agents/skills`、`<数据根>/v2/skills`、`~/.agents/skills`，同名时较近的一层优先。

技能**不进入模型的能力清单**，而是进入 `load_skill` 的参数说明（每个技能一行摘要）；模型调用 `load_skill { name }` 时才读取正文，因此只有被使用的技能正文进入上下文。技能也用作交接模板：交接时查找 id 为 `handoff` 的技能，找不到时使用内置模板。数据根自带官方技能 `ai-zen`（随宿主启动写入 `<数据根>/v2/skills/ai-zen/`，目录已存在时不改写）：它说明本机运行环境里各类改动的位置与格式，供 Agent 通过 `load_skill` 按需读取。细节见[技能参考](../../sdk/plugins/skills.md)。

## MCP

MCP 服务器为 Agent 提供外部工具与资源。配置文件分五层，排在前面的层优先：

| 层 | 文件 | 宿主可写 |
|---|---|---|
| `workspace` | `<项目>/.mcp.json` | 否 |
| `workspaceAiZen` | `<项目>/.ai-zen/mcp.json` | 是 |
| `workspaceAgents` | `<项目>/.agents/mcp.json` | 否 |
| `user` | `<数据根>/v2/mcp.json` | 是 |
| `userAgents` | `~/.agents/mcp.json` | 否 |

文件格式为 `{ "mcp_servers": { "<名称>": … } }`：

```json
{
  "mcp_servers": {
    "demo": { "command": "node", "args": ["./server.mjs"], "env": { "TOKEN": "…" } },
    "remote": { "type": "http", "url": "https://example.com/mcp", "headers": { "Authorization": "Bearer …" } }
  }
}
```

未写传输方式时，有 `command` 视为 `stdio`，有 `url` 视为 `http`；`disabled: true` 使该条目退出候选（删除条目会让较远层的同名配置重新生效）。已连接的服务器提供的工具不逐个进入清单，而是由 `load_mcp`、`call_mcp_tool`、`read_mcp_resource` 与任务工具调用；服务器名与工具名也可连写为别名 `mcp__<服务器>__<工具>`。配置的读写通过 `mcp.servers.list` / `mcp.servers.update` / `mcp.servers.delete` 完成，三者只能写入上述两个可写层。细节见 [MCP 参考](../../sdk/plugins/mcp.md)。

## 权限

助手定义中的 `permissions` 按维度分为 `tools`、`skills` 与 `mcps`。每个维度填写 `allow` 或 `deny` 之一，其他写法不计入：

```json
{
  "permissions": {
    "tools": { "allow": ["*", "greet"] },
    "skills": { "deny": ["handoff"] },
    "mcps": { "allow": ["socket-pty"] }
  }
}
```

- `allow` 为白名单，`*` 表示全部允许；`deny` 为黑名单，`*` 表示全部禁止。
- **未填写的维度等于全部拒绝**：缺少某个维度时该维度不放行任何项；定义中完全未写 `permissions` 时，所有维度均拒绝。
- 同一维度同时填写 `allow` 与 `deny`、或两者都未填写时，读取该定义会告警并按该维度全部拒绝处理；经 `agents.create` / `agents.update` 写入这种写法时返回 `agent-permission-ambiguous`。
- 也支持顶层按维度分开的写法 `{ "allow": { "tools": […], "skills": […], "mcps": […] } }`（`deny` 同理）：某个维度写了逐维度的规则时以该规则为准。

被权限排除的能力**不会进入模型的能力清单**：模型看不到它，而不是调用后才被拒绝。拒绝原因写入日志，也可由 `host.diagnostics { session_id }` 读取，取值为 `not-allowed`（不在白名单）、`denied`（在黑名单）、`missing-domain`（所需域不存在）、`image-models-missing`（模型目录中没有图片模型）、`model-input`（模型不支持相应输入）与 `excluded`（一次性调用按形态排除）。

## 使变更生效

修改磁盘上的工具、技能或 MCP 文件后，可以手动刷新或依靠自动刷新让新清单生效：

- **手动刷新**：在终端客户端执行 `/reload`，或调用 `workspace.reload { workspace_id }`。它重新读取模型目录与助手定义，让各来源重新扫描该目录，并返回各来源提供的数量、可用数量与错误；模型目录重新读取后，运行中会话的模型选择同步刷新。
- **自动刷新**：设置项 `autoRefreshTools` 取 `inner-loop-start`（默认，每次请求之前重新扫描）、`outer-loop-start`（每一批开始）或 `off`（不自动扫描）。自动重扫按工作区去重，同一工作区同时只运行一次刷新。

工具清单发生变化时有两种处理方式：

- **增量提示（`hint`，默认）**：会话首次请求时确定的工具清单不中途重排（重排会使前缀缓存失效）；宿主对比当前清单与上一次告知模型的清单，追加一条隐藏消息说明新增、替换或移除的工具。
- **强制刷新（`refresh`）**：把冻结的工具清单直接换成当前装配的一份，不发差额消息，下一次请求的 `tools` 就是当前清单。

助手定义更新引起的会话重启与交接换手用强制刷新；来源变化（`workspace.reload`、自动刷新）默认增量提示，可在 `workspace.reload` 传 `tool_change: "refresh"` 改为强制刷新。`wake` / `restart` 也接受 `tool_change`（缺省 `hint`）。细节见[自动刷新参考](../../sdk/plugins/auto-refresh.md)。

## 表单

MCP 服务器询问参数与交接时询问方式都使用同一套表单：宿主在会话上挂载一张表单（同一会话同时仅一张），包含 `message`、`requestedSchema`（JSON Schema 的子集）、`blocking` 与可选按钮。客户端用 `form.list { session_id }` 获取挂载的表单，用 `form.answer { form_id, answer: { action, content? } }` 作答，`action` 取 `accept`、`decline` 或 `cancel`；会话的实时流中也会收到一条 `_form` 帧。无法呈现或无人作答时，宿主统一返回 `cancel`。细节见[表单参考](../../sdk/plugins/form.md)。
