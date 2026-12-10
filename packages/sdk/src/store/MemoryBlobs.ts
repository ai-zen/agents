/** 字节通道的内存实现：字节只活在进程里，答不出磁盘路径。 */
import type { Blobs } from "./Store.js";

export class MemoryBlobs implements Blobs {
  private readonly bytes = new Map<string, Uint8Array>();

  has(id: string): boolean {
    return this.bytes.has(id);
  }

  get(id: string): Uint8Array | undefined {
    return this.bytes.get(id);
  }

  put(id: string, bytes: Uint8Array): void {
    this.bytes.set(id, bytes);
  }

  /** 这里会出什么错：有人会以为所有实现都答得出路径 */
  pathOf(id: string): string | undefined {
    return undefined;
  }

  delete(id: string): void {
    this.bytes.delete(id);
  }
}
