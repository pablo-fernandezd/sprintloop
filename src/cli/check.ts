import type { Command } from "commander";
import { CheckError, detail, printable, say, warn } from "../security/common.js";

/** Checks the Definition of Ready of one story and returns the exit code. */
export async function checkDor(storyId: string, options: { dir: string }): Promise<number> {
  const { checkStoryDor } = await import("../gates/dor/check.js");
  const report = checkStoryDor(options.dir, storyId);
  if (report.kind === "error") {
    warn(report.message);
    return 1;
  }
  if (report.kind === "ready") {
    say(`✓ ${storyId} meets the Definition of Ready.`);
    return 0;
  }
  say(`✗ ${storyId} does not meet the Definition of Ready:`);
  for (const item of report.missing) say(`    ${item}`);
  return 1;
}

interface DodCliOptions {
  dir: string;
  timeout: string;
  stopHook?: boolean;
  /** false with `--no-oracle`: the oracle check is skipped (S-037). */
  oracle?: boolean;
  /** Overall deadline (ms since the epoch), set by `spl hook stop`. */
  deadlineMs?: number;
}

/** Caps for the Stop hook summary, so that an agent reads all of it. */
const HOOK = { files: 8, outputLines: 8, lines: 25, lineChars: 140, chars: 3800 };

function hookSummary(lines: string[]): string {
  let shown = lines.map((l) => (l.length > HOOK.lineChars ? `${l.slice(0, HOOK.lineChars)}…` : l));
  if (shown.length > HOOK.lines) {
    shown = [...shown.slice(0, HOOK.lines - 1), `… ${shown.length - HOOK.lines + 1} more lines`];
  }
  const text = shown.join("\n");
  return text.length > HOOK.chars ? `${text.slice(0, HOOK.chars - 1)}…` : text;
}

/**
 * Runs the Definition of Done of one story and returns the exit code: 0 when it holds, else 1,
 * or 2 with a short summary on stderr when run from a Stop hook (which then blocks the stop).
 */
export async function checkDod(storyId: string, options: DodCliOptions): Promise<number> {
  const { checkStoryDod, NO_ORACLE_COMMAND } = await import("../gates/dod/check.js");
  const { recordGateFailures } = await import("../ledger/file.js");
  const hook = options.stopHook === true;
  const skipOracle = options.oracle === false;
  const failCode = hook ? 2 : 1;
  const seconds = Number(options.timeout);
  // setTimeout holds at most 2^31 - 1 ms.
  if (!Number.isFinite(seconds) || seconds <= 0 || seconds > 2_147_483) {
    warn(`--timeout must be from 1 to 2147483 seconds, not ${options.timeout}.`);
    return failCode;
  }
  const report = await checkStoryDod(options.dir, storyId, {
    timeoutMs: seconds * 1000,
    ...(skipOracle ? { skipOracle } : {}),
    ...(options.deadlineMs === undefined ? {} : { deadlineMs: options.deadlineMs }),
    ...(hook ? { maxFiles: HOOK.files, maxOutputLines: HOOK.outputLines } : {}),
  });
  let lines: string[];
  if (report.kind === "error") {
    lines = [`✗ ${storyId}: the Definition of Done could not run: ${report.message}`];
  } else if (report.ok) {
    say(`✓ ${storyId} meets the Definition of Done.`);
    for (const o of report.outcomes) for (const d of o.details) say(detail(d));
    return 0;
  } else {
    const failed = report.outcomes.filter((o) => !o.ok).flatMap((o) => o.details);
    lines = [`✗ ${storyId} does not meet the Definition of Done:`, ...failed.map(detail)];
    if (hook && !report.outcomes[0]?.ok) {
      lines.push("Never edit locked tests back; if a commit changed them, stop and tell a person.");
    }
  }
  const write = hook || report.kind === "error" ? warn : say;
  // The caps count what is shown: an item of the list is one line, whatever it holds.
  for (const line of hook ? hookSummary(lines.map(printable)).split("\n") : lines) write(line);
  // The Stop hook re-runs this check up to 8 times a turn: only a run by hand is recorded.
  if (!hook && report.kind !== "error") {
    const command = skipOracle ? NO_ORACLE_COMMAND : "spl check dod";
    const failure = { gate: "dod_local", story: storyId, command, manual: false };
    recordGateFailures(options.dir, [failure]);
  }
  return failCode;
}

/** `\uXXXX` for each UTF-16 unit of `text`: two of them for a character above U+FFFF. */
const escaped = (text: string) =>
  text.replace(/[\s\S]/g, (unit) => `\\u${unit.charCodeAt(0).toString(16).padStart(4, "0")}`);

/**
 * Escapes line breaks and the other control and format characters in text that may hold pull
 * request data, so that no line it prints starts a GitHub workflow command (`::`) in the job log
 * (S-021 AC7) and nothing hidden changes how it reads. It breaks `##[`, which the runner reads
 * anywhere in a line, and keeps `::` as written, which the runner reads only at a line's start.
 */
export const oneLine = (text: string) =>
  text.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, escaped).replace(/(?<=#)#\[/g, "\u2060$&");

/** Runs the pull request gates and returns the exit code: 0 when all pass, else 1. */
export async function checkPr(options: {
  dir: string;
  event?: string | undefined;
}): Promise<number> {
  const { checkPullRequest } = await import("../gates/pr/check.js");
  const { readPullRequest } = await import("../gates/pr/event.js");
  let gates: ReturnType<typeof checkPullRequest>;
  try {
    gates = checkPullRequest(options.dir, readPullRequest(options.event));
  } catch (err) {
    console.error(oneLine(`✗ the pull request gates could not run: ${(err as Error).message}`));
    return 1;
  }
  for (const gate of gates) {
    const [head, ...rest] = gate.details;
    const mark = gate.notice ? "!" : gate.ok ? "✓" : "✗";
    console.log(oneLine(`${mark} ${gate.name}: ${head ?? ""}`));
    for (const line of rest) console.log(`    ${oneLine(line)}`);
  }
  // A notice also shows on the pull request's checks page (S-022 AC4), with GitHub's escapes.
  for (const gate of gates.filter((g) => g.notice && process.env.GITHUB_ACTIONS === "true")) {
    const text = oneLine(gate.details.map((d) => d.trim()).join(" "));
    console.log(`::warning title=spl-gates::${text.replace(/%/g, "%25")}`);
  }
  return gates.every((g) => g.ok) ? 0 : 1;
}

/** Checks that every locked test ran and passed in a Vitest JSON report; returns the exit code. */
export async function checkTests(options: {
  dir: string;
  report: string;
  base: string;
  head?: string;
}): Promise<number> {
  const { checkLockedTests } = await import("../gates/tests/check.js");
  let verdict: ReturnType<typeof checkLockedTests>;
  try {
    verdict = checkLockedTests(options.dir, options.report, options.base, options.head);
  } catch (err) {
    console.error(oneLine(`✗ the locked tests could not be checked: ${(err as Error).message}`));
    return 1;
  }
  const [head, ...rest] = verdict.details;
  console.log(oneLine(`${verdict.ok ? "✓" : "✗"} tests: ${head ?? ""}`));
  for (const line of rest) console.log(`    ${oneLine(line)}`);
  return verdict.ok ? 0 : 1;
}

/** Runs the release gates of one version (S-045) and returns the exit code: 0 when they pass. */
export async function checkRelease(versionText: string, options: { dir: string }): Promise<number> {
  const { exemption, GATE, judgeReport, parseReport, parseVersion, readReport } = await import(
    "../gates/release/pentest.js"
  );
  const { loadWorkflow } = await import("../workflow/workflow.js");
  try {
    const version = parseVersion(versionText);
    const gate = loadWorkflow(options.dir).gates[GATE];
    if (!gate) throw new CheckError(`The gate ${GATE} is not declared in workflow.yaml.`);
    if (gate.since === undefined) throw new CheckError(`The gate ${GATE} has no since version.`);
    const name = version.join(".");
    const why = exemption(version, parseVersion(gate.since));
    if (why !== undefined) {
      say(`✓ ${GATE}: ${why}; no pentest report is needed.`);
      return 0;
    }
    const verdict = judgeReport(parseReport(readReport(options.dir, name)), name);
    const [head, ...rest] = verdict.lines;
    say(`${verdict.ok ? "✓" : "✗"} ${GATE} for ${name}: ${head}`);
    for (const line of rest) say(`    ${line}`);
    return verdict.ok ? 0 : 1;
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    warn(`✗ ${GATE}: ${message}`);
    return 1;
  }
}

/** Checks a sprint file's record of its security review (S-044) and returns the exit code. */
export async function checkSprint(sprint: string, options: { dir: string }): Promise<number> {
  const { readSprintFile } = await import("../gates/sprint/file.js");
  const { BLOCK, judgeReview, parseSecurityReview } = await import("../gates/sprint/review.js");
  try {
    const file = readSprintFile(options.dir, sprint);
    const review = parseSecurityReview(file.source, file.number);
    if (!review) throw new CheckError(`${file.name} has no ${BLOCK} block in its front matter.`);
    const { ok, lines } = judgeReview(review);
    const [head, ...rest] = lines;
    say(`${ok ? "✓" : "✗"} ${BLOCK} of ${sprint}: ${head}`);
    for (const line of rest) say(`    ${line}`);
    return ok ? 0 : 1;
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    warn(`✗ ${BLOCK}: ${message}`);
    return 1;
  }
}

export function registerCheck(program: Command): void {
  const check = program.command("check").description("run a gate on demand");
  check
    .command("dor")
    .description("check a story against the Definition of Ready (gates.dor in workflow.yaml)")
    .argument("<story>", "story id, for example S-001")
    .option("-d, --dir <path>", "project root that contains .sprint/", ".")
    .action(async (storyId: string, options: { dir: string }) => {
      process.exitCode = await checkDor(storyId, options);
    });
  check
    .command("dod")
    .description("run the Definition of Done of a story (gates.dod_local in workflow.yaml)")
    .argument("<story>", "story id, for example S-001")
    .option("-d, --dir <path>", "project root that contains .sprint/", ".")
    .option("--timeout <seconds>", "how long each command may run", "1800")
    .option("--stop-hook", "run from a Claude Code Stop hook: a failure exits 2, summary on stderr")
    .option("--no-oracle", "skip the oracle check (for the evaluation harness only)")
    .action(async (storyId: string, options: DodCliOptions) => {
      process.exitCode = await checkDod(storyId, options);
    });
  check
    .command("pr")
    .description("run the pull request gates (oracle, size, story) on a pull_request event")
    .option("-d, --dir <path>", "project root that contains .sprint/; HEAD is the PR head", ".")
    .option("--event <path>", "event payload (default: $GITHUB_EVENT_PATH)")
    .action(async (options: { dir: string; event?: string }) => {
      process.exitCode = await checkPr({
        ...options,
        event: options.event ?? process.env.GITHUB_EVENT_PATH,
      });
    });
  check
    .command("tests")
    .description("check a Vitest JSON report: every test of every locked test file ran and passed")
    .requiredOption("--report <file>", "Vitest JSON report (vitest run --reporter=json)")
    .requiredOption("--base <sha>", "the pull request's base commit")
    .option("--head <sha>", "the pull request's head commit (default: HEAD)")
    .option("-d, --dir <path>", "project root that contains .sprint/; HEAD is the PR head", ".")
    .action(async (options: { dir: string; report: string; base: string; head?: string }) => {
      process.exitCode = await checkTests(options);
    });
  check
    .command("release")
    .description("run the release gates of a version (security_pentest in workflow.yaml)")
    .argument("<version>", "the version to release, for example 0.2.0")
    .option("-d, --dir <path>", "project root that contains .sprint/ and docs/", ".")
    .action(async (version: string, options: { dir: string }) => {
      process.exitCode = await checkRelease(version, options);
    });
  check
    .command("sprint")
    .description("check a sprint file's security_review block: a sprint closes only when it passes")
    .argument("<sprint>", "sprint id, such as sprint-07")
    .option("-d, --dir <path>", "project root that contains .sprint/", ".")
    .action(async (sprint: string, options: { dir: string }) => {
      process.exitCode = await checkSprint(sprint, options);
    });
}
