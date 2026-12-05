# @ai-zen/agents-logger

[![npm version](https://img.shields.io/npm/v/@ai-zen/agents-logger/alpha?label=npm)](https://www.npmjs.com/package/@ai-zen/agents-logger)
[![license](https://img.shields.io/npm/l/@ai-zen/agents-logger)](https://github.com/ai-zen/agents/blob/main/LICENSE)
[![unpacked size](https://img.shields.io/npm/unpacked-size/@ai-zen/agents-logger)](https://www.npmjs.com/package/@ai-zen/agents-logger)

One log file per process: three levels, a source tag, size-based rotation and a queued writer. Zero dependencies — `node:fs` and `node:path`, nothing else. An instance is constructed by the process that logs, with a file path and two size limits; there is no configuration layer above it.

## Install

```bash
npm i @ai-zen/agents-logger
```

## Use

```ts
import { FileLogger } from "@ai-zen/agents-logger";

const log = new FileLogger({ file: "/var/log/ai-zen/host.log" });

log.info("host started", { port: 8790 });
log.withSource("handoff").warn("config recovered", { path: "/home/me/.ai-zen/config.json" });

await log.close(); // drains the queue, then closes the stream
```

The file then holds one line per record:

```text
2026-12-05T20:15:18.617Z INFO  app host started {"port":8790}
2026-12-05T20:15:18.617Z WARN  handoff config recovered {"path":"/home/me/.ai-zen/config.json"}
```

The format is `<ISO timestamp> <level> <source> <message> [detail JSON]`. Levels are padded to five columns (`INFO `, `WARN `, `ERROR`), so one `grep` column filters them; `detail` is squeezed onto the same line so that `tail -f` and `grep` both work unchanged. An `Error` in `detail` is written as an object carrying its `message` and its `stack`.

## Three things are fixed here

All three are in [`FileLogger.ts`](https://github.com/ai-zen/agents/blob/main/packages/logger/src/FileLogger.ts), with no option that turns any of them off.

1. Rotation by size. A file is rotated once it reaches `maxBytes` (default 5 MB), keeping `maxFiles` files (default 5, including the one being written). Naming is `<file>` for the current one, `<file>.1` for the previous one, and so on; the oldest is deleted on rotation. No dependency is involved — `rename` and `rm` from `node:fs` are enough.
2. Writes are queued serially in arrival order. The cost of one log line is not paid by the caller, so callers never wait; `close()` drains the queue before closing the stream, because a line not written before the process exits is a line lost.
3. The stream is opened lazily. It opens on the first write that actually happens, so a process that logs nothing leaves no empty file behind.

There is no level threshold: `info`, `warn` and `error` are all written. Which level to keep is the caller's decision, and the sink it hands to the rest of the process is typed `LogSink` — three methods, nothing more.

## What it does not do

- It reads no environment variables. `file`, `maxBytes`, `maxFiles` and `source` come from the constructor, so the decision about where logs go is made once, in the composition root. A program that wants an environment variable reads it there and passes the value in.
- It holds no singleton. Two instances write two files, and nothing is re-exported with new semantics. A process that wants one logger constructs one and passes it as `LogSink`.
- It writes to neither stdout nor stderr. A command-line tool's own output stays the tool's; a failure to open or write the file is reported through `onWriteError`, and a callback that throws is swallowed so that logging cannot take the main flow down.
- It knows nothing about the concept of a notice. Notices are the host's domain, with a lifetime, a level and a scope; this package writes lines. To learn what was just written, subscribe to `onRecord`, which fires once per record with `{ level, source, message, detail, at }`.

## API

| Export | Kind |
|---|---|
| `FileLogger` | The writer; implements `info` / `warn` / `error` / `withSource` / `close` |
| `LogSink` | Structural type with `info` / `warn` / `error`, which `FileLogger` and `withSource()` products both satisfy |
| `formatLine` | The line formatter, exported so a second sink produces identical lines |
| `LogLevel`, `LogRecord`, `FileLoggerOptions` | Types |
| `DEFAULT_MAX_BYTES`, `DEFAULT_MAX_FILES` | The two defaults, 5 MB and 5 files |

## Documentation

- [`@ai-zen/agents-host`](https://github.com/ai-zen/agents/blob/main/packages/host/README.md) — the service that writes `logs/host.log` with this package
- [`ai-zen/agents`](https://github.com/ai-zen/agents/blob/main/README.md) — the workspace this package belongs to
- [Issues](https://github.com/ai-zen/agents/issues) — bug reports and feature requests

## License

MIT
