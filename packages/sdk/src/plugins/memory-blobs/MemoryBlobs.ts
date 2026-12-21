import type { Blobs } from "../../store/Store.js";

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

  pathOf(_id: string): string | undefined {
    return undefined;
  }

  delete(id: string): void {
    this.bytes.delete(id);
  }
}
