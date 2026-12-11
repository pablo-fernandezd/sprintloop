// Reviewer-written strict acceptance tests for S-048 (ADR 0008), round 1, clean-context review.
// They assert only what S-048's criteria already require, where the locked tests let a mutant
// through:
// - AC1 "writes nothing": the refusal leaves the replica folder itself untouched, so no temporary
//   folder is made and removed before it;
// - AC1 "says that the replica is scored with --container": the refusal's own text says so;
// - AC1 "the flag's help says so" and AC3 "documented for stub replicas only": the help and every
//   docs/bench paragraph that names the flag say "stub" in their own words, not only in its name;
// - AC2: the summary decides from the replica's own prepare.json, never from one in workspace/.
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
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { afterAll, describe, expect, it, vi } from "vitest";

const FIX = resolve("tests/fixtures/locked/S-048");
const CLI = resolve("dist/cli.js");
const FLAG = "--stub-agent-on-host";
const STORIES = ["S-301", "S-302", "S-303"];
const DIGEST_A = `sha256:${"a1".repeat(32)}`;
const DIGEST_B = `sha256:${"b2".repeat(32)}`;
vi.setConfig({ testTimeout: 120_000, hookTimeout: 240_000 });
const scratch = mkdtempSync(join(tmpdir(), "s048c1-"));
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
// biome-ignore lint/suspicious/noExplicitAny: result lines are compared field by field.
type Line = Record<string, any>;

/** The folder's own times, set to a fixed past value: any entry made or removed in it moves them. */
const PAST = new Date("2026-01-02T03:04:05Z");
function pin(dir: string) {
  utimesSync(dir, PAST, PAST);
  return lstatSync(dir).mtimeMs;
}
/** The text of the problem line that names prepare.json, after the path. */
const refusal = (stderr: string) =>
  stderr
    .split("\n")
    .filter((l) => l.includes("prepare.json"))
    .map((l) => l.slice(l.indexOf("prepare.json") + "prepare.json".length))
    .join("\n");

describe("S-048 AC1 (strict): the refusal writes nothing at all and says to score with --container", () => {
  it("leaves the replica folder itself untouched for two such replicas: no folder made and removed", () => {
    for (const digest of [DIGEST_A, DIGEST_B]) {
      const r = replica({ digest, condition: digest === DIGEST_A ? "full" : "baseline" });
      const before = snapshot(r.dir);
      const mtime = pin(r.dir);
      const s = score(r);
      expect(s.code, s.out).toBe(1);
      expect(lstatSync(r.dir).mtimeMs, "an entry was made or removed in the replica").toBe(mtime);
      expect(snapshot(r.dir)).toEqual(before);
    }
  });

  it("says in the refusal itself that the replica is scored with --container", () => {
    for (const digest of [DIGEST_A, DIGEST_B]) {
      const r = replica({ digest });
      const s = score(r);
      expect(s.code, s.out).toBe(1);
      const text = refusal(s.stderr);
      expect(text, s.stderr).toMatch(/scor[^\n]*--container/i);
    }
  });

  it(`says in ${FLAG}'s own help text, not only its name, that it is for a stub agent's replica`, () => {
    const h = spl(["bench", "score", "--help"]);
    expect(h.code, h.out).toBe(0);
    const lines = h.stdout.split("\n");
    const at = lines.findIndex((l) => l.includes(FLAG));
    expect(at).toBeGreaterThan(-1);
    const next = lines.findIndex((l, i) => i > at && /^\s+-/.test(l));
    const text = lines
      .slice(at, next === -1 ? undefined : next)
      .join(" ")
      .replaceAll(FLAG, "");
    expect(text).toMatch(/stub/i);
  });
});

describe("S-048 AC3 (strict): docs/bench says in words that the opt-in is for stub replicas only", () => {
  it(`says "stub" in every paragraph that names ${FLAG}, apart from the flag's own name`, () => {
    const docs = resolve("docs/bench");
    const paras = readdirSync(docs, { recursive: true, encoding: "utf8" })
      .filter((f) => f.endsWith(".md"))
      .flatMap((f) =>
        readFileSync(join(docs, f), "utf8")
          .split(/\n\s*\n/)
          .filter((p) => p.includes(FLAG))
          .map((p) => ({ f, p })),
      );
    expect(paras.length).toBeGreaterThan(0);
    for (const { f, p } of paras) expect(p.replaceAll(FLAG, ""), f).toMatch(/stub/i);
  });
});

// AC2: replicas are a prepare.json and a results.jsonl, as S-032's tests build them.
function scoredLine(story: string, where: "host" | "container"): Line {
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
let summaries = 0;
function summaryReplica(digest: string | null, condition: string, lines: Line[]) {
  const dir = join(scratch, `summary-${summaries++}`);
  mkdirSync(join(dir, "workspace"), { recursive: true });
  const prepare = {
    schema_version: 1,
    benchmark: { id: "sum-sprint", commit: "cd".repeat(20) },
    condition,
    replica: 1,
    versions: { sprintloop: "0.2.0", claude_code: "9.9.9" },
    start_commit: "ab".repeat(20),
    prepared_at: "2026-12-03T10:00:00Z",
    hashes: { workspace: {}, deps: {}, governance: {} },
    image_digest: digest,
  };
  writeFileSync(join(dir, "prepare.json"), `${JSON.stringify(prepare, null, 2)}\n`);
  // A record in the workspace says the opposite: it must not be read.
  const planted = { ...prepare, image_digest: digest === null ? DIGEST_B : null };
  writeFileSync(join(dir, "workspace", "prepare.json"), `${JSON.stringify(planted, null, 2)}\n`);
  writeFileSync(join(dir, "results.jsonl"), lines.map((l) => `${JSON.stringify(l)}\n`).join(""));
  return join(dir, "results.jsonl");
}

describe("S-048 AC2 (strict): summary decides from the replica's own prepare.json only", () => {
  it("lists host lines of two replicas prepared with --container whose workspace holds a record with no image", () => {
    const a = summaryReplica(DIGEST_A, "full", [
      scoredLine("S-401", "container"),
      scoredLine("S-402", "host"),
    ]);
    const b = summaryReplica(DIGEST_B, "baseline", [
      scoredLine("S-401", "host"),
      scoredLine("S-402", "container"),
    ]);
    const s = spl(["bench", "summary", a, b, "--format", "json"]);
    expect(s.code, s.out).toBe(1);
    expect(s.stdout).toBe("");
    const listed = s.stderr
      .split("\n")
      .filter((l) => l.includes("results.jsonl") && /line \d+/.test(l));
    expect(listed.filter((l) => l.includes(a) && /\bline 2\b/.test(l))).toHaveLength(1);
    expect(listed.filter((l) => l.includes(b) && /\bline 1\b/.test(l))).toHaveLength(1);
    expect(listed).toHaveLength(2);
  });

  it("still summarises host lines of a replica prepared without --container whose workspace claims an image", () => {
    const host = summaryReplica(null, "full", [
      scoredLine("S-401", "host"),
      scoredLine("S-402", "host"),
    ]);
    const s = spl(["bench", "summary", host, "--format", "json", "--resamples", "10"]);
    expect(s.code, s.out).toBe(0);
    const out = JSON.parse(s.stdout) as { rows: Line[] };
    expect(out.rows.map((r) => [r.condition, r.stories])).toEqual([["full", 2]]);
  });
});
