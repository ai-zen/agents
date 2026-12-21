import type { App } from "../../app/App.js";
import type { Plugin } from "../../app/Plugin.js";
import { MemoryBlobs } from "./MemoryBlobs.js";

export { MemoryBlobs } from "./MemoryBlobs.js";

export class MemoryBlobsPlugin implements Plugin {
  readonly id = "memory-blobs";

  constructor(private readonly blobs?: MemoryBlobs) {}

  install(app: App): void {
    app.blobs = this.blobs ?? new MemoryBlobs();
  }
}
