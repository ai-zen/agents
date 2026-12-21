import { runHostCli } from "./cli.js";

process.exitCode = await runHostCli(process.argv.slice(2));
