# Skills

Skills provide the model with specialised working instructions on demand: the model normally sees only a one-line summary of each skill and reads the full content when it needs it.

## Directories and format

A skill is a directory containing a `SKILL.md`; the directory name is the skill id. Skill directories are looked up in the following order, **from nearest to farthest**, and a nearer layer wins when the same id appears twice:

1. `<project>/.ai-zen/skills`
2. `<project>/.agents/skills`
3. `<data root>/v2/skills`
4. `~/.agents/skills`

The frontmatter supports `name`, `description`, `license`, `compatibility` and `metadata`; a skill whose `name` is missing or empty, or whose frontmatter fields are invalid, is logged as a warning and skipped. A directory without a readable `SKILL.md` is skipped silently (nothing is logged).

## How the model uses a skill

Skills **do not enter the model's capability list**. They enter the parameter description of the `load_skill` tool instead (one line per skill: the id and the `description`). When the model needs a skill it calls `load_skill { name }` and receives the absolute path of that skill directory, the list of files in the directory, and the skill body wrapped in a block that starts with `--- Skill content starts ---`. Only the body of a skill that is used therefore enters the context.

Skills are also used as handoff templates: a handoff looks for the skill with id `handoff` in the skill directories and falls back to the built-in template when it is not found (see [Thresholds and handoff](../sessions/handoff.md)).

## Permissions and refreshing

Whether a skill is available is controlled by the `permissions.skills` of the agent definition (see [Permissions](index.md#permissions)). After adding or changing skill files, follow the instructions under [Refreshing](index.md#refreshing) to make the change take effect.
