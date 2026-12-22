# 快速开始

## 起一台宿主

宿主是一个命令行产物，不需要先全局安装，`npx` 直接拉起：

```console
$ npx -y @ai-zen/agents-host@alpha serve --port 8790
serving at ws://127.0.0.1:8790 (pid 41822, data root /home/you/.ai-zen)
logs: /home/you/.ai-zen/v2/logs/app.log
```

`serve` 只做一件事：**确保这份数据根上的 App 在跑**，然后以 0 退出。真干活的是它拉起来的后台进程（内部子命令 `agents-host app`），日志落在那两行里给出的 `app.log`。再敲一次 `serve` 是安全的：它发现 App 已经在跑，就打印 `already serving at ws://… : nothing to do` 然后退 0。

停了它用 `agents-host stop`。要换端口、换监听地址、挂中继，见[宿主](host.md)。

## 数据根

数据根按这个顺序决定：

| 来源 | 例 |
|---|---|
| `--ai-zen-dir <path>` | `agents-host serve --ai-zen-dir /tmp/demo` |
| 环境变量 `AI_ZEN_DIR` | `AI_ZEN_DIR=/tmp/demo agents-host serve` |
| 缺省 | `~/.ai-zen` |

这一代写下的东西全在 `<数据根>/v2/` 下：

| 路径 | 是什么 |
|---|---|
| `ai-zen.db` | SQLite 库：工作区、会话、消息、素材、通知、凭据、模型目录 |
| `settings.json` | 用户级设置（JSONC） |
| `mcp.json` | 用户级 MCP 服务器配置 |
| `agents/<id>.json` | 助手定义，文件名就是 id |
| `skills/`、`tools/` | 用户级技能与用户工具 |
| `plugins/`、`plugins.json` | 用户插件目录与启停状态 |
| `assets/` | 素材的字节，按内容摘要分文件 |
| `memory/memory.md` | 跨会话记忆 |
| `logs/app.log` | 后台 App 的日志 |
| `run/` | `host.json`、`token`、`app.lock`、`next-version.json`、中继那两份 |

首启会把出厂那两份文件落盘：默认助手定义 `agents/default.json` 与用户级 `mcp.json`（`socket-pty`、`chrome-devtools` 两台）。模型目录的出厂清单一向由代码合并进来，库里只存你改过或自建的那几条。一个数据根同时只住一台 App，靠 `run/app.lock` 把门。细节见[宿主](host.md)。

## 连上它

终端客户端在另一个仓，装上之后指定地址即可：

```console
$ npm i -g @ai-zen/cli
$ ai --server ws://127.0.0.1:8790
```

不带 `--server` 时客户端先到连接屏：选「本机」就在本机确保宿主在跑，选「远程」就填地址与令牌。令牌那一列不用手填本机的 —— 本机实例起来时把凭证写进 `<数据根>/v2/run/token`（文件权限 `0600`），客户端读它。别的设备要令牌就用 `agents-host token create --note <名字>`，明文只在创建时印一次，库里只留 SHA-256。

## 配一个模型

模型目录是**库里的实体**，不是设置文件里的文本。出厂的四个端点都在，缺的是密钥：

| 端点 id | 名字 | baseUrl |
|---|---|---|
| `openai` | OpenAI | `https://api.openai.com/v1` |
| `bigmodelcn` | BigModelCN (Zhipu AI) | `https://open.bigmodel.cn/api/paas/v4` |
| `deepseek` | DeepSeek | `https://api.deepseek.com/v1` |
| `opencode-go` | OpenCode Go | 由代码给出 |

把要用的那个端点填上 `apiKey` 就行 —— 走 `models.endpoints.update`（终端客户端里是 `/key` 那一屏），或者任何连上了宿主的客户端去调它。出厂那四个端点与它们下面的模型由代码给出：端点填得了密钥、删不得；内置端点上的模型改不了也删不掉。要加自己的模型，先 `models.endpoints.create` 建一个自己的端点。填上密钥时若还没有 `defaultModel`，宿主会把这个端点标了 `primary` 的模型设成 `defaultModel`。

想让新会话不写模型也能跑，把 `defaultModel` 设成一个存在的模型（`settings.set`，值必须是目录里的 id）。一个会话用哪个模型按三级解析：**会话 > 助手定义 `modelId` > `settings.json` 的 `defaultModel`**；三级都取不到就报 `model-missing`，不会静默替你挑一个。细节见[设置](settings.md)与[会话](sessions.md)。

## 说第一句话

交互界面里直接打字。不开界面也行，命令行把一句话投进一个会话：

```console
$ npx -y @ai-zen/agents-host@alpha send --session <id或名字> -- "把这段错误日志归个类"
{"sessionId":"...","messageId":"..."}
```

`--session` 认会话 id，也认名字（名字唯一时）；`--priority` 缺省 `high`，`--source` 给这句话一个来源标签，`--idempotency-key` 让同键同文的重复投递只落一条。目标会话眼下没有活着的 agent 时它会拒绝，并说明先唤醒它。`send` 本身会先把这份数据根上的 App 叫起来（以 `--port 0` 起，端口由系统挑）。

## 没有终端也能用

宿主不是必需品。`@ai-zen/agents-sdk` 是个库，`App` 加几颗插件就是一台可用的根 —— 同样的域服务，没有后台进程，也不开端口：

```ts
import {
  App,
  BuiltinToolsPlugin,
  ConfigPlugin,
  CredentialsPlugin,
  DefinitionsPlugin,
  FileBlobsPlugin,
  SettingsPlugin,
  SkillsPlugin,
  SqliteStorePlugin,
  TrpcPlugin,
  pathsFor,
} from "@ai-zen/agents-sdk";

const app = new App({ paths: pathsFor("./demo-data") });

app.use(new SqliteStorePlugin());   // 存储：换 MemoryStorePlugin 就是内存库
app.use(new FileBlobsPlugin());     // 字节：换 MemoryBlobsPlugin 就是内存
app.use(new SettingsPlugin());      // 设置登记表
app.use(new ConfigPlugin());        // 模型目录
app.use(new DefinitionsPlugin());   // 助手定义
app.use(new CredentialsPlugin());   // 访问令牌（TrpcPlugin 的令牌闸与 run/token 靠它）
app.use(new BuiltinToolsPlugin());
app.use(new SkillsPlugin());
app.use(new TrpcPlugin({ host: "127.0.0.1", port: 8790 }));

await app.start();                  // 按 requires 顺序安装插件；install 里连读盘、起服务一起做完
const { token } = app.credentials.create("demo");
console.log(token);
```

`app.use` 只登记，`app.start()` 才安装。`TrpcPlugin` 起 WebSocket、写 `run/host.json` 并（回环地址时）生成 `run/token`；不装它就没有对外的门。`pathsFor` 摆出的是 `<数据根>/v2/` 那套布局。整个导出面见 [SDK](sdk.md)。

## 从源码起

```bash
pnpm install
pnpm -r --filter '@ai-zen/agents-host...' build
node packages/host/dist/cli.js serve --ai-zen-dir /tmp/ai-zen-demo --port 0
```

`--port 0` 让系统挑一个空端口，实际用哪个写在 `<数据根>/v2/run/host.json` 的 `url` 里。仓根还有 `pnpm dev`，它跑的就是上面这套再 `serve`。

## 下一步

- 宿主有哪些命令、数据根长什么样：[宿主](host.md)
- 一个会话怎么起来、模型怎么解析、交接怎么发生：[会话](sessions.md)
- 加自己的工具、技能、MCP：[能力](capabilities.md)
