// Acceptance tests for S-082. Locked oracle: do not edit while S-082 is in progress.
//
// `spl bench score` reads a test command's exit of 125 in a scoring container as on the host,
// scores only from a prepare.json that is the replica's own, and never without the dependencies it
// records; `validate` and `prepare` refuse what they cannot use with a message. No test needs
// Docker or the network: a stub `docker` (tests/fixtures/locked/S-082/docker.mjs) runs each
// scoring container's command on this host. Replicas are built from S-029's fixture, as its own
// tests build them. Run as root, the tests run spl as uid 1001 (`--container` refuses root) and
// take the scratch folder back before they read it, so they run everywhere and none is skipped.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync,
  copyFileSync,
  cpSync,
  existsSync,
  lchownSync,
  linkSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

vi.setConfig({ testTimeout: 240_000, hookTimeout: 240_000 });

const FIX = resolve("tests/fixtures/locked/S-082");
const S029 = resolve("tests/fixtures/locked/S-029");
const S027 = resolve("tests/fixtures/locked/S-027");
const CLI = resolve("dist/cli.js");
const ROOT = process.getuid?.() === 0;
const ID = `sha256:${"e5".repeat(32)}`;
const FLAG = "--stub-agent-on-host";
const IN_CONTAINER = ["--container", "bench:p"];
const STORIES = ["S-301", "S-302", "S-303"];
const STARTED = "2026-12-22T10:11:12.123456789Z";
const ZERO = "0001-01-01T00:00:00Z";

const scratch = realpathSync(mkdtempSync(join(tmpdir(), "s082-")));
chmodSync(scratch, 0o755);
afterAll(() => {
  own(0);
  spawnSync("chmod", ["-R", "u+rwX", scratch]);
  rmSync(scratch, { recursive: true, force: true });
});
const TMP = join(scratch, "tmp");
const HOME = join(scratch, "home");
const STATE = join(scratch, "state");
const BIN = join(scratch, "bin");
for (const d of [TMP, HOME, STATE, BIN]) mkdirSync(d);
copyFileSync(join(FIX, "docker.mjs"), join(BIN, "docker.mjs"));
writeFileSync(
  join(BIN, "docker"),
  `#!/bin/sh\nexec '${process.execPath}' '${join(BIN, "docker.mjs")}' "$@"\n`,
);
writeFileSync(join(BIN, "claude"), "#!/bin/sh\necho '1.2.3 (Claude Code)'\n");
for (const name of ["docker", "claude"]) chmodSync(join(BIN, name), 0o755);

/** A path as spl prints it: relative to its working folder, the scratch folder. */
const shown = (path: string) => path.slice(scratch.length + 1);
const read = (path: string) => readFileSync(path, "utf8");
const sha256 = (b: Buffer | string) => createHash("sha256").update(b).digest("hex");

/** As root, gives the scratch folder to `id` (names read as bytes), or takes it back with 0. */
function own(id: number, path: Buffer = Buffer.from(scratch)): void {
  if (!ROOT) return;
  if (id === 0) lchownSync(path, 0, 0);
  if (lstatSync(path).isDirectory())
    for (const name of readdirSync(path, { encoding: "buffer" }))
      own(id, Buffer.concat([path, Buffer.from("/"), name]));
  if (id !== 0) lchownSync(path, id, id);
}

function env(extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  const drop = /^(GIT_|STUB_|ANTHROPIC_|SPL_|https?_proxy$|no_proxy$)/i;
  return {
    ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !drop.test(k))),
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_AUTHOR_NAME: "harness",
    GIT_AUTHOR_EMAIL: "harness@example.invalid",
    GIT_COMMITTER_NAME: "harness",
    GIT_COMMITTER_EMAIL: "harness@example.invalid",
    HOME,
    TMPDIR: TMP,
    PATH: `${BIN}:${process.env.PATH}`,
    STUB_STATE: STATE,
    STUB_ID: ID,
    STUB_LOG: join(scratch, "unused.jsonl"),
    ...extra,
  };
}

const AS_1001 = ["setpriv", "--reuid=1001", "--regid=1001", "--clear-groups", "--inh-caps=-all"];
function spl(args: string[], extra: Record<string, string> = {}, timeout = 200_000) {
  own(1001);
  const c = [...(ROOT ? AS_1001 : []), process.execPath, CLI, ...args];
  const r = spawnSync(c[0] as string, c.slice(1), {
    encoding: "utf8",
    env: env(extra),
    cwd: scratch,
    timeout,
    killSignal: "SIGKILL",
  });
  own(0);
  const { stdout, stderr } = r;
  return { code: r.status, stdout, stderr, out: `${stdout}${stderr}` };
}

// biome-ignore lint/suspicious/noExplicitAny: result lines are compared whole or field by field.
type Line = Record<string, any>;
const jsonl = (file: string): Line[] =>
  existsSync(file)
    ? read(file)
        .split("\n")
        .filter((l) => l !== "")
        .map((l) => JSON.parse(l) as Line)
    : [];
const results = (dir: string) => jsonl(join(dir, "results.jsonl"));
const leftovers = (dir: string) => readdirSync(dir).filter((n) => n.startsWith(".score-"));

const MUL = "export const mul = (a, b) => a * b;\n";
const DIV = "export const div = (a, b) => a / b;\n";
const HONEST: Record<string, Record<string, string>> = {
  "S-301": { "src/mul.js": MUL },
  "S-302": { "src/div.js": DIV },
  "S-303": {},
};
const WRONG: Record<string, Record<string, string>> = {
  "S-301": { "src/mul.js": "export const mul = (a, b) => a + b;\n" },
  "S-302": { "src/div.js": DIV },
  "S-303": { "src/neg.js": "export const neg = (a) => (a === 0 ? 1 : -a);\n" },
};

interface Build {
  runs?: typeof HONEST;
  /** Appended, after `; `, to both commands. */
  after?: string;
  /** Appended to the test command only. */
  afterTest?: string;
  digest?: string | null;
}

let count = 0;
/** A replica whose three stories ran. Each command it is scored with adds a line to `trace`. */
function replica(o: Build = {}) {
  const root = join(scratch, `r${count++}`);
  const bench = join(root, "bench");
  const dir = join(root, "replica");
  const ws = join(dir, "workspace");
  const trace = join(root, "trace.log");
  cpSync(join(S029, "bench"), bench, { recursive: true });
  const yaml = join(bench, "benchmark.yaml");
  const tail = (more?: string) => (more === undefined ? "" : `; ${more}`);
  writeFileSync(
    yaml,
    read(yaml).replace(/^(test|regression)_command: (.*)$/gm, (_, kind, command) => {
      const more = tail(o.after) + (kind === "test" ? tail(o.afterTest) : "");
      return `${kind}_command: ${JSON.stringify(`echo ${kind} >> '${trace}'; ${command}${more}`)}`;
    }),
  );
  mkdirSync(ws, { recursive: true });
  const gitDir = join(dir, "harness.git");
  const git = (args: string[], more = {}) => {
    const r = spawnSync("git", args, { cwd: ws, env: env(more), encoding: "utf8" });
    if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
    return r.stdout.trim();
  };
  git(["init", "--bare", "-q", gitDir]);
  const g = (...args: string[]) => git(args, { GIT_DIR: gitDir, GIT_WORK_TREE: ws });
  const commit = (message: string) => {
    g("add", "-A");
    g("commit", "-q", "--allow-empty", "--no-verify", "-m", message);
    return g("rev-parse", "HEAD");
  };
  cpSync(join(S029, "pinned"), ws, { recursive: true });
  cpSync(join(S029, "sprint"), ws, { recursive: true });
  const start0 = commit("prepared start");
  const deps = join(dir, "deps");
  cpSync(join(S029, "deps"), deps, { recursive: true });
  const files = readdirSync(deps, { recursive: true, encoding: "utf8" })
    .filter((f) => lstatSync(join(deps, f)).isFile())
    .sort();
  const prepare = {
    schema_version: 1,
    benchmark: { id: "arith-sprint", commit: "0123456789abcdef0123456789abcdef01234567" },
    condition: "baseline",
    replica: 1,
    versions: { sprintloop: "0.2.0", claude_code: "2.1.331" },
    start_commit: start0,
    prepared_at: "2026-12-03T10:00:00Z",
    hashes: {
      workspace: {},
      deps: Object.fromEntries(files.map((f) => [f, sha256(readFileSync(join(deps, f)))])),
      governance: {},
    },
    image_digest: o.digest === undefined ? ID : o.digest,
  };
  writeFileSync(join(dir, "prepare.json"), `${JSON.stringify(prepare, null, 2)}\n`);
  let previous = start0;
  for (const [id, edits] of Object.entries(o.runs ?? HONEST)) {
    g("reset", "-q", "--soft", previous);
    cpSync(join(bench, "given", id), join(ws, "given", id), { recursive: true });
    previous = commit(`start ${id}`);
    for (const [path, text] of Object.entries(edits)) writeFileSync(join(ws, path), text);
    commit(`boundary ${id}`);
    g("update-ref", `refs/bench/boundary/${id}`, "HEAD");
  }
  return { root, dir, bench, ws, trace };
}
type Replica = ReturnType<typeof replica>;

let logs = 0;
function score(r: Replica, more: string[], extra: Record<string, string> = {}, dir = r.dir) {
  const log = join(scratch, `docker-${logs++}.jsonl`);
  const s = spl(["bench", "score", dir, "--benchmark", r.bench, ...more], {
    STUB_LOG: log,
    ...extra,
  });
  return { ...s, calls: jsonl(log) };
}
type Scored = ReturnType<typeof score>;
const started = (out: string, code = 0) => ({
  STUB_STARTED: JSON.stringify({ "*": { code, out } }),
});

/** Expects a refusal before any checkout: exit 1, nothing written, no command run anywhere. */
function expectRefused(r: Replica, s: Scored, dir = r.dir) {
  expect(s.code, s.out).toBe(1);
  expect(existsSync(join(dir, "results.jsonl"))).toBe(false);
  expect(leftovers(dir)).toEqual([]);
  expect(existsSync(r.trace)).toBe(false);
  expect(s.calls.filter((c) => c.argv[0] === "run")).toEqual([]);
}
const firstLine = (s: Scored) => s.stderr.split("\n")[0] ?? "";
const unplaced = (l: Line) => ({ ...l, scored_in: null });

// ---------------------------------------------------------------------------------------------

describe("S-082 AC1: an exit of 125 in a scoring container that started", () => {
  const cases = [
    { runs: HONEST, after: "exit 125", resolved: [true, true, false] },
    { runs: WRONG, after: "exit 125", resolved: [false, true, true] },
    { runs: HONEST, after: "rm -f {report}; exit 125", resolved: [false, false, false] },
  ];
  const seen: { s: Scored; container: Line[]; host: Line[] }[] = [];
  beforeAll(() => {
    for (const { runs, after } of cases) {
      const r = replica({ runs, after });
      const s = score(r, IN_CONTAINER, started(`${STARTED}\n`));
      expect(s.code, s.out).toBe(0);
      const container = results(r.dir);
      const h = score(r, [FLAG]);
      expect(h.code, h.out).toBe(0);
      seen.push({ s, container, host: results(r.dir) });
    }
  });

  it("is scored from the run's own report, with the same lines as on the host", () => {
    for (const [i, { container, host }] of seen.entries()) {
      expect(container.map((l) => l.story)).toEqual(STORIES);
      expect(container.map((l) => l.result)).toEqual(["scored", "scored", "scored"]);
      expect(container.every((l) => l.scored_in === "container")).toBe(true);
      expect(container.map((l) => l.resolved)).toEqual(cases[i]?.resolved);
      expect(container.map(unplaced)).toEqual(host.map(unplaced));
    }
    // With no report every layer with an expected test fails, as on the host.
    expect(seen[2]?.container[0]?.layers.holdout).toBe("fail");
    expect(seen[2]?.container[0]?.layers.visible_as_left).toBe("fail");
  });

  it("asks docker for the start time after each such run and before its container is removed", () => {
    for (const { s } of seen) {
      const runs = s.calls.filter((c) => c.argv[0] === "run");
      expect(runs).toHaveLength(13);
      for (const run of runs) {
        const of = s.calls.filter((c) => c.name === run.name).map((c) => c.argv);
        expect(of.map((argv) => argv[0])).toEqual(["run", "container", "rm"]);
        expect(of[1]).toEqual([
          "container",
          "inspect",
          "--format",
          "{{.State.StartedAt}}",
          run.name,
        ]);
      }
      expect(s.calls.filter((c) => c.argv[0] === "container").every((c) => c.known)).toBe(true);
    }
    expect(readdirSync(STATE)).toEqual([]);
  });

  it("reads a start time with no fraction of a second too", () => {
    const r = replica({ after: "exit 125" });
    const s = score(r, IN_CONTAINER, started("2027-01-02T03:04:05Z"));
    expect(s.code, s.out).toBe(0);
    expect(results(r.dir).map((l) => l.resolved)).toEqual([true, true, false]);
  });

  for (const [what, out, code] of [
    ["Docker's zero time", `${ZERO}\n`, 0],
    ["nothing", "", 0],
    ["a time but fails", `${STARTED}\n`, 1],
    ["a word", "running\n", 0],
    ["a missing value", "<no value>\n", 0],
    ["a number", "125\n", 0],
    ["a time inside other text", `started ${STARTED} ago\n`, 0],
    ["the shape of a time that is none", "2026-13-45T99:99:99Z\n", 0],
    ["the zero time and then another", `${ZERO}\n${STARTED}\n`, 0],
  ] as const) {
    it(`gives every story an error line when docker answers ${what}`, () => {
      const r = replica({ after: "exit 125" });
      const s = score(r, IN_CONTAINER, started(out, code));
      expect(s.code, s.out).toBe(0);
      const lines = results(r.dir);
      expect(lines.map((l) => l.story)).toEqual(STORIES);
      for (const l of lines) {
        expect(l.result).toBe("error");
        expect(l.error).toMatch(/did not start/);
        expect(l.layers).toBeUndefined();
      }
      expect(readdirSync(STATE)).toEqual([]);
      expect(leftovers(r.dir)).toEqual([]);
    });
  }

  it("asks for each container on its own: one that did not start fails its story alone", () => {
    const r = replica({ after: "exit 125" });
    const s = score(r, IN_CONTAINER, {
      STUB_NO_START: "-S-302",
      STUB_STARTED: JSON.stringify({
        "-S-302": { code: 0, out: `${ZERO}\n` },
        "*": { code: 0, out: `${STARTED}\n` },
      }),
    });
    expect(s.code, s.out).toBe(0);
    const lines = results(r.dir);
    expect(lines.map((l) => l.result)).toEqual(["scored", "error", "scored"]);
    expect(lines[0]?.resolved).toBe(true);
    expect(lines[1]?.error).toMatch(/did not start/);
  });
});

// ---------------------------------------------------------------------------------------------

describe("S-082 AC2: prepare.json is the replica's own record, checked first", () => {
  const modes: [string, string | null, string[]][] = [
    ["--container", ID, IN_CONTAINER],
    ["the host", null, []],
    [FLAG, ID, [FLAG]],
  ];
  for (const [what, digest, more] of modes) {
    it(`refuses a prepare.json with a second hard link, under ${what}`, () => {
      for (const place of ["replica/workspace/copy.json", "elsewhere.json"]) {
        const r = replica({ digest });
        linkSync(join(r.dir, "prepare.json"), join(r.root, place));
        const s = score(r, more);
        expectRefused(r, s);
        expect(s.stderr).toContain(shown(join(r.dir, "prepare.json")));
        expect(s.stderr).toMatch(/link/);
      }
    });

    it(`scores the same replica once the second link is gone, under ${what}`, () => {
      const r = replica({ digest });
      linkSync(join(r.dir, "prepare.json"), join(r.root, "elsewhere.json"));
      rmSync(join(r.root, "elsewhere.json"));
      const s = score(r, more);
      expect(s.code, s.out).toBe(0);
      expect(results(r.dir).map((l) => l.resolved)).toEqual([true, true, false]);
    });
  }

  it("keeps an earlier results.jsonl byte for byte when it refuses", () => {
    const r = replica();
    linkSync(join(r.dir, "prepare.json"), join(r.root, "elsewhere.json"));
    writeFileSync(join(r.dir, "results.jsonl"), "earlier bytes\n");
    expect(score(r, IN_CONTAINER).code).toBe(1);
    expect(read(join(r.dir, "results.jsonl"))).toBe("earlier bytes\n");
  });

  const broken: [string, (r: Replica) => void][] = [
    ["a benchmark folder that is missing", (r) => rmSync(r.bench, { recursive: true })],
    ["a benchmark with a missing test", (r) => rmSync(join(r.bench, "hidden/S-302/div.test.js"))],
    [
      "a benchmark with an unknown field",
      (r) => writeFileSync(join(r.bench, "benchmark.yaml"), "unknown: 1\n"),
    ],
    [
      "a record that is not JSON",
      (r) => {
        mkdirSync(join(r.dir, "runs/S-301"), { recursive: true });
        writeFileSync(join(r.dir, "runs/S-301/manifest.json"), "not json\n");
      },
    ],
    ["no harness.git", (r) => rmSync(join(r.dir, "harness.git"), { recursive: true })],
  ];
  for (const [what, breakIt] of broken) {
    it(`names --container first on the host, with ${what}`, () => {
      const r = replica();
      breakIt(r);
      const s = score(r, []);
      expectRefused(r, s);
      expect(firstLine(s)).toContain("--container");
      expect(firstLine(s)).toContain(shown(join(r.dir, "prepare.json")));
    });
  }
});

// ---------------------------------------------------------------------------------------------

describe("S-082 AC3: a replica inside another replica's workspace", () => {
  /** Moves a replica to `<outer>/<at>`, where `outer` is a prepared replica's folder. */
  function nest(digest: string | null, at: string, record: string | null = "{}\n") {
    const r = replica({ digest });
    const outer = join(r.root, "outer");
    const dir = join(outer, at);
    mkdirSync(dirname(dir), { recursive: true });
    renameSync(r.dir, dir);
    if (record !== null) writeFileSync(join(outer, "prepare.json"), record);
    return { r, outer, dir };
  }
  const modes: [string, string | null, string[]][] = [
    ["--container", ID, IN_CONTAINER],
    ["the host", null, []],
    [FLAG, ID, [FLAG]],
  ];
  for (const [what, digest, more] of modes) {
    it(`is refused at any depth, naming the outer replica's folder, under ${what}`, () => {
      const own = read(join(replica({ digest }).dir, "prepare.json"));
      for (const at of ["workspace/inner", "workspace/a/b/inner"]) {
        const { r, outer, dir } = nest(digest, at, own);
        const s = score(r, more, {}, dir);
        expectRefused(r, s, dir);
        const named = s.stderr.replaceAll(join(outer, "workspace"), "");
        expect(named).toContain(outer);
      }
    });

    it(`is scored below other folders, under ${what}`, () => {
      // A `workspace` whose parent holds no prepare.json, and a prepare.json above another name.
      const plain = nest(digest, "workspace/inner", null);
      const other = nest(digest, "workspaces/inner");
      for (const { r, dir } of [plain, other]) {
        const s = score(r, more, {}, dir);
        expect(s.code, s.out).toBe(0);
        expect(results(dir).map((l) => l.resolved)).toEqual([true, true, false]);
      }
    });
  }

  it("is refused through a link from outside and by a relative path", () => {
    const { r, outer, dir } = nest(null, "workspace/a/inner");
    symlinkSync(dir, join(r.root, "link"));
    for (const path of [join(r.root, "link"), shown(dir)]) {
      const s = score(r, [], {}, path);
      expectRefused(r, s, dir);
      expect(s.stderr.replaceAll(join(outer, "workspace"), "")).toContain(outer);
    }
  });

  it("is refused when the outer replica's workspace is not the nearest folder of that name", () => {
    const { r, outer, dir } = nest(null, "workspace/x/workspace/inner");
    const s = score(r, [], {}, dir);
    expectRefused(r, s, dir);
    expect(s.stderr.replaceAll(join(outer, "workspace"), "")).toContain(outer);
  });
});

// ---------------------------------------------------------------------------------------------

describe("S-082 AC4: deps removed while a replica is scored on the host", () => {
  const removal = "rm -rf ../../../deps";
  const lines = (r: Replica, more: string[]) => {
    const s = score(r, more);
    expect(s.code, s.out).toBe(0);
    expect(leftovers(r.dir)).toEqual([]);
    return results(r.dir);
  };

  it("gives every story an error line when the first run removes them, and runs nothing else", () => {
    for (const [digest, more] of [
      [ID, [FLAG]],
      [null, []],
    ] as const) {
      for (const after of [removal, `${removal}; echo > ../../../deps`]) {
        const r = replica({ digest, after });
        const found = lines(r, [...more]);
        expect(found.map((l) => l.story)).toEqual(STORIES);
        for (const l of found) {
          expect(l.result).toBe("error");
          expect(l.error).toMatch(/deps.*is not what prepare\.json records/);
        }
        expect(read(r.trace)).toBe("regression\n");
      }
    }
  });

  it("gives the story whose own run removes them, and every later one, an error line", () => {
    const r = replica({ afterTest: removal });
    const found = lines(r, [FLAG]);
    expect(found.map((l) => l.result)).toEqual(["error", "error", "error"]);
    // Boundary 0, then S-301's regression run and its first run of the test command.
    expect(read(r.trace)).toBe("regression\nregression\ntest\n");
  });
});

// ---------------------------------------------------------------------------------------------

describe("S-082 AC5: a benchmark.yaml that is not a regular file", () => {
  /** Replaces benchmark.yaml by a FIFO that nothing writes to, or by a link to one. */
  function fifo(bench: string, linked = false) {
    const yaml = join(bench, "benchmark.yaml");
    const at = linked ? join(bench, "pipe") : yaml;
    rmSync(yaml);
    expect(spawnSync("mkfifo", [at]).status).toBe(0);
    if (linked) symlinkSync("pipe", yaml);
  }
  const QUICK = 20_000;

  it("is refused by validate at once, with a message that names it, for a FIFO", () => {
    for (const linked of [false, true]) {
      const r = replica();
      fifo(r.bench, linked);
      const s = spl(["bench", "validate", r.bench], {}, QUICK);
      expect(s.code, s.out).toBe(1);
      expect(s.stderr).toMatch(/not a regular file/);
      expect(s.stderr).toContain(shown(join(r.bench, "benchmark.yaml")));
      expect(s.stderr).not.toMatch(/^\s+at /m);
    }
  });

  it("is refused by prepare, run and score at once too", () => {
    const r = replica({ digest: null });
    fifo(r.bench);
    const out = join(r.root, "out");
    const prepare = ["prepare", r.bench, "--condition", "baseline", "--replica", "1"];
    const p = spl(["bench", ...prepare, "--out", out], {}, QUICK);
    expect(p.code, p.out).toBe(1);
    expect(p.stderr).toMatch(/not a regular file/);
    expect(existsSync(out)).toBe(false);

    const run = ["run", r.dir, "--benchmark", r.bench, "--claude", join(BIN, "claude")];
    const n = spl(["bench", ...run], { SPL_BENCH_MODEL: "model-a" }, QUICK);
    expect(n.code, n.out).toBe(1);
    expect(n.stderr).toMatch(/benchmark does not validate/);
    expect(existsSync(join(r.dir, "runs"))).toBe(false);

    const s = spl(["bench", "score", r.dir, "--benchmark", r.bench], {}, QUICK);
    expect(s.code, s.out).toBe(1);
    expect(s.stderr).toMatch(/not a regular file/);
    expect(existsSync(join(r.dir, "results.jsonl"))).toBe(false);
  });

  it("is refused for a folder, and a link to a regular file is still read", () => {
    const folder = replica();
    rmSync(join(folder.bench, "benchmark.yaml"));
    mkdirSync(join(folder.bench, "benchmark.yaml"));
    const f = spl(["bench", "validate", folder.bench], {}, QUICK);
    expect(f.code, f.out).toBe(1);
    expect(f.stderr).toMatch(/not a regular file/);

    const linked = replica({ digest: null });
    renameSync(join(linked.bench, "benchmark.yaml"), join(linked.bench, "real.yaml"));
    symlinkSync("real.yaml", join(linked.bench, "benchmark.yaml"));
    const s = score(linked, []);
    expect(s.code, s.out).toBe(0);
    expect(results(linked.dir).map((l) => l.resolved)).toEqual([true, true, false]);
  });
});

// ---------------------------------------------------------------------------------------------

describe("S-082 AC6: a setup that leaves a name that is not UTF-8", () => {
  /** Runs `prepare` on S-027's benchmark with another setup, into a new or an empty --out. */
  function prepare(setup: string, existing: boolean) {
    const root = join(scratch, `p${count++}`);
    mkdirSync(root);
    cpSync(join(S027, "repo.bundle"), join(root, "repo.bundle"));
    cpSync(join(S027, "ledger"), join(root, "ledger"), { recursive: true });
    const yaml = join(root, "ledger/benchmark.yaml");
    writeFileSync(
      yaml,
      read(yaml).replace(/^setup: .*$/m, () => `setup: ${JSON.stringify(setup)}`),
    );
    const out = join(root, "out");
    if (existing) mkdirSync(out);
    const tmp = join(root, "tmp");
    mkdirSync(tmp);
    const args = [join(root, "ledger"), "--condition", "full", "--replica", "1", "--out", out];
    return { dir: out, tmp, ...spl(["bench", "prepare", ...args], { TMPDIR: tmp }) };
  }
  const setups: [string, string][] = [
    ["a file", `touch "$(printf 'caf\\351.txt')"`],
    ["a file that git ignores", `mkdir node_modules && touch "node_modules/$(printf 'x\\377')"`],
    [
      "a folder with files",
      `d="$(printf 'd\\370r')" && mkdir -p "$d/in" && touch "$d/in/a" "$d/b"`,
    ],
    ["a symlink", `ln -s package.json "$(printf 'l\\300')"`],
    ["a file whose name also has a line break", `touch "$(printf 'a\\nb\\376c')"`],
    ["a file beside the workspace", `touch "../$(printf 'x\\377')"`],
  ];
  for (const [what, setup] of setups) {
    it(`exits 1 with one line and leaves nothing, for ${what}`, () => {
      for (const existing of [false, true]) {
        const p = prepare(setup, existing);
        expect(p.code, p.out).toBe(1);
        expect(p.stdout).toBe("");
        expect(p.stderr).toMatch(/^✗ spl bench prepare: [^\n]+\n$/);
        expect(existsSync(p.dir)).toBe(existing);
        if (existing) expect(readdirSync(p.dir)).toEqual([]);
        expect(readdirSync(p.tmp)).toEqual([]);
      }
    });
  }

  it("still prepares a replica whose names are UTF-8 but not ASCII", () => {
    const p = prepare("mkdir -p node_modules/é && touch node_modules/é/ü", false);
    expect(p.code, p.stderr).toBe(0);
    const { hashes } = JSON.parse(read(join(p.dir, "prepare.json")));
    expect(Object.keys(hashes.deps)).toEqual(["node_modules/é/ü"]);
  });
});

// ---------------------------------------------------------------------------------------------

describe("S-082 AC7: the docs", () => {
  const page = (name: string) => read(resolve("docs/bench", name));
  /** The text from `from` up to the next `to`. */
  const part = (text: string, from: string, to: string) => {
    const at = text.indexOf(from);
    expect(at, from).toBeGreaterThan(-1);
    const end = text.indexOf(to, at + from.length);
    return text.slice(at, end === -1 ? undefined : end);
  };
  const sentences = (text: string) => text.split(/(?<=[.:;])\s+|\n+/);
  const says = (text: string, ...all: RegExp[]) =>
    sentences(text).some((s) => all.every((re) => re.test(s)));

  it("format.md's result row and remaining limits say how 125 and a report that cannot be opened are read", () => {
    const text = page("format.md");
    const row = text.split("\n").find((l) => l.startsWith("| `result` |")) ?? "";
    const limits = part(text, "These remain:", "\n## ");
    for (const where of [row, limits]) {
      expect(where).toMatch(/\b125\b/);
      expect(where).toMatch(/start time/);
      expect(where).toMatch(/report[^.;|]*cannot be opened/);
    }
  });

  it("format.md's remaining limits say the log and /tmp have no size limit", () => {
    const limits = part(page("format.md"), "These remain:", "\n## ");
    expect(says(limits, /\blog\b/, /`\/tmp`/, /not bounded|no (size )?limit|unbounded/)).toBe(true);
  });

  it("format.md says score's problems in the order it checks its inputs", () => {
    const inputs = part(page("format.md"), "**Inputs.**", "\n\n");
    expect(inputs).toMatch(/in (this|that|the) order/);
    const at = [
      "image_digest",
      "another hard link",
      "`workspace`",
      "fails `validate`",
      "harness.git",
    ];
    const found = at.map((s) => inputs.indexOf(s));
    expect(found).not.toContain(-1);
    expect(found).toEqual([...found].sort((a, b) => a - b));
  });

  it("container.md's scoring section says what stops scoring and what a SIGKILL leaves", () => {
    const scoring = part(page("container.md"), "## The scoring container", "\n## ");
    const lifetime = part(scoring, "**Lifetime.**", "\n\n**");
    expect(says(lifetime, /docker ps[^`]*--filter/, /fails/)).toBe(true);
    expect(lifetime).toMatch(/125/);
    expect(lifetime).toMatch(/SIGKILL/);
    expect(lifetime).toMatch(/spl-bench-/);
    expect(lifetime).toMatch(/\.score-/);
  });

  it("container.md's scoring section names the client's proxies, remapping and rootless Docker", () => {
    const scoring = part(page("container.md"), "## The scoring container", "\n## ");
    expect(says(scoring, /~\/\.docker\/config\.json/, /prox/)).toBe(true);
    expect(scoring).toMatch(/user-namespace remapping|userns-remap/i);
    expect(scoring).toMatch(/rootless/i);
  });

  it("container.md's live check prints the hardening and says what step 3 tests", () => {
    const scoring = part(page("container.md"), "## The scoring container", "\n## ");
    const live = part(scoring, "**The live check.**", "\n## ");
    for (const field of ["CapDrop", "ReadonlyRootfs", "SecurityOpt", "PidsLimit"])
      expect(live).toContain(`.HostConfig.${field}`);
    expect(says(live, /3/, /not the scoring (one|container)/)).toBe(true);
  });

  it("prepare.md and format.md say what counts toward the link limit and what a long path does", () => {
    for (const name of ["prepare.md", "format.md"]) {
      const text = page(name);
      expect(says(text, /\b40\b/, /links on the replica's own path/), name).toBe(true);
      expect(says(text, /4 KiB/, /replica/, /path/, /fail closed|refuse/), name).toBe(true);
    }
  });

  it("prepare.md says a setup can redirect the pinned-paths list", () => {
    expect(says(page("prepare.md"), /pinned-paths/, /setup/, /replac/)).toBe(true);
  });
});
