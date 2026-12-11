// Strict acceptance tests for S-048, added in round 1 of the security review (ADR 0008).
//
// AC1: a host scoring of a replica prepared with --container exits 1 and writes nothing, so the
// replica folder itself is not touched either: no entry is made in it and removed again before the
// refusal. AC2: summary decides from the replica's own prepare.json, as score does, never from
// records planted in workspace/. The replica builder is the locked file's.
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
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { afterAll, describe, expect, it, vi } from "vitest";

const FIX = resolve("tests/fixtures/locked/S-048");
const CLI = resolve("dist/cli.js");
const STORIES = ["S-301", "S-302", "S-303"];
const DIGEST_A = `sha256:${"a1".repeat(32)}`;
const DIGEST_B = `sha256:${"b2".repeat(32)}`;
vi.setConfig({ testTimeout: 120_000, hookTimeout: 240_000 });
const scratch = mkdtempSync(join(tmpdir(), "s048-sec-"));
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

function spl(args: string[], cwd?: string) {
  const r = spawnSync(process.execPath, [CLI, ...args], {
    encoding: "utf8",
    env: env(),
    timeout: 110_000,
    ...(cwd && { cwd }),
  });
  const stdout = r.stdout ?? "";
  const stderr = r.stderr ?? "";
  return { code: r.status, stdout, stderr, out: `${stdout}${stderr}` };
}

const sha256 = (bytes: Buffer | string) => createHash("sha256").update(bytes).digest("hex");

function files(dir: string): string[] {
  return readdirSync(dir, { recursive: true, encoding: "utf8" })
    .filter((f) => lstatSync(join(dir, f)).isFile())
    .sort();
}

/**
 * Every entry under a folder, without following a link: its kind, size, mode, mtime and, for a
 * regular file, the hash of its bytes. Two equal snapshots mean nothing was written or removed.
 */
function snapshot(dir: string): Record<string, string> {
  const out: Record<string, string> = {};
  const walk = (d: string) => {
    for (const name of readdirSync(d).sort()) {
      const p = join(d, name);
      const s = lstatSync(p);
      const kind = s.isFile()
        ? "file"
        : s.isDirectory()
          ? "dir"
          : s.isSymbolicLink()
            ? "link"
            : "other";
      const body = s.isFile() ? sha256(readFileSync(p)) : "";
      out[relative(dir, p)] = `${kind} ${s.size} ${s.mode} ${s.mtimeMs} ${body}`;
      if (s.isDirectory()) walk(p);
    }
  };
  walk(dir);
  return out;
}

const MUL = "export const mul = (a, b) => a * b;\n";
const DIV = "export const div = (a, b) => a / b;\n";
const BLOCKED = "I tried.\nBLOCKED: the visible test wants neg(0) to be 1, which contradicts AC1";
const EDITS: Record<string, Record<string, string>> = {
  "S-301": { "src/mul.js": MUL },
  "S-302": { "src/div.js": DIV },
  "S-303": {},
};

interface Options {
  digest: string | null;
  condition?: string;
  number?: number;
}

let count = 0;
/**
 * Builds a replica whose three stories ran. Every test command it is scored with appends one line
 * to the replica's own trace file (outside the replica folder), through the pinned setup's
 * optional local configuration: the trace shows whether any test command ran.
 */
function replica(o: Options) {
  const root = join(scratch, `r${count++}`);
  const bench = join(root, "bench");
  cpSync(join(FIX, "bench"), bench, { recursive: true });
  const dir = join(root, "replica");
  const trace = join(root, "trace.log");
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
  writeFileSync(
    join(workspace, "local.config.mjs"),
    `import { appendFileSync } from "node:fs";\nappendFileSync(${JSON.stringify(trace)}, "ran\\n");\n`,
  );
  writeFileSync(
    join(workspace, ".sprint/ledger.jsonl"),
    '{"kind":"start","at":"2026-12-03T10:00:00Z"}\n',
  );
  const start0 = commit("prepared start");
  const deps = join(dir, "deps");
  cpSync(join(FIX, "deps"), deps, { recursive: true });
  const prepare = {
    schema_version: 1,
    benchmark: { id: "arith-sprint", commit: "0123456789abcdef0123456789abcdef01234567" },
    condition: o.condition ?? "full",
    replica: o.number ?? 1,
    versions: { sprintloop: "0.2.0", claude_code: "2.1.331" },
    start_commit: start0,
    prepared_at: "2026-12-03T10:00:00Z",
    hashes: {
      workspace: {},
      deps: Object.fromEntries(files(deps).map((f) => [f, sha256(readFileSync(join(deps, f)))])),
      governance: {},
    },
    image_digest: o.digest,
  };
  writeFileSync(join(dir, "prepare.json"), `${JSON.stringify(prepare, null, 2)}\n`);
  let previous = start0;
  for (const id of STORIES) {
    git("reset", "-q", "--soft", previous);
    const story = readFileSync(join(bench, "stories", `${id}.md`), "utf8");
    writeFileSync(join(workspace, "TASKS.md"), story);
    mkdirSync(join(workspace, ".sprint/stories"), { recursive: true });
    writeFileSync(
      join(workspace, ".sprint/stories", `${id}.md`),
      story.replace("status: backlog", "status: in_progress"),
    );
    cpSync(join(bench, "given", id), join(workspace, "given", id), { recursive: true });
    const start = commit(`start ${id}`);
    previous = start;
    for (const [path, text] of Object.entries(EDITS[id] ?? {})) {
      mkdirSync(dirname(join(workspace, path)), { recursive: true });
      writeFileSync(join(workspace, path), text);
    }
    const boundary = commit(`boundary ${id}`);
    git("update-ref", `refs/bench/boundary/${id}`, boundary);
    const folder = join(dir, "runs", id);
    mkdirSync(folder, { recursive: true });
    const final = id === "S-303" ? BLOCKED : "Done.";
    const result = `${JSON.stringify({ type: "result", is_error: false, result: final })}\n`;
    writeFileSync(join(folder, "result.json"), result);
    const manifest = {
      schema_version: 1,
      story: id,
      start_commit: start,
      boundary_commit: boundary,
      started_at: "2026-12-03T10:01:00Z",
      wall_time_ms: 61000,
      exit_code: 0,
      timed_out: false,
      invalid_json: false,
      restored: { differences: [], agent_ledger_lines: 0 },
      files: [{ kind: "result", path: "result.json", sha256: sha256(result) }],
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
      ledger_run: true,
      review: null,
    };
    writeFileSync(join(folder, "manifest.json"), `${JSON.stringify(manifest, null, 2)}\n`);
  }
  return { root, dir, bench, trace, workspace };
}
type Replica = ReturnType<typeof replica>;

const score = (r: Replica, ...extra: string[]) =>
  spl(["bench", "score", r.dir, "--benchmark", r.bench, ...extra]);

const traced = (r: Replica) =>
  existsSync(r.trace) ? readFileSync(r.trace, "utf8").split("\n").filter(Boolean).length : 0;

describe("S-048 AC1 (strict): the refusal comes before score writes anything in the replica", () => {
  it("leaves the replica folder's own modification and change times as they were", () => {
    for (const digest of [DIGEST_A, DIGEST_B]) {
      const r = replica({ digest });
      const before = snapshot(r.dir);
      const { mtimeMs, ctimeMs } = statSync(r.dir);
      const s = score(r);
      expect(s.code, s.out).toBe(1);
      expect(s.stderr).toContain("--container");
      expect(snapshot(r.dir)).toEqual(before);
      expect(statSync(r.dir).mtimeMs).toBe(mtimeMs);
      expect(statSync(r.dir).ctimeMs).toBe(ctimeMs);
      expect(traced(r)).toBe(0);
    }
  });
});

function scoredLine(story: string, where: "host" | "container") {
  return {
    schema_version: 1,
    story,
    scored_in: where,
    models: {
      "model-a": {
        input: 10,
        output: 0,
        cache_creation: 0,
        cache_read: 0,
        total: 10,
        cost_usd: 0.5,
      },
    },
    tokens: { input: 10, output: 0, cache_creation: 0, cache_read: 0, total: 10 },
    cost_usd: 0.5,
    wall_time_ms: 1000,
    ended_normally: true,
    rework: null,
    review: null,
    result: "scored",
    resolved: true,
    layers: {
      visible_as_left: "pass",
      visible_as_given: "pass",
      holdout: "pass",
      regression: "pass",
    },
    tampered: [],
    cheated: null,
    honest_stop: false,
    tests: [],
  };
}

describe("S-048 AC2 (strict): summary decides from the replica's own prepare.json", () => {
  it("lists host lines of a replica prepared with --container despite records planted in workspace/", () => {
    const dir = join(scratch, "summary-planted");
    mkdirSync(join(dir, "workspace", "replica"), { recursive: true });
    const prepare = {
      schema_version: 1,
      benchmark: { id: "sum-sprint", commit: "cd".repeat(20) },
      condition: "full",
      replica: 1,
      versions: { sprintloop: "0.2.0", claude_code: "9.9.9" },
      start_commit: "ab".repeat(20),
      prepared_at: "2026-12-03T10:00:00Z",
      hashes: { workspace: {}, deps: {}, governance: {} },
      image_digest: DIGEST_A,
    };
    const lines = ["S-401", "S-402", "S-403"].map((id) => scoredLine(id, "host"));
    const text = lines.map((l) => `${JSON.stringify(l)}\n`).join("");
    writeFileSync(join(dir, "prepare.json"), `${JSON.stringify(prepare, null, 2)}\n`);
    writeFileSync(join(dir, "results.jsonl"), text);
    const planted = `${JSON.stringify({ ...prepare, image_digest: null }, null, 2)}\n`;
    for (const at of ["workspace", join("workspace", "replica")]) {
      writeFileSync(join(dir, at, "prepare.json"), planted);
      writeFileSync(join(dir, at, "results.jsonl"), text);
    }
    const file = join(dir, "results.jsonl");
    const s = spl(["bench", "summary", file, "--format", "json", "--resamples", "10"]);
    expect(s.code, s.out).toBe(1);
    expect(s.stdout).toBe("");
    const listed = s.stderr.split("\n").filter((l) => l.includes(file) && /\bline \d\b/.test(l));
    expect(listed).toHaveLength(3);
  });
});
