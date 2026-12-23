# Tools

## Built-in tools

Built-in tools have no prefix in their names. Whether a tool reaches the list depends on the conditions the tool itself declares, on the session shape, and on [permissions](index.md#permissions):

| Tool | Effect |
|---|---|
| `cwd` | Returns the working directory of the session |
| `read` | Reads a file or a range of it; without a range, a file over 300 KiB is refused with its size, and a read that exceeds the output limit returns a note instead of the content, so a range has to be given in parts |
| `inspect_file` | Returns only the structure of a file without reading its content: line count, character count, the column count and line number of the longest line, the average column width, and the line endings (LF / CRLF / mixed); it scans as a stream and has no size limit |
| `write` | Writes a file; missing parent directories are created |
| `edit` | Replaces one occurrence; with `isReplaceAll` true, replaces all occurrences |
| `batch_edit` | Applies several replacements in one call: they are applied in order, each against the content produced by the one before; a replacement that does not match returns its reason while the others still apply |
| `exec` | Runs a command in the working directory of the session and returns the output and the exit code; `timeout` is required, in milliseconds and at most 10000 (commands that need longer use `async_exec`); every call starts a new process, so `cd` is not carried over; on Windows it uses PowerShell |
| `spawn` | Starts a command and returns at once with the process id only, without the exit code or the output; intended for long-running tasks such as services and daemons, whose output has to be redirected to a file |
| `view_image` | Sends a local image to the model as an asset; remote URLs and `file://` are not supported, so the image has to be downloaded first |
| `generate_image` | Generates an image from a description and returns it as an asset; no URL and no path are returned |

`view_image` declares that it requires image input from the model and the `assets` domain, so it is not offered for a model that does not accept images; `generate_image` declares that it requires the `images` domain, so it is not offered when no image model is configured. `async_exec` and `async_timeout` declare that they require the `tasks` domain.

## User tools

Files with the extensions `.js` / `.mjs` in `<project>/.agents/tools/` and `<data root>/v2/tools/` each provide one tool:

```js
// <project>/.agents/tools/greet.mjs
export default {
  function: {
    name: "greet",
    description: "返回问候语",
    parameters: { type: "object", properties: { name: { type: "string" } }, required: ["name"] },
  },
  exec: async (args) => `你好，${args.name}！`,
};
```

A default export of a tool object (with `name` / `description` / `parameters` / `call`), or a `{ function, callback }` pair, is accepted as well.

Behaviour while loading:

- A file that contains no `export` is not evaluated: it is skipped and a line is written to the log;
- Loading (the import) has a timeout of 5 seconds; `console.log` / `info` / `debug` are redirected to stderr; `process.exit` / `abort` are intercepted and count as a load failure for that file, without affecting the other files;
- A file that fails to load, uses an unsupported form, or whose tool name clashes with an already loaded tool is logged and skipped.

After adding or changing a tool, follow the instructions under [Refreshing](index.md#refreshing) to make the new list take effect.
