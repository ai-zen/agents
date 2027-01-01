import type { AbortedStrategy } from "@ai-zen/agents-core";
import { z } from "zod";

import type { App } from "../../app/App.js";

export interface SettingsFile {
  read(): Promise<string>;
  write(text: string): Promise<void>;
}

export type SettingType = "boolean" | "number" | "string";

export type SettingChoices = "agents" | "models" | "image_models";

export interface SettingEntry<T = unknown> {
  readonly key: string;
  readonly title?: string;
  readonly type: SettingType;

  readonly values?: readonly string[];

  readonly range?: { readonly min?: number; readonly max?: number };

  readonly choices?: SettingChoices;
  readonly default: T;

  readonly label: string;
}

export type SettingLayer = "workspace" | "user" | "default";

export const VIEW_MODES = ["detailed", "brief"] as const;

export type ViewMode = (typeof VIEW_MODES)[number];

export const settingRowSchema = z.object({
  key: z.string(),
  type: z.enum(["boolean", "number", "string"]),
  values: z.array(z.string()).optional(),
  range: z.object({ min: z.number().optional(), max: z.number().optional() }).optional(),
  choices: z.enum(["agents", "models", "image_models"]).optional(),
  default: z.unknown(),
  title: z.string().optional(),
  label: z.string(),
  value: z.unknown(),
  layer: z.enum(["workspace", "user", "default"]),
});

export type SettingRowWithLayer = z.infer<typeof settingRowSchema>;

export abstract class SettingsReads {
  abstract read<T>(key: string): T;

  get language(): string {
    return this.read<string>("language");
  }

  get auto_title(): boolean {
    return this.read<boolean>("auto_title");
  }

  get max_tool_output(): number {
    return this.read<number>("max_tool_output");
  }

  get default_agent(): string | null {
    return idOf(this.read<string | null>("default_agent"));
  }

  get default_model(): string | null {
    return idOf(this.read<string | null>("default_model"));
  }

  get default_migration_model(): string | null {
    return idOf(this.read<string | null>("default_migration_model"));
  }

  get default_image_model(): string | null {
    return idOf(this.read<string | null>("default_image_model"));
  }

  get naming_model(): string | null {
    return idOf(this.read<string | null>("naming_model"));
  }

  get aborted_strategy(): AbortedStrategy {
    return this.read<AbortedStrategy>("aborted_strategy");
  }

  get view_mode(): ViewMode {
    return this.read<ViewMode>("view_mode");
  }

  get bell_on_idle(): boolean {
    return this.read<boolean>("bell_on_idle");
  }

  get child_reclaim_minutes(): number {
    return this.read<number>("child_reclaim_minutes");
  }

  get attend_silences_reply(): boolean {
    return this.read<boolean>("attend_silences_reply");
  }
}

export type SettingsRefs = Pick<App, "agents" | "models">;

export interface SettingsWhere {
  readonly workspace_id?: string;
  readonly cwd?: string;
}

function idOf(value: string | null): string | null {
  return value === null || value === "" ? null : value;
}
