import { access, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";

import type { Blobs } from "../../store/Store.js";
import { logIfSlow, stderrLog, type Log } from "../../app/ports.js";
import { passThrough, type Translator } from "../../app/translator/index.js";

export class FileBlobs implements Blobs {
  constructor(
    private readonly dir: string,
    private readonly log: Log = stderrLog,
    private readonly t: Translator = passThrough,
  ) {}

  async has(id: string): Promise<boolean> {
    try {
      await access(this.pathOf(id));
      return true;
    } catch (cause) {
      if (isMissing(cause)) return false;
      throw cause;
    }
  }

  async get(id: string): Promise<Uint8Array | undefined> {
    const startedAt = Date.now();
    try {
      return new Uint8Array(await readFile(this.pathOf(id)));
    } catch (cause) {
      if (isMissing(cause)) return undefined;
      throw cause;
    } finally {
      const took = Date.now() - startedAt;
      logIfSlow(this.log, took, () => this.t("Reading an asset file took {ms} ms", { ms: took }));
    }
  }

  async put(id: string, bytes: Uint8Array): Promise<void> {
    const startedAt = Date.now();
    try {
      const target = this.pathOf(id);
      await mkdir(this.dir, { recursive: true });
      await writeFile(target, bytes);
    } finally {
      const took = Date.now() - startedAt;
      logIfSlow(this.log, took, () => this.t("Writing an asset file took {ms} ms", { ms: took }));
    }
  }

  pathOf(id: string): string {
    if (!/^[A-Za-z0-9_-]+$/.test(id)) {
      throw new Error(`cannot read the bytes of "${id}": this key is a content digest, not a path`);
    }
    return join(this.dir, id);
  }

  async delete(id: string): Promise<void> {
    const startedAt = Date.now();
    try {
      await rm(this.pathOf(id), { force: true });
    } finally {
      const took = Date.now() - startedAt;
      logIfSlow(this.log, took, () => this.t("Deleting an asset file took {ms} ms", { ms: took }));
    }
  }
}

function isMissing(cause: unknown): boolean {
  return (cause as NodeJS.ErrnoException | undefined)?.code === "ENOENT";
}
