import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

import type { SettingsFile } from "./Settings.js";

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
