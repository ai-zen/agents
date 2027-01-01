import { readFile } from "node:fs/promises";
import { join } from "node:path";

import { writeFileAtomic } from "../../app/atomic.js";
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
      await writeFileAtomic(path, text);
    },
  };
}
