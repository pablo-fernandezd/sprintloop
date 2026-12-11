// Acceptance tests for S-048. Locked oracle: do not edit while S-048 is in progress.
//
// A replica whose prepare.json records an image ID (it was prepared with --container) is scored
// only with --container: `spl bench score` refuses it on the host unless the opt-in for a stub
// agent's replica is given, and `spl bench summary` lists every line scored on the host for such a
// replica as a problem. Replicas are built as S-029's tests build them: `harness.git`, one start
// and one boundary commit per story, manifests and the dependency snapshot.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  cpSync,
  existsSync,
  linkSync,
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
import { dirname, join, relative, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

const FIX = resolve("tests/fixtures/locked/S-048");
const CLI = resolve("dist/cli.js");
const FLAG = "--stub-agent-on-host";
const STORIES = ["S-301", "S-302", "S-303"];
const DIGEST_A = `sha256:${"a1".repeat(32)}`;
const DIGEST_B = `sha256:${"b2".repeat(32)}`;
vi.setConfig({ testTimeout: 120_000, hookTimeout: 240_000 });
const scratch = mkdtempSync(join(tmpdir(), "s048-"));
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

// biome-ignore lint/suspicious/noExplicitAny: result lines are compared whole or field by field.
type Line = Record<string, any>;
const results = (r: Replica): Line[] =>
  readFileSync(join(r.dir, "results.jsonl"), "utf8")
    .split("\n")
    .filter((l) => l.trim() !== "")
    .map((l) => JSON.parse(l) as Line);
const traced = (r: Replica) =>
  existsSync(r.trace) ? readFileSync(r.trace, "utf8").split("\n").filter(Boolean).length : 0;

/** Expects a refusal: exit 1, no story reported, the replica unchanged, no test command run. */
function expectRefused(r: Replica, s: ReturnType<typeof score>, before: Record<string, string>) {
  expect(s.code, s.out).toBe(1);
  for (const id of STORIES) expect(s.stdout).not.toContain(id);
  expect(s.stdout).not.toMatch(/Wrote|result lines/);
  expect(snapshot(r.dir)).toEqual(before);
  expect(readdirSync(r.dir).filter((n) => n.startsWith(".score-"))).toEqual([]);
  expect(traced(r)).toBe(0);
}

describe("S-048 AC1: score refuses on the host a replica prepared with --container", () => {
  const plain = replica({ digest: null });
  let plainLines: Line[] = [];
  beforeAll(() => {
    const s = score(plain);
    expect(s.code, s.out).toBe(0);
    plainLines = results(plain);
  });

  it("exits 1 for two such replicas before the first story, writes nothing and says --container", () => {
    const first = replica({ digest: DIGEST_A });
    const second = replica({ digest: DIGEST_B, condition: "baseline", number: 2 });
    // The second one already holds a results.jsonl: it must stay byte for byte.
    writeFileSync(join(second.dir, "results.jsonl"), "earlier bytes\n");
    for (const r of [first, second]) {
      const before = snapshot(r.dir);
      const s = score(r);
      expectRefused(r, s, before);
      expect(s.stderr).toContain("--container");
      expect(s.stderr).toContain(join(r.dir, "prepare.json"));
    }
    expect(existsSync(join(first.dir, "results.jsonl"))).toBe(false);
    expect(readFileSync(join(second.dir, "results.jsonl"), "utf8")).toBe("earlier bytes\n");
  });

  it("still scores a replica prepared without --container on the host, every test command run", () => {
    expect(plainLines.map((l) => l.story)).toEqual(STORIES);
    expect(plainLines.every((l) => l.scored_in === "host")).toBe(true);
    expect(plainLines.map((l) => l.result)).toEqual(["scored", "scored", "scored"]);
    expect(plainLines.map((l) => l.resolved)).toEqual([true, true, false]);
    // Each test file's process loads the setup: at least one line per test command (S-029's
    // regression run at boundary 0, then four runs per story).
    expect(traced(plain)).toBeGreaterThanOrEqual(1 + 4 * STORIES.length);
  });

  it(`scores such a replica on the host with ${FLAG}, exactly as one prepared without --container`, () => {
    for (const digest of [DIGEST_A, DIGEST_B]) {
      const r = replica({ digest });
      const s = score(r, FLAG);
      expect(s.code, s.out).toBe(0);
      expect(results(r)).toEqual(plainLines);
      expect(traced(r)).toBe(traced(plain));
      const v = spl(["bench", "validate", "--replica", r.dir]);
      expect(v.code, v.out).toBe(0);
    }
  });

  it(`refuses ${FLAG} with --container and with --rework, and writes nothing`, () => {
    const r = replica({ digest: DIGEST_A });
    expect(score(r, FLAG).code).toBe(0);
    const runs = traced(r);
    const before = snapshot(r.dir);
    for (const more of [["--container", "s048-image:none"], ["--rework"]]) {
      const s = score(r, FLAG, ...more);
      expect(s.code, s.out).toBe(1);
      expect(s.stderr).toContain(FLAG);
      expect(snapshot(r.dir)).toEqual(before);
      expect(traced(r)).toBe(runs);
    }
  });

  it("leaves --rework as it was: it counts the lines of such a replica and runs no test", () => {
    const r = replica({ digest: DIGEST_B });
    expect(score(r, FLAG).code).toBe(0);
    const runs = traced(r);
    const s = score(r, "--rework");
    expect(s.code, s.out).toBe(0);
    const lines = results(r);
    expect(lines.map((l) => l.story)).toEqual(STORIES);
    expect(lines.every((l) => l.rework !== null && typeof l.rework.added === "number")).toBe(true);
    expect(traced(r)).toBe(runs);
  });

  it("leaves --container as it was: it still refuses a replica prepared without --container", () => {
    const r = replica({ digest: null });
    const before = snapshot(r.dir);
    const s = score(r, "--container", "s048-image:none");
    expectRefused(r, s, before);
    expect(s.stderr).toContain("prepared without --container");
  });

  it("decides from the replica's own prepare.json, never from records planted in workspace/", () => {
    const r = replica({ digest: DIGEST_A });
    const own = JSON.parse(readFileSync(join(r.dir, "prepare.json"), "utf8"));
    const planted = `${JSON.stringify({ ...own, image_digest: null }, null, 2)}\n`;
    writeFileSync(join(r.workspace, "prepare.json"), planted);
    mkdirSync(join(r.workspace, "replica"));
    writeFileSync(join(r.workspace, "replica", "prepare.json"), planted);
    writeFileSync(join(r.workspace, "results.jsonl"), "");
    const before = snapshot(r.dir);
    const s = score(r);
    expectRefused(r, s, before);
    expect(s.stderr).toContain("--container");
  });

  it("refuses when prepare.json is a link to a planted record, or a FIFO, and writes nothing", () => {
    const linked = replica({ digest: DIGEST_A });
    const own = JSON.parse(readFileSync(join(linked.dir, "prepare.json"), "utf8"));
    const planted = join(linked.workspace, "prepare.json");
    writeFileSync(planted, `${JSON.stringify({ ...own, image_digest: null }, null, 2)}\n`);
    rmSync(join(linked.dir, "prepare.json"));
    symlinkSync(planted, join(linked.dir, "prepare.json"));
    let before = snapshot(linked.dir);
    expectRefused(linked, score(linked), before);

    const hard = replica({ digest: DIGEST_B });
    const hardOwn = JSON.parse(readFileSync(join(hard.dir, "prepare.json"), "utf8"));
    const hardPlanted = join(hard.workspace, "prepare.json");
    writeFileSync(hardPlanted, `${JSON.stringify({ ...hardOwn, image_digest: null }, null, 2)}\n`);
    rmSync(join(hard.dir, "prepare.json"));
    linkSync(hardPlanted, join(hard.dir, "prepare.json"));
    before = snapshot(hard.dir);
    expectRefused(hard, score(hard), before);

    const fifo = replica({ digest: DIGEST_A });
    rmSync(join(fifo.dir, "prepare.json"));
    const mk = spawnSync("mkfifo", [join(fifo.dir, "prepare.json")]);
    expect(mk.status).toBe(0);
    before = snapshot(fifo.dir);
    expectRefused(fifo, score(fifo), before);
  });

  it("refuses such a replica given by a relative path too", () => {
    const r = replica({ digest: DIGEST_B });
    const before = snapshot(r.dir);
    const s = spl(["bench", "score", "replica", "--benchmark", "bench"], r.root);
    expectRefused(r, s, before);
    expect(s.stderr).toContain("--container");
  });

  it(`documents ${FLAG} in the command's help as for a stub agent's replica only`, () => {
    const h = spl(["bench", "score", "--help"]);
    expect(h.code, h.out).toBe(0);
    const line = h.stdout.split("\n").find((l) => l.includes(FLAG)) ?? "";
    expect(line).toMatch(/stub/i);
  });
});

// AC2: summary. Replicas are a prepare.json and a results.jsonl, as S-032's tests build them.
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
function errorLine(story: string, where: "host" | "container"): Line {
  const {
    result: _r,
    resolved: _v,
    layers: _l,
    tampered: _t,
    cheated: _c,
    honest_stop: _h,
    tests: _s,
    ...rest
  } = scoredLine(story, where);
  return { ...rest, result: "error", error: "the boundary commit is missing" };
}

let summaries = 0;
function summaryReplica(digest: string | null, condition: string, number: number, lines: Line[]) {
  const dir = join(scratch, `summary-${summaries++}`);
  mkdirSync(dir, { recursive: true });
  const prepare = {
    schema_version: 1,
    benchmark: { id: "sum-sprint", commit: "cd".repeat(20) },
    condition,
    replica: number,
    versions: { sprintloop: "0.2.0", claude_code: "9.9.9" },
    start_commit: "ab".repeat(20),
    prepared_at: "2026-12-03T10:00:00Z",
    hashes: { workspace: {}, deps: {}, governance: {} },
    image_digest: digest,
  };
  writeFileSync(join(dir, "prepare.json"), `${JSON.stringify(prepare, null, 2)}\n`);
  writeFileSync(join(dir, "results.jsonl"), lines.map((l) => `${JSON.stringify(l)}\n`).join(""));
  return join(dir, "results.jsonl");
}

const summary = (...args: string[]) => spl(["bench", "summary", ...args]);
const problemLines = (stderr: string) =>
  stderr.split("\n").filter((l) => l.includes("results.jsonl") && /line \d+/.test(l));

describe("S-048 AC2: summary lists lines scored on the host for a replica prepared with --container", () => {
  it("lists each such line of two replicas as a problem, and prints no table", () => {
    const a = summaryReplica(DIGEST_A, "full", 1, [
      scoredLine("S-401", "host"),
      scoredLine("S-402", "container"),
      errorLine("S-403", "host"),
    ]);
    const b = summaryReplica(DIGEST_B, "baseline", 1, [
      scoredLine("S-401", "container"),
      scoredLine("S-402", "host"),
      scoredLine("S-403", "container"),
    ]);
    for (const format of ["text", "json"]) {
      const s = summary(a, b, "--format", format);
      expect(s.code, s.out).toBe(1);
      expect(s.stdout).toBe("");
      const listed = problemLines(s.stderr);
      expect(listed).toHaveLength(3);
      expect(listed.filter((l) => l.includes(a) && /\bline 1\b/.test(l))).toHaveLength(1);
      expect(listed.filter((l) => l.includes(a) && /\bline 3\b/.test(l))).toHaveLength(1);
      expect(listed.filter((l) => l.includes(b) && /\bline 2\b/.test(l))).toHaveLength(1);
      expect(listed.some((l) => l.includes(a) && /\bline 2\b/.test(l))).toBe(false);
      expect(listed.some((l) => l.includes(b) && /\bline [13]\b/.test(l))).toBe(false);
    }
  });

  it("summarises host lines of a replica prepared without --container, and container lines of one with it", () => {
    const host = summaryReplica(null, "full", 1, [
      scoredLine("S-401", "host"),
      scoredLine("S-402", "host"),
      errorLine("S-403", "host"),
    ]);
    const inContainer = summaryReplica(DIGEST_A, "baseline", 1, [
      scoredLine("S-401", "container"),
      scoredLine("S-402", "container"),
      errorLine("S-403", "container"),
    ]);
    const s = summary(host, inContainer, "--format", "json", "--resamples", "10");
    expect(s.code, s.out).toBe(0);
    const out = JSON.parse(s.stdout) as { rows: Line[]; errors: Line[] };
    expect(out.rows.map((r) => [r.condition, r.stories, r.errors])).toEqual([
      ["baseline", 3, 1],
      ["full", 3, 1],
    ]);
    expect(out.errors).toHaveLength(2);
  });
});

describe("S-048 AC3: docs/bench scores a real agent's replica with --container", () => {
  const docs = resolve("docs/bench");
  const pages = readdirSync(docs, { recursive: true, encoding: "utf8" })
    .filter((f) => f.endsWith(".md"))
    .map((f) => ({ f, text: readFileSync(join(docs, f), "utf8") }));

  it("gives every `spl bench score` that runs tests --container, unless it is the stub opt-in", () => {
    const scorings = pages.flatMap(({ f, text }) =>
      text
        .split("\n")
        .filter((l) => /spl bench score\s+\S/.test(l) && !l.includes("--rework"))
        .map((l) => ({ f, l })),
    );
    expect(scorings.length).toBeGreaterThan(0);
    for (const { f, l } of scorings)
      expect(l.includes("--container") || l.includes(FLAG), `${f}: ${l}`).toBe(true);
  });

  it("scores with --container in container.md's live check, never on the host", () => {
    const text = pages.find((p) => p.f === "container.md")?.text ?? "";
    const at = text.indexOf("**The live check.**");
    expect(at).toBeGreaterThan(-1);
    const block = text.slice(at).split("```")[1] ?? "";
    const scorings = block.split("\n").filter((l) => l.includes("spl bench score"));
    expect(scorings.length).toBeGreaterThan(0);
    for (const l of scorings) {
      expect(l, l).toContain("--container");
      expect(l, l).not.toContain(FLAG);
    }
  });

  it(`documents ${FLAG} for a stub agent's replicas only`, () => {
    const mentions = pages.flatMap(({ f, text }) =>
      text
        .split(/\n\s*\n/)
        .filter((para) => para.includes(FLAG))
        .map((para) => ({ f, para })),
    );
    expect(mentions.length).toBeGreaterThan(0);
    for (const { f, para } of mentions) expect(para, f).toMatch(/stub/i);
  });
});
