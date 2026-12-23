# 扫描拦截（scan-guard）

`ScanGuardPlugin`（id `scan-guard`）在 `toolStart` 阶段检查 `exec`、`async_exec` 与 `spawn` 的命令行，拒绝整个磁盘范围的扫描与未排除 `node_modules` 的递归扫描，并把改写方式写在拒绝原因里返回给模型。它只判断命令行的写法，不执行命令，也不提供任何服务或路由。

## 提供内容

| 项 | 值 |
|---|---|
| 导出 | `ScanGuardPlugin`、`scanVerdictOf`、`ALLOW_NODE_MODULES` |
| 插件 id | `scan-guard` |
| 管线 | `toolStart` |
| 服务、路由、设置项、通知、事件 | 无 |
| `requires` / `needs` | 无 |

## 判定方式

只处理 `exec`、`async_exec` 与 `spawn`，参数里读不到 `command` 时放行（由工具自身回答）。命令行按 `&&`、`||`、`;`、`|` 与换行分段，逐段取动词（跳过 `sudo`、`env`、`xargs` 等前缀与 `VAR=…` 赋值，取路径的最后一段），然后按下列三档判定：

| 档位 | 条件 | 结果 |
|---|---|---|
| 整个磁盘 | 目标为 `/`、`~`、`$HOME`、本会话目录的祖先目录，或系统目录（`/usr`、`/var`、`/etc`、`/bin`、`/lib`、`/opt`、`/proc`、`/sys`） | 拒绝 |
| 递归扫描 | 扫描动词为 `find`、`grep`、`rg`、`du`、`ls`、`tree`、`fd` 且写法为递归，命令中既没有排除 `node_modules` 的写法，也没有 `ALLOW_NODE_MODULES` | 拒绝 |
| 无法判定 | 扫描段中含 `$` 或反引号，或此前的 `cd` 目标无法确定（含变量、或没有给出目录） | 拒绝 |

- 递归写法的判定：`grep` 的 `-r` / `-R` / `--recursive`，`ls` 的 `-R` / `--recursive`，`find` 没有 `-maxdepth 1`（含未给 `-maxdepth`），`rg` / `du` / `tree` / `fd` 默认递归。
- 排除写法（任一即放行）：`--exclude-dir=node_modules`、`--exclude-dir node_modules`、`--exclude=node_modules`、`--ignore=node_modules`、`-I node_modules`、`find … -name node_modules -prune`、`-not -path …node_modules…`、`-path */node_modules/*`。
- `rg` 默认排除忽略文件，因此只有关闭忽略规则的写法（`-u`、`-uu`、`--no-ignore`、`--no-ignore-vcs`、`--no-ignore-parent`）才按未排除处理。
- 工具的 `cwd` 参数是相对路径的解析起点；`cd <目录>` 会改变其后各段的基准目录。
- 目标缺省时按 `.` 处理（因此 `find` 不给目标命中第二档，而非第一档）；不是扫描动词的段落（`cat`、`npm`、不带 `-R` 的 `ls`）放行；`read`、`inspect_file`、`write` 等工具的参数不参与判定。

## 拒绝文案

三档拒绝都以一句英文写回，模型读到的是该条工具消息的正文。整个磁盘一档按目标替换其中的描述（`the root of the filesystem`、`your home directory`，或 `<目标> (a system directory or a parent of this session's directory)`）：

```
Blocked: "<command>" scans <目标描述> — a whole-disk scan is not allowed here: it reads the whole disk and this machine (2 cores, 1.9 GB of memory) falls over. Name a path inside this session's directory instead, such as "." or one specific subdirectory that really holds what you need.
```

递归扫描一档：

```
Blocked: "<command>" is a recursive scan that does not exclude node_modules — walking every node_modules tree is what this guard is here for. Exclude it in the command itself: grep -r --exclude-dir=node_modules …; find … -name node_modules -prune; du --exclude=node_modules; ls -R --ignore=node_modules; tree -I node_modules; fd --exclude node_modules. If you really need to scan node_modules, put ALLOW_NODE_MODULES in the command (e.g. ALLOW_NODE_MODULES=1 grep -r <pattern> . or a trailing "# ALLOW_NODE_MODULES" comment). To read one package, point at it: grep -r --include='*.js' <pattern> node_modules/<package>.
```

无法判定一档：

```
Blocked: "<command>" cannot be checked — it contains a variable or command substitution, so neither the scan target nor whether node_modules is excluded can be read. Write it out with explicit paths and explicit exclusions (e.g. grep -r --exclude-dir=node_modules <pattern> ./src), and put ALLOW_NODE_MODULES in the command if you really need to scan node_modules.
```

正文随源码为英文，不随宿主语言变化。

## `ALLOW_NODE_MODULES`

在命令中写出 `ALLOW_NODE_MODULES`（环境变量前缀如 `ALLOW_NODE_MODULES=1 grep -r …`，或行尾注释 `# ALLOW_NODE_MODULES`）即可放行第二档的递归扫描。该标记只对第二档生效：带着它扫描整个磁盘或系统目录仍然被拒绝。

## 与其他模块的关系

- 拒绝句作为该次工具调用的结果正文交回模型，工具本身不会被调用；放行时工具照常执行。
- 命令中的 `cwd` 解析与 [工具](../../host/guide/capabilities.md) 的 `cwd` 参数一致；判定不依赖任何插件提供的服务。
- `scanVerdictOf` 与 `ALLOW_NODE_MODULES` 由包根导出，可在测试或自定义拦截中使用同一判据。
- [插件](index.md)：插件接口与内置插件清单。

## 相关链接

- [工具](../../host/guide/capabilities.md)
- [插件](index.md)
- [SDK](../reference.md)
