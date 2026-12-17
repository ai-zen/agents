/**
 * `settings.json` 的默认读写口：`AppDeps.settings` 不交时用它（与 `clock` / `log` / `fetch` 那几格同一条：
 * 不装产品的装配方不必逐格重复同一份）。
 *
 * 读交回**那份文本**（`TRD.md` §18.3）：文件不在是空串 —— 一份全新的数据根没有这个文件，那不是坏文件；
 * 别的原因读不出来往上抛，由设置那一域折成「按默认跑 + 点名」。
 *
 * 写是临时文件 + rename（与 `writeJsonFile` 同一个手法）：一份文件不留半份 —— 半份 `settings.json` 就是
 * 一份读不出来的设置，用户下一次启动会看到按默认跑。
 */
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

import type { SettingsFile } from "./Settings.js";

/**
 * 一个项目那一份 `settings.json` 在哪儿：`<项目>/.ai-zen/settings.json`。
 *
 * 与 MCP 的 `workspaceAiZen` 那一层同一个目录（`plugins/mcp/discover.ts`）：项目自己的东西都放在
 * `<项目>/.ai-zen/` 下面，用户要改两样时找的是同一个地方。**这一格只算路径**：文件不在就是没有
 * 这一层，谁都不建它（`Settings` 那一域读到空串就按「项目没改过任何一格」算）。
 */
export function projectSettingsFile(cwd: string): string {
  return join(cwd, ".ai-zen", "settings.json");
}

export function settingsFileAt(path: string): SettingsFile {
  return {
    async read(): Promise<string> {
      try {
        return await readFile(path, "utf-8");
      } catch (cause) {
        if ((cause as NodeJS.ErrnoException).code === "ENOENT") return "";
        throw cause;
      }
    },
    async write(text: string): Promise<void> {
      await mkdir(dirname(path), { recursive: true });
      const temporary = `${path}.${process.pid}.tmp`;
      await writeFile(temporary, text, "utf-8");
      await rename(temporary, path);
    },
  };
}
