// Fixture gate command: node tools/step.mjs <label> <exit code> [noise lines] [noise width]
// Appends <label> to run.log, prints noise lines, then a tail line on stderr, and exits.
import { appendFileSync } from "node:fs";

const [label, code = "0", lines = "0", width = "8"] = process.argv.slice(2);
appendFileSync("run.log", `${label}\n`);
for (let i = 0; i < Number(lines); i++) {
  console.log(`${i === 0 ? "head" : "noise"}-${label}-${"x".repeat(Number(width))}`);
}
console.error(`tail-${label}`);
process.exit(Number(code));
