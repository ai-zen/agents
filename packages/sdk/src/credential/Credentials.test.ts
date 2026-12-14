/**
 * 凭证域的两件会静默出错的事：本机那一串在重启之后被换掉（客户端下次拿着上一次读走的那一串来连，
 * 就连不上，而两边都没有一句报错），以及库里已吊销的那一串还继续从文件里交付出去。
 *
 * 这两条都只在「跨过一次进程」时才看得出来，所以每一段都真开一次库、关掉、再开一次 —— 内存实现
 * 撑不起这一条（它重启即丢，而「重启之后还认不认」正是要证明的那件事）。
 */
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { SqliteStore } from "../store/SqliteStore.js";
import { systemClock } from "../app/ports.js";
import { Credentials } from "./Credentials.js";
import { ensureLocalToken } from "./local.js";

/** 用例各开一个临时目录；`afterEach` 一个个删掉（不删的话每跑一次就在 /tmp 留一份库） */
const tempDirs: string[] = [];

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "agents-credential-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** 一「次」启动：真开一份库，交回域对象与关它那一下。重启就是再走一遍这个函数 */
function start(dataRoot: string): { credentials: Credentials; close: () => void } {
  const store = new SqliteStore(join(dataRoot, "ai-zen.v2.db"));
  return { credentials: new Credentials({ store, clock: systemClock }), close: () => store.close() };
}

/** 文件里交付的那一串：写进去时带一个换行，读回来按客户端那样去掉 */
function delivered(file: string): string {
  return readFileSync(file, "utf8").trim();
}

describe("本机交付的那一串", () => {
  it("重启之后还是同一串：文件没被重写，库里也仍然认它", () => {
    const dataRoot = tempDir();
    const file = join(dataRoot, "run", "token.v2");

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
      // 文件里那一串没换：客户端上次读走的那一串重启之后还能用
      expect(delivered(file)).toBe(before);
      // 库里也认它。只断言文件没换是不够的：库里认不出时文件照样是旧的，而客户端连不上，
      // 这一条要挡的正是那种「看起来没换」的处境
      expect(second.credentials.verify(before)?.note).toBe("local");
    } finally {
      second.close();
    }
  });

  it("库里吊销过的那一串不再交付：文件换成库认得的另一串，旧的那一串此后验不过", () => {
    const dataRoot = tempDir();
    const file = join(dataRoot, "run", "token.v2");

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
