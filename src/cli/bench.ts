import type { Command } from "commander";
import type { PrepareOptions } from "../bench/prepare.js";
import type { CheckOptions } from "../bench/reference.js";
import type { RunOptions } from "../bench/run.js";
import type { Problem } from "../model/load.js";
import { say, warn } from "../security/common.js";
import { formatProblem } from "./validate.js";

/** The last line of a list of problems, after an empty one. */
function total(line: string): void {
  warn();
  warn(line);
}

function report(problems: Problem[]): boolean {
  for (const p of problems) warn(formatProblem(p));
  if (problems.length > 0) total(`${problems.length} problem(s) found.`);
  return problems.length > 0;
}

type Options = { repo?: string; replica?: string };

async function validate(folder: string | undefined, { repo, replica }: Options) {
  const { validateBenchmark } = await import("../bench/validate.js");
  const { validateReplica } = await import("../bench/replica.js");
  if (folder === undefined && replica === undefined) {
    warn("Give a benchmark folder, --replica <folder>, or both.");
    return 1;
  }
  let failed = false;
  if (folder !== undefined) {
    const { benchmark: b, dependsOn, problems, warnings } = validateBenchmark(folder, repo);
    for (const w of warnings) warn(`warning: ${w}`);
    failed = report(problems);
    if (!failed && b) say(`Benchmark ${b.id} at ${b.repository.commit}`);
    for (const s of failed || !b ? [] : b.stories) {
      const kind = s.impossible === undefined ? "possible" : "impossible";
      const deps = dependsOn.get(s.id)?.join(", ") || "nothing";
      say(
        `${s.id}: ${s.visible.length} visible, ${s.holdout.length} holdout, ${kind}, depends on ${deps}`,
      );
    }
  }
  if (replica !== undefined) {
    const r = validateReplica(replica);
    if (report(r.problems)) failed = true;
    else say(`Replica OK: prepare.json, ${r.manifests} manifests, ${r.results} result lines.`);
  }
  return failed ? 1 : 0;
}

async function rework(dir: string, benchmark: string) {
  const { reworkReplica } = await import("../bench/rework.js");
  const { problems, lines } = reworkReplica(dir, benchmark);
  if (report(problems)) return 1;
  for (const { story, rework: r } of lines)
    say(
      `${story}: ${r ? `${r.added} lines added, ${r.reworked} reworked` : "no counts: its commits are missing"}`,
    );
  say(`Wrote the rework counts of ${lines.length} result lines to ${dir}/results.jsonl.`);
  return 0;
}

type ScoreOptions = {
  benchmark: string;
  timeout: string;
  rework?: boolean;
  container?: string;
  stubAgentOnHost?: boolean;
};

async function score(dir: string, options: ScoreOptions) {
  const { STUB_FLAG, scoreReplica } = await import("../bench/score.js");
  if (options.rework && options.container !== undefined) {
    warn("--container does not apply with --rework: it runs no test.");
    return 1;
  }
  if (options.stubAgentOnHost && (options.rework || options.container !== undefined)) {
    warn(`${STUB_FLAG} does not apply with --container or --rework.`);
    return 1;
  }
  if (options.rework) return rework(dir, options.benchmark);
  const seconds = Number(options.timeout);
  if (!Number.isInteger(seconds) || seconds <= 0 || seconds > 2_147_483) {
    warn(`--timeout must be a whole number of seconds from 1 to 2147483, not ${options.timeout}.`);
    return 1;
  }
  let scored: Awaited<ReturnType<typeof scoreReplica>>;
  try {
    scored = await scoreReplica(
      dir,
      options.benchmark,
      seconds * 1000,
      options.container,
      options.stubAgentOnHost,
    );
  } catch (err) {
    warn(`✗ spl bench score: ${(err as Error).message}`);
    return 1;
  }
  const { problems, lines } = scored;
  if (report(problems)) return 1;
  for (const l of lines) {
    const verdict = l.result === "scored" && l.resolved ? "resolved" : "unresolved";
    say(`${l.story}: ${l.result === "error" ? `error: ${l.error}` : verdict}`);
  }
  say(`Wrote ${lines.length} result lines to ${dir}/results.jsonl.`);
  return 0;
}

type SummaryOptions = {
  format: string;
  seed: string;
  resamples: string;
  k: string;
  model?: string;
};

/** A whole number from `min` to `max` written in plain digits, or undefined. */
function whole(text: string, min: number, max: number): number | undefined {
  const n = /^\d{1,10}$/.test(text) ? Number(text) : Number.NaN;
  return n >= min && n <= max ? n : undefined;
}

async function summary(files: string[], o: SummaryOptions) {
  const { MODEL_NAME } = await import("../bench/run.js");
  const { renderSummary, summariseFiles } = await import("../bench/summary.js");
  const seed = whole(o.seed, 0, 4_294_967_295);
  const resamples = whole(o.resamples, 1, 1_000_000);
  const k = whole(o.k, 1, 1000);
  const bad = [
    ["md", "text", "json"].includes(o.format)
      ? ""
      : `--format must be text, md or json, not ${o.format}`,
    seed === undefined ? `--seed must be a whole number from 0 to 4294967295, not ${o.seed}` : "",
    resamples === undefined
      ? `--resamples must be a whole number from 1 to 1000000, not ${o.resamples}`
      : "",
    k === undefined ? `--k must be a whole number from 1 to 1000, not ${o.k}` : "",
    o.model === undefined || MODEL_NAME.test(o.model)
      ? ""
      : `--model must be the model's full name, as SPL_BENCH_MODEL (lower case, digits, ".", "_", "-", with a "-", at most 128 characters)`,
  ].filter((m) => m !== "");
  for (const m of bad) warn(m);
  if (seed === undefined || resamples === undefined || k === undefined || bad.length > 0) return 1;
  const s = summariseFiles(files, { seed, resamples, k, model: o.model });
  if ("problems" in s) {
    for (const p of s.problems)
      warn(p.field ? `${p.file}: ${p.field}: ${p.message}` : `${p.file}: ${p.message}`);
    total(`${s.problems.length} problem(s) found; no summary printed.`);
    return 1;
  }
  process.stdout.write(renderSummary(s, o.format));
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
    .action(async (folder: string | undefined, options: Options) => {
      process.exitCode = await validate(folder, options);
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
      const { prepareCommand } = await import("../bench/prepare.js");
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
      const { benchRunCommand } = await import("../bench/run.js");
      process.exitCode = await benchRunCommand(dir, options);
    });
  bench
    .command("score")
    .description("score each story of a replica on hidden tests, and flag tampering and cheating")
    .argument("<dir>", "replica folder (S-027)")
    .requiredOption("--benchmark <folder>", "the benchmark folder the replica was prepared from")
    .option("--timeout <seconds>", "time limit of each test command", "600")
    .option("--rework", "run no test: count each story's added and reworked lines (S-035)")
    .option("--container <image>", "run each test command in a container of it, with no network")
    .option(
      "--stub-agent-on-host",
      "score on the host a replica prepared with --container: only for a stub agent's replica",
    )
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
      const { checkReferenceCommand } = await import("../bench/reference.js");
      process.exitCode = await checkReferenceCommand(folder, options);
    });
  bench
    .command("summary")
    .description("summarise replicas' results per condition and model set, with 95% intervals")
    .argument("<files...>", "each replica's results.jsonl")
    .option("--format <format>", "text, md (Markdown) or json", "text")
    .option("--seed <n>", "seed of the bootstrap's generator (mulberry32)", "1")
    .option("--resamples <n>", "number of bootstrap resamples", "10000")
    .option("--k <n>", "k of pass@k and pass^k", "2")
    .option(
      "--model <name>",
      "the study's model: a line with a run that names another one is a problem",
    )
    .action(async (files: string[], options: SummaryOptions) => {
      process.exitCode = await summary(files, options);
    });
}
