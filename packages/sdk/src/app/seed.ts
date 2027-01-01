export interface FactoryEndpointDocument {
  readonly id: string;
  readonly name: string;
  readonly api_key: string;
  readonly base_url: string;
  readonly description: string;

  readonly capabilities?: { readonly files_api: boolean };

  readonly provider_session_header?: string;
}

export interface FactoryTextModelDocument {
  readonly id: string;
  readonly name: string;
  readonly endpoint_id: string;
  readonly model_name: string;
  readonly family: string;
  readonly reasoning_levels?: readonly string[];

  readonly default_params?: Readonly<Record<string, string>>;

  readonly primary?: boolean;
  readonly context_window?: number;
  readonly max_output_tokens?: number;
  readonly vision?: boolean;
  readonly description?: string;
}

export interface FactoryImageModelDocument {
  readonly id: string;
  readonly name: string;
  readonly endpoint_id: string;
  readonly model_name: string;
  readonly default_size: string;
  readonly default_quality?: string;

  readonly custom?: boolean;
}

export interface FactoryMessageDocument {
  readonly role: string;
  readonly content: string;
}

export interface FactoryAgentDefinitionDocument {
  readonly id: string;
  readonly name: string;
  // 描述不要写太长：它会逐行列进 create_session 的 agent_id 参数描述。
  readonly description: string;

  readonly token_thresholds: { readonly handoff: number; readonly guard: number };
  readonly messages: readonly FactoryMessageDocument[];

  readonly custom?: boolean;
  readonly permissions: Readonly<Record<string, Readonly<Record<string, readonly string[]>>>>;
}

export interface FactoryModelsDocument {
  readonly endpoints: readonly FactoryEndpointDocument[];
  readonly text_models: readonly FactoryTextModelDocument[];
  readonly image_models: readonly FactoryImageModelDocument[];
}

export interface FactorySettingsDocument {
  readonly default_image_model: string;
  readonly default_agent: string;
  readonly default_migration_model: string;

  readonly auto_title: boolean;

  readonly max_tool_output: number;

  readonly aborted_strategy: string;

  readonly language: string;

  readonly view_mode: string;

  readonly bell_on_idle: boolean;

  readonly child_reclaim_minutes: number;

  readonly attend_silences_reply: boolean;
}

export interface FactoryMcpConfigDocument {
  readonly mcp_servers: Readonly<Record<string, Readonly<Record<string, unknown>>>>;
}

export interface FactorySkillFileDocument {
  readonly path: string;
  readonly content: string;
}

export interface FactorySkillDocument {
  readonly id: string;
  readonly files: readonly FactorySkillFileDocument[];
}

export interface FactoryDocuments {
  readonly models: FactoryModelsDocument;
  readonly settings: FactorySettingsDocument;
  readonly agents: readonly FactoryAgentDefinitionDocument[];
  readonly mcp: FactoryMcpConfigDocument;
  readonly skills: readonly FactorySkillDocument[];
}
