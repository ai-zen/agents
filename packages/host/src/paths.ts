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

/** 数据根下那几个固定位置。库名是 ai-zen.v2.db：旧库不碰、不迁移 */
export function pathsFor(dataRoot: string): Paths {
  return {
    dataRoot,
    databaseFile: join(dataRoot, "ai-zen.v2.db"),
    blobDir: join(dataRoot, "assets"),
    configFile: join(dataRoot, "config.json"),
  };
}
