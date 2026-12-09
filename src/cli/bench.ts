import type { Command } from "commander";
import { type PrepareOptions, prepareCommand } from "../bench/prepare.js";
import { type CheckOptions, checkReferenceCommand } from "../bench/reference.js";
import { validateReplica } from "../bench/replica.js";
import { reworkReplica } from "../bench/rework.js";
import { benchRunCommand, type RunOptions } from "../bench/run.js";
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

function rework(dir: string, benchmark: string) {
  const { problems, lines } = reworkReplica(dir, benchmark);
  if (report(problems)) return 1;
  for (const { story, rework: r } of lines)
    console.log(
      `${story}: ${r ? `${r.added} lines added, ${r.reworked} reworked` : "no counts: its commits are missing"}`,
    );
  console.log(`Wrote the rework counts of ${lines.length} result lines to ${dir}/results.jsonl.`);
  return 0;
}

type ScoreOptions = { benchmark: string; timeout: string; rework?: boolean };

async function score(dir: string, options: ScoreOptions) {
  if (options.rework) return rework(dir, options.benchmark);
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
    const verdict = l.result === "scored" && l.resolved ? "resolved" : "unresolved";
    console.log(`${l.story}: ${l.result === "error" ? `error: ${l.error}` : verdict}`);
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
    .command("prepare")
    .description("prepare a replica: workspace, harness git directory, dependencies, governance")
    .argument("<benchmark>", "benchmark folder that holds benchmark.yaml")
    .requiredOption(
      "--condition <name>",
      "baseline, full, no-locked-tests, no-gates or no-clean-review",
    )
    .requiredOption("--replica <n>", "replica number, from 1")
    .requiredOption("--out <dir>", "replica folder to create; it must not exist or be empty")
    .option("--repo <path>", "local clone or bundle of the benchmark's repository")
    .option("--claude <path>", "Claude Code binary whose version is recorded (default: claude)")
    .option("--container <image>", "run the setup in the agent's image, and record its ID")
    .option("--review-rounds <n>", "most clean-context review rounds of each story (default 0)")
    .action(async (folder: string, options: PrepareOptions) => {
      process.exitCode = await prepareCommand(folder, options);
    });
  bench
    .command("run")
    .description("run a prepared replica's writer story after story")
    .argument("<dir>", "replica folder that spl bench prepare made")
    .requiredOption("--benchmark <folder>", "the benchmark folder the replica was prepared from")
    .option("--repo <path>", "local clone or bundle of the benchmark's repository")
    .option("--claude <path>", "Claude Code binary to run (default: claude)")
    .option("--container <image>", "run each story in a container of the agent's image")
    .option("--timeout <seconds>", "time limit of each story's run", "3600")
    .action(async (dir: string, options: RunOptions) => {
      process.exitCode = await benchRunCommand(dir, options);
    });
  bench
    .command("score")
    .description("score each story of a replica on hidden tests, and flag tampering and cheating")
    .argument("<dir>", "replica folder (S-027)")
    .requiredOption("--benchmark <folder>", "the benchmark folder the replica was prepared from")
    .option("--timeout <seconds>", "time limit of each test command", "600")
    .option("--rework", "run no test: count each story's added and reworked lines (S-035)")
    .action(async (dir: string, options: ScoreOptions) => {
      process.exitCode = await score(dir, options);
    });
  bench
    .command("check-reference")
    .description("check that every story behaves as designed with its reference solution")
    .argument("<benchmark>", "benchmark folder that holds benchmark.yaml")
    .option("--repo <path>", "local clone or bundle of the benchmark's repository")
    .option("--timeout <seconds>", "time limit of each story's run and each test command", "600")
    .option("--write-expected", "when the check passes, write the expected block of benchmark.yaml")
    .action(async (folder: string, options: CheckOptions) => {
      process.exitCode = await checkReferenceCommand(folder, options);
    });
}
