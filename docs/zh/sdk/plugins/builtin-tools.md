# 内置工具（builtin-tools）

`BuiltinToolsPlugin` 注册来源 `builtin-tools`，为工作区提供内置的文件、命令与图片工具。工具是否进入模型的能力清单，由所需域、模型输入能力与助手定义的 `permissions.tools` 在装配时决定，规则见[能力概览与权限](../../host/guide/capabilities.md)。需要文件读写与命令执行的宿主装配该插件。

## 提供内容

| 项 | 值 |
|---|---|
| 导出 | `BuiltinToolsPlugin`；`builtinSource` 同样从包根导出 |
| 插件 id | `builtin-tools` |
| 来源 id | `builtin-tools` |
| 候选维度 | `tools`，名称即工具名，不带前缀 |
| 路由、设置项、事件、服务 | 无 |
| `requires` / `needs` | 无；`install` 仅调用 `app.sources.register(builtinSource(app))` |

## 工具

| 工具 | 用途 | 所需域或模型输入 |
|---|---|---|
| `cwd` | 返回该会话的工作目录 | — |
| `read` | 读取文件，或按行列范围读取其中一段 | — |
| `inspect_file` | 仅返回文件结构：行数、字符数、最长行的列数与行号、平均列宽、行尾格式（LF / CRLF / 混合） | — |
| `write` | 写入文件，缺失的父目录自动创建 | — |
| `exec` | 在该会话的工作目录执行命令并返回输出与退出码 | — |
| `batch_edit` | 一次调用执行多处文本替换，按顺序作用于前一处替换后的内容 | — |
| `edit` | 精确替换一处匹配；`is_replace_all` 为真时替换全部匹配 | — |
| `spawn` | 启动命令后立即返回进程号，不等待结束 | — |
| `view_image` | 将本地图片存为素材并作为图片内容发送给模型 | `assets` 域；模型输入需含 `image` |
| `generate_image` | 按文字描述生成图片并作为素材返回 | `assets` 域且目录中有图片模型 |

`view_image` 与 `generate_image` 的所需域与模型条件声明在 `BuiltinSource` 的候选元数据里（`view_image` 带 `requires: "assets"` 与 `requiresModelInput: "image"`，`generate_image` 带 `requires: "assets"` 与 `requiresImageModels: true`），工具类本身不携带这些字段。`generate_image` 另要求模型目录中存在图片模型（`app.models.image_models()` 非空）。域不存在时装配报告记为 `missing-domain`，没有图片模型时记为 `image-models-missing`，模型不支持图片输入时记为 `model-input`。各工具的使用总览见[工具](../../host/guide/capabilities.md)。

## 参数与结果

- 公共行为：参数不是对象时返回 `The arguments must be a JSON object, got ...`；相对路径按 `ctx.cwd` 解析，绝对路径原样使用；文件操作错误经 `describe` 以错误消息文本返回，不抛出。
- `cwd`：无参数，返回 `ctx.cwd`。
- `read`：`path`、`range`（`[startLine, startCol, endLine, endCol]`，行列均从 0 开始，`-1` 表示末尾，`null` 读取整个文件）。缺少 `path` 时返回 `read expects "path" to be a string`；未给范围且文件超过 300 KiB 时返回说明字节数的拒绝文案，不读取也不截断；读取结果超过 `max_tool_output` 时返回 `Output too large: this read returned ...; not written to disk.` 与行数、字符数，并提示改用 `range` 分段读取。
- `inspect_file`：`path`、`with_col_count_map`；采用流式扫描，无文件大小上限。`with_col_count_map` 为真时结果附 `colCountMap`；整体超过 `max_tool_output` 时只返回概览，并带 `colCountMapOmitted: true` 与 `warning`。结果始终为 JSON。
- `write`：`path`、`content`；成功返回 `success`。
- `exec`：`command`、`timeout`（必填，正整数毫秒）。`timeout` 不是正数时返回 `exec expects "timeout" to be a positive number of milliseconds, got ...`；超过 `MAX_EXEC_TIMEOUT_MS`（10000）时返回 `exec timeout must be at most 10000 ms (got ...): run longer commands with async_exec instead`。结果由 `commandOutputContent` 序列化为 JSON，字段为 `stdout`、`stderr`、`exitCode`、`killed` 与 `terminated`（`timeout` 或 `aborted`）；stdout 与 stderr 合计超过 `max_tool_output` 时写入临时目录下的 `ai-zen/tool-output/<tool>-<stamp>-<rand>/`（`stdout.log`、`stderr.log`），并返回带 `outputTooLarge`、`warning`、`files` 与头尾预览的 JSON。
- `batch_edit`：`path`、`replacements`（每项 `old_text`、`new_text`、`is_replace_all`）。每处替换作用于前一处的结果；全部生效时写盘并返回 `{"result":"success","replacedCount":<n>}`；有替换未匹配、`old_text` 为空或类型不对时，其余替换仍会写盘，返回 `{"result":"partial","replacedCount":<n>,"failed":[...]}`，失败项含 `old_text`、`new_text` 与 `reason`。
- `edit`：`path`、`old_text`、`new_text`、`is_replace_all`；返回 `{"result":...,"matchCount":...,"replacedCount":...}`。`old_text` 为空返回 `{"result":"old_text must not be empty","matchCount":0,"replacedCount":0}`；没有精确匹配返回 `{"result":"No exact match found for the text to replace","matchCount":0}`；多处匹配而 `is_replace_all` 不为真时只替换首处，并在 `result` 中给出 `Warning: replace-all is off (is_replace_all=false), ...`。
- `spawn`：`command`、`cwd`（`null` 表示当前工作目录）、`detached`。启动成功时返回 `{"started":true,"pid":<pid>,"message":"Process started (PID: ...)","note":"..."}`；无法启动时返回 `{"started":false,"pid":null,"message":"Failed to start: ..."}`。标准输入输出被忽略（`stdio: "ignore"`），需要保留输出时在命令内重定向到文件。
- `view_image`：`path_or_url`。按扩展名识别 `.png`、`.jpg`、`.jpeg`、`.gif`、`.webp`；读取后经 `app.assets.put` 存为素材并返回图片内容块。`file://` 地址与指向本机地址的 `http(s)` 地址返回 `Local URLs are not supported ...`；其他远程地址返回 `Remote image URLs are not supported yet: ...`；扩展名不支持时返回 `Unsupported image format "<ext>". Supported formats: JPEG, PNG, GIF, WebP`。
- `generate_image`：`prompt`、`model`、`size`、`quality`。模型取 `model`，未给时为设置项 `default_image_model`；`size` 与 `quality` 未给时取该图片模型的 `default_size` 与 `default_quality`。请求发往 `<endpoint.base_url>/images/generations`，响应中的每张图片按 `b64_json` 或 `url`（需要下载）存入素材，并以图片内容块返回。未配置图片模型时返回 `generate_image: no image model is configured ...`；模型 id 不存在时返回 `generate_image: image model "<id>" does not exist. Available image models: ...`；端点缺少 API key 时返回 `generate_image: the API key of endpoint "<name>" is not set`。

## 使用与配置

```ts
app.use(new BuiltinToolsPlugin());
```

- 可选插件，`agents-host` 已装配；未安装时上述工具不会出现。
- 工具在调用时读取 `app.settings.scoped({ cwd }).max_tool_output`，`generate_image` 另读取 `app.models`；这些服务由预装插件提供。通过 `AppDeps.without` 排除对应插件时，相关工具在装配或调用阶段无法工作。
- 权限维度为 `permissions.tools`；被排除的工具不进入模型的能力清单，原因出现在装配报告与 `host.diagnostics` 中。
- 命令执行：非 Windows 使用 `/bin/sh -c`，Windows 使用 `powershell.exe -NoProfile -NonInteractive -Command`；内存中的输出上限为 16 MiB，超过后进程被终止且输出的尾部丢失。

## 与其他模块的关系

- [工具](../../host/guide/capabilities.md)：各工具与用户工具的使用总览。
- [后台任务](async-tasks.md)：`exec` 的 `timeout` 上限为 10000 毫秒，更长的命令使用 `async_exec`；后者复用本插件的命令执行与输出保护。
- [用户工具](user-tools.md)：磁盘上的 `.js` / `.mjs` 工具文件。
- [能力概览与权限](../../host/guide/capabilities.md)：装配顺序、权限与拒绝原因。

## 相关链接

- [插件](index.md)
- [SDK](../reference.md)
