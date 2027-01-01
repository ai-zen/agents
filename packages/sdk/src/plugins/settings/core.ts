import type { FactorySettingsDocument } from "../../app/seed.js";
import { VIEW_MODES, type Settings } from "./Settings.js";

export function registerCoreSettings(settings: Settings, factory: FactorySettingsDocument): void {
  settings.register({
    key: "language",
    type: "string",
    values: ["en", "zh"],
    default: factory.language,
    title: "Language",
    label: "The language of the host's own output",
  });
  settings.register({
    key: "auto_title",
    type: "boolean",
    default: factory.auto_title,
    title: "Automatic naming",
    label: "Whether a new session is given a name automatically after the first reply",
  });
  settings.register({
    key: "max_tool_output",
    type: "number",

    range: { min: 1 },
    default: factory.max_tool_output,
    title: "Tool output limit",
    label: "The largest number of characters a single tool call's output gives to the model",
  });
  settings.register({
    key: "aborted_strategy",
    type: "string",
    values: ["keep", "drop"],
    default: factory.aborted_strategy,
    title: "The interrupted round",
    label:
      "Whether an interrupted round is kept in the next request (a missing tool result is supplied as an abort result carrying the reason) or dropped whole",
  });
  settings.register({
    key: "default_agent",
    type: "string",
    choices: "agents",
    default: factory.default_agent,
    title: "Default agent",
    label: "The agent definition used when none is named",
  });
  settings.register({
    key: "default_model",
    type: "string",
    choices: "models",
    default: null,
    title: "Default model",
    label: "The model used when neither the session nor its agent definition names one",
  });
  settings.register({
    key: "default_migration_model",
    type: "string",
    choices: "models",
    default: factory.default_migration_model,
    title: "Migration model",
    label: "The model used for migration",
  });
  settings.register({
    key: "default_image_model",
    type: "string",
    choices: "image_models",
    default: factory.default_image_model,
    title: "Default image model",
    label: "The image model used when none is named",
  });
  settings.register({
    key: "naming_model",
    type: "string",
    choices: "models",
    default: null,
    title: "Naming model",
    label: "The model used to name new sessions",
  });
  settings.register({
    key: "view_mode",
    type: "string",
    values: VIEW_MODES,
    default: factory.view_mode,
    title: "View mode",
    label: "How much detail the terminal shows for a reply (detailed / brief)",
  });
  settings.register({
    key: "bell_on_idle",
    type: "boolean",
    default: factory.bell_on_idle,
    title: "Idle bell",
    label:
      "Ring the terminal bell when a round ends or an answer is needed, if no key has been pressed for ten seconds",
  });
  settings.register({
    key: "child_reclaim_minutes",
    type: "number",
    range: { min: 0 },
    default: factory.child_reclaim_minutes,
    title: "Child session reclaim",
    label:
      "How many idle minutes a leaf session of a non-root branch gets before its agent is stopped in memory only (records and history are kept); 0 disables reclaim",
  });
  settings.register({
    key: "attend_silences_reply",
    type: "boolean",
    default: factory.attend_silences_reply,
    title: "Silence replies while attended",
    label:
      "Whether viewing a child session (attending it) suppresses its automatic answer back to the parent session",
  });
}
