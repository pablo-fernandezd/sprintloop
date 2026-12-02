import type { Command } from "commander";
import { checkStoryDor } from "../gates/dor/check.js";

/** Checks the Definition of Ready of one story and returns the exit code. */
export function checkDor(storyId: string, options: { dir: string }): number {
  const report = checkStoryDor(options.dir, storyId);
  if (report.kind === "error") {
    console.error(report.message);
    return 1;
  }
  if (report.kind === "ready") {
    console.log(`✓ ${storyId} meets the Definition of Ready.`);
    return 0;
  }
  console.log(`✗ ${storyId} does not meet the Definition of Ready:`);
  for (const item of report.missing) console.log(`    ${item}`);
  return 1;
}

export function registerCheck(program: Command): void {
  const check = program.command("check").description("run a gate on demand");
  check
    .command("dor")
    .description("check a story against the Definition of Ready (gates.dor in workflow.yaml)")
    .argument("<story>", "story id, for example S-001")
    .option("-d, --dir <path>", "project root that contains .sprint/", ".")
    .action((storyId: string, options: { dir: string }) => {
      process.exitCode = checkDor(storyId, options);
    });
}
