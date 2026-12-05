// Stricter acceptance tests for S-035, round 3, written by the pull request's clean-context
// reviewer (ADR 0008). They assert only what AC1, AC2 and AC3, as refined, already require: every
// counted file whose path is UTF-8 counts, whatever its characters, including through a rename or
// a moved block; the left-out files stay left out under non-ASCII names; and a file whose name is
// not UTF-8 counts nothing, so its lines are new to the story that brings them into a counted file.
// No locked or strict test ran `--rework` on a non-ASCII name. Builds replicas the same way as
// S-035.bench-rework.test.ts.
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

/** Runs spl. */
function spl(args: string[]) {
  const r = spawnSync(process.execPath, [CLI, ...args], {
    encoding: "utf8",
    env: env(),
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

interface Options {
  /** Extra files of the dependency snapshot, recorded in prepare.json's `hashes.deps`. */
  deps?: Record<string, string>;
}

/** Builds a scored replica. Stories without a run are never started: no commit, ref or manifest. */
function replica(runs: Partial<Record<string, Run>>, options: Options = {}) {
  const root = join(scratch, `r${count++}`);
  const bench = join(root, "bench");
  cpSync(join(FIX, "bench"), bench, { recursive: true });
  const yaml = join(bench, "benchmark.yaml");
  writeFileSync(
    yaml,
    readFileSync(yaml, "utf8")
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
  const start0 = commit("prepared start");

  const deps = join(dir, "deps");
  cpSync(join(FIX, "deps"), deps, { recursive: true });
  apply(deps, options.deps ?? {});
  const extra = Object.entries(options.deps ?? {}).map(([p, text]) => [p, sha256(text)]);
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
        ...Object.fromEntries(extra),
      },
      governance: {},
    },
    image_digest: null,
  };
  writeFileSync(join(dir, "prepare.json"), `${JSON.stringify(prepare, null, 2)}\n`);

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
    cpSync(join(bench, "given", id), join(workspace, "given", id), { recursive: true });
    const startCommit = commit(`start ${id}`);
    previousStart = startCommit;
    apply(workspace, run.edits ?? {});
    const boundary = commit(`boundary ${id}`, () => run.exec?.(workspace, git));
    git("update-ref", `refs/bench/boundary/${id}`, boundary);
    const folder = join(dir, "runs", id);
    mkdirSync(folder, { recursive: true });
    const manifest = {
      schema_version: 1,
      story: id,
      start_commit: startCommit,
      boundary_commit: boundary,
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
    };
    writeFileSync(join(folder, "manifest.json"), `${JSON.stringify(manifest, null, 2)}\n`);
  }
  const results = STORIES.map((s, i) => `${JSON.stringify(resultLine(s, i))}\n`).join("");
  writeFileSync(join(dir, "results.jsonl"), results);
  return { root, dir, bench, workspace, gitDir };
}

type Replica = ReturnType<typeof replica>;

// biome-ignore lint/suspicious/noExplicitAny: result lines are checked field by field below.
type Line = Record<string, any>;

const readLines = (r: Replica): Line[] =>
  readFileSync(join(r.dir, "results.jsonl"), "utf8")
    .split("\n")
    .filter((l) => l.trim() !== "")
    .map((l) => JSON.parse(l) as Line);

/** Counts rework, expects exit 0, and returns each story's `rework` field in story order. */
function counted(r: Replica) {
  const s = spl(["bench", "score", r.dir, "--benchmark", r.bench, "--rework"]);
  expect(s.code, s.out).toBe(0);
  const lines = readLines(r);
  expect(lines.map((l) => l.story)).toEqual(STORIES);
  return Object.fromEntries(lines.map((l) => [l.story, l.rework]));
}

const lines = (...l: string[]) => `${l.join("\n")}\n`;

// Lines of far more than 20 alphanumeric characters, so that any move of one is a move.
const W1 = "export function alphaOne(value) { return value + 101; }";
const W2 = "export function alphaTwo(value) { return value + 202; }";
const W3 = "export function alphaThree(value) { return value + 303; }";
const G1 = 'export const gammaFirst = "the first constant of gamma";';
const G2 = 'export const gammaSecond = "the second constant of gamma";';
const K1 = 'export const kappaOnly = "the only constant of kappa here";';

describe("AC1 (strict): a counted file counts whatever the UTF-8 characters of its name", () => {
  it.each(["src/café.js", "ümlaut.js", "日本.js", "src/ünï/🚀.js", "src/cafe\u0301.js"])(
    "counts %s",
    (name) => {
      const r = replica({
        "S-501": { edits: { [name]: lines(W1, W2) } },
        "S-502": { edits: { [name]: lines(W1) } },
        "S-503": {},
      });
      // S-501 added W1 and W2: 2. S-502 deleted W2: 1 reworked; S-502 added nothing.
      expect(counted(r)).toEqual({
        "S-501": { added: 2, reworked: 1 },
        "S-502": { added: 0, reworked: 0 },
        "S-503": { added: 0, reworked: 0 },
      });
    },
  );

  it("counts names that mix UTF-8 with a space, a tab, a quote or a backslash", () => {
    const r = replica({
      "S-501": {
        edits: {
          "src/é ñ.js": lines(W1, W2),
          "src/ü\tx.js": lines(G1),
          'src/"日本".js': lines(G2),
          "src/naïve\\x.js": lines(W3),
        },
      },
      "S-502": {
        edits: {
          "src/é ñ.js": lines(W1),
          "src/ü\tx.js": lines(`${G1} // changed`),
        },
      },
      "S-503": { edits: { 'src/"日本".js': null } },
    });
    // S-501 added 5. S-502 deleted W2 and changed G1; S-503 deleted G2: 3 reworked.
    // S-502 added the changed G1: 1, unchanged. S-503 added nothing.
    expect(counted(r)).toEqual({
      "S-501": { added: 5, reworked: 3 },
      "S-502": { added: 1, reworked: 0 },
      "S-503": { added: 0, reworked: 0 },
    });
  });
});

describe("AC1, AC3 (strict): renames and moved blocks keep their story under non-ASCII names", () => {
  it("follows renames from an ASCII name to a non-ASCII one and back", () => {
    const r = replica({
      "S-501": { edits: { "src/plain.js": lines(W1, W2, W3), "src/日本.js": lines(G1, G2) } },
      "S-502": {
        edits: {
          "src/plain.js": null,
          "src/café.js": lines(W1, W2, W3),
          "src/日本.js": null,
          "src/other.js": lines(G1, G2),
        },
      },
      "S-503": { edits: { "src/café.js": lines(W1, W3), "src/other.js": lines(G1) } },
    });
    // S-501 added 5. S-502 renamed both files unchanged: nothing reworked, nothing added.
    // S-503 deleted W2 and G2: 2 of S-501's lines reworked; S-503 added nothing.
    expect(counted(r)).toEqual({
      "S-501": { added: 5, reworked: 2 },
      "S-502": { added: 0, reworked: 0 },
      "S-503": { added: 0, reworked: 0 },
    });
  });

  it("keeps blocks moved between non-ASCII files and between an ASCII and a non-ASCII file", () => {
    const r = replica({
      "S-501": {
        edits: {
          "src/a.js": lines(W1, W2),
          "src/ü.js": lines(G1, G2),
          "src/日本.js": lines(W3, K1),
        },
      },
      "S-502": {
        edits: {
          "src/a.js": lines(W1, G2),
          "src/ü.js": lines(G1, W2, K1),
          "src/日本.js": lines(W3),
        },
      },
      "S-503": { edits: { "src/a.js": lines(`${W1} // changed`, G2) } },
    });
    // S-501 added 6. S-502 moved G2 from ü.js to a.js, W2 from a.js to ü.js and K1 from 日本.js
    //   to ü.js, all files it changes: moves, so unchanged, and S-502 added nothing.
    // S-503 changed W1: 1 of S-501's lines reworked; S-503 added the changed W1: 1.
    expect(counted(r)).toEqual({
      "S-501": { added: 6, reworked: 1 },
      "S-502": { added: 0, reworked: 0 },
      "S-503": { added: 1, reworked: 0 },
    });
  });

  it("keeps a block moved within a non-ASCII file", () => {
    const r = replica({
      "S-501": { edits: { "src/日本.js": lines(W1, W2, W3) } },
      "S-502": { edits: { "src/日本.js": lines(W2, W3, W1) } },
      "S-503": {},
    });
    // S-501 added 3. S-502 moved W1 to the end of the file: unchanged, and nothing added.
    expect(counted(r)).toEqual({
      "S-501": { added: 3, reworked: 0 },
      "S-502": { added: 0, reworked: 0 },
      "S-503": { added: 0, reworked: 0 },
    });
  });
});

describe("AC2 (strict): left-out files stay left out under non-ASCII names", () => {
  it("leaves out test, harness, config and dependency files with non-ASCII names", () => {
    const vendored = "export const vendored = 'a file of the dependency snapshot';\n";
    const r = replica(
      {
        "S-501": {
          edits: {
            "src/ok.js": lines(W1),
            "test/café.test.js": lines(G1, G2),
            "given/S-501/ü.test.js": lines(G1),
            ".sprint/日本.md": lines(G2),
            "src/日本.config.mjs": lines(K1),
            "lib/vendör.js": vendored,
          },
        },
        "S-502": {
          edits: {
            "test/café.test.js": lines(G1),
            "given/S-501/ü.test.js": null,
            ".sprint/日本.md": lines(W2),
            "src/日本.config.mjs": lines(W3),
            "lib/vendör.js": lines(K1, W2),
          },
        },
        "S-503": {},
      },
      { deps: { "lib/vendör.js": vendored } },
    );
    // Only src/ok.js counts: S-501 added W1: 1, unchanged. Every other file is a test file
    //   (pinned.tests), under .sprint or the visible folder, a config file (pinned.config) or a
    //   file of the dependency snapshot: S-502 changes only those, so it adds 0.
    expect(counted(r)).toEqual({
      "S-501": { added: 1, reworked: 0 },
      "S-502": { added: 0, reworked: 0 },
      "S-503": { added: 0, reworked: 0 },
    });
  });

  it("counts nothing of a non-UTF-8 name, so its lines are new where a story brings them", () => {
    const odd = Buffer.from("src/caf\xe9.js", "latin1");
    const r = replica({
      "S-501": {
        edits: { "src/a.js": lines(G1) },
        exec: (ws, git) => {
          writeFileSync(Buffer.concat([Buffer.from(`${ws}/`), odd]), lines(W1, W2));
          git("add", "-A");
        },
      },
      "S-502": {
        edits: { "src/café.js": lines(W1, W2) },
        exec: (ws, git) => {
          rmSync(Buffer.concat([Buffer.from(`${ws}/`), odd]));
          git("add", "-A");
        },
      },
      "S-503": { edits: { "src/café.js": lines(W2) } },
    });
    // S-501: only src/a.js counts (G1): 1, unchanged; its file with a non-UTF-8 name counts nothing.
    // S-502 renamed that file to the UTF-8 name src/café.js: its lines come from a left-out file,
    //   so S-502 added W1 and W2: 2. S-503 deleted W1: 1 reworked. S-503 added nothing.
    expect(counted(r)).toEqual({
      "S-501": { added: 1, reworked: 0 },
      "S-502": { added: 2, reworked: 1 },
      "S-503": { added: 0, reworked: 0 },
    });
  });
});
