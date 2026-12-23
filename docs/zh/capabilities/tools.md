# 工具

## 内置工具

内置工具的名称不设前缀，是否能进入清单取决于工具自身声明的条件与[权限](index.md#权限)：

| 工具 | 作用 |
|---|---|
| `cwd` | 返回该会话的工作目录 |
| `read` | 读取文件或其一部分；未指定范围时，超过 300 KiB 的文件会直接拒绝读取并说明文件大小；超出输出上限时返回一段提示而非正文，需分段指定范围 |
| `inspect_file` | 仅返回文件结构而不读取正文：行数、字符数、最长行的列数与行号、平均列宽、行尾格式（LF / CRLF / 混合）；采用流式扫描，无大小上限 |
| `write` | 写入文件，缺失的父目录会自动创建 |
| `edit` | 精确替换一处；`isReplaceAll` 为真时替换全部 |
| `batch_edit` | 一次调用执行多处替换：按顺序应用，每处作用于前一次替换后的内容；不匹配的替换返回原因，其余替换仍正常生效 |
| `exec` | 在会话的工作目录中执行命令并返回输出与退出码；`timeout` 必填，单位为毫秒且不超过 10000（超时需要更久的命令使用 `async_exec`）；每次调用启动新进程，不保留 `cd` 状态；Windows 上使用 PowerShell |
| `spawn` | 启动命令后立即返回，仅返回进程号，不返回退出码与输出；适用于服务、守护进程等长时任务，输出需自行重定向到文件 |
| `view_image` | 将本地图片作为素材发送给模型查看；不支持远程 URL 与 `file://`，需先下载 |
| `generate_image` | 按描述生成图片并作为素材返回；不返回 URL 或路径 |

`view_image` 声明需要「模型支持图片输入」与 `assets` 域，非视觉模型的候选中不包含该工具；`generate_image` 声明需要 `images` 域，没有图片模型时同样不会进入清单。`async_exec` 与 `async_timeout` 声明需要 `tasks` 域。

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

也支持默认导出工具对象（含 `name` / `description` / `parameters` / `call`），或 `{ function, callback }`。

加载时的行为：

- 文件中不含 `export` 字样时不会执行，直接跳过并在日志中记录；
- 执行有 5 秒超时；`console.log` / `info` / `debug` 重定向到 stderr；`process.exit` / `abort` 会被拦截，视为该文件加载失败，不影响其他文件；
- 加载失败、格式不支持或工具名与已加载工具冲突时，仅在日志中记录并跳过该文件。

添加或修改工具后，需要按[刷新](index.md#刷新)中的说明使新清单生效。
