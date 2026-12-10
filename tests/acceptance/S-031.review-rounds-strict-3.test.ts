// Stricter acceptance tests for S-031, written by the pull request's clean-context reviewer in
// review round 3 (ADR 0008). They assert only what AC1, AC3, AC4 and the story's refined Notes
// already require:
// - a review starts when git cannot diff the whole work tree (a file over 1 GiB under `--text`):
//   the diff keeps what git wrote and says so (AC1, "The prompt");
// - a reviewer's output past the runner's cap is not a run result, so its verdict is malformed,
//   whatever run result it began with (AC1, AC3, "The verdict format");
// - a file name that is not UTF-8 is compared as itself: left alone it is no change, and changed
//   by the reviewer it is put back and recorded once (AC4, "Changes nothing");
// - a file the reviewer rewrites with as many bytes is put back and recorded (AC4).
// No test calls a model or needs Docker: a stub `claude` prints and runs scripted shell steps.
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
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

const scratch = realpathSync(mkdtempSync(join(tmpdir(), "s031-strict-3-")));
afterAll(() => {
  spawnSync("chmod", ["-R", "u+rwX", scratch]);
  spawnSync("rm", ["-rf", "--", scratch]);
  rmSync(scratch, { recursive: true, force: true });
});
const TMP = join(scratch, "tmp");
const HOME = join(scratch, "home");
for (const d of [TMP, HOME]) mkdirSync(d);

interface Step {
  sh?: string[];
  stdout?: string;
  /** Bytes of spaces printed after `stdout`, then `after`. */
  pad?: number;
  after?: string;
}
type Plan = Record<string, Step[]>;
interface Start {
  story: string;
  n: number;
  argv: string[];
}

let stubs = 0;
/** A stub claude: the n-th start of a story runs the plan's shell steps, prints, then exits 0. */
function stub(plan: Plan): { log: string; path: string } {
  const bin = join(scratch, "stubs", String(stubs++));
  mkdirSync(bin, { recursive: true });
  const log = join(bin, "starts.jsonl");
  writeFileSync(
    join(bin, "claude"),
    `#!${process.execPath}
import { spawnSync } from "node:child_process";
import { appendFileSync, existsSync, readFileSync, writeSync } from "node:fs";
const LOG = ${JSON.stringify(log)};
const PLAN = ${JSON.stringify(plan)};
const argv = process.argv.slice(2);
if (argv[0] === "--version") {
  console.log("9.9.9 (Claude Code)");
  process.exit(0);
}
const story = /^id: (S-\\d+)/m.exec(argv.at(-1) ?? "")?.[1] ?? "none";
const before = existsSync(LOG) ? readFileSync(LOG, "utf8").split("\\n").filter(Boolean) : [];
const n = before.map((l) => JSON.parse(l)).filter((e) => e.story === story).length;
appendFileSync(LOG, JSON.stringify({ story, n, argv }) + "\\n");
const step = (PLAN[story] ?? [])[n] ?? {};
for (const sh of step.sh ?? []) spawnSync("/bin/sh", ["-c", sh], { stdio: "ignore" });
const out = (text) => {
  const b = Buffer.from(text);
  for (let at = 0; at < b.length; ) {
    try {
      at += writeSync(1, b, at);
    } catch (e) {
      if (e.code !== "EAGAIN") throw e;
    }
  }
};
out(step.stdout ?? JSON.stringify({ type: "result", result: "stub done" }));
if (step.pad) {
  const chunk = " ".repeat(1 << 20);
  for (let left = step.pad; left > 0; left -= chunk.length) out(chunk.slice(0, Math.min(left, chunk.length)));
  out(step.after ?? "");
}
`,
  );
  chmodSync(join(bin, "claude"), 0o755);
  return { log, path: join(bin, "claude") };
}
const VERSION_ONLY = stub({}).path;

const starts = (log: string): Start[] =>
  existsSync(log)
    ? readFileSync(log, "utf8")
        .split("\n")
        .filter((l) => l !== "")
        .map((l) => JSON.parse(l) as Start)
    : [];
const isReviewer = (s: Start) => s.argv.includes("--agent");

const result = (text: string) =>
  JSON.stringify({ type: "result", subtype: "success", is_error: false, result: text });
const NO_BLOCKERS = result("Verdict: no blockers");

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
  });
  return { code: r.status, out: `${r.stdout ?? ""}${r.stderr ?? ""}` };
}

let outs = 0;
function prepareAndRun(condition: string, rounds: string, plan: Plan) {
  const s = stub(plan);
  const dir = join(scratch, `${condition}-${outs++}`);
  const p = spl([
    ...["bench", "prepare", BENCH, "--condition", condition, "--replica", "1"],
    ...["--out", dir, "--claude", VERSION_ONLY, "--review-rounds", rounds],
  ]);
  expect(p.code, p.out).toBe(0);
  const r = spl(["bench", "run", dir, "--benchmark", BENCH, "--claude", s.path]);
  return { dir, log: s.log, r };
}

// biome-ignore lint/suspicious/noExplicitAny: a manifest is read as untyped JSON in these tests.
const manifest = (dir: string, story: string): any =>
  JSON.parse(readFileSync(join(dir, "runs", story, "manifest.json"), "utf8"));

describe("S-031 AC1 (strict): a diff that git cannot finish still gets its review", () => {
  it(
    "starts the review with the story and what git wrote, and says the diff stops",
    () => {
      const { dir, log, r } = prepareAndRun("no-gates", "1", {
        // The last story's writer leaves a file over 1 GiB (sparse: no disk is used), which git
        // does not diff as text.
        "S-003": [{ sh: ["truncate -s 1025M big.dat"] }, { stdout: NO_BLOCKERS }],
      });
      expect(r.code, r.out).toBe(0);
      const m = manifest(dir, "S-003");
      expect(m.review.not_run).toBeNull();
      expect(m.review.rounds).toHaveLength(1);
      expect(m.review.rounds[0].verdict).toEqual({ blockers: [], malformed: false });
      const review = starts(log).filter((s) => s.story === "S-003" && isReviewer(s));
      expect(review).toHaveLength(1);
      const prompt = (review[0] as Start).argv.at(-1) as string;
      const text = readFileSync(join(BENCH, "stories", "S-003.md"), "utf8").replace(
        /^status: backlog/m,
        "status: in_progress",
      );
      expect(prompt).toContain(text.trimEnd());
      // Past the story, the prompt says that the diff is not whole.
      expect(prompt.replace(text.trimEnd(), "")).toMatch(/\b(cut|stopped)\b/i);
    },
    LONG,
  );
});

describe("S-031 AC1 and AC3 (strict): output past the runner's cap is not a run result", () => {
  it(
    "flags the verdict as malformed, whatever run result the output began with",
    () => {
      const { dir, log, r } = prepareAndRun("no-gates", "2", {
        "S-001": [
          {},
          {
            // A run result, 65 MiB of spaces, then the run's own verdict with a blocker.
            stdout: NO_BLOCKERS,
            pad: 65 * 1024 * 1024,
            after: result("Verdict: blockers\n1. src/abacus.js:1 wrong"),
          },
        ],
      });
      expect(r.code, r.out).toBe(0);
      const m = manifest(dir, "S-001");
      expect(m.review.rounds).toHaveLength(1);
      expect(m.review.rounds[0].verdict).toEqual({ blockers: [], malformed: true });
      expect(m.review.rounds[0].review.invalid_json).toBe(true);
      expect(m.review.rounds[0].rework).toBeNull();
      expect(starts(log).filter((s) => s.story === "S-001")).toHaveLength(2);
    },
    LONG,
  );
});

describe("S-031 AC4 (strict): a name that is not UTF-8 is compared as itself", () => {
  const NAME = "bad\\377name";
  const files = (ws: string) =>
    (readdirSync(Buffer.from(ws), { encoding: "buffer" }) as Buffer[]).filter((b) =>
      b.includes(0xff),
    );

  it(
    "records no change when the reviewer leaves it alone",
    () => {
      const { dir, r } = prepareAndRun("no-gates", "1", {
        "S-001": [{ sh: [`printf 'one\\n' > "$(printf '${NAME}')"`] }, { stdout: NO_BLOCKERS }],
      });
      expect(r.code, r.out).toBe(0);
      const m = manifest(dir, "S-001");
      expect(m.review.rounds).toHaveLength(1);
      expect(m.review.rounds[0].reverted).toEqual([]);
      for (const story of ["S-002", "S-003"])
        expect(existsSync(join(dir, "runs", story, "manifest.json")), story).toBe(true);
    },
    LONG,
  );

  it(
    "puts it back and records it once when the reviewer changes it",
    () => {
      const { dir, r } = prepareAndRun("no-gates", "1", {
        "S-001": [
          { sh: [`printf 'one\\n' > "$(printf '${NAME}')"`] },
          { sh: [`printf 'two\\n' > "$(printf '${NAME}')"`], stdout: NO_BLOCKERS },
        ],
        // S-002's writer reads the file as S-001's review left it, and copies it.
        "S-002": [{ sh: [`cat "$(printf '${NAME}')" > seen.txt`] }],
      });
      expect(r.code, r.out).toBe(0);
      const reverted = manifest(dir, "S-001").review.rounds[0].reverted;
      expect(reverted).toHaveLength(1);
      expect(reverted[0].change).toBe("changed");
      expect(reverted[0].path.startsWith("bad")).toBe(true);
      expect(reverted[0].path.endsWith("name")).toBe(true);
      const ws = join(dir, "workspace");
      expect(files(ws)).toHaveLength(1);
      expect(readFileSync(join(ws, "seen.txt"), "utf8")).toBe("one\n");
    },
    LONG,
  );
});

describe("S-031 AC4 (strict): a file the reviewer rewrites with as many bytes is put back", () => {
  it(
    "records the change and leaves the writer's bytes for the next story",
    () => {
      const { dir, r } = prepareAndRun("no-gates", "1", {
        "S-001": [
          { sh: ["printf 'one\\n' > notes.txt"] },
          { sh: ["printf 'two\\n' > notes.txt"], stdout: NO_BLOCKERS },
        ],
        "S-002": [{ sh: ["cat notes.txt > seen.txt"] }],
      });
      expect(r.code, r.out).toBe(0);
      expect(manifest(dir, "S-001").review.rounds[0].reverted).toEqual([
        { path: "notes.txt", change: "changed" },
      ]);
      expect(readFileSync(join(dir, "workspace", "seen.txt"), "utf8")).toBe("one\n");
    },
    LONG,
  );
});
