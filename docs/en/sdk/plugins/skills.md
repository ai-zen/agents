# Skills (skills)

`SkillsPlugin` registers the source `skills`: it discovers `SKILL.md` documents in the skill directories of every layer, registers each skill as a candidate in the `skills` dimension, and offers the `load_skill` tool. The model sees one line per skill in the description of `load_skill`'s parameter and reads the full text only when it needs to. Install the plugin when the model should be given working guidance on demand.

## What it provides

| Item | Value |
|---|---|
| Export | `SkillsPlugin` |
| Plugin id | `skills` |
| Source id | `skills` |
| Candidates | One per skill (dimension `skills`, name is the skill id); one `load_skill` (dimension `tools`) |
| Routes, settings, events, services | None |
| `requires` / `needs` | None; `install` only calls `app.sources.register(skillSource(app))` |

## Skill directories and format

Skills are looked up in the following order, and for the same id the nearer layer wins:

1. `<project>/.ai-zen/skills`
2. `<project>/.agents/skills`
3. `<data root>/v2/skills` (the `skills` directory under `paths.generationDir`)
4. `~/.agents/skills` (skipped when `paths.homeDir` is empty)

- A skill is a directory whose name is the skill id and which contains a `SKILL.md`.
- The frontmatter runs between two `---` lines; it is read for `name`, `description`, `license`, `compatibility`, and a `metadata` block indented by two spaces.
- A directory without `SKILL.md`, whose `SKILL.md` cannot be read, or whose `name` is missing or empty contributes no skill; a skill of the same id in a farther layer still takes effect.
- A skill that fails validation still loads; each problem is logged as a warning in the form `[skills] {id}: {field} — {why}`: `name` exceeding 64 characters, `name` not matching `^[a-z0-9]+(-[a-z0-9]+)*$`, or `name` differing from the directory name; `description` missing or exceeding 1024 characters; `compatibility` exceeding 500 characters. A missing `description` is only a warning, and the skill still loads.

## The official skill

The data root ships one skill, `ai-zen` (`<data root>/v2/skills/ai-zen/`: `SKILL.md` and six reference files): the startup bootstrap writes it when the directory is missing and leaves an existing directory untouched (it can be edited or deleted; deleting it brings it back at the next start). It says how to change this runtime — settings, assistant definitions, skills, user tools, MCP servers, user plugins, scheduled tasks and working across sessions — for an Agent to load on demand with `load_skill { name: "ai-zen" }`; its sub-files are read by the directory path `load_skill` returns.

## `load_skill`

- Parameters: `name` (the skill id); The parameter description lists the available skills as `  - <id>: <description>` (`No description` when a skill has none, `No Skills available` when there are none) and carries an `enum` whenever there are skills.
- The answer reads `Skill "<name>" loaded:`, `Skill directory path: <skill directory>`, `Skill directory files:` with the directory listing (subdirectories end with `/`), then `--- Skill content starts ---` followed by the raw `SKILL.md`.
- An unknown skill answers `Skill "<name>" is not available here. Available Skills: <ids>` (`(none)` when there are none); a non-string `name` answers `load_skill expects "name" to be a string`.
- Skills themselves never enter the model's capability list: the skill list only appears in `load_skill`'s parameter description, and only the text of a skill that is actually loaded enters the context.

## Permissions and refreshing

- `permissions.tools` decides whether `load_skill` is available; `permissions.skills` decides which skills appear in its parameter description and `enum`.
- Discovery results are cached per working directory; after adding or changing a skill, re-scan through [Refreshing](../../host/guide/capabilities.md) (`workspace.reload`, or the automatic refresh driven by the `autoRefreshTools` setting).

## Relations to other modules

- Handoff template: the handoff document template is looked up in the same skill directories, looking for the skill with id `handoff`, and falls back to the built-in template when it is absent (see [Thresholds and handoff](../../host/guide/sessions.md)). That lookup calls `discoverSkills` directly and does not go through `permissions.skills`.
- [Skills](../../host/guide/capabilities.md): how the model uses a skill, the directory layers and the permission overview.
- [Capabilities overview and permissions](../../host/guide/capabilities.md): sources, assembly order and permission verdicts.

## Related links

- [Plugins](index.md)
- [Tools](../../host/guide/capabilities.md)
- [User tools](user-tools.md)
