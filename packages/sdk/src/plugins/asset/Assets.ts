import { imageSize } from "image-size";
import { createHash } from "node:crypto";

import { type AgentNS } from "@ai-zen/agents-core";

import type { App } from "../../app/App.js";
import { describe } from "../../app/document.js";
import { HostError } from "../../app/errors.js";
import type { EndpointRow } from "../models/records.js";
import { resolveModel } from "../models/resolveModel.js";
import { blocksOf } from "../session/updates.js";
import { uploadFile } from "./files_api.js";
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
  readonly session_id?: string;
}

export interface NewAsset {
  readonly mime: string;
  readonly name?: string;

  readonly endpoint?: EndpointRow;

  readonly provider_session_id?: string;
}

export class Assets {
  private readonly bytes = new Map<string, Uint8Array>();
  private readonly fileIds = new Map<string, Map<string, string>>();

  constructor(private readonly app: AssetDeps) {}

  async upload(input: UploadAssetInput): Promise<AssetRow> {
    const { base64, mime, name, session_id } = input;
    const bytes = base64ByteLength(base64);
    if (bytes > MAX_ASSET_BYTES) {
      throw new HostError(
        "asset-too-large",
        this.app.translator.t(
          "A single image may be at most {max} bytes (4MB) and this one is {bytes} bytes; going over the limit is reported as an error rather than truncated",
          { max: MAX_ASSET_BYTES, bytes },
        ),
        { max: MAX_ASSET_BYTES, bytes },
      );
    }
    const endpoint =
      session_id === undefined ? undefined : await this.endpointOfSession(session_id);

    return await this.put(Buffer.from(base64, "base64"), {
      mime,

      ...(name === undefined || name === null ? {} : { name }),
      ...(endpoint === undefined ? {} : { endpoint }),

      ...(session_id === undefined ? {} : { provider_session_id: session_id }),
    });
  }

  private async endpointOfSession(session_id: string): Promise<EndpointRow | undefined> {
    const live = this.app.sessions.get(session_id);
    if (live !== undefined) {
      const session = await this.app.sessions.liveIfAssembled(
        session_id,
        live,
        "its upload endpoint could not be resolved",
      );
      return this.app.models.endpoint(session?.agent.model.endpoint_id ?? "");
    }
    const row = await this.app.sessions.row(session_id);
    if (row === undefined) return undefined;
    try {
      await this.app.settings.forWorkspace(row.workspace_id);
      const resolved = resolveModel(this.app, {
        session_model_id: row.model_id,
        session_reasoning_level: row.reasoning_level,
        agent_id: row.agent_id,

        settings: this.app.settings.scoped({ workspace_id: row.workspace_id }),
      });
      return resolved.model.endpoint_id === undefined
        ? undefined
        : this.app.models.endpoint(resolved.model.endpoint_id);
    } catch (cause) {
      this.app.log.warn(
        this.app.translator.t(
          'Could not resolve the upload endpoint for session "{session_id}": {why}',
          {
            session_id,
            why: describe(cause),
          },
        ),
      );
      return undefined;
    }
  }

  async base64Of(asset_id: string): Promise<{ mime: string; base64: string }> {
    const row = await this.get(asset_id);
    if (row === undefined) {
      throw new HostError(
        "asset-missing",
        this.app.translator.t('Cannot read asset "{asset_id}": the store holds no such record', {
          asset_id,
        }),
        {
          entity: "asset",
          asset_id,
        },
      );
    }
    const bytes = await this.bytesOf(asset_id);
    if (bytes === undefined) {
      throw new HostError(
        "asset-bytes-missing",
        this.app.translator.t(
          'Cannot read asset "{asset_id}": the record exists but its bytes are missing',
          { asset_id },
        ),
        { entity: "asset", asset_id, sha256: row.sha256 },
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
    const known = (await this.rows()).find((row) => row.sha256 === sha256);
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
      created_at: this.app.clock.now(),

      ...probeImageSize(bytes),
    };

    await this.app.blobs.put(sha256, bytes);
    await this.app.store.assets.put(row);
    this.bytes.set(row.id, bytes);
    return row;
  }

  private async uploadOne(row: AssetRow, bytes: Uint8Array, options: NewAsset): Promise<void> {
    const endpoint = options.endpoint;

    if (endpoint === undefined || !endpoint.capabilities.files_api) return;

    if ((await this.fileIdOf(row.id, endpoint.id)) !== undefined) return;
    const outcome = await uploadFile(
      endpoint,
      {
        bytes,
        mime: row.mime,

        name: row.name ?? `${row.id}.bin`,
      },
      {
        fetch: this.app.fetch,
        ...(options.provider_session_id === undefined
          ? {}
          : { provider_session_id: options.provider_session_id }),
      },
      this.app.translator.t,
    );
    if (!outcome.ok) {
      this.app.log.warn(
        this.app.translator.t('Could not upload asset "{id}" to "{url}/files": {why}', {
          id: row.id,
          url: endpoint.base_url,
          why: outcome.message,
        }),
      );
      return;
    }
    await this.putFileId(row.id, endpoint.id, outcome.fileId);
  }

  private async putFileId(asset_id: string, endpoint_id: string, fileId: string): Promise<void> {
    this.cacheFileId(asset_id, endpoint_id, fileId);
    await this.app.store.assets.putFile(asset_id, endpoint_id, fileId);
  }

  async get(id: string): Promise<AssetRow | undefined> {
    return await this.app.store.assets.get(id);
  }

  async rows(): Promise<AssetRow[]> {
    return await this.app.store.assets.list();
  }

  async listBySession(session_id: string): Promise<AssetRow[]> {
    const ids = new Set(
      assetIdsOfMessages(await this.app.store.sessionMessages.listBySession(session_id)),
    );
    const session = await this.app.sessions.liveOf(session_id);
    if (session !== undefined) {
      for (const asset_id of assetIdsOfMessages(session.agent.messages)) ids.add(asset_id);
    }

    const rows: AssetRow[] = [];
    for (const id of ids) {
      const row = await this.get(id);
      if (row !== undefined) rows.push(row);
    }
    return rows.sort((left, right) =>
      left.created_at === right.created_at
        ? left.id.localeCompare(right.id)
        : left.created_at - right.created_at,
    );
  }

  async remember(asset_id: string, endpoint_id?: string): Promise<void> {
    const row = await this.get(asset_id);
    if (row === undefined) return;
    if (!this.bytes.has(asset_id)) {
      const stored = await this.app.blobs.get(row.sha256);
      if (stored !== undefined) this.bytes.set(asset_id, stored);
    }
    if (endpoint_id !== undefined) await this.fileIdOf(asset_id, endpoint_id);
  }

  async bytesOf(asset_id: string): Promise<Uint8Array | undefined> {
    const cached = this.bytes.get(asset_id);
    if (cached !== undefined) return cached;
    await this.remember(asset_id);
    return this.bytes.get(asset_id);
  }

  async fileIdOf(asset_id: string, endpoint_id: string): Promise<string | undefined> {
    const cached = this.fileIds.get(asset_id)?.get(endpoint_id);
    if (cached !== undefined) return cached;
    const stored = await this.app.store.assets.fileIdOf(asset_id, endpoint_id);
    if (stored !== undefined) this.cacheFileId(asset_id, endpoint_id, stored);
    return stored;
  }

  private cacheFileId(asset_id: string, endpoint_id: string, fileId: string): void {
    const byEndpoint = this.fileIds.get(asset_id);
    if (byEndpoint === undefined) this.fileIds.set(asset_id, new Map([[endpoint_id, fileId]]));
    else byEndpoint.set(endpoint_id, fileId);
  }

  async forget(asset_id: string): Promise<void> {
    const row = await this.get(asset_id);
    this.fileIds.delete(asset_id);
    this.bytes.delete(asset_id);
    await this.app.store.assets.delete(asset_id);
    if (row !== undefined) await this.app.blobs.delete(row.sha256);
  }
}

export function assetIdsOf(content: readonly AgentNS.MessageContentSection[]): string[] {
  const ids = new Set<string>();
  for (const block of content) {
    if (block.type === "asset") ids.add(block.asset_id);
  }
  return [...ids];
}

export function assetIdsOfMessages(
  messages: readonly { readonly content?: AgentNS.MessageContent }[],
): string[] {
  const ids = new Set<string>();
  for (const message of messages) {
    for (const asset_id of assetIdsOf(blocksOf(message.content))) ids.add(asset_id);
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
