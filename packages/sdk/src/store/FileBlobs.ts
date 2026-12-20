import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import type { Blobs } from "./Store.js";

export class FileBlobs implements Blobs {
  constructor(private readonly dir: string) {}

  has(id: string): boolean {
    return existsSync(this.pathOf(id));
  }

  get(id: string): Uint8Array | undefined {
    try {
      return new Uint8Array(readFileSync(this.pathOf(id)));
    } catch {
      return undefined;
    }
  }

  put(id: string, bytes: Uint8Array): void {
    const target = this.pathOf(id);
    mkdirSync(this.dir, { recursive: true });
    writeFileSync(target, bytes);
  }

  pathOf(id: string): string {
    if (!/^[A-Za-z0-9_-]+$/.test(id)) {
      throw new Error(`读不出字节「${id}」：这个键是一份内容摘要，不是路径`);
    }
    return join(this.dir, id);
  }

  delete(id: string): void {
    rmSync(this.pathOf(id), { force: true });
  }
}
