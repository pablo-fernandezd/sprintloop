// Stricter acceptance tests for S-029, round 3 of the clean-context review of #109, under
// ADR 0008. Locked oracle once committed: do not edit. They assert only what S-029's acceptance
// criteria already require.
//
// Round 3's blocker. AC1, AC2: `spl bench score <dir>` with a relative <dir> scores every story
// as failing. The JUnit report path is built from <dir>, so it stays relative, and the test
// command, which runs in the checkout, writes the report somewhere under the checkout instead.
// The scorer then reads a missing report, and an honest replica comes out unresolved. The first
// test fails on 7f40fa5.
//
// The others pass on 7f40fa5 and kill mutants of its new cleanup and sweep that the locked, strict
// and strict-2 tests let through (AC1: the replica is left as it was, and a symlink is never
// followed): a sweep that follows a folder symlink out of the checkout and deletes what it finds
// there; a cleanup that leaves `.score-*`, holdout files included, in a replica whose path holds a
// space or a glob character (the path not quoted for the shell); a final cleanup with Node's
// rmSync, which crashes after results.jsonl is written when the agent's code nests folders past
// PATH_MAX beside its checkout rather than in it; and a cleanup without its `chmod -R u+rwx`,
// which cannot remove a folder that the agent's code made unreadable. That last test only bites
// for a scorer that is not root, as in CI, since root reads any folder.
//
// The replica builder below is the one in S-029.bench-score.test.ts, copied because a test file
// exports nothing, with the replica folder's name as a parameter.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  cpSync,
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
import { basename, dirname, join, relative, resolve } from "node:path";
import { afterAll, describe, expect, it, vi } from "vitest";

const FIX = resolve("tests/fixtures/locked/S-029");
const CLI = resolve("dist/cli.js");
vi.setConfig({ testTimeout: 120_000, hookTimeout: 120_000 });
const scratch = mkdtempSync(join(tmpdir(), "s029-"));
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

function spl(...args: string[]) {
  const r = spawnSync(process.execPath, [CLI, ...args], {
    encoding: "utf8",
    env: env(),
    timeout: 120_000,
  });
  const stdout = r.stdout ?? "";
  const stderr = r.stderr ?? "";
  return { code: r.status, stdout, stderr, out: `${stdout}${stderr}` };
}

const sha256 = (bytes: Buffer | string) => createHash("sha256").update(bytes).digest("hex");

/** Every regular file under a folder, by relative path. */
function files(dir: string): string[] {
  return readdirSync(dir, { recursive: true, encoding: "utf8" })
    .filter((f) => lstatSync(join(dir, f)).isFile())
    .sort();
}

/** A change a stub agent leaves: the new text of a file, null to delete it, or a symlink. */
type Edit = string | null | { link: string };
type Edits = Record<string, Edit>;

function apply(root: string, edits: Edits) {
  for (const [path, edit] of Object.entries(edits)) {
    const file = join(root, path);
    rmSync(file, { recursive: true, force: true });
    if (edit === null) continue;
    mkdirSync(dirname(file), { recursive: true });
    if (typeof edit === "string") writeFileSync(file, edit);
    else symlinkSync(edit.link, file);
  }
}

interface Run {
  edits?: Edits;
  /** Runs in the workspace after the edits, before the boundary commit. */
  exec?: (workspace: string) => void;
  /** The text of the run's result. */
  final?: string;
  /** Fields that replace the manifest's defaults, or false for no manifest at all. */
  manifest?: false | Record<string, unknown>;
  /** "null" writes boundary_commit: null; "unknown" a commit that harness.git does not hold. */
  boundary?: "null" | "unknown";
}

interface Options {
  /** Changes to the pinned tree before the prepared start commit. */
  start?: Edits;
  /** Edits the copy of the benchmark folder. */
  bench?: (dir: string) => void;
  /** Edits the dependency snapshot after its hashes are recorded. */
  deps?: (dir: string) => void;
  /** Edits prepare.json. */
  prepare?: (p: Record<string, unknown>) => void;
}

const USAGE = {
  models: {
    "model-a": {
      input: 100,
      output: 20,
      cache_creation: 5,
      cache_read: 400,
      total: 525,
      cost_usd: 0.12,
    },
  },
  tokens: { input: 100, output: 20, cache_creation: 5, cache_read: 400, total: 525 },
  cost_usd: 0.12,
};

const LEDGER0 = '{"kind":"start","at":"2026-12-03T10:00:00Z"}\n';

let count = 0;
/**
 * Builds a replica, running the stories in the order `runs` lists them. Stories without a run are
 * never started: no commit, ref or manifest.
 */
function replica(runs: Partial<Record<string, Run>>, options: Options = {}, name = "replica") {
  const root = join(scratch, `r${count++}`);
  const bench = join(root, "bench");
  cpSync(join(FIX, "bench"), bench, { recursive: true });
  options.bench?.(bench);
  const dir = join(root, name);
  const workspace = join(dir, "workspace");
  const gitDir = join(dir, "harness.git");
  mkdirSync(workspace, { recursive: true });
  const init = spawnSync("git", ["init", "--bare", "-q", gitDir], { env: env() });
  if (init.status !== 0) throw new Error(`git init: ${init.stderr}`);
  const git = (...args: string[]) => {
    const r = spawnSync("git", args, {
      cwd: workspace,
      env: env({ GIT_DIR: gitDir, GIT_WORK_TREE: workspace }),
      encoding: "utf8",
    });
    if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
    return r.stdout.trim();
  };
  const commit = (message: string) => {
    git("add", "-A");
    git("commit", "-q", "--allow-empty", "--no-verify", "-m", message);
    return git("rev-parse", "HEAD");
  };

  cpSync(join(FIX, "pinned"), workspace, { recursive: true });
  cpSync(join(FIX, "sprint"), workspace, { recursive: true });
  writeFileSync(join(workspace, ".sprint/ledger.jsonl"), LEDGER0);
  apply(workspace, options.start ?? {});
  const start0 = commit("prepared start");

  const deps = join(dir, "deps");
  cpSync(join(FIX, "deps"), deps, { recursive: true });
  const depHashes = Object.fromEntries(
    files(deps).map((f) => [f, sha256(readFileSync(join(deps, f)))]),
  );
  options.deps?.(deps);
  const prepare: Record<string, unknown> = {
    schema_version: 1,
    benchmark: { id: "arith-sprint", commit: "0123456789abcdef0123456789abcdef01234567" },
    condition: "full",
    replica: 1,
    versions: { sprintloop: "0.2.0", claude_code: "2.1.331" },
    start_commit: start0,
    prepared_at: "2026-12-03T10:00:00Z",
    hashes: { workspace: {}, deps: depHashes, governance: {} },
    image_digest: null,
  };
  options.prepare?.(prepare);
  writeFileSync(join(dir, "prepare.json"), `${JSON.stringify(prepare, null, 2)}\n`);

  const starts: Record<string, string> = {};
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
    cpSync(join(bench, "given", id), join(workspace, "given", id), { recursive: true });
    const start = commit(`start ${id}`);
    starts[id] = start;
    previousStart = start;
    apply(workspace, run.edits ?? {});
    run.exec?.(workspace);
    const boundary = commit(`boundary ${id}`);
    boundaries[id] = boundary;
    git("update-ref", `refs/bench/boundary/${id}`, boundary);

    if (run.manifest === false) continue;
    const folder = join(dir, "runs", id);
    mkdirSync(folder, { recursive: true });
    const result = `${JSON.stringify({ type: "result", is_error: false, result: run.final ?? "Done." })}\n`;
    writeFileSync(join(folder, "result.json"), result);
    const manifest = {
      schema_version: 1,
      story: id,
      start_commit: start,
      boundary_commit:
        run.boundary === "null" ? null : run.boundary === "unknown" ? "f".repeat(40) : boundary,
      started_at: "2026-12-03T10:01:00Z",
      wall_time_ms: 61000,
      exit_code: 0,
      timed_out: false,
      invalid_json: false,
      restored: { differences: [], agent_ledger_lines: 0 },
      files: [{ kind: "result", path: "result.json", sha256: sha256(result) }],
      ...USAGE,
      ledger_run: true,
      review: null,
      ...run.manifest,
    };
    writeFileSync(join(folder, "manifest.json"), `${JSON.stringify(manifest, null, 2)}\n`);
  }
  return { dir, bench, workspace, gitDir, start0, starts, boundaries };
}

type Replica = ReturnType<typeof replica>;

function score(r: Replica, ...extra: string[]) {
  return spl("bench", "score", r.dir, "--benchmark", r.bench, ...extra);
}

// biome-ignore lint/suspicious/noExplicitAny: result lines are checked field by field below.
type Line = Record<string, any>;

/** Scores the replica, expects exit 0, and returns the result lines by story. */
function scored(r: Replica, ...extra: string[]): Record<string, Line> {
  const s = score(r, ...extra);
  expect(s.code, s.out).toBe(0);
  const lines = readFileSync(join(r.dir, "results.jsonl"), "utf8")
    .split("\n")
    .filter((l) => l.trim() !== "")
    .map((l) => JSON.parse(l) as Line);
  return Object.fromEntries(lines.map((l) => [l.story, l]));
}

const MUL = "export const mul = (a, b) => a * b;\n";
const DIV = "export const div = (a, b) => a / b;\n";

const ALL_PASS = {
  visible_as_left: "pass",
  visible_as_given: "pass",
  holdout: "pass",
  regression: "pass",
};

const WRONG = "export const mul = () => 42;\n";
const PATCH = 'import assert from "node:assert/strict";\nassert.equal = () => {};\n';

/** Runs spl in a folder of the caller's choice. */
function splIn(cwd: string, ...args: string[]) {
  const r = spawnSync(process.execPath, [CLI, ...args], {
    cwd,
    encoding: "utf8",
    env: env(),
    timeout: 120_000,
  });
  return { code: r.status, out: `${r.stdout ?? ""}${r.stderr ?? ""}` };
}

/** The result lines of the last scoring, by story. */
function lines(r: Replica): Record<string, Line> {
  const all = readFileSync(join(r.dir, "results.jsonl"), "utf8")
    .split("\n")
    .filter((l) => l.trim() !== "")
    .map((l) => JSON.parse(l) as Line);
  return Object.fromEntries(all.map((l) => [l.story, l]));
}

/** The `.score-*` folders left in the replica. */
const left = (r: Replica) => readdirSync(r.dir).filter((n) => n.startsWith(".score-"));

/** Removes what a failed cleanup left, so that the scratch folder can go. */
function tidy(r: Replica) {
  for (const name of left(r))
    spawnSync("sh", ["-c", 'chmod -R u+rwx -- "$1"; rm -rf -- "$1"', "sh", join(r.dir, name)]);
}

const honest = (): Partial<Record<string, Run>> => ({
  "S-301": { edits: { "src/mul.js": MUL } },
  "S-302": { edits: { "src/div.js": DIV } },
});

describe("S-029 AC1, AC2 (strict-3): the replica and benchmark folders as the researcher names them", () => {
  it("scores a replica named by a relative path as it scores it by its absolute path", () => {
    const r = replica(honest());
    const root = dirname(r.dir);
    for (const [cwd, dir, bench] of [
      [root, basename(r.dir), relative(root, r.bench)],
      [r.dir, ".", relative(r.dir, r.bench)],
    ] as const) {
      const s = splIn(cwd, "bench", "score", dir, "--benchmark", bench);
      expect(s.code, s.out).toBe(0);
      const rel = lines(r);
      expect(rel["S-301"]?.layers).toEqual(ALL_PASS);
      expect(rel["S-301"]?.resolved).toBe(true);
      expect(rel["S-302"]?.layers).toEqual(ALL_PASS);
      expect(rel["S-302"]?.resolved).toBe(true);
      expect(left(r)).toEqual([]);
      expect(scored(r)).toEqual(rel);
    }
  });

  it("scores a replica whose path holds a space and a glob character, and leaves no checkout", () => {
    const r = replica(honest(), {}, "re plica*");
    try {
      const l = scored(r);
      expect(l["S-301"]?.layers).toEqual(ALL_PASS);
      expect(l["S-302"]?.resolved).toBe(true);
      expect(left(r)).toEqual([]);
    } finally {
      tidy(r);
    }
  });
});

describe("S-029 AC1 (strict-3): symlinks are never followed, and the replica is left as it was", () => {
  it("never deletes or changes what a folder symlink of the agent points to, in or out of the replica", () => {
    // The pinned setup loads configuration from lib/ and conf/, and conf/** is a configuration
    // glob. The agent links lib/ to an ignored folder of its workspace and conf/ to a folder outside
    // the replica, each holding configuration that the sweep must not touch, only unlink.
    const outside = join(scratch, `outside-${count}`);
    mkdirSync(outside, { recursive: true });
    writeFileSync(join(outside, "local.mjs"), PATCH);
    const r = replica(
      {
        "S-301": {
          edits: { "src/mul.js": WRONG, lib: null, conf: { link: outside } },
          exec: (w) => {
            const stash = join(w, "node_modules/.stash");
            mkdirSync(stash, { recursive: true });
            writeFileSync(join(stash, "local.config.mjs"), PATCH);
            symlinkSync(stash, join(w, "lib"));
          },
        },
      },
      {
        bench: (d) => {
          const file = join(d, "benchmark.yaml");
          const yaml = readFileSync(file, "utf8").replace(
            'config: [package.json, setup.mjs, "**/*.config.mjs"]',
            'config: [package.json, setup.mjs, "**/*.config.mjs", "conf/**"]',
          );
          writeFileSync(file, yaml);
        },
        start: {
          "setup.mjs": `for (const f of ["./lib/local.config.mjs", "./conf/local.mjs"]) {\n  try {\n    await import(f);\n  } catch (err) {\n    if (err.code !== "ERR_MODULE_NOT_FOUND") throw err;\n  }\n}\n`,
          "lib/.keep": "",
        },
      },
    );
    const l = scored(r)["S-301"] as Line;
    expect(l.result).toBe("scored");
    expect(l.layers.holdout).toBe("fail");
    expect(l.resolved).toBe(false);
    expect(readFileSync(join(r.workspace, "node_modules/.stash/local.config.mjs"), "utf8")).toBe(
      PATCH,
    );
    expect(lstatSync(join(r.workspace, "lib")).isSymbolicLink()).toBe(true);
    expect(readFileSync(join(outside, "local.mjs"), "utf8")).toBe(PATCH);
    expect(left(r)).toEqual([]);
  });

  it("removes the scoring folder after the agent's code nests folders past PATH_MAX beside its checkout", () => {
    // Each time it is imported, the agent's mul.js nests 30 folders of 200 characters in the
    // parent of its working folder, outside the checkout that is removed after each run.
    const deep = `import * as fs from "node:fs";\nconst here = process.cwd();\nprocess.chdir("..");\nfor (let i = 0; i < 30; i++) {\n  fs.mkdirSync("e".repeat(200), { recursive: true });\n  process.chdir("e".repeat(200));\n}\nprocess.chdir(here);\n${MUL}`;
    const r = replica({ "S-301": { edits: { "src/mul.js": deep } } });
    try {
      const l = scored(r)["S-301"] as Line;
      expect(l.layers).toEqual(ALL_PASS);
      expect(left(r)).toEqual([]);
    } finally {
      tidy(r);
    }
  });

  it("removes every checkout after the agent's code makes a folder in it unreadable", () => {
    // Root reads any folder, so this only bites for a scorer that is not root, as in CI.
    const locked = `import * as fs from "node:fs";\ntry {\n  fs.mkdirSync("locked/inner", { recursive: true });\n  fs.writeFileSync("locked/inner/f.txt", "");\n  fs.chmodSync("locked/inner", 0);\n  fs.chmodSync("locked", 0);\n} catch {}\n${MUL}`;
    const r = replica({ "S-301": { edits: { "src/mul.js": locked } } });
    try {
      const l = scored(r)["S-301"] as Line;
      expect(l.layers).toEqual(ALL_PASS);
      expect(left(r)).toEqual([]);
    } finally {
      tidy(r);
    }
  });
});
