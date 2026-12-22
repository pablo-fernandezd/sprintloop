import type { Command } from "commander";
import { buildReport } from "../report/build.js";
import { type Format, noControls, renderReport } from "../report/render.js";
import { ReportError } from "../report/sprint.js";

const FORMATS: readonly string[] = ["text", "md"];

export function registerReport(program: Command): void {
  program
    .command("report")
    .description("print a sprint's report from its stories, the ledger and the git history")
    .argument("<sprint>", "sprint id, such as sprint-03")
    .option("--format <format>", "text or md (Markdown)", "text")
    .option("-d, --dir <path>", "project root that contains .sprint/", ".")
    .action((sprint: string, options: { format: string; dir: string }) => {
      if (!FORMATS.includes(options.format)) {
        console.error(`unknown format: ${options.format} (expected text or md)`);
        process.exitCode = 1;
        return;
      }
      let output: string;
      let problems: string[];
      try {
        const report = buildReport(options.dir, sprint);
        output = renderReport(report, options.format as Format);
        problems = report.problems;
      } catch (err) {
        if (!(err instanceof ReportError)) throw err;
        console.error(err.message);
        process.exitCode = 1;
        return;
      }
      process.stdout.write(output);
      for (const p of problems) console.error(noControls(p));
      if (problems.length > 0) process.exitCode = 1;
    });
}
