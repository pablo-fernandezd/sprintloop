import { relative } from "node:path";
import type { Command } from "commander";
import type { Problem } from "../model/load.js";
import { loadProject } from "../model/load.js";
import { crossCheck } from "../model/validate.js";

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

export function formatProblem(problem: Problem): string {
  const where = relative(process.cwd(), problem.file) || problem.file;
  return problem.field
    ? `${where}: ${problem.field}: ${problem.message}`
    : `${where}: ${problem.message}`;
}

export function registerValidate(program: Command): void {
  program
    .command("validate")
    .description("validate epics, stories and the workflow in .sprint/")
    .option("-d, --dir <path>", "project root that contains .sprint/", ".")
    .action((options: { dir: string }) => {
      const project = loadProject(options.dir);
      const problems = [...project.problems, ...crossCheck(project)];
      if (problems.length > 0) {
        for (const p of problems) console.error(formatProblem(p));
        console.error(`\n${plural(problems.length, "problem", "problems")} found.`);
        process.exitCode = 1;
        return;
      }
      const n = project.exceptions.length;
      const exceptions = n > 0 ? `, ${plural(n, "approved exception", "approved exceptions")}` : "";
      console.log(
        `OK: ${plural(project.epics.length, "epic", "epics")}, ${plural(project.stories.length, "story", "stories")}${exceptions}.`,
      );
    });
}
