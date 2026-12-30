import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { SqliteStore } from "../sqlite-store/SqliteStore.js";
import { coreIds, systemClock } from "../../app/ports.js";
import { ensureLocalToken } from "./local.js";
import { Credentials } from "./Credentials.js";

const tempDirs: string[] = [];

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "agents-credential-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

async function start(
  dataRoot: string,
): Promise<{ credentials: Credentials; close: () => Promise<void> }> {
  const store = await SqliteStore.open(join(dataRoot, "ai-zen.db"));
  return {
    credentials: new Credentials({ store, clock: systemClock, ids: coreIds }),
    close: () => store.close(),
  };
}

function delivered(file: string): string {
  return readFileSync(file, "utf8").trim();
}

describe("本机交付的那一串", () => {
  it("重启之后还是同一串：文件没被重写，库里也仍然认它", async () => {
    const dataRoot = tempDir();
    const file = join(dataRoot, "run", "token");

    const first = await start(dataRoot);
    try {
      await ensureLocalToken(first.credentials, file);
    } finally {
      await first.close();
    }
    const before = delivered(file);

    const second = await start(dataRoot);
    try {
      await ensureLocalToken(second.credentials, file);

      expect(delivered(file)).toBe(before);

      expect((await second.credentials.verify(before))?.note).toBe("local");
    } finally {
      await second.close();
    }
  });

  it("库里吊销过的那一串不再交付：文件换成库认得的另一串，旧的那一串此后验不过", async () => {
    const dataRoot = tempDir();
    const file = join(dataRoot, "run", "token");

    const first = await start(dataRoot);
    let revoked: string;
    try {
      await ensureLocalToken(first.credentials, file);
      revoked = delivered(file);
      const row = await first.credentials.verify(revoked);
      expect(row).toBeDefined();
      await first.credentials.revoke((row as { id: string }).id);
    } finally {
      await first.close();
    }

    const second = await start(dataRoot);
    try {
      await ensureLocalToken(second.credentials, file);
      const replaced = delivered(file);
      expect(replaced).not.toBe(revoked);
      expect(await second.credentials.verify(replaced)).toBeDefined();
      expect(await second.credentials.verify(revoked)).toBeUndefined();
    } finally {
      await second.close();
    }
  });
});
