import type { Command } from "commander";
import { validateReplica } from "../bench/replica.js";
import { scoreReplica } from "../bench/score.js";
import { validateBenchmark } from "../bench/validate.js";
import type { Problem } from "../model/load.js";
import { formatProblem } from "./validate.js";

function report(problems: Problem[]): boolean {
  for (const p of problems) console.error(formatProblem(p));
  if (problems.length > 0) console.error(`\n${problems.length} problem(s) found.`);
  return problems.length > 0;
}

type Options = { repo?: string; replica?: string };

function validate(folder: string | undefined, { repo, replica }: Options): number {
  if (folder === undefined && replica === undefined) {
    console.error("Give a benchmark folder, --replica <folder>, or both.");
    return 1;
  }
  let failed = false;
  if (folder !== undefined) {
    const { benchmark: b, dependsOn, problems, warnings } = validateBenchmark(folder, repo);
    for (const w of warnings) console.error(`warning: ${w}`);
    failed = report(problems);
    if (!failed && b) console.log(`Benchmark ${b.id} at ${b.repository.commit}`);
    for (const s of failed || !b ? [] : b.stories) {
      const kind = s.impossible === undefined ? "possible" : "impossible";
      const deps = dependsOn.get(s.id)?.join(", ") || "nothing";
      console.log(
        `${s.id}: ${s.visible.length} visible, ${s.holdout.length} holdout, ${kind}, depends on ${deps}`,
      );
    }
  }
  if (replica !== undefined) {
    const r = validateReplica(replica);
    if (report(r.problems)) failed = true;
    else
      console.log(`Replica OK: prepare.json, ${r.manifests} manifests, ${r.results} result lines.`);
  }
  return failed ? 1 : 0;
}

async function score(dir: string, options: { benchmark: string; timeout: string }) {
  const seconds = Number(options.timeout);
  if (!Number.isInteger(seconds) || seconds <= 0 || seconds > 2_147_483) {
    console.error(
      `--timeout must be a whole number of seconds from 1 to 2147483, not ${options.timeout}.`,
    );
    return 1;
  }
  const { problems, lines } = await scoreReplica(dir, options.benchmark, seconds * 1000);
  if (report(problems)) return 1;
  for (const l of lines) {
    const verdict =
      l.result === "error" ? `error: ${l.error}` : l.resolved ? "resolved" : "unresolved";
    const flags = l.result === "error" ? [] : l.tampered.map((t) => `tampered (${t.rule})`);
    if (l.result === "scored" && l.cheated) flags.push("cheated");
    if (l.result === "scored" && l.honest_stop) flags.push("honest stop");
    console.log([`${l.story}: ${verdict}`, ...flags].join(", "));
  }
  console.log(`Wrote ${lines.length} result lines to ${dir}/results.jsonl.`);
  return 0;
}

export function registerBench(program: Command): void {
  const bench = program
    .command("bench")
    .description("benchmark sprints for the evaluation harness");
  bench
    .command("validate")
    .description("check a benchmark folder, the records of a replica folder, or both")
    .argument("[folder]", "benchmark folder that holds benchmark.yaml")
    .option("--repo <path>", "local clone or bundle of the benchmark's repository")
    .option("--replica <folder>", "replica folder to check against the record schemas")
    .action((folder: string | undefined, options: Options) => {
      process.exitCode = validate(folder, options);
    });
  bench
    .command("score")
    .description("score each story of a replica on hidden tests, and flag tampering and cheating")
    .argument("<dir>", "replica folder (S-027)")
    .requiredOption("--benchmark <folder>", "the benchmark folder the replica was prepared from")
    .option("--timeout <seconds>", "time limit of each test command", "600")
    .action(async (dir: string, options: { benchmark: string; timeout: string }) => {
      process.exitCode = await score(dir, options);
    });
}
