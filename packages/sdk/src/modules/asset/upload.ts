import type { App } from "../../app/App.js";
import { type ConfigEndpoint, endpointOf } from "../config/Config.js";
import { HostError } from "../../app/errors.js";
import { resolveModel } from "../models/resolveModel.js";
import { base64ByteLength, MAX_ASSET_BYTES } from "./limits.js";
import type { AssetRow } from "./records.js";

export interface UploadAssetInput {
  readonly name?: string | null;
  readonly mime: string;
  readonly base64: string;
  readonly sessionId?: string;
}

async function endpointOfSession(app: App, sessionId: string): Promise<ConfigEndpoint | undefined> {
  const live = app.sessions.get(sessionId);
  if (live !== undefined) {
    const session = await app.sessions.liveIfAssembled(sessionId, live);
    return endpointOf(app.config, session?.agent.model.endpointId);
  }
  const row = app.sessions.row(sessionId);
  if (row === undefined) return undefined;
  try {
    const resolved = resolveModel(app, {
      sessionModelId: row.modelId,
      sessionThinkingLevel: row.thinkingLevel,
      agentId: row.agentId,

      settings: app.settings.scoped({ workspaceId: row.workspaceId }),
    });
    return endpointOf(app.config, resolved.model.endpointId);
  } catch {
    return undefined;
  }
}

export async function uploadAsset(app: App, input: UploadAssetInput): Promise<AssetRow> {
  const { base64, mime, name, sessionId } = input;
  const bytes = base64ByteLength(base64);
  if (bytes > MAX_ASSET_BYTES) {
    throw new HostError(
      "invalid-params",
      "asset-too-large",
      `单张图片最大 ${MAX_ASSET_BYTES} 字节（4MB），当前图片为 ${bytes} 字节；超出上限将直接报错，不会截断`,
      { max: MAX_ASSET_BYTES, bytes },
    );
  }
  const endpoint = sessionId === undefined ? undefined : await endpointOfSession(app, sessionId);

  return await app.assets.put(Buffer.from(base64, "base64"), {
    mime,

    ...(name === undefined || name === null ? {} : { name }),
    ...(endpoint === undefined ? {} : { endpoint }),

    ...(sessionId === undefined ? {} : { providerSessionId: sessionId }),
  });
}

export function assetBytesOf(app: App, assetId: string): { mime: string; base64: string } {
  const row = app.assets.get(assetId);
  if (row === undefined) {
    throw new HostError(
      "not-found",
      "asset-missing",
      `无法读取素材「${assetId}」：存储中没有该记录`,
      {
        entity: "asset",
        assetId,
      },
    );
  }
  const bytes = app.assets.bytesOf(assetId);
  if (bytes === undefined) {
    throw new HostError(
      "not-found",
      "asset-bytes-missing",
      `无法读取素材「${assetId}」：记录存在，但字节内容缺失`,
      { entity: "asset", assetId, sha256: row.sha256 },
    );
  }
  return { mime: row.mime, base64: Buffer.from(bytes).toString("base64") };
}
