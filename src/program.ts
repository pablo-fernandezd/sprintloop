import { Command } from "commander";
import { absolutePath } from "./bench/tree.js";
import { registerBench } from "./cli/bench.js";
import { registerCheck } from "./cli/check.js";
import { registerHook } from "./cli/hook.js";
import { registerInit } from "./cli/init/init.js";
import { registerLedger } from "./cli/ledger.js";
import { registerMove } from "./cli/move.js";
import { registerReport } from "./cli/report.js";
import { registerSecurity } from "./cli/security.js";
import { registerSync } from "./cli/sync.js";
import { registerValidate } from "./cli/validate.js";
import { registerDodGate } from "./gates/dod/check.js";
import { registerDorGate } from "./gates/dor/check.js";
import { packageVersion } from "./version.js";

/** The folders the system looks in when `PATH` names none. */
const SYSTEM_PATH = "/usr/bin:/bin";

/** A command as a person types it, for example `spl ledger check`. */
export const typedName = (command: Command): string =>
  command.parent ? `${typedName(command.parent)} ${command.name()}` : command.name();

/** Builds the `spl` command line program. */
export function createProgram(): Command {
  const program = new Command()
    .name("spl")
    .description("Sprintloop: governed, measured agile execution for Claude Code agents")
    .version(packageVersion(), "-v, --version", "print the version")
    // Every program that a command starts is found in an absolute folder, never in the working
    // folder (docs/security/secure-coding.md, rule 2). An empty PATH would mean that folder.
    .hook("preAction", () => {
      process.env.PATH = absolutePath(process.env.PATH) || SYSTEM_PATH;
    });
  registerInit(program);
  registerValidate(program);
  registerMove(program);
  registerCheck(program);
  registerSync(program);
  registerHook(program);
  registerLedger(program);
  registerReport(program);
  registerBench(program);
  registerSecurity(program);
  registerDorGate();
  registerDodGate();
  return program;
}
