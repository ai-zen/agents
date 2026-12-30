import type { ArchivedDatabase } from "../../store/archived.js";

export interface WireError {
  readonly name: string;
  readonly message: string;
  readonly stack?: string;
  readonly code?: string;
  readonly category?: string;
  readonly details?: unknown;
  readonly issues?: unknown;
  readonly errno?: unknown;
  readonly errcode?: unknown;
  readonly errstr?: unknown;
}

export interface WorkerRequest {
  readonly id: number;
  readonly method: string;
  readonly args: readonly unknown[];
}

export interface OpenArgs {
  readonly file: string;
  /** 源文案 -> 已翻译文案（worker 用 passThrough 填入参数）。 */
  readonly translations: Readonly<Record<string, string>>;
}

export interface OpenValue {
  readonly archivedDatabase: ArchivedDatabase | undefined;
  readonly warnings: readonly string[];
}

export type WorkerResponse =
  | { readonly id: number; readonly ok: true; readonly value: unknown }
  | { readonly id: number; readonly ok: false; readonly error: WireError };
