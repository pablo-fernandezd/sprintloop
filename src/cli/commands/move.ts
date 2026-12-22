import type { Command } from "commander";
import type { MoveOptions } from "../move.js";

const collect = (value: string, previous: string[]) => [...previous, value];

export function registerMove(program: Command): void {
  program
    .command("move")
    .description("move a story to another state, if workflow.yaml allows it and its gates pass")
    .argument("<story>", "story id, for example S-001")
    .argument("<state>", "target state")
    .option("-d, --dir <path>", "project root that contains .sprint/", ".")
    .option("--confirm <gate>", "attest a manual gate (repeatable)", collect, [])
    .action(async (storyId: string, target: string, options: MoveOptions) => {
      const { move } = await import("../move.js");
      process.exitCode = await move(storyId, target, options);
    });
}
