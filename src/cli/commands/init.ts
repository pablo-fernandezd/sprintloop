import type { Command } from "commander";
import type { InitOptions } from "../init/init.js";

export function registerInit(program: Command): void {
  program
    .command("init")
    .description("create .sprint/ with the default workflow, a sample epic and a sample story")
    .option("-d, --dir <path>", "project root to create .sprint/ in", ".")
    .option("--dry-run", "print the files it would create and write nothing")
    .action(async (options: InitOptions) => {
      const { init } = await import("../init/init.js");
      process.exitCode = init(options);
    });
}
