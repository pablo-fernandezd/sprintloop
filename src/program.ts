import { Command } from "commander";
import { packageVersion } from "./version.js";

/** Builds the `spl` command line program. Subcommands are added by later stories. */
export function createProgram(): Command {
  return new Command()
    .name("spl")
    .description("Sprintloop: governed, measured agile execution for Claude Code agents")
    .version(packageVersion(), "-v, --version", "print the version");
}
