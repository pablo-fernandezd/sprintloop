#!/usr/bin/env node
import { createProgram, typedName } from "./program.js";
import { warn } from "./security/common.js";

const program = createProgram();
let running = program.name();
program.hook("preAction", (_, command) => {
  running = typedName(command);
});

/** An error that no command expects: one line on stderr, with no stack trace, and exit status 1. */
function stop(err: unknown): never {
  warn(`✗ ${running}: ${(err instanceof Error && err.message) || String(err)}`);
  process.exit(1);
}

// Node raises here what a callback throws and what a promise rejects with, such as the one below.
process.on("uncaughtException", stop);
await program.parseAsync(process.argv);
