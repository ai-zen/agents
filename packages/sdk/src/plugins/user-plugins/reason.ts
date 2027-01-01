import type { Translator } from "../../app/translator/index.js";

export type InstallProblem =
  | { readonly key: "manifest-not-object" }
  | { readonly key: "manifest-id-mismatch"; readonly declared: string }
  | { readonly key: "manifest-entry-missing" }
  | { readonly key: "manifest-entry-absolute"; readonly entry: string }
  | { readonly key: "manifest-entry-outside"; readonly entry: string }
  | { readonly key: "manifest-requires-invalid" }
  | { readonly key: "manifest-missing" }
  | { readonly key: "manifest-unreadable"; readonly file: string; readonly why: string }
  | { readonly key: "manifest-not-json"; readonly file: string; readonly why: string }
  | { readonly key: "entry-unloadable"; readonly entry: string; readonly why: string }
  | { readonly key: "entry-not-install"; readonly entry: string }
  | { readonly key: "id-is-factory" }
  | { readonly key: "install-threw"; readonly why: string }
  | { readonly key: "requires-missing"; readonly needs: string };

export type StateProblem =
  | { readonly key: "state-unreadable"; readonly file: string; readonly why: string }
  | { readonly key: "state-not-json"; readonly file: string; readonly why: string }
  | { readonly key: "state-wrong-shape"; readonly file: string };

export function installProblemText(id: string, problem: InstallProblem, t: Translator): string {
  switch (problem.key) {
    case "manifest-not-object":
      return t('Plugin "{id}" was not installed: the manifest is not a JSON object', { id });
    case "manifest-id-mismatch":
      return t(
        'Plugin "{id}" was not installed: the id in the manifest ({declared}) does not match the directory name. The directory name is authoritative, so the plugin is not installed when the two differ',
        { id, declared: problem.declared },
      );
    case "manifest-entry-missing":
      return t(
        'Plugin "{id}" was not installed: the manifest is missing entry (the entry module path relative to the plugin directory; required)',
        { id },
      );
    case "manifest-entry-absolute":
      return t(
        'Plugin "{id}" was not installed: the entry "{entry}" in the manifest is an absolute path; it must be relative to the plugin directory',
        {
          id,
          entry: problem.entry,
        },
      );
    case "manifest-entry-outside":
      return t(
        'Plugin "{id}" was not installed: the entry "{entry}" in the manifest points outside the plugin directory',
        {
          id,
          entry: problem.entry,
        },
      );
    case "manifest-requires-invalid":
      return t(
        'Plugin "{id}" was not installed: requires in the manifest must be a list of plugin ids (an array of strings)',
        { id },
      );
    case "manifest-missing":
      return t('Plugin "{id}" was not installed: this directory has no plugin.json', { id });
    case "manifest-unreadable":
      return t('Plugin "{id}" was not installed: could not read "{file}": {why}', {
        id,
        file: problem.file,
        why: problem.why,
      });
    case "manifest-not-json":
      return t('Plugin "{id}" was not installed: "{file}" is not valid JSON: {why}', {
        id,
        file: problem.file,
        why: problem.why,
      });
    case "entry-unloadable":
      return t('Plugin "{id}" was not installed: could not load the entry "{entry}": {why}', {
        id,
        entry: problem.entry,
        why: problem.why,
      });
    case "entry-not-install":
      return t(
        'Plugin "{id}" was not installed: the default export of "{entry}" is not an install(app) function, nor an object containing an install function',
        { id, entry: problem.entry },
      );
    case "id-is-factory":
      return t(
        'Plugin "{id}" was not installed: that id is already a factory plugin, so the plugin with the same name in the user directory does not replace it',
        { id },
      );
    case "install-threw":
      return t('Plugin "{id}" was not installed: {why}', { id, why: problem.why });
    case "requires-missing":
      return t(
        'Plugin "{id}" was not installed: the required plugin "{needs}" is not installed (this layer has no such plugin, it is disabled, or it failed to load)',
        { id, needs: problem.needs },
      );
  }
}

export function stateProblemText(problem: StateProblem, t: Translator): string {
  switch (problem.key) {
    case "state-unreadable":
      return t('Could not read "{file}": {why}', { file: problem.file, why: problem.why });
    case "state-not-json":
      return t('"{file}" is not valid JSON: {why}', { file: problem.file, why: problem.why });
    case "state-wrong-shape":
      return t('"{file}" has an invalid structure: expected { "disabled": ["id", …] }', {
        file: problem.file,
      });
  }
}
