# Settings plugin (settings)

The `settings` plugin provides `app.settings`: it registers setting fields, turns the user-level and project-level JSONC files into layered values, and mounts the `settings.get` / `settings.set` procedures. It is preinstalled on `App`; for the field list, the read order of the two layers and where credentials live, see [Settings](../../host/guide/settings.md).

## What it provides

| Item | Content |
|---|---|
| Exports | `SettingsPlugin`, `Settings`, `settingsRoutes`, `settingRowSchema`, `settingsFileAt`, `projectSettingsFile`, `VIEW_MODES` (package root), and the types `SettingEntry`, `SettingRowWithLayer`, `SettingType`, `SettingsFile`, `SettingsReads`, `ViewMode` |
| Plugin id | `settings` |
| Service field | `app.settings` (`Settings`) |
| Routes | `settings.get`, `settings.set` (`settingsRoutes`) |
| Files | user level `<data root>/v2/settings.json`; project level `<working directory>/.ai-zen/settings.json` |
| Own settings | none; the plugin registers the core fields |

`install` creates the `Settings` instance and puts it on `app.settings`, registers the core fields with the factory values from `app.seed.settings` as defaults, loads the user-level file, and adds `settingsRoutes` to `app.routes`.

## Registering a setting

- A plugin registers a field from its own `install` with `app.settings.register(entry)`; the entry carries `key`, `type` (`boolean` / `number` / `string`), `values` or `range` or `choices`, `default`, and the optional short name `title` and description `label`.
- A `key` can be registered once only; registering it again throws `setting "<key>" is registered twice: a setting can be claimed by one module only`.
- Registrations are recorded in the install snapshot, so the fields disappear when the plugin is uninstalled or the install is rolled back; no manual cleanup is needed.
- Unregistered fields can be neither read nor written: reading throws `setting "<key>" is not registered: an unregistered setting cannot be read`, writing throws `setting "<key>" is not registered: only registered settings can be written`.
- `title` and `label` hold Chinese source strings; `settings.get` returns them translated into the current language (`title` is the short name at the start of a settings row, `label` the description below it), see [Plugin text](i18n.md).

## Reading, writing and layering

- Values are read project layer > user layer > factory default, and every row returned by `rows()` carries a `layer` (`workspace` / `user` / `default`).
- `forWorkspace(workspace_id)` resolves the project directory through `app.workspaces.row(workspace_id)?.cwd` and then reads the project layer from `<cwd>/.ai-zen/settings.json`; when the workspace record does not exist it answers `workspace-missing`.
- The project-level file is read again on every `forWorkspace` / `forCwd` call, so external edits take effect on the next read; the user-level file is read again on `install` and after every write.
- `settings.get` without a `workspace_id` answers from the user layer and the factory defaults only; it returns all setting rows as `{ settings }`. `settings.set` returns the written row as `{ setting }`.
- `settings.set` writes to the user layer; the project layer requires `layer: "workspace"` together with a `workspace_id`, and a missing `workspace_id` answers `input-invalid`. `value` is required, and input that does not fit the schema answers `input-invalid` as well.
- Through `settings.set` (or `write({ key, value, layer?, workspace_id? })`), `value: null` removes the key from that layer's file so the value falls back to the next layer or the factory default; when `write(key, value)` is called directly, `null` is checked against the field type like any other value.
- Before writing, the value is checked against the field type, the value list and the `range`; a value that does not fit answers `input-invalid` and states what the field requires (for example `Setting "{key}" does not accept the value {value}: the field{requirement}`). When a field with `choices` is written through `settings.set` (or `write({ key, value, layer?, workspace_id? })`), the id is also checked against the model catalog or the agent definitions, answering `default-agent-missing` / `default-model-missing` / `default-image-model-missing` when it is absent.
- Writes go through a temporary file and a rename (`settings.json.<pid>.tmp`); a file whose content would not change is not rewritten.
- When a layer's file cannot be read, is not a JSON object or has a syntax error, that layer provides no field at all and the reason is logged (a syntax error with line and column); writing to that layer then answers `config-unreadable` with `Nothing was written: {why}` and the original file stays as it is.
- Both `Settings` and `SettingsScope` extend `SettingsReads`, which has getters for the common fields: `language`, `auto_title`, `max_tool_output`, `aborted_strategy`, `default_agent`, `default_model`, `default_migration_model`, `default_image_model`, `naming_model`, `view_mode` (type `ViewMode`, values in `VIEW_MODES`), `bell_on_idle`, `child_reclaim_minutes`; other fields go through `read<T>(key)`.
- Unknown keys in a file are warned about once and ignored when rows are produced (`rows()`, `settings.get`).
- Keys whose value does not fit the field are warned about once when that layer is read and ignored, leaving the field on the next layer or the default (`Cannot use {key} of "{file}": this setting{requirement}, so its default is in force (wrote {raw})`).

## Uninstalling

The plugin has no `uninstall`: `app.unuse("settings")` and `app.stop()` remove the `settings.get` / `settings.set` routes and the `app.settings` field, the install snapshot withdraws the core fields registered by this plugin, and the `settings.json` files already written are left untouched. No built-in plugin depends on this plugin through `requires`, so uninstalling it is not refused; plugins such as `auto-refresh` state their dependency on the settings service in `needs`, which is checked at install time only.

## Related pages

- [Plugins](index.md): the plugin interface and assembly order
- [Settings](../../host/guide/settings.md): the field list, the two files and credentials
- [Model catalog](../../host/guide/settings.md): the endpoints and models that `choices` refers to
- [Agent definitions](../../host/guide/settings.md): the definition files that `default_agent` refers to
- [Plugin text](i18n.md): registering translations for `title` and `label` and the lookup order
- [Sessions](../../host/guide/sessions.md): where the project directory comes from
