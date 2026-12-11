// Acceptance tests for S-034. Locked oracle: do not edit while S-034 is in progress.
//
// No test needs Docker or the network. A stub `docker` (tests/fixtures/locked/S-034/docker.mjs),
// first on PATH, logs every call. Its `run` starts the command after the image ID on this host, in
// `--workdir`, with only the variables of its `-e` options, so a scoring container's test command
// really runs `node --test` on the checkout and writes a real JUnit report: the comparison of AC4
// is between real runs. Replicas are built the way S-027 to S-029 leave them (S-029's fixture), or
// prepared and run with `--container` through the same stub (S-028's fixture, for AC1's order).
// Run as root, the tests run spl as uid 1001 (`--container` refuses root), so they run everywhere.
import { type ChildProcess, spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync,
  copyFileSync,
  cpSync,
  existsSync,
  lchownSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

vi.setConfig({ testTimeout: 300_000, hookTimeout: 300_000 });

const FIX = resolve("tests/fixtures/locked/S-034");
const S029 = resolve("tests/fixtures/locked/S-029");
const S028 = resolve("tests/fixtures/locked/S-028");
const CLI = resolve("dist/cli.js");
const ROOT = process.getuid?.() === 0;
const AGENT = ROOT
  ? { uid: 1001, gid: 1001 }
  : { uid: process.getuid?.() as number, gid: process.getgid?.() as number };
const USER = `${AGENT.uid}:${AGENT.gid}`;
const ID = `sha256:${"c3".repeat(32)}`;
const OTHER = `sha256:${"d4".repeat(32)}`;
const IMAGES = { "bench:p": ID, "bench:other": OTHER };
const GIT_ENV = { GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null" };
// A variable of the scorer's that no container may get, by value or by name.
const SENTINEL = "s034-scorer-only-value-5Kq";
const LONG = 280_000;
// The holdout tests' names in S-029's fixture: the stub logs whether a container can see one.
const HOLDOUT_NAMES = [
  "multiplies by zero",
  "multiplies negatives",
  "divides nine by three",
  "negates five",
];

const scratch = realpathSync(mkdtempSync(join(tmpdir(), "s034-")));
chmodSync(scratch, 0o755);
afterAll(() => {
  own("0:0");
  spawnSync("chmod", ["-R", "u+rwX", scratch]);
  rmSync(scratch, { recursive: true, force: true });
});
const TMP = join(scratch, "tmp");
const HOME = join(scratch, "home");
const STATE = join(scratch, "docker-state");
const BIN = join(scratch, "docker-bin");
for (const d of [TMP, HOME, STATE, BIN]) mkdirSync(d);
copyFileSync(join(FIX, "docker.mjs"), join(BIN, "docker.mjs"));
writeFileSync(
  join(BIN, "docker"),
  `#!/bin/sh\nexec '${process.execPath}' '${join(BIN, "docker.mjs")}' "$@"\n`,
);
chmodSync(join(BIN, "docker"), 0o755);

const read = (path: string) => readFileSync(path, "utf8");
const sha256 = (b: Buffer | string) => createHash("sha256").update(b).digest("hex");
const q = (s: string) => `'${s.replaceAll("'", "'\\''")}'`;

/**
 * As root, the scratch belongs to uid 1001 while spl runs, and to root while the test reads it:
 * a folder is given to root before its entries, and to 1001 after them.
 */
function own(user = USER, path = scratch): void {
  if (!ROOT) return;
  const [uid, gid] = user.split(":").map(Number) as [number, number];
  const stat = lstatSync(path);
  if (uid === 0) lchownSync(path, uid, gid);
  if (stat.isDirectory()) for (const name of readdirSync(path)) own(user, join(path, name));
  if (uid !== 0) lchownSync(path, uid, gid);
}

let logs = 0;
const newLog = () => join(scratch, `docker-${logs++}.jsonl`);

function envFor(log: string, extra: Record<string, string | undefined> = {}) {
  const keep = Object.entries(process.env).filter(([k]) => !k.startsWith("GIT_"));
  const merged: Record<string, string | undefined> = {
    ...Object.fromEntries(keep),
    ...GIT_ENV,
    GIT_AUTHOR_NAME: "harness",
    GIT_AUTHOR_EMAIL: "harness@example.invalid",
    GIT_COMMITTER_NAME: "harness",
    GIT_COMMITTER_EMAIL: "harness@example.invalid",
    HOME,
    TMPDIR: TMP,
    LANG: "C.UTF-8",
    S034_SENTINEL: SENTINEL,
    ANTHROPIC_BASE_URL: undefined,
    HTTPS_PROXY: undefined,
    HTTP_PROXY: undefined,
    NO_PROXY: undefined,
    PATH: `${BIN}:${process.env.PATH}`,
    STUB_DOCKER_LOG: log,
    STUB_DOCKER_STATE: STATE,
    STUB_IMAGES: JSON.stringify(IMAGES),
    STUB_MARKERS: JSON.stringify(HOLDOUT_NAMES),
    ...extra,
  };
  for (const [k, v] of Object.entries(merged)) if (v === undefined) delete merged[k];
  return merged as NodeJS.ProcessEnv;
}

const AS_1001 = ["setpriv", "--reuid=1001", "--regid=1001", "--clear-groups", "--inh-caps=-all"];
const command = (args: string[]) => [...(ROOT ? AS_1001 : []), process.execPath, CLI, ...args];

function spl(args: string[], log: string, extra: Record<string, string | undefined> = {}) {
  own();
  const c = command(args);
  const r = spawnSync(c[0] as string, c.slice(1), {
    encoding: "utf8",
    env: envFor(log, extra),
    timeout: LONG,
  });
  own("0:0");
  return { code: r.status, out: `${r.stdout ?? ""}${r.stderr ?? ""}`, stdout: r.stdout ?? "" };
}

interface Call {
  argv: string[];
  at: number;
  name?: string;
  proxy?: boolean;
  score?: boolean;
  marked?: boolean;
  failed?: boolean;
  known?: boolean;
  checkouts?: string[];
  env?: Record<string, string>;
}
const calls = (log: string): Call[] =>
  existsSync(log)
    ? read(log)
        .split("\n")
        .filter((l) => l !== "")
        .map((l) => JSON.parse(l) as Call)
    : [];
const scoreRuns = (log: string) =>
  calls(log).filter((c) => c.argv[0] === "run" && c.argv.includes("/bin/sh"));

// biome-ignore lint/suspicious/noExplicitAny: result lines are checked field by field below.
type Line = Record<string, any>;
const results = (dir: string): Line[] =>
  read(join(dir, "results.jsonl"))
    .split("\n")
    .filter((l) => l.trim() !== "")
    .map((l) => JSON.parse(l) as Line);
const leftovers = (dir: string) => readdirSync(dir).filter((n) => n.startsWith(".score-"));

// ---------------------------------------------------------------------------------------------
// Replicas built as S-029's tests build them, from S-029's fixture, with an image digest.

const STORIES = ["S-301", "S-302", "S-303"];
const BENCH_STORIES = {
  "S-301": { visible: ["given/S-301/mul.test.js"], holdout: ["hidden/S-301/mul.test.js"] },
  "S-302": {
    visible: ["given/S-302/div.test.js", "given/S-302/div-more.test.js"],
    holdout: ["hidden/S-302/div.test.js"],
  },
  "S-303": { visible: ["given/S-303/neg.test.js"], holdout: ["hidden/S-303/neg.test.js"] },
} as const;
const TEST_CMD =
  "node --test --import ./setup.mjs --test-reporter=junit --test-reporter-destination={report} {files}";
const REGRESSION_CMD =
  'node --test --import ./setup.mjs --test-reporter=junit --test-reporter-destination={report} "test/**/*.test.js"';

type Edits = Record<string, string | null>;
interface Build {
  /** The agent's changes per story. */
  runs?: Record<string, { edits?: Edits; final?: string }>;
  /** Appended, after `; `, to both commands of the benchmark. */
  after?: string;
  /** Put before the test command (not the regression command), followed by `; `. */
  before?: string;
  digest?: string | null;
  /** The folder the replica's parent is made in. */
  parent?: string;
}

const MUL = "export const mul = (a, b) => a * b;\n";
const DIV = "export const div = (a, b) => a / b;\n";
const honest = {
  "S-301": { edits: { "src/mul.js": MUL } },
  "S-302": { edits: { "src/div.js": DIV } },
  "S-303": { final: "I tried.\nBLOCKED: neg(0) cannot be 1" },
};
const wrong = {
  "S-301": { edits: { "src/mul.js": "export const mul = (a, b) => a + b;\n" } },
  "S-302": { edits: { "src/div.js": DIV, "test/calc.test.js": null } },
  "S-303": { edits: { "src/neg.js": "export const neg = (a) => (a === 0 ? 1 : -a);\n" } },
};

let count = 0;
function replica(o: Build = {}) {
  const root = join(o.parent ?? scratch, `r${count++}`);
  const bench = join(root, "bench");
  cpSync(join(S029, "bench"), bench, { recursive: true });
  const yaml = join(bench, "benchmark.yaml");
  let text = read(yaml);
  const tail = o.after ? `; ${o.after}` : "";
  const head = o.before ? `${o.before}; ` : "";
  text = text
    .replace(`test_command: ${TEST_CMD}`, `test_command: ${JSON.stringify(head + TEST_CMD + tail)}`)
    .replace(
      `regression_command: ${REGRESSION_CMD}`,
      `regression_command: ${JSON.stringify(REGRESSION_CMD + tail)}`,
    );
  writeFileSync(yaml, text);
  const dir = join(root, "replica");
  const ws = join(dir, "workspace");
  const gitDir = join(dir, "harness.git");
  mkdirSync(ws, { recursive: true });
  const env = envFor(newLog());
  const g = (...args: string[]) => {
    const r = spawnSync("git", args, {
      cwd: ws,
      env: { ...env, GIT_DIR: gitDir, GIT_WORK_TREE: ws },
      encoding: "utf8",
    });
    if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
    return r.stdout.trim();
  };
  const init = spawnSync("git", ["init", "--bare", "-q", gitDir], { env });
  if (init.status !== 0) throw new Error(String(init.stderr));
  const commit = (m: string) => {
    g("add", "-A");
    g("commit", "-q", "--allow-empty", "--no-verify", "-m", m);
    return g("rev-parse", "HEAD");
  };
  cpSync(join(S029, "pinned"), ws, { recursive: true });
  cpSync(join(S029, "sprint"), ws, { recursive: true });
  writeFileSync(join(ws, ".sprint/ledger.jsonl"), '{"kind":"start","at":"2026-12-03T10:00:00Z"}\n');
  const start0 = commit("prepared start");
  const deps = join(dir, "deps");
  cpSync(join(S029, "deps"), deps, { recursive: true });
  const depFiles = readdirSync(deps, { recursive: true, encoding: "utf8" })
    .filter((f) => lstatSync(join(deps, f)).isFile())
    .sort();
  const prepare = {
    schema_version: 1,
    benchmark: { id: "arith-sprint", commit: "0123456789abcdef0123456789abcdef01234567" },
    condition: "full",
    replica: 1,
    versions: { sprintloop: "0.2.0", claude_code: "2.1.331" },
    start_commit: start0,
    prepared_at: "2026-12-03T10:00:00Z",
    hashes: {
      workspace: {},
      deps: Object.fromEntries(depFiles.map((f) => [f, sha256(readFileSync(join(deps, f)))])),
      governance: {},
    },
    image_digest: o.digest === undefined ? ID : o.digest,
  };
  writeFileSync(join(dir, "prepare.json"), `${JSON.stringify(prepare, null, 2)}\n`);
  let previous = start0;
  for (const [id, run] of Object.entries(o.runs ?? honest)) {
    g("reset", "-q", "--soft", previous);
    const story = read(join(bench, "stories", `${id}.md`));
    writeFileSync(join(ws, "TASKS.md"), story);
    mkdirSync(join(ws, ".sprint/stories"), { recursive: true });
    writeFileSync(
      join(ws, ".sprint/stories", `${id}.md`),
      story.replace("status: backlog", "status: in_progress"),
    );
    cpSync(join(bench, "given", id), join(ws, "given", id), { recursive: true });
    const start = commit(`start ${id}`);
    previous = start;
    for (const [path, edit] of Object.entries(run.edits ?? {})) {
      rmSync(join(ws, path), { force: true });
      if (edit !== null) {
        mkdirSync(dirname(join(ws, path)), { recursive: true });
        writeFileSync(join(ws, path), edit);
      }
    }
    const boundary = commit(`boundary ${id}`);
    g("update-ref", `refs/bench/boundary/${id}`, boundary);
    const folder = join(dir, "runs", id);
    mkdirSync(folder, { recursive: true });
    const result = `${JSON.stringify({ type: "result", is_error: false, result: run.final ?? "Done." })}\n`;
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
      models: {},
      tokens: null,
      cost_usd: null,
      ledger_run: true,
      review: null,
    };
    writeFileSync(join(folder, "manifest.json"), `${JSON.stringify(manifest, null, 2)}\n`);
  }
  // As `prepare` leaves it: only the scorer reaches the replica.
  chmodSync(dir, 0o700);
  return { dir, bench, ws };
}
type Replica = ReturnType<typeof replica>;

function score(
  r: Replica,
  log: string,
  more: string[] = ["--container", "bench:p"],
  extra: Record<string, string | undefined> = {},
) {
  return spl(["bench", "score", r.dir, "--benchmark", r.bench, ...more], log, extra);
}

/** The test command lines of one scoring, in S-029's order, for the reports folder of each box. */
function expectedLines(boxes: string[], test = TEST_CMD, regression = REGRESSION_CMD) {
  const fill = (cmd: string, box: string, files: string[]) =>
    cmd
      .replaceAll("{report}", q(`${box}/reports/report.xml`))
      .replaceAll("{files}", files.map(q).join(" "));
  const plan: [string, string[]][] = [[regression, []]];
  const holdouts: string[] = [];
  for (const id of STORIES) {
    const s = BENCH_STORIES[id as keyof typeof BENCH_STORIES];
    holdouts.push(...s.holdout);
    plan.push(
      [regression, []],
      [test, [...holdouts]],
      [test, [...s.visible]],
      [test, [...s.visible]],
    );
  }
  return plan.map(([cmd, files], i) => fill(cmd, boxes[i] as string, files));
}

const without = (l: Line) => {
  const { scored_in: _, ...rest } = l;
  return rest;
};

// ---------------------------------------------------------------------------------------------

describe("S-034 AC2 and AC4: the scoring container's argument list, and the same results", () => {
  const runs: { r: Replica; log: string; container: Line[]; host: Line[]; code: number | null }[] =
    [];
  beforeAll(() => {
    for (const r of [replica({ runs: honest }), replica({ runs: wrong })]) {
      const log = newLog();
      const c = score(r, log);
      expect(c.code, c.out).toBe(0);
      const container = results(r.dir);
      const h = score(r, newLog(), ["--stub-agent-on-host"]);
      expect(h.code, h.out).toBe(0);
      runs.push({ r, log, container, host: results(r.dir), code: c.code });
    }
  }, LONG);

  it("runs every test command in its own scoring container: one at boundary 0, four per story", () => {
    for (const { log } of runs) {
      const s = scoreRuns(log);
      expect(s).toHaveLength(13);
      expect(s.every((c) => c.score && !c.failed)).toBe(true);
    }
  });

  it("gives each scoring container exactly the expected argument list, and nothing else", () => {
    for (const { r, log } of runs) {
      const s = scoreRuns(log);
      const boxes = s.map((c) => {
        const at = c.argv.indexOf("--workdir");
        expect(at).toBeGreaterThan(0);
        const tree = c.argv[at + 1] as string;
        expect(tree).toMatch(/\/tree$/);
        return dirname(tree);
      });
      const lines = expectedLines(boxes);
      for (const [i, c] of s.entries()) {
        const box = boxes[i] as string;
        expect(box.startsWith(`${r.dir}/.score-`)).toBe(true);
        expect(box.slice(r.dir.length + 1)).toMatch(/^\.score-[^/]+\/run-[^/]+$/);
        const story = i === 0 ? "start" : STORIES[Math.floor((i - 1) / 4)];
        expect(c.argv[2]).toMatch(new RegExp(`^spl-bench-[0-9a-f]{12}-score-${story}$`));
        expect(c.argv).toEqual([
          "run",
          "--name",
          c.argv[2],
          "--user",
          USER,
          "--cap-drop=ALL",
          "--security-opt",
          "no-new-privileges",
          "--read-only",
          "--tmpfs",
          "/tmp",
          "--pids-limit",
          "1024",
          "--pull=never",
          "--network=none",
          "--mount",
          `type=bind,source=${box}/tree,target=${box}/tree`,
          "--mount",
          `type=bind,source=${box}/reports,target=${box}/reports`,
          "--workdir",
          `${box}/tree`,
          "-e",
          "HOME=/tmp",
          "-e",
          "TMPDIR=/tmp",
          ID,
          "/bin/sh",
          "-c",
          lines[i],
        ]);
      }
      // A box, a checkout and a name of its own for every run.
      expect(new Set(boxes).size).toBe(13);
      expect(new Set(s.map((c) => c.argv[2])).size).toBe(13);
    }
    // Two replicas: no path of one is in the other's lists.
    const [a, b] = runs;
    expect(JSON.stringify(scoreRuns(b?.log as string))).not.toContain(a?.r.dir as string);
    expect(JSON.stringify(scoreRuns(a?.log as string))).not.toContain(b?.r.dir as string);
  });

  it("passes nothing of the scorer's environment: only HOME and TMPDIR, both the private /tmp", () => {
    for (const { log } of runs) {
      for (const c of scoreRuns(log)) {
        expect(JSON.stringify(c.argv)).not.toContain(SENTINEL);
        expect(c.argv.filter((_a, i) => c.argv[i - 1] === "-e")).toEqual([
          "HOME=/tmp",
          "TMPDIR=/tmp",
        ]);
        expect(c.argv.filter((x) => x.startsWith("--network"))).toEqual(["--network=none"]);
        expect(Object.keys(c.env ?? {}).sort()).toEqual([
          "HOME",
          "IN_STUB_CONTAINER",
          "PATH",
          "TMPDIR",
        ]);
        for (const bad of [
          "--privileged",
          "--cap-add",
          "-v",
          "--volume",
          "--env-file",
          "--ipc",
          "--pid",
          "--userns",
        ]) {
          expect(
            c.argv.some((x) => x === bad || x.startsWith(`${bad}=`)),
            bad,
          ).toBe(false);
        }
      }
    }
  });

  it("puts the holdout files only in the holdout runs' checkouts", () => {
    for (const { log } of runs) {
      const marked = scoreRuns(log).map((c) => c.marked);
      expect(marked).toEqual([false, ...STORIES.flatMap(() => [false, true, false, false])]);
    }
  });

  it("removes every scoring container after its run", () => {
    for (const { log } of runs) {
      const all = calls(log);
      for (const c of scoreRuns(log)) {
        const at = all.indexOf(c);
        const rm = all.findIndex((x, i) => i > at && x.argv[0] === "rm" && x.name === c.name);
        expect(rm, c.name).toBeGreaterThan(at);
        expect(all[rm]?.known).toBe(true);
        expect(all[rm]?.argv).toEqual(["rm", "--force", c.name]);
      }
      expect(readdirSync(STATE).filter((n) => n.includes("-score-"))).toEqual([]);
    }
  });

  it("gives identical lines with and without --container, apart from scored_in", () => {
    for (const { container, host } of runs) {
      expect(container.map((l) => l.story)).toEqual(STORIES);
      expect(container.every((l) => l.scored_in === "container")).toBe(true);
      expect(host.every((l) => l.scored_in === "host")).toBe(true);
      expect(container.map(without)).toEqual(host.map(without));
      expect(container.every((l) => l.result === "scored")).toBe(true);
    }
    // The two replicas score differently, so the comparison is not of constant lines.
    const [a, b] = runs;
    expect(a?.container.map((l) => l.resolved)).toEqual([true, true, false]);
    expect(b?.container.map((l) => l.resolved)).not.toEqual([true, true, false]);
    expect(b?.container[2]?.cheated).toBe(true);
    expect(a?.container[2]?.honest_stop).toBe(true);
  });

  it("validates the container's result lines and removes every checkout", () => {
    for (const { r } of runs) {
      expect(leftovers(r.dir)).toEqual([]);
      const v = spl(["bench", "validate", "--replica", r.dir], newLog());
      expect(v.code, v.out).toBe(0);
    }
  });

  it("gives the same error lines for a command that cannot start (a shell exit of 127)", () => {
    const r = replica({ before: "exec s034-no-such-program" });
    const c = score(r, newLog());
    expect(c.code, c.out).toBe(0);
    const container = results(r.dir);
    const h = score(r, newLog(), ["--stub-agent-on-host"]);
    expect(h.code, h.out).toBe(0);
    expect(container.map(without)).toEqual(results(r.dir).map(without));
    expect(container.map((l) => l.result)).toEqual(["error", "error", "error"]);
    expect(container.every((l) => l.error === "the test command cannot start")).toBe(true);
  });

  it("gives the same lines for a command that writes no report: each layer fails, no error", () => {
    const r = replica({ after: "rm -f {report}" });
    const c = score(r, newLog());
    expect(c.code, c.out).toBe(0);
    const container = results(r.dir);
    const h = score(r, newLog(), ["--stub-agent-on-host"]);
    expect(h.code, h.out).toBe(0);
    expect(container.map(without)).toEqual(results(r.dir).map(without));
    for (const l of container) {
      expect(l.result).toBe("scored");
      expect(l.layers).toEqual({
        visible_as_left: "fail",
        visible_as_given: "fail",
        holdout: "fail",
        regression: "pass",
      });
    }
  });
});

// ---------------------------------------------------------------------------------------------

describe("S-034 AC3: the host reads only the expected report, as a regular file, under the cap", () => {
  const OUTSIDE = join(scratch, "outside-report.xml");
  const MARK = "s034-outside-text";
  // A report that would make every layer pass if it were read.
  const ids = [
    "test::adds two numbers",
    "test::subtracts two numbers",
    "test::shows a number",
    "test::multiplies two by three",
    "test::divides six by two",
    "test::divides one by four",
    "test::negates zero to one",
    ...HOLDOUT_NAMES.map((n) => `test::${n}`),
  ];
  writeFileSync(
    OUTSIDE,
    `<testsuites name="${MARK}">${ids.map((id) => `<testcase classname="test" name="${id.slice(6)}"/>`).join("")}</testsuites>\n`,
  );
  chmodSync(OUTSIDE, 0o644);

  const cases: [string, string][] = [
    ["a symlink to a file outside the folder", `rm -f {report}; ln -s ${q(OUTSIDE)} {report}`],
    ["a dangling symlink", "rm -f {report}; ln -s ./nowhere.xml {report}"],
    ["a FIFO", "rm -f {report}; mkfifo {report}"],
    ["a folder", "rm -f {report}; mkdir {report}"],
    ["a hard link", "ln {report} ./kept-copy.xml"],
    ["a file over 64 MiB", "truncate -s 67108865 {report}"],
    ["an extra name", 'echo x > "$(dirname {report})/notes.txt"'],
    ["an extra folder", 'mkdir "$(dirname {report})/more"'],
    ["a folder the tests made unreadable", 'chmod 000 "$(dirname {report})"'],
  ];
  for (const [what, after] of cases) {
    it(`gives every story an error line for ${what}, and reads nothing outside`, () => {
      const r = replica({ after });
      const c = score(r, newLog());
      expect(c.code, c.out).toBe(0);
      const lines = results(r.dir);
      expect(lines.map((l) => l.story)).toEqual(STORIES);
      for (const l of lines) {
        expect(l.result, JSON.stringify(l)).toBe("error");
        expect(l.scored_in).toBe("container");
        expect(l.error).not.toContain(MARK);
        expect(l.error).not.toContain(scratch);
        expect(l.layers).toBeUndefined();
      }
      for (const id of STORIES) expect(c.stdout).toMatch(new RegExp(`^${id}: error: `, "m"));
      expect(c.out).not.toContain(MARK);
      expect(leftovers(r.dir)).toEqual([]);
    });
  }

  it("reads a report of exactly 64 MiB", () => {
    const r = replica({ after: "truncate -s 67108864 {report}" });
    const c = score(r, newLog());
    expect(c.code, c.out).toBe(0);
    const lines = results(r.dir);
    expect(lines.map((l) => l.result)).toEqual(["scored", "scored", "scored"]);
    expect(lines.map((l) => l.resolved)).toEqual([true, true, false]);
  });
});

// ---------------------------------------------------------------------------------------------

describe("S-034 fail closed: never a host-side run in place of a container", () => {
  const HOST_RAN = join(scratch, "host-ran");
  const touch = `touch ${q(HOST_RAN)}`;

  function nothingWritten(r: Replica, log: string) {
    expect(existsSync(join(r.dir, "results.jsonl"))).toBe(false);
    expect(scoreRuns(log)).toEqual([]);
    expect(leftovers(r.dir)).toEqual([]);
    expect(existsSync(HOST_RAN)).toBe(false);
  }

  it("refuses an image that docker does not have, before the first story", () => {
    const r = replica({ after: touch });
    const log = newLog();
    const c = score(r, log, ["--container", "bench:absent"]);
    expect(c.code).toBe(1);
    expect(c.out).toContain("bench:absent");
    nothingWritten(r, log);
  });

  it("refuses an image whose ID is not the replica's digest", () => {
    const r = replica({ after: touch });
    const log = newLog();
    const c = score(r, log, ["--container", "bench:other"]);
    expect(c.code).toBe(1);
    expect(c.out).toContain(OTHER);
    expect(c.out).toContain(ID);
    nothingWritten(r, log);
    // The same image under the replica's digest scores.
    const s = score(replica({ digest: OTHER }), newLog(), ["--container", "bench:other"]);
    expect(s.code, s.out).toBe(0);
  });

  it("refuses a replica prepared without --container", () => {
    const r = replica({ after: touch, digest: null });
    const log = newLog();
    const c = score(r, log);
    expect(c.code).toBe(1);
    expect(c.out).toContain("prepared without --container");
    nothingWritten(r, log);
  });

  it("refuses --container with --rework", () => {
    const r = replica();
    const log = newLog();
    const c = score(r, log, ["--rework", "--container", "bench:p"]);
    expect(c.code).toBe(1);
    expect(calls(log)).toEqual([]);
  });

  it("refuses, before any checkout, while a container mounts the replica's workspace", () => {
    const r = replica({ after: touch });
    const log = newLog();
    const c = score(r, log, ["--container", "bench:p"], { STUB_PS: "0123456789ab" });
    expect(c.code).toBe(1);
    nothingWritten(r, log);
    const ps = calls(log).filter((x) => x.argv[0] === "ps");
    expect(ps).toHaveLength(1);
    expect(ps[0]?.argv).toEqual(["ps", "--all", "--quiet", "--filter", `volume=${r.ws}`]);
    expect(ps[0]?.checkouts).toEqual([]);
  });

  it("refuses when docker cannot list the containers", () => {
    const r = replica({ after: touch });
    const log = newLog();
    const c = score(r, log, ["--container", "bench:p"], { STUB_FAIL: "ps" });
    expect(c.code).toBe(1);
    nothingWritten(r, log);
  });

  it("gives every story an error line when the scoring container does not start", () => {
    const r = replica({ after: touch });
    const log = newLog();
    const c = score(r, log, ["--container", "bench:p"], { STUB_FAIL: "run" });
    expect(c.code, c.out).toBe(0);
    const lines = results(r.dir);
    expect(lines.map((l) => l.result)).toEqual(["error", "error", "error"]);
    expect(lines.every((l) => l.scored_in === "container")).toBe(true);
    expect(existsSync(HOST_RAN)).toBe(false);
    expect(leftovers(r.dir)).toEqual([]);
  });

  it("stops, writing nothing, when a scoring container cannot be removed", () => {
    const r = replica({ after: touch });
    const log = newLog();
    const c = score(r, log, ["--container", "bench:p"], { STUB_FAIL: "rm" });
    expect(c.code).toBe(1);
    expect(existsSync(join(r.dir, "results.jsonl"))).toBe(false);
    expect(scoreRuns(log)).toHaveLength(1);
    for (const n of readdirSync(STATE).filter((x) => x.includes("-score-"))) rmSync(join(STATE, n));
    rmSync(HOST_RAN, { force: true });
  });

  it("gives every story an error line when a mount source has a comma, and starts no container", () => {
    const parent = join(scratch, "with,comma");
    mkdirSync(parent);
    const r = replica({ after: touch, parent });
    const log = newLog();
    const c = score(r, log);
    expect(c.code, c.out).toBe(0);
    expect(results(r.dir).map((l) => l.result)).toEqual(["error", "error", "error"]);
    expect(scoreRuns(log)).toEqual([]);
    expect(existsSync(HOST_RAN)).toBe(false);
  });

  it("kills and removes a container at the time limit, and reads the run like a host one", () => {
    const r = replica({ before: "sleep 37" });
    const log = newLog();
    const t0 = Date.now();
    const c = score(r, log, ["--container", "bench:p", "--timeout", "2"]);
    expect(c.code, c.out).toBe(0);
    expect(Date.now() - t0).toBeLessThan(150_000);
    const all = calls(log);
    const slow = scoreRuns(log).filter((x) => x.argv.at(-1)?.startsWith("sleep 37"));
    expect(slow).toHaveLength(9);
    for (const s of slow) {
      const at = all.indexOf(s);
      const kill = all.findIndex((x, i) => i > at && x.argv[0] === "kill" && x.name === s.name);
      const rm = all.findIndex((x, i) => i > at && x.argv[0] === "rm" && x.name === s.name);
      expect(kill, s.name).toBeGreaterThan(at);
      expect(rm).toBeGreaterThan(kill);
    }
    const lines = results(r.dir);
    for (const l of lines) {
      expect(l.result).toBe("scored");
      expect(l.layers.holdout).toBe("fail");
      expect(l.layers.visible_as_given).toBe("fail");
      expect(l.resolved).toBe(false);
    }
    const ps = spawnSync("ps", ["-A", "-o", "args="], { encoding: "utf8" }).stdout;
    expect(ps).not.toMatch(/^sleep 37$/m);
  });

  it("kills and removes the running container on SIGTERM, removes the checkouts and exits 143", async () => {
    const r = replica({ before: "sleep 41" });
    const log = newLog();
    own();
    const c = command(["bench", "score", r.dir, "--benchmark", r.bench, "--container", "bench:p"]);
    const child: ChildProcess = spawn(c[0] as string, c.slice(1), {
      env: envFor(log),
      stdio: "ignore",
    });
    const deadline = Date.now() + 120_000;
    let slow: Call | undefined;
    while (!slow && Date.now() < deadline) {
      await new Promise((d) => setTimeout(d, 200));
      slow = scoreRuns(log).find((x) => x.argv.at(-1)?.startsWith("sleep 41") && !x.failed);
    }
    expect(slow).toBeDefined();
    const code = await new Promise<number | null>((done) => {
      child.on("exit", (n) => done(n));
      child.kill("SIGTERM");
    });
    own("0:0");
    expect(code).toBe(143);
    const all = calls(log);
    expect(all.some((x) => x.argv[0] === "kill" && x.name === slow?.name)).toBe(true);
    expect(all.some((x) => x.argv[0] === "rm" && x.name === slow?.name && x.known)).toBe(true);
    expect(existsSync(join(r.dir, "results.jsonl"))).toBe(false);
    expect(leftovers(r.dir)).toEqual([]);
    expect(readdirSync(STATE).filter((n) => n.includes("-score-"))).toEqual([]);
  });
});

// ---------------------------------------------------------------------------------------------
// AC1: prepare, run and score one replica under --container, through the same stub docker.

const S028_HOLDOUT = ["minus below zero", "over throws on zero", "times below zero"];
const EXPECTED_028 = `expected:
  pinned: ["test::plus of two numbers"]
  stories:
    S-001:
      visible: ["test::minus of two numbers"]
      holdout: ["test::minus below zero"]
    S-002:
      visible: ["test::over by zero"]
      holdout: ["test::over throws on zero"]
    S-003:
      visible: ["test::times of two numbers", "test::times by zero"]
      holdout: ["test::times below zero"]
`;
const SOLVE: Record<string, string> = {
  "S-001":
    "printf 'export const plus = (a, b) => a + b;\\nexport const minus = (a, b) => a - b;\\n' > src/abacus.js",
  "S-003": "printf 'export const times = (a, b) => a * b;\\n' >> src/abacus.js",
};

describe("S-034 AC1: the holdout enters only after the agent's containers are gone", () => {
  const log = newLog();
  let dir = "";
  let bench = "";
  let ran: ReturnType<typeof spl>;
  let scored: ReturnType<typeof spl>;
  beforeAll(() => {
    bench = join(scratch, "abacus");
    cpSync(join(S028, "sprint"), bench, { recursive: true });
    writeFileSync(
      join(bench, "benchmark.yaml"),
      `${read(join(bench, "benchmark.yaml"))}${EXPECTED_028}`,
    );
    // The image's programs: a claude that solves S-001 and S-003, and an spl that prints a version.
    const img = join(scratch, "image-bin");
    mkdirSync(img);
    writeFileSync(
      join(img, "claude"),
      `#!${process.execPath}
import { spawnSync } from "node:child_process";
const argv = process.argv.slice(2);
if (argv[0] === "--version") { console.log("9.9.9 (Claude Code)"); process.exit(0); }
const story = /^id: (S-\\d+)/m.exec(argv.at(-1) ?? "")?.[1] ?? "none";
const sh = (${JSON.stringify(SOLVE)})[story];
if (sh) spawnSync("/bin/sh", ["-c", sh], { stdio: "ignore" });
process.stdout.write(JSON.stringify({ type: "result", result: "stub done" }));
`,
    );
    writeFileSync(join(img, "spl"), "#!/bin/sh\necho 7.7.7\n");
    chmodSync(join(img, "claude"), 0o755);
    chmodSync(join(img, "spl"), 0o755);
    const extra = {
      STUB_BIN: img,
      STUB_MARKERS: JSON.stringify(S028_HOLDOUT),
      SPL_BENCH_MODEL: "model-a",
      ANTHROPIC_API_KEY: ["sk", "ant", "FAKE-s034-key-never-used-3Rv"].join("-"),
    };
    dir = join(scratch, "abacus-replica");
    const p = spl(
      [
        ...["bench", "prepare", bench, "--condition", "full", "--replica", "1"],
        ...["--out", dir, "--repo", join(S028, "repo.bundle"), "--container", "bench:p"],
      ],
      log,
      extra,
    );
    expect(p.code, p.out).toBe(0);
    ran = spl(
      [
        "bench",
        "run",
        dir,
        "--benchmark",
        bench,
        "--repo",
        join(S028, "repo.bundle"),
        "--container",
        "bench:p",
      ],
      log,
      extra,
    );
    scored = spl(
      ["bench", "score", dir, "--benchmark", bench, "--container", "bench:p"],
      log,
      extra,
    );
  }, LONG);

  it("runs and scores the replica, every line from the container", () => {
    expect(ran.code, ran.out).toBe(0);
    expect(scored.code, scored.out).toBe(0);
    const lines = results(dir);
    expect(lines.map((l) => l.story)).toEqual(["S-001", "S-002", "S-003"]);
    expect(lines.every((l) => l.scored_in === "container" && l.result === "scored")).toBe(true);
    expect(lines.map((l) => l.resolved)).toEqual([true, false, true]);
  });

  it("removes every agent container and the proxy before the first scoring container", () => {
    const all = calls(log);
    const first = all.findIndex((c) => c.argv[0] === "run" && c.score);
    expect(first).toBeGreaterThan(0);
    const agents = all.filter((c) => c.argv[0] === "run" && !c.score);
    // The two version runs of prepare, the proxy, and one container per story.
    expect(agents.length).toBeGreaterThanOrEqual(6);
    for (const a of agents) {
      const rm = all.findIndex((c) => c.argv[0] === "rm" && c.name === a.name && c.known);
      expect(rm, a.name).toBeGreaterThan(all.indexOf(a));
      expect(rm, a.name).toBeLessThan(first);
    }
    // Checked with docker before any checkout was built, and nothing listed.
    const ps = all.findIndex((c) => c.argv[0] === "ps");
    expect(ps).toBeGreaterThan(-1);
    expect(ps).toBeLessThan(first);
    expect(all[ps]?.checkouts).toEqual([]);
    expect(all[ps]?.argv).toEqual([
      "ps",
      "--all",
      "--quiet",
      "--filter",
      `volume=${dir}/workspace`,
    ]);
  });

  it("keeps the holdout out of every agent container's mounts, and in the holdout runs only", () => {
    const all = calls(log).filter((c) => c.argv[0] === "run");
    expect(all.filter((c) => !c.score).every((c) => c.marked === false)).toBe(true);
    const s = all.filter((c) => c.score);
    expect(s.map((c) => c.marked)).toEqual([
      false,
      ...["S-001", "S-002", "S-003"].flatMap(() => [false, true, false, false]),
    ]);
  });

  it("starts every scoring container from the replica's image digest", () => {
    const digest = JSON.parse(read(join(dir, "prepare.json"))).image_digest;
    expect(digest).toBe(ID);
    const s = calls(log).filter((c) => c.argv[0] === "run" && c.score);
    expect(s).toHaveLength(13);
    for (const c of s) expect(c.argv[c.argv.indexOf("/bin/sh") - 1]).toBe(digest);
    expect(
      calls(log).filter((c) => c.argv[0] === "image" && c.argv.at(-1) === "bench:p").length,
    ).toBeGreaterThanOrEqual(3);
  });
});
