import { z } from "zod";

// 目录行是完整记录，字段由目录读取归一化；路由只钉住 id，其余格子照原样过线。
export const endpointRowSchema = z.looseObject({ id: z.string() });

export const textModelRowSchema = z.looseObject({ id: z.string() });

export const imageModelRowSchema = z.looseObject({ id: z.string() });

export interface EndpointCapabilities {
  readonly files_api: boolean;
}

export interface EndpointRow {
  readonly id: string;
  readonly name: string;
  readonly api_key: string;
  readonly base_url: string;
  readonly description: string;

  readonly capabilities: EndpointCapabilities;

  readonly headers: Readonly<Record<string, string>>;

  readonly provider_session_header?: string;

  readonly [key: string]: unknown;
}

export interface TextModelRow {
  readonly id: string;
  readonly name: string;
  readonly endpoint_id: string;
  readonly model_name: string;

  readonly family: string;
  readonly vision: boolean;
  readonly reasoning_levels: readonly string[];

  readonly context_window?: number;

  readonly max_output_tokens?: number;

  readonly reasoning_visibility?: "text" | "summary" | "encrypted";

  readonly default_params: Readonly<Record<string, unknown>>;

  readonly [key: string]: unknown;
}

export interface ImageModelRow {
  readonly id: string;
  readonly name: string;
  readonly endpoint_id: string;

  readonly model_name: string;

  readonly default_size?: string;

  readonly default_quality?: string;

  readonly [key: string]: unknown;
}

export interface TextModelWithEndpoint {
  readonly model: TextModelRow;
  readonly endpoint: EndpointRow;
}
