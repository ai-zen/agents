import { isAbsolute, resolve, sep } from "node:path";

import { asRecord } from "../../app/document.js";
import type { InstallProblem } from "./reason.js";

export interface PluginManifest {
  readonly entry: string;

  readonly requires: readonly string[];
}

export type ManifestReading =
  | { readonly ok: true; readonly manifest: PluginManifest }
  | { readonly ok: false; readonly problem: InstallProblem };

export function readManifest(id: string, dir: string, document: unknown): ManifestReading {
  if (typeof document !== "object" || document === null || Array.isArray(document)) {
    return fail({ key: "manifest-not-object" });
  }
  const fields = asRecord(document);

  const declaredId = fields["id"];
  if (declaredId !== undefined && declaredId !== id) {
    return fail({ key: "manifest-id-mismatch", declared: JSON.stringify(declaredId) });
  }

  const entry = fields["entry"];
  if (typeof entry !== "string" || entry === "") return fail({ key: "manifest-entry-missing" });
  if (isAbsolute(entry)) return fail({ key: "manifest-entry-absolute", entry });
  const entryPath = resolve(dir, entry);
  if (!entryPath.startsWith(`${dir}${sep}`)) {
    return fail({ key: "manifest-entry-outside", entry });
  }

  const requires = requiresOf(fields["requires"]);
  if (requires === undefined) return fail({ key: "manifest-requires-invalid" });

  return { ok: true, manifest: { entry, requires } };
}

export function entryPathOf(dir: string, manifest: PluginManifest): string {
  return resolve(dir, manifest.entry);
}

function requiresOf(value: unknown): readonly string[] | undefined {
  if (value === undefined) return [];
  if (!Array.isArray(value)) return undefined;
  if (!value.every((one) => typeof one === "string" && one !== "")) return undefined;
  return value as readonly string[];
}

function fail(problem: InstallProblem): ManifestReading {
  return { ok: false, problem };
}
