# 能力

一个会话能用的东西不是写死的一份清单，而是**几个来源在装配那一刻交上来的候选**。来源在 `app.sources` 上登记，可以来自内置插件，也可以来自你自己的插件。

| 来源（`source.id`） | 交什么 | 来自哪颗插件 |
|---|---|---|
| `builtin` | 十把内置工具 | `builtin-tools` |
| `async-tasks` | `async_exec`、`async_timeout` | `async-tasks` |
| `user-tools` | 盘上的 `.js` / `.mjs` 工具文件 | `user-tools` |
| `skills` | 技能（`skills` 维度）与 `load_skill` | `skills` |
| `mcp` | MCP 服务器（`mcps` 维度）与运行期那几把工具 | `mcp` |
| `session-peers` | `create_session` 等四把 | `peer-sessions` |

同名候选只有一个活下来：**后登记的来源胜出**（被丢掉的那一方会在日志里点名）。

## 内置工具

十把内置工具名前缀都是裸名字，能不能进清单由工具自己声明的条件与前缀权限决定：

| 工具 | 做什么 |
|---|---|
| `cwd` | 报出这个会话的工作目录 |
| `read` | 读一个文件或它的一段；不给范围时超过 300 KiB 直接拒读并说明大小；超出输出上限时回一段告警而不是正文，要分段传范围 |
| `inspect_file` | 只报结构不读正文：行数、字符数、最长行的列数与行号、平均列宽、行尾（LF / CRLF / 混合）；流式扫，没有大小上限 |
| `write` | 写文件，缺的父目录会建 |
| `edit` | 精确替换一处，或 `isReplaceAll` 时替换全部 |
| `batch_edit` | 一次调用里做多处替换：按顺序应用，各自作用于前一条改完的内容；不匹配的那条回原因，别的照旧落地 |
| `exec` | 在会话的工作目录里跑一条命令并回输出与退出码；`timeout` 必填；每次调用起一个新进程，`cd` 不带过去；Windows 上走 PowerShell |
| `spawn` | 起一条命令立刻返回，只报 pid，不给退出码与输出；长跑的东西（服务、watcher）用它，输出自己重定向进文件 |
| `view_image` | 把一张本地图片收成素材并发给模型看；远程 URL 与 `file://` 不支持，先下载 |
| `generate_image` | 按描述生成一张图，回来是一条素材；它不返回 URL 也不返回路径 |

`view_image` 声明了"模型要收图片输入"，非视觉模型的候选里就没有它；`generate_image` 声明了它要 `images` 域，没有图片模型时同样不进清单。`async_exec` 与 `async_timeout` 声明要 `tasks` 域。

## 技能

一个技能是一个目录，里面一份 `SKILL.md`；目录名就是技能 id。四层目录，**由近及远**，同名时近的那一层说了算：

1. `<项目>/.ai-zen/skills`
2. `<项目>/.agents/skills`
3. `<数据根>/v2/skills`
4. `~/.agents/skills`

frontmatter 认 `name`、`description`、`license`、`compatibility`、`metadata`；`name` 不给或为空那份技能就不算数，`SKILL.md` 读不出来的目录按坏文件跳过并点名。

技能**不进模型的能力清单**。它进的是 `load_skill` 这把工具的参数说明（每个技能一行：id 与 `description`）。模型真要用某个技能时调 `load_skill { name }`，拿回四样东西：技能正文、这个技能目录的绝对路径、目录里的文件清单、`---` 包起来的正文块。于是只被用到的技能正文才进上下文。

技能还兼一个角色：交接的模板。`handoff` 去技能目录里找 id 为 `handoff` 的技能，找不到就用内置兜底模板。

## MCP

### 五个文件，五层合并

| 层（`McpLayer`） | 文件 | 宿主可写 |
|---|---|---|
| `workspace` | `<项目>/.mcp.json` | 否 |
| `workspaceAiZen` | `<项目>/.ai-zen/mcp.json` | 是 |
| `workspaceAgents` | `<项目>/.agents/mcp.json` | 否 |
| `user` | `<数据根>/v2/mcp.json` | 是 |
| `userAgents` | `~/.agents/mcp.json` | 否 |

先出现的层胜出（近的说话）。文件形状是 `{ "mcpServers": { "<name>": { … } } }`：

```json
{
  "mcpServers": {
    "demo": { "command": "node", "args": ["./server.mjs"], "env": { "TOKEN": "…" } },
    "remote": { "type": "http", "url": "https://example.com/mcp", "headers": { "Authorization": "Bearer …" } }
  }
}
```

传输方式取 `type`、`transport`、`transportType` 里第一个认得的（`stdio` / `http` / `sse`）；都没写时有 `command` 算 `stdio`，有 `url` 算 `http`。`disabled: true` 让这条不进候选 —— 停用写在字段上，不是把条目删掉（删掉会让远处同名的又活过来）。解析不出传输方式的条目被跳过。

管理走 `config.mcp.list` / `config.mcp.update` / `config.mcp.delete`（入参都带 `workspaceId`），它们只写得进上面那两层可写的文件；写别的层回 `not-writable`。

### 运行期

连上的服务器交出的工具不逐个进清单。给出的工具是这五把：

| 工具 | 做什么 |
|---|---|
| `load_mcp` | 连上一个服务器，把它的工具、资源、技能清单读进来；`include_manifest: false` 只连不取 |
| `call_mcp_tool` | 按「服务器 + 工具名 + 参数」直接调一把 |
| `read_mcp_resource` | 读一个资源 |
| `get_mcp_task_result` | 取一个长任务的结果 |
| `cancel_mcp_task` | 取消一个长任务 |

服务器名与工具名也可以连写成别名 `mcp__<server>__<tool>`；模型调一个不认识的工具名时，`unknown-tool-hint` 插件会把这种别名认出来并转成一次代理调用，否则回一句"没有这个工具"（有 MCP 服务器时会顺带提示该怎么调）。

MCP 服务器开的长任务到终态时，会以高优先级往发起它的会话里回投一条消息（来源标签 `mcp:<服务器名>`），提醒模型用 `get_mcp_task_result` 去取结果；发起它的会话已经不在了，这条通知丢掉。

## 用户工具

`<项目>/.agents/tools/` 与 `<数据根>/v2/tools/` 里的 `.js` / `.mjs` 文件，一个文件交一把工具：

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

也认直接交出工具对象（有 `name` / `description` / `parameters` / `call`）的默认导出，或者 `{ function, callback }`。

加载时的行为：

- 文件里没有 `export` 字样就不求值，直接跳过并点名；
- 求值有 5 秒超时；`console.log` / `info` / `debug` 改道到 stderr；`process.exit` / `abort` 被挡下来，算这一个文件加载失败，不影响别的文件；
- 加载失败、格式不认识、工具名与已加载的撞车，都只在日志里点名，然后跳过那一个。

## 权限是三个维度

助手定义上的 `permissions` 有三格：`tools`、`skills`、`mcps`。每一格写 `allow` 或 `deny` 之一，写别的不算数：

```json
{
  "permissions": {
    "tools": { "allow": ["*", "greet"] },
    "skills": { "deny": ["handoff"] },
    "mcps": { "allow": ["socket-pty"] }
  }
}
```

- `allow` 是白名单，`*` 表示全放；`deny` 是黑名单，`*` 表示全禁。
- **缺席等于全拒**：三格里少一格，该维度一个都不放行。定义里整个 `permissions` 都没写，三维都拒。
- 一格同时写 `allow` 与 `deny`、或者两样都没写：告警并当该维度一个都不放行。
- 顶层也可以写 `{ "allow": { "tools": [...], "skills": [...], "mcps": [...] } }` 这种按维度分开的形式；它与分格写法不能同时出现（同时出现告警，全部拒）。

被权限拒掉的东西**不进模型的能力清单** —— 模型看不到它，不是调用了之后被拒。但拒绝的原因会记：装配时写一行日志，并且进 `host.diagnostics { sessionId }` 的 `report`：

| `why` | 意思 |
|---|---|
| `not-allowed` | 白名单里没有 |
| `denied` | 黑名单里有 |
| `missing-domain` | 工具要的域（`assets` / `images` / `sessions` / `tasks`）没有 |
| `model-input` | 工具要模型收图片/文件输入，而当前模型不收 |
| `excluded` | 按会话形态排除（只发生在一对一调用上） |

## 装配的顺序

装配那一刻按这个顺序过：

1. 每个来源报出它的候选（一个来源报错就跳过它并告警）；
2. 同名候选只留后登记那个来源的；
3. 可用性：`requires` 的域在不在、`requiresModelInput` 模型收不收；
4. 权限判定；
5. 形态：一次性调用（`runtime.agent.runOnce`）排除 `create_session`、`read_session_status`、`post_message`、`wake_session`、`async_exec`、`async_timeout` 六把；
6. 实例化留下的那些。

形态取 `lineage`：`null` 算 `human`，其余算 `child`；两种都排除不了上面那六把之外的任何东西，只有 `one-shot` 排。

## 刷新

改了盘上的工具、技能、MCP 文件之后：

- **手动**：`workspace.reload { workspaceId }`。它重读模型目录与配置、重读助手定义（`reread: { config, definitions }`）、让每个来源 `forget` 再 `discover` 这个目录，然后把每个来源交了多少（`sources: [{ id, counts: { tools, skills, mcps }, failed }]`）、可用多少（`available`）、错误（`errors: [{ stage: "config" | "definitions", reason }]`）、没被刷到的其它工作区（`notRefreshed`）一并回给你。模型目录重读过之后，活着的会话的模型选择也一起刷（`refreshModels`）。
- **自动**：设置格 `autoRefreshTools` 有三个档位：

| 档 | 什么时候重扫 |
|---|---|
| `inner-loop-start`（缺省） | 每一轮内循环开始（每次请求之前） |
| `outer-loop-start` | 每一批开始 |
| `off` | 不自动重扫 |

自动重扫是按工作区去重的：同一个工作区同时只有一次 reload 在跑，后来的等那一次。

## 工具中途被换掉

一个会话的 `tools` 字段在第一次请求那一刻定下，之后不再重排 —— 重排会让整段前缀缓存作废。中途来源变了（配置里改了权限、盘上加了工具、某把工具的描述变了），宿主做的不是改清单，而是补一条隐藏消息：

| 表 `session_tools` | 是什么 |
|---|---|
| `sent` | 首次请求时随请求发出去的那份工具声明 |
| `told` | 上一次告诉过模型的那份清单 |

重启或装配之后，宿主拿现在的工具清单与 `told` 做一次 diff：有 `added`、`replaced`、`removed` 就追加一条隐藏的用户消息（来源标签「工具变更」），正文第一句是"请求里的 tools 字段是有意保持旧的"，并叫模型可以直接调 `added` / `replaced` 里列出的名字。`sent` 一直留着，就是请求里那份旧清单。

## 表单

MCP 服务器反过来问人、交接问用户选哪种方式，都用同一套表单：

- 宿主在会话上挂一张表（同一个会话同时只有一张），表里有 `id`、`sessionId`、`message`、`requestedSchema`（JSON Schema 的一个子集：`string` / `number` / `integer` / `boolean` / `array`，带 `enum`、`enumNames`、`min`/`max`、`default` 等）、`blocking`、可选 `buttons`、`createdAt`。
- 客户端用 `form.list { sessionId }` 取它（回 `{ forms }`），用 `form.answer { formId, answer: { action, content? } }` 答它（回 `{ form }`）；`action` 是 `accept`、`decline`、`cancel` 之一。
- 会话的实时流里也会来一条 `_form` 帧，带着当前挂着的表。
- 没有能填表的人（会话不在了、已经挂着一张别的表、schema 画不成表）时，宿主一律回 `cancel`，不排队。一次性调用不挂表单登记表，一律 `cancel`。
