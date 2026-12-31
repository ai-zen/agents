import type { App } from "../../app/App.js";
import type { Plugin } from "../../app/Plugin.js";
import { FileBlobs } from "./FileBlobs.js";

export { FileBlobs } from "./FileBlobs.js";

export class FileBlobsPlugin implements Plugin {
  readonly id = "file-blobs";

  install(app: App): void {
    app.blobs = new FileBlobs(app.paths.blobDir, app.log, app.translator.t);
  }
}
