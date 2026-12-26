export interface FactoryEndpointDocument {
  readonly id: string;
  readonly name: string;
  readonly apiKey: string;
  readonly baseUrl: string;
  readonly description: string;

  readonly capabilities?: { readonly filesApi: boolean };

  readonly providerSessionHeader?: string;
}

export interface FactoryTextModelDocument {
  readonly id: string;
  readonly name: string;
  readonly endpointId: string;
  readonly modelName: string;
  readonly family: string;
  readonly reasoningLevels?: readonly string[];

  readonly defaultParams?: Readonly<Record<string, string>>;

  readonly primary?: boolean;
  readonly contextWindow?: number;
  readonly maxOutputTokens?: number;
  readonly vision?: boolean;
  readonly description?: string;
}

export interface FactoryImageModelDocument {
  readonly id: string;
  readonly name: string;
  readonly endpointId: string;
  readonly modelName: string;
  readonly defaultSize: string;
  readonly defaultQuality?: string;

  readonly custom?: boolean;
}

export interface FactoryMessageDocument {
  readonly role: string;
  readonly content: string;
}

export interface FactoryAgentDefinitionDocument {
  readonly id: string;
  readonly name: string;
  // 描述不要写太长：它会逐行列进 create_session 的 agentId 参数描述。
  readonly description: string;

  readonly tokenThresholds: { readonly handoff: number; readonly guard: number };
  readonly messages: readonly FactoryMessageDocument[];

  readonly custom?: boolean;
  readonly permissions: Readonly<Record<string, Readonly<Record<string, readonly string[]>>>>;
}

export interface FactoryModelsDocument {
  readonly endpoints: readonly FactoryEndpointDocument[];
  readonly textModels: readonly FactoryTextModelDocument[];
  readonly imageModels: readonly FactoryImageModelDocument[];
}

export interface FactorySettingsDocument {
  readonly defaultImageModel: string;
  readonly defaultAgent: string;
  readonly defaultMigrationModel: string;

  readonly autoTitle: boolean;

  readonly maxToolOutput: number;

  readonly abortedStrategy: string;

  readonly language: string;

  readonly viewMode: string;

  readonly bellOnIdle: boolean;
}

export interface FactoryMcpConfigDocument {
  readonly mcpServers: Readonly<Record<string, Readonly<Record<string, unknown>>>>;
}

export interface FactoryDocuments {
  readonly models: FactoryModelsDocument;
  readonly settings: FactorySettingsDocument;
  readonly agents: readonly FactoryAgentDefinitionDocument[];
  readonly mcp: FactoryMcpConfigDocument;
}
