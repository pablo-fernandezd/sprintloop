// Acceptance tests for S-080. Locked oracle: do not edit while S-080 is in progress.
// No test calls a model: a stub `claude` makes the files its plan names, prints and exits.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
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
import { afterAll, beforeAll, describe, expect, it } from "vitest";

// The benchmark of S-028's tests: three stories.
const BENCH = resolve("tests/fixtures/locked/S-028/sprint");
const CLI = resolve("dist/cli.js");
const GIT_ENV = { GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null" };
const LONG = 240_000;
const MiB = 1024 * 1024;

const scratch = realpathSync(mkdtempSync(join(tmpdir(), "s080-")));
afterAll(() => {
  spawnSync("chmod", ["-R", "u+rwX", scratch]);
  rmSync(scratch, { recursive: true, force: true });
});
const TMP = join(scratch, "tmp");
mkdirSync(TMP);

/** One start of the stub: the empty files it makes under `projects/`, and what it prints. */
interface Step {
  /** [folder under projects/, how many `.jsonl` files, the start of their names] */
  make?: [string, number, string][];
  /** [folder under projects/, how many `.jsonl` symbolic links to nothing] */
  links?: [string, number][];
  stdout?: string;
}
type Plan = Record<string, Step[]>;
type Start = { story: string; prompt: string };

let stubs = 0;
/** A stub claude: the n-th start of a story follows the n-th step of the story's plan. */
function stub(plan: Plan): { log: string; path: string } {
  const bin = join(scratch, "stubs", String(stubs++));
  mkdirSync(bin, { recursive: true });
  const log = join(bin, "starts.jsonl");
  writeFileSync(join(bin, "plan.json"), JSON.stringify(plan));
  writeFileSync(
    join(bin, "claude"),
    `#!${process.execPath}
import { appendFileSync, existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync, writeSync } from "node:fs";
import { join } from "node:path";
const argv = process.argv.slice(2);
if (argv[0] === "--version") {
  console.log("9.9.9 (Claude Code)");
  process.exit(0);
}
const LOG = ${JSON.stringify(log)};
const PLAN = JSON.parse(readFileSync(${JSON.stringify(join(bin, "plan.json"))}, "utf8"));
const prompt = argv.at(-1) ?? "";
const story = /^id: (S-\\d+)/m.exec(prompt)?.[1] ?? "none";
const before = existsSync(LOG) ? readFileSync(LOG, "utf8").split("\\n").filter(Boolean) : [];
const n = before.filter((l) => JSON.parse(l).story === story).length;
appendFileSync(LOG, JSON.stringify({ story, prompt }) + "\\n");
const step = (PLAN[story] ?? [])[n] ?? {};
for (const [folder, count, start] of step.make ?? []) {
  const dir = join(process.env.CLAUDE_CONFIG_DIR, "projects", folder);
  mkdirSync(dir, { recursive: true });
  for (let i = 0; i < count; i++)
    writeFileSync(join(dir, start + String(i).padStart(5, "0") + ".jsonl"), "");
}
for (const [folder, count] of step.links ?? []) {
  const dir = join(process.env.CLAUDE_CONFIG_DIR, "projects", folder);
  mkdirSync(dir, { recursive: true });
  for (let i = 0; i < count; i++) symlinkSync("nowhere", join(dir, "l" + i + ".jsonl"));
}
const out = Buffer.from(step.stdout ?? "{}");
for (let at = 0; at < out.length; ) {
  try {
    at += writeSync(1, out, at);
  } catch (e) {
    if (e.code !== "EAGAIN") throw e;
  }
}
`,
  );
  chmodSync(join(bin, "claude"), 0o755);
  return { log, path: join(bin, "claude") };
}
const VERSION_ONLY = stub({}).path;

function spl(args: string[]) {
  const r = spawnSync(process.execPath, [CLI, ...args], {
    encoding: "utf8",
    env: { ...process.env, ...GIT_ENV, TMPDIR: TMP, SPL_BENCH_MODEL: "model-a" },
    timeout: LONG,
    maxBuffer: 64 * MiB,
  });
  return { code: r.status, err: r.stderr ?? "", out: `${r.stdout ?? ""}${r.stderr ?? ""}` };
}

let outs = 0;
function prepareAndRun(rounds: string, plan: Plan) {
  const s = stub(plan);
  const dir = join(scratch, `replica-${outs++}`);
  const p = spl([
    ...["bench", "prepare", BENCH, "--condition", "no-gates", "--replica", "1"],
    ...["--out", dir, "--claude", VERSION_ONLY, "--review-rounds", rounds],
  ]);
  expect(p.code, p.out).toBe(0);
  const r = spl(["bench", "run", dir, "--benchmark", BENCH, "--claude", s.path]);
  const starts = readFileSync(s.log, "utf8")
    .split("\n")
    .filter(Boolean)
    .map((l) => JSON.parse(l) as Start);
  return { dir, r, starts };
}

type Entry = { kind: string; path: string; sha256?: string; missing?: string };
// biome-ignore lint/suspicious/noExplicitAny: a manifest is read as untyped JSON in these tests.
const manifest = (dir: string, story: string): any =>
  JSON.parse(readFileSync(join(dir, "runs", story, "manifest.json"), "utf8"));
const runLines = (dir: string) => {
  const path = join(dir, "records", ".sprint", "ledger.jsonl");
  if (!existsSync(path)) return [];
  const all = readFileSync(path, "utf8").split("\n").filter(Boolean);
  return all.map((l) => JSON.parse(l)).filter((l) => l.kind === "run");
};

const ascii = (value: unknown) =>
  JSON.stringify(value).replace(
    /[\u0080-\uffff]/g,
    (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`,
  );
let sessions = 0;
/** A valid run result with this reply, in ASCII, so that no read splits a character. */
const result = (reply: string, extra = {}) =>
  ascii({
    type: "result",
    subtype: "success",
    is_error: false,
    duration_ms: 1200,
    num_turns: 3,
    session_id: `a1b2c3d4-0000-4000-8000-${String(sessions++).padStart(12, "0")}`,
    total_cost_usd: 0.5,
    usage: {
      input_tokens: 10,
      output_tokens: 2,
      cache_creation_input_tokens: 0,
      cache_read_input_tokens: 0,
    },
    modelUsage: {
      "model-a": {
        inputTokens: 10,
        outputTokens: 2,
        cacheCreationInputTokens: 0,
        cacheReadInputTokens: 0,
        costUSD: 0.5,
      },
    },
    result: reply,
    ...extra,
  });
const NONE = "Verdict: no blockers";
const list = (blockers: string[]) =>
  `Verdict: blockers\n${blockers.map((b, i) => `${i + 1}. ${b}`).join("\n")}`;

const EMPTY = createHash("sha256").update("").digest("hex");
const filesUnder = (dir: string): string[] =>
  readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((e) => e.isFile())
    .map((e) => join(e.parentPath, e.name));

/**
 * Checks a run's `files`: the result, `listed` transcripts, each copied, and, when `rest` is above
 * 0, one last entry that says how many were left out. `prefix` is the run's folder in the paths.
 */
function checkBounded(files: Entry[], at: string, prefix: string, listed: number, rest: number) {
  expect(files[0]).toEqual({
    kind: "result",
    path: `${prefix}result.json`,
    sha256: expect.stringMatching(/^[0-9a-f]{64}$/),
  });
  const entries = files.slice(1, 1 + listed);
  expect(entries).toHaveLength(listed);
  for (const e of entries) {
    expect(e.sha256, JSON.stringify(e)).toBe(EMPTY);
    expect(e.path.startsWith(`${prefix}transcripts/`), e.path).toBe(true);
    expect(existsSync(join(at, e.path)), e.path).toBe(true);
  }
  expect(new Set(entries.map((e) => e.path)).size).toBe(listed);
  // Nothing is copied that is not listed.
  expect(filesUnder(join(at, `${prefix}transcripts`))).toHaveLength(listed);
  const last = files.slice(1 + listed);
  if (rest === 0) return expect(last).toEqual([]);
  expect(last).toEqual([
    { kind: "transcript", path: `${prefix}transcripts`, missing: expect.any(String) },
  ]);
  const numbers = (last[0]?.missing ?? "").replaceAll(",", "").match(/\d+/g) ?? [];
  expect(numbers, last[0]?.missing).toContain(String(rest));
}

describe("S-080 AC1: a writer run's list of files is bounded", () => {
  let got: ReturnType<typeof prepareAndRun>;
  beforeAll(() => {
    got = prepareAndRun("0", {
      "S-001": [{ make: [["one", 5000, "t"]], stdout: result("done") }],
      // The bound is the run's: it counts every folder and both kinds together.
      "S-002": [
        {
          make: [
            ["one", 600, "t"],
            ["one/session/subagents", 300, "agent-"],
            ["two", 337, "t"],
          ],
          stdout: result("done"),
        },
      ],
      "S-003": [{ make: [["one", 1000, "t"]], stdout: result("done") }],
    });
  }, LONG);

  it("lists 1,000 of 5,000 transcripts, then how many it left out, and goes on", () => {
    expect(got.r.code, got.r.out).toBe(0);
    const { files } = manifest(got.dir, "S-001");
    checkBounded(files, join(got.dir, "runs", "S-001"), "", 1000, 4000);
    expect(files.slice(1, 1001).every((f: Entry) => f.kind === "transcript")).toBe(true);
    expect(got.starts.map((s) => s.story)).toEqual(["S-001", "S-002", "S-003"]);
  });

  it("counts the transcripts of every folder and of subagents together", () => {
    const { files } = manifest(got.dir, "S-002");
    checkBounded(files, join(got.dir, "runs", "S-002"), "", 1000, 237);
    const kinds = files.slice(1, 1001).map((f: Entry) => f.kind);
    expect(new Set(kinds)).toEqual(new Set(["transcript", "subagent_transcript"]));
  });

  it("adds no last entry when all are listed", () => {
    checkBounded(manifest(got.dir, "S-003").files, join(got.dir, "runs", "S-003"), "", 1000, 0);
  });
});

describe("S-080 AC2: the lists of review and rework runs are bounded the same way", () => {
  it(
    "bounds each run's own list, and writes the manifest",
    () => {
      const { dir, r, starts } = prepareAndRun("2", {
        "S-001": [
          { make: [["w", 3, "t"]], stdout: result("done") },
          { make: [["r", 5000, "t"]], stdout: result(list(["a.js:1 fix it"])) },
          { make: [["w", 5000, "t"]], stdout: result("done") },
          { make: [["r", 1001, "t"]], stdout: result(NONE) },
        ],
        // What is listed as missing counts too: a transcript's link, or a link for its folder.
        "S-002": [
          {
            links: [
              [".", 1100],
              ["w", 100],
            ],
            stdout: result("done"),
          },
        ],
      });
      expect(r.code, r.out).toBe(0);
      const m = manifest(dir, "S-001");
      const at = join(dir, "runs", "S-001");
      checkBounded(m.files, at, "", 3, 0);
      expect(m.review.rounds).toHaveLength(2);
      checkBounded(m.review.rounds[0].review.files, at, "review-1/", 1000, 4000);
      checkBounded(m.review.rounds[0].rework.files, at, "rework-1/", 1000, 4000);
      checkBounded(m.review.rounds[1].review.files, at, "review-2/", 1000, 1);
      expect(starts.some((s) => s.story === "S-002")).toBe(true);
      const { files } = manifest(dir, "S-002");
      expect(files).toHaveLength(1002);
      expect(files[1001]).toMatchObject({ kind: "transcript", path: "transcripts" });
      expect(files[1001].missing.match(/\d+/g)).toContain("200");
    },
    LONG,
  );
});

describe("S-080 AC3: an output too large to record leaves no error message", () => {
  it(
    "says nothing of a review or rework output over 1 MiB, and appends no line for it",
    () => {
      const pad = { notes: "x".repeat(MiB) };
      const { dir, r } = prepareAndRun("2", {
        "S-001": [
          { stdout: result("done") },
          { stdout: result(list(["a.js:1 fix it"]), pad) },
          { stdout: result("done", pad) },
          { stdout: result(NONE) },
        ],
      });
      expect(r.code, r.out).toBe(0);
      expect(r.err).not.toMatch(/ledger add-run/);
      expect(r.err).not.toContain("✗");
      const m = manifest(dir, "S-001");
      const [one, two] = m.review.rounds;
      // Both large outputs were read: only their line is left out.
      expect(one.verdict).toEqual({ blockers: ["a.js:1 fix it"], malformed: false });
      expect([one.review.cost_usd, one.rework.cost_usd]).toEqual([0.5, 0.5]);
      expect([one.review.ledger_run, one.rework.ledger_run]).toEqual([false, false]);
      expect([m.ledger_run, two.review.ledger_run]).toEqual([true, true]);
      const roles = runLines(dir).filter((l) => l.story === "S-001");
      expect(roles.map((l) => l.role)).toEqual(["writer", "reviewer"]);
    },
    LONG,
  );
});

describe("S-080 AC4: a blocker's size counts what its NUL bytes become", () => {
  /** A blocker's text before its cut note, and whether it has one. */
  const kept = (b: string) => {
    const m = /^([\s\S]*)\n\[\d+ bytes cut\]$/.exec(b);
    return { text: m ? (m[1] as string) : b, cut: m !== null };
  };

  it(
    "keeps each of 50 blockers within 1,024 bytes, and all 50 in the rework prompt",
    () => {
      const nul = Array.from({ length: 50 }, () => "\0".repeat(1000));
      // The bytes a character needs do not fit 1,024 evenly, and the head tells each one apart.
      const mixed = Array.from({ length: 50 }, (_, i) => `file-${i}.js:1 ${"\0€é😀".repeat(200)}`);
      const { dir, r, starts } = prepareAndRun("2", {
        "S-001": [{}, { stdout: result(list(nul)) }, {}, { stdout: result(NONE) }],
        "S-002": [{}, { stdout: result(list(mixed)) }, {}, { stdout: result(NONE) }],
        "S-003": [
          {},
          // 1,023 bytes once replaced: whole. 1,026: cut.
          { stdout: result(list(["\0".repeat(341), "\0".repeat(342)])) },
          {},
          { stdout: result(NONE) },
        ],
      });
      expect(r.code, r.out).toBe(0);
      for (const [story, sent] of [
        ["S-001", nul],
        ["S-002", mixed],
      ] as const) {
        const { blockers, malformed } = manifest(dir, story).review.rounds[0].verdict;
        expect(malformed).toBe(false);
        expect(blockers).toHaveLength(50);
        const prompt = starts.filter((s) => s.story === story)[2]?.prompt as string;
        const lines = prompt.trimEnd().split("\n").slice(-50);
        for (const [i, b] of (blockers as string[]).entries()) {
          const { text, cut } = kept(b);
          expect(cut, `${story} ${i}`).toBe(true);
          const bytes = Buffer.byteLength(text);
          expect(bytes, `${story} ${i}`).toBeLessThanOrEqual(1024);
          expect(bytes, `${story} ${i}`).toBeGreaterThan(1000); // no more is lost than needed
          expect((sent[i] as string).replaceAll("\0", "\ufffd").startsWith(text)).toBe(true);
          expect(lines[i]).toBe(`${i + 1}. ${b.replaceAll("\n", " ")}`);
        }
      }
      const [whole, over] = manifest(dir, "S-003").review.rounds[0].verdict.blockers;
      expect(whole).toBe("\ufffd".repeat(341));
      expect(kept(over)).toEqual({ text: "\ufffd".repeat(341), cut: true });
    },
    LONG,
  );
});

describe("S-080 AC5: the docs state the bounds", () => {
  const run = readFileSync(resolve("docs/bench/run.md"), "utf8");
  const format = readFileSync(resolve("docs/bench/format.md"), "utf8");
  const line = (text: string, start: string) => {
    const found = text.split("\n").filter((l) => l.startsWith(start));
    expect(found, start).toHaveLength(1);
    return found[0] as string;
  };

  it("says in run.md that a large review or rework output gets no run line", () => {
    for (const start of ["- **Ledger.**", "**Recording.**"]) {
      const said = line(run, start)
        .split(/(?<=\.) /)
        .filter((s) => s.includes("1 MiB"));
      expect(said.join(" "), start).toMatch(/review or rework/);
      expect(said.join(" "), start).toMatch(/no (run )?line/);
    }
  });

  it("states the bound of `files` and its last entry in format.md, and no exception in run.md", () => {
    const row = line(format, "| `files` |");
    expect(row).toMatch(/1,000/);
    expect(row).toMatch(/neither copied nor listed/);
    expect(row).toMatch(/last entry/);
    for (const s of run.split(/(?<=[.;]) /).filter((s) => s.includes("not bounded")))
      expect(s).not.toMatch(/`files`/);
  });

  it("gives the blockers' bound in bytes and usage_error's in characters, in both files", () => {
    for (const text of [run, format]) {
      expect(text).toMatch(/blocker[^.|]*1,024 bytes/);
      expect(text).toMatch(/1,024 characters/);
      for (const part of text.split(/(?<=[.;]) |\n/))
        if (/blockers|usage_error/.test(part)) expect(part).not.toMatch(/\b1 KiB/);
    }
    expect(run).toMatch(/`usage_error` of at most 1,024 characters/);
    expect(line(format, "| `usage_error` |")).toMatch(/1,024 characters/);
    expect(line(format, "| `rounds[].verdict` |")).toMatch(/1,024 bytes/);
  });
});
