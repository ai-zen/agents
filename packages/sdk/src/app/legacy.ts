export type LegacyKeyMap = Readonly<Record<string, string>>;

export interface MigratedRecord {
  readonly value: Record<string, unknown>;
  readonly changed: boolean;
}

export function migrateMessageContent(content: unknown): {
  readonly value: unknown;
  readonly changed: boolean;
} {
  if (!Array.isArray(content)) return { value: content, changed: false };
  let changed = false;
  const value = content.map((section) => {
    if (!isRecord(section)) return section;
    const migrated = renameLegacyKeys(section, MESSAGE_SECTION_LEGACY_KEYS);
    if (!migrated.changed) return section;
    changed = true;
    return migrated.value;
  });
  return { value: changed ? value : content, changed };
}

export function renameLegacyKeys(
  record: Readonly<Record<string, unknown>>,
  keys: LegacyKeyMap,
): MigratedRecord {
  let changed = false;
  const value: Record<string, unknown> = {};
  for (const [key, entry] of Object.entries(record)) {
    const next = keys[key];
    if (next !== undefined && next !== key) {
      changed = true;
      if (Object.hasOwn(record, next)) continue;
      value[next] = entry;
    } else {
      value[key] = entry;
    }
  }
  return { value, changed };
}

export function migrateAgentDocument(document: Readonly<Record<string, unknown>>): MigratedRecord {
  const top = renameLegacyKeys(document, AGENT_LEGACY_KEYS);
  let value = top.value;
  let changed = top.changed;

  if (isRecord(value.model_params)) {
    const params = renameLegacyKeys(value.model_params, AGENT_MODEL_PARAMS_LEGACY_KEYS);
    if (params.changed) {
      value = { ...value, model_params: params.value };
      changed = true;
    }
  }

  if (Array.isArray(value.messages)) {
    let messagesChanged = false;
    const messages = value.messages.map((message) => {
      if (!isRecord(message)) return message;
      const content = migrateMessageContent(message.content);
      if (!content.changed) return message;
      messagesChanged = true;
      return { ...message, content: content.value };
    });
    if (messagesChanged) {
      value = { ...value, messages };
      changed = true;
    }
  }

  return { value, changed };
}

export function migrateMcpDocument(document: Readonly<Record<string, unknown>>): MigratedRecord {
  return renameLegacyKeys(document, MCP_LEGACY_KEYS);
}

export const SETTINGS_LEGACY_KEYS: LegacyKeyMap = {
  autoTitle: "auto_title",
  maxToolOutput: "max_tool_output",
  abortedStrategy: "aborted_strategy",
  defaultAgent: "default_agent",
  defaultModel: "default_model",
  defaultMigrationModel: "default_migration_model",
  defaultImageModel: "default_image_model",
  namingModel: "naming_model",
  viewMode: "view_mode",
  bellOnIdle: "bell_on_idle",
};

export const MODELS_GROUPS_LEGACY_KEYS: LegacyKeyMap = {
  textModels: "text_models",
  imageModels: "image_models",
};

export const ENDPOINT_LEGACY_KEYS: LegacyKeyMap = {
  apiKey: "api_key",
  baseUrl: "base_url",
  providerSessionHeader: "provider_session_header",
};

export const ENDPOINT_CAPABILITIES_LEGACY_KEYS: LegacyKeyMap = {
  filesApi: "files_api",
};

export const TEXT_MODEL_LEGACY_KEYS: LegacyKeyMap = {
  endpointId: "endpoint_id",
  modelName: "model_name",
  reasoningLevels: "reasoning_levels",
  defaultParams: "default_params",
  contextWindow: "context_window",
  maxOutputTokens: "max_output_tokens",
  reasoningVisibility: "reasoning_visibility",
};

export const IMAGE_MODEL_LEGACY_KEYS: LegacyKeyMap = {
  endpointId: "endpoint_id",
  modelName: "model_name",
  defaultSize: "default_size",
  defaultQuality: "default_quality",
};

export const AGENT_LEGACY_KEYS: LegacyKeyMap = {
  modelId: "model_id",
  modelParams: "model_params",
  tokenThresholds: "token_thresholds",
  createdAt: "created_at",
  updatedAt: "updated_at",
};

export const AGENT_MODEL_PARAMS_LEGACY_KEYS: LegacyKeyMap = {
  reasoningLevel: "reasoning_level",
};

export const MCP_LEGACY_KEYS: LegacyKeyMap = {
  mcpServers: "mcp_servers",
};

export const MESSAGE_LEGACY_KEYS: LegacyKeyMap = {
  createdAt: "created_at",
  modelId: "model_id",
};

export const MESSAGE_SECTION_LEGACY_KEYS: LegacyKeyMap = {
  assetId: "asset_id",
  mimeType: "mime_type",
};

export const SESSION_LEGACY_KEYS: LegacyKeyMap = {
  workspaceId: "workspace_id",
  nameSource: "name_source",
  agentId: "agent_id",
  modelId: "model_id",
  thinkingLevel: "reasoning_level",
  handoffFrom: "handoff_from",
  archivedAt: "archived_at",
  createdAt: "created_at",
  updatedAt: "updated_at",
};

export const SESSION_HANDOFF_EXT_LEGACY_KEYS: LegacyKeyMap = {
  autoHandoff: "auto_handoff",
  handoffThreshold: "handoff_threshold",
  guardThreshold: "guard_threshold",
};

export const INBOX_LEGACY_KEYS: LegacyKeyMap = {
  messageId: "message_id",
  createdAt: "created_at",
};

export const NOTICE_LEGACY_KEYS: LegacyKeyMap = {
  sessionId: "session_id",
  durationMs: "duration_ms",
  createdAt: "created_at",
};

export const ASSET_LEGACY_KEYS: LegacyKeyMap = {
  createdAt: "created_at",
};

export const CREDENTIAL_LEGACY_KEYS: LegacyKeyMap = {
  createdAt: "created_at",
  revokedAt: "revoked_at",
};

export const WORKSPACE_LEGACY_KEYS: LegacyKeyMap = {
  createdAt: "created_at",
};

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
