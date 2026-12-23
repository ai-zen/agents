# Scan guard (scan-guard)

`ScanGuardPlugin` (id `scan-guard`) inspects the command line of `exec`, `async_exec` and `spawn` in the `toolStart` stage, rejects whole-disk scans and recursive scans that do not exclude `node_modules`, and writes the way to rewrite them into the rejection reason the model reads. It only reads the command line, runs nothing, and provides no service or procedure.

## What it provides

| Item | Value |
|---|---|
| Exports | `ScanGuardPlugin`, `scanVerdictOf`, `ALLOW_NODE_MODULES` |
| Plugin id | `scan-guard` |
| Pipeline | `toolStart` |
| Services, procedures, settings, notices, events | None |
| `requires` / `needs` | None |

## How the verdict is reached

Only `exec`, `async_exec` and `spawn` are inspected; when no `command` can be read from the arguments the call passes (the tool answers for itself). A command line is split on `&&`, `||`, `;`, `|` and newlines, and each segment is reduced to its verb (skipping prefixes such as `sudo`, `env`, `xargs` and `VAR=…` assignments, taking the last path segment), then judged in three tiers:

| Tier | Condition | Result |
|---|---|---|
| Whole disk | The target is `/`, `~`, `$HOME`, a parent of this session's directory, or a system directory (`/usr`, `/var`, `/etc`, `/bin`, `/lib`, `/opt`, `/proc`, `/sys`) | Rejected |
| Recursive scan | The verb is `find`, `grep`, `rg`, `du`, `ls`, `tree` or `fd` in a recursive form, and the command neither excludes `node_modules` nor carries `ALLOW_NODE_MODULES` | Rejected |
| Unknown | The segment contains `$` or a backtick, or an earlier `cd` has a target that cannot be resolved (a variable, or no directory given) | Rejected |

- Recursive forms: `-r` / `-R` / `--recursive` for `grep`; `-R` / `--recursive` for `ls`; `find` without `-maxdepth 1` (including no `-maxdepth` at all); `rg`, `du`, `tree` and `fd` are recursive by default.
- Exclusions (any one of them passes): `--exclude-dir=node_modules`, `--exclude-dir node_modules`, `--exclude=node_modules`, `--ignore=node_modules`, `-I node_modules`, `find … -name node_modules -prune`, `-not -path …node_modules…`, `-path */node_modules/*`.
- `rg` honours ignore files by default, so only the forms that switch ignoring off (`-u`, `-uu`, `--no-ignore`, `--no-ignore-vcs`, `--no-ignore-parent`) count as not excluding.
- The `cwd` argument of the tool is the base for relative paths; `cd <dir>` changes the base for the segments after it.
- A missing target counts as `.` (so `find` without a target hits the second tier, not the first); segments that are not a scan verb (`cat`, `npm`, `ls` without `-R`) pass; arguments of tools such as `read`, `inspect_file` and `write` are not judged.

## The rejection sentences

All three tiers answer in English, and the model reads that sentence as the body of the tool message. The whole-disk tier substitutes the target description (`the root of the filesystem`, `your home directory`, or `<target> (a system directory or a parent of this session's directory)`):

```
Blocked: "<command>" scans <target description> — a whole-disk scan is not allowed here: it reads the whole disk and this machine (2 cores, 1.9 GB of memory) falls over. Name a path inside this session's directory instead, such as "." or one specific subdirectory that really holds what you need.
```

The recursive-scan tier:

```
Blocked: "<command>" is a recursive scan that does not exclude node_modules — walking every node_modules tree is what this guard is here for. Exclude it in the command itself: grep -r --exclude-dir=node_modules …; find … -name node_modules -prune; du --exclude=node_modules; ls -R --ignore=node_modules; tree -I node_modules; fd --exclude node_modules. If you really need to scan node_modules, put ALLOW_NODE_MODULES in the command (e.g. ALLOW_NODE_MODULES=1 grep -r <pattern> . or a trailing "# ALLOW_NODE_MODULES" comment). To read one package, point at it: grep -r --include='*.js' <pattern> node_modules/<package>.
```

The unknown tier:

```
Blocked: "<command>" cannot be checked — it contains a variable or command substitution, so neither the scan target nor whether node_modules is excluded can be read. Write it out with explicit paths and explicit exclusions (e.g. grep -r --exclude-dir=node_modules <pattern> ./src), and put ALLOW_NODE_MODULES in the command if you really need to scan node_modules.
```

These sentences come from the source and do not follow the host language.

## `ALLOW_NODE_MODULES`

Writing `ALLOW_NODE_MODULES` into the command (as an environment prefix such as `ALLOW_NODE_MODULES=1 grep -r …`, or as a trailing `# ALLOW_NODE_MODULES` comment) opens the second tier. The marker applies to that tier only: a whole-disk or system-directory scan is still rejected with it.

## Relations to other modules

- The rejection sentence is returned as the result of that tool call and the tool itself is not called; a passing call runs as usual.
- The `cwd` in the command is resolved the same way as the `cwd` argument of a [tool](../../host/guide/capabilities.md); the verdict depends on no service provided by another plugin.
- `scanVerdictOf` and `ALLOW_NODE_MODULES` are exported from the package root, so tests and custom checks can use the same verdict.
- [Plugins](index.md): the plugin interface and the built-in plugin list.

## Related links

- [Tools](../../host/guide/capabilities.md)
- [Plugins](index.md)
- [SDK](../reference.md)
