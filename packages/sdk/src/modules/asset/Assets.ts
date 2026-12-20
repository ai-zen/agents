import { imageSize } from "image-size";
import { createHash } from "node:crypto";

import { type AgentNS } from "@ai-zen/agents-core";

import type { App } from "../../app/App.js";
import type { ConfigEndpoint } from "../config/Config.js";
import { blocksOf } from "../session/updates.js";
import { uploadFile } from "./filesApi.js";
import { type AssetRow } from "./records.js";

export type AssetDeps = Pick<App, "store" | "blobs" | "sessions" | "clock" | "ids" | "log" | "fetch">;

export interface NewAsset {
  readonly mime: string;
  readonly name?: string;

  readonly endpoint?: ConfigEndpoint;

  readonly providerSessionId?: string;
}

export class Assets {
  private readonly bytes = new Map<string, Uint8Array>();
  private readonly fileIds = new Map<string, Map<string, string>>();

  constructor(private readonly app: AssetDeps) {}

  async put(bytes: Uint8Array, options: NewAsset): Promise<AssetRow> {
    const row = this.storeBytes(bytes, options);
    await this.uploadOne(row, bytes, options);
    return row;
  }

  private storeBytes(bytes: Uint8Array, options: NewAsset): AssetRow {
    const sha256 = createHash("sha256").update(bytes).digest("hex");
    const known = this.rows().find((row) => row.sha256 === sha256);
    if (known !== undefined) {

      this.bytes.set(known.id, bytes);
      return known;
    }

    const row: AssetRow = {
      id: this.app.ids.next(),
      sha256,
      mime: options.mime,
      ...(options.name === undefined ? {} : { name: options.name }),
      size: bytes.byteLength,
      createdAt: this.app.clock.now(),

      ...probeImageSize(bytes),
    };

    this.app.blobs.put(sha256, bytes);
    this.app.store.assets.put(row);
    this.bytes.set(row.id, bytes);
    return row;
  }

  private async uploadOne(row: AssetRow, bytes: Uint8Array, options: NewAsset): Promise<void> {
    const endpoint = options.endpoint;

    if (endpoint === undefined || !endpoint.capabilities.filesApi) return;

    if (this.fileIdOf(row.id, endpoint.id) !== undefined) return;
    const outcome = await uploadFile(
      endpoint,
      {
        bytes,
        mime: row.mime,

        name: row.name ?? `${row.id}.bin`,
      },
      {
        fetch: this.app.fetch,
        ...(options.providerSessionId === undefined
          ? {}
          : { providerSessionId: options.providerSessionId }),
      },
    );
    if (!outcome.ok) {
      this.app.log.warn(
        `Cannot upload asset "${row.id}" to "${endpoint.baseUrl}/files": ${outcome.message}`,
      );
      return;
    }
    this.putFileId(row.id, endpoint.id, outcome.fileId);
  }

  private putFileId(assetId: string, endpointId: string, fileId: string): void {
    const byEndpoint = this.fileIds.get(assetId);
    if (byEndpoint === undefined) this.fileIds.set(assetId, new Map([[endpointId, fileId]]));
    else byEndpoint.set(endpointId, fileId);
    this.app.store.assets.putFile(assetId, endpointId, fileId);
  }

  get(id: string): AssetRow | undefined {
    return this.app.store.assets.get(id);
  }

  rows(): AssetRow[] {
    return this.app.store.assets.list();
  }

  async listBySession(sessionId: string): Promise<AssetRow[]> {
    const ids = new Set<string>();
    for (const message of this.app.store.sessionMessages.listBySession(sessionId)) {
      for (const assetId of assetIdsOf(blocksOf(message.content))) ids.add(assetId);
    }
    const live = this.app.sessions.get(sessionId);
    const session =
      live === undefined ? undefined : await this.app.sessions.liveIfAssembled(sessionId, live);
    if (session !== undefined) {
      for (const message of session.agent.messages) {
        for (const assetId of assetIdsOf(blocksOf(message.content))) ids.add(assetId);
      }
    }

    const rows: AssetRow[] = [];
    for (const id of ids) {
      const row = this.get(id);
      if (row !== undefined) rows.push(row);
    }
    return rows.sort((left, right) =>
      left.createdAt === right.createdAt
        ? left.id.localeCompare(right.id)
        : left.createdAt - right.createdAt,
    );
  }

  remember(assetId: string, endpointId?: string): void {
    const row = this.get(assetId);
    if (row === undefined) return;
    if (!this.bytes.has(assetId)) {
      const stored = this.app.blobs.get(row.sha256);
      if (stored !== undefined) this.bytes.set(assetId, stored);
    }
    if (endpointId === undefined) return;
    if (this.fileIdOf(assetId, endpointId) !== undefined) return;
    const fileId = this.app.store.assets.fileIdOf(assetId, endpointId);
    if (fileId === undefined) return;
    const byEndpoint = this.fileIds.get(assetId);
    if (byEndpoint === undefined) this.fileIds.set(assetId, new Map([[endpointId, fileId]]));
    else byEndpoint.set(endpointId, fileId);
  }

  bytesOf(assetId: string): Uint8Array | undefined {
    const cached = this.bytes.get(assetId);
    if (cached !== undefined) return cached;
    this.remember(assetId);
    return this.bytes.get(assetId);
  }

  fileIdOf(assetId: string, endpointId: string): string | undefined {
    return this.fileIds.get(assetId)?.get(endpointId);
  }

  forget(assetId: string): void {
    const row = this.get(assetId);
    this.fileIds.delete(assetId);
    this.bytes.delete(assetId);
    this.app.store.assets.delete(assetId);
    if (row !== undefined) this.app.blobs.delete(row.sha256);
  }
}

export function assetIdsOf(content: readonly AgentNS.ContentBlock[]): string[] {
  const ids = new Set<string>();
  for (const block of content) {
    if (block.type === "image") ids.add(block.assetId);
  }
  return [...ids];
}

function probeImageSize(bytes: Uint8Array): { width: number; height: number } | undefined {
  try {
    const size = imageSize(bytes);

    const first = size.images?.[0] ?? size;
    if (first.width === undefined || first.height === undefined) return undefined;
    return { width: first.width, height: first.height };
  } catch {

    return undefined;
  }
}
