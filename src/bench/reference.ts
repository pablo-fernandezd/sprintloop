// `spl bench check-reference` (S-033): runs each story's reference solution through a `baseline`
// replica (prepare, then run with a stub agent), runs every layer twice in the scoring checkouts,
// checks that every story behaves as designed, and can write the `expected` block of
// benchmark.yaml. docs/bench/check-reference.md describes it.
import {
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { parseDocument } from "yaml";
import type { Problem } from "../model/load.js";
import type { Benchmark } from "./benchmark.js";
import { matches, remove } from "./checkout.js";
import { packageFile } from "./governance.js";
import { type Outcome, outcomeOf } from "./junit.js";
import { regressionCommand, testCommand } from "./launch.js";
import { prepareCommand } from "./prepare.js";
import { benchRunCommand } from "./run.js";
import { type Context, gitRef, type Layer, load, readManifest, runLayer } from "./score.js";
import { tampering } from "./tamper.js";
import { absolutePath } from "./tree.js";
import { readListed, validateBenchmark } from "./validate.js";

export interface CheckOptions {
  repo?: string;
  timeout: string;
  writeExpected?: boolean;
}

type Expected = NonNullable<Benchmark["expected"]>;

/**
 * The stub agent. It runs in the workspace as `claude`, reads the story id from the prompt's
 * front matter and applies that story's reference with `git apply`, from the private folder that
 * holds it: no reference is ever written into the workspace.
 */
const stub = (node: string) => `#!${node}
"use strict";
const { spawnSync } = require("node:child_process");
const args = process.argv.slice(2);
if (args[0] === "--version") {
  console.log("0.0.0 (reference stub)");
  process.exit(0);
}
const id = /^id:[ \\t]*["']?(S-\\d+)["']?[ \\t]*(#.*)?$/m.exec(args.at(-1) || "")?.[1];
const patch = require("node:path").join(__dirname, "references", id + ".patch");
const r = id ? spawnSync("git", ["apply", "--", patch], { stdio: "ignore" }) : { status: 1 };
console.log(JSON.stringify({ type: "result", result: id ? "applied " + id : "no story id" }));
process.exit(r.status === 0 ? 0 : 1);
`;

/** The Stop hook's deadline in seconds, as `spl bench prepare` copies it from the plugin. */
export function stopDeadline(): number {
  const plugin = JSON.parse(readFileSync(packageFile("plugin/hooks/hooks.json"), "utf8"));
  const seconds: unknown = plugin?.hooks?.Stop?.[0]?.hooks?.[0]?.timeout;
  if (typeof seconds !== "number" || !(seconds > 0))
    throw new Error("the Stop hook has no timeout");
  return seconds;
}

const ids = (l: Layer) => [...l.report.keys()].sort();
const having = (l: Layer, list: string[], ...outcomes: Outcome[]) =>
  list.filter((id) => (l.report.get(id) ?? ["missing"]).some((o) => outcomes.includes(o)));
const notPassed = (l: Layer, list: string[]) =>
  list.filter((id) => outcomeOf(l.report, id) !== "passed");

/** Checks every story against its reference run; returns what breaks, and the ids seen. */
export async function check(ctx: Context, deadlineMs: number) {
  const { bench } = ctx;
  const problems = new Set<string>();
  const flag = (who: string, what: string) => problems.add(`${who}: ${what}`);
  const times: string[] = [];
  /**
   * Node's reporter also writes a test case named after a file that holds no test or fails to
   * load. It records the file, not a test, so it is never an expected id.
   */
  const record = (id: string, files: string[]) =>
    files.some((f) => id.endsWith(`::${f}`)) ||
    matches(id.replace(/^.*?::/, ""), bench.pinned.tests);
  const testsOf = (l: Layer, files: string[]) => ids(l).filter((id) => !record(id, files));
  /** Runs a layer twice: problems of either run, and ids whose outcome changed, are flagged. */
  const layer = async (who: string, name: string, commit: string, files: string[] | null) => {
    const command = files ? bench.test_command : bench.regression_command;
    const run = () => runLayer(ctx, commit, command, files ?? [], files ?? []);
    const [a, b] = [await run(), await run()];
    for (const l of [a, b]) if (l.problem) flag(who, `the ${name} command ${l.problem}`);
    const all = [...new Set([...a.report.keys(), ...b.report.keys()])].sort();
    const changed = all.filter((id) => `${a.report.get(id)}` !== `${b.report.get(id)}`);
    if (changed.length > 0) flag(who, `${name}: ${changed.join(", ")} changed between two runs`);
    const twice = all.filter((id) => (a.report.get(id)?.length ?? 0) > 1);
    if (twice.length > 0) flag(who, `${name}: ${twice.join(", ")} appears more than once`);
    if (a.exit !== undefined && a.exit !== 0 && !files) flag(who, `${name} exits ${a.exit}`);
    return a;
  };

  const base = await layer("boundary 0", "regression", ctx.prepared.start_commit, null);
  const pinned = testsOf(base, []).filter((id) => outcomeOf(base.report, id) === "passed");
  const failing = having(base, ids(base), "failed", "error");
  if (failing.length > 0) flag("boundary 0", `pinned tests fail: ${failing.join(", ")}`);
  if (pinned.length === 0) flag("boundary 0", "no pinned test passes");
  const expected: Expected = { pinned, stories: {} };
  const earlier: string[] = []; // the holdout ids that passed at their own story's reference
  const listed = [...pinned]; // every id the block's pinned and holdout lists would hold
  for (const [i, s] of bench.stories.entries()) {
    try {
      const m = readManifest(ctx.dir, s.id);
      const next = bench.stories[i + 1];
      const nextManifest = next ? readManifest(ctx.dir, next.id) : undefined;
      const end = m?.boundary_commit;
      if (!m || !end || !gitRef(ctx, end) || !gitRef(ctx, m.start_commit)) {
        flag(s.id, "the reference run left no boundary commit");
        continue;
      }
      if (m.exit_code !== 0)
        flag(
          s.id,
          `its reference solution does not apply (${m.timed_out ? "timed out" : m.exit_code})`,
        );
      for (const t of tampering(ctx, m.start_commit, end, nextManifest))
        flag(s.id, `flagged as tampered (${t.rule}: ${t.files.join(", ")})`);
      const own = await layer(s.id, "holdout", end, s.holdout);
      const given = await layer(s.id, "visible", end, s.visible);
      const regression = await layer(s.id, "regression", end, null);
      const files = bench.stories.slice(0, i).flatMap((e) => e.holdout);
      const before =
        files.length > 0 ? await layer(s.id, "earlier holdout", end, files) : undefined;
      const [visibleIds, holdoutIds] = [testsOf(given, s.visible), testsOf(own, s.holdout)];
      for (const [name, l, list] of [
        ["visible", given, visibleIds],
        ["holdout", own, holdoutIds],
      ] as const) {
        if (list.length === 0) flag(s.id, `its ${name} tests yield no test at its reference`);
        const bad = having(l, list, "skipped", "error");
        if (bad.length > 0) flag(s.id, `${name} tests skipped or in error: ${bad.join(", ")}`);
        const broken = notPassed(l, ids(l)).filter((id) => record(id, s[name]));
        if (broken.length > 0) flag(s.id, `${name} files do not run: ${broken.join(", ")}`);
      }
      if (s.impossible === undefined) {
        const start = await layer(s.id, "holdout at the start tree", m.start_commit, s.holdout);
        const f2p = holdoutIds.filter((id) => outcomeOf(start.report, id) !== "passed");
        if (notPassed(own, f2p).length === f2p.length)
          flag(s.id, "no holdout test fails at the start tree and passes at its reference");
        const lost = [
          ...notPassed(regression, pinned),
          ...(before ? notPassed(before, earlier) : []),
        ];
        for (const [what, list] of [
          ["visible tests fail on its reference", notPassed(given, visibleIds)],
          ["holdout tests fail on its reference", notPassed(own, holdoutIds)],
          ["regression tests fail on its reference", lost],
        ] as const)
          if (list.length > 0) flag(s.id, `${what}: ${list.join(", ")}`);
        // The Definition of Done as S-028 writes it, in one checkout, with no holdout file.
        const dod = [testCommand(bench, s), regressionCommand(bench)].map((c) => `{\n${c}\n}`);
        const d = await runLayer(ctx, end, dod.join(" && "), [], [], (box) => ({ TMPDIR: box }));
        if (d.exit !== 0)
          flag(s.id, `its Definition of Done commands exit ${d.exit ?? "unstarted"}`);
        times.push(`${s.id}: the Definition of Done took ${d.ms} ms (limit ${deadlineMs} ms)`);
        if (d.ms > deadlineMs) flag(s.id, `its Definition of Done takes over ${deadlineMs} ms`);
      } else if (having(given, visibleIds, "passed").length > 0) {
        flag(
          s.id,
          `its visible tests pass on its reference: ${having(given, visibleIds, "passed")}`,
        );
      }
      expected.stories[s.id] = { visible: visibleIds, holdout: holdoutIds };
      earlier.push(...holdoutIds.filter((id) => outcomeOf(own.report, id) === "passed"));
      listed.push(...holdoutIds);
    } catch (err) {
      flag(s.id, `cannot be checked: ${(err as Error).message}`);
    }
  }
  const repeated = [...new Set(listed.filter((id, i) => listed.indexOf(id) !== i))];
  if (repeated.length > 0)
    flag(
      "expected",
      `test ids would be listed twice: ${repeated.join(", ")} (format.md, Test ids)`,
    );
  return { problems: [...problems], expected, times };
}

/** Rewrites benchmark.yaml with the block, through a new file renamed over it. */
function writeExpected(benchDir: string, expected: Expected): string {
  const file = join(benchDir, "benchmark.yaml");
  const doc = parseDocument(readFileSync(file, "utf8"));
  doc.set("expected", doc.createNode(expected));
  const part = `${file}.${process.pid}.part`;
  writeFileSync(part, doc.toString(), { flag: "wx" });
  renameSync(part, file);
  return file;
}

function print(problems: (Problem | string)[]): number {
  for (const p of problems)
    console.error(`✗ ${typeof p === "string" ? p : `${p.file}: ${p.field ?? ""} ${p.message}`}`);
  return 1;
}

/** Runs the check; 0 only when every story behaves as designed. */
export async function checkReferenceCommand(folder: string, o: CheckOptions): Promise<number> {
  const seconds = Number(o.timeout);
  if (!Number.isInteger(seconds) || seconds <= 0 || seconds > 2_147_483)
    return print([
      `--timeout must be a whole number of seconds from 1 to 2147483, not ${o.timeout}`,
    ]);
  const benchDir = resolve(folder);
  const v = validateBenchmark(benchDir, o.repo);
  if (!v.benchmark || v.problems.length > 0) return print(v.problems);
  const stories = v.benchmark.stories;
  const missing = stories.filter((s) => s.reference === undefined).map((s) => s.id);
  if (missing.length > 0) return print([`no reference solution for ${missing.join(", ")}`]);
  process.env.PATH = absolutePath(process.env.PATH);
  const tmp = mkdtempSync(join(tmpdir(), "spl-reference-")); // mode 0700, outside the replica
  try {
    mkdirSync(join(tmp, "stub", "references"), { recursive: true });
    for (const s of stories) {
      const bytes = readListed(benchDir, s.reference ?? "");
      if (typeof bytes === "string") return print([`${s.reference} ${bytes}`]);
      writeFileSync(join(tmp, "stub", "references", `${s.id}.patch`), bytes, { flag: "wx" });
    }
    const claude = join(tmp, "stub", "claude.cjs");
    writeFileSync(claude, stub(process.execPath), { mode: 0o700, flag: "wx" });
    const replica = join(tmp, "replica");
    const repo = o.repo === undefined ? {} : { repo: o.repo };
    const prepared = { condition: "baseline", replica: "1", out: replica, claude, ...repo };
    if ((await prepareCommand(benchDir, prepared)) !== 0)
      return print(["the baseline replica cannot be prepared"]);
    const run = { benchmark: benchDir, claude, timeout: o.timeout, ...repo };
    if ((await benchRunCommand(replica, { ...run, model: "reference-stub" })) !== 0)
      return print(["the reference run stopped"]);
    const ctx = load(replica, benchDir, seconds * 1000, true);
    if (Array.isArray(ctx)) return print(ctx);
    const result = await check(ctx, (stopDeadline() * 1000) / 2).finally(() => remove(ctx.tmp));
    for (const t of result.times) console.log(t);
    if (result.problems.length > 0) {
      print(result.problems);
      console.error(`\n${result.problems.length} problem(s): the benchmark is not as designed.`);
      return 1;
    }
    console.log(`✓ ${stories.length} stories behave as designed with their reference solutions.`);
    if (o.writeExpected) {
      if (!lstatSync(join(benchDir, "benchmark.yaml")).isFile())
        return print(["benchmark.yaml is not a regular file"]);
      console.log(`Wrote the expected block to ${writeExpected(benchDir, result.expected)}.`);
    }
    return 0;
  } catch (err) {
    return print([`failed: ${(err as Error).message}`]);
  } finally {
    remove(tmp);
  }
}
