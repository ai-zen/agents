import { imageSize } from "image-size";
import { createHash } from "node:crypto";

import { type AgentNS } from "@ai-zen/agents-core";

import type { App } from "../../app/App.js";
import { HostError } from "../../app/errors.js";
import type { EndpointRow } from "../models/records.js";
import { resolveModel } from "../models/resolveModel.js";
import { blocksOf } from "../session/updates.js";
import { uploadFile } from "./filesApi.js";
import { base64ByteLength, MAX_ASSET_BYTES } from "./limits.js";
import { type AssetRow } from "./records.js";

export type AssetDeps = Pick<
  App,
  | "store"
  | "blobs"
  | "sessions"
  | "clock"
  | "ids"
  | "log"
  | "fetch"
  | "models"
  | "settings"
  | "agents"
  | "assets"
  | "translator"
>;

export interface UploadAssetInput {
  readonly name?: string | null;
  readonly mime: string;
  readonly base64: string;
  readonly sessionId?: string;
}

export interface NewAsset {
  readonly mime: string;
  readonly name?: string;

  readonly endpoint?: EndpointRow;

  readonly providerSessionId?: string;
}

export class Assets {
  private readonly bytes = new Map<string, Uint8Array>();
  private readonly fileIds = new Map<string, Map<string, string>>();

  constructor(private readonly app: AssetDeps) {}

  async upload(input: UploadAssetInput): Promise<AssetRow> {
    const { base64, mime, name, sessionId } = input;
    const bytes = base64ByteLength(base64);
    if (bytes > MAX_ASSET_BYTES) {
      throw new HostError(
        "asset-too-large",
        this.app.translator.t(
          "单张图片最大 {max} 字节（4MB），当前图片为 {bytes} 字节；超出上限将直接报错，不会截断",
          { max: MAX_ASSET_BYTES, bytes },
        ),
        { max: MAX_ASSET_BYTES, bytes },
      );
    }
    const endpoint = sessionId === undefined ? undefined : await this.endpointOfSession(sessionId);

    return await this.put(Buffer.from(base64, "base64"), {
      mime,

      ...(name === undefined || name === null ? {} : { name }),
      ...(endpoint === undefined ? {} : { endpoint }),

      ...(sessionId === undefined ? {} : { providerSessionId: sessionId }),
    });
  }

  private async endpointOfSession(sessionId: string): Promise<EndpointRow | undefined> {
    const live = this.app.sessions.get(sessionId);
    if (live !== undefined) {
      const session = await this.app.sessions.liveIfAssembled(sessionId, live);
      return this.app.models.endpoint(session?.agent.model.endpointId ?? "");
    }
    const row = this.app.sessions.row(sessionId);
    if (row === undefined) return undefined;
    try {
      const resolved = resolveModel(this.app, {
        sessionModelId: row.modelId,
        sessionThinkingLevel: row.thinkingLevel,
        agentId: row.agentId,

        settings: this.app.settings.scoped({ workspaceId: row.workspaceId }),
      });
      return resolved.model.endpointId === undefined
        ? undefined
        : this.app.models.endpoint(resolved.model.endpointId);
    } catch {
      return undefined;
    }
  }

  async base64Of(assetId: string): Promise<{ mime: string; base64: string }> {
    const row = this.get(assetId);
    if (row === undefined) {
      throw new HostError(
        "asset-missing",
        this.app.translator.t("无法读取素材「{assetId}」：存储中没有该记录", { assetId }),
        {
          entity: "asset",
          assetId,
        },
      );
    }
    const bytes = await this.bytesOf(assetId);
    if (bytes === undefined) {
      throw new HostError(
        "asset-bytes-missing",
        this.app.translator.t("无法读取素材「{assetId}」：记录存在，但字节内容缺失", { assetId }),
        { entity: "asset", assetId, sha256: row.sha256 },
      );
    }
    return { mime: row.mime, base64: Buffer.from(bytes).toString("base64") };
  }

  async put(bytes: Uint8Array, options: NewAsset): Promise<AssetRow> {
    const row = await this.storeBytes(bytes, options);
    await this.uploadOne(row, bytes, options);
    return row;
  }

  private async storeBytes(bytes: Uint8Array, options: NewAsset): Promise<AssetRow> {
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

    await this.app.blobs.put(sha256, bytes);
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
      this.app.translator.t,
    );
    if (!outcome.ok) {
      this.app.log.warn(
        this.app.translator.t("无法将素材「{id}」上传到「{url}/files」：{why}", {
          id: row.id,
          url: endpoint.baseUrl,
          why: outcome.message,
        }),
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

  async remember(assetId: string, endpointId?: string): Promise<void> {
    const row = this.get(assetId);
    if (row === undefined) return;
    if (!this.bytes.has(assetId)) {
      const stored = await this.app.blobs.get(row.sha256);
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

  async bytesOf(assetId: string): Promise<Uint8Array | undefined> {
    const cached = this.bytes.get(assetId);
    if (cached !== undefined) return cached;
    await this.remember(assetId);
    return this.bytes.get(assetId);
  }

  fileIdOf(assetId: string, endpointId: string): string | undefined {
    return this.fileIds.get(assetId)?.get(endpointId);
  }

  async forget(assetId: string): Promise<void> {
    const row = this.get(assetId);
    this.fileIds.delete(assetId);
    this.bytes.delete(assetId);
    this.app.store.assets.delete(assetId);
    if (row !== undefined) await this.app.blobs.delete(row.sha256);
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
