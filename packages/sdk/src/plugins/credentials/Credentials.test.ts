import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { SqliteStore } from "../sqlite-store/SqliteStore.js";
import { coreIds, systemClock } from "../../app/ports.js";
import { ensureLocalToken } from "../../modules/credential/local.js";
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

function start(dataRoot: string): { credentials: Credentials; close: () => void } {
  const store = new SqliteStore(join(dataRoot, "ai-zen.db"));
  return {
    credentials: new Credentials({ store, clock: systemClock, ids: coreIds }),
    close: () => store.close(),
  };
}

function delivered(file: string): string {
  return readFileSync(file, "utf8").trim();
}

describe("本机交付的那一串", () => {
  it("重启之后还是同一串：文件没被重写，库里也仍然认它", () => {
    const dataRoot = tempDir();
    const file = join(dataRoot, "run", "token");

    const first = start(dataRoot);
    try {
      ensureLocalToken(first.credentials, file);
    } finally {
      first.close();
    }
    const before = delivered(file);

    const second = start(dataRoot);
    try {
      ensureLocalToken(second.credentials, file);

      expect(delivered(file)).toBe(before);

      expect(second.credentials.verify(before)?.note).toBe("local");
    } finally {
      second.close();
    }
  });

  it("库里吊销过的那一串不再交付：文件换成库认得的另一串，旧的那一串此后验不过", () => {
    const dataRoot = tempDir();
    const file = join(dataRoot, "run", "token");

    const first = start(dataRoot);
    let revoked: string;
    try {
      ensureLocalToken(first.credentials, file);
      revoked = delivered(file);
      const row = first.credentials.verify(revoked);
      expect(row).toBeDefined();
      first.credentials.revoke((row as { id: string }).id);
    } finally {
      first.close();
    }

    const second = start(dataRoot);
    try {
      ensureLocalToken(second.credentials, file);
      const replaced = delivered(file);
      expect(replaced).not.toBe(revoked);
      expect(second.credentials.verify(replaced)).toBeDefined();
      expect(second.credentials.verify(revoked)).toBeUndefined();
    } finally {
      second.close();
    }
  });
});
