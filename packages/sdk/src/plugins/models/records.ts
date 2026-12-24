import { z } from "zod";

// 目录行是完整记录，字段由目录读取归一化；路由只钉住 id，其余格子照原样过线。
export const endpointRowSchema = z.looseObject({ id: z.string() });

export const textModelRowSchema = z.looseObject({ id: z.string() });

export const imageModelRowSchema = z.looseObject({ id: z.string() });

export interface EndpointCapabilities {
  readonly filesApi: boolean;
}

export interface EndpointRow {
  readonly id: string;
  readonly name: string;
  readonly apiKey: string;
  readonly baseUrl: string;
  readonly description: string;

  readonly capabilities: EndpointCapabilities;

  readonly headers: Readonly<Record<string, string>>;

  readonly providerSessionHeader?: string;

  readonly [key: string]: unknown;
}

export interface TextModelRow {
  readonly id: string;
  readonly name: string;
  readonly endpointId: string;
  readonly modelName: string;

  readonly family: string;
  readonly vision: boolean;
  readonly reasoningLevels: readonly string[];

  readonly contextWindow?: number;

  readonly maxOutputTokens?: number;

  readonly reasoningVisibility?: "text" | "summary" | "encrypted";

  readonly defaultParams: Readonly<Record<string, unknown>>;

  readonly [key: string]: unknown;
}

export interface ImageModelRow {
  readonly id: string;
  readonly name: string;
  readonly endpointId: string;

  readonly modelName: string;

  readonly defaultSize?: string;

  readonly defaultQuality?: string;

  readonly [key: string]: unknown;
}

export interface TextModelWithEndpoint {
  readonly model: TextModelRow;
  readonly endpoint: EndpointRow;
}
