/** 字节通道的落盘实现：一份字节一份文件，文件名就是键（内容摘要）。 */
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import type { Blobs } from "./Store.js";

/**
 * 数据根下的 `assets/` 目录就是这一份实现。与内存那一份的差别只有一处：它答得出真路径
 * （`pathOf`），「图就在本地」那几处判据靠的正是这个差别。
 * 这里会出什么错：把键当成任意路径拼进来 —— 一个带 `../` 的键会把文件写到目录外去；
 * 键是内容摘要（十六进制），这一层只认这一种形状。
 */
export class FileBlobs implements Blobs {
  constructor(private readonly dir: string) {}

  has(id: string): boolean {
    return existsSync(this.pathOf(id));
  }

  /** 读不出来就是没有：字节通道的键由业务保证唯一，读失败只可能是文件被外面删了 */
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
      throw new Error(`Cannot read the bytes "${id}": a blob key is a content digest, not a path`);
    }
    return join(this.dir, id);
  }

  delete(id: string): void {
    rmSync(this.pathOf(id), { force: true });
  }
}
