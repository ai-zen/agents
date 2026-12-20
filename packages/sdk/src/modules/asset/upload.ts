import type { App } from "../../app/App.js";
import { type ConfigEndpoint, endpointOf } from "../config/Config.js";
import { HostError } from "../../link/hostError.js";
import { resolveModel } from "../models/resolveModel.js";
import { base64ByteLength, MAX_ASSET_BYTES } from "./limits.js";
import type { AssetRow } from "./records.js";

export interface UploadAssetInput {
  readonly name?: string | null;
  readonly mime: string;
  readonly base64: string;
  readonly sessionId?: string;
}

async function endpointOfSession(
  app: App,
  sessionId: string,
): Promise<ConfigEndpoint | undefined> {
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
      `一张最多 ${MAX_ASSET_BYTES} 字节（4MB），这一张 ${bytes} 字节。超出上限就报错，不截断`,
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
      `读不出素材「${assetId}」：库上没有这一行`,
      { entity: "asset", assetId },
    );
  }
  const bytes = app.assets.bytesOf(assetId);
  if (bytes === undefined) {
    throw new HostError(
      "not-found",
      "asset-bytes-missing",
      `读不出素材「${assetId}」：那一行在，字节不在`,
      { entity: "asset", assetId, sha256: row.sha256 },
    );
  }
  return { mime: row.mime, base64: Buffer.from(bytes).toString("base64") };
}
