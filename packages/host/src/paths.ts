/** 数据根与它下面那几个固定位置：宿主与命令行读同一份。 */
import { homedir } from "node:os";
import { join } from "node:path";

import type { Paths } from "@ai-zen/agents-sdk";

/** 数据根：环境变量 AI_ZEN_DIR，缺省 ~/.ai-zen */
export function resolveDataRoot(): string {
  const fromEnv = process.env.AI_ZEN_DIR;
  if (fromEnv === undefined || fromEnv === "") return join(homedir(), ".ai-zen");
  return fromEnv;
}

/**
 * 数据根下那几个固定位置。
 * `run/` 下两份各是一个交付口：`host.json` 说这台机器上谁在服务、连哪儿；`token` 给本机客户端一串
 * 能用的凭证明文 —— 后者今天只有一个位置，读写要等凭证那一笔。
 */
export interface HostPaths extends Paths {
  /** 日志目录：ACP 拉起宿主时那一份 `acp-spawn.log` 落在这里 */
  readonly logs: string;
  readonly hostFile: string;
  readonly tokenFile: string;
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
    logs: join(dataRoot, "logs"),
    hostFile: join(run, "host.json"),
    tokenFile: join(run, "token"),
  };
}
