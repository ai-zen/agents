# ACP

ACP（Agent Client Protocol）是编辑器与 agent 之间那条 stdio 协议。宿主这一侧由 `AcpPlugin` 提供，命令行用一个子命令把它接到当前的 App 上：

```json
{
  "command": "npx",
  "args": ["-y", "@ai-zen/agents-host@alpha", "acp"]
}
```

把这段配置填进编辑器的 ACP 配置就是全部设置。要指向别处（另一份数据根）加参数：

```json
{
  "command": "npx",
  "args": ["-y", "@ai-zen/agents-host@alpha", "acp", "--ai-zen-dir", "/path/to/data-root"]
}
```

## `agents-host acp` 做什么

1. 确保这份数据根上的 App 在跑（不在跑就以 `--port 0` 起一个后台 App，日志照旧写 `logs/app.log`）；
2. 读本机令牌 `<数据根>/v2/run/token`，连上那台 App；
3. 开一条连接（一个 `connectionId`），订阅 `acp.attach { connectionId }`：宿主发来的 ACP 帧逐行写进 stdout；
4. 读 stdin 的每一行，非空行原样通过 `acp.frame { connectionId, frame }` 交给宿主；
5. stdin 关了就把订阅收掉、连接关掉。

所以 `acp` 自己不解析 ACP 内容，它是一根管子 —— 会话、模型、工具、表单都在 App 里。这也意味着编辑器那一头拿到的会话与宿主其它客户端看到的是同一批：编辑器里建的会话在会话列表里看得见，历史落在同一个库里。

帧的形状要求是一行一份 JSON（ndjson），宿主的 ACP 服务按这个格式读写；下游的每一帧在宿主侧对应一条 `AcpAgent`，一条连接一套。

## 它用的两条过程

| 过程 | 方向 | 说明 |
|---|---|---|
| `acp.attach { connectionId }` | 宿主 → 客户端 | 订阅；每帧 `{ frame }`，一个字符串就是一行 ACP |
| `acp.frame { connectionId, frame }` | 客户端 → 宿主 | 把编辑器发来的一行交给这条连接 |

两条都带令牌闸。同一个 App 上 `connectionId` 不能重复（重名报 `acp-connection-taken`）；连接结束（`acp.attach` 的订阅收掉）之后，那个 id 就能再用。往一个不存在的连接送帧报 `acp-connection-missing`。

这两条路由由 `AcpPlugin`（id `acp`）在 `install` 里推进 `app.routes`，`app.acp` 也在同一处挂上；`agents-host` 装的就是它，`uninstall` 里关掉所有连接。没装 `AcpPlugin` 时这两个名字不在路由表里（调用回 `procedure-missing`），`app.acp` 是 `undefined`（`app.hasService("acp")` 为 `false`）。

## ACP 那边的请求映射成什么

| ACP 请求 | 在宿主里 |
|---|---|
| initialize | 报到版本与能力 |
| session/new | 用 `cwd` 做 `workspace.ensure`，在这个工作区里建一段会话 |
| session/prompt | 往那段会话投消息并跟着它的更新流走 |
| session/list | 按 `cwd` 过滤，列出这个工作区的会话 |
| session/resume / session/close / session/delete | 对应会话的唤醒、掐掉、删除 |
| session/setTitle | 改会话名（`session.rename` 那一路） |
| session/setConfigOption | 换模型、换思考档位（`session.setModel` 那一路） |

额外的附加工作目录（`additionalDirectories`）不支持：一段会话只属于它被建出来的那一个目录，带多个目录的请求会被明确拒掉。模型清单取自目录（`models` 那些行），所以编辑器里能选的模型就是你目录里有的那些。

## 什么时候不需要它

宿主自带的其它客户端（终端、桌面）走的是 WebSocket 那条 tRPC 面，与 ACP 无关。ACP 只在"编辑器按自己的协议接进来"这个场合需要：装了 `AcpPlugin` 才有一条可用的 ACP 路，不装就没有那两条路由，`app.acp` 也是 `undefined`。
