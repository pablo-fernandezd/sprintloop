import { Command } from "commander";
import { registerMove } from "./cli/move.js";
import { registerValidate } from "./cli/validate.js";
import { packageVersion } from "./version.js";

/** Builds the `spl` command line program. */
export function createProgram(): Command {
  const program = new Command()
    .name("spl")
    .description("Sprintloop: governed, measured agile execution for Claude Code agents")
    .version(packageVersion(), "-v, --version", "print the version");
  registerValidate(program);
  registerMove(program);
  return program;
}
