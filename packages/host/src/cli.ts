import { UsageError, writeStderr } from "@ai-zen/agents-relay";
import { hostVersion } from "./version.js";
import { runAcp } from "./cli/acp.js";
import {
  USAGE,
  helpAsked,
  parseOptions,
  parseSendCommand,
  parseTokenCommand,
  splitCommand,
} from "./cli/options.js";
import { runApp, serve, type HostCliDeps } from "./cli/serve.js";
import { runSend } from "./cli/send.js";
import { runStop } from "./cli/stop.js";
import { runToken } from "./cli/token.js";

export type { AssembleAt, AssembledApp, HostCliDeps } from "./cli/serve.js";

async function printVersion(): Promise<number> {
  process.stdout.write(`${hostVersion()}\n`);
  return 0;
}

export async function runHostCli(argv: readonly string[], deps: HostCliDeps): Promise<number> {
  if (helpAsked(argv)) {
    process.stdout.write(USAGE);
    return 0;
  }

  try {
    const { command, options } = splitCommand(argv);
    if (command === "app") return await runApp(parseOptions(options, true), deps);
    if (command === "serve") return await serve(parseOptions(options, true));
    if (command === "stop") return await runStop(parseOptions(options, false).dataRoot);
    if (command === "acp") return await runAcp(parseOptions(options, false).dataRoot);
    if (command === "send") return await runSend(parseSendCommand(options));
    if (command === "version") return await printVersion();
    if (command === "token") return await runToken(parseTokenCommand(options));
    throw new UsageError(`Cannot read command line: unknown command "${command}"`);
  } catch (cause) {
    if (cause instanceof UsageError) {
      writeStderr(cause.message);
      process.stderr.write(USAGE);
      return 2;
    }
    writeStderr(cause instanceof Error ? (cause.stack ?? cause.message) : String(cause));
    return 1;
  }
}
