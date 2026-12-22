import { Command } from "commander";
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
import { registerReviewCapGate } from "./gates/review/cap.js";
import { packageVersion } from "./version.js";

/** Builds the `spl` command line program. */
export function createProgram(): Command {
  const program = new Command()
    .name("spl")
    .description("Sprintloop: governed, measured agile execution for Claude Code agents")
    .version(packageVersion(), "-v, --version", "print the version");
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
  registerReviewCapGate();
  return program;
}
