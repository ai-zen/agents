/** 数据根、用户主目录与它们下面那几个固定位置：宿主与命令行读同一份。 */
import { homedir } from "node:os";
import { join } from "node:path";

import type { Paths } from "../app/App.js";

/** 数据根：环境变量 AI_ZEN_DIR，缺省 ~/.ai-zen */
export function resolveDataRoot(): string {
  const fromEnv = process.env.AI_ZEN_DIR;
  if (fromEnv === undefined || fromEnv === "") return join(homedir(), ".ai-zen");
  return fromEnv;
}

/**
 * 数据根下那几个固定位置，外加用户主目录那一格。
 * `run/` 下三份各是一个交付口：`host.v2.json` 说这台机器上谁在服务、连哪儿；`token.v2` 给本机客户端一串
 * 能用的凭证明文（本机实例的启动那一趟写它、客户端读它，对外实例不写）；`next-version.v2.json` 说下一拍
 * 该跑哪一版（升级 pin，由 `host.upgrade` 写、由启动方式读）。
 *
 * 三份都带 `.v2`：这一版与旧版是两件事（库名早就分开了 —— `ai-zen.v2.db` 与 `ai-zen.db`），`run/`
 * 下这三个名字说的是这一版的契约。同名共存的话，旧版写下的一份会被新版读成自己的（发现文件形状
 * 不同、pin 指到另一版），而那不是「兼容」，是两个产品共用一个邮箱。旧版继续用它的 `host.json` /
 * `token` / `next-version.json`，彼此不覆盖。
 */
export interface HostPaths extends Paths {
  /** 日志目录：ACP 拉起宿主时那一份 `acp-spawn.log` 落在这里 */
  readonly logs: string;
  readonly hostFile: string;
  readonly tokenFile: string;
  /** `run/next-version.v2.json`：升级 pin，说「下一拍该跑哪一版」；由 `host.upgrade` 写 */
  readonly versionPinFile: string;
}

/** 库名是 ai-zen.v2.db：旧库不碰、不迁移 */
export function pathsFor(dataRoot: string): HostPaths {
  const run = join(dataRoot, "run");
  return {
    dataRoot,
    databaseFile: join(dataRoot, "ai-zen.v2.db"),
    blobDir: join(dataRoot, "assets"),
    configFile: join(dataRoot, "config.json"),
    agentsDir: join(dataRoot, "agents"),
    subAgentsDir: join(dataRoot, "sub-agents"),
    // 用户主目录那一格：今天只有技能那四层里最远的一层 `~/.agents/skills` 用它。哪个域在它下面
    // 有层、层叫什么，由那个域自己说 —— 这一格只回答「用户主目录在哪儿」
    homeDir: homedir(),
    logs: join(dataRoot, "logs"),
    hostFile: join(run, "host.v2.json"),
    tokenFile: join(run, "token.v2"),
    versionPinFile: join(run, "next-version.v2.json"),
  };
}
