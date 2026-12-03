// Fixture DoD command: appends its label to run.log and exits with the given code.
import { appendFileSync } from "node:fs";

const [label = "step", code = "0"] = process.argv.slice(2);
appendFileSync("run.log", `${label}\n`);
if (code !== "0") console.error(`${label} failed with ${code}`);
process.exit(Number(code));
