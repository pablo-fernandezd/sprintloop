// Acceptance tests for S-050 AC2: in `spl bench run` with review rounds, each Definition of Done
// command of a review round is cut at the smaller of the story's `--timeout` and the writer's own
// Definition of Done limit (the Stop hook's timeout in the replica's writer settings), and
// docs/bench/run.md states the longest a story can take with `--review-rounds N`.
// No test calls a model or needs Docker: a stub `claude` runs scripted shell steps, as S-031's
// tests do. The writer's stub leaves code that keeps every test process alive, so each
// Definition of Done command runs until it is killed; the code logs when each test file loads.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, describe, expect, it } from "vitest";

const BENCH = resolve("tests/fixtures/locked/S-028/sprint");
const CLI = resolve("dist/cli.js");
const GIT_ENV = { GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null" };
const LONG = 240_000;
const NODE = process.execPath;

const scratch = realpathSync(mkdtempSync(join(tmpdir(), "s050-dod-")));
afterAll(() => {
  spawnSync("chmod", ["-R", "u+rwX", scratch]);
  rmSync(scratch, { recursive: true, force: true });
});
const TMP = join(scratch, "tmp");
const HOME = join(scratch, "home");
for (const d of [TMP, HOME]) mkdirSync(d);

let stubs = 0;
/**
 * A stub claude. The writer's first start of S-001 makes `src/abacus.js` log each load (with the
 * time and the test file) to `loads`, then keep its process alive; every other start prints a
 * result. Each start is logged with its time.
 */
function stub(loads: string, hangs = true) {
  const bin = join(scratch, "stubs", String(stubs++));
  mkdirSync(bin, { recursive: true });
  const log = join(bin, "starts.jsonl");
  const hang = [
    `import { appendFileSync } from "node:fs";`,
    `appendFileSync(${JSON.stringify(loads)}, JSON.stringify({ t: Date.now(), file: process.argv[1] }) + "\\n");`,
    "setTimeout(() => {}, 150_000); // long enough to be killed, and never left running past it",
    "export const minus = (a, b) => a - b;",
    "export const plus = (a, b) => a + b;",
    "export const over = (a, b) => a / b;",
    "export const times = (a, b) => a * b;",
    "",
  ].join("\n");
  writeFileSync(
    join(bin, "claude"),
    `#!${NODE}
import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
const LOG = ${JSON.stringify(log)};
const argv = process.argv.slice(2);
if (argv[0] === "--version") {
  console.log("9.9.9 (Claude Code)");
  process.exit(0);
}
const story = /^id: (S-\\d+)/m.exec(argv.at(-1) ?? "")?.[1] ?? "none";
const before = existsSync(LOG) ? readFileSync(LOG, "utf8").split("\\n").filter(Boolean) : [];
const n = before.map((l) => JSON.parse(l)).filter((e) => e.story === story).length;
appendFileSync(LOG, JSON.stringify({ story, n, t: Date.now(), argv }) + "\\n");
if (${hangs} && story === "S-001" && n === 0) writeFileSync("src/abacus.js", ${JSON.stringify(hang)});
const text = argv.includes("--agent") ? "Verdict: no blockers" : "done";
console.log(JSON.stringify({ type: "result", subtype: "success", is_error: false, result: text }));
`,
  );
  chmodSync(join(bin, "claude"), 0o755);
  return { log, path: join(bin, "claude") };
}
const VERSION_ONLY = (() => {
  const bin = join(scratch, "version-only");
  mkdirSync(bin);
  writeFileSync(join(bin, "claude"), `#!${NODE}\nconsole.log("9.9.9 (Claude Code)");\n`);
  chmodSync(join(bin, "claude"), 0o755);
  return join(bin, "claude");
})();

interface Start {
  story: string;
  n: number;
  t: number;
  argv: string[];
}
const lines = <T>(file: string): T[] =>
  existsSync(file)
    ? readFileSync(file, "utf8")
        .split("\n")
        .filter((l) => l !== "")
        .map((l) => JSON.parse(l) as T)
    : [];

function spl(args: string[]): { code: number | null; out: string } {
  const env: Record<string, string | undefined> = {
    ...process.env,
    ...GIT_ENV,
    HOME,
    TMPDIR: TMP,
    SPL_BENCH_MODEL: "model-a",
  };
  for (const [k, v] of Object.entries(env)) if (v === undefined) delete env[k];
  const r = spawnSync(process.execPath, [CLI, ...args], {
    encoding: "utf8",
    env: env as NodeJS.ProcessEnv,
    timeout: LONG,
    maxBuffer: 1 << 26,
  });
  return { code: r.status, out: `${r.stdout ?? ""}${r.stderr ?? ""}` };
}

let outs = 0;
function prepare(condition: string, rounds: string): string {
  const dir = join(scratch, `${condition}-${outs++}`);
  const p = spl([
    ...["bench", "prepare", BENCH, "--condition", condition, "--replica", "1"],
    ...["--out", dir, "--claude", VERSION_ONLY, "--review-rounds", rounds],
  ]);
  expect(p.code, p.out).toBe(0);
  return dir;
}

/**
 * Sets the writer's Stop hook timeout in the replica's governance to `timeout` (or removes it
 * when undefined), and records the new hash in prepare.json, as a replica prepared with it has.
 */
function setStopTimeout(dir: string, timeout: unknown) {
  const rel = join("writer", "settings.json");
  const file = join(dir, "governance", rel);
  const settings = JSON.parse(readFileSync(file, "utf8"));
  const hook = settings.hooks.Stop[0].hooks[0];
  expect(hook.timeout).toBeGreaterThan(0); // prepare copied the plugin's
  if (timeout === undefined) delete hook.timeout;
  else hook.timeout = timeout;
  const text = `${JSON.stringify(settings, null, 2)}\n`;
  chmodSync(file, 0o644); // prepare leaves the governance read-only (0444), as a non-root user finds
  writeFileSync(file, text);
  chmodSync(file, 0o444);
  const prep = JSON.parse(readFileSync(join(dir, "prepare.json"), "utf8"));
  expect(Object.keys(prep.hashes.governance)).toContain(rel);
  prep.hashes.governance[rel] = createHash("sha256").update(text).digest("hex");
  writeFileSync(join(dir, "prepare.json"), `${JSON.stringify(prep, null, 2)}\n`);
}

// biome-ignore lint/suspicious/noExplicitAny: a manifest is read as untyped JSON in these tests.
const manifest = (dir: string, story: string): any =>
  JSON.parse(readFileSync(join(dir, "runs", story, "manifest.json"), "utf8"));

/**
 * Runs the replica and returns how long S-001's first Definition of Done command ran before the
 * second started (from the logged loads), and the review prompt.
 */
function runAndTime(dir: string, timeout: string) {
  const loads = join(scratch, `loads-${outs++}.jsonl`);
  const s = stub(loads);
  const t0 = Date.now();
  const r = spl([
    "bench",
    "run",
    dir,
    "--benchmark",
    BENCH,
    "--claude",
    s.path,
    "--timeout",
    timeout,
  ]);
  const total = Date.now() - t0;
  expect(r.code, r.out).toBe(0);
  const all = lines<{ t: number; file: string }>(loads);
  const first = all.filter((l) => l.file.includes("/given/S-001/"));
  const second = all.filter((l) => l.file.includes("/test/"));
  expect(first, JSON.stringify(all)).toHaveLength(1);
  expect(second.length, JSON.stringify(all)).toBeGreaterThan(0);
  const firstMs = Math.min(...second.map((l) => l.t)) - (first[0] as { t: number }).t;
  const starts = lines<Start>(s.log).filter((x) => x.story === "S-001");
  const reviewer = starts.find((x) => x.argv.includes("--agent"));
  expect(reviewer).toBeDefined();
  const writer = starts.find((x) => x.n === 0) as Start;
  const dodMs = (reviewer as Start).t - writer.t; // both commands, plus the copy and the diff
  return { firstMs, dodMs, total, prompt: (reviewer as Start).argv.at(-1) as string };
}

function expectKilled(dir: string, prompt: string) {
  const dod = manifest(dir, "S-001").review.rounds[0].definition_of_done;
  expect(dod).toHaveLength(2);
  for (const d of dod) expect(d.exit_code).toBeNull();
  expect(prompt.match(/^\(killed at the time limit\)$/gm)).toHaveLength(2);
}

describe("S-050 AC2: a review round's Definition of Done command has the writer's limit", () => {
  it(
    "cuts each command at the Stop hook's timeout when it is smaller than --timeout",
    () => {
      const dir = prepare("full", "1");
      setStopTimeout(dir, 3);
      const t = runAndTime(dir, "30");
      expectKilled(dir, t.prompt);
      expect(t.firstMs).toBeGreaterThanOrEqual(2_500);
      expect(t.firstMs).toBeLessThan(15_000); // never --timeout's 30 s
      expect(t.dodMs).toBeGreaterThanOrEqual(5_500);
      expect(t.dodMs).toBeLessThan(40_000);
    },
    LONG,
  );

  it(
    "cuts each command at --timeout when it is smaller than the Stop hook's timeout",
    () => {
      const dir = prepare("no-locked-tests", "1");
      setStopTimeout(dir, 120);
      const t = runAndTime(dir, "4");
      expectKilled(dir, t.prompt);
      expect(t.firstMs).toBeGreaterThanOrEqual(3_500);
      expect(t.firstMs).toBeLessThan(15_000);
      expect(t.dodMs).toBeGreaterThanOrEqual(7_500);
      expect(t.dodMs).toBeLessThan(40_000);
    },
    LONG,
  );

  it(
    "reads the limit from the replica's own settings: a second value gives a second cut",
    () => {
      const dir = prepare("full", "1");
      setStopTimeout(dir, 6);
      const t = runAndTime(dir, "30");
      expectKilled(dir, t.prompt);
      expect(t.firstMs).toBeGreaterThanOrEqual(5_500);
      expect(t.firstMs).toBeLessThan(18_000);
    },
    LONG,
  );

  for (const [what, value] of [
    ["no", undefined],
    ["a zero", 0],
    ["a text", "3"],
  ] as const)
    it(
      `refuses to start, before any story, when the writer's Stop hook has ${what} timeout`,
      () => {
        const dir = prepare("full", "1");
        setStopTimeout(dir, value);
        const s = stub(join(scratch, `unused-${outs++}.jsonl`), false);
        const r = spl(["bench", "run", dir, "--benchmark", BENCH, "--claude", s.path]);
        expect(r.code, r.out).toBe(1);
        expect(r.out).toMatch(/Stop hook/);
        expect(lines<Start>(s.log)).toEqual([]);
        expect(existsSync(join(dir, "runs"))).toBe(false);
      },
      LONG,
    );

  it(
    "does not read the Stop hook where review rounds run no Definition of Done (no-gates)",
    () => {
      const dir = prepare("no-gates", "1");
      const s = stub(join(scratch, `unused-${outs++}.jsonl`));
      const r = spl([
        "bench",
        "run",
        dir,
        "--benchmark",
        BENCH,
        "--claude",
        s.path,
        "--timeout",
        "60",
      ]);
      expect(r.code, r.out).toBe(0);
      expect(manifest(dir, "S-001").review.rounds[0].definition_of_done).toBeNull();
    },
    LONG,
  );
});

describe("S-050 AC2: run.md states the longest a story can take", () => {
  const doc = readFileSync("docs/bench/run.md", "utf8");
  const review = doc.slice(
    doc.indexOf("## Review rounds"),
    doc.indexOf("## The Stop hook's check"),
  );

  it("bounds a review round's Definition of Done commands by the smaller of the two limits", () => {
    expect(review).toMatch(/smaller of/);
    expect(review).toMatch(/`--timeout`/);
    expect(review).toMatch(/Stop hook's `timeout`/);
    expect(review).not.toMatch(
      /on the host, in the workspace, in their own process group, with the same time limit\./,
    );
  });

  it("gives the longest story time with --review-rounds N as a sum of the limits", () => {
    expect(review).toMatch(/--review-rounds N/);
    // T = --timeout, D = the smaller of T and the Stop hook's timeout: the writer's run, then
    // N rounds of two Definition of Done commands and a review, and N - 1 reworks.
    expect(review).toContain("T + N × (2 × D + T) + (N − 1) × T");
  });
});
