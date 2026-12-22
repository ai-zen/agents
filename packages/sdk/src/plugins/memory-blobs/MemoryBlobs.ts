import type { Blobs } from "../../store/Store.js";

export class MemoryBlobs implements Blobs {
  private readonly bytes = new Map<string, Uint8Array>();

  async has(id: string): Promise<boolean> {
    return this.bytes.has(id);
  }

  async get(id: string): Promise<Uint8Array | undefined> {
    return this.bytes.get(id);
  }

  async put(id: string, bytes: Uint8Array): Promise<void> {
    this.bytes.set(id, bytes);
  }

  pathOf(_id: string): string | undefined {
    return undefined;
  }

  async delete(id: string): Promise<void> {
    this.bytes.delete(id);
  }
}
