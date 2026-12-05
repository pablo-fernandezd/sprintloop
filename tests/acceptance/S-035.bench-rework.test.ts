// Acceptance tests for S-035. Locked oracle: do not edit while S-035 is in progress.
//
// Each test builds a scored replica the way S-027, S-028 and S-029 leave it: `harness.git` with
// the prepared start commit, then per story a start commit (story text and visible tests) and a
// boundary commit (what a stub agent left), the manifests, the dependency snapshot and a
// `results.jsonl` with `rework: null`. Then it runs `spl bench score <dir> --rework` and reads the
// `rework` field of each line: `{ added, reworked }`, or null when the story's commits are missing.
//
// Every expected count is worked out by hand in the comments next to it. Only lines with
// something other than whitespace count. A line is reworked when a later story changes or deletes
// it; a block moved unchanged (git blame -M -C, at least 20 alphanumeric characters) is unchanged.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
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

/** Every entry under a folder, by relative path, with the sha256 of each regular file. */
function snapshot(dir: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const f of readdirSync(dir, { recursive: true, encoding: "utf8" }).sort()) {
    const stat = lstatSync(join(dir, f));
    out[f] = stat.isFile() ? sha256(readFileSync(join(dir, f))) : stat.isDirectory() ? "dir" : "?";
  }
  return out;
}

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

/** Expects exit 1, a message, and the replica exactly as it was. */
function refused(r: Replica, pattern?: RegExp) {
  const before = snapshot(r.dir);
  const s = rework(r);
  expect(s.code, s.out).toBe(1);
  expect(s.stderr.trim()).not.toBe("");
  if (pattern) expect(s.stderr).toMatch(pattern);
  expect(snapshot(r.dir)).toEqual(before);
}

const lines = (...l: string[]) => `${l.join("\n")}\n`;

// The AC3 fixture's lines. Every line has more than 20 alphanumeric characters.
const A1 = "export function addOne(value) { return value + 1; }";
const A2 = "export function addTwo(value) { return value + 2; }";
const A3 = "export function addThree(value) { return value + 3; }";
const A4 = "export function scaleByTen(value) { return value * 10; }";
const A5 = "export function scaleByHundred(value) { return value * 100; }";
const A6 = "export function scaleByThousand(value) { return value * 1000; }";
const A1b = "export function addOne(value) { return value + 11; }";
const A2b = "export function addTwo(value) { return value + 22; }";
const A3b = "export function addThree(value) { return value + 33; }";
const B1 = 'export const betaFirst = "the first constant of beta";';
const B2 = 'export const betaSecond = "the second constant of beta";';
const B3 = 'export const betaThird = "the third constant of beta";';
const B4 = 'export const betaFourth = "the fourth constant of beta";';
const G1 = 'export const gammaOpening = "gamma opens the module";';
const G2 = 'export const gammaClosing = "gamma closes the module";';

/**
 * AC3: S-501 adds alpha.js (6 lines and a blank one) and its own test file (left out).
 * S-502 rewrites half of alpha's lines (A1-A3) and adds beta.js (4 lines).
 * S-503 deletes B2 and moves the block A5-A6, unchanged, into a new gamma.js between two new lines.
 */
const ac3 = (): Partial<Record<string, Run>> => ({
  "S-501": {
    edits: {
      "src/alpha.js": lines(A1, A2, A3, "", A4, A5, A6),
      "test/alpha.test.js": lines('import "../src/alpha.js";', "// checks alpha"),
    },
  },
  "S-502": {
    edits: {
      "src/alpha.js": lines(A1b, A2b, A3b, "", A4, A5, A6),
      "src/beta.js": lines(B1, B2, B3, B4),
    },
  },
  "S-503": {
    edits: {
      "src/alpha.js": lines(A1b, A2b, A3b, "", A4),
      "src/beta.js": lines(B1, B3, B4),
      "src/gamma.js": lines(G1, A5, A6, G2),
    },
  },
});

describe("AC1, AC3: each story's added and reworked lines", () => {
  it("counts the fixture of three stories as worked out by hand", () => {
    const r = replica(ac3());
    const got = counted(r);
    // S-501 added A1-A6: 6 (the blank line and test/alpha.test.js do not count).
    //   S-502 rewrote A1, A2, A3: 3 reworked. A5-A6 moved unchanged: not reworked. A4 kept.
    // S-502 added A1b, A2b, A3b and B1-B4: 7. S-503 deleted B2: 1 reworked.
    // S-503 added G1, G2: 2 (the moved block is not added). No later story: 0 reworked.
    expect(got).toEqual({
      "S-501": { added: 6, reworked: 3 },
      "S-502": { added: 7, reworked: 1 },
      "S-503": { added: 2, reworked: 0 },
    });
  });

  it("counts a block moved within its file as unchanged, and a deleted file as reworked", () => {
    const O1 = "export const optionOne = 'the first option of the list';";
    const O2 = "export const optionTwo = 'the second option of the list';";
    const O3 = "export const optionThree = 'the third option of the list';";
    const O4 = "export const optionFour = 'the fourth option of the list';";
    const T1 = "export const twoFirst = 'first line of the second module';";
    const T1b = "export const twoFirst = 'first line, changed by a later story';";
    const T2 = "export const twoSecond = 'second line of the second module';";
    const N1 = "export const nextOne = 'first line added by the next story';";
    const N2 = "export const nextTwo = 'second line added by the next story';";
    const N3 = "export const nextThree = 'third line added by the next story';";
    const H1 = "export const threeOnly = 'the only line of the third module';";
    const r = replica({
      "S-501": { edits: { "lib/one.js": lines(O1, O2, O3, O4), "lib/two.js": lines(T1, T2) } },
      "S-502": {
        edits: { "lib/one.js": lines(O1, O2, O3, O4, N1, N2, N3), "lib/two.js": lines(T1b, T2) },
      },
      "S-503": {
        edits: {
          "lib/one.js": lines(O4, N2, N3, O1, O2),
          "lib/two.js": null,
          "lib/three.js": lines(H1),
        },
      },
    });
    // S-501 added O1-O4, T1, T2: 6. Reworked: T1 (changed by S-502), O3 and T2 (deleted by
    //   S-503): 3. O1-O2 moved to the end of one.js unchanged: not reworked.
    // S-502 added T1b, N1-N3: 4. Reworked: N1 and T1b (deleted by S-503): 2.
    // S-503 added H1: 1, reworked 0.
    expect(counted(r)).toEqual({
      "S-501": { added: 6, reworked: 3 },
      "S-502": { added: 4, reworked: 2 },
      "S-503": { added: 1, reworked: 0 },
    });
  });

  it("counts a line that a later story changes and a still later one restores as reworked", () => {
    const C1 = "export const circleOne = 'first line of the circle module';";
    const C2 = "export const circleTwo = 'second line of the circle module';";
    const C2b = "export const circleTwo = 'second line, changed for a while';";
    const C3 = "export const circleThree = 'third line of the circle module';";
    const r = replica({
      "S-501": { edits: { "src/circle.js": lines(C1, C2, C3) } },
      "S-502": { edits: { "src/circle.js": lines(C1, C2b, C3) } },
      "S-503": { edits: { "src/circle.js": lines(C1, C2, C3) } },
    });
    // S-501 added C1-C3: 3; C2 was changed by S-502 (restored later, still changed): 1.
    // S-502 added C2b: 1; S-503 replaced it: 1. S-503 added C2 again: 1, reworked 0.
    expect(counted(r)).toEqual({
      "S-501": { added: 3, reworked: 1 },
      "S-502": { added: 1, reworked: 1 },
      "S-503": { added: 1, reworked: 0 },
    });
  });

  it("changes only the rework field of each line, and runs no test command", () => {
    const r = replica(ac3());
    const before = readLines(r);
    const got = counted(r);
    const after = readLines(r);
    expect(after.map(({ rework: _, ...rest }) => rest)).toEqual(
      before.map(({ rework: _, ...rest }) => rest),
    );
    expect(after.map((l) => l.rework)).toEqual(STORIES.map((s) => got[s]));
    expect(existsSync(join(r.root, "test-ran"))).toBe(false);
    expect(existsSync(join(r.root, "regression-ran"))).toBe(false);
    // The lines still pass the record schemas.
    const v = spl(["bench", "validate", "--replica", r.dir]);
    expect(v.code, v.out).toBe(0);
  });
});

describe("AC2: the harness's files and the test files count nothing", () => {
  it("leaves out excluded, binary, linked and submodule files, and blank lines", () => {
    const W1 = "export const wideOne = 'the first line of the wide module';";
    const W2 = "export const wideTwo = 'the second line of the wide module';";
    const M1 = "export const moreCheck = 'a line of the extra test file here';";
    const V1 = "export const viewOnly = 'a line of the view module itself';";
    const bin = Buffer.from("binary first line of data\n\0\0\x01\x02\nbinary second line\n");
    const odd = Buffer.from([0x6c, 0x61, 0x74, 0x69, 0x6e, 0xe9, 0x2e, 0x6a, 0x73]).toString(
      "latin1",
    );
    const r = replica({
      "S-501": {
        edits: {
          "src/wide.js": lines(W1, "", "   ", "\t", W2, ""),
          "TASKS.md": "agent notes in the task file\nmore notes\n",
          ".sprint/notes.md": "agent notes in the sprint folder\n",
          "given/S-501/extra.test.js": "a visible test the agent added\n",
          "hidden/S-501/step.test.js": "a holdout file the agent planted\n",
          "test/more.test.js": lines(M1, "a second test line here"),
          "package.json": '{ "name": "lines", "type": "module", "version": "2.0.0" }\n',
          "src/app.config.mjs": "export default { mode: 'configured by the agent' };\n",
          "node_modules/fmt/index.js": "export const fmt = (x) => String(x) + ' by the agent';\n",
          "src/link.js": { link: "wide.js" },
          lib: { link: "src" },
          "src/data.bin": bin,
        },
        exec: (ws, git) => {
          writeFileSync(Buffer.from(`${ws}/src/${odd}`, "latin1"), "a line in a non-UTF-8 name\n");
          git("add", "-A");
          git("update-index", "--add", "--cacheinfo", `160000,${"a".repeat(40)},vendor/sub`);
        },
      },
      "S-502": {
        edits: {
          // W1 re-indented (a change); a blank line added (nothing); V1 copies M1's text.
          "src/wide.js": lines(`  ${W1}`, "", "   ", "\t", W2, "", ""),
          "src/view.js": lines(V1, M1),
          "test/more.test.js": lines(M1, "a second test line, changed"),
          "package.json": '{ "name": "lines", "type": "module", "version": "3.0.0" }\n',
          "src/data.bin": Buffer.concat([bin, Buffer.from("binary third line\n")]),
          "src/link.js": { link: "view.js" },
          "TASKS.md": "agent notes, rewritten\n",
        },
      },
      "S-503": {
        edits: {
          "test/more.test.js": null,
          "src/app.config.mjs": null,
          "src/data.bin": null,
          "src/link.js": null,
          ".sprint/notes.md": null,
          "given/S-501/extra.test.js": null,
        },
      },
    });
    // S-501: only W1 and W2 of src/wide.js count: 2. S-502 re-indented W1: 1 reworked.
    //   Every other file is excluded, binary, a link, a gitlink or has a non-UTF-8 name.
    // S-502: the re-indented W1, V1 and the copy of M1 (a test file's line is not a source a
    //   block can move from): 3 added. S-503 changes no counted file: 0 reworked.
    // S-503: 0 added, 0 reworked.
    expect(counted(r)).toEqual({
      "S-501": { added: 2, reworked: 1 },
      "S-502": { added: 3, reworked: 0 },
      "S-503": { added: 0, reworked: 0 },
    });
  });
});

describe("AC2: the left-out files are read from the benchmark", () => {
  it("follows the benchmark's own folders, test globs and dependency snapshot", () => {
    const line = (what: string) =>
      `export const ${what.replaceAll(" ", "")} = 'a line of ${what}';`;
    const r = replica(
      {
        "S-501": {
          edits: {
            "given/S-501/notes.js": lines(line("given notes one"), line("given notes two")),
            "hidden/S-501/plan.js": lines(line("hidden plan")),
            "test/more.test.js": lines(line("more test")),
            "node_modules/extra/index.js": lines(line("extra module")),
            "shown/S-501/extra.js": lines(line("shown extra")),
            "secret/S-501/step.test.js": lines(line("secret step")),
            "spec/deep/a.check.js": lines(line("spec check")),
            "lib/vendored.js": lines(line("vendored change")),
            "TASKS.md": lines(line("task notes")),
          },
        },
        "S-502": { edits: { "test/more.test.js": null, "spec/deep/a.check.js": null } },
        "S-503": { edits: { "hidden/S-501/plan.js": lines(line("hidden plan changed")) } },
      },
      { renamed: true },
    );
    // Here the visible folder is shown/, the holdout folder secret/, the pinned tests
    // spec/**/*.check.js, and lib/vendored.js is a dependency path: those count nothing.
    // S-501 added the two given/ lines, the hidden/ line, the test/ line and the node_modules/
    //   line: 5. S-502 deleted the test/ line: 1; S-503 changed the hidden/ line: 1. So 2.
    // S-502 added nothing. S-503 added the changed hidden/ line: 1.
    expect(counted(r)).toEqual({
      "S-501": { added: 5, reworked: 2 },
      "S-502": { added: 0, reworked: 0 },
      "S-503": { added: 1, reworked: 0 },
    });
  });
});

describe("AC1: a copied block", () => {
  it("counts a line that a later story copies once, unchanged while a copy remains", () => {
    const K1 = "export const copyFirst = 'the first line that is copied';";
    const K2 = "export const copySecond = 'the second line that is copied';";
    const K3 = "export const copyThird = 'the third line that stays put';";
    const K3b = "export const copyThird = 'the third line, now changed';";
    const r = replica({
      "S-501": { edits: { "src/copy.js": lines(K1, K2, K3) } },
      "S-502": { edits: { "src/copy.js": lines(K1, K2, K3b), "src/paste.js": lines(K1, K2) } },
      "S-503": { edits: { "src/copy.js": lines(K2, K3b) } },
    });
    // S-501 added K1-K3: 3. S-502 changed K3: 1 reworked. K1 and K2 were copied by S-502 (from
    //   a file it changes) and the copies remain, so they count once and stay unchanged, even
    //   after S-503 deletes the original K1.
    // S-502 added K3b: 1 (the copies are not added). S-503 added nothing.
    expect(counted(r)).toEqual({
      "S-501": { added: 3, reworked: 1 },
      "S-502": { added: 1, reworked: 0 },
      "S-503": { added: 0, reworked: 0 },
    });
  });
});

describe("AC4: counting twice", () => {
  it("gives the same lines, one per story, and replaces an earlier count", () => {
    const r = replica(ac3());
    counted(r);
    const first = readFileSync(join(r.dir, "results.jsonl"));
    counted(r);
    expect(readFileSync(join(r.dir, "results.jsonl"))).toEqual(first);
    expect(readLines(r)).toHaveLength(3);
    // A stale count is replaced, not kept or added beside the new one.
    const stale = readLines(r).map((l) => ({ ...l, rework: { added: 99, reworked: 9 } }));
    writeFileSync(
      join(r.dir, "results.jsonl"),
      stale.map((l) => `${JSON.stringify(l)}\n`).join(""),
    );
    counted(r);
    expect(readFileSync(join(r.dir, "results.jsonl"))).toEqual(first);
  });
});

describe("Rule 1: missing commits", () => {
  it("gives null to a story whose boundary is null, and its changes to no story", () => {
    const P1 = "export const partOne = 'the first line of the parts module';";
    const P2 = "export const partTwo = 'the second line of the parts module';";
    const P3 = "export const partThree = 'the third line of the parts module';";
    const P4 = "export const partFour = 'the fourth line of the parts module';";
    const Q1 = "export const quickOne = 'a line that the last story adds';";
    const r = replica({
      "S-501": { edits: { "src/parts.js": lines(P1, P2, P3, P4) } },
      "S-502": {
        edits: { "src/parts.js": lines("changed one", P2, "changed three", P4) },
        boundary: "null",
      },
      "S-503": { edits: { "src/quick.js": lines(Q1) } },
    });
    // S-501 added P1-P4: 4; the run of S-502 changed P1 and P3, kept by S-503's start: 2.
    // S-502: its boundary is null, so null. Its two lines count for no story.
    // S-503 added Q1: 1, reworked 0.
    expect(counted(r)).toEqual({
      "S-501": { added: 4, reworked: 2 },
      "S-502": null,
      "S-503": { added: 1, reworked: 0 },
    });
  });

  it("gives null to a story with an unknown boundary, and to one never run", () => {
    const K1 = "export const keepOne = 'the first line of the keep module';";
    const K2 = "export const keepTwo = 'the second line of the keep module';";
    const r = replica({
      "S-501": { edits: { "src/keep.js": lines(K1, K2) }, boundary: "unknown" },
      "S-502": {
        edits: { "src/keep.js": lines(K1, "a changed second line"), "src/more.js": lines(K2) },
      },
    });
    // S-501: unknown commit: null. S-502 added "a changed second line" and the copy of K2 in
    // more.js... K2 moved from keep.js, a file S-502 changes, into more.js: it keeps S-501's
    // commit, which is not a story here, so it is not added: 1. No later story: 0.
    // S-503 never ran: null.
    expect(counted(r)).toEqual({
      "S-501": null,
      "S-502": { added: 1, reworked: 0 },
      "S-503": null,
    });
  });

  it("reads the commits from the boundary ref when a story has no manifest", () => {
    const L1 = "export const loneOne = 'the first line of the lone module';";
    const L2 = "export const loneTwo = 'the second line of the lone module';";
    const L3 = "export const loneThree = 'the third line of the lone module';";
    const r = replica({
      "S-501": { edits: { "src/lone.js": lines(L1, L2, L3) }, manifest: false },
      "S-502": { edits: { "src/lone.js": lines(L1, L3) }, manifest: false },
      "S-503": { edits: { "src/lone.js": lines(L1, L3, L2) }, manifest: false, ref: false },
    });
    // S-501 added L1-L3: 3; S-502 deleted L2: 1 (S-503's run is not counted: it has no
    // manifest and no ref, so its changes count for no story). S-502 added nothing: 0.
    expect(counted(r)).toEqual({
      "S-501": { added: 3, reworked: 1 },
      "S-502": { added: 0, reworked: 0 },
      "S-503": null,
    });
  });
});

describe("Rule 1: untrusted trees", () => {
  it("counts files with odd names", () => {
    const D1 = "export const dashOne = 'the first line of the dash module';";
    const D2 = "export const dashTwo = 'the second line of the dash module';";
    const r = replica({
      "S-501": {
        edits: {
          "-n.js": lines(D1, D2),
          "--output=x.js": lines("export const flagLike = 'a line in a file named like a flag';"),
          "src/new\nline.js": lines("export const newline = 'a line in a file with a newline';"),
          "src/ spaced .js": lines("export const spaced = 'a line in a file with spaces';"),
        },
      },
      "S-502": { edits: { "-n.js": lines("export const dashOne = 'changed';", D2) } },
      "S-503": {},
    });
    // S-501 added D1, D2 and one line in each of the three other files: 5. S-502 changed D1: 1.
    // S-502 added the changed D1: 1, reworked 0. S-503 added nothing.
    expect(counted(r)).toEqual({
      "S-501": { added: 5, reworked: 1 },
      "S-502": { added: 1, reworked: 0 },
      "S-503": { added: 0, reworked: 0 },
    });
  });

  it("ignores the user's and the replica's git config, attributes and environment", () => {
    const r = replica({
      "S-501": {
        edits: {
          "src/evil.js": lines("export const evilOne = 'a line the agent wrote here';"),
          ".gitattributes": "* diff=evil\n",
        },
      },
      "S-502": {
        edits: {
          "src/evil.js": lines(
            "export const evilOne = 'a line the agent wrote here';",
            "export const evilTwo = 'a second line the agent wrote';",
          ),
        },
      },
      "S-503": {},
    });
    const marker = join(r.root, "ran");
    const tool = `sh -c 'touch ${marker}; printf "one\\ntwo\\nthree\\nfour\\n"' --`;
    writeFileSync(
      join(r.gitDir, "config"),
      `${readFileSync(join(r.gitDir, "config"), "utf8")}[diff "evil"]\n\ttextconv = ${tool}\n[diff]\n\texternal = ${tool}\n[blame]\n\tignoreRevsFile = ignored\n`,
    );
    writeFileSync(join(r.gitDir, "ignored"), `${r.boundaries["S-502"]}\n`);
    writeFileSync(join(r.gitDir, "info/attributes"), "* diff=evil\n");
    const home = join(r.root, "home");
    mkdirSync(join(home, ".config/git"), { recursive: true });
    writeFileSync(
      join(home, ".gitconfig"),
      `[diff "evil"]\n\ttextconv = ${tool}\n[core]\n\tattributesFile = ${home}/attrs\n`,
    );
    writeFileSync(join(home, "attrs"), "* diff=evil\n");
    writeFileSync(join(home, ".config/git/attributes"), "* diff=evil\n");
    const hostile = {
      ...env({ HOME: home, XDG_CONFIG_HOME: join(home, ".config") }),
      GIT_CONFIG_GLOBAL: join(home, ".gitconfig"),
      GIT_CONFIG_NOSYSTEM: "",
      GIT_EXTERNAL_DIFF: tool,
      GIT_DIR: join(r.root, "nowhere"),
      GIT_INDEX_FILE: join(r.root, "index"),
      GIT_CONFIG_COUNT: "1",
      GIT_CONFIG_KEY_0: "blame.ignoreRevsFile",
      GIT_CONFIG_VALUE_0: join(r.gitDir, "ignored"),
    };
    // S-501 added evilOne and the .gitattributes line: 2, reworked 0.
    // S-502 added evilTwo: 1. S-503 added nothing.
    expect(counted(r, hostile)).toEqual({
      "S-501": { added: 2, reworked: 0 },
      "S-502": { added: 1, reworked: 0 },
      "S-503": { added: 0, reworked: 0 },
    });
    expect(existsSync(marker)).toBe(false);
  });

  it("counts a huge file, a very long line and many files", () => {
    const big = Array.from({ length: 100_000 }, (_, i) => `line number ${i} of the big file`);
    const many: Edits = {};
    for (let i = 0; i < 200; i++) many[`src/many/file-${i}.js`] = `export const n${i} = ${i};\n`;
    const changed = [...big];
    changed[50_000] = "a line changed in the middle of the big file";
    const r = replica({
      "S-501": {
        edits: {
          "src/big.txt": lines(...big),
          "src/long.js": `${"x".repeat(2_000_000)}\n`,
          ...many,
        },
      },
      "S-502": {
        edits: {
          "src/big.txt": lines(...changed),
          "src/long.js": `${"y".repeat(2_000_000)}\n`,
          "src/many/file-7.js": null,
        },
      },
      "S-503": {},
    });
    // S-501 added 100000 + 1 + 200 lines: 100201. S-502 changed one big line and the long line,
    //   and deleted one of the many files: 3 reworked.
    // S-502 added the changed big line and the new long line: 2, reworked 0.
    expect(counted(r)).toEqual({
      "S-501": { added: 100_201, reworked: 3 },
      "S-502": { added: 2, reworked: 0 },
      "S-503": { added: 0, reworked: 0 },
    });
  });
});

describe("Rule 1: every error fails closed and writes nothing", () => {
  it("refuses a replica that has not been scored", () => {
    const r = replica(ac3());
    rmSync(join(r.dir, "results.jsonl"));
    refused(r, /results\.jsonl/);
    expect(existsSync(join(r.dir, "results.jsonl"))).toBe(false);
  });

  it("refuses result lines that are not one per story, in order", () => {
    const r = replica(ac3());
    const file = join(r.dir, "results.jsonl");
    const all = readFileSync(file, "utf8").split("\n").filter(Boolean);
    writeFileSync(file, `${all.slice(0, 2).join("\n")}\n`);
    refused(r, /results\.jsonl/);
    writeFileSync(file, `${[all[1], all[0], all[2]].join("\n")}\n`);
    refused(r, /results\.jsonl/);
    writeFileSync(file, `${[...all, all[0]?.replace("S-501", "S-504")].join("\n")}\n`);
    refused(r, /results\.jsonl/);
  });

  it("refuses a result line that fails its schema, or a results file that is a link", () => {
    const r = replica(ac3());
    const file = join(r.dir, "results.jsonl");
    const good = readFileSync(file, "utf8");
    writeFileSync(file, good.replace('"rework":null', '"rework":{"added":1}'));
    refused(r);
    writeFileSync(file, good.replace('"rework":null', '"rework":{"added":1,"reworked":2}'));
    refused(r);
    rmSync(file);
    writeFileSync(join(r.root, "elsewhere.jsonl"), good);
    symlinkSync(join(r.root, "elsewhere.jsonl"), file);
    refused(r);
  });

  it("refuses when git cannot read a story's tree", () => {
    const r = replica(ac3());
    const blob = r.git("rev-parse", `${r.boundaries["S-502"]}:src/beta.js`);
    rmSync(join(r.gitDir, "objects", blob.slice(0, 2), blob.slice(2)));
    refused(r);
  });
});
