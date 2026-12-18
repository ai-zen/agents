/**
 * 数据根、用户主目录与它们下面那几个固定位置：宿主与命令行读同一份。
 *
 * **这一代的每一处落点都在 `<数据根>/v2/` 下，数据根的第一层一个字节都不写。**
 *
 * 为什么在 `v2/` 下：数据根这一格两个版本**同名同义**（`AI_ZEN_DIR`，缺省 `~/.ai-zen`，旧版
 * `reference/agents/packages/host/src/infra/paths.ts` 的读数与新版的 `resolveDataRoot()` 逐字一样），
 * 于是用户显式指定过的那个目录里放的是旧版的数据，缺省那一个也是。旧版在同一层写 `config.json` /
 * `agents/` / `sub-agents/` / `logs/` / `mcp.json` / `ai-zen.db` / `run/{host,token,next-version}` ——
 * 同名共存不是「兼容」，是两个产品共用一个邮箱：旧版写下的一份会被新版读成自己的（一份 `config.json`
 * 里的模型、一个 `agents/` 里同名的定义、一份指着另一版的 `run/host.json`、一份别人的库），而这句话
 * 反过来同样成立。**不设开关**：不是只对缺省根做的事 —— 显式给的那个数据根里同样是旧数据。
 *
 * ## 一套版本隔离规则（两句话，能背下来）
 *
 * 1. **一代一层目录、目录里用本名**：这一代与上一代靠**一层目录**分开（`<数据根>/v2/`），不靠文件名
 *    —— 目录里面每一个名字都是这一代内部的契约名，与「代」无关（库就叫 `ai-zen.db`，发现文件就叫
 *    `run/host.json`）。上一代那个同名的文件在上一代的目录里，两者互不相识。所以这里**没有**
 *    `ai-zen.v2.db` / `host.v2.json` / `token.v2` / `next-version.v2.json` 那种双份标注 —— 那会把
 *    同一件事（哪一代）标两遍，还让人猜哪一层算数：代只在路径上说一次，说在目录那一层。
 * 2. **文件内 `version` 说自己的形状**：内部 JSON（`agents/*.json` / `sub-agents/*.json`）带一格
 *    `"version": 2`（`app/generation.ts`），管的是「这一份的形状是哪一代」
 *    —— 因为文件会被拷走、被手抄、项目级那几份还跨版本共享，路径管不到那些情形。
 *
 * **两个数是同一个：`@ai-zen/agents-sdk` 的主版本**（仓主 2026-12-15 定；今天 sdk 是 `2.0.0-alpha.11`，
 * 所以目录叫 `v2`、文件里写 `2`；sdk 到 3.x 两处一起变成 `v3` / `3`）。内容里的那一格**不是产品版本**
 * （宿主是 `0.2.0-alpha.12`，客户端另算），也不是发现文件里那一格 `version`（那是宿主的**构建版本**）。
 *
 * 数据根仍然是数据根（`PRD 08-client:94` 那句「数据根缺省 `~/.ai-zen`」字面不动）：`AI_ZEN_DIR` /
 * `--ai-zen-dir` 指的是同一个目录，`pathsFor()` 交回来的 `dataRoot` 那一格也仍然是它；变的是这一代
 * 把自己的东西放在它的 `v2/` 下面。
 *
 * 保证什么：`pathsFor(dataRoot)` 是这一代每一个落点的**唯一出处** —— 宿主的装配、ACP 拉起宿主时传的
 * 目录、客户端拉起宿主、播种、崩溃现场、用户工具与技能那一层、客户端的记忆文件都问它，没有第二处
 * 自己拼。
 *
 * 从不做什么：**不读旧版的任何一份文件**（数据根第一层的 `ai-zen.db`、`run/host.json`、`run/token`、
 * `run/next-version.json`、`config.json`、`agents/`、`sub-agents/`、`logs/`、`mcp.json`）—— 没有迁移、
 * 没有兼容读、没有「看见旧的就在那儿起」。那几份在新版眼里不存在。
 */
import { homedir } from "node:os";
import { join } from "node:path";

import type { Paths } from "../app/App.js";

/**
 * 这一代自己的那一层目录名：`<数据根>/v2`（`v2` = sdk 的主版本，见文件头）。
 *
 * 它不是一个可以换的缺省值 —— 换它等于把「这一代的落点在哪儿」变成一件每台机器可以不同的事，
 * 而隔离的判据正是「旧版那一层里没有我们的东西」。
 */
const GENERATION_DIR = "v2";

/** 数据根：环境变量 AI_ZEN_DIR，缺省 ~/.ai-zen（与旧版同一个读数，这一格两代同义） */
export function resolveDataRoot(): string {
  const fromEnv = process.env.AI_ZEN_DIR;
  if (fromEnv === undefined || fromEnv === "") return join(homedir(), ".ai-zen");
  return fromEnv;
}

/**
 * 数据根下那几个固定位置，外加用户主目录那一格。全部在 `<数据根>/v2/` 下（见文件头）。
 *
 * `run/` 下那几份各是一个交付口：`app.lock` 说这一份数据根此刻归哪个进程（独占，一个数据根只许一台
 * App，见 `app/AppLock.ts`）；`host.json` 说这台机器上谁在服务、连哪儿；`token` 给本机客户端一串
 * 能用的凭证明文（本机实例的启动那一趟写它、客户端读它，对外实例不写）；`next-version.json` 说下一拍
 * 该跑哪一版（升级 pin，由 `host.upgrade` 写、由启动方式读）；`relay-id` 与 `relay.key` 是经中转那一路的
 * 路由键与预共享密钥（只给 `--relay` 那一支用；see {@link HostPaths.relayIdFile}）。前三个名字与旧版那三个
 * **同名**，隔离靠的是那一层目录：这一份 `v2/run/host.json` 与旧版那份 `run/host.json` 不在同一个目录里，
 * 谁也读不到谁。
 *
 * `cliDir` 是客户端记忆那一层（`connection.json` / `last-session.json` / `last-workspace.json` /
 * `preferences.json`）：它也在这一代的目录里，与宿主那几份隔开的那条线因此只有一处（这一份文件）。
 */
export interface HostPaths extends Paths {
  /** 日志目录：ACP 拉起宿主时那一份 `acp-spawn.log` 落在这里 */
  readonly logs: string;
  /** 客户端记忆那一层：`<数据根>/v2/cli/`（客户端写它的记忆文件都在它下面） */
  readonly cliDir: string;
  readonly hostFile: string;
  readonly tokenFile: string;
  /** `run/next-version.json`：升级 pin，说「下一拍该跑哪一版」；由 `host.upgrade` 写 */
  readonly versionPinFile: string;
  /**
   * `run/relay-id`：宿主在中转登记用的路由键（`hostId`）。`--relay` 且没给 `--relay-id` 时
   * 由宿主自己生成一次写下来（`relay/identity.ts`），此后每次读它；不是凭据，但也不进 `settings.json`。
   */
  readonly relayIdFile: string;
  /**
   * `run/relay.key`：中转那一道预共享密钥（`hostKey`）。**人放的**（`chmod 600`），宿主只读、从不生成；
   * 凭证不进 `settings.json`（`TRD.md` §18.6）。
   */
  readonly relayKeyFile: string;
}

/** 库名在这一代里就叫 `ai-zen.db`：旧库在旧版那一层，不碰、不迁移、不认 */
export function pathsFor(dataRoot: string): HostPaths {
  const mine = join(dataRoot, GENERATION_DIR);
  const run = join(mine, "run");
  return {
    dataRoot,
    generationDir: mine,
    databaseFile: join(mine, "ai-zen.db"),
    blobDir: join(mine, "assets"),
    settingsFile: join(mine, "settings.json"),
    // 用户级记忆那一份（`<这一代>/memory/memory.md`）：一份数据根一份，只有这一层。它不是偏好 ——
    // 那是数据根下一份人可编辑的 md，与 `agents/*.json` 并列，所以不在 `settings.json` 里
    memoryFile: join(mine, "memory", "memory.md"),
    // 用户插件那两格（`TRD.md` §6.6）：一层目录、一个插件一个子目录，另有一份记着谁被停用的状态表。
    // 与 `settings.json` 同一层：这一代的东西全在 `v2/` 下，数据根第一层一个字节都不写
    pluginsDir: join(mine, "plugins"),
    pluginsFile: join(mine, "plugins.json"),
    agentsDir: join(mine, "agents"),
    subAgentsDir: join(mine, "sub-agents"),
    // 用户主目录那一格：今天只有技能那四层里最远的一层 `~/.agents/skills` 用它。哪个域在它下面
    // 有层、层叫什么，由那个域自己说 —— 这一格只回答「用户主目录在哪儿」
    homeDir: homedir(),
    logs: join(mine, "logs"),
    cliDir: join(mine, "cli"),
    hostFile: join(run, "host.json"),
    appLockFile: join(run, "app.lock"),
    tokenFile: join(run, "token"),
    versionPinFile: join(run, "next-version.json"),
    relayIdFile: join(run, "relay-id"),
    relayKeyFile: join(run, "relay.key"),
  };
}
