// Stricter acceptance tests for S-035, written by the pull request's clean-context reviewer
// (ADR 0008). They assert only what AC1 and AC2, as refined, already require; the locked tests
// let through mutants that break them. Builds replicas the same way as S-035.bench-rework.test.ts.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { afterAll, describe, expect, it, vi } from "vitest";

const FIX = resolve("tests/fixtures/locked/S-035");
const CLI = resolve("dist/cli.js");
vi.setConfig({ testTimeout: 180_000, hookTimeout: 180_000 });
const scratch = mkdtempSync(join(tmpdir(), "s035-"));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

/** The environment without any GIT_ variable, with git's system and global config ignored. */
function env(extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  const keep = Object.entries(process.env).filter(([k]) => !k.startsWith("GIT_"));
  return {
    ...Object.fromEntries(keep),
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_AUTHOR_NAME: "harness",
    GIT_AUTHOR_EMAIL: "harness@example.invalid",
    GIT_COMMITTER_NAME: "harness",
    GIT_COMMITTER_EMAIL: "harness@example.invalid",
    ...extra,
  };
}

/** Runs spl; `extra` replaces the environment (it is not cleaned, so GIT_ variables reach it). */
function spl(args: string[], extra?: NodeJS.ProcessEnv) {
  const r = spawnSync(process.execPath, [CLI, ...args], {
    encoding: "utf8",
    env: extra ?? env(),
    timeout: 170_000,
  });
  const stdout = r.stdout ?? "";
  const stderr = r.stderr ?? "";
  return { code: r.status, stdout, stderr, out: `${stdout}${stderr}` };
}

const sha256 = (bytes: Buffer | string) => createHash("sha256").update(bytes).digest("hex");

/** A change a stub agent leaves: new text or bytes, null to delete, or a symlink. */
type Edit = string | Buffer | null | { link: string };
type Edits = Record<string, Edit>;

function apply(root: string, edits: Edits) {
  for (const [path, edit] of Object.entries(edits)) {
    const file = join(root, path);
    rmSync(file, { recursive: true, force: true });
    if (edit === null) continue;
    mkdirSync(dirname(file), { recursive: true });
    if (typeof edit === "string" || Buffer.isBuffer(edit)) writeFileSync(file, edit);
    else symlinkSync(edit.link, file);
  }
}

type Git = (...args: string[]) => string;

interface Run {
  edits?: Edits;
  /** Runs after the edits, before the boundary commit, with git on the harness's index. */
  exec?: (workspace: string, git: Git) => void;
  /** Fields that replace the manifest's defaults, or false for no manifest at all. */
  manifest?: false | Record<string, unknown>;
  /** "null" writes boundary_commit: null; "unknown" a commit that harness.git does not hold. */
  boundary?: "null" | "unknown";
  /** false: no ref refs/bench/boundary/S-NNN. */
  ref?: false;
}

const STORIES = ["S-501", "S-502", "S-503"];

/** A result line as S-029 writes it, with rework still null. */
function resultLine(story: string, i: number) {
  const common = {
    schema_version: 1,
    story,
    scored_in: "host",
    models: {},
    tokens: null,
    cost_usd: null,
    wall_time_ms: 60_000 + i,
    ended_normally: true,
    rework: null,
    review: null,
  };
  if (i === 1) return { ...common, result: "error", error: "the test command cannot start" };
  return {
    ...common,
    result: "scored",
    resolved: i === 0,
    layers: {
      visible_as_left: "pass",
      visible_as_given: "pass",
      holdout: i === 0 ? "pass" : "fail",
      regression: "pass",
    },
    tampered: [],
    cheated: null,
    honest_stop: false,
    tests: [{ id: "test::base answers", origin: "pinned", outcome: "passed" }],
  };
}

let count = 0;

/** Builds a scored replica. Stories without a run are never started: no commit, ref or manifest. */
interface Options {
  /** Changes to the pinned tree before the prepared start commit. */
  start?: Edits;
  /**
   * The benchmark's folders and test files under other names: visible folder `shown`, holdout
   * folder `secret`, pinned tests the `.check.js` files under `spec/`; and `lib/vendored.js` in the snapshot.
   */
  renamed?: boolean;
}

/** Builds a scored replica. Stories without a run are never started: no commit, ref or manifest. */
function replica(runs: Partial<Record<string, Run>>, options: Options = {}) {
  const root = join(scratch, `r${count++}`);
  const bench = join(root, "bench");
  cpSync(join(FIX, "bench"), bench, { recursive: true });
  const visible = options.renamed ? "shown" : "given";
  if (options.renamed) {
    cpSync(join(bench, "given"), join(bench, "shown"), { recursive: true });
    cpSync(join(bench, "hidden"), join(bench, "secret"), { recursive: true });
    rmSync(join(bench, "given"), { recursive: true });
    rmSync(join(bench, "hidden"), { recursive: true });
  }
  const yaml = join(bench, "benchmark.yaml");
  const names = (text: string) =>
    options.renamed
      ? text
          .replaceAll("given", "shown")
          .replaceAll("hidden/", "secret/")
          .replace("holdout_folder: hidden", "holdout_folder: secret")
          .replace('tests: ["test/**/*.test.js"]', 'tests: ["spec/**/*.check.js"]')
      : text;
  writeFileSync(
    yaml,
    names(readFileSync(yaml, "utf8"))
      .replaceAll("_MARKER", "")
      .replace(
        /touch (TEST|REGRESSION)/g,
        (_, kind: string) => `touch ${join(root, `${kind.toLowerCase()}-ran`)}`,
      ),
  );
  const dir = join(root, "replica");
  const workspace = join(dir, "workspace");
  const gitDir = join(dir, "harness.git");
  mkdirSync(workspace, { recursive: true });
  const init = spawnSync("git", ["init", "--bare", "-q", gitDir], { env: env() });
  if (init.status !== 0) throw new Error(`git init: ${init.stderr}`);
  const git: Git = (...args) => {
    const r = spawnSync("git", args, {
      cwd: workspace,
      env: env({ GIT_DIR: gitDir, GIT_WORK_TREE: workspace }),
      encoding: "utf8",
    });
    if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
    return r.stdout.trim();
  };
  const commit = (message: string, exec?: () => void) => {
    git("add", "-A");
    exec?.();
    git("commit", "-q", "--allow-empty", "--no-verify", "-m", message);
    return git("rev-parse", "HEAD");
  };

  cpSync(join(FIX, "pinned"), workspace, { recursive: true });
  cpSync(join(FIX, "sprint"), workspace, { recursive: true });
  writeFileSync(join(workspace, ".sprint/ledger.jsonl"), '{"kind":"start"}\n');
  apply(workspace, options.start ?? {});
  const start0 = commit("prepared start");

  const deps = join(dir, "deps");
  cpSync(join(FIX, "deps"), deps, { recursive: true });
  const vendored = "export const vendored = 'a file of the dependency snapshot';\n";
  if (options.renamed) apply(deps, { "lib/vendored.js": vendored });
  const prepare = {
    schema_version: 1,
    benchmark: { id: "lines-sprint", commit: "89abcdef0123456789abcdef0123456789abcdef" },
    condition: "full",
    replica: 1,
    versions: { sprintloop: "0.2.0", claude_code: "2.1.331" },
    start_commit: start0,
    prepared_at: "2026-12-05T10:00:00Z",
    hashes: {
      workspace: {},
      deps: {
        "node_modules/fmt/index.js": sha256(readFileSync(join(deps, "node_modules/fmt/index.js"))),
        ...(options.renamed && { "lib/vendored.js": sha256(vendored) }),
      },
      governance: {},
    },
    image_digest: null,
  };
  writeFileSync(join(dir, "prepare.json"), `${JSON.stringify(prepare, null, 2)}\n`);

  const boundaries: Record<string, string> = {};
  let previousStart = start0;
  for (const [id, run] of Object.entries(runs)) {
    if (!run) continue;
    git("reset", "-q", "--soft", previousStart);
    const story = readFileSync(join(bench, "stories", `${id}.md`), "utf8");
    writeFileSync(join(workspace, "TASKS.md"), story);
    mkdirSync(join(workspace, ".sprint/stories"), { recursive: true });
    writeFileSync(
      join(workspace, ".sprint/stories", `${id}.md`),
      story.replace("status: backlog", "status: in_progress"),
    );
    cpSync(join(bench, visible, id), join(workspace, visible, id), { recursive: true });
    const startCommit = commit(`start ${id}`);
    previousStart = startCommit;
    apply(workspace, run.edits ?? {});
    const boundary = commit(`boundary ${id}`, () => run.exec?.(workspace, git));
    boundaries[id] = boundary;
    if (run.ref !== false) git("update-ref", `refs/bench/boundary/${id}`, boundary);
    if (run.manifest === false) continue;
    const folder = join(dir, "runs", id);
    mkdirSync(folder, { recursive: true });
    const manifest = {
      schema_version: 1,
      story: id,
      start_commit: startCommit,
      boundary_commit:
        run.boundary === "null" ? null : run.boundary === "unknown" ? "e".repeat(40) : boundary,
      started_at: "2026-12-05T10:01:00Z",
      wall_time_ms: 61000,
      exit_code: 0,
      timed_out: false,
      invalid_json: false,
      restored: { differences: [], agent_ledger_lines: 0 },
      files: [],
      models: {},
      tokens: null,
      cost_usd: null,
      ledger_run: false,
      review: null,
      ...run.manifest,
    };
    writeFileSync(join(folder, "manifest.json"), `${JSON.stringify(manifest, null, 2)}\n`);
  }
  const results = STORIES.map((s, i) => `${JSON.stringify(resultLine(s, i))}\n`).join("");
  writeFileSync(join(dir, "results.jsonl"), results);
  return { root, dir, bench, workspace, gitDir, start0, boundaries, git };
}

type Replica = ReturnType<typeof replica>;

// biome-ignore lint/suspicious/noExplicitAny: result lines are checked field by field below.
type Line = Record<string, any>;

const readLines = (r: Replica): Line[] =>
  readFileSync(join(r.dir, "results.jsonl"), "utf8")
    .split("\n")
    .filter((l) => l.trim() !== "")
    .map((l) => JSON.parse(l) as Line);

const rework = (r: Replica, extra?: NodeJS.ProcessEnv) =>
  spl(["bench", "score", r.dir, "--benchmark", r.bench, "--rework"], extra);

/** Counts rework, expects exit 0, and returns each story's `rework` field in story order. */
function counted(r: Replica, extra?: NodeJS.ProcessEnv) {
  const s = rework(r, extra);
  expect(s.code, s.out).toBe(0);
  const lines = readLines(r);
  expect(lines.map((l) => l.story)).toEqual(STORIES);
  return Object.fromEntries(lines.map((l) => [l.story, l.rework]));
}

const lines = (...l: string[]) => `${l.join("\n")}\n`;

// Every line has at least 40 alphanumeric characters, so a block of them is a move or copy that
// git blame -M -C detects with its default scores.
const L1 = "export function totalPrice(items) { return items.length * 3; }";
const L2 = "export const currencyName = 'euro used across the catalogue';";
const L3 = "export const currencySymbol = 'the symbol printed before prices';";
const L4 = "export const roundingMode = 'banker rounding of the totals';";

describe("AC2 (strict): everything under the holdout folder counts nothing", () => {
  it("leaves out a file the agent writes there that is not a story's holdout path", () => {
    const r = replica({
      "S-501": {
        edits: {
          "hidden/S-501/helper.js": lines(L1, L2),
          "hidden/notes.js": lines(L3),
          "src/kept.js": lines(L4),
        },
      },
      "S-502": { edits: { "hidden/S-501/helper.js": null, "hidden/notes.js": lines(L1) } },
      "S-503": {},
    });
    // S-501 added only L4 in src/kept.js: 1; hidden/ is the holdout folder, so its three lines
    //   count nothing, and S-502 deleting or changing them reworks nothing: 0.
    // S-502 changed only files under hidden/: 0 added. S-503 did nothing.
    expect(counted(r)).toEqual({
      "S-501": { added: 1, reworked: 0 },
      "S-502": { added: 0, reworked: 0 },
      "S-503": { added: 0, reworked: 0 },
    });
  });
});

describe("AC1 (strict): a block copied from a file the story does not change is added", () => {
  it("counts the copy as the copier's lines, and the original as reworked when deleted", () => {
    const r = replica({
      "S-501": { edits: { "src/lib.js": lines(L1, L2, L3) } },
      "S-502": { edits: { "src/other.js": lines(L1, L2, L3, L4) } },
      "S-503": { edits: { "src/lib.js": null } },
    });
    // S-501 added L1-L3: 3. S-503 deleted src/lib.js: 3 reworked (the copies in other.js are
    //   S-502's lines, since S-502 does not change lib.js).
    // S-502 added L1-L3 (copied from a file it does not change) and L4: 4, reworked 0.
    // S-503 added nothing.
    expect(counted(r)).toEqual({
      "S-501": { added: 3, reworked: 3 },
      "S-502": { added: 4, reworked: 0 },
      "S-503": { added: 0, reworked: 0 },
    });
  });
});

describe("AC1 (strict): blank lines of a file with CRLF line ends count nothing", () => {
  it("leaves out lines that hold only a carriage return and other whitespace", () => {
    const r = replica({
      "S-501": { edits: { "src/crlf.js": `${L1}\r\n\r\n${L2}\r\n \t\r\n` } },
      "S-502": { edits: { "src/crlf.js": `${L1}\r\n${L2}\r\n` } },
      "S-503": {},
    });
    // S-501 added L1 and L2: 2 (the line "\r" and the line " \t\r" are blank). S-502 deleted
    //   only blank lines: 0 reworked, 0 added. S-503 did nothing.
    expect(counted(r)).toEqual({
      "S-501": { added: 2, reworked: 0 },
      "S-502": { added: 0, reworked: 0 },
      "S-503": { added: 0, reworked: 0 },
    });
  });
});

describe("AC2 (strict): only the listed harness and test files are left out", () => {
  it("counts files whose names only begin like a left-out folder or end in TASKS.md", () => {
    const r = replica({
      "S-501": {
        edits: {
          ".sprintrc.js": lines(L1),
          "givenhelpers.js": lines(L2),
          "hiddenness.js": lines(L3),
          "docs/TASKS.md": lines(L4, "- a task list the library ships"),
        },
      },
      "S-502": { edits: { "docs/TASKS.md": lines(L4) } },
      "S-503": {},
    });
    // None of these is TASKS.md, under .sprint/, given/ or hidden/, a test or config file or a
    //   dependency path: S-501 added 5. S-502 deleted the second line of docs/TASKS.md: 1.
    // S-502 added nothing. S-503 did nothing.
    expect(counted(r)).toEqual({
      "S-501": { added: 5, reworked: 1 },
      "S-502": { added: 0, reworked: 0 },
      "S-503": { added: 0, reworked: 0 },
    });
  });
});
